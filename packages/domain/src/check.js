'use strict';

/**
 * 6.12 检查、复核与审计（对齐《开发前准备总文件 V2.0》6.12 节）。
 *
 * 4 级检查：阻断级 / 严重级 / 一般级 / 提示级；
 * 12 个维度：资格条件覆盖、评分项响应、废标项、技术参数、商务条款、合同风险、
 *           时间节点、证据有效期、报价计算、格式规范、附件完整性、权限和版本。
 * 合规红线：阻断级未关闭时 can_export=false，人工复核不得绕过，只能整改后重检。
 * 每次检查生成含 report_sha256 的只读快照，append-only 审计留痕。
 */
const { createEntity } = require('./entity');
const { now, sha256, fail, ERROR_CODES } = require('../../shared/src');
const { evaluateDeviation } = require('./response');
const { composeAssembly } = require('./assembly');

const LEVELS = Object.freeze(['blocking', 'major', 'minor', 'info']);
const LEVEL_LABEL = Object.freeze({ blocking: '阻断级', major: '严重级', minor: '一般级', info: '提示级' });

function mk(level, dimension, code, message, source = null) {
  return { level, level_label: LEVEL_LABEL[level], dimension, code, message, source };
}

function attachCheck(DomainService) {
  Object.assign(DomainService.prototype, {
    /**
     * 执行导出前全维度检查，生成只读报告快照。
     * @param {object} opts { projectId|project_id }
     */
    runPreExportCheck(orgId, { projectId, project_id } = {}, actor, requestId) {
      this.assertPermission(actor, 'check:run');
      const pid = projectId || project_id;
      if (!pid) throw fail(ERROR_CODES.INVALID_ARGUMENT, 'project_id 必填');
      const project = this.store.get('projects', pid, orgId);
      const findings = [];

      const elements = this.store.list('elements', orgId).filter((e) => e.project_id === pid);
      const sections = this.store.list('sections', orgId).filter((s) => s.project_id === pid);
      const quotes = this.store.list('quotes', orgId).filter((q) => q.project_id === pid);
      const files = this.store.list('files', orgId).filter((f) => f.project_id === pid);
      const approvals = this.store.list('approvals', orgId).filter((a) => a.project_id === pid);
      const responses = this.store.list('param_responses', orgId).filter((r) => r.project_id === pid);
      const risks = this.store.list('risks', orgId).filter((r) => r.project_id === pid);
      const tasks = this.store.list('tasks', orgId).filter((t) => t.project_id === pid);

      // 1) 资格条件覆盖
      const qElems = elements.filter((e) => e.kind === 'qualification');
      const qUnconfirmed = qElems.filter((e) => e.status !== 'confirmed');
      if (!qElems.length) findings.push(mk('major', '资格条件覆盖', 'NO_QUALIFICATION_ELEMENT', '未识别到资格条件要素'));
      for (const e of qUnconfirmed) findings.push(mk('blocking', '资格条件覆盖', 'QUALIFICATION_UNCONFIRMED', `资格条件未人工确认：${e.title}`, { type: 'elements', id: e.id }));
      // 2) 评分项响应
      const sElems = elements.filter((e) => e.kind === 'scoring');
      for (const e of sElems.filter((x) => x.status !== 'confirmed')) findings.push(mk('major', '评分项响应', 'SCORING_UNCONFIRMED', `评分项要素未确认：${e.title}`, { type: 'elements', id: e.id }));
      for (const s of sections.filter((x) => x.pending_items && x.pending_items.length)) {
        findings.push(mk('major', '评分项响应', 'SECTION_PENDING_ITEMS', `章节存在待确认占位项：${s.chapter}`, { type: 'sections', id: s.id }));
      }
      // 2.1) 要求响应闭环（Iteration 9 · E2）：资格/评分/废标要求必须被已确认章节逐条响应
      const REQUIRED_KINDS = ['qualification', 'scoring', 'disqualification'];
      const confirmedReqs = elements.filter((e) => REQUIRED_KINDS.includes(e.kind) && e.status === 'confirmed');
      const respondedIds = new Set();
      for (const s of sections.filter((x) => x.status === 'confirmed')) {
        for (const r of (s.responses || [])) {
          if (r && r.requirement_id && r.response_status === '满足') respondedIds.add(r.requirement_id);
        }
      }
      if (!confirmedReqs.length) {
        findings.push(mk('blocking', '要求响应闭环', 'NO_CONFIRMED_REQUIREMENTS',
          '未确认任何资格/评分/废标要求，无法证明已逐条响应招标文件'));
      }
      for (const req of confirmedReqs.filter((e) => !respondedIds.has(e.id))) {
        findings.push(mk('blocking', '要求响应闭环', 'REQUIREMENT_UNRESPONDED',
          `招标要求未被已确认章节响应：${req.title}`, { type: 'elements', id: req.id }));
      }
      // 3) 废标项
      const vElems = elements.filter((e) => e.kind === 'veto' || e.kind === 'disqualification');
      for (const e of vElems.filter((x) => x.status !== 'confirmed')) findings.push(mk('blocking', '废标项', 'VETO_UNCONFIRMED', `废标项未勾选复核：${e.title}`, { type: 'elements', id: e.id }));
      // 4) 技术参数（消费 6.9 参数响应与偏离表告警）
      for (const r of responses) {
        for (const w of (r.warnings || [])) {
          const level = w.level === 'blocking' ? 'blocking' : 'major';
          findings.push(mk(level, '技术参数', w.code, `${r.param_name || r.param_code}：${w.message}`, { type: 'param_responses', id: r.id }));
        }
        if (r.status !== 'confirmed') findings.push(mk('minor', '技术参数', 'PARAM_NOT_CONFIRMED', `参数响应未人工确认：${r.param_name || r.param_code}`, { type: 'param_responses', id: r.id }));
      }
      // 5) 商务条款
      const frozenQuote = quotes.find((q) => q.status === 'frozen');
      if (!frozenQuote) findings.push(mk('blocking', '商务条款', 'QUOTE_NOT_FROZEN', '我方报价单未冻结'));
      // 6) 合同风险
      const highRisks = risks.filter((r) => r.level === 'high' || r.level === 'blocking');
      for (const r of highRisks) findings.push(mk('major', '合同风险', 'HIGH_RISK', `高风险项未关闭：${r.title || r.description || r.id}`, { type: 'risks', id: r.id }));
      // 7) 时间节点
      if (project.deadline && new Date(project.deadline).getTime() < Date.now()) {
        findings.push(mk('blocking', '时间节点', 'DEADLINE_PASSED', `投标截止时间已过：${project.deadline}`));
      }
      // 8) 证据有效期（7 张公司资料表）
      const tables = ['company_profile', 'company_qualification', 'company_equipment',
        'company_performance', 'company_price_history', 'company_material_cost', 'company_case_assets'];
      for (const t of tables) {
        for (const rec of this.store.list(t, orgId)) {
          if (rec.expired === true || rec.status === 'expired'
            || (rec.valid_until && new Date(rec.valid_until).getTime() < Date.now())) {
            findings.push(mk('major', '证据有效期', 'EVIDENCE_EXPIRED', `证据已过期：${rec.name || rec.id}`, { type: t, id: rec.id }));
          }
        }
      }
      // 9) 报价计算（flags/checks 为布尔字典，warnings 为告警数组）
      for (const q of quotes) {
        for (const w of (q.warnings || [])) {
          const msg = typeof w === 'string' ? w : (w.message || w.code || JSON.stringify(w));
          const sev = typeof w === 'object' && w.level === 'blocking' ? 'blocking' : 'major';
          findings.push(mk(sev, '报价计算', 'QUOTE_WARNING', `报价校验告警：${msg}`, { type: 'quotes', id: q.id }));
        }
        const flags = q.flags || {};
        const checks = q.checks || {};
        if (flags.has_blocking || q.has_blocking) findings.push(mk('blocking', '报价计算', 'QUOTE_HAS_BLOCKING', '报价单存在阻断级校验问题', { type: 'quotes', id: q.id }));
        if (flags.over_budget || checks.over_budget) findings.push(mk('blocking', '报价计算', 'OVER_BUDGET', '报价超过预算上限', { type: 'quotes', id: q.id }));
        if (flags.over_unit_limit || checks.over_unit_limit) findings.push(mk('major', '报价计算', 'OVER_UNIT_LIMIT', '单价超过限价', { type: 'quotes', id: q.id }));
        if (flags.missing_items || checks.missing_items) findings.push(mk('major', '报价计算', 'QUOTE_MISSING_ITEMS', '报价存在漏项', { type: 'quotes', id: q.id }));
        if (checks.arithmetic_ok === false) findings.push(mk('blocking', '报价计算', 'ARITHMETIC_ERROR', '报价算术不一致', { type: 'quotes', id: q.id }));
      }
      // 10) 格式规范：未确认占位符 / 敏感词
      const forbidden = ['串标', '围标', '陪标', '造假'];
      for (const s of sections) {
        const body = String(s.body || '');
        if (/\{\{[^}]+\}\}|\[待填\]|待补充|TODO/.test(body)) {
          findings.push(mk('blocking', '格式规范', 'UNCONFIRMED_PLACEHOLDER', `章节含未确认占位符：${s.chapter}`, { type: 'sections', id: s.id }));
        }
        for (const word of forbidden) {
          if (body.includes(word)) findings.push(mk('blocking', '格式规范', 'SENSITIVE_WORD', `章节含违规敏感词「${word}」：${s.chapter}`, { type: 'sections', id: s.id }));
        }
      }
      // 11) 附件完整性
      if (!files.length) findings.push(mk('major', '附件完整性', 'NO_FILES', '项目无已接入文件'));
      for (const f of files.filter((x) => x.status === 'parse_failed' || x.status === 'quarantined')) {
        findings.push(mk('blocking', '附件完整性', 'FILE_ABNORMAL', `附件异常未处理：${f.name || f.id}`, { type: 'files', id: f.id }));
      }
      // 12) 权限和版本：5 级审批全通过 + 章节已确认
      const apr = approvals.slice().sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))[0];
      if (!apr || apr.status !== 'approved' || (apr.steps || []).some((s) => s.status !== 'approved')) {
        findings.push(mk('blocking', '权限和版本', 'APPROVAL_INCOMPLETE', '5 级人工审批未全部通过'));
      }
      if (!sections.length) findings.push(mk('blocking', '权限和版本', 'NO_SECTIONS', '无已编制的标书章节'));
      for (const s of sections.filter((x) => x.status !== 'confirmed')) {
        findings.push(mk('major', '权限和版本', 'SECTION_UNCONFIRMED', `章节未确认：${s.chapter}`, { type: 'sections', id: s.id }));
      }
      const overdueTasks = tasks.filter((t) => t.status === 'pending' && t.due_at && new Date(t.due_at).getTime() < Date.now());
      for (const t of overdueTasks) findings.push(mk('info', '权限和版本', 'TASK_OVERDUE', `存在逾期任务：${t.title || t.id}`, { type: 'tasks', id: t.id }));

      const counts = { blocking: 0, major: 0, minor: 0, info: 0 };
      for (const f of findings) counts[f.level] = (counts[f.level] || 0) + 1;
      const canExport = counts.blocking === 0;
      const reportData = {
        project_id: pid,
        project_name: project.name,
        findings,
        counts,
        can_export: canExport,
        conclusion: canExport ? 'passed' : 'blocked',
        compliance_note: '阻断级问题未关闭时不得导出最终包；人工复核不得绕过阻断门禁，仅可整改后重检',
        checked_by: actor.id,
        checked_at: now(),
      };
      reportData.report_sha256 = sha256(JSON.stringify({ project_id: pid, findings, counts, can_export: canExport }));

      const entity = createEntity({
        prefix: 'chk', orgId, status: canExport ? 'passed' : 'blocked', createdBy: actor.id, data: reportData,
      });
      this.store.insert('check_reports', entity);
      this.store.audit({ orgId, actor: actor.id, action: 'check', targetType: 'check_reports', targetId: entity.id, requestId });
      return entity;
    },

    /** 人工复核检查报告：只记结论，不改写报告本体，且不得绕过阻断级 */
    reviewCheckReport(orgId, id, { decision = 'approve', note = '' } = {}, actor, requestId) {
      this.assertPermission(actor, 'check:review');
      const cur = this.store.get('check_reports', id, orgId);
      if (cur.status === 'rectifying') throw fail(ERROR_CODES.INVALID_STATE, '整改中的报告不可复核');
      if (decision === 'approve' && !cur.can_export) {
        throw fail(ERROR_CODES.INVALID_STATE, '阻断级问题未关闭，复核不得放行导出', { blocking: cur.counts.blocking });
      }
      const toStatus = decision === 'approve'
        ? 'reviewed'
        : (cur.status === 'blocked' ? 'rectifying' : cur.status);
      return this.store.update('check_reports', id, orgId, {
        status: toStatus,
        review: {
          decision, note, reviewed_by: actor.id, reviewed_at: now(),
        },
      }, { actor: actor.id, transitionKind: 'check_report', requestId });
    },

    listCheckReports(orgId, actor, { projectId, project_id } = {}) {
      this.assertPermission(actor, 'check:read');
      let rows = this.store.list('check_reports', orgId);
      const pid = projectId || project_id;
      if (pid) rows = rows.filter((r) => r.project_id === pid);
      return rows;
    },

    getCheckReport(orgId, id, actor) {
      this.assertPermission(actor, 'check:read');
      return this.store.get('check_reports', id, orgId);
    },

    /** 最新检查报告与导出许可（供 P2 文件组装与导出调用；同时校验组装差异阻断结论） */
    getExportGate(orgId, { projectId, project_id } = {}, actor) {
      this.assertPermission(actor, 'check:read');
      const pid = projectId || project_id;
      if (!pid) return { project_id: null, can_export: false, report: null, reason: '缺少 project_id' };
      this.store.get('projects', pid, orgId);
      const rows = this.store.list('check_reports', orgId).filter((r) => r.project_id === pid)
        .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
      const latest = rows[0] || null;
      const composed = composeAssembly(this.store, orgId, pid, null);
      const assemblyBlocking = composed.diff_report.blocking_count;
      const reportOk = !!(latest && latest.can_export && latest.status === 'reviewed');
      const can_export = reportOk && assemblyBlocking === 0;
      return {
        project_id: pid,
        can_export,
        report: latest,
        assembly_blocking: assemblyBlocking,
        reason: !latest ? '尚未执行导出前检查'
          : !latest.can_export ? `存在 ${latest.counts.blocking} 项阻断级问题`
            : latest.status !== 'reviewed' ? '检查已通过但尚未人工复核'
              : assemblyBlocking > 0 ? `组装差异存在 ${assemblyBlocking} 项阻断级问题`
                : null,
      };
    },
  });
}

module.exports = { attachCheck, LEVELS, LEVEL_LABEL };
