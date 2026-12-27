'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DomainService } = require('../packages/domain/src');
const { createServer } = require('../apps/api/src/server');
const { ERROR_CODES } = require('../packages/shared/src');

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'abs-test-'));
}

const admin = { id: 'usr_admin', role: 'admin', org_id: 'org_demo' };
const viewer = { id: 'usr_viewer', role: 'viewer', org_id: 'org_demo' };
const otherOrg = { id: 'usr_x', role: 'admin', org_id: 'org_other' };

test('项目全流程：创建 → 文件 → 解析 → 要素确认 → 审计', () => {
  const d = new DomainService(tmpDir());
  const p = d.createProject({ orgId: 'org_demo', name: '测试项目', code: 'T-001', actor: admin });
  assert.equal(p.status, 'draft');
  assert.equal(p.version, 1);
  assert.equal(p.org_id, 'org_demo');
  assert.ok(p.id && p.created_by && p.created_at && p.updated_at);

  const f = d.uploadFile({ orgId: 'org_demo', projectId: p.id, name: '招标文件.pdf', content: 'A', actor: admin });
  assert.equal(f.version, 1);
  const f2 = d.uploadFile({ orgId: 'org_demo', projectId: p.id, name: '招标文件.pdf', content: 'B', actor: admin });
  assert.equal(f2.version, 2);
  assert.equal(d.getFileVersions('org_demo', '招标文件.pdf', p.id, admin).length, 2);

  const t = d.createParseTask({ orgId: 'org_demo', projectId: p.id, fileId: f2.id, actor: admin });
  const done = d.executeParseTask('org_demo', t.id);
  assert.equal(done.status, 'succeeded');
  assert.ok(done.result.document_id);

  const e = d.addElement({ orgId: 'org_demo', projectId: p.id, kind: 'qualification', title: '营业执照', actor: admin });
  const confirmed = d.confirmElement('org_demo', e.id, 'confirm', admin);
  assert.equal(confirmed.status, 'confirmed');
  assert.equal(confirmed.reviewed_by, admin.id);

  const logs = d.listAudit('org_demo', admin);
  assert.ok(logs.some((l) => l.action === 'create' && l.target_type === 'projects'));
  assert.ok(logs.some((l) => l.action === 'parse_result'));
  assert.ok(logs.some((l) => l.action === 'element_confirm'));
});

test('权限隔离：只读角色不可创建，跨组织不可访问', () => {
  const d = new DomainService(tmpDir());
  const p = d.createProject({ orgId: 'org_demo', name: 'P', actor: admin });
  assert.throws(() => d.createProject({ orgId: 'org_demo', name: 'X', actor: viewer }),
    (e) => e.code === ERROR_CODES.FORBIDDEN);
  assert.throws(() => d.getProject('org_other', p.id, otherOrg),
    (e) => e.code === ERROR_CODES.ORG_ISOLATION);
  assert.equal(d.listProjects('org_other', otherOrg).length, 0);
});

test('解析任务失败重试与次数上限', () => {
  const d = new DomainService(tmpDir());
  const p = d.createProject({ orgId: 'org_demo', name: 'P', actor: admin });
  const f = d.uploadFile({ orgId: 'org_demo', projectId: p.id, name: 'a.pdf', content: 'x', actor: admin });
  const t = d.createParseTask({ orgId: 'org_demo', projectId: p.id, fileId: f.id, actor: admin });
  const failed = d.executeParseTask('org_demo', t.id, { forceFail: true });
  assert.equal(failed.status, 'failed');
  assert.ok(failed.error);
  const pending = d.retryParseTask('org_demo', t.id, admin);
  assert.equal(pending.status, 'pending');
  const ok = d.executeParseTask('org_demo', t.id);
  assert.equal(ok.status, 'succeeded');
  assert.equal(ok.attempts, 2);
});

test('非法状态流转被拒绝 + 逻辑删除 + 乐观版本冲突', () => {
  const d = new DomainService(tmpDir());
  const p = d.createProject({ orgId: 'org_demo', name: 'P', actor: admin });
  assert.throws(() => d.transitionProject('org_demo', p.id, 'frozen', admin),
    (e) => e.code === ERROR_CODES.INVALID_STATE);
  const active = d.transitionProject('org_demo', p.id, 'pending_eval', admin, null, 1);
  assert.equal(active.status, 'pending_eval');
  assert.equal(active.version, 2);
  assert.throws(() => d.transitionProject('org_demo', p.id, 'evaluating', admin, null, 1),
    (e) => e.code === ERROR_CODES.VERSION_CONFLICT);
  d.softDeleteEntity('projects', 'org_demo', p.id, admin);
  assert.throws(() => d.getProject('org_demo', p.id, admin), (e) => e.code === ERROR_CODES.NOT_FOUND);
  assert.ok(d.store.state.projects[p.id].deleted === true);
});

test('报价规则计算与冻结、知识库过期治理', () => {
  const d = new DomainService(tmpDir());
  const p = d.createProject({ orgId: 'org_demo', name: 'P', actor: admin });
  const q = d.calculateQuote({ orgId: 'org_demo', projectId: p.id,
    items: [{ name: '条幅', qty: 10, unit_cost: 30, unit_price: 50 }], taxRate: 0.13, actor: admin });
  assert.equal(q.subtotal, 500);
  assert.equal(q.total, 565);
  assert.equal(q.formula_version, 'formula_v1');
  const ql = { ...admin, role: 'quote_lead' };
  // 跨级直接冻结必须被状态机拒绝（人机协同：不可跳过人工复核确认）
  assert.throws(() => d.freezeQuote('org_demo', q.id, ql), (e) => e.code === ERROR_CODES.INVALID_STATE);
  const review = d.submitQuoteReview('org_demo', q.id, ql);
  assert.equal(review.status, 'pending_review');
  const confirmed = d.confirmQuote('org_demo', q.id, ql);
  assert.equal(confirmed.status, 'confirmed');
  assert.equal(confirmed.confirmed_by, ql.id);
  const frozen = d.freezeQuote('org_demo', q.id, ql);
  assert.equal(frozen.status, 'frozen');
  assert.ok(frozen.frozen_at);

  const expired = d.addKnowledge({ orgId: 'org_demo', title: '旧资质', category: 'cert', body: 'x',
    validUntil: '2020-01-01', actor: admin });
  assert.equal(expired.status, 'expired');
  const active = d.addKnowledge({ orgId: 'org_demo', title: '新资质', category: 'cert', body: 'x',
    validUntil: '2099-01-01', actor: admin });
  assert.equal(active.status, 'active');
});

test('HTTP API：幂等、错误码、request_id、静态工作台', async () => {
  const dir = tmpDir();
  const { server } = createServer({ dataDir: dir, staticDir: path.resolve(__dirname, '../apps/web') });
  await new Promise((r) => server.listen(0, r));
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;

  const headers = { 'X-Org-Id': 'org_demo', 'X-Actor-Id': 'usr_admin', 'X-Actor-Role': 'admin' };
  const post = (p, body, idem) => fetch(base + p, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers, ...(idem ? { 'Idempotency-Key': idem } : {}) },
    body: JSON.stringify(body),
  }).then((r) => r.json());
  const get = (p) => fetch(base + p, { headers }).then((r) => r.json());

  const h = await get('/health');
  assert.equal(h.code, 'OK');

  const a = await post('/api/v1/projects', { name: 'API 项目' }, 'key-1');
  const b = await post('/api/v1/projects', { name: 'API 项目' }, 'key-1');
    assert.equal(a.code, 'OK');
    assert.equal(b.idempotent_hit, true);
    assert.equal(a.data.id, b.data.id);
    assert.ok(a.request_id);

  const bad = await get('/api/v1/no-such-route');
  assert.equal(bad.code, ERROR_CODES.NOT_FOUND);
  assert.ok(bad.request_id);

  const page = await fetch(base + '/').then((r) => r.text());
  assert.ok(page.includes('自动投标系统'));

  await new Promise((r) => server.close(r));
});
