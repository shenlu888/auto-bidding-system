'use strict';

/** 一键启动 API + 静态工作台（零依赖） */
const fs = require('node:fs');
const path = require('node:path');
const { createServer } = require('../apps/api/src/server');

// 每日采集定时配置：HARVEST_TIME 环境变量 > infra/harvest-schedule.json > 内置默认 08:30
const SCHEDULE_FILE = path.resolve(__dirname, '../infra/harvest-schedule.json');
let schedule = null;
try {
  const cfg = JSON.parse(fs.readFileSync(SCHEDULE_FILE, 'utf8'));
  schedule = cfg.schedule || null;
  if (!process.env.HARVEST_TIME && schedule && /^\d{2}:\d{2}$/.test(schedule.time || '')) {
    process.env.HARVEST_TIME = schedule.time;
  }
} catch (_) { /* 配置缺失或非法时沿用内置默认 08:30 */ }

const PORT = Number(process.env.PORT || 3001);
const DATA_DIR = process.env.DATA_DIR || path.resolve(__dirname, '../data');
const WEB_DIR = path.resolve(__dirname, '../apps/web');

const { server, scheduler } = createServer({ dataDir: DATA_DIR, staticDir: WEB_DIR, harvestScheduler: true });
server.listen(PORT, () => {
  console.log(`[auto-bidding] API  http://localhost:${PORT}/api/v1`);
  console.log(`[auto-bidding] Web  http://localhost:${PORT}/`);
  console.log(`[auto-bidding] Data ${DATA_DIR}`);
  if (scheduler) console.log(`[auto-bidding] 每日采集调度 ${scheduler.scheduleTime} (UTC+8)，下次 ${scheduler.nextRunAt}`);
  if (schedule) console.log(`[auto-bidding] 定时配置 infra/harvest-schedule.json${process.env.HARVEST_TIME === schedule.time ? ' 已生效' : '（时间被 HARVEST_TIME 覆盖）'}`);
});
