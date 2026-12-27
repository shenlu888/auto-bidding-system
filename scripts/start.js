'use strict';

/** 一键启动 API + 静态工作台（零依赖） */
const path = require('node:path');
const { createServer } = require('../apps/api/src/server');

const PORT = Number(process.env.PORT || 3001);
const DATA_DIR = process.env.DATA_DIR || path.resolve(__dirname, '../data');
const WEB_DIR = path.resolve(__dirname, '../apps/web');

const { server, scheduler } = createServer({ dataDir: DATA_DIR, staticDir: WEB_DIR, harvestScheduler: true });
server.listen(PORT, () => {
  console.log(`[auto-bidding] API  http://localhost:${PORT}/api/v1`);
  console.log(`[auto-bidding] Web  http://localhost:${PORT}/`);
  console.log(`[auto-bidding] Data ${DATA_DIR}`);
  if (scheduler) console.log(`[auto-bidding] 每日采集调度 ${scheduler.scheduleTime} (UTC+8)，下次 ${scheduler.nextRunAt}`);
});
