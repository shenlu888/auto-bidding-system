'use strict';

/**
 * 商机雷达与可投性评估（对齐 V2.0 6.5 与《广告行业定制方案》）。
 * 合规红线：仅采集公开招标信息； scoring 只输出建议，不替代人工决策。
 */
const { createEntity } = require('./entity');
const { now, fail, ERROR_CODES } = require('../../shared/src');

// 广告物料 5 大品类关键词矩阵
const KEYWORD_MATRIX = Object.freeze({
  material: ['广告物料', '年度物料采购', '物料采购', '宣传物料'],
  banner: ['条幅', '横幅', '喷绘', '写真'],
  card: ['名片', '证件卡', '工牌'],
  sign: ['标牌', '标志', '标识牌', '导视', '门头'],
  print: ['数码印刷', '单页', '折页', '宣传册', '海报', '说明书'],
});

// 非制作类噪声排除词（广告投放/媒体/代理/租赁/推广等）
const EXCLUDE_KEYWORDS = Object.freeze([
  '广告投放', '媒体广告', '广告代理', '广告位租赁', '网络推广',
  '信息流', '户外媒体', '广告资源采购', '品牌推广服务',
]);

// 长三角平台 3 梯队：合肥优质采第一梯队全链路主攻
const PLATFORM_TIERS = Object.freeze({
  '合肥优质采': 1,
  '安徽合肥公共资源交易中心': 1,
  '安徽省公共资源交易中心': 2,
  '江苏公共资源交易中心': 2,
  '浙江公共资源交易中心': 2,
  '上海公共资源交易中心': 2,
  '中国政府采购网': 3,
  '中国招标投标公共服务平台': 3,
});

const PROCUREMENT_WEIGHTS = Object.freeze({
  '商务谈判': 30, '竞争性谈判': 28, '竞争性磋商': 26,
  '询价': 22, '公开招标': 18, '单一来源': 10,
});

const EVAL_METHOD_WEIGHTS = Object.freeze({
  '综合评分': 30, '性价比': 24, '最低评标价': 14,
});

/** 关键词命中与噪声判定（返回是否广告制作类、命中品类、命中词） */
function matchKeywords(title) {
  const text = String(title || '');
  const hitExclude = EXCLUDE_KEYWORDS.filter((k) => text.includes(k));
  const categories = [];
  const keywords = [];
  for (const [cat, words] of Object.entries(KEYWORD_MATRIX)) {
    const hit = words.filter((w) => text.includes(w));
    if (hit.length) {
      categories.push(cat);
      keywords.push(...hit);
    }
  }
  return {
    isAdProduction: hitExclude.length === 0 && keywords.length > 0,
    excluded: hitExclude,
    categories,
    keywords,
  };
}

/**
 * 两层筛选评分卡：采购/评标方式维度 + 评标办法维度 + 平台梯队/区域/预算加成。
 * 输出 0-100 分与 S/A/B/C 商机池等级（仅建议，不替代决策）。
 */
function scoreOpportunity(opp) {
  const kw = matchKeywords(opp.title);
  const proc = PROCUREMENT_WEIGHTS[opp.procurement_method] ?? 12;
  const evalScore = EVAL_METHOD_WEIGHTS[opp.eval_method] ?? 10;
  const tier = PLATFORM_TIERS[opp.platform] ?? 3;
  const tierScore = tier === 1 ? 20 : tier === 2 ? 12 : 6;
  const regionScore = /合肥|安徽/.test(opp.region || '') ? 10 : /江苏|浙江|上海/.test(opp.region || '') ? 8 : 4;
  const budget = Number(opp.budget) || 0;
  const budgetScore = budget >= 1000000 ? 10 : budget >= 300000 ? 7 : budget >= 50000 ? 4 : 2;
  const raw = (kw.isAdProduction ? 0 : -40) + proc + evalScore + tierScore + regionScore + budgetScore;
  const score = Math.max(0, Math.min(100, Math.round(raw)));
  const grade = score >= 80 ? 'S' : score >= 65 ? 'A' : score >= 50 ? 'B' : 'C';
  return {
    score,
    grade,
    tier,
    keyword_match: kw,
    breakdown: {
      keyword_gate: kw.isAdProduction ? 0 : -40,
      procurement_method: proc,
      eval_method: evalScore,
      platform_tier: tierScore,
      region: regionScore,
      budget: budgetScore,
    },
    note: kw.isAdProduction ? '符合广告制作类关键词' : '命中排除词或未命中广告制作关键词',
  };
}

/**
 * CA 办理五道门禁（全通过才建议办理；已有合肥优质采 CA 直接通过）：
 * 1 资格满足 2 采购方式适配 3 预估中标概率≥阈值 4 项目毛利覆盖准入成本 5 办证周期来得及
 */
function evaluateCaGate(opp, { hasHefeiYouzhicai = true } = {}) {
  if (hasHefeiYouzhicai && opp.platform === '合肥优质采') {
    return {
      should_apply: false,
      reason: '已持有合肥优质采 CA，无需另行办理',
      gates: { qualification: true, method: true, win_probability: true, margin: true, lead_time: true },
      existing_ca: true,
    };
  }
  const winProb = Number(opp.win_probability) || 0;
  const winThreshold = Number(opp.win_threshold ?? 0.4);
  const grossMargin = Number(opp.gross_margin) || 0;
  const caCost = Number(opp.ca_cost) || 0;
  const grossProfit = (Number(opp.budget) || 0) * grossMargin;
  const gates = {
    qualification: opp.qualification_ok === true || opp.qualification_ok === 'true',
    method: ['竞争性谈判', '竞争性磋商', '商务谈判', '综合评分'].includes(opp.procurement_method) || opp.eval_method === '综合评分',
    win_probability: winProb >= winThreshold,
    margin: grossProfit >= caCost && grossProfit > 0,
    lead_time: Number(opp.days_to_deadline) >= Number(opp.ca_lead_days ?? 7),
  };
  const passed = Object.values(gates).every(Boolean);
  return {
    should_apply: passed,
    reason: passed ? '五道门禁全部通过，建议办理 CA' : '未通过门禁：' + Object.entries(gates).filter(([, v]) => !v).map(([k]) => k).join('、'),
    gates,
    existing_ca: false,
  };
}

function attachRadar(DomainService) {
  Object.assign(DomainService.prototype, {
    /** 关键词矩阵与平台梯队配置（供前端展示） */
    radarConfig(actor) {
      this.assertPermission(actor, 'opportunity:read');
      return { keyword_matrix: KEYWORD_MATRIX, exclude_keywords: EXCLUDE_KEYWORDS, platform_tiers: PLATFORM_TIERS };
    },

    /** 采集入库一条公开招标商机，自动做关键词过滤与两层评分 */
    collectOpportunity({ orgId, title, platform, region, procurement_method, eval_method,
      budget, deadline, source_url, actor, requestId, ...extra }) {
      this.assertPermission(actor, 'opportunity:create');
      const kw = matchKeywords(title);
      const scored = scoreOpportunity({ title, platform, region, procurement_method, eval_method, budget });
      const e = createEntity({
        prefix: 'opp', orgId, status: 'collected', createdBy: actor.id,
        data: {
          title, platform, region: region || '', procurement_method: procurement_method || '',
          eval_method: eval_method || '', budget: Number(budget) || 0, deadline: deadline || null,
          source_url: source_url || null, source: 'public_crawl',
          keyword_match: kw, is_ad_production: kw.isAdProduction,
          score: scored.score, grade: scored.grade, tier: scored.tier,
          score_breakdown: scored.breakdown, score_note: scored.note,
          ...extra,
        },
      });
      this.store.insert('opportunities', e);
      this.store.audit({ orgId, actor: actor.id, action: 'opportunity_collect', targetType: 'opportunities',
        targetId: e.id, after: { title, score: e.score, grade: e.grade, is_ad_production: e.is_ad_production }, requestId });
      return e;
    },

    /** 重新评分并纳入商机池（人工调整权重前的规则版本留痕） */
    scoreOpportunityById(orgId, id, actor, requestId) {
      this.assertPermission(actor, 'opportunity:score');
      const cur = this.store.get('opportunities', id, orgId);
      const scored = scoreOpportunity(cur);
      return this.store.update('opportunities', id, orgId,
        { status: 'scored', score: scored.score, grade: scored.grade, tier: scored.tier,
          score_breakdown: scored.breakdown, score_note: scored.note, rule_version: 'score_v1', scored_by: actor.id },
        { actor: actor.id, transitionKind: 'opportunity', requestId });
    },

    listOpportunities(orgId, actor, { grade, onlyAd } = {}) {
      this.assertPermission(actor, 'opportunity:read');
      let rows = this.store.list('opportunities', orgId);
      if (grade) rows = rows.filter((o) => o.grade === grade);
      if (onlyAd === true || onlyAd === 'true') rows = rows.filter((o) => o.is_ad_production);
      return rows.sort((a, b) => b.score - a.score);
    },

    /** CA 办理门禁评估并留痕（仅出建议，不自动办理） */
    evaluateCa({ orgId, opportunityId, params = {}, actor, requestId }) {
      this.assertPermission(actor, 'ca:evaluate');
      const opp = this.store.get('opportunities', opportunityId, orgId);
      const result = evaluateCaGate({ ...opp, ...params });
      const e = createEntity({
        prefix: 'ca', orgId, status: 'evaluating', createdBy: actor.id,
        data: { opportunity_id: opportunityId, should_apply: result.should_apply,
          reason: result.reason, gates: result.gates, existing_ca: result.existing_ca,
          rule_version: 'ca_gate_v1' },
      });
      this.store.insert('ca_decisions', e);
      const decided = this.store.update('ca_decisions', e.id, orgId,
        { status: result.should_apply ? 'approved' : 'rejected' },
        { actor: actor.id, transitionKind: 'ca_decision', requestId });
      this.store.audit({ orgId, actor: actor.id, action: 'ca_gate_evaluate', targetType: 'ca_decisions',
        targetId: e.id, after: { should_apply: decided.should_apply, reason: decided.reason }, requestId });
      return decided;
    },

    listCaDecisions(orgId, actor) {
      this.assertPermission(actor, 'ca:read');
      return this.store.list('ca_decisions', orgId);
    },
  });
}

module.exports = {
  attachRadar, KEYWORD_MATRIX, EXCLUDE_KEYWORDS, PLATFORM_TIERS,
  matchKeywords, scoreOpportunity, evaluateCaGate,
};
