'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { URL } = require('node:url');
const { DomainService } = require('../../../packages/domain/src');
const { ok, err, AppError, newRequestId, makeIdempotencyKey, fail, ERROR_CODES } = require('../../../packages/shared/src');
const { buildRoutes } = require('./routes');
const { startDailyHarvestScheduler } = require('./scheduler');

/**
 * 零依赖 HTTP API 服务。
 * - 统一 request_id、错误码、幂等（Idempotency-Key / 自动幂等）
 * - 组织隔离通过 X-Org-Id + X-Actor-Id 传递（Phase 1 骨架，后续接 JWT）
 */
function createServer({ dataDir, staticDir, harvestScheduler = false }) {
  const domain = new DomainService(dataDir);
  const routes = buildRoutes(domain);
  const scheduler = harvestScheduler ? startDailyHarvestScheduler(domain) : null;
  const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };

  const server = http.createServer(async (req, res) => {
    const requestId = newRequestId();
    try {
      const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
      // 静态工作台（同源）
      if (staticDir && !url.pathname.startsWith('/api/') && url.pathname !== '/health') {
        const rel = url.pathname === '/' ? 'index.html' : url.pathname.replace(/^\/+/, '');
        const file = path.resolve(staticDir, rel);
        if (file.startsWith(path.resolve(staticDir)) && fs.existsSync(file) && fs.statSync(file).isFile()) {
          res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
          return res.end(fs.readFileSync(file));
        }
      }
      const method = req.method.toUpperCase();
      const pathname = url.pathname.replace(/\/+$/, '') || '/';
      const raw = await readBody(req);
      let body = {};
      if (raw) {
        try { body = JSON.parse(raw); } catch (_) { throw fail(ERROR_CODES.INVALID_ARGUMENT, '请求体不是合法 JSON'); }
      }
      const orgId = req.headers['x-org-id'] || 'org_demo';
      const actorId = req.headers['x-actor-id'] || 'usr_admin';
      const actorRole = req.headers['x-actor-role'] || 'admin';
      const actor = { id: actorId, role: actorRole, org_id: orgId, requestId };

      // 请求体字段归一化：API 采用 snake_case，领域层采用 camelCase，保留原字段兼容显式路由
      const bodyNorm = { ...body };
      const FIELD_ALIAS = {
        project_id: 'projectId', file_id: 'fileId', source_locator: 'sourceLocator',
        valid_until: 'validUntil', source_file: 'sourceFile', expected_version: 'expectedVersion',
      };
      for (const [snake, camel] of Object.entries(FIELD_ALIAS)) {
        if (bodyNorm[snake] !== undefined && bodyNorm[camel] === undefined) bodyNorm[camel] = bodyNorm[snake];
      }
      const ctx = { method, pathname, url, body: bodyNorm, headers: req.headers, orgId, actor, requestId };

      // 健康检查无需鉴权
      if (method === 'GET' && pathname === '/health') {
        return send(res, ok({ status: 'up', time: new Date().toISOString() }, requestId));
      }

      const match = routes.find((r) => r.method === method && r.pattern.test(pathname));
      if (!match) throw fail(ERROR_CODES.NOT_FOUND, `未找到路由：${method} ${pathname}`);

      const idemKey = makeIdempotencyKey({
        orgId, method, path: pathname, body,
        token: req.headers['idempotency-key'] || (match.idempotent ? 'auto' : null),
      });
      const run = match.idempotent
        ? domain.store.idempotentRun(idemKey, () => match.handler(ctx))
        : { cached: false, result: await match.handler(ctx) };
      const out = ok(run.result, requestId, { idempotent_hit: run.cached });
      send(res, out);
    } catch (e) {
      const error = e instanceof AppError ? e : fail(ERROR_CODES.INTERNAL, e.message);
      send(res, err(error, requestId));
    }
  });

  return { server, domain, scheduler };
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk) => {
      data += chunk;
      if (data.length > 2 * 1024 * 1024) reject(fail(ERROR_CODES.INVALID_ARGUMENT, '请求体过大'));
    });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

function send(res, { status, body }) {
  const payload = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(payload) });
  res.end(payload);
}

module.exports = { createServer };
