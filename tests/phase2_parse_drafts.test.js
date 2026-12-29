'use strict';

/**
 * P2-1 解析后自动抽要素草稿回归：
 * 文件文本 → 解析文档 → 待确认要素草稿（5 类）→ 人工确认；含幂等、去重与无关键词回归。
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DomainService } = require('../packages/domain/src');

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'abs-parse-'));
const admin = { id: 'usr_admin', role: 'admin', org_id: 'org_demo' };
const ORG = 'org_demo';

const TENDER_TEXT = [
  '招标公告：2026年度宣传物料及条幅定点采购项目',
  '一、供应商资格条件：具备有效营业执照，且具有独立法人资格',
  '二、评分办法：采用综合评分法，技术分值权重 60%',
  '三、废标条款：未按实质性要求提供样品的按无效投标处理',
  '四、投标截止时间：2027年1月20日 09:30，开标时间同日',
  '五、履约保证金与违约责任：逾期交付按合同金额 3% 罚款',
  '| 资格条件 | 具备有效营业执照 |',
].join('\n');

function setup(content) {
  const d = new DomainService(tmpDir());
  const p = d.createProject({ orgId: ORG, name: '解析要素项目', actor: admin });
  const f = d.uploadFile({ orgId: ORG, projectId: p.id, name: '招标文件.txt', content, actor: admin });
  const t = d.createParseTask({ orgId: ORG, projectId: p.id, fileId: f.id, actor: admin });
  const done = d.executeParseTask(ORG, t.id);
  return { d, p, f, t, done };
}

test('解析产出文档可读，且自动生成 5 类待确认要素草稿', () => {
  const { d, p, t, done } = setup(TENDER_TEXT);
  assert.equal(done.status, 'succeeded');
  assert.ok(done.result.element_draft_count >= 5);
  assert.ok(done.result.element_draft_count <= 10);
  const doc = d.getDocument(ORG, done.result.document_id, admin);
  assert.equal(doc.project_id, p.id);
  assert.ok(doc.pages[0].paragraphs.some((x) => x.text.includes('综合评分法')));
  assert.equal(d.listDocuments(ORG, admin, { projectId: p.id }).length, 1);

  const drafts = d.listElements(ORG, admin, { projectId: p.id });
  assert.equal(drafts.length, done.result.element_draft_count);
  assert.ok(drafts.every((e) => e.status === 'pending' && e.origin === 'parse_draft'));
  assert.ok(drafts.every((e) => e.parse_task_id === t.id && e.source_locator));
  const kinds = new Set(drafts.map((e) => e.kind));
  for (const k of ['qualification', 'scoring', 'disqualification', 'time_node', 'risk']) {
    assert.ok(kinds.has(k), '缺少要素类型 ' + k);
  }
  const logs = d.listAudit(ORG, admin);
  assert.ok(logs.some((l) => l.action === 'parse_element_drafts'));
  assert.ok(logs.some((l) => l.action === 'element_draft'));
});

test('草稿必须人工确认才生效，且重复解析/重复任务不产生重复草稿', () => {
  const { d, p, f, t } = setup(TENDER_TEXT);
  const first = d.listElements(ORG, admin, { projectId: p.id });
  const picked = first.find((e) => e.kind === 'disqualification');
  const confirmed = d.confirmElement(ORG, picked.id, 'confirm', admin);
  assert.equal(confirmed.status, 'confirmed');
  assert.equal(confirmed.reviewed_by, admin.id);

  // 同一任务再次执行：状态已是 succeeded，直接返回，不新增
  d.executeParseTask(ORG, t.id);
  assert.equal(d.listElements(ORG, admin, { projectId: p.id }).length, first.length);
  // 同文件新建解析任务：按 kind+title 去重，不重复生成
  const t2 = d.createParseTask({ orgId: ORG, projectId: p.id, fileId: f.id, actor: admin });
  const done2 = d.executeParseTask(ORG, t2.id);
  assert.equal(done2.result.element_draft_count, 0);
  assert.equal(d.listElements(ORG, admin, { projectId: p.id }).length, first.length);
});

test('无关键词的短文本不生成草稿，保持既有演示解析行为', () => {
  const { done } = setup('demo');
  assert.equal(done.status, 'succeeded');
  assert.equal(done.result.element_draft_count, 0);
  assert.equal(done.result.page_count, 1);
});
