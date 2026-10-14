# Meta（Graph API、Marketing API、Instagram）

官方文档：

- Graph API：https://developers.facebook.com/docs/graph-api
- Facebook 登录（OAuth）：https://developers.facebook.com/docs/facebook-login/guides/advanced/manual-flow
- 访问令牌：https://developers.facebook.com/docs/facebook-login/guides/access-tokens
- Marketing API：https://developers.facebook.com/docs/marketing-apis
- 版本与变更：https://developers.facebook.com/docs/graph-api/changelog

## 版本

Graph API 的地址里带版本号（`v{主版本}.0`），每个版本大约两年后下线。建集成前到变更日志里确认当前版本，写进 `baseUrl`，并在集成说明里记下用的是哪个版本。

- 基础地址：`https://graph.facebook.com/v{版本}`（2026-10 核对时最新是 `v26.0`，2026-07-29 发布）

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
- 广告报表：`GET /act_{ad_account_id}/insights`，常用查询参数 `fields`（例如 `spend,impressions,clicks,ctr,cpc`）、`date_preset`（`last_7d` 等）或 `time_range`、`level`（`account` / `campaign` / `adset` / `ad`）。这种写法里 `ad_account_id` 是不带 `act_` 前缀的数字。给本体用的标准动作把 `act_` 放进参数（路径 `/{ad_account_id}/insights`），见文末「本体标准读动作」。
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

## 本体标准读动作（Meta 广告）

要给本体（Kumi 的业务模型）用的 Meta 广告集成，按下面的**动作名、路径、参数名**建，不要改名、不要合并：本体的 Meta 数据包只认这些名字（约定的唯一出处是 Kumi 代码里的 `shared/ontology/standard-actions.ts`）。用户只是让 Agent 查报表时也按这个建，以后接本体不用再改。可以在这三个之外再加别的动作。

- 建议 `slug`：`meta-ads`；`baseUrl`：`https://graph.facebook.com/v{版本}`（写当前版本，例如 `v26.0`）；认证用系统用户令牌（`bearer`、`credentialScope: "workspace"`），权限 `ads_read`。
- `ad_account_id` 一律**带 `act_` 前缀**（`act_1234567890`），和 `list_ad_accounts` 返回的 `id` 一样，可以直接传。

| 动作 | 方法与路径 | 参数 | 用途 |
|---|---|---|---|
| `list_ad_accounts` | GET `/me/adaccounts` | `fields`、`limit`、`after` | 广告账户（币种、时区） |
| `list_campaigns` | GET `/{ad_account_id}/campaigns` | `ad_account_id`、`fields`、`limit`、`after`、`filtering`（可选） | 广告系列 |
| `get_insights` | GET `/{ad_account_id}/insights` | `ad_account_id`、`fields`、`level`、`time_range`、`time_increment`、`limit`、`after`、`filtering`（可选） | 按天的花费与转化 |

参数约定：

- `fields`：逗号分隔的字段名，**写默认值**（下面的定义里有），本体按默认字段取数。
- `time_range`：JSON 字符串 `{"since":"2026-11-01","until":"2026-11-11"}`（含首尾两天，按广告账户时区）。
- `level`：`account` / `campaign` / `adset` / `ad`；本体按 `campaign`。
- `time_increment`：`1` 表示按天一行；本体按天取。
- `filtering`：JSON 字符串，例如 `[{"field":"campaign.id","operator":"IN","value":["120200000000"]}]`。
- 分页（游标）：响应里的 `paging.cursors.after` 填回参数 `after`；**响应里有 `paging.next` 才有下一页**。`limit` 每页条数（本体用 100–500）。
- `get_insights` 本体按 **31 天一段**分别查（Meta 单次数据量有上限，官方建议按日期范围拆小）；单次响应仍然过大时系统会自动把日期再拆小、把 `limit` 减半重试，所以 `limit` 要是普通参数（不要写成 const）。

```json
{
  "name": "Meta 广告",
  "slug": "meta-ads",
  "description": "读取 Meta 广告账户、广告系列与按天的花费 / 转化（本体标准读动作）",
  "docsUrl": "https://developers.facebook.com/docs/marketing-api/insights",
  "baseUrl": "https://graph.facebook.com/v26.0",
  "auth": { "type": "bearer" },
  "credentialScope": "workspace",
  "headers": {},
  "actions": [
    {
      "name": "list_ad_accounts",
      "title": "广告账户列表",
      "description": "列出令牌能访问的广告账户（id 带 act_ 前缀、币种、时区、状态）。翻页：把响应 paging.cursors.after 填进 after，响应里有 paging.next 才有下一页。",
      "method": "GET",
      "path": "/me/adaccounts",
      "input": {
        "type": "object",
        "properties": {
          "fields": { "type": "string", "default": "id,account_id,name,currency,timezone_name,account_status", "description": "逗号分隔的字段名" },
          "limit": { "type": "integer", "minimum": 1, "maximum": 500, "default": 100 },
          "after": { "type": "string", "description": "上一页响应的 paging.cursors.after" }
        }
      },
      "effect": "read"
    },
    {
      "name": "list_campaigns",
      "title": "广告系列列表",
      "description": "列出一个广告账户下的广告系列。ad_account_id 带 act_ 前缀。daily_budget / lifetime_budget 是账户币种的最小单位（字符串）。翻页同 list_ad_accounts。",
      "method": "GET",
      "path": "/{ad_account_id}/campaigns",
      "input": {
        "type": "object",
        "properties": {
          "ad_account_id": { "type": "string", "pattern": "^act_[0-9]+$", "description": "带 act_ 前缀的广告账户 id" },
          "fields": { "type": "string", "default": "id,name,status,effective_status,objective,daily_budget,lifetime_budget,start_time,stop_time,created_time,updated_time" },
          "limit": { "type": "integer", "minimum": 1, "maximum": 500, "default": 100 },
          "after": { "type": "string" },
          "filtering": { "type": "string", "description": "JSON 字符串，例如 [{\"field\":\"effective_status\",\"operator\":\"IN\",\"value\":[\"ACTIVE\"]}]" }
        },
        "required": ["ad_account_id"]
      },
      "effect": "read"
    },
    {
      "name": "get_insights",
      "title": "广告效果报表",
      "description": "按层级与日期取花费、展示、点击、转化。time_range 是 JSON 字符串 {\"since\":\"YYYY-MM-DD\",\"until\":\"YYYY-MM-DD\"}；time_increment=1 表示按天一行。spend 是字符串；actions / action_values 是 [{action_type, value}] 数组，按 action_type 取一种转化，不要把 purchase / omni_purchase / offsite_conversion.fb_pixel_purchase 相加。翻页同 list_ad_accounts。",
      "method": "GET",
      "path": "/{ad_account_id}/insights",
      "input": {
        "type": "object",
        "properties": {
          "ad_account_id": { "type": "string", "pattern": "^act_[0-9]+$" },
          "fields": { "type": "string", "default": "account_id,account_currency,campaign_id,campaign_name,date_start,date_stop,spend,impressions,clicks,actions,action_values" },
          "level": { "type": "string", "enum": ["account", "campaign", "adset", "ad"], "default": "campaign" },
          "time_range": { "type": "string", "description": "JSON 字符串 {\"since\":\"2026-11-01\",\"until\":\"2026-11-11\"}" },
          "time_increment": { "type": "string", "default": "1", "description": "1–90 的天数，或 monthly / all_days" },
          "limit": { "type": "integer", "minimum": 1, "maximum": 500, "default": 100 },
          "after": { "type": "string" },
          "filtering": { "type": "string" }
        },
        "required": ["ad_account_id", "time_range"]
      },
      "effect": "read"
    }
  ],
  "status": "draft"
}
```

响应要点（数据包按这些取值）：

- 列表都在 `data` 数组里；`paging.cursors.after`、`paging.next`。
- 金额：insights 的 `spend` 是**账户币种的主单位**、字符串（`"123.45"`）；广告系列的 `daily_budget` / `lifetime_budget` 是**最小单位**（分），日元等无小数币种另说。
- `actions` / `action_values`：`[{ "action_type": "omni_purchase", "value": "12" }]`，`value` 也是字符串。
- 归因窗口：自 2026-01-12 起 `7d_view`、`28d_view` 不再返回数据（不报错、只是空），**不要**在 `action_attribution_windows` 里请求它们；1 天点击、7 天点击、28 天点击、1 天浏览、1 天互动浏览仍可用。不传时按每个广告组自己的归因设置。
- 历史范围：多数细分最多回看 13 个月。
- UTM 规则：`url_tags`（追加到落地页地址的查询参数，例如 `utm_campaign={{campaign.id}}`）是**广告创意（AdCreative）**的字段，不在广告（Ad）上：`GET /{creative_id}?fields=url_tags`，或在广告上 `fields=creative{url_tags}`。

## 本体标准写动作（Meta 广告）

本体动作「暂停广告活动」「恢复广告活动」「调整日预算」经集成改 Meta，只认下面两个**标准写动作**（约定的唯一出处同样是 `shared/ontology/standard-actions.ts`）。在已有的 `meta-ads` 集成上补，不另建；动作名、路径、参数名照抄。

| 动作 | 方法与路径 | 参数 | 用途 |
|---|---|---|---|
| `update_campaign_status` | POST `/{campaign_id}` | `campaign_id`、`status`（`ACTIVE` / `PAUSED`） | 暂停、恢复广告系列 |
| `update_campaign_budget` | POST `/{campaign_id}` | `campaign_id`、`daily_budget`（最小货币单位，整数） | 改广告系列日预算 |

- 都是写操作（`effect: "write"`），调用前要用户确认；带下面的 `preview`。Graph API 的 POST 接受 JSON 请求体，成功返回 `{ "success": true }`。
- 权限：系统用户令牌要勾 `ads_management`（只有 `ads_read` 时平台回 `code: 200` 一类的权限错误，本体会提示「能读，不能改」、请用户重新生成令牌）。
- `campaign_id` 是数字 id（`list_campaigns` 返回的 `id`），不带 `act_`。
- `status` 只用 `ACTIVE` / `PAUSED`；`DELETED`、`ARCHIVED` 不进标准动作（删除不能撤回）。
- `daily_budget` 是账户币种的**最小单位**（分）；日元、韩元等没有小数的币种就是元（见 https://developers.facebook.com/docs/marketing-api/currencies ）。只有用「广告系列预算」（Advantage+ 预算）的系列才有系列级日预算，否则预算在广告组上，系列的 `daily_budget` 为空——本体的「调整日预算」对这种系列直接拦下。
- 平台对同一广告对象的预算修改有频率限制，失败时不要自动重试（本体也从不重试）。

```json
[
  {
    "name": "update_campaign_status",
    "title": "改广告系列状态",
    "description": "暂停或恢复一个广告系列（status 写 PAUSED / ACTIVE）。成功返回 { success: true }。",
    "method": "POST",
    "path": "/{campaign_id}",
    "input": {
      "type": "object",
      "properties": {
        "campaign_id": {
          "type": "string",
          "pattern": "^[0-9]+$",
          "description": "广告系列 id（数字，不带 act_）"
        },
        "status": {
          "type": "string",
          "enum": [
            "ACTIVE",
            "PAUSED"
          ],
          "description": "ACTIVE 恢复投放，PAUSED 暂停"
        }
      },
      "required": [
        "campaign_id",
        "status"
      ]
    },
    "effect": "write",
    "preview": {
      "component": "diff",
      "fields": {},
      "impact": [
        {
          "label": "广告系列",
          "value": "/campaign_id",
          "format": "text"
        },
        {
          "label": "改成",
          "value": "/status",
          "format": "text"
        }
      ]
    }
  },
  {
    "name": "update_campaign_budget",
    "title": "改广告系列日预算",
    "description": "改一个广告系列的日预算（只有用广告系列预算的系列才有系列级日预算）。daily_budget 是账户币种的最小单位（例如分），整数。成功返回 { success: true }。",
    "method": "POST",
    "path": "/{campaign_id}",
    "input": {
      "type": "object",
      "properties": {
        "campaign_id": {
          "type": "string",
          "pattern": "^[0-9]+$",
          "description": "广告系列 id（数字，不带 act_）"
        },
        "daily_budget": {
          "type": "integer",
          "minimum": 1,
          "description": "新的日预算，账户币种的最小单位（例如 8000 = 80.00 元）"
        }
      },
      "required": [
        "campaign_id",
        "daily_budget"
      ]
    },
    "effect": "write",
    "preview": {
      "component": "diff",
      "fields": {},
      "impact": [
        {
          "label": "广告系列",
          "value": "/campaign_id",
          "format": "text"
        },
        {
          "label": "新的日预算（最小货币单位）",
          "value": "/daily_budget",
          "format": "count"
        }
      ]
    }
  }
]
```
