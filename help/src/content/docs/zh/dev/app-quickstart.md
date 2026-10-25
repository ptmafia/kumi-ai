---
title: 写一个读本体、带写工具的应用
description: 让 Kumi 做一个「ROAS 盯盘」应用：按团队口径列出 ROAS 最低的广告活动、暂停（每次确认），并给 Agent 一个把活动加进待观察清单的写工具；讲清 kumi-app.json 怎么写、发布与授权怎么走。
type: how-to
audience: both
assets: [app, ontology]
capabilities: [P08, X11]
philosophy: [say-it, same-kumi-everywhere, one-gate]
roles: [owner, editor]
verified: 2026-10-25@fff2ba85
---

做完这篇，团队会有一个叫「ROAS 盯盘」的应用：打开就看到最近 7 天 ROAS（平台口径）最低的广告活动，每个数字旁边写着「ROAS（平台口径） · 实时 · 含 Meta、Google Ads」这样的出处；每行有一个「暂停」按钮，点了会弹出和 Kumi 会话里同一张确认卡，允许后才真的去 Meta 暂停；应用还给 Agent 提供一个写工具 `add_to_watchlist`，Kumi 分析时可以把可疑的活动加进团队共享的「待观察」清单。应用由 Kumi 在会话里写代码、构建、发布，你负责把需求和 `kumi-app.json` 说清楚、确认发布。

为什么要把它做成应用：盯盘是每天都要做的事，每天在会话里重新问一遍既慢又容易每个人问法不同；应用是团队天天打开的固定界面，读本体时和 Kumi 用的是同一组函数，数字和出处与 Kumi 卡片逐字一样，写操作走同一道确认闸。它是资产闭环里「工具层」的那一块：用一句话建出来（「[说一句话，Kumi 做出来](/zh/philosophy/say-it/)」），读的是团队的本体，产生的「待观察」清单又成为 Kumi 下次分析时的上下文。

:::note[开始前]
- **谁能做**：编辑者以上。
- **工作空间要开通应用发布**：所有者在 **工作空间设置 → 应用发布** 里打开；平台还要开通执行服务（Kumi 在执行环境里写代码和构建）。不满足时，点 **新建应用** 会列出「新建应用之前还差这些：」，编辑者可以点 **通知所有者**。
- **本体**：公共本体已发布，里面有指标 `platform_roas`、对象类型 `campaign` 和动作 `pause_campaign`。名字以你们本体里的为准，可以先问 Kumi「公共本体里有哪些指标和动作」。
- **套餐**：应用数按套餐（免费版 2 个、入门版 5 个、专业版 20 个，企业版不限），到上限时新建返回 402 `plan_required`。执行本体动作改广告平台要套餐包含写回广告平台（入门版起）。
:::

## 最快的方式：对 Kumi 说一句

打开侧栏「工作空间」→ **全部应用**，点 **新建应用**；或者直接在首页说：

> 帮我新建一个应用「ROAS 盯盘」：列出最近 7 天 ROAS（平台口径）最低的 10 个广告活动，每行一个暂停按钮；数字旁边显示出处。

> 在 ROAS 盯盘里加一张团队共享的表「待观察」，再给 Agent 一个写工具 add_to_watchlist，参数是广告活动和原因。

> 把盯盘的列表改成只看我负责的活动，按营销活动分组。

Kumi 进入「正在新建应用」的搭建：先用只读工具查本体里有哪些指标和动作，把名字定下来写进代码；在执行环境里搭项目、构建，给你一个 **打开预览** 的分栏（预览里调本体用的是你自己的身份和权限）；最后出一张发布确认卡，标题是「新建应用「ROAS 盯盘」」，下面写着版本、地址标识、申请的权限和「发布后只有你能看到」。你点允许后才发布。

## Kumi 做什么，你做什么

| 环节 | Kumi 做 | 你做 |
|---|---|---|
| 定名字 | 查本体，确定指标、类型、动作的名字 | 本体里缺指标就先补本体，不要让应用自己算 |
| 写代码 | 用模板（带 `kumi-sdk.js`、`kumi-theme.css`、标准页头）写页面和 `tools.js` | 说清每个区块显示什么、按钮做什么 |
| 发布前检查 | 核对页面入口在构建产物里、代码用到的权限都申请了 | 看确认卡，允许发布 |
| 使用 | 每次调用以使用者本人的身份执行、写操作弹确认卡 | 使用者第一次打开时确认权限 |
| 给 Agent 用 | 把应用工具编译进 Agent 的工具里，写工具每次确认 | 在应用设置里勾选哪些 Agent 能用 |

## 一步一步做

### 1. 说清需求，并给出 kumi-app.json 的要点

Kumi 会写好整个 `kumi-app.json`，但把下面这几项说清楚，最后的应用就不会偏：

```json title="kumi-app.json"
{
  "manifestVersion": 2,
  "name": "ROAS 盯盘",
  "description": "最近 7 天 ROAS 最低的广告活动，暂停（每次确认），加进待观察清单",
  "entry": "/",
  "agents": {},
  "permissions": ["user.read", "data.shared"],
  "ontology": { "use": ["core"], "actions": ["pause_campaign"] },
  "tables": [
    {
      "name": "watchlist",
      "title": "待观察",
      "scope": "shared",
      "columns": [
        { "name": "campaign_oid", "title": "广告活动编号", "type": "text", "required": true },
        { "name": "campaign", "title": "广告活动", "type": "text" },
        { "name": "reason", "title": "原因", "type": "long_text" }
      ]
    }
  ],
  "tools": [
    {
      "name": "add_to_watchlist",
      "description": "把一个广告活动加进团队的「待观察」清单。分析出 ROAS 异常、需要人跟进的活动时使用。",
      "parameters": {
        "type": "object",
        "properties": {
          "campaign_oid": { "type": "string", "description": "广告活动的编号（_oid）" },
          "campaign": { "type": "string", "description": "广告活动名称" },
          "reason": { "type": "string", "description": "为什么要观察" }
        },
        "required": ["campaign_oid", "reason"]
      },
      "effect": "write"
    }
  ],
  "network": [],
  "backend": null
}
```

- `ontology.use` 里的每个本体标识换成权限 `ontology.read:<标识>`，`ontology.actions` 里的每个动作换成 `ontology.action:<动作>`，Kumi 自动加进 `permissions`，不用手写。
- 声明了 `tools` 时，同目录要有 `tools.js`（单文件 ESM），Kumi 会一起写好。

### 2. 页面怎么取数（Kumi 会这样写）

```ts title="src/main.ts（要点）"
import { kumi, KumiError } from "./kumi-sdk.js";
await kumi!.ready();

const r = await kumi!.ontology.metric("platform_roas", {
  period: "last_7_days", groupBy: ["campaign"],
});
// 按 value 升序取前 10 行显示；不要在前端自己加减乘除
caption.textContent = kumi!.ontology.sourceLabel(r);   // 出处必须显示

async function pause(oid: string) {
  try {
    const res = await kumi!.ontology.action("pause_campaign", { object: oid });   // 先弹确认卡
    if ("submitted" in res) showToast(res.message);     // 要先评审：已提交，这次没执行
    else if (!res.ok) showWarning(res.message);         // 结果不明：请到平台核对，不要重复点
  } catch (e) {
    if (e instanceof KumiError && e.code === "rejected") return;   // 使用者点了拒绝
    showError((e as Error).message);
  }
}
```

### 3. 写工具（Kumi 会这样写）

```js title="tools.js"
export default {
  async add_to_watchlist({ campaign_oid, campaign, reason }, { kumi }) {
    if (!kumi) throw new Error("没有连上 Kumi");
    const row = await kumi.tables.watchlist.insert({ campaign_oid, campaign, reason });
    return { content: [{ type: "text", text: `已加入待观察：${campaign ?? campaign_oid}` }], structuredContent: { id: row._id } };
  },
};
```

每个函数收到 `(args, { kumi })`，`kumi` 和页面里的 SDK 是同一套能力和权限，以调用这个工具的用户的身份执行；单次调用 30 秒超时。

### 4. 预览、发布

1. 在会话里点 **打开预览**，右侧分栏里就是应用。预览里取数、写表用的是你自己的身份，数据和发布后的应用分开。
2. Kumi 发布时出确认卡，核对名称、权限、「发布后只有你能看到」，点 **允许执行**。
3. 发布后应用自动为你安装并固定，在侧栏「工作空间」菜单的「固定的应用」里打开。

### 5. 第一次打开：确认权限

使用者第一次打开时会看到「这个应用会以你的身份：」，下面逐行列出：读取你的名字与所在工作空间、保存这个工作空间所有使用者共享的应用数据（待观察）、读取公共本体（指标、对象）、执行本体动作「暂停广告活动」（每次会先请你确认），以及「还提供 1 个工具给 Agent 用（add_to_watchlist）；装好后在「权限」里选择哪些 Agent 可以用。」。点 **确认并打开**。

### 6. 让 Kumi 能用这个工具，并分享给团队

1. 打开应用的 ⋯ 菜单 → **应用设置与权限**。
2. 在 **它能做什么** 下的 **哪些 Agent 可以用这些工具** 里勾上 Kumi。这只对你自己生效，别人要在自己的权限里也勾上；勾选后立即保存。
3. 在 **谁能用** 里选 **工作空间所有人**，保存时可以顺便通知成员。

## kumi-app.json 每一项是什么意思

| 字段 | 含义 | 规则 | 改了会怎样 |
|---|---|---|---|
| `manifestVersion` | 清单版本 | 只能是 2 | — |
| `name` / `description` | 发布时的名字与介绍 | `name` 1–60 字，`description` ≤ 300 字 | 应用设置里改过的介绍以设置为准 |
| `entry` | 首页路径 | 以 `/` 开头，不能有 `..` | — |
| `agents` | 应用要对话的 Agent 插槽，配合权限 `agents.chat:<插槽>` | 插槽名小写字母开头 | 使用者安装时为每个插槽选 Agent |
| `permissions` | 申请的权限 | `user.read`、`data.user`、`data.shared`、`assets.read`、`assets.write`、`agents.chat:<插槽>`、`integrations.call:<集成标识>`，最多 50 项 | 新版本多申请的权限，使用者确认前不生效 |
| `ontology` | 要读的本体（`use`）、要执行的动作（`actions`）、用到的分群（`segments`） | `use` 至少一个：`core` 或场景标识；场景动作写「场景标识.动作名」 | 有人改、删你用的分群时，确认卡会提醒有应用在用 |
| `tables` | 结构化数据表 | 每个应用 ≤ 20 张；`scope` 是 `user`（每人一张）或 `shared`（团队一张） | 重新发布时会让已有数据不合法的结构变更被拒 |
| `tools` | 给 Agent 和应用界面用的工具 | 最多 20 个；`effect` 是 `read` 或 `write`；写工具每次调用都要用户确认 | 工具有变化时暂停，等安装者重新确认 |
| `network` | 工具代码能访问的外部主机 | 精确主机名，最多 20 个 | 名单外的请求被拦下 |
| `backend` | 应用后端 | 暂不支持，填 `null` | — |

完整的字段与校验规则见 [应用清单参考](/zh/dev/ref/app-manifest/)，SDK 各模块见「[应用 SDK](/zh/dev/app-sdk/)」。

## 做完你会看到什么

- 「工作空间」菜单的「固定的应用」里有「ROAS 盯盘」，打开后每张表下面都有出处。
- 点「暂停」弹出确认卡；拒绝时什么都不发生；允许后出现「已暂停「…」」。
- 在 Kumi 会话里说「把 ROAS 最低的那个加进待观察」，会出一张确认卡；允许后「待观察」表里多一行，这张表也出现在资产库里。

## 常见情况与边界

- **发布被拒，说权限没申请**：代码里用到了 `data.user`、`data.shared`、`assets.read`、`assets.write` 却没写进 `permissions`，发布前检查会直接拒发。让 Kumi 补上再发。
- **数字和 Kumi 卡片不一样**：只要用 `kumi.ontology.metric` 且参数相同，数字和出处就逐字一致。不一样通常是前端自己做了加减或平均，改回让 Kumi 算。
- **取数报 `ontology_unavailable`**：声明的本体没发布、被删或改了标识；这时调 `kumi.ontology.describe()` 拿 `reason` 做空状态。
- **使用者点暂停报没有权限**：执行本体动作要编辑者以上，且对动作所在的本体有编辑权限。应用的权限永远不超过使用者本人。
- **应用里调不了自己的工具**：发布前的预览里调不了 `kumi.callTool`，工具要发布后才能运行。
- **想在别的网站嵌入**：应用设置里能复制嵌入代码，但嵌在别处时 SDK 握手不上，读写数据、调 Agent 都不可用，页面显示「没有连上 Kumi」。

## 出了问题

- 发布失败、打不开、权限提示：见「[应用与技能出了问题](/zh/troubleshoot/apps-skills/)」。
- 应用数、数据容量到上限：见「[套餐与限额](/zh/troubleshoot/plans-limits/)」。

## 相关文章

- [应用 SDK：用户、数据表、资产、本体、集成、Agent](/zh/dev/app-sdk/)
- [新建应用](/zh/apps/create-app/)
- [应用设置](/zh/apps/app-settings/)
- [配方：REST API 与扩展 Kumi](/zh/dev/recipes/build/)

相关理念：[说一句话，Kumi 做出来](/zh/philosophy/say-it/) · [有后果的事都过同一道闸](/zh/philosophy/one-gate/)
