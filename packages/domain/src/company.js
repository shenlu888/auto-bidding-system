'use strict';

/**
 * 近三年公司资料业绩库（对齐 V2.0 6.6 与 Phase1 规格书 7 张表）。
 * 核心证据规则：事实性内容只能从库取数并标注来源；过期证据默认禁止引用。
 */
const { createEntity } = require('./entity');
const { now, fail, ERROR_CODES } = require('../../shared/src');

// 7 张表的集合名、中文名与主键事实字段
const COMPANY_TABLES = Object.freeze({
  company_profile: { label: '企业档案', fields: ['company_name', 'credit_code', 'legal_representative', 'registered_capital', 'address', 'phone', 'bank', 'introduction'] },
  company_qualification: { label: '资质证照', fields: ['name', 'cert_no', 'level', 'issuer', 'valid_until', 'scope'] },
  company_equipment: { label: '设备产能', fields: ['name', 'model', 'qty', 'capacity', 'status'] },
  company_performance: { label: '项目业绩', fields: ['project_name', 'client', 'amount', 'contract_date', 'category', 'summary'] },
  company_price_history: { label: '历史单价', fields: ['item_name', 'unit', 'unit_price', 'year', 'project_ref'] },
  company_material_cost: { label: '材料成本', fields: ['material_name', 'spec', 'unit', 'unit_cost', 'supplier', 'updated_at_ref'] },
  company_case_assets: { label: '样图工艺', fields: ['title', 'category', 'craft', 'file_ref', 'caption'] },
});

function isExpired(validUntil, asOf = new Date()) {
  if (!validUntil) return false;
  const d = new Date(validUntil);
  return !Number.isNaN(d.getTime()) && d < asOf;
}

function attachCompany(DomainService) {
  Object.assign(DomainService.prototype, {
    /** 表结构元信息（供前端动态表单） */
    companySchema(actor) {
      this.assertPermission(actor, 'company:read');
      return COMPANY_TABLES;
    },

    /** 向 7 张表之一新增一条事实记录，必须带来源（来源文件/页码/责任人） */
    addCompanyRecord({ orgId, table, data, sourceFile, sourcePage, actor, requestId }) {
      this.assertPermission(actor, 'company:create');
      const meta = COMPANY_TABLES[table];
      if (!meta) throw fail(ERROR_CODES.INVALID_ARGUMENT, `未知公司资料表：${table}`);
      if (!sourceFile && !sourcePage) {
        throw fail(ERROR_CODES.INVALID_ARGUMENT, '事实性资料必须标注来源（来源文件或页码）');
      }
      const expired = isExpired(data && data.valid_until);
      const e = createEntity({
        prefix: 'cmp', orgId, status: expired ? 'expired' : 'active', createdBy: actor.id,
        data: {
          ...data,
          source_file: sourceFile || null,
          source_page: sourcePage || null,
          valid_until: (data && data.valid_until) || null,
          expired,
          years_covered: data && data.contract_date ? String(data.contract_date).slice(0, 4) : null,
        },
      });
      this.store.insert(table, e);
      this.store.audit({ orgId, actor: actor.id, action: 'company_record_add', targetType: table,
        targetId: e.id, after: { status: e.status, source_file: e.source_file, expired }, requestId });
      return e;
    },

    /** 查询某张表；仅返回有效证据（如需含过期证据传 includeExpired=true） */
    listCompanyRecords(orgId, table, actor, { includeExpired = false } = {}) {
      this.assertPermission(actor, 'company:read');
      if (!COMPANY_TABLES[table]) throw fail(ERROR_CODES.INVALID_ARGUMENT, `未知公司资料表：${table}`);
      let rows = this.store.list(table, orgId);
      if (!(includeExpired === true || includeExpired === 'true')) {
        rows = rows.filter((r) => r.status !== 'expired' && !r.expired);
      }
      return rows;
    },

    /** 引用校验：编制时仅允许引用有效证据，且返回来源定位 */
    assertCitableEvidence(orgId, table, id, actor) {
      const rec = this.store.get(table, id, orgId);
      if (rec.status === 'expired' || rec.expired || isExpired(rec.valid_until)) {
        throw fail(ERROR_CODES.INVALID_STATE, '禁止引用已过期证据', { table, id, valid_until: rec.valid_until });
      }
      return { id: rec.id, source_file: rec.source_file, source_page: rec.source_page, version: rec.version };
    },

    /** 公司资料库总览：各表有效条目数 + 即将过期提醒 */
    companyOverview(orgId, actor) {
      this.assertPermission(actor, 'company:read');
      const summary = {};
      let expiring = 0;
      const soon = Date.now() + 60 * 24 * 3600 * 1000;
      for (const table of Object.keys(COMPANY_TABLES)) {
        const rows = this.store.list(table, orgId);
        summary[table] = {
          label: COMPANY_TABLES[table].label,
          total: rows.length,
          active: rows.filter((r) => r.status !== 'expired' && !r.expired).length,
          expired: rows.filter((r) => r.status === 'expired' || r.expired).length,
        };
        for (const r of rows) {
          if (r.valid_until && !isExpired(r.valid_until) && new Date(r.valid_until) < soon) expiring += 1;
        }
      }
      return { tables: summary, expiring_in_60_days: expiring, years: '2024-2026' };
    },
  });
}

module.exports = { attachCompany, COMPANY_TABLES, isExpired };
