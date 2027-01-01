'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { URL } = require('node:url');
const { DomainService } = require('../../../packages/domain/src');
const { ok, err, AppError, newRequestId, makeIdempotencyKey, fail, ERROR_CODES } = require('../../../packages/shared/src');
const { buildRoutes } = require('./routes');
const { startDailyHarvestScheduler } = require('./scheduler');
const { LocalObjectStorage } = require('../../../packages/storage/src');
const { extractTextFromBuffer } = require('../../../packages/domain/src/extract');

/**
 * 零依赖 HTTP API 服务。
 * - 统一 request_id、错误码、幂等（Idempotency-Key / 自动幂等）
 * - 组织隔离通过 X-Org-Id + X-Actor-Id 传递（Phase 1 骨架，后续接 JWT）
 */
function createServer({ dataDir, staticDir, harvestScheduler = false }) {
  const domain = new DomainService(dataDir);
  const storage = new LocalObjectStorage(path.join(dataDir, 'objects'));
  const routes = buildRoutes(domain);
  const scheduler = harvestScheduler ? startDailyHarvestScheduler(domain) : null;
  const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };

  const server = http.createServer(async (req, res) => {
    const requestId = newRequestId();
    try {
      const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
      const maxRequestBytes = Number(process.env.MAX_REQUEST_BYTES || 2 * 1024 * 1024);
      const contentLength = Number(req.headers['content-length'] || 0);
      if (contentLength > maxRequestBytes) throw fail(ERROR_CODES.INVALID_ARGUMENT, '请求体超过大小限制');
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

      // 轻量真实文件接口：JSON base64 载荷，避免引入 multipart 依赖，适合内网试点。
      if (method === 'POST' && pathname === '/api/v1/files/upload') {
        domain.assertPermission(actor, 'file:upload');
        const projectId = bodyNorm.projectId || bodyNorm.project_id;
        const name = bodyNorm.name;
        const encoded = bodyNorm.content_base64 || bodyNorm.contentBase64;
        if (!projectId || !name || !encoded) throw fail(ERROR_CODES.INVALID_ARGUMENT, 'project_id、name、content_base64 必填');
        const data = Buffer.from(encoded, 'base64');
        if (!data.length) throw fail(ERROR_CODES.INVALID_ARGUMENT, '文件内容为空');
        const hash = require('node:crypto').createHash('sha256').update(data).digest('hex');
        const safeName = String(name).replace(/[^\w.\-一-龥]/g, '_');
        const previous = domain.store.list('files', orgId).filter((f) => f.project_id === projectId && f.name === name);
        const version = previous.length + 1;
        const key = `org/${orgId}/projects/${projectId}/${hash}/${version}/${safeName}`;
        if (!(await storage.exists(key))) await storage.put(key, data);
        const extracted = extractTextFromBuffer(data, name);
        const file = domain.uploadFile({ orgId, projectId, name, category: bodyNorm.category, size: data.length,
          storageKey: key, extractedText: extracted.ok ? extracted.text : null,
          extractInfo: extracted.ok
            ? { ok: true, format: extracted.format, chars: extracted.text.length }
            : { ok: false, format: extracted.format, error: extracted.error },
          actor: { ...actor, requestId }, requestId });
        file.sha256 = hash;
        return send(res, ok(file, requestId));
      }
      if (method === 'GET' && pathname.startsWith('/api/v1/files/') && pathname.endsWith('/download')) {
        const id = pathname.split('/')[4];
        const file = domain.getFile(orgId, id, actor);
        if (file.scan_status !== 'clean') throw fail(ERROR_CODES.INVALID_STATE, '文件尚未通过扫描，禁止下载');
        domain.auditFileDownload(orgId, id, actor, requestId);
        const data = await storage.get(file.storage_key);
        const range = req.headers.range;
        let bodyData = data; let statusCode = 200; const headers = { 'Content-Type': 'application/octet-stream', 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(file.name)}`, 'Accept-Ranges': 'bytes', 'X-Content-Type-Options': 'nosniff' };
        if (range) {
          const match = /^bytes=(\d*)-(\d*)$/.exec(range);
          if (!match) throw fail(ERROR_CODES.INVALID_ARGUMENT, 'Range 请求格式无效');
          let start = match[1] ? Number(match[1]) : Math.max(0, data.length - Number(match[2]));
          let end = match[2] && match[1] ? Number(match[2]) : data.length - 1;
          if (start > end || start >= data.length || end >= data.length) throw fail(ERROR_CODES.INVALID_ARGUMENT, 'Range 超出文件范围');
          bodyData = data.subarray(start, end + 1); statusCode = 206;
          headers['Content-Range'] = `bytes ${start}-${end}/${data.length}`;
        }
        headers['Content-Length'] = bodyData.length;
        res.writeHead(statusCode, headers);
        return res.end(bodyData);
      }
      // 正式导出投标文件（Word .docx）下载：仅 exported/archived 且已生成文档的导出包可取
      if (method === 'GET' && /^\/api\/v1\/export-packages\/[^/]+\/document$/.test(pathname)) {
        const id = pathname.split('/')[4];
        const doc = domain.getExportDocument(orgId, id, actor);
        res.writeHead(200, {
          'Content-Type': doc.mime || 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          'Content-Length': doc.buffer.length,
          'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(doc.name)}`,
          'X-Document-Sha256': doc.sha256, 'X-Content-Type-Options': 'nosniff',
        });
        return res.end(doc.buffer);
      }

      // 健康检查无需鉴权
      if (method === 'GET' && pathname === '/health') {
        return send(res, ok({ status: 'up', time: new Date().toISOString() }, requestId));
      }

      const match = routes.find((r) => r.method === method && r.pattern.test(pathname));
      if (!match) throw fail(ERROR_CODES.NOT_FOUND, `未找到路由：${method} ${pathname}`);

      // 幂等策略：仅「创建一次」类接口默认自动幂等；可重跑类接口不做自动幂等，
      // 任何接口都可通过显式 Idempotency-Key 请求头主动启用幂等防重。
      const explicitKey = req.headers['idempotency-key'] || null;
      const useIdem = !!match.idempotent || !!explicitKey;
      const idemKey = useIdem
        ? makeIdempotencyKey({ orgId, method, path: pathname, body, token: explicitKey || 'auto' })
        : null;
      let run = { cached: false, result: null };
      if (useIdem && domain.store.state.idempotency[idemKey]) {
        run = { cached: true, result: domain.store.state.idempotency[idemKey].result };
      } else {
        const result = await match.handler(ctx);
        if (useIdem) {
          domain.store.state.idempotency[idemKey] = { key: idemKey, result, created_at: new Date().toISOString() };
          domain.store.persist();
        }
        run = { cached: false, result };
      }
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
    const chunks = [];
    let size = 0;
    let oversized = false;
    const max = Number(process.env.MAX_REQUEST_BYTES || 2 * 1024 * 1024);
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > max) { oversized = true; chunks.length = 0; return; }
      if (!oversized) chunks.push(chunk);
    });
    req.on('end', () => oversized
      ? reject(fail(ERROR_CODES.INVALID_ARGUMENT, '请求体超过大小限制'))
      : resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function send(res, { status, body }) {
  const payload = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(payload) });
  res.end(payload);
}

module.exports = { createServer };
