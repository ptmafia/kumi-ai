# Meta（Graph API、Marketing API、Instagram）

官方文档：

- Graph API：https://developers.facebook.com/docs/graph-api
- Facebook 登录（OAuth）：https://developers.facebook.com/docs/facebook-login/guides/advanced/manual-flow
- 访问令牌：https://developers.facebook.com/docs/facebook-login/guides/access-tokens
- Marketing API：https://developers.facebook.com/docs/marketing-apis
- 版本与变更：https://developers.facebook.com/docs/graph-api/changelog

## 版本

Graph API 的地址里带版本号（`v{主版本}.0`），每个版本大约两年后下线。建集成前到变更日志里确认当前版本，写进 `baseUrl`，并在集成说明里记下用的是哪个版本。

- 基础地址：`https://graph.facebook.com/v{版本}`

## 认证：优先用令牌

Meta 的 OAuth 不发 refresh token：用户授权拿到的是短期令牌（约 1–2 小时），要再调一次换成约 60 天的长期令牌，到期还得重新授权。这里的 OAuth 流程不会自动做这次交换，所以：

- **广告 / 主页数据，团队共用**（最常见）：用 Business Manager 里的「系统用户」生成访问令牌（可以设为不过期），`auth.type: "bearer"`、`credentialScope: "workspace"`，由工作空间所有者在界面里填。生成时只勾需要的权限，并把要访问的广告账户 / 主页分配给这个系统用户。
- **个人调试**：Graph API Explorer 里生成的用户令牌，`bearer`，过期后重新填。
- 确实要每个人用自己的账号授权时再用 OAuth：
  - 授权地址：`https://www.facebook.com/v{版本}/dialog/oauth`
  - 令牌地址：`https://graph.facebook.com/v{版本}/oauth/access_token`
  - `tokenAuth`：`body`
  - 在 Meta 开发者后台的应用里添加「Facebook 登录」，「有效 OAuth 跳转 URI」填 `save_integration` 结果里的 `redirectUri`。
  - 令牌过期后用户会被提示重新连接。具体参数以官方文档为准。

Graph API 接受 `Authorization: Bearer <令牌>` 请求头，`bearer` 认证直接可用，不需要额外的密钥请求头（`secretHeaders`）。

应用开了「要求应用密钥」（Require App Secret）时，每个请求还要带 `appsecret_proof`（用应用密钥对令牌算的 HMAC），这里的集成不会自动算它：用系统用户令牌时请用户在应用设置里关掉这个选项，或改用不要求它的应用。不要把应用密钥写进定义或参数默认值。

## 常用权限（scope）

| 用途 | 权限 |
|---|---|
| 读广告数据、报表 | `ads_read` |
| 改广告（预算、状态、新建） | `ads_management` |
| 列出用户管理的主页 | `pages_show_list` |
| 读主页内容与互动数据 | `pages_read_engagement` |
| 发主页帖子 | `pages_manage_posts` |
| 读 Instagram 专业账号 | `instagram_basic` |
| 发 Instagram 内容 | `instagram_content_publish` |
| 访问 Business Manager 资产 | `business_management` |

除了开发者自己，给别人用的高级权限要经过 Meta 的应用审核。权限列表：https://developers.facebook.com/docs/permissions

## 常用接口

- 当前身份：`GET /me`（查询参数 `fields=id,name`）。
- 广告账户列表：`GET /me/adaccounts`（`fields=id,name,account_status`）。
- 广告报表：`GET /act_{ad_account_id}/insights`，常用查询参数 `fields`（例如 `spend,impressions,clicks,ctr,cpc`）、`date_preset`（`last_7d` 等）或 `time_range`、`level`（`account` / `campaign` / `adset` / `ad`）。`ad_account_id` 是不带 `act_` 前缀的数字。
- 广告系列：`GET /act_{ad_account_id}/campaigns`；改状态或预算：`POST /{campaign_id}`，请求体例如 `{ "status": "PAUSED" }`（写操作，先和用户确认）。
- 主页帖子：`GET /{page_id}/posts`。主页接口多数要用主页令牌，不是用户令牌。

## 要点

- 一定要传 `fields`，否则只返回 id 等少数字段。
- 列表接口分页：响应里有 `paging.next`；在动作里加 `limit` 和 `after` 参数。
- 错误体形如 `{ "error": { "message": "...", "type": "OAuthException", "code": 190 } }`；`code: 190` 表示令牌失效，请用户重新填或重新连接；`code: 200` 一类是权限不够。
- 频率限制按应用和广告账户计算，报表接口不要高频调用。

## 写操作的预览

建广告、改预算前让用户看到「发出去的样子」和影响面（写法见 SKILL.md「写操作的预览」）。

**新建广告创意**（`POST /act_{ad_account_id}/adcreatives`，请求体里 `object_story_spec.link_data` 是文案与链接）：

```json
"preview": {
  "component": "meta_ad",
  "fields": {
    "pageName": "/page_name",
    "placement": "feed",
    "primaryText": "/object_story_spec/link_data/message",
    "headline": "/object_story_spec/link_data/name",
    "description": "/object_story_spec/link_data/description",
    "media": "/object_story_spec/link_data/picture",
    "cta": "/object_story_spec/link_data/call_to_action/type",
    "linkUrl": "/object_story_spec/link_data/link"
  },
  "editable": ["/object_story_spec/link_data/message", "/object_story_spec/link_data/name", "/object_story_spec/link_data/description"]
}
```

`page_name` 不是平台参数，可以在动作的 `input` 里声明成可选参数让模型带上主页名，只用于预览（平台会忽略多余字段时才这样做；否则 `pageName` 写成常量）。正文超过 125 字、标题超过 40 字时确认卡会提示「可能被折叠」。

**改广告系列日预算**（`POST /{campaign_id}`，请求体 `{ "daily_budget": 80000 }`，单位是账户币种的最小单位，例如分）：先加一个读操作 `get_campaign`（`GET /{campaign_id}`，`fields=name,daily_budget,status`），再：

```json
"preview": {
  "component": "diff",
  "fields": {},
  "lookups": [{ "id": "current", "action": "get_campaign", "input": { "campaign_id": "/campaign_id", "fields": "name,daily_budget,status" } }],
  "impact": [
    { "label": "当前日预算", "value": "lookup:current#/daily_budget", "format": "count" },
    { "label": "新的日预算", "value": "/daily_budget", "format": "count" }
  ],
  "editable": ["/daily_budget"]
}
```

`diff` 组件的数据是 `rows: [{ label, before, after }]`，平台接口不会直接返回这个形状，所以这里 `fields` 留空、用 `impact` 把前后两个值并排列出来（确认卡上醒目显示），用户在「修改」里只能改 `daily_budget`。
