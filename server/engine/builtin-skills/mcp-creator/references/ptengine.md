# Ptengine（网站分析）的 MCP 服务

官方文档：https://helps.ptengine.com/en/ai/mcp ，产品页 https://www.ptengine.com/mcp/ 。

## 地址与授权

- 地址：`https://mcp.ptengine.com/open-api/v1/mcp`（streamable HTTP）。官方地址，可以直接用。
- 授权方式：`oauth`。标准 OAuth 2.0 + PKCE，支持动态注册客户端（不用另外申请应用的 Client ID / Secret）；授权范围只有 `query:read`（只读）。
- `save_mcp` 时名字写「Ptengine」，说明写「网站访问、来源、落地页、留资（Ptengine）」。
- 返回 `needsAuthorization` 时请用户点授权卡上的「去授权」，用 Ptengine 账号登录并同意；授权一次后令牌自动续期，这个工作空间的人共用这一份授权。

## 工具（全部只读，推荐都打开）

| 工具 | 做什么 |
|---|---|
| `List-Profiles` | 列出账号能看的站点（profile） |
| `List-Catalog` | 站点的目录：页面、事件、目标（goals）、实验、分群…… |
| `List-Query-Types` / `Get-Query-Schema` | 查有哪些查询、每种查询要什么参数 |
| `Run-Query` | 执行查询：网站表现（traffic_insight）、页面、热图分块 / 元素、事件、漏斗、路径、A/B 测试结果、用户旅程等 |
| `Get-Current-Account` | 当前授权的是哪个账号 |

`List-Events`、`List-Event-Properties` 已被 `List-Catalog` 取代，可以不开。

## 本体（数据包）怎么用它

- 本体的 Ptengine 数据包用 `Run-Query`、`List-Profiles`、`List-Catalog` 三个工具（按工具名认，不要改服务的工具名）。
- 接好后本体设置要选「Ptengine 站点」（从站点列表里选）；留资 / 转化再选「留资 / 转化目标」。
- 本体实时取数用这个连接的授权，和 Agent 有没有勾选这些工具无关。

## 注意

- 查询权限按站点逐个开通：授权成功但查不到数，多半是这个站点还没开通，请用户联系 Ptengine 客户经理。
- 现在只能读：站内弹窗、A/B 测试、个性化还不能通过 MCP 修改。Ptengine 以后开放写类工具，在连接页「连接测试」刷新工具清单就会出现；写类工具默认每次确认，本体里绑成动作也走确认卡。
- 「复制集成到其他工作空间」只适用于系统集成，不适用于 MCP 连接；OAuth 令牌也从不复制。另一个工作空间要用 Ptengine，就在那里接一次（同一个地址、授权一次）。
