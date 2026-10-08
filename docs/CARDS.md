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
已展示卡片「…」（kpi）[step:call_x]；数字核对：1 个数字没有找到出处，已改用文字显示：data/items/1/value。要显示图表，请用 $ref 引用工具结果里的值，或在 sources 里补上出处
```

结构不对时是工具错误，原因写清字段路径（`data.items：至少 1 项`），模型改了再调。字符串化的 JSON、多包一层 `{ "card": … }` 会被自动纠正。

## 2. 组件目录

标 **Value** 的字段是要核对的数字（第 3 节）。图片写 `{ "assetId": "…" }`（资产库里的图片）或 `{ "url": "https://…" }`（必须在本会话的工具结果或用户消息里出现过，否则界面先不加载、显示「显示图片」）。

| type | data | 界面 |
|---|---|---|
| `kpi` | `items[1..6]: { label, value: Value, unit?, compare?: { value: Value, label }, goodWhen?: "up" \| "down" }` | 指标块；有 `compare` 时算变化率，按 `goodWhen` 着色并带箭头 |
| `table` | `columns[1..12]: { key, label, type: text\|number\|currency\|percent\|date\|link, priority?: 1..3, unit? }`；`rows`（≤ 200 行，或整行 `$ref`）；`select?: none\|single\|multi` | 排序、超过 8 行时可筛选、行选择；放不下的列按 `priority` 收进每行「更多」，最多显示 6 列；超过 20 行先显示 20 行 |
| `chart` | `kind: line\|bar\|stacked_bar\|donut`；`x: { key, label, type: category\|time }`；`series[1..8]: { key, label }`；`rows`（≤ 366 个点，或整行 `$ref`）；`unit?` | 折线 / 柱状 / 堆叠柱 / 环形；悬停看数值；≥ 2 个系列时有图例，点击开关系列；随时可切到「表格」 |
| `compare` | `items[2..12]: { id, title, body（Markdown ≤ 2000）, image?, meta?: [{ label, value }], tags? }`；`select?: single\|multi`；`score?: none\|stars` | 选稿：选中、打星、逐条批注；正文列宽 < 560 时单列 |
| `checklist` | `items[1..50]: { id, text, detail?, severity?: high\|medium\|low }` | 逐条「采纳 / 忽略」 |
| `timeline` | `items[1..60]: { id, start, end?, title, channel?, status? }` | 排期，日期都认得时画出在整个周期里的位置 |
| `diff` | `rows[1..30]: { label, before: Value \| 文字, after: Value \| 文字, unit? }` | 变更前后，数字附变化率 |
| `meta_ad` | `{ pageName, pageAvatar?, placement: feed\|story, primaryText, headline?, description?, media[1..10], cta, linkUrl, displayUrl? }` | Facebook / Instagram 广告样子；手机 / 桌面；正文超过 125 字像平台一样折叠 |
| `google_ad` | `{ type: "responsive_search", headlines[3..15], descriptions[2..4], finalUrl, path1?, path2?, sitelinks? }` | 搜索结果里的样子；轮换组合；全部素材与长度 |
| `email` | `{ fromName, fromAddress, subject, preheader?, html?, text?, recipients?: Value, sendAt? }` | 发件人、主题、预览文本；HTML 在无脚本沙箱里，外部图片点「显示图片」才加载；HTML / 纯文本、桌面 / 手机 |
| `channel_post` | `{ platform, account, avatar?, text, media?, link?, scheduledAt? }` | 其他社媒的通用帖子 |

`cta` 取 Meta 的枚举：`LEARN_MORE`、`SHOP_NOW`、`SIGN_UP`、`SUBSCRIBE`、`CONTACT_US`、`DOWNLOAD`、`BOOK_TRAVEL`、`GET_OFFER`、`GET_QUOTE`、`APPLY_NOW`、`ORDER_NOW`、`WATCH_MORE`、`SEND_MESSAGE`、`NO_BUTTON`；按钮文字按界面语言显示，广告正文原样。

`unit`：`currency:USD`（币种来自数据，不按界面语言换算）、`percent`（值是比例，0.025 显示 2.5%；绝对值大于 1.5 的按已经是百分数处理）、或任意文字（「次」「人」）。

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

1. 能当出处的步骤：本会话主分支与这次运行派生的子 Agent 上的工具结果，不含出错的结果与 `show_card` 自己；`read_reference` 读到的内容、提问的回答也算。用户在消息里打的字不算。找不到的 `stepId` 记为无效出处。
2. `$ref` 取到数字或数字字符串（`"1,234.5"`、`"12.3%"`、`"¥38.6"`）就通过；取不到或不是数字算没核对上。
3. 直接写的数字：在出处的所有数字里找，容差是写法显示精度的半个单位（写 12.3 能对上 12.34），百分比互认（12.3 ↔ 0.123）。
4. `$calc` 的参数逐个核对，全部通过才算通过。
5. 要核对的字段：`kpi` 的 value / compare，`table` 的 number / currency / percent 列，`chart` 的系列值，`diff` 里的数字，`email.recipients`。文案不核对。

**任何一个没核对上，整张卡片降级为文字**：顶部写「这些数字没有找到出处，只按文字显示」，`kpi` / `diff` 变成「标签：值」列表，`chart` 不画图、改成表格。全部通过的卡片底部显示出处，点了滚到对应的步骤。

## 4. 卡片动作

```jsonc
{ "id": "use", "label": "用选中的版本", "kind": "reply", "style": "primary", "requires": "selection" }
{ "id": "keep", "label": "存起来", "kind": "save" }
{ "id": "doc", "label": "打开报告", "kind": "open", "target": { "assetId": "page_…" } }   // 或 { "url": "https://…" }
```

- `reply`：把卡片上的状态（选中的行 / 版本、打的星、批注、清单的采纳 / 忽略）连同按钮作为下一条用户消息发出：一行给人看的话（按发送人语言，例如「点了「用选中的版本」；选了「版本 B」；「版本 B」批注：语气再强一点」）+ `<card_action>` JSON 块（给模型，界面不显示）。会话在运行时排进「本次运行结束后作为新一轮开始」。`requires: "selection"` 的按钮没选时不可点，卡片上写明原因。
- `save`：存进资产库（「存下来的消息」，正文是卡片的文字版，资产详情页用同一套组件渲染）。卡片右上角 ⋯ 菜单也能存。
- `open`：打开资产或外部链接。
- `review`：发起评审，随评审单一起提供；在那之前写了也不显示。

接口：`POST /sessions/:id/runs` 或 `POST /runs/:id/steer` 带 `cardAction: { stepId, actionId, state }`，`state` 里的 id 必须在卡片里，批注每条 ≤ 500 字；查看者不能点。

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

## 6. 在哪里实现

| 位置 | 内容 |
|---|---|
| `shared/cards/types.ts`、`schema.ts`、`values.ts`、`resolve.ts`、`preview.ts`、`text.ts` | 类型、结构校验、Value 与 JSON Pointer、来源核对、预览映射、文字版 |
| `shared/channel-rules.ts`、`shared/card-action.ts`、`shared/step-marker.ts` | 渠道规则、卡片动作消息、步骤标记 |
| `server/engine/cards/` | `show_card` 工具、出处收集、卡片动作校验、集成预览、外链图片代取 |
| `server/engine/tool-hooks.ts` | `after_tool`：步骤标记、修改后执行的说明 |
| `src/features/cards/` | 卡片外壳、11 种正文、SVG 图表、注册表（type → 组件、工具名 → 卡片）、确认卡预览 |
