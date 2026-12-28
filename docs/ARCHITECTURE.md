# 架构说明

> 一句话：**模型负责生成，代码负责判定。**
> 所有"能不能动手 / 做没做完 / 做得合不合格"的判断都有确定性的模块与单测；提示词只负责让模型少犯错，不负责兜底。

---

## 1. 分层

```
┌──────────────────────────────────────────────────────────────┐
│ 渲染层  dist/renderer（React，预编译）  +  dist/renderer-pet  │
├──────────────────────────────────────────────────────────────┤
│ 产品主进程  src/main/main.js（窗口 / 托盘 / IPC / 更新）       │
│             src/main/backend.js（产品后端 · 14,102 行）        │
├──────────────────────────────────────────────────────────────┤
│ 引擎层  agentEngineDsh.js（3,212 行）                          │
│   ├── 意图核        intentOf / analyzeUtterance / resolveTurnIntent │
│   ├── 需求完整性    designBriefGuard                          │
│   ├── 活动前置确认  activityBriefGuard                        │
│   ├── 执行硬闸      execBudget                                │
│   ├── 交付状态门禁  deliveryStateGate                         │
│   └── 工具循环      toolProtocol / dshClient / dshHub         │
├──────────────────────────────────────────────────────────────┤
│ 判定层（只读裁判）                                             │
│   qualityGate（L1–L5） · acceptanceChecklist ·                │
│   acceptanceReadings · deliveryProtocol · evidenceQuality ·  │
│   riskGate · gateTier · contentClaimGuard · refuteScope      │
├──────────────────────────────────────────────────────────────┤
│ 保障层  overwriteGuard · artifactCustody · projectLedger ·    │
│         repeatLedger · memorySecretGate · license/           │
├──────────────────────────────────────────────────────────────┤
│ 能力层  skills/（56 个） · skills.js · connectors.js ·        │
│         mcpStdioClient · lazyTools · webSearchProviders      │
└──────────────────────────────────────────────────────────────┘
```

---

## 2. 一轮对话的数据流

1. **入口**：`main.js` → IPC → `backend.js` / `agentEngineDsh.js`
2. **意图**：`intentOf(text, ctxHas)` → `{ intent, rule, feats }`
   - `intent === 'chat'` → 走对话（不建 task-goal，不动工作区）
   - `intent === 'clarify'` → 反问（把待确认对象写进 `task-pending.json`）
   - `intent === 'work'` → 建 `task-goal`（`task-goals.json`），进入引擎循环
3. **需求完整性**（设计类任务）：`designBriefGuard` 检查 `goal.designBrief` 是否存在且确认
3b. **活动前置确认**（活动类任务）：`activityBriefGuard` 缺「交付形态」→ 引擎直接问 3 项（形态 / 给谁看谁执行 / 与上次关系），回一行即确认
4. **引擎循环**（每轮）：
   - `tool_call` → 先喂 `execBudget.onToolCall`；返回 stop → `abort`
   - 定时器（20s）→ `execBudget.tick(now)`（时间维度预算 + 上下文摘要）
   - 文本 → `deliveryStateGate.createTextGate()`：
     - 无工具调用：直通
     - 首个工具调用后：缓冲；下一个工具调用放行上一段
5. **交付判定点**（一轮到底）：
   - `qualityGate.evaluateGate(...)`（L1–L5）
   - `acceptanceChecklist` / `acceptanceReadings`（条目化验收 + 机器读数）
   - `deliveryProtocol`（对用户可见的结果语句判定）
   - `overwriteGuard`（写前改道 / 写后恢复）
6. **终态**：
   - `delivered` → `textGate.take('delivered')` 放行正文
   - `paused_budget` → `take('paused_budget')` 扣留 → `buildPausedStatement()` 生成运行时说明
   - 其他终态（`incomplete` / `failed` …）

> 状态文件（位于用户数据目录，不进本仓库）：
> `task-goals.json`、`task-pending.json`、`design-briefs.json`、`deliverables.json`、`memory/`、`repeat-attempts/`、`overwrite-guard/`

---

## 3. 意图核（agentEngineDsh 内）

```js
intentOf(text, ctxHas) → { intent: 'work' | 'chat' | 'clarify', rule, feats }
```

**特征提取** `extractIntentFeatures(text)`（9 类布尔位）：

| 位 | 含义 | 例 |
|---|---|---|
| `neg` | 否定 / 暂缓 / 条件式 | 「先别写」「不要写成…」 |
| `hypo` | 假设 / 条件 | 「如果…」「要不要更…」 |
| `inquiry` | 征询 | 「你觉得…」「是否…」 |
| `target` | 有操作对象 | 「报告」「方案」「这份」 |
| `action` | 有动作 | 「写」「改」「整理」 |
| `dirStrong` | 强指令 | 「帮我」「直接」「把它」 |
| `dirWeak` | 弱指令 | 「行吗」「可以吗」 |
| `produce` | 产出承诺 | 「保存为」「写成 md」 |
| `confirm` | 确认语（句首） | 「好的，」「就这样」 |
| `hedge` | 含糊口吻 | 「差不多就行」 |
| `form` | 句式 | `question` / `imperative` / `statement` |

**判定核**（`n49aLegacyDecide(feats)`，单句逐行等价）：

| 顺序 | 条件 | 结果 |
|---|---|---|
| 1 | `neg` | chat / `R0` |
| 2 | `hypo` | chat / `R0b` |
| 3 | `inquiry && !confirm` | clarify / `R1x`（同时 dirStrong+produce+action+target）否则 chat / `R1` |
| 4 | `(produce \|\| dirStrong) && action && target` | work / `R2` |
| 5 | `confirm && (action \|\| dirStrong) && target` | work / `R3` |
| 6 | `action && target && form!=='question' && !hedge && !dirWeak` | work / `R4` |
| 7 | `action && target` | clarify / `R5` |
| 8 | 其余 | chat / `R7` |

**多子句**（`analyzeUtterance` → `splitClauses`）：把句子拆成正向子句 / 否定子句
- 有正向子句且成立 → 子句里再走判定核；legacy 判定不是 work 时记 `R2p`
- 只有否定子句 → `R0`（与旧快照一致）或 `R0x`
- 悬空的指代（只有对象名，没有可挂靠上下文）→ clarify / `R5p`

**指代与确认** `resolveTurnIntent(text, pending, now, key)`：
- `C0` 否定 → chat 并撤销 pending
- `C1` 点名候选 + 动作 → work
- `C2` 点名候选 + 确认 → 需要 `hasCand`
- `C3` 短确认 → 需要 `hasCand` 且是"开始类"
- `C4` 其他

**一条纪律**：**「记录讨论对象 ≠ 建立待执行任务」** —— 记住某段讨论，不等于建了 task-goal。

---

## 4. 执行预算 `execBudget.js`

```js
const DEFAULTS = {
  toolNotice: 60,     // 第 60 次调用提醒
  toolPause: 100,     // 第 100 次调用暂停等确认
  minNotice: 10,      // 第 10 分钟出阶段摘要
  minPause: 15,       // 第 15 分钟暂停等确认
  visualRounds: 3,    // 完整视觉检查轮次上限
  noProgressWindow: 10,  // 每 10 次调用结算一窗
  noProgressStrikes: 2,  // 连续 2 窗无进展 → 停
};
```

三个旋钮互不替代：
1. **视觉自检专用上限**：一次"完整视觉检查" = 桌面/移动/平板各 1 张截图，最多 3 轮；到 3 轮后**再出现**视觉检查调用 → stop(`visual_rounds`)
2. **无进展熔断**：每 10 次工具调用一窗——有成功写回执且文件真的变了（mtime/size）→ 有进展（清零）；无文件变化且窗口内 ≥40% 是重复签名调用（同工具+同参数）→ strikes+1；连续 2 窗 → stop(`no_progress`)
3. **全任务预算**：60 提醒 / 100 暂停；10 分钟摘要 / 15 分钟暂停

配置：`DOUYA_EXEC_LIMITS` 环境变量（JSON）可覆盖任意数值，用于校准与测试。

---

## 5. 交付状态门禁 `deliveryStateGate.js`

`createTextGate()`：

| 步骤 | 行为 |
|---|---|
| 无工具调用时 `onText` | 直通 `{flush: text}`（聊天不受影响） |
| 第一次 `onToolCall()` | 放行已缓冲的、进入缓冲态（之后文本只进 `buf`） |
| 下一次 `onToolCall()` | 放行上一段（过程叙述） |
| 轮结束 `take(state)` | `delivered` → `{delivered: buf}`；`String(state)==='paused_budget'` → `{delivered:'', withheld: buf}` |
| 异常兜底 `drain()` | 放行缓冲（不丢已写文本） |

暂停时由运行时输出 `buildPausedStatement({label, reason, receipts, tools, overrun, withheldChars, diskFiles, diskScanned})`：
- 到线次数、超发（overrun）次数
- 工具回执：写入成功/失败（文件名）
- 磁盘核对：按 mtime 扫描出的本轮新建/改动文件（回执未到 ≠ 没写）
- 停止原因、「要继续就说继续」
- 被扣留草稿 **只** 留在 `goal.lastPausedDraft` 与日志里（审计用）

---

## 6. 其它保障

| 模块 | 一件事 |
|---|---|
| `qualityGate.js` | 五层只读裁判（L1 交付物 / L2 内部话·未完成标记 / L3 事实账本 / L4 平台格式 / L5 旧稿残留） |
| `designBriefGuard.js` | 设计类任务缺 Brief（主题色 + 视觉元素）→ 不放行；工作区色只作候选 |
| `activityBriefGuard.js` | 活动类任务没说「交付形态」→ 先问 3 项（各带默认）；问两次不答按默认开工并标 engine-default |
| `overwriteGuard.js` | 不静默覆盖；授权才覆盖；开轮快照；硬覆盖可恢复 |
| `artifactCustody.js` | 内容寻址的产物保管库（跨轮产物可回溯 / 可恢复） |
| `riskGate.js` | 危险命令（`rm -rf`、`chmod -R 777`、改验收脚本本身…）直接拦 |
| `gateTier.js` | 「这一轮该不该打扰用户」的分级判据 |
| `contentClaimGuard.js` | 产物正文的「断言必须有来源」 |
| `acceptanceChecklist.js` / `acceptanceReadings.js` | 验收条目 + 从文件系统直接读出来的机器读数（不交给"觉得"） |
| `deliveryProtocol.js` | 收尾语句（「已完成，剩下的你可以自己处理」这类）在交付前被拦下 |
| `evidenceQuality.js` | 什么算「证据」的唯一判据 |
| `memorySecretGate.js` | 记忆写入的密钥/口令过滤 |
| `projectLedger.js` / `repeatLedger.js` | 项目账本 / 重复执行账本（同一个检查反复跑不算进展） |
| `intentGate.js` | 交付授权门（0.21.x 既有模块，仍在使用） |

---

## 7. 测试哲学

- **判据先冻结，再实现**：期望值写在测试里先定，实现完了跑测试；不为通过去改期望。
- **每个断言都点名**：`ok('F3', '待确认 + 高风险事实（价格）· 内部草稿 → 不再阻断', ...)`，失败信息给人看。
- **静态断言也用**：有些"接线"是源码静态检查（例：`acceptance_state: 'paused_budget'` 在暂停扣留分支里、`textGate.take('paused_budget')` 在同一分支被调用），防止重构时线掉了但测试仍绿。
- 详见 `docs/TESTING.md` 与 `docs/GATES.md`。
