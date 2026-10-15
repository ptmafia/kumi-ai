// 演示排查小工具：列出一个会话的运行、确认 / 提问与每条消息的工具调用。用法：WALK_EMAIL=… WALK_PASSWORD=… [KUMI_URL=…] node scripts/demo/sess.mjs <工作空间 id> <会话 id>
import { chromium } from "playwright-core";
const [ws, sid] = process.argv.slice(2);
const BASE = (process.env.KUMI_URL || "http://127.0.0.1:3008").replace(/\/$/, "");
const b = await chromium.launch({ executablePath: process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" });
const ctx = await b.newContext();
await ctx.request.post(BASE + "/api/auth/login", { headers: { origin: BASE, "content-type": "application/json" }, data: JSON.stringify({ email: process.env.WALK_EMAIL, password: process.env.WALK_PASSWORD }) });
const h = { origin: BASE, "x-workspace-id": ws };
const d = await (await ctx.request.get(BASE + "/api/sessions/" + sid, { headers: h })).json();
console.log("activeRun", d.session.activeRun, "build", JSON.stringify(d.session.build ?? null).slice(0, 200));
for (const r of d.runs) {
  const rr = await (await ctx.request.get(BASE + "/api/runs/" + r.id, { headers: h })).json();
  console.log("RUN", r.id.slice(-6), rr.status, (rr.actions ?? []).map((a) => `${a.kind}:${a.name}:${a.status}`).join(" | "));
}
for (const m of d.messages) {
  const tc = Array.isArray(m.data?.content) ? m.data.content.filter((c) => c.type === "toolCall").map((c) => c.name).join(",") : "";
  console.log(m.role.padEnd(10), (tc ? "[" + tc + "] " : "") + String(typeof m.content === "string" ? m.content : JSON.stringify(m.content)).replace(/\s+/g, " ").slice(0, 220));
}
await b.close();
