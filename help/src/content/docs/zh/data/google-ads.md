---
title: 连接 Google Ads
description: 连接后，Kumi 按团队口径回答 Google Ads 的花费、转化与 ROAS；默认只读，开启写权限后可以在你确认后暂停活动或调预算。
type: how-to
audience: human
assets: [connection, ontology]
capabilities: [D04]
philosophy: [answer-first, one-gate]
roles: [owner, editor]
verified: 2026-10-25@c-connect
---

连接 Google Ads，就是让 Kumi 用你团队授权的 Google 账号，实时读取 Google Ads 客户账号里每个广告系列每天的花费、展示、点击、转化和转化价值。连好之后，「Kumi 演示」的投放负责人问「双十一那周 Google 和 Meta 哪边的 ROAS 高」，Kumi 两边各取 7 天的数，都按「ROAS（平台口径）」算，放在一张表里并排比较。

Google Ads 是 Kumi 内置模板的平台之一：你说一句「接上 Google Ads」，Kumi 当场用代码里写好、测试过的只读模板建好连接，不出确认卡，也不用等它现写。Google 那边有三样东西只能由人来拿：一个 OAuth 客户端（Client ID 与 Client Secret）、一次账号授权、一个 developer token。其余的——建连接、列出要在 Google 上做的事和要复制的回调地址、试调用、发布、生成本体、接好后给出第一个数——都由 Kumi 完成，这就是[先答后建](/zh/philosophy/answer-first/)。做完你得到一个团队共用的只读连接，Google Ads 的数据并进同一套本体，和 Meta 用同一个 ROAS（平台口径）。要暂停或调预算得另外开启写权限，每次执行都要你在确认卡上允许，见[同一道确认闸](/zh/philosophy/one-gate/)。

:::note[开始前]
- **谁能操作**：编辑者能让 Kumi 建好连接；Client Secret、developer token 和团队共用的授权要由工作空间所有者填写或完成（卡片和连接页上有 **通知所有者**）。
- **你需要**：一个 Google Cloud 项目的管理权限（建 OAuth 客户端），一个能看到目标广告账户的 Google 账号，以及一个 Google Ads 经理账号（MCC，用来拿 developer token）。这些都用你们自己的。
- **要多久**：大约 15 分钟。developer token 第一次申请基本权限要等几个工作日，期间可以先上传花费表。
- **套餐**：只读问数所有套餐都能用；写回广告平台需要入门版及以上。
:::

## 最快的方式：对 Kumi 说一句

> 接上 Google Ads。

> 昨天 Google Ads 花了多少？（还没接时，回答下面会出现 **连接 Google Ads**，点它效果一样）

对话里马上出现集成卡片「Google Ads」，写着 **系统集成 · 草稿 · 未连接**，按钮是 **去连接**。卡片下面是 Kumi 的一段话：「「Google Ads」建好了，只差你来做一步：在上面的卡片上点「去连接」，按里面的步骤在 Google Cloud 建一个 OAuth 客户端、授权，再填 Google Ads 的 developer token（只读就够；这些只在集成页面里填，我看不到）。接好后就能直接问 Google Ads 的数了。」你问的是一个数时，最后一句换成「接好后我会直接把「昨天 Google Ads 花了多少？」答完。」再下面一句是「手上有导出的表格的话，也可以先在输入框上传，我按表算。」

## 用 Kumi 的应用授权：只点「允许」

你们的 Kumi 开了 Kumi 自己的 Google 应用时（部署时配置，见下），上面那些 Google Cloud、OAuth 客户端的步骤都不用做：

1. 说「接上 Google Ads」，卡片上的主按钮就是 **授权 Google Ads**（工作空间所有者看到；编辑者看到 **去连接**，里面写着「由工作空间所有者授权」并能 **通知所有者**）。回答下面的 **连接 Google Ads**、上手里的 Google Ads 方块也一样，点了直接到 Google 的页面。
2. 在新窗口里选能看到广告账户的 Google 账号，点 **允许**。Kumi 只读。
3. 窗口显示「已连接 Google Ads」后自己关上。回到对话：连接已经发布，只有一个客户账号时直接用，多个时在卡片上选一个，接着出第一个数。

授权成功但这个账号用不了时（例如它没有关联任何 Google Ads 账号），授权窗口不说「已连接」，而是写「授权成功了，但 Google Ads 还用不了」和具体修法，点 **重新连接** 换个账号就好。经理账号代管时照旧在 **额外请求头** 的 `login-customer-id` 填经理账号编号；不用填 developer token（Google 从 2026 年 9 月起不再用它）。

企业要用自己的 Google Cloud 项目时，所有者在连接页展开 **改用自己的 OAuth 应用**，按下面「一步一步接上」填 Client ID 与 Client Secret；之后想换回来，点顶上的 **改回用 Kumi 的应用**。断开连接只删 Kumi 这边的授权，要彻底撤销请到 Google 账号「安全 → 第三方应用」里移除 Kumi。

## Kumi 做什么，你做什么

| Kumi 做 | 你做 |
|---|---|
| 按内置模板建好「Google Ads」集成：Google Ads API v25、Google 授权（权限 `adwords`、离线访问）、请求头 `developer-token` 与 `login-customer-id`、2 个读动作 | — |
| 在连接页列出在 Google 上要做的事、回调地址和要勾的权限 | 在 Google Cloud 启用接口、建 OAuth 客户端 |
| — | 所有者填 Client ID 与 Client Secret、授权，再填 developer token |
| 都齐了就试调用一次，通过就自动发布 | — |
| 列出这个账号能访问的客户账号；给出第一个数，回到对话答题 | 有多个客户账号时选一个 |

## 一步一步接上

1. **打开连接页**。点卡片上的 **去连接**，集成详情直接盖在对话上打开，不用离开这个对话。还没连上时，**认证与连接** 排在最上面（名称和说明之上），第一块 **在 Google 上要做的事** 已经展开：开头一行写着「需要：一个 Google Cloud 项目，和一个 Google Ads 经理账号（MCC，用来拿 developer token）。大约 15 分钟；……」，下面是 Google 那边的每一步，附 **启用 Google Ads API** 和 **developer token 说明** 两个入口。这时顶部不显示 **发布**：接好会自动发布。
2. **启用接口**。在 Google Cloud Console 新建（或选）一个项目，在 **API 和服务 → 库** 里启用 Google Ads API。
3. **配置 OAuth 同意屏幕**。公司用 Google Workspace 时选「内部」；否则选「外部」，并把发布状态改成「正式版」——停在「测试」时授权 7 天后就会失效。只读权限不用等 Google 审核，授权时提示「应用未经验证」点「继续」即可。
4. **建 OAuth 客户端**。**凭据 → 创建凭据 → OAuth 客户端 ID**，类型选「Web 应用」。在 **OAuth 设置步骤** 第 1 步 **在平台创建 OAuth 应用** 里复制 **回调地址**，原样粘贴到「已获授权的重定向 URI」；要勾的权限也列在那里，可以整段复制。
5. **填 Client ID 与 Client Secret**。在第 2 步 **填写 Client ID 与 Client Secret** 把两项都填上（Client Secret 必填），点 **保存**。换 Client ID 时，已有的授权会清空，要重新授权。
6. **授权**。所有者点第 3 步的 **授权**，在新窗口用能看到广告账户的 Google 账号登录并同意，连接页提示「授权完成」。
7. **填 developer token**。在 Google Ads 经理账号的 **工具 → API 中心** 复制 developer token，填到 **额外请求头** 里必填的 `developer-token`。经理账号代管广告账户时，再在 `login-customer-id` 填经理账号的 10 位编号；直接用广告账户授权时留空。点 **保存请求头**。只有测试权限的 token 只能读测试账号，要申请基本权限。
8. **等自动发布**。授权和必填请求头都齐了，Kumi 试调用一次，通过就自动发布。在对话里打开的连接页这时自动关上，只留一条提示「「Google Ads」接好了」；没通过时提示「还没发布：」加上具体修法，见下面的「出错时怎么改」。
9. **选客户账号**。在对话里的卡片上：授权的账号能访问多个客户账号时，卡片上问「Google Ads 接好了：用哪个 Google Ads 客户账号？」，点一个；只有一个时直接用。列不出候选时，卡片写着「列不出可选的 Google Ads 客户账号，请直接填编号」：10 位数字，`123-456-7890` 这样带「-」也认，点 **验证并使用**，Kumi 先试读一次，通过了才用。编号本身不对（找不到、选了经理账号）时，输入框下面写原因；卡在平台那边（developer token 只有测试权限、缺权限、接口没启用、限流）时，输入框不标错，卡片上写「编号先不用改，卡在平台那边：……」并给一个 **打开集成**。公共本体的口径早就确认过时，卡片上不出现这一步，请在本体设置的 **Google Ads 客户账号** 里填。
10. **看第一个数**。卡片上先给出刚接的 Google Ads 的花费，例如「花费 · 昨天（10/24） · Google Ads」¥2,990，比前一天 +12%；接着 Kumi 把你原来的问题答完。

<!-- shot: integration-credentials-modes | 集成详情「认证与连接」：OAuth 设置三步与「额外请求头」里的 developer-token -->

## 连好后默认能取到什么

| 动作 | 读什么 |
|---|---|
| 可访问的客户账号 | 授权的 Google 账号能直接访问的客户账号编号 |
| 查询（GAQL） | 账户信息（名称、币种、时区）、广告系列（名称、状态、类型），以及广告系列 × 天的花费、展示、点击、转化、转化价值 |

本体里出现 **广告账户**、**广告活动**、**每日广告花费** 三个对象类型，指标和 Meta 共用一套：花费、曝光、点击、转化数（平台口径）、转化价值（平台口径）、ROAS（平台口径）、单次点击成本、点击率、单次转化成本（平台口径）。问「各平台的花费」时，Meta 和 Google Ads 合在一起算，也能按平台拆开。

## 每个选项是什么意思

| 选项 | 在哪里 | 含义 | 改了会怎样 |
|---|---|---|---|
| **Google Ads 客户账号** | 对话卡片、本体设置 | 10 位数字的客户账号编号 | 之后 Google Ads 的数都从新账号取 |
| `developer-token` | 连接页 **额外请求头**（必填） | Google Ads 经理账号「API 中心」里的 developer token | 没填时集成算「未连接」 |
| `login-customer-id` | 连接页 **额外请求头**（可选） | 经理账号代管客户账号时，经理账号的 10 位编号 | 留空时按授权账号自己的权限访问客户账号 |
| 凭据方式：「整个工作空间共用一份凭据」 | 连接页 **认证与连接** | 所有者授权一次，所有人共用这个账号（默认） | — |
| 凭据方式：「每个人连接自己的账号，只给自己用」 | 同上 | 每个人用自己的 Google 账号授权一次；developer token 仍由所有者填一份 | 每个人看到的是自己账号能访问的数据 |

凭据方式写在集成定义里，要改请在连接页底部点 **让 Kumi 完善**，用一句话告诉 Kumi。

## 做完你会看到什么

- 集成卡片 **已连接**；**工作空间 → 连接与能力 → 系统集成** 里多了「Google Ads」，状态 **已发布**。连接页上的 **在 Google 上要做的事** 收起成一行，写着「已按这些步骤接好」，还能点开再看。
- 问「上周 Google Ads 每个活动的 ROAS」，答案下面写明用的是 ROAS（平台口径）。

## 让 Kumi 暂停活动、调整预算

Google Ads 的授权权限 `adwords` 读写是同一个，不用重新授权；只需要给集成补上两个写动作（改广告系列状态、改广告系列预算）。在对话里说「暂停「品牌词 · 银灰跑鞋」」，回答下面出现 **开启写权限**，点了在确认卡上允许即可。之后每次暂停、恢复、调预算都先出确认卡。见 [开启写权限](/zh/data/write-permissions/)。

## 常见情况与边界

- **最近 30 天的转化数和转化价值还会变**：Google Ads 按点击日记转化，之后几周还会回补。
- **金额单位是百万分之一**：平台返回的花费要除以 1,000,000，Kumi 已经替你换算好。
- **长日期范围按 7 天一段取**：Google Ads 每页最多 10,000 行，不能改页大小；单次仍然过大时会自动拆小重试。
- **同意屏幕停在「测试」时，授权 7 天后失效**，要重新授权。把发布状态改成「正式版」就不会。
- **预算可能被多个系列共用**：改共享预算会同时改到用它的其他系列，确认卡上会写出来。
- **一次只改一条、失败不重试**：要么成功、要么整条失败，Kumi 不会自动再发一次。

## 出错时怎么改

试调用、填编号验证和平时问数出错时，Kumi 写清是什么问题、去哪改，而不是只给一个状态码：

| 你会看到 | 你该做什么 |
|---|---|
| 「Google Ads 的 developer token 只有测试权限，只能读测试账号……」 | 在经理账号的 **工具 → API 中心** 申请基本权限（Basic access）；批下来后不用改任何设置 |
| 「Google Ads 不认这个 developer token……」 | 在 API 中心重新复制一份，填到 **额外请求头** 的 `developer-token` |
| 「授权的 Google 账号不能直接访问这个客户账号……」 | 经理账号代管时，在 `login-customer-id` 填经理账号的 10 位编号；或者用能直接访问它的账号重新授权 |
| 「选的是经理账号（MCC），经理账号本身没有投放数据……」 | 换成它下面的客户账号编号，并在 `login-customer-id` 填这个经理账号的编号 |
| 「Google Cloud 项目里还没启用 Google Ads API……」 | 在 Cloud Console **API 和服务 → 库** 里启用，几分钟后再试 |
| 「授权的 Google 账号没有关联任何 Google Ads 账号……」 | 换一个能登录 Google Ads 的账号重新授权 |
| 「这个 Google Ads 客户账号没有启用……」或「找不到这个 Google Ads 客户账号：核对 10 位客户编号（Google Ads 右上角账户名下面那串）」 | 换一个在用的客户账号，或核对编号 |
| 「授权时没有勾上需要的权限……」 | 在集成页面重新授权，授权页上全部勾选 |

## 常见问题

<details>
<summary>一直显示「未连接」？</summary>

多半是 `developer-token` 还没填。**额外请求头** 里会写「还差必填的请求头：developer-token。填好之后才算连接完成。」
</details>

<details>
<summary>我是编辑者，填不了 Client Secret 和 developer token？</summary>

工作空间共用的凭据只能由所有者填写。点 **通知所有者**，请对方填 Client ID 与 Client Secret、完成授权，再填 developer token。
</details>

更多症状见 [连不上、授权过期、看不到数据](/zh/troubleshoot/connections/)。

## 相关文章

- [在对话里连接数据：缺什么连什么](/zh/data/connect-in-conversation/)
- [连接 Meta 广告](/zh/data/meta/)
- [开启写权限：让 Kumi 暂停广告、调预算](/zh/data/write-permissions/)
- [定义一个指标口径](/zh/ontology/define-metric/)
