'use strict';

/** 测试公用：5 级审批流需由不同审批人签署（审批人分离 P0-F1），避免同一账号连续审批 */
const APPROVER_IDS = ['usr_ap_qual', 'usr_ap_quote', 'usr_ap_decision', 'usr_ap_final', 'usr_ap_ca'];

function approver(admin, stepIndex) {
  const base = typeof admin === 'string' ? { role: 'admin', org_id: 'org_demo' } : admin;
  return { ...base, id: APPROVER_IDS[stepIndex] };
}

function approveAll(d, orgId, projectId, admin, steps = 5) {
  let cur = null;
  for (let i = 1; i <= steps; i++) {
    cur = d.decideApproval(orgId, projectId, { step: i, decision: 'approve' }, approver(admin, i - 1));
  }
  return cur;
}

module.exports = { APPROVER_IDS, approver, approveAll };
