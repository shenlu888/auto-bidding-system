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
const { now, sha256, fail, ERROR_CODES } = require('../../shared/src');

const SUBMISSION_CHECKLIST = Object.freeze([
  '核对递交包清单文件名、份数与 SHA-256 哈希',
  '在本机插入项目对应平台的 CA KEY 并登录平台',
  '按招标文件上传已签发标书、已冻结报价表及资格证明材料',
  '本地完成 CA 签章与加密（系统全程不接触 KEY 与私钥）',
  '保存平台递交回执编号与回执单，返回系统登记回执',
  '授权人复核回执并归档留痕',
]);

function buildSubmissionChecklist(platform) {
  const p = String(platform || '').trim() || '项目所属平台';
  return SUBMISSION_CHECKLIST.map((item) => (item.includes('CA KEY') ? `在本机插入 ${p} CA KEY 并登录平台` : item));
}

/** CA 台账是否覆盖指定平台：全平台 / 显式包含 / 同域（安徽合肥） */
function caCoversPlatform(ca, platform) {
  if (!ca) return false;
  const plat = String(platform || '').trim();
  const scope = String(ca.scope || '').trim();
  if (scope === '全平台') return true;
  if (!plat) return false;
  if (ca.platform === plat) return true;
  if (!scope) return false;
  return scope.includes(plat) || plat.includes(scope) || (scope.includes('安徽') && plat.includes('合肥'));
}

/** 项目所属平台：优先项目自身平台，其次已有 CA 台账平台（兼容未填平台的历史项目） */
function resolveProjectPlatform(project, caLedger) {
  const own = String((project && project.platform) || '').trim();
  if (own) return own;
  const first = (caLedger || [])[0];
  return first ? String(first.platform || '').trim() : '';
}

function round2(n) {
  return +(Number(n) || 0).toFixed(2);
}

/** 9 道递交前置门禁判定（纯函数，返回逐项明细；含 6.12 检查与 6.11 导出） */
function computeReadiness(domain, orgId, projectId) {
  const store = domain.store;
  const project = store.get('projects', projectId, orgId);
  const apr = store.list('approvals', orgId).find((a) => a.project_id === projectId);
  const step5 = apr && apr.steps && apr.steps.find((s) => s.step === 5);
  const quotes = store.list('quotes', orgId).filter((q) => q.project_id === projectId && q.status === 'frozen');
  const sections = store.list('sections', orgId).filter((s) => s.project_id === projectId);
  const signedSections = sections.filter((s) => s.status === 'confirmed');
  const reg = store.list('registration_ledger', orgId).find((r) => r.project_id === projectId);
  const caLedger = store.list('ca_ledger', orgId).filter((c) => !c.deleted);
  const projectPlatform = resolveProjectPlatform(project, caLedger);
  // P0-G1：CA 有效性按项目所属平台匹配，不再硬编码「合肥优质采」
  const caCandidates = caLedger.filter((c) => caCoversPlatform(c, projectPlatform));
  const ca = caCandidates.find((c) => c.platform === projectPlatform)
    || caCandidates.find((c) => String(c.scope || '').trim() === '全平台')
    || caCandidates[0] || null;
  const platformLabel = projectPlatform || '项目所属平台';
  const files = store.list('files', orgId).filter((f) => f.project_id === projectId && f.sha256);
  const caSubmitted = store.list('ca_submissions', orgId).find((c) => c.project_id === projectId);
  const packet = store.list('submission_packets', orgId).find((p) => p.project_id === projectId);
  const latestCheck = store.list('check_reports', orgId).filter((r) => r.project_id === projectId)
    .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))[0] || null;
  const latestExport = store.list('export_packages', orgId)
    .filter((e) => e.project_id === projectId && (e.status === 'exported' || e.status === 'archived') && e.export_sha256)
    .sort((a, b) => String(b.exported_at || b.created_at).localeCompare(String(a.exported_at || a.created_at)))[0] || null;

  const caValid = !!ca && ca.status === 'active'
    && (!ca.valid_until || new Date(ca.valid_until).getTime() >= Date.now())
    && caCoversPlatform(ca, projectPlatform);
  const regOk = !!reg && reg.registration_status === 'registered'
    && (Number(reg.deposit_amount || 0) <= 0 || reg.deposit_status === 'paid');
  const checkOk = !!latestCheck && latestCheck.can_export === true && latestCheck.status === 'reviewed';
  const exportOk = !!latestExport;
  const submitted = !!(packet && ['confirmed', 'submitted', 'archived'].includes(packet.status)) || !!caSubmitted;

  const checks = [
    { key: 'approval', label: '5 级审批全部通过且未终止（第 5 级为 CA 授权递交预授权）',
      pass: !!apr && !apr.terminated && !!step5 && step5.status === 'approved',
      reason: !apr ? '项目尚未初始化 5 级审批流' : apr.terminated ? '审批流已因驳回终止' : !step5 || step5.status !== 'approved' ? '第 5 级「CA 授权递交预授权」未通过' : '5 级审批全部通过',
      source: apr ? { type: 'approvals', id: apr.id } : null },
    { key: 'quote_frozen', label: '我方报价单已冻结',
      pass: quotes.length > 0,
      reason: quotes.length ? `已冻结报价单 ${quotes[0].id}` : '无已冻结报价单',
      source: quotes.length ? { type: 'quotes', id: quotes[0].id } : null },
    { key: 'bid_doc_signed', label: '标书章节已确认/签发，项目已冻结或导出',
      pass: signedSections.length > 0 || ['frozen', 'exported', 'archived', 'submitted'].includes(project.status),
      reason: signedSections.length ? `已确认章节 ${signedSections.length} 项` : (['frozen', 'exported', 'archived', 'submitted'].includes(project.status) ? `项目状态 ${project.status}` : '标书尚未终审签发'),
      source: signedSections.length ? { type: 'sections', id: signedSections[0].id } : { type: 'projects', id: project.id } },
    { key: 'check_passed', label: '导出前检查已通过并经人工复核（6.12）',
      pass: checkOk,
      reason: !latestCheck ? '尚未执行导出前检查'
        : !latestCheck.can_export ? `最新检查存在 ${latestCheck.counts?.blocking || 0} 项阻断级问题`
          : latestCheck.status !== 'reviewed' ? '检查已通过但尚未人工复核' : `检查报告 ${latestCheck.id} 已复核通过`,
      source: latestCheck ? { type: 'check_reports', id: latestCheck.id } : null },
    { key: 'export_ready', label: '正式导出包已生成且摘要可追溯（6.11）',
      pass: exportOk,
      reason: latestExport ? `导出包 ${latestExport.id}（摘要 ${String(latestExport.export_sha256).slice(0, 12)}…）`
        : '尚未生成正式导出包（预览态不可递交）',
      source: latestExport ? { type: 'export_packages', id: latestExport.id } : null },
    { key: 'registration', label: '报名已完成，保证金按招标要求已缴',
      pass: regOk,
      reason: !reg ? '无报名台账' : reg.registration_status !== 'registered' ? '报名未完成' : '报名完成且保证金已按金额要求缴纳',
      source: reg ? { type: 'registration_ledger', id: reg.id } : null },
    { key: 'ca_valid', label: `${platformLabel} CA 台账有效、在有效期内且适用范围覆盖`,
      pass: caValid,
      reason: !ca ? `CA 台账缺失项目所属平台（${platformLabel}）`
        : ca.status !== 'active' ? 'CA 状态非有效'
          : !caCoversPlatform(ca, projectPlatform) ? `CA 台账（${ca.platform}）适用范围不覆盖 ${platformLabel}`
            : 'CA 有效且在有效期内',
      source: ca ? { type: 'ca_ledger', id: ca.id } : null },
    { key: 'materials', label: '递交材料清单齐备且哈希可计算',
      pass: files.length > 0,
      reason: files.length ? `可计算哈希文件 ${files.length} 项` : '无可计算 SHA-256 的文件',
      source: files.length ? { type: 'files', ids: files.map((f) => f.id) } : null },
    { key: 'no_duplicate', label: '逐项目二次确认凭据有效且未重复递交',
      pass: !submitted,
      reason: submitted ? '该项目已递交/归档，无需重复递交' : '未重复递交',
      source: caSubmitted ? { type: 'ca_submissions', id: caSubmitted.id } : packet ? { type: 'submission_packets', id: packet.id } : null },
  ];
  return {
    project_id: projectId, ready: checks.every((c) => c.pass), submitted,
    packet_status: packet ? packet.status : null,
    latest_check_id: latestCheck ? latestCheck.id : null,
    latest_export_id: latestExport ? latestExport.id : null,
    checks,
  };
}

/** 由正式导出包构建递交清单：标书正本 / 章节 / 报价 / 参数响应 / 证据索引 / 附件 */
function buildPacketItems(project, exp) {
  const items = [];
  items.push({
    name: `${project.name}-投标文件正本（结构化清单 v${exp.version}）`, category: 'bid_document',
    sha256: exp.export_sha256, size: null, source: { type: 'export_packages', id: exp.id },
  });
  for (const vol of (exp.directory_tree || [])) {
    for (const node of (vol.children || [])) {
      if (node.type === 'quote') {
        items.push({ name: node.name, category: 'quote', sha256: node.sha256, size: null, source: { type: 'quotes', id: node.source_id } });
      } else if (node.type === 'section') {
        items.push({ name: `标书章节：${node.name}`, category: 'section', sha256: node.sha256, size: null, source: { type: 'sections', id: node.source_id } });
      } else if (node.type === 'response_list' || node.type === 'evidence_index') {
        items.push({ name: node.name, category: node.type, sha256: node.sha256, size: null, source: { type: 'export_packages', id: exp.id } });
      } else if (node.type === 'attachment_bundle') {
        for (const f of (exp.indexes && exp.indexes.attachment_index) || []) {
          items.push({ name: f.name, category: f.category || 'attachment', sha256: f.sha256, size: null, source: { type: 'files', id: f.file_id } });
        }
      }
    }
  }
  return items;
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
     * 逐项目 CA 授权递交二次确认（历史入口，已收敛到新递交包流程）。
     * 内部委托：缺包时自动按 9 项门禁生成递交包，再走二次确认 + 防重 + 留痕。
     */
    confirmCaSubmission({ orgId, projectId, project_id, confirmCode, confirm_code, note = '', packetId, packet_id, actor, requestId }) {
      this.assertPermission(actor, 'delivery:ca_submit_confirm');
      const pid = projectId || project_id;
      this.store.get('projects', pid, orgId);
      const code = confirmCode || confirm_code;
      let packet = packetId || packet_id
        ? this.store.get('submission_packets', packetId || packet_id, orgId)
        : this.store.list('submission_packets', orgId).find((p) => p.project_id === pid) || null;
      if (packet && ['confirmed', 'submitted', 'archived'].includes(packet.status)) {
        throw fail(ERROR_CODES.INVALID_STATE, '该项目已完成 CA 授权递交二次确认',
          { existing_id: packet.ca_submission_id || packet.id });
      }
      if (!packet) {
        // 未生成递交包：按新流程自动生成（不满足 9 项门禁时抛出 INVALID_STATE）
        packet = this.createSubmissionPacket(orgId, { projectId: pid }, actor, requestId);
      }
      // 直接写入二次确认记录（避免与 confirmSubmissionPacket 相互调用）
      return this._recordCaSubmission(orgId, packet, code, note, actor, requestId);
    },

    /** 内部：写入逐项目 CA 授权递交二次确认记录（审批第 5 级前置 + 防重复） */
    _recordCaSubmission(orgId, packet, code, note, actor, requestId) {
      const pid = packet.project_id;
      const project = this.store.get('projects', pid, orgId);
      const apr = this.store.list('approvals', orgId).find((a) => a.project_id === pid);
      if (!apr) {
        throw fail(ERROR_CODES.INVALID_STATE, '项目尚未初始化审批流，禁止 CA 递交', { project_id: pid });
      }
      const lastStep = apr.steps && apr.steps.find((s) => s.step === 5);
      if (apr.terminated || !lastStep || lastStep.status !== 'approved') {
        throw fail(ERROR_CODES.INVALID_STATE, '第 5 级「CA 授权递交预授权」未通过，禁止二次确认递交');
      }
      const dup = this.store.list('ca_submissions', orgId).find((c) => c.project_id === pid);
      if (dup) {
        throw fail(ERROR_CODES.INVALID_STATE, '该项目已完成 CA 授权递交二次确认', { existing_id: dup.id });
      }
      const e = createEntity({
        prefix: 'cas', orgId, status: 'confirmed', createdBy: actor.id,
        data: {
          project_id: pid, project_name: project.name,
          approval_id: apr.id, approval_step: 5,
          packet_id: packet.id,
          confirm_code: String(code).trim(), note: note || '',
          confirmed_by: actor.id, confirmed_at: now(),
          submission_mode: 'authorized_manual',
          compliance_note: 'CA 介质不云端托管，由授权人线下操作平台递交，system 仅留痕',
        },
      });
      this.store.insert('ca_submissions', e);
      this.store.audit({ orgId, actor: actor.id, action: 'ca_submission_confirm', targetType: 'ca_submissions',
        targetId: e.id, after: { project_id: pid, confirm_code: e.confirm_code, approval_id: apr.id, packet_id: packet.id }, requestId });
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

    // ---------- Phase 3 · P2：合肥优质采 CA 授权递交对接 ----------
    /** ① 递交前置门禁检查（7 项全绿才放行） */
    getSubmissionReadiness(orgId, { projectId, project_id } = {}, actor, requestId) {
      this.assertPermission(actor, 'delivery:read');
      const pid = projectId || project_id;
      const result = computeReadiness(this, orgId, pid);
      this.store.audit({ orgId, actor: actor.id, action: 'submission_readiness_check',
        targetType: 'projects', targetId: pid,
        after: { ready: result.ready, failed: result.checks.filter((c) => !c.pass).map((c) => c.key) }, requestId });
      return result;
    },

    /** ② 生成标准化递交包（清单 + manifest_sha256 + 操作指引），一项目一包幂等 */
    createSubmissionPacket(orgId, { projectId, project_id, note = '' } = {}, actor, requestId) {
      this.assertPermission(actor, 'delivery:ca_submit_confirm');
      const pid = projectId || project_id;
      const project = this.store.get('projects', pid, orgId);
      const dup = this.store.list('submission_packets', orgId).find((p) => p.project_id === pid);
      if (dup) return dup; // 幂等：返回既有包
      const readiness = computeReadiness(this, orgId, pid);
      if (!readiness.ready) {
        const failed = readiness.checks.filter((c) => !c.pass);
        throw fail(ERROR_CODES.INVALID_STATE, '递交门禁未全绿，禁止生成递交包',
          { failed: failed.map((c) => ({ key: c.key, reason: c.reason })) });
      }
      const checkMap = Object.fromEntries(readiness.checks.map((c) => [c.key, c.source]));
      const expId = checkMap.export_ready && checkMap.export_ready.id;
      const exp = this.store.get('export_packages', expId, orgId);
      const items = buildPacketItems(project, exp);
      const caSource = checkMap.ca_valid;
      const caRow = caSource ? this.store.get('ca_ledger', caSource.id, orgId) : null;
      const platform = String(project.platform || (caRow && caRow.platform) || '').trim() || '未指定平台';
      // 清单指纹绑定导出摘要 export_sha256：递交包与正式导出物一一对应、可追溯
      const manifest_sha256 = sha256(JSON.stringify({
        export_package_id: exp.id, export_sha256: exp.export_sha256,
        items: items.map((i) => [i.name, i.category, i.sha256]),
      }));
      const e = createEntity({
        prefix: 'spk', orgId, status: 'preparing', createdBy: actor.id,
        data: {
          project_id: pid, project_name: project.name, platform,
          approval_id: (checkMap.approval && checkMap.approval.id) || null,
          quote_id: (checkMap.quote_frozen && checkMap.quote_frozen.id) || null,
          registration_id: (checkMap.registration && checkMap.registration.id) || null,
          ca_ledger_id: (checkMap.ca_valid && checkMap.ca_valid.id) || null,
          export_package_id: exp.id, export_sha256: exp.export_sha256,
          check_report_id: (checkMap.check_passed && checkMap.check_passed.id) || null,
          items, manifest_sha256, checklist: buildSubmissionChecklist(platform),
          readiness, confirm_code: null, confirmed_by: null, confirmed_at: null,
          receipt_id: null, note: note || null,
          compliance_note: 'CA 介质不云端托管，由授权人本地插 KEY 完成签章与递交，系统仅编排与留痕',
        },
      });
      this.store.insert('submission_packets', e);
      const ready = this.store.update('submission_packets', e.id, orgId, { status: 'ready' },
        { actor: actor.id, transitionKind: 'submission_packet', requestId });
      this.store.audit({ orgId, actor: actor.id, action: 'submission_packet_create',
        targetType: 'submission_packets', targetId: e.id,
        after: { project_id: pid, item_count: items.length, manifest_sha256 }, requestId });
      return ready;
    },

    /** ⑤ 逐项目二次确认：复用审批第 5 级门禁 + 防重复，并绑定递交包 */
    confirmSubmissionPacket(orgId, id, { confirmCode, confirm_code, note = '' } = {}, actor, requestId) {
      this.assertPermission(actor, 'delivery:ca_submit_confirm');
      const packet = this.store.get('submission_packets', id, orgId);
      if (packet.status !== 'ready') {
        throw fail(ERROR_CODES.INVALID_STATE, '仅 ready 状态的递交包可进行二次确认', { status: packet.status });
      }
      const code = confirmCode || confirm_code;
      if (!code || !String(code).trim()) {
        throw fail(ERROR_CODES.INVALID_ARGUMENT, '二次确认凭据（confirmCode）必填');
      }
      const sub = this.confirmCaSubmission({ orgId, projectId: packet.project_id,
        confirmCode: code, note, packetId: packet.id, actor, requestId });
      const next = this.store.update('submission_packets', id, orgId,
        { status: 'confirmed', confirm_code: String(code).trim(), confirmed_by: actor.id,
          confirmed_at: now(), ca_submission_id: sub.id, note: note || packet.note },
        { actor: actor.id, transitionKind: 'submission_packet', requestId });
      this.store.audit({ orgId, actor: actor.id, action: 'submission_packet_confirm',
        targetType: 'submission_packets', targetId: id,
        after: { project_id: packet.project_id, confirm_code: next.confirm_code, ca_submission_id: sub.id }, requestId });
      return next;
    },

    /** ⑥ 回执登记与清单指纹校验（防递交包被替换） */
    registerSubmissionReceipt(orgId, id, { platform_receipt_no, platformReceiptNo,
      receipt_file, receiptFile, receipt_sha256, receiptSha256,
      packet_manifest_sha256, packetManifestSha256, submitted_at, submittedAt,
      operator_device, operatorDevice, note = '' } = {}, actor, requestId) {
      this.assertPermission(actor, 'delivery:ca_submit_confirm');
      const packet = this.store.get('submission_packets', id, orgId);
      const existing = this.store.list('submission_receipts', orgId).filter((r) => r.packet_id === id);
      const hasRejected = existing.some((r) => r.status === 'rejected');
      if (packet.status !== 'confirmed' && !(packet.status === 'submitted' && hasRejected)) {
        throw fail(ERROR_CODES.INVALID_STATE, '仅 confirmed 状态或回执被驳回的递交包可登记回执', { status: packet.status });
      }
      if (existing.some((r) => r.status === 'registered' || r.status === 'verified')) {
        throw fail(ERROR_CODES.INVALID_STATE, '该递交包已登记有效回执');
      }
      const no = platform_receipt_no || platformReceiptNo;
      const file = receipt_file || receiptFile;
      if (!no || !String(no).trim() || !file || !String(file).trim()) {
        throw fail(ERROR_CODES.INVALID_ARGUMENT, '平台回执编号（platform_receipt_no）与回执单（receipt_file）必填');
      }
      const manifest = packet_manifest_sha256 || packetManifestSha256;
      if (manifest && manifest !== packet.manifest_sha256) {
        this.store.audit({ orgId, actor: actor.id, action: 'submission_receipt_reject',
          targetType: 'submission_packets', targetId: id,
          after: { reason: '清单指纹不匹配', expected: packet.manifest_sha256, received: manifest }, requestId });
        throw fail(ERROR_CODES.INVALID_STATE, '回执清单指纹与递交包不一致，拒绝登记',
          { expected: packet.manifest_sha256, received: manifest });
      }
      const receipt = createEntity({
        prefix: 'srt', orgId, status: 'registered', createdBy: actor.id,
        data: {
          packet_id: id, project_id: packet.project_id,
          platform_receipt_no: String(no).trim(),
          submitted_at: submitted_at || submittedAt || now(),
          receipt_file: String(file).trim(), receipt_sha256: receipt_sha256 || receiptSha256 || null,
          packet_manifest_sha256: packet.manifest_sha256,
          operator_id: actor.id, operator_device: operator_device || operatorDevice || null,
          compliance_attestation: '授权人本人于本地终端插 KEY 操作递交，系统未托管 CA 介质',
          verified_at: null, verified_by: null, note: note || null,
        },
      });
      this.store.insert('submission_receipts', receipt);
      const next = this.store.update('submission_packets', id, orgId,
        { status: 'submitted', receipt_id: receipt.id },
        { actor: actor.id, transitionKind: 'submission_packet', requestId });
      // 回执登记即视为已递交：项目状态推进至 submitted
      this.advanceProjectStatus(orgId, packet.project_id, 'submitted', actor, requestId,
        ['exported', 'preparing', 'compiling', 'pending_review', 'pending_final', 'frozen', 'active', 'draft']);
      this.store.audit({ orgId, actor: actor.id, action: 'submission_receipt_register',
        targetType: 'submission_receipts', targetId: receipt.id,
        after: { packet_id: id, platform_receipt_no: receipt.platform_receipt_no,
          manifest_matched: true, packet_status: next.status }, requestId });
      return { packet: next, receipt };
    },

    /** ⑦ 授权人复核回执并归档（回执 registered→verified，包 submitted→archived） */
    verifySubmissionReceipt(orgId, id, { decision = 'approve', note = '' } = {}, actor, requestId) {
      this.assertPermission(actor, 'delivery:ca_submit_confirm');
      const receipt = this.store.get('submission_receipts', id, orgId);
      if (receipt.status !== 'registered') {
        throw fail(ERROR_CODES.INVALID_STATE, '仅 registered 状态的回执可复核', { status: receipt.status });
      }
      const to = decision === 'reject' ? 'rejected' : decision === 'approve' ? 'verified' : null;
      if (!to) throw fail(ERROR_CODES.INVALID_ARGUMENT, 'decision 必须为 approve 或 reject');
      const verified = this.store.update('submission_receipts', id, orgId,
        { status: to, verified_by: actor.id, verified_at: now(), note: note || receipt.note },
        { actor: actor.id, transitionKind: 'submission_receipt', requestId });
      let packet = null;
      if (to === 'verified') {
        const p = this.store.get('submission_packets', receipt.packet_id, orgId);
        if (p.status === 'submitted') {
          packet = this.store.update('submission_packets', p.id, orgId, { status: 'archived' },
            { actor: actor.id, transitionKind: 'submission_packet', requestId });
          // 回执复核归档：项目状态推进至已归档
          this.advanceProjectStatus(orgId, p.project_id, 'archived', actor, requestId, ['submitted', 'exported']);
        } else {
          packet = p;
        }
      }
      this.store.audit({ orgId, actor: actor.id, action: 'submission_receipt_verify',
        targetType: 'submission_receipts', targetId: id,
        after: { decision: to, packet_id: receipt.packet_id, packet_status: packet ? packet.status : null }, requestId });
      return { receipt: verified, packet };
    },

    listSubmissionPackets(orgId, actor, { projectId } = {}) {
      this.assertPermission(actor, 'delivery:read');
      let rows = this.store.list('submission_packets', orgId);
      if (projectId) rows = rows.filter((p) => p.project_id === projectId);
      const receipts = this.store.list('submission_receipts', orgId);
      return rows.map((p) => ({ ...p, receipts: receipts.filter((r) => r.packet_id === p.id) }));
    },

    getSubmissionPacket(orgId, id, actor) {
      this.assertPermission(actor, 'delivery:read');
      const packet = this.store.get('submission_packets', id, orgId);
      const receipts = this.store.list('submission_receipts', orgId).filter((r) => r.packet_id === id);
      return { ...packet, receipts };
    },
  });
}

module.exports = { attachDelivery, computeReadiness, caCoversPlatform, buildSubmissionChecklist, SUBMISSION_CHECKLIST };
