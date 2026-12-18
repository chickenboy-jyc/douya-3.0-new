# DOUYA 3.0 · 豆芽 CLAW

> 桌面 AI Agent 引擎：**判断在代码里，不在提示词里。**

一个跑在本地的 AI 员工（Electron + React + Node）：给一句话，它自己拆任务、调工具、写文件、做交付。
和「聊天框套壳」的区别是——**能不能动手、现在在哪个阶段、还剩多少执行预算、这一轮到底算不算完成**，
全部由确定性的运行时判定；模型说了不算。

主进程 **108 个模块 / 7.56 万行 JavaScript** · **56 个技能** · **690 条门禁断言**（一条命令跑完）。

```bash
node tests/run_all.js
# → 15 files · 690 pass · 0 fail
```

---

## 为什么要有 3.0

3.0 的引擎层（意图核 → 执行预算 → 阶段预算 → 交付状态门禁 → 质量门）不是加功能，
是把一类已经反复发生的失效**从「提示词劝说」升级成「引擎级硬判据」**：

| 真实发生过的问题 | 3.0 的解法 | 代码 |
|---|---|---|
| 模型写完一段漂亮的总结，自行宣布「已完成」 | 暂停/失败时**扣留**模型草稿，只发运行时生成的中止说明（含工具回执 + 磁盘核对 + 停止原因） | `deliveryStateGate.js` |
| 为了「做彻底」反复截图自检、重复调同一个工具，空转烧预算 | 视觉自检 ≤3 轮；无进展熔断（10 次一窗、连 2 窗）；60 次提醒 / 100 次暂停；10 分钟摘要 / 15 分钟暂停 | `execBudget.js` |
| 前 80% 的预算全花在调研，最后没预算交付 | 四阶段预算 S1=12 / S2=55 / S3=25 / **S4 预留 15 不可借** | `stageBudget.js` |
| 设计任务不问主题色就开工，自己从旧页面扒个颜色就用 | 缺设计 Brief **不放行引擎**；工作区扫到的品牌色只作「候选」，必须确认 | `designBriefGuard.js` |
| 「帮我改一下」把用户的原稿覆盖没了 | 默认写 `V2`；开轮先快照；覆盖必须明确授权；硬覆盖事后可恢复 | `overwriteGuard.js` |
| 对外稿写没依据的数字、把内部话带进正文、公众号里放 Markdown 表格 | 质量门 L1–L5，每条阻断带 `file + line + 原文片段` | `qualityGate.js` |
| 用户说「如果目标不匹配，请直接指出问题」被当成假设句 → 判成聊天、零动作 | 意图判定是一张**规则表**（R0–R7 + 多子句 + 确认语境），返回可审计的 rule 名 | `agentEngineDsh.intentOf` / `resolveTurnIntent` |

---

## 一轮对话要过的闸

```
用户输入
  │
  ├─① 意图判定        intentOf(text) → { intent: work | chat | clarify, rule: R0..R7 }
  │                 单句：R0 否定 / R0b 假设 / R1 征询 / R2 产物+动作+对象 / R3 确认 / R4 直接动作 / R5→clarify / R7 chat
  │                 多子句：正向子句 → R2p / 悬空指代 → R5p；只有否定子句 → R0x
  │
  ├─② 指代与确认       resolveTurnIntent(text, pending)  C0–C4
  │                 「记录讨论对象 ≠ 建立待执行任务」：说「这个方案不错」不建任务；说「按这个做，存成 md」才建
  │
  ├─③ 需求完整性       designBriefGuard：设计任务缺 Brief（主题色/视觉元素）→ 先问、不放行
  │
  ├─④ 引擎主循环（dsh）
  │      tool_call ──▶ execBudget   （次数 / 时间 / 视觉轮次 / 无进展熔断）
  │                └─▶ stageBudget  （S1→S2→S3→S4 迁移 + 子预算 + S4 预留）
  │      text      ──▶ deliveryStateGate（工具前直通；工具后缓冲；终态取走）
  │
  ├─⑤ 交付判定点      qualityGate（L1–L5） + acceptanceChecklist / acceptanceReadings / deliveryProtocol
  │                 + overwriteGuard（写前改道 / 写后恢复）
  │
  └─⑥ 终态输出        delivered（放行正文）
                    paused_budget / paused_stage（扣留正文 → 运行时说明）
                    incomplete / failed …
```

---

## 六个核心机制

### 1. 意图判定：规则表，不是「感觉」

`intentOf(text, ctxHas)` 返回 `{ intent, rule, feats }`——每个判定都带 **rule 名**和**命中的特征位**，可以解释「为什么这样判」。

- 特征提取 9 位：`neg / hypo / inquiry / target / action / dirStrong / dirWeak / produce / confirm / hedge / form`
- 单句 → legacy 判定核 R0–R7（逐行等价旧行为，不误伤）
- 多子句 → `analyzeUtterance` 拆正向子句 / 否定子句，命中 `R2p / R5p / R0x`
- 指代与确认 → `resolveTurnIntent` 的 C0–C4（否定→撤销；点名候选+动作→work；短确认需有候选）

### 2. 执行硬闸 `execBudget.js`

四把独立的闸（互不替代）：

| 闸 | 规则 | 行为 |
|---|---|---|
| 视觉自检 | 完整视觉检查最多 3 轮（每轮 桌面/移动/平板 各 1 张） | 3 轮后再出现 → stop(`visual_rounds`) |
| 无进展熔断 | 每 10 次工具调用结一窗：无文件变化 **且** ≥40% 是重复签名（同工具同参数） | 连续 2 窗 → stop(`no_progress`) |
| 工具次数 | 60 次提醒；100 次暂停等确认 | stop(`tool_budget`) |
| 时间 | 10 分钟阶段摘要；15 分钟暂停等确认 | stop(`time_budget`) |

> 「预算到线 = 暂停并汇报」，既不是「任务完成」也不是「任务失败」。
> 长任务（查询词各不相同的调研）不会被误杀——它没有重复签名。

### 3. 四阶段预算 `stageBudget.js`

阶段由**引擎按工具事件**迁移（模型说一句「进入检查阶段」不算）：

| 阶段 | 名称 | 预算 | 迁移条件 |
|---|---|---|---|
| S1 | 需求理解 | ≤ 12 次（只读） | 遇写/改 → S2；遇检查 → S3 |
| S2 | 方案与执行 | ≤ 55%（55/100） | 遇检查类调用 → S3 |
| S3 | 检查与修改 | ≤ 25%（25/100） | 写回执成功后的下一个非检查调用 → S4 |
| S4 | 最终交付 | 预留 15%（15/100） | — |

- 分母 = 全局 call 闸（100）。**S1–S3 净上限 = 100 − 15 = 85**；S4 的 15 次不可被 S1–S3 借用。
- S1–S3 用尽而任务未进 S4 → 暂停并说明（`stage_budget`）；S3 打满则滚入 S4。
- 阈值全部可配置（`DOUYA_STAGE_LIMITS` JSON）；到线**先提醒**，超软上限只记 over、不立刻停。
- 状态条：`阶段 2/4 · 方案与执行`（聊天轮不显示）。

### 4. 交付状态门禁 `deliveryStateGate.js`

一个流式文本闸门——**不读关键词、不做尾部截断**：

1. 本轮还没有工具调用 → 文字原样流式（聊天不受影响）
2. 出现第一个工具调用 → 进入缓冲；**下一个工具调用**到来时放行上一段（那是过程叙述，后面还有动作）
3. 轮真正结束 → 按运行时终态取走缓冲：
   - `delivered` → 放行（模型正文）
   - `paused_budget` / `paused_stage` → **扣留**（只进 `goal.lastPausedDraft` 审计，不进交付正文）

暂停时用户看到的是运行时生成的 `buildPausedStatement()`：

```
⏸ 本轮已暂停（未完成）：执行暂停：S2 方案与执行 阶段预算到线（S1–S3 合计 85/85 次，S4 预留 15 次未被动用）
这一轮没有交付结果——不是失败，也不是完成，停在这里等你决定。
暂停前模型自己写的那段总结/完成声明（N 字）已拦下，没有作为本轮结果发出；下面只列运行时可核对的事实。
- 执行情况：到线时工具调用 85 次；预算到线后、中止生效前又发出 1 次调用，已一并中止。
- 工具回执：写入成功 2 个文件（a.md、b.md）。
- 磁盘核对（按修改时间）：本轮新建/改动了 3 个文件：a.md、b.md、c.md。
- 阶段预算：S1 需求理解 12 次 / S2 方案与执行 55 次 / S3 检查与修改 18 次；S1–S3 净额上限 85 次已用尽…
- 停止原因：阶段预算到线。
要继续就说「继续」，我接着做；已写出的文件不会丢。
```

> 实测教训（已写进实现）：暂停生效前同一 step 并行发出的写调用**已经落盘**，但回执没等到。
> 只看回执会写成「没有写入」——所以还要按 mtime **扫磁盘**；「回执未到 ≠ 没写」。

### 5. 质量门 `qualityGate.js`

只读裁判，`evaluateGate()` 五层：

| 层 | 判什么 | 例子（code） |
|---|---|---|
| L1 | 交付物在不在、够不够 | `L1_MISSING_ARTIFACT` |
| L2 | 内部话外泄 / 未完成标记 / 自我宣称与实际不符 | `L2_INTERNAL_TALK` `L2_INCOMPLETE` `L2_SELF_REPORT_MISMATCH` |
| L3 | 事实对照品牌事实账本 | `L3_NO_EVIDENCE` `L3_UNVERIFIED_CLAIM` `L3_LEDGER_CONFLICT` `L3_FACT_EXPIRED` |
| L4 | 平台格式（公众号不吃表格/勾选框/分隔线）与元信息 | `L4_FORMAT_TABLE` `L4_META_MISSING_AUTHOR` |
| L5 | 旧稿残留 / 实体冲突 / 残渣文件 | `L5_OLD_DRAFT_ACTIVE` `L5_ENTITY_CONFLICT` |

- 每条阻断都能指到 `file + line + 原文片段`（或明确缺失的字段），不靠关键词猜内容错
- 判的是「用户要求交付什么」：对外成品 → `full` + L4；内部工作文档 → `content`（不是看文件名里有没有「发布」）
- `DOUYA_N49C=0` 可一键回滚

### 6. 覆盖保护 `overwriteGuard.js`

1. **默认不静默覆盖**：目标已存在且未获授权 → 新稿写 `X V2.ext`
2. **覆盖必须明确授权**：用户本轮说了「覆盖原文件 / 改原稿」，或这是本任务自己的必交件
3. **开轮先快照**：工作区文档进内容寻址保管目录，覆盖永远可恢复
4. **硬覆盖可回滚**：模型不听改道指令时，事后按快照恢复旧稿，新内容另存 V2

---

## 目录

```
src/main/          主进程 102 个模块（~7.5 万行）
  agentEngineDsh.js      dsh 引擎主循环（3,087 行）：意图 → 预算 → 工具 → 交付判定
  stageBudget.js         四阶段预算（251 行）
  execBudget.js          执行硬闸（230 行）
  deliveryStateGate.js   交付状态门禁（132 行）
  qualityGate.js         质量门 L1–L5（974 行）
  designBriefGuard.js    设计前置确认（398 行）
  overwriteGuard.js      覆盖保护（304 行）
  intentGate.js          意图 / 交付授权门（1,138 行）
  acceptanceChecklist.js / acceptanceReadings.js / deliveryProtocol.js / evidenceQuality.js  验收与证据
  backend.js             产品主进程（14,103 行）
  …（共 102 个模块：工具协议、技能运行时、记忆、会话审计、授权……
src/shared/        共享契约（工具 schema、证据、运行时）
dist/              预编译前端（renderer + renderer-pet，~7.5 MB）
skills/            56 个技能（docx / excel / ppt / chart / browser-verify / geo-… ）
tests/             15 个门禁单测 · 690 条断言
docs/              架构与门禁补充说明
```

## 快速验证

```bash
node tests/run_all.js                           # 全部：15 files · 690 pass · 0 fail

node tests/n51e_stage_budget.test.js            # 四阶段预算 96 条
node tests/n51d_delivery_state_gate.test.js     # 交付状态门禁 56 条
node tests/n52a_intent.test.js                  # 意图规则 97 条
node tests/n51c_exec_budget.test.js             # 执行预算 39 条
node tests/n51c_design_brief.test.js            # 设计前置确认 46 条
node tests/n51_overwrite_guard.test.js          # 覆盖保护 46 条
node tests/n49c_quality_gate.test.js            # 质量门 56 条
```

- Node ≥ 18；**零第三方依赖**（测试只 `require` 仓库内 `src/` 的模块）
- `n51c_browser_verify.test.js` 会驱动本机 Chrome（CDP）跑截图/滚动用例；没装 Chrome 可跳过
- 单测的期望值先冻结、之后再实现（「判据先冻结，不按结果改期望」）

## 边界（如实写）

- 不含 `node_modules`；不含 `python-runtime`（约 455 MB）与 `dsh-installer`（约 286 MB）——部分 Python 技能与 dsh 二进制运行时不在仓库里
- 前端为预编译产物（`dist/`），前端源码不在本仓库
- 演示用的域名 / 品牌 / 凭证**全部脱敏**为 `*.example.com` 与虚构名（`青禾芽` / `青禾集团` / `示例商城`）；接真实服务需自行配置
- 已知缺口（写在这里，不遮）：部分历史回归用例的期望与现行规则不一致（保留未改）；
  `drain()` 在「用户叫停 / 工具失败 / 门禁阻断 / 目标未完成」四个非正常终态仍会放行模型正文——已登记、待修

## 许可

源码可见许可：学习、评估、二次开发允许；把衍生版当桌面软件发行或做成对外服务不允许。
完整条款见 [LICENSE](LICENSE)。
