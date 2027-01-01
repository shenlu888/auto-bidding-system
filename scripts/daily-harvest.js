#!/usr/bin/env node
'use strict';

/**
 * 每日采集一次性任务（供系统任务计划 / WorkBuddy 定时任务调用，零外部依赖）
 *
 * 用法：
 *   node scripts/daily-harvest.js                    # 触发当日采集
 *   node scripts/daily-harvest.js --date 2026-12-29 # 指定日期补采
 *   node scripts/daily-harvest.js --rule crl_xxx     # 只跑指定规则
 *   node scripts/daily-harvest.js --force            # 同日强制重跑
 *
 * 设计：通过 HTTP 调用已在运行的工作台服务（唯一写入者），避免与常驻进程并发写 state.json；
 * 领域层按「日期 + 规则」幂等，重复触发返回 skipped，不会产生重复商机/简报。
 * 可用 HARVEST_BASE_URL（默认 http://127.0.0.1:3001）、HARVEST_ORG 覆盖目标。
 */
const http = require('node:http');
const https = require('node:https');

const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf('--' + name);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : undefined;
};
const BASE = process.env.HARVEST_BASE_URL || 'http://127.0.0.1:3001';
const ORG = process.env.HARVEST_ORG || 'org_demo';

const body = {};
if (opt('date')) body.date = opt('date');
if (opt('rule')) body.rule_id = opt('rule');
if (args.includes('--force')) body.force = true;

let target;
try { target = new URL('/api/v1/crawl-runs/trigger', BASE); }
catch (_) { console.error('[harvest] 非法的 HARVEST_BASE_URL：' + BASE); process.exit(1); }

const lib = target.protocol === 'https:' ? https : http;
const payload = JSON.stringify(body);
const req = lib.request(target, {
  method: 'POST',
  headers: {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(payload),
    'x-org-id': ORG,
    'x-actor-id': 'system',
    'x-actor-role': 'platform_admin',
  },
  timeout: 60000,
}, (res) => {
  const chunks = [];
  res.on('data', (c) => chunks.push(c));
  res.on('end', () => {
    const text = Buffer.concat(chunks).toString('utf8');
    let out;
    try { out = JSON.parse(text); } catch (_) { out = { raw: text.slice(0, 300) }; }
    const data = out.data || out;
    if (res.statusCode >= 200 && res.statusCode < 300 && out.code !== undefined && out.code !== 'OK') {
      console.error('[harvest] 业务失败：' + (out.message || out.code));
      process.exit(1);
    }
    if (res.statusCode < 200 || res.statusCode >= 300) {
      console.error(`[harvest] HTTP ${res.statusCode}：${text.slice(0, 300)}`);
      process.exit(1);
    }
    const runs = (data && data.runs) || [];
    const sum = runs.reduce((s, r) => ({
      new: s.new + (r.new_count || 0), dup: s.dup + (r.duplicate_count || 0),
      filtered: s.filtered + (r.filtered_out || 0), skipped: s.skipped + (r.skipped ? 1 : 0),
      degraded: s.degraded + (r.degraded ? 1 : 0),
      blocked: s.blocked + (r.blocked ? 1 : 0),
      errors: s.errors + ((r.error && !r.blocked) ? 1 : 0),
    }), { new: 0, dup: 0, filtered: 0, skipped: 0, degraded: 0, blocked: 0, errors: 0 });
    console.log(`[harvest] ${data.date || opt('date') || 'today'} rules=${runs.length} `
      + `new=${sum.new} duplicate=${sum.dup} filtered=${sum.filtered} skipped=${sum.skipped} `
      + `degraded=${sum.degraded} blocked=${sum.blocked} errors=${sum.errors}`);
    for (const r of runs) {
      console.log(`  rule=${r.rule_id || '-'} run=${r.crawl_run_id || '-'}`
        + (r.skipped ? ` skipped(${r.reason || ''})` : '')
        + (r.degraded ? ` degraded(${r.alert_code || 'EMPTY'}) ${r.alert_message || ''}` : '')
        + (r.blocked ? ` blocked(${r.alert_code || 'SOURCE_BLOCKED'}) ${r.alert_message || ''}` : '')
        + (r.brief_id ? ` brief=${r.brief_id}` : '')
        + (r.error ? ` error=${r.error}` : ''));
    }
    process.exit(sum.errors || sum.degraded || sum.blocked ? 1 : 0);
  });
});
req.on('timeout', () => { req.destroy(); console.error('[harvest] 触发超时（公开源采集可能较慢）'); process.exit(1); });
req.on('error', (e) => {
  console.error('[harvest] 无法连接工作台服务 ' + BASE + '：' + e.message);
  console.error('[harvest] 请先按工程已有脚本启动服务（npm start），或设置 HARVEST_BASE_URL');
  process.exit(1);
});
req.end(payload);
