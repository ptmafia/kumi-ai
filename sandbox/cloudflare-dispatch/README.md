# Kumi 应用发布 · dispatch Worker（Cloudflare Workers for Platforms）

Kumi 把每个发布的应用上传成 dispatch namespace 里的一个用户 Worker（只含静态资源）。这个 Worker 部署在你的账号里、
绑定同一个 namespace，按子域名或路径把访问分发给对应应用，得到可以直接 iframe 嵌入你自己产品的地址。

一键准备（建 namespace、通过 API 部署本 Worker、开 workers.dev、打印要写进 Kumi 服务端 `.env` 的几行；平台内置，工作空间只需在设置里打开开关）：

```bash
CF_ACCOUNT_ID=... CF_API_TOKEN=... node scripts/cloudflare-publish-setup.mjs \
  [--namespace kumi-apps] [--dispatcher kumi-dispatch] [--apps-domain apps.example.com]
# 清理：同样的参数加 --teardown（只删本 Worker、namespace 里 Kumi 发布的 a-* 脚本与 namespace 本身）
```

- **子域名形式（生产，嵌入用）**：`--apps-domain apps.example.com`，再给 `*.apps.example.com` 配通配 DNS 与路由
  `*.apps.example.com/*` → 本 Worker。地址模板 `https://{name}.apps.example.com/`。
- **路径形式（零配置）**：地址模板 `https://<本 Worker>.<子域>.workers.dev/{name}/`。应用里以 `/` 开头的资源（Vite 默认的
  `/assets/…`）按同源 Referer 回到所属应用（实测可用）；前端路由的深链接直接打开时没有 Referer，SPA 最好仍用 `vite build --base ./`。

转发时每个应用用独立的内部主机名（`<应用>.apps.internal`）：边缘缓存按 URL 建键，路径形式下若共用本 Worker 的主机名，
不同应用的 `/` 会串内容（实测过）。

生效时间（实测，Cloudflare 侧）：首次发布约 1 秒可访问；更新约 1–2 分钟；下线用"墓碑"版本覆盖（所有路径 410），约 1–2 分钟。
直接删除脚本后旧内容会从边缘缓存继续返回 5 分钟以上，所以 Kumi 的下线不删除脚本。

## 应用工具（outbound Worker 与验签）

初始化脚本同时部署 `<dispatch Worker 名>-outbound`（`outbound.js`）。dispatch Worker 的 namespace 绑定配置了它（参数 `allow`）：

- 浏览器访问应用：`allow` 为空，应用代码不能出网。
- Kumi 调用应用工具（`POST /<应用>/__kumi/tools/<name>`）：带 `x-kumi-sig`（HMAC-SHA256，密钥 `KUMI_DISPATCH_SECRET` = Kumi 的 `CF_DISPATCH_SECRET`）
  与 `x-kumi-allow`（manifest.network + Kumi 公网主机）；验签通过才转给应用（带 `x-kumi-verified`），白名单作为 `allow` 传给 outbound Worker。
  签名不对、过期（> 5 分钟）、篡改正文或白名单一律 403。

已在真实账号验证：白名单内主机 200，白名单外 403；多模块脚本（包装器 + tools.js）与 secret_text 绑定可用。

本地开发（没有 Cloudflare 账号）：`npm run dev:local-cloud` 在 workerd（Miniflare）里原样运行本目录的 `worker.js` 与 `outbound.js`，`DISPATCHER` 绑定换成本地垫片，见 [docs/APPS.md](../../docs/APPS.md)「本地开发」。
