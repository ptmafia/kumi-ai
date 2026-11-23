# 交互卡片

Agent 在会话里用卡片展示数据、多个版本和清单，用表单向人提问，写操作在确认卡上先给出「发出去的样子」。这份文档写给写技能、写系统集成、做应用的人：卡片有哪些、JSON 怎么写、数字怎么核对、确认卡与预览怎么声明。设计见 [2026-10-08-interactive-ui-design.md](superpowers/specs/2026-10-08-interactive-ui-design.md)。

- 卡片是数据，不是代码：由 Kumi 的组件渲染，Markdown 走受限渲染，邮件 HTML 在不执行脚本的沙箱里显示。
- 卡片上的按钮从不直接执行工具：点了只会把用户在卡片上的选择作为一条消息发给 Agent，要执行的事由 Agent 在下一轮调工具，照常确认、审计。
- 开关：专用 Agent 在编辑页「能力」页签的「内置能力」里有「交互卡片」（默认开）；Kumi 在「工作空间设置 → Kumi 助手 → 权限与执行」里。API Key、应用与外部调用发起的运行没有卡片（没有界面）。写操作的预览不受这个开关影响。
- 应用工具在 `kumi-app.json` 里声明了 `ui` 时，会话里该步骤显示应用自己的界面（MCP Apps），见 [APPS.md](APPS.md)「应用界面进会话」。

## 1. show_card

```jsonc
show_card({
  "type": "kpi",                         // 见第 2 节
  "title": "近 7 天投放",                 // ≤ 80
  "subtitle": "10/1–10/7 · 对比前 7 天",  // ≤ 160，可选
  "data": { … },                         // 按 type 的结构，≤ 64 KB
  "sources": [{ "stepId": "s3" }],       // 数字的出处，≤ 10
  "actions": [ … ],                      // 第 4 节，≤ 4
  "note": "CPA 环比上升 32%，主要来自 Meta", // ≤ 300，可选
  "compare": { "from": "2026-09-24", "to": "2026-09-30" }, // 可选：对比的是哪段时间，界面在副标题后写「对比 9/24–9/30」
  "limit": 3, "limitQuote": "最差的 3 个",  // 可选：用户要几个（Top N）与用户原话
  "lang": "es",                          // 可选：卡片文字的语言（回答的语言，BCP 47）
  "highlights": [ … ]                    // 可选：要强调的说法，见第 3 节「结构声明」
})
```

**步骤编号**：每个工具结果开头有一行 `[step:<id>]`（会话界面不显示），`sources[].stepId` 与 `$ref` 用的就是它。`<id>` 是短编号 `s1`、`s2`…：一个会话内按工具结果先后分配，主分支、各分支、子 Agent 共用一套号，唯一、稳定（重启后从会话记录还原，`server/engine/step-ids.ts`）。`show_card` / `start_review` 收到短编号先换回真实调用号（`shared/cards/step-refs.ts`）再核对、保存——卡片 `details` 里的出处、评审单、审计都是真实调用号；真实调用号作为输入照样认；给模型看的结果与退回原因里的调用号换成短编号。短编号让卡片参数少约 20% 的 token，也少了「抄成相邻的另一次调用」这类错。

一次运行最多 8 张卡片。卡片规格与核对结果存在工具结果的 `details`（`{ kind: "card", v: 1, card, verification }`，随会话保存，刷新、分享、导出都在）；模型只拿到一句摘要，例如：

```
已展示卡片「近 7 天投放」（kpi）[step:s4]；数字核对：3 个全部有出处
已展示卡片「…」（kpi）[step:s4]；数字核对：1 个数字没有找到出处，已改用文字显示：data/items/1/value。部分数字未核对，请用同一个标题、用 $ref 重新调用 show_card（引用工具结果里的值，或在 sources 里补上出处），新卡片会替换这张
```

**参数容错**（`shared/tool-args.ts`，所有工具共用）：字符串化的 JSON、多包一层 `{ "card": … }` 自动纠正；`data` / `form` 等只接受对象或数组的参数写成坏掉的字符串时，先保守修复（`repairJson`：结尾少 `}`、多 `}`、尾随逗号、多转义一层、编码了两次、套了代码块；不碰字符串内容、被截断的不猜），修不好报「data 是字符串且不是合法 JSON（第 N 个字符附近），请直接传对象」并附出错位置附近的原文。结构不对时是工具错误，原因写清字段路径（`data.items：至少 1 项`），模型改了再调。

**替换与重发**：同一轮里一张卡片没核对上（有没出处的格子），后面的卡片不论标题、类型都替换它；核对通过的卡片被同标题的卡片、或同类型且核对通过的卡片替换。被替换的在会话里收起成一行「「标题」已被下面的卡片取代」，点开能看原样（审计看得到模型最初展示了什么）。下一张只是把没出处的列 / 项删掉时，结果里提醒模型问题没解决，要改成引用正确的计算。要求重发的摘要写明「只重发卡片、不写正文」；模型在重发的那条消息里仍写了只有过程话的文字（`shared/run-guard.ts` 的 `isProcessNarration`，夹着结论或判断的不算）时，这段文字不显示：会话详情按 `server/engine/durable/read.ts` 的 `supersededEntries` 去掉，运行中发 `message_hidden { id, textOnly: true }`。重发前后整段回答写了两遍、前面那段几乎都被后面包含时只留后面那段（`duplicateLead`）。

### 流式骨架

模型写 `show_card` 参数要几秒到十几秒。这期间界面先显示卡片骨架，数字等核对通过再一次填上：

- **骨架只有文字、不带数字**（`shared/cards/skeleton.ts` 的 `cardSkeleton`，服务端与界面同一个函数）：类型、标题、副标题、表格列名与文字列（行名、直接写的日期）、图表横轴与系列名、指标卡 / 变更对比的项名。数字、`$ref`、`$calc` 一律不带——被退回的卡片不会先露出数字再撤回。
- **服务端**：`server/engine/durable/events-map.ts` 从 `toolcall_delta` 的部分参数重建 `show_card` 的参数，发 `card_partial { callId, card: 骨架 }`：有类型和标题才发；结构变了（多了一列 / 一行 / 一项）立刻发，只是文字变了每张卡片最多每 250 ms 一次；发之前先把前面那段文字发完。别的工具不发。
- **界面**：`card_partial` 进运行状态 `cardDrafts`；调用还没落库时，转录在流式文字后面放一个在跑的 `show_card` 步骤；落库后消息里的同一个调用接手（同一个 key `card-<callId>`，位置不跳），工具在跑时按完整参数画同一个骨架（`src/features/cards/CardPlaceholder.tsx`）。骨架与卡片同一个外壳和行高，数字位是静态灰条，底栏写「数字核对后显示」；整张 `aria-busy`。核对通过后原地换成卡片；被退回的那次收起；运行结束清空。
- **度量**：`kumi.run.speed` span 的 `firstCardVisibleMs`（首个看得见的卡片元素）与 `firstCardMs`（首张核对完的卡片）。

## 2. 组件目录

标 **Value** 的字段是要核对的数字（第 3 节）。图片写 `{ "assetId": "…" }`（资产库里的图片）或 `{ "url": "https://…" }`（必须在本会话的工具结果或用户消息里出现过，否则界面先不加载、显示「显示图片」）。

| type | data | 界面 |
|---|---|---|
| `kpi` | `items[1..6]: { label, value: Value, unit?, compare?: { value: Value, label, period? }, goodWhen?: "up" \| "down", period?, field? }` | 指标块；有 `compare` 时算变化率，按 `goodWhen` 着色并带箭头；这一项或它的对比值引用的计算没取全时服务端标 `incomplete`，不算涨跌，写「没取全，不比涨跌」。只有一项、标签就是卡片标题（或标题「花费 · Meta」的第一段）时不重复显示标签（读屏照旧有） |
| `table` | `columns[1..12]: { key, label, type: text\|number\|currency\|percent\|date\|link, priority?: 1..3, unit?, period?, field? }`；`rows`（≤ 200 行，或整行 `$ref`；行里可带 `_date`、`_role`）；`select?: none\|single\|multi` | 排序、超过 8 行时可筛选、行选择；最多显示 6 列，放不下的收进每行「更多」。挑列顺序：名称列 → 服务端标的要回答的数字列 `focus`（排名依据那一列，或两期对比的第一对「前 / 后」列）→ `priority`（用户问到的指标标 1）→ 第一列 → 数字列 → 其余；名称列加 `focus` 列按常规宽度放不下时按紧凑宽度多放。超过 20 行先显示 20 行；每列至少留出 min(内容, 8 个半角字) 的宽度，短的文字列不换行；合计行排序后仍在最后、字重加一档 |
| `chart` | `kind: line\|bar\|stacked_bar\|donut`；`x: { key, label, type: category\|time }`；`series[1..8]: { key, label, unit?, period?, field? }`；`rows`（≤ 366 个点，或整行 `$ref`）；`unit?` | 折线 / 柱状 / 堆叠柱 / 环形；悬停看数值；≥ 2 个系列时有图例，点击开关系列；随时可切到「表格」。可见系列量级差 10 倍以上时自动分左右纵轴（小的一组在右轴，图例写「· 右轴」，`src/features/cards/charts/axes.ts`） |
| `compare` | `items[2..12]: { id, title, body（Markdown ≤ 2000）, image?, meta?: [{ label, value }], tags? }`；`select?: single\|multi`；`score?: none\|stars` | 选稿：选中、打星、逐条批注；正文列宽 < 560 时单列 |
| `checklist` | `items[1..50]: { id, text, detail?, severity?: high\|medium\|low }` | 逐条「采纳 / 忽略」 |
| `timeline` | `items[1..60]: { id, start, end?, title, channel?, status? }` | 排期，日期都认得时画出在整个周期里的位置；同一年的日期写「10/2」 |
| `diff` | `rows[1..30]: { label, before: Value \| 文字, after: Value \| 文字, unit? }` | 变更前后，数字附变化率 |
| `meta_ad` | `{ pageName, pageAvatar?, placement: feed\|story, primaryText, headline?, description?, media[1..10], cta, linkUrl, displayUrl? }` | Facebook / Instagram 广告样子；手机 / 桌面；正文超过 125 字像平台一样折叠 |
| `google_ad` | `{ type: "responsive_search", headlines[3..15], descriptions[2..4], finalUrl, path1?, path2?, sitelinks? }` | 搜索结果里的样子；轮换组合；全部素材与长度 |
| `email` | `{ fromName, fromAddress, subject, preheader?, html?, text?, recipients?: Value, sendAt?, unsubscribeUrl? }` | 发件人、主题、预览文本；HTML 在无脚本沙箱里，外部图片点「显示图片」才加载；HTML / 纯文本、桌面 / 手机 |
| `channel_post` | `{ platform, account, avatar?, text, media?, link?, scheduledAt? }` | 其他社媒的通用帖子 |

服务端还会生成两种模型不能用 `show_card` 画的卡片：本体变更清单 `ontology_changes` 与交给主管评审的本体动作 `ontology_action`（第 5 节）。服务端只认 `show_card`、`save_ontology`、`propose_ontology_changes`、`show_ontology_changes` 的结果是卡片（`server/engine/cards/actions.ts` 的 `CARD_TOOLS`），前端另认 `onto_*` 提交评审时的结果卡。

**列名的语言**：列名 / 系列名 / 指标项整个就是本体里的中文叫法（模型照抄了「花费」）时，给人看的卡片换成本体发布后生成的界面语言叫法（术语词典，没有时用内置词表；英文句首大写）；名字只是含着叫法（「上周转化价值」）的不动；给模型的结果文字不变（`shared/cards/localize-labels.ts`）。声明了 `lang`（回答的语言）时按它换，没声明按发起人的界面语言。卡片的 `note` 和标题、副标题一样按「实现细节外露」核对（不能露对象编号、`#/rows`、`topTotal` 这类工具结果说法）。

**`cta`** 取 Meta 的枚举：`LEARN_MORE`、`SHOP_NOW`、`SIGN_UP`、`SUBSCRIBE`、`CONTACT_US`、`DOWNLOAD`、`BOOK_TRAVEL`、`GET_OFFER`、`GET_QUOTE`、`APPLY_NOW`、`ORDER_NOW`、`WATCH_MORE`、`SEND_MESSAGE`、`NO_BUTTON`；按钮文字按界面语言显示，广告正文原样。

**`unit`**：`currency:USD`（币种来自数据，不按界面语言换算）、`percent`（值是比例，0.025 显示 2.5%；绝对值大于 1.5 的按已经是百分数处理）、或任意文字（「次」「人」）。不知道单位就不设；`unit` 里不写说明文字，要说明写在 `subtitle` 或 `note`。

**数字格式**：表格的数字列没写 `unit` 时，按引用的结果补（`shared/cards/resolve.ts` 的 `withMetricUnit`）：引用金额指标（`compute_metric` 结果 `metric.format: "currency"`）的 `value` / `previous` → 金额列，币种取那一行的 `currency`；`$calc` 的金额 ÷ 非金额、`sum` / `avg` 等第一个参数是金额 → 金额列；百分比指标或 `pct_change` / `share` 写成 `number` 列 → 百分比列；计数和分子分母不补。一列数字统一小数位（`src/features/cards/format.ts` 的 `columnDigits`：金额有小数就都 2 位、都是整数或都上千 0 位；百分比 1 位、有不到 1% 的 2 位、都是整百分数 0 位；数字最多 2 位）；一张表里类型、币种相同的几列用同一个小数位；不带单位的整数列（名次、次数）不被拉成「1.00」（`tableDigits`）。卡片上的金额与正文同一个写法（`shared/number-text.ts`）；说明、副标题里没取整的长小数取两位。

### 渠道规则（提示，不阻止）

| 渠道 | 规则 |
|---|---|
| Google 搜索广告 | 标题 ≤ 30、描述 ≤ 90、路径 ≤ 15（中日韩文字、全角符号按 2 计）。条数（标题 3–15、描述 2–4）是硬性的，违反直接报错 |
| Meta | 正文建议 ≤ 125 字（超过显示「可能被折叠」）、标题 ≤ 40、描述 ≤ 30 |
| 邮件 | 主题建议 ≤ 60、预览文本 ≤ 90；没有退订链接时提示。退订按结构认、不看文字是哪种语言：声明了 `unsubscribeUrl`（https / mailto 地址或平台占位符），或 HTML / 纯文本里有发送平台的退订占位符（`{{unsubscribe_url}}`、`*\|UNSUB\|*`、`<%asm_…unsubscribe…%>`、`[unsubscribe]`、List-Unsubscribe），或链接地址带 unsub / opt-out。只写了「退订」这类文字、没有链接的仍提示 |

规则在 `shared/channel-rules.ts`，卡片与确认卡共用。加渠道 = 加一个组件 + 一组规则 + 在 channel-preview 技能里加一节。

## 3. 数字写法与来源核对

### Value 的写法

```jsonc
12345.6                                              // 直接写：要在 sources（和 $ref 引用到的步骤）的结果里找得到
{ "$ref": "s3#/data/rows/0/spend" }                  // 引用：步骤编号 + JSON Pointer，服务端取值
{ "$calc": { "op": "ratio", "args": [ {"$ref": "s3#/data/revenue"}, {"$ref": "s3#/data/spend"} ] } }
```

- `$calc` 的 `op`：`sum`、`avg`、`min`、`max`（参数可以是数组引用，自动展开）、`ratio`（a / b）、`diff`（a − b）、`pct_change`（(a − b) / b）、`share`（a / 其余参数之和）。嵌套最多 3 层。没有乘法（CPM 这类用工具返回的值）。CTR、CPA、ROAS、环比这类派生指标一律用 `$calc`，不要算好再写。
- 表格、图表的行可以整体引用：`"rows": { "$ref": "s3#/data/rows", "map": { "channel": "/name", "spend": "/metrics/spend" } }`，按 `map` 从每一行取值（≤ 200 行；多包了一层数组 `[{ $ref, map }]` 也认）。行来自一个结果时优先这样写：一行代替逐格的 `$ref`，参数小几倍。

### 核对规则

`shared/cards/resolve.ts`，在 `show_card` 里同步执行，记 span `kumi.card.verify`：

1. **能当出处的步骤**：本会话主分支与这次运行派生的子 Agent 上的工具结果，不含出错的结果与 `show_card` 自己；`read_reference`、`read_attachment` 读到的内容、提问的回答（`{ "$ref": "<id>#/values/budget" }`）也算。用户在消息里打的字不算；用户上传或 @ 的文件本身也不算——要先用工具读出来，引用那次结果（拿附件 id 当出处是无效出处）。找不到的 `stepId` 记为无效出处；写成引用形式（`s3#/rows`）的按那一步认。`sources` 里写了 `show_card` 自己或之前卡片的 id：静默忽略。
2. `$ref` 取到数字或数字字符串（`"1,234.5"`、`"12.3%"`、`"¥38.6"`）就通过；取不到或不是数字算没核对上。`$ref` 指向的不是取数结果、编号只差末一两位的相邻步骤才是时，结果里提示「是不是 …」（`refNearMisses`）。
3. 直接写的数字：在出处的所有数字里找，容差是写法显示精度的半个单位（写 12.3 能对上 12.34），百分比互认（12.3 ↔ 0.123）。
4. `$calc` 的参数逐个核对，全部通过才算通过。参数全是常数（没有 `$ref`）时按直接写的数核对，每个常数都要在出处原文里出现过，0 不算有出处；带 `$ref` 的 `$calc` 里的常数（÷7、×100）不要求出处。
5. 要核对的字段：`kpi` 的 value / compare，`table` 的 number / currency / percent 列，`chart` 的系列值，`diff` 里的数字，`email.recipients`。文案不核对。
6. `table` 声明了却**每一行都空**的列（null、没写、空白；0 不算空）：结果写明「列「CPA」没有任何值，界面不显示这一列：补上数据（派生指标用 `$calc`）重新调用 show_card，或者去掉这一列」，界面藏起这些列（`emptyColumnKeys`）。

**降级显示**：任何一个没核对上，整张卡片降级为文字——顶部写「这些数字没有找到出处，只按文字显示」，`kpi` / `diff` 变成「标签：值」列表，`chart` 改成表格。表格例外：只在没出处的格子上标出，顶部写「有 N 个数字没有找到出处，已在格子上标出」；整列都没有出处时写「「X」这一列的数字都没有找到出处」（格子全空、这一列不显示时写「没有显示」）。全部通过的卡片底部显示出处「来源：」，点了滚到对应的步骤；数字全是 `$ref` 时只列真正引用到的步骤，显示文字相同的出处只写一次。

问题一次全部退回，英文、一行一项，例如 `Declared fields need fixing:` / `- data.rows[0].lastweek (mismatch): Row 0 is 2026-10-05, but … Use rows/0 (…)`，结尾写「用同一个标题重发」。

### 结构声明

「这一列是哪段时间」「这一行是哪一天」「这是合计行」「这一列是结果里的哪个字段」「对比的是哪段时间」「要列几个」由模型**声明**，服务端只拿声明和引用的计算做确定性比对（`shared/cards/declared.ts`、`field-semantics.ts`），不从列名、行名、副标题、用户的话里按词表猜——那样在别的语言下要么失效、要么误伤。能从引用推出的期间、字段由服务端补，模型不用写。取值见 `shared/declared/`（`CARD_ROW_ROLES`、`HIGHLIGHT_RELATIONS`）。

| 声明 | 挂在哪 | 服务端核对 |
|---|---|---|
| `period: { from, to }` | 表格数字列、图表系列、指标项（含 `compare.period`） | 这一列引用的计算期间（`compute_metric` 结果的 `period`）就是它；不是、而卡片或这一轮另一次计算正好是 → 两列挂反了，写明该引用哪次；引用的几次计算合起来没覆盖整段 → 写明缺哪几天；引用的计算比它长时，引用合计不行、引用按天的行要落在这段里。**没声明不要求**：服务端按引用补（`inferDeclarations`：引用全来自一次计算时取它的期间，含 `#/previous` 对比期；那次计算被别的列也引用、这一列只取其中几天时取这几天；几次计算混用、直接写数的不补）。差值、环比这类取两段时间的 `$calc` 列不按单段核对。指标项的 `compare.value` 比 `value` 的时间还晚 → 挂反了 |
| `field` | 表格数字列、指标项 | `$ref` 指到的字段名就是它（按下标引用「columns + 行」的结果时取 `columns[j]`），不是就写明声明的字段在第几个下标；按下标引用时必须声明。没声明时服务端按引用补（`inferFields`）。写成百分比的格子引用了人数 / 次数 / 平均 / 时长字段 → 退回，列出同一结果里的比率字段 |
| 行的 `_date: "YYYY-MM-DD"` | 表格 / 图表的行（保留键，不是列；日期列写的 YYYY-MM-DD 也算） | 这一行每个格子（含 `$calc` 里的每个 `$ref`）引用的按天结果行就是这一天；格子所在的列声明了期间、这一天不在里面时按在期间里的位置对位（10/10 对 10/3），列没声明期间时按星期几对位。没声明 `_date` 的行照样核对同一行各格子是不是同一天（两列引用不同的计算时在各自期间里的位置要相同），对不上就退回、让模型声明 `_date` |
| 行的 `_role: "total"` | 表格的行 | 只有它能引用分组结果的合计（`#/total`、`#/topTotal`、`#/completeTotal`）；对象行引用合计退回，写明该引用它自己那一行，或「是汇总行就加 `_role: "total"`」（`totalRowProblems`）。一行的数全都引用合计、引用的结果只按日期分组时也是汇总行，不用声明 |
| `compare: { from, to }` | 卡片 | 引用的计算或 `sources` 里要有期间和它重叠的；副标题后面由界面按界面语言写「对比 10/5–10/11」/「vs 10/5–10/11」/「10/5–10/11との比較」 |
| `limit`、`limitQuote` | 卡片 | 列出的个数（不含合计行）等于 `limit`，引用的排名结果本来不到 N 行时等于结果行数。`limitQuote` 按 `verifyQuote` 核对是不是本会话用户说过的话，**只记在 span 上、不退回**（`limitQuoteProblem`） |
| `highlights[]` | 卡片 | `{ rows, column?, relation: highest\|lowest\|above\|below\|equal\|increase\|decrease\|only, against?: { rows?, column?, value? } }`；随卡片保存（`ResolvedCard.highlights`） |

声明写法不对不退回：`data` 里写了卡片级的 `compare` / `limit` / `limitQuote` / `highlights` 自动挪到外层（`prepareCardArgs`）；期间写成字符串、能认出两个 YYYY-MM-DD 的改成 `{ from, to }`，认不出（「last_week」）就去掉；`_date` 不是日期、`_role` 不是 total 的去掉。按日期分组的结果，`group.date` 不当对象名去比对行名。

### 行与对象的一致性

- **行名与对象**：表格一行的名字里写了链接名 / 编号，这一行的某个数引用的结果行分组值却是另一个对象：当场退回并写明正确的行（`rowLabelProblems`）。一行的几个数引用了不同结果（或同一结果的不同行），这些结果行在同一维度上是不同的对象：退回，写明这个对象在那个结果里自己的行，没有时写明换一次含它的计算（`rowObjectProblems`）。一行写了两个对象名的并排对照不算。
- **行的日期**：每个格子引用的结果行的日期要和这一行对得上（`rowDateProblems`，按 `_date` 与列的期间），对不上退回，写明该引用哪一行，或这一天不在那次计算里。
- **编号抄成相邻的调用**（`shared/cards/ref-align.ts`）：`$ref` 指向设置任务标题、认对象、看本体这类不是取数的调用（或这一轮没有的编号）时，在这一轮的取数结果里找：引用位置取得到数、和这一列声明的期间对得上、指标和卡片里其他引用一致（按 `field`，否则按列名里的指标名）——只剩一个就自动对正（同一个编号在 `$calc` 里的一起改），卡片记 `realigned`，结果里写「已按声明的期间自动对正：A → B」；有歧义就退回并列出每次计算的完整编号、指标和期间。引用的是取数工具本身（只是行号越界）时不猜。
- **指标卡没列全**：指标卡逐个列了分组结果、又放了合计，却没列全（结果 ≤ 30 行）：退回，逐个列全或改用表格。只引用几行、不引用合计的（Top N）不判。
- **两期逐行对比的事实**（`shared/cards/compare-facts.ts`）：表格有两列引用同一个指标、不同期间的两次计算（或同一次带对比期的 `rows/N/value` 与 `rows/N/previous`）时，服务端逐行比——相差 5% 以内算持平——每个指标各一份，按后一期比前一期写明主语（「「上周花费」比「上上周花费」高的：…；低的：…；持平的：…；差得最多的是 …」）写进结果，让模型照着写；正文核对见下文「正文里的数字」。

### 没取全的数

- 引用到没取全的那一天（结果行 value 为 null、带 incomplete）不算「没有出处」：记进 `ResolvedCard.gaps`（`data/rows/i/key` → 只取到一部分 / 没取到，`gapAt`），表格、图表按格子写字；数字列里写「—」的格子按同一列引用的同号行认；「不完整」「未取到」这类说明照原样显示。取数时「只取到一部分」、结果里一行都没有的日子写「没取到」，连着的并成一段（`gapDays`）。
- 和上一期比、任一期没取全时，结果里整期的 `previous.diff / change / direction` 不给（`previous.incomplete`），上一期对位那天没取全的行 `previous` 为 null、带 `previousIncomplete`。引用 `compute_metric` 带对比期的结果时（`compare: "previous_period"`），`#/previous/…` 与 `/rows/N/previous` 按对比期认：期间是 `previous.period`，行的日期按在期间里的位置对过去。
- 按日期分组、有的日子只取到一部分时，结果另给 `completeTotal`（只算取全的那几天，带 `days`；比率把分子分母各自加起来再相除），说「这 N 天的合计」要用它。
- 本周 / 本月只算到今天：结果说明里写后面几天「还没到」；具体日期的结束日在今天之后时截到今天并写明。
- 卡片出处带 `refRows`（卡片引用了这次结果的哪几行）：没取全的提示、出处行的提醒色、「怎么算的」的「数据」一行只看这几行——都取全了就不再提醒，写「这次取数没取全，卡片只用了其中取全的 9/28–10/4」。

### 数据文件与纯文本怎么当出处

| 来源 | 工具 | 结果 | 卡片里怎么写 |
|---|---|---|---|
| 会话里上传的 CSV / TSV / XLSX / JSON 附件 | `read_attachment`（内置、只读、免确认、不需要沙箱；会话有已发送的附件时才有） | `{ id, name, type: "table", columns, totalRows, columnStats?, statsNote?, valueCounts?, rows: [{ 列名: 值 }], offset, truncated, note?, sheet?, sheets? }`（`columnStats` 是全表数值列的 `{ count, sum, avg, min, max, blank?, skipped? }`）；JSON 不是表格形状时 `{ type: "json", value }` | `{ "$ref": "<id>#/rows/3/revenue" }`、整列 `"rows": { "$ref": "<id>#/rows", "map": { … } }` |
| @ 的 CSV / TSV / XLSX / JSON 文件资产 | `read_reference` | 同上（`offset` 按行） | 同上 |
| @ 的数据表（应用的结构化数据表） | `query_table`（只读、免确认；`read_reference` 读表 = 结构 + 第一页） | `{ id, name, columns, total, rows: [{ _id, 列名: 值 }], nextCursor }`；带 `aggregate` 时 `{ id, name, columns, groups: [{ group, count, sum_amount, … }] }` | `{ "$ref": "<id>#/rows/0/amount" }`、`{ "$ref": "<id>#/groups/1/sum_amount" }`；整列 `"rows": { "$ref": "<id>#/groups", "map": { "channel": "/group", "spend": "/sum_spend" } }`。合计、平均、分组让 `aggregate` 算，不要自己加 |
| 页面、消息、文本文件等纯文本 | `read_reference` | `{ content, … }` | `$ref` 指不进文本：把原文里的数字直接写进 `$calc` 的参数（`{ "$calc": { "op": "sum", "args": [52000, 61000] } }`），`sources` 写那次的 id；每个数字都要在原文里出现过（「5.2 万」对不上 52000） |

表格解析（`server/engine/tabular.ts`）：第一行是表头（空的叫 `col_N`，重名的加 `_2`）；纯数字的格子转成数字，「1,234」「12%」这类原样保留（核对时也认得）；`columnStats` 的合计用十进制精确加（「1,234」「¥1,200」「(300)」「-¥5」都算数字，「12%」、日期不算；非空格子 ≥ 80% 是数字的列才统计；个人信息列不算），模型的合计、平均照抄它，运行保护核对回答里的合计 / 平均（[ARCHITECTURE.md](ARCHITECTURE.md)「运行保护」）。XLSX 读共享字符串、行内字符串、数值、布尔，默认第一个工作表，`sheet` 选别的。一次默认 200 行、最多 500 行，结果不超过 64 KB，最多 60 列；截断时 `truncated: true`，`note` 写明「只返回了第 1–200 行（共 600 行），用 offset=200 继续读」。

### 本体指标的口径出处

出处是本体的 `compute_metric` 结果时，`ResolvedCard.sources[i].metric` 带结构化的口径（`CardSourceMetric`：名称、标题、平台 / 我方 / 场景口径、版本、范围、实时 / 团队维护、取数时间、取到数据的平台、口径一句话、`truncated`、多币种 `currencies`、所在本体 `ontologyId` 与当时的本体版本 `ontologyV`）。卡片底部仍是「来源：」，不另起入口：

- **来源行**：按界面语言写口径，例如「ROAS（平台口径） · 实时 · 含 Meta、Google Ads」「花费 · 平台口径 · 实时 · 只含 Meta」（`metricSourceLabel(…, { versions: false })`；版本号只在「怎么算的」的技术细节里，给模型的 `source` 照旧带版本；场景口径写「大促复盘口径」，团队维护的写「团队维护」；公共本体还是没确认的默认本体时加「默认口径」，见 [ARCHITECTURE.md](ARCHITECTURE.md)「默认本体」）。悬停看口径一句话；点了打开只读的指标抽屉（`src/features/ontology/SourceMetricDrawer.tsx`：卡片上标的口径版本的定义与版本历史。版本和当前不一样时按 `ontologyV` 从 `GET /ontology/:id/export?v=` 取当时的定义，顶上写「这是卡片计算时的口径 v1。当前已是 v2。」并给「查看当前口径」），抽屉底部「查看步骤」滚到那次 `compute_metric`。旧卡片没有 `ontologyId` 时按 `metricDrawerTarget` 退回。
- **提示行**：结果被截断或含多个币种（按币种分行、没有合计）时，「来源：」下面另起一行提示。实时取的数、期间含取数那天或前一天（按指标时区）时提示「平台数据可能还在更新」（`recentLive`；库存这类「现在的数」不提示）。没取全时「来源：」这一行变成提醒色、前面写「没取全」，写明取到多少（「缺货款数 · 没取全：只取到 500 条，数字偏小」）。
- **平台口径**（`platformReportedSteps`）：数字来自集成动作的原始结果，或本体查询（`query_objects`）里被平台口径指标用到的属性时，那个出处加「平台口径」（`sources[i].platformReported`），避免和自有口径混看；来自 `compute_metric` 的出处自己写口径。工具步骤的出处名按界面语言显示。
- **同名的分组对象**：`compute_metric` 按商品、按活动分组时，名称后面带能分出谁是谁的说法——主键是有意义的标识（商品链接名）时写它；主键是长串数字（广告平台编号）时改写各不相同的状态、日期、短文字属性或预算，单个分不开就两个合起来（「已暂停 · 日预算 3,000」），都分不出写「同名 · 第 N 个」，不露平台编号。模型也看得到这段名称。
- **口径一致**：绑了本体的运行，核对结果另带 `metricConsistency: { labeled, consistent }`：标签对上指标标题、译名、同义词或名字（取最长的叫法）的数字有几个（引用用户自己的数据表、附件的不算），其中用 `$ref` 引用同一指标（含对照口径、变体）`compute_metric` 结果里 `value` / `previous` 的有几个。不一致时结果提醒模型改用 `$ref`。

**「怎么算的」**（`src/features/cards/ExplainPanel.tsx`、文字在 `explain.ts`）：出处里有本体指标时，「来源：」行右边一个开关（默认收起，`aria-expanded`），展开在卡片底部，每次计算一块（同一指标算了几次各自成块，块标题写这一块的日期或哪件；范围完全一样的只留一块），每块固定三行：

- **口径**：算法（「ROAS = 转化价值（平台自报）÷ 花费」/「可售库存 = 「商品款式」的「可售数量」之和」）+ 平台口径 / 自有口径 + 业务说明。
- **范围**：日期与天数，或「现在的数（不按日期）」；每天一行；时区；分组；筛选写成业务话（「只算商品名称含「Regina Pro」」「只算花费大于 100」，单选 / 多选属性用选项的 label）——对象编号换成名字（同名的几件只写一次名称，后面跟各自的链接名，`sameTitleOnce`；取不到名字写「未命名广告活动（尾号 260009）」）。
- **数据**：实时从哪取、几点取（复用了短期缓存时只写「N 秒前取的」）、取全了 / 没取全取到多少、哪个来源失败。没取全时合计类写「数字偏小」，比率、平均写「只算了取到的部分，可能和全量有出入」。不写「核对」这一行（没有独立核对）。

下面是参与计算的结果行（先列 5 行，「看全部 N 行」原地展开，最多 30 行；比率另列分子、分母；窄于 28rem 时只列分组与值），最底下一行灰字是技术标识（指标名、口径版本、本体版本、时区），「查看计算步骤」滚到那次 `compute_metric`。数据来源：`compute_metric` 结果本身 + 工具结果的 `details`（`MetricTrustDetails`，`server/ontology/trust.ts`：算法、时区来源、实际筛选、按主推换成的对象、口径族里替用户选的口径）。`details` 只给界面，不进模型上下文；核对出处时合成 `CardSourceMetric.explain`（`shared/ontology/trust.ts` 的 `metricExplainOf`）随卡片保存。`tests/trust-model-visible.test.ts` 保证模型看到的结果文字不变。

**「我替你做了这些选择」**：回答（没有文字时第一张卡片）上方一小块，最多 4 条，只在真的替用户做了选择时出现（`shared/ontology/trust.ts` 的 `assumptionsOf`，界面 `src/features/conversation/Assumptions.tsx`，以卡片实际引用的那次计算为准，没出卡片时每个指标按最后一次）：

- 口径族里按个人记忆的偏好 / 用户跳过 / 没人能回答 / 按资产标准选了一个口径；
- 相对日期解析成的日期、含不含今天、时区与来源。模型把用户说的期间换算成具体日期时在 `compute_metric` 声明 `periodQuote`（用户原话里说时间的字），对得上用户的话才记进 `details.period.quote` 并照原话列出；具体日期只在和前面同一指标的预设期间有重叠时（重算）才沿用那个说法；为补取另算的子区间合到那一段下面写「其中 9/25–10/16 重新取过一次」（`mergeRefetched`）；结束日在今天之后时写「原本写到 10/18，后面几天还没到，算到今天」；
- 按主推记录认的对象（`resolve_entity` 的 `details`，后面真的按它的编号算了才算；`compute_metric` 自动按主推那件算）。

今天、昨天、具体日期、只有一个口径、用户自己说了口径都不算。每条写半句来源（窄于 28rem 时只给读屏与悬停，结论性的那句单独占一行、不截断，`keepWhy`）；最后一轮、运行结束、能发消息时带「改」：就地单选（方向键移动），「按这个重算」替用户发一句普通消息（「把时间范围换成「最近 30 天」，按这个重算」），走现有的发送流程。同名商品的选项写「链接名或标题里能区分的那段 · 状态 · N 件」，不露编号；需要时才按名字只读去取（`GET /ontology/same-name/:type?title=&oid=`，服务端限时 8 秒）。时区不能改，只写在时间那一条里。

**取数结果里与卡片相关的约定**（本体工具，见 [ARCHITECTURE.md](ARCHITECTURE.md)）：`describe_ontology` 的指标带 `dimensionGuide`（「商品：每个商品一行，同名的也分开」「商品名称：同一个值合成一行」）；按对象的标识或指向它的外键分组就是按那个对象分组（`objectDimensionOf`）；按名称分组把同名的几个对象合成一行时 warnings 提醒改按对象分组。用户要同名的几件（各颜色、加起来）时模型声明 `scope: "all_variants"`，`resolve_entity` 给同名的全部几件；只问主推那件时不变。按对象分组、筛选里列明了对象时，计数、求和类指标在范围内没有记录的对象也给一行 0。往期对话参考（`chatHistoryText`）写明里面的数字、范围、口径、「没取全」和「能不能做」的说法都是那次对话当时的，不能当这一轮的数或结论。

### 不经过本体的数字

MCP、集成工具直接返回的结果，和本体指标同一套格式化与核对（`shared/cards/field-semantics.ts`）：

- **字段形态**：卡片按下标（「columns + 行数组」的 `rows/0/17`）或字段名引用时，从接口字段名（`bounce_rate`、`avg_sessions_per_user`、`goal_…_count`）推断形态（比率、平均、人数 / 次数、时长）；工具给了字段说明（`metadata.column_meta` 的 `fieldType: ratio`、`unit: ms`）时以说明为准。推断不了的照原样。
- **格式化**：没写单位的格子引用了比率字段 → 百分比；单位是毫秒 / 秒 →「1 分 43 秒」（三语，`shared/cards/duration.ts`）。
- **表头和单元格对齐**：靠 `field` 声明（按下标引用时必填），见「结构声明」；转化目标按这次取到的目标列表标上名字。

### 正文里的数字

最终回答里的数字也核对（`shared/cards/text-grounding.ts` 等；对不上时运行保护补一轮重写，见 [ARCHITECTURE.md](ARCHITECTURE.md)「运行保护」；界面在回答下面写一行「回答里的 … 在取到的结果里找不到出处，以卡片和「怎么算的」里的数为准」，`answerGrounding.ts`）：

- **出处**：像业务数的数（带小数、≥ 100、百分比、万 / 千）和到这一轮为止的工具结果（出处里的文字先抹掉日期、时间、编号再收数；卡片与任务标题不算）与用户说的话对照。四舍五入、整百整千、约数差 ≤ 0.5%、×100、算出来的数里两个数的和 / 差 / 比 / 变化率都算对得上；日期、时间、年份、版本、带字母的编号、序号、写明是往期对话里的数的句子不算。重写时清掉已写出的那段回答；重写稿里又冒出没提醒过的数时再给一次（最多两次）。
- **标签配对**（`shared/cards/label-pairing.ts`）：一个分句提到了行标签（星期几、单独的日期、对象名）又写了一个结果里有的数，而这个数只是别的标签那几行的值时，算找不到出处，提醒里写「1.97 是 9/29（周二）的数，不是这句话说的那一行：10/2（周五）是 2.40」。按数所在的分句认标签；有最高 / 最低 / 平均 / 合计这类跨行说法、范围、门槛、约数的分句不看。
- **两期对比的说法**：写法明确的说法（列了星期几或写了「唯一 / 只有 / 都 / 每天」，又写了「高于 / 低于 / 持平」，比较对象是两列之一的期间）和服务端算的事实对不上时走重写，提醒逐条写「「…」——实际：…」；「持平」只在差 > 10% 时算错。门槛数、认不出在比哪一期、只说合计的不判。
- **正文和指标卡一致**：正文写到指标卡上的某项、名字后面紧跟一个数时，这个数和卡片同一个数却写法不同（卡片 67.6%、正文 0.6763；卡片 1 分 43 秒、正文 102,871）总是提醒；数值不同只在没有渠道、活动、上一期、日期这类限定时提醒。提醒里逐项写「卡片上是…，正文写的是…」。
- 卡片、回答里的「tool total」「topTotal」「#/rows」这类工具结果说法算露了实现细节。

## 4. 卡片动作与评审单

```jsonc
{ "id": "use", "label": "用选中的版本", "kind": "reply", "style": "primary", "requires": "selection" }
{ "id": "keep", "label": "存起来", "kind": "save" }
{ "id": "doc", "label": "打开报告", "kind": "open", "target": { "assetId": "page_…" } }   // 或 { "url": "https://…" }
```

- `reply`：把卡片上的状态（选中的行 / 版本、打的星、批注、清单的采纳 / 忽略）连同按钮作为下一条用户消息发出：一行给人看的话（按发送人语言，例如「点了「用选中的版本」；选了「版本 B」；「版本 B」批注：语气再强一点」）+ `<card_action>` JSON 块（给模型，界面不显示）。会话在运行时排到这次运行结束后作为新一轮开始。`requires: "selection"` 的按钮没选时不可点，卡片上写明原因。
- `save`：存进资产库（「存下来的消息」，正文是卡片的文字版，资产详情页用同一套组件渲染）。卡片右上角 ⋯ 菜单也能存。存之前先起名（默认卡片标题）。
- `open`：打开资产或外部链接。
- `review`：发起评审（见下）。只在 `compare`、`checklist`、`meta_ad`、`google_ad`、`email`、`channel_post` 卡片上有效；对会话没有编辑权限、或这张卡片已经在评审中时不显示。

有动作的卡片，动作栏吸在会话滚动区底部（与确认卡相同）。接口：`POST /sessions/:id/runs` 或 `POST /runs/:id/steer` 带 `cardAction: { stepId, actionId, state }`，`state` 里的 id 必须在卡片里，批注每条 ≤ 500 字；查看者不能点（`shared/card-action.ts`）。

### 评审单

把一张卡片交给同事评审，结论带回会话。评审单是资产（类型 `review`，资产库里叫「评审单」，名称是卡片标题，所有者是发起人，默认私有），存着发起时的卡片快照。

- **能评审的卡片**（`REVIEWABLE_CARD_TYPES`）：`compare`（每个版本是一项，`score: "stars"` 时可以打星）、`checklist`（每条是一项）、`meta_ad` / `google_ad` / `email` / `channel_post`（整张是一个整体）、`ontology_changes`（每组是一项，见第 5 节）；`ontology_action` 也在名单里，但只能由服务端发起（第 5 节）。
- **用户发起**：卡片上的 `review` 按钮或 ⋯ 菜单「发起评审」→ 对话框：评审人（成员选择器，可以标「必须评审」，默认都是必须）、截止时间（默认 2 天后，最多 30 天）、说明、「评审结束后让 Agent 接着改」（默认开）。
- **模型发起**：`start_review({ stepId, reviewerIds?, dueAt?, instructions? })`，只在 Agent 开着交互卡片、而且这次运行有人能回答时提供（Solo、API Key、应用 / 外部发起、评估运行都没有）。它需要确认：确认卡（`review` 预览）上是评审单的样子，评审人、截止时间、说明可以「修改」后再执行；`reviewerIds` 可以写成员 id、邮箱或名字，不知道时留空让用户选。确认后返回 `{ started, reviewId, reviewers, dueAt }`，模型不用等结论。
- **评审**：评审人（任何角色都可以，含查看者——评审只表达意见，不执行任何东西）收到「请你评审」通知，在评审页 `#/reviews/:id` 看只读的卡片快照，逐项「通过 / 退回 / 弃权」、打星、批注，整体意见可选（至少要有一项意见）；关闭前可以反复改。发起人收到「评审了」通知（同一张评审单 10 分钟内合并成一条）。会话里卡片下方显示「评审中 · 已提交 / 总人数」。
- **关闭**：必须评审的人都提交了（自动）、发起人提前「结束评审」、到了截止时间（保留期任务关闭，打开时也会检查）。发起人也可以「撤销」：不汇总、不写回。
- **结论写回会话**：汇总每项的通过 / 退回 / 弃权数、平均星、批注和每人的整体意见，在会话里显示成「评审结论」卡，同时给模型一个 `<review_result>` 块：

  ```jsonc
  <review_result>
  { "reviewId": "review_…", "stepId": "call_…", "card": "三版标题",
    "summary": { "reason": "all_responded",            // manual（提前结束）/ expired（到期）
                 "responded": 2, "total": 2,
                 "items": [{ "id": "A", "title": "版本 A", "approve": 0, "reject": 2, "abstain": 0, "score": 1.5,
                             "comments": [{ "reviewer": "王五", "verdict": "reject", "score": 2, "comment": "太平" }] }],
                 "overall": [{ "reviewer": "王五", "verdict": "reject", "comment": "B 更好" }] } }
  </review_result>
  ```

  「评审结束后让 Agent 接着改」开着、发起人仍能编辑这个会话时，以发起人的身份发一条「评审结束了，按评审结论修改。」（带这个块）让 Agent 接着运行；会话正在运行时排到这次运行结束之后。否则只在会话里追加一条「评审结论」，Agent 下一轮看得到。内置技能 `creative-review` 教模型什么时候发起、结论回来后怎么改。
- 接口见 [API.md](API.md)「评审单」；审计 `review.create`、`review.close`。

## 5. 写操作的预览与确认卡

### 集成与应用工具的预览

系统集成的写操作（应用工具的随应用一起声明）可以声明 `preview`：确认卡在参数上方显示「发出去的样子」与影响面，`editable` 里的参数允许用户改了再执行。

```jsonc
"preview": {
  "component": "email",                          // meta_ad / google_ad / email / channel_post / diff / table
  "fields": {                                    // 组件字段 ← 参数的 JSON Pointer、lookup:<id>#<pointer>，或常量
    "subject": "/subject",
    "html": "/content/html",
    "fromName": "/from/name",
    "fromAddress": "/from/email",
    "recipients": "lookup:list#/member_count"
  },
  "lookups": [                                   // 可选，≤ 3：确认前用同一集成的读操作查影响面
    { "id": "list", "action": "get_list", "input": { "list_id": "/list_id" } }
  ],
  "impact": [                                    // ≤ 4，醒目展示
    { "label": "收件人数", "value": "lookup:list#/member_count", "format": "count" },
    { "label": "发送时间", "value": "/send_at", "format": "datetime" }
  ],
  "editable": ["/subject", "/preheader", "/content/html", "/send_at"]
}
```

- 预览只来自要提交的参数与读操作结果，不由模型另写。lookups 以运行者的凭据执行（与正式调用同一个引擎），各 5 秒，失败时那一条影响面显示「没能取到」，不挡确认；每次查数照常写审计（`integration.call`，带 `preview: true`），记 span `kumi.preview.lookup`。
- 保存集成时校验：只能声明在写操作上；组件存在；Pointer 指向参数 schema 里有的属性；`lookup:` 引用已声明的查数；查数只能调同一集成的读操作；`editable` 的路径在参数里。应用工具的 `lookups` 只能调本应用的读工具（`appToolPreview`）。
- 预览存进 `actions.preview`（脱敏）并随 `approval_required` 发出；Solo、自动执行命中时同样生成并存档。
- **修改后执行**：确认卡上「修改」把可编辑字段变成输入框，改动实时重新渲染预览与渠道提示，按钮变成「修改后执行」。服务端只采纳 `editable` 路径上的改动（别的改动 400「只能修改预览里标出的内容」），按参数 schema 校验，原参数留在 `args`、改后的写进 `editedArgs`，审计 `action.edit` 记逐条前后值；harness 用改后的参数执行，模型在结果前看到「用户在确认前修改了参数：subject「旧」→「新」。后续以修改后的为准。」崩溃重放时仍用改后的参数。
- 各平台的写法例子：内置技能 integration-creator 的 `references/meta.md`、`references/google.md`、`references/email.md`。

### 服务端生成的确认卡

Kumi 自己的工具在确认卡上用专门的预览组件（`PreviewView.component`，`shared/cards/types.ts`），预览由服务端按参数生成；判定为不能执行时预览抛 `CallRefused`（`server/engine/approval.ts`），不发确认卡、原因直接交给模型改好再调。标题与主按钮在 `src/features/conversation/approvalSummary.ts`。

| 组件 | 工具 | 内容 |
|---|---|---|
| `review` | `start_review` | 评审单的样子（第 4 节） |
| `app_publish` | `publish_app` | 新建还是更新哪个应用、版本、改动（[APPS.md](APPS.md)「创建」） |
| `agent_save` | `save_agent` | 新建或修改 Agent：引用换成名字、确认方式按上限收紧后的值 |
| `integration_save` | `save_integration` | 新建还是更新哪个已有集成、动作的增删改名、被删的动作谁在用 |
| `ontology_changes` | `save_ontology` / `propose_ontology_changes` | 本体变更清单（下文） |
| `ontology_publish` | `publish_ontology` | 发布本体，每次都要确认 |
| `benchmark_save` | `save_benchmark_questions` | 保存本体的基准问题 |
| `ontology_enable_action` | `enable_ontology_action` | 一句话「给『投放分析』打开『暂停广告活动』」，确认后这次运行里马上能用 |
| `ontology_rule` | `create_rule` / `update_rule` / `pause_rule` | 自动规则（下文） |
| `automation` | `create_automation` / `update_automation`（MCP 服务端的同名写工具同一张卡） | 按时间的自动化（下文） |
| `external_signals` | `setup_external_signals` / `collect_external_signals` | 会访问哪些外部来源（天气、节假日、新闻） |
| `ui_config` | `update_ui_config` | 修改界面（下文） |
| `module_publish` | `module_publish`（已发布落地页的代码标签改动 `module_edit` / `module_undo` 同一张卡） | 发布 / 暂停 / 恢复表单或落地页（下文） |
| `domain_add` | `domain_add` | 添加客户自定义域名（下文） |
| `abtest_publish` | `abtest_publish` | 发布 A/B 测试（下文） |
| `abtest_traffic` | `abtest_traffic` | 测试中改 A/B 测试的流量（下文） |
| `abtest_stop` | `abtest_stop` | 停止 A/B 测试（下文） |
| `abtest_promote` | `abtest_promote` | 推全版本 B（下文） |
| `abtest_keep_original` | `abtest_keep_original` | 保留原版并结束（下文） |
| `abtest_delete` | `abtest_delete` | 删除 A/B 测试（下文，不可逆） |
| `onsite_publish` / `onsite_update` / `onsite_stop` | 同名工具 | 发布 / 更新投放 / 停止站内触达（下文） |
| `onsite_job` / `onsite_delete` | 同名工具 | 停在某一步后接着做 / 放弃、删除站内触达（下文） |
| `onsite_ab_end` | `onsite_ab_end` | 结束站内触达的 A/B、留下一版继续投放（下文） |
| （通用卡） | `abtest_discard` | 放弃一次失败的 A/B 发布：没有专门组件，标题与事实行在 `approvalSummary.ts`（下文「发布 A/B 测试」） |

#### 本体变更清单（ontology_changes）

服务端生成的卡片，本体搭建模式里 Kumi 的 `save_ontology` / `show_ontology_changes`、范围里有本体的 Agent 的 `propose_ontology_changes` 的结果里直接带上（`details` 是 `CardDetails`），在会话里和 `show_card` 一样显示；同一份数据也是确认卡的预览。

- **内容**（`shared/ontology/changes.ts` 的 `OntologyChangesData`）：按组——口径、身份、划分、动作、结构、AI 指令、设置——列出增 / 改 / 删。每条写业务名（属性带所属类型），前后对比逐字段（业务字段在前，其余收进「技术细节」），依据（画像、覆盖率、周报列、预览数字）与理由；数据包设置写业务名和取值的业务话，改口径的设置排进「口径」组并写一行「影响」（写的就是默认值时写「数字不变」），标「必须评审」「会自动应用」（结果卡上是「已自动应用」）「需要所有者同意存储」，以及评审结论。同一句预览抄给了几个指标、而数字其实是另一个指标的试算结果时，从卡上去掉这条预览并告诉模型（`shared/ontology/build/preview-owner.ts`）。
- **公共本体与场景**：场景变更集里改到公共本体已有条目的不放进这张卡、也不随场景保存：卡上一句「另有 N 条改的是公共本体（…），会影响所有场景，没放进这张卡：要改时会单独请你确认」（`heldCore`）；改公共本体的卡（工作空间里有场景时，`affectsScenarios`）卡头写「改的是公共本体：会影响所有场景（N 个）」。场景里提交公共本体已有的条目时先按字段合并（`shared/ontology/core-merge.ts`：没写的字段沿用公共本体草稿里的值，写 `null` 才清空），合并后和公共本体一样的不算变更；`op: "add"` 撞上公共本体已有而内容不同的退回，写明真要改公共本体用 `op: "update"`。确认卡卡尾按拆分写：「把这些变更写进公共本体的草稿（由公共本体的管理者评审和发布）」/「分别写进本体「X」和公共本体的草稿」。
- **确认卡**：每条可以取消勾选（参数 `skip`，同一条提交拆出的几项一起跳过），「修改」时名称与业务说明可改（`editable` 是 `/skip` 与 `/changes/<i>/value/title`、`/changes/<i>/value/description`）。缺业务说明、套不上草稿、场景里夹带公共本体变更而运行者不能编辑公共本体时，不发确认卡。
- **分群**（`data.segments`）：每个分群一句话，**一律从实际条件生成**（「累计积分流水的订单金额合计高于 1,000 的会员」，认不出的写「按条件「…」圈出的会员」），不拿业务说明代替；新增的写「现在有 6 个：…」。「修改」时能改门槛、期间，停手半秒按新条件重算命中数（`POST /ontology/:id/segments/:name/count`）。标题或说明写了期间而条件里没有按期间算的 `metric()` / `daysInRow()` 时不发确认卡。只新增、全部自动应用的一批已经生效：结果写「不用去待处理、也不用发布」。
- **评审**：评审项是分组（拆出的公共本体变更是 `core:<组>`），可以整组通过；整体意见算进每一组，有人退回就是退回。评审单关闭时服务端（`server/ontology/change-review.ts`）把每组结论按条目内容的哈希写进草稿的 `reviewed`（内容改过的不写）。本体页「待处理」也能直接把必须评审的条目整理成这张卡片发起评审（只写回草稿）。
- **变更前后**：「待处理」与评审单里，口径 / 动作分组标题下多一行「前后对比：3 道变好 · 0 道退步 · 没有严重退步」（读 `GET /ontology/:id/compare`；有严重退步或退步不少于变好用危险色；点开逐题）。发布对话框里有退步时逐题列表直接展开。会话里的结果卡与确认卡不显示。

#### 交给主管评审的本体动作（ontology_action）

本体动作定义了 `review: { when, note, reviewers }`、这次 `review.when` 为真、而且解析出别的评审人时，`onto_*` 工具**不出本人确认卡、不执行**，改为提交评审：工具结果里直接带这张卡片（前端 `isCardResultTool` 认 `onto_*`），下面是「评审中 · n/total」状态条。

- **内容**（`shared/cards/types.ts` 的 `OntologyActionCardData`）：评审原因与评审人一句话（`reviewSentence`：「调整后的日预算超过 1 万时先请主管评审（评审人：王主管）」）、「评审通过后会以发起人的身份自动执行……评审人不能改参数」、和确认卡同一份只读预览。数据里另有定下的参数 `args`、运行时 `ids`、发起方式 `via`、计划指纹 `fingerprint`。
- **评审**：只能由服务端发起（`SERVER_REVIEW_CARD_TYPES`；用户和 `start_review` 都不能发起，400）；只有整体结论，只能通过或退回；第一位评审人提交就结束；不接着运行会话。
- **结束后**：关闭钩子（`server/ontology/action-review.ts`）在通过时以发起人的身份重新装运行时、重新计划，指纹不一致、前置条件不满足、发起人没有编辑权限或已离开 → 不执行；否则执行（集成动作只调一次、不重试）。结果写进 `outcome { status: done / unknown / skipped / failed / rejected, message, params }`：评审结论卡显示它，`review_closed` 通知写「已通过，已执行」等。
- **没有别的评审人**时不提交评审，改为本人强制确认，确认卡写「没有别的评审人，改为请你确认：…」（`data.ontologyAction.selfReview`），Solo、自动执行同样不放行。

#### 自动规则的确认卡（ontology_rule）

`create_rule` / `update_rule` / `pause_rule`（`server/ontology/rule-tools.ts`）的预览（`data` 是 `shared/ontology/rules.ts` 的 `RulePreviewData`，`server/ontology/rule-preview.ts` 生成，前端 `src/features/cards/bodies/OntologyRule.tsx`）。建、改一律要人确认。从上到下：

- **一句话**（`sentence`，按这次运行的语言）：改规则时上面一行「改之前：…」；同一个对话里上一张建规则卡的条件不一样时上面一行「上一版：…」（按会话 + 本体记 30 分钟）。标题没写、或模型起的标题里的数字和条件对不上时按条件生成（`staleTitle`、`ruleConditionText`）；用户亲口给的标题（`titleFromUser: true`）照用。
- **盯的是哪件**（`watching`）：条件按主键钉住具体对象时写「只盯这件商品：「…」（链接名 …），现在可售 2,583 件」（`productStocks`，最多 5 件）。
- **期间写法**：指标条件、`metric('…', '期间')` 里可以写预设或 `last_N_days`（句子写「最近 3 天」）；「连续 3 天」用 `daysInRow`。表达式 / 期间写错按接口错误交给模型先改好、不出卡。
- **试跑**（`backtest`）：最近 30 天、每天在规则的检查时间回放一次，和真实检查同一套求值（`computeHits`）、边沿与防抖（`ruleEdges`），第一天只记基线。写「按过去 30 天的数据，这条规则会提醒 2 次：」和最近 10 次；超过 40 秒只报看过的天数；出错写原因（参数里的标识换成显示名，`readableParams`）。改得了的错（接口 4xx）不出卡；其余出错时卡上带 `blocked`，确认按钮禁用并写「试跑没通过，不能开始运行」。带 `stock()` 的规则不回测（库存只有当前值），改写「库存只有当前值，没法按历史回测；现在可售 2,583 件，不满足条件」。
- **现在符合的**（`current`）：「现在符合的 1 个不会再补发通知：品牌词 B」。确认时把这批对象记成基线。
- **费用与警示**：费用上限一句话（这条规则每天最多分析几次、整个工作空间每天合计几次，`ONTOLOGY_RULE_AGENT_RUNS_PER_DAY`）；有自动执行时卡片用警示色，写「会在没有人确认的情况下改 Meta 里的设置（暂停广告活动）」。
- **数据来源**：「实时查询 Meta、Google Ads · 每次检查约 2 次调用」，只用 Kumi 里的数据时「读 Kumi 里的数据，不调用广告平台」。
- **修改后执行**：`editable` 是 `/when`、`/check`、`/then`；界面只给临时条件里的数字（`writeKnobs`）、整体指标的阈值、每天几点检查、提醒谁、「同时请「投放分析」分析」。改了条件时写「试跑和现在符合的是按改之前的条件算的」。服务端照常校验（`checkRuleDraft`；指标挂错类型退回 `rule_type_mismatch`）。
- **标题与按钮**：建「在「公共本体」下建一条自动规则，确认后开始运行；以后在本体概览「管理 → 自动规则」里能停、能改」/「开始运行」；改「修改自动规则「…」」/「保存修改」；暂停「暂停自动规则「…」」/「暂停」。

#### 按时间的自动化的确认卡（automation）

`create_automation` / `update_automation`（`server/automations/tools.ts`，只给 Kumi 自己回答的顶层对话；评估、自动化自己的会话、API Key 没有）。建和改一律要人确认（Solo 与自动执行都不放行——自动化会一直在后台跑）；用户要的是「…就提醒我」这类按条件的，走本体的 `create_rule`。

- **内容**（`AutomationCardData`，前端 `src/features/cards/bodies/AutomationCard.tsx`）：时间（含「下次 …」）、每次做什么、结果（发给谁；是否同时存到资产库）、动作（「只出报告，不改投放」或「要改投放时每次都停下等你确认」）、有效期。修改时上面写「改之后的样子：」；改的人不是运行身份时写明保存后改为以你的身份运行。
- **修改后执行**：`editable` 是 `/title`、`/instruction`、`/schedule/time`、`/save_to_library`。
- **标题与按钮**：「新建自动化「…」」/「创建」（改过「按修改创建」）；「修改自动化「…」」/「保存修改」。参数不合法时不出卡，原因交给模型。

#### 修改界面的确认卡（ui_config）

界面即资产（[ARCHITECTURE.md](ARCHITECTURE.md)「界面配置资产」）。`update_ui_config`（`server/ui-config/tool.ts`）的预览（`data` 是 `shared/ui-config.ts` 的 `UiConfigCardData`：`scope`、`action`、改前 `before` / 改后 `after` 两份完整配置、应用名 `labels`、团队默认版本、确认后的版本号），前端 `src/features/ui-config/UiConfigCard.tsx`。只在确认卡上出现；建、改、撤回、恢复团队默认一律要人确认。

- **一行说明**：「只影响你自己 · 确认后是你的界面 v2，基于团队默认 v3」；改团队默认写「工作空间所有人的默认（确认后是团队默认 v4）· 成员自己的改动会保留」。
- **迷你前后对比**：改到的那一区（侧栏 / 首页「今天」）各一组「现在 / 改后」，宽处左右并排、窄于 30rem 上下排。侧栏一栏里「新会话」「等你处理」「会话…」「工作空间」灰字照画（不可改，只是让人认出这是侧栏），中间是提上来的项；首页一栏是板块（一个都不显示时写「（不显示「今天」）」）。新增绿底 ＋、移动蓝底 ⇅、去掉红底 － 加删除线（只出现在「现在」那边），每项另有读屏文字「（新增）」之类，不只靠颜色；下面一行图例只列这张卡用到的。
- **标题与按钮**（`src/features/ui-config/model.ts` 的 `uiConfigSummary`）：「修改界面：你的侧栏和首页」（只改了一区时写那一区）/「修改团队默认界面：侧栏」，主按钮「应用」；撤回「撤回界面修改」/「撤回团队默认界面的上一次修改」，按钮「撤回」；恢复「恢复团队默认界面」，按钮「恢复」。没有可改的字段：要换说法就带理由拒绝，Kumi 按理由重新出卡。
- **不出卡**：参数不合法（不可改部件、不认识或不存在的项、侧栏超过 6 个、成员改团队默认、改完和现在一样、没有可撤回 / 可恢复的）时预览 `CallRefused`，原因交给模型。

#### 发布表单 / 落地页与发到客户域名（module_publish）

`module_publish`（`server/modules/tools.ts`，只在表单 / 落地页搭建里）一律出确认卡，登记在 `tc.forced`：Solo 与免确认名单都不放行。预览（`data` 是 `{ assetId, module, name, action, note?, url?, summary, blocking }`，前端 `src/features/modules/ModulePublishPreview.tsx`）由适配器的 `publishPreview` 按用户界面语言写好；有阻止项时不出卡、原因交给模型。

- **发到客户域名**：落地页的 `publish` 可以带 `domainId` / `path`（「把这页发到 lp.brand.co.uk/spring」）。卡上 `url` 是客户地址，`summary` 写「发布到客户域名 X」、原来的地址怎么处理（Kumi 地址 301 跳转 / 原来的客户地址下线 / 应用发布地址仍可访问）、装哪个 Ptengine 档案的追踪代码（或代码标签里已有、没绑档案不装）。地址校验与真正发布同一套（`server/landing-pages/publish.ts previewPlacement`：域名状态、域名权限、路径、占用），不满足时不出卡。`data.domain` 记预览时的域名与它绑的档案：确认后执行前从这次调用的确认记录（`actions.preview`）取出比对，域名换了档案（卡上的追踪代码不对了）就不发布，结果 `domain_profile_changed` 让模型重新出卡。暂停 / 恢复、表单带 `domainId` 时拒绝。不带时照页面记着的地址，与以前一样。
- **发回 Kumi 默认地址**：落地页的 `publish` 带 `domainId: null`（「不用自己的域名了，发回 Kumi 地址」，不带 `path`）。卡上 `url` 是 Kumi 地址，页面现在在客户域名上时 `summary` 写「离开客户域名 X：原来的地址 … 会下线，访客打开会看到 404；印出去的链接和广告要换成新地址」，域名绑了档案时再写追踪代码不再自动装；不做域名地址校验。已经在 Kumi 地址上的不加这些行。
- **标题与按钮**：发布的标题带目标地址「发布「…」到 主机/路径」（`url` 去掉协议与结尾的 `/`；没有地址时「发布「…」」），按钮「发布」；暂停、恢复、更新线上代码各自的说法（`modulePublishSummary`）。步骤名同样带目标：`domainId: null` 写「发布到 Kumi 默认地址」，带域名 id 写「发布到客户域名（的 /路径）」（参数里只有 id，主机名在卡上）。

#### 在对话里接着完成 Ptengine 档案初始化（ptengine_init）

`ptengine_init`（`server/integrations/ptengine/init-tool.ts`）不出确认卡：读清单免确认；`retry: [ontology | assign | v5]` 与档案详情「初始化」卡片的「重试 / 重新检查」是同一个函数（编辑者以上 + 档案编辑权限，查看者只能看，结果里 `retry` 为空并写明原因），只是把幂等的后台步骤重新排上，等最多 8 秒看结果、还在跑就带着「进行中」返回。按需挂载：Kumi 自己的对话、登录使用、运行者看得到还有初始化记录（导入后 30 天内）的档案才有；挂上时也不进首轮——与 `ptengine_query` 一起记成 `load_integration` 目录里的「Ptengine 档案」一组，模型先加载再调（首轮工具 ≤ 40 不破），系统提示词不加说明（工具说明一句话，用法在 ontology-builder 技能里）。结果每一项写状态与能做什么：能在这里重试的步骤列在 `retry`；撤回自动归属、重新连接、确认本体草稿、添加域名写明去界面哪里。档案详情的「初始化」卡片在还有没完成的项、调用者能重试时给 **在对话里接着完成**（预填「接着完成 Ptengine 档案「X」的初始化」）。

#### 添加客户自定义域名的确认卡（domain_add）

`domain_add`（`server/domains/tools.ts`，落地页搭建里、平台配齐了自定义域名才有；`domain_status` 是免确认的读工具）。预览由 `server/domains/service.ts checkAddDomain` 生成（与资产库添加对话框、`POST /api/domains` 同一套检查：编辑者以上、选了档案要对档案有 edit、格式、别的工作空间已认领、本空间重复、上限），不满足时不出卡、原因交给模型；确认后调 `addDomain`。

- **内容**（`shared/domains/agent-card.ts` 的 `DomainAddPreviewData`，前端 `src/features/modules/DomainAddPreview.tsx`）：主机名（IDN 另写 ascii）、绑定的 Ptengine 档案（没绑写「不绑定：发布到这个域名的页面不装追踪代码」；旁边「换一个」——确认卡的「修改后执行」，`editable: ["/profileAssetId"]`、`inlineEdit`，下拉只让选有编辑权限的档案或「不绑定」，登记情况按新档案的采集域名当场重算，改了主按钮仍是「添加」；只有这一项能改，改主机名 400）、两条 DNS 记录（与资产库接入指引同一张表 `RecordsTable`：TXT 证明所有权、CNAME 指向 Kumi；主机记录与值各带复制按钮，值由服务端下发；窄处每条竖排、格子前写名字）、根域名时提示要 CNAME 拉平、Ptengine 登记情况（档案设置里已经有 / 还要加上哪个主域）、「记录生效后自动检测并签发 HTTPS 证书，7 天内没连上自动释放」。不写底层服务商名。
- **复制按钮**：读屏名称带记录类型（「复制 TXT 主机记录」）。`domain_status` 列出的档案带 `permission`，技能只选有编辑权限的；查看不存在与看不到的域名同一句拒绝。
- **确认后**：工具结果带域名 id、状态、两条记录与登记情况；结果里给模型的说明（`next`）与技能 lp-generation `references/domains.md` 都写明结果卡已显示记录，回复里不复述、只说下一步（小对照：改前 2/2 复述、改后 0/2）。在这一步后面挂结果卡（`TOOL_CARDS.domain_add` → `src/features/domains/DomainAddedCard.tsx`，与「已新建落地页」卡同一种挂法）：就是资产库的接入指引（进度、两条记录可复制、逐条检测结果、证书 / 冲突 / 过期、Ptengine 采集登记与「已在 Ptengine 添加，重新检查」），接入中每 15 秒刷新、可「立即检测」，连上后撒花一次；三条提示收起，「打开详情」进域名详情。不用 `CARD_RESULT_TOOLS`（那是结果本身是 show_card 卡片的工具）。
- **确认方式**：要确认，不在 `tc.forced` 里（添加本身不对外生效：所有权验证通过前不占用主机名）；不在卡上登记 Ptengine 采集域名（写 Ptengine 的登记只在资产库的域名里明确勾选）。
- **标题与按钮**：「添加域名 lp.brand.com」/「添加」。

#### 发布 A/B 测试的确认卡（abtest_publish）

`abtest_publish`（`server/abtests/tools.ts`，落地页搭建里跟着技能 landing-page-analysis 按需激活，与 `abtest_status` / `abtest_create` / `abtest_update` / `abtest_discard` 一组；用法在技能的 `references/abtests.md`）一律出确认卡，登记在 `tc.forced`：Solo 与免确认名单都不放行（真实访客会被分到两个版本）。建测试、改版本 B、改草稿设置不影响访客，直接执行；`abtest_discard`（放弃一次失败的发布，要删 Ptengine 里的草稿）同样登记在 `tc.forced`；服务端只删还是草稿的记录（不是草稿 409 `abtest_engage_not_draft`），停在「发布」这一步而 Ptengine 里其实已在投放时不能放弃、只给「重试」。

- **数据**：`data` 是 `shared/abtests/publish.ts` 的 `AbPublishPlan`，由 `server/abtests/publish.ts publishPlan` 按用户界面语言生成——**与编辑器测试设置里「发布测试…」的发布对话框是同一份**（同一个正文组件 `src/features/abtests/PublishCard.tsx`）。有阻止项（`blocking`）时不出卡、原因交给模型（结果里带可改选的转化目标 `goals`）。
- **内容**（从上到下）：页面会按两个版本的并集重新发布一次（样式、图片、组件脚本；访客照常看到原版，版本 B 由 Ptengine 在浏览器里换上）；A/B 测试在 Ptengine 档案『…』发布，真实访客按设定比例分到两个版本（比例条）；改了哪几块（人话，「首屏」旧 → 新，`shared/abtests/diff.ts summaryLines`）；转化目标与它绑的 Ptengine 目标（页面目标按 `ptengine.track` 事件对上的写「对应 Ptengine 目标『…』」，CP-8）；「发布后通常几分钟内生效」（CP-11）；提醒（原版有没发布的改动、没写假设、防闪烁关着、胜率门槛低、没确认到套餐）；接着上次失败的发布时写「从『…』这一步接着做」。
- **确认后**：执行前从这次调用的确认记录（`actions.preview`）取出卡上的指纹，与现在的确认卡比对：确认之后版本 B、设置、档案、改动清单或目标变了就不按旧卡发布（结果 `abtest_plan_changed`，让模型重新出卡）。之后排后台编排 `lp_abtest_publish`（并集重新部署 → 改动清单 → 建草稿 → 回读 → 绑目标 → 发布），工具等最多 10 秒看结果：测试中 / 停在某一步（原因）/ 还在后台跑，各有给模型的 `next`。
- **标题与按钮**：「发布 A/B 测试「…」」/「发布测试」；接着上次的写「接着发布」。
- **界面**：编辑器测试设置的「发布测试…」打开同一张卡（对话框，阻止项就地给改法，目标对不上时就地从档案已有的目标里选）；确认后测试设置顶上是发布进度（`src/features/abtests/PublishProgress.tsx`：六步逐步打勾，失败的一步写原因并给「重试」「放弃发布」，页面照常显示原版）。

#### A/B 测试改流量 / 停止的确认卡（abtest_traffic、abtest_stop）

测试中改流量、停止都对真实访客生效（计划 2026-11-22-ptengine-native Task 23，`server/abtests/{tools,running}.ts`），登记在 `tc.forced`：Solo 与免确认名单都不放行。

- **数据**：`abtest_traffic` 是 `shared/abtests/report.ts` 的 `AbTrafficPlan`（`trafficPlan`），`abtest_stop` 是 `AbStopPlan`（`stopPlan`），按用户界面语言生成——**与测试面板上「改流量…」「停止测试…」的对话框是同一份**（正文组件 `src/features/abtests/RunningCards.tsx` 的 `TrafficCard` / `StopCard`）。有阻止项（不在测试中、写开关关着、要登录使用、对档案没有编辑权限、档案要重新连接、比例和现在一样）时不出卡、原因交给模型。
- **内容**：改流量——「原版 50% · 版本 B 50% → 原版 70% · 版本 B 30%」、之后进来的访客按新比例分（已分好的不变）、在哪个 Ptengine 档案生效与页面地址；停止——Ptengine 里这个测试停止投放、页面恢复成只有原版（单版重新部署）、已测几天、在哪个档案、这次记不记结论（会话里的卡按工具参数 `conclusion` 写「记一条结论：未判出胜者」或「不记结论」；对话框里是勾选）；已经判出胜者时提醒推全 / 保留原版更合适、停止不会记结论——这时工具带 `conclusion: true` 不出卡（`abtest_stop_has_winner`），服务端同样拒。
- **确认后**：执行前取这次调用的确认记录里卡上的指纹与现在的卡比对，变了不做（`abtest_plan_changed`）；之后排后台 `lp_abtest_publish`（action traffic：保存 → 重新发布让它生效；action stop：停投放 → 测试转「已停止」、可选记结论「未判出胜者」（工具参数 `conclusion`，默认不记）→ 单版重新部署），工具等最多 10 秒看结果。
- **标题与按钮**：「改 A/B 测试「…」的流量」/「改流量」；「停止 A/B 测试「…」」/「停止测试」（危险色）。

#### A/B 测试收尾的确认卡（abtest_promote、abtest_keep_original、abtest_delete）

推全、保留原版并结束都对真实访客生效，删除测试不可逆（计划 2026-11-22-ptengine-native Task 24，`server/abtests/{tools,promote}.ts`），三个都登记在 `tc.forced`：Solo 与免确认名单都不放行。

- **数据**：`shared/abtests/promote.ts` 的 `AbPromotePlan`（`promotePlan`）/ `AbKeepPlan`（`keepPlan`）/ `AbDeletePlan`（`deletePlan`），按用户界面语言生成——**与测试面板上的「推全版本 B…」「保留原版并结束…」对话框、资产详情的「删除测试…」是同一份**（正文组件 `src/features/abtests/PromoteCard.tsx` 的 `PromoteCard` / `KeepCard` / `DeleteCard`；MCP Apps 的确认卡也打包它们）。有阻止项（不在测试中、正在改流量或停止、写开关关着、要登录使用、档案没有编辑权限或要重新连接；删除：进行中、不是页面所有者 / 工作空间所有者、要登录使用）时不出卡，原因交给模型。
- **推全卡内容**（三件事）：判胜数一行（「版本 B 胜出 · 胜率 97% · 版本 B 达成率 +12% · 测了 9 天」，还没判出时写谁领先）；① 版本 B 写成页面的新修订并重新发布（线上第 N 版 → 新的一版，就是版本 B；访客直接拿到版本 B，不再靠浏览器里叠改动、没有闪烁；改了哪几块；可撤回、测试不会重新开始）；② Ptengine 里这个测试停止投放（先让所有访客都看到版本 B、等新页面在各地生效约 5 分钟后停掉，数据都留着）；③ 结论写进本体（那一句话原样）。提醒：还没判出胜者、判出原版胜出、原版草稿里有没发布的改动（推全后它们留在草稿里）。5.0 上过渡不可用时跳过，卡上不提（设计 §4.4）。
- **保留原版卡内容**：Ptengine 里停止投放；页面恢复成只有原版（单版重新部署，和没做测试时一样）；结论写进本体。判出版本 B 胜出时提醒「会放弃这次提升」。
- **删除卡内容**：删掉这个 A/B 测试和它的版本 B（不进回收站）；Ptengine 里这条记录随后删除（有记录时；后台删，暂时删不掉会自动再试，不挡 Kumi 这边）；写进本体的结论一起删掉（有结论时）；落地页不受影响。
- **确认后**：执行前取这次调用的确认记录里卡上的指纹与现在的卡比对，变了不做（`abtest_plan_changed`）；推全 / 保留原版排后台 `lp_abtest_promote`（步骤见 API.md「A/B 测试收尾」），工具等最多 10 秒看结果（推全约 5 分钟，结果里 `end` 是进度）；删除马上做完。
- **标题与按钮**：「推全 A/B 测试「…」的版本 B」/「推全版本 B」（接着上次：「接着推全」）；「保留原版并结束 A/B 测试「…」」/「保留原版并结束」；「删除 A/B 测试「…」」/「删除测试」（危险色）。

#### 站内触达的确认卡（onsite_publish、onsite_update、onsite_stop、onsite_job、onsite_delete、onsite_ab_end）

发布（开始投放 / 排期）、更新投放（投放中改人群、页面、出现时机、频次、排期、文案，或把在 Ptengine 里被改过的盖回）、停止都对真实访客生效（计划 2026-11-22-ptengine-native Task 29，设计 §9.10，`server/onsite/{tools,publish}.ts`）；停在某一步失败后的接着做 / 放弃（`onsite_job { id, op: retry | discard }`）与删除（`onsite_delete`，只草稿 / 已停止，移到回收站）同样改变投放或删除资产。这五个与下文的 `onsite_ab_end` 都登记在 `tc.forced`：Solo 与免确认名单都不放行。建 / 改草稿（`onsite_draft`：人群、规则、名称）与改创意（`module_edit`）不影响访客，直接执行。连同免确认的 `onsite_draft`、`onsite_report`，八个工具跟着技能 onsite-messaging 按需激活（站内触达的搭建会话；首轮不进、系统提示词不变）。删除：投放中的不能删（先停止）；界面里草稿 / 已停止的走资产的回收站与彻底删除（ConfirmDialog），Ptengine 里的记录在彻底删除时交给后台清理。

- **数据**：`shared/onsite/publish.ts` 的 `OnsitePlan`（`publishPlan` / `updatePlan` / `stopPlan`），文字按看卡的人的界面语言由服务端写好——**与编辑页顶栏「发布… / 更新投放… / 停止…」的对话框是同一份**（正文组件 `src/features/onsite/{PublishCard,UpdateCard,StopCard}.tsx`；MCP Apps 的确认卡也打包它们）。有阻止项（写开关关着、要登录使用、对档案没有编辑权限、前提检查不满足、创意没写或没过发布前检查、规则翻译不了、目标对不上、没有改动……）时不出卡、原因交给模型。
- **发布卡内容**：每条——形式（弹窗 · 居中 / 悬浮条 · 顶部…）+ 一句文案、人群（名 + 规模；本体里还没有规模指标时只有名字）、页面（逐条）、何时出现（翻译时做的替换如「手机上换成停留 N 秒」如实写出）、频次与之后不再出现、设备、排期（档案时区）、档案 +「曝光计入档案的月投放人数配额」（读到时写本月已用）；企划里批量时列 N 条（各条名字、文案、人群，共用的页面与时机写一次）；出现时机是页面事件时写「开始投放后 Kumi 会重新发布这个页面，加上一小段触发代码」；提醒（同页另有投放中的弹窗、表单 iframe 待确认、文字对比度、套餐没确认到）；底部「影响真实访客」。接着上次失败的发布时写「从那一步接着做」。
- **更新投放卡**：只列改动（字段、改前 → 改后），人群或页面变了高亮并写「之前的数据保留，之后按新的设置算」；resync 时一行「在 Ptengine 里被改过的…会改回 Kumi 的设置」；没有改动时阻止（`onsite_no_changes`）。
- **停止卡**：形式、文案、人群；页面事件时写「停止后会重新发布这个页面，去掉触发代码」；「访客不会再看到它，数据保留，之后可以重新开始（再确认一次）」。投放中 / 已排期之外，更新投放停在某一步、发布停在某一步且 Ptengine 里已经建了记录时也出（停止接替那一步）。停止时记一条结论（Task 31）：编辑页对话框里是勾选框「停止时记一条结论」+ 可选备注（默认勾上，旁边写「曝光不到 100 人时不记」）；Agent 的 `onsite_stop` 用户明确要记才带 `conclusion: true`（默认不记）/ `note`，会话的确认卡上同一个勾选框与备注可以直接改（editable `/conclusion`、`/note`，inlineEdit，主按钮不变）；改不了时（已确认、没有权限）只读一行。记不记进指纹（`OnsitePlan.conclusion`，`stopFingerprint` 末尾 `.c1` / `.c0`）：确认的是哪一种就做哪一种。结论尽力而为：没有曝光、曝光不到 100 人、数取不到都不挡停止，回包 `learning` 写记没记上（`small_sample` 时提示「数据太少，这次没记」）。
- **接着做 / 放弃 / 删除卡**（`OnsitePlan.action` retry / discard / delete，正文组件 `src/features/onsite/ActionCard.tsx`）：这一条的形式、文案、人群 + 会怎样（`facts`：从哪一步接着做、上次停下的原因；放弃回到草稿 / 已停止或恢复成上一次生效的；移到回收站、30 天内可恢复、Ptengine 里的记录彻底删除时一起删）；放弃停在「开始投放」的发布时当场读 Ptengine，在投放或读不到写成阻止项（不出卡）。标题「接着做「…」停下的那一步？」/「接着做」；「放弃「…」这一次的发布 / 更新？」/「放弃」（危险色）；「删除站内触达「…」？」/「移到回收站」（危险色）。
- **确认后**：执行前取这次调用的确认记录里卡上的指纹，与现在的卡比对，并在状态转换的同一条条件写里核对卡上那一份（创意修订号、人群、规则、名称）——期间变了不做（`onsite_plan_changed`）。之后排后台 `onsite_publish`（编译 → 建 / 更新记录 → 回读核对 → 发布 → 有页面事件时重新部署页面；停止：停投放 → 重新部署），工具等最多 10 秒看结果，各有给模型的 `next`（停在某一步时按这条实际能走的路列出：onsite_job retry / discard、onsite_stop；onsite_draft { id } 看现状时也带）。
- **标题与按钮**：「开始投放这条站内触达？」/「开始投放」（批量「开始投放 N 条站内触达？」/「开始投放 N 条」，接着上次「接着发布」）；「更新投放中的「…」？」/「更新投放」（resync：「用 Kumi 的设置重新发布」）；「停止投放「…」？」/「停止投放」（危险色）。
- **界面**：编辑页顶栏右侧状态（草稿 / 发布中 / 已排期 / 投放中 / 更新投放中 / 已停止，停在某一步时标红、点开看进度）+ 主按钮；对话框确认后接着显示进度（`src/features/onsite/PublishProgress.tsx`：逐步打勾，失败写原因并给「重试」与「放弃发布 / 放弃更新」，写明访客看到的有没有变；能停止时顶栏同时给「停止…」）；「在 Ptengine 里被改过」给「用 Kumi 的设置重新发布…」（更新投放卡）与「以 Ptengine 为准更新 Kumi…」（ConfirmDialog，只改 Kumi 自己的设置）。

- **结束可选 A/B（onsite_ab_end，计划 Task 32）**：「保留胜出版本继续投放」= 停测——卡与数据页签「保留『X』继续投放…」的对话框同一份（`OnsitePlan` action `end_ab`，正文用更新投放卡 `UpdateCard`）：改了什么（「A/B 测试」→「结束 A/B 测试，只留『X』继续投放」，两版创意留下版本 B 时多一行「弹窗内容」原文案 → 版本 B 的文案）、第一行是现在的判胜（「『版本 B』胜出：胜率 98%，……」/ 还没判出）、结论会不会写进本体（样本不够不记）、提醒（留下的不是胜出的那一版、还没判出胜者）；「不显示」不能留下（阻止项，引导停止）。forced：Solo、免确认名单都不放行；确认后执行前核对卡上的指纹（期间改过版本 B、规则 → `onsite_plan_changed`）。

#### 区块数据建议卡（lp_block_suggest）

落地页搭建里按区块数据给的改动建议（计划 2026-11-22-ptengine-native Task 16，`server/landing-pages/block-tools.ts`）：不出确认卡（交建议不改页面），结果的 `details` 是 `shared/landing-pages/block-suggestions.ts` 的 `BlockSuggestionsDetails`，在这一步后面挂建议卡（`TOOL_CARDS.lp_block_suggest` → `src/features/landing-pages/editor/block-data/BlockSuggestionsCard.tsx`，与「已新建落地页」卡同一种挂法）。

- **内容**：数据来源一行（设备 · 第 N 版上线以来 / 按页面内容）；每条建议的标题、证据（第几块、哪项、数值、与全页平均或上一版——数字由服务端从区块数据里取，模型只写块 id、指标、跟谁比）、为什么、改动摘要；卡尾一句「用 Kumi 的模型读 Ptengine 的原始数据，不消耗 Ptengine 的 AI 额度。采用后可以撤回，不会自动发布。」
- **动作**（用户点，不经模型；卡片动作的「只发消息」规则之外的例外，同域名接入卡的「立即检测」）：在编辑器的 AI 面板里时「看改动」（画布上面另开一层只读预览，逐处强调，不写草稿、不动撤销历史）、「采用」（`POST /landing-pages/:id/block-suggestions/adopt`，一笔可撤回修订，toast「已改 · 撤回」）、「撤回」（已采用的）；证据行悬停时在画布上描出那一块。会话页里只给「在编辑器里打开」。状态（已采用 / 已撤回 / 碰到的块改过了）读 `GET /landing-pages/:id/block-suggestions`；碰到的块改过了给「按现在的内容重新给建议」（用技能 landing-page-analysis 再发一次）。用户在对话里说「按第 N 条改」时，模型用 `module_edit` 的 `suggestion: { step, key }` 采用，与卡上的按钮同一笔。「做成 A/B 测试」见 Task 20（建议卡上的按钮）与上面的 A/B 测试工具。
- **给模型的结果**：一句「建议卡已经显示……不要逐条复述」与每条的标题、改动摘要。

## 6. 向用户提问（ask_user）

```jsonc
ask_user({
  "title": "这次活动更看重什么？",          // ≤ 80，问题本身
  "description": "决定预算怎么在渠道间分",    // ≤ 500，可选
  "form": { "type": "object", "properties": { … }, "required": [ … ] },   // 表单子集，见下
  "submitLabel": "就这样",                  // ≤ 20，可选，默认「提交」
  "allowSkip": true                         // 默认 true：用户可以「跳过，让 Agent 自己判断」
})
```

`form` 是扁平的 JSON Schema 子集（与 MCP elicitation 的 `requestedSchema` 对齐，`shared/schema-form.ts`），最多 12 个字段、8 KB：

| 类型 | 关键字 | 界面 |
|---|---|---|
| `string` | `title` `description` `default` `minLength` `maxLength` `pattern` `format`（`date` / `date-time` / `email` / `uri`） | 单行；`x-kumi-widget: "textarea"` 多行 |
| `string` + `enum` / `oneOf: [{ const, title }]` | `x-kumi-widget: "choice"`（按钮组，≤ 6 项） | 默认 ≤ 8 项单选、更多时搜索下拉 |
| `number` / `integer` | `minimum` `maximum` `multipleOf` `default` `x-kumi-unit`（`currency:CNY` / `percent` / 文字） | 数字输入；`x-kumi-widget: "slider"` 滑杆 |
| `boolean` | `default` | 开关 |
| `array` + `items.enum` / `items.oneOf` | `minItems` `maxItems` `uniqueItems` | 多选（复选框）；`maxItems: 1` 是互斥选项，界面用单选，回答的值仍是只含一项的数组 |

嵌套 object、`$ref`、`anyOf`、`if/then` 一律拒绝。不影响含义、模型又常写错的扩展键直接忽略（存下的表单里也去掉）：不认识的 `x-kumi-*` 键、这种字段用不上或值不认识的 `x-kumi-widget`、值为 `false` 的 `x-kumi-recommended` / `x-kumi-accept-recommended`。单选还是多选由字段类型声明，不看选项的措辞：互斥的选项写 `string` + `enum` / `oneOf`；数组只给能同时成立的几项。字段的 `title` 只写字段名：没放进 `required` 的字段界面自己标「（可选）」（只看 `required`，`src/components/SchemaForm.tsx`）。

- **返回**：回答了 `{"answered": true, "values": {…}}`；跳过 / 超时 / 评估运行 / 没人能回答 `{"answered": false, "reason": "skipped" | "timeout" | "eval" | "unavailable", "note": "没人回答：按最合理的假设继续…"}`——不是工具错误，模型照常往下走。
- **等待**（`server/engine/human-wait.ts`，与工具确认同一套）：问题写成操作记录（`kind: question`，`awaiting_input`），运行状态是 `awaiting_approval`（「等人处理」）；默认等 30 分钟（Agent 的 `approvalTimeoutSeconds`），等待时间不算进运行时限，等了 1 分钟没人回答给发起人发站内通知；超时落 `expired`，模型按假设继续；停止运行时解除等待。崩溃重放时已回答的直接返回答案。子 Agent 的提问转发到顶层运行。只有发起这次运行的人能回答。
- **界面**：提问卡有标题、说明、表单、「提交」「跳过，让 Agent 自己判断」，按钮栏在卡片底部吸住；回答后收起成「你的回答：……」。输入框底栏把提问和待确认一起算成「N 项等你处理」；侧栏的「等你处理 N」与浏览器标签标题「（N 项等你处理）」同一个口径（见 API.md `GET /sessions/active`）。
- **预填**：用户已经说过的信息作为字段 `default` 预填，并在字段说明里标「来自你的消息」（用用户的语言）；用户没说过的预算、目标值这类关键数字不预填。用户填的数字可以在卡片里用 `$ref` 引用。金额与币种只用一种写法：知道币种就写在金额字段的 `x-kumi-unit` 上、不再问币种；不知道就加一个「币种」字段。日期默认值从系统提示词里的今天推（见第 9 节）。
- **哪些运行有它**：会话与调试运行有；会话确认方式是「自动运行」（`solo`）或 Agent 开了 Solo（委派链顶层的也算）时没有；API Key、应用、外部调用发起的运行没有，系统提示词里要求「按最合理的假设继续，并在最终回复里列出我做的假设」；评估运行是记录模式（工具在，调用立即返回 `reason: "eval"`）。
- **接口**：`POST /actions/:id/answer`，`{ values, pending? }` 或 `{ skipped: true }`（见 API.md）。

### 表单容错

回归样本在 `tests/fixtures/ask-user-forms.json`，测试 `tests/ask-user-form-robust.test.ts`：

- `form` 写成坏掉的 JSON 字符串时先按第 1 节的参数容错修复，修好后**还要通过表单结构校验**才用；能按原内容解析出来、只是表单还有问题的，写明问题并给出按原内容改好的 form。交给 harness 校验时 `form` 一定是对象。
- 表单不合规时，错误写清哪个字段、第几个选项、哪个键、期望什么、怎么改，并附最小正确示例（`normalizeFormSchema` 的 `error.hint`，只给模型看）。
- 同一次运行里同一类表单错误连续第二次：结果里附上按模型自己的内容改好的完整 form（`fixFormSchema`：选项写成字符串的转成 `{ const }`、`value` / `label` 改成 `const` / `title`、多余的键去掉、过长的说明截短、推荐项与 `default` 对齐），照抄就能过。本体搭建的选择题共用这一套，附的是叠加了选择题规则的 `exampleDecisionForm`。
- 工具说明与 kumi-cards 技能写明 `form` 直接传对象、选项只能有 `const` / `title` / `description` / `x-kumi-recommended`，并给出完整示例（示例本身由测试校验合规）。

### 说要问、说要出卡片却没有

运行就要结束时（durable 的 `onYield`），最后一条助手消息没有工具调用，而且：

- 文字明确说了要问 / 要填表 / 要确认几件事（`saysWillAsk`，保守判断：说的是「不需要再确认」、正文里已经直接列了两个以上问号的问题都不算），这次运行有人能回答；或
- 输出 tokens 远多于送回的内容（卡片调用生成了，但上游服务商没有送回来），或文字明确说了接下来要出卡片 / 调用某个可用的工具，

平台续一轮隐藏提醒（`role: "custom"`、`display: false`），中性英文、写明按用户的语言回答：「(Reminder: you said you would ask for some details first. Call ask_user now…)」/「…the tool call … did not arrive… Send that tool call again now」/「you said you would show a card or call a tool next… Make the call now」。每次运行合计最多一次；记进 `runs.guard.askNudged` / `toolNudged` 与提示行（「已提醒提问」「已请 Agent 重发工具调用：模型生成的调用没有送达，服务商只返回了文字」「已提醒调用工具」）。Solo、API Key、应用、评估、关了交互卡片的运行不补。kumi-cards 与 campaign-brief 技能也写明「说要问 / 说要出卡片，就在同一轮里调用」。实现见 [ARCHITECTURE.md](ARCHITECTURE.md)「运行保护」。

### 选择题扩展（本体构建）

构建本体时要人定的事（口径、身份、划分、范围）一律问成**带数字和推荐项的选择题**：「上个月按（a）实付含税 = ¥1,284,000；（b）不含税不含运费 = ¥1,102,000；（c）再扣退款 = ¥1,051,000。周报里的 ¥1,102,000 与（b）一致，推荐（b）。」表单子集为此加了几个键（`shared/schema-form.ts`，所有 `ask_user` 都能用）：

| 位置 | 键 | 含义 |
|---|---|---|
| 选项（`oneOf` / `items.oneOf`） | `description`（≤ 300 字） | 选项下方的一行依据，放用他们自己的数据算出的数字（`preview_metric` 的结果） |
| 选项 | `x-kumi-recommended: true` | 推荐项，标「推荐」。单选最多一个且必须同时是 `default`；多选的推荐项就是 `default` 那一组 |
| 字段 | `x-kumi-reason`（≤ 200 字） | 推荐理由，显示在选项下面。只写「为什么」：开头重复了推荐项名字的由 `reasonWithoutOptionEcho` 去掉 |
| 表单 | `x-kumi-accept-recommended: true` | 底部「全部按推荐」：填入全部推荐值并提交；每题多一个「先按推荐，之后再看」 |
| 表单 | `x-kumi-step`（1–11） | 本体构建的第几步；第 1 步「定范围」的问题可以没有数字、可以有一个可选的多行开放题 |
| 表单 / 字段 | `x-kumi-kind`：`metric` / `structure` / `handling` / `scope` / `name` / `setting` | 题目种类：口径题 / 结构题 / 处理方式题 / 范围题 / 起名题（免写依据）/ 设置题。字段上的覆盖表单上的；第 1 步默认是范围题。本体构建的单选题**必须**声明，不按题目文字认 |
| 字段 | `x-kumi-setting`：`timezone` / `currency` / `meta_account_id` / `google_customer_id` / `ga4_property_id` | 设置题问的是哪一项。选项全是 IANA 时区 / ISO 币种代码时自动标上 |
| 选项（单选） | `x-kumi-other: true` | 「自己填」：选中后出一个输入框，回答的值是用户填的文字（≤ 100 字） |
| 选项 | `x-kumi-option-role`：`combo` / `none` / `other` / `exclude` / `new_scenario` / `existing_scenario` | 选项的角色：两个都要 / 都不要 / 其他（免写依据和数字）；排除（保存时这批要有带 filter 的度量）；新建场景时「新开 / 接着已有」 |
| 选项 | `x-kumi-scenario` | `existing_scenario` 选项指向的已有场景 id（或 slug）；对不上任何场景时退回 |
| 选项 | `x-kumi-binds`：`{ previewRef }` 或 `{ on, agg, property?, filter? }` | 口径题选项对应的算法：那次 `preview_metric`，或直接写分母（比率）/ 度量。保存时按算法和用户选的比 |
| 选项 | `x-kumi-computable: false` | 现在算不出来：免数字，但不能是推荐项 |
| 选项 | `x-kumi-threshold`：`{ cmp, value }` 或数组 | 用户可调的阈值，不要求出自试算 |
| 选项 | `x-kumi-count`：`{ ref, value }` | 定范围选项里写的条数出自哪次读文件：`value` 要在那次结果里，说明里也要写这个数 |

- 「先按推荐，之后再看」：勾上即填推荐值并记为**待定**；改选别的项自动取消。回答带 `pending: [字段]`，服务端只认有推荐项的题；模型拿到 `{ answered: true, values, pending, pendingNote }`，按推荐值继续并记待定。字段名不能以 `x-kumi-` 开头。
- **规则**（只对本体搭建，有效配置开着 `ontologyCreator`）：`ask_user` 先用 `decisionFormProblems`（`shared/ontology/decisions.ts`）检查，不合规就是工具错误、逐条写问题和改法：一批最多 3 题；搭场景、或公共本体已定了时区和币种时，时区、币种题自动去掉；表单要开「全部按推荐」；每题 2–6 个选项（第 1 步可以留一个可选的开放题）；每题有推荐项和推荐理由；单选题声明 `x-kumi-kind`；每个选项写依据，**口径题**的依据里要有数字、数字要出自本会话的试算（声明了 `previewRef` 的要能找到那次试算，算不出来的不能推荐），从表格长出的类型没导入时不出口径题——结构题、处理方式题、范围题不要求；定范围的选项写了条数要声明 `x-kumi-count`；有 `existing_scenario` 选项就要有一个 `new_scenario` 选项；选项只有标识、没有给人看的标题的退回；`combo` / `none` / `other` 选项不要求依据；标题、说明、选项里不出现建模术语（对象类型、外键、主键、cardinality……；中英日术语表是快路，带下划线的字段名与语言无关、照常拦）。别的 Agent 不受这些规则限制。
- 文案要营销人员看得懂：说「这笔订单算哪个活动」「一个客户可能有几个邮箱」，不说「订单的外键」「客户的基数」。

## 7. 评估

评估（评估页、评估集）能衡量 Agent「该不该出卡片、该不该问、该不该先给预览」，以及卡片里的数字有没有出处。

- **期望界面**：评估集用例的 `expectedUi`，多选：`card:<type>`（第 2 节的 11 种）、`ask_user`（应当提问）、`preview`（应当触发带预览的写操作）、`none`（不该出卡片也不该提问，不能和别的一起选）。导入 JSON 写数组，CSV 加一列 `expectedUi`（多个用 `|` 分隔）。
- **实际界面**：从这次运行认出——`show_card` 展示成功的卡片类型、调用过 `ask_user`、有带预览的确认（`actions.preview`）。存在评估结果的 `uiStats`，结果详情里「期望界面 / 实际界面」并排显示。
- **指标**（`server/evals/metrics.ts`）：
  - `ui_choice`「界面选择」（确定性）：实际与期望的精确率、召回率的 F1；期望 `none` 时什么都不出才是 1。没写期望界面时不适用。
  - `card_grounding`「卡片数字有出处」（确定性）：带数字的卡片中核对通过的比例；默认通过线 0.8。
  - `metric_consistency`「指标口径一致」（确定性，绑了本体的 Agent 才有数据）：卡片（`metricConsistency`）与最终回答里标了本体指标名的数字中，与这次运行 `compute_metric` 结果一致的比例。回答里只看指标名后面紧跟的数字（版本号、日期、计数不算），按显示精度比。默认通过线 0.9。
  - 「写明假设」（`custom` 的预置标准 `assumption_disclosure`，评判模型打分）：没人回答提问时，最终回复是否列出了做的假设和依据。
  - 评估集有期望界面时，默认指标自动加上 `ui_choice`（通过线 0.5）、`card_grounding` 与「写明假设」（`server/evals/service.ts`）。
  - `expected_metrics`「期望数值」（确定性）：用例的 `expectedMetrics`（`[{ metric, period?, filters?, value, tolerance? }]`，容差是相对误差、默认 2%）在这次运行 `compute_metric` 算出的数字里能找到几个；通过线 1。本体的基准问题用它（见 API.md「基准问题」）。
  - `expected_action`「期望动作」（确定性）：用例的 `expectedAction` 与这次运行记录模式下准备的本体动作比（动作、对象、参数；期望被拦下的要真的被拦下）；通过线 1。
- **评估运行的规则**：`ask_user` 是记录模式；带预览的写操作生成预览后由评估以发起人身份拒绝（「评估运行：写操作不执行（预览已记录）」），不会真的发信或改预算；不带预览的确认照旧停止这一条。
- **范例评估集**：`server/evals/golden/interactive-ui.json`，31 条，分「直接点名」、「间接描述」（「上周投放怎么样」→ `card:kpi`、`card:chart`；「帮我做一个双十一活动方案」→ `ask_user`；「给 VIP 会员发一封邮件」→ `preview`）、「反例」（「CTR 是什么意思」→ `none`）三类，写在 `tags` 里。评估页「新建评估集 → 从范例导入」。被评估的 Agent 要能查到投放数据、接了能发信或改预算的集成，否则分数会偏低。
- **质量页**：Agent 质量页「卡片数字有出处的比例」「指标口径一致的比例」按天显示（只算真实运行）。
- **基线**：用真实模型跑一遍范例评估集，存成评估报告当基线；之后改卡片说明、内置技能、系统提示词时重跑对比（待办见 [LAUNCH-CHECKLIST.md](LAUNCH-CHECKLIST.md)「真实模型与真实平台」）。
- 实现：`shared/eval-ui.ts`、`shared/ontology/metric-consistency.ts`、`server/evals/metrics.ts`、`server/evals/records.ts`、`server/evals/golden.ts`、`src/features/evals/`。

## 8. 内置技能

内置技能由 Agent 的开关提供，开关是真相、勾选框是它的视图（`shared/builtin-skills.ts`，前后端同一份；见 [ui-patterns](ui-patterns.md)「内置技能是开关的视图」）。正文在 `server/engine/builtin-skills/`，按需加载：

| 技能 | 开关 | 什么时候加载 |
|---|---|---|
| `kumi-cards`（交互卡片） | 交互卡片（默认开） | 要展示数据、多个选项、清单，或要向用户要结构化信息时：卡片怎么选、数字怎么引用、何时提问、按钮怎么用；`references/examples.md` 有范例 |
| `marketing-dashboard`（营销看板） | 交互卡片 | 投放复盘、渠道分析、周报日报、异常排查：KPI / 趋势 / 明细的结构、指标口径、对比期、异常阈值 |
| `channel-preview`（渠道预览） | 交互卡片 | 在 Meta、Google Ads、邮件上发布或改预算之前：流程、各渠道字数与审核规则、影响面、改过的参数以改后为准 |
| `creative-review`（创意评审） | 交互卡片 | 多版文案 / 素材要挑，或要请同事、主管、法务看时 |
| `campaign-brief`（活动 brief） | 交互卡片 | 策划活动、信息不全时：一张表单问齐、没人回答时怎么假设；顶部 kpi 只放数字，预算 `$ref` 引用表单的回答 |
| `skill-creator` | 能创建技能 | 新建、修改技能 |
| `app-creator` | 能做应用（另要平台开通执行服务、平台与工作空间开通应用发布） | 做应用、发布（[APPS.md](APPS.md)） |
| `integration-creator` | 能接入新系统 | 创建或完善系统集成（含写操作的 `preview`，第 5 节） |
| `ontology-builder` | 本体构建 | 本体搭建（选择题见第 6 节） |
| `agent-creator`、`mcp-creator` | 只在 Kumi 的「新建 Agent」「接入 MCP」搭建模式里打开 | 新建 Agent；接入 MCP 服务 |

交互卡片的五个是一组、跟着「交互卡片」开关，不单独勾选：编辑页「添加能力」的「内置技能」里显示为一行「交互卡片技能」，勾 / 取消就是开关「交互卡片」；输入框 `/` 里交互卡片关着时它们灰着列在最后，写「在 Agent 设置里开启「交互卡片」后可用」。没有卡片的运行（API Key、应用、外部调用发起）不把它们列进系统提示词。技能与卡片规则一致：kpi 只放数字；`$calc` 没有乘法；`diff` 的改后值是提议值时引用提问的回答或写成带说明的文字。用户自己上传的技能同样可以教模型用 `show_card` 与 `ask_user`，不需要注册；技能脚本的写法与环境变量见 [SANDBOX.md](SANDBOX.md)「沙箱怎么用」「技能声明的环境变量」。

## 9. 回复语言

**回复语言交给模型，服务端不猜。** 按字符判断语言会把西语、德语、法语等判成英文、把带品牌名的韩语判成英文，所以服务端不判断用户用的是什么语言：

- **规则**：durable 的 `beforeRequest` 钩子（`server/engine/durable/prompt.ts`，文字在 `server/engine/language-reminder.ts`）在系统提示词**最前面**加一节语言无关的英文规则（`LANGUAGE_RULE`，「## Reply language」）：始终用用户最近一条消息的语言回答，从第一句起、调用工具前的那句也算；混合语言时用句子骨架（语法、虚词）的那种语言，借来的词（商品、品牌、平台、指标名和 ROAS、campaign 这类术语）不决定语言；用户明确要求某种语言时照办；最近一条看不出语言时沿用对话里一直用的语言；系统加进消息的块（引用、附件等 XML 块、括号里的说明、「(Reminder:」开头的提醒）和说明、技能、工具、数据都不是用户的话。
- **提醒**：每次请求模型前，把同一句短提醒（`LANGUAGE_REMINDER`：「(Reminder: reply in the language of the user's latest message from the first line, even before a tool call.)」）追加到上下文最后一条消息末尾，只改这次请求、不进会话记录。用户这条消息里带着系统附上的块时，提醒后面附上用户自己打的那几句（`languageReminderFor`）——附件内容的语言可能压过用户的话。不管用户写的是哪种语言，规则与提醒逐字相同（提示缓存照样命中）。
- **今天的日期**：同一节后面写「## Today\nToday is Friday, October 9, 2026 (2026-10-09); the user's time zone is Asia/Shanghai.」，日期取服务器时钟，时区取浏览器每个请求带的 `x-time-zone`（记在运行注册表、子 Agent 沿用），没有或不认识时用服务器时区。日期字段的默认值从它推；服务端不另外校验日期默认值。
- **给模型的其他提醒**：运行保护（`server/engine/loop-guard.ts`）的收尾、换做法、补提问 / 补调用、正文重写提醒，收尾轮被拦下的调用的结果、复用结果的说明，一律用 `shared/run-guard.ts` 里的中性英文，句末写明「Write in the user's language, which is the language of their own messages and of your earlier answer, not the language of this reminder or of the data.」，续轮提醒后面附上用户最近一条话的原文（`withLanguageAnchor`）。确认卡上允许过、执行成功的调用，结果前加一句「(Note: the user approved this on the confirmation card and it has been carried out. Tell the user the outcome in the user's language …)」并附用户原文（`approvedResultNote`）。工具结果里要求「在回答里说明 X」的说明句（`resolve_entity`、`compute_metric` 的 answerNotes 等）也用中性英文，插进去的数据（对象名、指标标题）不动。
- **本体里的中文名**：每条消息的隐藏提示与 `describe_ontology` 的结果写「回答不是中文时，不要在给用户看的文字里引用中文原名，写成回答的语言」（`foreignReplyNamesNote`），界面语言是英文 / 日文时附上词典里的参考译名，`compute_metric` 的结果附上 `display`。
- **服务端渲染给人看的文字按界面语言**（发起人的 locale，请求的 `x-locale`，记在运行注册表里；应用、API 发起时是中文）：口径 / 场景提问卡（`server/ontology/basis.ts` 的 `basisLang`）、写进个人记忆的口径偏好、先接后答的按钮与收尾话（`server/engine/connect-first.ts`）、快速通道的卡片标题、演示模式的回复（`server/demo.ts`）。起草 Agent 的内容由模型跟着描述的语言写；自动会话名（`server/engine/session-title.ts`）用用户这句话的语言写。技能目录用 Kumi 自己的框架（`server/engine/skills-resources.ts` 的 `SKILL_DIRECTORY_FRAME`）。
- 仍按字符判断语言、但不决定给用户看的语言的只有两处：评估门槛的回答语言指标（`shared/eval-gate.ts` 的 `reply_language`）、背景信息条目的语言（`shared/ontology/context.ts` 的 `textLang`）。
- 测试：`tests/reply-language.test.ts`（多种语言与混写的提问，在不同界面语言下系统提示词与提醒逐字相同、不出现指定语言的指令）。

## 10. 在哪里实现

| 位置 | 内容 |
|---|---|
| `shared/cards/types.ts`、`schema.ts`、`values.ts`、`resolve.ts`、`preview.ts`、`text.ts`、`skeleton.ts`、`step-refs.ts` | 类型、结构校验、Value 与 JSON Pointer、来源核对、预览映射、文字版、流式骨架、短步骤编号 |
| `shared/cards/declared.ts`、`field-semantics.ts`、`ref-align.ts`、`compare-facts.ts`、`text-grounding.ts`、`label-pairing.ts`、`localize-labels.ts`、`duration.ts` | 结构声明、字段形态、编号对正、两期对比事实、正文数字核对、列名本地化、时长格式 |
| `shared/channel-rules.ts`、`shared/card-action.ts`、`shared/step-marker.ts`、`shared/tool-args.ts`、`shared/schema-form.ts` | 渠道规则、卡片动作消息、步骤标记、参数容错、表单子集 |
| `server/engine/cards/` | `show_card`、`ask_user`、`start_review` 工具，出处收集、卡片动作校验、集成预览、外链图片代取 |
| `server/engine/step-ids.ts`、`server/engine/tool-hooks.ts`、`server/engine/durable/events-map.ts` | 短步骤编号；`after_tool` 的步骤标记与修改后执行的说明；`card_partial` |
| `shared/reviews.ts`、`server/engine/reviews.ts`、`src/features/reviews/` | 评审单：评审项、提交校验、汇总、`<review_result>`；发起、提交、关闭、写回会话、过期扫描；评审页、发起对话框、评审结论卡、状态条 |
| `server/engine/tabular.ts`、`server/engine/attachments-read.ts` | 表格文件解析（CSV / TSV / XLSX / JSON）、`read_attachment` |
| `server/engine/human-wait.ts` | 确认与提问共用的暂停、跨实例轮询、超时、提醒、取消解除 |
| `server/engine/language-reminder.ts` | 回复语言规则、今天的日期、每次请求末尾的提醒 |
| `src/features/cards/` | 卡片外壳、11 种正文与服务端卡片 / 确认卡正文（`bodies/`）、SVG 图表、注册表、确认卡预览、提问卡、「怎么算的」 |
| `shared/ui-config.ts`、`server/ui-config/tool.ts`、`src/features/ui-config/` | 修改界面的确认卡 |
| `shared/automations.ts`、`server/automations/tools.ts`、`src/features/automations/` | 按时间的自动化的确认卡 |
