# Google（Sheets、Drive、Calendar、Gmail、Google Ads）

官方文档：https://developers.google.com/identity/protocols/oauth2/web-server

## 认证

Google 的用户数据接口要用 OAuth 2.0（API Key 只能访问公开数据）。

- 授权地址：`https://accounts.google.com/o/oauth2/v2/auth`
- 令牌地址：`https://oauth2.googleapis.com/token`
- `tokenAuth`：`body`
- `authParams`：`{ "access_type": "offline", "prompt": "consent" }`——不带 `access_type=offline` 拿不到 refresh token，一小时后就要重新授权；`prompt=consent` 保证重新授权时也再发 refresh token。
- 通常是 `credentialScope: "user"`（每个人连自己的 Google 账号）；共用一个公司账号时用 `workspace`。

用户要在 Google Cloud Console 做的事：

1. 选或建一个项目，在「API 和服务 → 库」里启用要用的 API（Google Sheets API、Google Drive API……）。没启用时调用返回 403，错误里写着 API 未启用。
2. 配置 OAuth 同意屏幕（内部 / 外部；外部应用在「测试」状态时，要把使用者加进测试用户）。
3. 「凭据 → 创建凭据 → OAuth 客户端 ID」，类型选「Web 应用」，「已获授权的重定向 URI」填 `save_integration` 结果里的 `redirectUri`。
4. 把客户端 ID 告诉你（写进 `auth.oauth.clientId`，它不是密钥），客户端密钥由工作空间所有者在集成页面里填。

外部应用处于「测试」发布状态时，refresh token 7 天后失效，用户会被提示重新连接；长期使用要把应用发布为正式版。敏感 / 受限 scope（例如 Gmail 读信）发布时需要 Google 审核。

## 常用 scope

只选用得到的：

| 用途 | scope |
|---|---|
| 只读表格 | `https://www.googleapis.com/auth/spreadsheets.readonly` |
| 读写表格 | `https://www.googleapis.com/auth/spreadsheets` |
| 只读云端硬盘文件 | `https://www.googleapis.com/auth/drive.readonly` |
| 只访问本应用创建或用户选中的文件 | `https://www.googleapis.com/auth/drive.file` |
| 只读日历 | `https://www.googleapis.com/auth/calendar.readonly` |
| 读写日程 | `https://www.googleapis.com/auth/calendar.events` |
| 只读邮件 | `https://www.googleapis.com/auth/gmail.readonly` |
| 发邮件 | `https://www.googleapis.com/auth/gmail.send` |

完整列表：https://developers.google.com/identity/protocols/oauth2/scopes

## 基础地址与常用接口

一个集成只有一个 `baseUrl`，不同的 Google API 分开建集成（例如「Google Sheets」「Google Calendar」各一个）。

**Sheets**：`https://sheets.googleapis.com/v4`（文档：https://developers.google.com/sheets/api/reference/rest）

- 读区域：`GET /spreadsheets/{spreadsheetId}/values/{range}`，`range` 例如 `Sheet1!A1:D20`（会自动编码）。
- 读表格信息（工作表名）：`GET /spreadsheets/{spreadsheetId}`，可加查询参数 `fields=sheets.properties`。
- 追加行：`POST /spreadsheets/{spreadsheetId}/values/{range}:append`，`valueInputOption` 是查询参数，所以动作里写 `"query": ["valueInputOption"]`，`values` 留在请求体：

  ```json
  {
    "name": "append_row",
    "title": "追加行",
    "description": "在表格末尾追加一行或多行。range 写工作表名或起始单元格，例如 Sheet1!A1；values 是二维数组，每个内层数组是一行。",
    "method": "POST",
    "path": "/spreadsheets/{spreadsheetId}/values/{range}:append",
    "query": ["valueInputOption"],
    "input": {
      "type": "object",
      "properties": {
        "spreadsheetId": { "type": "string" },
        "range": { "type": "string" },
        "valueInputOption": { "type": "string", "enum": ["USER_ENTERED", "RAW"], "default": "USER_ENTERED" },
        "values": { "type": "array", "items": { "type": "array" } }
      },
      "required": ["spreadsheetId", "range", "valueInputOption", "values"]
    },
    "effect": "write"
  }
  ```

  `default` 只是提示，调用方不传就不会带上；平台要求必填的写进 `required`。
- 覆盖一个区域：`PUT /spreadsheets/{spreadsheetId}/values/{range}`，同样 `"query": ["valueInputOption"]`，请求体 `{ "values": [[...]] }`。一次写多个区域用 `POST /spreadsheets/{spreadsheetId}/values:batchUpdate`（`valueInputOption` 在请求体里）。
- 表格 id 在表格网址 `/d/` 和 `/edit` 之间，可以让用户直接给网址再从中取。

**Drive**：`https://www.googleapis.com/drive/v3`——列文件 `GET /files`（查询参数 `q`、`pageSize`、`fields`），取元数据 `GET /files/{fileId}`。

**Calendar**：`https://www.googleapis.com/calendar/v3`——列日程 `GET /calendars/{calendarId}/events`（`calendarId` 用 `primary` 表示主日历；`timeMin` / `timeMax` 用 RFC 3339 时间，`singleEvents=true` 展开重复日程），新建日程 `POST /calendars/{calendarId}/events`。

**Google Analytics 4（GA4）**：报表接口（Data API `runReport`）与给本体用的标准动作见 `references/ga4.md`。

**Gmail**：`https://gmail.googleapis.com/gmail/v1`——列邮件 `GET /users/me/messages`（`q` 用 Gmail 搜索语法），读一封 `GET /users/me/messages/{id}`。发信要构造 base64url 编码的 RFC 2822 原文（`raw` 字段），比较麻烦，先确认用户真的需要。

## 要点

- 响应可能很大：读接口尽量带 `fields` 参数只取需要的字段，列表接口带 `pageSize` / `maxResults`。
- 错误体形如 `{ "error": { "code": 403, "message": "...", "status": "PERMISSION_DENIED" } }`，`message` 一般能直接告诉用户缺了什么。

## Google Ads

- 基础地址：`https://googleads.googleapis.com/v{版本}`（文档：https://developers.google.com/google-ads/api/rest/overview）；版本约一年下线，建之前确认当前版本（2026-10 核对时最新是 `v25`）。
- 给本体用的 Google Ads 集成按文末「本体标准读动作」建。
- 认证：OAuth（scope `https://www.googleapis.com/auth/adwords`，`authParams` 带 `access_type: offline` 与 `prompt: consent`）。
- 每个请求还要带 `developer-token` 请求头：它是密钥，在 `secretHeaders` 里声明，值由所有者在界面「额外请求头」里填（在 Google Ads 经理账号的「API 中心」里复制）。经理账号代管客户账号时还要 `login-customer-id`（经理账号的 10 位 id，不带 `-`）：它不是密钥，写进固定的 `headers`。
- 凭据范围：团队共用一个广告账号时 `credentialScope: "workspace"`（所有者授权一次）；每个人用自己的 Google 账号授权时 `credentialScope: "user"`，developer token 属于集成本身，加 `shared: true` 由所有者填一份。

```json
{
  "name": "Google Ads",
  "slug": "google-ads",
  "description": "读取广告系列与效果数据",
  "docsUrl": "https://developers.google.com/google-ads/api/rest/overview",
  "baseUrl": "https://googleads.googleapis.com/v{版本}",
  "auth": {
    "type": "oauth2",
    "oauth": {
      "authorizeUrl": "https://accounts.google.com/o/oauth2/v2/auth",
      "tokenUrl": "https://oauth2.googleapis.com/token",
      "scopes": ["https://www.googleapis.com/auth/adwords"],
      "clientId": "",
      "authParams": { "access_type": "offline", "prompt": "consent" },
      "tokenAuth": "body"
    }
  },
  "credentialScope": "workspace",
  "headers": { "login-customer-id": "1234567890" },
  "secretHeaders": [{ "name": "developer-token", "description": "在 Google Ads 经理账号的「API 中心」里复制 developer token" }],
  "actions": [],
  "status": "draft"
}
```

`login-customer-id` 换成用户的经理账号 id；不经经理账号调用时整个去掉。
- 查数：`POST /customers/{customer_id}/googleAds:search`，请求体 `{ "query": "SELECT campaign.id, campaign.name, metrics.cost_micros FROM campaign WHERE segments.date DURING LAST_7_DAYS" }`（GAQL；这是读操作，`effect: "read"`）。金额单位是 micros（百万分之一）。

**新建自适应搜索广告**（`POST /customers/{customer_id}/adGroupAds:mutate`）的预览：

```json
"preview": {
  "component": "google_ad",
  "fields": {
    "headlines": "/operations/0/create/ad/responsiveSearchAd/headlines",
    "descriptions": "/operations/0/create/ad/responsiveSearchAd/descriptions",
    "finalUrl": "/operations/0/create/ad/finalUrls/0",
    "path1": "/operations/0/create/ad/responsiveSearchAd/path1",
    "path2": "/operations/0/create/ad/responsiveSearchAd/path2"
  },
  "editable": ["/operations/0/create/ad/responsiveSearchAd/headlines", "/operations/0/create/ad/responsiveSearchAd/descriptions"]
}
```

`headlines` / `descriptions` 是 `[{ "text": "…" }]` 数组，预览会取每项的 `text`。标题 3–15 条、描述 2–4 条；标题超过 30、描述超过 90（中日韩文字按 2 计）时确认卡会提示。

**改预算**（`POST /customers/{customer_id}/campaignBudgets:mutate`，`operations[0].update.amountMicros`）：先加读操作查当前预算（`googleAds:search`，`SELECT campaign_budget.amount_micros FROM campaign_budget WHERE campaign_budget.resource_name = '…'`），影响面写当前值与新值，`editable` 只放 `/operations/0/update/amountMicros`。

## 本体标准读动作（Google Ads）

要给本体（Kumi 的业务模型）用的 Google Ads 集成，按下面的**动作名、路径、参数名**建，不要改名：本体的 Google Ads 映射包只认这些名字（约定的唯一出处是 Kumi 代码里的 `shared/ontology/standard-actions.ts`）。可以在这两个之外再加别的动作。

- 建议 `slug`：`google-ads`；`baseUrl`：`https://googleads.googleapis.com/v{版本}`；认证与 `developer-token` / `login-customer-id` 同上一节。
- `customer_id`：10 位数字，**不带 `-`**。

| 动作 | 方法与路径 | 参数 | 用途 |
|---|---|---|---|
| `list_accessible_customers` | GET `/customers:listAccessibleCustomers` | 无 | 授权账号能直接访问的客户账号（`resourceNames: ["customers/1234567890"]`） |
| `search` | POST `/customers/{customer_id}/googleAds:search` | `customer_id`、`query`（GAQL）、`pageToken` | 查账户信息、广告系列、按天的花费与转化 |

- 分页（游标）：响应里的 `nextPageToken` 填回参数 `pageToken`，没有 `nextPageToken` 就是最后一页。`search` 每页固定最多 10,000 行，不能改页大小，所以本体按 **7 天一段**分别查（避免一页太大被截断）。
- 响应：`results` 数组，字段名是**驼峰**（`metrics.costMicros`、`segments.date`、`campaign.advertisingChannelType`）；64 位整数是字符串（`"costMicros": "12340000"`）。金额是 micros（÷ 1,000,000）。

GAQL 示例：

- 账户信息：`SELECT customer.id, customer.descriptive_name, customer.currency_code, customer.time_zone FROM customer`
- 广告系列：`SELECT campaign.id, campaign.name, campaign.status, campaign.advertising_channel_type FROM campaign WHERE campaign.status != 'REMOVED'`
- 广告系列 × 天的花费与转化（本体用这一条）：

  ```sql
  SELECT customer.id, customer.currency_code, campaign.id, campaign.name, segments.date,
         metrics.cost_micros, metrics.impressions, metrics.clicks, metrics.conversions, metrics.conversions_value
  FROM campaign
  WHERE segments.date BETWEEN '2026-11-01' AND '2026-11-07'
  ```

  日期按账户时区；`metrics.conversions` / `conversions_value` 按点击日计，之后几周还会回补。

```json
{
  "name": "Google Ads",
  "slug": "google-ads",
  "description": "读取 Google Ads 账户、广告系列与按天的花费 / 转化（本体标准读动作）",
  "docsUrl": "https://developers.google.com/google-ads/api/rest/overview",
  "baseUrl": "https://googleads.googleapis.com/v25",
  "auth": {
    "type": "oauth2",
    "oauth": {
      "authorizeUrl": "https://accounts.google.com/o/oauth2/v2/auth",
      "tokenUrl": "https://oauth2.googleapis.com/token",
      "scopes": ["https://www.googleapis.com/auth/adwords"],
      "clientId": "",
      "authParams": { "access_type": "offline", "prompt": "consent" },
      "tokenAuth": "body"
    }
  },
  "credentialScope": "workspace",
  "headers": {},
  "secretHeaders": [{ "name": "developer-token", "description": "在 Google Ads 经理账号的「API 中心」里复制 developer token" }],
  "actions": [
    {
      "name": "list_accessible_customers",
      "title": "可访问的客户账号",
      "description": "列出授权账号能直接访问的 Google Ads 客户账号，返回 resourceNames（customers/<10 位 id>）。",
      "method": "GET",
      "path": "/customers:listAccessibleCustomers",
      "input": { "type": "object", "properties": {} },
      "effect": "read"
    },
    {
      "name": "search",
      "title": "查询（GAQL）",
      "description": "用 GAQL 查询一个客户账号的数据，例如 SELECT campaign.id, campaign.name, segments.date, metrics.cost_micros FROM campaign WHERE segments.date BETWEEN '2026-11-01' AND '2026-11-07'。customer_id 是不带 - 的 10 位数字。金额单位 micros。翻页：把响应 nextPageToken 填进 pageToken。",
      "method": "POST",
      "path": "/customers/{customer_id}/googleAds:search",
      "input": {
        "type": "object",
        "properties": {
          "customer_id": { "type": "string", "pattern": "^[0-9]{10}$", "description": "不带 - 的 10 位客户 id" },
          "query": { "type": "string", "description": "GAQL 查询语句" },
          "pageToken": { "type": "string", "description": "上一页响应的 nextPageToken" }
        },
        "required": ["customer_id", "query"]
      },
      "effect": "read"
    }
  ],
  "status": "draft"
}
```

经理账号代管时在 `headers` 里加 `"login-customer-id": "<经理账号 10 位 id>"`。

## 本体标准写动作（Google Ads）

本体动作「暂停广告活动」「恢复广告活动」「调整日预算」经集成改 Google Ads，只认下面两个**标准写动作**（约定的唯一出处是 `shared/ontology/standard-actions.ts`）。在已有的 `google-ads` 集成上补，不另建；动作名、路径、参数名照抄。

| 动作 | 方法与路径 | 参数 | 用途 |
|---|---|---|---|
| `mutate_campaign_status` | POST `/customers/{customer_id}/campaigns:mutate` | `customer_id`、`operations`（一条：`update.resourceName`、`update.status`，`updateMask: "status"`） | 暂停（`PAUSED`）、恢复（`ENABLED`）广告系列 |
| `mutate_campaign_budget` | POST `/customers/{customer_id}/campaignBudgets:mutate` | `customer_id`、`operations`（一条：`update.resourceName`、`update.amountMicros`，`updateMask: "amountMicros"`） | 改预算金额 |

- 都是写操作（`effect: "write"`），调用前要用户确认；带下面的 `preview`。授权范围 `https://www.googleapis.com/auth/adwords` 读写同一个，不用另加。
- `resourceName`：系列是 `customers/<客户 id>/campaigns/<系列 id>`，预算是 `customers/<客户 id>/campaignBudgets/<预算 id>`（预算 id 用 GAQL `SELECT campaign.id, campaign_budget.id FROM campaign` 查）。
- `updateMask` 是逗号分隔的字段名（标准动作里固定为一个字段）；`amountMicros` 是 int64，写成字符串；金额要是币种最小单位的整数倍（例如人民币 0.01 元 = 10,000 micros）。
- 预算默认可以被多个系列共用（`explicitly_shared`）：改共享预算会同时改到用它的其他系列，确认卡上要让用户知道。
- 一次只改一条（`operations` 只放一项），不开 `partialFailure`：要么成功、要么整体失败。失败不要自动重试（本体也从不重试）。

```json
[
  {
    "name": "mutate_campaign_status",
    "title": "改广告系列状态",
    "description": "暂停或恢复一个广告系列：operations[0].update 写 resourceName（customers/<客户 id>/campaigns/<系列 id>）与 status（PAUSED / ENABLED），updateMask 固定 status。",
    "method": "POST",
    "path": "/customers/{customer_id}/campaigns:mutate",
    "input": {
      "type": "object",
      "properties": {
        "customer_id": {
          "type": "string",
          "pattern": "^[0-9]{10}$",
          "description": "不带 - 的 10 位客户 id"
        },
        "operations": {
          "type": "array",
          "minItems": 1,
          "maxItems": 1,
          "items": {
            "type": "object",
            "properties": {
              "update": {
                "type": "object",
                "properties": {
                  "resourceName": {
                    "type": "string"
                  },
                  "status": {
                    "type": "string",
                    "enum": [
                      "ENABLED",
                      "PAUSED"
                    ]
                  }
                },
                "required": [
                  "resourceName",
                  "status"
                ]
              },
              "updateMask": {
                "type": "string",
                "const": "status"
              }
            },
            "required": [
              "update",
              "updateMask"
            ]
          }
        }
      },
      "required": [
        "customer_id",
        "operations"
      ]
    },
    "effect": "write",
    "preview": {
      "component": "diff",
      "fields": {},
      "impact": [
        {
          "label": "广告系列",
          "value": "/operations/0/update/resourceName",
          "format": "text"
        },
        {
          "label": "改成",
          "value": "/operations/0/update/status",
          "format": "text"
        }
      ]
    }
  },
  {
    "name": "mutate_campaign_budget",
    "title": "改广告系列预算",
    "description": "改一个预算的金额：operations[0].update 写 resourceName（customers/<客户 id>/campaignBudgets/<预算 id>）与 amountMicros（micros，字符串），updateMask 固定 amountMicros。共享预算会同时改到用它的其他系列。",
    "method": "POST",
    "path": "/customers/{customer_id}/campaignBudgets:mutate",
    "input": {
      "type": "object",
      "properties": {
        "customer_id": {
          "type": "string",
          "pattern": "^[0-9]{10}$",
          "description": "不带 - 的 10 位客户 id"
        },
        "operations": {
          "type": "array",
          "minItems": 1,
          "maxItems": 1,
          "items": {
            "type": "object",
            "properties": {
              "update": {
                "type": "object",
                "properties": {
                  "resourceName": {
                    "type": "string"
                  },
                  "amountMicros": {
                    "type": "string",
                    "pattern": "^[0-9]+$"
                  }
                },
                "required": [
                  "resourceName",
                  "amountMicros"
                ]
              },
              "updateMask": {
                "type": "string",
                "const": "amountMicros"
              }
            },
            "required": [
              "update",
              "updateMask"
            ]
          }
        }
      },
      "required": [
        "customer_id",
        "operations"
      ]
    },
    "effect": "write",
    "preview": {
      "component": "diff",
      "fields": {},
      "impact": [
        {
          "label": "预算",
          "value": "/operations/0/update/resourceName",
          "format": "text"
        },
        {
          "label": "新的金额（micros）",
          "value": "/operations/0/update/amountMicros",
          "format": "count"
        }
      ]
    }
  }
]
```
