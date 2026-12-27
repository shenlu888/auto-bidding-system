# Phase 5 · 每日自动采集、定时展示与参与可行性甄选

> 版本 V1.0 · 2026-12-27 · 零外部依赖 Node.js 模块化单体，沿用 `/api/v1` REST + JSON 文件仓储 + append-only 审计。
> 需求对应：「全功能自动按日扒取区域范围内同类型招标信息并定时展示，通过条件甄选参与可行性」。

## 1. 能力链路

```
采集规则（区域 / 同类型品类 / 平台 / 每日时间 / 甄选条件）
      ↓ 进程内每日调度（默认 08:30 UTC+8，启动补采）
公开招标信息拉取（可插拔采集器）
      ↓ 区域/品类/平台范围过滤 + 广告制作类噪声排除
公告指纹去重（平台|公告编号|来源链接|标题 SHA-256）
      ↓ 新公告入库 → 两层评分卡自动评分 → 进入商机池（collected→scored→pooled）
8 项条件甄选参与可行性（建议参与 / 需人工复核 / 不建议参与）
      ↓ 每日简报快照（brief_sha256 指纹）+ 首屏摘要定时展示
人工决议留痕（确认参与 / 放弃），系统不自动立项
```

## 2. 采集规则

集合 `crawl_rules`，状态机 `active ⇄ paused`。字段：

| 字段 | 含义 |
|---|---|
| `regions` | 区域关键词范围（如 `合肥,安徽`），区域字段包含即命中 |
| `categories` | 同类型品类 key：`material` 广告物料 / `banner` 条幅喷绘写真 / `card` 名片工牌 / `sign` 标牌标识导视 / `print` 数码印刷宣传册 |
| `platforms` | 允许的平台白名单，空为不限；平台梯队沿用 6.5 三层梯队 |
| `schedule_time` | 每日执行时间（UTC+8，默认 `08:30`） |
| `conditions` | 甄选条件：`min_score`(65) / `min_budget`(0) / `max_budget`(0=不限) / `max_tier`(2) / `min_days_to_deadline`(3) |
| `source_url` | 预留公开 JSON 数据源地址，供外部采集器读取 |

规则由 `POST /api/v1/crawl-rules` 新建、`POST /api/v1/crawl-rules/:id/toggle` 启停；未启用规则不参与每日调度。

## 3. 按日自动采集与调度

- 调度器 `apps/api/src/scheduler.js`：进程内 `setTimeout` 计算到下一个每日时间点的间隔，自动执行 `runDailyHarvest`；「日期 + 规则」幂等，同日重复触发跳过，`force=true` 可重跑（不会重复入库）。
- 启动补采：若当日尚无简报，服务启动后自动补跑一次，避免重启错过当日窗口。
- 开关：`HARVEST_SCHEDULER=0` 关闭调度、`HARVEST_RUN_ON_START=0` 关闭启动补采、`HARVEST_TIME=09:15` 改每日时间。
- 手动触发：`POST /api/v1/crawl-runs/trigger`（可带 `date` / `rule_id` / `force`），前端「⛏ 立即采集」按钮。
- 采集批次 `crawl_runs` 状态机 `running → completed / failed`，记录 `fetched / new_count / duplicate_count / filtered_out`、触发方式（`scheduler` / `manual`）、规则快照与审计留痕。

**公开数据源（可插拔）**

- 默认：`data/crawl_sources.json`（由 `node scripts/seed.js` 生成），含 15 条公开公告样例、按 `day_offset` 以 7 天为周期按日轮换，`deadline_offset_days` 动态生成截止日，保证每天有新公告且可重放。用于演示与回放，不代表真实站点已接入。
- 自定义：`domain.setCrawlFetcher(fn)` 注入 `fn(rule, date) -> notices[]`（同步/异步均可），或由外部脚本按 `rule.source_url` 拉取公开 JSON 后注入。公告字段：`title / platform / region / procurement_method / eval_method / budget / deadline / source_url / notice_no`。
- 合规：仅采集公开招标信息，不绕过反爬、不伪造公告、不代登录；`engine` 不持有 CA 介质、不做签章上传。

## 4. 条件甄选参与可行性

`evaluateFeasibility(opp, rule, ctx)` 输出 8 条条件明细（每条含 `passed / actual / expected / level`）：

| 条件 | 级别 | 判定 |
|---|---|---|
| 区域在采集范围内 | 硬 | `region` 命中 `rule.regions` |
| 属于同类型品类 | 硬 | 关键词矩阵命中 `rule.categories` |
| 广告制作类（排除投放/媒体噪声） | 硬 | 命中制作类关键词且未命中排除词 |
| 平台梯队达标 | 软 | `tier ≤ conditions.max_tier` |
| 评分卡达到阈值 | 软 | `score ≥ min_score` |
| 预算在区间内 | 软 | `min_budget ≤ budget ≤ max_budget` |
| 距截止日时间充足 | 软 | 剩余天数 ≥ `min_days_to_deadline`，未知即不通过 |
| 该平台 CA / 准入条件就绪 | 软 | `ca_ledger` 中存在该平台 CA |

结论：任一**硬条件**失败 → `not_recommended`（不建议参与）；仅**软条件**失败 → `review`（需人工复核）；全部通过 → `recommended`（建议参与）。硬条件不合格的公告在采集阶段已被范围过滤，不进入商机池。

结果集合 `feasibility_checks`，状态机 `pending → confirmed / waived`；`POST /api/v1/feasibility-checks/:id/confirm` 记录人工决议（participate / drop）与备注，**只留痕、不自动立项**；已决议不可重复确认。`POST /api/v1/feasibility-checks` 可对任一商机按当前规则重新甄选。

## 5. 定时展示

- `daily_briefs`：按「日期 + 规则」只保留一份，含规则快照、条件快照、抓取/入库/去重/过滤统计、三档甄选清单、`brief_sha256` 内容指纹，口径为**当日累计入库商机**。
- 前端「每日商机简报」面板：当日简报统计卡与三档清单、采集规则配置、按日采集批次、历史简报、甄选结果（逐条条件明细 + 人工决议 / 重甄选）。
- 首屏工作台新增 `DAILY BRIEF` 摘要条、KPI「今日新采 / 待甄选」、待办「待甄选参与可行性」与快捷入口；前端 `setInterval` **每 60 秒自动刷新**简报与摘要，无需人工刷新。

## 6. API 清单（统一前缀 `/api/v1`）

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | `/harvest/config` | 关键词矩阵、品类标签、平台梯队、默认条件、调度时间与开关 |
| GET / POST | `/crawl-rules` | 规则列表 / 新建或更新 |
| POST | `/crawl-rules/:id/toggle` | 启用 / 停用规则 |
| POST | `/crawl-runs/trigger` | 触发按日采集（异步） |
| GET | `/crawl-runs?date=` | 采集批次列表 |
| GET | `/daily-briefs/latest?date=` | 最新（或指定日期）简报 |
| GET | `/daily-briefs` | 历史简报列表 |
| GET | `/feasibility-checks?verdict=&status=` | 甄选结果（按结论 / 状态筛选） |
| POST | `/feasibility-checks` | 对商机重新甄选 |
| POST | `/feasibility-checks/:id/confirm` | 人工决议 |

权限：`harvest:read / write / evaluate / run / confirm`；`bid_lead`、`bid_manager` 拥有 `harvest:*`，商务负责人可读/甄选/触发，管理层可读/决议，只读角色仅可查看。`DomainService._bootstrap` 会在旧数据上自动补齐新增权限与集合。

## 7. 验收结果

- 全量自动化测试 **41/41 通过**（新增 `tests/phase5_harvest.test.js` 8 组：纯函数、去重/过滤/评分/甄选/简报、幂等、采集器注入与权限隔离、调度器、HTTP 端到端）。
- 前端语法 0 错、20 导航 ↔ 20 面板、183 DOM id、JS 引用零缺失；按前端真实 GET 路径 **36/36 接口 200**。
- 演示数据：当日抓取 5 条 → 新入库 3 / 去重 1 / 过滤 1；简报「建议参与 3」；甄选库三档齐全（建议参与 3 / 需人工复核 1 / 不建议参与 1）。
- 浏览器实机验证：首屏简报摘要、新面板渲染、立即采集、结论筛选均正常。

## 8. 后续演进

- 接入真实公开数据源采集器（各平台公告列表 JSON/HTML 解析 + 限频 + 字段映射）。
- 简报推送到企业微信 / 邮件；甄选结论联动立项与 5 级审批流。
- 条件权重可配置化、按历史中标结果回放校准甄选阈值。
