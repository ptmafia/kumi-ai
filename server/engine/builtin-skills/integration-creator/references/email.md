# 邮件发送（SendGrid、Mailchimp、Amazon SES）

营销邮件一旦发出就收不回来，发送类动作都应该带预览（写法见 SKILL.md「写操作的预览」）：确认卡上显示发件人、主题、预览文本、HTML 正文（在不执行脚本的沙箱里渲染，外部图片默认不加载）、收件人数与发送时间，用户可以改主题、正文和时间后再执行。没有退订链接时确认卡会提示。

## SendGrid

- 基础地址：`https://api.sendgrid.com/v3`；认证 `bearer`（API Key，后台「Settings → API Keys」生成，只勾 Mail Send 与 Marketing 需要的权限），`credentialScope: "workspace"`。
- 列表人数（读）：`GET /marketing/lists/{id}`，返回 `contact_count`。
- 单发 / 事务邮件（写）：`POST /mail/send`，请求体 `{ "personalizations": [{ "to": [{ "email": "…" }] }], "from": { "email": "…", "name": "…" }, "subject": "…", "content": [{ "type": "text/html", "value": "…" }] }`。
- 营销群发（写）：`PUT /marketing/singlesends/{id}/schedule`，请求体 `{ "send_at": "now" | "2026-10-10T01:00:00Z" }`；内容在创建 Single Send 时写入（`POST /marketing/singlesends`）。

创建 Single Send 的预览：

```json
"preview": {
  "component": "email",
  "fields": {
    "fromName": "/email_config/sender_name",
    "fromAddress": "/email_config/sender_email",
    "subject": "/email_config/subject",
    "html": "/email_config/html_content",
    "recipients": "lookup:list#/contact_count",
    "sendAt": "/send_at"
  },
  "lookups": [{ "id": "list", "action": "get_list", "input": { "id": "/send_to/list_ids/0" } }],
  "impact": [{ "label": "收件人数", "value": "lookup:list#/contact_count", "format": "count" }],
  "editable": ["/email_config/subject", "/email_config/html_content", "/send_at"]
}
```

`sender_name` / `sender_email` 不是 SendGrid 的字段（它用 `sender_id`）：在动作 `input` 里加两个可选参数只用于预览，或者把 `fromName` / `fromAddress` 写成常量。

## Mailchimp

- 基础地址：`https://{dc}.api.mailchimp.com/3.0`，`{dc}` 是 API Key 末尾的数据中心（例如 `us21`），写死在 `baseUrl` 里；认证 `basic`（用户名任意，密码是 API Key）或 `bearer`。
- 受众人数（读）：`GET /lists/{list_id}`，返回 `stats.member_count`。
- 活动内容（写）：`PUT /campaigns/{campaign_id}/content`，请求体 `{ "html": "…" }`。
- 定时发送（写）：`POST /campaigns/{campaign_id}/actions/schedule`，请求体 `{ "schedule_time": "2026-10-10T01:00:00+00:00" }`；立即发送 `POST /campaigns/{campaign_id}/actions/send`。

定时发送的预览（内容在活动里，先用读操作取回）：加读操作 `get_campaign`（`GET /campaigns/{campaign_id}`）与 `get_content`（`GET /campaigns/{campaign_id}/content`），

```json
"preview": {
  "component": "email",
  "fields": {
    "fromName": "lookup:campaign#/settings/from_name",
    "fromAddress": "lookup:campaign#/settings/reply_to",
    "subject": "lookup:campaign#/settings/subject_line",
    "preheader": "lookup:campaign#/settings/preview_text",
    "html": "lookup:content#/html",
    "recipients": "lookup:campaign#/recipients/recipient_count",
    "sendAt": "/schedule_time"
  },
  "lookups": [
    { "id": "campaign", "action": "get_campaign", "input": { "campaign_id": "/campaign_id" } },
    { "id": "content", "action": "get_content", "input": { "campaign_id": "/campaign_id" } }
  ],
  "impact": [
    { "label": "收件人数", "value": "lookup:campaign#/recipients/recipient_count", "format": "count" },
    { "label": "发送时间", "value": "/schedule_time", "format": "datetime" }
  ],
  "editable": ["/schedule_time"]
}
```

Mailchimp 的 HTML 里用 `*|UNSUB|*` 合并标签放退订链接。

## Amazon SES

- 基础地址：`https://email.{region}.amazonaws.com`（SES v2 API，文档：https://docs.aws.amazon.com/ses/latest/APIReference-V2/Welcome.html），`{region}` 是发件身份所在的区域，写死在 `baseUrl` 里。
- 认证：AWS 签名，`"auth": { "type": "aws_sigv4", "aws": { "region": "us-east-1", "service": "ses" } }`（区域与 `baseUrl` 一致，服务名是 `ses`）；`credentialScope: "workspace"`。请所有者在 IAM 里建一个只有需要权限的用户（发信 `ses:SendEmail`，查额度 `ses:GetAccount`），创建访问密钥，在界面里填 Access Key ID 与 Secret Access Key；用临时凭据时再填 Session Token（会过期，过期后要重填）。
- 发件地址必须是已验证的身份；账号还在沙箱里时只能发给已验证的收件人（`GET /v2/email/account` 的 `ProductionAccessEnabled` 看是否已出沙箱）。

```json
{
  "name": "Amazon SES",
  "slug": "amazon-ses",
  "description": "用 Amazon SES 发送邮件、查看发送额度",
  "docsUrl": "https://docs.aws.amazon.com/ses/latest/APIReference-V2/Welcome.html",
  "baseUrl": "https://email.us-east-1.amazonaws.com",
  "auth": { "type": "aws_sigv4", "aws": { "region": "us-east-1", "service": "ses" } },
  "credentialScope": "workspace",
  "headers": {},
  "actions": [
    { "name": "get_account", "title": "查看发送额度", "description": "读发送额度、是否已出沙箱", "method": "GET", "path": "/v2/email/account", "input": { "type": "object", "properties": {} }, "effect": "read" },
    {
      "name": "send_email",
      "title": "发送邮件",
      "description": "发一封邮件。FromEmailAddress 必须是已验证的身份。",
      "method": "POST",
      "path": "/v2/email/outbound-emails",
      "input": {
        "type": "object",
        "properties": {
          "FromEmailAddress": { "type": "string" },
          "Destination": { "type": "object", "properties": { "ToAddresses": { "type": "array", "items": { "type": "string" } } } },
          "Content": { "type": "object", "properties": { "Simple": { "type": "object", "properties": { "Subject": { "type": "object", "properties": { "Data": { "type": "string" } } }, "Body": { "type": "object", "properties": { "Html": { "type": "object", "properties": { "Data": { "type": "string" } } } } } } } } }
        },
        "required": ["FromEmailAddress", "Destination", "Content"]
      },
      "effect": "write",
      "preview": {
        "component": "email",
        "fields": { "fromAddress": "/FromEmailAddress", "subject": "/Content/Simple/Subject/Data", "html": "/Content/Simple/Body/Html/Data" },
        "editable": ["/Content/Simple/Subject/Data", "/Content/Simple/Body/Html/Data"]
      }
    }
  ],
  "status": "draft"
}
```

收件人地址不要放进 `editable`（改了就换了对象）。
