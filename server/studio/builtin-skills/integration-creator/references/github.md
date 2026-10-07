# GitHub

官方文档：

- REST API：https://docs.github.com/en/rest
- OAuth 应用授权：https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps
- OAuth scope：https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/scopes-for-oauth-apps

## 认证

- 基础地址：`https://api.github.com`
- 固定请求头：`{ "Accept": "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" }`（版本号以官方文档为准）。
- **最简单：个人访问令牌**。用户在 GitHub「Settings → Developer settings → Personal access tokens」生成；优先用 Fine-grained token，只选需要的仓库和权限（例如 Issues 读写、Contents 只读）。集成用 `auth.type: "bearer"`。团队共用一个机器人账号时 `credentialScope: "workspace"`，每个人用自己的令牌时 `user`。
- 每个人用 OAuth 授权：
  - 授权地址：`https://github.com/login/oauth/authorize`
  - 令牌地址：`https://github.com/login/oauth/access_token`
  - `tokenAuth`：`body`
  - 在「Settings → Developer settings → OAuth Apps」建应用，「Authorization callback URL」填 `save_integration` 结果里的 `redirectUri`。
  - OAuth 应用的令牌默认不过期、没有 refresh token；用户撤销后会被提示重新连接。

## 常用 scope（OAuth 应用）

| 用途 | scope |
|---|---|
| 读用户资料 | `read:user` |
| 读写公开仓库（含 issue、PR） | `public_repo` |
| 读写全部仓库（含私有） | `repo` |
| 读组织与团队成员 | `read:org` |
| 触发 / 管理 Actions 工作流 | `workflow` |

`repo` 权限很大，只在要访问私有仓库时用。

## 常用接口

- 当前用户：`GET /user`
- 列 issue：`GET /repos/{owner}/{repo}/issues`，查询参数 `state`（`open` / `closed` / `all`）、`labels`、`per_page`、`page`。注意结果里也包含 PR（带 `pull_request` 字段）。
- 建 issue：`POST /repos/{owner}/{repo}/issues`，请求体 `{ "title": "...", "body": "...", "labels": ["bug"] }`。
- 评论 issue / PR：`POST /repos/{owner}/{repo}/issues/{issue_number}/comments`，请求体 `{ "body": "..." }`。
- 列 PR：`GET /repos/{owner}/{repo}/pulls`。
- 搜索 issue / PR：`GET /search/issues`，查询参数 `q`（GitHub 搜索语法，例如 `repo:owner/name is:open label:bug`）。

## 要点

- 404 也可能是没权限（私有仓库对没权限的令牌返回 404，不是 403）。
- 分页信息在响应头 `Link` 里，这里拿不到响应头；在动作里加 `per_page`、`page` 参数，让模型按页取。
- 频率限制：带令牌每小时 5000 次左右；搜索接口单独限流，更紧。
