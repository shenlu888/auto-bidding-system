'use strict';

/**
 * Phase 5 每日采集调度器（进程内，零依赖）。
 * - 按 UTC+8 本地时间在每日 HARVEST_TIME（默认 08:30）自动执行「按日扒取 → 甄选 → 简报」。
 * - 启动补采：若当日尚无简报，启动后自动补跑一次，避免重启错过当日窗口。
 * - HARVEST_SCHEDULER=0 关闭；HARVEST_RUN_ON_START=0 关闭启动补采；HARVEST_TIME 可改时间。
 * - 领域层按「日期 + 规则」幂等，重复触发不会重复入库。
 */
function startDailyHarvestScheduler(domain, { orgId = 'org_demo', log = console.log } = {}) {
  if (process.env.HARVEST_SCHEDULER === '0') return null;
  const time = /^\d{2}:\d{2}$/.test(process.env.HARVEST_TIME || '')
    ? process.env.HARVEST_TIME : '08:30';
  const [hh, mm] = time.split(':').map(Number);
  const actor = { id: 'system', role: 'platform_admin', org_id: orgId };
  let timer = null;

  const nextDelay = () => {
    const local = new Date(Date.now() + 8 * 3600000); // 视作 UTC+8 墙钟
    const target = new Date(local);
    target.setUTCHours(hh, mm, 0, 0);
    if (target.getTime() <= local.getTime()) target.setUTCDate(target.getUTCDate() + 1);
    return target.getTime() - local.getTime();
  };

  const execute = async (trigger) => {
    try {
      const r = await domain.runDailyHarvest(orgId, { actor });
      const total = r.runs.reduce((s, x) => s + (x.new_count || 0), 0);
      log(`[harvest] ${r.date} ${trigger}: rules=${r.runs.length} new=${total}`);
    } catch (e) {
      log(`[harvest] ${trigger} failed: ${e.message}`);
    }
  };

  const scheduleNext = () => {
    timer = setTimeout(async () => {
      await execute('scheduled');
      scheduleNext();
    }, nextDelay());
    if (timer.unref) timer.unref();
  };
  scheduleNext();

  if (process.env.HARVEST_RUN_ON_START !== '0') {
    const today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
    if (!domain.getLatestBrief(orgId, actor, { date: today })) {
      const t = setTimeout(() => execute('startup-catchup'), 600);
      if (t.unref) t.unref();
    }
  }
  return {
    scheduleTime: time,
    nextRunAt: new Date(Date.now() + nextDelay()).toISOString(),
    stop() { if (timer) clearTimeout(timer); },
  };
}

module.exports = { startDailyHarvestScheduler };
