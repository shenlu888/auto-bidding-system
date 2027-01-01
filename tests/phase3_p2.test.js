'use strict';

/** Phase 3 · P2「合肥优质采 CA 授权递交对接」自动化测试 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DomainService } = require('../packages/domain/src');
const { ERROR_CODES } = require('../packages/shared/src');
const { createServer } = require('../apps/api/src/server');
const { approveAll, APPROVER_IDS } = require('./helpers');

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'abs-p2-'));
const admin = { id: 'usr_admin', role: 'admin', org_id: 'org_demo' };

/** 构造一个门禁全绿的项目（走通 9 项递交前置链路：报价冻结 → 证据章节 → 报名 → 审批 → 检查复核 → 正式导出） */
function buildReadyProject(d) {
  const p = d.createProject({ orgId: 'org_demo', name: 'P2 递交演示项目', actor: admin });
  d.uploadFile({ orgId: 'org_demo', projectId: p.id, name: '招标文件.pdf', category: 'tender_doc', content: 'demo', actor: admin });
  d.upsertCaLedger({ orgId: 'org_demo', platform: '合肥优质采', region: '安徽合肥', scope: '全平台', actor: admin });
  const rec = d.addCompanyRecord({ orgId: 'org_demo', table: 'company_material_cost',
    data: { material_name: '喷绘布', unit_cost: 18 }, sourceFile: '材料采购单.pdf', sourcePage: 1, actor: admin });
  const q = d.estimateQuote({ orgId: 'org_demo', projectId: p.id,
    items: [{ name: '喷绘布', spec_craft: '520g', qty: 10, unit: '平方米', unit_cost: 18 }], actor: admin });
  d.confirmQuote('org_demo', d.finalizeQuote('org_demo', q.id, {}, admin).id, admin);
  d.freezeQuote('org_demo', q.id, admin);
  const el = d.addElement({ orgId: 'org_demo', projectId: p.id, kind: 'qualification', title: '具备有效营业执照', actor: admin });
  d.confirmElement('org_demo', el.id, 'approve', admin);
  const sec = d.generateSection({ orgId: 'org_demo', projectId: p.id, chapter: '资格响应', mode: 'strict',
    evidenceIds: [rec.id], actor: admin });
  d.reviewSection('org_demo', sec.id, 'confirm', admin);
  const reg = d.addRegistration({ orgId: 'org_demo', projectId: p.id, deposit_amount: 5000, actor: admin });
  d.transitionRegistration('org_demo', reg.id, 'registered', {}, admin);
  d.transitionRegistration('org_demo', reg.id, 'deposit_paid', {}, admin);
  d.initApproval('org_demo', p.id, admin);
  approveAll(d, 'org_demo', p.id, admin);
  const chk = d.runPreExportCheck('org_demo', { projectId: p.id }, admin);
  d.reviewCheckReport('org_demo', chk.id, { decision: 'approve' }, admin);
  const exp = d.buildExportPackage('org_demo', { projectId: p.id }, admin);
  d.exportExportPackage('org_demo', exp.id, { confirm_code: 'EXP-P2-001' }, admin);
  return p;
}

test('9 道门禁：未就绪阻断生成包，逐项给出未过原因', () => {
  const d = new DomainService(tmpDir());
  const p = d.createProject({ orgId: 'org_demo', name: '未就绪项目', actor: admin });
  const rd = d.getSubmissionReadiness('org_demo', { projectId: p.id }, admin);
  assert.equal(rd.ready, false);
  assert.equal(rd.checks.length, 9);
  assert.ok(rd.checks.filter((c) => !c.pass).length >= 7);
  assert.throws(() => d.createSubmissionPacket('org_demo', { projectId: p.id }, admin),
    (e) => e.code === ERROR_CODES.INVALID_STATE && e.message.includes('门禁未全绿'));
  assert.ok(d.listAudit('org_demo', admin).some((l) => l.action === 'submission_readiness_check'));
});

test('递交包全链路：门禁全绿 → 生成(清单+指纹+指引) → 二次确认 → 回执登记 → 复核归档', () => {
  const d = new DomainService(tmpDir());
  const p = buildReadyProject(d);
  const rd = d.getSubmissionReadiness('org_demo', { projectId: p.id }, admin);
  assert.equal(rd.ready, true, JSON.stringify(rd.checks.filter((c) => !c.pass)));
  assert.ok(rd.checks.every((c) => c.pass && c.source !== undefined));

  const pkt = d.createSubmissionPacket('org_demo', { projectId: p.id }, admin);
  assert.equal(pkt.status, 'ready');
  assert.equal(pkt.platform, '合肥优质采');
  // 清单由正式导出包生成：正本 + 章节 + 参数响应 + 报价 + 附件 + 证据索引
  assert.ok(pkt.items.length >= 4);
  assert.ok(pkt.items.some((i) => i.category === 'bid_document'));
  assert.ok(pkt.items.some((i) => i.name === '招标文件.pdf'));
  assert.match(pkt.manifest_sha256, /^[a-f0-9]{64}$/);
  assert.equal(pkt.checklist.length, 6);
  assert.ok(pkt.compliance_note.includes('不云端托管'));
  assert.equal(d.createSubmissionPacket('org_demo', { projectId: p.id }, admin).id, pkt.id); // 幂等

  const confirmed = d.confirmSubmissionPacket('org_demo', pkt.id, { confirmCode: 'CA-P2-001' }, admin);
  assert.equal(confirmed.status, 'confirmed');
  assert.equal(confirmed.confirm_code, 'CA-P2-001');
  assert.equal(confirmed.confirmed_by, admin.id);
  assert.ok(confirmed.ca_submission_id);
  assert.ok(d.listCaSubmissions('org_demo', admin, { projectId: p.id }).some((s) => s.packet_id === pkt.id));
  assert.throws(() => d.confirmSubmissionPacket('org_demo', pkt.id, { confirmCode: 'CA-P2-002' }, admin),
    (e) => e.code === ERROR_CODES.INVALID_STATE);

  // 指纹不符拒绝登记并留痕
  assert.throws(() => d.registerSubmissionReceipt('org_demo', pkt.id, {
    platform_receipt_no: 'HF-001', receipt_file: '回执.pdf', packet_manifest_sha256: 'tampered',
  }, admin), (e) => e.code === ERROR_CODES.INVALID_STATE && e.message.includes('指纹'));
  assert.ok(d.listAudit('org_demo', admin).some((l) => l.action === 'submission_receipt_reject'));

  const { packet: submitted, receipt } = d.registerSubmissionReceipt('org_demo', pkt.id, {
    platform_receipt_no: 'HF-001', receipt_file: '回执.pdf',
    packet_manifest_sha256: pkt.manifest_sha256,
  }, admin);
  assert.equal(submitted.status, 'submitted');
  assert.equal(submitted.receipt_id, receipt.id);
  assert.equal(receipt.status, 'registered');
  assert.ok(receipt.compliance_attestation.includes('本地终端'));
  assert.throws(() => d.registerSubmissionReceipt('org_demo', pkt.id, {
    platform_receipt_no: 'HF-002', receipt_file: '回执2.pdf',
  }, admin), (e) => e.code === ERROR_CODES.INVALID_STATE);

  const verified = d.verifySubmissionReceipt('org_demo', receipt.id, { decision: 'approve' }, admin);
  assert.equal(verified.receipt.status, 'verified');
  assert.equal(verified.packet.status, 'archived');
  const detail = d.getSubmissionPacket('org_demo', pkt.id, admin);
  assert.equal(detail.receipts.length, 1);
  assert.equal(detail.receipts[0].status, 'verified');

  const actions = d.listAudit('org_demo', admin).map((l) => l.action);
  assert.ok(['submission_readiness_check', 'submission_packet_create', 'submission_packet_confirm',
    'submission_receipt_register', 'submission_receipt_verify'].every((a) => actions.includes(a)));
});

test('回执复核驳回可重新登记，且权限隔离生效', () => {
  const d = new DomainService(tmpDir());
  const p = buildReadyProject(d);
  const pkt = d.createSubmissionPacket('org_demo', { projectId: p.id }, admin);
  // viewer 无递交确认权限
  assert.throws(() => d.createSubmissionPacket('org_demo', { projectId: p.id }, { id: 'u', role: 'viewer' }),
    (e) => e.code === ERROR_CODES.FORBIDDEN);
  d.confirmSubmissionPacket('org_demo', pkt.id, { confirmCode: 'CA-P2-003' }, admin);
  const { receipt } = d.registerSubmissionReceipt('org_demo', pkt.id, {
    platform_receipt_no: 'HF-003', receipt_file: '回执3.pdf',
  }, admin);
  const rejected = d.verifySubmissionReceipt('org_demo', receipt.id, { decision: 'reject', note: '扫描件模糊' }, admin);
  assert.equal(rejected.receipt.status, 'rejected');
  assert.equal(rejected.packet, null);
  const again = d.registerSubmissionReceipt('org_demo', pkt.id, {
    platform_receipt_no: 'HF-003B', receipt_file: '回执3-清晰.pdf',
  }, admin);
  assert.equal(again.receipt.status, 'registered');
});

test('Phase 3 · P2 HTTP API：7 条路由端到端 + 权限隔离', async () => {
  const dir = tmpDir();
  const { server } = createServer({ dataDir: dir, staticDir: path.resolve(__dirname, '../apps/web') });
  await new Promise((r) => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = { 'X-Org-Id': 'org_demo', 'X-Actor-Id': 'usr_admin', 'X-Actor-Role': 'admin', 'Content-Type': 'application/json' };
  const viewerHeaders = { ...headers, 'X-Actor-Id': 'usr_viewer', 'X-Actor-Role': 'viewer' };
  const get = (p, h = headers) => fetch(base + p, { headers: h }).then((r) => r.json());
  const post = (p, body, h = headers) => fetch(base + p, { method: 'POST', headers: h, body: JSON.stringify(body || {}) }).then((r) => r.json());
  try {
    const proj = await post('/api/v1/projects', { name: 'API P2 项目' });
    const pid = proj.data.id;
    await post('/api/v1/files', { project_id: pid, name: '招标文件.pdf', category: 'tender_doc', content: 'demo' });
    await post('/api/v1/ca-ledger', { platform: '合肥优质采', region: '安徽合肥', scope: '全平台' });
    const rec = await post('/api/v1/company/company_material_cost', { data: { material_name: '喷绘布', unit_cost: 18 }, sourceFile: '材料采购单.pdf' });
    const est = await post('/api/v1/quotes/estimate', { project_id: pid,
      items: [{ name: '喷绘布', spec_craft: '520g', qty: 2, unit: '平方米', unit_cost: 18 }] });
    await post(`/api/v1/quotes/${est.data.id}/finalize`, {});
    await post(`/api/v1/quotes/${est.data.id}/confirm`, {});
    await post(`/api/v1/quotes/${est.data.id}/freeze`, {});
    const el = await post('/api/v1/elements', { project_id: pid, kind: 'qualification', title: '具备有效营业执照' });
    await post(`/api/v1/elements/${el.data.id}/confirm`, { decision: 'approve' });
    const sec = await post('/api/v1/sections/generate', { project_id: pid, chapter: '资格响应', mode: 'strict', evidence_ids: [rec.data.id] });
    await post(`/api/v1/sections/${sec.data.id}/review`, { decision: 'confirm' });
    const reg = await post('/api/v1/registrations', { project_id: pid, deposit_amount: 0 });
    await post(`/api/v1/registrations/${reg.data.id}/transition`, { status: 'registered' });
    await post('/api/v1/approvals/init', { project_id: pid });
    for (let i = 1; i <= 5; i++) {
      await post(`/api/v1/approvals/${pid}/decide`, { step: i, decision: 'approve' },
        { ...headers, 'X-Actor-Id': APPROVER_IDS[i - 1] });
    }
    const chk = await post('/api/v1/check-reports', { project_id: pid });
    await post(`/api/v1/check-reports/${chk.data.id}/review`, { decision: 'approve' });
    const exp = await post('/api/v1/export-packages', { project_id: pid });
    await post(`/api/v1/export-packages/${exp.data.id}/export`, { confirm_code: 'API-P2-EXP' });

    // ① 门禁检查
    const rd = await get(`/api/v1/projects/${pid}/submission-readiness`);
    assert.equal(rd.code, 'OK');
    assert.equal(rd.data.ready, true);
    // ② 生成递交包（viewer 被拦截）
    const denied = await post('/api/v1/submission-packets', { project_id: pid }, viewerHeaders);
    assert.equal(denied.code, ERROR_CODES.FORBIDDEN);
    const pkt = await post('/api/v1/submission-packets', { project_id: pid });
    assert.equal(pkt.code, 'OK');
    assert.equal(pkt.data.status, 'ready');
    // ③ 列表 / ④ 详情
    assert.ok((await get('/api/v1/submission-packets')).data.some((p) => p.id === pkt.data.id));
    assert.equal((await get(`/api/v1/submission-packets/${pkt.data.id}`)).data.id, pkt.data.id);
    // ⑤ 二次确认
    const cf = await post(`/api/v1/submission-packets/${pkt.data.id}/confirm`, { confirm_code: 'API-P2-001' });
    assert.equal(cf.data.status, 'confirmed');
    // ⑥ 回执登记
    const rc = await post(`/api/v1/submission-packets/${pkt.data.id}/receipt`, {
      platform_receipt_no: 'HF-API-001', receipt_file: '回执.pdf', packet_manifest_sha256: pkt.data.manifest_sha256,
    });
    assert.equal(rc.data.packet.status, 'submitted');
    // ⑦ 复核归档
    const vf = await post(`/api/v1/submission-receipts/${rc.data.receipt.id}/verify`, { decision: 'approve' });
    assert.equal(vf.data.packet.status, 'archived');
    const dash = await get('/api/v1/dashboard');
    assert.equal(dash.data.submission_packets, 1);
    assert.equal(dash.data.submission_receipts, 1);
    const audit = await get('/api/v1/audit-logs?limit=300');
    assert.ok(audit.data.some((a) => a.action === 'submission_receipt_verify'));
  } finally {
    await new Promise((r) => server.close(r));
  }
});
