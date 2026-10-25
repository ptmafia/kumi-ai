---
title: 连接 Shopify
description: 连接后，Kumi 能直接用订单、客户、商品和库存回答问题，主推款缺货时还会提醒你。
type: how-to
audience: human
assets: [connection]
capabilities: [D05]
roles: [owner]
verified: 2026-10-24
---

连接 Shopify 后，你可以直接问「上周卖了多少，客单价多少」「哪些商品快缺货了」，Kumi 实时读你的店铺数据来回答。

:::note[开始前]
- **谁能操作**：工作空间所有者（凭据是全团队共用的）。
- **你需要**：店铺的标识（后台网址里 `xxx.myshopify.com` 的 `xxx`，不是自定义域名），以及 Shopify 开发者后台（Dev Dashboard）里店铺所在组织的权限。
- **只读就够**：Kumi 只需要读取权限，不会改店铺里的任何东西。
:::

## 最快的方式：在对话里说一句

> 帮我接入 Shopify 的数据，店铺是 my-store.myshopify.com。

Kumi 在这个对话里建好只读连接，告诉你在 Shopify 那边要准备什么，再请你把 Client ID 和 Client Secret 填进连接页。

## 步骤

1. **在 Shopify 开发者后台新建应用**，在应用的版本里勾选只读权限，然后发布这个版本：
   - `read_orders`（订单，默认只能读最近 60 天；要更早的订单另外申请 `read_all_orders`）
   - `read_customers`（客户）
   - `read_products`，建议同时勾 `read_inventory`（商品、款式和库存，主推款缺货提醒要用）
2. **把应用安装到你的店铺**。
3. **复制凭据**：在应用的「设置」里复制 **Client ID** 和 **Client Secret**。
4. **在 Kumi 里填**：点对话里卡片上的 **去连接**，把两项填进去并保存。Kumi 会用它们自动换取访问令牌、到期前自动续期，你只填一次。
5. **试调用并回到对话**：显示「已连接」后，Kumi 回到对话把你的问题答完，并把订单、客户、商品与库存加进团队的本体。

## 连接后可以这样问

> 上周卖了多少，客单价多少？

> 现在有哪些商品快缺货了？

> 上周来了多少新客？

> 主推款缺货或库存低就提醒我。

## 常见问题

<details>
<summary>我只有店铺后台里旧的「自定义应用」令牌（shpat_ 开头）？</summary>

2026 年 1 月 1 日之前在店铺后台建好的自定义应用，「API 凭据」里有不过期的 Admin API 访问令牌，也可以用。在对话里告诉 Kumi 你用的是这种令牌，它会按令牌方式建连接，你把令牌填进连接页即可。
</details>

<details>
<summary>换取令牌时提示店铺不被允许（shop_not_permitted）？</summary>

开发者后台的应用和店铺必须属于同一个 Shopify 组织。请在店铺所在的组织里新建应用。
</details>

<details>
<summary>为什么只看到最近 60 天的订单？</summary>

Shopify 默认只开放最近 60 天的订单。需要更早的数据，请在应用里申请 `read_all_orders` 权限并重新发布、安装。
</details>

<details>
<summary>库存低的标准是多少？</summary>

默认阈值是 5 件，在本体设置的「低库存阈值」里改，也可以直接对 Kumi 说「低库存按 10 件算」。
</details>

## 相关文章

- [在对话里连接数据：缺什么连什么](/zh/data/connect-in-conversation/)
- [首页「今天」：每天该看什么、该做什么](/zh/today/today/)
- [用一句话创建自动规则](/zh/today/rules/)
