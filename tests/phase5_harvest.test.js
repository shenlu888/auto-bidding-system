'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DomainService } = require('../packages/domain/src');
const { ERROR_CODES } = require('../packages/shared/src');
const { createServer } = require('../apps/api/src/server');
const { startDailyHarvestScheduler } = require('../apps/api/src/scheduler');
const {
  harvestDate, noticeFingerprint, matchScope, evaluateFeasibility, readLocalSource,
  DEFAULT_CONDITIONS, CATEGORY_LABELS,
} = require('../packages/domain/src/harvest');

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'abs-p5-'));
const admin = { id: 'usr_admin', role: 'admin' };
const ORG = 'org_demo';

function makeSource(dir, notices, date) {
  fs.writeFileSync(path.join(dir, 'crawl_sources.json'), JSON.stringify({
    baseline_date: date, cycle_days: 7, notices,
  }, null, 2), 'utf8');
}

function notice(over = {}) {
  return {
    title: '2026年度宣传物料及条幅定点采购', platform: '合肥优质采', region: '安徽合肥',
    procurement_method: '竞争性谈判', eval_method: '综合评分', budget: 1180000,
    notice_no: 'HF-P5-001', day_offset: 0, deadline_offset_days: 20,
    source_url: 'https://public.example.com/notices/HF-P5-001', ...over,
  };
}

function baseRule(d, over = {}) {
  return d.upsertCrawlRule({ orgId: ORG, name: '合肥及安徽 · 广告制作类每日采集',
    regions: ['合肥', '安徽'], categories: ['material', 'banner', 'sign', 'print'],
    platforms: ['合肥优质采', '安徽省公共资源交易中心', '中国政府采购网'],
    schedule_time: '08:30', conditions: { min_score: 65, min_budget: 50000, max_tier: 2, min_days_to_deadline: 3 },
    actor: admin, ...over });
}

// ---------------- 纯函数 ----------------
test('公告指纹稳定且字段敏感；按日轮换公开源可重放', () => {
  const a = notice();
  assert.equal(noticeFingerprint(a), noticeFingerprint({ ...a }));
  assert.notEqual(noticeFingerprint(a), noticeFingerprint({ ...a, notice_no: 'HF-P5-002' }));
  const dir = tmpDir();
  const date = harvestDate();
  makeSource(dir, [notice(), notice({ notice_no: 'HF-P5-002', day_offset: 1 })], date);
  assert.equal(readLocalSource(dir, date).length, 1);
  const next = new Date(new Date(date + 'T00:00:00Z').getTime() + 86400000).toISOString().slice(0, 10);
  assert.equal(readLocalSource(dir, next)[0].notice_no, 'HF-P5-002');
  assert.ok(readLocalSource(dir, date)[0].deadline);
});

test('范围甄选：区域 / 同类型品类 / 平台 / 广告制作噪声', () => {
  const rule = { regions: ['合肥', '安徽'], categories: ['material', 'banner'],
    platforms: ['合肥优质采'], conditions: DEFAULT_CONDITIONS };
  assert.equal(matchScope(notice(), rule).in_scope, true);
  const outRegion = matchScope(notice({ region: '江苏南京' }), rule);
  assert.equal(outRegion.region_ok, false);
  assert.ok(outRegion.reasons.includes('区域不在范围内'));
  const noise = matchScope(notice({ title: '户外媒体广告投放及网络推广服务' }), rule);
  assert.equal(noise.ad_production_ok, false);
  assert.equal(noise.in_scope, false);
  const otherCat = matchScope(notice({ title: '办公设备维修服务', categories: undefined }), rule);
  assert.equal(otherCat.category_ok, false);
});

test('参与可行性甄选：全通过建议参与 / 软条件不足需复核 / 硬条件失败不建议', () => {
  const rule = { regions: ['合肥', '安徽'], categories: ['material'], platforms: ['合肥优质采'],
    conditions: DEFAULT_CONDITIONS };
  const withDeadline = { ...notice(), deadline: '2027-01-20', score: 90, grade: 'S' };
  const good = evaluateFeasibility(withDeadline, rule,
    { caPlatforms: ['合肥优质采'], asOf: '2026-12-27T00:00:00Z' });
  assert.equal(good.verdict, 'recommended');
  assert.equal(good.conditions.length, 8);
  assert.ok(good.conditions.every((c) => c.passed));
  const review = evaluateFeasibility(withDeadline, rule,
    { caPlatforms: [], asOf: '2026-12-27T00:00:00Z' });
  assert.equal(review.verdict, 'review');
  assert.ok(review.soft_fail.includes('ca_ready'));
  assert.equal(review.hard_fail.length, 0);
  const bad = evaluateFeasibility({ ...withDeadline, region: '江苏南京' }, rule,
    { caPlatforms: ['合肥优质采'], asOf: '2026-12-27T00:00:00Z' });
  assert.equal(bad.verdict, 'not_recommended');
  assert.ok(bad.hard_fail.includes('region_in_scope'));
  assert.ok(bad.reasons.length > 0);
  assert.equal(bad.rule_version, 'feasibility_v1');
});

// ---------------- 领域链路 ----------------
test('按日采集：范围过滤 + 指纹去重 + 自动评分入库 + 甄选 + 简报快照', async () => {
  const dir = tmpDir();
  const d = new DomainService(dir);
  const date = harvestDate();
  baseRule(d);
  d.upsertCaLedger({ orgId: ORG, platform: '合肥优质采', region: '安徽合肥', cost: 0, actor: admin });
  makeSource(dir, [
    notice(),                                                     // 入库（合肥优质采，CA 就绪）
    notice(),                                                     // 同批次重复 → 去重
    notice({ title: '户外媒体广告投放及网络推广服务', notice_no: 'HF-P5-002' }), // 噪声 → 过滤
    notice({ region: '江苏南京', notice_no: 'HF-P5-003' }),          // 区域外 → 过滤
    notice({ title: '园区导视系统及标牌制作', platform: '安徽省公共资源交易中心',
      notice_no: 'AH-P5-004', budget: 460000, deadline_offset_days: 12 }),   // 入库（无 CA 台账 → 需复核）
  ], date);

  const r = await d.runDailyHarvest(ORG, { date, actor: admin });
  assert.equal(r.date, date);
  assert.equal(r.runs.length, 1);
  const run = r.runs[0];
  assert.equal(run.fetched, 5);
  assert.equal(run.new_count, 2);
  assert.equal(run.duplicate_count, 1);
  assert.equal(run.filtered_out, 2);

  const opps = d.listOpportunities(ORG, admin);
  assert.equal(opps.length, 2);
  assert.ok(opps.every((o) => o.status === 'pooled' && o.notice_fingerprint && o.crawl_date === date));
  assert.ok(opps.every((o) => o.score > 0 && o.grade));

  const checks = d.listFeasibilityChecks(ORG, admin);
  assert.equal(checks.length, 2);
  assert.equal(checks.filter((f) => f.verdict === 'recommended').length, 1);
  assert.equal(checks.filter((f) => f.verdict === 'review').length, 1);

  const brief = d.getLatestBrief(ORG, admin, { date });
  assert.ok(brief);
  assert.equal(brief.brief_sha256.length, 64);
  assert.equal(brief.stats.new_count, 2);
  assert.equal(brief.recommended.length + brief.review.length + brief.not_recommended.length, 2);
  assert.equal(d.listCrawlRuns(ORG, admin, { date })[0].status, 'completed');
  const cfg = d.harvestConfig(admin);
  assert.equal(cfg.category_labels.sign, '标牌/标识/导视');
  assert.ok(cfg.platform_tiers['合肥优质采'] === 1);
});

test('按日采集幂等：同日同规则跳过，force 重跑不重复入库', async () => {
  const dir = tmpDir();
  const d = new DomainService(dir);
  const date = harvestDate();
  baseRule(d);
  makeSource(dir, [notice()], date);
  const first = await d.runDailyHarvest(ORG, { date, actor: admin });
  assert.equal(first.runs[0].new_count, 1);
  const second = await d.runDailyHarvest(ORG, { date, actor: admin });
  assert.equal(second.runs[0].skipped, true);
  assert.equal(d.listOpportunities(ORG, admin).length, 1);
  const forced = await d.runDailyHarvest(ORG, { date, force: true, actor: admin });
  assert.equal(forced.runs[0].duplicate_count, 1);
  assert.equal(forced.runs[0].new_count, 0);
  assert.equal(d.listOpportunities(ORG, admin).length, 1);
  assert.equal(d.listDailyBriefs(ORG, admin).length, 1); // 简报按天/规则只保留一份
});

test('自定义采集器注入、规则启停与人工决议留痕、权限隔离', async () => {
  const dir = tmpDir();
  const d = new DomainService(dir);
  const rule = baseRule(d);
  const picked = [];
  d.setCrawlFetcher((r, date) => { picked.push([r.id, date]); return [notice({ notice_no: 'INJ-001' })]; });
  const res = await d.runDailyHarvest(ORG, { date: harvestDate(), actor: admin });
  assert.equal(picked.length, 1);
  assert.equal(res.runs[0].new_count, 1);

  const check = d.listFeasibilityChecks(ORG, admin)[0];
  assert.equal(check.status, 'pending');
  const confirmed = d.confirmFeasibility(ORG, check.id, { decision: 'participate', note: '人工确认参与' }, admin);
  assert.equal(confirmed.status, 'confirmed');
  assert.equal(confirmed.decision, 'participate');
  assert.throws(() => d.confirmFeasibility(ORG, check.id, { decision: 'participate' }, admin),
    (e) => e.code === ERROR_CODES.INVALID_STATE);
  assert.throws(() => d.confirmFeasibility(ORG, check.id, { decision: 'unknown' }, admin),
    (e) => e.code === ERROR_CODES.INVALID_ARGUMENT);

  const paused = d.toggleCrawlRule(ORG, rule.id, false, admin);
  assert.equal(paused.status, 'paused');
  await assert.rejects(() => d.runDailyHarvest(ORG, { date: harvestDate(), actor: admin, force: true }),
    (e) => e.code === ERROR_CODES.NOT_FOUND);
  d.toggleCrawlRule(ORG, rule.id, true, admin);

  const viewer = { id: 'u_viewer', role: 'viewer' };
  await assert.rejects(() => d.runDailyHarvest(ORG, { date: harvestDate(), actor: viewer }),
    (e) => e.code === ERROR_CODES.FORBIDDEN);
  assert.throws(() => d.upsertCrawlRule({ orgId: ORG, name: 'x', actor: viewer }),
    (e) => e.code === ERROR_CODES.FORBIDDEN);
  assert.throws(() => d.confirmFeasibility(ORG, check.id, { decision: 'drop' }, viewer),
    (e) => e.code === ERROR_CODES.FORBIDDEN);
  assert.ok(d.listDailyBriefs(ORG, viewer).length >= 1);
});

test('调度器：可关闭、可停止、暴露每日时间与下次执行时间', () => {
  const d = new DomainService(tmpDir());
  const prev = process.env.HARVEST_SCHEDULER;
  process.env.HARVEST_SCHEDULER = '0';
  assert.equal(startDailyHarvestScheduler(d), null);
  if (prev === undefined) delete process.env.HARVEST_SCHEDULER; else process.env.HARVEST_SCHEDULER = prev;
  const s = startDailyHarvestScheduler(d, { log: () => {} });
  assert.ok(s && s.scheduleTime && s.nextRunAt);
  assert.equal(typeof s.stop, 'function');
  s.stop();
});

// ---------------- HTTP 端到端 ----------------
test('Phase 5 HTTP API 端到端：配置/规则/触发/简报/甄选/人工决议', async () => {
  const dir = tmpDir();
  const { server } = createServer({ dataDir: dir, staticDir: path.resolve(__dirname, '../apps/web') });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  const call = async (method, p, body) => {
    const r = await fetch(base + p, { method, headers: {
      'Content-Type': 'application/json', 'X-Org-Id': ORG, 'X-Actor-Id': 'usr_admin', 'X-Actor-Role': 'admin',
    }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, json: await r.json() };
  };
  try {
    const date = harvestDate();
    makeSource(dir, [notice()], date);
    const cfg = await call('GET', '/harvest/config');
    assert.equal(cfg.json.code, 'OK');
    assert.ok(cfg.json.data.keyword_matrix.material.length > 0);

    const cr = await call('POST', '/crawl-rules', {
      name: '合肥及安徽 · 广告制作类每日采集', regions: ['合肥', '安徽'],
      categories: ['material', 'banner'], platforms: ['合肥优质采'], schedule_time: '08:30',
      conditions: { min_score: 65, min_budget: 50000, max_tier: 2, min_days_to_deadline: 3 },
    });
    assert.equal(cr.json.code, 'OK');
    const ruleId = cr.json.data.id;
    assert.equal((await call('GET', '/crawl-rules')).json.data.length, 1);

    const trig = await call('POST', '/crawl-runs/trigger', { rule_id: ruleId, date });
    assert.equal(trig.json.code, 'OK');
    assert.equal(trig.json.data.runs[0].new_count, 1);
    assert.equal((await call('GET', '/crawl-runs?date=' + date)).json.data.length, 1);

    const brief = await call('GET', '/daily-briefs/latest?date=' + date);
    assert.equal(brief.json.code, 'OK');
    assert.equal(brief.json.data.stats.new_count, 1);
    assert.equal((await call('GET', '/daily-briefs')).json.data.length, 1);

    const checks = await call('GET', '/feasibility-checks');
    assert.equal(checks.json.data.length, 1);
    const cid = checks.json.data[0].id;
    const cf = await call('POST', `/feasibility-checks/${cid}/confirm`, { decision: 'participate', note: 'HTTP 决议' });
    assert.equal(cf.json.data.status, 'confirmed');
    assert.equal((await call('GET', '/feasibility-checks?status=pending')).json.data.length, 0);

    const dash = await call('GET', '/dashboard');
    assert.equal(dash.json.data.crawl_rules, 1);
    assert.equal(dash.json.data.today_new_opportunities, 1);
    assert.equal(dash.json.data.daily_briefs, 1);

    const tg = await call('POST', `/crawl-rules/${ruleId}/toggle`, { enabled: false });
    assert.equal(tg.json.data.status, 'paused');
    const forbidden = await fetch(base + '/crawl-runs/trigger', { method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-Role': 'viewer' }, body: '{}' });
    assert.equal((await forbidden.json()).code, ERROR_CODES.FORBIDDEN);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
