'use strict';

/**
 * 6.9 参数响应与偏离表（对齐《开发前准备总文件 V2.0》6.9 节）。
 *
 * 建立招标参数、企业参数、响应值、偏离类型、证明依据和备注；
 * 偏离类型：完全响应 / 正偏离 / 负偏离 / 无偏离 / 待确认；
 * 5 项告警：必填为空、单位不一致、数值低于要求、正负偏离表不一致、正文与表格响应不一致；
 * 支持按产品、章节、评分项、偏离类型反查。
 *
 * 合规：偏离类型系统只给建议，人工确认后生效；证明依据须引用公司资料库，事实不编造。
 */
const { createEntity } = require('./entity');
const { now, sha256, fail, ERROR_CODES } = require('../../shared/src');

const DEVIATION_TYPES = Object.freeze(['完全响应', '正偏离', '负偏离', '无偏离', '待确认']);
const COMPANY_TABLES = Object.freeze(['company_profile', 'company_qualification', 'company_equipment',
  'company_performance', 'company_price_history', 'company_material_cost', 'company_case_assets']);

/** 在公司资料库 7 张表中按 ID 查找证明依据（严格引用，组织隔离） */
function findEvidence(store, orgId, evidenceId) {
  if (!evidenceId) return null;
  for (const t of COMPANY_TABLES) {
    const found = (store.state[t] || {})[evidenceId];
    if (found && found.org_id === orgId && !found.deleted) return found;
  }
  return null;
}

/** 解析形如 "≥300"、"<= 500"、"大于10"、"300±5"、"按国标执行" 的招标要求 */
function parseRequirement(text) {
  const s = String(text == null ? '' : text).trim();
  if (!s) return null;
  // 区间 "300~500" / "300-500"
  const range = s.match(/^(\d+(?:\.\d+)?)\s*[~～-]\s*(\d+(?:\.\d+)?)$/);
  if (range) return { kind: 'range', op: 'between', value: Number(range[1]), value2: Number(range[2]), raw: s };
  // 带比较符的数值
  const cmp = s.match(/^(≥|>=|小于等于|不大于|≤|<=|＞|>|小于|低于|＜|<|＝|==|=|等于|不低于|不少于|至少|不得超过|不超过|≤)?\s*(\d+(?:\.\d+)?)\s*(.*)$/);
  if (cmp) {
    let op = '=';
    const sym = cmp[1] || '';
    if (/^(≥|>=|不低于|不少于|至少)$/.test(sym)) op = '>=';
    else if (/^(小于等于|不大于|≤|<=|不超过|不得超过|低于|小于|＜|<)$/.test(sym)) op = '<=';
    else if (/^(＞|>|大于)$/.test(sym)) op = '>';
    else if (/^(＝|==|=|等于)$/.test(sym)) op = '=';
    else if (!sym) op = '=';
    return { kind: 'number', op, value: Number(cmp[2]), unitText: (cmp[3] || '').trim(), raw: s };
  }
  return { kind: 'text', raw: s };
}

/** 从数值/字符串中抽取首个数字 */
function extractNumber(v) {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const m = String(v).match(/-?\d+(?:\.\d+)?/);
  return m ? Number(m[0]) : null;
}

/** 抽取单位（去除数值与比较符后的残余文本） */
function extractUnit(v) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'number') return '';
  const s = String(v).replace(/^(≥|>=|≤|<=|＞|>|＜|<|＝|==|=)\s*/, '')
    .replace(/^[~～-]?\s*-?\d+(?:\.\d+)?(\s*[~～-]\s*\d+(?:\.\d+)?)?/, '').trim();
  return s;
}

/**
 * 计算偏离建议与告警（纯函数，便于检查门禁复用）。
 * @returns {{ suggested_deviation, warnings: Array<{code,level,message}> }}
 */
function evaluateDeviation(item, evidenceRecord = null) {
  const warnings = [];
  const reqText = item.requirement || '';
  const respVal = item.response_value;
  const req = parseRequirement(reqText);
  const target = extractNumber(respVal);
  const reqUnit = extractUnit(reqText) || item.requirement_unit || '';
  const respUnit = item.response_unit || extractUnit(respVal) || '';
  const normUnit = (u) => String(u || '').trim().toLowerCase()
    .replace(/[（）()]/g, '').replace(/平方米|㎡|m2/g, 'm2').replace(/米|m(?![a-z])/g, 'm');

  // ① 必填参数为空
  if (!reqText.trim()) {
    warnings.push({ code: 'REQUIRED_PARAM_EMPTY', level: 'blocking', message: '招标参数要求为空' });
  }
  if (respVal === null || respVal === undefined || String(respVal).trim() === '') {
    warnings.push({ code: 'RESPONSE_VALUE_EMPTY', level: 'blocking', message: '响应值为空（必填参数未响应）' });
  }

  // ② 单位不一致
  if (reqUnit && respUnit && normUnit(reqUnit) !== normUnit(respUnit)) {
    warnings.push({ code: 'UNIT_MISMATCH', level: 'major', message: `单位不一致：要求「${reqUnit}」，响应「${respUnit}」` });
  }

  // 证明依据引用有效性（正文与表格响应一致性）：证据数值 vs 填报响应值
  if (evidenceRecord) {
    const evNum = extractNumber(evidenceRecord.value !== undefined ? evidenceRecord.value
      : (evidenceRecord.spec || evidenceRecord.parameter || evidenceRecord.name));
    if (target !== null && evNum !== null && Math.abs(target - evNum) > 1e-6) {
      warnings.push({
        code: 'TEXT_TABLE_INCONSISTENT', level: 'major',
        message: `正文/证据与表格响应不一致：证明依据数值 ${evNum}，填报响应值 ${target}`,
        evidence_id: evidenceRecord.id,
      });
    }
  }

  let suggested = '待确认';
  if (req && target !== null) {
    if (req.kind === 'range') {
      if (target >= req.value && target <= req.value2) suggested = '完全响应';
      else if (target > req.value2) suggested = '正偏离';
      else suggested = '负偏离';
    } else if (req.kind === 'number') {
      const ok = (op, v, r) => {
        switch (op) {
          case '>=': return v >= r;
          case '<=': return v <= r;
          case '>': return v > r;
          case '<': return v < r;
          default: return Math.abs(v - r) < 1e-6;
        }
      };
      const favorsUser = (op, v, r) => {
        switch (op) {
          case '>=': case '>': return v > r;
          case '<=': case '<': return v < r;
          default: return false; // 等于类：数值不同即负偏离
        }
      };
      if (ok(req.op, target, req.value)) {
        suggested = favorsUser(req.op, target, req.value) ? '正偏离' : '完全响应';
      } else {
        suggested = '负偏离';
      }
    } else {
      suggested = reqText.trim() === String(respVal).trim() ? '完全响应' : '待确认';
    }
  } else if (req && req.kind === 'text' && respVal !== null && respVal !== undefined && String(respVal).trim()) {
    suggested = /无偏离|一致|满足|相同/.test(String(respVal)) ? '无偏离' : '待确认';
  }

  // ③ 数值低于要求（负偏离）
  if (suggested === '负偏离') {
    warnings.push({ code: 'NEGATIVE_DEVIATION', level: 'major', message: `数值低于招标要求：要求 ${reqText}，响应 ${respVal}` });
  }

  // ④ 正负偏离表不一致：人工确认的偏离类型与建议方向矛盾
  if (item.deviation_type && suggested !== '待确认') {
    const sPos = suggested === '正偏离', sNeg = suggested === '负偏离';
    const cPos = item.deviation_type === '正偏离', cNeg = item.deviation_type === '负偏离';
    if ((sPos && cNeg) || (sNeg && cPos)) {
      warnings.push({
        code: 'DEVIATION_CONTRADICTION', level: 'blocking',
        message: `正负偏离表不一致：按数值应为「${suggested}」，人工标记为「${item.deviation_type}」`,
      });
    }
  }

  return { suggested_deviation: suggested, warnings };
}

function attachResponse(DomainService) {
  Object.assign(DomainService.prototype, {
    /** 新增/更新一条参数响应，自动计算偏离建议与告警 */
    upsertParamResponse(orgId, payload = {}, actor, requestId) {
      this.assertPermission(actor, 'response:write');
      const {
        id, project_id, projectId, param_code, param_name, requirement, requirement_unit,
        response_value, response_unit, product, section, scoring_item, evidence_id, remark,
        deviation_type, status,
      } = payload;
      const cur = id ? this.store.get('param_responses', id, orgId) : null;
      const pid = projectId || project_id || (cur && cur.project_id);
      if (!pid) throw fail(ERROR_CODES.INVALID_ARGUMENT, 'project_id 必填');
      this.store.get('projects', pid, orgId);

      const evidence = findEvidence(this.store, orgId, evidence_id);
      if (evidence_id && !evidence) {
        throw fail(ERROR_CODES.NOT_FOUND, `证明依据不存在或跨组织：${evidence_id}`);
      }

      const merged = {
        ...(cur || {}),
        project_id: pid,
        param_code: param_code || (cur && cur.param_code) || '',
        param_name: param_name || (cur && cur.param_name) || '',
        requirement: requirement !== undefined ? requirement : (cur && cur.requirement),
        requirement_unit: requirement_unit !== undefined ? requirement_unit : (cur && cur.requirement_unit),
        response_value: response_value !== undefined ? response_value : (cur && cur.response_value),
        response_unit: response_unit !== undefined ? response_unit : (cur && cur.response_unit),
        product: product !== undefined ? product : (cur && cur.product),
        section: section !== undefined ? section : (cur && cur.section),
        scoring_item: scoring_item !== undefined ? scoring_item : (cur && cur.scoring_item),
        evidence_id: evidence_id !== undefined ? evidence_id : (cur && cur.evidence_id),
        remark: remark !== undefined ? remark : (cur && cur.remark),
        deviation_type: deviation_type !== undefined ? deviation_type : (cur && cur.deviation_type),
      };
      const evalRes = evaluateDeviation(merged, evidence);
      if (merged.deviation_type && !DEVIATION_TYPES.includes(merged.deviation_type)) {
        throw fail(ERROR_CODES.INVALID_ARGUMENT, `未知偏离类型：${merged.deviation_type}`, { allowed: DEVIATION_TYPES });
      }
      const nextStatus = status || (cur ? cur.status : 'draft');
      const data = {
        ...merged,
        suggested_deviation: evalRes.suggested_deviation,
        warnings: evalRes.warnings,
        has_blocking: evalRes.warnings.some((w) => w.level === 'blocking'),
        evidence_ref: evidence ? { id: evidence.id, table: evidence.source_table || 'company_profile', name: evidence.name } : null,
        confirmed_by: nextStatus === 'confirmed' ? (actor.id) : (cur ? cur.confirmed_by : null),
        confirmed_at: nextStatus === 'confirmed' ? now() : (cur ? cur.confirmed_at : null),
      };

      const entity = cur
        ? this.store.update('param_responses', cur.id, orgId,
          { ...data, status: nextStatus }, { actor: actor.id, transitionKind: 'param_response', requestId })
        : this.store.insert('param_responses', createEntity({
          prefix: 'prsp', orgId, status: nextStatus, createdBy: actor.id, data,
        }));
      if (!cur) {
        this.store.audit({ orgId, actor: actor.id, action: 'create', targetType: 'param_responses', targetId: entity.id, requestId });
      }
      return entity;
    },

    /** 人工确认偏离类型（系统仅给建议，人工确认后生效） */
    confirmParamResponse(orgId, id, { deviation_type, remark, confirm = true } = {}, actor, requestId) {
      this.assertPermission(actor, 'response:confirm');
      const cur = this.store.get('param_responses', id, orgId);
      const toStatus = confirm === false ? 'disputed' : 'confirmed';
      const type = deviation_type || cur.suggested_deviation || '待确认';
      if (!DEVIATION_TYPES.includes(type)) throw fail(ERROR_CODES.INVALID_ARGUMENT, `未知偏离类型：${type}`);
      const evidence = findEvidence(this.store, orgId, cur.evidence_id);
      const evalRes = evaluateDeviation({ ...cur, deviation_type: type }, evidence);
      return this.store.update('param_responses', id, orgId, {
        status: toStatus,
        deviation_type: type,
        remark: remark !== undefined ? remark : cur.remark,
        suggested_deviation: evalRes.suggested_deviation,
        warnings: evalRes.warnings,
        has_blocking: evalRes.warnings.some((w) => w.level === 'blocking'),
        confirmed_by: confirm === false ? null : actor.id,
        confirmed_at: confirm === false ? null : now(),
      }, { actor: actor.id, transitionKind: 'param_response', requestId });
    },

    listParamResponses(orgId, actor, { projectId, project_id, product, section, scoringItem, scoring_item, deviationType, deviation_type } = {}) {
      this.assertPermission(actor, 'response:read');
      let rows = this.store.list('param_responses', orgId);
      const pid = projectId || project_id;
      if (pid) rows = rows.filter((r) => r.project_id === pid);
      if (product) rows = rows.filter((r) => r.product === product);
      if (section) rows = rows.filter((r) => r.section === section);
      const si = scoringItem || scoring_item;
      if (si) rows = rows.filter((r) => r.scoring_item === si);
      const dt = deviationType || deviation_type;
      if (dt) rows = rows.filter((r) => r.deviation_type === dt);
      return rows;
    },

    getParamResponse(orgId, id, actor) {
      this.assertPermission(actor, 'response:read');
      return this.store.get('param_responses', id, orgId);
    },

    /** 参数响应与偏离汇总表（按产品/章节/评分项分组统计 + 告警清单） */
    getResponseMatrix(orgId, { projectId, project_id } = {}, actor) {
      this.assertPermission(actor, 'response:read');
      const pid = projectId || project_id;
      const rows = this.store.list('param_responses', orgId).filter((r) => !pid || r.project_id === pid);
      const byDeviation = {};
      for (const d of DEVIATION_TYPES) byDeviation[d] = 0;
      for (const r of rows) byDeviation[r.deviation_type || r.suggested_deviation || '待确认'] =
        (byDeviation[r.deviation_type || r.suggested_deviation || '待确认'] || 0) + 1;
      const warnings = rows.flatMap((r) => (r.warnings || []).map((w) => ({
        ...w, response_id: r.id, param_code: r.param_code, param_name: r.param_name,
      })));
      const group = (key) => {
        const m = {};
        for (const r of rows) {
          const k = r[key] || '未分类';
          m[k] = (m[k] || 0) + 1;
        }
        return m;
      };
      return {
        project_id: pid || null,
        total: rows.length,
        confirmed: rows.filter((r) => r.status === 'confirmed').length,
        by_deviation: byDeviation,
        by_product: group('product'),
        by_section: group('section'),
        by_scoring_item: group('scoring_item'),
        blocking_warnings: warnings.filter((w) => w.level === 'blocking'),
        warnings,
        can_export: !warnings.some((w) => w.level === 'blocking'),
        note: '偏离建议由系统计算，须经人工确认后生效；证明依据须引用公司资料库',
      };
    },
  });
}

module.exports = { attachResponse, evaluateDeviation, parseRequirement, DEVIATION_TYPES };
