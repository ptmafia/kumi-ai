// 演示排查小工具：截首页（看「还没有接模型」提示条）。用法：WALK_EMAIL=… WALK_PASSWORD=… [KUMI_URL=…] node scripts/demo/homeshot.mjs <工作空间 id> <输出.png>
import { chromium } from "playwright-core";
const [ws, out] = process.argv.slice(2);
const BASE = (process.env.KUMI_URL || "http://127.0.0.1:3008").replace(/\/$/, "");
const b = await chromium.launch({ executablePath: process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" });
const ctx = await b.newContext({ viewport: { width: 1280, height: 860 }, locale: "zh-CN" });
await ctx.request.post(BASE + "/api/auth/login", { headers: { origin: BASE, "content-type": "application/json" }, data: JSON.stringify({ email: process.env.WALK_EMAIL, password: process.env.WALK_PASSWORD }) });
await ctx.addInitScript((w) => localStorage.setItem("kumi-workspace", w), ws);
const p = await ctx.newPage();
await p.goto(BASE + "/#/");
await p.getByRole("textbox", { name: "发送给 Agent 的消息" }).last().waitFor({ timeout: 30000 });
await p.waitForTimeout(1500);
await p.screenshot({ path: out });
const t = await p.locator("body").innerText();
console.log(/还没有接模型|没有接模型/.test(t) ? "BANNER: 有提示条" : "BANNER: 无提示条");
await b.close();
