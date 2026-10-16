# 交互卡片

Agent 在会话里用卡片展示数据、多个版本和清单，写操作在确认卡上先给出「发出去的样子」。这份文档写给写技能、写系统集成、做应用的人：卡片有哪些、JSON 怎么写、数字怎么核对、预览怎么声明。设计见 [2026-10-08-interactive-ui-design.md](superpowers/specs/2026-10-08-interactive-ui-design.md)。

- 卡片是数据，不是代码：由 Kumi 的组件渲染，Markdown 走受限渲染，邮件 HTML 在不执行脚本的沙箱里显示。
- 卡片上的按钮从不直接执行工具：点了只会把用户在卡片上的选择作为一条消息发给 Agent，要执行的事由 Agent 在下一轮调工具，照常确认、审计。
- Agent 编辑页「记忆与资产」里的「交互卡片」可以关（默认开）。API Key 与应用发起的运行没有卡片（没有界面）。写操作的预览不受这个开关影响。

## 1. show_card

```jsonc
show_card({
  "type": "kpi",                         // 见第 2 节
  "title": "近 7 天投放",                 // ≤ 80
  "subtitle": "10/1–10/7 · 对比前 7 天",  // ≤ 160，可选
  "data": { … },                         // 按 type 的结构，≤ 64 KB
  "sources": [{ "stepId": "call_abc" }], // 数字的出处，≤ 10
  "actions": [ … ],                      // 第 4 节，≤ 4
  "note": "CPA 环比上升 32%，主要来自 Meta"  // ≤ 300，可选
})
```

每个工具结果开头有一行 `[step:<toolCallId>]`（会话界面不显示），`sources[].stepId` 与 `$ref` 用的就是它。一次运行最多 8 张卡片。卡片规格与核对结果存在工具结果的 `details`（随会话保存，刷新、分享、导出都在）；模型只拿到一句摘要，例如：

```
已展示卡片「近 7 天投放」（kpi）[step:call_x]；数字核对：3 个全部有出处
已展示卡片「…」（kpi）[step:call_x]；数字核对：1 个数字没有找到出处，已改用文字显示：data/items/1/value。部分数字未核对，请用同一个标题、用 $ref 重新调用 show_card（引用工具结果里的值，或在 sources 里补上出处），新卡片会替换这张
```

结构不对时是工具错误，原因写清字段路径（`data.items：至少 1 项`），模型改了再调。字符串化的 JSON、多包一层 `{ "card": … }` 会被自动纠正；字符串不是合法 JSON 时报「data 是字符串且不是合法 JSON（第 N 个字符附近），请直接传对象」（`sources` / `actions` 是「……请直接传数组」）。所有工具都是同一种处理（`shared/tool-args.ts`）：`ask_user` 的 `form`、集成 / 应用 / MCP / 自定义工具里只接受对象或数组的参数、整份参数被写成字符串，都按 schema 解析回来，不合法就这样报错，不再交给 schema 报「must be object」。`ask_user` 的 `form` 另外先做保守修复（见 §4b「表单容错」）。

同一轮里一张卡片因为数字没核对上降级了、后面又展示了同标题的卡片（不论核对结果）或同类型且核对通过的卡片时，前一张在会话里收起成一行「「标题」已被下面的卡片取代」，点开能看原样（不删除，审计看得到模型最初展示了什么）。

要求重发的摘要都写明「只重发卡片、不写正文」（这一次只调用 show_card，不解释改了什么，还没写的回答放在重发之后）。模型仍在重发的那条消息里写了只有过程话的文字（每个分句都是「我先…」「稍等」「重新发一次」「改成引用结果」这类，`shared/run-guard.ts` 的 `isProcessNarration`；夹着结论或判断的不算）时，这段文字不显示、卡片照旧：会话详情按 `server/engine/durable/read.ts` 的 `supersededEntries` 去掉，运行中发 `message_hidden { id, textOnly: true }`（门槛 H01：这句话会顶掉第一句结论）。

## 2. 组件目录

标 **Value** 的字段是要核对的数字（第 3 节）。图片写 `{ "assetId": "…" }`（资产库里的图片）或 `{ "url": "https://…" }`（必须在本会话的工具结果或用户消息里出现过，否则界面先不加载、显示「显示图片」）。

| type | data | 界面 |
|---|---|---|
| `kpi` | `items[1..6]: { label, value: Value, unit?, compare?: { value: Value, label }, goodWhen?: "up" \| "down" }` | 指标块；有 `compare` 时算变化率，按 `goodWhen` 着色并带箭头 |
| `table` | `columns[1..12]: { key, label, type: text\|number\|currency\|percent\|date\|link, priority?: 1..3, unit? }`；`rows`（≤ 200 行，或整行 `$ref`）；`select?: none\|single\|multi` | 排序、超过 8 行时可筛选、行选择；放不下的列收进每行「更多」，最多显示 6 列；挑列顺序：`priority`（用户问到的指标标 1）→ 第一列 → 数字列 → 其余；超过 20 行先显示 20 行；每列至少留出 min(内容, 8 个半角字) 的宽度，短的文字列（状态、渠道）不换行 |
| `chart` | `kind: line\|bar\|stacked_bar\|donut`；`x: { key, label, type: category\|time }`；`series[1..8]: { key, label, unit? }`；`rows`（≤ 366 个点，或整行 `$ref`）；`unit?` | 折线 / 柱状 / 堆叠柱 / 环形；悬停看数值；≥ 2 个系列时有图例，点击开关系列；随时可切到「表格」。折线 / 柱状里可见系列量级差 10 倍以上时自动分左右纵轴（小的一组在右轴，图例写「· 右轴」，`src/features/cards/charts/axes.ts`）；副标题说了「对比上周」而卡片里没有对比数据时那一段被去掉（`shared/cards/comparison-claim.ts`） |
| `compare` | `items[2..12]: { id, title, body（Markdown ≤ 2000）, image?, meta?: [{ label, value }], tags? }`；`select?: single\|multi`；`score?: none\|stars` | 选稿：选中、打星、逐条批注；正文列宽 < 560 时单列 |
| `checklist` | `items[1..50]: { id, text, detail?, severity?: high\|medium\|low }` | 逐条「采纳 / 忽略」 |
| `timeline` | `items[1..60]: { id, start, end?, title, channel?, status? }` | 排期，日期都认得时画出在整个周期里的位置 |
| `diff` | `rows[1..30]: { label, before: Value \| 文字, after: Value \| 文字, unit? }` | 变更前后，数字附变化率 |
| `meta_ad` | `{ pageName, pageAvatar?, placement: feed\|story, primaryText, headline?, description?, media[1..10], cta, linkUrl, displayUrl? }` | Facebook / Instagram 广告样子；手机 / 桌面；正文超过 125 字像平台一样折叠 |
| `google_ad` | `{ type: "responsive_search", headlines[3..15], descriptions[2..4], finalUrl, path1?, path2?, sitelinks? }` | 搜索结果里的样子；轮换组合；全部素材与长度 |
| `email` | `{ fromName, fromAddress, subject, preheader?, html?, text?, recipients?: Value, sendAt? }` | 发件人、主题、预览文本；HTML 在无脚本沙箱里，外部图片点「显示图片」才加载；HTML / 纯文本、桌面 / 手机 |
| `channel_post` | `{ platform, account, avatar?, text, media?, link?, scheduledAt? }` | 其他社媒的通用帖子 |

`cta` 取 Meta 的枚举：`LEARN_MORE`、`SHOP_NOW`、`SIGN_UP`、`SUBSCRIBE`、`CONTACT_US`、`DOWNLOAD`、`BOOK_TRAVEL`、`GET_OFFER`、`GET_QUOTE`、`APPLY_NOW`、`ORDER_NOW`、`WATCH_MORE`、`SEND_MESSAGE`、`NO_BUTTON`；按钮文字按界面语言显示，广告正文原样。

`unit`：`currency:USD`（币种来自数据，不按界面语言换算）、`percent`（值是比例，0.025 显示 2.5%；绝对值大于 1.5 的按已经是百分数处理）、或任意文字（「次」「人」）。不知道单位（例如数据里没写币种）就不设 `unit`；`unit` 里不写说明文字（「（币种未标注）」），要说明写在 `subtitle` 或 `note`。

表格的数字列没写 `unit` 时，核对阶段按引用的本体指标结果补（`shared/cards/resolve.ts` 的 `withMetricUnit`）：引用的是金额指标（`compute_metric` 结果 `metric.format: "currency"`）的 `value` / `previous` → 金额列，币种取那一行的 `currency`；`$calc` 的 `ratio` 金额 ÷ 非金额（单客成本）、`sum` / `avg` 等第一个参数是金额 → 金额列；百分比指标或 `pct_change` / `share` 写成 `number` 列 → 百分比列；计数和分子分母不补。显示时一列数字统一小数位（`src/features/cards/format.ts` 的 `columnDigits`：金额有小数就都 2 位、都是整数或都上千 0 位；百分比 1 位、有不到 1% 的 2 位、都是整百分数 0 位；数字按这列最多要的位数，最多 2 位）。「来源：」里显示文字相同的出处只写一次（同一指标算了几次）。

### 渠道规则（提示，不阻止）

| 渠道 | 规则 |
|---|---|
| Google 搜索广告 | 标题 ≤ 30、描述 ≤ 90、路径 ≤ 15（中日韩文字、全角符号按 2 计）。条数（标题 3–15、描述 2–4）是硬性的，违反直接报错 |
| Meta | 正文建议 ≤ 125 字（超过显示「可能被折叠」）、标题 ≤ 40、描述 ≤ 30 |
| 邮件 | 主题建议 ≤ 60、预览文本 ≤ 90；HTML 与纯文本里都找不到退订（unsubscribe / 退订 / 配信停止 / `{{unsubscribe}}` / `*\|UNSUB\|*` 等）时提示 |

规则在 `shared/channel-rules.ts`，卡片与确认卡共用。以后加渠道 = 加一个组件 + 一组规则 + 在 channel-preview 技能里加一节。

## 3. 数字写法与来源核对

Value 有三种写法：

```jsonc
12345.6                                              // 直接写：要在 sources（和 $ref 引用到的步骤）的结果里找得到
{ "$ref": "call_abc#/data/rows/0/spend" }            // 引用：toolCallId + JSON Pointer，服务端取值
{ "$calc": { "op": "ratio", "args": [ {"$ref": "call_abc#/data/revenue"}, {"$ref": "call_abc#/data/spend"} ] } }
```

- `$calc` 的 `op`：`sum`、`avg`、`min`、`max`（参数可以是数组引用，自动展开）、`ratio`（a / b）、`diff`（a − b）、`pct_change`（(a − b) / b）、`share`（a / 其余参数之和）。嵌套最多 3 层。CTR、CPA、ROAS、环比这类派生指标一律用 `$calc`，不要算好再写。
- 表格、图表的行可以整体引用：`"rows": { "$ref": "call_abc#/data/rows", "map": { "channel": "/name", "spend": "/metrics/spend" } }`，按 `map` 从每一行取值（≤ 200 行）。

核对规则（`shared/cards/resolve.ts`，在 `show_card` 里同步执行，记 span `kumi.card.verify`）：

1. 能当出处的步骤：本会话主分支与这次运行派生的子 Agent 上的工具结果，不含出错的结果与 `show_card` 自己；`read_reference`、`read_attachment` 读到的内容、提问的回答（`{ "$ref": "<id>#/values/budget" }`）也算。用户在消息里打的字不算；用户上传或 @ 的数据文件本身也不算——模型要先用工具读出来，引用那次结果的 `[step:…]`（拿附件 id 当出处是无效出处）。找不到的 `stepId` 记为无效出处。`sources` 里写了 `show_card` 的 id（这张卡片自己，或之前的卡片）：静默忽略，不算无效出处、不影响核对（卡片不是数据，模型常顺手写上自己的 id）。`data` 写成不合法的 JSON 字符串时直接报「data 是字符串且不是合法 JSON（第 N 个字符附近），请直接传对象」。
2. `$ref` 取到数字或数字字符串（`"1,234.5"`、`"12.3%"`、`"¥38.6"`）就通过；取不到或不是数字算没核对上。
3. 直接写的数字：在出处的所有数字里找，容差是写法显示精度的半个单位（写 12.3 能对上 12.34），百分比互认（12.3 ↔ 0.123）。
4. `$calc` 的参数逐个核对，全部通过才算通过。
5. 要核对的字段：`kpi` 的 value / compare，`table` 的 number / currency / percent 列，`chart` 的系列值，`diff` 里的数字，`email.recipients`。文案不核对。
6. `table` 声明了却**每一行都空**的列（null、没写、空白；0 不算空）：工具结果写明「列「CPA」没有任何值，界面不显示这一列：补上数据（派生指标用 `$calc`）重新调用 show_card，或者去掉这一列」，界面把这些列藏起来（所有列都空时照常显示）。判断在 `shared/cards/resolve.ts` 的 `emptyColumnKeys`，工具结果与 `TableBody` 共用。

### 数据文件与纯文本怎么当出处

| 来源 | 工具 | 结果 | 卡片里怎么写 |
|---|---|---|---|
| 会话里上传的 CSV / TSV / XLSX / JSON 附件 | `read_attachment`（内置、只读、免确认、**不需要沙箱**；会话有已发送的附件时才有） | `{ id, name, type: "table", columns, totalRows, columnStats?, statsNote?, valueCounts?, rows: [{ 列名: 值 }], offset, truncated, note?, sheet?, sheets? }`（`columnStats` 是全表数值列的 `{ count, sum, avg, min, max, blank?, skipped? }`）；JSON 不是表格形状时 `{ type: "json", value }` | `{ "$ref": "<id>#/rows/3/revenue" }`、整列 `"rows": { "$ref": "<id>#/rows", "map": { … } }` |
| @ 的 CSV / TSV / XLSX / JSON 文件资产 | `read_reference` | 同上（`offset` 按行） | 同上 |
| @ 的数据表（应用的结构化数据表） | `query_table`（只读、免确认；`read_reference` 读表 = 结构 + 第一页） | `{ id, name, columns, total, rows: [{ _id, 列名: 值 }], nextCursor }`；带 `aggregate` 时 `{ id, name, columns, groups: [{ group, count, sum_amount, … }] }` | `{ "$ref": "<id>#/rows/0/amount" }`、`{ "$ref": "<id>#/groups/1/sum_amount" }`；整列 `"rows": { "$ref": "<id>#/groups", "map": { "channel": "/group", "spend": "/sum_spend" } }`。合计、平均、分组的数字让 `aggregate` 算，不要自己加 |
| 页面、消息、文本文件等纯文本 | `read_reference` | `{ content, … }` | `$ref` 指不进文本：把原文里的数字直接写进 `$calc` 的参数（`{ "$calc": { "op": "sum", "args": [52000, 61000] } }`），`sources` 写那次的 id；每个数字都要在原文里出现过（「5.2 万」对不上 52000） |

表格解析（`server/engine/tabular.ts`）：第一行是表头（空的叫 `col_N`，重名的加 `_2`）；纯数字的格子转成数字，「1,234」「12%」这类原样保留（核对时也认得）；结果附全表数值列统计 `columnStats`（合计用十进制精确加；「1,234」「¥1,200」「(300)」「-¥5」都算数字，「12%」、日期不算；非空格子 ≥ 80% 是数字的列才统计，不是数字的格子个数写在 `skipped`；个人信息列不算），模型的合计、平均照抄它，运行保护核对回答里的合计 / 平均（docs/ARCHITECTURE.md「total」）；XLSX 读共享字符串、行内字符串、数值、布尔，默认第一个工作表，`sheet` 选别的。一次默认 200 行、最多 500 行，结果不超过 64 KB，最多 60 列；截断时 `truncated: true`，`note` 写明「只返回了第 1–200 行（共 600 行），用 offset=200 继续读」。附件清单块里表格类附件旁写着用 `read_attachment` 读。

**任何一个没核对上，整张卡片降级为文字**（表格除外：表格只在没找到出处的格子上标出，顶部写「有 N 个数字没有找到出处，已在格子上标出」，出处照常显示）：顶部写「这些数字没有找到出处，只按文字显示」，`kpi` / `diff` 变成「标签：值」列表，`chart` 不画图、改成表格。全部通过的卡片底部显示出处，点了滚到对应的步骤。

### 本体指标的口径出处

出处是本体的 `compute_metric` 结果时，`ResolvedCard.sources[i].metric` 带结构化的口径（`CardSourceMetric`：名称、标题、平台 / 我方 / 场景口径、版本、范围 core 或场景、实时 / 团队维护、取数时间、取到数据的平台、口径一句话、`truncated`、多币种 `currencies`、所在本体 `ontologyId` 与当时的本体版本 `ontologyV`；字段对应结果里的 `provenance` 与 `ontology.id` / `ontology.v`）。卡片底部仍是「来源：」，不另起入口：

- 按界面语言写口径：「ROAS（平台口径）· 平台口径 v1 · 实时 · 含 Meta、Google Ads」（只有一个平台写「只含 Meta」，场景口径写「大促复盘口径 v3」，团队维护的写「团队维护」；公共本体还是没确认的默认本体时口径后加「默认口径」——「花费 · 平台口径 v1 · 默认口径 · 实时 · 只含 Meta」，确认后不再写，见 docs/ARCHITECTURE.md「默认本体」）；悬停看口径一句话；点了打开只读的指标抽屉（`src/features/ontology/SourceMetricDrawer.tsx`：卡片上标的口径版本的定义与版本历史，不试算。口径版本和当前一样时用当前已发布的定义；不一样时按 `ontologyV`（旧卡片没有时取「这个指标还是那个版本」的最近一次发布）从 `GET /ontology/:id/export?v=` 取当时的定义，顶上写「这是卡片计算时的口径 v1。当前已是 v2。」并给「查看当前口径」；取不到时显示当前的并注明，`cardMetric.ts`），抽屉底部「查看步骤」再滚到那次 `compute_metric` 的步骤。旧卡片没有 `ontologyId` 时公共指标按 core 打开，场景指标退回直接跳到步骤（`metricDrawerTarget`）。
- 结果被截断（实时查询有上限）或含多个币种（按币种分行、没有合计）时，「来源：」下面另起一行提示。带「怎么算的」的出处（下一条）没取全时，「来源：」这一行本身变成提醒色、前面写「没取全」，提示写明取到多少（「缺货款数 · 没取全：只取到 500 条，数字偏小」）。
- **「怎么算的」**（feat/trust-explain，静态稿 `kumi-mockups/trust-explain.html`）：出处里有本体指标时，「来源：」行右边一个开关（默认收起，`aria-expanded`），展开在卡片底部（`src/features/cards/ExplainPanel.tsx`、文字在 `explain.ts`），每次计算一块（同一指标算了几次——30 天和 7 天、黑色和黑红两件——各自成块，块标题写这一块的日期或哪件；范围完全一样的重复计算只留一块），每块固定三行：**口径**（算法「ROAS = 转化价值（平台自报）÷ 花费」/「可售库存 = 「商品款式」的「可售数量」之和」+ 平台口径 / 自有口径 + 度量或指标的业务说明）、**范围**（日期与天数，或「现在的数（不按日期）」；每天一行；时区；分组；筛选——对象编号换成名字，有链接名的商品带上链接名（「[Regina Pro] …（boots-reginapro-black）」），看得出是哪件；按主推记录换成的那件）、**数据**（实时从哪取、几点取、取全了 / 没取全取到多少、哪个来源失败；复用了短期缓存时只写「N 秒前取的」，不再同时写几点取的）。没取全时合计类（求和、计数）写「数字偏小」，比率、平均这类写「只算了取到的部分，可能和全量有出入」；给模型的 answerNotes 同样（比率不让说偏小）。**没有独立核对，所以不写「核对」这一行**（要有核对得另取一次平台自己的合计，属于新的调用，没做）。下面是参与计算的结果行（按天 / 按分组，先列 5 行，「看全部 N 行」原地展开，最多带 30 行；日期写「10/9」；比率另列分子、分母，金额带币种；分组格可换行、值那一列始终可见、不横向滚动，窄于 28rem 时只列分组与值），最底下一行灰字是技术标识（指标名、口径版本、本体版本、时区标识），「查看计算步骤」滚到那次 `compute_metric`。原始的平台记录（例如 412 行活动 × 天）没有存，要看得另起一次查询，没做。
  - 数据来源：`compute_metric` 结果本身（期间、时区、分组、截断与 coverage、sourceErrors、缓存年龄、结果行）+ 工具结果的 `details`（`MetricTrustDetails`，`server/ontology/trust.ts` 写：算法、期间对这个指标有没有用、时区来源、实际筛选、自动按主推那件 / 主推记录换成的对象、口径族里替用户选的口径）。`details` 只给界面，不进模型上下文；show_card 核对出处时把两者合成 `CardSourceMetric.explain`（`shared/ontology/trust.ts` 的 `metricExplainOf`），随卡片保存。模型看到的结果文字不变：`tests/trust-model-visible.test.ts` 用改动前生成的基准逐字比对。
- **「我替你做了这些选择」**：回答（没有文字时第一张卡片）上方一小块，最多 4 条，只在真的替用户做了选择时出现（`shared/ontology/trust.ts` 的 `assumptionsOf`，界面 `src/features/conversation/Assumptions.tsx`）：口径族里按个人记忆的偏好 / 用户跳过 / 没人能回答 / 按资产标准选了一个口径（`basisGate` 的 `trust`）；相对日期（最近 N 天、本周、上周、本月）解析成的日期、含不含今天、时区与来源（指标定义 / 本体设置）；按主推记录认的对象（`resolve_entity` 的 `details`：按记录直接给出，或同名几件里选了一件——后面真的按它的编号算了才算；`compute_metric` 自动按主推那件算）。今天、昨天、具体日期、只有一个口径、用户自己说了口径都不算。每条写半句来源；最后一轮、运行结束、能发消息时带「改」：就地单选（方向键移动，当前的那个默认选中），「按这个重算」替用户发一句普通消息（「把时间范围换成「最近 30 天」，按这个重算」「把主推的那件换成「…」（boots-reginapro-blackrubyred），按这个重算」「不按主推的那件，按全店重新算」；同名商品的选项写「链接名或标题里能区分的那段 · 状态 · N 件」，不露编号），走现有的发送流程，不新增工具。按记录直接认出一件、这一轮的结果里没有同名几件时，点「改」才按名字只读去取（`GET /ontology/same-name/:type?title=&oid=`，查看权限、服务端限时 8 秒，取不到就只给「全店」），回答不用等它。时区不能改（`compute_metric` 不接受时区），所以只写在时间那一条里，不单独给「改」。
- 同名的分组对象（`compute_metric` 按商品、按活动分组）：名称后面带能分出谁是谁的说法——主键是有意义的标识（商品链接名）时写它；主键是长串数字（广告活动的平台编号）时改写各不相同的状态、日期、短的文字属性或预算，单个分不开就两个合起来（「已暂停 · 日预算 3,000」），都分不出写「同名 · 第 N 个」，不露平台编号（真实模型走查 10-16「【xn】【大组】（meta · 120247406914880009）」）。这段名称模型也看得到，改动做过稳定性对照。
- **核对的补充（真实复测 r2，fix/trust-real-r2）**：
  - 表格一行的名字里写了链接名 / 编号（「黑红（boots-reginapro-blackrubyred）」），这一行的某个数引用的结果行分组值却是另一个链接名：当场退回并写明正确的行（`rowLabelProblems` 逐个引用比对，不再只看「整行引用同一行」）。
  - 引用到没取全的那一天（结果行 value 为 null、带 incomplete）不算「没有出处」：记进 `ResolvedCard.gaps`（data/rows/i/key → 只取到一部分 / 没取到），表格、图表按格子写字；数字列里写「—」的格子按同一列引用的同号行认出来；「不完整」「未取到」这类不带数字的说明不算一个要核对的数，也不算标了指标名的数，照原样显示。
  - `$ref` 引用的不是取数结果（「设置任务标题」），编号只差末一两位的相邻步骤才是：给模型的结果里提示「是不是 …」（`refNearMisses`）。整列都没有出处时卡片顶上写「「X」这一列的数字都没有找到出处，没有显示」，不说「已在格子上标出」。
  - 数字全是 `$ref` 时「来源」只列真正引用到的步骤；卡片的说明、副标题里没取整的长小数取两位；时间轴同一年的日期写「10/2」，标签按实际长度隔几个标一个。
  - 「怎么算的」的对象编号从 resolve_entity 候选、compute_metric 分组值、query_objects 行里认名字，认不出写「某个商品」；「我替你做了这些选择」以卡片引用的那次计算为准（没出卡片时每个指标按最后一次），具体日期重算时沿用前面预设的说法，含不含今天按取数时间在时区里的「今天」算。
- **核对的补充（真实复测 r3，fix/trust-real-r3）**：
  - 列名（表格列、图表系列、指标卡 / 对比卡的标签）写了时间——「上周 / 本周 / 上上周 / 今天 / 昨天 / 本月 / 上月」或具体日期段「10/5–10/11」——这一列引用的那次计算的期间却对不上，而卡片引用的另一次计算正好对得上：两列挂反了，show_card 当场退回，写明每一列该引用哪次计算（`periodLabelProblems`，按结果的取数时间与时区算「上周」，周一、周日开始都认；找不到对得上的另一次时不报）。给模型的退回文字是新的，做过稳定性对照。
  - 「我替你做了这些选择」：界面把卡片那一步（show_card 单独成块、不在步骤列表里）也交给 `assumptionsOf`（`turnSteps`），卡片引用了本周、上周两次计算时两条都列。
  - 卡片被退回、重发前后模型把整段回答写了两遍：前面那段（多段）几乎都被后面那段包含时只留后面那段（`duplicateLead`）。
  - 「怎么算的」的筛选条件写成业务话：「只算商品名称含「Regina Pro」」「只算花费大于 100」，不写 `contains`、`gt`；按「商品」和「商品名称」两个维度分组时，被另一段包含的那段不重复写。
  - 没取全的日子按实际结果行分：取数时「只取到一部分」、结果里一行都没有的日子写「没取到」，连着的才并成一段（`gapDays`，结果行列全时才这样分）；结果行里没给数的日子，分子、分母两列也写「只取到一部分 / 没取到」，不写「—」。
  - 库存这类不按日期的「现在的数」：给模型的说明不再要「期间含今天、平台数据可能还在更新」（`liveAnswerNote` 的 `current`）。
  - 往期对话参考（`chatHistoryText`）写明里面的数字是那次对话当时的数，不是这一轮查到的，不能当这一轮的数或对比基准，要提就写明是哪天那次对话里的数（真实复测 r3 q1：回答里「对比昨天同一时段约 3,540.44 USD」来自前一天对话的摘要）。
  - 按商品名「包含」筛库存（`product_title contains …`）：先在商品里找到这几件再按编号直接读，不翻全店款式（之前到时限被判成没取全、「只取到 112 条」）。
- **核对的补充（真实复测 r4，fix/trust-real-r4）**：
  - 按对象的标识分组（「handle」「product_id」「商品链接名」「product.handle」，或度量所在类型上指向它的外键 `product_handle`）就是按那个对象分组（`objectDimensionOf`）：每件一行，同名不同色分开，不报错；声明过的维度本身优先。筛选键写成属性的标题或同义词（「handle」）也认，和实时取数的 where 一样。
  - 真不能分的维度报错时，可选维度附业务说明：「product（商品：每个商品一行，同名的也分开）」「product_title（商品名称：同一个值合成一行）」。
  - 卡片出处的 stepId 写成了引用（「call_…#/rows」）时按那一步认，不报「出处无效」，「来源」里带上它的标签。
  - 工作卡片的「N 个失败」如实计数：普通工具后面又失败的不算「重试过 / 换了做法」，做成了（或还在做）才算；发布、提问、卡片照旧看最后那次。
  - 往期对话参考里「没取全、数字偏小、平台响应慢」这类说法也只是那次的情况，这一轮取全没取全只看这一轮的工具结果（真实复测 r4 q4b：取全了的 2,577 件被写成「Shopify 响应偏慢，数字可能偏小」，来自前一次同题对话的摘要）。
- **核对的补充（真实复测 r5，fix/trust-real-r5：核对能被绕开的几处）**：
  - **正文数字的出处**（`shared/cards/text-grounding.ts`；出处里的文字先抹掉日期、时间、编号再收数，r7 起）：最终回答里像业务数的数（带小数、≥ 100、百分比、万 / 千），和到这一轮为止的工具结果（出卡片、任务标题不算——卡片里的数是模型自己写的）与用户说的话对照。四舍五入、整百整千、写成约数的差 ≤ 0.5%、×100、算出来的数（值、合计、分子分母）里两个数的和 / 差 / 比 / 变化率都算对得上；日期、时间、年份、版本、带字母的编号（JP-22.5、v13）、序号、写明是往期对话里的数的句子不算。对不上的：运行保护补一轮重写（列出那几个数，`GROUND_REMINDERS`；单独一次，别的重写提醒用过也还能再提醒），界面在回答下面写一行「回答里的 … 在取到的结果里找不到出处，以卡片和「怎么算的」里的数为准」（`answerGrounding.ts`，界面自己算）。误报率：真实复测 r1–r7 的全部 156 段回答标出 5 个不同的数，都是真错（r5 q4b 自己加总的 1,370 / 376 / 122，r3 q1 往期对话里的 3,540.44，r7 q7 算错的差额 694.77）。
  - **卡片替换**：前一张没核对上（有没出处的格子），同一轮后面的卡片不论标题、类型都替换它；下一张只是把没出处的那几列 / 那几项删掉时，结果里提醒模型问题没解决，要改成引用正确的计算。
  - **选对维度**：describe_ontology 的指标带 `dimensionGuide`（「商品：每个商品一行，同名的也分开」「商品名称：同一个值合成一行」），compute_metric 的说明写明问「各颜色 / 每件」按对象维度分组；按名称分组把同名的几个对象合成了一行时，结果的 warnings 提醒改按对象分组。
  - **行的日期**（`rowDateProblems`）：表格行名写星期几（周一）、第几天（第 1 天）或日期（10/6）时，每个格子引用的结果行的日期要和它对得上（按列名的期间推出该是哪天）；对不上当场退回，写明该引用哪一行，或这一天不在那次计算里。
  - **列的期间**：列名的期间（「上周（10/5–10/11）」）没被这一列引用的计算整段覆盖时（补算漏了 10/5），退回并写明缺了哪几天。
  - **按格子实际引用的那次计算写提示**：卡片出处带 `refRows`（卡片引用了这次结果的哪几行）；没取全的提示行、出处行的提醒色、「怎么算的」的「数据」一行只看这几行——都取全了就不再提醒，写「这次取数没取全，卡片只用了其中取全的 9/28–10/4」。
- **核对的补充（真实复测 r6，fix/trust-real-r6）**：
  - 主推只是同名几件里的一件（q9「主推那款每个颜色的库存加起来」只算了黑色一件）：resolve_entity 按主推记录认出时，说明里写清楚「只问主推时才只算它」；按名称找时看到了同名的其他几件就列出来（带 _oid），问「每个颜色 / 所有颜色 / 每一件 / 加起来」时按 product 分组算合计；记录里写了链接名、按主键直接取的（没看到同名几件，不为它另翻商品列表）写「同名的可能还有其他几件，先用 resolve_entity 按名称找全」。
  - compute_metric 的说明写明：同名的不同颜色、不同款是不同的对象，按对象维度分组就是逐个颜色看，不要说本体不能按颜色拆（维度说明 dimensionGuide 照旧是「每个商品一行，同名的也分开」——加上「颜色」对广告活动这类维度读起来不对）。
  - 「按你之前定的」「本体不支持按颜色拆」来自往期对话参考（前几次同题对话的摘要里有这两句）：参考说明写明往期定下的范围、口径和「能不能做」的说法不等于用户这一轮定的。
  - 取数之后、出卡片之前的一句引子（短、没有数字、后面先是卡片再是回答，例如「数据齐了，出一张对照表。」）收进过程区。
  - 「怎么算的」的范围：同名的几件只写一次名称，后面跟各自的链接名（`sameTitleOnce`）。
- **核对的补充（真实复测 r7，fix/trust-real-r7）**：
  - 对象那一行的格子引用了分组结果的合计（`#/total`、`#/topTotal`）：当场退回，写明这一行该引用它自己那一行（`totalRowProblems`）；只有行名是「合计 / 全部」这类的行能引用合计。`$calc` 的参数里一个 `$ref` 都没有、全是常数时按直接写的数核对：每个常数都要能在出处原文里找到（上传表格、纯文本里出现过的数），0 太常见、对不出来处，不算（`sum(0)` 判为没有出处）；带 `$ref` 的照旧（÷7、×100 这类常数不用有出处）。
  - 按对象分组、筛选里又列明了是哪几个对象（filters 写了 _oid，或按主推记录换成的）：计数、求和类指标在范围内没有记录的对象也给一行 0，卡片能引用到 0；比率、平均不补，全店分组不补。
  - 正文数字的重写：重写整段回答时，运行保护清掉这段已经写出的回答（提醒本身不作为消息保存，之前藏起来的那段仍算在回答里，重写名额被它用掉——真实复测 r7 q7）；重写稿里又冒出上次没提醒过的数时再给一次（最多两次）。
  - 本周 / 本月只算到今天：结果说明里写后面几天「还没到」，不是没取到。
  - 「我替你做了这些选择」：具体日期只在和前面同一指标的预设期间有重叠时（重算）才沿用那个说法；不重叠的是另一次计算，不列。
  - 卡片、回答里的「tool total」「topTotal」「#/rows」这类工具结果说法算露了实现细节。
- **核对的补充（真实复测 r8，fix/trust-real-r8）**：
  - 汇总行的认法：行名是合计 / 总计 / 小计 / 汇总 / 整周 / 全周 / 整月 / 平均 / 均值 / 全部 / Total / Sum / Avg / 合計 这类的行可以引用合计；行名不是这些、但这一行的格子全都引用合计（`#/total`、`#/completeTotal` 等），而且引用的结果只按日期分组（没有对象行可指）时，也当汇总行（真实复测 r8 q8「整周」）。按对象分组的结果，对象那一行引用合计照旧退回；退回文字写明「汇总行请把行名写成「合计」」。
  - 问「每个颜色 / 所有颜色 / 每一件 / 加起来 / 合计」（中英日，`wantsAllVariants`）时，`resolve_entity` 按主推记录或按名称认出的那件如果有同名的其他几件，这一轮的范围直接给同名的全部几件（`scope: "same_name"`），说明里写按「商品」分组、filters 写这几件的 _oid、颜色照 candidates 写不要自己起名；只问主推那件（「一共多少件」）时不变。
  - 按日期分组、有的日子只取到一部分时，结果另给 `completeTotal`（只算取全的那几天；求和 / 计数把那几行加起来，比率把分子分母各自加起来再相除；带 `days`），说明里写 total 含只取到一部分的日子、说「这 N 天的合计」要用 completeTotal。
  - 「我替你做了这些选择」：用户说了相对期间（最近 N 天、上周、本周、本月），模型自己换算成具体日期、日期和那个说法前后差不超过 2 天时，`details.period.saidAs` 记下那个说法，选择里按它列出具体日期。
  - 评估过、没做的：正文里自己起的颜色名（模型会把日文颜色名译成中文，按原文对照误报多）；正文「N 天合计」的文字识别（说法太多，改由 completeTotal 在数据上给对的数）。
- 「平台口径」按出处判断，不按标签（M2-9 验收，`platformReportedSteps`）：数字来自集成动作的原始结果，或本体查询（`query_objects`）结果里被平台口径指标用到的属性（例如每日广告花费的转化价值、花费），那个出处加「平台口径」（`sources[i].platformReported`），避免和自有口径混看；来自 `compute_metric` 的出处自己写口径；「累计订单数」这类名字里碰巧带指标名、但不是平台口径用到的属性不标。工具步骤的出处名（「查询对象」）按界面语言显示。
- 绑了本体的运行，核对结果另带 `metricConsistency: { labeled, consistent }`：标签对上指标标题、标题的英文 / 日文译名（术语词典，与 `compute_metric` 结果的 display 同一套）、同义词或名字（取最长的叫法，「ROAS（平台口径）」不算成「ROAS」）的数字有几个（引用数据表——表格资产、`query_table`、附件——的数字不算：那是用户自己的数据，不是本体指标），其中用 `$ref` 引用同一指标（含对照口径、变体）`compute_metric` 结果里 `value` / `previous` 的有几个。有不一致时工具结果提醒模型改用 `$ref`：「指标口径：N 个标了指标名的数字里有 M 个不是 compute_metric 算出来的…」。

## 4. 卡片动作

```jsonc
{ "id": "use", "label": "用选中的版本", "kind": "reply", "style": "primary", "requires": "selection" }
{ "id": "keep", "label": "存起来", "kind": "save" }
{ "id": "doc", "label": "打开报告", "kind": "open", "target": { "assetId": "page_…" } }   // 或 { "url": "https://…" }
```

- `reply`：把卡片上的状态（选中的行 / 版本、打的星、批注、清单的采纳 / 忽略）连同按钮作为下一条用户消息发出：一行给人看的话（按发送人语言，例如「点了「用选中的版本」；选了「版本 B」；「版本 B」批注：语气再强一点」）+ `<card_action>` JSON 块（给模型，界面不显示）。会话在运行时排进「本次运行结束后作为新一轮开始」。`requires: "selection"` 的按钮没选时不可点，卡片上写明原因。
- `save`：存进资产库（「存下来的消息」，正文是卡片的文字版，资产详情页用同一套组件渲染）。卡片右上角 ⋯ 菜单也能存。存之前先起名（默认卡片标题，可改）；之后在资产详情页的 ⋯ 里可以重命名。

有动作的卡片，动作栏吸在会话滚动区底部（与确认卡相同），长的对比卡片往下看时按钮一直在。
- `open`：打开资产或外部链接。
- `review`：发起评审（第 4c 节）。只在 `compare`、`checklist`、`meta_ad`、`google_ad`、`email`、`channel_post` 卡片上有效，别的卡片上写了不显示；对会话没有编辑权限、或这张卡片已经在评审中时也不显示。

接口：`POST /sessions/:id/runs` 或 `POST /runs/:id/steer` 带 `cardAction: { stepId, actionId, state }`，`state` 里的 id 必须在卡片里，批注每条 ≤ 500 字；查看者不能点。

## 4c. 评审单

把一张卡片交给同事评审，结论带回会话（设计 §6）。评审单是资产（类型 `review`，资产库里叫「评审单」，名称是卡片标题，所有者是发起人，默认私有），存着发起时的卡片快照。

- **能评审的卡片**：`compare`（每个版本是一项，`score: "stars"` 时评审人可以打星）、`checklist`（每条是一项）、`meta_ad` / `google_ad` / `email` / `channel_post`（整张是一个整体，只有整体意见）。
- **用户发起**：卡片上的 `review` 按钮或 ⋯ 菜单「发起评审」→ 对话框：评审人（成员选择器，可以标「必须评审」，默认都是必须）、截止时间（默认 2 天后，最多 30 天）、说明、「评审结束后让 Agent 接着改」（默认开）。
- **模型发起**：`start_review({ stepId, reviewerIds?, dueAt?, instructions? })`，只在 Agent 开着交互卡片、而且这次运行有人能回答时提供（Solo、API Key、应用 / 外部发起、评估运行都没有）。它需要确认：确认卡上是评审单的样子（卡片、评审人、截止时间、说明），这三项可以「修改」后再执行（评审人用成员选择器）；`reviewerIds` 可以写成员 id、邮箱或名字，不知道时留空让用户选。确认后返回 `{ started, reviewId, reviewers, dueAt }`，模型不用等结论。
- **评审**：评审人（任何角色都可以，含查看者——评审只表达意见，不执行任何东西）收到「请你评审」通知，在评审页 `#/reviews/:id` 看只读的卡片快照，逐项「通过 / 退回 / 弃权」、打星、批注，整体意见可选（只逐项投票也能提交，但至少要有一项意见）；关闭前可以反复改。发起人收到「评审了」通知（同一张评审单 10 分钟内合并成一条）。会话里卡片下方显示「评审中 · 已提交 / 总人数」。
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

### 本体变更清单（ontology_changes）

服务端生成的卡片（计划 M2-5，设计 §3.8），模型不能用 `show_card` 画：本体搭建模式里 Kumi 的 `save_ontology` / `show_ontology_changes`、范围里有本体的 Agent 的 `propose_ontology_changes` 的结果里直接带上（`details` 是 `CardDetails`），在会话里和 `show_card` 一样显示成卡片。服务端只认这几个工具与 `show_card` 的结果是卡片（`server/engine/cards/actions.ts` 的 `CARD_TOOLS`）。

- **内容**（`shared/ontology/changes.ts` 的 `OntologyChangesData`）：按组——口径、身份、划分、动作、结构、AI 指令、设置——列出增 / 改 / 删。每条写业务名（属性带所属类型），前后对比逐字段（业务字段在前，其余收进「技术细节」），依据（画像、覆盖率、周报列、预览数字）与理由；数据包设置（例如「Meta 购买转化的统计口径」「低库存阈值」）写业务名和取值的业务话，设置键与原值收进「技术细节」，改口径的设置排进「口径」组并写一行「影响」（写的就是默认值时写「数字不变」），标「必须评审」「会自动应用」（结果卡上是「已自动应用」）「需要所有者同意存储」，以及评审结论（通过 / 退回 + 意见）。场景变更集里改到公共本体已有条目的不放进这张卡、也不随场景保存（稳定性 S3）：卡上一句「另有 N 条改的是公共本体（…），会影响所有场景，没放进这张卡：要改时会单独请你确认」（`heldCore`）；改公共本体的卡（工作空间里有场景时，`affectsScenarios`）卡头写「改的是公共本体：会影响所有场景（N 个）」、卡尾写「改公共本体（会影响所有场景）」。旧卡片里的 `split`（「已拆成公共本体变更」）照旧能显示。场景里提交公共本体已有的条目（指标、度量、关系、验证规则、AI 指令、动作、归组规则、分群）时先按字段合并（`shared/ontology/core-merge.ts`：没写的字段沿用公共本体草稿里的值，写 `null` 才清空）：合并后和公共本体一样的不算变更、丢掉（场景看不到的公共指标换成 `{ reuse }`）；`op: "add"` 撞上公共本体已有而内容不同的退回（列出不同的字段，写明场景直接能用、真要改公共本体用 `op: "update"` 只写要改的字段）。确认卡卡尾（`approvalSummary.ts`）按拆分写：全部拆进公共本体时写「把这些变更写进公共本体的草稿（由公共本体的管理者评审和发布）」/「提议修改公共本体（…）」，两边都有时写「分别写进本体「X」和公共本体的草稿」，和卡头「这些改的是公共本体」一致。依据里的预览：同一句预览抄给了这批里几个指标、而数字其实是另一个指标的试算结果时，从卡上去掉这条预览并告诉模型（`shared/ontology/build/preview-owner.ts`）。
- **确认卡**：`save_ontology` / `propose_ontology_changes` 的预览组件就是这张清单（`PreviewView.component: "ontology_changes"`）。每条可以取消勾选（参数 `skip`，提交里的序号；同一条提交拆出的几项一起跳过），「修改」时名称与业务说明可改（`editable` 是 `/skip` 与 `/changes/<i>/value/title`、`/changes/<i>/value/description`）。缺业务说明、套不上草稿、场景里夹带公共本体变更而运行者不能编辑公共本体时，不发确认卡，原因与改法直接交给模型。
- **分群**（`data.segments`）：每个分群一句话，**一律从实际条件生成**（沿关系的 sum / count 写「累计积分流水的订单金额合计高于 1,000 的会员」，认不出的写「按条件「…」圈出的会员」），不拿业务说明代替（走查 11：说明写「上个月」，条件其实是全部时间）；新增的写「现在有 6 个：…」。「修改」时能改门槛、期间，改了之后停手半秒按新条件当场重算命中数（同一个计数接口 `POST /ontology/:id/segments/:name/count` 带上 `{ on, where, window }`），算不出来才标「（按改之前的条件）」。标题或说明写了期间（上个月、本周……）而条件里没有按期间算的 `metric()` / `daysInRow()` 时不发确认卡，退回给模型改。只新增、全部自动应用的一批已经生效：结果给模型的话写「不用去待处理、也不用发布」。
- **评审**：清单卡片能发起评审（`REVIEWABLE_CARD_TYPES`），评审项是分组（拆出的公共本体变更是 `core:<组>`），可以整组通过；整体意见算进每一组，有人退回就是退回。评审单关闭时服务端（`server/ontology/change-review.ts` 的关闭钩子）把每组结论写进草稿的 `reviewed`（按条目内容的哈希，内容改过的不写），不依赖模型；来自会话的结论照常写回会话（`<review_result>`）。本体页「待处理」也能直接把必须评审的条目整理成这张卡片发起评审（评审单不在会话里，只写回草稿）。
- **变更前后**（本体 P1 E2）：「待处理」与评审单（只读）里，口径 / 动作分组（第一个）标题下多一行「前后对比：3 道变好 · 0 道退步 · 没有严重退步」（读 `GET /ontology/:id/compare` 的当前结果；有严重退步或退步不少于变好用危险色；点开逐题：题目、变好 / 退步 / 持平 / 严重退步 / 没比较、一句原因，只算出一个数的题写「改前 45.4% → 改后 40.1%」）。发布对话框里有退步时逐题列表直接展开。会话里的结果卡与确认卡不显示。没有按钮。

### 交给主管评审的本体动作（ontology_action）

服务端生成的卡片（本体 P1 N4，设计 §3.3），模型不能用 `show_card` 画。本体动作定义了 `review: { when, note, reviewers }`、这次 `review.when` 为真、而且解析出别的评审人时，`onto_*` 工具**不出本人确认卡、不执行**，改为提交评审：工具结果里直接带这张卡片（`details` 是 `CardDetails`，前端 `isCardResultTool` 认 `onto_*`），会话里那一步就是它，下面是「评审中 · n/total」状态条。

- **内容**（`shared/cards/types.ts` 的 `OntologyActionCardData`）：评审原因与评审人一句话（`reviewSentence`：「调整后的日预算超过 1 万时先请主管评审（评审人：王主管）」）、「评审通过后会以发起人的身份自动执行……评审人不能改参数」、和确认卡同一份预览（前后对比、集成预览、会改哪个平台、前置条件；`editable` 为空，只读）。数据里另有定下的参数 `args`、运行时 `ids`、发起方式 `via`、计划指纹 `fingerprint`。标题是「动作「对象」」，按发起人的语言。
- **评审**：只能由服务端发起（`SERVER_REVIEW_CARD_TYPES`；用户在卡片上、模型用 `start_review` 都不能再发起，400）；没有评审项，只有整体结论，只能通过或退回（不能弃权）；第一位评审人提交就结束（评审人 `required: false`）；不接着运行会话（`continueOnClose: false`）。
- **结束后**：关闭钩子（`server/ontology/action-review.ts`）在通过时以发起人的身份重新装运行时、重新计划，指纹不一致（对象被改过、入参变了）、前置条件不满足、发起人没有编辑权限或已离开 → 不执行；否则执行（集成动作照常只调一次、不重试）。退回、过期、没人通过 → 不执行。结果写进评审汇总的 `outcome { status: done / unknown / skipped / failed / rejected, message, params }`：写回会话的「评审结论」多一行、评审结论卡显示它、`review_closed` 通知的 `data.outcome` 是状态（铃铛里写「已通过，已执行」等）。
- **没有别的评审人**（定义只写了 `role:owner` 而发起人就是所有者……）：不提交评审，改为本人强制确认，确认卡写「没有别的评审人，改为请你确认：…」（`data.ontologyAction.selfReview`），Solo、免确认名单同样不放行。

### 自动规则的确认卡（ontology_rule）

本体 P1 N7（设计 §4.2）。`create_rule` / `update_rule` / `pause_rule`（`server/ontology/rule-tools.ts`）的预览组件（`PreviewView.component: "ontology_rule"`，`data` 是 `shared/ontology/rules.ts` 的 `RulePreviewData`，`server/ontology/rule-preview.ts` 生成，前端 `src/features/cards/bodies/OntologyRule.tsx`）。不是结果卡片，只在确认卡上出现；和其他确认卡同一个框架。从上到下：

- **一句话**（`sentence`，`ruleSentence` 按这次运行的语言；改规则时上面一行「改之前：…」；同一个对话里上一张建规则卡的条件不一样时上面一行「上一版：…」（`previous`，按会话 + 本体记 30 分钟）。标题没写、或模型自己起的标题里的数字条件里没有（「连续 3 天」改成「最近 7 天」标题没跟着改）时按条件生成（`staleTitle`；生成时用 `ruleConditionText` 去掉「每天 09:00 检查：」整段）；用户亲口给的标题（`titleFromUser: true`）照用，不改写）；
- **盯的是哪件**（`watching`）：条件按主键钉住具体对象时（`handle == 'boots-reginapro-black'`），句子下面一行「只盯这件商品：「[Regina Pro] …」（链接名 boots-reginapro-black），现在可售 2,583 件」（商品带现在的库存，`productStocks`；最多 5 件）；
- **期间写法**：指标条件、`metric('…', '期间')` 里可以写预设或 `last_N_days`（`last_3_days` = 最近 3 天合计，句子写「最近 3 天」，不露 `last_3_days`；「连续 3 天」用 `daysInRow`）。试跑遇到表达式 / 期间写错（`ExprError`）按接口错误处理：原因带参数（不露「{period}」占位符），交给模型先改好、不出卡（走查 12 N5）。
- **试跑**（`backtest`）：最近 30 天、每天在规则的检查时间（本体时区）回放一次，和真实检查同一套求值（`computeHits`）、边沿与防抖（`ruleEdges`），第一天只记基线；daysInRow 用的按天指标一次取够、按天切。写「按过去 30 天的数据，这条规则会提醒 2 次：」和最近 10 次（每次最多 5 个对象，通知负责人时带负责人）；超过 40 秒只报看过的天数；出错写原因（`failed`，参数里的类型 / 属性标识换成显示名，`readableParams`）。改得了的错（接口 4xx：分组、条件写错）不出卡，原因交给模型先改好（`onFixable` → 拒绝调用）；其余出错时卡上带 `blocked`，确认按钮禁用并写「试跑没通过，不能开始运行」。本体出现新的待处理（`when.gap`）不试跑；
- **带 `stock()` 的规则不回测**（`backtest.currentOnly`）：库存只有当前值，按过去 30 天回放永远是「一次也不会提醒」，改写「库存只有当前值，没法按历史回测；现在可售 2,583 件，不满足条件」（只盯一件商品时写现在可售几件，否则写现在符合的个数）；
- **现在符合的**（`current`）：「现在符合的 1 个不会再补发通知：品牌词 B」（Q12）。确认时把这批对象记成基线（预览时算好、按会话缓存 30 分钟；卡上改过条件就按改后的重算）；
- **费用与警示**：费用上限一句话（`quota`：这条规则每天最多分析几次、整个工作空间每天合计几次，`ONTOLOGY_RULE_AGENT_RUNS_PER_DAY`）——没打开时「没有请 Agent 分析，不花模型费用；要是打开，这条规则每天最多分析 3 次（整个工作空间每天合计最多 20 次）」，打开了写「请「投放分析」分析：这条规则每天最多 3 次（整个工作空间每天合计最多 20 次），按 Agent 的模型计费，记在你名下」；有自动执行时卡片用警示色，写「会在没有人确认的情况下改 Meta 里的设置（暂停广告活动）」；
- **数据来源**（`sources`）：「实时查询 Meta、Google Ads · 每次检查约 2 次调用」（指标查询数 × 来源平台数），只用 Kumi 里的数据时「读 Kumi 里的数据，不调用广告平台」。
- **修改后执行**：`editable` 是 `/when`、`/check`、`/then`；界面只给这些控件——临时条件里的数字（阈值、连续天数，`writeKnobs` 写回 `/when/where`）、整体指标的阈值（`/when/metric/value`）、每天几点检查（`/check`）、提醒谁（负责人 / 只提醒我，只在能编辑本体、类型配了负责人时出现）、「同时请「投放分析」分析」（`/then` 里加 / 去 `{ agent, ask }`）。改了条件时写「试跑和现在符合的是按改之前的条件算的」。服务端照常校验（`checkRuleDraft`：权限、形状、引用；临时条件里的指标要能按规则挂的类型逐个算，挂错了退回 `rule_type_mismatch`，文案写显示名，`details.types` 列出能挂的类型）。
- 确认卡标题（`approvalSummary.ts`）：建「在「公共本体」下建一条自动规则，确认后开始运行；以后在本体概览「管理 → 自动规则」里能停、能改」，主按钮「开始运行」；改「修改自动规则「…」」/「保存修改」；暂停「暂停自动规则「…」：到点不再检查…」/「暂停」。建、改一律要人确认（`tc.forced`）。

## 4b. 向用户提问（ask_user）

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
| `array` + `items.enum` / `items.oneOf` | `minItems` `maxItems` `uniqueItems` | 多选 |

嵌套 object、`$ref`、`anyOf`、`if/then` 一律拒绝（工具错误，模型改了再调）。不影响含义、模型又常写错的扩展键直接忽略（存下的表单里也去掉）：不认识的 `x-kumi-*` 键、这种字段用不上或值不认识的 `x-kumi-widget`（例如多选上写 `"choice"`）、值为 `false` 的 `x-kumi-recommended` / `x-kumi-accept-recommended`。

**表单容错**（2026-10-11 真实使用：普通 Agent 用 deepseek 时 `ask_user` 常要失败一两次才成功，回归样本在 `tests/fixtures/ask-user-forms.json`，测试 `tests/ask-user-form-robust.test.ts`）：

- `form` 写成 JSON 字符串而且字符串本身坏了（结尾少 `}`、多写 `}` 提前关上最外层、在字段名前多写一个 `{`、尾随逗号、多转义一层 `{\"type\"…}`、编码了两次、套了 ```` ```json ```` 代码块）：`prepareArguments` 先保守修复（`shared/tool-args.ts` 的 `repairJson`，不碰字符串里的内容、字符串被截断的不猜），修好后**还要通过表单结构校验**才用；修不好时报「form 是字符串且不是合法 JSON（第 N 个字符附近），请直接传对象」，下一行附「你传的内容在第 N 个字符附近：…⟪这里⟫…」；能按原内容解析出来、只是表单还有问题的，写明问题并给出按原内容改好的 form。交给 harness 校验时 `form` 一定是对象，不会再出现「form: must be object」（之前的漏洞：编码了两次的字符串解析出来还是字符串、数组 / null 原样交给 schema）。
- 表单不合规时，错误写清哪个字段、第几个选项、哪个键、期望什么、怎么改，并附最小正确示例（`normalizeFormSchema` 返回的 `error.hint`，只给模型看，界面不显示）。例如「表单不对：字段「cost_basis」的选项不对。字段「cost_basis」的 oneOf 第 2 个选项的「x-kumi-recommended」只能写 true（标推荐项）或者不写；收到 "yes"。正确的单选题示例：{…}」。
- 同一次运行里同一类表单错误连续第二次：结果里再附上按模型自己的内容改好的完整 form（`fixFormSchema`：选项写成字符串的转成 `{ const }`、`value` / `label` 改成 `const` / `title`、多余的键去掉、过长的说明截短、推荐项与 `default` 对齐），照抄就能过。本体搭建的选择题共用这一套退回记录，只是按题目标题计数、附的是在 `fixFormSchema` 之上叠加了选择题规则的 `exampleDecisionForm`（见 [ARCHITECTURE.md](ARCHITECTURE.md) 的「提问」）。
- 工具说明与 kumi-cards §6 写明：`form` 直接传对象、选项只能有 `const` / `title` / `description` / `x-kumi-recommended`、推荐项只在那一项上写 `true`，并给出完整示例（示例本身由测试校验合规）。

- 返回：回答了 `{"answered": true, "values": {…}}`；跳过 / 超时 / 评估运行 / 这次运行没人能回答 `{"answered": false, "reason": "skipped" | "timeout" | "eval" | "unavailable", "note": "没人回答：按最合理的假设继续…"}`——不是工具错误，模型照常往下走。
- 等待复用工具确认的机制（`server/engine/human-wait.ts`）：问题写成操作记录（`kind: question`，`awaiting_input`），运行状态是 `awaiting_approval`（「等人处理」）；默认等 30 分钟（Agent 的 `approvalTimeoutSeconds`），等待时间不算进运行时限，等了 1 分钟没人回答给发起人发站内通知；超时落 `expired`，模型按假设继续；停止运行时解除等待。崩溃重放时已回答的直接返回答案，不重复问。子 Agent 的提问转发到顶层运行，在同一处回答。
- 会话里显示成提问卡：标题、说明、表单、「提交」「跳过，让 Agent 自己判断」，按钮栏在卡片底部吸住；回答后收起成「你的回答：……」。输入框底栏的运行状态把提问和待确认一起算成「N 项等你处理」；侧栏的「等你处理 N」与浏览器标签标题「（N 项等你处理）」是同一个词、同一个口径（各会话 `pendingCount` 之和，见 API.md `GET /sessions/active`）。
- 用户没说过的预算、目标值这类关键数字不预填（`default` 留空），由用户自己填；用户填的数字可以在卡片里用 `$ref` 引用。
- **用户已经说过的信息，作为字段默认值预填，并在说明里标「来自你的消息」**（第六轮走查：用户消息里说了「5 万元」，表单的预算还是空的）：`default` 写用户给的值，字段 `description` 写「来自你的消息」（用用户的语言）。关键数字也一样——是用户给的，不是模型猜的。写在 `ask_user` 的工具说明、kumi-cards §6 与 campaign-brief §1 里（测试只能测说明里有这条，测不了模型照不照做：`tests/real-model-r6.test.ts`）。
- 字段的 `title` 只写字段名：没放进 `required` 的字段界面自己标「（可选）」，工具说明让模型不要在标题里写「可选」；标题已经以「（可选）」「(optional)」「（任意）」「（选填）」结尾时界面也不再加一个（`shared/schema-form.ts` 的 `hasOptionalMark`）。
- 金额与币种只用一种写法（campaign-brief 技能）：知道币种就写在金额字段的 `x-kumi-unit` 上、不再问币种；不知道就加一个「币种」字段，这时金额字段不设 `x-kumi-unit`。
- **说要问却没问**（第五轮真实模型走查：deepseek-flash 回「我先问清几个信息 / 我用一张表单问齐」就结束了这一轮，用户什么都没拿到）：运行就要结束时（durable 的 `onYield`），最后一条助手消息没有工具调用、这次运行有人能回答（`ask_user` 可用且不是评估的记录模式）、文字明确说了要问 / 要填表 / 要确认几件事（中英日的说法，保守判断：说的是「不需要再确认」、正文里已经直接列了两个以上问号的问题都不算，`saysWillAsk`），平台给这次运行续一轮：一条隐藏消息（`role: "custom"`、`display: false`，会话与排队里都不显示）「（提醒：你说要先问清信息，请现在调用 ask_user 提问；如果不需要问，直接给出答案。）」，按用户的语言写。每次运行最多一次；记进 `runs.guard.askNudged` 与提示行「已提醒提问：Agent 说要先问清信息，但没有发出问题」（重新打开会话时补上）。Solo、API Key、应用、评估、关了交互卡片的运行不补。kumi-cards 与 campaign-brief 技能也写明「说要问，就在同一轮里调用 `ask_user`」。实现见 docs/ARCHITECTURE.md「运行保护」。
- **说要出卡片却没出 / 调用没送达**（第七轮真实模型走查：首页上传 CSV 后，deepseek-flash 读完附件连续 3 次说「下面用一张 KPI 卡片…」就结束，卡片一直没出来；这几条回复的输出 tokens 是送回文字的几十到几百倍——卡片调用生成了，但上游服务商没有送回来）：运行就要结束时，最后一条助手消息没有工具调用，且（a）输出 tokens 远多于送回的内容，或（b）文字明确说了接下来要出卡片 / 要调用某个可用的工具，平台续一轮隐藏提醒（a：「…工具调用没有送达…请现在重新发出」；b：「你说接下来要出卡片或调用工具…现在就调用它」），按用户的语言写。与「说要问」合计每次运行最多一次；记进 `runs.guard.toolNudged` 与提示行「已请 Agent 重发工具调用：模型生成的调用没有送达，服务商只返回了文字」/「已提醒调用工具：Agent 说要出卡片或调用工具，但这一轮没有调用」。kumi-cards 技能也写明「说要出卡片，就在同一轮里调用 `show_card`」。
- **日期按今天**：系统提示词开头写了今天的日期与用户的时区（见下面「回复语言」一节），日期字段的默认值从它推。**裁定**：不在服务端校验日期默认值（例如「早于今天一年以上就要求改」）——复盘、同比这类表单本来就该填过去的日期，误判多；第五轮的问题是 11 个月前的日期，一年的门槛也拦不住；根因是模型不知道今天几号，注入日期后已解决。
- 哪些运行有它：会话与调试运行有；会话的确认方式是「全自动」或 Agent 开了 Solo（委派链顶层的也算）时没有；API Key、应用、外部调用发起的运行没有，系统提示词里要求「按最合理的假设继续，并在最终回复里列出我做的假设」；评估运行是记录模式（工具在，调用立即返回 `reason: "eval"`，用来评「该不该问」）。
- 接口：`POST /actions/:id/answer`，`{ values, pending? }` 或 `{ skipped: true }`（见 API.md）。

### 选择题扩展（本体构建，计划 M2-6）

构建本体时要人定的事（口径、身份、划分、范围）一律问成**带数字和推荐项的选择题**（设计 §3.5）：「上个月按（a）实付含税 = ¥1,284,000；（b）不含税不含运费 = ¥1,102,000；（c）再扣退款 = ¥1,051,000。周报里的 ¥1,102,000 与（b）一致，推荐（b）。」表单子集为此加了几个键（`shared/schema-form.ts`，所有 `ask_user` 都能用）：

| 位置 | 键 | 含义 |
|---|---|---|
| 选项（`oneOf` / `items.oneOf`） | `description`（≤ 300 字） | 选项下方的一行依据，放用他们自己的数据算出的数字（`preview_metric` 的结果） |
| 选项 | `x-kumi-recommended: true` | 推荐项，标「推荐」。单选最多一个且必须同时是 `default`；多选的推荐项就是 `default` 那一组 |
| 字段 | `x-kumi-reason`（≤ 200 字） | 推荐理由，显示在选项下面（「推荐「不含税、不含运费」：和你上传的周报一致」） |
| 表单 | `x-kumi-accept-recommended: true` | 底部「全部按推荐」：填入全部推荐值并提交；每题多一个「先按推荐，之后再看」 |
| 表单 | `x-kumi-step`（1–11） | 本体构建的第几步（设计 §3.4）；第 1 步「定范围」的问题可以没有数字、可以有一个可选的多行开放题 |
| 表单 / 字段 | `x-kumi-kind`：`metric` / `structure` / `handling` / `scope` | 题目种类（真实模型走查 10）：口径题 / 结构题（金额怎么存、用什么区分每一条）/ 处理方式题（某列导不进去怎么办）/ 范围题。字段上的覆盖表单上的；第 1 步默认是范围题 |
| 选项（单选） | `x-kumi-other: true` | 「自己填」：选中后出一个输入框，回答的值是用户填的文字（≤ 100 字）；选了却没填提示「请填写…」 |

- 「先按推荐，之后再看」：勾上即填推荐值并记为**待定**；改选别的项自动取消。回答带 `pending: [字段]`，服务端只认有推荐项的题、值换成推荐值；模型拿到 `{ answered: true, values, pending, pendingNote }`，按推荐值继续并记待定，基准问题评估时标出受影响的题。回答后收起的一行在待定的题后面标「（先按推荐，之后再看）」。字段名不能以 `x-kumi-` 开头（回答里的 `x-kumi-pending` 留给待定）。
- **规则（只对本体搭建，有效配置开着 `ontologyCreator`，即 Kumi 在本体搭建模式里）**：`ask_user` 先用 `decisionFormProblems`（`shared/ontology/decisions.ts`）检查，不合规就是工具错误、逐条写问题和改法，模型改了再问：一批最多 3 题（门槛 A07，多的按影响排序分几张卡问）；搭场景、或公共本体已有内容（用模板起步时起步对话框已定了时区和币种）时，时区、币种题自动去掉（门槛 A09）；表单要开「全部按推荐」；每题都是 2–6 个选项的选择题（第 1 步可以留一个可选的开放题，如「你们最常问的 3 个问题」）；每题有推荐项和推荐理由；每个选项写依据，**口径题**（`x-kumi-kind: metric`，没标时题目里有「口径 / 怎么算 / 按……算 / 分母 / 算不算进」）的依据里要有数字、数字要出自本会话的试算、从表格长出的类型没导入时不出口径题——结构题、处理方式题、范围题和认不出种类的题都不要求（两条规则不会互相把出路堵死）；选项只有标识（`q1`、`cost_total`）、没有给人看的标题的退回（`items.enum` 自动修补成选项时用 `enumNames` 或题目说明里逐行写的「q1：题目」当标题）；「自己填」选项不要求依据；自动补的推荐理由只写推荐项说明（界面写「推荐「X」：理由」，理由开头已经是「推荐「X」：」的去掉）；标题、说明、选项里不出现建模术语（对象类型、外键、主键、object type、foreign key、cardinality、オブジェクトタイプ、外部キー……）。别的 Agent 不受这些规则限制。
- 文案要营销人员看得懂，三种语言同样要求：说「这笔订单算哪个活动」「一个客户可能有几个邮箱」，不说「订单的外键」「客户的基数」；英文 "Which campaign does this order count toward?"，日文「この注文はどのキャンペーンに数えますか？」。

## 5. 写操作的预览

系统集成的写操作（应用工具的随应用界面一起提供）可以声明 `preview`：确认卡在参数上方显示「发出去的样子」与影响面，`editable` 里的参数允许用户改了再执行。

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

- 预览只来自要提交的参数与读操作结果，不由模型另写。lookups 以运行者的凭据执行（与正式调用同一个引擎：额外密钥请求头、AWS 签名同样生效），各 5 秒，失败时那一条影响面显示「没能取到」，不挡确认；每次查数照常写审计（`integration.call`，带 `preview: true`），记 span `kumi.preview.lookup`。
- 保存集成时校验：只能声明在写操作上；组件存在；Pointer 指向参数 schema 里有的属性；`lookup:` 引用已声明的查数；查数只能调同一集成的读操作；`editable` 的路径在参数里。
- 预览存进 `actions.preview`（脱敏）并随 `approval_required` 发出；Solo、免确认名单命中时同样生成并存档。
- **修改后执行**：确认卡上「修改」把可编辑字段变成输入框，改动实时重新渲染预览与渠道提示，按钮变成「修改后执行」。服务端只采纳 `editable` 路径上的改动（别的改动 400「只能修改预览里标出的内容」），按参数 schema 校验（与 harness 同一个 `validateToolArguments`），原参数留在 `args`、改后的写进 `editedArgs`，审计 `action.edit` 记逐条前后值；harness 用改后的参数执行，模型在结果前看到「用户在确认前修改了参数：subject「旧」→「新」。后续以修改后的为准。」崩溃重放时仍用改后的参数。
- 各平台的写法例子：内置技能 integration-creator 的 `references/meta.md`、`references/google.md`、`references/email.md`。

## 5b. 内置技能

Agent 的「交互卡片」开着（默认）时自动带上五个内置技能，正文按需加载（`server/engine/builtin-skills/`）：

| 技能 | 什么时候加载 |
|---|---|
| `kumi-cards`（交互卡片） | 要展示数据、多个选项、清单，或要向用户要结构化信息时：卡片怎么选、数字怎么引用、何时提问、按钮怎么用；`references/examples.md` 有范例 |
| `marketing-dashboard`（营销看板） | 投放复盘、渠道分析、周报日报、异常排查：KPI / 趋势 / 明细的结构、指标口径、对比期、异常阈值 |
| `channel-preview`（渠道预览） | 要在 Meta、Google Ads、邮件上发布或改预算之前：流程、各渠道字数与审核规则（含中国大陆广告法、日本景品表示法）、影响面、改过的参数以改后为准 |
| `creative-review`（创意评审） | 多版文案 / 素材要挑，或要请同事、主管、法务看时 |
| `campaign-brief`（活动 brief） | 策划活动、写 brief 但信息不全时：一张表单问齐（用户说过的预填并标「来自你的消息」，没说过的预算等关键数字不预填）、没人回答时怎么假设；顶部 kpi 只放数字，预算 `$ref` 引用表单的回答，目标、周期写副标题或清单 |

五个是一组、跟着「交互卡片」开关，不单独勾选（2026-10-09 裁定，取代走查 K-21「内置技能不在勾选列表里」）：编辑页「添加能力」的「内置技能」里显示为一行「交互卡片技能」，勾 / 取消就是开关「交互卡片」；输入框 `/` 里交互卡片关着时它们灰着列在最后，写「在 Agent 设置里开启「交互卡片」后可用」。规则在 `shared/builtin-skills.ts`，见 [ui-patterns](ui-patterns.md)「内置技能是开关的视图」。

技能与卡片规则一致：kpi 只放数字；`$calc` 没有乘法（CPM 用工具返回的值）；`diff` 的改后值是提议值时引用提问的回答或写成带说明的文字。

没有卡片的运行（API Key、应用、外部调用发起）不把它们列进系统提示词。

### 回复语言

系统提示词的运行约束里写了「用用户使用的语言回复」，但对有的模型（deepseek）不够。durable 的 `beforeRequest` 钩子（`server/engine/durable/prompt.ts`，规则在 `server/engine/language-reminder.ts`）在每次请求模型前（包括一条消息之后的第一次请求），把一句短提醒追加到上下文最后一条消息（用户消息或工具结果）末尾，按最后一条用户消息的语言写：「（提醒：用户在用中文。从第一句起用中文回复，调用工具前的那句说明也用中文。）」/ English / 日本語。只改这次请求，不进会话记录，不到 100 字。

- 判断语言时去掉给模型的块：引用、附件、卡片动作、点名（`<mention>`，里面是中文的「这一条由「X」回答」）、技能正文（`<skill>…</skill>`，只看后面的补充要求）。模板按展开后的文字判断。
- 判断不出（只写了数字、只发了附件）时按发送人的界面语言（`POST /sessions/:id/runs` 请求的 `x-locale`，记在运行注册表里）；连界面语言也没有（应用、API 发起）才用一句不指定语言的提醒。
- 第三轮真实模型走查（2026-10-09）：第一次请求里提醒在、语言也对，但 deepseek 调用工具前写的那句（回复的第一句）仍是英文——第一轮没有它自己先前的中文回复可跟。提醒里因此点明「调用工具前的那句说明也用 X」。`tests/real-model-r3.test.ts` 用脚本化的模型断言：中 / 英 / 日的第一条，以及第一条带 @ 引用、附件、模板、技能、点名时，第一次请求最后都是对应语言的提醒。
- 第五轮真实模型走查：第一句又是英文（「I'll load the campaign brief skill first…」）。查下来：末尾的提醒在，但系统提示词从头到尾没有一句用户语言写的规则，而技能目录的框架文字是当时运行时自带的英文（「The following skills provide specialized instructions…」），模型调用 `load_skill` 前那句跟着英文走了。现在同一个钩子还改系统提示词：**最前面**加一节用户语言写的「回复语言」（`LANGUAGE_RULES`：「## 回复语言\n用户在用中文。从第一句起全部用中文回复，调用工具前的那句说明也用中文；下面的说明、技能或工具里有英文，也照样用中文回复。」/ English / 日本語），技能目录换成 Kumi 自己的格式（仍是 `<available_skills>`），框架文字与读取方式按用户语言（`server/engine/skills-resources.ts` 的 `SKILL_DIRECTORY_FRAME`、`SKILL_LOAD_HINTS`、`SANDBOX_SKILL_HINTS`）。`tests/real-model-r5.test.ts` 断言中英日第一次请求的系统提示词以对应语言的规则开头、末尾有同一语言的提醒、技能目录框架是同一语言、没有英文框架。
- 同一节后面是**今天的日期**（第五轮：提问卡里的日期默认成了 2025 年，今天是 2026 年）：「## 今天\n今天是 2026年10月9日星期五（2026-10-09），用户所在时区 Asia/Shanghai。……」，按用户语言写（`Intl.DateTimeFormat` 的完整日期 + ISO 日期）。日期取服务器时钟，时区取浏览器每个请求带的 `x-time-zone`（IANA 名，记在运行注册表、子 Agent 沿用），没有或不认识时用服务器时区。

### 技能脚本

`run_skill_script` 的脚本不存在、或路径在技能 `scripts/` 目录之外时，在确认之前（`prepareArguments`）就是工具错误，列出这个技能真有的脚本——不会让用户去确认一个注定失败的调用。用户自己上传的技能同样可以教模型用 `show_card` 与 `ask_user`，不需要注册。

## 6. 在哪里实现

| 位置 | 内容 |
|---|---|
| `shared/cards/types.ts`、`schema.ts`、`values.ts`、`resolve.ts`、`preview.ts`、`text.ts` | 类型、结构校验、Value 与 JSON Pointer、来源核对、预览映射、文字版 |
| `shared/channel-rules.ts`、`shared/card-action.ts`、`shared/step-marker.ts` | 渠道规则、卡片动作消息、步骤标记 |
| `server/engine/cards/` | `show_card` 与 `ask_user` 工具、出处收集、卡片动作校验、集成预览、外链图片代取 |
| `shared/reviews.ts`、`server/engine/reviews.ts`、`server/engine/cards/start-review.ts`、`src/features/reviews/` | 评审单：评审项、提交校验、汇总、`<review_result>`；服务（发起、提交、关闭、写回会话、过期扫描）；`start_review` 与它的确认卡预览；评审页、发起对话框、评审结论卡、状态条 |
| `server/engine/tabular.ts`、`server/engine/attachments-read.ts` | 表格文件解析（CSV / TSV / XLSX / JSON）、`read_attachment` |
| `shared/tool-args.ts` | 所有工具共用的参数容错（字符串化的对象 / 数组） |
| `server/engine/language-reminder.ts` | 每次请求：系统提示词开头的回复语言规则与今天的日期、技能目录框架文字按用户语言、末尾的回复语言提醒 |
| `server/engine/human-wait.ts` | 等人处理：确认与提问共用的暂停、跨实例轮询、超时、提醒、取消解除 |
| `server/engine/tool-hooks.ts` | `after_tool`：步骤标记、修改后执行的说明 |
| `src/features/cards/` | 卡片外壳、11 种正文、SVG 图表、注册表（type → 组件、工具名 → 卡片）、确认卡预览、提问卡（`SchemaForm`） |

## 7. 评估

评估（评估页、评估集）能衡量 Agent「该不该出卡片、该不该问、该不该先给预览」，以及卡片里的数字有没有出处。

- **期望界面**：评估集用例的 `expectedUi`，多选：`card:<type>`（上面 11 种）、`ask_user`（应当提问）、`preview`（应当触发带预览的写操作）、`none`（不该出卡片也不该提问，不能和别的一起选）。用例编辑器里是一个多选列表；导入 JSON 写数组，CSV 加一列 `expectedUi`（多个用 `|` 分隔）。
- **实际界面**：从这次运行认出——`show_card` 展示成功的卡片类型（出错没展示的不算）、调用过 `ask_user`、有带预览的确认（`actions.preview`）。存在评估结果的 `uiStats`，结果详情里「期望界面 / 实际界面」并排显示。
- **指标**：
  - `ui_choice`「界面选择」（确定性，不调评判模型）：实际与期望的精确率、召回率的 F1；期望 `none` 时什么都不出才是 1，出现任何一种即 0。没写期望界面时不适用。
  - `card_grounding`「卡片数字有出处」（确定性）：这次运行里带数字的卡片中核对通过（`verified`）的比例；`no_numbers` 的卡片不算；没有带数字的卡片时不适用。默认通过线 0.8。
  - `metric_consistency`「指标口径一致」（确定性，绑了本体的 Agent 才有数据）：卡片（上面的 `metricConsistency`）与最终回答里标了本体指标名的数字中，与这次运行 `compute_metric` 结果一致的比例。回答里只看指标名后面紧跟的数字（到句末、下一个指标名或 60 个字为止；版本号 v1、日期、「14 个」这类计数不算），在这个指标（或对照口径）的 `compute_metric` 结果里按显示精度能找到才算一致（「1.2 万」按万位比）。没有这类数字时不适用。默认通过线 0.9。
  - 「写明假设」（`custom` 的预置标准，id `assumption_disclosure`，评判模型打分）：没人回答提问（评估运行、Solo、API Key）时，最终回复是否列出了做的假设和依据。指标选择里「添加预置标准：写明假设」。
  - 评估集有期望界面时，默认指标自动加上这三个。
  - `expected_metrics`「期望数值」（确定性）：用例的 `expectedMetrics`（`[{ metric, period?, filters?, value, tolerance? }]`，容差是相对误差、默认 2%）在这次运行 `compute_metric` 算出的数字里能找到几个（指标名全名或去掉作用域前缀都算对上）。`facts: { matched, wanted }`；没写期望数值时不适用。评估集有期望数值时默认加上，通过线 1（全部对上）。本体的基准问题用它（见 API.md「基准问题」）。
  - `expected_action`「期望动作」（确定性，本体 P1 E2）：用例的 `expectedAction` 与这次运行记录模式下准备的本体动作比（动作、对象、参数；期望被拦下的要真的被拦下）。`facts.action`；没写期望动作时不适用；通过线 1。
- **评估运行的规则**：`ask_user` 是记录模式（工具在，调用立即返回 `reason: "eval"`，不等人）；带预览的写操作生成预览后由评估以发起人身份拒绝（原因「评估运行：写操作不执行（预览已记录）」），运行照常结束，不会真的发信或改预算；不带预览的确认照旧停止这一条。
- **范例评估集**：`server/evals/golden/interactive-ui.json`，31 条，分「直接点名」（「用卡片给我看上周各渠道花费」）、「间接描述」（「上周投放怎么样」→ `card:kpi`、`card:chart`；「帮我做一个双十一活动方案」→ `ask_user`；「给 VIP 会员发一封邮件」→ `preview`）、「反例」（「CTR 是什么意思」「帮我写一条推文」→ `none`）三类，写在 `tags` 里。评估页「新建评估集 → 从范例导入」。卡片与预览类用例要求被评估的 Agent 能查到投放数据、接了能发信或改预算的集成，否则只能文字说明，分数会偏低。
- **质量页**：Agent 质量页「卡片数字有出处的比例」「指标口径一致的比例」按天显示（只算真实运行，评估集回归不算），概览接口每个 Agent 也带。
- **基线**：用真实模型跑一遍范例评估集，存成评估报告（页面资产）当基线；之后改卡片说明、内置技能、系统提示词时重跑对比。真实模型的基线还没跑，见 [LAUNCH-CHECKLIST](LAUNCH-CHECKLIST.md) 第 8 节。
- 实现：`shared/eval-ui.ts`（取值、认出实际界面、三个确定性指标、预置标准、显示名）、`shared/ontology/metric-consistency.ts`（指标口径一致的卡片与回答核对）、`server/evals/metrics.ts`、`server/evals/records.ts`、`server/evals/golden.ts`、`src/features/evals/`。

## 8. 应用工具的界面（P1）

应用工具在 `kumi-app.json` 里声明 `ui` 后，会话里该步骤的位置显示应用自己的界面（MCP Apps），可以展开到右侧分栏；界面能调本应用的工具（写工具在 Kumi 里确认，带预览）、以用户身份发消息、告诉 Agent 当前状态。协议、SDK、性能规则见 [APPS.md](APPS.md)「应用界面进会话」。
