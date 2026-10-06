# Pi Studio 执行服务 · Cloudflare Sandbox 实现

在你自己的 Cloudflare 账号里运行 Pi Studio 的沙箱：每个会话一个 Durable Object + Container（Linux，Node 22 + Python 3），
实现 [`docs/SANDBOX.md`](../../docs/SANDBOX.md) 的 `/env/*` 协议，并支持端口预览。基于 `@cloudflare/sandbox` **1.x**
（1.x 由你自己的 Durable Object 启动容器、用 `container.exec` 执行命令，SDK 只提供 `Files` 文件读写）。

## 前提

- Workers 付费计划，且账号开通了 **Containers**；部署用的令牌需要 Workers Scripts 与 Containers 的编辑权限。
- 本机有 Docker（wrangler 部署时构建镜像，平台 linux/amd64）。

## 部署

```bash
cd sandbox/cloudflare-executor
npm install
npx wrangler secret put EXECUTOR_TOKEN     # 自己生成一个随机串，Studio 里填同一个
npx wrangler deploy
```

然后在 Studio「设置 → 执行服务（沙箱）」选 **Cloudflare**，填 Worker 地址（`https://pi-studio-sandbox.<子域>.workers.dev/`）与同一个 Token。

## 预览

沙箱里的服务必须监听 `0.0.0.0`。两种预览地址：

- **路径形式（默认，零配置）**：`https://<Worker 主机>/previews/<沙箱>/<端口>/`。页面里以 `/` 开头的链接会跳出预览，
  前端项目构建时用相对路径（例如 `vite build --base ./`）。
- **子域名形式（推荐）**：在 `wrangler.jsonc` 设 `PREVIEW_HOSTNAME = "preview.example.com"`，给 `*.preview.example.com`
  配通配 DNS（代理）与路由 `*.preview.example.com/*`，预览地址变成 `https://<端口>-<沙箱>.preview.example.com/`。
  Studio 里把同一个域名填到「预览域名」，预览窗口才会放行嵌入。

预览请求不经过 Studio 的令牌（要嵌在页面里）；沙箱 id 由工作空间与会话的随机 id 派生，不可枚举。需要更严格时在 Worker 里加签名校验。

## 代码结构

- `src/bridge.js`：`/env` 协议处理（与 Workers 运行时无关）。仓库的 `tests/cloudflare-executor-bridge.test.ts` 用 Docker 里的
  Linux 容器模拟沙箱、让 Studio 的 `SandboxExecutionEnv` 连上去跑完整套操作。
- `src/index.js`：Durable Object（启动容器、执行命令、`Files` 读写、`getTcpPort` 转发预览）与 Worker 路由。
- `Dockerfile`：Node 22 + Python 3，加上 `Files` 需要的 `sandbox-shim`（从 `cloudflare/sandbox:1.0.0` 拷贝，版本与 package.json 对齐）。
