# HO 托管授权 实施计划

设计：`docs/superpowers/specs/2026-10-27-ho-design.md`。全程 TDD：每个任务先写失败的测试，再实现到通过。测试只用假的授权服务（`tests/helpers/fake-platform-oauth.ts`）与假平台（`tests/helpers/fake-ad-platforms.ts`），绝不打真实平台。

## 任务 1：托管配置与生效配置（server/integrations/hosted.ts）
- 测试 `tests/ho-hosted-config.test.ts`：没配变量 → 任何集成都不是托管；配了 Google 两个变量 → GA4 模板是、Google Ads 模板不是（缺 developer token）；三个都配 → Google Ads 是；Client ID 非空、改过基础地址 / 授权地址 / 令牌地址 / scope、凭据范围是 user、没配 KUMI_PUBLIC_URL → 都不是；Shopify 模板（真实店铺、占位店铺）→ 是，生效配置是授权码、scope 逗号、令牌地址同店。生效配置里没有 secret；Google Ads 生效配置不再有 developer-token 请求头。
- 实现：`hostedConfig()`、`hostedPlatformOf(cfg)`、`hostedView(integration)`、`hostedSecret(platform)`、`hostedHeaders(platform)`、`hostedRedirectUri()`、`hostedPlatforms()`、测试用 `_setHostedOriginsForTests(map)`（官方地址 → 假地址）。

## 任务 2：连接状态与发布检查认托管
- 测试：托管集成未授权 → `connected:false`、不是 `setupRequired`、带 `hosted:true`；授权后 connected；Google Ads 不要求 developer-token；自带凭据但托管可用 → `hostedAvailable:true`；`publishProblems` 不报「没有登记 OAuth 应用」。
- 实现：`credentials.ts connectionFrom / connectionOf / connectionsOf`、`publish.ts` 先过 `hostedView`。

## 任务 3：Google 托管授权（发起、回调、刷新、调用）
- 测试 `tests/ho-google-hosted.test.ts`（假 Google 授权服务）：发起的授权地址 client_id 是 Kumi 的、redirect_uri 是 KUMI_PUBLIC_URL 拼的（换 Host 头也不变）、有 PKCE 与 state、prompt=select_account consent；回调用 Kumi 的 secret 换令牌、存进本工作空间；令牌响应缺 scope → 拒绝不存；调用 Google Ads 带上 Kumi 的 developer token、带 login-customer-id；GA4 调用；过期刷新用 Kumi 的 secret；刷新被拒 → 需要重新授权；两个工作空间各自授权、令牌互不可见；secret / developer token 不出现在响应、审计、错误里。
- 实现：`oauth.ts`、`engine.ts callOnce / refreshOAuthToken` 过 `hostedView` 并取 `hostedSecret`、`hostedHeaders`；`api.ts` 的回调地址托管时用 `hostedRedirectUri()`。

## 任务 4：Shopify 托管授权
- 测试 `tests/ho-shopify-hosted.test.ts`：占位店铺不能发起；发起地址在店铺域名上、scope 逗号、state；回调 HMAC 错 / 缺 → 拒绝；shop 不合法或与发起时不同 → 拒绝；timestamp 太旧 → 拒绝；正确 → 换令牌带 expiring=1、存令牌；授予的 scope 少了 → 拒绝；write_x 覆盖 read_x；之后调用带 X-Shopify-Access-Token；1 小时过期后刷新轮换。
- 实现：`oauth.ts` 的 Shopify 分支、`shared/shopify-hmac.ts`（纯函数，可单测）。

## 任务 5：Shopify webhook 与 App URL
- 测试 `tests/ho-shopify-webhooks.test.ts`：HMAC 错 → 401；app/uninstalled → 同店托管集成（两个工作空间）标重新授权、别的店与自带凭据的不动；customers/redact → 删掉同步下来的该客户与订单记录、别的客户不动；shop/redact → 删掉 Shopify 同步记录与令牌；customers/data_request → 所有者收到通知、审计；launch：HMAC 对 → 302 到 Kumi，错 → 400。
- 实现：`server/integrations/shopify-webhooks.ts`、`api.ts` 两条公开路由（原始请求体）、通知种类 `shopify_data_request`（界面文案三语）。

## 任务 6：修法按托管说（platform-errors）
- 测试：托管时 developer token / 没开 API 说「Kumi 那边受限、可以改用自己的项目」；Shopify 401 / 缺权限说「重新安装」；自带凭据时原文案不变。
- 实现：`platformFix(…, { hosted })`、`accountCheckError` 同；`live.ts`、`default-core.ts`、`auto-publish.ts` 传 hosted。

## 任务 7：回调页的「授权了但用不了」与安装失败说法
- 测试：托管 Google 授权成功但试调用回 NOT_ADS_USER → 回调页是出错页、写修法；Shopify 校验不过的各种原因页。
- 实现：`api.ts` 回调里用 autoPublish 的 note。

## 任务 8：先接后答收尾话按托管选
- 测试：托管时 Google Ads / GA4 / Shopify（店铺已知 / 未知）的收尾话；没配时原话不变（现有测试守着）。
- 实现：`server/engine/connect-first.ts` 的 STEP 托管版。

## 任务 9：界面
- 卡片（IntegrationCard）：托管未连接的所有者 → 「授权 X / 在 Shopify 安装 / 重新授权」直接开授权窗口（点击时先开窗口）。
- 「连接 X」与上手平台方块：Google 托管 + 所有者 → 直接开授权窗口。
- 抽屉（IntegrationOAuthSetup）：托管视图、高级「改用自己的 OAuth 应用」、自带时「改回用 Kumi 的应用」；断开确认写彻底撤销去哪。
- 平台步骤（platform-guides）：托管版说明。
- `DELETE /integrations/:id/oauth-app`。
- 渲染测试 + 走查截图（1440 / 390，浅 / 深，中英日，键盘、减少动态效果）。

## 任务 10：文档与收尾
- `.env.example`、`docs/DEPLOY.md`、`docs/LAUNCH-CHECKLIST.md`、README、`docs/ARCHITECTURE.md`、帮助站三语（data/google-ads、ga4、shopify、connections-overview、troubleshoot/connections）。
- 注册指南（另行）。
- `npm run check`、`npm test`、pg 相关测试（kumi_ho）、帮助站 build、`node scripts/build-mcp-app.mjs`。
- 两位 opus 复核（代码 + 安全按 security-review 思路；设计按截图）；修 Critical / Important。
- 合最新 main，验收页 `~/Downloads/kumi-research/roadmap-acceptance/ho.html`。
