// 演示路径「+ → 新建本体 → 我想复盘 Meta 广告投放效果」的走查（2026-10-14 走查 P0-3）：默认目标是新建场景本体，不去改公共本体。
// 生产构建 + 脚本模型（tests/helpers/scripted-model.ts，照真实模型在走查里的调用顺序：start_build 不带 layer → get_ontology 不带 id →
// update_build_progress 不带 ontology）+ 门槛种子数据（scripts/gate-walk-setup.ts + scripts/gate/seed.ts：DTC 公共本体、假 Meta 等集成）；
// 随机端口、临时数据目录、KUMI_SKIP_DOTENV=1，不碰 3008、不读 .env。1280 / 420 截图。
// 查：会话的搭建目标是场景本体（layer scenario）；公共本体草稿的构建进度没有被这个会话写进去；get_ontology 的结果提示先建场景；
//     页头写「正在搭建场景本体…」；回答里没有 core / 工具名。
// 用法：先构建，再 KUMI_SERVER_JS=<server.js> node --import tsx scripts/walk-p0-ontology-walkthrough.mjs
// 环境变量：KUMI_SERVER_JS（默认 dist/server.js）、KUMI_CLIENT_DIR、CHROME_PATH、WALK_OUT（默认 /tmp/kumi-walkp0）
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
const CLIENT_DIR = process.env.KUMI_CLIENT_DIR ? resolve(process.env.KUMI_CLIENT_DIR) : "";
const out = process.env.WALK_OUT || "/tmp/kumi-walkp0";
mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const errors = [];
const notes = [];
const log = (s) => process.stderr.write(`[walk-p0] ${s}\n`);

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
const jsonOf = (s) => {
  try {
    const k = String(s).indexOf("{");
    return k < 0 ? null : JSON.parse(String(s).slice(k));
  } catch {
    return null;
  }
};

const model = await startScriptedModel();
const fake = await startGateFakePlatforms();
const EMAIL = "linxia@kumi-walkp0.test";
const PASSWORD = "walkp0-pass-1";
const dataDir = mkdtempSync(join(tmpdir(), "kumi-walkp0-"));
const baseEnv = walkthroughEnv({ DATA_DIR: dataDir, KUMI_SKIP_DOTENV: "1", ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "127.0.0.1", COOKIE_SECURE: "false" });
const prep = lastJson(await runChild(["--import", "tsx", "scripts/gate-walk-setup.ts"], { ...baseEnv, GATE_WALK_MODE: "main", WALK_EMAIL: EMAIL, WALK_PASSWORD: PASSWORD, WALK_MODEL_BASE: model.base }), "准备");
lastJson(await runChild(["--import", "tsx", "scripts/gate/seed.ts"], { ...baseEnv, GATE_WORKSPACE: prep.workspaceId, GATE_OWNER: prep.userId, GATE_FAKE_URL: fake.url }), "种门槛数据");

const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const proc = spawn(process.execPath, [SERVER_JS, "--production"], {
  env: walkthroughEnv({ ...baseEnv, HOST: "127.0.0.1", PORT: String(port), KUMI_PUBLIC_TUNNEL: "0", KUMI_PUBLIC_URL: base, ...(CLIENT_DIR ? { KUMI_CLIENT_DIR: CLIENT_DIR } : {}) }),
  stdio: ["ignore", "pipe", "pipe"],
});
let logs = "";
proc.stdout.on("data", (d) => (logs = (logs + d).slice(-40000)));
proc.stderr.on("data", (d) => (logs = (logs + d).slice(-40000)));
for (let i = 0; i < 300 && !logs.includes(base); i++) await sleep(100);
if (!logs.includes(base)) throw new Error("服务没起来：" + logs.slice(-2000));
const login = await fetch(base + "/api/auth/login", { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ email: EMAIL, password: PASSWORD }) });
const cookie = login.headers.get("set-cookie").split(";")[0];
const api = async (method, path, body) => {
  const r = await fetch(base + "/api" + path, { method, headers: { "content-type": "application/json", origin: base, cookie, "x-workspace-id": prep.workspaceId }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await r.text();
  if (r.status >= 400) throw new Error(`${method} ${path} ${r.status} ${text.slice(0, 600)}`);
  return text ? JSON.parse(text) : null;
};

// 脚本模型：照 3008 走查里真实模型的调用顺序（start_build 不带 layer、get_ontology / update_build_progress 不带本体）
const seen = { getOntology: null, progress: null, start: null };
model.setScript("kumi-walk", (i) => {
  if (!/Kumi/.test(i.system.slice(0, 4000)) || /标题|title/i.test(i.system.slice(0, 200))) return { text: "会话" };
  if (!i.lastUser.includes("复盘 Meta")) return { text: "好的。" };
  const n = i.toolResults.length;
  if (n === 0) return { text: "我先进入本体搭建。", calls: [{ id: "w1", name: "start_build", args: { kind: "ontology", name: "Meta 投放复盘" } }] };
  if (n === 1) {
    seen.start = jsonOf(i.toolResults.at(-1)?.content);
    return { text: "", calls: [{ id: "w2", name: "get_ontology", args: {} }] };
  }
  if (n === 2) {
    seen.getOntology = String(i.toolResults.at(-1)?.content ?? "");
    return { text: "", calls: [{ id: "w3", name: "update_build_progress", args: { step: 1, path: "template", name: "Meta 投放复盘", decisions: [{ id: "scope", title: "这套本体主要回答什么" }] } }] };
  }
  seen.progress = String(i.toolResults.at(-1)?.content ?? "");
  return { text: "这次新建一个场景本体「Meta 投放复盘」，在公共本体已有的 Meta 广告活动、每日花费上叠加。先定范围：你最想回答哪几个问题？" };
});

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const shot = async (page, name) => {
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(out, name + ".png") });
  notes.push(join(out, name + ".png"));
};
try {
  const coreBefore = await api("GET", "/ontology/core");
  const coreBuildBefore = JSON.stringify(coreBefore?.data?.draft?.build ?? coreBefore?.data?.build ?? null);
  for (const width of [1280, 420]) {
    const ctx = await browser.newContext({ viewport: { width, height: 860 }, locale: "zh-CN" });
    await ctx.addCookies([{ name: cookie.split("=")[0], value: cookie.split("=").slice(1).join("="), url: base }]);
    await ctx.addInitScript((w) => localStorage.setItem("kumi-workspace", w), prep.workspaceId);
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(`[${width}] 页面错误 ${e}`));
    await page.goto(base + "/#/");
    await page.locator("[data-composer]").waitFor();
    await page.locator("[data-composer-bar] button").first().click();
    await page.locator('[data-build-option="ontology"]').click();
    await page.locator("[data-composer]").fill("我想复盘 Meta 广告投放效果");
    await shot(page, `01-加号-新建本体-复盘Meta-${width}`);
    await page.keyboard.press("Enter");
    await page.waitForURL(/#\/c\//, { timeout: 15000 });
    const sid = page.url().split("#/c/")[1].split(/[?/]/)[0];
    for (let k = 0; k < 300; k++) {
      const s = await api("GET", `/sessions/${sid}`);
      if (!s.activeRun && s.messages?.some((m) => m.role === "assistant" && /场景本体/.test(typeof m.content === "string" ? m.content : ""))) break;
      await sleep(200);
    }
    await page.locator("[data-build-header]").waitFor({ timeout: 15000 }).catch(() => errors.push(`[${width}] 没有搭建页头`));
    await shot(page, `02-搭建中-页头与第一条回复-${width}`);
    const s = await api("GET", `/sessions/${sid}`);
    const build = s.build ?? s.session?.build;
    const header = await page.locator("[data-build-header]").first().innerText().catch(() => "");
    notes.push(`[${width}] 会话搭建目标 ${JSON.stringify(build?.target)}；页头「${header.replace(/\s+/g, " ")}」`);
    if (build?.target?.layer !== "scenario") errors.push(`[${width}] 搭建目标不是场景本体：${JSON.stringify(build?.target)}`);
    if (!/场景本体/.test(header)) errors.push(`[${width}] 页头没写场景本体：${header}`);
    if (seen.getOntology && !/create_scenario|场景/.test(seen.getOntology)) errors.push(`[${width}] get_ontology 的结果没提示先建场景：${seen.getOntology.slice(0, 300)}`);
    const text = (s.messages ?? []).filter((m) => m.role === "assistant").map((m) => (typeof m.content === "string" ? m.content : "")).join("\n");
    if (/\bcore\b|compute_metric|update_build_progress/.test(text)) errors.push(`[${width}] 回答里露出实现细节：${text.slice(0, 200)}`);
    const geo = await page.evaluate(() => document.scrollingElement.scrollWidth > document.scrollingElement.clientWidth + 1);
    if (geo) errors.push(`[${width}] 页面横向溢出`);
    await ctx.close();
  }
  const coreAfter = await api("GET", "/ontology/core");
  const coreBuildAfter = JSON.stringify(coreAfter?.data?.draft?.build ?? coreAfter?.data?.build ?? null);
  notes.push(`公共本体草稿的构建进度：之前 ${coreBuildBefore.slice(0, 200)}；之后 ${coreBuildAfter.slice(0, 200)}`);
  if (coreBuildAfter !== coreBuildBefore) errors.push("公共本体草稿的构建进度被搭建场景的会话改了");
  notes.push(`update_build_progress 结果：${(seen.progress ?? "").slice(0, 300)}`);
} catch (e) {
  errors.push("走查中断：" + (e?.stack || e));
} finally {
  await browser.close().catch(() => {});
  proc.kill();
  await model.close?.();
  await fake.close?.();
}
for (const n of notes) console.log("NOTE " + n);
for (const e of errors) console.log("FAIL " + e);
console.log(errors.length ? `走查有 ${errors.length} 处问题` : "走查通过");
process.exit(errors.length ? 1 : 0);
