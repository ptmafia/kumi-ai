# 「等你处理」共用契约（决策台事项与来源注册）

日期：2026-10-26 · 流 d（决策台）定，供流 l（学一下）、流 g（缺什么自己提）接入。
依据：静态方案 `~/Downloads/kumi-research/2026-10-26-决策台-学一下-缺什么自己提-方案.html` 第 1 节与第 4 节拍板事项 2、3。

一句话：要人拍板的事只有一份清单。每一类事各有一个**来源**，来源按固定写法给出「要定什么 / 卡在哪 / 推荐 / 理由 / 按钮」，决策台负责汇总、排序、拍板、撤回、「先不」和回执。页面、首页「今天」那一行、对话里问「现在有什么要我决定」读的是同一份结果，来源不用为每个入口各写一遍。

## 1. 代码位置

| 文件 | 内容 |
| --- | --- |
| `shared/decisions.ts` | 数据结构（`DecisionItem`、`DecisionAction`、`DecisionText`、`DecisionOutcome`、`DecisionReceipt`、`DecisionDesk`）与纯函数（`normalizeDecisionItem`、`rankDecisions`、`decisionBadge`、`decisionSummary`、`decisionText`、`dt`） |
| `server/decisions/registry.ts` | `registerDecisionSource`、`DecisionSource` / `DecideRequest` / `RevertRequest` 类型、测试用 `_setDecisionSourceForTests` |
| `server/decisions/sources/index.ts` | 全部来源的 import 列表（每类一行） |
| `server/decisions/service.ts` | `listDecisions`、`decide`、`revertDecision`、`noteDecisionResult` |
| `server/db/migrations/1758000079000-DecisionReceipts.ts` | 回执表 `decision_receipts`（一次拍板一行） |
| `server/api.ts` | `GET /api/decisions`、`POST /api/decisions/decide`、`POST /api/decisions/receipts/:id/revert` |
| `tests/decisions-contract.test.ts` | 契约测试（假来源走完整流程，可照抄） |

## 2. 一件事的数据结构（`DecisionItem`）

| 字段 | 必填 | 写什么 |
| --- | --- | --- |
| `id` | 是 | `<kind>:<来源自己的编号>`，同一件事每次列出都一样（撤回、「先不」按它记）。前缀必须等于 `kind`。 |
| `kind` | 是 | 十类之一：`approval` `question` `rule_action` `review` `setup_request`（卡着）· `learned` `suggestion` `paused` `uncertified_metric` `ontology_change`（有空再看）。**l 用 `learned`，g 用 `suggestion`。** |
| `urgency` | 是 | `blocking`（卡着事情：有人或有钱在等，侧栏数字只数这组）或 `later`（有空再看）。l、g 都是 `later`。 |
| `title` | 是 | 要定什么：「小林想让团队记住「双 11 复盘会」里的 3 条」「补上 TikTok 广告数据」。 |
| `blocker` | 是 | 卡在哪 / 从哪来：「学一下 · 记给他自己的已经生效」「这周 3 次答不了：你 1 次、小林 2 次」。「等了多久」由界面按 `since` 写，不放这里。 |
| `since` | 是 | 从什么时候开始等（毫秒）。 |
| `expiresAt` | 否 | 过期时间（确认卡、评审截止）。 |
| `hot` | 否 | 暖色一句，只在真的在花钱 / 在损失时写（「还在花钱：昨天 ¥5,300」）。l、g 不写。 |
| `recommendation` | `later` 必填 | `{ text, reason, source?, actionId }`：推荐什么、为什么（带数和出处，不写空话）、出处行、指向哪个按钮。**说不出理由的事不进清单**：`later` 没有推荐会被丢掉。 |
| `reference` | 否 | `{ text, source? }`：**参考**（p2 加，评审用）：只是参考，不指向按钮、不改主按钮，界面画成「参考」框并写明 Kumi 不替你下结论。由 `server/decisions/review-reference.ts` 在后台生成（list 不等模型）。写坏了只丢参考，不丢这件事。 |
| `actions` | 是 | 按钮列表，见下。推荐指向的那个自动成为唯一主按钮。 |
| `link` | 否 | 「在会话里看」去哪：`{ name: "chat", sessionId }` 等（`DecisionRoute`）。 |
| `score` | 是 | 同组里的急迫程度 0–100。打平按 `since` 早的在前。建议：l 50，g 按被问次数 40–60。 |

### 文案（`DecisionText`）

所有给人看的字都是 `{ m, p, names? }`：`m` 是源文案（简体中文，必须是 `msg("…")` 字面量，i18n 静态检查据此要求英文、日文都有译文），`p` 是参数。**用户内容（会话名、纪要名、平台名、数字）只放参数里**，不要拼进 `m`。用 `dt(msg("…{name}…"), { name })` 构造。名字清单（活动名、条目名）放 `names`：`dt(msg("…{names}"), {}, { names: ["A", "B"] })`，按语言加引号（中日「A」「B」，英文 “A”, “B”，超过 3 个写「等 N 个」）。界面、首页、对话一律用 `decisionText(locale, x)` 写出来。

译文放在各流自己的字典模块里（例如 `shared/i18n/locales/{en,ja}/learn.ts`），不要往 `decisions.ts` 里加，避免合并冲突。

### 按钮（`DecisionAction`）

| 字段 | 写什么 |
| --- | --- |
| `id` | 来源内唯一、稳定。`defer` 是决策台保留的「先不」。 |
| `label` | 写成动作本身（「按推荐记下 2 条」「补上」），不写「同意」「确定」。 |
| `undo` | 撤回方式，见第 3 节。 |
| `input` | 需要人写一句话时：`{ placeholder, required? }`（「退回并写意见」「我来说…」）。 |
| `deferDays` | 只对 `id: "defer"`：放几天，默认 1（明天 0 点再出现，工作空间时区）。 |
| `open` | 只是去一个地方（「去开通」「看套餐」「在会话里回答」）：界面直接跳转，不调用 `decide`（调用会 400）。 |

不放点了才报错的按钮：当前套餐 / 权限做不了的，换成能做的那种，或者不列出这件事。

## 3. 撤回方式（拍板事项 3）

| `undo` | 用在 | 界面怎么做 | 来源要做什么 |
| --- | --- | --- | --- |
| `delay` | 平台上的操作（暂停广告、改预算） | 点了先收成一句「5 秒后…」带「撤销」（⌘Z），5 秒后才调用 `decide`；执行后显示 `revert.label`（「恢复投放」），点了同样先等 5 秒；恢复成功后显示 `redo.label`（「重新暂停广告活动」，p2），点了同样先等 5 秒、调用 `POST /api/decisions/receipts/:id/redo` | `decide` 返回 `revert: { label, data }`，`revert()` 用标准写动作做反向操作；可选 `redo: { label }` + `redo()`：拿到同一份 `revert.data` 再做一次，返回新的 `{ done, revert }`（回执回到「已执行」） |
| `revert` | 写进资产的（策略与原则、团队记忆、口径、评审结论） | 立即生效，行内显示「撤回」，今天处理过的列表里随时能点 | `decide` 返回 `revert: { label, data }`（`data` 里放回到上一版需要的东西：写了哪几条、上一版版本号），`revert()` 回到上一版 |
| `none` | 本身就是「不做」：拒绝、不用、先不 | 拍完不显示撤回 | 不用返回 `revert` |

**l 的「按推荐记下 N 条」用 `revert`**：`data` 记下写了哪几条、各自写进哪里、写之前的版本，`revert()` 逐条撤回。
**g 的「补上」用 `revert`**：搭建还没完成时撤回 = 停止搭建；已经建好时撤回 = 把接上的连接 / 指标拿掉（或标为不用），写清会影响什么。

## 4. 注册一个来源

```ts
// server/decisions/sources/learned.ts（l 流）
import { msg } from "../../../shared/i18n/index.ts";
import { dt, type DecisionItem } from "../../../shared/decisions.ts";
import { registerDecisionSource } from "../registry.ts";
import { fail } from "../../store.ts";

registerDecisionSource({
  kind: "learned",
  async list(ctx, now) {
    if (ctx.role !== "owner" && ctx.role !== "editor") return []; // 团队条目交给所有者 / 编辑者
    const rows = await pendingTeamLearnings(ctx); // l 自己的表
    return rows.map((r): DecisionItem => ({
      id: `learned:${r.id}`,
      kind: "learned",
      urgency: "later",
      title: dt(msg("learn::{who}想让团队记住「{source}」里的 {n} 条"), { who: r.byName, source: r.sourceName, n: r.items.length }),
      blocker: dt(msg("learn::学一下 · {day} · 记给他自己的已经生效"), { day: r.day }),
      since: r.createdAt,
      score: 50,
      recommendation: { text: dt(msg("learn::推荐记下 {n} 条"), { n: r.ok }), reason: dt(msg("learn::第 {k} 条和团队原则「{rule}」冲突"), { k: r.conflictIndex, rule: r.conflictWith }), actionId: "accept" },
      actions: [
        { id: "accept", label: dt(msg("learn::按推荐记下 {n} 条"), { n: r.ok }), undo: "revert" },
        { id: "dismiss", label: dt(msg("learn::不用")), undo: "none" },
      ],
      link: { name: "chat", sessionId: r.sessionId },
    }));
  },
  async decide(ctx, { item, action, input, receiptId, now }) {
    if (action.id === "dismiss") { await dismiss(ctx, item.id); return { done: dt(msg("learn::不记了")) }; }
    const written = await acceptTeamLearning(ctx, item.id); // 调现有写入：背景信息 / 团队记忆 / 本体变更卡
    return { done: dt(msg("learn::已记下 {n} 条，团队以后都按这个来"), { n: written.length }), revert: { label: dt(msg("learn::撤回")), data: { written } } };
  },
  async revert(ctx, { data }) {
    await undoWritten(ctx, (data as { written: unknown[] }).written);
    return { done: dt(msg("learn::已撤回，回到原来的版本")) };
  },
});
```

然后在 `server/decisions/sources/index.ts` 加一行：`import "./learned.ts";`（g 加 `import "./suggestion.ts";`）。

### 来源必须守的规矩

1. **按人列**：`list(ctx)` 以这个人自己的身份读，只给他有权限拍板的。成员看不到团队条目、建议补上（只看到自己提过的进展，在各自的流程里写，不进这个清单）；查看者通常什么都没有。
2. **快**：`list` 只读库、不调模型、不调外部平台。超过 8 秒算这次取不到（这一类显示「暂时取不到 · 重试」，别的照常）。
3. **重新校验**：`decide` 被调用时决策台已经重新 `list` 过一次确认这件事还在、按钮存在、要写的话写了；来源只管执行。失败用 `fail(状态码, "文案", 参数)` 抛出（文案三语有译文），决策台不写回执。
4. **状态要变**：拍板后这件事不应再出现在 `list` 里（除非撤回）。决策台只替「先不」做过滤。
5. **异步结果**：做完要过一阵才知道成败的（g 的「补上」→ 后台搭建 → 自测 → 上线），把 `receiptId` 存下来，结束时调 `noteDecisionResult(workspaceId, receiptId, "done" | "failed", dt(msg("…")))`；这一行会显示「✓ 已补上」或没建成的原因。
6. **不发通知**：不新增铃铛、邮件、弹窗。人只在打开「等你处理」、首页，或在对话里问的时候看到。
7. **「先不」**：想要「明天再看」就放 `deferAction()`（= `{ id: "defer", label: 「先不」, undo: "none" }`），决策台自己记、自己过滤。g 的「先不 = 30 天不再提」要连对话里也不提，所以**用自己的按钮**（如 `id: "not_now"`）写进 g 自己的冷却表，`undo: "revert"` 时撤回 = 清掉冷却；「不再提 TikTok」同理。

## 5. 三个入口拿到的是什么（l、g 不用额外做）

- **页面**：`GET /api/decisions` → `DecisionDesk { items, gaps, handled, watching?, waiting?, refreshIn?, at }`。`refreshIn`：有来源说还有东西在后台准备（评审的参考正在生成，来源的可选 `refreshIn(ctx)`），界面过这么多毫秒再取一次。`items` 已排序（卡着在前；同组在花钱的在前，再按 `score`、等得久）。
- **侧栏数字**：`decisionBadge(desk)` = 卡着事情的件数；卡着的类有取不到时加「+」，那一类沿用上次取到的件数（前端 `badgeView` 的 `carry`，p2）；一件都不知道时不写数，名字里写「有一部分暂时取不到」。l、g 的事不进数字。
- **首页「今天」顶部一行**：`decisionSummary(desk)`——有卡着的写件数与最急的一件，另有几件不急；只剩不急的写「N 件不急，有空看」；都没有写「现在没有要你拍板的事」。
- **对话**：`today_brief` 的结果里带同一份清单（`decisionText(locale, …)` 按会话语言写），回答按固定格式出卡片，按钮调同一个 `decide`。

## 6. 测试怎么写

照 `tests/decisions-contract.test.ts`：`setupTestDb` → `_setDecisionSourceForTests(kind, null)` 清掉同类 → `registerDecisionSource` 或直接 import 自己的来源文件 → `listDecisions(ctx, { now })` / `decide(ctx, itemId, actionId, input, { now })` / `revertDecision(ctx, receiptId)`。至少覆盖：所有者看得到、成员看不到；拍板后不再列出；撤回回到上一版；推荐与理由的写法三语有译文。

## 7. 迁移编号

为避免撞号：d 用 `1758000079000`；l 用 `17580000792xx`；g 用 `17580000794xx`。

## 8. 刻意不做

推送 / 邮件 / 每日摘要；「全部同意」；指派给别人、筛选、自定义排序、单独的设置项；历史归档页（只有「今天处理过 N 件」）；新的通知类型。
