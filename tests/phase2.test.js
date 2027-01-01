'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DomainService } = require('../packages/domain/src');
const { ERROR_CODES } = require('../packages/shared/src');
const { createServer } = require('../apps/api/src/server');
const { approveAll, approver } = require('./helpers');
const { matchKeywords, scoreOpportunity, evaluateCaGate } = require('../packages/domain/src/radar');
const { generateSectionContent } = require('../packages/domain/src/compilation');

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'abs-p2-'));
const admin = { id: 'usr_admin', role: 'admin' };

test('关键词矩阵与噪声过滤：广告制作类命中、投放/媒体类排除', () => {
  const good = matchKeywords('年度广告物料及条幅、名片、标牌采购');
  assert.equal(good.isAdProduction, true);
  assert.ok(good.categories.includes('material') && good.categories.includes('banner'));
  const noise = matchKeywords('户外媒体广告投放与网络推广服务');
  assert.equal(noise.isAdProduction, false);
  assert.ok(noise.excluded.includes('广告投放') && noise.excluded.includes('网络推广'));
});

test('两层筛选评分卡：商务谈判+综合评分+一梯队 → S 级', () => {
  const s = scoreOpportunity({
    title: '2026年度广告物料及条幅采购', platform: '合肥优质采', region: '安徽合肥',
    procurement_method: '商务谈判', eval_method: '综合评分', budget: 1200000,
  });
  assert.equal(s.grade, 'S');
  assert.equal(s.tier, 1);
  assert.equal(s.breakdown.procurement_method, 30);
  assert.equal(s.breakdown.eval_method, 30);
  const c = scoreOpportunity({
    title: '单页印刷采购', platform: '中国政府采购网', region: '其他',
    procurement_method: '公开招标', eval_method: '最低评标价', budget: 20000,
  });
  assert.equal(c.grade, 'C');
});

test('CA 五道门禁：已持有合肥优质采 CA 直接免办；新平台需五门禁全通过', () => {
  const own = evaluateCaGate({ platform: '合肥优质采', title: '广告物料采购' }, { hasHefeiYouzhicai: true });
  assert.equal(own.should_apply, false);
  assert.equal(own.existing_ca, true);
  const pass = evaluateCaGate({
    platform: '江苏公共资源交易中心', title: '标牌采购', qualification_ok: true,
    procurement_method: '竞争性谈判', eval_method: '综合评分',
    win_probability: 0.6, win_threshold: 0.4, budget: 1000000, gross_margin: 0.2, ca_cost: 3000,
    days_to_deadline: 20, ca_lead_days: 7,
  }, { hasHefeiYouzhicai: false });
  assert.equal(pass.should_apply, true);
  const fail = evaluateCaGate({
    platform: '江苏公共资源交易中心', title: '标牌采购', qualification_ok: false,
    procurement_method: '公开招标', eval_method: '最低评标价',
    win_probability: 0.2, win_threshold: 0.4, budget: 100000, gross_margin: 0.05, ca_cost: 3000,
    days_to_deadline: 3, ca_lead_days: 7,
  }, { hasHefeiYouzhicai: false });
  assert.equal(fail.should_apply, false);
  assert.ok(fail.reason.includes('qualification'));
});

test('公司资料库 7 张表：来源必填、过期证据禁引、总览统计', () => {
  const d = new DomainService(tmpDir());
  assert.throws(() => d.addCompanyRecord({ orgId: 'org_demo', table: 'company_qualification',
    data: { name: '营业执照' }, actor: admin }), (e) => e.code === ERROR_CODES.INVALID_ARGUMENT);
  const valid = d.addCompanyRecord({ orgId: 'org_demo', table: 'company_qualification',
    data: { name: '营业执照', cert_no: '91340100XXXX', valid_until: '2099-01-01' },
    sourceFile: '营业执照.pdf', sourcePage: 1, actor: admin });
  const expired = d.addCompanyRecord({ orgId: 'org_demo', table: 'company_qualification',
    data: { name: '旧资质', valid_until: '2020-01-01' }, sourceFile: '旧资质.pdf', sourcePage: 2, actor: admin });
  assert.equal(valid.status, 'active');
  assert.equal(expired.status, 'expired');
  assert.equal(d.listCompanyRecords('org_demo', 'company_qualification', admin).length, 1);
  assert.equal(d.listCompanyRecords('org_demo', 'company_qualification', admin, { includeExpired: true }).length, 2);
  assert.throws(() => d.assertCitableEvidence('org_demo', 'company_qualification', expired.id, admin),
    (e) => e.code === ERROR_CODES.INVALID_STATE);
  const cite = d.assertCitableEvidence('org_demo', 'company_qualification', valid.id, admin);
  assert.equal(cite.source_file, '营业执照.pdf');
  const ov = d.companyOverview('org_demo', admin);
  assert.equal(ov.tables.company_qualification.active, 1);
  assert.equal(Object.keys(ov.tables).length, 7);
});

test('智能编制严格引用模式：无证据不编造、有证据带来源引用、只结构模式', () => {
  const d = new DomainService(tmpDir());
  const p = d.createProject({ orgId: 'org_demo', name: 'P', actor: admin });
  const none = d.generateSection({ orgId: 'org_demo', projectId: p.id, chapter: '业绩响应', mode: 'strict', actor: admin });
  assert.equal(none.generation_status, 'needs_evidence');
  assert.equal(none.citations.length, 0);
  assert.ok(none.risks.length > 0);
  const ev = d.addCompanyRecord({ orgId: 'org_demo', table: 'company_performance',
    data: { project_name: '某政府条幅采购', amount: 280000, contract_date: '2025-06-01' },
    sourceFile: '合同扫描件.pdf', sourcePage: 3, actor: admin });
  const withEv = d.generateSection({ orgId: 'org_demo', projectId: p.id, chapter: '业绩响应',
    mode: 'strict', evidenceIds: [ev.id], actor: admin });
  assert.equal(withEv.generation_status, 'draft');
  assert.equal(withEv.citations.length, 1);
  assert.ok(withEv.body.includes('合同扫描件.pdf'));
  const skel = generateSectionContent({ chapter: '实施方案', mode: 'skeleton' });
  assert.equal(skel.generation_status, 'skeleton');
  assert.equal(skel.citations.length, 0);
});

test('5 级人工审批流：顺序执行、驳回终止、项目独立、角色权限隔离', () => {
  const d = new DomainService(tmpDir());
  const p1 = d.createProject({ orgId: 'org_demo', name: 'P1', actor: admin });
  const p2 = d.createProject({ orgId: 'org_demo', name: 'P2', actor: admin });
  d.initApproval('org_demo', p1.id, admin);
  const a2 = d.initApproval('org_demo', p2.id, admin);
  assert.equal(a2.steps.length, 5);
  // 禁止跳级
  assert.throws(() => d.decideApproval('org_demo', p1.id, { step: 2, decision: 'approve' }, admin),
    (e) => e.code === ERROR_CODES.INVALID_STATE);
  // 只读角色不可审批
  assert.throws(() => d.decideApproval('org_demo', p1.id, { step: 1, decision: 'approve' }, { id: 'u', role: 'viewer' }),
    (e) => e.code === ERROR_CODES.FORBIDDEN);
  const cur = approveAll(d, 'org_demo', p1.id, admin);
  assert.equal(cur.status, 'approved');
  // 审批人分离（P0-F1）：同一审批人连续审批 / 发起人终审均被拒绝
  const p3 = d.createProject({ orgId: 'org_demo', name: 'P3', actor: admin });
  d.initApproval('org_demo', p3.id, admin);
  d.decideApproval('org_demo', p3.id, { step: 1, decision: 'approve' }, approver(admin, 0));
  assert.throws(() => d.decideApproval('org_demo', p3.id, { step: 2, decision: 'approve' }, approver(admin, 0)),
    (e) => e.code === ERROR_CODES.FORBIDDEN && /审批人分离/.test(e.message));
  d.decideApproval('org_demo', p3.id, { step: 2, decision: 'approve' }, approver(admin, 1));
  d.decideApproval('org_demo', p3.id, { step: 3, decision: 'approve' }, approver(admin, 2));
  assert.throws(() => d.decideApproval('org_demo', p3.id, { step: 4, decision: 'approve' }, admin),
    (e) => e.code === ERROR_CODES.FORBIDDEN && /发起人/.test(e.message));
  d.decideApproval('org_demo', p3.id, { step: 4, decision: 'approve' }, approver(admin, 3));
  assert.throws(() => d.decideApproval('org_demo', p3.id, { step: 5, decision: 'approve' }, approver(admin, 0)),
    (e) => e.code === ERROR_CODES.FORBIDDEN && /审批人分离/.test(e.message));
  d.decideApproval('org_demo', p3.id, { step: 5, decision: 'approve' }, approver(admin, 4));
  assert.equal(d.getApproval('org_demo', p3.id, admin).status, 'approved');
  // p2 驳回终止且不可继续，p1 不受影响
  const rej = d.decideApproval('org_demo', p2.id, { step: 1, decision: 'reject', comment: '资质不符' }, admin);
  assert.equal(rej.terminated, true);
  assert.throws(() => d.decideApproval('org_demo', p2.id, { step: 2, decision: 'approve' }, admin),
    (e) => e.code === ERROR_CODES.INVALID_STATE);
  assert.equal(d.getApproval('org_demo', p1.id, admin).status, 'approved');
});

test('Phase 2 HTTP API：商机采集评分、CA 门禁、公司资料、章节、审批与审计留痕', async () => {
  const dir = tmpDir();
  const { server } = createServer({ dataDir: dir, staticDir: path.resolve(__dirname, '../apps/web') });
  await new Promise((r) => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = { 'X-Org-Id': 'org_demo', 'X-Actor-Id': 'usr_admin', 'X-Actor-Role': 'admin', 'Content-Type': 'application/json' };
  const get = (p) => fetch(base + p, { headers }).then((r) => r.json());
  const post = (p, body) => fetch(base + p, { method: 'POST', headers, body: JSON.stringify(body || {}) }).then((r) => r.json());

  try {
    const cfg = await get('/api/v1/radar/config');
    assert.ok(cfg.data.keyword_matrix.material.includes('广告物料'));
    const opp = await post('/api/v1/opportunities', {
      title: '2026年度广告物料、条幅与标牌采购', platform: '合肥优质采', region: '安徽合肥',
      procurement_method: '竞争性谈判', eval_method: '综合评分', budget: 800000,
    });
    assert.equal(opp.code, 'OK');
    assert.equal(opp.data.grade, 'S');
    const ca = await post(`/api/v1/opportunities/${opp.data.id}/ca-evaluate`, {});
    assert.equal(ca.data.existing_ca, true);
    const rec = await post('/api/v1/company/company_qualification', {
      data: { name: '营业执照', cert_no: '91340100XXXX', valid_until: '2099-01-01' }, sourceFile: '营业执照.pdf', sourcePage: 1,
    });
    assert.equal(rec.data.status, 'active');
    const proj = await post('/api/v1/projects', { name: 'P2 项目' });
    const pid = proj.data.id;
    const sec = await post('/api/v1/sections/generate', { project_id: pid, chapter: '资格响应', mode: 'strict', evidenceIds: [rec.data.id] });
    assert.equal(sec.data.citations.length, 1);
    await post('/api/v1/approvals/init', { project_id: pid });
    const ap = await post(`/api/v1/approvals/${pid}/decide`, { step: 1, decision: 'approve' });
    assert.equal(ap.data.current_step, 2);
    const audit = await get('/api/v1/audit-logs?limit=100');
    const actions = audit.data.map((a) => a.action);
    assert.ok(actions.includes('opportunity_collect') && actions.includes('company_record_add') && actions.includes('section_generate') && actions.includes('approval_decide'));
  } finally {
    await new Promise((r) => server.close(r));
  }
});
