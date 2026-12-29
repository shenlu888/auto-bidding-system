'use strict';

/**
 * P2-4 真实公开源采集适配器回归：
 * 用本地临时 HTTP 服务模拟公开站点（无外网依赖），验证 JSON/HTML 解析、合规拒绝、
 * 站点级重试，以及「规则 source_url → 采集 → 去重评分 → 甄选 → 简报」完整链路。
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DomainService } = require('../packages/domain/src');
const { fetchPublicSource, parsePublicNotices, normalizeNotice } = require('../packages/domain/src/crawler');

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'abs-crawler-'));
const admin = { id: 'usr_admin', role: 'admin', org_id: 'org_demo' };
const ORG = 'org_demo';

let server, base, hits = { forbidden: 0, flaky: 0 };

before(async () => {
  server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    if (u.pathname === '/notices.json') {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ notices: [
        { title: '2026年度宣传物料及条幅定点采购', platform: '合肥优质采', region: '安徽合肥',
          budget: '118万', notice_no: 'PUB-001', url: '/detail/1', deadline: '2027-01-20',
          procurement_method: '竞争性谈判', eval_method: '综合评分' },
        { title: '2026年标识标牌采购公告', platform: '合肥优质采', region: '江苏南京',
          budget: 300000, notice_no: 'PUB-002', url: '/detail/2' },
        { title: '2026年度宣传物料及条幅定点采购', platform: '合肥优质采', region: '安徽合肥',
          budget: '118万', notice_no: 'PUB-001', url: '/detail/1' },
      ] }));
      return;
    }
    if (u.pathname === '/list.html') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><ul class="notice-list">'
        + '<li><a data-notice class="notice-item" href="/detail/3">2026年喷绘写真定点采购公告</a></li>'
        + '<li><a href="/other">非公告链接</a></li></ul>'
        + '<script type="application/ld+json">{"items":[{"title":"2026年名片工牌印制采购","platform":"合肥优质采","region":"安徽合肥","budget":260000,"notice_no":"PUB-004","url":"/detail/4"}]}</script>');
      return;
    }
    if (u.pathname === '/forbidden') {
      hits.forbidden++;
      res.writeHead(403); res.end('forbidden'); return;
    }
    if (u.pathname === '/flaky') {
      hits.flaky++;
      if (hits.flaky < 3) { res.writeHead(503); res.end('busy'); return; }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"data":[{"title":"2026年条幅制作服务采购","platform":"合肥优质采","region":"安徽合肥","budget":880000,"notice_no":"PUB-005"}]}');
      return;
    }
    res.writeHead(404); res.end('not found');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => { await new Promise((r) => server.close(r)); });

test('公开 JSON 归一化：金额单位、相对链接、别名与去重', () => {
  const n = normalizeNotice({ 标题: '2026年条幅采购', 预算: '118万', 交易平台: '合肥优质采',
    地区: '安徽合肥', 链接: '/detail/9', 公告编号: 'X-1' }, base + '/notices.json');
  assert.equal(n.title, '2026年条幅采购');
  assert.equal(n.budget, 1180000);
  assert.equal(n.platform, '合肥优质采');
  assert.equal(n.source_url, base + '/detail/9');
});

test('适配器解析 JSON 与结构化 HTML（含 JSON-LD），不伪造无标记链接', async () => {
  const j = await fetchPublicSource(base + '/notices.json');
  const jl = parsePublicNotices(j.body, { contentType: j.contentType, baseUrl: j.finalUrl });
  assert.equal(jl.length, 2);
  assert.equal(jl[0].source_url, base + '/detail/1');
  assert.equal(jl[0].budget, 1180000);
  assert.equal(jl[0].deadline, '2027-01-20');
  const h = await fetchPublicSource(base + '/list.html');
  const hl = parsePublicNotices(h.body, { contentType: h.contentType, baseUrl: h.finalUrl });
  assert.equal(hl.length, 2);
  assert.ok(hl.some((x) => x.title === '2026年喷绘写真定点采购公告' && x.source_url === base + '/detail/3'));
  assert.ok(hl.some((x) => x.title === '2026年名片工牌印制采购' && x.notice_no === 'PUB-004'));
  assert.ok(!hl.some((x) => x.title === '非公告链接'));
});

test('合规红线：403 直接失败且不重试；5xx 站点级重试后成功', async () => {
  const before403 = hits.forbidden;
  await assert.rejects(() => fetchPublicSource(base + '/forbidden'), /不重试/);
  assert.equal(hits.forbidden, before403 + 1);
  const r = await fetchPublicSource(base + '/flaky', { retries: 2 });
  assert.equal(r.status, 200);
  assert.equal(hits.flaky, 3);
  assert.equal(parsePublicNotices(r.body, { contentType: r.contentType })[0].notice_no, 'PUB-005');
});

test('规则 source_url 贯通采集主链：过滤/去重/评分/甄选/简报与运行留痕', async () => {
  const d = new DomainService(tmpDir());
  d.upsertCrawlRule({ orgId: ORG, name: '公开源采集', regions: ['合肥', '安徽'],
    categories: ['material', 'banner'], platforms: ['合肥优质采'], schedule_time: '08:30',
    source_url: base + '/notices.json', actor: admin });
  const hr = await d.runDailyHarvest(ORG, { date: '2026-12-29', actor: admin });
  assert.equal(hr.runs[0].new_count, 1);
  assert.equal(hr.runs[0].filtered_out, 1);
  assert.equal(hr.runs[0].duplicate_count, 0);
  const run = d.listCrawlRuns(ORG, admin)[0];
  assert.equal(run.source_kind, 'public_url');
  assert.equal(run.source_url, base + '/notices.json');
  const opp = d.listOpportunities(ORG, admin)[0];
  assert.equal(opp.notice_no, 'PUB-001');
  assert.equal(opp.source_url, base + '/detail/1');
  assert.equal(opp.budget, 1180000);
  assert.equal(d.listFeasibilityChecks(ORG, admin).length, 1);
  assert.ok(d.getLatestBrief(ORG, admin, { date: '2026-12-29' }));
  const again = await d.runDailyHarvest(ORG, { date: '2026-12-29', actor: admin });
  assert.equal(again.runs[0].skipped, true);
});

test('未配置 source_url 时保持本地演示源行为（回归）', async () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'crawl_sources.json'), JSON.stringify({
    baseline_date: '2026-12-29', cycle_days: 7,
    notices: [{ title: '2026年宣传物料采购', platform: '合肥优质采', region: '安徽合肥',
      budget: 900000, notice_no: 'LOCAL-1', day_offset: 0, deadline_offset_days: 20 }],
  }), 'utf8');
  const d = new DomainService(dir);
  d.upsertCrawlRule({ orgId: ORG, name: '本地演示源', regions: ['合肥'],
    categories: ['material'], platforms: ['合肥优质采'], schedule_time: '08:30', actor: admin });
  const hr = await d.runDailyHarvest(ORG, { date: '2026-12-29', actor: admin });
  assert.equal(hr.runs[0].new_count, 1);
  assert.equal(d.listCrawlRuns(ORG, admin)[0].source_kind, 'demo_source');
});
