// 「⋯ → 复制到其他工作空间」走查（server/integrations/copy.ts、CopyIntegrationDialog）：生产构建 + 随机端口 + 临时数据目录 +
// KUMI_SKIP_DOTENV=1（不碰 3008、不读 .env）+ 门槛种子（假 Meta 集成，所有者另有「规模 40」工作空间）。再建「演示 · Meta 投放盯盘」。
// 1280 与 420 各走一遍：打开 Meta 集成详情 → 底栏「⋯」→ 复制到其他工作空间 → 选目标 → 复制 → 看试连结果 → 切换过去查看。
// 量几何：对话框在视口内、页面没有横向滚动、结果文字没有被截断；键盘：Esc 能关、焦点回到「⋯」。截图放 WALK_OUT（默认 /tmp/kumi-copyint-walk）。
// 用法：先构建（npm run build），再 node --import tsx scripts/integration-copy-walkthrough.mjs
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { startScriptedModel } from "../tests/helpers/scripted-model.ts";
import { startGateFakePlatforms } from "./gate/fake-platforms.ts";
import { walkthroughEnv } from "./walkthrough-env.mjs";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SERVER_JS = resolve(process.env.KUMI_SERVER_JS || "dist/server.js");
if (!existsSync(SERVER_JS)) throw new Error(`找不到 ${SERVER_JS}：先构建`);
const out = process.env.WALK_OUT || "/tmp/kumi-copyint-walk";
mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const errors = [];
const notes = [];
const log = (s) => process.stderr.write(`[copy-walk] ${s}\n`);
const check = (cond, msg) => (cond ? notes.push("OK " + msg) : errors.push(msg));
const freePort = async () => {
  const s = createServer();
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  const p = s.address().port;
  await new Promise((r) => s.close(r));
  return p;
};
const runChild = (args, env) =>
  new Promise((res) => {
    const c = spawn(process.execPath, args, { env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    c.stdout.on("data", (d) => (stdout += d));
    c.stderr.on("data", (d) => (stderr += d));
    c.on("close", (status) => res({ status, stdout, stderr }));
  });
const lastJson = (r, what) => {
  const last = (r.stdout || "").trim().split("\n").at(-1) ?? "";
  if (r.status !== 0 || !last.startsWith("{")) throw new Error(`${what}失败：` + (r.stderr || r.stdout).slice(-2000));
  return JSON.parse(last);
};

const model = await startScriptedModel();
const platforms = await startGateFakePlatforms();
const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const dataDir = mkdtempSync(join(tmpdir(), "kumi-copyint-walk-"));
const EMAIL = "linxia@kumi-gate.test";
const PASSWORD = "copyint-walk-pass-1";
const env = walkthroughEnv({ HOST: "127.0.0.1", PORT: String(port), DATA_DIR: dataDir, COOKIE_SECURE: "false", KUMI_PUBLIC_TUNNEL: "0", KUMI_PUBLIC_URL: base, ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "127.0.0.1" });
const prep = lastJson(await runChild(["--import", "tsx", "scripts/gate-walk-setup.ts"], { ...env, GATE_WALK_MODE: "main", WALK_EMAIL: EMAIL, WALK_PASSWORD: PASSWORD, WALK_MODEL_BASE: model.base }), "准备（gate-walk-setup）");
const seed = lastJson(await runChild(["--import", "tsx", "scripts/gate/seed.ts"], { ...env, GATE_WORKSPACE: prep.workspaceId, GATE_OWNER: prep.userId, GATE_FAKE_URL: platforms.url }), "种门槛数据（gate/seed）");
const metaId = seed.integrations.meta;

const server = spawn(process.execPath, [SERVER_JS, "--production"], { env, stdio: ["ignore", "pipe", "pipe"] });
let logs = "";
server.stdout.on("data", (d) => (logs = (logs + d).slice(-60000)));
server.stderr.on("data", (d) => (logs = (logs + d).slice(-60000)));
const stop = async () => {
  server.kill();
  await platforms.close?.();
  await model.close?.();
};
try {
  for (let i = 0; i < 300 && !logs.includes(base); i++) await sleep(100);
  if (!logs.includes(base)) throw new Error("服务没起来：" + logs.slice(-2000));
  const login = await fetch(base + "/api/auth/login", { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ email: EMAIL, password: PASSWORD }) });
  const cookie = login.headers.get("set-cookie").split(";")[0];
  const api = async (method, path, body, ws = prep.workspaceId) => {
    const r = await fetch(base + "/api" + path, { method, headers: { "content-type": "application/json", origin: base, cookie, "x-workspace-id": ws }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    const text = await r.text();
    if (r.status >= 400) throw new Error(`${method} ${path} ${r.status} ${text.slice(0, 600)}`);
    return text ? JSON.parse(text) : null;
  };
  const demo = await api("POST", "/workspaces", { name: "演示 · Meta 投放盯盘" });
  const demoId = demo.id ?? demo.workspace?.id;
  log(`演示空间 ${demoId}；Meta 集成 ${metaId}`);

  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  for (const [label, width, height] of [["1280", 1280, 860], ["420", 420, 860]]) {
    const ctx = await browser.newContext({ viewport: { width, height }, locale: "zh-CN" });
    await ctx.addCookies([{ name: cookie.split("=")[0], value: cookie.split("=").slice(1).join("="), url: base }]);
    await ctx.addInitScript((w) => localStorage.setItem("kumi-workspace", w), prep.workspaceId);
    const page = await ctx.newPage();
    const pageErrors = [];
    page.on("pageerror", (e) => pageErrors.push(String(e)));
    await page.goto(`${base}/#/connections/integrations?id=${metaId}`);
    const more = page.locator("[data-integration-more]");
    await more.waitFor({ timeout: 20000 });
    await page.screenshot({ path: join(out, `${label}-0-drawer.png`) });
    // 键盘：Enter 打开菜单、选第一项
    await more.focus();
    await page.keyboard.press("Enter");
    await page.locator("[data-integration-copy]").waitFor();
    await page.screenshot({ path: join(out, `${label}-1-menu.png`) });
    await page.locator("[data-integration-copy]").click();
    const dialog = page.locator("[data-integration-copy-dialog]");
    await dialog.waitFor();
    // Esc 关掉、焦点回到「⋯」，再打开
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    check(await more.evaluate((el) => el === document.activeElement), `${label}：Esc 关闭后焦点回到「⋯」`);
    await more.click();
    await page.locator("[data-integration-copy]").click();
    await dialog.waitFor();
    const submit = page.locator("[data-integration-copy-submit]");
    // 有两个候选（规模 40、演示）：没选之前「复制」不能点
    check(await submit.isDisabled(), `${label}：没选目标前「复制」不可点`);
    await dialog.getByRole("combobox").click();
    await page.getByRole("option", { name: "演示 · Meta 投放盯盘" }).click();
    await page.getByRole("listbox").waitFor({ state: "detached" }).catch(() => {});
    await sleep(300);
    // 带走工作空间凭据：列出类别，勾选确认之前「复制」不可点
    const what = await page.locator("[data-integration-copy-what]").innerText();
    check(/会带走工作空间凭据：访问令牌/.test(what), `${label}：列出会带走的凭据类别：${what.split("\n")[1] ?? what}`);
    check(await submit.isDisabled(), `${label}：没勾选确认前「复制」不可点`);
    await sleep(400);
    await page.screenshot({ path: join(out, `${label}-2-dialog.png`) });
    await page.locator("[data-integration-copy-confirm]").click();
    check(!(await submit.isDisabled()), `${label}：勾选确认后可以复制`);
    await sleep(400); // 等颜色过渡结束再截图
    await page.screenshot({ path: join(out, `${label}-2b-confirmed.png`) });
    const geom = async (what) => {
      const g = await page.evaluate(() => {
        const d = document.querySelector("[data-integration-copy-dialog]").getBoundingClientRect();
        const clipped = [...document.querySelectorAll("[data-integration-copy-dialog] p, [data-integration-copy-dialog] li, [data-integration-copy-dialog] button")].filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.textContent.slice(0, 40));
        return { left: d.left, right: d.right, top: d.top, bottom: d.bottom, vw: innerWidth, vh: innerHeight, hscroll: document.scrollingElement.scrollWidth > innerWidth, clipped };
      });
      check(g.left >= 0 && g.right <= g.vw && g.top >= 0 && g.bottom <= g.vh, `${label}：${what}对话框在视口内（${Math.round(g.left)},${Math.round(g.top)}–${Math.round(g.right)},${Math.round(g.bottom)} / ${g.vw}×${g.vh}）`);
      check(!g.hscroll, `${label}：${what}没有横向滚动`);
      check(!g.clipped.length, `${label}：${what}文字没有被截断${g.clipped.length ? "：" + g.clipped.join(" | ") : ""}`);
    };
    await geom("选择时");
    const t0 = Date.now();
    await submit.click();
    // 复制中：按钮立即进入忙碌态
    check(await submit.isDisabled().catch(() => true), `${label}：点了「复制」立即进入忙碌态`);
    await page.locator("[data-integration-copy-result]").waitFor({ timeout: 30000 });
    notes.push(`${label}：复制 + 试连用时 ${Date.now() - t0} ms`);
    await page.screenshot({ path: join(out, `${label}-3-result.png`) });
    await geom("结果");
    const text = await page.locator("[data-integration-copy-result]").innerText();
    check(/连接正常/.test(text), `${label}：结果写明试连通过：${text.split("\n")[0]}`);
    check(!/meta-token-x1/.test(await page.content()), `${label}：页面里没有令牌`);
    if (label === "420") check(/（标识 meta-ads-gate-2）/.test(text), `${label}：第二次复制换了标识并说明：${text.replace(/\n/g, " / ")}`);
    await page.locator("[data-integration-copy-open]").click();
    await page.waitForFunction((w) => localStorage.getItem("kumi-workspace") === w, demoId, { timeout: 15000 });
    await page.waitForFunction((src) => /integrations\?id=int/.test(location.hash) && !location.hash.includes(src) && !!document.querySelector("[data-integration-more]") && !document.querySelector("[data-integration-copy-dialog]"), metaId, { timeout: 20000 }).catch(() => {});
    await sleep(800);
    await page.screenshot({ path: join(out, `${label}-4-target.png`) });
    check(/integrations\?id=int/.test(page.url()) && !page.url().includes(metaId) && (await page.locator("[data-integration-more]").count()) === 1, `${label}：切换到演示空间并打开复制出来的集成`);
    // 演示空间里只有自己是所有者的另一个空间（Martech、规模 40）：「⋯」仍在
    check(!pageErrors.length, `${label}：页面没有报错${pageErrors.length ? "：" + pageErrors.join(" | ") : ""}`);
    await ctx.close();
  }
  await browser.close();
  // 服务端：两边审计、目标集成可调
  const list = await api("GET", "/integrations/connections", undefined, demoId);
  check(Object.values(list).filter((c) => c.connected).length >= 2, "演示空间里两份副本都是已连接");
  check(!/meta-token-x1/.test(logs), "服务日志里没有令牌");
} catch (e) {
  errors.push("走查中断：" + (e?.stack || e));
} finally {
  await stop();
}
for (const n of notes) console.log(n);
for (const e of errors) console.log("FAIL " + e);
console.log(`截图：${out}`);
process.exit(errors.length ? 1 : 0);
