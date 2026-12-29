'use strict';

/**
 * 商务报价测算器与人工定稿（对齐《Phase1_功能规格说明书》第 5 节）。
 * S 半自动：按材料成本 × (1 + 目标毛利率) 或年度框架下浮率生成建议单价、
 * 合理区间与下浮率建议，自动附加安装/配送/打样费用，并执行单价限价、
 * 总价预算、算术一致性与漏项校验；H 人工确认：授权人定稿最终报价后
 * 进入 5 级审批流第 2 步（商务报价审核），全程留痕。
 *
 * 合规红线：建议价仅为测算结果，不得自动替代人工定稿；事实性成本与
 * 历史单价必须来自近三年公司资料库并保留来源定位。
 */
const { createEntity } = require('./entity');
const { now, fail, ERROR_CODES } = require('../../shared/src');
const { isExpired } = require('./company');

const PRICING_MODES = Object.freeze(['unit_margin', 'framework_discount']);
const FEE_TYPES = Object.freeze(['installation', 'delivery', 'sampling']);
const FORMULA_VERSION = 'pricing_v2';

function round2(n) {
  return +(Number(n) || 0).toFixed(2);
}

/** 从公司资料库匹配有效成本 / 历史成交单价，并保留来源定位 */
function lookupBasis(domain, orgId, item) {
  const name = String(item.name || item.item_name || '').trim();
  if (!name) return { costRecord: null, priceRecords: [] };
  const hit = (rec) => {
    const key = rec.material_name || rec.item_name || '';
    return key && (key === name || name.includes(key) || key.includes(name));
  };
  const costs = domain.store.list('company_material_cost', orgId)
    .filter((r) => !isExpired(r.valid_until) && hit(r));
  const history = domain.store.list('company_price_history', orgId)
    .filter((r) => !isExpired(r.valid_until) && hit(r))
    .sort((a, b) => String(b.year || '').localeCompare(String(a.year || '')));
  return { costRecord: costs[0] || null, priceRecords: history };
}

function sourceRef(rec, table) {
  return {
    id: rec.id,
    table,
    label: rec.material_name || rec.item_name || rec.name || rec.id,
    source_file: rec.source_file || null,
    source_page: rec.source_page || null,
    version: rec.version,
  };
}

/**
 * 纯函数：测算单条物料行的建议单价、合理区间、下浮率建议与校验标记。
 */
function estimateLine(item, ctx) {
  const { targetMargin, frameworkDiscount, globalUnitLimit, basis } = ctx;
  const name = item.name || item.item_name || '';
  const qty = Number(item.qty) || 0;
  const unitCost = Number(item.unit_cost) || 0;
  const unit = item.unit || '';
  const specCraft = item.spec_craft || item.spec || '';
  const unitLimit = item.unit_limit !== undefined && item.unit_limit !== null
    ? Number(item.unit_limit) : globalUnitLimit;

  const basisSources = [];
  const basisIds = [];
  if (basis.costRecord) {
    basisSources.push(sourceRef(basis.costRecord, 'company_material_cost'));
    basisIds.push(basis.costRecord.id);
  }
  for (const h of basis.priceRecords.slice(0, 3)) {
    basisSources.push(sourceRef(h, 'company_price_history'));
    basisIds.push(h.id);
  }

  const baseCost = unitCost || (basis.costRecord ? Number(basis.costRecord.unit_cost) || 0 : 0);
  const histPrices = basis.priceRecords.map((h) => Number(h.unit_price)).filter((p) => p > 0);
  const histAvg = histPrices.length
    ? round2(histPrices.reduce((s, p) => s + p, 0) / histPrices.length) : null;
  const histMin = histPrices.length ? Math.min(...histPrices) : null;
  const histMax = histPrices.length ? Math.max(...histPrices) : null;

  // 建议单价：材料成本 × (1 + 目标毛利率)；年度框架按基准单价 × 折扣率
  const marginPrice = round2(baseCost * (1 + targetMargin));
  const basePrice = item.base_unit_price !== undefined
    ? Number(item.base_unit_price)
    : (histAvg || marginPrice);
  let suggested = item.suggested_unit_price !== undefined
    ? Number(item.suggested_unit_price)
    : (ctx.mode === 'framework_discount'
      ? round2(basePrice * frameworkDiscount)
      : marginPrice);
  suggested = round2(suggested);

  // 合理区间：有历史成交价则取历史区间并按 ±15% 扩展，否则取建议价 ±15%
  const lowBase = histMin !== null ? Math.min(histMin, suggested) : suggested;
  const highBase = histMax !== null ? Math.max(histMax, suggested) : suggested;
  const priceRange = [round2(lowBase * 0.85), round2(highBase * 1.15)];
  const discountSuggestion = basePrice > 0 ? round2((basePrice - suggested) / basePrice) : 0;

  const quoted = item.quoted_unit_price !== undefined && item.quoted_unit_price !== null
    ? round2(item.quoted_unit_price) : suggested;
  const subtotal = round2(qty * quoted);
  const costTotal = round2(qty * baseCost);
  const overUnitLimit = unitLimit !== null && !Number.isNaN(unitLimit) && quoted > unitLimit;
  const warnings = [];
  const missing = [];
  if (!name) missing.push('物料名称');
  if (!specCraft) missing.push('规格工艺');
  if (!unit) missing.push('单位');
  if (!(qty > 0)) missing.push('数量');
  if (!(baseCost > 0)) missing.push('单位成本');
  if (missing.length) {
    warnings.push({ level: 'blocking', code: 'MISSING_FIELDS', item: name || '(未命名)',
      message: `漏项检查：缺少 ${missing.join('、')}` });
  }
  if (overUnitLimit) {
    warnings.push({ level: 'blocking', code: 'OVER_UNIT_LIMIT', item: name,
      message: `报价单价 ¥${quoted} 超过单价限价 ¥${unitLimit}` });
  }
  if (quoted < priceRange[0] || quoted > priceRange[1]) {
    warnings.push({ level: 'warning', code: 'PRICE_OUT_OF_RANGE', item: name,
      message: `报价单价 ¥${quoted} 超出建议区间 ¥${priceRange[0]}~¥${priceRange[1]}` });
  }
  if (baseCost > 0 && quoted < baseCost) {
    warnings.push({ level: 'warning', code: 'BELOW_COST', item: name,
      message: '报价单价低于单位成本，毛利为负' });
  }

  return {
    item_name: name, spec_craft: specCraft, qty, unit,
    unit_cost: baseCost, base_unit_price: round2(basePrice),
    suggested_unit_price: suggested, quoted_unit_price: quoted,
    price_range: priceRange, discount_suggestion: discountSuggestion,
    subtotal, cost: costTotal,
    unit_limit: unitLimit === null || Number.isNaN(unitLimit) ? null : unitLimit,
    over_unit_limit: overUnitLimit, over_budget: false,
    basis_source_ids: basisIds, basis_sources: basisSources,
    warnings,
  };
}

/** 自动附加安装、配送、打样等费用项（规则配置化，不写死在页面） */
function buildExtraFees(lines, extraFees) {
  const materialSubtotal = round2(lines.reduce((s, l) => s + l.subtotal, 0));
  return (extraFees || []).filter((f) => FEE_TYPES.includes(f.type)).map((f) => {
    const amount = f.amount !== undefined ? Number(f.amount) || 0
      : round2(materialSubtotal * (Number(f.rate) || 0));
    return {
      type: f.type, label: f.label || f.type,
      rule: f.amount !== undefined ? `固定金额 ¥${amount}` : `按材料小计 × ${f.rate}`,
      amount,
    };
  });
}

function attachPricing(DomainService) {
  Object.assign(DomainService.prototype, {
    pricingConfig(actor) {
      this.assertPermission(actor, 'quote:read');
      return { modes: PRICING_MODES, fee_types: FEE_TYPES, formula_version: FORMULA_VERSION };
    },

    /**
     * S 半自动测算：生成建议单价、区间、下浮率、附加费与合规校验结论。
     * 生成结果处于 calculating 状态，必须经人工定稿后才进入审批。
     */
    estimateQuote({ orgId, projectId, project_id, opportunityId, opportunity_id, items = [],
      mode = 'unit_margin', target_margin, framework_discount, extra_fees = [],
      unit_limit = null, budget_limit = null, tax_rate = 0.13, actor, requestId }) {
      this.assertPermission(actor, 'quote:create');
      const pid = projectId || project_id;
      const project = this.store.get('projects', pid, orgId);
      if (!Array.isArray(items) || items.length === 0) {
        throw fail(ERROR_CODES.INVALID_ARGUMENT, '报价清单不得为空');
      }
      // 预算上限解析优先级：显式入参 → 项目 budget_limit → 关联商机 budget → 项目 budget
      let resolvedBudget = budget_limit !== null && budget_limit !== undefined ? Number(budget_limit) : null;
      let budgetSource = resolvedBudget !== null ? 'explicit' : null;
      if (resolvedBudget === null) {
        const oppId = opportunityId || opportunity_id || project.opportunity_id;
        const opp = oppId && this.store.state.opportunities ? this.store.state.opportunities[oppId] : null;
        const candidates = [
          ['project_budget_limit', project.budget_limit],
          ['opportunity_budget', opp && opp.budget],
          ['project_budget', project.budget],
        ];
        for (const [src, val] of candidates) {
          if (val !== null && val !== undefined && Number(val) > 0) {
            resolvedBudget = Number(val);
            budgetSource = src;
            break;
          }
        }
      }
      const budgetLimit = resolvedBudget;
      if (!PRICING_MODES.includes(mode)) {
        throw fail(ERROR_CODES.INVALID_ARGUMENT, `未知测算模式：${mode}`);
      }
      const targetMargin = target_margin !== undefined ? Number(target_margin) : 0.3;
      const frameworkDiscount = framework_discount !== undefined ? Number(framework_discount) : 0.95;
      const rate = Number(tax_rate);
      const ctx = { mode, targetMargin, frameworkDiscount,
        globalUnitLimit: unit_limit !== null && unit_limit !== undefined ? Number(unit_limit) : null };

      const lines = items.map((it) => {
        const basis = lookupBasis(this, orgId, it);
        return estimateLine(it, { ...ctx, basis });
      });
      const fees = buildExtraFees(lines, extra_fees);
      const materialSubtotal = round2(lines.reduce((s, l) => s + l.subtotal, 0));
      const feeSubtotal = round2(fees.reduce((s, f) => s + f.amount, 0));
      const subtotal = round2(materialSubtotal + feeSubtotal);
      const tax = round2(subtotal * rate);
      const total = round2(subtotal + tax);

      const warnings = lines.flatMap((l) => l.warnings);
      // 算术一致性校验（规则输出与独立重算比对）
      const arithmeticOk = Math.abs(round2(lines.reduce((s, l) => s + l.qty * l.quoted_unit_price, 0)) - materialSubtotal) < 0.01
        && Math.abs(round2(subtotal * rate) - tax) < 0.01
        && Math.abs(round2(subtotal + tax) - total) < 0.01;
      if (!arithmeticOk) {
        warnings.push({ level: 'blocking', code: 'ARITHMETIC_MISMATCH', item: '(整单)',
          message: '算术一致性校验失败' });
      }
      const overBudget = budgetLimit !== null && total > budgetLimit;
      if (overBudget) {
        warnings.push({ level: 'blocking', code: 'OVER_BUDGET', item: '(整单)',
          message: `含税总价 ¥${total} 超过预算 ¥${budgetLimit}` });
      }
      lines.forEach((l) => { l.over_budget = overBudget; });
      const hasBlocking = warnings.some((w) => w.level === 'blocking');

      const e = createEntity({
        prefix: 'quote', orgId, status: 'calculating', createdBy: actor.id,
        data: {
          project_id: pid,
          opportunity_id: opportunityId || opportunity_id || project.opportunity_id || null,
          mode, target_margin: targetMargin, framework_discount: frameworkDiscount,
          formula_version: FORMULA_VERSION, tax_rate: rate, discount: frameworkDiscount,
          lines, extra_fee_items: fees,
          material_subtotal: materialSubtotal, fee_subtotal: feeSubtotal,
          subtotal, tax, total,
          unit_limit: ctx.globalUnitLimit, budget_limit: budgetLimit,
          budget_source: budgetSource,
          checks: { arithmetic_ok: arithmeticOk, missing_items: warnings.some((w) => w.code === 'MISSING_FIELDS'),
            over_unit_limit: lines.some((l) => l.over_unit_limit), over_budget: overBudget },
          warnings,
          flags: { has_blocking: hasBlocking, over_budget: overBudget,
            over_unit_limit: lines.some((l) => l.over_unit_limit),
            missing_items: warnings.some((w) => w.code === 'MISSING_FIELDS'), arithmetic_ok: arithmeticOk },
          source: 'rule_engine',
          review_status: 'calculating', reviewer: null, reviewed_at: null,
          confirmed_by: null, frozen_at: null,
        },
      });
      this.store.insert('quotes', e);
      this.store.audit({ orgId, actor: actor.id, action: 'quote_estimate', targetType: 'quotes',
        targetId: e.id, after: { formula_version: FORMULA_VERSION, total, has_blocking: hasBlocking }, requestId });
      return e;
    },

    /**
     * H 人工定稿：授权人确认最终报价单价，重算金额并进入审批流第 2 步。
     * 存在阻断级校验项时必须先修正清单或限额，禁止带阻断问题定稿。
     */
    finalizeQuote(orgId, id, { lines: overrideLines, note } = {}, actor, requestId) {
      this.assertPermission(actor, 'quote:confirm');
      const cur = this.store.get('quotes', id, orgId);
      if (cur.status !== 'calculating') {
        throw fail(ERROR_CODES.INVALID_STATE, '仅测算中的报价单可人工定稿', { status: cur.status });
      }
      if (cur.flags && cur.flags.has_blocking) {
        throw fail(ERROR_CODES.INVALID_STATE, '存在阻断级报价校验项，禁止定稿', {
          warnings: (cur.warnings || []).filter((w) => w.level === 'blocking'),
        });
      }
      const overrides = Array.isArray(overrideLines) ? overrideLines : [];
      const overrideMap = new Map(overrides
        .filter((l) => l && (l.id || l.item_name))
        .map((l) => [l.id || l.item_name, l]));
      // 单条报价行时允许仅传 quoted_unit_price（前端人工定稿输入框）
      const plainPrice = overrides.length === 1 && cur.lines.length === 1
        && overrides[0] && overrides[0].quoted_unit_price !== undefined
        && !overrides[0].id && !overrides[0].item_name
        ? round2(overrides[0].quoted_unit_price) : null;
      const lines = cur.lines.map((l) => {
        const ov = overrideMap.get(l.id) || overrideMap.get(l.item_name)
          || (plainPrice !== null ? { quoted_unit_price: plainPrice } : null);
        if (!ov || ov.quoted_unit_price === undefined) return l;
        const quoted = round2(ov.quoted_unit_price);
        return { ...l, quoted_unit_price: quoted,
          subtotal: round2(l.qty * quoted),
          over_unit_limit: l.unit_limit !== null && quoted > l.unit_limit };
      });
      if (lines.some((l) => l.over_unit_limit)) {
        throw fail(ERROR_CODES.INVALID_STATE, '人工定稿价超过单价限价，禁止定稿');
      }
      const materialSubtotal = round2(lines.reduce((s, l) => s + l.subtotal, 0));
      const feeSubtotal = round2((cur.extra_fee_items || []).reduce((s, f) => s + f.amount, 0));
      const subtotal = round2(materialSubtotal + feeSubtotal);
      const tax = round2(subtotal * cur.tax_rate);
      const total = round2(subtotal + tax);
      if (cur.budget_limit !== null && total > cur.budget_limit) {
        throw fail(ERROR_CODES.INVALID_STATE, '人工定稿后超过预算，禁止定稿', { total, budget_limit: cur.budget_limit });
      }
      const next = this.store.update('quotes', id, orgId, {
        status: 'pending_review', review_status: 'pending_review',
        lines, material_subtotal: materialSubtotal, fee_subtotal: feeSubtotal,
        subtotal, tax, total,
        reviewer: actor.id, reviewed_at: now(), finalize_note: note || null,
      }, { actor: actor.id, transitionKind: 'quote', requestId });
      this.store.audit({ orgId, actor: actor.id, action: 'quote_finalize', targetType: 'quotes',
        targetId: id, before: { status: cur.status, total: cur.total },
        after: { status: next.status, total: next.total, reviewer: actor.id }, requestId });
      return next;
    },
  });
}

module.exports = { attachPricing, PRICING_MODES, FEE_TYPES, FORMULA_VERSION, estimateLine, buildExtraFees };
