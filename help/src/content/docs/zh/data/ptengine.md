---
title: 连接 Ptengine
description: 连接后，Kumi 能回答网站访问从哪来、哪个落地页留不住人、广告带来了多少访问和留资。
type: how-to
audience: human
assets: [connection]
capabilities: [D07]
roles: [owner]
verified: 2026-10-24
---

连接 Ptengine 后，你可以直接问「上周网站的访问从哪些来源来」「哪个落地页跳出最多」，Kumi 实时读你的站点数据来回答，并能和广告、订单放在一起看。

:::note[开始前]
- **谁能操作**：工作空间所有者。授权一次，整个工作空间共用这一份授权。
- **你需要**：能登录 Ptengine 的账号，并且要分析的站点已开通查询权限。
- **只读**：授权范围只有读取，Kumi 不会改你的站点、弹窗或实验。
:::

## 最快的方式：在对话里说一句

> 接上 Ptengine。

Ptengine 的官方地址和授权方式 Kumi 都知道，你不用填任何地址或密钥。

## 步骤

1. 说完上面那句话，页头会显示 **正在接入 MCP**，对话里出现一张授权卡。
2. 点授权卡上的 **去授权**，用 Ptengine 账号登录并同意。授权之后会自动续期，不用定期重新登录。
3. 回到 Kumi，选择要分析的 **Ptengine 站点**。要看留资或转化，再选 **留资 / 转化目标**。
4. 接好后就能问。Ptengine 的连接在 **工作空间 → 连接与能力 → MCP** 里。

## 连接后可以这样问

> 上周网站的访问从哪些来源来？

> 上周哪个落地页跳出最多？

> 最近 7 天每天有多少访问？

> 这个月 Meta 广告带来的访问和留资各是多少？

## 常见问题

<details>
<summary>授权成功了，但查不到数？</summary>

Ptengine 的查询权限按站点逐个开通。多半是这个站点还没开通，请联系 Ptengine 的客户经理。
</details>

<details>
<summary>能让 Kumi 改 Ptengine 里的弹窗或 A/B 测试吗？</summary>

现在还不能，只能读。Ptengine 以后开放写操作时，在连接页点 **连接测试** 刷新就会出现；这类操作同样会先出确认卡。
</details>

<details>
<summary>另一个工作空间也要用 Ptengine？</summary>

MCP 连接和它的授权不会复制到其他工作空间。在那个工作空间里再说一次「接上 Ptengine」并授权即可。
</details>

<details>
<summary>连接页写着「最近一次使用时连不上」？</summary>

授权过期或服务暂时连不上。点卡片上的 **重新授权** 或 **重新测试**；和 Ptengine 无关的问题不受影响。
</details>

## 相关文章

- [在对话里连接数据：缺什么连什么](/zh/data/connect-in-conversation/)
- [用一句话问数，并看懂答案里的口径与依据](/zh/ask/ask-data/)
- [什么是本体：让 Kumi 懂你的生意](/zh/ontology/what-is-ontology/)
