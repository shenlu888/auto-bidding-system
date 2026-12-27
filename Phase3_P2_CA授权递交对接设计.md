# Phase 3 · P2「合肥优质采 CA 授权递交对接」设计方案（V1.0）

> 对应《Phase1_功能规格说明书》第 9 节「合肥优质采 CA 授权递交对接」与第 6.1 节第 5 级审批、第 7 节 CA 台账。
> 本文是设计稿，不改动运行时代码；确认后按第 9 节分批落地。

## 1. 设计定位与合规边界

### 1.1 一句话目标

把现在「授权人线下递交后补一条二次确认留痕」（`confirmCaSubmission`），升级为**「递交前门禁校验 → 生成标准化递交包 → 授权人本地插 KEY 递交 → 回执回传校验 → 全链路归档」**的完整闭环，同时不越合规红线。

### 1.2 红线（不可突破）

| 红线 | 对设计的约束 |
|---|---|
| CA 介质不云端托管 | 服务端**不保存** CA 证书/私钥/密码，**不代登录、不代签章、不代上传** |
| 授权代理不绕过认证 | 签章与递交必须由授权人本人在装有 CA 驱动的本地终端完成 |
| 逐项目二次确认 | 每个项目独立生成确认凭据 `confirmCode`，一项目一留痕，禁止批量打包递交 |
| 全程审计留痕 | 门禁判定、包生成、二次确认、回执登记、校验归档全部 append-only 写 `audit_logs` |
| 严禁串标造假 | 递交包内容全部取自系统内已冻结/已签发实体并附 SHA-256，禁止手工改价改资质 |

### 1.3 职责边界（核心分工）

```
┌────────────────────────────── 服务端（系统，A/S） ──────────────────────────────┐
│  门禁校验 · 递交包生成(清单+哈希) · 操作指引 · 二次确认留痕 · 回执登记校验 · 归档审计 │
│  ✗ 不托管 CA 证书/私钥  ✗ 不代登录平台  ✗ 不代签章  ✗ 不代上传                    │
└───────────────────────────────────┬────────────────────────────────────────────┘
                                    │ 递交包清单 / 文件哈希 / 回执数据（不含任何密钥）
                                    ▼
┌──────────────────────── 本地授权终端（授权人 + CA KEY，H） ──────────────────────┐
│  核对清单 → 打开合肥优质采 → 插 KEY 登录 → 本地签章加密 → 上传 → 取回执 → 回传登记   │
└──────────────────────────────────────────────────────────────────────────────────┘
```

> 结论：这是**「系统编排 + 人工执行」**的半自动/人工门禁方案，不是爬虫自动递交。合肥优质采的无开放 API、需 KEY 签章的现实，也决定了只能这样设计。

## 2. 前置门禁（递交前必须全绿）

复用已有能力，生成递交包前逐项校验，任一不通过即返回明细并阻断：

| # | 门禁项 | 判定来源 | 对应规格 |
|---|---|---|---|
| 1 | 5 级审批全部通过且未终止（含第 5 级 CA 授权递交确认） | `approvals.steps` | 6.1 |
| 2 | 我方报价单已冻结 | `quotes.status === 'frozen'` | 5 / 6.1 |
| 3 | 标书章节已确认/签发，项目处于 `frozen`/`exported` | `sections`、`projects.status` | 6.1 第 4 级 |
| 4 | 报名已完成、保证金按招标要求已缴 | `registration_ledger` | 第 9 节 |
| 5 | CA 台账对应平台 `active`、有效期内、适用范围覆盖该项目 | `ca_ledger` | 第 7 节 |
| 6 | 递交材料清单齐备且哈希可计算 | `files` + 招标要素 | 3 / 8 |
| 7 | 逐项目二次确认凭据 `confirmCode` 有效且未重复递交 | `ca_submissions` | 6.1 第 5 级 |

新增领域方法：`getSubmissionReadiness(orgId, projectId, actor)`，返回 `{ ready: boolean, checks: [{ key, pass, reason, source }] }`，同时写入一次 `submission_readiness_check` 审计。

## 3. 数据模型（对齐现有工程约定）

沿用 `createEntity`（ID/组织/状态/版本/创建人/更新时间/逻辑删除），新增 2 个集合，扩展 1 个现有集合。

### 3.1 `submission_packets`（递交包 · 新增）

| 字段 | 说明 |
|---|---|
| `id` / `org_id` / `status` / `version` / `created_by` / `created_at` / `updated_at` | 实体通用字段（`prefix: 'spk'`） |
| `project_id`, `project_name` | 关联项目 |
| `approval_id`, `quote_id`, `registration_id`, `ca_ledger_id` | 门禁证据引用 |
| `platform` | 固定「合肥优质采」 |
| `items` | 清单数组：`[{ file_id, name, category, sha256, size, source }]` |
| `manifest_sha256` | 对 `items` 规范化排序后计算的清单指纹，防篡改 |
| `checklist` | 授权人本地操作步骤快照（来自 4.2） |
| `confirm_code` | 逐项目二次确认凭据（脱敏展示） |
| `confirmed_by`, `confirmed_at` | 二次确认留痕 |
| `note` | 备注 |

### 3.2 `submission_receipts`（递交回执 · 新增）

| 字段 | 说明 |
|---|---|
| `id` / 通用字段 | `prefix: 'srt'` |
| `packet_id`, `project_id` | 绑定递交包 |
| `platform_receipt_no` | 平台递交流水号/回执编号 |
| `submitted_at` | 授权人实际递交时间 |
| `receipt_file`, `receipt_sha256` | 回执凭证（截图/回执单）路径与哈希 |
| `packet_manifest_sha256` | 递交时核对的清单指纹，防「包被替换」 |
| `operator_id`, `operator_device`, `compliance_attestation` | 操作人、终端标识、本人本地操作声明 |
| `verified_at`, `verified_by` | 校验归档 |

### 3.3 `ca_submissions`（现有，向后兼容扩展）

保留 `confirmCaSubmission` 全部既有行为，新增可选字段 `packet_id`、`platform`、`receipt_id`，并建立「一个项目至多一个有效递交包 + 一条二次确认」的唯一约束，防重复递交。

### 3.4 状态机（写入 `entity.js`）

```js
submission_packet: {
  preparing: ['ready', 'cancelled'],
  ready:     ['confirmed', 'cancelled'],
  confirmed: ['submitted', 'voided'],   // submitted = 回执已登记
  submitted: ['archived'],
  archived: [],
  cancelled: [],
  voided: [],                          // 递交后作废须单独说明并留痕
},
submission_receipt: {
  registered: ['verified', 'rejected'],
  rejected:   ['registered'],          // 回执不合规可重登
  verified:   [],
},
```

## 4. 关键流程

### 4.1 主链路时序

```mermaid
sequenceDiagram
    participant U as 授权人(H)
    participant S as 系统服务端(A/S)
    participant P as 合肥优质采(本地KEY)
    U->>S: GET /submission-readiness?project_id=
    S-->>U: 门禁全绿 + 证据来源
    U->>S: POST /submission-packets (生成递交包)
    S-->>U: packet_id + items清单 + manifest_sha256 + 操作指引
    U->>S: POST /submission-packets/:id/confirm (confirmCode)
    S-->>U: status=confirmed + 审计留痕
    U->>P: 本地插KEY登录、核对清单、签章加密、上传
    P-->>U: 平台回执编号 + 回执单
    U->>S: POST /submission-packets/:id/receipt (回执回传)
    S->>S: 校验 manifest 指纹 / 唯一性 / 必填项
    S-->>U: status=submitted + 审计留痕
    U->>S: POST /submission-receipts/:id/verify (人工复核归档)
    S-->>U: status=archived
```

### 4.2 操作指引（`checklist` 内容，交授权人本地执行）

1. 核对递交包清单文件名、份数与哈希（与系统一致）。
2. 在本机插入合肥优质采 CA KEY，打开平台并 authenticated 登录。
3. 按招标文件上传已签发标书、已冻结报价表及资格证明材料。
4. 本地完成 CA 签章与加密（**系统全程不接触 KEY 与私钥**）。
5. 保存平台递交回执编号与回执单，回到系统登记回执。
6. 系统比对清单指纹、校验通过后归档留痕。

### 4.3 异常处理

| 场景 | 处理 |
|---|---|
| 门禁未全绿 | 阻断生成包，返回未过项及依据，不允许强推 |
| 重复生成/重复确认 | 幂等键 + 项目唯一约束，返回已存在 `packet_id` |
| 回执编号/凭证缺失 | `INVALID_ARGUMENT` 拒绝登记，状态不变 |
| 回执清单指纹与包不一致 | `INVALID_STATE` 拒绝并记 `rejected` 审计 |
| 递交后需作废 | `confirmed -> voided`，须填作废理由，不可删除原留痕 |

## 5. 接口设计（统一 `/api/v1`，全部幂等）

| 方法 | 路径 | 权限点 | 说明 |
|---|---|---|---|
| GET | `/projects/:id/submission-readiness` | `delivery:read` | 门禁检查清单 |
| POST | `/submission-packets` | `delivery:ca_submit_confirm` | 生成递交包 |
| GET | `/submission-packets` | `delivery:read` | 列表（可按 `project_id` 过滤） |
| GET | `/submission-packets/:id` | `delivery:read` | 详情（清单 + 指引 + 回执） |
| POST | `/submission-packets/:id/confirm` | `delivery:ca_submit_confirm` | 二次确认留痕（内部复用 `confirmCaSubmission` 门禁） |
| POST | `/submission-packets/:id/receipt` | `delivery:ca_submit_confirm` | 回执登记 + 指纹校验 |
| POST | `/submission-receipts/:id/verify` | `delivery:ca_submit_confirm` | 人工复核归档 |

权限复用现有 `delivery:*` / `delivery:ca_submit_confirm`（仅 `bid_lead`/`bid_manager`/`management` 持有），**不新增角色权限**，保持最小改动。

## 6. 落地改动清单

| 文件 | 改动 |
|---|---|
| `packages/domain/src/delivery.js` | 新增 `getSubmissionReadiness`、`createSubmissionPacket`、`confirmSubmissionPacket`、`registerSubmissionReceipt`、`verifySubmissionReceipt`、`listSubmissionPackets`、`getSubmissionPacket`；`confirmCaSubmission` 兼容绑定 `packet_id` |
| `packages/domain/src/entity.js` | 追加 `submission_packet`、`submission_receipt` 状态机 |
| `packages/domain/src/store.js` | `_load()` 追加 `submission_packets`、`submission_receipts` 集合 |
| `apps/api/src/routes.js` | 追加 7 条路由 |
| `apps/web/index.html` / `app.js` / `styles.css` | 「递交与开标」面板内增设递交包子区：门禁清单、包清单与指纹、回执登记与归档状态 |
| `tests/phase3.test.js`（或新增 `tests/phase3_p2.test.js`） | 覆盖门禁阻断、幂等防重、指纹不匹配拒收、权限隔离、审计留痕、HTTP API |
| `scripts/seed.js` | 补 1 个「门禁全绿 → 已生成包 → 已回执归档」演示样本 |

## 7. 分批实施与验收

- **M1（最小闭环，建议先做）**：门禁检查 + 递交包生成 + 二次确认 + 回执登记/校验 + 7 条路由 + 单测。验收：未过门禁无法生成包；同项目无法重复递交；回执指纹不符被拒；全流程审计可查。
- **M2（体验完善）**：Web 递交包面板、清单导出供本地核对、操作指引展示、`seed` 演示样本。
- **M3（可选增强）**：若合肥优质采后续提供开放接口，再以「adapter」形式接入只读状态查询；**即便有 API，签章与递交仍须授权人本地二次确认，不自动化绕过认证**。

## 8. 待确认决策点

1. **递交包文件来源**：现阶段以系统内 `files` 实体的元数据与哈希生成清单（不复制真实标书二进制到包内）；是否需要额外支持导出「本地核对清单（CSV/JSON）」？
2. **回执凭证形态**：接受「平台回执编号 + 回执单文件路径/哈希」登记即可，还是要内嵌预览？
3. **范围**：先按 M1 落地代码，还是 M1+M2 一起交付 Web 面板？
