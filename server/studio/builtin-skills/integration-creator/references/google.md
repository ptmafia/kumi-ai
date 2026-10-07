# Google（Sheets、Drive、Calendar、Gmail）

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

注意：外部应用处于「测试」发布状态时，refresh token 7 天后失效，用户会被提示重新连接；长期使用要把应用发布为正式版。敏感 / 受限 scope（例如 Gmail 读信）发布时需要 Google 审核。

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

**Gmail**：`https://gmail.googleapis.com/gmail/v1`——列邮件 `GET /users/me/messages`（`q` 用 Gmail 搜索语法），读一封 `GET /users/me/messages/{id}`。发信要构造 base64url 编码的 RFC 2822 原文（`raw` 字段），比较麻烦，先确认用户真的需要。

## 要点

- 响应可能很大：读接口尽量带 `fields` 参数只取需要的字段，列表接口带 `pageSize` / `maxResults`。
- 错误体形如 `{ "error": { "code": 403, "message": "...", "status": "PERMISSION_DENIED" } }`，`message` 一般能直接告诉用户缺了什么。
