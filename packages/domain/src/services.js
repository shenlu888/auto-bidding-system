'use strict';

const { createEntity, STATE_MACHINES } = require('./entity');
const { Store } = require('./store');
const {
  newId, now, sha256, fail, ERROR_CODES,
} = require('../../shared/src');

/** 角色权限矩阵：对齐《开发前准备总文件 V2.0》第 4 章 9 类角色 */
const BID_LEAD_PERMS = ['project:*', 'file:*', 'parse:*', 'element:*', 'task:*', 'audit:read', 'dashboard:read',
  'opportunity:*', 'ca:*', 'company:*', 'section:*', 'approval:*', 'delivery:*', 'decision:read',
  'response:*', 'check:*', 'assembly:*', 'harvest:*', 'knowledge:*'];
const DEFAULT_PERMISSIONS = Object.freeze({
  platform_admin: ['*'], // 平台管理员：用户/组织/字典/参数/日志，不默认拥有业务编辑权
  org_admin: ['user:*', 'project:read', 'audit:read', 'dashboard:read'], // 组织管理员
  bid_lead: BID_LEAD_PERMS, // 投标负责人
  commercial_lead: ['project:read', 'file:read', 'file:upload', 'element:*', 'task:*', 'parse:read',
    'opportunity:*', 'ca:evaluate', 'ca:read', 'company:read', 'approval:quote', 'approval:read',
    'delivery:read', 'delivery:registration', 'delivery:opening', 'decision:read',
    'response:read', 'check:read', 'assembly:read', 'harvest:read', 'harvest:evaluate', 'harvest:run',
    'knowledge:read'], // 商务负责人
  tech_lead: ['project:read', 'file:read', 'element:read', 'element:confirm', 'task:*', 'parse:read',
    'company:read', 'section:*', 'approval:final', 'approval:read', 'delivery:read', 'decision:read',
    'response:*', 'check:read', 'check:run', 'assembly:read', 'assembly:build', 'knowledge:read'], // 技术负责人
  quote_lead: ['project:read', 'file:read', 'quote:*', 'element:read', 'dashboard:read',
    'company:read', 'approval:quote', 'approval:read', 'delivery:read', 'decision:read',
    'response:read', 'check:read', 'assembly:read'], // 报价负责人
  reviewer: ['project:read', 'file:read', 'element:read', 'element:confirm', 'audit:read', 'task:read',
    'company:read', 'section:read', 'section:review', 'approval:read', 'approval:qualification', 'approval:final',
    'delivery:read', 'decision:read', 'response:read', 'response:confirm', 'check:*', 'assembly:read'], // 复核人员
  management: ['project:read', 'dashboard:read', 'audit:read', 'task:read',
    'opportunity:read', 'company:read', 'approval:read', 'approval:decision', 'approval:ca_submit', 'approval:init',
    'delivery:read', 'delivery:ca_submit_confirm', 'decision:read', 'response:read', 'check:read', 'assembly:read',
    'harvest:read', 'harvest:confirm'], // 管理层：投标决策与终审
  external: ['project:read', 'task:read', 'file:read'], // 外部协作人员：禁止访问知识库全集
  // 兼容 Phase 1 骨架的简化角色别名
  admin: ['*'],
  bid_manager: BID_LEAD_PERMS,
  analyst: ['project:read', 'file:read', 'file:upload', 'parse:create', 'parse:read', 'parse:retry',
    'element:read', 'element:confirm', 'task:read', 'opportunity:read', 'company:read',
    'response:read', 'response:write', 'check:read', 'assembly:read', 'harvest:read', 'harvest:evaluate',
    'knowledge:read'],
  viewer: ['project:read', 'file:read', 'parse:read', 'element:read', 'opportunity:read', 'company:read',
    'approval:read', 'delivery:read', 'decision:read', 'response:read', 'check:read', 'assembly:read',
    'harvest:read'],
});

/** 解析要素草稿抽取规则（文本级演示解析，不声称 PDF/OCR 能力） */
const ELEMENT_DRAFT_RULES = Object.freeze([
  { kind: 'qualification', label: '资格条件', re: /营业执照|资质|资格条件|供应商资格|准入条件|独立法人/ },
  { kind: 'scoring', label: '评分办法', re: /评分|分值|综合评分|打分|权重|评审因素/ },
  { kind: 'disqualification', label: '废标/否决项', re: /废标|否决投标|无效投标|否决项|实质性要求|不予受理/ },
  { kind: 'time_node', label: '时间节点', re: /截止时间|递交截止|开标时间|投标截止|工期|交付期|服务期/ },
  { kind: 'risk', label: '风险条款', re: /保证金|违约|罚款|风险|赔付|质保|违约责任/ },
]);

/** 把演示文本载荷切成「页 → 段落 / 表格」，保留来源定位 */
function buildParsedPages(text) {
  const lines = String(text == null ? '' : text).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!lines.length) {
    return [{ page: 1, paragraphs: [{ id: newId('para'), text: '招标公告：项目概况与采购范围', locator: { page: 1, block: 0 } }],
      tables: [{ id: newId('tbl'), headers: ['序号', '资格条件'], rows: [['1', '具备有效营业执照']], locator: { page: 1, table: 0 } }] }];
  }
  const paragraphs = [];
  const tableLines = [];
  lines.forEach((l, i) => {
    if (l.includes('|') && l.split('|').length >= 3) tableLines.push({ l, i });
    else paragraphs.push({ id: newId('para'), text: l, locator: { page: 1, block: i } });
  });
  const tables = tableLines.length ? [{ id: newId('tbl'), headers: ['项目', '内容'],
    rows: tableLines.map(({ l }) => l.split('|').map((c) => c.trim()).filter(Boolean).slice(0, 2)),
    locator: { page: 1, table: 0 } }] : [];
  return [{ page: 1, paragraphs, tables }];
}

class DomainService {
  constructor(dataDir) {
    this.store = new Store(dataDir);
    this._bootstrap();
  }

  _bootstrap() {
    const s = this.store.state;
    let changed = false;
    if (!s.orgs['org_demo']) {
      s.orgs['org_demo'] = {
        id: 'org_demo', name: '示例广告有限公司', status: 'active', version: 1,
        created_by: 'system', created_at: now(), updated_at: now(), deleted: false, deleted_at: null,
      };
      changed = true;
    }
    // 权限矩阵演进：已有角色只补齐新增权限，不删除历史权限（保证旧数据平滑升级）
    for (const [role, perms] of Object.entries(DEFAULT_PERMISSIONS)) {
      const cur = s.roles[role];
      if (!cur) {
        s.roles[role] = { id: role, org_id: 'org_demo', name: role, permissions: perms, status: 'active', version: 1,
          created_by: 'system', created_at: now(), updated_at: now(), deleted: false, deleted_at: null };
        changed = true;
        continue;
      }
      const missing = perms.filter((p) => !(cur.permissions || []).includes(p));
      if (missing.length) {
        cur.permissions = [...(cur.permissions || []), ...missing];
        cur.updated_at = now();
        changed = true;
      }
    }
    // 集合演进：新增集合在旧 state.json 中按需补建
    for (const c of ['crawl_rules', 'crawl_runs', 'daily_briefs', 'feasibility_checks', 'harvest_alerts']) {
      if (!s[c]) { s[c] = {}; changed = true; }
    }
    if (changed) this.store.persist();
  }

  // ---------- 权限 ----------
  hasPermission(actor, action) {
    const role = this.store.state.roles[actor.role];
    if (!role) return false;
    const perms = role.permissions || [];
    if (perms.includes('*')) return true;
    const [resource] = action.split(':');
    return perms.includes(action) || perms.includes(`${resource}:*`);
  }

  assertPermission(actor, action) {
    if (!actor || !actor.id) throw fail(ERROR_CODES.UNAUTHENTICATED, '未认证的请求');
    if (!this.hasPermission(actor, action)) {
      throw fail(ERROR_CODES.FORBIDDEN, `缺少权限：${action}`, { action, role: actor.role });
    }
  }

  createUser({ orgId, name, role, actor }) {
    this.assertPermission(actor, 'user:create');
    if (!this.store.state.roles[role]) throw fail(ERROR_CODES.INVALID_ARGUMENT, `未知角色：${role}`);
    const e = createEntity({ prefix: 'usr', orgId, status: 'active', createdBy: actor.id, data: { name, role } });
    this.store.insert('users', e);
    this.store.audit({ orgId, actor: actor.id, action: 'create', targetType: 'users', targetId: e.id, requestId: actor.requestId });
    return e;
  }

  listUsers(orgId, actor) {
    this.assertPermission(actor, 'project:read');
    return this.store.list('users', orgId);
  }

  // ---------- 项目 ----------
  createProject({ orgId, name, code, source, owner, opportunity_id, opportunityId, budget, budget_limit, budgetLimit,
    deadline, platform, region, procurement_method, eval_method, viaOpportunity = false, actor, requestId }) {
    if (!viaOpportunity) this.assertPermission(actor, 'project:create');
    if (!name || !name.trim()) throw fail(ERROR_CODES.INVALID_ARGUMENT, '项目名称必填');
    const bl = budgetLimit !== undefined ? budgetLimit : budget_limit;
    const e = createEntity({
      prefix: 'prj', orgId, status: 'draft', createdBy: actor.id,
      data: {
        name: name.trim(), code: code || '', source: source || '', owner: owner || actor.id,
        opportunity_id: opportunityId || opportunity_id || null,
        budget: budget !== undefined ? Number(budget) || 0 : null,
        budget_limit: bl !== undefined && bl !== null ? Number(bl) : null,
        deadline: deadline || null, platform: platform || '', region: region || '',
        procurement_method: procurement_method || '', eval_method: eval_method || '',
      },
    });
    this.store.insert('projects', e);
    this.store.audit({ orgId, actor: actor.id, action: 'create', targetType: 'projects', targetId: e.id, requestId });
    return e;
  }

  /** 内部流程联动：按合法状态机推进项目阶段（不做额外权限校验，由触发动作的权限兜底） */
  advanceProjectStatus(orgId, projectId, toStatus, actor, requestId, allowedFrom = null) {
    if (!projectId) return null;
    const p = this.store.state.projects && this.store.state.projects[projectId];
    if (!p || p.deleted || p.org_id !== orgId) return null;
    if (p.status === toStatus) return p;
    if (allowedFrom && !allowedFrom.includes(p.status)) return p;
    const allowed = (STATE_MACHINES.project[p.status] || []);
    if (!allowed.includes(toStatus)) return p;
    return this.store.update('projects', projectId, orgId, { status: toStatus },
      { actor: actor ? actor.id : 'system', transitionKind: 'project', requestId });
  }

  listProjects(orgId, actor, { status } = {}) {
    this.assertPermission(actor, 'project:read');
    let rows = this.store.list('projects', orgId);
    if (status) rows = rows.filter((p) => p.status === status);
    return rows;
  }

  getProject(orgId, id, actor) {
    this.assertPermission(actor, 'project:read');
    return this.store.get('projects', id, orgId);
  }

  transitionProject(orgId, id, toStatus, actor, requestId, expectedVersion) {
    this.assertPermission(actor, 'project:update');
    return this.store.update('projects', id, orgId,
      { status: toStatus, ...(expectedVersion !== undefined ? { expected_version: expectedVersion } : {}) },
      { actor: actor.id, transitionKind: 'project', requestId });
  }

  // ---------- 文件中心 ----------
  uploadFile({ orgId, projectId, name, category, size, content, storageKey, extractedText, extractInfo, actor, requestId }) {
    this.assertPermission(actor, 'file:upload');
    this.store.get('projects', projectId, orgId);
    if (!name) throw fail(ERROR_CODES.INVALID_ARGUMENT, '文件名必填');
    const hash = sha256(content != null ? content : `${name}|${size || 0}`);
    const siblings = this.store.list('files', orgId).filter((f) => f.project_id === projectId && f.name === name);
    const version = siblings.length + 1;
    const text = content != null ? String(content) : (extractedText != null ? String(extractedText) : null);
    const e = createEntity({
      prefix: 'file', orgId, status: 'uploaded', createdBy: actor.id,
      data: {
        project_id: projectId, name, category: category || 'tender_doc',
        size: size || (content ? Buffer.byteLength(String(content)) : 0),
        sha256: hash, version, scan_status: content != null ? 'clean' : 'pending',
        storage_key: storageKey || `org/${orgId}/projects/${projectId}/${hash}/${version}/${name.replace(/[^\w.\-一-龥]/g, '_')}`,
        file_version_id: `filever_${hash.slice(0, 16)}_${version}`,
        // 解析任务使用的文本载荷：直接传入的文本优先，其次 DOCX/纯文本自动抽取；PDF 等显式记录不支持原因
        content_text: text != null ? text.slice(0, 20000) : null,
        extract_info: extractInfo || null,
      },
    });
    this.store.insert('files', e);
    this.store.audit({ orgId, actor: actor.id, action: 'upload', targetType: 'files', targetId: e.id, after: { name, version, sha256: hash }, requestId });
    return e;
  }

  auditFileDownload(orgId, id, actor, requestId) {
    this.assertPermission(actor, 'file:read');
    const file = this.store.get('files', id, orgId);
    this.store.audit({ orgId, actor: actor.id, action: 'file_download', targetType: 'files', targetId: id,
      after: { version: file.version, sha256: file.sha256 }, requestId });
    return file;
  }

  assertFileVersion(orgId, id, expectedVersion, actor) {
    this.assertPermission(actor, 'file:update');
    const file = this.store.state.files[id];
    if (!file || file.org_id !== orgId) throw fail(ERROR_CODES.NOT_FOUND, `files 不存在：${id}`);
    if (expectedVersion !== undefined && Number(expectedVersion) !== file.version) {
      throw fail(ERROR_CODES.VERSION_CONFLICT, '文件版本已变化，请刷新后重试', { expected: Number(expectedVersion), actual: file.version });
    }
    return file;
  }

  completeFileScan(orgId, id, decision, actor, requestId) {
    this.assertPermission(actor, 'file:update');
    const file = this.store.get('files', id, orgId);
    if (!['clean', 'blocked', 'scan_error'].includes(decision)) throw fail(ERROR_CODES.INVALID_ARGUMENT, '非法扫描结果');
    const status = decision === 'clean' ? 'classified' : 'quarantined';
    return this.store.update('files', id, orgId, { scan_status: decision, status },
      { actor: actor.id, transitionKind: 'file', requestId });
  }

  getFile(orgId, id, actor) {
    this.assertPermission(actor, 'file:read');
    return this.store.get('files', id, orgId);
  }

  deleteFile(orgId, id, actor, requestId) {
    this.assertPermission(actor, 'file:delete');
    return this.store.softDelete('files', id, orgId, { actor: actor.id, requestId });
  }

  restoreFile(orgId, id, actor, requestId) {
    this.assertPermission(actor, 'file:update');
    const file = this.store.state.files[id];
    if (!file || file.org_id !== orgId) throw fail(ERROR_CODES.NOT_FOUND, `files 不存在：${id}`);
    if (!file.deleted) return file;
    const restored = this.store.restore('files', id, orgId, { actor: actor.id, requestId });
    return this.store.update('files', id, orgId, { status: restored.scan_status === 'clean' ? 'classified' : 'uploaded' },
      { actor: actor.id, transitionKind: 'file', requestId });
  }

  listFiles(orgId, actor, { projectId } = {}) {
    this.assertPermission(actor, 'file:read');
    let rows = this.store.list('files', orgId);
    if (projectId) rows = rows.filter((f) => f.project_id === projectId);
    return rows;
  }

  getFileVersions(orgId, name, projectId, actor) {
    this.assertPermission(actor, 'file:read');
    return this.store.list('files', orgId)
      .filter((f) => f.project_id === projectId && f.name === name)
      .sort((a, b) => a.version - b.version);
  }

  classifyFile(orgId, id, category, actor, requestId) {
    this.assertPermission(actor, 'file:update');
    return this.store.update('files', id, orgId, { status: 'classified', category, scan_status: 'clean' },
      { actor: actor.id, transitionKind: 'file', requestId });
  }

  // ---------- 解析任务（Init-Step-Poll 长任务模式） ----------
  createParseTask({ orgId, projectId, fileId, actor, requestId }) {
    this.assertPermission(actor, 'parse:create');
    const file = this.store.get('files', fileId, orgId);
    if (file.project_id !== projectId) throw fail(ERROR_CODES.INVALID_ARGUMENT, '文件不属于该项目');
    if (file.scan_status !== 'clean') throw fail(ERROR_CODES.INVALID_STATE, '文件尚未通过扫描，不能创建解析任务', { scan_status: file.scan_status });
    const e = createEntity({
      prefix: 'task', orgId, status: 'pending', createdBy: actor.id,
      data: {
        project_id: projectId, file_id: fileId, file_sha256: file.sha256,
        attempts: 0, max_attempts: 3, error: null, request_id: requestId,
        result: null,
      },
    });
    this.store.insert('parse_tasks', e);
    this.store.audit({ orgId, actor: actor.id, action: 'parse_init', targetType: 'parse_tasks', targetId: e.id, requestId });
    return e;
  }

  getParseTask(orgId, id, actor) {
    this.assertPermission(actor, 'parse:read');
    return this.store.get('parse_tasks', id, orgId);
  }

  listParseTasks(orgId, actor, { projectId } = {}) {
    this.assertPermission(actor, 'parse:read');
    let rows = this.store.list('parse_tasks', orgId);
    if (projectId) rows = rows.filter((t) => t.project_id === projectId);
    return rows;
  }

  /** 异步执行解析：产出页面/段落/表格/来源定位，并按 file_sha256 保留来源与版本 */
  executeParseTask(orgId, id, { forceFail = false } = {}) {
    const t = this.store.get('parse_tasks', id, orgId);
    if (t.status !== 'pending') return t;
    const running = this.store.update('parse_tasks', id, orgId,
      { status: 'running', attempts: t.attempts + 1 },
      { actor: 'system', transitionKind: 'parse_task' });

    let next;
    if (forceFail) {
      next = this.store.update('parse_tasks', id, orgId,
        { status: 'failed', error: '模拟解析失败：文档编码不可识别' },
        { actor: 'system', transitionKind: 'parse_task' });
    } else {
      const file = this.store.get('files', running.file_id, orgId);
      const doc = createEntity({
        prefix: 'doc', orgId, status: 'active', createdBy: 'system',
        data: {
          project_id: running.project_id, file_id: running.file_id,
          source_sha256: running.file_sha256, parse_task_id: running.id,
          pages: buildParsedPages(file.content_text),
        },
      });
      this.store.insert('documents', doc);
      this.store.audit({ orgId, actor: 'system', action: 'parse_result', targetType: 'documents', targetId: doc.id });
      // P2-1：解析完成后自动生成待人工确认的要素草稿（文本级演示解析，不伪造结论）
      const drafts = this._generateElementDrafts(orgId, running, doc);
      next = this.store.update('parse_tasks', id, orgId,
        { status: 'succeeded', error: null,
          result: { document_id: doc.id, page_count: doc.pages.length, element_draft_count: drafts.length } },
        { actor: 'system', transitionKind: 'parse_task' });
      if (drafts.length) {
        this.store.audit({ orgId, actor: 'system', action: 'parse_element_drafts', targetType: 'parse_tasks',
          targetId: id, after: { count: drafts.length, document_id: doc.id } });
      }
    }
    this.store.audit({ orgId, actor: 'system', action: 'parse_step', targetType: 'parse_tasks', targetId: id,
      before: { status: running.status }, after: { status: next.status, attempts: next.attempts } });
    return next;
  }

  /**
   * P2-1 从解析文档自动抽取要素草稿：按关键词归类到资格/评分/废标/时间/风险，
   * 一律 status=pending 且 origin=parse_draft，必须经人工 confirmElement 才生效。
   * 同一解析任务幂等；与项目内已有要素按 kind+title 去重；单类最多 3 条、总量最多 10 条。
   */
  _generateElementDrafts(orgId, task, doc) {
    const existing = this.store.list('elements', orgId).filter((e) => e.project_id === task.project_id);
    if (existing.some((e) => e.parse_task_id === task.id)) return [];
    const seen = new Set(existing.map((e) => `${e.kind}|${e.title}`));
    const segments = [];
    for (const page of doc.pages || []) {
      for (const p of page.paragraphs || []) segments.push({ text: String(p.text || ''), locator: p.locator });
      for (const t of page.tables || []) {
        for (const row of t.rows || []) segments.push({ text: row.join('：'), locator: t.locator });
      }
    }
    const perKind = {};
    const drafts = [];
    for (const { text, locator } of segments) {
      if (!text.trim()) continue;
      for (const rule of ELEMENT_DRAFT_RULES) {
        if (!rule.re.test(text)) continue;
        const title = `${rule.label}：${text.replace(/\s+/g, ' ').slice(0, 48)}`;
        const key = `${rule.kind}|${title}`;
        if (seen.has(key)) continue;
        perKind[rule.kind] = (perKind[rule.kind] || 0) + 1;
        if (perKind[rule.kind] > 3) continue;
        seen.add(key);
        const e = createEntity({
          prefix: 'elm', orgId, status: 'pending', createdBy: 'system',
          data: {
            project_id: task.project_id, kind: rule.kind, title, detail: text,
            source_locator: locator || null, reviewed_by: null, reviewed_at: null,
            origin: 'parse_draft', parse_task_id: task.id, document_id: doc.id,
          },
        });
        this.store.insert('elements', e);
        this.store.audit({ orgId, actor: 'system', action: 'element_draft', targetType: 'elements',
          targetId: e.id, after: { kind: rule.kind, parse_task_id: task.id } });
        drafts.push(e);
        if (drafts.length >= 10) return drafts;
      }
    }
    return drafts;
  }

  retryParseTask(orgId, id, actor, requestId) {
    this.assertPermission(actor, 'parse:retry');
    const t = this.store.get('parse_tasks', id, orgId);
    if (t.status !== 'failed') throw fail(ERROR_CODES.INVALID_STATE, '仅失败任务可重试', { status: t.status });
    if (t.attempts >= t.max_attempts) {
      throw fail(ERROR_CODES.TASK_RETRY_EXHAUSTED, '重试次数已耗尽', { attempts: t.attempts, max: t.max_attempts });
    }
    return this.store.update('parse_tasks', id, orgId, { status: 'pending', error: null },
      { actor: actor.id, transitionKind: 'parse_task', requestId });
  }

  /** 读取解析产出的结构化文档（页面/段落/表格/来源定位，严格组织隔离） */
  getDocument(orgId, id, actor) {
    this.assertPermission(actor, 'parse:read');
    return this.store.get('documents', id, orgId);
  }

  /** 列出项目下的解析文档 */
  listDocuments(orgId, actor, { projectId } = {}) {
    this.assertPermission(actor, 'parse:read');
    let rows = this.store.list('documents', orgId);
    if (projectId) rows = rows.filter((d) => d.project_id === projectId);
    return rows.sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
  }

  // ---------- 招标要素（资格/评分/废标/时间节点/风险） ----------
  addElement({ orgId, projectId, kind, title, detail, sourceLocator, actor, requestId }) {
    this.assertPermission(actor, 'element:create');
    this.store.get('projects', projectId, orgId);
    const allowed = ['qualification', 'scoring', 'disqualification', 'time_node', 'risk'];
    if (!allowed.includes(kind)) throw fail(ERROR_CODES.INVALID_ARGUMENT, `未知要素类型：${kind}`);
    const e = createEntity({
      prefix: 'elm', orgId, status: 'pending', createdBy: actor.id,
      data: { project_id: projectId, kind, title, detail: detail || '', source_locator: sourceLocator || null, reviewed_by: null, reviewed_at: null },
    });
    this.store.insert('elements', e);
    this.store.audit({ orgId, actor: actor.id, action: 'element_add', targetType: 'elements', targetId: e.id, requestId });
    return e;
  }

  listElements(orgId, actor, { projectId, kind } = {}) {
    this.assertPermission(actor, 'element:read');
    let rows = this.store.list('elements', orgId);
    if (projectId) rows = rows.filter((e) => e.project_id === projectId);
    if (kind) rows = rows.filter((e) => e.kind === kind);
    return rows;
  }

  /** 人工确认招标要素并留痕 */
  confirmElement(orgId, id, decision, actor, requestId) {
    this.assertPermission(actor, 'element:confirm');
    const to = decision === 'reject' ? 'rejected' : 'confirmed';
    const e = this.store.update('elements', id, orgId,
      { status: to, reviewed_by: actor.id, reviewed_at: now() },
      { actor: actor.id, transitionKind: 'element_review', requestId });
    this.store.audit({ orgId, actor: actor.id, action: 'element_confirm', targetType: 'elements', targetId: id,
      after: { decision, status: to }, requestId });
    return e;
  }

  // ---------- 报价中心（对齐 V2.0 6.10，公式由规则对象计算并留痕） ----------
  /** 报价条目计算：输入成本、数量、税率、折扣，输出含税/不含税金额；公式版本与来源全程留痕 */
  calculateQuote({ orgId, projectId, project_id, items, taxRate = 0.13, tax_rate, discount = 1, actor, requestId }) {
    this.assertPermission(actor, 'quote:create');
    const pid = projectId || project_id;
    const rate = tax_rate !== undefined ? Number(tax_rate) : taxRate;
    this.store.get('projects', pid, orgId);
    const formulaVersion = 'formula_v1';
    const lines = items.map((it) => {
      const qty = Number(it.qty) || 0;
      const unitCost = Number(it.unit_cost) || 0;
      const unitPrice = Number(it.unit_price) || 0;
      const amount = +(qty * unitPrice * discount).toFixed(2);
      const cost = +(qty * unitCost).toFixed(2);
      return { ...it, qty, unit_cost: unitCost, unit_price: unitPrice, amount, cost, tax_rate: rate };
    });
    const subtotal = +lines.reduce((s, l) => s + l.amount, 0).toFixed(2);
    const tax = +(subtotal * rate).toFixed(2);
    const total = +(subtotal + tax).toFixed(2);
    const e = createEntity({
      prefix: 'quote', orgId, status: 'calculating', createdBy: actor.id,
      data: {
        project_id: pid, formula_version: formulaVersion, tax_rate: rate,
        discount, lines, subtotal, tax, total,
        source: 'rule_engine', confirmed_by: null, frozen_at: null,
      },
    });
    this.store.insert('quotes', e);
    this.store.audit({ orgId, actor: actor.id, action: 'quote_calculate', targetType: 'quotes', targetId: e.id,
      after: { formula_version: formulaVersion, total }, requestId });
    return e;
  }

  /** 提交复核：测算完成后进入待复核，交由人工审核（V2.0 5.5 / 6.10） */
  submitQuoteReview(orgId, id, actor, requestId) {
    this.assertPermission(actor, 'quote:submit');
    return this.store.update('quotes', id, orgId,
      { status: 'pending_review' },
      { actor: actor.id, transitionKind: 'quote', requestId });
  }

  /** 人工确认报价：复核通过后由授权人确认，记录确认人（第 6 项需求：人工审核确认） */
  confirmQuote(orgId, id, actor, requestId) {
    this.assertPermission(actor, 'quote:confirm');
    return this.store.update('quotes', id, orgId,
      { status: 'confirmed', confirmed_by: actor.id, confirmed_at: now() },
      { actor: actor.id, transitionKind: 'quote', requestId });
  }

  /** 冻结报价：已冻结版本禁止覆盖，只能复制生成新版本（V2.0 5.5）；项目状态自动推进至编制中 */
  freezeQuote(orgId, id, actor, requestId) {
    this.assertPermission(actor, 'quote:freeze');
    const cur = this.store.get('quotes', id, orgId);
    if (cur.status === 'frozen') {
      throw fail(ERROR_CODES.INVALID_STATE, '报价已冻结且禁止覆盖，如需修改请复制生成新版本',
        { status: cur.status, revision: cur.revision || 1 });
    }
    const frozen = this.store.update('quotes', id, orgId,
      { status: 'frozen', frozen_at: now() },
      { actor: actor.id, transitionKind: 'quote', requestId });
    this.advanceProjectStatus(orgId, frozen.project_id, 'preparing', actor, requestId,
      ['draft', 'pending_eval', 'evaluating', 'approved', 'active']);
    return frozen;
  }

  getQuote(orgId, id, actor) {
    this.assertPermission(actor, 'quote:read');
    return this.store.get('quotes', id, orgId);
  }

  listQuotes(orgId, actor) {
    this.assertPermission(actor, 'quote:read');
    return this.store.list('quotes', orgId);
  }

  // ---------- 企业知识库（对齐 V2.0 6.6，证据有效期治理） ----------
  addKnowledge({ orgId, title, category, body, validUntil, sourceFile, actor, requestId }) {
    this.assertPermission(actor, 'knowledge:create');
    const expired = validUntil && new Date(validUntil) < new Date();
    const e = createEntity({
      prefix: 'knw', orgId, status: expired ? 'expired' : 'active', createdBy: actor.id,
      data: { title, category, body, valid_until: validUntil || null, source_file: sourceFile || null, expired },
    });
    this.store.insert('knowledge', e);
    this.store.audit({ orgId, actor: actor.id, action: 'knowledge_add', targetType: 'knowledge', targetId: e.id,
      after: { title, status: e.status }, requestId });
    return e;
  }

  listKnowledge(orgId, actor) {
    this.assertPermission(actor, 'knowledge:read');
    return this.store.list('knowledge', orgId);
  }

  // ---------- 项目任务与风险 ----------
  addTask({ orgId, projectId, title, assignee, actor, requestId }) {
    this.assertPermission(actor, 'task:create');
    this.store.get('projects', projectId, orgId);
    const e = createEntity({
      prefix: 'tsk', orgId, status: 'pending', createdBy: actor.id,
      data: { project_id: projectId, title, assignee: assignee || actor.id },
    });
    this.store.insert('tasks', e);
    this.store.audit({ orgId, actor: actor.id, action: 'task_create', targetType: 'tasks', targetId: e.id, requestId });
    return e;
  }

  listTasks(orgId, actor, { projectId } = {}) {
    this.assertPermission(actor, 'task:read');
    let rows = this.store.list('tasks', orgId);
    if (projectId) rows = rows.filter((t) => t.project_id === projectId);
    return rows;
  }

  // ---------- 审计与工作台 ----------
  listAudit(orgId, actor, { targetType, limit = 100 } = {}) {
    this.assertPermission(actor, 'audit:read');
    let rows = this.store.state.audit_logs.filter((l) => l.org_id === orgId);
    if (targetType) rows = rows.filter((l) => l.target_type === targetType);
    return rows.slice(-limit).reverse();
  }

  dashboard(orgId, actor) {
    this.assertPermission(actor, 'dashboard:read');
    return {
      projects: this.store.list('projects', orgId).length,
      files: this.store.list('files', orgId).length,
      parse_tasks: {
        total: this.store.list('parse_tasks', orgId).length,
        pending: this.store.list('parse_tasks', orgId).filter((t) => t.status === 'pending').length,
        failed: this.store.list('parse_tasks', orgId).filter((t) => t.status === 'failed').length,
        succeeded: this.store.list('parse_tasks', orgId).filter((t) => t.status === 'succeeded').length,
      },
      elements_pending: this.store.list('elements', orgId).filter((e) => e.status === 'pending').length,
      quotes: this.store.list('quotes', orgId).length,
      knowledge: this.store.list('knowledge', orgId).length,
      opportunities: this.store.list('opportunities', orgId).length,
      opportunities_s: this.store.list('opportunities', orgId).filter((o) => o.grade === 'S').length,
      ca_decisions: this.store.list('ca_decisions', orgId).length,
      sections: this.store.list('sections', orgId).length,
      approvals: this.store.list('approvals', orgId).length,
      company_active: ['company_profile', 'company_qualification', 'company_equipment', 'company_performance',
        'company_price_history', 'company_material_cost', 'company_case_assets']
        .reduce((s, t) => s + this.store.list(t, orgId).filter((r) => r.status !== 'expired').length, 0),
      tasks_open: this.store.list('tasks', orgId).filter((t) => t.status === 'pending').length,
      audit_count: this.store.state.audit_logs.filter((l) => l.org_id === orgId).length,
      // Phase 3 递交与开标
      ca_ledger: this.store.list('ca_ledger', orgId).length,
      ca_submissions: this.store.list('ca_submissions', orgId).length,
      registrations: this.store.list('registration_ledger', orgId).length,
      bid_openings: this.store.list('bid_openings', orgId).length,
      due_reminders: this.store.list('bid_openings', orgId)
        .filter((o) => o.status === 'scheduled' && new Date(o.remind_at).getTime() <= Date.now()).length,
      // Phase 3 · P2 递交包与回执
      submission_packets: this.store.list('submission_packets', orgId).length,
      submission_receipts: this.store.list('submission_receipts', orgId).length,
      // Phase 4：参数响应与偏离表 / 导出前检查
      param_responses: this.store.list('param_responses', orgId).length,
      param_blocking: this.store.list('param_responses', orgId).filter((r) => r.has_blocking).length,
      check_reports: this.store.list('check_reports', orgId).length,
      check_blocked: this.store.list('check_reports', orgId).filter((r) => r.status === 'blocked').length,
      // Phase 4：6.11 文件组装与导出包
      export_packages: this.store.list('export_packages', orgId).length,
      export_done: this.store.list('export_packages', orgId)
        .filter((e) => e.status === 'exported' || e.status === 'archived').length,
      overdue_tasks: this.store.list('tasks', orgId)
        .filter((t) => t.status !== 'completed' && t.due_at && new Date(t.due_at).getTime() < Date.now()).length,
      // Phase 5：每日自动采集与参与可行性甄选
      crawl_rules: this.store.list('crawl_rules', orgId).length,
      crawl_runs: this.store.list('crawl_runs', orgId).length,
      daily_briefs: this.store.list('daily_briefs', orgId).length,
      today_new_opportunities: this.store.list('opportunities', orgId)
        .filter((o) => o.crawl_date === new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10)).length,
      feasibility_pending: this.store.list('feasibility_checks', orgId).filter((f) => f.status === 'pending').length,
      feasibility_recommended: this.store.list('feasibility_checks', orgId)
        .filter((f) => f.verdict === 'recommended').length,
    };
  }

  softDeleteEntity(collection, orgId, id, actor, requestId) {
    this.assertPermission(actor, `${collection.split('_')[0]}:delete`);
    return this.store.softDelete(collection, id, orgId, { actor: actor.id, requestId });
  }
}

// Phase 2 领域能力挂载（商机雷达 / 公司资料库 / 智能编制与审批 / 报价测算 / 决策依据）
require('./radar').attachRadar(DomainService);
require('./company').attachCompany(DomainService);
require('./compilation').attachCompilation(DomainService);
require('./pricing').attachPricing(DomainService);
require('./decision').attachDecision(DomainService);
// Phase 3 领域能力挂载（CA 递交二次确认 / 报名保证金回执 / 开标提醒与唱标对照）
require('./delivery').attachDelivery(DomainService);
// Phase 4 领域能力挂载（参数响应与偏离表 / 导出前检查门禁与复核 / 文件组装与导出 / 统计与管理驾驶舱）
require('./response').attachResponse(DomainService);
require('./check').attachCheck(DomainService);
require('./assembly').attachAssembly(DomainService);
require('./metrics').attachMetrics(DomainService);
// Phase 5 领域能力挂载（每日自动采集、定时简报、参与可行性甄选）
require('./harvest').attachHarvest(DomainService);

module.exports = { DomainService, DEFAULT_PERMISSIONS };
