'use strict';

/**
 * Phase 5 · P2-4 公开招标信息采集适配器（零外部依赖，仅用 Node 内置 http/https）
 *
 * 合规红线：
 * - 只读取公开可访问的 http/https 资源，不携带任何登录态/Cookie、不伪造 UA 伪装浏览器；
 * - 遇到 401/403/407/429 直接失败且不重试（不绕反爬、不代登录）；
 * - 有超时、体积上限与重定向上限；只把解析出的公告交给既有去重/评分/甄选链，不伪造数据。
 * - 默认演示源与注入 fetcher 的既有行为完全保留，仅当规则配置了 source_url 时启用本适配器。
 */
const http = require('node:http');
const https = require('node:https');
const { URL } = require('node:url');
const { selectSiteAdapter, SITE_ADAPTERS } = require('./site-adapters');

const DEFAULTS = Object.freeze({
  timeoutMs: 8000,
  maxBytes: 1024 * 1024,
  retries: 2,
  maxRedirects: 3,
  userAgent: 'AutoBiddingSystem-PublicNoticeCrawler/1.0 (public sources only)',
});

/** 列表通道默认最多展开的详情条数（单日单规则上限，避免高频请求） */
const DEFAULT_MAX_LIST_ITEMS = 10;

function sourceError(message, code, extra = {}) {
  const err = new Error(message);
  err.code = code;
  Object.assign(err, extra);
  return err;
}

/** 拉取单个公开源，返回 { body, contentType, finalUrl, status, attempts }；POST 仅用于公开页面的自身片段接口 */
function fetchPublicSource(url, options = {}) {
  const cfg = { ...DEFAULTS, ...options };
  const started = String(url || '').trim();
  if (!started) return Promise.reject(new Error('公开源地址为空'));
  let target;
  try { target = new URL(started); } catch (_) { return Promise.reject(new Error('公开源地址非法：' + started)); }
  if (!['http:', 'https:'].includes(target.protocol)) {
    return Promise.reject(new Error('仅支持 http/https 公开源：' + started));
  }
  const method = String(cfg.method || 'GET').toUpperCase();
  if (!['GET', 'POST'].includes(method)) return Promise.reject(new Error('仅支持 GET/POST 公开源请求：' + started));
  const formBody = method === 'POST' ? new URLSearchParams(cfg.form || {}).toString() : '';

  return new Promise((resolve, reject) => {
    let attempts = 0;
    const run = (current, redirects, remaining) => {
      attempts++;
      const lib = current.protocol === 'https:' ? https : http;
      const headers = {
        'User-Agent': cfg.userAgent,
        'Accept': 'application/json, text/html;q=0.9, */*;q=0.5',
        'Accept-Encoding': 'identity',
      };
      if (method === 'POST') {
        headers['Content-Type'] = 'application/x-www-form-urlencoded';
        headers['Content-Length'] = Buffer.byteLength(formBody);
      }
      const req = lib.request(current, { method, headers, timeout: cfg.timeoutMs }, (res) => {
        const status = res.statusCode || 0;
        const contentType = String(res.headers['content-type'] || '');
        // 明确拒绝访问：不重试、不伪装、不绕过
        if ([401, 403, 407, 429].includes(status)) {
          res.resume();
          reject(sourceError(`公开源拒绝访问（HTTP ${status}），按合规要求不重试：${current}`, 'SOURCE_BLOCKED',
            { httpStatus: status, url: current.toString() }));
          return;
        }
        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume();
          if (redirects >= cfg.maxRedirects) { reject(new Error('公开源重定向次数超限')); return; }
          if (method === 'POST') { reject(sourceError('公开源片段接口不接受重定向（不跟随以免改变请求语义）', 'SOURCE_BLOCKED',
            { httpStatus: status, url: current.toString() })); return; }
          let next;
          try { next = new URL(String(res.headers.location), current); }
          catch (_) { reject(new Error('公开源重定向地址非法')); return; }
          if (!['http:', 'https:'].includes(next.protocol)) { reject(new Error('公开源重定向协议不支持')); return; }
          run(next, redirects + 1, remaining);
          return;
        }
        if (status < 200 || status >= 300) {
          res.resume();
          const err = new Error(`公开源返回 HTTP ${status}：${current}`);
          if (status >= 500 && remaining > 0) return run(current, redirects, remaining - 1);
          reject(err);
          return;
        }
        const chunks = [];
        let size = 0;
        res.on('data', (c) => {
          size += c.length;
          if (size > cfg.maxBytes) {
            res.destroy();
            reject(new Error(`公开源响应超过体积上限 ${cfg.maxBytes} 字节`));
            return;
          }
          chunks.push(c);
        });
        res.on('end', () => resolve({
          body: Buffer.concat(chunks).toString('utf8'), contentType,
          finalUrl: current.toString(), status, attempts,
        }));
        res.on('error', (e) => reject(e));
      });
      const retry = (why) => {
        if (remaining > 0) run(current, redirects, remaining - 1);
        else reject(new Error(`公开源读取失败（${why}）：${current}`));
      };
      req.on('timeout', () => { req.destroy(); retry('超时'); });
      req.on('error', () => retry('网络错误'));
      if (method === 'POST') req.write(formBody);
      req.end();
    };
    run(target, 0, cfg.retries);
  });
}

function pick(raw, ...keys) {
  for (const k of keys) {
    if (raw[k] !== undefined && raw[k] !== null && raw[k] !== '') return raw[k];
  }
  return null;
}

function toNumber(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (v === null || v === undefined) return null;
  let s = String(v).replace(/[¥￥,\s元]/g, '');
  const wan = /万$/.test(s);
  if (wan) s = s.replace(/万$/, '');
  const n = Number(s);
  if (!Number.isFinite(n)) return null;
  return wan ? n * 10000 : n;
}

function stripTags(s) {
  return String(s).replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
}

/** 单条公告字段归一化：兼容常见 snake_case / camelCase / 中文列名 */
function normalizeNotice(raw, baseUrl) {
  if (!raw || typeof raw !== 'object') return null;
  const title = stripTags(pick(raw, 'title', 'name', 'project_name', 'projectName',
    '公告标题', '标题', '项目名称', 'projectTitle') || '');
  if (!title) return null;
  const link = pick(raw, 'source_url', 'sourceUrl', 'url', 'link', 'href', 'detail_url',
    'detailUrl', '链接', '详情链接');
  let source_url = null;
  if (link) {
    try { source_url = new URL(String(link), baseUrl || undefined).toString(); }
    catch (_) { source_url = String(link); }
  }
  const deadline = pick(raw, 'deadline', 'deadline_date', 'bid_deadline', 'bidDeadline',
    '截止日期', '投标截止时间');
  const publish = pick(raw, 'publish_date', 'publishDate', 'published_at', 'notice_date',
    '发布日期', '公告日期');
  return {
    title,
    platform: String(pick(raw, 'platform', 'site', 'source', '平台', '交易平台') || '').trim(),
    region: String(pick(raw, 'region', 'area', 'district', '地区', '区域') || '').trim(),
    procurement_method: String(pick(raw, 'procurement_method', 'procurementMethod', '采购方式') || '').trim(),
    eval_method: String(pick(raw, 'eval_method', 'evalMethod', '评标办法') || '').trim(),
    budget: toNumber(pick(raw, 'budget', 'budget_amount', 'budgetAmount', 'control_price',
      '预算', '金额', '控制价')),
    deadline: deadline ? String(deadline).slice(0, 10) : null,
    publish_date: publish ? String(publish).slice(0, 10) : null,
    notice_no: String(pick(raw, 'notice_no', 'noticeNo', 'code', '编号', '公告编号') || '').trim() || null,
    source_url,
  };
}

/** 从常见 JSON 结构中提取公告数组；只认数组，避免把单个详情对象误当列表 */
function jsonNoticeArray(parsed) {
  if (Array.isArray(parsed)) return parsed;
  if (!parsed || typeof parsed !== 'object') return [];
  for (const k of ['notices', 'items', 'data', 'results', 'list', 'rows', 'records', 'content']) {
    const v = parsed[k];
    if (Array.isArray(v)) return v;
    if (v && typeof v === 'object') {
      const inner = jsonNoticeArray(v);
      if (inner.length) return inner;
    }
  }
  return [];
}

function parseHtmlNotices(text, baseUrl) {
  const out = [];
  const ldRe = /<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = ldRe.exec(text))) {
    try {
      for (const raw of jsonNoticeArray(JSON.parse(m[1]))) {
        const n = normalizeNotice(raw, baseUrl);
        if (n) out.push(n);
      }
    } catch (_) { /* 忽略非 JSON-LD 片段 */ }
  }
  const aRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  while ((m = aRe.exec(text))) {
    const attrs = m[1];
    if (!/data-notice|class=["'][^"']*notice/i.test(attrs)) continue;
    const href = /href=["']([^"']+)["']/i.exec(attrs);
    const n = normalizeNotice({ title: stripTags(m[2]), href: href ? href[1] : null }, baseUrl);
    if (n && n.title) out.push(n);
  }
  return out;
}

/** 解析公开源正文为公告数组（JSON 或结构化 HTML 列表，最多 200 条） */
function parsePublicNotices(text, { contentType = '', baseUrl = '' } = {}) {
  const body = String(text || '').trim();
  if (!body) return [];
  let list = [];
  const looksJson = /json/i.test(contentType) || body.startsWith('{') || body.startsWith('[');
  if (looksJson) {
    try { list = jsonNoticeArray(JSON.parse(body)); }
    catch (_) { list = []; }
  }
  if (!list.length && /<[a-z]/i.test(body)) list = parseHtmlNotices(body, baseUrl);
  const seen = new Set();
  return list.map((r) => normalizeNotice(r, baseUrl))
    .filter((n) => {
      if (!n || !n.title) return false;
      const k = n.title + '|' + (n.source_url || '') + '|' + (n.notice_no || '');
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    })
    .slice(0, 200);
}

/**
 * 领域层入口：按规则 source_url 拉取并解析公告。
 * - 命中「列表型」站点适配器（如省级官方聚合平台列表）：列表条目 → 逐条取官方公开详情片段 → 归一化；
 *   单条详情失败不拖垮整批，保留列表级字段并标记 detail_status；
 * - 命中「详情型」站点适配器（如合肥 ggzy 详情页）：直接结构化解析；
 * - 否则回落通用 JSON/HTML 解析。
 */
async function fetchRuleNotices(rule, options = {}) {
  const r = await fetchPublicSource(rule.source_url, options);
  const adapter = selectSiteAdapter(rule.source_url, rule.site_adapter);
  if (adapter && typeof adapter.list === 'function') {
    let entries = [];
    try { entries = adapter.list(r.body, { url: r.finalUrl, contentType: r.contentType }) || []; }
    catch (_) { entries = []; }
    if (entries.length) {
      const cap = Math.max(1, Math.min(50, Number(options.maxItems) || DEFAULT_MAX_LIST_ITEMS));
      const picked = entries.slice(0, cap);
      const notices = [];
      for (const item of picked) {
        let detail = null;
        let detailStatus = 'none';
        let detailError = null;
        const spec = typeof adapter.detailRequest === 'function'
          ? adapter.detailRequest(item, { url: item.source_url || r.finalUrl }) : null;
        if (spec) {
          try {
            const dr = await fetchPublicSource(spec.url, {
              timeoutMs: options.detailTimeoutMs || options.timeoutMs,
              retries: options.detailRetries !== undefined ? options.detailRetries : 1,
              method: spec.method || 'POST', form: spec.form || {},
            });
            let parsed = [];
            try { parsed = adapter.parse(dr.body, { url: dr.finalUrl, contentType: dr.contentType }) || []; }
            catch (_) { parsed = []; }
            if (parsed.length) { detail = parsed[0]; detailStatus = 'ok'; }
            else detailStatus = 'parse_zero';
          } catch (e) {
            detailStatus = e && e.code === 'SOURCE_BLOCKED' ? 'blocked' : 'failed';
            detailError = String((e && e.message) || e).slice(0, 200);
          }
        }
        const merged = {
          ...item,
          ...(detail || {}),
          // 列表级元数据优先：列表已给出标题/地区/平台/发布日期/原文类型，详情只补字段
          title: item.title || (detail && detail.title) || '',
          region: item.region || (detail && detail.region) || '',
          platform: item.platform || (detail && detail.platform) || '',
          publish_date: item.publish_date || (detail && detail.publish_date) || null,
          notice_type: item.notice_type || (detail && detail.notice_type) || 'tender',
          source_url: (detail && detail.original_url) || item.source_url || r.finalUrl,
          list_url: item.source_url || r.finalUrl,
          channel: item.channel || null,
          detail_status: detailStatus,
          parse_confidence: detail ? (detail.parse_confidence || 0.6) : 0.4,
          source: 'site_adapter:' + adapter.id,
        };
        if (detailError) merged.detail_error = detailError;
        delete merged.original_url;
        delete merged.list_channel;
        delete merged.detail_url;
        notices.push(merged);
      }
      return notices;
    }
  }
  if (adapter) {
    let parsed = [];
    try { parsed = adapter.parse(r.body, { url: r.finalUrl, contentType: r.contentType }) || []; }
    catch (_) { parsed = []; }
    if (parsed.length) {
      return parsed.map((n) => ({
        ...n,
        source_url: n.source_url || r.finalUrl,
        source: 'site_adapter:' + adapter.id,
      }));
    }
    // 适配器未解析出公告：继续尝试通用解析；仍为 0 条时由 harvest 层判为 degraded 并告警
  }
  return parsePublicNotices(r.body, { contentType: r.contentType, baseUrl: r.finalUrl })
    .map((n) => ({ ...n, source: 'public_url' }));
}

module.exports = {
  DEFAULTS, DEFAULT_MAX_LIST_ITEMS, fetchPublicSource, parsePublicNotices, normalizeNotice, fetchRuleNotices,
  selectSiteAdapter, SITE_ADAPTERS,
};
