---
title: 应用 SDK：用户、数据表、资产、本体、集成、Agent
description: 应用里的 kumi 对象能以使用者本人的身份读本体、读写数据表、读资产、调系统集成和 Agent；每个模块要什么权限、怎么调、出错怎么办。
type: how-to
audience: both
assets: [file, app, ontology]
capabilities: [L04, P08, X11]
philosophy: [same-kumi-everywhere, traceable-numbers, your-permissions]
roles: [owner, editor, member]
verified: 2026-10-25@fff2ba85
---

应用 SDK 是应用页面和工具代码里那个 `kumi` 对象：一个零依赖的模块 `kumi-sdk.js`，让应用以**使用者本人**的身份调 Kumi 的能力。比如「大促备货」应用用 `kumi.ontology.query("product_variant", { segment: "featured_low_stock" })` 列出主推款里快缺货的 SKU，用 `kumi.tables.restock.insert(...)` 把补货申请写进团队共享表，用 `kumi.agents.chat("assistant", "按这 5 个 SKU 写一段补货说明")` 请 Agent 起草说明——每一步都只能拿到这个使用者本来就有权限看的东西。

为什么通过 SDK 而不是让应用自己去调平台接口：应用拿不到任何密钥，也碰不到 Kumi 的登录状态；它读本体时用的是和 Kumi 同一组函数，数字和出处与 Kumi 卡片逐字一样（「[算对，并且说得出怎么算的](/zh/philosophy/traceable-numbers/)」）；写操作弹的是同一张确认卡；权限永远是「应用申请的」和「使用者本人有的」的交集（「[一个 Kumi，按你的权限做事](/zh/philosophy/your-permissions/)」）。应用产生的数据表和保存的资产都进资产库，又成为 Kumi 和团队的上下文。

:::note[开始前]
- **谁会用这篇**：让 Kumi 做应用、想看懂或手改应用代码的编辑者，以及写应用代码的编程 Agent。
- **SDK 从哪来**：应用模板里自带 `src/kumi-sdk.js` 和类型 `kumi-sdk.d.ts`，不要改，也不要换成旧版本（协议版本不同时 `ready()` 会报「Kumi 的应用协议是 …，这个应用的 SDK 是 …，请更新 kumi-sdk.js」）。
- **只在 Kumi 里可用**：`kumi` 只在应用被 Kumi 嵌入时存在，否则是 `undefined`；嵌到别的网站时显示「没有连上 Kumi」。
- **限额**：每个使用者对每个应用每分钟最多 120 次调用（页面与工具合计）。
:::

## 最快的方式：对 Kumi 说

不必记 API，在应用的「接着改」里或会话里直接说：

> 在备货应用里加一个按钮：把勾选的 SKU 写进共享表「补货申请」，写之前不用确认，但要记下是谁提交的。

> 看板顶部加一个 KPI：最近 7 天花费和 ROAS，用本体的口径，数字下面显示出处。

> 加一个「让 Kumi 写说明」的按钮，把选中的活动交给 Agent，流式显示它的回答。

Kumi 会改代码、在 `kumi-app.json` 里补上需要的权限、构建并出发布确认卡。下面是各模块的用法，方便你看懂它写了什么。

## Kumi 做什么，应用做什么

| 环节 | Kumi（宿主）做 | 应用代码做 |
|---|---|---|
| 身份 | 以打开应用的人的身份执行每次调用 | 不保存、不传任何凭据 |
| 权限 | 核对：应用可用 → 已安装 → 权限已授权 → 限流 → 执行 → 审计 | 在 `kumi-app.json` 里申请要用的权限 |
| 写操作 | 弹确认卡，允许后才执行，可能带回改过的参数 | 只在用户点了按钮后调用，处理「拒绝」 |
| 数字 | 按本体口径算好，给出处文字 | 原样显示数字和 `sourceLabel` |

## 先握手

```ts
import { kumi, KumiError } from "./kumi-sdk.js";
const info = await kumi!.ready();          // { protocol, appRef, version }
const me = await kumi!.user.get();          // { user: { id, name }, workspace: { id, name }, role }
```

`user.get` 需要权限 `user.read`。失败的调用一律抛 `KumiError { status, message, code?, details? }`。

## 模块一览

| 模块 | 方法 | 需要的权限 | 说明 |
|---|---|---|---|
| 用户 | `user.get()` | `user.read` | 名字、工作空间、角色 |
| 键值数据 | `data.user.get / set / list / delete`、`data.shared.…` | `data.user` / `data.shared` | 偏好、草稿、界面状态；单值 ≤ 256 KB；共享数据写入要成员以上（查看者只能写自己的那份） |
| 数据表 | `tables.<表名>.insert / insertMany / get / update / delete / query / count / aggregate`、`tables.list()` | 个人表 `data.user`，共享表 `data.shared` | 表在 `kumi-app.json` 的 `tables` 里声明；共享表写入要成员以上 |
| 资产 | `assets.search / read / query / file / list` | `assets.read` | 只读，以使用者的权限检索、读取页面、文件、数据表、对话 |
| 资产 | `assets.save` | `assets.write` | 把结果存成新的页面或文件资产 |
| 本体 | `ontology.describe / query / metric / resolve`、`ontology.sourceLabel(result)` | `ontology.read:<本体标识>`（由 `ontology.use` 生成） | 和 Kumi 同一套口径 |
| 本体动作 | `ontology.action(name, { object?, toIds?, params? })` | `ontology.action:<动作>`（由 `ontology.actions` 生成） | 每次弹确认卡 |
| 系统集成 | `integrations.call(integration, action, input?)` | `integrations.call:<集成标识>` | 用使用者自己的凭据；写动作弹确认卡 |
| Agent | `agents.chat(slot, input, { sessionId?, onText?, onDelta?, onEvent?, signal? })` | `agents.chat:<插槽>` | 流式；会用模型费用 |

## 本体：数字一律让 Kumi 算

```ts
const r = await kumi!.ontology.metric("platform_roas", {
  period: "last_30_days", groupBy: ["marketing_initiative", "date"], grain: "week", mine: true,
});
label.textContent = kumi!.ontology.sourceLabel(r);   // 「ROAS（平台口径） · 实时 · 含 Meta、Google Ads」
```

- `metric(name, q)`：`period` 必填（`today`、`yesterday`、`last_7_days`、`last_14_days`、`last_30_days`、`last_90_days`、`this_week`、`last_week`、`this_month`、`last_month` 或 `{ from, to }`）；`groupBy` 只能用指标「可按」的维度；`compare: "previous_period"` 每行带 `previous` 与 `change`；`mine: true` 只算使用者负责的对象；`segment` 只算某个分群。
- `query(type, q)`：`where`、`sort`（降序加 `-`）、`limit` 1–200、`cursor`、`period`、`segment`、`mine`、`include`、`select`。实时类型每次最多取 1,000 条、不翻页，`truncated: true` 时要提示数据不全。
- `resolve(text, { type?, limit? })`：把用户输入的叫法认成对象候选。
- `describe()`：只在取数报 `ontology_unavailable` 时调，拿 `reason` 做空状态；名字在做应用时就定好，不要每次打开都读定义。
- `action(...)`：见下一节。
- 本体只读能力默认等 90 秒，到点以 `KumiError`（504，`code: "timeout"`）结束；可以用 `createKumi({ invokeTimeoutMs })` 改默认值，单次调用传 `timeoutMs`。

## 写操作：本体动作与集成写动作

```ts
try {
  const r = await kumi!.ontology.action("pause_campaign", { object: row._oid });
  if ("submitted" in r) toast(r.message);         // 规定要评审：已提交，这次没执行
  else if (!r.ok) warn(r.message);                 // 结果不明：请到平台核对，不要重复点
} catch (e) {
  if (e instanceof KumiError && e.code === "rejected") return;   // 使用者点了拒绝，不是错误
  showError((e as Error).message);
}
```

- 每次调用都先弹 Kumi 的确认卡（和 Agent 执行动作是同一张），使用者允许后 Promise 才返回；使用者可能在卡上改了参数，以返回结果为准。
- 只在使用者点了按钮之后调，不要在页面加载、定时器、循环里调。
- `integrations.call` 的写动作同样先确认（集成作者把这个动作设成不需要确认的除外）；读动作直接执行，返回 `{ ok, status, data, truncated }`，响应超过 256 KB 截断。
- 工具代码（`tools.js`）里的写操作不再单独确认：那次工具调用本身已经确认过。

## 数据表

```ts
const t = kumi!.tables.restock;
await t.insert({ sku: "SG-42", qty: 120, note: "双 11 前补到 300 双" });
const { rows, nextCursor } = await t.query({ where: { qty: { gte: 100 } }, sort: "-_createdAt", limit: 50 });
const { groups } = await t.aggregate({ groupBy: "sku", metrics: [{ op: "sum", column: "qty" }] });
```

- 列类型：text、long_text、number、currency、percentage、date、datetime、boolean、single_select、multi_select、link、email、user、json。
- 查询条件 `eq / ne / gt / gte / lt / lte / contains / in / empty`，全部是「且」；每页最多 200 行。
- 写入错误的 `code`：`invalid_row`（`details.column`）、`unknown_column`、`unique_violation`（409，`details.columns`）、`row_not_found`、`conflict`（`expectedUpdatedAt` 不一致）、`not_row_creator`、`row_limit` / `quota_exceeded` 等。查重靠唯一约束，不要「先查再插」。
- 容量按套餐：每个应用的数据总量（免费版 5 MB、入门版 20 MB、专业版 100 MB）、每表行数（1 万 / 5 万 / 20 万行），每行 ≤ 64 KB。

## Agent

```ts
const ctrl = new AbortController();
const res = await kumi!.agents.chat("assistant", "按这 5 个 SKU 写一段补货说明", {
  onText: (answer) => (box.textContent = answer),   // 当前回答的全文，显示用它
  signal: ctrl.signal,
});
// res = { sessionId, runId, status, text, error?, errorDetail? }
```

- 插槽在 `kumi-app.json` 的 `agents` 里声明，使用者安装时为插槽选 Agent（列表里 Kumi 排在最前，没绑或绑的 Agent 被删了时由 Kumi 回答）。
- `onText` 给当前回答全文（过程话会被撤回），`onDelta` 只给追加的增量。
- 运行中要确认的操作由使用者在应用上方的确认条里处理。工具代码里不能调 `agents.chat`。

## 应用在会话里时的额外能力

应用工具声明了 `ui` 时，会话里那一步显示应用自己的界面，页面里多了这些：`host`（`view`：`inline` 会话卡片 / `side` 右侧分栏 / `page` 应用页，以及 `theme`、`locale`）、`toolInput()`、`onToolResult(cb)`、`onToolCancelled(cb)`、`callTool(name, args)`（本应用的工具，写工具由用户确认）、`sendMessage(text)`（只在会话里）、`updateModelContext(…)`、`requestDisplayMode("inline" | "side")`、`openLink(url)`（Kumi 先确认）、`onTeardown(cb)`（被收起前最多等 0.5 秒，用来把草稿存进 `kumi.data.user`）。标准页头用 `pageHeader({ title, description?, actions? })`。

## 常见错误与处理

| `code` / 状态 | 什么时候 | 怎么做 |
|---|---|---|
| `permission_denied`（403） | 应用没申请或使用者没授予这项权限；`details` 带 `{ scope, label, declared }` | 应用页上方会出提示条：授予、补上权限，或请作者修 |
| `ontology_forbidden`（403） | 使用者看不到声明的本体 | 整页显示 message |
| `ontology_unavailable`（409） | 本体没发布、被删或改了标识 | 调 `describe()` 拿原因做空状态 |
| `unknown_type` / `unknown_metric` / `bad_query` / `bad_filter`（400） | 名字写错、条件不对；`mine` 时没有负责人 | 代码问题：用本体里的名字 |
| `metric_unavailable`（400） | 指标暂不可算 | 在这张卡片上显示原因，其他区块照常 |
| `integration_missing` / `integration_not_connected`（409） | 来源没接入或使用者没连自己的账号 | 提示到「连接与能力 → 系统集成」连接 |
| `action_check`（400） | 动作这次不能执行（违反验证规则等） | 显示 message |
| `rejected` | 使用者在确认卡上拒绝 | 什么都不用做 |
| `timeout`（504） | 本体只读能力超时 | 缩小范围或重试 |
| 429 | 每人每应用每分钟超过 120 次 | 合并请求：一次 `metric` 带 `groupBy`，不要按对象循环调 |

每个区块单独处理错误：一个指标算不了，不要让整页白屏。

## 常见情况与边界

- **不同人看到的数不一样**：应用以使用者身份运行，数据范围、实时查询用的平台账号都是使用者自己的（例如这位使用者没连 Google Ads）。
- **个人信息**：邮箱、电话等在结果里已经打码，应用拿不到原值，也不能按它们的部分值筛选。
- **预览里的数据**：发布前的预览用打开预览的人的身份，数据表与线上应用分开，资产库里名字是「应用名（预览） · 表名」。
- **密钥**：不要写进代码或 `tools.js`；要调需要鉴权的外部服务，先接成系统集成，再用 `integrations.call`。

完整的类型与清单字段见 [应用清单参考](/zh/dev/ref/app-manifest/)。

## 出了问题

- 权限提示、发布失败、取数报错：见「[应用与技能出了问题](/zh/troubleshoot/apps-skills/)」。

## 相关文章

- [写一个读本体、带写工具的应用](/zh/dev/app-quickstart/)
- [应用是什么](/zh/apps/what-are-apps/)
- [使用与安装应用](/zh/apps/use-install/)
- [配方：REST API 与扩展 Kumi](/zh/dev/recipes/build/)

相关理念：[在哪里用都是同一个 Kumi](/zh/philosophy/same-kumi-everywhere/) · [算对，并且说得出怎么算的](/zh/philosophy/traceable-numbers/)
