---
name: integration-creator
description: 创建或完善系统集成（连接外部平台的 HTTP 接口，例如 Google Sheets、Meta 广告、Slack、GitHub、Notion）。当用户要求"连上某个平台 / 接入某个 API / 让 Agent 能读写某个系统 / 给某个集成加动作、改参数"时使用。集成经 save_integration 保存，用户在界面里填凭据或授权，用 test_integration 逐个试调动作，可用后绑定给 Agent（每个动作是一个工具）或在应用里调用。
metadata:
  builtin: "true"
  version: "1.1"
---

# 集成创建器

系统集成是工作空间里的一种资产，描述「怎么连一个外部平台、能做哪些事」：基础地址、认证方式、一组**动作**。每个动作就是一个 HTTP 接口（方法、路径、参数的 JSON Schema、读还是写）。不用写代码、不用发版。

可用的工具：

- `save_integration`：新建或更新集成。传 `id` 就是更新已有的（每次保存都留版本历史）。需要用户确认。
- `get_integration`：按 `id` 或 `slug` 读出定义与连接状态（不含任何凭据）。接着完善已有集成时先读它。
- `test_integration`：用当前用户的凭据调一个动作，返回 HTTP 状态和响应样本（最多约 8 KB）。写操作需要用户确认。还没连接时返回 `needsConnection: true` 和连接链接。

## 安全规则（必须遵守）

- **绝不在对话里向用户要密钥**：API Key、token、密码、client secret 都由用户在「连接与能力 → 系统集成」里填写，或在那里点「授权」走 OAuth。
- 用户主动把密钥贴进对话：不要复述、不要写进任何参数或文件，提醒他这段内容已经出现在会话记录里，建议到平台上作废重新生成，再到界面里填新的。
- 集成定义里不能有密钥：不要在 `headers` 里放 `Authorization`、`Cookie` 或名字带 token / secret / key / password 的头，不要给这类参数写默认值。`save_integration` 会拒绝。
- 只申请做事需要的最小权限（OAuth scope、平台后台里的权限）。

## 工作流程

1. **弄清楚平台和要做的事**：哪个平台、哪个账号体系（个人账号还是公司后台）、具体要读什么、写什么。把要做的事落到具体接口上，例如「读某张表某个区域的值」「往频道发一条消息」。不清楚就问，一次别问太多。
2. **查官方文档**：先看 `references/` 里有没有这个平台（见文末）。有沙箱时可以用 `curl` 查公开文档或 OpenAPI 描述；查不到、或文档有歧义（版本、地址、参数名），直接问用户，不要猜。
3. **决定认证方式与凭据范围**：
   - 平台给的是固定的 API Key / token（个人访问令牌、机器人令牌、内部集成令牌）：用 `api_key`（写明放在请求头还是查询参数、参数名）或 `bearer`。
   - 要以每个人自己的账号访问（各自的日历、邮箱）：`oauth2` + `credentialScope: "user"`，每个人在界面里连自己的账号。
   - 全空间共用一个账号：`credentialScope: "workspace"`，只有工作空间所有者能填凭据或授权。
   - 能用令牌就先用令牌：配置简单、少一次 OAuth 应用注册。需要每个人用自己的账号时才上 OAuth。
4. **起草**：只放用户这次要的动作（通常 1–5 个），`status` 先用 `draft`。规则：
   - `slug`：小写字母、数字和 `-`，2–40 个字符，工作空间内唯一（应用按它调用）。应用的授权按 slug 记录：集成删除后再用同一个 slug 新建，已授权的应用可以调用新的集成，所以别拿一个旧 slug 去接一个不相干的平台。
   - `baseUrl`：https 地址，不带查询串；写到所有动作共同的前缀为止（例如 `https://sheets.googleapis.com/v4`）。
   - 动作 `name`：小写字母、数字和 `_`，以字母开头。`title` 写给人看的短名，`description` 写清楚什么时候用、参数怎么填（模型靠它选工具）。
   - `path` 以 `/` 开头，路径参数写成 `{参数名}`，并且必须在 `input.properties` 里声明；不能带查询串、`//`、`..`、协议或主机。
   - 参数去向：路径参数替换进路径（会编码）；其余参数 GET / DELETE 放进查询串，POST / PUT / PATCH 作为 JSON 请求体。
   - 写接口还要查询参数（例如 Google Sheets 追加行要 `?valueInputOption=USER_ENTERED`）：把这些参数名写进动作的 `query`，例如 `"query": ["valueInputOption"]`。列在 `query` 里的参数不论什么方法都进查询串，其余照旧进请求体。`query` 里的名字必须在 `input.properties` 里声明，不能是路径参数，也不能和 API Key 的查询参数同名。
   - `input` 是 JSON Schema，根类型必须是 object；写上 `required`、`enum`、`description`，能减少模型填错。
   - `effect`：只读的 `read`，会改外部数据的 `write`（写操作在 Agent 里默认要用户确认）。读操作也想确认时设 `approval: true`。`DELETE` / `PUT` / `PATCH` 必须是 `write`（否则保存时报错）；`POST` 的查询类接口可以是 `read`。
   - `headers` 只放固定的非敏感头（API 版本之类）。
   - OAuth：`auth.oauth` 填授权地址、令牌地址、`scopes`、`clientId`；需要额外授权参数（例如 Google 的 `access_type: offline`）放在 `authParams`；令牌接口要求 HTTP Basic 传 client 凭据时 `tokenAuth: "basic"`，否则 `body`。client secret 不写在定义里，由所有者在界面里填。
5. **保存并请用户连接**：调用 `save_integration`。把结果里的 `connectUrl` 给用户，告诉他去那里做什么：
   - 令牌类：填哪个值、到平台哪里生成、需要勾哪些权限。
   - OAuth：先在平台上注册 OAuth 应用，回调地址填结果里的 `redirectUri`（没有就是「Studio 访问地址 + `/api/integrations/oauth/callback`」）；工作空间所有者在界面里填 client secret，然后点「授权」或「连接我的账号」。
   连接完成前不要反复试调，等用户说好了再继续。
6. **逐个试调读操作**：`test_integration`，每个读操作至少调一次，用真实的参数（向用户要表格 id、频道名这类非敏感的值）。看返回：
   - 401 / 403：凭据或权限不对，按平台的错误信息告诉用户该补什么权限、重新连接。
   - 404 / 400：多半是路径或参数写错，对照文档改定义再保存、再试。
   - 返回很大：在 `description` 里提示用字段筛选或分页参数，必要时加上这些参数（Agent 调用时结果超过 64 KB 会被截断）。
   - `needsConnection: true`：用户还没连接（或授权失效），把 `connectUrl` 再给他。
7. **写操作先说明再试**：告诉用户这一步会在平台上实际做什么（例如「会在 #test 频道发一条测试消息」），用户同意后再调用 `test_integration`；尽量用测试数据、测试频道。
8. **标记可用**：所有动作都试过、结果对了，用 `save_integration` 把 `status` 改成 `ready`（只有 `ready` 的集成会给 Agent 提供工具）。
9. **告诉用户怎么用**：
   - 给 Agent 用：在 Agent 编辑页「能力 → 系统集成」里勾选它，每个动作会成为这个 Agent 的一个工具；`credentialScope: "user"` 时，每个人用的是自己连接的账号，没连接的人会被提示去连接。
   - 在应用里用：应用的 `studio-app.json` 声明权限 `integrations.call:<slug>`，代码里调用 `studio.integrations.call("<slug>", "<动作名>", { ...参数 })`（等同于 `studio.invoke("integrations.call", { integration, action, input })`），以使用者的身份和凭据执行，返回 `{ ok, status, data, truncated }`。集成必须是 `ready`；使用者没连接时报错 409、`code` 为 `integration_not_connected`，应用要提示他去连接。只读的应用工具不能调写操作，查看者也不能调写操作。授权按集成标识（slug）记录：集成删除后再用同一个标识新建，已授权的应用可以调用新的集成。把 slug 和动作名告诉做应用的人（或开了应用发布的 Agent）。
   - 以后要加动作、改参数：在任何会话里让开了「允许创建系统集成」的 Agent 接着改，先 `get_integration` 读出当前定义。

## 接着完善已有集成

先 `get_integration` 读出完整定义，在它的基础上改，`save_integration` 时带上 `id` 和**完整的**定义（不是只传改动的部分）。改了 `baseUrl` 或 OAuth 令牌地址的主机，已经保存的凭据会被清空，用户要重新连接——改之前告诉用户。

## 例子：只读的 API Key 集成

```json
{
  "name": "天气",
  "slug": "weather",
  "description": "查询城市的实时天气",
  "docsUrl": "https://example.com/docs",
  "baseUrl": "https://api.example.com/v1",
  "auth": { "type": "api_key", "in": "header", "name": "X-Api-Key" },
  "credentialScope": "workspace",
  "headers": {},
  "actions": [
    {
      "name": "current_weather",
      "title": "实时天气",
      "description": "按城市名查询实时天气。city 用英文城市名，例如 Tokyo。",
      "method": "GET",
      "path": "/weather/{city}",
      "input": { "type": "object", "properties": { "city": { "type": "string", "description": "英文城市名" }, "units": { "type": "string", "enum": ["metric", "imperial"] } }, "required": ["city"] },
      "effect": "read"
    }
  ],
  "status": "draft"
}
```

## 常见平台

接这些平台前先读对应的参考文件（授权地址、令牌地址、常用 scope、基础地址、注意事项）：

- Google（Sheets、Drive、Calendar、Gmail）：`references/google.md`
- Meta（Graph API、Marketing API、Instagram）：`references/meta.md`
- Slack：`references/slack.md`
- GitHub：`references/github.md`
- Notion：`references/notion.md`

参考文件里的信息以平台官方文档为准；平台改了接口版本或地址时，按官方文档来，并告诉用户。
