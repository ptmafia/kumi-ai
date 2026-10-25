---
title: 连接 Google Ads
description: 连接后，Kumi 按团队口径回答 Google Ads 的花费、转化与 ROAS；默认只读，开启写权限后可以在你确认后暂停活动或调预算。
type: how-to
audience: human
assets: [connection, ontology]
capabilities: [D04]
philosophy: [answer-first, one-gate]
roles: [owner, editor]
verified: 2026-10-25@84f2feba
---

连接 Google Ads，就是让 Kumi 用你团队授权的 Google 账号，实时读取 Google Ads 客户账号里每个广告系列每天的花费、展示、点击、转化和转化价值。连好之后，「Kumi 演示」的投放负责人问「双十一那周 Google 和 Meta 哪边的 ROAS 高」，Kumi 两边各取 7 天的数，都按「ROAS（平台口径）」算，放在一张表里比给他看。

和 Meta 不同，Google Ads 需要三样凭据：一个 OAuth 应用（Client ID 与 Client Secret）、一次账号授权，以及 Google Ads 的 developer token。这些都要在 Google 那边由人来拿，Kumi 拿不了；但其余的——照官方文档起草连接、写好要勾的权限和回调地址、试调用、发布、生成本体——都由 Kumi 在对话里完成，这就是[先答后建](/zh/philosophy/answer-first/)。做完你得到一个团队共用的只读连接，Google Ads 的数据并进同一套本体，和 Meta、Shopify 用同一个 ROAS 口径。默认只读，要暂停或调预算得另外开启写权限，每次执行都要你在确认卡上允许，见[同一道确认闸](/zh/philosophy/one-gate/)。

:::note[开始前]
- **谁能操作**：编辑者能让 Kumi 建好连接；Client Secret、developer token 和团队共用的授权要由工作空间所有者填写或完成（卡片和连接页上有 **通知所有者**）。
- **你需要**：一个 Google Cloud 项目的管理权限（建 OAuth 客户端）、一个能看到目标广告账户的 Google 账号，以及 Google Ads 经理账号「API 中心」里的 developer token。
- **套餐**：只读问数所有套餐都能用；写回广告平台需要入门版及以上。
:::

## 最快的方式：对 Kumi 说一句

> 帮我接入 Google Ads。

> 昨天 Google Ads 花了多少？（还没接时，回答下面会出现 **连接 Google Ads**）

> 接上 Google Ads，我们用经理账号 123-456-7890 管着几个客户账号。

Kumi 进入接入模式（页头 **正在接入 Google Ads**），按 Google Ads 的标准读动作起草集成，出一张确认卡：「新建集成「Google Ads」：2 个动作」，写明连接到 googleads.googleapis.com、认证方式 OAuth、需要一个额外请求头 developer-token，最后一行「按标准建的只读集成：填好凭据、试调用通过后会自动发布，Kumi 马上就能用」。你点 **允许执行**，再按卡片上的 **去连接** 往下做。

## Kumi 做什么，你做什么

| Kumi 做 | 你做 |
|---|---|
| 按官方文档起草集成：地址、OAuth 设置、权限 `adwords`、developer-token 请求头、2 个读动作 | 在确认卡上点 **允许执行** |
| 在连接页列出回调地址和要勾的权限 | 在 Google Cloud 建 OAuth 客户端，粘贴回调地址 |
| — | 所有者填 Client ID、Client Secret 和 developer token |
| 打开 Google 的授权页 | 所有者用能看到广告账户的 Google 账号登录并同意 |
| 试调用一次，通过就自动发布 | — |
| 列出这个账号能访问的客户账号，生成本体，回到对话答题 | 有多个时选一个 |

## 一步一步接上

1. **在 Google Cloud 启用接口**。在 Google Cloud Console 选或建一个项目，在 **API 和服务 → 库** 里启用 Google Ads API。没启用时调用会被拒绝，错误里写着接口未启用。
2. **配置 OAuth 同意屏幕**。选内部或外部；外部应用在「测试」状态时，把要授权的 Google 账号加进测试用户。
3. **建 OAuth 客户端**。**凭据 → 创建凭据 → OAuth 客户端 ID**，类型选「Web 应用」。在 Kumi 的连接页 **OAuth 设置步骤** 第 1 步「在平台创建 OAuth 应用」里复制 **回调地址**，原样粘贴到「已获授权的重定向 URI」。
4. **填 Client ID 与 Client Secret**。在连接页第 2 步填 Google 给的两项，点 **保存**。换 Client ID 时，已有的授权会清空，要重新授权。
5. **填 developer token**。在 **额外请求头** 里找到必填的 `developer-token`，填入 Google Ads 经理账号 **API 中心** 里的 developer token，点 **保存请求头**。必填的请求头没填齐时，这个集成算「未连接」。
6. **授权**。所有者点第 3 步的 **授权**，在新窗口用能看到目标广告账户的 Google 账号登录并同意。完成后连接页提示「授权完成」，没通过时提示「还没发布：」加原因。
7. **选客户账号**。授权的账号能访问多个客户账号时，首页或对话里列出候选，点一下选好；也可以直接填 10 位编号（不带「-」）。
8. **回到对话**。点连接页顶部的 **回到对话**，Kumi 把原来的问题答完。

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
| **Google Ads 客户账号** | 本体设置 | 10 位数字、不带「-」的客户账号编号 | 之后 Google Ads 的数都从新账号取 |
| 凭据方式：「整个工作空间共用一份凭据」 | 连接页 **认证与连接** | 所有者授权一次，所有人共用这个账号（团队共用一个广告账号时用，默认） | — |
| 凭据方式：「每个人连接自己的账号，只给自己用」 | 同上 | 每个人用自己的 Google 账号授权一次；developer token 仍由所有者填一份 | 每个人看到的是自己账号能访问的数据 |
| `login-customer-id` 请求头 | 集成定义 | 经理账号代管客户账号时，经理账号的 10 位编号 | 不经经理账号调用时没有这一项 |

凭据方式和请求头写在集成定义里，要改请在连接页底部点 **让 Kumi 完善**，用一句话告诉 Kumi。

## 做完你会看到什么

- 集成卡片 **已连接**；**工作空间 → 连接与能力 → 系统集成** 里多了「Google Ads」，状态 **已发布**。
- 问「上周 Google Ads 每个活动的 ROAS」，答案下面写明用的是 ROAS（平台口径）。

## 让 Kumi 暂停活动、调整预算

Google Ads 的授权权限 `adwords` 读写是同一个，不用重新授权；只需要给集成补上两个写动作（改广告系列状态、改广告系列预算）。在对话里说「暂停「品牌词 · 银灰跑鞋」」，回答下面出现 **开启写权限**，点了在确认卡上允许即可。之后每次暂停、恢复、调预算都先出确认卡。见 [开启写权限](/zh/data/write-permissions/)。

## 常见情况与边界

- **最近 30 天的转化数和转化价值还会变**：Google Ads 按点击日记转化，之后几周还会回补。
- **金额单位是百万分之一**：平台返回的花费要除以 1,000,000，Kumi 已经替你换算好。
- **长日期范围按 7 天一段取**：Google Ads 每页最多 10,000 行，不能改页大小；单次仍然过大时会自动拆小重试。
- **外部 OAuth 应用还在「测试」状态时，授权 7 天后失效**，要重新授权。长期使用请把应用发布为正式版。
- **预算可能被多个系列共用**：改共享预算会同时改到用它的其他系列，确认卡上会写出来。
- **一次只改一条、失败不重试**：要么成功、要么整条失败，Kumi 不会自动再发一次。

## 常见问题

<details>
<summary>授权成功了，但试调用失败，提示没有权限？</summary>

授权的 Google 账号看不到这个客户账号，或者用经理账号代管时没有设 `login-customer-id`。换一个有权限的账号重新授权，或在对话里告诉 Kumi 经理账号编号，让它补上请求头。
</details>

<details>
<summary>一直显示「未连接」？</summary>

多半是 `developer-token` 还没填。连接页的 **额外请求头** 里会写「还差必填的请求头：developer-token。填好之后才算连接完成。」
</details>

<details>
<summary>我是编辑者，填不了 Client Secret？</summary>

工作空间共用的凭据只能由所有者填写。点 **通知所有者**，请对方完成第 2 步和授权。
</details>

更多症状见 [连不上、授权过期、看不到数据](/zh/troubleshoot/connections/)。

## 相关文章

- [在对话里连接数据：缺什么连什么](/zh/data/connect-in-conversation/)
- [连接 Meta 广告](/zh/data/meta/)
- [开启写权限：让 Kumi 暂停广告、调预算](/zh/data/write-permissions/)
- [定义一个指标口径](/zh/ontology/define-metric/)
