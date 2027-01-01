'use strict';

/**
 * Phase 5 · 每日自动采集与参与可行性甄选
 *
 * 能力链：采集规则（区域 / 同类型品类 / 平台 / 每日时间）→ 按日调度采集 → 公开信息去重入库
 *        → 自动评分 → 条件甄选参与可行性 → 每日简报定时展示 → 人工决议留痕。
 *
 * 合规红线：仅采集公开招标信息；采集器可插拔，不绕过反爬、不伪造公告、不代登录；
 * 甄选与评分只输出建议，参与决策一律由人工确认。
 */
const fs = require('node:fs');
const path = require('node:path');
const { createEntity } = require('./entity');
const { now, sha256, fail, ERROR_CODES } = require('../../shared/src');
const { KEYWORD_MATRIX, PLATFORM_TIERS, matchKeywords, scoreOpportunity } = require('./radar');
const { fetchRuleNotices } = require('./crawler');
const { SITE_ADAPTERS, selectSiteAdapter } = require('./site-adapters');

const CATEGORY_LABELS = Object.freeze({
  material: '广告物料', banner: '条幅/喷绘/写真', card: '名片/工牌',
  sign: '标牌/标识/导视', print: '数码印刷/宣传册',
});

const DEFAULT_CONDITIONS = Object.freeze({
  min_score: 65,
  min_budget: 0,
  max_budget: 0, // 0 = 不限
  max_tier: 2,
  min_days_to_deadline: 3,
});

const DEFAULT_SCHEDULE_TIME = '08:30';

/** 采集批次日期（YYYY-MM-DD，按本地时间 UTC+8 口径由调用方传入或取当天） */
function harvestDate(d = new Date()) {
  const t = new Date(d.getTime() + 8 * 3600 * 1000);
  return t.toISOString().slice(0, 10);
}

/** 公告指纹：平台 + 公告编号 + 来源链接 + 标题，用于跨批次去重 */
function noticeFingerprint(notice) {
  return sha256([
    String(notice.platform || ''), String(notice.notice_no || ''),
    String(notice.source_url || ''), String(notice.title || ''),
  ].join('|'));
}

/** 区域 / 同类品类 / 平台范围 + 广告制作类噪声过滤 */
function matchScope(notice, rule) {
  const kw = matchKeywords(notice.title);
  const regions = rule.regions || [];
  const platforms = rule.platforms || [];
  const categories = rule.categories || [];
  const region_ok = regions.length === 0 || regions.some((r) => String(notice.region || '').includes(r));
  const platform_ok = platforms.length === 0 || platforms.includes(notice.platform);
  const category_ok = categories.length === 0 || kw.categories.some((c) => categories.includes(c));
  const ad_production_ok = kw.isAdProduction;
  return {
    region_ok, platform_ok, category_ok, ad_production_ok,
    categories: kw.categories, keywords: kw.keywords, excluded: kw.excluded,
    in_scope: region_ok && platform_ok && category_ok && ad_production_ok,
    reasons: [
      ...(region_ok ? [] : ['区域不在范围内']),
      ...(platform_ok ? [] : ['平台不在范围内']),
      ...(category_ok ? [] : ['非目标同类型品类']),
      ...(ad_production_ok ? [] : ['命中排除词或未命中广告制作关键词']),
    ],
  };
}

function daysTo(dateStr, asOf) {
  if (!dateStr) return null;
  const t = new Date(dateStr).getTime();
  if (!Number.isFinite(t)) return null;
  return Math.ceil((t - new Date(asOf || now()).getTime()) / 86400000);
}

/**
 * 参与可行性条件甄选（纯函数，便于回放与测试）。
 * 硬条件（区域 / 同类型 / 广告制作类）任一不通过 → 不建议参与；
 * 软条件任一不通过 → 需人工复核；全部通过 → 建议参与。
 */
function evaluateFeasibility(opp, rule, ctx = {}) {
  const c = { ...DEFAULT_CONDITIONS, ...(rule.conditions || {}) };
  const scope = matchScope(opp, rule);
  const tier = PLATFORM_TIERS[opp.platform] ?? 3;
  const budget = Number(opp.budget) || 0;
  const dleft = daysTo(opp.deadline, ctx.asOf);
  const caReady = (ctx.caPlatforms || []).includes(opp.platform);

  const conditions = [
    { key: 'region_in_scope', label: '区域在采集范围内', level: 'hard', passed: scope.region_ok,
      actual: opp.region || '', expected: (rule.regions || []).join('、') || '不限' },
    { key: 'same_category', label: '属于同类型品类', level: 'hard', passed: scope.category_ok,
      actual: scope.categories.map((x) => CATEGORY_LABELS[x] || x).join('、') || '无', expected: (rule.categories || []).map((x) => CATEGORY_LABELS[x] || x).join('、') || '不限' },
    { key: 'ad_production', label: '广告制作类（排除投放/媒体噪声）', level: 'hard', passed: scope.ad_production_ok,
      actual: scope.excluded.length ? '命中排除词：' + scope.excluded.join('、') : '广告制作类', expected: '非广告投放/媒体代理' },
    { key: 'platform_tier', label: '平台梯队达标', level: 'soft', passed: tier <= c.max_tier,
      actual: `第 ${tier} 梯队`, expected: `≤ 第 ${c.max_tier} 梯队` },
    { key: 'score_min', label: '评分卡达到阈值', level: 'soft', passed: (Number(opp.score) || 0) >= c.min_score,
      actual: `${opp.score ?? 0} 分 / ${opp.grade || '—'} 级`, expected: `≥ ${c.min_score} 分` },
    { key: 'budget_range', label: '预算在区间内', level: 'soft',
      passed: budget >= c.min_budget && (!c.max_budget || budget <= c.max_budget),
      actual: `¥${budget}`, expected: c.max_budget ? `¥${c.min_budget} ~ ¥${c.max_budget}` : `≥ ¥${c.min_budget}` },
    { key: 'deadline_window', label: '距截止日时间充足', level: 'soft',
      passed: dleft !== null && dleft >= c.min_days_to_deadline,
      actual: dleft === null ? '截止日期未知' : `剩 ${dleft} 天`, expected: `≥ ${c.min_days_to_deadline} 天` },
    { key: 'ca_ready', label: '该平台 CA / 准入条件就绪', level: 'soft', passed: caReady,
      actual: caReady ? '已有 CA 台账' : '未查到 CA 台账', expected: '已有有效 CA' },
  ];
  const hardFail = conditions.filter((x) => x.level === 'hard' && !x.passed);
  const softFail = conditions.filter((x) => x.level === 'soft' && !x.passed);
  const verdict = hardFail.length ? 'not_recommended' : softFail.length ? 'review' : 'recommended';
  return {
    verdict,
    verdict_label: { recommended: '建议参与', review: '需人工复核', not_recommended: '不建议参与' }[verdict],
    conditions,
    hard_fail: hardFail.map((x) => x.key),
    soft_fail: softFail.map((x) => x.key),
    reasons: conditions.filter((x) => !x.passed).map((x) => `${x.label}：${x.actual}（要求 ${x.expected}）`),
    conditions_snapshot: c,
    rule_version: 'feasibility_v1',
    note: '系统仅输出甄选建议，是否参与由人工确认',
  };
}

/** 本地演示公开信息源（由 seed 生成），按日轮换，保证每天有新公告且可重放 */
function readLocalSource(dataDir, date) {
  const file = path.join(dataDir, 'crawl_sources.json');
  if (!fs.existsSync(file)) return [];
  let src;
  try { src = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return []; }
  const notices = Array.isArray(src.notices) ? src.notices : [];
  const baseline = src.baseline_date || date;
  const diff = Math.max(0, Math.round((new Date(date + 'T00:00:00Z').getTime()
    - new Date(baseline + 'T00:00:00Z').getTime()) / 86400000));
  const cycle = Math.max(1, Number(src.cycle_days) || 7);
  return notices.filter((n) => Number(n.day_offset) === diff % cycle)
    .map((n) => ({
      ...n,
      deadline: n.deadline || (n.deadline_offset_days != null
        ? new Date(new Date(date + 'T00:00:00Z').getTime() + Number(n.deadline_offset_days) * 86400000)
          .toISOString().slice(0, 10) : null),
      source: 'public_demo_source', publish_date: date,
    }));
}

/** 公开公告中超出商机基础字段的结构化扩展（来自站点适配器）：有则带出，无则忽略 */
function pickNoticeExtras(n) {
  const keys = ['project_name', 'project_category', 'tenderer', 'agency', 'contact', 'supervisor',
    'qualification_method', 'joint_bid_allowed', 'question_deadline', 'opening_time', 'opening_place',
    'attachments', 'addenda', 'timeline', 'notice_type', 'site_adapter', 'parse_confidence'];
  const out = {};
  for (const k of keys) {
    if (n[k] !== undefined && n[k] !== null && n[k] !== '' && !(Array.isArray(n[k]) && n[k].length === 0)) out[k] = n[k];
  }
  return out;
}

function attachHarvest(DomainService) {
  Object.assign(DomainService.prototype, {
    /** 采集与甄选配置（关键词矩阵 / 品类 / 区域 / 平台梯队 / 默认条件 / 调度时间） */
    harvestConfig(actor) {
      this.assertPermission(actor, 'harvest:read');
      return {
        keyword_matrix: KEYWORD_MATRIX, category_labels: CATEGORY_LABELS,
        platform_tiers: PLATFORM_TIERS, default_conditions: DEFAULT_CONDITIONS,
        default_schedule_time: process.env.HARVEST_TIME || DEFAULT_SCHEDULE_TIME,
        scheduler_enabled: process.env.HARVEST_SCHEDULER !== '0',
      };
    },

    /** 新建/更新采集规则；规则含区域范围、同类型品类、平台、每日执行时间与甄选条件 */
    upsertCrawlRule({ orgId, id, name, regions, categories, platforms, schedule_time,
      conditions, source_url, site_adapter, max_items, enabled, actor, requestId }) {
      this.assertPermission(actor, 'harvest:write');
      if (!name || !name.trim()) throw fail(ERROR_CODES.INVALID_ARGUMENT, '规则名称必填');
      const payload = {
        name: name.trim(),
        regions: Array.isArray(regions) ? regions : [],
        categories: Array.isArray(categories) ? categories : [],
        platforms: Array.isArray(platforms) ? platforms : [],
        schedule_time: /^\d{2}:\d{2}$/.test(schedule_time || '') ? schedule_time : DEFAULT_SCHEDULE_TIME,
        conditions: { ...DEFAULT_CONDITIONS, ...(conditions || {}) },
        source_url: source_url || null,
        site_adapter: site_adapter || null,
        max_items: Number.isFinite(Number(max_items)) && Number(max_items) > 0 ? Math.min(50, Number(max_items)) : null,
      };
      if (id) {
        const cur = this.store.get('crawl_rules', id, orgId);
        return this.store.update('crawl_rules', id, orgId, payload,
          { actor: actor.id, requestId });
      }
      const e = createEntity({ prefix: 'crl', orgId, status: 'active', createdBy: actor.id,
        data: { ...payload, enabled: enabled !== false } });
      this.store.insert('crawl_rules', e);
      this.store.audit({ orgId, actor: actor.id, action: 'crawl_rule_create', targetType: 'crawl_rules',
        targetId: e.id, after: { name: e.name, regions: e.regions, categories: e.categories }, requestId });
      return e;
    },

    listCrawlRules(orgId, actor) {
      this.assertPermission(actor, 'harvest:read');
      return this.store.list('crawl_rules', orgId);
    },

    toggleCrawlRule(orgId, id, enabled, actor, requestId) {
      this.assertPermission(actor, 'harvest:write');
      const cur = this.store.get('crawl_rules', id, orgId);
      const status = enabled ? 'active' : 'paused';
      if (cur.status === status) return cur;
      const next = this.store.update('crawl_rules', id, orgId,
        { status, enabled: !!enabled }, { actor: actor.id, transitionKind: 'crawl_rule', requestId });
      this.store.audit({ orgId, actor: actor.id, action: 'crawl_rule_toggle', targetType: 'crawl_rules',
        targetId: id, after: { enabled: !!enabled }, requestId });
      return next;
    },

    /** 注入自定义公开采集器（同步或异步均可）：fn(rule, date) -> notices[] */
    setCrawlFetcher(fn) {
      if (fn && typeof fn !== 'function') throw fail(ERROR_CODES.INVALID_ARGUMENT, '采集器必须为函数');
      this._crawlFetcher = fn;
      return { injected: !!fn };
    },

    async _fetchPublicNotices(rule, date) {
      // 1) 外部注入的采集器（测试 / 专用站点适配）优先
      if (this._crawlFetcher) return await this._crawlFetcher(rule, date);
      // 2) 规则配置了公开源：走零依赖公开 JSON/HTML 适配器（不绕反爬、不代登录）
      if (rule.source_url) {
        const opts = {};
        if (process.env.CRAWL_TIMEOUT_MS) opts.timeoutMs = Number(process.env.CRAWL_TIMEOUT_MS);
        if (process.env.CRAWL_RETRIES !== undefined && process.env.CRAWL_RETRIES !== '') {
          opts.retries = Number(process.env.CRAWL_RETRIES);
        }
        const maxItems = Number(rule.max_items || process.env.CRAWL_MAX_ITEMS || 0);
        if (Number.isFinite(maxItems) && maxItems > 0) opts.maxItems = maxItems;
        return await fetchRuleNotices(rule, opts);
      }
      // 3) 未配置公开源：保持既有本地演示源行为（可重放）
      return readLocalSource(this.store.dataDir, date);
    },

    /** 站点适配器能力清单（合规通道说明，供工作台/运维查看） */
    listSourceAdapters(actor) {
      this.assertPermission(actor, 'harvest:read');
      return SITE_ADAPTERS.map((a) => ({
        id: a.id, name: a.name, hosts: a.hosts || [], supports_list: !!a.supports_list,
        list_note: a.list_note || null, list_urls: a.list_urls || null,
      }));
    },

    /**
     * 人工页面快照离线解析（合规替代通道）：只解析用户上传的 HTML，不发起任何网络请求。
     * 适用于列表页被站点拒绝（403）时由人工在浏览器另存页面后取样核对。
     */
    parseSourceSnapshot(orgId, { html, url, site_adapter } = {}, actor) {
      this.assertPermission(actor, 'harvest:read');
      const body = String(html || '');
      if (!body.trim()) throw fail(ERROR_CODES.INVALID_ARGUMENT, '快照 HTML 内容为空');
      const adapter = site_adapter
        ? SITE_ADAPTERS.find((a) => a.id === site_adapter)
        : selectSiteAdapter(url);
      if (!adapter) {
        throw fail(ERROR_CODES.INVALID_ARGUMENT,
          '未匹配到站点适配器，请指定 site_adapter 或提供受支持的公开源 URL',
          { supported: SITE_ADAPTERS.map((a) => a.id) });
      }
      let items = [];
      let mode = 'list';
      if (typeof adapter.list === 'function') {
        try { items = adapter.list(body, { url: url || '' }) || []; } catch (_) { items = []; }
      }
      if (!items.length) {
        mode = 'detail';
        try { items = adapter.parse(body, { url: url || '' }) || []; } catch (_) { items = []; }
      }
      return {
        adapter: adapter.id, adapter_name: adapter.name, mode,
        count: items.length, offline: true, network_requests: 0,
        items: items.slice(0, 50),
      };
    },

    /** 采集告警写入（同日期+规则+告警码去重：只保留一条 open 记录并累加 occurrences） */
    _recordHarvestAlert(orgId, { date, rule, crawlRunId, code, message, sourceUrl, httpStatus, actor, requestId }) {
      const open = this.store.list('harvest_alerts', orgId)
        .find((x) => x.date === date && x.rule_id === rule.id && x.code === code && x.status === 'open');
      if (open) {
        return this.store.update('harvest_alerts', open.id, orgId, {
          message, crawl_run_id: crawlRunId,
          http_status: httpStatus || open.http_status || null,
          occurrences: (Number(open.occurrences) || 1) + 1,
          last_seen_at: now(),
        }, { actor: actor.id, requestId });
      }
      const alert = createEntity({ prefix: 'hal', orgId, status: 'open', createdBy: actor.id,
        data: { date, rule_id: rule.id, rule_name: rule.name, crawl_run_id: crawlRunId,
          code, message, source_url: sourceUrl || null,
          source_kind: sourceUrl ? 'public_url' : 'demo_source',
          http_status: httpStatus || null, occurrences: 1,
          first_seen_at: now(), last_seen_at: now(),
          site_adapter: rule.site_adapter || null } });
      this.store.insert('harvest_alerts', alert);
      return alert;
    },

    /** 单条商机按规则做条件甄选并留痕（可重复执行：更新同一商机的甄选结论） */
    runFeasibilityCheck(orgId, { opportunityId, ruleId }, actor, requestId) {
      this.assertPermission(actor, 'harvest:evaluate');
      const opp = this.store.get('opportunities', opportunityId, orgId);
      const rules = this.store.list('crawl_rules', orgId);
      const rule = ruleId ? this.store.get('crawl_rules', ruleId, orgId)
        : rules.find((r) => r.status === 'active' && r.enabled !== false) || rules[0];
      if (!rule) throw fail(ERROR_CODES.NOT_FOUND, '暂无采集规则，无法甄选');
      const caPlatforms = this.store.list('ca_ledger', orgId).map((r) => r.platform);
      const result = evaluateFeasibility(opp, rule, { caPlatforms, asOf: now() });
      const existing = this.store.list('feasibility_checks', orgId)
        .find((f) => f.opportunity_id === opportunityId && f.rule_id === rule.id);
      const data = {
        opportunity_id: opportunityId, rule_id: rule.id, title: opp.title,
        verdict: result.verdict, verdict_label: result.verdict_label,
        conditions: result.conditions, hard_fail: result.hard_fail, soft_fail: result.soft_fail,
        reasons: result.reasons, conditions_snapshot: result.conditions_snapshot,
        rule_version: result.rule_version, note: result.note,
        evaluated_at: now(), evaluated_by: actor.id,
      };
      let e;
      if (existing && existing.status === 'pending') {
        e = this.store.update('feasibility_checks', existing.id, orgId, data,
          { actor: actor.id, requestId });
      } else {
        e = createEntity({ prefix: 'fea', orgId, status: 'pending', createdBy: actor.id, data });
        this.store.insert('feasibility_checks', e);
      }
      this.store.audit({ orgId, actor: actor.id, action: 'feasibility_evaluate', targetType: 'feasibility_checks',
        targetId: e.id, after: { opportunity_id: opportunityId, verdict: e.verdict }, requestId });
      return e;
    },

    /** 商机一键立项：继承标题/预算/截止/平台/区域/采购方式，双向写入 opportunity_id / project_id */
    convertOpportunity(orgId, opportunityId, options = {}, actor, requestId) {
      this.assertPermission(actor, 'opportunity:convert');
      const opp = this.store.get('opportunities', opportunityId, orgId);
      if (opp.project_id) {
        const existing = (this.store.state.projects || {})[opp.project_id];
        if (existing && !existing.deleted && existing.org_id === orgId) return existing;
      }
      const name = String(options.name || opp.title || '').trim();
      if (!name) throw fail(ERROR_CODES.INVALID_ARGUMENT, '商机标题为空，无法立项');
      const budget = Number(opp.budget) || 0;
      const project = this.createProject({
        orgId, name,
        code: options.code || `OPP-${String(opp.notice_no || opportunityId).replace(/[^A-Za-z0-9]/g, '').slice(-12) || '001'}`,
        source: options.source || `商机转化:${opp.platform || '公开采集'}`,
        owner: options.owner || actor.id,
        opportunity_id: opp.id,
        budget, budget_limit: budget > 0 ? budget : null,
        deadline: opp.deadline || null, platform: opp.platform || '', region: opp.region || '',
        procurement_method: opp.procurement_method || '', eval_method: opp.eval_method || '',
        viaOpportunity: true, actor, requestId,
      });
      const active = this.advanceProjectStatus(orgId, project.id, 'active', actor, requestId, ['draft']) || project;
      this.store.update('opportunities', opp.id, orgId,
        { project_id: active.id, status: 'converted', converted_at: now() },
        { actor: actor.id, transitionKind: 'opportunity', requestId });
      this.store.audit({ orgId, actor: actor.id, action: 'opportunity_convert', targetType: 'opportunities',
        targetId: opp.id, after: { project_id: active.id, name: active.name, budget }, requestId });
      return active;
    },

    /** 人工决议：participate=参与并默认一键立项 / drop=放弃；仅记录结论，不自动替代决策 */
    confirmFeasibility(orgId, id, { decision, note, create_project, createProject } = {}, actor, requestId) {
      this.assertPermission(actor, 'harvest:confirm');
      if (!['participate', 'drop'].includes(decision)) {
        throw fail(ERROR_CODES.INVALID_ARGUMENT, '决议必须为 participate 或 drop');
      }
      const cur = this.store.get('feasibility_checks', id, orgId);
      if (cur.status !== 'pending') {
        throw fail(ERROR_CODES.INVALID_STATE, '该甄选结论已决议，不可重复确认', { status: cur.status });
      }
      const to = decision === 'participate' ? 'confirmed' : 'waived';
      let project = null;
      const autoCreate = (create_project !== undefined ? create_project : createProject) !== false;
      if (decision === 'participate' && autoCreate) {
        project = this.convertOpportunity(orgId, cur.opportunity_id, {}, actor, requestId);
      }
      const patch = { status: to, decision, decision_note: note || '', confirmed_by: actor.id, confirmed_at: now() };
      if (project) patch.project_id = project.id;
      const e = this.store.update('feasibility_checks', id, orgId, patch,
        { actor: actor.id, transitionKind: 'feasibility_check', requestId });
      this.store.audit({ orgId, actor: actor.id, action: 'feasibility_confirm', targetType: 'feasibility_checks',
        targetId: id, after: { decision, status: to, project_id: project ? project.id : null }, requestId });
      return e;
    },

    listFeasibilityChecks(orgId, actor, { verdict, status } = {}) {
      this.assertPermission(actor, 'harvest:read');
      let rows = this.store.list('feasibility_checks', orgId);
      if (verdict) rows = rows.filter((f) => f.verdict === verdict);
      if (status) rows = rows.filter((f) => f.status === status);
      return rows.sort((a, b) => String(b.evaluated_at).localeCompare(String(a.evaluated_at)));
    },

    /**
     * 按日自动采集主链路：取启用规则 → 拉取公开信息 → 范围过滤 → 指纹去重 → 自动评分入库
     * → 逐条条件甄选 → 生成当日简报快照 → 批次完成留痕。同一天同一规则默认幂等跳过。
     */
    async runDailyHarvest(orgId, { date, ruleId, fetcher, force = false, actor, requestId } = {}) {
      const a = actor || { id: 'system', role: 'platform_admin', org_id: orgId, requestId };
      this.assertPermission(a, 'harvest:run');
      const day = date || harvestDate();
      let rules = this.store.list('crawl_rules', orgId).filter((r) => r.status === 'active' && r.enabled !== false);
      if (ruleId) rules = rules.filter((r) => r.id === ruleId);
      if (!rules.length) throw fail(ERROR_CODES.NOT_FOUND, '无启用的采集规则');

      const out = [];
      for (const rule of rules) {
        const done = this.store.list('crawl_runs', orgId)
          .find((r) => r.crawl_date === day && r.rule_id === rule.id && r.status === 'completed');
        if (done && !force) {
          out.push({ rule_id: rule.id, crawl_run_id: done.id, skipped: true, reason: '当日该规则已采集完成' });
          continue;
        }
        const run = createEntity({ prefix: 'crw', orgId, status: 'running', createdBy: a.id,
          data: { crawl_date: day, rule_id: rule.id, rule_name: rule.name,
            rule_snapshot: { regions: rule.regions, categories: rule.categories, platforms: rule.platforms,
              conditions: rule.conditions, schedule_time: rule.schedule_time,
              site_adapter: rule.site_adapter || null },
            source_url: rule.source_url || null,
            site_adapter: rule.site_adapter || null,
            source_kind: fetcher || this._crawlFetcher ? 'injected' : (rule.source_url ? 'public_url' : 'demo_source'),
            trigger: a.id === 'system' ? 'scheduler' : 'manual',
            fetched: 0, new_count: 0, duplicate_count: 0, filtered_out: 0, error: null,
            degraded: false, blocked: false, http_status: null, alert_code: null, alert_message: null } });
        this.store.insert('crawl_runs', run);

        let notices = [];
        if (fetcher) this.setCrawlFetcher(fetcher);
        try {
          notices = (await this._fetchPublicNotices(rule, day)) || [];
        } catch (e) {
          // 拒绝访问（401/403/407/429）：按合规红线不绕过、不重试，显式 blocked + 告警，当日可重试
          const blocked = !!(e && e.code === 'SOURCE_BLOCKED');
          const code = blocked ? 'SOURCE_BLOCKED' : 'SOURCE_ERROR';
          const httpStatus = e && e.httpStatus ? e.httpStatus : null;
          const message = blocked
            ? `公开源拒绝访问（HTTP ${httpStatus || '?'}），按合规红线不绕过、不重试：${rule.source_url}；请改用官方公开列表入口、人工链接或上传页面快照`
            : String((e && e.message) || e);
          const alert = this._recordHarvestAlert(orgId, { date: day, rule, crawlRunId: run.id, code, message,
            sourceUrl: rule.source_url || null, httpStatus, actor: a, requestId });
          const patch = blocked
            ? { status: 'blocked', blocked: true, http_status: httpStatus, error: message,
              alert_code: code, alert_message: message, completed_at: now() }
            : { status: 'failed', error: message, alert_code: code, alert_message: message, completed_at: now() };
          const updated = this.store.update('crawl_runs', run.id, orgId, patch,
            { actor: a.id, transitionKind: 'crawl_run', requestId });
          this.store.audit({ orgId, actor: a.id, action: blocked ? 'daily_harvest_blocked' : 'daily_harvest_failed',
            targetType: 'crawl_runs', targetId: run.id,
            after: { crawl_date: day, rule_id: rule.id, code, http_status: httpStatus, alert_id: alert.id }, requestId });
          out.push({ rule_id: rule.id, crawl_run_id: run.id, status: updated.status,
            blocked, failed: !blocked, alert_id: alert.id, alert_code: code, alert_message: message,
            error: message, fetched: 0, new_count: 0, duplicate_count: 0, filtered_out: 0, skipped: false });
          continue;
        }

        // 空采守护（P0-A3）：0 条不是"今天没有新公告"，而是"没采到"——降级并告警，不发布空简报
        if (!notices.length) {
          const code = rule.source_url ? 'EMPTY_OR_PARSE_ZERO' : 'EMPTY_SOURCE';
          const message = rule.source_url
            ? `公开源未解析出任何公告（0 条），疑似页面结构变更或入口不可用：${rule.source_url}`
            : '本地公开源当日返回 0 条公告，请核对数据源配置';
          const alert = this._recordHarvestAlert(orgId, { date: day, rule, crawlRunId: run.id, code, message,
            sourceUrl: rule.source_url || null, actor: a, requestId });
          const degraded = this.store.update('crawl_runs', run.id, orgId,
            { status: 'degraded', degraded: true, alert_code: code, alert_message: message,
              fetched: 0, new_count: 0, duplicate_count: 0, filtered_out: 0, completed_at: now() },
            { actor: a.id, transitionKind: 'crawl_run', requestId });
          this.store.audit({ orgId, actor: a.id, action: 'daily_harvest_degraded', targetType: 'crawl_runs',
            targetId: run.id, after: { crawl_date: day, rule_id: rule.id, code, alert_id: alert.id }, requestId });
          out.push({ rule_id: rule.id, crawl_run_id: run.id, status: 'degraded', degraded: true,
            alert_id: alert.id, alert_code: code, alert_message: message,
            fetched: 0, new_count: 0, duplicate_count: 0, filtered_out: 0, skipped: false });
          continue;
        }

        const known = new Set(this.store.list('opportunities', orgId).map((o) => o.notice_fingerprint).filter(Boolean));
        const stats = { fetched: notices.length, new_count: 0, duplicate_count: 0, filtered_out: 0 };
        const collected = [];
        for (const n of notices) {
          const scope = matchScope(n, rule);
          if (!scope.in_scope) { stats.filtered_out++; continue; }
          const fp = noticeFingerprint(n);
          if (known.has(fp)) { stats.duplicate_count++; continue; }
          known.add(fp);
          const o = this.collectOpportunity({ orgId,
            title: n.title, platform: n.platform, region: n.region || '',
            procurement_method: n.procurement_method || '', eval_method: n.eval_method || '',
            budget: n.budget, deadline: n.deadline || null, source_url: n.source_url || null,
            actor: a, requestId,
            notice_fingerprint: fp, notice_no: n.notice_no || null, publish_date: n.publish_date || day,
            crawl_run_id: run.id, crawl_date: day, crawl_rule_id: rule.id,
            categories: scope.categories, category_labels: scope.categories.map((c) => CATEGORY_LABELS[c] || c),
            source: 'daily_crawl',
            ...pickNoticeExtras(n) });
          this.scoreOpportunityById(orgId, o.id, a, requestId);
          const pooled = this.store.update('opportunities', o.id, orgId, { status: 'pooled' },
            { actor: a.id, transitionKind: 'opportunity', requestId });
          collected.push(pooled);
          stats.new_count++;
          this.runFeasibilityCheck(orgId, { opportunityId: o.id, ruleId: rule.id }, a, requestId);
        }

        const finished = this.store.update('crawl_runs', run.id, orgId,
          { status: 'completed', ...stats, completed_at: now() },
          { actor: a.id, transitionKind: 'crawl_run', requestId });
        const brief = this._publishDailyBrief(orgId, { date: day, rule, crawlRun: finished, actor: a, requestId });
        this.store.audit({ orgId, actor: a.id, action: 'daily_harvest', targetType: 'crawl_runs',
          targetId: run.id, after: { crawl_date: day, ...stats, brief_id: brief.id }, requestId });
        out.push({ rule_id: rule.id, crawl_run_id: run.id, status: 'completed', degraded: false, brief_id: brief.id, ...stats, skipped: false });
      }
      return { date: day, runs: out };
    },

    /** 生成/刷新当日简报（同一天同一规则只保留一份，内容指纹留痕；口径为当日累计入库商机） */
    _publishDailyBrief(orgId, { date, rule, crawlRun, actor, requestId }) {
      const checks = this.store.list('feasibility_checks', orgId)
        .filter((f) => f.rule_id === rule.id);
      const dayOpps = this.store.list('opportunities', orgId)
        .filter((o) => o.crawl_date === date && o.crawl_rule_id === rule.id);
      const dayItems = checks.filter((f) => dayOpps.some((o) => o.id === f.opportunity_id));
      const pick = (v) => dayItems.filter((f) => f.verdict === v).map((f) => ({
        opportunity_id: f.opportunity_id, title: f.title, verdict: f.verdict,
        verdict_label: f.verdict_label, reasons: f.reasons,
      }));
      const payload = {
        date, rule_id: rule.id, rule_name: rule.name,
        regions: rule.regions, categories: rule.categories, platforms: rule.platforms,
        conditions_snapshot: rule.conditions, schedule_time: rule.schedule_time,
        crawl_run_id: crawlRun.id, stats: {
          fetched: crawlRun.fetched, new_count: crawlRun.new_count,
          duplicate_count: crawlRun.duplicate_count, filtered_out: crawlRun.filtered_out,
        },
        recommended: pick('recommended'), review: pick('review'), not_recommended: pick('not_recommended'),
        published_at: now(),
      };
      const brief_sha256 = sha256(JSON.stringify({ ...payload, published_at: null }));
      const existing = this.store.list('daily_briefs', orgId)
        .find((b) => b.date === date && b.rule_id === rule.id);
      const data = { ...payload, brief_sha256, status: 'published' };
      let e;
      if (existing) e = this.store.update('daily_briefs', existing.id, orgId, data,
        { actor: actor.id, requestId });
      else {
        e = createEntity({ prefix: 'brf', orgId, status: 'published', createdBy: actor.id, data });
        this.store.insert('daily_briefs', e);
      }
      return e;
    },

    listCrawlRuns(orgId, actor, { date } = {}) {
      this.assertPermission(actor, 'harvest:read');
      let rows = this.store.list('crawl_runs', orgId);
      if (date) rows = rows.filter((r) => r.crawl_date === date);
      return rows.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
    },

    /** 采集告警列表（空采/降级等；用于工作台提示与后续通知推送） */
    listHarvestAlerts(orgId, actor, { date, status } = {}) {
      this.assertPermission(actor, 'harvest:read');
      let rows = this.store.list('harvest_alerts', orgId);
      if (date) rows = rows.filter((r) => r.date === date);
      if (status) rows = rows.filter((r) => r.status === status);
      return rows.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
    },

    /** 定时展示：最新简报 / 指定日期简报 / 简报列表 */
    getLatestBrief(orgId, actor, { date } = {}) {
      this.assertPermission(actor, 'harvest:read');
      let rows = this.store.list('daily_briefs', orgId);
      if (date) rows = rows.filter((b) => b.date === date);
      return rows.sort((a, b) => String(b.date).localeCompare(String(a.date)))[0] || null;
    },

    listDailyBriefs(orgId, actor) {
      this.assertPermission(actor, 'harvest:read');
      return this.store.list('daily_briefs', orgId)
        .sort((a, b) => String(b.date).localeCompare(String(a.date)));
    },
  });
}

module.exports = {
  attachHarvest, CATEGORY_LABELS, DEFAULT_CONDITIONS, DEFAULT_SCHEDULE_TIME,
  harvestDate, noticeFingerprint, matchScope, evaluateFeasibility, readLocalSource,
};
