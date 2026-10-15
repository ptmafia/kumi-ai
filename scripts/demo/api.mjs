// 演示排查小工具：用登录态调一个接口。用法：WALK_EMAIL=… WALK_PASSWORD=… [KUMI_URL=…] node scripts/demo/api.mjs <工作空间 id 或 -> <METHOD> <path> [JSON 请求体]
import { chromium } from "playwright-core";
const [ws, method, path, body] = process.argv.slice(2);
const BASE = (process.env.KUMI_URL || "http://127.0.0.1:3008").replace(/\/$/, "");
const b = await chromium.launch({ executablePath: process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" });
const ctx = await b.newContext();
const r0 = await ctx.request.post(BASE + "/api/auth/login", { headers: { origin: BASE, "content-type": "application/json" }, data: JSON.stringify({ email: process.env.WALK_EMAIL, password: process.env.WALK_PASSWORD }) });
if (r0.status() >= 400) { console.error("login", r0.status(), await r0.text()); }
const r = await ctx.request.fetch(BASE + "/api" + path, { method, headers: { origin: BASE, "content-type": "application/json", ...(ws && ws !== "-" ? { "x-workspace-id": ws } : {}) }, ...(body ? { data: body } : {}) });
console.log(r.status());
console.log(await r.text());
await b.close();
