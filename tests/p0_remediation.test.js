'use strict';

/**
 * P0 整改回归（2027-01-01）：A1/A3 采集与空采守护、A7 DOCX 抽取、
 * E1/E2 要求-响应-证据闭环、E4 真实 DOCX 导出与下载、G1 平台去硬编码。
 * （F1 审批人分离的断言语义见 phase2.test.js；A2 采集通道已由 tests/a2_channel.test.js 覆盖；F2 登录会话仍挂账。）
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DomainService } = require('../packages/domain/src');
const { createServer } = require('../apps/api/src/server');
const { buildDocx, docxToText } = require('../packages/domain/src/docx');
const { extractTextFromBuffer } = require('../packages/domain/src/extract');
const { parseHefeiDetail, selectSiteAdapter } = require('../packages/domain/src/site-adapters');
const { approveAll } = require('./helpers');

const ORG = 'org_demo';
const admin = { id: 'usr_admin', role: 'admin', org_id: ORG };
const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'abs-p0-'));
const FIXTURE = path.join(__dirname, 'fixtures', 'hefei_ggzy_2026AJJQN50114.html');
const DETAIL_URL = 'https://ggzy.hefei.gov.cn/jyxx/002013/002013001/20261222/cba75b96-8a99-7d3e-8f06-cda5dc4e9f30.html';

function buildReadyProject(d, { platform = '合肥优质采', withElement = true } = {}) {
  const p = d.createProject({ orgId: ORG, name: 'P0 全链路项目', platform, code: 'P0-2027-001', actor: admin });
  d.uploadFile({ orgId: ORG, projectId: p.id, name: '招标文件.txt', category: 'tender_doc', content: 'demo', actor: admin });
  d.upsertCaLedger({ orgId: ORG, platform, region: '安徽合肥', scope: '全平台', actor: admin });
  const ev = d.addCompanyRecord({ orgId: ORG, table: 'company_qualification',
    data: { name: '营业执照', valid_until: '2099-12-31' }, sourceFile: '营业执照.pdf', sourcePage: 1, actor: admin });
  let el = null;
  if (withElement) {
    el = d.addElement({ orgId: ORG, projectId: p.id, kind: 'qualification', title: '具备有效营业执照', actor: admin });
    d.confirmElement(ORG, el.id, 'approve', admin);
  }
  const q = d.estimateQuote({ orgId: ORG, projectId: p.id,
    items: [{ name: '喷绘布', spec_craft: '520g', qty: 10, unit: '平方米', unit_cost: 18 }], actor: admin });
  d.confirmQuote(ORG, d.finalizeQuote(ORG, q.id, {}, admin).id, admin);
  d.freezeQuote(ORG, q.id, admin);
  const sec = d.generateSection({ orgId: ORG, projectId: p.id, chapter: '资格响应', mode: 'strict',
    evidenceIds: [ev.id], actor: admin });
  d.reviewSection(ORG, sec.id, 'confirm', admin);
  const reg = d.addRegistration({ orgId: ORG, projectId: p.id, deposit_amount: 0, actor: admin });
  d.transitionRegistration(ORG, reg.id, 'registered', {}, admin);
  d.initApproval(ORG, p.id, admin);
  approveAll(d, ORG, p.id, admin);
  const chk = d.runPreExportCheck(ORG, { projectId: p.id }, admin);
  return { p, ev, el, q, sec, chk };
}

test('A1 合肥公共资源交易网适配器：真实详情页字段/附件/补疑时间轴', () => {
  const html = fs.readFileSync(FIXTURE, 'utf8');
  const out = parseHefeiDetail(html, { url: DETAIL_URL });
  assert.equal(out.length, 1);
  const n = out[0];
  assert.equal(n.notice_no, '2026AJJQN50114');
  assert.equal(n.platform, '合肥经济技术开发区公共资源交易中心');
  assert.equal(n.region, '安徽合肥');
  assert.equal(n.procurement_method, '竞争性磋商');
  assert.equal(n.budget, 1100000);
  assert.equal(n.deadline, '2027-01-05');
  assert.equal(n.publish_date, '2026-12-22');
  assert.equal(n.question_deadline, '2026-12-28 17:30:00');
  assert.equal(n.qualification_method, '资格后审');
  assert.equal(n.joint_bid_allowed, '否');
  assert.match(n.tenderer, /合肥恒创/);
  assert.match(n.contact.phone, /0551/);
  assert.ok(n.attachments.length >= 3 && n.attachments.every((a) => a.url.startsWith('https://')));
  assert.ok(n.addenda.length >= 1);
  assert.equal(n.addenda[0].title, '补疑1');
  assert.match(n.addenda[0].published_at, /^2026-12-25/);
  assert.ok(n.timeline.some((t) => t.type === 'addendum'));
  assert.equal(selectSiteAdapter(DETAIL_URL).id, 'hefei-ggzy');
  assert.equal(selectSiteAdapter('https://example.com/a.html'), null);
});

test('A1+A3 适配器贯通采集主链：真实详情页入库为结构化商机', async () => {
  const html = fs.readFileSync(FIXTURE, 'utf8');
  const srv = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(html);
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    const d = new DomainService(tmpDir());
    d.upsertCrawlRule({ orgId: ORG, name: '合肥公共资源交易网 · 标识标牌', regions: ['合肥', '安徽'],
      categories: ['sign', 'material'], platforms: ['合肥经济技术开发区公共资源交易中心'],
      schedule_time: '08:30', source_url: base + '/detail.html', site_adapter: 'hefei-ggzy', actor: admin });
    const hr = await d.runDailyHarvest(ORG, { date: '2027-01-01', actor: admin });
    assert.equal(hr.runs[0].new_count, 1);
    assert.equal(hr.runs[0].degraded, false);
    const opp = d.listOpportunities(ORG, admin)[0];
    assert.equal(opp.notice_no, '2026AJJQN50114');
    assert.equal(opp.budget, 1100000);
    assert.equal(opp.deadline, '2027-01-05');
    assert.equal(opp.site_adapter, 'hefei-ggzy');
    assert.equal(opp.attachments.length, 3);
    assert.ok(opp.addenda.length >= 1);
    assert.equal(opp.question_deadline, '2026-12-28 17:30:00');
    assert.equal(opp.tenderer, '合肥恒创智能科技有限公司');
    assert.ok(d.getLatestBrief(ORG, admin, { date: '2027-01-01' }));
  } finally {
    await new Promise((r) => srv.close(r));
  }
});

test('A3 空采守护：0 条判 degraded + 告警 + 不发空简报 + 当日可重试', async () => {
  let payload = { notices: [] };
  const srv = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(payload));
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    const d = new DomainService(tmpDir());
    d.upsertCrawlRule({ orgId: ORG, name: '空采守护规则', regions: ['合肥'], categories: ['material'],
      platforms: ['合肥优质采'], schedule_time: '08:30', source_url: base + '/notices.json', actor: admin });
    const day = '2027-01-01';
    const first = await d.runDailyHarvest(ORG, { date: day, actor: admin });
    assert.equal(first.runs[0].degraded, true);
    assert.equal(first.runs[0].status, 'degraded');
    assert.equal(first.runs[0].alert_code, 'EMPTY_OR_PARSE_ZERO');
    assert.equal(first.runs[0].fetched, 0);
    assert.equal(d.getLatestBrief(ORG, admin, { date: day }), null);
    assert.equal(d.listHarvestAlerts(ORG, admin, { date: day }).length, 1);
    assert.equal(d.listCrawlRuns(ORG, admin, { date: day })[0].status, 'degraded');
    // 空采不计入当日幂等：再次触发需重试（不返回 skipped）
    const second = await d.runDailyHarvest(ORG, { date: day, actor: admin });
    assert.notEqual(second.runs[0].skipped, true);
    assert.equal(second.runs[0].degraded, true);
    // 同日同规则同告警码去重（A2 告警治理）：只保留 1 条 open 告警并累加 occurrences
    const alerts = d.listHarvestAlerts(ORG, admin, { date: day });
    assert.equal(alerts.length, 1);
    assert.equal(alerts[0].occurrences, 2);
    // 数据源恢复后当日可正常完成并发布简报
    payload = { notices: [{ title: '2027年度宣传物料及条幅采购', platform: '合肥优质采', region: '安徽合肥',
      procurement_method: '竞争性磋商', eval_method: '综合评分', budget: 600000, notice_no: 'RECOVER-001',
      deadline: '2027-01-20', url: base + '/detail/1' }] };
    const third = await d.runDailyHarvest(ORG, { date: day, actor: admin });
    assert.equal(third.runs[0].degraded, false);
    assert.equal(third.runs[0].new_count, 1);
    assert.ok(d.getLatestBrief(ORG, admin, { date: day }));
    assert.equal(d.listCrawlRuns(ORG, admin, { date: day })[0].status, 'completed');
  } finally {
    await new Promise((r) => srv.close(r));
  }
});

test('A7 DOCX 抽取：上传 .docx 自动得到正文供解析；PDF 显式标记不支持', async () => {
  const docx = buildDocx([
    { type: 'title', text: '招标文件' },
    { type: 'para', text: '第一章 资格要求：具备有效营业执照' },
    { type: 'para', text: '第二章 评分办法：综合评分法，技术分值 40 分' },
    { type: 'table', headers: ['项目', '要求'], rows: [['资质', '营业执照'], ['保证金', '2 万元']] },
  ]);
  const extracted = extractTextFromBuffer(docx, '招标文件.docx');
  assert.equal(extracted.ok, true);
  assert.match(extracted.text, /资格要求/);
  assert.match(extracted.text, /综合评分法/);
  const pdf = extractTextFromBuffer(Buffer.from('%PDF-1.4 fake'), '招标文件.pdf');
  assert.equal(pdf.ok, false);
  assert.match(pdf.error, /PDF/);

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
    const proj = await call('POST', '/projects', { name: 'DOCX 抽取项目' });
    const up = await call('POST', '/files/upload', { project_id: proj.json.data.id, name: '招标文件.docx',
      content_base64: docx.toString('base64') });
    assert.equal(up.json.code, 'OK');
    assert.equal(up.json.data.extract_info.ok, true);
    assert.equal(up.json.data.scan_status, 'pending');
    assert.match(up.json.data.content_text, /综合评分法/);
    const bad = await call('POST', '/files/upload', { project_id: proj.json.data.id, name: '招标文件.pdf',
      content_base64: Buffer.from('%PDF-1.4 fake').toString('base64') });
    assert.equal(bad.json.data.extract_info.ok, false);
    assert.match(bad.json.data.extract_info.error, /PDF/);
    assert.equal(bad.json.data.content_text, null);
    await call('POST', `/files/${up.json.data.id}/scan`, { decision: 'clean' });
    const task = await call('POST', '/parse-tasks', { project_id: proj.json.data.id, file_id: up.json.data.id });
    let done = null;
    for (let i = 0; i < 40 && !done; i++) {
      const t = await call('GET', `/parse-tasks/${task.json.data.id}`);
      if (t.json.data.status === 'succeeded') done = t.json.data;
      else await new Promise((r) => setTimeout(r, 25));
    }
    assert.ok(done && done.result.document_id);
    const doc = await call('GET', `/documents/${done.result.document_id}`);
    const flat = doc.json.data.pages.flatMap((p) => p.paragraphs.map((x) => x.text)).join('\n');
    assert.match(flat, /资格要求/);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('E1 章节按「要求→响应→证据」逐条生成', () => {
  const d = new DomainService(tmpDir());
  const { ev, el, sec } = buildReadyProject(d);
  assert.equal(sec.responses.length, 1);
  assert.equal(sec.responses[0].requirement_id, el.id);
  assert.equal(sec.responses[0].requirement, '具备有效营业执照');
  assert.equal(sec.responses[0].response_status, '满足');
  assert.equal(sec.responses[0].deviation, '无偏离');
  assert.deepEqual(sec.responses[0].evidence_ids, [ev.id]);
  assert.match(sec.body, /1\. 要求（资格条件）：具备有效营业执照/);
  assert.match(sec.body, /响应状态：满足（无偏离）/);
  assert.match(sec.body, /营业执照\.pdf/);
  assert.deepEqual(sec.requirement_ids, [el.id]);

  // 章节名决定应响应的要求类型：技术章节优先响应评分项
  const scoring = d.addElement({ orgId: ORG, projectId: sec.project_id, kind: 'scoring', title: '技术评分：实施方案完整得 10 分', actor: admin });
  d.confirmElement(ORG, scoring.id, 'approve', admin);
  const tech = d.generateSection({ orgId: ORG, projectId: sec.project_id, chapter: '技术响应', mode: 'strict',
    evidenceIds: [ev.id], actor: admin });
  assert.ok(tech.responses.some((r) => r.requirement_id === scoring.id));
  assert.ok(tech.responses.some((r) => r.requirement_kind === 'scoring'));
});

test('E2 导出前检查：缺要求 / 要求未响应 一律阻断', () => {
  const d = new DomainService(tmpDir());
  // 场景 1：未确认任何资格/评分/废标要求
  const noReq = buildReadyProject(d, { withElement: false });
  const chk1 = d.runPreExportCheck(ORG, { projectId: noReq.p.id }, admin);
  assert.equal(chk1.can_export, false);
  assert.ok(chk1.findings.some((f) => f.code === 'NO_CONFIRMED_REQUIREMENTS' && f.level === 'blocking'));

  // 场景 2：已确认要求存在，但检查前新增的要求未被已确认章节响应
  const d2 = new DomainService(tmpDir());
  const { p, ev } = buildReadyProject(d2);
  const ok = d2.runPreExportCheck(ORG, { projectId: p.id }, admin);
  assert.equal(ok.can_export, true, JSON.stringify(ok.findings.filter((f) => f.level === 'blocking')));
  const scoring = d2.addElement({ orgId: ORG, projectId: p.id, kind: 'scoring', title: '评分项：同类业绩每项 2 分', actor: admin });
  d2.confirmElement(ORG, scoring.id, 'approve', admin);
  const blocked = d2.runPreExportCheck(ORG, { projectId: p.id }, admin);
  assert.equal(blocked.can_export, false);
  const un = blocked.findings.find((f) => f.code === 'REQUIREMENT_UNRESPONDED');
  assert.ok(un && un.level === 'blocking' && un.message.includes('同类业绩每项 2 分'));
  assert.equal(un.source.id, scoring.id);
  // 新生成技术章节覆盖评分项并确认后重检通过
  const tech = d2.generateSection({ orgId: ORG, projectId: p.id, chapter: '技术响应', mode: 'strict', evidenceIds: [ev.id], actor: admin });
  assert.ok(tech.responses.some((r) => r.requirement_id === scoring.id));
  d2.reviewSection(ORG, tech.id, 'confirm', admin);
  const pass = d2.runPreExportCheck(ORG, { projectId: p.id }, admin);
  assert.equal(pass.can_export, true, JSON.stringify(pass.findings.filter((f) => f.level === 'blocking')));
});

test('E4 正式导出生成真实 DOCX（可下载、哈希一致、含章节/报价/证据索引）', async () => {
  const dir = tmpDir();
  const d = new DomainService(dir);
  const { p, chk } = buildReadyProject(d);
  d.reviewCheckReport(ORG, chk.id, { decision: 'approve' }, admin);
  const pkg = d.buildExportPackage(ORG, { projectId: p.id }, admin);
  const exported = d.exportExportPackage(ORG, pkg.id, { confirm_code: 'P0-EXP-001' }, admin);
  assert.equal(exported.export_format, 'docx+structured_manifest_v2');
  assert.equal(exported.document.format, 'docx');
  assert.equal(exported.document.sha256.length, 64);
  assert.ok(exported.document.size > 1000);
  assert.equal(exported.export_sha256.length, 64);

  const docRes = d.getExportDocument(ORG, exported.id, admin);
  assert.match(docRes.name, /\.docx$/);
  assert.equal(docRes.buffer.subarray(0, 2).toString(), 'PK');
  const text = docxToText(docRes.buffer);
  assert.match(text, /P0 全链路项目/);
  assert.match(text, /具备有效营业执照/);
  assert.match(text, /要求—响应—证据对照表/);
  assert.match(text, /报 价 文 件/);
  assert.match(text, /证明依据索引/);
  assert.equal(docxToText(docRes.buffer), text);
  const manifest = d.getExportManifest(ORG, exported.id, admin);
  assert.equal(manifest.schema, 'abs.export.manifest.v2');
  assert.equal(manifest.document.sha256, exported.document.sha256);

  // HTTP 下载：字节与 SHA-256 一致；未导出包（预览态）不可下载
  const { server } = createServer({ dataDir: dir, staticDir: path.resolve(__dirname, '../apps/web') });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = { 'X-Org-Id': ORG, 'X-Actor-Id': 'usr_admin', 'X-Actor-Role': 'admin' };
  try {
    const res = await fetch(`${base}/api/v1/export-packages/${exported.id}/document`, { headers });
    assert.equal(res.status, 200);
    const buf = Buffer.from(await res.arrayBuffer());
    assert.equal(res.headers.get('x-document-sha256'), exported.document.sha256);
    assert.equal(buf.length, exported.document.size);
    assert.equal(docxToText(buf), text);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('G1 CA 台账与递交包按项目平台匹配，不硬编码「合肥优质采」', () => {
  const d = new DomainService(tmpDir());
  const center = '合肥经济技术开发区公共资源交易中心';
  const p = d.createProject({ orgId: ORG, name: '区级中心项目', platform: center, actor: admin });
  // 仅有「合肥优质采」台账且适用范围不含该项目平台 → ca_valid 不通过
  d.upsertCaLedger({ orgId: ORG, platform: '合肥优质采', region: '安徽合肥', scope: '合肥优质采', actor: admin });
  const rd1 = d.getSubmissionReadiness(ORG, { projectId: p.id }, admin);
  const ca1 = rd1.checks.find((c) => c.key === 'ca_valid');
  assert.equal(ca1.pass, false);
  assert.match(ca1.label, /合肥经济技术开发区公共资源交易中心/);
  assert.match(ca1.reason, /不覆盖|缺失/);
  // 增加该区级中心自己的 CA 台账后可覆盖
  d.upsertCaLedger({ orgId: ORG, platform: center, region: '安徽合肥', scope: '全平台', actor: admin });
  const ca2 = d.getSubmissionReadiness(ORG, { projectId: p.id }, admin).checks.find((c) => c.key === 'ca_valid');
  assert.equal(ca2.pass, true);
  assert.match(ca2.label, /合肥经济技术开发区公共资源交易中心/);

  // 全链路递交包 platform / checklist 取项目自身平台
  const d2 = new DomainService(tmpDir());
  const { p: p2, chk } = buildReadyProject(d2, { platform: center });
  assert.equal(chk.can_export, true, JSON.stringify(chk.findings.filter((f) => f.level === 'blocking')));
  d2.reviewCheckReport(ORG, chk.id, { decision: 'approve' }, admin);
  const exp = d2.buildExportPackage(ORG, { projectId: p2.id }, admin);
  d2.exportExportPackage(ORG, exp.id, { confirm_code: 'P0-EXP-002' }, admin);
  const pkt = d2.createSubmissionPacket(ORG, { projectId: p2.id }, admin);
  assert.equal(pkt.platform, center);
  assert.match(pkt.checklist[1], /合肥经济技术开发区公共资源交易中心 CA KEY/);
  assert.doesNotMatch(pkt.checklist.join(''), /合肥优质采/);
});
