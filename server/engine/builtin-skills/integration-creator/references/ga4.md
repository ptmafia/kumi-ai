# Google Analytics 4（Data API）

官方文档：

- Data API 概览：https://developers.google.com/analytics/devguides/reporting/data/v1
- `runReport`：https://developers.google.com/analytics/devguides/reporting/data/v1/rest/v1beta/properties/runReport
- 维度与指标名：https://developers.google.com/analytics/devguides/reporting/data/v1/api-schema
- 响应元数据（阈值、抽样）：https://developers.google.com/analytics/devguides/reporting/data/v1/rest/v1beta/ResponseMetaData
- 配额：https://developers.google.com/analytics/devguides/reporting/data/v1/quotas

## 地址与认证

- 基础地址：`https://analyticsdata.googleapis.com/v1beta`。
- 认证：Google OAuth（授权地址、令牌地址、`authParams` 与 Cloud Console 里要做的事见 `references/google.md`），scope 只要 `https://www.googleapis.com/auth/analytics.readonly`。在 Cloud Console 里启用「Google Analytics Data API」。
- 凭据范围：团队共用一个有权限的 Google 账号时 `credentialScope: "workspace"`；每个人用自己的账号时 `user`。授权账号要在 GA4 的媒体资源上至少有「查看者」角色。
- 媒体资源 id（`property_id`）：纯数字，在 GA4「管理 → 媒体资源设置」里，请用户提供（不是以 `G-` 开头的衡量 id）。

## 本体标准读动作

要给本体（Kumi 的业务模型）用的 GA4 集成，按下面的**动作名、路径、参数名**建，不要改名：本体的 GA4 数据包只认这个名字（约定的唯一出处是 Kumi 代码里的 `shared/ontology/standard-actions.ts`）。

- 建议 `slug`：`ga4`。
- 动作 `run_report`：`POST /properties/{property_id}:runReport`。

参数（请求体，和官方 `runReport` 同名）：

| 参数 | 说明 |
|---|---|
| `property_id` | 媒体资源 id（数字），进路径 |
| `dateRanges` | `[{ "startDate": "2026-11-01", "endDate": "2026-11-11" }]`；也可以写 `today`、`yesterday`、`7daysAgo` |
| `dimensions` | `[{ "name": "date" }, { "name": "sessionSource" }, …]`，最多 9 个 |
| `metrics` | `[{ "name": "sessions" }, …]`，最多 10 个 |
| `limit` | 每页行数，默认 10,000、最多 250,000；本体用 1,000（一页太大会被截断） |
| `offset` | 从第几行开始，默认 0 |
| `dimensionFilter` | 可选，`FilterExpression`，例如只看某个来源 |
| `keepEmptyRows` | 可选，默认 `false` |
| `returnPropertyQuota` | 可选，`true` 时返回配额用量 |

分页（偏移）：下一页 `offset` = 本页 `offset` + `limit`；响应的 `rowCount` 是总行数，`offset` 到了 `rowCount` 就没有下一页。

本体用的维度与指标（名字以官方 API 名为准）：

- 维度：`date`（`YYYYMMDD`）、`sessionSource`、`sessionMedium`、`sessionCampaignId`、`sessionCampaignName`、`sessionDefaultChannelGroup`、`landingPage`（不带查询串的路径）、`landingPagePlusQueryString`、`transactionId`。
- 指标：`sessions`、`totalUsers`、`keyEvents`（全部关键事件之和；没有按单个事件的 `keyEvents:事件名` 写法，单个事件的比率用 `sessionKeyEventRate:事件名`）、`transactions`、`ecommercePurchases`、`purchaseRevenue`。

```json
{
  "name": "Google Analytics 4",
  "slug": "ga4",
  "description": "读取 GA4 的会话、来源与落地页报表（本体标准读动作）",
  "docsUrl": "https://developers.google.com/analytics/devguides/reporting/data/v1",
  "baseUrl": "https://analyticsdata.googleapis.com/v1beta",
  "auth": {
    "type": "oauth2",
    "oauth": {
      "authorizeUrl": "https://accounts.google.com/o/oauth2/v2/auth",
      "tokenUrl": "https://oauth2.googleapis.com/token",
      "scopes": ["https://www.googleapis.com/auth/analytics.readonly"],
      "clientId": "",
      "authParams": { "access_type": "offline", "prompt": "consent" },
      "tokenAuth": "body"
    }
  },
  "credentialScope": "workspace",
  "headers": {},
  "actions": [
    {
      "name": "run_report",
      "title": "报表",
      "description": "按维度和指标取 GA4 报表。property_id 是数字媒体资源 id。dateRanges 例如 [{\"startDate\":\"2026-11-01\",\"endDate\":\"2026-11-11\"}]；dimensions / metrics 是 [{\"name\":\"sessionSource\"}] 这样的数组。每行的 dimensionValues / metricValues 按请求里的顺序排列，值都是字符串。翻页：offset 加 limit，直到 rowCount。",
      "method": "POST",
      "path": "/properties/{property_id}:runReport",
      "input": {
        "type": "object",
        "properties": {
          "property_id": { "type": "string", "pattern": "^[0-9]+$", "description": "数字媒体资源 id" },
          "dateRanges": {
            "type": "array",
            "items": { "type": "object", "properties": { "startDate": { "type": "string" }, "endDate": { "type": "string" } }, "required": ["startDate", "endDate"] },
            "minItems": 1,
            "maxItems": 4
          },
          "dimensions": { "type": "array", "items": { "type": "object", "properties": { "name": { "type": "string" } }, "required": ["name"] }, "maxItems": 9 },
          "metrics": { "type": "array", "items": { "type": "object", "properties": { "name": { "type": "string" } }, "required": ["name"] }, "minItems": 1, "maxItems": 10 },
          "limit": { "type": "integer", "minimum": 1, "maximum": 250000, "default": 1000 },
          "offset": { "type": "integer", "minimum": 0, "default": 0 },
          "dimensionFilter": { "type": "object", "description": "FilterExpression，例如 {\"filter\":{\"fieldName\":\"sessionSource\",\"stringFilter\":{\"value\":\"google\"}}}" },
          "keepEmptyRows": { "type": "boolean" },
          "returnPropertyQuota": { "type": "boolean" }
        },
        "required": ["property_id", "dateRanges", "metrics"]
      },
      "effect": "read"
    }
  ],
  "status": "draft"
}
```

## 响应与陷阱

- 行：`rows[].dimensionValues[i].value`、`rows[].metricValues[j].value`，顺序与请求里的 `dimensions` / `metrics` 一致，**值都是字符串**。映射按位置取值，所以请求里的维度顺序不要改。
- 元数据 `metadata`：
  - `subjectToThresholding: true`：报表受阈值处理（开了 Google 信号等情况下，人数少的行被隐藏），合计会偏小。
  - `dataLossFromOtherRow: true`：部分组合被并进了「(other)」行。
  - `samplingMetadatas`：报表是抽样的。
  - `currencyCode`、`timeZone`：媒体资源的币种与时区（日期按这个时区）。
- `(not set)`：来源 / 活动拿不到时的取值，是正常数据，但比例高说明 UTM 或自动标记有问题。
- 数据在 24–48 小时内还会变，最近两天的数不要当最终值。
- 「转化」在 2024-03 改名「关键事件」，API 指标名是 `keyEvents`；把一个事件标成关键事件**不追溯**以前的数据。
- Data API 拿不到用户级明细。收入以 Shopify 等交易系统为准，GA4 的 `purchaseRevenue` 只作旁证。
- 配额按媒体资源计（每小时、每天的令牌数）：本体按天聚合取数，别按小时取。
