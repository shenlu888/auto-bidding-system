'use strict';

/**
 * 投标决策依据卡片（对齐《Phase1_功能规格说明书》6.2 节）。
 * 汇总优先级、采购/评标方式、预算与毛利、CA 准入、近三年匹配业绩、
 * 中标概率与风险提示，输出三档系统建议；决策权始终归授权人，
 * 人工决议从审批流第 3 步（投标决策 Go/No-Go）读取，全程留痕。
 */
const { scoreOpportunity, evaluateCaGate, matchKeywords } = require('./radar');
const { isExpired } = require('./company');

function estimateMarginFromQuotes(quotes) {
  if (!quotes || !quotes.length) return null;
  const last = [...quotes].sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))[0];
  const lines = last.lines || [];
  if (!lines.length) return null;
  const revenue = lines.reduce((s, l) => s + (Number(l.qty) || 0) * (Number(l.quoted_unit_price || l.unit_price) || 0), 0);
  const cost = lines.reduce((s, l) => s + (Number(l.qty) || 0) * (Number(l.unit_cost) || 0), 0);
  if (revenue <= 0) return null;
  return {
    estimated_revenue: +revenue.toFixed(2),
    estimated_cost: +cost.toFixed(2),
    estimated_gross_profit: +(revenue - cost).toFixed(2),
    estimated_gross_margin: +((revenue - cost) / revenue).toFixed(4),
    quote_id: last.id,
    quote_total: last.total,
    basis: 'quote_lines',
  };
}

function attachDecision(DomainService) {
  Object.assign(DomainService.prototype, {
    /**
     * 生成项目投标决策依据卡片。
     * @param {string} orgId
     * @param {object} opts { projectId|project_id, opportunityId|opportunity_id }
     */
    getDecisionCard(orgId, { projectId, project_id, opportunityId, opportunity_id } = {}, actor) {
      this.assertPermission(actor, 'decision:read');
      const pid = projectId || project_id;
      let opp = null;
      if (opportunityId || opportunity_id) {
        opp = this.store.get('opportunities', opportunityId || opportunity_id, orgId);
      } else if (pid) {
        const project = this.store.get('projects', pid, orgId);
        const opps = this.store.list('opportunities', orgId);
        // 优先按项目保存的 opportunity_id 精确关联（改名不丢），标题包含仅作历史数据兜底
        opp = (project.opportunity_id && opps.find((o) => o.id === project.opportunity_id))
          || opps.find((o) => o.project_id === pid || o.opportunity_id === pid)
          || opps.find((o) => project && o.title && (project.name.includes(o.title) || o.title.includes(project.name)))
          || null;
      }
      const kw = opp ? matchKeywords(opp.title) : matchKeywords(pid || '');
      const scored = opp ? scoreOpportunity(opp) : null;

      // 近三年匹配业绩数：年份 2024-2026，按关键词或品类命中
      const perf = this.store.list('company_performance', orgId)
        .filter((r) => !isExpired(r.valid_until) && (!r.years_covered || ['2024', '2025', '2026'].includes(r.years_covered)));
      const hitWords = (kw.keywords || []).concat(['广告', '物料', '标牌', '印刷', '横幅', '条幅', '名片', '导视']);
      const matchedPerf = perf.filter((r) => {
        const text = `${r.project_name || ''} ${r.category || ''} ${r.summary || ''}`;
        return hitWords.some((w) => w && text.includes(w));
      });

      // CA 准入状态
      const ca = opp
        ? this.store.list('ca_decisions', orgId).filter((c) => c.opportunity_id === opp.id)
          .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))[0] || null
        : null;
      const caGate = opp ? evaluateCaGate({ ...opp }) : null;
      const caStatus = ca
        ? (ca.should_apply ? '建议办理 CA' : ca.reason)
        : (caGate ? (caGate.existing_ca ? '已有 CA，无需另办' : (caGate.should_apply ? '需办理 CA（门禁通过）' : 'CA 门禁未通过')) : '未评估');

      // 预算与毛利预估
      const quotes = this.store.list('quotes', orgId).filter((q) => !pid || q.project_id === pid);
      const margin = estimateMarginFromQuotes(quotes);
      const budget = opp ? Number(opp.budget) || 0 : 0;
      const profitEstimate = margin
        ? { ...margin, budget, budget_usage: budget > 0 ? +(margin.quote_total / budget).toFixed(4) : null }
        : { budget, estimated_gross_profit: null, estimated_gross_margin: null, basis: 'no_quote' };

      // 风险提示：废标/风险要素、过期证据、超预算、CA 未通过
      const risks = [];
      if (pid) {
        for (const e of this.store.list('elements', orgId).filter((x) => x.project_id === pid)) {
          if (['disqualification', 'risk'].includes(e.kind) || /废标|否决|不得/.test(e.title || '')) {
            risks.push(`${e.kind === 'disqualification' ? '废标红线' : '风险项'}：${e.title}${e.status !== 'confirmed' ? '（待人工复核）' : ''}`);
          }
        }
      }
      const expiredCount = ['company_qualification', 'company_performance', 'company_price_history']
        .reduce((s, t) => s + this.store.list(t, orgId).filter((r) => isExpired(r.valid_until)).length, 0);
      if (expiredCount) risks.push(`公司资料库存在 ${expiredCount} 条过期证据，禁止引用`);
      if (profitEstimate.budget_usage !== null && profitEstimate.budget_usage > 1) {
        risks.push(`报价总额占预算 ${(profitEstimate.budget_usage * 100).toFixed(1)}%，已超预算`);
      }
      if (caGate && !caGate.existing_ca && !caGate.should_apply) risks.push(`CA 门禁未通过：${caGate.reason}`);
      if (!kw.isAdProduction) risks.push('未命中广告制作类关键词或命中排除词');

      const blockingRisks = risks.filter((r) => r.includes('废标红线') || r.includes('超预算') || r.includes('过期证据'));
      const score = scored ? scored.score : 0;
      const grade = scored ? scored.grade : 'C';
      const recommendation = (blockingRisks.length > 0 || grade === 'C' || (caGate && !caGate.existing_ca && !caGate.should_apply))
        ? '建议放弃'
        : (grade === 'S' && matchedPerf.length > 0 ? '建议参与' : '谨慎参与');

      // 人工决议：审批流第 3 步
      let decisionStep = null;
      if (pid) {
        const apr = this.store.list('approvals', orgId).find((a) => a.project_id === pid);
        if (apr && apr.steps) decisionStep = apr.steps.find((s) => s.step === 3) || null;
      }

      return {
        project_id: pid || null,
        opportunity_id: opp ? opp.id : null,
        title: (opp && opp.title) || (pid && this.store.state.projects[pid]?.name) || null,
        priority_grade: grade, priority_score: score,
        procurement_method: (opp && opp.procurement_method) || '',
        eval_method: (opp && opp.eval_method) || '',
        budget_and_margin: profitEstimate,
        ca_status: caStatus,
        matched_performance_count: matchedPerf.length,
        matched_performance_ids: matchedPerf.map((r) => r.id),
        win_probability_estimate: opp && opp.win_probability !== undefined ? Number(opp.win_probability) : null,
        risk_warnings: risks,
        system_recommendation: recommendation,
        recommendation_note: '系统建议仅供参考，不替代授权人投标决策',
        human_decision: decisionStep ? {
          status: decisionStep.status,
          accepted: decisionStep.status === 'approved',
          rejected: decisionStep.status === 'rejected',
          reason: decisionStep.comment,
          decided_by: decisionStep.decided_by,
          decided_at: decisionStep.decided_at,
        } : null,
      };
    },
  });
}

module.exports = { attachDecision, estimateMarginFromQuotes };
