// 营销起步模板里的 Ptengine（走 MCP）：模板对话框「需要的平台」这一行的几种状态，三语 × 420 / 1280 宽截图 + 几何检查（不遮挡、不溢出）。
//   S1 没有 Ptengine 的 MCP 连接 →「没有集成」+「交给 Kumi 接入」（点它进接入 MCP 的搭建、预填官方地址）；
//   S2 接上了（假 Ptengine MCP，连接测试拿到工具清单）、缺站点 →「缺设置」+ 就地「从账号里选」站点（列表来自 List-Profiles）；
//   S3 选好站点 →「已接通」，可以起步。
// OAuth 连接还没授权的「未连接」状态要真的 OAuth 令牌才造得出来，由 tests/ontology-ptengine.test.ts 覆盖。
// 用法：npm run build && node --import tsx scripts/ptengine-template-walkthrough.mjs（环境变量：CHROME_PATH、PT_WALK_OUT）
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { walkthroughEnv } from "./walkthrough-env.mjs";
import { startFakePtengine, seedPtRows } from "../tests/helpers/fake-ptengine-mcp.ts";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
if (!existsSync("dist/server.js")) throw new Error("先运行 npm run build");
const out = process.env.PT_WALK_OUT || join("/tmp/kumi-ptengine-walkthrough", new Date().toISOString().replace(/[:.]/g, "-"));
mkdirSync(out, { recursive: true });

const pt = await startFakePtengine();
seedPtRows(pt, "2026-10-01", 14);
const probe = createServer();
await new Promise((r) => probe.listen(0, "127.0.0.1", r));
const port = probe.address().port;
await new Promise((r) => probe.close(r));
const base = `http://127.0.0.1:${port}`;
const env = walkthroughEnv({ HOST: "127.0.0.1", PORT: String(port), DATA_DIR: mkdtempSync(join(tmpdir(), "kumi-pt-walk-")), COOKIE_SECURE: "false", KUMI_PUBLIC_TUNNEL: "0", KUMI_PUBLIC_URL: base, ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "127.0.0.1" });
const server = spawn(process.execPath, ["dist/server.js", "--production"], { env, stdio: ["ignore", "pipe", "pipe"] });
let logs = "";
server.stdout.on("data", (d) => (logs += d));
server.stderr.on("data", (d) => (logs += d));
for (let i = 0; i < 300 && !logs.includes(base); i++) await new Promise((r) => setTimeout(r, 100));

const errors = [];
let shots = 0;
let browser;
try {
  const setup = await fetch(base + "/api/auth/setup", { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ name: "所有者", email: "owner@example.com", password: "pt-walk-pass-1" }) });
  if (!setup.ok) throw new Error("建所有者失败：" + (await setup.text()));
  const cookie = setup.headers.get("set-cookie").split(";")[0];
  const ws = (await (await fetch(base + "/api/bootstrap", { headers: { cookie, origin: base } })).json()).workspace.id;
  const api = async (method, path, body) => {
    const r = await fetch(base + "/api" + path, { method, headers: { "content-type": "application/json", origin: base, cookie, "x-workspace-id": ws }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text();
    if (r.status >= 300) throw new Error(`${method} ${path} → ${r.status} ${text.slice(0, 300)}`);
    return text ? JSON.parse(text) : null;
  };

  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await ctx.addCookies([{ name: cookie.split("=")[0], value: cookie.split("=").slice(1).join("="), url: base }]);
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(`[页面错误] ${e}`));
  const dialog = page.locator("[data-ontology-template-dialog]");
  const row = page.locator('[data-ontology-template-platform="ptengine"]');

  const open = async (lang, template) => {
    if (!page.url().startsWith(base)) await page.goto(base + "/");
    await page.evaluate(async (l) => {
      await fetch("/api/auth/locale", { method: "PATCH", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ locale: l }) });
      localStorage.setItem("kumi-locale", l);
    }, lang);
    await page.goto(base + "/#/ontology");
    await page.reload();
    await page.locator("[data-ontology-start]").first().click();
    await dialog.waitFor({ timeout: 15000 });
    await page.locator(`[data-ontology-template="${template}"]`).click();
    await row.waitFor({ timeout: 15000 });
  };
  /** 几何：这一行与里面的按钮、状态标签都在对话框里，不被裁掉、不重叠 */
  const geometry = async (label) => {
    const r = await row.evaluate((el) => {
      const box = (e) => e.getBoundingClientRect();
      const d = box(el.closest("[data-ontology-template-dialog]"));
      const parts = [...el.querySelectorAll("button, [data-status-pill], span")].filter((e) => e.offsetParent !== null).map((e) => ({ t: (e.textContent || "").trim().slice(0, 20), b: box(e) }));
      const outside = parts.filter((p) => p.b.width && (p.b.left < d.left - 1 || p.b.right > d.right + 1)).map((p) => p.t);
      const btns = [...el.querySelectorAll("button")].map((e) => box(e));
      const overlap = btns.some((a, i) => btns.some((b, j) => i < j && a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom));
      const clipped = [...el.querySelectorAll("button")].filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => (e.textContent || "").trim());
      return { outside, overlap, clipped };
    });
    if (r.outside.length) errors.push(`[${label}] 超出对话框：${r.outside.join("、")}`);
    if (r.overlap) errors.push(`[${label}] 按钮重叠`);
    if (r.clipped.length) errors.push(`[${label}] 按钮文字被截断：${r.clipped.join("、")}`);
  };
  const capture = async (lang, name, template = "b2b") => {
    for (const w of [1280, 420]) {
      await page.setViewportSize({ width: w, height: w === 420 ? 900 : 800 });
      await open(lang, template);
      await row.scrollIntoViewIfNeeded();
      await page.waitForTimeout(250);
      await geometry(`${lang} ${name} ${w}`);
      if (lang === "en") {
        const text = await row.innerText();
        if (/[一-鿿]/.test(text)) errors.push(`[en ${name}] 这一行有中文：${text}`);
      }
      await page.screenshot({ path: join(out, `${String(++shots).padStart(2, "0")}-${lang}-${name}-${w}.png`) });
    }
  };
  const status = async () => row.getAttribute("data-ontology-template-status");

  // S1：没有 MCP 连接
  for (const lang of ["zh", "en", "ja"]) await capture(lang, "S1-没有集成");
  await page.setViewportSize({ width: 1280, height: 800 });
  await open("zh", "b2b");
  if ((await status()) !== "missing_integration") errors.push(`[S1] 状态 ${await status()}`);
  if (!(await row.locator('[data-ontology-next="build_mcp"]').count())) errors.push("[S1] 没有「交给 Kumi 接入」");
  await row.locator('[data-ontology-next="build_mcp"]').click();
  await page.waitForTimeout(800);
  const draft = await page.locator("textarea").first().inputValue().catch(() => "");
  if (!/mcp\.ptengine\.com/.test(draft)) errors.push(`[S1] 接入 MCP 的预填没有官方地址：${draft.slice(0, 120)}`);
  await page.screenshot({ path: join(out, `${String(++shots).padStart(2, "0")}-zh-S1-点交给Kumi接入-1280.png`) });

  // S2：接上假 Ptengine（不用认证），连接测试
  const mcp = await api("POST", "/resources", { kind: "mcp", name: "Ptengine", data: { url: pt.url, transport: "streamable-http", auth: "none", headers: {}, enabledTools: [], approval: false } });
  await api("POST", `/mcp/${mcp.id}/discover`);
  for (const lang of ["zh", "en", "ja"]) await capture(lang, "S2-缺设置");
  await page.setViewportSize({ width: 1280, height: 800 });
  await open("zh", "b2b");
  if ((await status()) !== "missing_settings") errors.push(`[S2] 状态 ${await status()}`);
  await row.locator('[data-ontology-setting-pick="ptengine_profile_id"]').click();
  await row.locator('[data-ontology-setting-options="ptengine_profile_id"]').waitFor({ timeout: 15000 });
  await page.screenshot({ path: join(out, `${String(++shots).padStart(2, "0")}-zh-S2-站点列表-1280.png`) });
  // S3：选好站点 → 已接通
  await row.locator('[data-ontology-setting-options="ptengine_profile_id"]').click();
  await page.getByRole("option", { name: /Kumi 旗舰站/ }).first().click();
  await page.waitForTimeout(300);
  if ((await status()) !== "ready") errors.push(`[S3] 选了站点后状态 ${await status()}`);
  for (const w of [1280, 420]) {
    await page.setViewportSize({ width: w, height: w === 420 ? 900 : 800 });
    await row.scrollIntoViewIfNeeded();
    await geometry(`zh S3 ${w}`);
    await page.screenshot({ path: join(out, `${String(++shots).padStart(2, "0")}-zh-S3-已接通-${w}.png`) });
  }
  await page.keyboard.press("Escape");

} catch (e) {
  errors.push("[中断] " + (e?.stack ?? e));
} finally {
  await browser?.close();
  server.kill("SIGTERM");
  await pt.close();
}
console.log(`截图 ${shots} 张：${out}`);
if (errors.length) {
  console.log("问题：\n" + errors.join("\n"));
  process.exit(1);
}
console.log("全部通过");
