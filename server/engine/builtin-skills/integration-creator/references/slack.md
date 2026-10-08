# Slack

官方文档：

- Web API 方法列表：https://api.slack.com/methods
- OAuth v2：https://api.slack.com/authentication/oauth-v2
- scope 列表：https://api.slack.com/scopes

## 认证

- 基础地址：`https://slack.com/api`
- **最简单：机器人令牌**。用户在 https://api.slack.com/apps 建一个 Slack 应用，在「OAuth & Permissions」里加 Bot Token Scopes，安装到工作区，得到 `xoxb-` 开头的 Bot User OAuth Token。集成用 `auth.type: "bearer"`、`credentialScope: "workspace"`，由工作空间所有者在界面里填。机器人要先被邀请进频道（在频道里 `/invite @机器人名`）才能读写这个频道。
- 每个人用自己的身份发消息时才用 OAuth（用户令牌）：
  - 授权地址：`https://slack.com/oauth/v2/authorize`
  - 令牌地址：`https://slack.com/api/oauth.v2.access`
  - `tokenAuth`：`body`
  - Slack 区分机器人 scope（`scope` 参数）和用户 scope（`user_scope` 参数）。这里的 `scopes` 会作为 `scope` 发送；要用户令牌时，把用户 scope 写进 `authParams: { "user_scope": "chat:write,channels:read" }`。
  - 令牌接口返回的用户令牌在 `authed_user.access_token` 里，而 Studio 只取顶层的 `access_token`（机器人令牌）。
  - 所以要用户令牌时，先和用户确认能否改用机器人令牌；确实需要时以官方文档为准。
  - 应用的「Redirect URLs」填 `save_integration` 结果里的 `redirectUri`。

## 常用 scope（机器人）

| 用途 | scope |
|---|---|
| 发消息 | `chat:write` |
| 列公开频道 | `channels:read` |
| 读公开频道消息 | `channels:history` |
| 列 / 读私有频道 | `groups:read` / `groups:history` |
| 读用户信息 | `users:read`（要邮箱再加 `users:read.email`） |
| 加表情回应 | `reactions:write` |

## 常用接口

Slack 的方法名直接是路径：

- 发消息：`POST /chat.postMessage`，请求体 `{ "channel": "C0123456", "text": "..." }`（`channel` 用频道 id；也可以给 `thread_ts` 回复到某条消息的线程里）。
- 列频道：`GET /conversations.list`，查询参数 `types=public_channel,private_channel`、`limit`、`cursor`。
- 读频道历史：`GET /conversations.history`，查询参数 `channel`、`limit`、`oldest` / `latest`（Unix 时间戳字符串）。
- 用户列表：`GET /users.list`；单个用户：`GET /users.info`，参数 `user`（用户 id，GET 的参数会进查询串）。

## 要点

- **出错也是 HTTP 200**：响应是 `{ "ok": false, "error": "channel_not_found" }` 这种形式。试调时要看 `ok` 字段，不能只看状态码。常见错误：`not_in_channel`（机器人没进频道）、`missing_scope`（缺 scope，响应里有 `needed`，加上后要重新安装应用）、`invalid_auth`（令牌不对）。
- 频道名不能直接当 `channel` 用，先 `conversations.list` 找到 id。
- 分页用 `response_metadata.next_cursor`，在动作里加 `cursor` 参数。
- 频率限制按方法分级，`chat.postMessage` 大约每个频道每秒一条。
