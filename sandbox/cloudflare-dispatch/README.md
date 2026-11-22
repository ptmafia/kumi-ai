# Kumi 应用发布 · dispatch Worker（Cloudflare Workers for Platforms）

Kumi 把每个发布的应用上传成 dispatch namespace 里的一个用户 Worker（只含静态资源）。这个 Worker 部署在你的账号里、
绑定同一个 namespace，按子域名或路径把访问分发给对应应用，得到可以直接 iframe 嵌入你自己产品的地址。

一键准备（建 namespace、通过 API 部署本 Worker、开 workers.dev、打印要写进 Kumi 服务端 `.env` 的几行；平台内置，工作空间只需在设置里打开开关）：

```bash
CF_ACCOUNT_ID=... CF_API_TOKEN=... node scripts/cloudflare-publish-setup.mjs \
  [--namespace kumi-apps] [--dispatcher kumi-dispatch] [--apps-domain apps.example.com] [--domains-kv <路径表 KV 命名空间 id>]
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

## 客户自定义域名（落地页发到客户自己的域名）

客户把 `lp.brand.com` CNAME 到 Kumi 的 SaaS 区（Cloudflare for SaaS），区上配全路径路由（通配主机 + 通配路径）指向本 Worker。
本 Worker 绑了 KV `DOMAINS`（初始化脚本加 `--domains-kv <命名空间 id>`，= Kumi 的 `CF_DOMAINS_KV_NAMESPACE_ID`）时，主机名不属于
`APPS_DOMAIN`、不是 workers.dev、也不是 IP / localhost 本身的请求走自定义域名分支：

- 读 KV 键 `host:<主机>`（`cacheTtl: 60`），值 `{ v, ws, routes: { "/": "lp-…", "/spring": "lp-…" }, notFound }` 由 Kumi 按库推导整份写入；
- 按路径最长前缀匹配（`/spring` 不匹配 `/spring-sale`），去掉前缀后转给对应 `lp-*` 脚本（内部主机名同应用）；恰好等于路由、没有尾斜杠时 301 补斜杠；
- 没有这个键 / 没有匹配的路由 / 脚本不在 → 中性 404（不带品牌，`noindex`）；读 KV 出错 503；`/__kumi/` 一律 404，出网白名单恒为空；
- `/robots.txt`、`/sitemap.xml` 暂时 404。

没绑 `DOMAINS` 时一切照旧。KV 全球最终一致，改路由后约 1 分钟各地生效。

- 重新运行初始化脚本时不带 `--domains-kv`，会请求保留上一版的 KV 绑定（`keep_bindings`）并打印警告；开了自定义域名就务必带上。
- 本 Worker 只挂在应用发布域与 SaaS 区上，不要挂在 Kumi 自己的其他主机名上：不属于 `APPS_DOMAIN` 的主机都会被当成客户域名去查路径表。
- Kumi 每天按库里的域名逐个对账 KV，不枚举 KV 的全部键；彻底删除时没删掉的残留键对应的自定义主机名已经不在，流量到不了。

## 应用工具（outbound Worker 与验签）

初始化脚本同时部署 `<dispatch Worker 名>-outbound`（`outbound.js`）。dispatch Worker 的 namespace 绑定配置了它（参数 `allow`）：

- 浏览器访问应用：`allow` 为空，应用代码不能出网。
- Kumi 调用应用工具（`POST /<应用>/__kumi/tools/<name>`）：带 `x-kumi-sig`（HMAC-SHA256，密钥 `KUMI_DISPATCH_SECRET` = Kumi 的 `CF_DISPATCH_SECRET`）
  与 `x-kumi-allow`（manifest.network + Kumi 公网主机）；验签通过才转给应用（带 `x-kumi-verified`），白名单作为 `allow` 传给 outbound Worker。
  签名不对、过期（> 5 分钟）、篡改正文或白名单一律 403。

已在真实账号验证：白名单内主机 200，白名单外 403；多模块脚本（包装器 + tools.js）与 secret_text 绑定可用。

本地开发（没有 Cloudflare 账号）：`npm run dev:local-cloud` 在 workerd（Miniflare）里原样运行本目录的 `worker.js` 与 `outbound.js`，`DISPATCHER` 绑定换成本地垫片，见 [docs/APPS.md](../../docs/APPS.md)「本地开发」。
