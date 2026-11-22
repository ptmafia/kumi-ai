/**
 * 假 Cloudflare API：实现在 sandbox/local-cloud/cf-api.mjs，本地云（npm run dev:local-cloud）与测试共用。
 *   - Workers for Platforms 发布用到的四个端点：发布后的脚本按资产清单在内存里"上线"，fetchApp(script, path) 模拟 dispatch 之后的访问；
 *   - 客户自定义域名：Cloudflare for SaaS 自定义主机名（建 / 查 / 重新验证 / 删、fallback_origin）、
 *     Workers KV 的值读写（含 metadata）与按前缀列键、分发 Worker 的设置（bindings），
 *     setHostname / setHostnameMode / setDispatchBindings / rateLimitNext 走失败分支（server/domains/cloudflare.ts、kv.ts、routes.ts 的测试用）。
 */
export { startFakeCloudflare, type FakeCf, type FakeCfHostname, type FakeCfHostnameMode } from "../../sandbox/local-cloud/cf-api.mjs";
