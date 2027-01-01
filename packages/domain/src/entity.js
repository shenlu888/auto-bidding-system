'use strict';

const { newId, now, fail, ERROR_CODES } = require('../../shared/src');

/**
 * 工程约定：所有实体必须有 ID、组织、状态、版本、创建人、更新时间。
 * 删除采用逻辑删除：deleted=true + deleted_at，禁止物理删除。
 */
function createEntity({ prefix, orgId, status, createdBy, data = {} }) {
  const ts = now();
  return {
    id: newId(prefix),
    org_id: orgId,
    status,
    version: 1,
    created_by: createdBy,
    created_at: ts,
    updated_at: ts,
    updated_by: createdBy,
    deleted: false,
    deleted_at: null,
    ...data,
  };
}

/** 状态机定义：对齐《开发前准备总文件 V2.0》第 5.2-5.5 节 */
const STATE_MACHINES = Object.freeze({
  // 项目状态：草稿、待评估、评估中、已立项、编制中、待复核、整改中、待最终确认、已冻结、已导出、已递交、已归档、已取消
  project: {
    draft: ['pending_eval', 'active', 'preparing', 'cancelled'],
    pending_eval: ['evaluating', 'active', 'preparing', 'cancelled'],
    evaluating: ['approved', 'active', 'preparing', 'cancelled'],
    approved: ['compiling', 'active', 'preparing', 'cancelled'],
    active: ['preparing', 'compiling', 'exported', 'submitted', 'archived', 'cancelled'],
    preparing: ['pending_review', 'compiling', 'exported', 'submitted', 'archived', 'cancelled'],
    compiling: ['pending_review', 'exported', 'submitted', 'archived', 'cancelled'],
    pending_review: ['rectifying', 'pending_final', 'exported', 'cancelled'],
    rectifying: ['pending_review', 'cancelled'],
    pending_final: ['frozen', 'rectifying', 'exported', 'cancelled'],
    frozen: ['exported', 'submitted', 'cancelled'],
    exported: ['submitted', 'archived'],
    submitted: ['archived'],
    archived: [],
    cancelled: [],
  },
  // 解析任务：Init-Step-Poll 长任务
  parse_task: {
    pending: ['running', 'cancelled'],
    running: ['succeeded', 'failed'],
    failed: ['pending'], // 失败可重试
    succeeded: [],
    cancelled: [],
  },
  // 文件状态：上传中、待扫描、扫描通过、解析中、解析完成、解析异常、人工校正、已确认、已作废
  file: {
    uploaded: ['scanning', 'classified'],
    scanning: ['classified', 'quarantined'],
    classified: ['parsing', 'confirmed'],
    parsing: ['parsed', 'parse_failed'],
    parse_failed: ['manual_correction', 'parsing'],
    manual_correction: ['confirmed'],
    parsed: ['confirmed'],
    confirmed: [],
    quarantined: [],
  },
  // 报价状态：未建立、测算中、待复核、复核退回、已确认、已冻结、已解冻、已作废
  quote: {
    none: ['calculating'],
    calculating: ['pending_review'],
    pending_review: ['review_rejected', 'confirmed'],
    review_rejected: ['calculating'],
    confirmed: ['frozen'],
    frozen: ['unfrozen'],
    unfrozen: ['calculating'],
  },
  // 招标要素人工确认
  element_review: {
    pending: ['confirmed', 'rejected'],
    rejected: ['pending'],
    confirmed: [],
  },
  // 商机（雷达采集 → 评分 → 商机池分级 → 立项/放弃）
  opportunity: {
    collected: ['scored', 'pooled', 'converted', 'dropped'],
    scored: ['pooled', 'converted', 'dropped'],
    pooled: ['converted', 'dropped'],
    converted: [],
    dropped: [],
  },
  // CA 办理门禁评估
  ca_decision: {
    evaluating: ['approved', 'rejected'],
    approved: [],
    rejected: [],
  },
  // 标书章节草稿
  section: {
    draft: ['reviewed', 'confirmed'],
    reviewed: ['draft', 'confirmed'],
    confirmed: [],
  },
  // 5 级人工审批（逐级推进，驳回即终止）
  approval: {
    pending: ['approved', 'rejected'],
    approved: [],
    rejected: [],
  },
  // Phase 3：报名 / 保证金 / 回执台账
  registration: {
    pending: ['registered', 'withdrawn'],
    registered: ['deposit_paid', 'withdrawn'],
    deposit_paid: ['deposit_returned', 'withdrawn'],
    deposit_returned: [],
    withdrawn: [],
  },
  // Phase 3：逐项目 CA 授权递交二次确认
  ca_submission: {
    pending: ['confirmed', 'cancelled'],
    confirmed: [],
    cancelled: [],
  },
  // Phase 3：开标提醒与唱标辅助对照
  bid_opening: {
    scheduled: ['reminded', 'completed', 'cancelled'],
    reminded: ['completed', 'cancelled'],
    completed: [],
    cancelled: [],
  },
  // Phase 3 · P2：CA 授权递交包
  submission_packet: {
    preparing: ['ready', 'cancelled'],
    ready: ['confirmed', 'cancelled'],
    confirmed: ['submitted', 'voided'],
    submitted: ['archived'],
    archived: [],
    cancelled: [],
    voided: [],
  },
  // Phase 3 · P2：递交回执
  submission_receipt: {
    registered: ['verified', 'rejected'],
    rejected: ['registered'],
    verified: [],
  },
  // Phase 4 · 6.9：参数响应与偏离
  param_response: {
    draft: ['confirmed', 'disputed'],
    disputed: ['draft', 'confirmed'],
    confirmed: [],
  },
  // Phase 4 · 6.12：导出前检查报告
  check_report: {
    running: ['passed', 'blocked'],
    passed: ['reviewed', 'blocked'],
    blocked: ['rectifying', 'passed'],
    rectifying: ['passed'],
    reviewed: [],
  },
  // Phase 4 · 6.11：文件组装与导出包
  export_package: {
    previewed: ['exported', 'cancelled'],
    exported: ['archived'],
    archived: [],
    cancelled: [],
  },
  // Phase 5：每日自动采集规则 / 采集批次 / 参与可行性甄选
  crawl_rule: {
    active: ['paused'],
    paused: ['active'],
  },
  crawl_run: {
    running: ['completed', 'failed', 'degraded', 'blocked'],
    failed: ['running'],
    degraded: [],
    blocked: [],
    completed: [],
  },
  feasibility_check: {
    pending: ['confirmed', 'waived'],
    confirmed: [],
    waived: [],
  },
});

function assertTransition(kind, from, to) {
  const allowed = (STATE_MACHINES[kind] || {})[from] || [];
  if (!allowed.includes(to)) {
    throw fail(ERROR_CODES.INVALID_STATE, `非法状态流转：${kind} ${from} -> ${to}`, { from, to, allowed });
  }
}

module.exports = { createEntity, STATE_MACHINES, assertTransition };
