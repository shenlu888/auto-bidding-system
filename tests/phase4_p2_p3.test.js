'use strict';

/** Phase 4「6.11 文件组装与导出 + 6.13 统计与管理驾驶舱」自动化测试 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DomainService } = require('../packages/domain/src');
const { ERROR_CODES } = require('../packages/shared/src');
const { createServer } = require('../apps/api/src/server');

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'abs-p4b-'));
const admin = { id: 'usr_admin', role: 'admin', org_id: 'org_demo' };
const viewer = { id: 'usr_viewer', role: 'viewer', org_id: 'org_demo' };
const analyst = { id: 'usr_analyst', role: 'analyst', org_id: 'org_demo' };

/** 构造一个 6.12 门禁全绿并已人工复核的项目 */
function buildExportReadyProject(d) {
  const p = d.createProject({ orgId: 'org_demo', name: '全绿导出项目', actor: admin });
  d.uploadFile({ orgId: 'org_demo', projectId: p.id, name: '招标文件.pdf', category: 'tender_doc', content: 'clean', actor: admin });
  d.addElement({ orgId: 'org_demo', projectId: p.id, kind: 'qualification', title: '具备有效营业执照', actor: admin });
  d.addElement({ orgId: 'org_demo', projectId: p.id, kind: 'disqualification', title: '报价不得超过预算', actor: admin });
  for (const e of d.listElements('org_demo', admin).filter((x) => x.project_id === p.id)) {
    d.confirmElement('org_demo', e.id, 'approve', admin);
  }
  const ev = d.addCompanyRecord({ orgId: 'org_demo', table: 'company_qualification',
    data: { name: '营业执照', valid_until: '2099-12-31' }, sourceFile: '营业执照.pdf', sourcePage: 1, actor: admin });
  const q = d.calculateQuote({ orgId: 'org_demo', projectId: p.id,
    items: [{ name: '条幅', qty: 10, unit_cost: 30, unit_price: 50 }], actor: admin });
  d.submitQuoteReview('org_demo', q.id, admin);
  d.confirmQuote('org_demo', q.id, admin);
  d.freezeQuote('org_demo', q.id, admin);
  const sec = d.generateSection({ orgId: 'org_demo', projectId: p.id, chapter: '资格响应', mode: 'strict',
    evidenceIds: [ev.id], actor: admin });
  d.reviewSection('org_demo', sec.id, 'confirm', admin);
  const tech = d.generateSection({ orgId: 'org_demo', projectId: p.id, chapter: '实施方案', mode: 'strict',
    evidenceIds: [ev.id], actor: admin });
  d.reviewSection('org_demo', tech.id, 'confirm', admin);
  d.initApproval('org_demo', p.id, admin);
  for (let i = 1; i <= 5; i++) d.decideApproval('org_demo', p.id, { step: i, decision: 'approve' }, admin);
  const chk = d.runPreExportCheck('org_demo', { projectId: p.id }, admin);
  assert.equal(chk.can_export, true, JSON.stringify(chk.findings));
  d.reviewCheckReport('org_demo', chk.id, { decision: 'approve' }, admin);
  return { p, ev, q, chk };
}

test('6.11 组装预览：目录树 / 四类索引 / 指纹 / 差异报告', () => {
  const d = new DomainService(tmpDir());
  const { p, ev } = buildExportReadyProject(d);
  d.upsertParamResponse('org_demo', { project_id: p.id, param_code: 'T-01', param_name: '克重',
    requirement: '≥300 g/m²', response_value: '320', response_unit: 'g/m²', evidence_id: ev.id }, admin);
  const preview = d.getAssemblyPreview('org_demo', { projectId: p.id }, admin);
  assert.equal(preview.project_id, p.id);
  assert.equal(preview.directory_tree.length, 4);
  assert.equal(preview.indexes.table_of_contents.length, preview.stats.nodes);
  assert.ok(preview.indexes.table_of_contents.length >= 5);
  assert.equal(preview.indexes.attachment_index.length, 1);
  assert.ok(preview.indexes.evidence_index.some((e) => e.evidence_id === ev.id));
  assert.equal(preview.indexes.response_list.length, 1);
  assert.equal(preview.stats.has_frozen_quote, true);
  assert.equal(preview.gate.can_export, true);
  assert.equal(typeof preview.manifest_sha256, 'string');
  assert.equal(preview.manifest_sha256.length, 64);
  assert.equal(preview.diff_report.blocking_count, 0);
});

test('6.11 导出门禁强阻断：未检查 / 阻断级 / 未复核 / 复核不得绕过', () => {
  const d = new DomainService(tmpDir());
  const p = d.createProject({ orgId: 'org_demo', name: '阻断项目', actor: admin });
  d.uploadFile({ orgId: 'org_demo', projectId: p.id, name: '招标文件.pdf', actor: admin });
  const pkg = d.buildExportPackage('org_demo', { projectId: p.id }, admin);
  assert.equal(pkg.status, 'previewed');
  assert.equal(pkg.gate.can_export, false);
  assert.equal(pkg.diff_report.missing_frozen_quote, true);
  assert.throws(() => d.exportExportPackage('org_demo', pkg.id, { confirm_code: 'C-1' }, admin),
    (e) => e.code === ERROR_CODES.INVALID_STATE && /门禁/.test(e.message));
  assert.equal(d.getExportPackage('org_demo', pkg.id, admin).status, 'previewed');

  // 即使有阻断级问题，复核也不得放行
  const chk = d.runPreExportCheck('org_demo', { projectId: p.id }, admin);
  assert.equal(chk.can_export, false);
  assert.throws(() => d.reviewCheckReport('org_demo', chk.id, { decision: 'approve' }, admin),
    (e) => e.code === ERROR_CODES.INVALID_STATE);
  assert.throws(() => d.exportExportPackage('org_demo', pkg.id, { confirm_code: 'C-1' }, admin),
    (e) => e.code === ERROR_CODES.INVALID_STATE);
});

test('6.11 全绿组装 → 二次确认导出 → 归档 + 权限隔离 + 审计留痕', () => {
  const d = new DomainService(tmpDir());
  const { p } = buildExportReadyProject(d);
  assert.throws(() => d.buildExportPackage('org_demo', { projectId: p.id }, viewer),
    (e) => e.code === ERROR_CODES.FORBIDDEN);
  assert.throws(() => d.buildExportPackage('org_demo', { projectId: p.id }, analyst),
    (e) => e.code === ERROR_CODES.FORBIDDEN);

  const pkg = d.buildExportPackage('org_demo', { projectId: p.id, note: '演示' }, admin);
  assert.equal(pkg.status, 'previewed');
  assert.equal(pkg.gate.can_export, true);
  assert.throws(() => d.exportExportPackage('org_demo', pkg.id, {}, admin),
    (e) => e.code === ERROR_CODES.INVALID_ARGUMENT);
  const exported = d.exportExportPackage('org_demo', pkg.id, { confirm_code: 'EXP-2026-001' }, admin);
  assert.equal(exported.status, 'exported');
  assert.equal(exported.confirm_code, 'EXP-2026-001');
  assert.equal(exported.export_sha256.length, 64);
  assert.match(exported.render_note, /结构化清单/);
  const archived = d.archiveExportPackage('org_demo', exported.id, admin);
  assert.equal(archived.status, 'archived');
  assert.equal(d.listExportPackages('org_demo', admin).length, 1);
  assert.ok(d.listAudit('org_demo', admin).some((l) => l.action === 'assembly_build'));
  assert.ok(d.listAudit('org_demo', admin).some((l) => l.target_type === 'export_packages'));
});

test('6.13 统计与管理驾驶舱：指标口径与四张报表（只读）', () => {
  const d = new DomainService(tmpDir());
  assert.throws(() => d.getManagementDashboard('org_demo', viewer), (e) => e.code === ERROR_CODES.FORBIDDEN);

  const { p, ev } = buildExportReadyProject(d);
  const pkg = d.buildExportPackage('org_demo', { projectId: p.id }, admin);
  d.exportExportPackage('org_demo', pkg.id, { confirm_code: 'EXP-METRICS-001' }, admin);

  // 逾期任务 + 证据过期 + 解析失败样本
  d.store.update('tasks', (d.addTask({ orgId: 'org_demo', projectId: p.id, title: '逾期核对', actor: admin }).id),
    'org_demo', { due_at: '2020-01-01T00:00:00.000Z' }, { actor: admin.id });
  d.addCompanyRecord({ orgId: 'org_demo', table: 'company_qualification',
    data: { name: '过期资质', valid_until: '2020-01-01' }, sourceFile: '过期.pdf', actor: admin });
  const failTask = d.createParseTask({ orgId: 'org_demo', projectId: p.id,
    fileId: d.listFiles('org_demo', admin)[0].id, actor: admin });
  d.executeParseTask('org_demo', failTask.id, { forceFail: true });
  d.addElement({ orgId: 'org_demo', projectId: p.id, kind: 'risk', title: '交付风险', actor: admin });
  d.upsertParamResponse('org_demo', { project_id: p.id, param_code: 'T-02', param_name: '交付周期',
    requirement: '<= 3 天', response_value: '5', response_unit: '天', evidence_id: ev.id }, admin);

  const before = JSON.stringify(d.store.state);
  const m = d.getManagementDashboard('org_demo', admin);
  assert.equal(JSON.stringify(d.store.state), before, '驾驶舱必须只读');

  assert.equal(m.kpis.project_count, 1);
  // 项目状态随流程自动推进：冻结报价 → preparing，正式导出 → exported
  assert.equal(m.kpis.stage_distribution.exported, 1);
  assert.equal(m.kpis.overdue_tasks, 1);
  assert.equal(m.kpis.parse_success_rate, 0);
  assert.equal(m.kpis.element_confirm_rate > 0, true);
  assert.equal(m.kpis.citation_rate, 100);
  assert.equal(m.kpis.quote_version_count, 1);
  assert.equal(m.kpis.export_success_rate, 100);
  assert.ok(m.kpis.retro_issue_count >= 2);
  assert.equal(m.reports.project_progress.length, 1);
  assert.ok(m.reports.project_progress[0].readiness_percent > 0);
  assert.ok(m.reports.evidence_expiry.some((e) => e.state === 'expired'));
  assert.equal(m.reports.quote_trend.length, 1);
  assert.equal(m.reports.quote_trend[0].versions, 1);
  assert.ok(Array.isArray(m.reports.risk_ranking));
  assert.ok(Array.isArray(m.reports.audit_activity));
});

test('6.11 + 6.13 HTTP API 端到端', async () => {
  const { server } = await createServer({ dataDir: tmpDir(), staticDir: path.resolve(__dirname, '../apps/web') });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  // 独立服务用独立数据目录，通过 API 构造数据
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  const call = async (method, pathname, body) => {
    const res = await fetch(base + pathname, {
      method,
      headers: { 'Content-Type': 'application/json', 'X-Org-Id': 'org_demo', 'X-Actor-Id': 'usr_admin', 'X-Actor-Role': 'admin' },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, json: await res.json() };
  };
  try {
    const p = (await call('POST', '/projects', { name: 'API 组装项目' })).json.data;
    const m0 = await call('GET', '/management-dashboard');
    assert.equal(m0.status, 200);
    assert.equal(m0.json.code, 'OK');
    assert.equal(m0.json.data.kpis.project_count, 1);
    const pv = await call('GET', `/export-packages/preview?project_id=${p.id}`);
    assert.equal(pv.status, 200);
    assert.equal(pv.json.data.gate.can_export, false);
    const built = await call('POST', '/export-packages', { project_id: p.id });
    assert.equal(built.status, 200);
    const exp = await call('POST', `/export-packages/${built.json.data.id}/export`, { confirm_code: 'EXP-API-001' });
    assert.equal(exp.json.code, ERROR_CODES.INVALID_STATE);
    assert.equal(exp.json.data, undefined);
    const list = await call('GET', '/export-packages');
    assert.equal(list.json.data.length, 1);
  } finally {
    await new Promise((r) => server.close(r));
  }
});
