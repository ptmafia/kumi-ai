// 目录上架用的确认卡截图（设计 docs/superpowers/specs/2026-10-25-m-design.md §6）：审核账号的演示空间 + 真实 /mcp + 最小 MCP Apps 测试宿主，
// 只截卡片本身（不含任何宿主界面）。Claude：宿主不在确认卡白名单里，卡片只给「在 Kumi 里确认」——截的就是 Claude 用户实际看到的；
// 宽 760 × 2 倍像素（≥ 1000px）。ChatGPT：白名单宿主，卡片上直接允许；宽正好 706px。英文（审核员读英文）。
// 用法：SHOTS_OUT=<目录> node --import tsx scripts/directory-listing-shots.ts（先 npm run build:mcp-app）。
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
// @ts-expect-error 走查共用的 .mjs，没有类型声明
import { walkthroughEnv } from "./walkthrough-env.mjs";
import { pkce, rawModern, registerClient } from "../tests/helpers/mcp.ts";

const OUT = process.env.SHOTS_OUT || "/tmp/kumi-directory-shots";
mkdirSync(OUT, { recursive: true });
const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const s0 = createServer();
await new Promise<void>((r) => s0.listen(0, "127.0.0.1", r));
const port = (s0.address() as { port: number }).port;
await new Promise((r) => s0.close(r));
const base = `http://127.0.0.1:${port}`;
const dataDir = mkdtempSync(join(tmpdir(), "kumi-listing-shots-"));
const env = walkthroughEnv({ PORT: String(port), HOST: "127.0.0.1", DATA_DIR: dataDir, KUMI_PUBLIC_URL: base, COOKIE_SECURE: "false", NODE_ENV: "development" });
let server: ChildProcess | null = null;
process.on("exit", () => {
  if (server?.pid && server.exitCode === null) process.kill(server.pid);
  rmSync(dataDir, { recursive: true, force: true });
});
const seeded = spawnSync(process.execPath, ["--import", "tsx", "scripts/directory-review-seed.ts"], { env: { ...env, REVIEW_EMAIL: "reviewer@kumi-review.test", REVIEW_PASSWORD: "review-password-123" }, encoding: "utf8" });
if (seeded.status !== 0) throw new Error(seeded.stderr.slice(-2000));
const seed = JSON.parse(seeded.stdout.trim().split("\n").pop()!) as { workspaceId: string };
server = spawn(process.execPath, ["--import", "tsx", "server/index.ts"], { env, stdio: "ignore" });
for (let i = 0; ; i++) {
  try {
    if ((await fetch(base + "/api/auth/status")).ok) break;
  } catch {
    // 还没起来
  }
  if (i > 300) throw new Error("服务没起来");
  await new Promise((r) => setTimeout(r, 200));
}
const login = await fetch(base + "/api/auth/login", { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ email: "reviewer@kumi-review.test", password: "review-password-123" }) });
const cookie = /kumi_session=[^;]+/.exec(login.headers.get("set-cookie") ?? "")![0];

async function token(): Promise<string> {
  const cb = "http://127.0.0.1:9999/callback";
  const cid = (await registerClient(base, { client_name: "Listing shots", redirect_uris: [cb] })).json.client_id;
  const { verifier, challenge } = pkce();
  const u = `${base}/oauth/authorize?` + new URLSearchParams({ response_type: "code", client_id: cid, redirect_uri: cb, code_challenge: challenge, code_challenge_method: "S256", state: "s", scope: "kumi:read kumi:run kumi:write", resource: base + "/mcp" });
  const r = await fetch(u, { redirect: "manual" });
  const req = new URL(r.headers.get("location")!, base).searchParams.get("req")!;
  const browser = /^([^;]+)/.exec(r.headers.get("set-cookie") ?? "")![1];
  const d = await (await fetch(`${base}/api/oauth/requests/${req}/decision`, { method: "POST", headers: { cookie: `${cookie}; ${browser}`, origin: base, "content-type": "application/json" }, body: JSON.stringify({ approve: true, workspaceId: seed.workspaceId, scopes: ["kumi:read", "kumi:run", "kumi:write"] }) })).json();
  const code = new URL(d.redirect).searchParams.get("code")!;
  return (await (await fetch(base + "/oauth/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: cb, client_id: cid, code_verifier: verifier, resource: base + "/mcp" }) })).json()).access_token;
}
const tok = await token();
const UI = { extensions: { "io.modelcontextprotocol/ui": { mimeTypes: ["text/html;profile=mcp-app"] } } };
const call = async (host: string, name: string, args: Record<string, unknown>) => (await rawModern(base, tok, "tools/call", { name, arguments: args }, { clientName: host, clientCaps: UI })).json.result;
const html = (await rawModern(base, tok, "resources/read", { uri: "ui://kumi/confirm.html" }, { clientName: "claude-ai", clientCaps: UI })).json.result.contents[0].text as string;
const oid = (await call("claude-ai", "kumi_resolve_entity", { text: "Performance Max – Trench", type: "campaign" })).structuredContent.data.candidates[0].oid;

const HOST = (width: number, hostName: string) => `<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0;padding:0;background:#fff}iframe{border:0;width:${width}px;height:120px;display:block}</style></head>
<body><iframe id="f" sandbox="allow-scripts"></iframe><script>
const f = document.getElementById("f");
const send = (m) => f.contentWindow.postMessage(m, "*");
window.addEventListener("message", async (e) => {
  if (e.source !== f.contentWindow) return;
  const m = e.data; if (!m || m.jsonrpc !== "2.0") return;
  if (m.method === "ui/initialize") return send({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: "2026-01-26", hostInfo: { name: "${hostName}", version: "1" }, hostCapabilities: { openLinks: {}, serverTools: {}, updateModelContext: { text: {} } }, hostContext: { theme: "light", locale: "en-US", displayMode: "inline", containerDimensions: { maxWidth: ${width} } } } });
  if (m.method === "ui/notifications/initialized") return send({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: window.__toolResult });
  if (m.method === "ui/notifications/size-changed") { if (m.params && m.params.height) f.style.height = Math.ceil(m.params.height) + "px"; return; }
  if (m.method === "tools/call") { const r = await window.kumiCall(m.params.name, m.params.arguments || {}); return send({ jsonrpc: "2.0", id: m.id, result: r }); }
  if (m.id !== undefined) send({ jsonrpc: "2.0", id: m.id, result: {} });
});
window.__start = (html, result) => { window.__toolResult = result; f.srcdoc = html; };
</script></body></html>`;

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
async function cardShot(name: string, host: string, width: number, scale: number, result: unknown, o: { click?: string } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height: 1000 }, deviceScaleFactor: scale, reducedMotion: "reduce" });
  const page = await ctx.newPage();
  await page.exposeFunction("kumiCall", (n: string, a: Record<string, unknown>) => call(host, n, a));
  await page.setContent(HOST(width, host));
  await page.evaluate(([h, r]) => (window as any).__start(h, r), [html, result] as const);
  const frame = page.frameLocator("#f");
  await frame.locator("section, [data-approval]").first().waitFor({ timeout: 15000 });
  if (o.click) {
    await frame.locator(o.click).click();
    await frame.locator("[data-card-outcome]").waitFor({ timeout: 20000 });
  }
  await page.waitForTimeout(800);
  await page.locator("#f").screenshot({ path: join(OUT, `${name}.png`) });
  await ctx.close();
  process.stderr.write(`✓ ${name}\n`);
}
// Claude：卡片只给「在 Kumi 里确认」
await cardShot("claude-1-budget-change", "claude-ai", 760, 2, await call("claude-ai", "kumi_run_action", { action: "set_daily_budget", object: oid, params: { amount: 150 } }));
await cardShot("claude-2-record-context", "claude-ai", 760, 2, await call("claude-ai", "kumi_record_context", { type: "Featured product", entries: [{ product: "Linen shirt", reason: "Summer preview; first 500 units in stock", start_date: "2026-11-01" }] }));
await cardShot("claude-3-weekly-report", "claude-ai", 760, 2, await call("claude-ai", "kumi_create_automation", { title: "Monday ROAS review", instruction: "Review last week's ROAS by campaign and send me the three worst campaigns with the likely reason.", schedule: { freq: "weekly", days: [1], time: "09:00" } }));
// ChatGPT：白名单宿主，卡片上直接允许；宽正好 706
await cardShot("chatgpt-1-budget-change", "chatgpt", 706, 1, await call("chatgpt", "kumi_run_action", { action: "set_daily_budget", object: oid, params: { amount: 150 } }));
await cardShot("chatgpt-2-after-allow", "chatgpt", 706, 1, await call("chatgpt", "kumi_record_context", { type: "Featured product", entries: [{ product: "Linen shirt", reason: "Summer preview; first 500 units in stock", start_date: "2026-11-01" }] }), { click: "[data-card-allow]" });
await cardShot("chatgpt-3-weekly-report", "chatgpt", 706, 1, await call("chatgpt", "kumi_create_automation", { title: "Monday ROAS review", instruction: "Review last week's ROAS by campaign and send me the three worst campaigns with the likely reason.", schedule: { freq: "weekly", days: [1], time: "09:00" } }));
await browser.close();
process.exit(0);
