# 用本体取数（kumi.ontology）参考

工作空间的**本体**是团队约定好的业务模型：有哪些对象（营销活动、广告活动、订单……）、它们之间的关系、指标的口径（ROAS 怎么算、花费含不含税）、分群（「高潜活动」）、每个对象的负责人，以及能做的动作（暂停广告活动、调整预算）。
应用用 `kumi.ontology` 取数，和 Agent 用的是**同一套口径、同一组函数**：应用上的数字、出处文字和 Agent 卡片上的逐字一样。

目录：1 什么时候用本体 · 2 先看有什么 · 3 声明 · 4 SDK · 5 按分群与「我负责的」筛选 · 6 显示出处（必须） · 7 动作（每次都要确认） · 8 空状态与错误码 · 9 限制 · 10 示例「我负责的营销活动 ROAS 周趋势」 · 11 示例「高潜活动一键暂停」

## 1. 什么时候用本体，什么时候用数据表

| 要做的 | 用 | 例子 |
|---|---|---|
| 看业务数字：花费、ROAS、订单数、复购率…… | 本体 `kumi.ontology.metric` | 投放看板、大促复盘、周报数字 |
| 列出业务对象：营销活动、广告活动、订单 | 本体 `kumi.ontology.query` | 「我负责的营销活动」「高潜活动」列表 |
| 对业务对象做操作：暂停、调预算、改日期 | 本体 `kumi.ontology.action` | 「一键暂停」按钮 |
| 应用自己产生的记录：报名、反馈、打卡、备注 | 数据表 `kumi.tables`（references/tables.md） | 报名表、线索池 |
| 直接调外部平台的某个接口 | 系统集成 `kumi.integrations.call` | 本体里没有的平台数据 |

- 本体里有的数，**一律用本体取**，不要再用系统集成把原始数据拉回来自己算：口径会和 Agent、和团队对不上。
- 数字一律用 `kumi.ontology.metric` 让 Kumi 算（合计、比率、分组、按周），**不要在前端自己加减乘除**——实时数据有截断、多币种不能相加、比率不能平均，这些 Kumi 都按本体的定义处理好了。
- 应用自己要记的东西（备注、勾选状态）存数据表或 `kumi.data`，用对象的 `_oid` 关联。

## 2. 先看有什么

**构建时**用 `describe_ontology` 工具（你在构建应用时就有）看工作空间里已发布的本体，把要用的名字定下来写进代码；**应用运行时不再读本体定义**——像技能一样，目录常驻、细节按需。

- 不带参数是概览：本体**标识**（公共本体是 `core`，场景是自己的标识，例如 `promo`），类型、关系、指标、分群、动作的名字和一句话。本体大时概览只列名字和每类数量：用 `q` 按关键词筛（「ROAS」「营销活动」），`page` 翻页。
- 带 `type` / `metric` / `action` 看那一项的细节（属性、口径、可按的维度、动作的参数）。只看要用的那几项。
- 记下要用的：本体标识、类型名、指标名、分群名、动作名。名字只用 describe 里出现过的，不要猜。
- 场景里的指标、分群、动作名带前缀（`promo.roas`）；场景复用的公共指标不带。
- 需要的指标或动作本体里没有：告诉用户「本体里还没有『复购率』」，请他在本体助手里加上，不要在应用里自己算一个替代。

## 3. 在 kumi-app.json 里声明

```json
{
  "manifestVersion": 2,
  "name": "我的投放看板",
  "permissions": ["user.read"],
  "ontology": {
    "use": ["core"],
    "actions": ["pause_campaign"],
    "segments": ["high_potential"]
  }
}
```

- `use`：要读的本体标识（`core` 或场景标识），至少一个。每一个对应权限 `ontology.read:<标识>`，授权页显示「读取本体「…」（指标、对象）」。
- `actions`：要执行的本体动作全名（公共本体动作原样，场景动作「标识.动作名」）。每一个对应权限 `ontology.action:<动作>`，授权页显示「执行本体动作「…」（每次会先请你确认）」。动作所在的本体也要写进 `use`。
- `segments`：用到的分群名。不影响能不能用，但有人改、删这个分群时，Kumi 会在确认卡上提醒「有 1 个应用在用它」。用到就写上。
- 这些权限 Kumi 会自动加进 `permissions`，不用手写。使用者打开应用时和其他权限在同一页一起确认，不多一步。

## 4. SDK

前端和 `tools.js` 里用法相同：

```ts
import { kumi, KumiError } from "./kumi-sdk.js";
await kumi!.ready();

// 名字在构建时用 describe_ontology 定好，直接取数；不要每次打开都调 describe()
const list = await kumi!.ontology.query("marketing_initiative", {    // 对象明细
  where: { status: "进行中" }, sort: "-start_date", limit: 50, mine: true,
});
// list = { rows: [{ _oid, name, owner, ownerName, … }], nextCursor, mode, total?, truncated, provenance, source }

const roas = await kumi!.ontology.metric("platform_roas", {          // 指标：Kumi 按本体的口径算
  period: "last_30_days", groupBy: ["marketing_initiative", "date"], grain: "week", mine: true,
});
// roas = { rows: [{ group: { marketing_initiative: { id, title }, date: "2026-10-06" }, value }], total, metric, v, mode, truncated, provenance, source }

const hits = await kumi!.ontology.resolve("双 11", { type: "marketing_initiative" });   // 用户输入的叫法 → 对象
// hits = [{ _oid, type, typeTitle, title, score, matchedBy, exact }]

caption.textContent = kumi!.ontology.sourceLabel(roas);              // 出处：「ROAS · 平台口径 v1 · 实时 · 含 Meta、Google Ads」
```

- `query(type, q)`：`where` 和 `kumi.tables` 的写法一样（直接写值 = 等于；`gt / gte / lt / lte / ne / contains / in / empty`；多个条件是「且」）；`period` 按类型的时间属性筛；`sort` 降序加 `-`；`limit` 1–200（默认 50）；团队维护的类型用 `nextCursor` 翻页，实时类型不翻页（每次最多 1,000 条，`truncated: true` 时说明数据不全）；`include: [{ link }]` 沿关系带出相连的对象；`select` 只取部分属性。
- `metric(name, q)`：`period` 必填（`today`、`yesterday`、`last_7_days`、`last_14_days`、`last_30_days`、`last_90_days`、`this_week`、`last_week`、`this_month`、`last_month` 或 `{ from, to }`）；`groupBy` 只能用指标「可按」里的维度（describe 里的 `dimensions`）；按时间分组写 `groupBy: ["date"]` + `grain: "day" | "week" | "month"`；`filters` 按维度筛（`{ marketing_initiative: "<_oid>" }`）；`compare: "previous_period"` 每行带 `previous` 与 `change`。
- 结果里的对象（`group` 里的维度）是 `{ id, title }`：显示 `title`，要跳转或再查用 `id`（就是 `_oid`）。
- 个人信息（邮箱、电话、地址）在结果里已经打码，应用拿不到原值，也不能按它们的部分值筛选。
- `describe()`：**只用来检查本体能不能用**，不要在每次打开时调。取数报 `ontology_unavailable`（409）时再调它，拿 `available: false` 的 `reason` 做空状态。不带参数时只返回名字和一句话（本体大时只有名字与每类数量）；属性、口径、可按的维度在构建时用 `describe_ontology` 看好，不要在运行时读。

## 5. 按分群与「我负责的」筛选

- **分群**：`query(type, { segment: "high_potential" })` 只列分群里的对象；`metric(name, { segment: "high_potential", … })` 只算分群里的对象（分群的类型要在指标能按的维度里）。分群是本体里定义好的「一组对象」（例如「最近 7 天 ROAS 大于 3 的广告活动」），不要在前端自己用条件重新筛一遍。
- **我负责的**：`mine: true`。`query` 只列负责人是使用者本人的对象；`metric` 只算使用者负责的对象（按指标能分组的、配了负责人的类型，例如营销活动；广告活动通常跟着所属营销活动的负责人）。类型没有负责人时 `metric` 报 `bad_filter`。
- 每个人打开看到的是**自己**负责的：不要把用户 id 写死在代码里。
- `query` 的结果行里有 `owner`（成员 id）和 `ownerName`（名字，离开的成员带「（已离开）」），列表里可以显示「负责人」一列。

## 6. 显示出处（必须）

每个显示本体数字的地方（卡片、表格、图表），旁边都要显示 `kumi.ontology.sourceLabel(result)`：

```html
<div class="card">
  <div class="heading">我负责的营销活动 · ROAS</div>
  <div class="title">3.2</div>
  <div class="caption muted" id="source">ROAS · 平台口径 v1 · 实时 · 含 Meta、Google Ads</div>
</div>
```

- 出处写明了这个数是哪个口径、哪个版本、实时还是团队维护、含哪些平台、是不是只算了某个分群——和 Agent 卡片上的「来源：」逐字相同，使用者能对得上。
- 出处已经按使用者的界面语言写好，原样显示，不要改写、翻译或截短。
- `truncated: true` 时在出处旁边加一句「数据不全（实时查询有上限），数字偏小」；有 `totals`（多个币种）时按币种分别显示，不要相加。

## 7. 动作（每次都要确认）

```ts
try {
  const r = await kumi!.ontology.action("pause_campaign", { object: row._oid, params: {} });
  if ("submitted" in r) showToast(r.message);                       // 要先请主管评审：已提交，通过后自动执行
  else if (!r.ok) showWarning(r.message);                            // 结果不明：请到平台核对，不要重复点
  else showToast(`已暂停「${r.object?.title}」`);
  await reload();
} catch (e) {
  if (e instanceof KumiError && e.code === "rejected") return;      // 使用者在确认卡上点了「拒绝」：不是错误
  showError((e as Error).message);                                   // action_check：这次不能执行（原因写好了）
}
```

- **每次调用都先弹 Kumi 的动作确认卡**（和 Agent 执行动作是同一张卡：前后对比、会改哪个平台的设置、提醒），使用者点「允许执行」后才执行，`await` 会一直等到那时。使用者可能在卡上改了参数，以返回结果为准。
- 所以只在使用者**点了按钮之后**调，不要在页面加载、定时器、循环里调；一次点击对应一次确认。批量操作（「全部暂停」）做成让使用者逐个确认，或请用户在本体里加一个批量动作。
- 本体规定要先请别人评审的（例如「日预算超过 1 万要请主管评审」）：确认后提交评审，返回 `{ submitted: true, reviewers, message }`，**这次没有执行**，按钮恢复并显示 `message`。
- 改广告平台的动作只调用一次、不自动重试：返回 `{ ok: false, unknown: true }` 时显示 `message`，不要再调。
- 执行动作要使用者对本体有编辑权限，没有时 403（「你没有编辑本体的权限……」）：按钮旁显示原因即可。
- 每次执行都记审计（谁、哪个应用、哪个动作、哪个对象）。

## 8. 空状态与错误码

| 情况 | 返回 | 界面怎么做 |
|---|---|---|
| 本体还没发布、被删、改了标识 | 取数 409 `ontology_unavailable`；这时调 `describe()` → `{ available: false, reason }` | 空状态写 `reason`，加一句「请在 Kumi 的本体里发布后再打开」 |
| 使用者还不能查看声明的本体 | 403 `ontology_forbidden`（「你还不能查看本体「…」，请找它的负责人」） | 整页显示 message，不要显示空表格 |
| 使用者撤销了授权 | 403 `permission_denied` | 提示到应用的权限里重新授权 |
| 类型 / 指标名写错 | 400 `unknown_type` / `unknown_metric` | 代码 bug：用 describe 里的名字 |
| 指标暂不可算（缺设置、需要先同意存数据） | 400 `metric_unavailable`，message 写了原因 | 在这张卡片上显示原因，别的卡片照常 |
| 实时数据的来源没接入 / 使用者没连接账号 | 409 `integration_missing` / `integration_not_connected` | 提示「请先在 Kumi 的「连接与能力 → 系统集成」里连接」 |
| 条件或分组不对 | 400 `bad_query` / `bad_filter` / `bad_group_by` | 代码 bug |
| 动作这次不能执行（违反验证规则、前置条件不满足） | 400 `action_check`，message 写了原因 | 显示 message |
| 使用者在确认卡上拒绝 | `KumiError` code `rejected` | 什么都不用做，按钮恢复 |
| 调用太频繁 | 429 | 合并请求：一次 metric 带 groupBy，不要按对象循环调 |

- 每个区块（卡片、表格）**单独**处理错误：一个指标算不了，不要让整页白屏。
- 加载中用 `.skeleton`；没有数据（例如使用者还没有负责的营销活动）写清楚为什么是空的、下一步做什么（「你还没有负责的营销活动，可以在 Kumi 的本体里认领」）。

## 9. 限制

- 每个使用者对每个应用每分钟最多 120 次调用（界面与工具合计）：看板一次加载控制在十几次以内——用 `groupBy` 一次算出所有分组，不要按对象逐个调 `metric`。
- 实时类型每次查询最多取 1,000 条、20 秒（`metric` 只回汇总数，取数放宽到 20,000 条、60 秒，平台慢时按天并行取）；`query` 一页最多 200 行。
- 应用以使用者的身份运行：数据范围、实时查询用的平台账号都是使用者自己的，不同人看到的数可能不同（例如他没连接 Google Ads）。

## 10. 示例：我负责的营销活动 ROAS 周趋势

需求：营销人员打开看板，看自己负责的每个营销活动最近 8 周的 ROAS，按周一条线；顶部是合计 ROAS 和花费。

`kumi-app.json`：

```json
{
  "manifestVersion": 2,
  "name": "我的 ROAS 周趋势",
  "description": "我负责的营销活动每周 ROAS",
  "entry": "/",
  "permissions": ["user.read"],
  "ontology": { "use": ["core"] },
  "tools": [],
  "network": [],
  "backend": null
}
```

`src/main.ts`（要点）：

```ts
import "./kumi-theme.css";
import "./style.css";
import { kumi, KumiError } from "./kumi-sdk.js";

const PERIOD = { from: weeksAgo(8), to: today() };

async function init() {
  await kumi!.ready();
  // 不先调 describe()：名字在构建时定好了，直接取数；本体不能用时各区块会报 ontology_unavailable
  await Promise.all([loadTotals(), loadTrend()]);
}

/** 本体没发布 / 被删：这时才调 describe() 拿原因，整页显示空状态 */
async function unavailable(e: unknown): Promise<boolean> {
  if (!(e instanceof KumiError && e.code === "ontology_unavailable")) return false;
  const info = await kumi!.ontology.describe();
  showEmpty(info.reason ?? (e as Error).message);
  return true;
}

async function loadTotals() {
  try {
    const [roas, spend] = await Promise.all([
      kumi!.ontology.metric("platform_roas", { period: PERIOD, mine: true }),
      kumi!.ontology.metric("spend", { period: PERIOD, mine: true }),
    ]);
    renderKpi("#roas", roas.total.value, kumi!.ontology.sourceLabel(roas), roas.truncated);
    renderKpi("#spend", spend.total.value, kumi!.ontology.sourceLabel(spend), spend.truncated, spend.totals);
  } catch (e) {
    if (!(await unavailable(e))) renderBlockError("#totals", (e as Error).message);
  }
}

async function loadTrend() {
  try {
    // 一次调用算出「每个营销活动 × 每周」：不要按活动循环调
    const r = await kumi!.ontology.metric("platform_roas", { period: PERIOD, mine: true, groupBy: ["marketing_initiative", "date"], grain: "week" });
    if (!r.rows.length) return showEmpty("你还没有负责的营销活动（或这段时间没有投放）");
    const series = new Map<string, { title: string; points: { week: string; value: number | null }[] }>();
    for (const row of r.rows) {
      const ini = row.group.marketing_initiative as { id: string; title: string };
      const s = series.get(ini.id) ?? { title: ini.title, points: [] };
      s.points.push({ week: row.group.date as string, value: row.value });
      series.set(ini.id, s);
    }
    renderLines([...series.values()]);
    document.querySelector("#trend-source")!.textContent = kumi!.ontology.sourceLabel(r);   // 必须显示出处
  } catch (e) {
    if (await unavailable(e)) return;
    if (e instanceof KumiError && e.code === "integration_not_connected") renderBlockError("#trend", "请先在 Kumi 的「连接与能力 → 系统集成」里连接广告账号");
    else renderBlockError("#trend", (e as Error).message);
  }
}

init();
```

## 11. 示例：高潜活动一键暂停

需求：列出分群「高潜活动」里的广告活动和最近 7 天 ROAS，每行一个「暂停」按钮；暂停前弹确认卡，日预算类的评审规则照样生效。

`kumi-app.json`：

```json
"permissions": ["user.read"],
"ontology": { "use": ["core"], "actions": ["pause_campaign"], "segments": ["high_potential"] }
```

`src/main.ts`（要点）：

```ts
async function load() {
  const [list, roas] = await Promise.all([
    kumi!.ontology.query("campaign", { segment: "high_potential", select: ["name", "status", "platform"] }),
    kumi!.ontology.metric("platform_roas", { period: "last_7_days", segment: "high_potential", groupBy: ["campaign"] }),
  ]);
  const byId = new Map(roas.rows.map((r) => [(r.group.campaign as { id: string }).id, r.value]));
  renderRows(list.rows.map((c) => ({ ...c, roas: byId.get(c._oid) ?? null })));
  setCaption(`${list.segment?.title ?? ""} · 现在 ${list.segment?.count ?? list.rows.length} 个`, kumi!.ontology.sourceLabel(roas));
  if (list.truncated) showHint("数据不全（实时查询有上限）");
}

async function pause(row: { _oid: string; name: string }, button: HTMLButtonElement) {
  button.disabled = true;
  try {
    const r = await kumi!.ontology.action("pause_campaign", { object: row._oid });   // 先弹确认卡
    if ("submitted" in r) showToast(r.message);
    else if (!r.ok) showWarning(r.message);
    else showToast(`已暂停「${row.name}」`);
    await load();
  } catch (e) {
    if (!(e instanceof KumiError && e.code === "rejected")) showError((e as Error).message);
  } finally {
    button.disabled = false;
  }
}
```

要点：列表和 ROAS 都来自本体（分群、口径与 Agent 一致）；「暂停」每次都由使用者在 Kumi 的确认卡上允许；被拒绝不算错误；ROAS 旁边显示出处。
