# Kumi 执行服务 · Cloudflare Sandbox 实现

容器启动时开着外网（`enableInternet: true`），目前没有出站白名单；Worker 的 `EXECUTOR_TOKEN` 不进容器，容器里也没有 Kumi 的任何凭据（见 [`docs/SANDBOX.md`](../../docs/SANDBOX.md)「网络」「沙箱里没有哪些凭据」）。

在你自己的 Cloudflare 账号里运行 Kumi 的沙箱：每个会话一个 Durable Object + Container（Linux，Node 22 + Python 3.12），
实现 [`docs/SANDBOX.md`](../../docs/SANDBOX.md) 的 `/env/*` 协议，并支持端口预览。基于 `@cloudflare/sandbox` **1.x**
（1.x 由你自己的 Durable Object 启动容器、用 `container.exec` 执行命令，SDK 只提供 `Files` 文件读写）。

## 前提

- Workers 付费计划，且账号开通了 **Containers**；部署用的令牌需要 Workers Scripts 与 Containers 的编辑权限。
- 本机有 Docker（wrangler 部署时构建镜像，平台 linux/amd64）。

## 部署

```bash
cd sandbox/cloudflare-executor
npm install
npx wrangler deploy
openssl rand -hex 32 | tee /dev/stderr | npx wrangler secret put EXECUTOR_TOKEN   # 随机串，下面 .env 里填同一个
```

然后把地址与 Token 写进 Kumi 服务端的 `.env`。这是 Kumi 唯一的执行服务，配好后所有工作空间直接使用，工作空间里没有任何设置（「工作空间设置 → 数据与存储」里显示已就绪）：

```
CF_SANDBOX_URL=https://kumi-sandbox.<子域>.workers.dev
CF_SANDBOX_TOKEN=<同一个 EXECUTOR_TOKEN>
# CF_SANDBOX_PREVIEW_DOMAIN=preview.example.com   # 配了 PREVIEW_HOSTNAME 时
```

刚部署或换了镜像后，容器会滚动替换几分钟，期间命令可能被中断（实测返回 137 / 连接丢失）；等 Containers 控制台里实例都 healthy 再用。

## 离线沙箱（MeasureSandbox）

`wrangler.jsonc` 里的第二个容器类：`/env/open {key, offline: true}` 开出来的沙箱（envId 以 `off--` 开头）由它承载——单独的镜像 `Dockerfile.measure`（Node 22 + playwright-core 对应的 chromium-headless-shell + `measure/runner.mjs`）、实例规格 `basic`、启动时 `enableInternet: false`、不开预览。给 Kumi 的落地页区块坐标测量跑不可信页面（[`docs/DEPLOY.md`](../../docs/DEPLOY.md)「区块坐标测量」）。加了这个类之后要重新 `npx wrangler deploy`（`v2` 迁移会建它的 Durable Object）；没部署前 Kumi 拿不到 `offline: true` 的确认，测量记 `measure_unavailable`，不会退回能上网的普通沙箱。

## 预览

沙箱里的服务必须监听 `0.0.0.0`。两种预览地址：

- **路径形式（默认，零配置）**：`https://<Worker 主机>/previews/<沙箱>/<端口>/`。页面里以 `/` 开头的资源（Vite 开发服务器的
  `/@vite/client`、`/src/main.ts`，构建产物的 `/assets/…`）按同源 Referer 回到所属沙箱；直接在地址栏打开的绝对深链接没有 Referer，仍会落空。
- **子域名形式（推荐）**：在 `wrangler.jsonc` 设 `PREVIEW_HOSTNAME = "preview.example.com"`，给 `*.preview.example.com`
  配通配 DNS（代理）与路由 `*.preview.example.com/*`，预览地址变成 `https://<端口>-<沙箱>.preview.example.com/`。
  服务端 `.env` 里把同一个域名填到 `CF_SANDBOX_PREVIEW_DOMAIN`，预览窗口才会放行嵌入。

预览请求不经过 Kumi 的令牌（要嵌在页面里）；沙箱 id 由工作空间与会话的随机 id 派生，不可枚举。需要更严格时在 Worker 里加签名校验。

## 代码结构

- `src/bridge.js`：`/env` 协议处理（与 Workers 运行时无关）。仓库的 `tests/cloudflare-executor-bridge.test.ts` 用 Docker 里的
  Linux 容器模拟沙箱、让 Kumi 的 `SandboxExecutionEnv` 连上去跑完整套操作。
- `src/index.js`：Durable Object（启动容器、执行命令、`Files` 读写、`getTcpPort` 转发预览、续期）与 Worker 路由。命令超时用容器里的
  coreutils `timeout` 执行（实测只把 AbortSignal 交给 `container.exec` 不会按时杀进程）。
- `src/container.js`：容器生命周期与空闲回收时长（`INACTIVITY_MS` = 10 分钟）。`setInactivityTimeout` 每个 Durable Object 实例都要自己设：
  DO 构造时容器已在跑就先补设，之后每次接触容器检查一次，失败记日志、下次重试（旧版只在 start 时设一次且吞掉失败，实测约 2 分钟就回收）。
  `tests/cloudflare-executor-keepalive.test.ts` 用假的 container 测它。

## 续期（`/env/keepalive`）

`POST /env/keepalive {key}` → `{status: "alive" | "gone", timeoutApplied}`：容器在跑就续上（这次请求让 DO 保持活动，并确认回收时长已设），
容器不在回 `gone`、**不新建容器**。Kumi 的预览心跳每分钟调一次；其他 `/env/*` 请求与预览请求都会先 start 容器，所以心跳不能用它们。
没有这条路径的旧版 Worker 回 404，Kumi 自动退回旧探测（[`docs/SANDBOX.md`](../../docs/SANDBOX.md)「空闲回收与续期」）。改了这里要重新部署
（[`docs/LAUNCH-CHECKLIST.md`](../../docs/LAUNCH-CHECKLIST.md)「执行服务（沙箱）」）。
- `Dockerfile`：Python 3.12（含 pip / venv）+ 从官方 node 镜像复制的 Node 22，加上 `Files` 需要的 `sandbox-shim`（从 `cloudflare/sandbox:1.0.0`
  拷贝，版本与 package.json 对齐）。构建不用 apt，只拉 Docker Hub 镜像。
