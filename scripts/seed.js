'use strict';

/**
 * 种子数据：生成 10 个历史项目样本（满足 PHASE1_BACKLOG 10 样本回放门槛）。
 * 用法：node scripts/seed.js [dataDir]
 */
const path = require('node:path');
const { DomainService } = require('../packages/domain/src');

const dataDir = process.argv[2] || path.resolve(__dirname, '../data');
const domain = new DomainService(dataDir);
const actor = { id: 'usr_admin', role: 'admin', org_id: 'org_demo' };
const orgId = 'org_demo';

const SAMPLES = [
  '2026年度宣传物料及标识标牌定点采购',
  '文明城市创建宣传展板及横幅制作',
  '办公印刷品及名片定点采购',
  '园区导视系统及标牌制作',
  '年度宣传品及会议物料采购',
  '户外广告喷绘及写真制作服务',
  '政务服务中心标识标牌采购项目',
  '文化墙及氛围布置制作',
  '宣传册与折页印刷服务',
  '会展物料及易拉宝制作采购',
];

const existingByCode = new Map(domain.listProjects(orgId, actor).map((p) => [p.code, p.id]));
const created = [];
for (const [i, name] of SAMPLES.entries()) {
  const code = `HIST-2026-${String(i + 1).padStart(3, '0')}`;
  if (existingByCode.has(code)) { created.push(existingByCode.get(code)); continue; }
  const p = domain.createProject({ orgId, name, code, source: '历史样本', actor });
  const f = domain.uploadFile({ orgId, projectId: p.id, name: '招标文件.pdf', category: 'tender_doc', content: `${name}|sample-${i}`, actor });
  const t = domain.createParseTask({ orgId, projectId: p.id, fileId: f.id, actor });
  domain.executeParseTask(orgId, t.id);
  domain.addElement({ orgId, projectId: p.id, kind: 'qualification', title: '具备有效营业执照', sourceLocator: { page: 1, block: 0 }, actor });
  domain.addElement({ orgId, projectId: p.id, kind: 'disqualification', title: '报价不得超过预算', sourceLocator: { page: 1, block: 1 }, actor });
  created.push(p.id);
}

console.log(`[seed] created ${created.length} sample projects in ${dataDir}`);

// Phase 2 演示样本（幂等：仅当商机库为空时写入）
if (domain.listOpportunities(orgId, actor).length === 0) {
  const OPPS = [
    { title: '2026年度广告物料及条幅定点采购', platform: '合肥优质采', region: '安徽合肥', procurement_method: '竞争性谈判', eval_method: '综合评分', budget: 1200000 },
    { title: '文明城市宣传标牌标志制作项目', platform: '合肥优质采', region: '安徽合肥', procurement_method: '商务谈判', eval_method: '综合评分', budget: 650000 },
    { title: '政务中心数码印刷及单页折页采购', platform: '安徽省公共资源交易中心', region: '安徽合肥', procurement_method: '竞争性磋商', eval_method: '综合评分', budget: 420000 },
    { title: '园区导视系统及名片制作', platform: '江苏公共资源交易中心', region: '江苏南京', procurement_method: '公开招标', eval_method: '性价比', budget: 800000 },
    { title: '户外媒体广告投放及网络推广服务', platform: '中国政府采购网', region: '上海', procurement_method: '公开招标', eval_method: '最低评标价', budget: 900000 },
  ];
  const opps = OPPS.map((o) => domain.collectOpportunity({ orgId, ...o, actor }));
  opps.forEach((o) => domain.evaluateCa({ orgId, opportunityId: o.id, actor }));

  const CMP = [
    { table: 'company_profile', data: { company_name: '示例广告有限公司', credit_code: '91310100XXXXXXXX', legal_representative: '—', registered_capital: '500万元', phone: '0000-00000000' }, sourceFile: '营业执照.pdf', sourcePage: 1 },
    { table: 'company_qualification', data: { name: '营业执照', cert_no: '91310100XXXXXXXX', valid_until: '2099-12-31' }, sourceFile: '营业执照.pdf', sourcePage: 1 },
    { table: 'company_equipment', data: { name: '大幅面喷绘机', model: 'EPSON S80600', qty: 2, capacity: '日产 300 ㎡' }, sourceFile: '设备清单.pdf', sourcePage: 1 },
    { table: 'company_performance', data: { project_name: '某政府年度宣传物料采购', client: '某单位', amount: 380000, contract_date: '2025-06-18' }, sourceFile: '合同扫描件.pdf', sourcePage: 3 },
    { table: 'company_price_history', data: { item_name: '条幅(喷绘布)', unit: '平方米', unit_price: 35, year: '2025' }, sourceFile: '历史报价单.pdf', sourcePage: 2 },
    { table: 'company_material_cost', data: { material_name: '喷绘布', spec: '520g', unit: '平方米', unit_cost: 18 }, sourceFile: '材料采购单.pdf', sourcePage: 1 },
    { table: 'company_case_assets', data: { title: '导视标牌样图', category: '标牌', craft: 'UV打印+烤漆' }, sourceFile: '样图册.pdf', sourcePage: 5 },
  ];
  const records = CMP.map((c) => domain.addCompanyRecord({ orgId, ...c, actor }));

  const firstProject = created[0];
  const qual = records.find((r) => r.name === '营业执照');
  domain.generateSection({ orgId, projectId: firstProject, chapter: '资格响应', mode: 'strict', evidenceIds: [qual.id], actor });
  domain.generateSection({ orgId, projectId: firstProject, chapter: '实施方案', mode: 'skeleton', actor });
  domain.initApproval(orgId, firstProject, actor);
  console.log(`[seed] phase2 samples: ${opps.length} opportunities, ${records.length} company records, 2 sections, 1 approval`);
}

// Phase 3 演示样本（幂等：仅当 CA 台账为空时写入）
if (domain.listCaLedger(orgId, actor).length === 0) {
  domain.upsertCaLedger({ orgId, platform: '合肥优质采', region: '安徽合肥', cost: 0,
    scope: '全平台', contact: 'CA 管理员', actor });
  domain.upsertCaLedger({ orgId, platform: '安徽省公共资源交易中心', region: '安徽合肥', cost: 300,
    lead_days: 7, valid_until: '2027-12-31', scope: '省平台', contact: 'CA 管理员', actor });
  const demoProject = created[2];
  domain.addRegistration({ orgId, projectId: demoProject, deposit_amount: 5000, actor });
  domain.scheduleBidOpening({ orgId, projectId: demoProject,
    openingAt: new Date(Date.now() + 3 * 86400000).toISOString(), remindDaysBefore: 1, actor });
  domain.initApproval(orgId, demoProject, actor);
  for (let i = 1; i <= 5; i++) domain.decideApproval(orgId, demoProject, { step: i, decision: 'approve' }, actor);

  // Phase 3 · P2 完整演示（新契约）：9 项门禁全绿 → 递交包 → 二次确认 → 回执登记 → 复核归档
  const p2Project = created[3];
  for (const el of domain.listElements(orgId, actor, { projectId: p2Project })) {
    if (el.status !== 'confirmed') domain.confirmElement(orgId, el.id, 'approve', actor);
  }
  const p2Evidence = domain.listCompanyRecords(orgId, 'company_qualification', actor)[0];
  const q = domain.estimateQuote({ orgId, projectId: p2Project, target_margin: 0.3,
    items: [{ name: '喷绘布', spec_craft: '520g', qty: 10, unit: '平方米', unit_cost: 18 }], actor });
  domain.confirmQuote(orgId, domain.finalizeQuote(orgId, q.id, {}, actor).id, actor);
  domain.freezeQuote(orgId, q.id, actor);
  const sec = domain.generateSection({ orgId, projectId: p2Project, chapter: '资格响应', mode: 'strict',
    evidenceIds: p2Evidence ? [p2Evidence.id] : [], actor });
  domain.reviewSection(orgId, sec.id, 'confirm', actor);
  const reg2 = domain.addRegistration({ orgId, projectId: p2Project, deposit_amount: 0, actor });
  domain.transitionRegistration(orgId, reg2.id, 'registered', {}, actor);
  domain.initApproval(orgId, p2Project, actor);
  for (let i = 1; i <= 5; i++) domain.decideApproval(orgId, p2Project, { step: i, decision: 'approve' }, actor);
  // 6.12 导出前检查 → 人工复核 → 6.11 正式导出：补齐递交门禁中的检查与导出两项
  const p2Check = domain.runPreExportCheck(orgId, { projectId: p2Project }, actor);
  if (p2Check.can_export) domain.reviewCheckReport(orgId, p2Check.id, { decision: 'approve' }, actor);
  else console.log(`[seed] p2 check blocked: ${JSON.stringify(p2Check.counts)} ${JSON.stringify(p2Check.findings.filter((f) => f.level === 'blocking').map((f) => f.code + ':' + f.message))}`);
  const p2Pkg = domain.buildExportPackage(orgId, { projectId: p2Project, note: 'P2 递交演示正式导出' }, actor);
  domain.exportExportPackage(orgId, p2Pkg.id, { confirm_code: 'EXP-P2-DEMO-001' }, actor);
  const readiness = domain.getSubmissionReadiness(orgId, { projectId: p2Project }, actor);
  if (readiness.ready) {
    const pkt = domain.createSubmissionPacket(orgId, { projectId: p2Project }, actor);
    domain.confirmSubmissionPacket(orgId, pkt.id, { confirmCode: 'CA-P2-DEMO-001' }, actor);
    const { receipt } = domain.registerSubmissionReceipt(orgId, pkt.id, {
      platform_receipt_no: 'HEFEI-CA-20260001', receipt_file: '回执单_HEFEI-CA-20260001.pdf',
      receipt_sha256: 'demo-receipt-sha256', packet_manifest_sha256: pkt.manifest_sha256,
    }, actor);
    domain.verifySubmissionReceipt(orgId, receipt.id, { decision: 'approve' }, actor);
    console.log(`[seed] phase3 P2 packet ${pkt.id} -> archived (readiness ${readiness.checks.length}/${readiness.checks.length})`);
  } else {
    console.log(`[seed] phase3 P2 readiness not ready: ${JSON.stringify(readiness.checks.filter((c) => !c.pass).map((c) => c.key))}`);
  }
  console.log('[seed] phase3 samples: 2 CA ledger, 2 registrations, 1 bid opening, 1 CA submission');
}

// Phase 4 演示样本（6.9 参数响应与偏离表 + 6.12 导出前检查门禁）
if (domain.listParamResponses(orgId, actor).length === 0) {
  const p4Project = created[4];
  const evidence = domain.listCompanyRecords(orgId, 'company_qualification', actor)[0];
  const samples = [
    { param_code: 'T-01', param_name: '喷绘布克重', requirement: '≥300 g/m²', response_value: '320',
      response_unit: 'g/m²', product: '喷绘布', section: '技术响应', scoring_item: '材料质量',
      evidence_id: evidence && evidence.id },
    { param_code: 'T-02', param_name: '日产能', requirement: '≥200 平方米', response_value: '300',
      response_unit: '平方米', product: '喷绘布', section: '技术响应', scoring_item: '供货能力' },
    { param_code: 'T-03', param_name: '交付周期', requirement: '<= 3 天', response_value: '5',
      response_unit: '天', product: '标牌', section: '商务响应', scoring_item: '交付时效' },
    { param_code: 'T-04', param_name: '质保年限', requirement: '≥ 2 年', response_value: '',
      response_unit: '年', product: '标牌', section: '商务响应', scoring_item: '售后服务' },
  ];
  const saved = samples.map((s) => domain.upsertParamResponse(orgId, { ...s, project_id: p4Project }, actor));
  domain.confirmParamResponse(orgId, saved[0].id, {}, actor);
  domain.confirmParamResponse(orgId, saved[1].id, {}, actor);
  const matrix = domain.getResponseMatrix(orgId, { projectId: p4Project }, actor);
  console.log(`[seed] phase4 param responses: ${saved.length} items, warnings ${matrix.warnings.length}, blocking ${matrix.blocking_warnings.length}`);

  // 生成一份导出前检查报告（反映当前真实门禁状态，不人工伪造通过）
  const chk = domain.runPreExportCheck(orgId, { projectId: p4Project }, actor);
  console.log(`[seed] phase4 check report: ${chk.id} status=${chk.status} can_export=${chk.can_export} blocking=${chk.counts.blocking}`);
}

// Phase 4 · 6.11 文件组装与导出演示样本（幂等：按演示项目编码判重）
if (!domain.listProjects(orgId, actor).some((x) => x.code === 'DEMO-611-001')) {
  const clean = domain.createProject({ orgId, name: '6.11 组装导出演示（门禁全绿）', code: 'DEMO-611-001', actor });
  domain.uploadFile({ orgId, projectId: clean.id, name: '招标文件.pdf', category: 'tender_doc', content: 'clean-demo', actor });
  domain.addElement({ orgId, projectId: clean.id, kind: 'qualification', title: '具备有效营业执照', actor });
  domain.addElement({ orgId, projectId: clean.id, kind: 'disqualification', title: '报价不得超过预算', actor });
  for (const el of domain.listElements(orgId, actor, { projectId: clean.id })) {
    domain.confirmElement(orgId, el.id, 'approve', actor);
  }
  const evidence = domain.listCompanyRecords(orgId, 'company_qualification', actor)[0];
  const q = domain.calculateQuote({ orgId, projectId: clean.id,
    items: [{ name: '条幅', qty: 10, unit_cost: 30, unit_price: 50 }], actor });
  domain.submitQuoteReview(orgId, q.id, actor);
  domain.confirmQuote(orgId, q.id, actor);
  domain.freezeQuote(orgId, q.id, actor);
  const sec = domain.generateSection({ orgId, projectId: clean.id, chapter: '资格响应', mode: 'strict',
    evidenceIds: evidence ? [evidence.id] : [], actor });
  domain.reviewSection(orgId, sec.id, 'confirm', actor);
  domain.initApproval(orgId, clean.id, actor);
  for (let i = 1; i <= 5; i++) domain.decideApproval(orgId, clean.id, { step: i, decision: 'approve' }, actor);
  const chk = domain.runPreExportCheck(orgId, { projectId: clean.id }, actor);
  if (chk.can_export) domain.reviewCheckReport(orgId, chk.id, { decision: 'approve' }, actor);
  const pkg = domain.buildExportPackage(orgId, { projectId: clean.id, note: '演示全绿组装导出' }, actor);
  const exported = domain.exportExportPackage(orgId, pkg.id, { confirm_code: 'EXP-DEMO-001' }, actor);
  domain.archiveExportPackage(orgId, exported.id, actor);
  const blockedPreview = domain.buildExportPackage(orgId, { projectId: created[5],
    note: '差异报告演示（门禁未放行，禁止导出）' }, actor);
  console.log(`[seed] phase4 6.11 export: ${pkg.id} -> ${exported.status} (nodes ${pkg.stats.nodes}, evidence ${pkg.stats.evidence}); blocked preview ${blockedPreview.id} can_export=${blockedPreview.gate.can_export}`);
}

// Phase 5 · 每日自动采集与参与可行性甄选演示数据（幂等）
const fs = require('node:fs');
const today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
const srcFile = path.join(dataDir, 'crawl_sources.json');
if (!fs.existsSync(srcFile)) {
  const N = (title, platform, region, procurement_method, eval_method, budget,
    notice_no, day_offset, deadline_offset_days, extra = {}) => ({
    title, platform, region, procurement_method, eval_method, budget,
    notice_no, day_offset, deadline_offset_days,
    source_url: `https://public.example.com/notices/${notice_no}`, ...extra,
  });
  const NOTICES = [
    N('2026年度宣传物料及条幅定点采购', '合肥优质采', '安徽合肥', '竞争性谈判', '综合评分', 1180000, 'HF-2026-001', 0, 21),
    N('政务服务中心标识标牌制作项目', '合肥优质采', '安徽合肥', '商务谈判', '综合评分', 680000, 'HF-2026-002', 0, 16),
    N('园区导视系统及门头标牌采购', '安徽省公共资源交易中心', '安徽合肥', '竞争性磋商', '综合评分', 420000, 'AH-2026-003', 0, 12),
    N('户外媒体广告投放及网络推广服务', '中国政府采购网', '上海', '公开招标', '最低评标价', 900000, 'GG-2026-004', 0, 30), // 噪声：应被过滤
    N('2026年度宣传物料及条幅定点采购', '合肥优质采', '安徽合肥', '竞争性谈判', '综合评分', 1180000, 'HF-2026-001', 0, 21), // 同批次重复：应被去重
    N('文明城市创建宣传展板及横幅制作', '合肥优质采', '安徽合肥', '竞争性谈判', '综合评分', 560000, 'HF-2026-006', 1, 18),
    N('宣传册与折页印刷服务采购', '安徽省公共资源交易中心', '安徽芜湖', '询价', '性价比', 260000, 'AH-2026-007', 1, 9),
    N('江苏园区导视标牌采购', '江苏公共资源交易中心', '江苏南京', '公开招标', '综合评分', 780000, 'JS-2026-008', 1, 25), // 区域外：应被过滤
    N('办公印刷品及名片定点采购', '合肥优质采', '安徽合肥', '询价', '综合评分', 320000, 'HF-2026-009', 2, 14),
    N('会展物料及易拉宝制作采购', '安徽合肥公共资源交易中心', '安徽合肥', '竞争性磋商', '综合评分', 470000, 'HF-2026-010', 2, 2), // 时间不足：需复核
    N('文化墙及氛围布置写真喷绘', '安徽省公共资源交易中心', '安徽合肥', '公开招标', '性价比', 640000, 'AH-2026-011', 3, 20),
    N('年度宣传品海报及单页印刷', '中国政府采购网', '安徽合肥', '公开招标', '最低评标价', 180000, 'GG-2026-012', 3, 15), // 平台梯队 3 / 低分：需复核
    N('标识标牌及工牌制作零星采购', '合肥优质采', '安徽合肥', '商务谈判', '综合评分', 150000, 'HF-2026-013', 4, 10),
    N('户外广告喷绘及写真制作服务', '合肥优质采', '安徽合肥', '竞争性谈判', '综合评分', 520000, 'HF-2026-014', 5, 19),
    N('导视系统升级及标牌维护', '安徽省公共资源交易中心', '安徽合肥', '竞争性磋商', '性价比', 880000, 'AH-2026-015', 6, 22),
  ];
  fs.writeFileSync(srcFile, JSON.stringify({ baseline_date: today, cycle_days: 7, notices: NOTICES }, null, 2), 'utf8');
  console.log(`[seed] phase5 public source: ${NOTICES.length} notices -> ${srcFile}`);
}

if (domain.listCrawlRules(orgId, actor).length === 0) {
  domain.upsertCrawlRule({ orgId, name: '合肥及安徽 · 广告制作类每日采集',
    regions: ['合肥', '安徽'], categories: ['material', 'banner', 'sign', 'print'],
    platforms: ['合肥优质采', '安徽合肥公共资源交易中心', '安徽省公共资源交易中心', '中国政府采购网'],
    schedule_time: '08:30',
    conditions: { min_score: 65, min_budget: 50000, max_budget: 0, max_tier: 2, min_days_to_deadline: 3 },
    actor });
  const pausedRule = domain.upsertCrawlRule({ orgId, name: '长三角周边 · 标牌标识专题（默认停用）',
    regions: ['江苏', '浙江', '上海'], categories: ['sign', 'card'],
    platforms: ['江苏公共资源交易中心', '浙江公共资源交易中心', '上海公共资源交易中心'],
    schedule_time: '09:00', actor });
  domain.toggleCrawlRule(orgId, pausedRule.id, false, actor);
  console.log('[seed] phase5 crawl rules: 2 (1 active, 1 paused)');
}

const mgmt = domain.getManagementDashboard(orgId, actor);
console.log('[seed] phase4 6.13 metrics:', JSON.stringify(mgmt.kpis));

(async () => {
  const r = await domain.runDailyHarvest(orgId, { date: today, actor });
  // 补两类甄选样本：历史商机「截止日期未知 → 需人工复核」「投放/媒体噪声 → 不建议参与」
  const active = domain.listCrawlRules(orgId, actor).find((x) => x.status === 'active');
  if (active) {
    const checked = new Set(domain.listFeasibilityChecks(orgId, actor).map((f) => f.opportunity_id));
    for (const title of ['政务中心数码印刷及单页折页采购', '户外媒体广告投放及网络推广服务']) {
      const o = domain.listOpportunities(orgId, actor).find((x) => x.title === title);
      if (o && !checked.has(o.id)) {
        const f = domain.runFeasibilityCheck(orgId, { opportunityId: o.id, ruleId: active.id }, actor);
        console.log(`[seed] phase5 sample check: ${f.verdict_label} - ${title}`);
      }
    }
  }
  const brief = domain.getLatestBrief(orgId, actor, { date: today });
  console.log('[seed] phase5 harvest:', JSON.stringify(r.runs));
  console.log(`[seed] phase5 brief: ${brief ? brief.id : 'none'} recommended=${brief ? brief.recommended.length : 0} review=${brief ? brief.review.length : 0}`);
  console.log('[seed] dashboard:', JSON.stringify(domain.dashboard(orgId, actor)));
})().catch((e) => { console.error('[seed] phase5 harvest failed:', e.message); process.exitCode = 1; });
