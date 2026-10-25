---
title: 本体定义的导出、修改与导入
description: 把一套本体的定义导出成 kumi.ontology/1 格式的 JSON，用脚本或编辑器批量改，再导回去成为草稿，检查后发布；界面和 API Key 都能做。
type: how-to
audience: both
assets: [ontology]
capabilities: [O15, X14]
philosophy: [shared-understanding, one-gate]
roles: [owner, editor]
verified: 2026-10-25@fff2ba85
---

本体定义是一份 JSON：团队的业务里有哪些对象类型、它们怎么关联、指标怎么算、能做哪些动作、有哪些验证规则和 AI 指令。导出、修改、再导入，适合需要批量改或纳入版本管理的时候。比如数据工程师要给「Kumi 演示」的公共本体加一个「千次曝光成本（CPM）」指标，并给 12 个指标统一补上英文同义词：在界面里一个个改要十几分钟，导出 JSON 用脚本改完再导入只要一次，导入后是草稿，看过前后差异再发布。

为什么导入只进草稿、不直接生效：本体是团队对业务的共同理解（「[本体：团队对业务的共同理解](/zh/philosophy/shared-understanding/)」），改一个口径会影响所有人的回答。所以导入只改草稿，发布前要过发布前检查、变更前后对比，公共本体还要有管理权限的人来发——改口径和改投放一样，过同一道闸（「[有后果的事都过同一道闸](/zh/philosophy/one-gate/)」）。日常改一两项，在会话里对 Kumi 说更快；这篇讲批量改和自动化的做法。

:::note[开始前]
- **谁能导出**：对这套本体有查看权限的人。
- **谁能导入**：对这套本体有编辑权限的人（编辑者以上；成员、查看者 403）。
- **谁能发布**：场景本体要编辑权限；公共本体要管理权限，只能由所有者登录后在界面里发布。
- **用 API Key**：导出、导入都接受 API Key（权限为「可编辑」、不限定 Agent 的 Key）；**用 Key 发布公共本体会被拒**（403「只有公共本体的管理者可以发布公共本体变更」），因为 Key 的权限最高是编辑。场景本体可以用 Key 发布。以上已对照代码实测（`server/ontology/routes.ts`、`server/ontology/publish.ts`）。
- **大小**：界面导入的文件最多 4 MB；定义本身最多 2 MB。
:::

## 最快的方式：对 Kumi 说一句

> 在公共本体里加一个「千次曝光成本」指标：花费 ÷ 曝光 × 1000，按平台、广告活动、日期都能看。

> 给公共本体所有指标补上英文和日文的同义词，改完先别发布，让我看差异。

> 把场景本体「双 11 复盘」的定义导出给我，我要存进版本库。

前两句 Kumi 会改草稿并出一张「本体变更」确认卡，列出新增、修改了什么（指标写成「千次曝光成本 = 花费 ÷ 曝光 × 1000」这样的业务话），你确认后保存到草稿；发布时它会提醒你点页头的 **发布**。第三句它会把导出的 JSON 存成文件给你。

## Kumi 做什么，你做什么

| 环节 | Kumi 做 | 你做 |
|---|---|---|
| 导出 | 给出当前草稿或某个已发布版本的定义，去掉构建过程中的元数据 | 选版本，保存文件 |
| 导入 | 校验形状、和当前草稿比出差异、乐观锁防覆盖、记审计 | 改 JSON；看差异后点 **导入为草稿** |
| 发布前 | 发布前检查（缺项、提醒）、变更前后对比、列出口径变化与受影响的场景和 Agent | 解决问题后点 **发布** |

## 在界面里做

1. 打开侧栏「工作空间」→ **本体**，进入要改的那一套（公共本体或某个场景本体）。
2. 点右上角的 **⋯**（本体操作）→ **导出定义**。下载的是当前草稿的定义。要某个已发布版本的定义，在 **⋯ → 版本历史** 里看。
3. 用编辑器或脚本修改 `definition` 部分（见下文的格式与例子）。
4. 回到同一页，点 **⋯ → 导入定义…**。对话框写着「导入到「<本体名>」的草稿。只改草稿，发布前不影响 Kumi 的回答。」
5. 点 **选择 JSON 文件**，或把定义粘贴到 **定义（JSON）** 里。导出的整份文件、或者只有 `definition` 那部分都可以。
6. 看「和当前草稿相比」的差异；完全一样时会写「和当前草稿完全一样，不用导入」。
7. 点 **导入为草稿**，提示「已导入为草稿」。
8. 点页头的 **发布**，按发布对话框的检查结果处理，再确认发布。

## 用 API 做（导出 → 改 → 导入 → 发布）

```bash
# 1. 导出当前草稿（加 ?v=3 导出已发布的 v3）
curl -s "https://kumi.example.com/api/ontology/core/export" -H "Authorization: Bearer $KUMI_API_KEY" > core.json

# 2. 取当前草稿的哈希（乐观锁用）
curl -s "https://kumi.example.com/api/ontology/core" -H "Authorization: Bearer $KUMI_API_KEY" | jq -r .data.draftHash

# 3. 导入：只传 definition 部分
jq '{definition: .definition, expectedDraftHash: "<上一步的值>"}' core-edited.json | \
  curl -s -X POST "https://kumi.example.com/api/ontology/core/import" \
    -H "Authorization: Bearer $KUMI_API_KEY" -H "Content-Type: application/json" -d @-
```

导出返回：

```json
{
  "format": "kumi.ontology/1",
  "name": "公共本体",
  "layer": "core",
  "slug": "core",
  "v": null,
  "definitionHash": "e3b35c41d0559b84",
  "definition": { "types": [ … ], "links": [ … ], "measures": [ … ], "metrics": [ … ], "actions": [ … ], "constraints": [ … ], "guidance": [ … ] }
}
```

`v` 为 `null` 表示导出的是草稿。导入返回这套本体的详情和 `changes`（相对原草稿的差异清单）。导入时**只传 `definition` 的内容**，不要把整个导出外壳当作 `definition` 传进去。发布用 `GET /api/ontology/:ref/publish-check` 先检查，再 `POST /api/ontology/:ref/publish { "expectedDraftHash": "…" }`（公共本体只能在界面里由所有者发布）。

## 定义里有什么

| 键 | 内容 | 例子 |
|---|---|---|
| `types` | 对象类型：属性、主键、标题属性、数据来源（实时 / 团队维护）、负责人规则、背景信息类型 | 广告活动、商品款式、营销活动、竞品动态 |
| `links` | 关系：哪两个类型、按什么对应 | 一个营销活动包含多个广告活动 |
| `measures` | 度量：在哪个类型上、怎么聚合哪个属性 | 花费 = 每日广告花费的「花费」之和 |
| `metrics` | 指标：类型（`simple` / `ratio` / `derived`）、用到的度量、可按的维度、时间粒度、时区、口径视角（`platform` / `ours`）、格式、同义词 | ROAS（平台口径）= 转化价值 ÷ 花费 |
| `actions` | 动作：作用的类型、参数、改哪些属性、绑定的标准写动作、评审规则 | 暂停广告活动、调整日预算 |
| `constraints` | 验证规则：条件、会拦下 / 只提醒、提示文字 | 结束日期不能早于开始日期 |
| `guidance` | AI 指令：写给 Kumi 和用到这个本体的 Agent 的提醒 | 「双 11 期间的 ROAS 要和去年同期比」 |
| `segments`、`groupingRules` | 分群、分组规则 | 高潜活动；名称以「JP_」开头的归到日本市场 |

每个字段的类型、必填与取值范围见 [本体定义格式参考](/zh/dev/ref/ontology-schema/)。

## 例子：加一个「千次曝光成本（CPM）」指标

在 `definition.metrics` 里加一项（度量 `spend`、`impressions` 由广告平台数据包提供，已经在定义里）：

```json
{
  "name": "cpm",
  "title": "千次曝光成本",
  "synonyms": ["CPM"],
  "description": "平均每 1000 次曝光花多少钱：花费 ÷ 曝光 × 1000。",
  "type": "ratio",
  "numerator": "spend",
  "denominator": "impressions",
  "multiplier": 1000,
  "dimensions": ["platform", "campaign", "date"],
  "grains": ["day", "week", "month"],
  "timezone": "Asia/Shanghai",
  "perspective": "platform",
  "format": "currency"
}
```

两个度量都是广告平台自报的，所以 `perspective` 写 `platform`（平台口径）；用店铺订单等自己的数据算的才写 `ours`（自有口径）。`multiplier` 让比率再乘 1000。发布后问「上周 Meta 的 CPM」，Kumi 按这个定义在服务端算，回答和卡片都带上口径与出处。

## 每个选项是什么意思

| 选项 | 含义 | 默认 | 改了会怎样 | 能不能撤回 |
|---|---|---|---|---|
| 导出的版本（`?v=`） | 不带是当前草稿，带数字是那个已发布版本 | 草稿 | — | — |
| `expectedDraftHash` | 你导出时草稿的哈希，防止覆盖别人的修改 | 界面自动带；接口不传就不检查 | 草稿在你之后被改过时返回 409 | — |
| 导入 | 整份定义替换草稿（构建过程中的元数据沿用原草稿） | — | 只改草稿，不影响回答 | 能：再导入之前导出的文件，或在版本历史里回到某个版本 |
| 发布 | 草稿成为新版本，Kumi 和 Agent 立即用新定义回答 | — | 口径变化会列在发布对话框里 | 能：回到旧版本（复制成草稿并发布为新版本） |

## 常见情况与边界

- **409「草稿已被别人改过，请刷新后再改」**（`code: "conflict"`）：在你导出之后有人改了草稿。重新导出、合并改动再导入；界面里会提示「草稿刚被别人改过，已刷新。看一下差异再导入。」
- **400「定义的格式不对」**（`code: "invalid_definition"`）：`details.issues` 列出哪里不对。导入只检查形状，暂时不合理的定义也能存进草稿，问题留到发布前检查。
- **400「定义太大了：最多 2 MB」**：拆成场景本体，或去掉不用的类型。
- **成员或查看者导入**：403「你对这个资产只有查看权限」。
- **改了时区、币种**：场景本体用公共本体的时区和币种，要改就改公共本体的设置。能查看个人信息的人只有所有者能改，Key 不行。
- **只想改一两项**：在会话里说，或在本体页直接改，不必走导入。

## 出了问题

- 发布不了、口径变了回答却没变：见「[答案和数字出了问题](/zh/troubleshoot/answers/)」。
- 403、看不到本体：见「[权限与访问](/zh/troubleshoot/access/)」。

## 相关文章

- [本体是什么](/zh/ontology/what-is-ontology/)
- [定义指标与口径](/zh/ontology/define-metric/)
- [发布与评审](/zh/ontology/publish-review/)
- [配方：REST API 与扩展 Kumi](/zh/dev/recipes/build/)

相关理念：[本体：团队对业务的共同理解](/zh/philosophy/shared-understanding/) · [有后果的事都过同一道闸](/zh/philosophy/one-gate/)
