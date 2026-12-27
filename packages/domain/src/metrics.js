'use strict';

/**
 * 6.13 统计与管理驾驶舱（对齐《开发前准备总文件 V2.0》6.13 节）。
 *
 * 纯只读汇总，不改写任何业务实体；依赖前面模块沉淀的数据才完整。
 * 指标：项目阶段分布、逾期任务、风险数、解析成功率、确认率、知识引用率、
 *       报价版本数、导出成功率、复盘问题数；
 * 报表：项目进度表、风险排行、证据过期表、报价变动分析。
 */
const { now } = require('../../shared/src');

const COMPANY_TABLES = Object.freeze(['company_profile', 'company_qualification', 'company_equipment',
  'company_performance', 'company_price_history', 'company_material_cost', 'company_case_assets']);

const pct = (num, den) => (den > 0 ? +(num / den * 100).toFixed(1) : 0);

function attachMetrics(DomainService) {
  Object.assign(DomainService.prototype, {
    /** 管理驾驶舱只读汇总 */
    getManagementDashboard(orgId, actor, { asOf } = {}) {
      this.assertPermission(actor, 'dashboard:read');
      const refTime = asOf ? new Date(asOf).getTime() : Date.now();
      const S = (c) => this.store.list(c, orgId);

      const projects = S('projects');
      const files = S('files');
      const parseTasks = S('parse_tasks');
      const elements = S('elements');
      const sections = S('sections');
      const quotes = S('quotes');
      const tasks = S('tasks');
      const risks = S('risks');
      const knowledge = S('knowledge');
      const opportunities = S('opportunities');
      const paramResponses = S('param_responses');
      const checkReports = S('check_reports');
      const exportPackages = S('export_packages');
      const approvals = S('approvals');

      // 项目阶段分布
      const stageDistribution = {};
      for (const p of projects) stageDistribution[p.status] = (stageDistribution[p.status] || 0) + 1;

      // 逾期任务
      const overdueTasks = tasks.filter((t) => t.status !== 'completed' && t.due_at && new Date(t.due_at).getTime() < refTime);
      const highRisks = risks.filter((r) => r.level === 'high' || r.level === 'blocking');
      const parseSucceeded = parseTasks.filter((t) => t.status === 'succeeded').length;
      const elementConfirmed = elements.filter((e) => e.status === 'confirmed').length;
      const citedSections = sections.filter((s) => (s.citations || []).length > 0).length;
      const blockedChecks = checkReports.filter((r) => r.status === 'blocked' || r.counts?.blocking > 0).length;
      const disputedResponses = paramResponses.filter((r) => r.status === 'disputed' || r.has_blocking).length;
      const parseFailed = parseTasks.filter((t) => t.status === 'failed').length;
      const exportsDone = exportPackages.filter((e) => e.status === 'exported' || e.status === 'archived').length;

      const kpis = {
        project_count: projects.length,
        stage_distribution: stageDistribution,
        overdue_tasks: overdueTasks.length,
        task_total: tasks.length,
        risk_count: risks.length,
        high_risk_count: highRisks.length,
        parse_success_rate: pct(parseSucceeded, parseTasks.length),
        parse_total: parseTasks.length,
        element_confirm_rate: pct(elementConfirmed, elements.length),
        element_total: elements.length,
        citation_rate: pct(citedSections, sections.length),
        section_total: sections.length,
        quote_version_count: quotes.length,
        quote_project_count: new Set(quotes.map((q) => q.project_id)).size,
        export_success_rate: pct(exportsDone, exportPackages.length),
        export_total: exportPackages.length,
        retro_issue_count: parseFailed + highRisks.length + blockedChecks + disputedResponses + overdueTasks.length,
        retro_breakdown: {
          parse_failed: parseFailed, high_risk: highRisks.length, blocked_check: blockedChecks,
          disputed_response: disputedResponses, overdue_task: overdueTasks.length,
        },
        knowledge_active: knowledge.filter((k) => k.status !== 'expired').length,
        opportunity_s_count: opportunities.filter((o) => o.grade === 'S').length,
        approval_completed: approvals.filter((a) => a.status === 'approved').length,
      };

      // 报表 1：项目进度表（按项目聚合全链路完成度）
      const projectProgress = projects.map((p) => {
        const pe = elements.filter((e) => e.project_id === p.id);
        const pq = quotes.filter((q) => q.project_id === p.id);
        const ps = sections.filter((s) => s.project_id === p.id);
        const pf = files.filter((f) => f.project_id === p.id);
        const pc = checkReports.filter((r) => r.project_id === p.id);
        const px = exportPackages.filter((e) => e.project_id === p.id);
        const pa = approvals.filter((a) => a.project_id === p.id)
          .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))[0];
        const confirmedElements = pe.filter((e) => e.status === 'confirmed').length;
        const approvedSteps = pa ? (pa.steps || []).filter((s) => s.status === 'approved').length : 0;
        const dims = [
          pe.length ? confirmedElements / pe.length : 0,
          pf.length ? 1 : 0,
          pq.length ? (pq.some((q) => q.status === 'frozen') ? 1 : 0.5) : 0,
          ps.length ? ps.filter((s) => s.status === 'confirmed').length / ps.length : 0,
          approvedSteps / 5,
          pc.length ? (pc.some((r) => r.status === 'reviewed') ? 1 : 0.5) : 0,
          px.length ? (px.some((e) => e.status === 'exported' || e.status === 'archived') ? 1 : 0.5) : 0,
        ];
        return {
          id: p.id, name: p.name, code: p.code || '', status: p.status, version: p.version,
          files: pf.length, elements: pe.length, confirmed_elements: confirmedElements,
          quotes: pq.length, sections: ps.length, checks: pc.length, exports: px.length,
          approval_steps: approvedSteps,
          readiness_percent: pct(dims.reduce((a, b) => a + b, 0), dims.length),
        };
      }).sort((a, b) => b.readiness_percent - a.readiness_percent);

      // 报表 2：风险排行（等级权重 + 项目聚合）
      const weight = { blocking: 3, high: 3, medium: 2, low: 1, info: 0.5 };
      const riskRanking = risks.slice().sort((a, b) =>
        (weight[b.level] || 1) - (weight[a.level] || 1) || String(b.created_at).localeCompare(String(a.created_at)))
        .map((r, idx) => ({
          rank: idx + 1, id: r.id, project_id: r.project_id, level: r.level,
          title: r.title || r.description || r.id, status: r.status,
          source: r.source || null,
        }));

      // 报表 3：证据过期表（7 张公司资料表，已过期或 60 天内将过期）
      const soon = refTime + 60 * 86400000;
      const evidenceExpiry = [];
      for (const t of COMPANY_TABLES) {
        for (const rec of this.store.list(t, orgId)) {
          if (!rec.valid_until) continue;
          const ts = new Date(rec.valid_until).getTime();
          const state = ts < refTime ? 'expired' : ts <= soon ? 'expiring_soon' : null;
          if (!state) continue;
          evidenceExpiry.push({
            evidence_id: rec.id, table: t,
            name: rec.name || rec.project_name || rec.item_name || rec.material_name || rec.title || rec.company_name || rec.id,
            source_file: rec.source_file || null, valid_until: rec.valid_until,
            state, status: rec.status,
            days_left: Math.ceil((ts - refTime) / 86400000),
          });
        }
      }
      evidenceExpiry.sort((a, b) => a.days_left - b.days_left);

      // 报表 4：报价变动分析（按项目聚合版本与含税总价波幅）
      const byProject = new Map();
      for (const q of quotes) {
        if (!byProject.has(q.project_id)) byProject.set(q.project_id, []);
        byProject.get(q.project_id).push(q);
      }
      const quoteTrend = Array.from(byProject.entries()).map(([pid, list]) => {
        const ordered = list.slice().sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
        const totals = ordered.map((q) => Number(q.total) || 0);
        const first = totals[0] || 0, last = totals[totals.length - 1] || 0;
        return {
          project_id: pid, versions: ordered.length,
          first_total: first, last_total: last,
          min_total: Math.min(...totals), max_total: Math.max(...totals),
          change_rate: first ? +(((last - first) / first) * 100).toFixed(1) : 0,
          frozen_total: (ordered.find((q) => q.status === 'frozen') || {}).total || null,
          formula_versions: Array.from(new Set(ordered.map((q) => q.formula_version))),
        };
      }).sort((a, b) => b.versions - a.versions);

      // 审计活跃度（按动作 Top 8）
      const actCount = {};
      for (const l of this.store.state.audit_logs.filter((x) => x.org_id === orgId)) {
        actCount[l.action] = (actCount[l.action] || 0) + 1;
      }
      const auditActivity = Object.entries(actCount).sort((a, b) => b[1] - a[1]).slice(0, 8)
        .map(([action, count]) => ({ action, count }));

      return {
        generated_at: now(),
        org_id: orgId,
        kpis,
        reports: { project_progress: projectProgress, risk_ranking: riskRanking,
          evidence_expiry: evidenceExpiry, quote_trend: quoteTrend, audit_activity: auditActivity },
        note: '只读统计视图，口径对齐 6.13；所有指标由真实业务实体实时汇总',
      };
    },
  });
}

module.exports = { attachMetrics };
