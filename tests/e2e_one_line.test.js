'use strict';

/**
 * 全流程「一条线」回归测试：
 * 商机采集 → 参与甄选并自动立项 → 预算继承 → 报价测算/冻结 → 证据章节 → 检查复核
 * → 正式导出 → CA 递交包 → 回执登记/复核归档，并验证项目状态全程自动推进。
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DomainService } = require('../packages/domain/src');
const { createServer } = require('../apps/api/src/server');
const { approveAll } = require('./helpers');

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'abs-e2e-'));
const admin = { id: 'usr_admin', role: 'admin', org_id: 'org_demo' };
const ORG = 'org_demo';

const notice = {
  title: '2026年度宣传物料及条幅定点采购', platform: '合肥优质采', region: '安徽合肥',
  procurement_method: '竞争性谈判', eval_method: '综合评分', budget: 1180000,
  notice_no: 'E2E-001', day_offset: 0, deadline_offset_days: 20,
  source_url: 'https://public.example.com/notices/E2E-001',
};

test('一条线：采集 → 甄选立项 → 报价与证据章节 → 检查导出 → CA 递交 → 回执归档', async () => {
  const d = new DomainService(tmpDir());
  d.upsertCrawlRule({
    orgId: ORG, name: 'E2E 广告制作类采集', regions: ['合肥', '安徽'],
    categories: ['material', 'banner', 'sign', 'print'],
    platforms: ['合肥优质采', '安徽省公共资源交易中心', '中国政府采购网'],
    schedule_time: '08:30', conditions: { min_score: 65, min_budget: 50000, max_tier: 2, min_days_to_deadline: 3 },
    actor: admin,
  });

  // ① 每日采集 → 自动评分 → 条件甄选
  const hr = await d.runDailyHarvest(ORG, { date: '2026-12-28', fetcher: () => [notice], actor: admin });
  assert.equal(hr.runs[0].new_count, 1);
  const opp = d.listOpportunities(ORG, admin)[0];
  assert.ok(opp);
  assert.equal(opp.grade, 'S');
  const fc = d.listFeasibilityChecks(ORG, admin)[0];
  assert.ok(fc);
  assert.equal(fc.opportunity_id, opp.id);

  // ② 确认参与 → 自动立项：双向关联、预算/截止/平台继承、状态 draft → active
  const decided = d.confirmFeasibility(ORG, fc.id, { decision: 'participate' }, admin);
  assert.equal(decided.status, 'confirmed');
  assert.ok(decided.project_id);
  const project = d.getProject(ORG, decided.project_id, admin);
  assert.equal(project.opportunity_id, opp.id);
  assert.equal(project.budget_limit, 1180000);
  assert.equal(project.platform, '合肥优质采');
  assert.equal(project.status, 'active');
  assert.equal(d.listOpportunities(ORG, admin).find((o) => o.id === opp.id).status, 'converted');

  // ③ 文件 / CA 台账 / 资料库证据
  d.uploadFile({ orgId: ORG, projectId: project.id, name: '招标文件.pdf', category: 'tender_doc', content: 'demo', actor: admin });
  d.upsertCaLedger({ orgId: ORG, platform: '合肥优质采', region: '安徽合肥', scope: '全平台', actor: admin });
  const rec = d.addCompanyRecord({ orgId: ORG, table: 'company_material_cost',
    data: { material_name: '喷绘布', unit_cost: 18 }, sourceFile: '材料采购单.pdf', sourcePage: 1, actor: admin });

  // ④ 报价测算继承项目预算 → 定稿 → 确认 → 冻结（状态 active → preparing）
  const q = d.estimateQuote({ orgId: ORG, projectId: project.id,
    items: [{ name: '喷绘布', spec_craft: '520g', qty: 10, unit: '平方米', unit_cost: 18 }], actor: admin });
  assert.equal(q.budget_limit, 1180000);
  assert.equal(q.budget_source, 'project_budget_limit');
  d.confirmQuote(ORG, d.finalizeQuote(ORG, q.id, {}, admin).id, admin);
  d.freezeQuote(ORG, q.id, admin);
  assert.equal(d.getProject(ORG, project.id, admin).status, 'preparing');

  // ⑤ 招标要求确认 + 智能编制（要求→响应→证据逐条）→ 人工确认
  const el = d.addElement({ orgId: ORG, projectId: project.id, kind: 'qualification', title: '具备有效营业执照', actor: admin });
  d.confirmElement(ORG, el.id, 'approve', admin);
  const sec = d.generateSection({ orgId: ORG, projectId: project.id, chapter: '资格响应', mode: 'strict',
    evidenceIds: [rec.id], actor: admin });
  assert.equal(sec.generation_status, 'draft');
  assert.equal(sec.citations.length, 1);
  const confirmedSec = d.reviewSection(ORG, sec.id, 'confirm', admin);
  assert.equal(confirmedSec.status, 'confirmed');

  // ⑥ 报名 → 5 级审批 → 导出前检查（通过并人工复核）
  const reg = d.addRegistration({ orgId: ORG, projectId: project.id, deposit_amount: 0, actor: admin });
  d.transitionRegistration(ORG, reg.id, 'registered', {}, admin);
  d.initApproval(ORG, project.id, admin);
  approveAll(d, ORG, project.id, admin);
  const chk = d.runPreExportCheck(ORG, { projectId: project.id }, admin);
  assert.equal(chk.can_export, true, JSON.stringify(chk.findings.filter((f) => f.level === 'blocking')));
  d.reviewCheckReport(ORG, chk.id, { decision: 'approve' }, admin);

  // ⑦ 组装与正式导出（状态 preparing → exported）
  const exp = d.buildExportPackage(ORG, { projectId: project.id }, admin);
  assert.equal(exp.diff_report.blocking_count, 0);
  d.exportExportPackage(ORG, exp.id, { confirm_code: 'E2E-EXP-001' }, admin);
  assert.equal(d.getProject(ORG, project.id, admin).status, 'exported');

  // ⑧ 9 项门禁全绿 → 递交包（清单来自导出物）→ 二次确认 → 回执登记（状态 submitted）→ 复核归档（archived）
  const rd = d.getSubmissionReadiness(ORG, { projectId: project.id }, admin);
  assert.equal(rd.ready, true, JSON.stringify(rd.checks.filter((c) => !c.pass)));
  assert.equal(rd.checks.length, 9);
  const pkt = d.createSubmissionPacket(ORG, { projectId: project.id }, admin);
  assert.equal(pkt.status, 'ready');
  assert.ok(pkt.items.some((i) => i.category === 'bid_document'));
  assert.ok(pkt.items.some((i) => i.name === '招标文件.pdf'));
  d.confirmSubmissionPacket(ORG, pkt.id, { confirmCode: 'E2E-CA-001' }, admin);
  const { receipt } = d.registerSubmissionReceipt(ORG, pkt.id, {
    platform_receipt_no: 'E2E-HF-001', receipt_file: '回执.pdf', packet_manifest_sha256: pkt.manifest_sha256,
  }, admin);
  assert.equal(d.getProject(ORG, project.id, admin).status, 'submitted');
  d.verifySubmissionReceipt(ORG, receipt.id, { decision: 'approve' }, admin);
  assert.equal(d.getProject(ORG, project.id, admin).status, 'archived');
});

test('解析文档可读：GET /documents/:id 与 GET /projects/:id/documents', async () => {
  const dir = tmpDir();
  const { server } = createServer({ dataDir: dir, staticDir: path.resolve(__dirname, '../apps/web') });
  await new Promise((r) => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = { 'X-Org-Id': ORG, 'X-Actor-Id': 'usr_admin', 'X-Actor-Role': 'admin', 'Content-Type': 'application/json' };
  const get = (p) => fetch(base + p, { headers }).then((r) => r.json());
  const post = (p, body) => fetch(base + p, { method: 'POST', headers, body: JSON.stringify(body || {}) }).then((r) => r.json());
  try {
    const proj = await post('/api/v1/projects', { name: '文档读取演示' });
    const file = await post('/api/v1/files', { project_id: proj.data.id, name: '招标文件.pdf', category: 'tender_doc', content: 'demo' });
    const task = await post('/api/v1/parse-tasks', { project_id: proj.data.id, file_id: file.data.id });
    assert.equal(task.code, 'OK');
    let done = null;
    for (let i = 0; i < 40 && !done; i++) {
      const t = await get(`/api/v1/parse-tasks/${task.data.id}`);
      if (t.data && t.data.status === 'succeeded') done = t.data;
      else await new Promise((r) => setTimeout(r, 25));
    }
    assert.ok(done && done.result && done.result.document_id);
    const doc = await get(`/api/v1/documents/${done.result.document_id}`);
    assert.equal(doc.code, 'OK');
    assert.equal(doc.data.project_id, proj.data.id);
    assert.ok(doc.data.pages[0].paragraphs.length >= 1);
    const list = await get(`/api/v1/projects/${proj.data.id}/documents`);
    assert.equal(list.code, 'OK');
    assert.equal(list.data.length, 1);
    assert.equal(list.data[0].id, done.result.document_id);
  } finally {
    await new Promise((r) => server.close(r));
  }
});
