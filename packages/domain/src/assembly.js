'use strict';

/**
 * 6.11 文件组装与导出（对齐《开发前准备总文件 V2.0》6.11 节）。
 *
 * 零外部依赖约束下，输出结构化组装清单：目录树 / 目录索引 / 附件索引 /
 * 证据索引 / 参数响应清单 / 导出前预览与差异报告 / 清单指纹。
 * 真实 Word/PDF 渲染留待引入文档依赖后接入，此处不伪造渲染文件。
 *
 * 合规红线：
 *   - 组装预览可随时进行（用于整改对照），但正式导出必须调用 6.12 导出门禁；
 *   - 阻断级未关闭、或检查报告未人工复核时，一律禁止导出，人工不得绕过；
 *   - 导出须授权人二次确认凭据，全过程 append-only 审计留痕；
 *   - 不涉及 CA 证书/私钥，CA 介质不云端托管。
 */
const { createEntity } = require('./entity');
const { now, sha256, fail, ERROR_CODES } = require('../../shared/src');

const COMPANY_TABLES = Object.freeze(['company_profile', 'company_qualification', 'company_equipment',
  'company_performance', 'company_price_history', 'company_material_cost', 'company_case_assets']);

/** 在 7 张公司资料表中按 ID 查找证据（严格引用、组织隔离） */
function findEvidence(store, orgId, evidenceId) {
  if (!evidenceId) return null;
  for (const t of COMPANY_TABLES) {
    const rec = (store.state[t] || {})[evidenceId];
    if (rec && rec.org_id === orgId && !rec.deleted) return { table: t, record: rec };
  }
  return null;
}

/** 章节归类：技术类进技术标，其余进商务与资格标 */
function volumeOfChapter(chapter) {
  const s = String(chapter || '');
  return /技术|实施|方案|服务|工艺|质量|供货|产能/.test(s) ? 'vol-2' : 'vol-1';
}

/** 只读组装：生成目录树、四类索引、差异报告与清单指纹（纯函数） */
function composeAssembly(store, orgId, projectId, gate) {
  const project = store.get('projects', projectId, orgId);
  const sections = store.list('sections', orgId).filter((s) => s.project_id === projectId);
  const files = store.list('files', orgId).filter((f) => f.project_id === projectId);
  const quotes = store.list('quotes', orgId).filter((q) => q.project_id === projectId);
  const responses = store.list('param_responses', orgId).filter((r) => r.project_id === projectId);
  const frozenQuote = quotes.find((q) => q.status === 'frozen') || null;

  const volumes = [
    { id: 'vol-1', name: '第一卷 商务与资格标', type: 'volume', children: [] },
    { id: 'vol-2', name: '第二卷 技术标', type: 'volume', children: [] },
    { id: 'vol-3', name: '第三卷 报价文件', type: 'volume', children: [] },
    { id: 'vol-4', name: '第四卷 附件与证据', type: 'volume', children: [] },
  ];
  const byId = Object.fromEntries(volumes.map((v) => [v.id, v]));
  const evidenceMap = new Map();
  const warnings = [];

  const addEvidence = (evidenceId) => {
    const found = findEvidence(store, orgId, evidenceId);
    if (!found) return null;
    const { table, record } = found;
    const item = {
      evidence_id: record.id,
      table,
      name: record.name || record.project_name || record.item_name || record.material_name || record.title || record.company_name || record.id,
      source_file: record.source_file || null,
      source_page: record.source_page || null,
      valid_until: record.valid_until || null,
      status: record.status,
      sha256: record.sha256 || sha256(JSON.stringify(record)),
    };
    evidenceMap.set(record.id, item);
    return item;
  };

  // 章节（严格引用：只纳入已确认章节；未确认章节进入差异报告）
  for (const s of sections) {
    if (s.status !== 'confirmed') {
      warnings.push({ level: 'major', code: 'SECTION_NOT_CONFIRMED', message: `章节未人工确认，未纳入组装：${s.chapter || s.title}`, source: { type: 'sections', id: s.id } });
      continue;
    }
    for (const c of (s.citations || [])) {
      const ref = c.evidence_id || c.id || (typeof c === 'string' ? c : null);
      if (ref) addEvidence(ref);
    }
    if (s.pending_items && s.pending_items.length) {
      warnings.push({ level: 'major', code: 'SECTION_PENDING_ITEMS', message: `章节含待确认占位项：${s.chapter}`, source: { type: 'sections', id: s.id } });
    }
    if (/\{\{[^}]+\}\}|\[待填\]|待补充|TODO/.test(String(s.body || ''))) {
      warnings.push({ level: 'blocking', code: 'SECTION_PLACEHOLDER', message: `章节正文含未确认占位符：${s.chapter}`, source: { type: 'sections', id: s.id } });
    }
    byId[volumeOfChapter(s.chapter || s.title)].children.push({
      id: 'node-' + s.id, name: s.chapter || s.title, type: 'section',
      source_type: 'sections', source_id: s.id, status: s.status,
      version: s.version, citation_count: (s.citations || []).length,
      sha256: sha256(String(s.body || '')),
    });
  }

  // 报价单：仅冻结版本可入最终报价卷
  if (frozenQuote) {
    byId['vol-3'].children.push({
      id: 'node-' + frozenQuote.id, name: `报价单（含税 ¥${frozenQuote.total}）`, type: 'quote',
      source_type: 'quotes', source_id: frozenQuote.id, status: frozenQuote.status,
      version: frozenQuote.version, formula_version: frozenQuote.formula_version,
      sha256: sha256(JSON.stringify({ lines: frozenQuote.lines, total: frozenQuote.total })),
    });
  } else {
    warnings.push({ level: 'blocking', code: 'NO_FROZEN_QUOTE', message: '无已冻结报价单，报价卷为空' });
  }

  // 附件：项目文件（sha256 + 版本），异常附件给出告警
  const attachmentIndex = files.map((f) => ({
    file_id: f.id, name: f.name, category: f.category, version: f.version,
    status: f.status, sha256: f.sha256,
  }));
  for (const f of files.filter((x) => x.status === 'parse_failed' || x.status === 'quarantined')) {
    warnings.push({ level: 'blocking', code: 'ATTACHMENT_ABNORMAL', message: `附件异常未处理：${f.name || f.id}`, source: { type: 'files', id: f.id } });
  }
  byId['vol-4'].children.push({
    id: 'node-attachments', name: `招标文件及附件（${attachmentIndex.length} 份）`, type: 'attachment_bundle',
    source_type: 'files', source_id: projectId, status: attachmentIndex.length ? 'ready' : 'empty',
    version: 1, sha256: sha256(JSON.stringify(attachmentIndex)),
  });

  // 参数响应与偏离清单 + 证据引用
  const responseList = responses.map((r) => {
    const ev = addEvidence(r.evidence_id);
    if (r.status !== 'confirmed') {
      warnings.push({ level: 'minor', code: 'PARAM_RESPONSE_NOT_CONFIRMED', message: `参数响应未人工确认：${r.param_name || r.param_code}`, source: { type: 'param_responses', id: r.id } });
    }
    return {
      id: r.id, param_code: r.param_code, param_name: r.param_name,
      requirement: r.requirement, response_value: r.response_value, response_unit: r.response_unit,
      deviation_type: r.deviation_type || r.suggested_deviation, status: r.status,
      evidence_id: ev ? ev.evidence_id : null, warnings: (r.warnings || []).length,
    };
  });
  byId['vol-2'].children.push({
    id: 'node-response-list', name: `参数响应与偏离表（${responseList.length} 项）`, type: 'response_list',
    source_type: 'param_responses', source_id: projectId, status: 'ready',
    version: 1, sha256: sha256(JSON.stringify(responseList)),
  });

  // 证据索引与有效期核查
  const evidenceIndex = Array.from(evidenceMap.values());
  for (const ev of evidenceIndex) {
    if (ev.status === 'expired' || (ev.valid_until && new Date(ev.valid_until).getTime() < Date.now())) {
      warnings.push({ level: 'major', code: 'EVIDENCE_EXPIRED', message: `引用证据已过期：${ev.name}`, source: { type: ev.table, id: ev.evidence_id } });
    }
  }
  byId['vol-4'].children.push({
    id: 'node-evidence-index', name: `证明依据索引（${evidenceIndex.length} 条）`, type: 'evidence_index',
    source_type: 'company_records', source_id: projectId, status: 'ready',
    version: 1, sha256: sha256(JSON.stringify(evidenceIndex)),
  });

  // 目录索引
  const tableOfContents = [];
  for (const v of volumes) {
    for (const node of v.children) {
      tableOfContents.push({
        seq: tableOfContents.length + 1, volume: v.name, name: node.name,
        type: node.type, source_type: node.source_type, source_id: node.source_id,
        version: node.version, sha256: node.sha256,
      });
    }
  }
  const indexes = { table_of_contents: tableOfContents, attachment_index: attachmentIndex, evidence_index: evidenceIndex, response_list: responseList };
  const manifest_sha256 = sha256(JSON.stringify({ project_id: projectId, directory_tree: volumes, indexes }));
  const blocking = warnings.filter((w) => w.level === 'blocking');
  const diff_report = {
    ready_nodes: tableOfContents.length,
    missing_frozen_quote: !frozenQuote,
    unconfirmed_sections: sections.filter((s) => s.status !== 'confirmed').map((s) => s.chapter || s.title),
    unconfirmed_responses: responseList.filter((r) => r.status !== 'confirmed').map((r) => r.param_name || r.param_code),
    warning_count: warnings.length,
    blocking_count: blocking.length,
    warnings,
    gate_can_export: !!(gate && gate.can_export),
    gate_reason: (gate && gate.reason) || null,
    note: '差异报告用于整改对照；正式导出须通过 6.12 导出前检查门禁并人工复核',
  };
  return {
    project_id: projectId,
    project_name: project.name,
    directory_tree: volumes,
    indexes,
    diff_report,
    manifest_sha256,
    stats: {
      volumes: volumes.length,
      nodes: tableOfContents.length,
      sections: sections.filter((s) => s.status === 'confirmed').length,
      files: files.length,
      evidence: evidenceIndex.length,
      responses: responseList.length,
      has_frozen_quote: !!frozenQuote,
    },
    compliance_note: '结构化组装清单，不含 CA 证书/私钥；真实 Word/PDF 渲染待引入文档依赖后接入',
  };
}

function attachAssembly(DomainService) {
  Object.assign(DomainService.prototype, {
    /** 实时只读组装预览（不入库，可随时查看差异报告用于整改） */
    getAssemblyPreview(orgId, { projectId, project_id } = {}, actor) {
      this.assertPermission(actor, 'assembly:read');
      const pid = projectId || project_id;
      if (!pid) throw fail(ERROR_CODES.INVALID_ARGUMENT, 'project_id 必填');
      const gate = this.getExportGate(orgId, { projectId: pid }, actor);
      return { ...composeAssembly(this.store, orgId, pid, gate), gate: {
        can_export: gate.can_export, reason: gate.reason,
        report_id: gate.report ? gate.report.id : null,
        report_sha256: gate.report ? gate.report.report_sha256 : null,
      } };
    },

    /** 生成并保存组装包快照（status=previewed；正式导出另走 exportExportPackage） */
    buildExportPackage(orgId, { projectId, project_id, note = '' } = {}, actor, requestId) {
      this.assertPermission(actor, 'assembly:build');
      const pid = projectId || project_id;
      if (!pid) throw fail(ERROR_CODES.INVALID_ARGUMENT, 'project_id 必填');
      const gate = this.getExportGate(orgId, { projectId: pid }, actor);
      const composed = composeAssembly(this.store, orgId, pid, gate);
      const entity = createEntity({
        prefix: 'exp', orgId, status: 'previewed', createdBy: actor.id,
        data: {
          ...composed,
          note,
          gate: {
            can_export: gate.can_export, reason: gate.reason,
            report_id: gate.report ? gate.report.id : null,
            report_sha256: gate.report ? gate.report.report_sha256 : null,
          },
          created_by_name: actor.id,
          exported_at: null, exported_by: null, export_sha256: null, confirm_code: null,
        },
      });
      this.store.insert('export_packages', entity);
      this.store.audit({ orgId, actor: actor.id, action: 'assembly_build', targetType: 'export_packages',
        targetId: entity.id, after: { manifest_sha256: entity.manifest_sha256, gate_can_export: gate.can_export }, requestId });
      return entity;
    },

    /** 正式导出：强门禁 + 人工二次确认，阻断级不得导出且复核不得绕过 */
    exportExportPackage(orgId, id, { confirm_code, note = '' } = {}, actor, requestId) {
      this.assertPermission(actor, 'assembly:export');
      const cur = this.store.get('export_packages', id, orgId);
      if (cur.status !== 'previewed') throw fail(ERROR_CODES.INVALID_STATE, '仅预览态组装包可导出', { status: cur.status });
      const gate = this.getExportGate(orgId, { projectId: cur.project_id }, actor);
      if (!gate.can_export) {
        this.store.audit({ orgId, actor: actor.id, action: 'assembly_export_blocked', targetType: 'export_packages',
          targetId: id, after: { reason: gate.reason }, requestId });
        throw fail(ERROR_CODES.INVALID_STATE, `导出门禁未放行，禁止导出：${gate.reason}`, { reason: gate.reason });
      }
      if (!confirm_code || !String(confirm_code).trim()) {
        throw fail(ERROR_CODES.INVALID_ARGUMENT, '导出须填写授权人二次确认凭据');
      }
      const exportedAt = now();
      const export_sha256 = sha256(JSON.stringify({
        manifest_sha256: cur.manifest_sha256, confirm_code: String(confirm_code).trim(),
        exported_at: exportedAt, exported_by: actor.id, format: 'structured_manifest_v1',
      }));
      const updated = this.store.update('export_packages', id, orgId, {
        status: 'exported',
        exported_at: exportedAt,
        exported_by: actor.id,
        confirm_code: String(confirm_code).trim(),
        export_note: note,
        export_format: 'structured_manifest_v1',
        export_sha256,
        render_note: '零外部依赖模式输出结构化清单与检查报告；真实 Word/PDF 渲染待引入文档依赖',
      }, { actor: actor.id, transitionKind: 'export_package', requestId });
      this.store.audit({ orgId, actor: actor.id, action: 'assembly_export', targetType: 'export_packages',
        targetId: id, after: { project_id: cur.project_id, export_sha256, manifest_sha256: cur.manifest_sha256, note: note || null }, requestId });
      this.advanceProjectStatus(orgId, cur.project_id, 'exported', actor, requestId,
        ['draft', 'active', 'approved', 'preparing', 'compiling', 'pending_review', 'pending_final', 'frozen']);
      return updated;
    },

    /** 导出包归档（exported → archived） */
    archiveExportPackage(orgId, id, actor, requestId) {
      this.assertPermission(actor, 'assembly:export');
      const updated = this.store.update('export_packages', id, orgId, { status: 'archived', archived_at: now() },
        { actor: actor.id, transitionKind: 'export_package', requestId });
      this.store.audit({ orgId, actor: actor.id, action: 'assembly_archive', targetType: 'export_packages',
        targetId: id, after: { project_id: updated.project_id, export_sha256: updated.export_sha256 || null }, requestId });
      return updated;
    },

    /** 结构化导出清单（供下载/归档核对） */
    getExportManifest(orgId, id, actor) {
      this.assertPermission(actor, 'assembly:read');
      const p = this.store.get('export_packages', id, orgId);
      return {
        schema: 'abs.export.manifest.v1',
        export_package_id: p.id,
        project_id: p.project_id,
        project_name: p.project_name,
        status: p.status,
        version: p.version,
        manifest_sha256: p.manifest_sha256,
        export_sha256: p.export_sha256 || null,
        export_format: p.export_format || null,
        exported_at: p.exported_at || null,
        exported_by: p.exported_by || null,
        confirm_code: p.confirm_code || null,
        gate: p.gate || null,
        stats: p.stats || null,
        directory_tree: p.directory_tree || [],
        indexes: p.indexes || {},
        diff_report: p.diff_report || {},
        note: p.export_note || p.note || null,
      };
    },

    listExportPackages(orgId, actor, { projectId, project_id } = {}) {
      this.assertPermission(actor, 'assembly:read');
      let rows = this.store.list('export_packages', orgId);
      const pid = projectId || project_id;
      if (pid) rows = rows.filter((e) => e.project_id === pid);
      return rows;
    },

    getExportPackage(orgId, id, actor) {
      this.assertPermission(actor, 'assembly:read');
      return this.store.get('export_packages', id, orgId);
    },
  });
}

module.exports = { attachAssembly, composeAssembly, findEvidence, volumeOfChapter };
