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

Graph API 接受 `Authorization: Bearer <令牌>` 请求头，`bearer` 认证直接可用。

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
- 主页帖子：`GET /{page_id}/posts`。注意主页接口多数要用主页令牌，不是用户令牌。

## 要点

- 一定要传 `fields`，否则只返回 id 等少数字段。
- 列表接口分页：响应里有 `paging.next`；在动作里加 `limit` 和 `after` 参数。
- 错误体形如 `{ "error": { "message": "...", "type": "OAuthException", "code": 190 } }`；`code: 190` 表示令牌失效，请用户重新填或重新连接；`code: 200` 一类是权限不够。
- 频率限制按应用和广告账户计算，报表接口不要高频调用。
