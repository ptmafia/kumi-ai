# Notion

官方文档：

- API 参考：https://developers.notion.com/reference/intro
- 授权：https://developers.notion.com/docs/authorization
- 版本：https://developers.notion.com/reference/versioning

## 认证

- 基础地址：`https://api.notion.com/v1`
- 固定请求头：`{ "Notion-Version": "2022-06-28" }`——必须带。较新的版本改了数据库相关接口（引入 data source），用新版本前先读版本说明，并按新版本的路径写动作。
- **最简单：内部集成令牌**。用户在 https://www.notion.so/profile/integrations 建一个内部集成，在「Capabilities」里只勾需要的能力（读内容、更新内容、插入内容），复制 Internal Integration Secret。集成用 `auth.type: "bearer"`、`credentialScope: "workspace"`，由工作空间所有者在界面里填。
- **要分享页面给集成**：内部集成默认什么都看不到。用户要在每个要访问的页面或数据库右上角「…→ 连接（Connections）」里加上这个集成，子页面会跟着继承。试调返回 404 `object_not_found` 多半是没分享。
- 每个人用自己的 Notion 账号授权（公开集成）：
  - 授权地址：`https://api.notion.com/v1/oauth/authorize`，`authParams: { "owner": "user" }`
  - 令牌地址：`https://api.notion.com/v1/oauth/token`
  - `tokenAuth`：`basic`（Notion 要求用 HTTP Basic 传 client id 和 secret）
  - Notion 没有 scope，能力在集成设置里定，`scopes` 留空数组。
  - 官方文档里令牌请求用 JSON 请求体，这里按表单发送；授权失败时以官方文档为准，并建议用户改用内部集成令牌。

## 常用接口

- 搜索页面与数据库：`POST /search`，请求体 `{ "query": "周报", "filter": { "property": "object", "value": "page" }, "page_size": 10 }`。这是只读接口，但方法是 POST——`effect` 仍然写 `read`。
- 读页面属性：`GET /pages/{page_id}`。
- 读页面正文（块）：`GET /blocks/{block_id}/children`（页面 id 就是根块 id），查询参数 `page_size`、`start_cursor`。
- 查询数据库：`POST /databases/{database_id}/query`，请求体里放 `filter`、`sorts`、`page_size`（`effect: "read"`）。
- 在数据库里新建一条：`POST /pages`，请求体 `{ "parent": { "database_id": "..." }, "properties": { ... } }`；属性格式按数据库的字段类型来，先 `GET /databases/{database_id}` 看字段定义。
- 追加正文：`PATCH /blocks/{block_id}/children`，请求体 `{ "children": [ ... ] }`。

## 要点

- 页面 / 数据库 id 可以从网址里取：最后一段的 32 位十六进制（带不带连字符都行）。
- 分页：响应里 `has_more` 和 `next_cursor`，下一页把它作为 `start_cursor` 传回去。
- 频率限制平均每秒约 3 个请求，超了返回 429。
- 错误体形如 `{ "object": "error", "status": 400, "code": "validation_error", "message": "..." }`，`message` 会指出哪个属性不对。
