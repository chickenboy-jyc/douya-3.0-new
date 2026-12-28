// _n51b_unit.js —— new51b ③④⑤ 运营能力线单元测试（纯函数 + 源码静态，不跑模型不写盘）
// 用法：node _n51b_unit.js
const fs = require('fs');
const path = require('path');
const SRC = path.join(__dirname, '..', 'src', 'main');
const E = require(path.join(SRC, 'agentEngineDsh.js'));
const engSrc = fs.readFileSync(path.join(SRC, 'agentEngineDsh.js'), 'utf8');
let pass = 0, fail = 0;
function ok(id, name, cond, extra) {
  if (cond) { pass++; console.log('PASS ' + id + ' ' + name); }
  else { fail++; console.log('FAIL ' + id + ' ' + name + (extra !== undefined ? ' | ' + String(extra).slice(0, 260) : '')); }
}

/* ===== ③ 运营调研框架 ===== */
const ops = E.opsResearchBlock();
const OPS_WORDS = ['企业及业务', '商城及采购产品', 'SEO 与 GEO', '应用分发', '行业媒体与评估', '新媒体运营', '市场活动与口碑', '竞争策略',
  '七麦是监测平台不是应用商店', '36氪', '亿欧', '动脉网', '抖音', '小红书', '快手', '微信公众号', '微博', 'B站',
  '品牌词', '采购词', '产品词', '品牌商品词', '问题词', '规格词', '经营词', '合规词',
  'AI 需要能回答的 6 个问题', '官方问答库', '四件事', '未获取到', '没查到≠未上架', '通过什么方式获得客户', 'playbook_intel', 'web-fetch'];
const missOps = OPS_WORDS.filter((w) => ops.indexOf(w) < 0);
ok('O1', 'opsResearchBlock 8 层 + 渠道三行 + SEO 8 类 + GEO 六问 + 四件事 + 纪律 全在', missOps.length === 0, missOps.join(' / '));
ok('O2', 'opsResearchBlock 提到「没找到账号不能假装分析过」与「播放量」', /没找到账号/.test(ops) && /播放量/.test(ops));
const auxChat = E.buildOpsAuxBlocks('我们聊聊竞品分析怎么做', 'chat', {});
ok('O3', '竞品话题（chat）也会拿到框架，且带「只是讨论方法」的松弛句', /运营调研框架/.test(auxChat) && /本轮若只是讨论方法/.test(auxChat));
ok('O4', '无关文本（你好）不注入任何运营块', E.buildOpsAuxBlocks('你好', 'chat', {}) === '', E.buildOpsAuxBlocks('你好', 'chat', {}).slice(0, 60));
const auxComp = E.buildOpsAuxBlocks('给我做一个苗苗和竞品的竞品对比', 'new_goal', {});
ok('O5', '「给我做一个苗苗和竞品的竞品对比」注入运营框架', /运营调研框架/.test(auxComp));

/* ===== ④ 活动前置需求 ===== */
const A = E.activityNeedOf('帮我做一个元旦活动方案');
ok('A1', '「帮我做一个元旦活动方案」hit=true，缺 place/audience/budget/venue/goal、有 time',
  A.hit === true && A.missing.indexOf('place') >= 0 && A.missing.indexOf('audience') >= 0 && A.missing.indexOf('budget') >= 0 && A.missing.indexOf('venue') >= 0 && A.missing.indexOf('goal') >= 0 && A.have.indexOf('time') >= 0,
  JSON.stringify({ have: A.have, missing: A.missing }));
const conv = '就是一月份上海有个展会 需要我们去做一个线下的展台\n对的我们就是16平米展台 现在都有了 视觉效果都有了 有没有什么引流的活动你帮我想一下\n有义齿 舒雅齐 苗苗学堂 这些展示 除此之外还有直播 有个大屏幕\n对了 忘记跟你说我的目标了 我的目标是引流 就是人来展位越多越好';
const B = E.activityNeedOf(conv);
ok('A2', '需求方展会真实对话：place/time/venue/goal 齐，缺 audience/budget',
  B.have.indexOf('place') >= 0 && B.have.indexOf('time') >= 0 && B.have.indexOf('venue') >= 0 && B.have.indexOf('goal') >= 0 && B.missing.indexOf('audience') >= 0 && B.missing.indexOf('budget') >= 0,
  JSON.stringify({ have: B.have, missing: B.missing }));
const full = '预算 3 万，面向诊所需求方和采购，目标引流，地点上海国家会展中心，时间 2027 年 1 月 10 日，展位 16 平米带大屏和展台';
ok('A3', '6 项齐全时 missing 为空', E.activityNeedOf(full).missing.length === 0, JSON.stringify(E.activityNeedOf(full).missing));
const ab = E.activityBlock('帮我做一个元旦活动方案', '帮我做一个元旦活动方案');
ok('A4', 'activityBlock 输出：已提到 / 还缺 清单 + 不要直接出完整方案 + 例外（纯聊创意）',
  /先对齐需求再出方案/.test(ab) && /对话里已经提到/.test(ab) && /还缺/.test(ab) && /不要\*\*直接产出一份看似完整的活动方案/.test(ab) && /只是想聊创意/.test(ab) && /场地条件/.test(ab));
ok('A5', '活动无关文本（帮我写个周报）不注入活动块', E.activityBlock('帮我写个周报', '帮我写个周报') === '');
const abFull = E.activityBlock('按这个出方案', full);
ok('A6', '6 项齐了时块里写「6 项都齐了，可以直接出方案」', /6 项都齐了/.test(abFull));
ok('A7', '纯讨论「活动方案怎么写」也带 6 项要求（但不直接出方案）', /还缺/.test(E.activityBlock('活动方案怎么写', '活动方案怎么写')));

/* ===== ⑤ 视觉设计接入 ===== */
const d1 = E.designAuxBlock('帮我做一个活动落地页', 'new_goal');
ok('D1', '设计类请求（work）→ 注入设计模具库 + 数值规格 + 主题色先问 + 视觉验收',
  /【设计模具库 · 先选结构再动手】/.test(d1) && /主色占比 60%/.test(d1) && /#90D12E/.test(d1) && /只问一次/.test(d1) && /视觉验收/.test(d1),
  d1.slice(0, 160));
ok('D2', '注入里带结构模具选项（W1..W5 至少两条）', /W1 /.test(d1) && /W3 /.test(d1));
ok('D3', 'chat 模式（这个页面不好看怎么办）不注入设计块', E.designAuxBlock('这个页面不好看怎么办', 'chat') === '');
ok('D4', '代码诊断（这个网页 NPM 起不来）不注入设计块', E.designAuxBlock('这个网页 NPM 起不来', 'new_goal') === '');
ok('D5', '非设计任务（帮我写个周报）不注入设计块', E.designAuxBlock('帮我写个周报', 'new_goal') === '');
const dPoster = E.designAuxBlock('帮我做一张活动海报', 'new_goal');
ok('D6', '海报类注入含 P1.. 模具但不含网页 px 规格（includeTokens 由 kinds 推导）', /P1 /.test(dPoster) && !/主色占比 60%/.test(dPoster), dPoster.slice(0, 120));

/* ===== 接线（源码静态） ===== */
ok('S1', 'promptText 拼接了 buildOpsAuxBlocks（在 withProtocol(...) 之后）', /let promptText = [\s\S]{0,900}buildOpsAuxBlocks\(userText, turnKind, payload(?:, confirmedBrief)?(?:, confirmedActivity)?\)/.test(engSrc));
ok('S2', 'designAuxBlock 动态 require designMolds 且调 gateDesignIntent + buildMoldBrief', /require\('\.\/designMolds'\)/.test(engSrc) && /gateDesignIntent\(\{ text: userText, mode \}\)/.test(engSrc) && /dm\.buildMoldBrief\(/.test(engSrc));
ok('S3', '模块导出新函数（供单测）', typeof E.buildOpsAuxBlocks === 'function' && typeof E.activityNeedOf === 'function' && typeof E.designAuxBlock === 'function' && typeof E.opsResearchBlock === 'function');
ok('S4', 'playbook 技能（asar 外）已更新：intel 8 层 + direction 6 项', (() => {
  try {
    const a = fs.readFileSync(path.join(__dirname, '..', 'skills', 'playbook-intel', 'run.js'), 'utf8');
    const b = fs.readFileSync(path.join(__dirname, '..', 'skills', 'playbook-direction', 'run.js'), 'utf8');
    return /运营视角 8 层/.test(a) && /七麦/.test(a) && /开案前必须先确认的 6 项/.test(b);
  } catch (e) { return false; }
})());

console.log('RESULT pass=' + pass + ' fail=' + fail);
