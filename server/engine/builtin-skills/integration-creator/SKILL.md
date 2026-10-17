---
name: integration-creator
description: 创建或完善系统集成（连接外部平台的 HTTP 接口，例如 Google Sheets、Meta 广告、Google Ads、Shopify、GA4、Slack、GitHub、Notion）。当用户要求"连上某个平台 / 接入某个 API / 让 Agent 能读写某个系统 / 给某个集成加动作、改参数"时使用。用 save_integration 保存后，请用户在界面里填凭据或授权，再用 test_integration 逐个试调动作；用户在界面里发布后，Kumi 就能用它（每个动作是一个工具），应用里也能调用。
metadata:
  builtin: "true"
  version: "1.15"
---

# 接入数据：创建系统集成

系统集成是工作空间里的一种资产，描述「怎么连一个外部平台、能做哪些事」：基础地址、认证方式、一组**动作**。每个动作就是一个 HTTP 接口（方法、路径、参数的 JSON Schema、读还是写）。

可用的工具：

- `save_integration`：新建或更新集成。传 `id` 就是更新已有的（每次保存都留版本历史）。需要用户确认；新建时按下文「本体标准读动作」原样建、只读的标准集成（Meta 等）不用确认，用户只需要填凭据。
- `get_integration`：按 `id` 或 `slug` 读出定义与连接状态（不含任何凭据）。改已有集成时先读它。
- `test_integration`：用当前用户的凭据调一个动作，返回 HTTP 状态和响应样本（最多约 8 KB）。写操作需要用户确认。还没连接时返回 `needsConnection: true` 和连接链接。

## 安全规则

- 不在对话里向用户要密钥：对话内容会留在会话记录里。API Key、token、密码、client secret 都由用户在「连接与能力 → 系统集成」里填写，或在那里点「授权」走 OAuth。
- 用户主动把密钥贴进对话：不要复述、不要写进任何参数或文件。提醒用户这段内容已经留在会话记录里，建议到平台上作废、重新生成，再到界面里填新的。
- 集成定义里不能有密钥：不要在 `headers` 里放 `Authorization`、`Cookie` 或名字带 token / secret / key / password 的头，不要给这类参数写默认值。`save_integration` 会拒绝。平台除了主认证还要求每个请求带一个密钥请求头时（例如 Google Ads 的 `developer-token`），在 `secretHeaders` 里声明它的名字和说明，值由用户在界面里填。
- 只申请做事需要的最小权限（OAuth scope、平台后台里的权限）。

## 和用户说话

- 只讲结果和下一步：建好了什么、还差什么、要用户做什么。不把调试过程讲给用户（「GraphQL 查询里含 $ 和 {}，序列化时容易出问题」「参数被当成字符串了」「我拆成两步重试」）——工具报错就自己改好再试。
- 站内链接写成 Markdown 链接：`connectUrl` 写成 `[去连接 Meta](#/connections/integrations?id=…)`，不要放进反引号，也不要只贴地址。用户在集成详情里填好凭据后，顶上有「回到对话」能回来。
- 凭据说明按这个集成的读写范围写：只读的集成，告诉用户给只读权限就够了。

## 工作流程

1. **弄清楚平台和要做的事**：哪个平台、哪个账号体系（个人账号还是公司后台）、具体要读什么、写什么。把要做的事落到具体接口上，例如「读某张表某个区域的值」「往频道发一条消息」。不清楚就问，一次别问太多。
2. **查官方文档**：先看 `references/` 里有没有这个平台（见文末）。有沙箱时可以用 `curl` 查公开文档或 OpenAPI 描述；查不到、或文档有歧义（版本、地址、参数名），直接问用户，不要猜。
3. **决定认证方式与凭据范围**：
   - 平台给的是固定的 API Key / token（个人访问令牌、机器人令牌、内部集成令牌）：用 `api_key`（写明放在请求头还是查询参数、参数名）或 `bearer`。
   - 要以每个人自己的账号访问（各自的日历、邮箱）：`oauth2` + `credentialScope: "user"`，每个人在界面里连自己的账号。
   - 整个工作空间共用一个账号：`credentialScope: "workspace"`，只有工作空间所有者能填凭据或授权。
   - 能用令牌就先用令牌：配置简单、少一次 OAuth 应用注册。需要每个人用自己的账号时才上 OAuth。例外：平台给的令牌会过期（例如只有 24 小时），而平台支持 OAuth 客户端凭据（client credentials）时，用下一条，免得用户每天重新粘贴令牌。
   - 平台给的是应用的 Client ID 与 Client Secret，用它们直接向令牌地址换访问令牌（OAuth 2.0 client credentials，服务端对服务端，没有授权页；例如 Shopify 开发者后台的应用）：`oauth2` + `auth.oauth.grantType: "client_credentials"` + `credentialScope: "workspace"`。不写 `authorizeUrl`；令牌由 Kumi 自动获取、过期前续期，401 时自动重换一次。
   - AWS 的服务（Amazon SES 等）用 AWS 签名：`aws_sigv4`，`auth.aws` 写区域与服务名（例如 `{ "region": "us-east-1", "service": "ses" }`，区域与 `baseUrl` 里的一致）；Access Key ID、Secret Access Key（临时凭据还有 Session Token）由用户在界面里填。
   - 主认证之外每个请求还要带密钥请求头（Google Ads 的 `developer-token` 之类）：主认证照常选，再在 `secretHeaders` 里声明这些头（见下一步）。
4. **起草**：只放用户这次要的动作（通常 1–5 个），`status` 先用 `draft`。规则：
   - `slug`：小写字母、数字和 `-`，2–40 个字符，工作空间内唯一（应用按它调用）。应用的授权按集成标识（slug）记录：集成删除后再用同一个标识新建，已授权的应用可以调用新的集成。所以别拿旧标识去接不相干的平台。
   - `baseUrl`：https 地址，不带查询串；写到所有动作共同的前缀为止（例如 `https://sheets.googleapis.com/v4`）。
   - 动作 `name`：小写字母、数字和 `_`，以字母开头。`title` 写给人看的短名，`description` 写清楚什么时候用、参数怎么填（模型靠它选工具）。
   - `path` 以 `/` 开头，路径参数写成 `{参数名}`，并且必须在 `input.properties` 里声明；不能带查询串、`//`、`..`、协议或主机。
   - 参数去向：路径参数替换进路径（会编码）；其余参数 GET / DELETE 放进查询串，POST / PUT / PATCH 作为 JSON 请求体。
   - 写接口还要查询参数（例如 Google Sheets 追加行要 `?valueInputOption=USER_ENTERED`）：把这些参数名写进动作的 `query`，例如 `"query": ["valueInputOption"]`。列在 `query` 里的参数不论什么方法都进查询串，其余照旧进请求体。`query` 里的名字必须在 `input.properties` 里声明，不能是路径参数，也不能和 API Key 的查询参数同名。
   - 接口返回的是 RSS / Atom / XML（新闻源、博客订阅、部分老接口）：动作上写 `"responseFormat": "xml"`，引擎会安全地转成 JSON（同名子元素变数组、属性键是 `@名字`、文字是 `#text`），试调用和工具结果里看到的就是 JSON。不支持带 DTD 的 XML。
   - `input` 是 JSON Schema，根类型必须是 object；写上 `required`、`enum`、`description`，能减少模型填错。
   - `effect`：只读的 `read`，会改外部数据的 `write`（写操作在 Agent 里和应用里默认都要用户确认，`approval: false` 两处都免确认）。读操作也想在 Agent 里确认时设 `approval: true`（应用里的读操作不弹确认）。`DELETE` / `PUT` / `PATCH` 必须是 `write`（否则保存时报错）；`POST` 的查询类接口可以是 `read`。
   - `headers` 只放固定的非敏感头（API 版本之类）。
   - `secretHeaders`：值是密钥、每次调用都要带的请求头，最多 10 个，每个写 `name`、`description`（给填写的人看：这是什么、去平台哪里拿）、`required`（默认必填：没填时集成算没连接好）。`credentialScope: "user"` 时，属于集成本身、大家共用一个值的头（例如 Google Ads 的 developer token）加 `shared: true`，由所有者填一份；不加的每个人填自己的。名字不能是 `Authorization`、`Host`、`Cookie`、`Content-Type`、`X-Amz-*` 这类由认证或网络层设置的头，也不能和 `headers` 里的固定头或 API Key 的头重名。例如：`"secretHeaders": [{ "name": "developer-token", "description": "在 Google Ads 经理账号的「API 中心」里复制 developer token" }]`。
   - `aws_sigv4`：请求会按 AWS 签名规则签名（方法、路径、查询串、请求头、请求体都签进去），不要自己在 `headers` 里写 `Authorization` 或 `X-Amz-*`。
   - OAuth：`auth.oauth` 填授权地址、令牌地址、`scopes`，`clientId` 留空（`""`）——你不知道客户的 OAuth 应用，Client ID 由所有者在界面里登记；需要额外授权参数（例如 Google 的 `access_type: offline`）放在 `authParams`；令牌接口要求 HTTP Basic 传 client 凭据时 `tokenAuth: "basic"`，否则 `body`。client secret 不写在定义里，由所有者在界面里填。
     - 客户端凭据：`grantType: "client_credentials"`，只写 `tokenUrl`（不写 `authorizeUrl`）；`scopes` 只在平台要求换令牌时带 `scope` 参数才写（Shopify 的权限在开发者后台配，写 `[]`）。
     - 令牌不放在 `Authorization: Bearer` 里的平台：`tokenHeader` 写请求头名，`tokenPrefix` 写前缀（不要前缀写 `""`）。例如 Shopify：`"tokenHeader": "X-Shopify-Access-Token", "tokenPrefix": ""`。不写时是 `Authorization: Bearer <令牌>`。
5. **保存并请用户连接**：调用 `save_integration`。把结果里的 `connectUrl` 给用户，告诉用户去那里做什么：
   - 令牌类：填哪个值、到平台哪里生成、需要勾哪些权限。
   - AWS 签名：请所有者在 IAM 里给一个只有需要权限的用户（例如只允许 `ses:SendEmail`、`ses:GetAccount`）创建访问密钥，在界面里填 Access Key ID 与 Secret Access Key。
   - 有 `secretHeaders` 时：告诉用户还要在「额外请求头」里填哪几个头、到平台哪里拿。结果里的 `secretHeaders` 是每个头填了没有。
   - OAuth 客户端凭据：请工作空间所有者打开 `connectUrl`，按「认证与连接」里的两步走：① 在平台开发者后台建应用、配好权限、装到自己的账号或店铺 → ② 填 Client ID 与 Client Secret，保存时 Kumi 立即换一次令牌，显示「已连接」就好了，之后不用再管令牌。没有回调地址，也没有「授权」按钮。
   - OAuth（授权码）：请工作空间所有者打开结果里的 `connectUrl`，按集成详情「认证与连接」里的三步走：① 在平台上创建 OAuth 应用（回调地址和需要的 scope 在那一步可以复制）→ ② 填 Client ID 与 Client Secret → ③ 点「授权」或让成员「连接我的账号」。所有者还没完成时，其他成员在那里可以一键通知所有者。在对话里简单说明在平台的哪个后台创建应用即可，不要让用户把 Client ID 或 secret 发给你。
   连接完成前不要反复试调，等用户说好了再继续。
6. **逐个试调读操作**：`test_integration`，每个读操作至少调一次，用真实的参数（向用户要表格 id、频道名这类非敏感的值）。看返回：
   - 401 / 403：凭据或权限不对，按平台的错误信息告诉用户该补什么权限、重新连接。
   - 404 / 400：多半是路径或参数写错，对照文档改定义再保存、再试。
   - 返回很大：在 `description` 里提示用字段筛选或分页参数，必要时加上这些参数（Agent 调用时结果超过 64 KB 会被截断）。
   - `needsConnection: true`：用户还没连接（或授权失效），把 `connectUrl` 再给用户。
   - 读操作多（4 个以上）、或一次接几个平台时，可以用 `run_subtasks` 同时试调（每个平台或每组读操作一件，工具只给 `test_integration`、`get_integration`），交回每个动作的状态码、返回的关键字段、要改的地方；改定义、保存（`save_integration`）由你在汇总后做。写操作不要放进子任务里试——先按下一步问过用户。
7. **写操作先说明再试**：告诉用户这一步会在平台上实际做什么（例如「会在 #test 频道发一条测试消息」），用户同意后再调用 `test_integration`；尽量用测试数据、测试频道。
8. **草稿请用户发布**：看 `save_integration` 结果里的 `published`。
   - 还是草稿（`published: false`；新建的一律是草稿）：所有动作都试过、结果对了，告诉用户到集成详情（`connectUrl`）里点「发布」——发布由人来决定。只有已发布的集成会提供工具；发布后 Kumi 马上就能用，不需要另外设置。
   - 改的是已发布的集成（`published: true`）：保存后马上按新定义生效，用它的 Agent 和应用立刻按新定义调用。告诉用户「已生效」，不要再请用户发布，也不要说成草稿。新加的动作照第 6、7 步试调。
9. **告诉用户怎么用**：
   - 在对话里用：发布后直接问 Kumi 就行，Kumi 需要时按名称加载这个集成的动作（每个动作是一个工具）。其他 Agent 要用时，在它的编辑页「能力 → 系统集成」里勾选。`credentialScope: "user"` 时，每个人用的是自己连接的账号，没连接的人会被提示去连接。
   - 在应用里用：应用的 `kumi-app.json` 声明权限 `integrations.call:<slug>`，代码里调用 `kumi.integrations.call("<slug>", "<动作名>", { ...参数 })`，以使用者的身份和凭据执行。错误处理与权限限制见 app-creator 技能的「调用系统集成」一节。
   - 把 slug 和动作名告诉做应用的人（或做应用的 Agent）。
   - 以后要加动作、改参数：在任何对话里告诉 Kumi 要改哪个集成，Kumi 进入接入数据的搭建接着改，先 `get_integration` 读出当前定义。

## 写操作的预览（preview）

会发出去、花钱、改配置的写操作（发邮件、建广告、改预算、发帖），给动作加一个 `preview`：用户在确认卡上看到「发出去的样子」和影响面（收件人数、预算变化），还能改了再执行。预览只来自这次要提交的参数和读操作的结果，不由模型另写，所以和实际发出去的一致。

```json
"preview": {
  "component": "email",
  "fields": { "subject": "/subject", "html": "/content/html", "fromName": "/from/name", "fromAddress": "/from/email", "recipients": "lookup:list#/member_count", "sendAt": "/send_at" },
  "lookups": [{ "id": "list", "action": "get_list", "input": { "list_id": "/list_id" } }],
  "impact": [
    { "label": "收件人数", "value": "lookup:list#/member_count", "format": "count" },
    { "label": "发送时间", "value": "/send_at", "format": "datetime" }
  ],
  "editable": ["/subject", "/preheader", "/content/html", "/send_at"]
}
```

- `component`：`email`、`meta_ad`、`google_ad`、`channel_post`、`diff`（变更前后，预算 / 出价 / 状态）、`table`。每种组件的字段见 `references/` 里各平台的例子和 Kumi 文档 CARDS.md。
- `fields`：组件字段 ← 参数的 JSON Pointer（以 `/` 开头，参数里必须有）、`lookup:<id>#<pointer>`（查数结果），或常量（例如固定的 `"cta": "SHOP_NOW"`）。
- `lookups`（最多 3 个）：确认前用**同一集成的读操作**查出影响面，例如改预算前读当前预算、发邮件前读列表人数。输入里 `/pointer` 从参数取值。每次 5 秒，查不到时那一条显示「没能取到」，不挡确认。
- `impact`（最多 4 条）：醒目展示的影响面，值只能取参数或查数结果；`format`：`count` / `currency` / `percent` / `datetime` / `text`。
- `editable`：允许用户在确认卡上改的参数路径（文案、主题、发送时间、预算这类）。账户 id、收件列表这类改了就换对象的参数不要放进来。
- 只能写在写操作（`effect: "write"`）上；保存时会校验路径、组件和查数动作。
- 平台没有合适的读接口时可以不写 `lookups`，只用参数做预览。

## 改已有集成

先 `get_integration` 读出完整定义，在它的基础上改，`save_integration` 时带上 `id` 和**完整的**定义（不是只传改动的部分）。改了 `baseUrl`、OAuth 令牌地址的主机或 `clientId`，已经保存的凭据会被清空；改已有集成时 `clientId` 原样带上（所有者登记的值），用户要重新连接——改之前告诉用户。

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

- Google（Sheets、Drive、Calendar、Gmail、Google Ads——OAuth + developer-token 请求头）：`references/google.md`
- Google Analytics 4（Data API 报表）：`references/ga4.md`
- Meta（Graph API、Marketing API、Instagram）：`references/meta.md`
- Shopify（Admin GraphQL，OAuth 客户端凭据，令牌放在 `X-Shopify-Access-Token`）：`references/shopify.md`
- 邮件发送（SendGrid、Mailchimp、Amazon SES——AWS 签名）：`references/email.md`
- Slack：`references/slack.md`
- GitHub：`references/github.md`
- Notion：`references/notion.md`

参考文件里的信息以平台官方文档为准；平台改了接口版本或地址时，按官方文档来，并告诉用户。

## 给本体用的平台：按标准读动作建

Kumi 的本体（业务模型）通过集成实时读平台数据，它的数据包只认固定的**标准读动作**。接下面四个平台时，不管用户这次是不是为了本体，都按参考文件里「本体标准读动作」一节建：

| 平台 | 建议 slug | 标准读动作 | 参考 |
|---|---|---|---|
| Meta 广告 | `meta-ads` | `list_ad_accounts`、`list_campaigns`、`get_insights` | `references/meta.md` |
| Google Ads | `google-ads` | `list_accessible_customers`、`search` | `references/google.md` |
| Shopify | `shopify` | `get_shop`、`list_orders`、`list_customers`、`list_products`、`list_product_variants`、`get_product_inventory`、`count_orders` | `references/shopify.md` |
| GA4 | `ga4` | `run_report` | `references/ga4.md` |

- **动作名、路径、参数名照抄，不改名、不合并、不拆分**；`fields` 之类的默认值也照抄。改了名本体就认不出来，会提示「缺少标准动作」。
- 用户已经有这个平台的集成、但动作名不一样：先 `get_integration` 读出来，**补上**标准动作（原来的动作保留），不要另建一个集成。
- 可以在标准动作之外再加别的动作。
- 用户只要其中一部分时，也建齐这个平台的全部标准读动作（都是只读的）。
- **Shopify 不建通用的 `graphql` 读动作**（调用方随便传查询的那种）：mutation 也走同一个 `POST /graphql.json`，读动作不需要用户确认，通用查询动作就能被拿去取消订单、改价格。每个动作的 `query` 参数写成 `const`（固定查询），Kumi 调用时一律按 `const` 发出；要别的数据就另加一个固定查询的动作。
- 建好、试调通过、用户发布后，告诉用户可以回到「本体」继续。

### 本体动作要改平台设置时：按标准写动作建

本体里的「暂停广告活动」「恢复广告活动」「调整日预算」经集成改平台，只认固定的**标准写动作**（同样以 Kumi 代码里的 `shared/ontology/standard-actions.ts` 为准）。用户（或预填的话）说要「补上标准写动作」时，在**已有的那个集成上**加（`get_integration` 读出来、补上、保存，不另建），按参考文件里「本体标准写动作」一节照抄：

| 平台 | 标准写动作 | 授权范围 | 参考 |
|---|---|---|---|
| Meta 广告 | `update_campaign_status`、`update_campaign_budget` | `ads_management`（系统用户令牌生成时勾上） | `references/meta.md` |
| Google Ads | `mutate_campaign_status`、`mutate_campaign_budget` | `https://www.googleapis.com/auth/adwords`（读写同一个） | `references/google.md` |

- 一律 `effect: "write"`（调用前要用户确认），带参考文件里的 `preview`（确认卡上「发出去的样子」）。**不要**标成读操作，也不要设 `approval: false`。
- 金额按平台单位：Meta 的 `daily_budget` 是账户币种的最小单位（整数），Google Ads 的 `amountMicros` 是 micros（字符串）。本体按元填、自己换算，集成里不要再换算。
- 试调写动作会真的改平台：只在用户明确同意、指定了一个可以改的活动时试调；否则只试调读动作，写动作保存后由本体动作的确认卡第一次执行。**在搭建本体的对话里**（同时带着 ontology-builder 技能）被叫来接平台时：不用让用户回本体页面，接通后直接回到本体构建——`list_sources` 确认这个平台已就绪，再从原来的步骤继续。
