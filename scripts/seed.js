'use strict';

/**
 * 种子数据：生成 10 个历史项目样本（满足 PHASE1_BACKLOG 10 样本回放门槛）。
 * 用法：node scripts/seed.js [dataDir]
 */
const path = require('node:path');
const { DomainService } = require('../packages/domain/src');

const dataDir = process.argv[2] || path.resolve(__dirname, '../data');
const domain = new DomainService(dataDir);
const actor = { id: 'usr_admin', role: 'admin', org_id: 'org_demo' };
const orgId = 'org_demo';

const SAMPLES = [
  '2026年度宣传物料及标识标牌定点采购',
  '文明城市创建宣传展板及横幅制作',
  '办公印刷品及名片定点采购',
  '园区导视系统及标牌制作',
  '年度宣传品及会议物料采购',
  '户外广告喷绘及写真制作服务',
  '政务服务中心标识标牌采购项目',
  '文化墙及氛围布置制作',
  '宣传册与折页印刷服务',
  '会展物料及易拉宝制作采购',
];

const created = [];
for (const [i, name] of SAMPLES.entries()) {
  const p = domain.createProject({ orgId, name, code: `HIST-2026-${String(i + 1).padStart(3, '0')}`, source: '历史样本', actor });
  const f = domain.uploadFile({ orgId, projectId: p.id, name: '招标文件.pdf', category: 'tender_doc', content: `${name}|sample-${i}`, actor });
  const t = domain.createParseTask({ orgId, projectId: p.id, fileId: f.id, actor });
  domain.executeParseTask(orgId, t.id);
  domain.addElement({ orgId, projectId: p.id, kind: 'qualification', title: '具备有效营业执照', sourceLocator: { page: 1, block: 0 }, actor });
  domain.addElement({ orgId, projectId: p.id, kind: 'disqualification', title: '报价不得超过预算', sourceLocator: { page: 1, block: 1 }, actor });
  created.push(p.id);
}

console.log(`[seed] created ${created.length} sample projects in ${dataDir}`);
console.log('[seed] dashboard:', JSON.stringify(domain.dashboard(orgId, actor)));
