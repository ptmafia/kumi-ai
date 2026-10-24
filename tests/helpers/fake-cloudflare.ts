/**
 * 假 Cloudflare API（Workers for Platforms 发布用到的四个端点）：实现在 sandbox/local-cloud/cf-api.mjs，
 * 本地云（npm run dev:local-cloud）与测试共用。发布后的脚本按资产清单在内存里"上线"，fetchApp(script, path) 模拟 dispatch 之后的访问。
 */
export { startFakeCloudflare, type FakeCf } from "../../sandbox/local-cloud/cf-api.mjs";
