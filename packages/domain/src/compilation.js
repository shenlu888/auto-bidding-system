'use strict';

/**
 * 智能编制中心 + 5 级人工审批流（对齐 V2.0 6.7/6.8/6.12 与 Phase1 规格书）。
 * 生成控制三模式：strict（严格引用）/ draft（扩展草拟）/ skeleton（仅结构）。
 * 生成验收红线：不得出现未定义占位符、虚构证书、虚构业绩、无来源数字、相反承诺。
 */
const { createEntity } = require('./entity');
const { now, fail, ERROR_CODES } = require('../../shared/src');
const { isExpired } = require('./company');

const GENERATION_MODES = Object.freeze(['strict', 'draft', 'skeleton']);
const PLACEHOLDER_RE = /\{\{[^}]+\}\}|\[待填\]|待补充|TODO/;

/** 章节是否允许人工确认：仅结构模式、无证据、含占位项或占位正文的章节一律禁止确认 */
function sectionConfirmBlocker(s) {
  if (!s) return '章节不存在';
  if (s.mode === 'skeleton' || s.generation_status === 'skeleton') return '仅结构模式章节需补充正文与证据后重新生成';
  if (s.generation_status === 'needs_evidence' || !(s.citations || []).length) return '严格引用章节缺少有效证据引用，请选择证据后重新生成';
  if (s.pending_items && s.pending_items.length) return `章节存在待确认项：${s.pending_items.join('、')}`;
  if (PLACEHOLDER_RE.test(String(s.body || ''))) return '章节正文含未确认占位内容，请补充有效证据后重新生成';
  return null;
}

// 5 级人工审批流（顺序执行，驳回即终止）
const APPROVAL_STEPS = Object.freeze([
  { key: 'qualification', label: '资格准入审核', permission: 'approval:qualification' },
  { key: 'quote', label: '商务报价审核', permission: 'approval:quote' },
  { key: 'decision', label: '投标决策 Go/No-Go', permission: 'approval:decision' },
  { key: 'final', label: '标书终审签发', permission: 'approval:final' },
  { key: 'ca_submit', label: 'CA 授权递交预授权', permission: 'approval:ca_submit',
    note: '递交前授权意向确认（预授权）：仅表示同意进入递交准备，实际递交仍须走 9 项门禁与授权人本地插 KEY 二次确认，CA 介质不云端托管' },
]);

function canDecideStep(domain, actor, stepKey) {
  // 拥有 approval:* 通配（投标负责人/管理员），或具备该级专属审批权限
  return domain.hasPermission(actor, 'approval:*') ||
    domain.hasPermission(actor, (stepKey && stepKey.permission) || 'approval:decision');
}

function buildApprovalSteps() {
  return APPROVAL_STEPS.map((s, i) => ({
    step: i + 1, key: s.key, label: s.label, permission: s.permission,
    note: s.note || null,
    status: 'pending', decided_by: null, decided_at: null, comment: null,
  }));
}

const KIND_LABEL = Object.freeze({
  qualification: '资格条件', scoring: '评分项', disqualification: '废标/否决项',
  time_node: '时间节点', risk: '风险/商务条款', general: '一般响应',
});

function evidenceLabel(ev) {
  return ev.name || ev.project_name || ev.title || ev.item_name || ev.material_name || ev.company_name || ev.id;
}

function evidenceSentence(ev) {
  const src = ev.source_file ? `《${ev.source_file}》` : '企业资料库';
  const page = ev.source_page ? ` 第${ev.source_page}页` : '';
  const until = ev.valid_until ? `（有效期至 ${String(ev.valid_until).slice(0, 10)}）` : '';
  return `${evidenceLabel(ev)}（来源：${src}${page}${until}）`;
}

/** 章节名 → 该章节应逐条响应的要素类型；null 表示不限（业绩/综合类章节） */
function chapterKindFilter(chapter) {
  const c = String(chapter || '');
  if (/技术|实施方案|方案|服务|工艺|质量|供货|产能|售后/.test(c)) {
    return ['scoring', 'disqualification', 'time_node', 'risk'];
  }
  if (/资格|资质|商务|报价|业绩/.test(c)) {
    return ['qualification', 'disqualification', 'risk', 'time_node'];
  }
  return null;
}

/**
 * 纯函数：基于招标要求（要素）+ 公司有效证据生成章节草稿。
 * Iteration 9 · E1：严格引用模式下按「要求 → 响应 → 证据」逐条成文，不拼接无主语证据句；
 * 要素未确认或缺少证据时响应状态为"待确认"并进入 pending_items，确认门禁会拦截。
 */
function generateSectionContent({ chapter, elements = [], evidence = [], mode = 'strict' }) {
  if (!GENERATION_MODES.includes(mode)) throw fail(ERROR_CODES.INVALID_ARGUMENT, `未知生成模式：${mode}`);
  const validEvidence = evidence.filter((e) => e.status !== 'expired' && !e.expired && !isExpired(e.valid_until));
  const citations = validEvidence.map((e) => ({
    id: e.id, name: evidenceLabel(e), source_file: e.source_file || null,
    source_page: e.source_page || null, version: e.version,
  }));
  const pendingItems = [];
  const risks = [];

  if (mode === 'skeleton') {
    return {
      mode, chapter, title: chapter, body: `【${chapter}】章节结构已生成，待人工填写。`,
      citations: [], pending_items: ['正文待填写', '证据待引用'], risks: ['仅结构模式，禁止直接导出'],
      generation_status: 'skeleton', responses: [],
    };
  }

  const kinds = chapterKindFilter(chapter);
  let relevant = kinds ? elements.filter((el) => kinds.includes(el.kind)) : elements.slice();
  if (!relevant.length && elements.length) relevant = elements.slice();
  const hasEvidence = validEvidence.length > 0;
  const evidenceText = hasEvidence ? validEvidence.map(evidenceSentence).join('；') : '';

  const buildResponse = (el) => {
    const confirmed = !el || el.status === 'confirmed';
    if (el && !confirmed) pendingItems.push(`招标要求待人工确认：${el.title}`);
    const ok = confirmed && hasEvidence;
    return {
      requirement_id: el ? el.id : null,
      requirement_kind: el ? el.kind : 'general',
      requirement: el ? el.title : `按${chapter}要求提供有效证明资料`,
      requirement_detail: el && el.detail ? el.detail : null,
      response_status: ok ? '满足' : '待确认',
      deviation: ok ? '无偏离' : null,
      response_text: ok
        ? `我方响应满足该项要求，证明依据：${evidenceText}`
        : '待补充有效证据并确认招标要求后响应（严格引用模式禁止编造资质/业绩/数字）',
      evidence_ids: hasEvidence ? validEvidence.map((e) => e.id) : [],
    };
  };

  const responses = relevant.length ? relevant.map(buildResponse) : [buildResponse(null)];
  if (!hasEvidence) {
    pendingItems.push('未找到有效企业证据，禁止编造资质/业绩/数字');
    risks.push('证据缺失：严格引用模式下不得生成事实性陈述');
  }
  const mustElements = relevant.filter((e) => e.is_must === true || e.must === true || /必须|不得|废标|否决/.test(e.title || ''));
  for (const el of mustElements) risks.push(`强制/废标要素需响应：${el.title}`);
  if (mode === 'draft' && mustElements.length) {
    pendingItems.push('扩展草拟内容需人工核实');
    risks.push('草拟内容须逐条核对招标文件强制要素后再定稿');
  }

  const lines = [`【${chapter}】`, '', '一、招标要求与逐条响应'];
  responses.forEach((r, i) => {
    lines.push(`${i + 1}. 要求（${KIND_LABEL[r.requirement_kind] || r.requirement_kind}）：${r.requirement}`);
    lines.push(`   响应状态：${r.response_status}${r.deviation ? '（' + r.deviation + '）' : ''}`);
    lines.push(`   响应内容：${r.response_text}`);
  });
  if (mode === 'draft' && mustElements.length) lines.push('', '【草拟待核实】须逐条核对招标文件强制要素后再定稿。');

  return {
    mode, chapter, title: chapter,
    body: lines.join('\n'),
    citations,
    responses,
    requirement_ids: responses.filter((r) => r.requirement_id && r.response_status === '满足').map((r) => r.requirement_id),
    pending_items: pendingItems,
    risks,
    generation_status: hasEvidence ? 'draft' : 'needs_evidence',
    rule_version: 'compile_v2',
  };
}

function attachCompilation(DomainService) {
  Object.assign(DomainService.prototype, {
    /** 生成标书章节草稿（商务标/技术标），严格引用模式禁止虚构；证据可来自 7 张公司资料表与企业知识库 */
    generateSection({ orgId, projectId, project_id, chapter, mode = 'strict', evidenceIds, evidence_ids, knowledgeIds, knowledge_ids, actor, requestId }) {
      this.assertPermission(actor, 'section:create');
      const pid = projectId || project_id;
      this.store.get('projects', pid, orgId);
      const evIds = evidenceIds || evidence_ids || [];
      const knIds = knowledgeIds || knowledge_ids || [];
      const elements = this.store.list('elements', orgId).filter((e) => e.project_id === pid);
      const tables = ['company_profile', 'company_qualification', 'company_equipment', 'company_performance',
        'company_price_history', 'company_material_cost', 'company_case_assets'];
      const evidence = [];
      for (const id of (evIds || [])) {
        const found = tables.map((t) => ({ table: t, rec: (this.store.state[t] || {})[id] }))
          .find((x) => x.rec && x.rec.org_id === orgId && !x.rec.deleted);
        if (found) evidence.push({ ...found.rec, __table: found.table, __kind: 'company' });
      }
      for (const id of (knIds || [])) {
        const rec = (this.store.state.knowledge || {})[id];
        if (rec && rec.org_id === orgId && !rec.deleted) {
          // 过期知识禁止引用：仅纳入状态有效且未过有效期的条目
          if (rec.status !== 'expired' && !rec.expired && !isExpired(rec.valid_until)) {
            evidence.push({ ...rec, __table: 'knowledge', __kind: 'knowledge' });
          }
        }
      }
      const content = generateSectionContent({ chapter, elements, evidence, mode });
      const e = createEntity({
        prefix: 'sec', orgId, status: 'draft', createdBy: actor.id,
        data: {
          project_id: pid, ...content,
          evidence_ids: evIds || [],
          knowledge_ids: knIds || [],
          generated_by: actor.id, generated_at: now(),
        },
      });
      this.store.insert('sections', e);
      this.store.audit({ orgId, actor: actor.id, action: 'section_generate', targetType: 'sections',
        targetId: e.id, after: { project_id: pid, chapter, mode, citations: content.citations.length }, requestId });
      return e;
    },

    /** 人工复核章节（标记已复核/已确认，留痕）；无有效证据/含占位项的章节禁止确认 */
    reviewSection(orgId, id, decision, actor, requestId) {
      this.assertPermission(actor, 'section:review');
      const cur = this.store.get('sections', id, orgId);
      const to = decision === 'reject' ? 'draft' : decision === 'confirm' ? 'confirmed' : 'reviewed';
      if (to === 'confirmed') {
        const blockReason = sectionConfirmBlocker(cur);
        if (blockReason) {
          throw fail(ERROR_CODES.INVALID_STATE, `章节不可确认：${blockReason}`, {
            section_id: id, generation_status: cur.generation_status, mode: cur.mode, citations: (cur.citations || []).length,
          });
        }
      }
      return this.store.update('sections', id, orgId,
        { status: to, reviewed_by: actor.id, reviewed_at: now() },
        { actor: actor.id, transitionKind: 'section', requestId });
    },

    listSections(orgId, actor, { projectId } = {}) {
      this.assertPermission(actor, 'section:read');
      let rows = this.store.list('sections', orgId);
      if (projectId) rows = rows.filter((s) => s.project_id === projectId);
      return rows;
    },

    /** 初始化某项目的 5 级审批流（每个项目独立，幂等） */
    initApproval(orgId, projectId, actor, requestId) {
      this.assertPermission(actor, 'approval:init');
      this.store.get('projects', projectId, orgId);
      const existing = this.store.list('approvals', orgId).find((a) => a.project_id === projectId);
      if (existing) return existing;
      const e = createEntity({
        prefix: 'apr', orgId, status: 'pending', createdBy: actor.id,
        data: { project_id: projectId, steps: buildApprovalSteps(), current_step: 1, terminated: false },
      });
      this.store.insert('approvals', e);
      this.store.audit({ orgId, actor: actor.id, action: 'approval_init', targetType: 'approvals',
        targetId: e.id, after: { project_id: projectId, steps: e.steps.length }, requestId });
      return e;
    },

    getApproval(orgId, projectId, actor) {
      this.assertPermission(actor, 'approval:read');
      const e = this.store.list('approvals', orgId).find((a) => a.project_id === projectId);
      if (!e) throw fail(ERROR_CODES.NOT_FOUND, `项目尚未初始化审批流：${projectId}`);
      return e;
    },

    /** 逐级审批：驳回即终止，禁止跳级，全程审计留痕 */
    decideApproval(orgId, projectId, { step, decision, comment }, actor, requestId) {
      const stepKey = APPROVAL_STEPS[(Number(step) || 1) - 1];
      if (!actor || !actor.id) throw fail(ERROR_CODES.UNAUTHENTICATED, '未认证的请求');
      if (!canDecideStep(this, actor, stepKey)) {
        throw fail(ERROR_CODES.FORBIDDEN, `缺少第 ${step} 级审批权限`, { step, role: actor.role });
      }
      const apr = this.getApproval(orgId, projectId, actor);
      if (apr.terminated) throw fail(ERROR_CODES.INVALID_STATE, '审批流已因驳回终止，不可继续');
      const idx = (Number(step) || 1) - 1;
      const cur = apr.steps[idx];
      if (!cur || Number(step) !== apr.current_step) {
        throw fail(ERROR_CODES.INVALID_STATE, `审批顺序错误：需先完成第 ${apr.current_step} 级`, { expected: apr.current_step, received: step });
      }
      const to = decision === 'reject' ? 'rejected' : decision === 'approve' ? 'approved' : null;
      if (!to) throw fail(ERROR_CODES.INVALID_ARGUMENT, 'decision 必须为 approve 或 reject');

      // P0-F1 审批人分离：发起人不得终审/预授权；同一人不得连续两级；单人最多两级；终审与预授权须为未参与前序审批的新审批人
      if (to === 'approved') {
        const key = APPROVAL_STEPS[idx].key;
        const prior = apr.steps.slice(0, idx);
        const priorApprovers = prior.filter((s) => s.status === 'approved' && s.decided_by).map((s) => s.decided_by);
        if (apr.created_by && actor.id === apr.created_by && (key === 'final' || key === 'ca_submit')) {
          throw fail(ERROR_CODES.FORBIDDEN, '审批人分离：审批流发起人不得担任终审或 CA 递交预授权审批人', { step, key, actor_id: actor.id });
        }
        if (idx > 0 && priorApprovers.length && priorApprovers[priorApprovers.length - 1] === actor.id) {
          throw fail(ERROR_CODES.FORBIDDEN, `审批人分离：同一审批人不得连续审批第 ${idx} 级与第 ${Number(step)} 级`, { step, actor_id: actor.id });
        }
        if ((key === 'final' || key === 'ca_submit') && priorApprovers.includes(actor.id)) {
          throw fail(ERROR_CODES.FORBIDDEN, `审批人分离：第 ${step} 级「${APPROVAL_STEPS[idx].label}」须由未参与前序审批的审批人签署`, { step, key, actor_id: actor.id });
        }
        if (priorApprovers.filter((id) => id === actor.id).length >= 2) {
          throw fail(ERROR_CODES.FORBIDDEN, '审批人分离：同一审批人在同一审批流中最多审批两级', { step, actor_id: actor.id });
        }
      }

      const steps = apr.steps.map((s, i) => i === idx
        ? { ...s, status: to, decided_by: actor.id, decided_at: now(), comment: comment || null }
        : s);
      const terminated = to === 'rejected';
      const allApproved = steps.every((s) => s.status === 'approved');
      const status = terminated || allApproved ? to : 'pending';
      const next = this.store.update('approvals', apr.id, orgId,
        { status, steps, terminated, current_step: terminated ? null : allApproved ? null : Number(step) + 1 },
        { actor: actor.id, transitionKind: 'approval', requestId });
      this.store.audit({ orgId, actor: actor.id, action: 'approval_decide', targetType: 'approvals',
        targetId: apr.id, after: { project_id: projectId, step, decision: to, terminated, status }, requestId });
      return next;
    },

    listApprovals(orgId, actor) {
      this.assertPermission(actor, 'approval:read');
      return this.store.list('approvals', orgId);
    },
  });
}

module.exports = {
  attachCompilation, GENERATION_MODES, APPROVAL_STEPS,
  generateSectionContent, buildApprovalSteps, sectionConfirmBlocker, PLACEHOLDER_RE,
};
