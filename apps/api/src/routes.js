'use strict';

/** 路由表：统一前缀 /api/v1，长任务采用 Init-Step-Poll 模式 */
function buildRoutes(domain) {
  const P = '/api/v1';
  const routes = [];
  const reg = (method, path, handler, idempotent = false) => {
    const escaped = path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/:[A-Za-z_]+/g, '([^/]+)');
    routes.push({ method, path, pattern: new RegExp(`^${escaped}$`), handler, idempotent });
  };

  // 工作台
  reg('GET', `${P}/dashboard`, ({ orgId, actor }) => domain.dashboard(orgId, actor));

  // 用户与权限
  reg('POST', `${P}/users`, ({ orgId, body, actor, requestId }) =>
    domain.createUser({ orgId, ...body, actor: { ...actor, requestId } }), true);
  reg('GET', `${P}/users`, ({ orgId, actor }) => domain.listUsers(orgId, actor));
  reg('GET', `${P}/permissions`, ({ actor }) => {
    domain.assertPermission(actor, 'project:read');
    return { role: actor.role, permissions: domain.store.state.roles[actor.role]?.permissions || [] };
  });

  // 项目
  reg('POST', `${P}/projects`, ({ orgId, body, actor, requestId }) =>
    domain.createProject({ orgId, ...body, actor: { ...actor, requestId }, requestId }), true);
  reg('GET', `${P}/projects`, ({ orgId, actor, url }) =>
    domain.listProjects(orgId, actor, { status: url.searchParams.get('status') || undefined }));
  reg('GET', `${P}/projects/:id`, ({ orgId, actor, pathname }) =>
    domain.getProject(orgId, pathname.split('/').pop(), actor));
  reg('POST', `${P}/projects/:id/transition`, ({ orgId, body, actor, requestId, pathname }) =>
    domain.transitionProject(orgId, pathname.split('/')[4], body.status, { ...actor, requestId }, requestId, body.expected_version), true);
  reg('DELETE', `${P}/projects/:id`, ({ orgId, actor, requestId, pathname }) =>
    domain.softDeleteEntity('projects', orgId, pathname.split('/').pop(), actor, requestId));

  // 文件中心
  reg('POST', `${P}/files`, ({ orgId, body, actor, requestId }) =>
    domain.uploadFile({ orgId, ...body, actor: { ...actor, requestId }, requestId }), true);
  reg('GET', `${P}/files`, ({ orgId, actor, url }) =>
    domain.listFiles(orgId, actor, { projectId: url.searchParams.get('project_id') || undefined }));
  reg('GET', `${P}/files/:id`, ({ orgId, actor, pathname }) =>
    domain.getFile(orgId, pathname.split('/').pop(), actor));
  reg('DELETE', `${P}/files/:id`, ({ orgId, actor, requestId, pathname }) =>
    domain.deleteFile(orgId, pathname.split('/')[4], { ...actor, requestId }, requestId));
  reg('POST', `${P}/files/:id/restore`, ({ orgId, body, actor, requestId, pathname }) => {
    const id = pathname.split('/').slice(-2)[0];
    domain.assertFileVersion(orgId, id, body.expected_version, actor);
    return domain.restoreFile(orgId, id, { ...actor, requestId }, requestId);
  }, true);
  reg('GET', `${P}/files/versions`, ({ orgId, actor, url }) =>
    domain.getFileVersions(orgId, url.searchParams.get('name'), url.searchParams.get('project_id'), actor));
  reg('POST', `${P}/files/:id/classify`, ({ orgId, body, actor, requestId, pathname }) =>
    domain.classifyFile(orgId, pathname.split('/')[4], body.category, { ...actor, requestId }, requestId), true);
  reg('POST', `${P}/files/:id/scan`, ({ orgId, body, actor, requestId, pathname }) =>
    domain.completeFileScan(orgId, pathname.split('/')[4], body.decision, { ...actor, requestId }, requestId), true);

  // 解析任务 Init-Step-Poll
  reg('POST', `${P}/parse-tasks`, ({ orgId, body, actor, requestId }) => {
    const task = domain.createParseTask({ orgId, ...body, actor: { ...actor, requestId }, requestId });
    setImmediate(() => domain.executeParseTask(orgId, task.id, { forceFail: !!body.simulate_failure }));
    return task;
  }, true);
  reg('GET', `${P}/parse-tasks/:id`, ({ orgId, actor, pathname }) =>
    domain.getParseTask(orgId, pathname.split('/').pop(), actor));
  reg('GET', `${P}/parse-tasks`, ({ orgId, actor, url }) =>
    domain.listParseTasks(orgId, actor, { projectId: url.searchParams.get('project_id') || undefined }));
  reg('POST', `${P}/parse-tasks/:id/retry`, ({ orgId, actor, requestId, pathname }) => {
    const task = domain.retryParseTask(orgId, pathname.split('/')[4], { ...actor, requestId }, requestId);
    setImmediate(() => domain.executeParseTask(orgId, task.id));
    return task;
  }, true);

  // 解析产出文档（P2-1：解析结果可读）
  reg('GET', `${P}/documents/:id`, ({ orgId, actor, pathname }) =>
    domain.getDocument(orgId, pathname.split('/')[4], actor));
  reg('GET', `${P}/projects/:id/documents`, ({ orgId, actor, pathname }) =>
    domain.listDocuments(orgId, actor, { projectId: pathname.split('/')[4] }));

  // 招标要素
  reg('POST', `${P}/elements`, ({ orgId, body, actor, requestId }) =>
    domain.addElement({ orgId, ...body, actor: { ...actor, requestId }, requestId }), true);
  reg('GET', `${P}/elements`, ({ orgId, actor, url }) =>
    domain.listElements(orgId, actor, {
      projectId: url.searchParams.get('project_id') || undefined,
      kind: url.searchParams.get('kind') || undefined,
    }));
  reg('POST', `${P}/elements/:id/confirm`, ({ orgId, body, actor, requestId, pathname }) =>
    domain.confirmElement(orgId, pathname.split('/')[4], body.decision, { ...actor, requestId }, requestId), true);

  // 报价中心（测算 → 提交复核 → 人工确认 → 冻结，全程审计留痕）
  // 历史兼容入口（formula_v1）：正式报价统一走 /quotes/estimate（pricing_v2）
  reg('POST', `${P}/quotes/calculate`, ({ orgId, body, actor, requestId }) => {
    const quote = domain.calculateQuote({ orgId, ...body, actor: { ...actor, requestId }, requestId });
    return { ...quote, deprecated: true, engine: 'formula_v1 (legacy)',
      deprecation_note: '历史兼容路径，正式报价请使用 POST /quotes/estimate（pricing_v2）' };
  }, true);
  reg('POST', `${P}/quotes/:id/submit-review`, ({ orgId, actor, requestId, pathname }) =>
    domain.submitQuoteReview(orgId, pathname.split('/')[4], { ...actor, requestId }, requestId), true);
  reg('POST', `${P}/quotes/:id/confirm`, ({ orgId, actor, requestId, pathname }) =>
    domain.confirmQuote(orgId, pathname.split('/')[4], { ...actor, requestId }, requestId), true);
  reg('POST', `${P}/quotes/:id/freeze`, ({ orgId, actor, requestId, pathname }) =>
    domain.freezeQuote(orgId, pathname.split('/')[4], { ...actor, requestId }, requestId), true);
  reg('GET', `${P}/quotes`, ({ orgId, actor }) => domain.listQuotes(orgId, actor));
  reg('GET', `${P}/quotes/config`, ({ actor }) => domain.pricingConfig(actor));
  reg('POST', `${P}/quotes/estimate`, ({ orgId, body, actor, requestId }) =>
    domain.estimateQuote({ orgId, ...body, actor: { ...actor, requestId }, requestId }), true);
  reg('POST', `${P}/quotes/:id/finalize`, ({ orgId, body, actor, requestId, pathname }) =>
    domain.finalizeQuote(orgId, pathname.split('/')[4], body || {}, { ...actor, requestId }, requestId), true);
  reg('GET', `${P}/quotes/:id`, ({ orgId, actor, pathname }) =>
    domain.getQuote(orgId, pathname.split('/').pop(), actor));

  // 企业知识库
  reg('POST', `${P}/knowledge`, ({ orgId, body, actor, requestId }) =>
    domain.addKnowledge({ orgId, ...body, actor: { ...actor, requestId }, requestId }), true);
  reg('GET', `${P}/knowledge`, ({ orgId, actor }) => domain.listKnowledge(orgId, actor));

  // 项目任务
  reg('POST', `${P}/tasks`, ({ orgId, body, actor, requestId }) =>
    domain.addTask({ orgId, ...body, actor: { ...actor, requestId }, requestId }), true);
  reg('GET', `${P}/tasks`, ({ orgId, actor, url }) =>
    domain.listTasks(orgId, actor, { projectId: url.searchParams.get('project_id') || undefined }));

  // ---------- Phase 2：商机雷达与优先级评分卡 ----------
  reg('GET', `${P}/radar/config`, ({ actor }) => domain.radarConfig(actor));
  reg('POST', `${P}/opportunities`, ({ orgId, body, actor, requestId }) =>
    domain.collectOpportunity({ orgId, ...body, actor: { ...actor, requestId }, requestId }), true);
  reg('GET', `${P}/opportunities`, ({ orgId, actor, url }) =>
    domain.listOpportunities(orgId, actor, {
      grade: url.searchParams.get('grade') || undefined,
      onlyAd: url.searchParams.get('only_ad') || undefined,
    }));
  reg('POST', `${P}/opportunities/:id/score`, ({ orgId, actor, requestId, pathname }) =>
    domain.scoreOpportunityById(orgId, pathname.split('/')[4], { ...actor, requestId }, requestId), true);
  reg('POST', `${P}/opportunities/:id/convert`, ({ orgId, body, actor, requestId, pathname }) =>
    domain.convertOpportunity(orgId, pathname.split('/')[4], body || {}, { ...actor, requestId }, requestId), true);
  reg('POST', `${P}/opportunities/:id/ca-evaluate`, ({ orgId, body, actor, requestId, pathname }) =>
    domain.evaluateCa({ orgId, opportunityId: pathname.split('/')[4], params: body || {}, actor: { ...actor, requestId }, requestId }), true);
  reg('GET', `${P}/ca-decisions`, ({ orgId, actor }) => domain.listCaDecisions(orgId, actor));

  // ---------- Phase 2：近三年公司资料业绩库（7 张表） ----------
  reg('GET', `${P}/company/schema`, ({ actor }) => domain.companySchema(actor));
  reg('GET', `${P}/company/overview`, ({ orgId, actor }) => domain.companyOverview(orgId, actor));
  reg('POST', `${P}/company/:table`, ({ orgId, body, actor, requestId, pathname }) =>
    domain.addCompanyRecord({ orgId, table: pathname.split('/')[4], ...body, actor: { ...actor, requestId }, requestId }), true);
  reg('GET', `${P}/company/:table`, ({ orgId, actor, url, pathname }) =>
    domain.listCompanyRecords(orgId, pathname.split('/')[4], actor, { includeExpired: url.searchParams.get('include_expired') }));

  // ---------- Phase 2：智能编制与 5 级人工审批流 ----------
  reg('POST', `${P}/sections/generate`, ({ orgId, body, actor, requestId }) =>
    domain.generateSection({ orgId, ...body, actor: { ...actor, requestId }, requestId }), true);
  reg('GET', `${P}/sections`, ({ orgId, actor, url }) =>
    domain.listSections(orgId, actor, { projectId: url.searchParams.get('project_id') || undefined }));
  reg('POST', `${P}/sections/:id/review`, ({ orgId, body, actor, requestId, pathname }) =>
    domain.reviewSection(orgId, pathname.split('/')[4], body.decision, { ...actor, requestId }, requestId), true);
  reg('POST', `${P}/approvals/init`, ({ orgId, body, actor, requestId }) =>
    domain.initApproval(orgId, body.project_id, { ...actor, requestId }, requestId), true);
  reg('GET', `${P}/approvals`, ({ orgId, actor }) => domain.listApprovals(orgId, actor));
  reg('GET', `${P}/approvals/:projectId`, ({ orgId, actor, pathname }) =>
    domain.getApproval(orgId, pathname.split('/')[4], actor));
  reg('POST', `${P}/approvals/:projectId/decide`, ({ orgId, body, actor, requestId, pathname }) =>
    domain.decideApproval(orgId, pathname.split('/')[4], body, { ...actor, requestId }, requestId), true);

  // ---------- Phase 2 补齐：决策依据卡片（6.2 节） ----------
  reg('GET', `${P}/decision-card`, ({ orgId, actor, url }) =>
    domain.getDecisionCard(orgId, {
      projectId: url.searchParams.get('project_id') || undefined,
      opportunityId: url.searchParams.get('opportunity_id') || undefined,
    }, actor));

  // ---------- Phase 3：CA 台账与逐项目授权递交二次确认 ----------
  reg('GET', `${P}/ca-ledger`, ({ orgId, actor }) => domain.listCaLedger(orgId, actor));
  reg('POST', `${P}/ca-ledger`, ({ orgId, body, actor, requestId }) =>
    domain.upsertCaLedger({ orgId, ...body, actor: { ...actor, requestId }, requestId }), true);
  reg('POST', `${P}/ca-submissions/confirm`, ({ orgId, body, actor, requestId }) =>
    domain.confirmCaSubmission({ orgId, ...body, actor: { ...actor, requestId }, requestId }), true);
  reg('GET', `${P}/ca-submissions`, ({ orgId, actor, url }) =>
    domain.listCaSubmissions(orgId, actor, { projectId: url.searchParams.get('project_id') || undefined }));

  // ---------- Phase 3：报名 / 保证金 / 回执台账 ----------
  reg('POST', `${P}/registrations`, ({ orgId, body, actor, requestId }) =>
    domain.addRegistration({ orgId, ...body, actor: { ...actor, requestId }, requestId }), true);
  reg('GET', `${P}/registrations`, ({ orgId, actor, url }) =>
    domain.listRegistrations(orgId, actor, { projectId: url.searchParams.get('project_id') || undefined }));
  reg('POST', `${P}/registrations/:id/transition`, ({ orgId, body, actor, requestId, pathname }) =>
    domain.transitionRegistration(orgId, pathname.split('/')[4], body.status, body || {}, { ...actor, requestId }, requestId), true);

  // ---------- Phase 3：开标提醒与唱标辅助对照 ----------
  reg('GET', `${P}/bid-openings/reminders`, ({ orgId, actor, url }) =>
    domain.getDueReminders(orgId, actor, { asOf: url.searchParams.get('as_of') || undefined }));
  reg('POST', `${P}/bid-openings`, ({ orgId, body, actor, requestId }) =>
    domain.scheduleBidOpening({ orgId, ...body, actor: { ...actor, requestId }, requestId }), true);
  reg('GET', `${P}/bid-openings`, ({ orgId, actor, url }) =>
    domain.listBidOpenings(orgId, actor, { projectId: url.searchParams.get('project_id') || undefined }));
  reg('POST', `${P}/bid-openings/:id/compare`, ({ orgId, body, actor, requestId, pathname }) =>
    domain.recordBidComparison(orgId, pathname.split('/')[4], body || {}, { ...actor, requestId }, requestId), true);

  // ---------- Phase 3 · P2：CA 授权递交对接（7 条路由） ----------
  reg('GET', `${P}/projects/:id/submission-readiness`, ({ orgId, actor, requestId, pathname }) =>
    domain.getSubmissionReadiness(orgId, { projectId: pathname.split('/')[4] }, actor, requestId));
  reg('POST', `${P}/submission-packets`, ({ orgId, body, actor, requestId }) =>
    domain.createSubmissionPacket(orgId, body || {}, { ...actor, requestId }, requestId), true);
  reg('GET', `${P}/submission-packets`, ({ orgId, actor, url }) =>
    domain.listSubmissionPackets(orgId, actor, { projectId: url.searchParams.get('project_id') || undefined }));
  reg('GET', `${P}/submission-packets/:id`, ({ orgId, actor, pathname }) =>
    domain.getSubmissionPacket(orgId, pathname.split('/')[4], actor));
  reg('POST', `${P}/submission-packets/:id/confirm`, ({ orgId, body, actor, requestId, pathname }) =>
    domain.confirmSubmissionPacket(orgId, pathname.split('/')[4], body || {}, { ...actor, requestId }, requestId), true);
  reg('POST', `${P}/submission-packets/:id/receipt`, ({ orgId, body, actor, requestId, pathname }) =>
    domain.registerSubmissionReceipt(orgId, pathname.split('/')[4], body || {}, { ...actor, requestId }, requestId), true);
  reg('POST', `${P}/submission-receipts/:id/verify`, ({ orgId, body, actor, requestId, pathname }) =>
    domain.verifySubmissionReceipt(orgId, pathname.split('/')[4], body || {}, { ...actor, requestId }, requestId), true);

  // Phase 4 · 6.9 参数响应与偏离表
  reg('POST', `${P}/param-responses`, ({ orgId, body, actor, requestId }) =>
    domain.upsertParamResponse(orgId, body || {}, { ...actor, requestId }, requestId), true);
  reg('PUT', `${P}/param-responses/:id`, ({ orgId, body, actor, requestId, pathname }) =>
    domain.upsertParamResponse(orgId, { ...(body || {}), id: pathname.split('/')[4] }, { ...actor, requestId }, requestId), true);
  reg('POST', `${P}/param-responses/:id/confirm`, ({ orgId, body, actor, requestId, pathname }) =>
    domain.confirmParamResponse(orgId, pathname.split('/')[4], body || {}, { ...actor, requestId }, requestId), true);
  reg('GET', `${P}/param-responses`, ({ orgId, actor, url }) =>
    domain.listParamResponses(orgId, actor, {
      projectId: url.searchParams.get('project_id') || undefined,
      product: url.searchParams.get('product') || undefined,
      section: url.searchParams.get('section') || undefined,
      scoringItem: url.searchParams.get('scoring_item') || undefined,
      deviationType: url.searchParams.get('deviation_type') || undefined,
    }));
  reg('GET', `${P}/param-responses/:id`, ({ orgId, actor, pathname }) =>
    domain.getParamResponse(orgId, pathname.split('/')[4], actor));
  reg('GET', `${P}/response-matrix`, ({ orgId, actor, url }) =>
    domain.getResponseMatrix(orgId, { projectId: url.searchParams.get('project_id') || undefined }, actor));

  // Phase 4 · 6.12 导出前检查门禁与复核
  reg('POST', `${P}/check-reports`, ({ orgId, body, actor, requestId }) =>
    domain.runPreExportCheck(orgId, body || {}, { ...actor, requestId }, requestId), true);
  reg('GET', `${P}/check-reports`, ({ orgId, actor, url }) =>
    domain.listCheckReports(orgId, actor, { projectId: url.searchParams.get('project_id') || undefined }));
  reg('GET', `${P}/check-reports/:id`, ({ orgId, actor, pathname }) =>
    domain.getCheckReport(orgId, pathname.split('/')[4], actor));
  reg('POST', `${P}/check-reports/:id/review`, ({ orgId, body, actor, requestId, pathname }) =>
    domain.reviewCheckReport(orgId, pathname.split('/')[4], body || {}, { ...actor, requestId }, requestId), true);
  reg('GET', `${P}/export-gate`, ({ orgId, actor, url }) =>
    domain.getExportGate(orgId, { projectId: url.searchParams.get('project_id') || undefined }, actor));

  // Phase 4 · 6.11 文件组装与导出（预览须先于 :id 匹配）
  reg('GET', `${P}/export-packages/preview`, ({ orgId, actor, url }) =>
    domain.getAssemblyPreview(orgId, { projectId: url.searchParams.get('project_id') || undefined }, actor));
  reg('POST', `${P}/export-packages`, ({ orgId, body, actor, requestId }) =>
    domain.buildExportPackage(orgId, body || {}, { ...actor, requestId }, requestId), true);
  reg('GET', `${P}/export-packages`, ({ orgId, actor, url }) =>
    domain.listExportPackages(orgId, actor, { projectId: url.searchParams.get('project_id') || undefined }));
  reg('GET', `${P}/export-packages/:id`, ({ orgId, actor, pathname }) =>
    domain.getExportPackage(orgId, pathname.split('/')[4], actor));
  reg('GET', `${P}/export-packages/:id/manifest`, ({ orgId, actor, pathname }) =>
    domain.getExportManifest(orgId, pathname.split('/')[4], actor));
  reg('POST', `${P}/export-packages/:id/export`, ({ orgId, body, actor, requestId, pathname }) =>
    domain.exportExportPackage(orgId, pathname.split('/')[4], body || {}, { ...actor, requestId }, requestId), true);
  reg('POST', `${P}/export-packages/:id/archive`, ({ orgId, actor, requestId, pathname }) =>
    domain.archiveExportPackage(orgId, pathname.split('/')[4], { ...actor, requestId }, requestId), true);

  // Phase 4 · 6.13 统计与管理驾驶舱（只读）
  reg('GET', `${P}/management-dashboard`, ({ orgId, actor, url }) =>
    domain.getManagementDashboard(orgId, actor, { asOf: url.searchParams.get('as_of') || undefined }));

  // Phase 5 · 每日自动采集与参与可行性甄选
  reg('GET', `${P}/harvest/config`, ({ actor }) => domain.harvestConfig(actor));
  // 合规采集通道能力（站点适配器清单）
  reg('GET', `${P}/harvest/sources`, ({ actor }) => domain.listSourceAdapters(actor));
  // 人工页面快照离线解析（只读转换，不发起任何网络请求）
  reg('POST', `${P}/harvest/source-snapshots/parse`, ({ orgId, body, actor }) =>
    domain.parseSourceSnapshot(orgId, body || {}, actor));
  reg('GET', `${P}/crawl-rules`, ({ orgId, actor }) => domain.listCrawlRules(orgId, actor));
  reg('POST', `${P}/crawl-rules`, ({ orgId, body, actor, requestId }) =>
    domain.upsertCrawlRule({ orgId, ...body, actor: { ...actor, requestId }, requestId }), true);
  reg('POST', `${P}/crawl-rules/:id/toggle`, ({ orgId, body, actor, requestId, pathname }) =>
    domain.toggleCrawlRule(orgId, pathname.split('/')[4], body.enabled !== false,
      { ...actor, requestId }, requestId), true);
  // 触发当日采集（异步：可能走 HTTP 公开源，故路由非幂等，领域层按 日期+规则 自行幂等）
  reg('POST', `${P}/crawl-runs/trigger`, ({ orgId, body, actor, requestId }) =>
    domain.runDailyHarvest(orgId, { date: body.date, ruleId: body.rule_id || body.ruleId,
      force: body.force === true, actor: { ...actor, requestId }, requestId }));
  reg('GET', `${P}/harvest-alerts`, ({ orgId, actor, url }) =>
    domain.listHarvestAlerts(orgId, actor, {
      date: url.searchParams.get('date') || undefined,
      status: url.searchParams.get('status') || undefined,
    }));
  reg('GET', `${P}/crawl-runs`, ({ orgId, actor, url }) =>
    domain.listCrawlRuns(orgId, actor, { date: url.searchParams.get('date') || undefined }));
  reg('GET', `${P}/daily-briefs/latest`, ({ orgId, actor, url }) =>
    domain.getLatestBrief(orgId, actor, { date: url.searchParams.get('date') || undefined }));
  reg('GET', `${P}/daily-briefs`, ({ orgId, actor }) => domain.listDailyBriefs(orgId, actor));
  reg('GET', `${P}/feasibility-checks`, ({ orgId, actor, url }) =>
    domain.listFeasibilityChecks(orgId, actor, {
      verdict: url.searchParams.get('verdict') || undefined,
      status: url.searchParams.get('status') || undefined,
    }));
  // 可行性甄选可随规则/商机状态反复重评（重评产生新结论并留痕，不做自动幂等）
  reg('POST', `${P}/feasibility-checks`, ({ orgId, body, actor, requestId }) =>
    domain.runFeasibilityCheck(orgId, { opportunityId: body.opportunity_id || body.opportunityId,
      ruleId: body.rule_id || body.ruleId }, { ...actor, requestId }, requestId));
  reg('POST', `${P}/feasibility-checks/:id/confirm`, ({ orgId, body, actor, requestId, pathname }) =>
    domain.confirmFeasibility(orgId, pathname.split('/')[4], body || {}, { ...actor, requestId }, requestId), true);

  // 审计日志
  reg('GET', `${P}/audit-logs`, ({ orgId, actor, url }) =>
    domain.listAudit(orgId, actor, {
      targetType: url.searchParams.get('target_type') || undefined,
      limit: Math.min(Number(url.searchParams.get('limit')) || 100, 500),
    }));

  return routes;
}

module.exports = { buildRoutes };
