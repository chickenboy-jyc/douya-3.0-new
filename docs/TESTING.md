# 测试说明

```bash
node tests/run_all.js
```

```
✓ init_wizard.test.js                 54 pass / 0 fail
✓ n49b_write_state.test.js            44 pass / 0 fail
✓ n49c_quality_gate.test.js           56 pass / 0 fail
✓ n49f_gate_rules.test.js             49 pass / 0 fail
✓ n50_p13_persona.test.js             38 pass / 0 fail
✓ n50b_dedup.test.js                  19 pass / 0 fail
✓ n51_gate_fold.test.js               12 pass / 0 fail
✓ n51_overwrite_guard.test.js         46 pass / 0 fail
✓ n51b_ops_blocks.test.js             22 pass / 0 fail
✓ n51c_browser_verify.test.js         16 pass / 0 fail
✓ n51c_design_brief.test.js           46 pass / 0 fail
✓ n51c_exec_budget.test.js            39 pass / 0 fail
✓ n51d_delivery_state_gate.test.js    56 pass / 0 fail
✓ n52a_intent.test.js                 97 pass / 0 fail
✓ n53_activity_brief.test.js          44 pass / 0 fail
✓ n54_memory_scope.test.js            15 pass / 0 fail
────────────────────────────────────────────────────────────
16 files · 653 pass · 0 fail
```

- Node ≥ 18；**零第三方依赖**——测试只 `require` 仓库内 `src/` 的模块
- 测试是「跑完即打印」：末行 `pass=N fail=M`；失败项逐条打印名字与原因
- 单跑一个：`node tests/n51c_exec_budget.test.js`

---

## 每个文件测什么

| 文件 | 断言 | 测什么 |
|---|---:|---|
| `n52a_intent.test.js` | 97 | 意图判定：特征提取、R0–R7、多子句（R0x/R2p/R5p）、上下文确认 C0–C4；A/B/C/X/G/D/E/F 分组用例 |
| `n53_activity_brief.test.js` | 44 | 活动前置确认：形态识别、ask/confirm/engine-default 状态机（换话题/改口/过期/chat 轮不追）、hedge 正反例、源码接线 |
| `n54_memory_scope.test.js` | 15 | 记忆按账号独立：中文名账号不同段（不再塌进 owner 桶）、与产物目录同段、A 写的 B 读不到、注入摘要不串号、旧共享桶不命中 |
| `n51d_delivery_state_gate.test.js` | 56 | 交付状态门禁：流式闸门三态（直通/缓冲/放行）、暂停扣留、`buildPausedStatement` 字段、`acceptance_state: 'paused_budget'` 静态接线、磁盘核对文案 |
| `n51c_exec_budget.test.js` | 39 | 执行预算：视角识别（桌面/移动/平板）、视觉轮次、无进展熔断（窗口/重复签名/strikes）、次数与时间闸、`snapshot` |
| `n51c_design_brief.test.js` | 46 | 设计前置确认：缺 Brief 不放行、候选色不当授权、继承已确认 Brief、chat 不触发、`defaultsByEngine` |
| `n51_overwrite_guard.test.js` | 46 | 覆盖保护：V2 改道、授权覆盖、快照恢复、硬覆盖回滚 |
| `n49c_quality_gate.test.js` | 56 | 质量门 L1–L5：只读、证据定位（file+line）、advisory vs blocking、格式层、回滚开关 |
| `n49f_gate_rules.test.js` | 49 | 门禁校验标准 R-1（交付物性质）与 R-2（未完成/待确认标记）、`DOUYA_N49F=0` 回滚 |
| `n49b_write_state.test.js` | 44 | 执行状态可信度：`describeWriteState` 三态、`describeFailure`、`isWriteToolTitle`、路径提示 |
| `n51b_ops_blocks.test.js` | 22 | 运营支路：只有对应任务注入对应块；playbook 技能内容版本 |
| `n51_gate_fold.test.js` | 12 | 门禁展示折叠：标题拼装与样式 |
| `n51c_browser_verify.test.js` | 16 | `skills/browser-verify`：截图、滚动不涨页、不导航走（驱动本机 Chrome / CDP） |
| `n50_p13_persona.test.js` | 38 | 人设与提示词边界 |
| `n50b_dedup.test.js` | 19 | 设置项去重；短确认（「先别写，我再想想」→ chat/C0） |
| `init_wizard.test.js` | 54 | 初始化：探活、写配置、地址归一化（`/v1`、`/chat/completions` 去重）、空文件容错 |

---

## 测试写法

```js
let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra ? ' → ' + extra : '')); }
};

ok('F3', '待确认 + 高风险事实（价格）· 内部草稿 → 不再阻断，降为建议项 L2_PENDING_CONFIRM', ...);

console.log('[RESULT] pass=' + pass + ' fail=' + fail);
process.exit(fail ? 1 : 0);
```

三类断言：

1. **行为断言**：调纯函数 / 模块，断言返回值（绝大多数）
2. **静态接线断言**：读 `src/main/*.js` 源码文本，断言某些调用/字段真的接在了正确位置
   （例：`acceptance_state: 'paused_budget'` 在 paused 分支里；`textGate.take('paused_budget')` 在暂停扣留分支里）
   —— 防「重构把线弄断了但行为测试仍绿」
3. **注入夹具**：临时目录写文件（`fixtures/n49c/_tmp/...`），跑完清理

## 夹具

```
tests/fixtures/
  appdata/            appdata 夹具（brand-facts / platformRules），给质量门与门禁判定用
  n49c/geo-clean/     合规样稿（F-轨：全层 pass → 可宣布完成）
  n49c/_tmp/          运行期临时目录（可删）
tests/_n52a2_cleanup/  门禁复跑用的样例文档
tests/_n52a1b_cleanup/
```

> 所有夹具里的品牌 / 域名均为虚构示例（`青禾芽` / `青禾集团` / `*.example.com`），与真实业务无关。

## 怎么加一条新断言

1. 在对应 `.test.js` 里加 `ok('X1', '一句话说清期望', cond, extra)`；
2. 新门禁就新建 `xxx.test.js`，文件名以 `.test.js` 结尾（`run_all.js` 自动收）；
3. 期望值先写死再实现——**不为了通过改旧期望**（产品裁定改了判据时，改期望要写明裁定依据，例：n49f F3 按 N-4 裁定把「内部草稿待确认 + 价格」从阻断改为 advisory）。
