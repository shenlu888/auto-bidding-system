'use strict';

/**
 * A2 采集通道合规化回归（Iteration 7.5）：
 * - 省级官方聚合列表（ggzy.ah.gov.cn，region=340100 合肥市）解析
 * - 省级详情片段（官方页面自身 *DetailSub 公开接口）解析
 * - 列表 → 详情片段 → 归一化公告（POST 表单、无 Cookie、串行上限）
 * - 列表被拒（403）→ 批次 blocked + 告警 SOURCE_BLOCKED + 不发简报 + 当日可重试
 * - 告警按「日期+规则+告警码」去重（occurrences 累加）
 * - 人工页面快照离线解析（0 网络请求）与路由可达
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DomainService } = require('../packages/domain/src');
const { createServer } = require('../apps/api/src/server');
const { fetchRuleNotices } = require('../packages/domain/src/crawler');
const {
  parseAhList, parseAhDetailFragment, SITE_ADAPTERS, selectSiteAdapter,
} = require('../packages/domain/src/site-adapters');
const { harvestDate } = require('../packages/domain/src/harvest');

const ORG = 'org_demo';
const admin = { id: 'usr_admin', role: 'admin', org_id: ORG };
const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'abs-a2-'));
const LIST_FIXTURE = fs.readFileSync(path.join(__dirname, 'fixtures', 'ah_zfcg_list_hf.html'), 'utf8');
const DETAIL_FIXTURE = fs.readFileSync(path.join(__dirname, 'fixtures', 'ah_zfcg_detail_fragment.html'), 'utf8');

/** 本地桩：模拟省级官方列表 + 片段接口，记录收到的请求 */
function startMock() {
  const seen = { list: 0, post: [], cookies: [] };
  let deny = false;
  let html = LIST_FIXTURE;
  const srv = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      if (req.headers.cookie) seen.cookies.push(req.headers.cookie);
      if (req.url.startsWith('/zfcg/list')) {
        seen.list++;
        if (deny) { res.writeHead(403); res.end('forbidden'); return; }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(html); return;
      }
      if (req.url.startsWith('/zfcg/newDetailSub') && req.method === 'POST') {
        seen.post.push({ body, contentType: req.headers['content-type'] || '' });
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(DETAIL_FIXTURE); return;
      }
      res.writeHead(404); res.end('not found');
    });
  });
  return new Promise((resolve) => {
    srv.listen(0, '127.0.0.1', () => resolve({
      base: `http://127.0.0.1:${srv.address().port}`,
      seen,
      setDeny(v) { deny = v; },
      setHtml(v) { html = v; },
      close: () => new Promise((r) => srv.close(r)),
    }));
  });
}

test('省级官方聚合列表（合肥市）解析出条目与地区/平台/日期/频道', () => {
  const list = parseAhList(LIST_FIXTURE, { url: 'https://ggzy.ah.gov.cn/zfcg/list?region=340100' });
  assert.ok(list.length >= 10, `应解析出 ≥10 条，实际 ${list.length}`);
  const first = list[0];
  assert.match(first.title, /公告$/);
  assert.equal(first.region, '安徽合肥');
  assert.equal(first.platform, '安徽合肥公共资源交易中心');
  assert.match(first.publish_date, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(first.channel, 'zfcg');
  assert.match(first.source_url, /^https:\/\/ggzy\.ah\.gov\.cn\/zfcg\/newDetail\?guid=/);
  assert.ok(list.every((x) => x.area_label && x.notice_type));
});

test('省级详情片段解析：编号/预算/截止/采购人/代理/原文链接', () => {
  const [n] = parseAhDetailFragment(DETAIL_FIXTURE, { url: 'https://ggzy.ah.gov.cn/zfcg/newDetailSub' });
  assert.equal(n.notice_no, '2026BBBHZ50034');
  assert.equal(n.budget, 990400);
  assert.equal(n.deadline, '2027-01-21');
  assert.equal(n.publish_date, '2026-12-31');
  assert.equal(n.tenderer, '合肥市包河区同安街道办事处');
  assert.equal(n.agency, '合肥包河公共资源交易有限公司');
  assert.equal(n.procurement_method, '公开招标');
  assert.equal(n.contact.name, '刘工');
  assert.match(n.contact.phone, /0551-/);
  assert.match(n.original_url, /^http:\/\/ggzy\.hefei\.gov\.cn\/tiaozhuan\.html\?/);
  assert.ok(n.parse_confidence >= 0.9);
});

test('适配器注册表按 host 命中省级与合肥两个通道；详情请求为官方公开片段接口', () => {
  assert.equal(selectSiteAdapter('https://ggzy.ah.gov.cn/zfcg/list?region=340100').id, 'ah-ggzy');
  assert.equal(selectSiteAdapter('https://ggzy.hefei.gov.cn/jyxx/x/y.html').id, 'hefei-ggzy');
  const ah = SITE_ADAPTERS.find((a) => a.id === 'ah-ggzy');
  assert.equal(ah.supports_list, true);
  const zfcg = ah.detailRequest({ source_url: 'https://ggzy.ah.gov.cn/zfcg/newDetail?guid=g1&bulletinNature=1' });
  assert.deepEqual(zfcg, { method: 'POST', url: 'https://ggzy.ah.gov.cn/zfcg/newDetailSub',
    form: { type: 'bulletin', bulletinNature: '1', guid: 'g1', statusGuid: '' } });
  const jsgc = ah.detailRequest({ source_url: 'https://ggzy.ah.gov.cn/jsgc/newDetail?guid=g2&tenderProjectType=1&bulletinNature=1' });
  assert.equal(jsgc.url, 'https://ggzy.ah.gov.cn/jsgc/newDetailSub');
  assert.equal(jsgc.form.type, 'tender');
  assert.equal(jsgc.form.guid, 'g2');
});

test('列表 → 详情片段展开：POST 表单携带 guid、无 Cookie、串行上限 maxItems', async () => {
  const mock = await startMock();
  try {
    const rule = { source_url: `${mock.base}/zfcg/list?region=340100`, site_adapter: 'ah-ggzy' };
    const notices = await fetchRuleNotices(rule, { maxItems: 3, retries: 0 });
    assert.equal(notices.length, 3);
    assert.equal(mock.seen.post.length, 3, '每条列表条目只应发一次详情片段请求');
    assert.ok(mock.seen.post.every((p) => /application\/x-www-form-urlencoded/.test(p.contentType)));
    assert.ok(mock.seen.post.every((p) => /guid=[0-9a-f-]{8,}/i.test(p.body)));
    assert.ok(mock.seen.post.every((p) => /type=bulletin/.test(p.body)));
    assert.equal(mock.seen.cookies.length, 0, '不得携带 Cookie');
    const n = notices[0];
    assert.equal(n.detail_status, 'ok');
    assert.equal(n.notice_no, '2026BBBHZ50034');
    assert.equal(n.budget, 990400);
    assert.equal(n.deadline, '2027-01-21');
    assert.equal(n.region, '安徽合肥');
    assert.equal(n.platform, '安徽合肥公共资源交易中心');
    assert.match(n.source_url, /^http:\/\/ggzy\.hefei\.gov\.cn\/tiaozhuan\.html\?/, '来源链接取官方原文链接');
    assert.match(n.list_url, /\/zfcg\/newDetail\?guid=/);
    assert.equal(n.source, 'site_adapter:ah-ggzy');
  } finally {
    await mock.close();
  }
});

test('列表 403：批次 blocked + 告警 SOURCE_BLOCKED + 不发简报；解除后同日重试成功；告警去重', async () => {
  const mock = await startMock();
  const d = new DomainService(tmpDir());
  try {
    d.upsertCrawlRule({ orgId: ORG, name: 'A2 合规通道规则', regions: ['合肥', '安徽'],
      categories: ['material', 'banner', 'card', 'sign', 'print'],
      platforms: ['安徽合肥公共资源交易中心'], schedule_time: '08:30',
      source_url: `${mock.base}/zfcg/list?region=340100`, site_adapter: 'ah-ggzy',
      actor: admin });
    const date = harvestDate();

    // 1) 站点拒绝 → blocked，不发布简报
    mock.setDeny(true);
    const r1 = await d.runDailyHarvest(ORG, { date, actor: admin });
    assert.equal(r1.runs[0].status, 'blocked');
    assert.equal(r1.runs[0].blocked, true);
    assert.equal(r1.runs[0].alert_code, 'SOURCE_BLOCKED');
    const runs1 = d.listCrawlRuns(ORG, admin, { date });
    assert.equal(runs1[0].status, 'blocked');
    assert.equal(runs1[0].http_status, 403);
    assert.equal(d.listDailyBriefs(ORG, admin).filter((b) => b.date === date).length, 0);
    const alerts1 = d.listHarvestAlerts(ORG, admin, { date });
    assert.equal(alerts1.length, 1);
    assert.equal(alerts1[0].code, 'SOURCE_BLOCKED');
    assert.equal(alerts1[0].http_status, 403);
    assert.match(alerts1[0].message, /不绕过/);

    // 2) 同日再次触发：blocked 不计入当日完成（不 skipped），告警去重累加
    const r2 = await d.runDailyHarvest(ORG, { date, actor: admin });
    assert.equal(r2.runs[0].status, 'blocked');
    assert.ok(!r2.runs[0].skipped);
    const alerts2 = d.listHarvestAlerts(ORG, admin, { date });
    assert.equal(alerts2.length, 1, '同日同规则同告警码只保留一条 open 告警');
    assert.equal(alerts2[0].occurrences, 2);

    // 3) 站点恢复：同日可重试成功，入库 10 条 → 范围/品类过滤（真实列表多为非广告制作类）
    mock.setDeny(false);
    const r3 = await d.runDailyHarvest(ORG, { date, actor: admin });
    assert.equal(r3.runs[0].status, 'completed');
    assert.equal(r3.runs[0].fetched, 10);
    assert.equal(r3.runs[0].filtered_out, 10);
    assert.equal(r3.runs[0].new_count, 0);
    assert.ok(r3.runs[0].brief_id);
    const briefs = d.listDailyBriefs(ORG, admin).filter((b) => b.date === date);
    assert.equal(briefs.length, 1);

    // 4) 已完成的当日再触发 → 幂等 skipped
    const r4 = await d.runDailyHarvest(ORG, { date, actor: admin });
    assert.equal(r4.runs[0].skipped, true);
  } finally {
    await mock.close();
  }
});

test('省级列表命中广告制作类项目：入库商机带编号/预算/截止并生成甄选与简报', async () => {
  const mock = await startMock();
  const d = new DomainService(tmpDir());
  try {
    const adList = [
      '<ul>',
      '<li class="list-item"><a href="/zfcg/newDetail?guid=ad-0001&bulletinNature=1">',
      '<span class="area m-l-25">【合肥市-包河区- 采购公告】</span>',
      '<span class="title clamp-1" title="2027年宣传物料及标识标牌制作采购项目竞争性磋商公告">2027年宣传物料及标识标牌制作采购项目竞争性磋商公告</span>',
      '</a><span class="date float-r m-r-40">2027-01-01</span></li>',
      '<li class="list-item"><a href="/zfcg/newDetail?guid=ad-0002&bulletinNature=1">',
      '<span class="area m-l-25">【合肥市-市辖区- 采购公告】</span>',
      '<span class="title clamp-1" title="2027年办公设备批量采购公告">2027年办公设备批量采购公告</span>',
      '</a><span class="date float-r m-r-40">2027-01-01</span></li>',
      '</ul>',
    ].join('');
    mock.setHtml(adList);

    d.upsertCrawlRule({ orgId: ORG, name: 'A2 广告制作类采集', regions: ['合肥', '安徽'],
      categories: ['material', 'banner', 'card', 'sign', 'print'],
      platforms: ['安徽合肥公共资源交易中心'], schedule_time: '08:30',
      conditions: { min_score: 0, min_budget: 0, max_tier: 2, min_days_to_deadline: 0 },
      source_url: `${mock.base}/zfcg/list?region=340100`, site_adapter: 'ah-ggzy',
      actor: admin });
    const date = harvestDate();
    const r = await d.runDailyHarvest(ORG, { date, actor: admin });
    assert.equal(r.runs[0].status, 'completed');
    assert.equal(r.runs[0].fetched, 2);
    assert.equal(r.runs[0].filtered_out, 1);
    assert.equal(r.runs[0].new_count, 1);
    const opps = d.store.list('opportunities', ORG);
    const opp = opps.find((o) => o.notice_no === '2026BBBHZ50034');
    assert.ok(opp, '应入库一条真实结构的商机');
    assert.equal(opp.budget, 990400);
    assert.equal(opp.deadline, '2027-01-21');
    assert.equal(opp.platform, '安徽合肥公共资源交易中心');
    assert.equal(opp.region, '安徽合肥');
    assert.match(opp.source_url, /^http:\/\/ggzy\.hefei\.gov\.cn\/tiaozhuan\.html\?/);
    assert.ok(opp.score >= 0 && opp.grade);
    const checks = d.listFeasibilityChecks(ORG, admin);
    assert.equal(checks.length, 1);
    const briefs = d.listDailyBriefs(ORG, admin).filter((b) => b.date === date);
    assert.equal(briefs.length, 1);
    assert.equal(briefs[0].stats.new_count, 1);
  } finally {
    await mock.close();
  }
});

test('人工页面快照离线解析（0 网络请求）+ API 路由可达', async () => {
  const dir = tmpDir();
  const { server } = createServer({ dataDir: dir });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const call = (method, url, body) => new Promise((resolve, reject) => {
    const raw = body ? JSON.stringify(body) : '';
    const req = http.request({ host: '127.0.0.1', port, method, path: url,
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(raw),
        'X-Org-Id': ORG, 'X-Actor-Id': 'usr_admin', 'X-Actor-Role': 'admin' } }, (res) => {
      let s = '';
      res.on('data', (c) => { s += c; });
      res.on('end', () => resolve({ status: res.statusCode, json: s ? JSON.parse(s) : null }));
    });
    req.on('error', reject);
    if (raw) req.write(raw);
    req.end();
  });
  try {
    const src = await call('GET', '/api/v1/harvest/sources');
    assert.equal(src.status, 200);
    const ids = src.json.data.map((a) => a.id);
    assert.ok(ids.includes('ah-ggzy') && ids.includes('hefei-ggzy'));

    const snap = await call('POST', '/api/v1/harvest/source-snapshots/parse', {
      html: LIST_FIXTURE, url: 'https://ggzy.ah.gov.cn/zfcg/list?region=340100',
    });
    assert.equal(snap.status, 200);
    assert.equal(snap.json.data.adapter, 'ah-ggzy');
    assert.equal(snap.json.data.mode, 'list');
    assert.equal(snap.json.data.network_requests, 0);
    assert.equal(snap.json.data.offline, true);
    assert.ok(snap.json.data.count >= 10);

    const bad = await call('POST', '/api/v1/harvest/source-snapshots/parse', { html: '  ' });
    assert.equal(bad.status, 400);
  } finally {
    await new Promise((r) => server.close(r));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
