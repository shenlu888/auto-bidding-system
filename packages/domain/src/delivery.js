'use strict';

/**
 * Phase 3：合肥优质采 CA 授权递交对接、报名/保证金/回执台账、
 * 开标提醒与唱标辅助对照、逐项目二次确认留痕。
 * 对齐《Phase1_功能规格说明书》第 9 节与第 7 节 CA 台账字段。
 *
 * 合规红线：CA 介质不云端托管；递交由授权人逐项目线下二次确认并留痕；
 * 唱标对照仅为辅助提示，不自动判定中标或替代人工确认。
 */
const { createEntity } = require('./entity');
const { now, fail, ERROR_CODES } = require('../../shared/src');

function round2(n) {
  return +(Number(n) || 0).toFixed(2);
}

function attachDelivery(DomainService) {
  Object.assign(DomainService.prototype, {
    // ---------- CA 台账 ----------
    upsertCaLedger({ orgId, platform, region = '', status = 'active', cost = 0,
      lead_days, valid_until = null, scope = '', contact = '', actor, requestId }) {
      this.assertPermission(actor, 'delivery:ca_ledger');
      if (!platform || !String(platform).trim()) {
        throw fail(ERROR_CODES.INVALID_ARGUMENT, 'CA 台账平台必填');
      }
      const exist = this.store.list('ca_ledger', orgId)
        .find((c) => c.platform === platform && (c.region || '') === region && !c.deleted);
      const data = {
        platform: String(platform).trim(), region, status,
        cost: Number(cost) || 0, lead_days: lead_days !== undefined ? Number(lead_days) : null,
        valid_until: valid_until || null, scope, contact,
      };
      if (exist) {
        const updated = this.store.update('ca_ledger', exist.id, orgId, data,
          { actor: actor.id, requestId });
        this.store.audit({ orgId, actor: actor.id, action: 'ca_ledger_update', targetType: 'ca_ledger',
          targetId: updated.id, after: data, requestId });
        return updated;
      }
      const e = createEntity({
        prefix: 'cal', orgId, status: 'active', createdBy: actor.id, data,
      });
      this.store.insert('ca_ledger', e);
      this.store.audit({ orgId, actor: actor.id, action: 'ca_ledger_add', targetType: 'ca_ledger',
        targetId: e.id, after: data, requestId });
      return e;
    },

    listCaLedger(orgId, actor) {
      this.assertPermission(actor, 'delivery:read');
      return this.store.list('ca_ledger', orgId);
    },

    /**
     * 逐项目 CA 授权递交二次确认留痕。
     * 前置：项目 5 级审批流第 5 级（CA 授权递交确认）已通过且未终止。
     */
    confirmCaSubmission({ orgId, projectId, project_id, confirmCode, confirm_code, note = '', actor, requestId }) {
      this.assertPermission(actor, 'delivery:ca_submit_confirm');
      const pid = projectId || project_id;
      const project = this.store.get('projects', pid, orgId);
      const apr = this.store.list('approvals', orgId).find((a) => a.project_id === pid);
      if (!apr) {
        throw fail(ERROR_CODES.INVALID_STATE, '项目尚未初始化审批流，禁止 CA 递交', { project_id: pid });
      }
      const lastStep = apr.steps && apr.steps.find((s) => s.step === 5);
      if (apr.terminated || !lastStep || lastStep.status !== 'approved') {
        throw fail(ERROR_CODES.INVALID_STATE, '第 5 级「CA 授权递交确认」未通过，禁止二次确认递交');
      }
      const dup = this.store.list('ca_submissions', orgId).find((c) => c.project_id === pid);
      if (dup) {
        throw fail(ERROR_CODES.INVALID_STATE, '该项目已完成 CA 授权递交二次确认', { existing_id: dup.id });
      }
      const code = confirmCode || confirm_code;
      if (!code || !String(code).trim()) {
        throw fail(ERROR_CODES.INVALID_ARGUMENT, '二次确认凭据（confirmCode）必填');
      }
      const e = createEntity({
        prefix: 'cas', orgId, status: 'confirmed', createdBy: actor.id,
        data: {
          project_id: pid, project_name: project.name,
          approval_id: apr.id, approval_step: 5,
          confirm_code: String(code).trim(), note,
          confirmed_by: actor.id, confirmed_at: now(),
          submission_mode: 'authorized_manual',
          compliance_note: 'CA 介质不云端托管，由授权人线下操作平台递交，system 仅留痕',
        },
      });
      this.store.insert('ca_submissions', e);
      this.store.audit({ orgId, actor: actor.id, action: 'ca_submission_confirm', targetType: 'ca_submissions',
        targetId: e.id, after: { project_id: pid, confirm_code: e.confirm_code, approval_id: apr.id }, requestId });
      return e;
    },

    listCaSubmissions(orgId, actor, { projectId } = {}) {
      this.assertPermission(actor, 'delivery:read');
      let rows = this.store.list('ca_submissions', orgId);
      if (projectId) rows = rows.filter((c) => c.project_id === projectId);
      return rows;
    },

    // ---------- 报名 / 保证金 / 回执台账 ----------
    addRegistration({ orgId, projectId, project_id, opportunityId, opportunity_id,
      deadline, handler, deposit_amount = 0, receipt_no = '', receipt_file = '', actor, requestId }) {
      this.assertPermission(actor, 'delivery:registration');
      const pid = projectId || project_id;
      this.store.get('projects', pid, orgId);
      const e = createEntity({
        prefix: 'reg', orgId, status: 'pending', createdBy: actor.id,
        data: {
          project_id: pid,
          opportunity_id: opportunityId || opportunity_id || null,
          registration_status: 'pending',
          registration_at: null,
          deposit_amount: Number(deposit_amount) || 0,
          deposit_status: 'unpaid',
          deposit_return_status: 'none',
          receipt_no: receipt_no || null,
          receipt_file: receipt_file || null,
          deadline: deadline || null,
          handler: handler || actor.id,
        },
      });
      this.store.insert('registration_ledger', e);
      this.store.audit({ orgId, actor: actor.id, action: 'registration_add', targetType: 'registration_ledger',
        targetId: e.id, after: { project_id: pid, deposit_amount: e.deposit_amount }, requestId });
      return e;
    },

    transitionRegistration(orgId, id, toStatus, { receiptNo, receiptFile, receipt_no, receipt_file, note } = {}, actor, requestId) {
      this.assertPermission(actor, 'delivery:registration');
      const cur = this.store.get('registration_ledger', id, orgId);
      const patch = { status: toStatus };
      receiptNo = receiptNo !== undefined ? receiptNo : receipt_no;
      receiptFile = receiptFile !== undefined ? receiptFile : receipt_file;
      const REG_MAP = {
        registered: { registration_status: 'registered', registration_at: now() },
        deposit_paid: { deposit_status: 'paid' },
        deposit_returned: { deposit_return_status: 'returned' },
        withdrawn: { registration_status: 'withdrawn', deposit_return_status: 'na' },
      };
      Object.assign(patch, REG_MAP[toStatus] || {});
      if (receiptNo !== undefined) patch.receipt_no = receiptNo;
      if (receiptFile !== undefined) patch.receipt_file = receiptFile;
      if (note !== undefined) patch.note = note;
      const next = this.store.update('registration_ledger', id, orgId, patch,
        { actor: actor.id, transitionKind: 'registration', requestId });
      this.store.audit({ orgId, actor: actor.id, action: 'registration_transition', targetType: 'registration_ledger',
        targetId: id, before: { status: cur.status }, after: { status: next.status }, requestId });
      return next;
    },

    listRegistrations(orgId, actor, { projectId } = {}) {
      this.assertPermission(actor, 'delivery:read');
      let rows = this.store.list('registration_ledger', orgId);
      if (projectId) rows = rows.filter((r) => r.project_id === projectId);
      return rows;
    },

    // ---------- 开标提醒与唱标辅助对照 ----------
    scheduleBidOpening({ orgId, projectId, project_id, openingAt, opening_at,
      remindDaysBefore, remind_days_before, reminderChannel, reminder_channel, actor, requestId }) {
      this.assertPermission(actor, 'delivery:opening');
      const pid = projectId || project_id;
      this.store.get('projects', pid, orgId);
      const at = openingAt || opening_at;
      if (!at || Number.isNaN(new Date(at).getTime())) {
        throw fail(ERROR_CODES.INVALID_ARGUMENT, '开标时间无效');
      }
      const days = remindDaysBefore !== undefined ? remindDaysBefore : (remind_days_before !== undefined ? remind_days_before : 1);
      const channel = reminderChannel || reminder_channel || 'system';
      const openingAtIso = new Date(at).toISOString();
      const remindAt = new Date(new Date(openingAtIso).getTime() - Number(days) * 86400000).toISOString();
      const e = createEntity({
        prefix: 'opn', orgId, status: 'scheduled', createdBy: actor.id,
        data: {
          project_id: pid, opening_at: openingAtIso,
          remind_days_before: Number(days), remind_at: remindAt,
          reminder_channel: channel, reminded_at: null,
          comparison: null, result_note: null,
        },
      });
      this.store.insert('bid_openings', e);
      this.store.audit({ orgId, actor: actor.id, action: 'bid_opening_schedule', targetType: 'bid_openings',
        targetId: e.id, after: { project_id: pid, opening_at: openingAtIso, remind_at: remindAt }, requestId });
      return e;
    },

    /**
     * 唱标辅助对照：我方报价取自已冻结报价单，与各家唱标价做差额/排序对照。
     * 仅输出辅助信息，不自动判定中标或替代人工唱标确认。
     */
    recordBidComparison(orgId, id, { competitors = [], ourQuoteId, our_quote_id, resultNote = '', result_note = '' } = {}, actor, requestId) {
      this.assertPermission(actor, 'delivery:opening');
      const cur = this.store.get('bid_openings', id, orgId);
      if (cur.status === 'completed' || cur.status === 'cancelled') {
        throw fail(ERROR_CODES.INVALID_STATE, '已结束或取消的开标不可再录入唱标对照', { status: cur.status });
      }
      const qid = ourQuoteId || our_quote_id;
      const quote = qid
        ? this.store.get('quotes', qid, orgId)
        : this.store.list('quotes', orgId)
          .filter((q) => q.project_id === cur.project_id && q.status === 'frozen')
          .sort((a, b) => String(b.frozen_at || '').localeCompare(String(a.frozen_at || '')))[0];
      if (!quote || quote.status !== 'frozen') {
        throw fail(ERROR_CODES.INVALID_STATE, '唱标对照必须关联已冻结的我方报价单');
      }
      const ours = round2(quote.total);
      const rows = (Array.isArray(competitors) ? competitors : []).map((c) => {
        const price = round2(c.price);
        return {
          bidder: c.bidder || '(未命名)',
          price,
          diff_vs_ours: round2(price - ours),
          note: c.note || null,
        };
      });
      const all = [{ bidder: '我方', price: ours, diff_vs_ours: 0, note: quote.id }, ...rows]
        .sort((a, b) => a.price - b.price);
      const comparison = {
        our_quote_id: quote.id,
        our_price: ours,
        price_rank: all.findIndex((x) => x.bidder === '我方') + 1,
        lowest_price: all[0] ? all[0].price : ours,
        competitors: rows,
        ranked: all,
        system_note: '仅作唱标辅助对照，不自动判定中标，最终唱标结果以人工确认为准',
      };
      const next = this.store.update('bid_openings', id, orgId,
        { status: 'completed', comparison, result_note: resultNote || result_note || null, completed_at: now() },
        { actor: actor.id, transitionKind: 'bid_opening', requestId });
      this.store.audit({ orgId, actor: actor.id, action: 'bid_comparison_record', targetType: 'bid_openings',
        targetId: id, after: { our_quote_id: quote.id, price_rank: comparison.price_rank, competitor_count: rows.length }, requestId });
      return next;
    },

    listBidOpenings(orgId, actor, { projectId } = {}) {
      this.assertPermission(actor, 'delivery:read');
      let rows = this.store.list('bid_openings', orgId);
      if (projectId) rows = rows.filter((o) => o.project_id === projectId);
      return rows.sort((a, b) => String(a.opening_at).localeCompare(String(b.opening_at)));
    },

    /** 到期/逾期开标提醒查询（供工作台与后续通知推送） */
    getDueReminders(orgId, actor, { asOf } = {}) {
      this.assertPermission(actor, 'delivery:read');
      const nowMs = asOf ? new Date(asOf).getTime() : Date.now();
      return this.store.list('bid_openings', orgId)
        .filter((o) => o.status === 'scheduled' && new Date(o.remind_at).getTime() <= nowMs)
        .map((o) => ({
          id: o.id, project_id: o.project_id, opening_at: o.opening_at,
          remind_at: o.remind_at, remind_days_before: o.remind_days_before,
          overdue: new Date(o.opening_at).getTime() < nowMs,
          channel: o.reminder_channel,
        }));
    },
  });
}

module.exports = { attachDelivery };
