# Kumi 应用发布 · dispatch Worker（Cloudflare Workers for Platforms）

Kumi 把每个发布的应用上传成 dispatch namespace 里的一个用户 Worker（只含静态资源）。这个 Worker 部署在你的账号里、
绑定同一个 namespace，按子域名或路径把访问分发给对应应用，得到可以直接 iframe 嵌入你自己产品的地址。

一键准备（建 namespace、通过 API 部署本 Worker 并绑好客户域名边缘 KV、开 workers.dev、打印要写进 Kumi 服务端 `.env` 的几行；全部幂等，重复运行只补缺的；平台内置，工作空间只需在设置里打开开关）：

```bash
CF_ACCOUNT_ID=... CF_API_TOKEN=... [CF_EDGE_KV_NAMESPACE_ID=...] node scripts/cloudflare-publish-setup.mjs \
  [--namespace kumi-apps] [--dispatcher kumi-dispatch] [--apps-domain apps.example.com --zone example.com] [--kv-title kumi-edge] [--saas-zone example-apps.com]
# 清理：同样的参数加 --teardown（只删本 Worker、namespace 里 Kumi 发布的 a-* 脚本与 namespace 本身；给了 --saas-zone 时另删该区指向本 Worker 的全路径路由，回源记录与边缘 KV 保留）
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
初始化脚本每次部署都显式绑 KV `EDGE_KV`（取 `CF_EDGE_KV_NAMESPACE_ID`；没给就按标题 `kumi-edge` 找、找不到就新建并打印 id）；
预发与生产部署两套时用不同的 `--kv-title` 与 `--dispatcher`（例 `kumi-edge-staging` / `kumi-dispatch-staging`），不要共用边缘 KV。
加 `--saas-zone <区>` 时再幂等配好：`fallback.<区>` 代理 A 记录（192.0.2.0）设为自定义主机名的回源、`domains.<区>` 代理 CNAME 作给客户的 CNAME 目标、
区上全路径路由指向本 Worker（回源已经是别的地址时报错退出，确认后加 `--force` 才覆盖），并打印 `CF_SAAS_ZONE_ID` / `CF_SAAS_CNAME_TARGET` 两行（`CF_EDGE_KV_NAMESPACE_ID` 不论开不开客户域名都打印）。

主机名不属于 `APPS_DOMAIN`、不是 workers.dev、也不是 IP / localhost 本身的请求走自定义域名分支，读 KV 键 `host:<主机>`（`cacheTtl: 60`）。值由 Kumi 按库推导整份写入（`server/domains/routes.ts`）：

```json
{ "routes": { "/": { "script": "lpp-…", "lastmod": "2026-11-20T08:00:00Z" }, "/spring": { "script": "lpp-…", "noindex": true } }, "notFound": "lp-…", "redirect": "www.brand.com" }
```

- `redirect`（整域跳转，www ↔ 根域）：所有路径 301 到那个主机，保留路径与查询串；
- 按路径最长前缀匹配（`/spring` 不匹配 `/spring-sale`），去掉前缀后转给对应 `lpp-*` 脚本（内部主机名同应用）；恰好等于路由、没有尾斜杠时 301 补斜杠；
- 没有匹配的路由、或脚本回 404：有 `notFound`（发布在本域名上的某一页）就以 404 状态码返回那一页，并插 `<base href="<那一页的路由>/">` 让它的相对资源照常加载；否则中性 404（不带品牌，`noindex`）；
- `/robots.txt`：根路由的页面自带（200）就用它的，否则生成 `Allow: /` 加 `Sitemap: <源>/sitemap.xml`；`/sitemap.xml` 按路径表生成，跳过 `noindex` 与用作 404 的页面，带 `lastmod`；
- 没有这个键 → 中性 404；读 KV 出错 503；`/__kumi/` 一律 404，出网白名单恒为空。

没绑 `EDGE_KV` 时一切照旧（任何主机都按应用分发）。KV 全球最终一致，改路由后约 1 分钟各地生效。

- 本 Worker 只挂在应用发布域与 SaaS 区上，不要挂在 Kumi 自己的其他主机名上：不属于 `APPS_DOMAIN` 的主机都会被当成客户域名去查路径表。
- Kumi 每天对账：按前缀 `host:` / `alias:` / `script:` 枚举 KV 键、比写入时 metadata 里的哈希（不逐个读值），不一致的按库重写、没人认领的键删掉；同时读本 Worker 的绑定（`CF_DISPATCH_WORKER`，缺省 `kumi-dispatch`），没绑 `EDGE_KV` 或绑错命名空间时在平台管理「域名健康」里报出来。

## 应用工具（outbound Worker 与验签）

初始化脚本同时部署 `<dispatch Worker 名>-outbound`（`outbound.js`）。dispatch Worker 的 namespace 绑定配置了它（参数 `allow`）：

- 浏览器访问应用：`allow` 为空，应用代码不能出网。
- Kumi 调用应用工具（`POST /<应用>/__kumi/tools/<name>`）：带 `x-kumi-sig`（HMAC-SHA256，密钥 `KUMI_DISPATCH_SECRET` = Kumi 的 `CF_DISPATCH_SECRET`）
  与 `x-kumi-allow`（manifest.network + Kumi 公网主机）；验签通过才转给应用（带 `x-kumi-verified`），白名单作为 `allow` 传给 outbound Worker。
  签名不对、过期（> 5 分钟）、篡改正文或白名单一律 403。

已在真实账号验证：白名单内主机 200，白名单外 403；多模块脚本（包装器 + tools.js）与 secret_text 绑定可用。

本地开发（没有 Cloudflare 账号）：`npm run dev:local-cloud` 在 workerd（Miniflare）里原样运行本目录的 `worker.js` 与 `outbound.js`，`DISPATCHER` 绑定换成本地垫片，见 [docs/APPS.md](../../docs/APPS.md)「本地开发」。

## 落地页的应用发布地址（第 1 期整改 A1 + C5）

落地页的脚本名按页面 id 稳定（`lpp-<32 位 hex>`），对外的应用发布地址仍是 `lp-<slug>.<APPS_DOMAIN>`（路径形式 `<本 Worker>/lp-<slug>/`）：

- KV `alias:<slug>` → `{ "script": "lpp-…" }`：按它把这个地址分给脚本；没有（没发布、已下线、改了 slug、发在客户域名上而工作空间关了应用发布）→ 404。
- KV `script:<脚本>` → `{ "to": "https://lp.brand.com/spring/" }`：页面发在客户域名上，应用发布地址 301 到 `to` + 子路径 + 查询串（带 `Cache-Control: public, max-age=300`：页面换回应用发布地址时浏览器 5 分钟内跟上；整域跳转 `redirect` 同样）。
- `lpp-…` 不能在应用发布地址上按脚本名直接访问；落地页没有工具调用，`/__kumi/` 一律 404。

键都由 Kumi 按库推导写入（`server/landing-pages/edge.ts`），每天的对账按前缀枚举修正。所以 `EDGE_KV` 绑定对落地页的应用发布地址也是必需的（不只客户域名）。
