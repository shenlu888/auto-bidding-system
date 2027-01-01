'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DomainService } = require('../packages/domain/src');
const { ERROR_CODES } = require('../packages/shared/src');
const { createServer } = require('../apps/api/src/server');
const { approveAll, approver, APPROVER_IDS } = require('./helpers');

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'abs-p3-'));
const admin = { id: 'usr_admin', role: 'admin', org_id: 'org_demo' };

function setupQuoteBasis(d) {
  d.addCompanyRecord({ orgId: 'org_demo', table: 'company_material_cost',
    data: { material_name: '喷绘布', spec: '520g', unit: '平方米', unit_cost: 18 },
    sourceFile: '材料采购单.pdf', sourcePage: 1, actor: admin });
  d.addCompanyRecord({ orgId: 'org_demo', table: 'company_price_history',
    data: { item_name: '喷绘布', unit: '平方米', unit_price: 35, year: '2025' },
    sourceFile: '历史报价单.pdf', sourcePage: 2, actor: admin });
}

/** 走完 9 项递交门禁前置链路：冻结报价 → 证据章节确认 → 检查复核 → 正式导出 */
function completeSubmissionChain(d, projectId) {
  const rec = d.addCompanyRecord({ orgId: 'org_demo', table: 'company_material_cost',
    data: { material_name: '喷绘布', spec: '520g', unit: '平方米', unit_cost: 18 },
    sourceFile: '材料采购单.pdf', sourcePage: 1, actor: admin });
  const q = d.estimateQuote({ orgId: 'org_demo', projectId,
    items: [{ name: '喷绘布', spec_craft: '520g', qty: 10, unit: '平方米', unit_cost: 18 }], actor: admin });
  d.confirmQuote('org_demo', d.finalizeQuote('org_demo', q.id, {}, admin).id, admin);
  d.freezeQuote('org_demo', q.id, admin);
  const el = d.addElement({ orgId: 'org_demo', projectId, kind: 'qualification', title: '具备有效营业执照', actor: admin });
  d.confirmElement('org_demo', el.id, 'approve', admin);
  const sec = d.generateSection({ orgId: 'org_demo', projectId, chapter: '资格响应', mode: 'strict',
    evidenceIds: [rec.id], actor: admin });
  d.reviewSection('org_demo', sec.id, 'confirm', admin);
  const chk = d.runPreExportCheck('org_demo', { projectId }, admin);
  d.reviewCheckReport('org_demo', chk.id, { decision: 'approve' }, admin);
  const exp = d.buildExportPackage('org_demo', { projectId }, admin);
  d.exportExportPackage('org_demo', exp.id, { confirm_code: 'EXP-P3-001' }, admin);
  return { rec, q, sec, chk, exp };
}

test('报价测算器：建议单价=成本×(1+毛利率)、历史区间、下浮率、来源可追溯、附加费', () => {
  const d = new DomainService(tmpDir());
  setupQuoteBasis(d);
  const p = d.createProject({ orgId: 'org_demo', name: '广告物料采购', actor: admin });
  const q = d.estimateQuote({
    orgId: 'org_demo', projectId: p.id, target_margin: 0.3, tax_rate: 0.13,
    items: [{ name: '喷绘布', spec_craft: '520g', qty: 10, unit: '平方米', unit_cost: 18 }],
    extra_fees: [
      { type: 'installation', label: '安装费', rate: 0.1 },
      { type: 'delivery', label: '配送费', rate: 0.05 },
      { type: 'sampling', label: '打样费', amount: 200 },
    ],
    actor: admin,
  });
  assert.equal(q.status, 'calculating');
  assert.equal(q.formula_version, 'pricing_v2');
  assert.equal(q.lines[0].suggested_unit_price, 23.4);
  assert.equal(q.lines[0].base_unit_price, 35);
  assert.equal(q.lines[0].discount_suggestion, 0.33);
  assert.deepEqual(q.lines[0].price_range, [19.89, 40.25]);
  assert.equal(q.lines[0].quoted_unit_price, 23.4);
  assert.equal(q.lines[0].subtotal, 234);
  assert.ok(q.lines[0].basis_sources.some((s) => s.source_file === '材料采购单.pdf'));
  assert.ok(q.lines[0].basis_sources.some((s) => s.source_file === '历史报价单.pdf'));
  assert.equal(q.extra_fee_items.length, 3);
  assert.equal(q.extra_fee_items[2].amount, 200);
  assert.equal(q.material_subtotal, 234);
  assert.equal(q.fee_subtotal, 235.1);
  assert.equal(q.subtotal, 469.1);
  assert.equal(q.tax, 60.98);
  assert.equal(q.total, 530.08);
  assert.equal(q.checks.arithmetic_ok, true);
  assert.equal(q.flags.has_blocking, false);
});

test('年度框架下浮率模式与阻断级校验（单价限价/预算/漏项）', () => {
  const d = new DomainService(tmpDir());
  setupQuoteBasis(d);
  const p = d.createProject({ orgId: 'org_demo', name: '年度框架', actor: admin });
  const fw = d.estimateQuote({
    orgId: 'org_demo', projectId: p.id, mode: 'framework_discount', framework_discount: 0.9,
    items: [{ name: '喷绘布', spec_craft: '520g', qty: 10, unit: '平方米', unit_cost: 18 }],
    actor: admin,
  });
  assert.equal(fw.lines[0].suggested_unit_price, 31.5); // 历史均价 35 × 0.9

  const limit = d.estimateQuote({
    orgId: 'org_demo', projectId: p.id, unit_limit: 20,
    items: [{ name: '喷绘布', spec_craft: '520g', qty: 10, unit: '平方米', unit_cost: 18 }],
    actor: admin,
  });
  assert.equal(limit.flags.over_unit_limit, true);
  assert.equal(limit.flags.has_blocking, true);
  assert.ok(limit.warnings.some((w) => w.code === 'OVER_UNIT_LIMIT'));
  assert.throws(() => d.finalizeQuote('org_demo', limit.id, {}, admin),
    (e) => e.code === ERROR_CODES.INVALID_STATE && e.message.includes('阻断级'));

  const budget = d.estimateQuote({
    orgId: 'org_demo', projectId: p.id, budget_limit: 100,
    items: [{ name: '喷绘布', spec_craft: '520g', qty: 10, unit: '平方米', unit_cost: 18 }],
    actor: admin,
  });
  assert.equal(budget.flags.over_budget, true);
  assert.ok(budget.warnings.some((w) => w.code === 'OVER_BUDGET'));

  const missing = d.estimateQuote({
    orgId: 'org_demo', projectId: p.id,
    items: [{ name: '条幅' }], actor: admin,
  });
  assert.equal(missing.flags.missing_items, true);
  assert.ok(missing.warnings.some((w) => w.code === 'MISSING_FIELDS'));
});

test('人工定稿报价 → 提交审批流第 2 步 → 确认冻结', () => {
  const d = new DomainService(tmpDir());
  setupQuoteBasis(d);
  const p = d.createProject({ orgId: 'org_demo', name: '报价定稿', actor: admin });
  const q = d.estimateQuote({
    orgId: 'org_demo', projectId: p.id, target_margin: 0.3,
    items: [{ name: '喷绘布', spec_craft: '520g', qty: 10, unit: '平方米', unit_cost: 18 }],
    actor: admin,
  });
  const fin = d.finalizeQuote('org_demo', q.id,
    { lines: [{ item_name: '喷绘布', quoted_unit_price: 25 }], note: '授权人定稿' }, admin);
  assert.equal(fin.status, 'pending_review');
  assert.equal(fin.review_status, 'pending_review');
  assert.equal(fin.reviewer, admin.id);
  assert.equal(fin.lines[0].quoted_unit_price, 25);
  assert.equal(fin.lines[0].subtotal, 250);
  assert.equal(fin.subtotal, 250);
  assert.equal(fin.total, 282.5);
  // 越权定稿拦截
  const q2 = d.estimateQuote({
    orgId: 'org_demo', projectId: p.id,
    items: [{ name: '喷绘布', spec_craft: '520g', qty: 1, unit: '平方米', unit_cost: 18 }], actor: admin,
  });
  assert.throws(() => d.finalizeQuote('org_demo', q2.id, {}, { id: 'u', role: 'viewer' }),
    (e) => e.code === ERROR_CODES.FORBIDDEN);
  d.confirmQuote('org_demo', fin.id, admin);
  const frozen = d.freezeQuote('org_demo', fin.id, admin);
  assert.equal(frozen.status, 'frozen');
});

test('决策依据卡片：优先级、CA 准入、近三年匹配业绩、风险与人工决议', () => {
  const d = new DomainService(tmpDir());
  const opp = d.collectOpportunity({ orgId: 'org_demo',
    title: '2026年度广告物料及条幅采购', platform: '合肥优质采', region: '安徽合肥',
    procurement_method: '商务谈判', eval_method: '综合评分', budget: 1200000, actor: admin });
  const p = d.createProject({ orgId: 'org_demo', name: opp.title, actor: admin });
  d.addCompanyRecord({ orgId: 'org_demo', table: 'company_performance',
    data: { project_name: '某单位年度条幅采购', amount: 380000, contract_date: '2025-06-18' },
    sourceFile: '合同扫描件.pdf', sourcePage: 3, actor: admin });
  d.addElement({ orgId: 'org_demo', projectId: p.id, kind: 'disqualification',
    title: '报价不得超过预算，否则废标', actor: admin });
  d.initApproval('org_demo', p.id, admin);
  for (let i = 1; i <= 3; i++) {
    d.decideApproval('org_demo', p.id, { step: i, decision: 'approve', comment: '同意' }, approver(admin, i - 1));
  }
  const card = d.getDecisionCard('org_demo', { projectId: p.id }, admin);
  assert.equal(card.priority_grade, 'S');
  assert.equal(card.opportunity_id, opp.id);
  assert.equal(card.matched_performance_count, 1);
  assert.ok(card.risk_warnings.some((r) => r.includes('废标红线')));
  assert.equal(card.system_recommendation, '建议放弃'); // 存在废标红线阻断风险
  assert.equal(card.human_decision.status, 'approved');
  assert.equal(card.human_decision.decided_by, APPROVER_IDS[2]);
  assert.equal(card.recommendation_note.includes('不替代'), true);
});

test('CA 台账与逐项目递交二次确认：审批第 5 级前置、防重复、留痕', () => {
  const d = new DomainService(tmpDir());
  const led = d.upsertCaLedger({ orgId: 'org_demo', platform: '合肥优质采', region: '安徽合肥',
    cost: 0, scope: '全平台', contact: 'CA 管理员', actor: admin });
  assert.equal(led.status, 'active');
  const led2 = d.upsertCaLedger({ orgId: 'org_demo', platform: '合肥优质采', region: '安徽合肥',
    cost: 300, contact: '新管理员', actor: admin });
  assert.equal(led2.id, led.id);
  assert.equal(led2.version, 2);
  assert.equal(led2.cost, 300);

  const p1 = d.createProject({ orgId: 'org_demo', name: '递交项目', actor: admin });
  d.uploadFile({ orgId: 'org_demo', projectId: p1.id, name: '招标文件.pdf', category: 'tender_doc', content: 'demo', actor: admin });
  d.initApproval('org_demo', p1.id, admin);
  assert.throws(() => d.confirmCaSubmission({ orgId: 'org_demo', projectId: p1.id, confirmCode: 'CA-001', actor: admin }),
    (e) => e.code === ERROR_CODES.INVALID_STATE);
  approveAll(d, 'org_demo', p1.id, admin);
  // 新契约：仅 5 级审批通过不足以递交；9 项门禁（冻结报价/章节/检查复核/正式导出/报名）未全绿时阻断
  assert.throws(() => d.confirmCaSubmission({ orgId: 'org_demo', projectId: p1.id, confirmCode: 'CA-001', actor: admin }),
    (e) => e.code === ERROR_CODES.INVALID_STATE && e.message.includes('门禁未全绿'));
  completeSubmissionChain(d, p1.id);
  const reg = d.addRegistration({ orgId: 'org_demo', projectId: p1.id, deposit_amount: 0, actor: admin });
  d.transitionRegistration('org_demo', reg.id, 'registered', {}, admin);
  const sub = d.confirmCaSubmission({ orgId: 'org_demo', projectId: p1.id,
    confirmCode: 'CA-2026-001', note: '授权人线下递交', actor: admin });
  assert.equal(sub.status, 'confirmed');
  assert.equal(sub.approval_step, 5);
  assert.equal(sub.confirmed_by, admin.id);
  assert.ok(sub.compliance_note.includes('不云端托管'));
  assert.throws(() => d.confirmCaSubmission({ orgId: 'org_demo', projectId: p1.id, confirmCode: 'CA-002', actor: admin }),
    (e) => e.code === ERROR_CODES.INVALID_STATE);
  assert.ok(d.listAudit('org_demo', admin).some((l) => l.action === 'ca_submission_confirm'));
});

test('报名/保证金/回执台账与开标提醒、唱标辅助对照', () => {
  const d = new DomainService(tmpDir());
  setupQuoteBasis(d);
  const p = d.createProject({ orgId: 'org_demo', name: '开标项目', actor: admin });
  const q = d.estimateQuote({ orgId: 'org_demo', projectId: p.id,
    items: [{ name: '喷绘布', spec_craft: '520g', qty: 10, unit: '平方米', unit_cost: 18 }], actor: admin });
  d.confirmQuote('org_demo', d.finalizeQuote('org_demo', q.id, {}, admin).id, admin);
  d.freezeQuote('org_demo', q.id, admin);

  const reg = d.addRegistration({ orgId: 'org_demo', projectId: p.id, deposit_amount: 5000, actor: admin });
  assert.equal(reg.status, 'pending');
  assert.throws(() => d.transitionRegistration('org_demo', reg.id, 'deposit_returned', {}, admin),
    (e) => e.code === ERROR_CODES.INVALID_STATE);
  d.transitionRegistration('org_demo', reg.id, 'registered', { receiptNo: 'REG-001' }, admin);
  d.transitionRegistration('org_demo', reg.id, 'deposit_paid', {}, admin);
  const done = d.transitionRegistration('org_demo', reg.id, 'deposit_returned', {}, admin);
  assert.equal(done.deposit_status, 'paid');
  assert.equal(done.deposit_return_status, 'returned');
  assert.equal(done.receipt_no, 'REG-001');

  const future = new Date(Date.now() + 2 * 86400000).toISOString();
  const opn = d.scheduleBidOpening({ orgId: 'org_demo', projectId: p.id,
    openingAt: future, remindDaysBefore: 3, actor: admin });
  const due = d.getDueReminders('org_demo', admin);
  assert.equal(due.length, 1);
  assert.equal(due[0].id, opn.id);
  assert.equal(due[0].overdue, false);

  const compared = d.recordBidComparison('org_demo', opn.id, {
    competitors: [{ bidder: 'A广告', price: 200 }, { bidder: 'B广告', price: 600 }],
  }, admin);
  assert.equal(compared.status, 'completed');
  assert.equal(compared.comparison.our_quote_id, q.id);
  assert.equal(compared.comparison.our_price, q.total);
  assert.equal(compared.comparison.price_rank, 2);
  assert.equal(compared.comparison.lowest_price, 200);
  assert.ok(compared.comparison.system_note.includes('不自动判定中标'));
});

test('Phase 3 HTTP API：报价测算/定稿、决策卡片、CA 递交、报名与开标 + 权限隔离', async () => {
  const dir = tmpDir();
  const { server } = createServer({ dataDir: dir, staticDir: path.resolve(__dirname, '../apps/web') });
  await new Promise((r) => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = { 'X-Org-Id': 'org_demo', 'X-Actor-Id': 'usr_admin', 'X-Actor-Role': 'admin', 'Content-Type': 'application/json' };
  const viewerHeaders = { ...headers, 'X-Actor-Id': 'usr_viewer', 'X-Actor-Role': 'viewer' };
  const get = (p, h = headers) => fetch(base + p, { headers: h }).then((r) => r.json());
  const post = (p, body, h = headers) => fetch(base + p, { method: 'POST', headers: h, body: JSON.stringify(body || {}) }).then((r) => r.json());

  try {
    const proj = await post('/api/v1/projects', { name: 'API Phase 3 项目' });
    const pid = proj.data.id;
    await post('/api/v1/files', { project_id: pid, name: '招标文件.pdf', category: 'tender_doc', content: 'demo' });
    await post('/api/v1/ca-ledger', { platform: '合肥优质采', region: '安徽合肥', scope: '全平台' });
    const rec = await post('/api/v1/company/company_material_cost', {
      data: { material_name: '喷绘布', unit_cost: 18 }, sourceFile: '材料采购单.pdf', sourcePage: 1,
    });
    const est = await post('/api/v1/quotes/estimate', {
      project_id: pid, target_margin: 0.3,
      items: [{ name: '喷绘布', spec_craft: '520g', qty: 2, unit: '平方米', unit_cost: 18 }],
    });
    assert.equal(est.code, 'OK');
    assert.equal(est.data.lines[0].suggested_unit_price, 23.4);
    const fin = await post(`/api/v1/quotes/${est.data.id}/finalize`, { lines: [{ item_name: '喷绘布', quoted_unit_price: 25 }] });
    assert.equal(fin.data.status, 'pending_review');
    await post(`/api/v1/quotes/${fin.data.id}/confirm`, {});
    await post(`/api/v1/quotes/${fin.data.id}/freeze`, {});
    const card = await get(`/api/v1/decision-card?project_id=${pid}`);
    assert.equal(card.code, 'OK');
    assert.equal(card.data.recommendation_note.includes('不替代'), true);
    const forViewer = await post('/api/v1/quotes/estimate', {
      project_id: pid, items: [{ name: '喷绘布', spec_craft: '520g', qty: 1, unit: '平方米', unit_cost: 18 }],
    }, viewerHeaders);
    assert.equal(forViewer.code, ERROR_CODES.FORBIDDEN);

    // 招标要求确认 → 证据章节（逐条响应）→ 报名 → 5 级审批 → 检查复核 → 正式导出：满足 9 项递交门禁
    const el = await post('/api/v1/elements', { project_id: pid, kind: 'qualification', title: '具备有效营业执照' });
    await post(`/api/v1/elements/${el.data.id}/confirm`, { decision: 'approve' });
    const sec = await post('/api/v1/sections/generate', {
      project_id: pid, chapter: '资格响应', mode: 'strict', evidence_ids: [rec.data.id],
    });
    assert.equal(sec.code, 'OK');
    assert.equal((await post(`/api/v1/sections/${sec.data.id}/review`, { decision: 'confirm' })).data.status, 'confirmed');
    const reg = await post('/api/v1/registrations', { project_id: pid, deposit_amount: 1000 });
    await post(`/api/v1/registrations/${reg.data.id}/transition`, { status: 'registered' });
    await post(`/api/v1/registrations/${reg.data.id}/transition`, { status: 'deposit_paid' });
    await post('/api/v1/approvals/init', { project_id: pid });
    for (let i = 1; i <= 5; i++) {
      await post(`/api/v1/approvals/${pid}/decide`, { step: i, decision: 'approve' },
        { ...headers, 'X-Actor-Id': APPROVER_IDS[i - 1] });
    }
    const chk = await post('/api/v1/check-reports', { project_id: pid });
    assert.equal(chk.code, 'OK');
    assert.equal(chk.data.can_export, true);
    await post(`/api/v1/check-reports/${chk.data.id}/review`, { decision: 'approve' });
    const exp = await post('/api/v1/export-packages', { project_id: pid });
    assert.equal((await post(`/api/v1/export-packages/${exp.data.id}/export`, { confirm_code: 'API-EXP-001' })).data.status, 'exported');

    const sub = await post('/api/v1/ca-submissions/confirm', { project_id: pid, confirm_code: 'API-CA-001' });
    assert.equal(sub.data.status, 'confirmed');
    const opn = await post('/api/v1/bid-openings', {
      project_id: pid, opening_at: new Date(Date.now() + 86400000).toISOString(), remind_days_before: 2,
    });
    const reminders = await get('/api/v1/bid-openings/reminders');
    assert.ok(Array.isArray(reminders.data));
    const cmp = await post(`/api/v1/bid-openings/${opn.data.id}/compare`, {
      competitors: [{ bidder: 'X公司', price: 40 }],
    });
    assert.equal(cmp.data.status, 'completed');
    const dash = await get('/api/v1/dashboard');
    assert.equal(dash.data.ca_submissions, 1);
    assert.equal(dash.data.bid_openings, 1);
    const audit = await get('/api/v1/audit-logs?limit=200');
    const actions = audit.data.map((a) => a.action);
    assert.ok(['quote_estimate', 'quote_finalize', 'ca_submission_confirm', 'registration_add', 'bid_comparison_record']
      .every((a) => actions.includes(a)));
  } finally {
    await new Promise((r) => server.close(r));
  }
});
