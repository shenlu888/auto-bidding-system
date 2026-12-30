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

/**
 * 预算自动校验提示（测算 / 定稿 / 前端共用同一口径）。
 * level: blocking 超预算（禁止定稿） / warning 接近预算 / ok 在预算内 / none 未关联预算
 */
const BUDGET_NEAR_RATIO = 0.9;
const BUDGET_SOURCE_LABEL = Object.freeze({
  explicit: '显式填写', project_budget_limit: '项目预算上限',
  opportunity_budget: '关联商机预算', project_budget: '项目预算',
});

function buildBudgetCheck(budgetLimit, budgetSource, total) {
  const amt = round2(total);
  if (budgetLimit === null || budgetLimit === undefined || !(Number(budgetLimit) > 0)) {
    return { budget_limit: null, budget_source: budgetSource || null, total: amt,
      difference: null, usage_ratio: null, level: 'none',
      message: '未关联预算上限：建议填写总预算或关联商机预算后再测算',
      suggestions: ['在测算面板填写「总预算」，或让项目关联商机以自动带入预算'] };
  }
  const limit = round2(budgetLimit);
  const difference = round2(limit - amt);
  // 分级判断使用原始比例，避免 89.999% 因展示四舍五入被误判为 90%。
  const usageRatio = amt / limit;
  const pct = (usageRatio * 100).toFixed(1);
  const common = { budget_limit: limit, budget_source: budgetSource || null,
    budget_source_label: BUDGET_SOURCE_LABEL[budgetSource] || null,
    total: amt, difference, usage_ratio: usageRatio };
  if (amt > limit) {
    return { ...common, level: 'blocking',
      message: `含税总价 ¥${amt} 超过预算 ¥${limit}（超出 ¥${round2(-difference)}），已触发阻断级校验，禁止定稿`,
      suggestions: ['降低数量或定稿单价', '核对附加费率与税率', '确认预算来源是否正确'] };
  }
  if (usageRatio >= BUDGET_NEAR_RATIO) {
    return { ...common, level: 'warning',
      message: `含税总价 ¥${amt} 已占预算 ¥${limit} 的 ${pct}%，余量仅 ¥${difference}`,
      suggestions: ['关注后续变更，预算余量较小', '确认附加费与税率是否完整'] };
  }
  return { ...common, level: 'ok',
    message: `含税总价 ¥${amt} 在预算 ¥${limit} 内，余量 ¥${difference}（已用 ${pct}%）`,
    suggestions: [] };
}

/** 预算解析链：显式入参 → 项目 budget_limit → 关联商机 budget → 项目 budget */
function resolveProjectBudget(domain, project, explicit) {
  if (explicit !== null && explicit !== undefined) {
    return { budget_limit: Number(explicit), budget_source: 'explicit' };
  }
  const oppId = project.opportunity_id;
  const opp = oppId && domain.store.state.opportunities ? domain.store.state.opportunities[oppId] : null;
  const candidates = [
    ['project_budget_limit', project.budget_limit],
    ['opportunity_budget', opp && opp.budget],
    ['project_budget', project.budget],
  ];
  for (const [src, val] of candidates) {
    if (val !== null && val !== undefined && Number(val) > 0) {
      return { budget_limit: Number(val), budget_source: src };
    }
  }
  return { budget_limit: null, budget_source: null };
}

const QTY_RE = /(\d+(?:\.\d+)?)\s*(平方米|㎡|平米|米|张|个|件|套|台|批|项|吨|公斤|kg|箱)/i;
const normalizeName = (s) => String(s || '').replace(/\s+/g, '').toLowerCase();

/**
 * 内部：从参数响应与公司资料库（物料清单）合并生成报价行候选。
 * 参数响应优先覆盖同名物料的数量/单位，成本来自 7 张公司资料表中的有效成本记录。
 */
function collectLineCandidates(domain, orgId, { projectId, source = 'both' } = {}) {
  if (!['both', 'param_responses', 'material_cost'].includes(source)) {
    throw fail(ERROR_CODES.INVALID_ARGUMENT, `未知报价行来源：${source}`);
  }
  const map = new Map();
  const notes = [];
  let costCount = 0;
  let respCount = 0;
  if (source !== 'param_responses') {
    for (const r of domain.store.list('company_material_cost', orgId).filter((x) => !isExpired(x.valid_until))) {
      const name = r.material_name || r.item_name;
      if (!name) continue;
      costCount++;
      map.set(normalizeName(name), {
        name, spec_craft: r.spec || r.spec_craft || '', qty: Number(r.qty) || 1,
        unit: r.unit || '', unit_cost: Number(r.unit_cost) || 0,
        source: 'company_material_cost', source_id: r.id,
        source_label: `物料清单 ${name}`,
        source_file: r.source_file || null, source_page: r.source_page || null,
      });
    }
  }
  if (source !== 'material_cost') {
    const responses = domain.store.list('param_responses', orgId)
      .filter((r) => !projectId || r.project_id === projectId)
      .filter((r) => r.status !== 'disputed');
    for (const r of responses) {
      const name = r.product || r.param_name;
      if (!name) continue;
      respCount++;
      const key = normalizeName(name);
      const qm = String(r.requirement || '').match(QTY_RE);
      const qty = qm ? Number(qm[1]) : 1;
      const unit = r.requirement_unit || r.response_unit || '';
      const basis = lookupBasis(domain, orgId, { name });
      const unitCost = basis.costRecord ? Number(basis.costRecord.unit_cost) || 0 : 0;
      const prev = map.get(key);
      map.set(key, {
        name,
        spec_craft: (prev && prev.spec_craft) ||
          `${r.param_name || ''}${r.requirement ? '：' + r.requirement : ''}`.trim(),
        qty, unit: unit || (prev && prev.unit) || '',
        unit_cost: unitCost || (prev && prev.unit_cost) || 0,
        source: prev ? 'param_response+material_cost' : 'param_responses',
        source_id: r.id, source_label: `参数响应 ${r.param_code || r.param_name || ''}`,
        param_code: r.param_code || null,
        source_file: prev ? prev.source_file : null,
        source_page: prev ? prev.source_page : null,
      });
      if (!unitCost && !(prev && prev.unit_cost)) notes.push(`${name} 未匹配到有效单位成本，需人工补录`);
    }
  }
  const items = [...map.values()];
  return { project_id: projectId || null, source, items,
    counts: { material_cost: costCount, param_responses: respCount, merged: map.size, total: items.length },
    notes, generated_at: now() };
}

function attachPricing(DomainService) {
  Object.assign(DomainService.prototype, {
    pricingConfig(actor) {
      this.assertPermission(actor, 'quote:read');
      return { modes: PRICING_MODES, fee_types: FEE_TYPES, formula_version: FORMULA_VERSION,
        import_sources: ['both', 'param_responses', 'material_cost'],
        budget_sources: BUDGET_SOURCE_LABEL, budget_near_ratio: BUDGET_NEAR_RATIO };
    },

    /** 报价行候选（只读预览）：从参数响应与物料清单带出，不生成报价单 */
    getQuoteLineCandidates(orgId, opts = {}, actor) {
      this.assertPermission(actor, 'quote:read');
      const pid = opts.projectId || opts.project_id;
      if (pid) this.store.get('projects', pid, orgId);
      return collectLineCandidates(this, orgId, { projectId: pid, source: opts.source || 'both' });
    },

    /** 项目预算预检：测算前即可给出预算来源与提示 */
    getProjectBudget(orgId, projectId, actor) {
      this.assertPermission(actor, 'quote:read');
      const project = this.store.get('projects', projectId, orgId);
      const r = resolveProjectBudget(this, project, null);
      return { project_id: projectId, budget_limit: r.budget_limit, budget_source: r.budget_source,
        budget_source_label: BUDGET_SOURCE_LABEL[r.budget_source] || null,
        level: r.budget_limit !== null ? 'ok' : 'none',
        message: r.budget_limit !== null
          ? `预算上限 ¥${round2(r.budget_limit)}（来源：${BUDGET_SOURCE_LABEL[r.budget_source] || r.budget_source}），测算后自动校验含税总价`
          : '未关联预算上限：可在「总预算」填写，或让项目关联商机以自动带入' };
    },

    /** 冻结版本禁止覆盖，只能复制生成新版本：修订号递增、保留血缘与审计留痕 */
    cloneQuote(orgId, id, { note, revision_note } = {}, actor, requestId) {
      this.assertPermission(actor, 'quote:create');
      const cur = this.store.get('quotes', id, orgId);
      const cloneable = ['frozen', 'confirmed', 'calculating', 'pending_review', 'review_rejected'];
      if (!cloneable.includes(cur.status)) {
        throw fail(ERROR_CODES.INVALID_STATE, '当前状态不支持复制新版本', { status: cur.status });
      }
      const revision = (cur.revision || 1) + 1;
      const { id: _id, version, status, created_at, created_by, org_id, updated_at, updated_by,
        frozen_at, confirmed_by, confirmed_at, reviewer, reviewed_at, finalize_note, ...base } = cur;
      const e = createEntity({
        prefix: 'quote', orgId, status: 'calculating', createdBy: actor.id,
        data: {
          ...base,
          revision, parent_quote_id: cur.id, revision_note: note || revision_note || null,
          review_status: 'calculating', reviewer: null, reviewed_at: null,
          confirmed_by: null, confirmed_at: null, frozen_at: null, finalize_note: null,
          budget_check: buildBudgetCheck(cur.budget_limit, cur.budget_source, cur.total),
        },
      });
      this.store.insert('quotes', e);
      this.store.audit({ orgId, actor: actor.id, action: 'quote_clone', targetType: 'quotes',
        targetId: e.id,
        before: { parent_quote_id: cur.id, revision: cur.revision || 1, status: cur.status, total: cur.total },
        after: { revision, status: e.status, total: e.total }, requestId });
      return e;
    },

    /**
     * S 半自动测算：生成建议单价、区间、下浮率、附加费与合规校验结论。
     * 生成结果处于 calculating 状态，必须经人工定稿后才进入审批。
     */
    estimateQuote({ orgId, projectId, project_id, opportunityId, opportunity_id, items = [],
      import_source, importSource, mode = 'unit_margin', target_margin, framework_discount, extra_fees = [],
      unit_limit = null, budget_limit = null, tax_rate = 0.13, actor, requestId }) {
      this.assertPermission(actor, 'quote:create');
      const pid = projectId || project_id;
      const project = this.store.get('projects', pid, orgId);
      // 显式指定 import_source 时，从参数响应 / 物料清单自动带出报价行
      const source = import_source || importSource;
      let resolvedItems = items;
      let importMeta = null;
      if ((!Array.isArray(resolvedItems) || resolvedItems.length === 0) && source) {
        const cand = collectLineCandidates(this, orgId, { projectId: pid, source });
        resolvedItems = cand.items;
        importMeta = { source: cand.source, imported_count: cand.counts.total,
          counts: cand.counts, notes: cand.notes };
      }
      if (!Array.isArray(resolvedItems) || resolvedItems.length === 0) {
        throw fail(ERROR_CODES.INVALID_ARGUMENT,
          source ? '指定来源未解析出可用报价行，请检查参数响应/物料清单或手动填写清单' : '报价清单不得为空');
      }
      // 预算上限解析优先级：显式入参 → 项目 budget_limit → 关联商机 budget → 项目 budget
      const { budget_limit: budgetLimit, budget_source: budgetSource } =
        resolveProjectBudget(this, project, budget_limit);
      if (!PRICING_MODES.includes(mode)) {
        throw fail(ERROR_CODES.INVALID_ARGUMENT, `未知测算模式：${mode}`);
      }
      const targetMargin = target_margin !== undefined ? Number(target_margin) : 0.3;
      const frameworkDiscount = framework_discount !== undefined ? Number(framework_discount) : 0.95;
      const rate = Number(tax_rate);
      const ctx = { mode, targetMargin, frameworkDiscount,
        globalUnitLimit: unit_limit !== null && unit_limit !== undefined ? Number(unit_limit) : null };

      const lines = resolvedItems.map((it) => {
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
      const budgetCheck = buildBudgetCheck(budgetLimit, budgetSource, total);
      if (budgetCheck.level === 'warning') {
        warnings.push({ level: 'warning', code: 'BUDGET_NEAR_LIMIT', item: '(整单)',
          message: budgetCheck.message });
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
          budget_source: budgetSource, budget_check: budgetCheck,
          import_meta: importMeta,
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
      const budgetCheck = buildBudgetCheck(cur.budget_limit, cur.budget_source, total);
      const next = this.store.update('quotes', id, orgId, {
        status: 'pending_review', review_status: 'pending_review', budget_check: budgetCheck,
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

module.exports = { attachPricing, PRICING_MODES, FEE_TYPES, FORMULA_VERSION,
  BUDGET_NEAR_RATIO, BUDGET_SOURCE_LABEL, estimateLine, buildExtraFees,
  buildBudgetCheck, resolveProjectBudget, collectLineCandidates };
