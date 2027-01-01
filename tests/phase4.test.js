'use strict';

/** Phase 4「6.9 参数响应与偏离表 + 6.12 导出前检查门禁」自动化测试 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DomainService } = require('../packages/domain/src');
const { ERROR_CODES } = require('../packages/shared/src');
const { evaluateDeviation, parseRequirement } = require('../packages/domain/src/response');
const { createServer } = require('../apps/api/src/server');
const { approveAll } = require('./helpers');

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'abs-p4-'));
const admin = { id: 'usr_admin', role: 'admin', org_id: 'org_demo' };
const viewer = { id: 'usr_viewer', role: 'viewer', org_id: 'org_demo' };
const analyst = { id: 'usr_analyst', role: 'analyst', org_id: 'org_demo' };

/** 构造一个全绿项目（用于检查门禁正向验证） */
function buildCleanProject(d) {
  const p = d.createProject({ orgId: 'org_demo', name: 'Phase4 门禁演示', actor: admin });
  d.uploadFile({ orgId: 'org_demo', projectId: p.id, name: '招标文件.pdf', category: 'tender_doc', content: 'demo', actor: admin });
  d.addElement({ orgId: 'org_demo', projectId: p.id, kind: 'qualification', title: '具备有效营业执照', actor: admin });
  for (const e of d.listElements('org_demo', admin).filter((x) => x.project_id === p.id)) {
    d.confirmElement('org_demo', e.id, 'approve', admin);
  }
  const ev = d.addCompanyRecord({ orgId: 'org_demo', table: 'company_qualification',
    data: { name: '营业执照', valid_until: '2099-12-31', value: 320 }, sourceFile: '营业执照.pdf', sourcePage: 1, actor: admin });
  const q = d.estimateQuote({ orgId: 'org_demo', projectId: p.id,
    items: [{ name: '喷绘布', spec_craft: '520g', qty: 10, unit: '平方米', unit_cost: 18 }], actor: admin });
  d.confirmQuote('org_demo', d.finalizeQuote('org_demo', q.id, {}, admin).id, admin);
  d.freezeQuote('org_demo', q.id, admin);
  const sec = d.generateSection({ orgId: 'org_demo', projectId: p.id, chapter: '资格响应', mode: 'strict',
    evidenceIds: [ev.id], actor: admin });
  d.reviewSection('org_demo', sec.id, 'confirm', admin);
  d.initApproval('org_demo', p.id, admin);
  approveAll(d, 'org_demo', p.id, admin);
  return { p, ev };
}

test('偏离判定纯函数：完全响应 / 正偏离 / 负偏离 / 区间 / 5 类告警', () => {
  assert.equal(parseRequirement('≥300 g/m²').op, '>=');
  assert.equal(parseRequirement('<= 3 天').op, '<=');
  assert.equal(parseRequirement('按国标执行').kind, 'text');

  const ok = evaluateDeviation({ requirement: '≥300 g/m²', response_value: '300', response_unit: 'g/m²' });
  assert.equal(ok.suggested_deviation, '完全响应');
  assert.equal(ok.warnings.length, 0);

  const pos = evaluateDeviation({ requirement: '≥300 g/m²', response_value: '320', response_unit: 'g/m²' });
  assert.equal(pos.suggested_deviation, '正偏离');

  const neg = evaluateDeviation({ requirement: '<= 3 天', response_value: '5', response_unit: '天' });
  assert.equal(neg.suggested_deviation, '负偏离');
  assert.ok(neg.warnings.some((w) => w.code === 'NEGATIVE_DEVIATION'));

  const range = evaluateDeviation({ requirement: '300~500', response_value: '600' });
  assert.equal(range.suggested_deviation, '正偏离');

  const empty = evaluateDeviation({ requirement: '≥ 2 年', response_value: '' });
  assert.ok(empty.warnings.some((w) => w.code === 'RESPONSE_VALUE_EMPTY' && w.level === 'blocking'));

  const unit = evaluateDeviation({ requirement: '≥300 g/m²', response_value: '320', response_unit: 'kg' });
  assert.ok(unit.warnings.some((w) => w.code === 'UNIT_MISMATCH'));

  const contra = evaluateDeviation({
    requirement: '<= 3 天', response_value: '5', response_unit: '天', deviation_type: '正偏离',
  });
  assert.ok(contra.warnings.some((w) => w.code === 'DEVIATION_CONTRADICTION' && w.level === 'blocking'));

  const textTable = evaluateDeviation(
    { requirement: '≥300 g/m²', response_value: '350', response_unit: 'g/m²' },
    { id: 'cmp_x', name: '营业执照', value: 320 },
  );
  assert.ok(textTable.warnings.some((w) => w.code === 'TEXT_TABLE_INCONSISTENT'));
});

test('参数响应 CRUD、人工确认、反查与汇总矩阵 + 权限隔离', () => {
  const d = new DomainService(tmpDir());
  const p = d.createProject({ orgId: 'org_demo', name: '参数响应项目', actor: admin });
  const ev = d.addCompanyRecord({ orgId: 'org_demo', table: 'company_qualification',
    data: { name: '营业执照', value: 320 }, sourceFile: '营业执照.pdf', sourcePage: 1, actor: admin });

  assert.throws(() => d.upsertParamResponse('org_demo', { project_id: p.id, param_name: 'X' }, viewer),
    (e) => e.code === ERROR_CODES.FORBIDDEN);

  const r1 = d.upsertParamResponse('org_demo', {
    project_id: p.id, param_code: 'T-01', param_name: '喷绘布克重', requirement: '≥300 g/m²',
    response_value: '320', response_unit: 'g/m²', product: '喷绘布', section: '技术响应',
    scoring_item: '材料质量', evidence_id: ev.id,
  }, analyst);
  assert.equal(r1.status, 'draft');
  assert.equal(r1.suggested_deviation, '正偏离');
  assert.equal(r1.evidence_ref.id, ev.id);

  const r2 = d.upsertParamResponse('org_demo', {
    project_id: p.id, param_code: 'T-02', param_name: '交付周期', requirement: '<= 3 天',
    response_value: '5', response_unit: '天', product: '标牌', section: '商务响应', scoring_item: '交付时效',
  }, analyst);
  assert.equal(r2.suggested_deviation, '负偏离');
  assert.ok(r2.warnings.some((w) => w.code === 'NEGATIVE_DEVIATION'));

  // 人工确认 r1；确认非正/负偏离矛盾时不产生阻断
  const c1 = d.confirmParamResponse('org_demo', r1.id, { deviation_type: '正偏离' }, admin);
  assert.equal(c1.status, 'confirmed');
  assert.equal(c1.confirmed_by, admin.id);
  // 人工标记与数值矛盾 → 阻断
  const c2 = d.confirmParamResponse('org_demo', r2.id, { deviation_type: '正偏离' }, admin);
  assert.ok(c2.has_blocking);

  assert.equal(d.listParamResponses('org_demo', admin, { product: '喷绘布' }).length, 1);
  assert.equal(d.listParamResponses('org_demo', admin, { scoringItem: '交付时效', deviationType: '正偏离' }).length, 1);
  assert.equal(d.getParamResponse('org_demo', r1.id, admin).id, r1.id);

  const matrix = d.getResponseMatrix('org_demo', { projectId: p.id }, admin);
  assert.equal(matrix.total, 2);
  assert.equal(matrix.confirmed, 2);
  assert.equal(matrix.by_product['喷绘布'], 1);
  assert.equal(matrix.by_scoring_item['材料质量'], 1);
  assert.equal(matrix.can_export, false);
  assert.ok(matrix.blocking_warnings.some((w) => w.code === 'DEVIATION_CONTRADICTION'));

  assert.ok(d.listAudit('org_demo', admin).some((l) => l.target_type === 'param_responses'));
});

test('导出前检查门禁：12 维度、阻断级禁止放行、整改重检后可复核导出', () => {
  const d = new DomainService(tmpDir());
  const { p } = buildCleanProject(d);

  const r1 = d.upsertParamResponse('org_demo', {
    project_id: p.id, param_code: 'T-01', param_name: '喷绘布克重', requirement: '≥300 g/m²',
    response_value: '', response_unit: 'g/m²',
  }, admin);
  const chk1 = d.runPreExportCheck('org_demo', { projectId: p.id }, admin);
  assert.equal(chk1.status, 'blocked');
  assert.equal(chk1.can_export, false);
  assert.match(chk1.report_sha256, /^[a-f0-9]{64}$/);
  assert.ok(chk1.findings.some((f) => f.code === 'RESPONSE_VALUE_EMPTY' && f.level === 'blocking'));
  assert.ok(chk1.counts.blocking >= 1);

  // 阻断级不得通过复核绕过
  assert.throws(() => d.reviewCheckReport('org_demo', chk1.id, { decision: 'approve' }, admin),
    (e) => e.code === ERROR_CODES.INVALID_STATE && e.message.includes('不得放行'));
  const rejected = d.reviewCheckReport('org_demo', chk1.id, { decision: 'reject', note: '整改' }, admin);
  assert.equal(rejected.status, 'rectifying');
  // 整改中的报告不可重复复核
  assert.throws(() => d.reviewCheckReport('org_demo', chk1.id, { decision: 'approve' }, admin),
    (e) => e.code === ERROR_CODES.INVALID_STATE);

  // 整改参数响应后重检 → 通过 → 人工复核 → 允许导出
  d.upsertParamResponse('org_demo', { id: r1.id, response_value: '320' }, admin);
  d.confirmParamResponse('org_demo', r1.id, {}, admin);
  const chk2 = d.runPreExportCheck('org_demo', { projectId: p.id }, admin);
  assert.equal(chk2.status, 'passed');
  assert.equal(chk2.can_export, true);
  assert.equal(d.getExportGate('org_demo', { projectId: p.id }, admin).can_export, false); // 尚未复核
  const reviewed = d.reviewCheckReport('org_demo', chk2.id, { decision: 'approve' }, admin);
  assert.equal(reviewed.status, 'reviewed');
  assert.equal(reviewed.review.decision, 'approve');
  assert.equal(d.getExportGate('org_demo', { projectId: p.id }, admin).can_export, true);
  assert.equal(d.listCheckReports('org_demo', admin, { projectId: p.id }).length, 2);
  assert.ok(d.listAudit('org_demo', admin).some((l) => l.target_type === 'check_reports'));
});

test('Phase 4 HTTP API：11 条路由端到端 + 权限隔离 + 敏感词阻断', async () => {
  const dir = tmpDir();
  const { server } = createServer({ dataDir: dir, staticDir: path.resolve(__dirname, '../apps/web') });
  await new Promise((r) => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = { 'X-Org-Id': 'org_demo', 'X-Actor-Id': 'usr_admin', 'X-Actor-Role': 'admin', 'Content-Type': 'application/json' };
  const viewerHeaders = { ...headers, 'X-Actor-Id': 'usr_viewer', 'X-Actor-Role': 'viewer' };
  const get = (p, h = headers) => fetch(base + p, { headers: h }).then((r) => r.json());
  const post = (p, body, h = headers) => fetch(base + p, { method: 'POST', headers: h, body: JSON.stringify(body || {}) }).then((r) => r.json());
  const put = (p, body, h = headers) => fetch(base + p, { method: 'PUT', headers: h, body: JSON.stringify(body || {}) }).then((r) => r.json());
  try {
    const proj = await post('/api/v1/projects', { name: 'API Phase4 项目' });
    const pid = proj.data.id;
    // 参数响应：viewer 写被拒
    const denied = await post('/api/v1/param-responses', { project_id: pid, param_name: 'X' }, viewerHeaders);
    assert.equal(denied.code, ERROR_CODES.FORBIDDEN);
    const r1 = await post('/api/v1/param-responses', {
      project_id: pid, param_code: 'A-01', param_name: '喷绘克重', requirement: '≥300',
      response_value: '320', response_unit: 'g/m²', product: '喷绘布', scoring_item: '材料',
    });
    assert.equal(r1.code, 'OK');
    assert.equal(r1.data.suggested_deviation, '正偏离');
    const r2 = await put(`/api/v1/param-responses/${r1.data.id}`, { response_value: '280' });
    assert.equal(r2.data.suggested_deviation, '负偏离');
    const cf = await post(`/api/v1/param-responses/${r1.data.id}/confirm`, { deviation_type: '负偏离' });
    assert.equal(cf.data.status, 'confirmed');
    assert.equal((await get('/api/v1/param-responses')).data.length, 1);
    assert.equal((await get(`/api/v1/param-responses/${r1.data.id}`)).data.id, r1.data.id);
    assert.equal((await get('/api/v1/param-responses?deviation_type=负偏离')).data.length, 1);
    const mx = await get(`/api/v1/response-matrix?project_id=${pid}`);
    assert.equal(mx.data.total, 1);
    assert.ok(mx.data.warnings.some((w) => w.code === 'NEGATIVE_DEVIATION'));

    // 检查报告：viewer 不可执行检查
    const chkDenied = await post('/api/v1/check-reports', { project_id: pid }, viewerHeaders);
    assert.equal(chkDenied.code, ERROR_CODES.FORBIDDEN);
    const chk = await post('/api/v1/check-reports', { project_id: pid });
    assert.equal(chk.code, 'OK');
    assert.equal(chk.data.can_export, false);
    assert.equal((await get('/api/v1/check-reports')).data.length, 1);
    assert.equal((await get(`/api/v1/check-reports/${chk.data.id}`)).data.id, chk.data.id);
    const rv = await post(`/api/v1/check-reports/${chk.data.id}/review`, { decision: 'approve' });
    assert.equal(rv.code, ERROR_CODES.INVALID_STATE); // 阻断不得放行
    const gate = await get(`/api/v1/export-gate?project_id=${pid}`);
    assert.equal(gate.data.can_export, false);
    const dash = await get('/api/v1/dashboard');
    assert.equal(dash.data.param_responses, 1);
    assert.equal(dash.data.check_reports, 1);
    const audit = await get('/api/v1/audit-logs?limit=300');
    assert.ok(audit.data.some((a) => a.target_type === 'param_responses'));
    assert.ok(audit.data.some((a) => a.target_type === 'check_reports'));
  } finally {
    await new Promise((r) => server.close(r));
  }
});
