'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { now, newId, fail, ERROR_CODES } = require('../../shared/src');
const { assertTransition } = require('./entity');

/**
 * 轻量 JSON 文件仓储（Phase 1 骨架，后续可替换为 SQLite/PostgreSQL）。
 * 提供：组织隔离、逻辑删除、乐观版本、幂等缓存、审计日志。
 */
class Store {
  constructor(dataDir) {
    this.dataDir = dataDir;
    fs.mkdirSync(dataDir, { recursive: true });
    this.file = path.join(dataDir, 'state.json');
    this.state = this._load();
  }

  _load() {
    if (fs.existsSync(this.file)) {
      try {
        return JSON.parse(fs.readFileSync(this.file, 'utf8'));
      } catch (_) {
        // 损坏时以空态启动，不覆盖原文件直到下次写入
      }
    }
    return {
      orgs: {},
      users: {},
      roles: {},
      permissions: {},
      projects: {},
      files: {},
      parse_tasks: {},
      documents: {},
      elements: {},
      tasks: {},
      risks: {},
      quotes: {},
      knowledge: {},
      // Phase 2 业务集合
      opportunities: {},
      ca_decisions: {},
      company_profile: {},
      company_qualification: {},
      company_equipment: {},
      company_performance: {},
      company_price_history: {},
      company_material_cost: {},
      company_case_assets: {},
      templates: {},
      sections: {},
      approvals: {},
      // Phase 3 递交与开标集合
      ca_ledger: {},
      ca_submissions: {},
      registration_ledger: {},
      bid_openings: {},
      // Phase 3 · P2：CA 授权递交包与回执
      submission_packets: {},
      submission_receipts: {},
      // Phase 4：参数响应与偏离表 / 导出前检查报告 / 文件组装导出包
      param_responses: {},
      check_reports: {},
      export_packages: {},
      // Phase 5：每日自动采集与参与可行性甄选
      crawl_rules: {},
      crawl_runs: {},
      daily_briefs: {},
      feasibility_checks: {},
      audit_logs: [],
      idempotency: {},
    };
  }

  persist() {
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2), 'utf8');
    fs.renameSync(tmp, this.file);
  }

  /** 写审计日志：关键对象 + 状态变更均留痕，append-only */
  audit({ orgId, actor, action, targetType, targetId, before = null, after = null, requestId = null }) {
    this.state.audit_logs.push({
      id: newId('audit'),
      org_id: orgId,
      actor,
      action,
      target_type: targetType,
      target_id: targetId,
      before,
      after,
      request_id: requestId,
      created_at: now(),
    });
  }

  /** 获取集合（自动按组织隔离 + 排除逻辑删除） */
  list(collection, orgId) {
    const bag = this.state[collection] || {};
    return Object.values(bag).filter((e) => e.org_id === orgId && !e.deleted);
  }

  /** 按 ID 获取，含组织隔离校验 */
  get(collection, id, orgId) {
    const e = (this.state[collection] || {})[id];
    if (!e || e.deleted) throw fail(ERROR_CODES.NOT_FOUND, `${collection} 不存在：${id}`);
    if (orgId && e.org_id !== orgId) throw fail(ERROR_CODES.ORG_ISOLATION, '跨组织访问被拒绝', { id });
    return e;
  }

  /** 插入实体 */
  insert(collection, entity) {
    if (!this.state[collection]) this.state[collection] = {};
    this.state[collection][entity.id] = entity;
    this.persist();
    return entity;
  }

  /** 带状态机与乐观锁的更新 */
  update(collection, id, orgId, patch, { actor, transitionKind, requestId } = {}) {
    const cur = this.get(collection, id, orgId);
    if (patch.expected_version !== undefined && patch.expected_version !== cur.version) {
      throw fail(ERROR_CODES.VERSION_CONFLICT, '版本冲突，请刷新后重试', {
        expected: patch.expected_version, actual: cur.version,
      });
    }
    const { expected_version, ...rest } = patch;
    if (rest.status && rest.status !== cur.status) {
      assertTransition(transitionKind || collection, cur.status, rest.status);
    }
    const before = { status: cur.status, version: cur.version };
    const next = {
      ...cur,
      ...rest,
      version: cur.version + 1,
      updated_at: now(),
      updated_by: actor || cur.updated_by,
    };
    this.state[collection][id] = next;
    this.audit({
      orgId, actor: actor || cur.updated_by, action: 'update',
      targetType: collection, targetId: id, before,
      after: { status: next.status, version: next.version },
      requestId,
    });
    this.persist();
    return next;
  }

  /** 逻辑删除，禁止物理删除 */
  softDelete(collection, id, orgId, { actor, requestId } = {}) {
    const cur = this.get(collection, id, orgId);
    const next = {
      ...cur,
      deleted: true,
      deleted_at: now(),
      version: cur.version + 1,
      updated_at: now(),
      updated_by: actor || cur.updated_by,
    };
    this.state[collection][id] = next;
    this.audit({
      orgId, actor: actor || cur.updated_by, action: 'soft_delete',
      targetType: collection, targetId: id,
      before: { deleted: false }, after: { deleted: true }, requestId,
    });
    this.persist();
    return { id, deleted: true };
  }

  restore(collection, id, orgId, { actor, requestId } = {}) {
    const cur = (this.state[collection] || {})[id];
    if (!cur || cur.org_id !== orgId) throw fail(ERROR_CODES.NOT_FOUND, `${collection} 不存在：${id}`);
    if (!cur.deleted) return cur;
    const next = { ...cur, deleted: false, deleted_at: null, version: cur.version + 1,
      updated_at: now(), updated_by: actor || cur.updated_by };
    this.state[collection][id] = next;
    this.audit({ orgId, actor: actor || cur.updated_by, action: 'restore', targetType: collection,
      targetId: id, before: { deleted: true }, after: { deleted: false }, requestId });
    this.persist();
    return next;
  }

  /** 幂等检查：命中返回缓存结果，未命中执行并记录 */
  idempotentRun(key, fn) {
    if (key && this.state.idempotency[key]) {
      return { cached: true, result: this.state.idempotency[key].result };
    }
    const result = fn();
    if (key) {
      this.state.idempotency[key] = { key, result, created_at: now() };
      this.persist();
    }
    return { cached: false, result };
  }
}

module.exports = { Store };
