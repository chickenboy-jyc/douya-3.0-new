# 门禁清单（Gates）

> 这一页把「3.0 把哪些判断搬进了确定性代码」一次说清。
> 每一条都对应一个模块、一个返回结构、一组单测断言。

---

## 总表

| # | 门禁 | 模块 | 一句话 | 单测 |
|---|---|---|---|---|
| 1 | 意图判定 | `agentEngineDsh.js`（`intentOf` / `analyzeUtterance` / `resolveTurnIntent`） | 这是聊天还是派活？靠规则表，不靠模型 | `n52a_intent.test.js` 97 条 |
| 2 | 执行硬闸 | `execBudget.js` | 次数 / 时间 / 视觉轮次 / 无进展——四道互不替代的闸 | `n51c_exec_budget.test.js` 39 条 |
| 3 | 四阶段预算 | `stageBudget.js` | S1–S4 分配 + **S4 预留不可借** | `n51e_stage_budget.test.js` 96 条 |
| 4 | 交付状态门禁 | `deliveryStateGate.js` | 暂停时扣留模型正文，只发运行时说明 | `n51d_delivery_state_gate.test.js` 56 条 |
| 5 | 质量门 | `qualityGate.js` | L1–L5 五层只读裁判 | `n49c_quality_gate.test.js` 56 条、`n49f_gate_rules.test.js` 49 条 |
| 6 | 设计前置确认 | `designBriefGuard.js` | 缺 Brief 不放行 | `n51c_design_brief.test.js` 46 条 |
| 7 | 覆盖保护 | `overwriteGuard.js` | 不静默覆盖、可恢复 | `n51_overwrite_guard.test.js` 46 条 |
| 8 | 执行状态可信度 | `agentEngineDsh.js`（`describeWriteState` / `describeFailure`） | 没写成不许说写成 | `n49b_write_state.test.js` 44 条 |
| 9 | 初始化配置闭环 | `initWizard.js` | 探活 / 写配置 / 归一化网关地址 | `init_wizard.test.js` 54 条 |
| 10 | 运营支路（8 层 / 6 项 / 设计模具） | `agentEngineDsh.js`（`buildOpsAuxBlocks` / `designAuxBlock`） | 只有设计任务注入设计块 | `n51b_ops_blocks.test.js` 22 条 |
| 11 | 门禁展示折叠 | `qualityGate` + 前端 | 门禁未通过折叠成标题 | `n51_gate_fold.test.js` 12 条 |
| 12 | 设置项去重 | `initWizard` / 后端 | 同一设置只有一个来源 | `n50b_dedup.test.js` 19 条 |
| 13 | 人设 / 提示词边界 | `douyaPersonaDsh.js` | 该吐的槽要吐，该让的场要收 | `n50_p13_persona.test.js` 38 条 |
| 14 | browser-verify 技能 | `skills/browser-verify` | 页面不增长 / 不导航走（截图留证） | `n51c_browser_verify.test.js` 16 条 |

---

## 1. 意图判定

**返回结构**（可审计）：

```js
intentOf('如果目标与预算不匹配，请直接指出问题') →
  { intent: 'chat', rule: 'R0b', feats: { hypo: true, target: true, action: true, dirStrong: true, ... } }
```

- `rule` 是命中的规则名：`R0` 否定 / `R0b` 假设 / `R1` 征询 / `R2` 产物+动作+对象 / `R3` 确认 / `R4` 直接动作 / `R5` clarify / `R7` chat / `R1x` `R0x` `R2p` `R5p` 多子句分支 / `C0–C4` 上下文续轮
- 判定顺序固定（见 `docs/ARCHITECTURE.md` §3）；单句路径与旧行为逐行等价，不误伤
- 多子句时 `analyzeUtterance` 拆正向/否定子句：否定子句不会把整句拖进 chat，但也没有正向子句时 → `R0x`

**两条硬纪律**：

1. **假设句 / 征询句不能因为带个「请」就成了派活**（`E15`：`如果按你说的方案改好，会不会更适合公众号？` = chat）
2. **记录讨论对象 ≠ 建立待执行任务**（`resolveTurnIntent` 需要 `hasCand` 才认短确认）

---

## 2. 执行硬闸（`execBudget.js`）

| 闸 | 触发条件 | stop reason | over 记录 |
|---|---|---|---|
| 视觉自检 | 完整视觉检查 > 3 轮 | `visual_rounds` | — |
| 无进展熔断 | 连续 2 窗（每窗 10 次调用）：无文件变化且 ≥40% 重复签名 | `no_progress` | — |
| 工具次数 | 达 100 次 | `tool_budget` | 有（到线后、abort 生效前又发出的调用） |
| 时间 | 达 15 分钟 | `time_budget` | — |

- 60 次 / 10 分钟只**提醒**（notice 一次）
- 「预算到线 = 暂停并汇报」，不叫完成也不叫失败
- `snapshot()` 返回 `{ tools, overrun, visualRounds, strike, pauses, usedMs, ... }`，写入 `goal.execution`

---

## 3. 四阶段预算（`stageBudget.js`）

### 3.1 数值

| 项 | 值（默认） | 可配 |
|---|---|---|
| 分母 | `toolPause` = 100 | `DOUYA_EXEC_LIMITS` |
| S1 | 12（绝对次数，只读阶段） | `understand` |
| S2 | 55%（=55） | `exec` |
| S3 | 25%（=25） | `check` |
| S4 预留 | 15%（=15） | `reserve` |
| 净额 `netCap` | 100 − 15 = 85 | 自动 |
| `reserveMinCalls` | 1 | 配 |
| `clarifyRounds` | 2 | 配（单轮内计数） |

### 3.2 规则

1. **S1–S3 净额 85 是硬约束**：`used123 >= netCap` 时——
   - 当前在 S3 → 滚入 S4（`stageChanged` → 发 phase）
   - 当前在 S1/S2 → `stop('calls')`
2. **S4 预留只认 `stage === 'S4'`**：`S4` 计数直接 `used.S4++`，不参与 `used123`
3. **软上限不是硬停**：`u > cap` → `over[stage] = true`；`u >= cap` → 每阶段一次 notice
4. **阶段迁移是纯规则的**（见 ARCHITECTURE §5 表）；模型自报不算
5. **`markWriteOk()` 只在 S3 有效**：置 `writeOkPending = true`，`onToolCall` 结束时清零
6. **停止信息**：`stop()` 产出 `label` / `notice` / `stageInfo`，供 `buildPausedStatement` 与状态说明使用

### 3.3 实测轨迹（默认参数）

```
S1 12  →  S2 55  →  S3 18  →  S4 15   （= 100 = toolPause）
```

S1 12 + S2 55 用满时 S3 只剩 18（不是 25）；S2 净额耗尽而没进 S4 → `stage_budget` 停，S4 仍是 0。

### 3.4 状态条

`snapshot().label`：`阶段 1/4 · 需求理解` / `阶段 2/4 · 方案与执行` / `阶段 3/4 · 检查与修改` / `阶段 4/4 · 最终交付`
（引擎在 `stageChanged` 时发 `{type:'phase', phase:'running', label}`；聊天轮不带 stage 字段）

---

## 4. 交付状态门禁（`deliveryStateGate.js`）

### 4.1 六态

| 终态 | 正文处理原则 |
|---|---|
| 正常完成 `delivered` | 放行最终正文，标 delivered |
| 预算暂停 `paused_budget` / `paused_stage` | **扣留**最终总结，只发运行时说明 |
| 用户叫停 | 可给停止前内容，但必须标明未完成 |
| 工具执行失败 | 不能直接放行未经验证的完成声明 |
| 质量门禁阻断 | 不能把被阻断的成果当已交付结果 |
| 目标未完成 | 可交付部分成果，但必须标 incomplete |

> 3.0 实现的是前两行（流式闸门 + 运行时说明）；后四行是已登记的待修缺口（`drain()` 仍放行）。

### 4.2 流式闸门（`createTextGate`）

- `onText(t)`：不在缓冲态 → 直通；在缓冲态 → 只进 `buf`
- `onToolCall()`：放行 `buf`（上一段过程叙述），进入缓冲态
- `take(state)`：`isPausedState(state)` → `{ delivered:'', withheld }`；否则 `{ delivered: buf }`
- `drain()`：异常兜底放行

### 4.3 暂停说明 `buildPausedStatement`

字段：`label / reason / receipts[] / tools / overrun / withheldChars / diskFiles[] / diskScanned / stageInfo`
输出段落：标题 → 「这一轮没有交付结果，不是失败也不是完成」→ 被扣留字数 → 执行情况 → 工具回执 → 磁盘核对 → 阶段预算 → 停止原因 → 怎么继续

---

## 5. 质量门（`qualityGate.js`）

| 层 | 名称 | 典型 code |
|---|---|---|
| L1 | 交付物 | `L1_MISSING_ARTIFACT` |
| L2 | 内容纪律 | `L2_INTERNAL_TALK`、`L2_INCOMPLETE`、`L2_PENDING_CONFIRM`、`L2_PENDING_RISK_FACT`、`L2_SELF_REPORT_MISMATCH`、`L2_MISSING_SECTION` |
| L3 | 事实与证据 | `L3_NO_EVIDENCE`、`L3_UNVERIFIED_CLAIM`、`L3_NO_SOURCE_NUMBER`、`L3_LEDGER_CONFLICT`、`L3_FACT_EXPIRED`、`L3_FACT_STALE`、`L3_CHANNEL_NOT_ALLOWED`、`L3_FORBIDDEN_FACT`、`L3_LABEL_ONLY_UNQUALIFIED`、`L3_SOURCE_NOT_PRIMARY`、`L3_NO_VERIFIED_AT`、`L3_NO_VALIDITY`、`L3_LEDGER_INVALID`、`L3_LEDGER_UNAVAILABLE` |
| L4 | 平台格式与元信息 | `L4_FORMAT_*`（表格/勾选框/分隔线/H4）、`L4_META_MISSING_*`（作者/更新时间/官网域名）、`L4_RULES_UNAVAILABLE` |
| L5 | 一致性与残渣 | `L5_OLD_DRAFT_ACTIVE`、`L5_ENTITY_CONFLICT`、`L5_SCHEMA_CONFLICT`、`L5_STALE_SCHEMA`、`L5_TEMP_ARTIFACTS` |

- **只读**：只读文件、算结论，不改稿、不跑子进程
- **阻断必须有证据**：每条 item 带 `file + line + 原文片段`（或缺失字段）
- **L2 内的 `L2_PENDING_CONFIRM` 默认 advisory**（不阻断）；对外稿 / 用户要定稿 / 同句带高风险事实时才阻断（`L2_PENDING_RISK_FACT`）
- **R-1 交付物性质**：按「用户要求交付什么」判 `full` / `content`（不是看文件名里有没有"发布"）
- 回滚：`DOUYA_N49C=0` → `level:'none'`，`gateCalls` 归零

---

## 6. 设计前置确认（`designBriefGuard.js`）

- 必须确认的两项（硬）：① 主题色 ② 视觉元素（LOGO / 插画 / 产品图 / 主视觉参考 / 有无素材）
- 可上下文补充的：参考风格 / 页面场景 / 内容主题
- **工作区扫到的颜色只作候选**，不是授权（必须用户确认）
- 「沿用上次确认的品牌规范」→ 继承 `design-briefs.json` 里已确认的 Brief
- chat 轮不触发
- 连续两次拿不到答案 → 按默认品牌视觉开工，标 `defaultsByEngine`（交付说明必须写"默认假设"）
- 状态：`goal.designBrief = { status:'pending'|'confirmed', askCount, kinds:['web'...], goalSig, candidates:[...] }`
- 测试：`n51c_design_brief.test.js`（含静态接线断言）

---

## 7. 覆盖保护（`overwriteGuard.js`）

| 规则 | 行为 |
|---|---|
| ① 不静默覆盖 | 目标存在且未授权 → 新稿写 `X V2.ext` |
| ② 覆盖需授权 | 用户本轮说「覆盖原文件 / 改原稿 …」或这是本任务自己的必交件 |
| ③ 开轮快照 | 工作区文档进内容寻址保管目录（内容寻址 blob） |
| ④ 硬覆盖可恢复 | 模型不听改道 → 事后按快照恢复旧稿，新内容另存 V2 |

跳过目录：`node_modules`、`dist`、`.git`、`build`、`out`、`release`；`MAX_BYTES 3MB`、`MAX_FILES 4000`。

---

## 8. 执行状态可信度（`describeWriteState` / `describeFailure`）

- 三个不同的事实，不能混：「工具调用成功」「工具返回成功」「文件实际写入」
- 状态：`none / pending / ok / failed`；`ok` 还必须 `exists === true`（磁盘上真的有这个文件）
- 失败归因文案：超时、未写、部分写……（`describeFailure`）

---

## 9. 其它

- **initWizard**：首次启动的配置闭环（探测 → 写 config → 归一化网关地址：`/v1` 结尾、`/chat/completions` 双拼去重）
- **ops 支路（`buildOpsAuxBlocks` / `designAuxBlock` / `opsResearchBlock` / `activityNeedOf`）**：只有对应类型的任务才注入对应块（调研 8 层、活动前置 6 项、设计模具 P1…）
- **gateTier / riskGate**：该不该打扰用户、危险命令直接拦
- **acceptanceChecklist / acceptanceReadings / deliveryProtocol / evidenceQuality**：见 `docs/ARCHITECTURE.md` §7
