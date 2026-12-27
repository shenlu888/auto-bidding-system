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
  reg('GET', `${P}/files/versions`, ({ orgId, actor, url }) =>
    domain.getFileVersions(orgId, url.searchParams.get('name'), url.searchParams.get('project_id'), actor));
  reg('POST', `${P}/files/:id/classify`, ({ orgId, body, actor, requestId, pathname }) =>
    domain.classifyFile(orgId, pathname.split('/')[4], body.category, { ...actor, requestId }, requestId), true);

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
  reg('POST', `${P}/quotes/calculate`, ({ orgId, body, actor, requestId }) =>
    domain.calculateQuote({ orgId, ...body, actor: { ...actor, requestId }, requestId }), true);
  reg('POST', `${P}/quotes/:id/submit-review`, ({ orgId, actor, requestId, pathname }) =>
    domain.submitQuoteReview(orgId, pathname.split('/')[4], { ...actor, requestId }, requestId), true);
  reg('POST', `${P}/quotes/:id/confirm`, ({ orgId, actor, requestId, pathname }) =>
    domain.confirmQuote(orgId, pathname.split('/')[4], { ...actor, requestId }, requestId), true);
  reg('POST', `${P}/quotes/:id/freeze`, ({ orgId, actor, requestId, pathname }) =>
    domain.freezeQuote(orgId, pathname.split('/')[4], { ...actor, requestId }, requestId), true);
  reg('GET', `${P}/quotes`, ({ orgId, actor }) => domain.listQuotes(orgId, actor));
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

  // 审计日志
  reg('GET', `${P}/audit-logs`, ({ orgId, actor, url }) =>
    domain.listAudit(orgId, actor, {
      targetType: url.searchParams.get('target_type') || undefined,
      limit: Math.min(Number(url.searchParams.get('limit')) || 100, 500),
    }));

  return routes;
}

module.exports = { buildRoutes };
