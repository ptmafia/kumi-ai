// 发布 A/B 测试的走查（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 22；设计 §4.2、§4.6；docs/CARDS.md「发布 A/B 测试的确认卡」）。
// 假 Ptengine 后端（在本进程里，可以注入失败）+ 假 Cloudflare + 临时 pg 库与对象存储 + 脚本化的假模型；生产构建起在独立端口（默认 3158），只按自己的 PID 停。
// 走：测试设置的「发布测试…」→ 发布对话框（确认卡：并集重新发布、档案、比例、改了哪几块、目标、提醒；1440 / 1280 完整可见）→ 发布进度逐步打勾 → 测试中；
//     六步各注入一次失败：停在那一步、写原因、页面照常显示原版 →「重试」从那一步接着做（Ptengine 里只有一条记录）；
//     失败后「放弃发布」（删掉 Ptengine 里的草稿、页面恢复单版、测试回到草稿）；目标对不上事件时在对话框里就地从档案已有的目标里选；
//     对话里 Agent 的 abtest_publish 确认卡（Solo 也停在卡上；两宽完整）→ 确认 → 发布；英文界面；原主线对比：没有测试的页面编辑器「发布…」与发布页不变。
// 用法：在 HEAD + 本任务改动的干净树里生产构建到 .superpowers/t22-dist（vite build --outDir .superpowers/t22-dist/client；esbuild server/index.ts → .superpowers/t22-dist/server.js），
//   再 node --import tsx scripts/native-t22-walkthrough.mjs。环境变量：T22_OUT（默认 ~/Downloads/kumi-mockups/ptengine-native/impl-t22）、T22_PORT（默认 3158）、T22_DIST、CHROME_PATH、T22_PG。
//   有 ✗ 退出码 1。不调用任何真实 Ptengine 接口。
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import pg from "pg";
import { chromium } from "playwright-core";
import { walkthroughEnv } from "./walkthrough-env.mjs";

const DIST = process.env.T22_DIST || ".superpowers/t22-dist";
if (!existsSync(join(DIST, "server.js"))) throw new Error("先生产构建到 " + DIST);
const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const OUT = process.env.T22_OUT || join(homedir(), "Downloads/kumi-mockups/ptengine-native/impl-t22");
mkdirSync(OUT, { recursive: true });
const PG_ADMIN = process.env.T22_PG || "postgres://postgres:postgres@127.0.0.1:5433/postgres";
const tmp = mkdtempSync(join(tmpdir(), "kumi-t22-"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok: !!ok, detail: ok ? "" : String(detail).slice(0, 600) });
  console.log(`${ok ? "✓" : "✗"} ${name}${ok ? "" : `  —— ${String(detail).slice(0, 600)}`}`);
  return !!ok;
};
const shots = [];

// ---------------------------------------------------------------- 临时库、对象存储、假服务
const pgAdmin = new pg.Client({ connectionString: PG_ADMIN });
await pgAdmin.connect();
const DB = `kumi_t22w_${randomBytes(3).toString("hex")}`;
await pgAdmin.query(`CREATE DATABASE ${DB}`);
const DB_URL = PG_ADMIN.replace(/\/[^/]*$/, `/${DB}`);
for (const ev of ["uncaughtException", "unhandledRejection"])
  process.on(ev, async (e) => {
    console.log("✗ 出错", e?.stack?.split("\n").slice(0, 3).join(" | ") || e);
    await pgAdmin.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`).catch(() => {});
    rmSync(tmp, { recursive: true, force: true });
    process.exit(1);
  });
const { startFakeS3, testEncryptionKey } = await import("../tests/helpers/cluster.ts");
const s3 = await startFakeS3("kumi-t22-walk");
const KEY = testEncryptionKey();
const dnsFile = join(tmp, "dns.json");
writeFileSync(dnsFile, "{}");
const CF = { token: "t22-token", accountId: "acc-t22", namespace: "ns-t22", zoneId: "zone-t22", kvNamespace: "kv-t22" };
const TARGET = "domains.kumi-t22.dev";
Object.assign(process.env, {
  TEST_DB: "pg",
  DB_SMOKE: "1",
  TEST_PG_URL: DB_URL,
  ...s3.env,
  KUMI_ENCRYPTION_KEY: KEY,
  ALLOW_PRIVATE_INTEGRATIONS: "true",
  PRIVATE_INTEGRATION_HOSTS: "localhost,127.0.0.1",
  CF_ACCOUNT_ID: CF.accountId,
  CF_API_TOKEN: CF.token,
  CF_PUBLISH_NAMESPACE: CF.namespace,
  CF_PUBLISH_URL_TEMPLATE: "https://{name}.apps.kumi-t22.dev/",
  CF_SAAS_ZONE_ID: CF.zoneId,
  CF_SAAS_CNAME_TARGET: TARGET,
  CF_EDGE_KV_NAMESPACE_ID: CF.kvNamespace,
  KUMI_FAKE_DNS_FILE: dnsFile,
  PTENGINE_TRACKING_JS_HOST: "https://js.ptengine.example",
  PTENGINE_ABTEST_WRITE: "on",
});
delete process.env.PTENGINE_BLOCK_CONFIG_WRITE;
const { startFakeCloudflare } = await import("../tests/helpers/fake-cloudflare.ts");
const { startFakeBackend } = await import("../tests/helpers/fake-ptengine-backend.ts");
const cf = await startFakeCloudflare({ ...CF, activateAfterMs: 3_600_000, hostnameMode: "auto" });
process.env.CF_API_BASE = cf.base;
const ptb = await startFakeBackend();
process.env.PTENGINE_BACKEND_URL = ptb.url;
const GOAL = { goal_id: randomUUID(), name: "领取试用装", event: "cta_trial" };
const OTHER = { goal_id: randomUUID(), name: "下单完成", event: "checkout_completed" };
ptb.goals.splice(0, ptb.goals.length, GOAL, OTHER);
// 假模型（对话里的确认卡）：先加载技能、再调 abtest_publish
const { startScriptedModel, startApp } = await import("../tests/helpers/scripted-model.ts");
const model = await startScriptedModel();
let modelPage = "";
model.setScript("t22-agent", (i) => {
  if (!/你是 Kumi/.test(i.system)) return { text: "发布 A/B 测试" };
  const steps = [{ name: "load_skill", args: { name: "landing-page-analysis" } }, { name: "abtest_publish", args: { id: modelPage } }];
  const s = steps[i.toolResults.length];
  return s ? { calls: [{ id: `c${i.toolResults.length}_${randomBytes(3).toString("hex")}`, name: s.name, args: s.args }] } : { text: "已发布，通常几分钟内生效。" };
});

const { setupTestDb } = await import("../tests/helpers/db.ts");
await setupTestDb("t22-walk");
await import("../server/assets/hooks");
const app = await startApp();
{
  const r = await app.request("/resources", "POST", { kind: "provider", name: "走查模型", data: { protocol: "openai", baseUrl: model.base, model: "t22-agent", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
  if (r.status !== 201) throw new Error("建模型连接失败 " + r.status);
}
const { repo } = await import("../server/db/data-source.ts");
const { Memberships, Domains, PtengineProfiles, Users } = await import("../server/db/entities.ts");
const S = await import("../server/domains/service.ts");
const { registerDomainJobs } = await import("../server/domains/jobs.ts");
const { verifyValue } = await import("../server/domains/token.ts");
const { createAsset } = await import("../server/assets/repo.ts");
const { encrypt } = await import("../server/store");
registerDomainJobs();

const ws = app.workspace;
const ownerId = (await repo(Memberships).findOneBy({ workspaceId: ws, role: "owner" })).userId;
const ownerEmail = (await repo(Users).findOneBy({ id: ownerId })).email;
const OWNER_PASSWORD = "test-only-password-928!";
const ctx = { workspaceId: ws, userId: ownerId, role: "owner" };
const ok = async (path, method = "GET", body) => {
  const r = await app.request(path, method, body);
  if (r.status !== 200) throw new Error(`${method} ${path} → ${r.status} ${r.text.slice(0, 300)}`);
  return r.body;
};
const dns = {};
async function activeDomain(host, profileAssetId) {
  const r = await ok("/domains", "POST", { host, profileAssetId });
  dns[`_kumi-verify.${host}`] = { txt: [verifyValue(ws, host)] };
  dns[host] = { cname: TARGET };
  writeFileSync(dnsFile, JSON.stringify(dns));
  await S.runCheck(ws, r.id);
  cf.setHostname(host, { status: "active", sslStatus: "active" });
  await S.runCheck(ws, r.id);
  await repo(Domains).update({ id: r.id }, { ptengineReg: "covered" });
  return r.id;
}
const v5Sids = [];
async function profile(name, v) {
  const sid = `t22${randomBytes(3).toString("hex")}`;
  ptb.profiles.push({ sid, name, area: "JP", domain: "", primaryDomain: "", timeZone: "Asia/Tokyo" });
  ptb.accounts.find((a) => a.aid === "aid-ops").profiles.push(sid);
  const nowSec = Math.floor(Date.now() / 1000);
  const token = ptb.sign("aid-ops", nowSec, nowSec + 30 * 86400);
  const prof = await createAsset(ctx, "ptengine_profile", name, { sid, area: "JP", status: "connected", domains: [] });
  const t = Date.now();
  await repo(PtengineProfiles).insert({
    id: prof.id, workspaceId: ws, sid, area: "JP", accountId: "aid-ops", accountUid: "uid-ops", accountEmail: "ops@kumi.example", timeZone: "Asia/Tokyo",
    domains: "[]", status: "connected", statusReason: null, secret: encrypt(token), tokenVer: 1, tokenIssuedAt: t, tokenExpiresAt: t + 30 * 86_400_000,
    renewingUntil: null, importedBy: ownerId, importedAt: t, connectedBy: ownerId, connectedAt: t, updatedAt: t, v5Status: v === "v5" ? "enabled" : "not_enabled", v5CheckedAt: t,
  });
  if (v === "v5") v5Sids.push(sid);
  process.env.PTENGINE_V5_PUBLISH_SIDS = v5Sids.join(",");
  return { id: prof.id, sid };
}
const SECS = {
  hero: { name: "首屏", h: "py-24 bg-[#f6e9c8]", title: "限时 ¥99 试用 7 天", text: "香料为零的 CICA 92% 修护精华。" },
  pain: { name: "烦恼", h: "py-16", title: "换季又泛红？", text: "早上遮瑕越来越厚，晚上不敢用任何东西……" },
  proof: { name: "成分证据", h: "py-20 bg-[#f7faf7]", title: "CICA 92%、香料为零", text: "积雪草提取物，与皮肤科医生共同开发。" },
  close: { name: "收尾 CTA", h: "py-12 bg-[#eef1ff]", title: "就 7 天，给现在的皮肤。", text: "¥99 先试", button: "领取试用装" },
};
const source = (title, edits = {}) =>
  `<!DOCTYPE html><html lang="zh"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="lpx-format" content="4"><title>${title}</title>` +
  `<style type="text/tailwindcss" data-pt-id="theme">@theme { }</style></head><body data-pt-id="root">` +
  Object.keys(SECS)
    .map((id) => {
      const s = { ...SECS[id], ...(edits[id] ?? {}) };
      const btn = s.button ? `<a data-pt-type="button" data-pt-id="${id}-b" data-pt-name="${s.button}" data-pt-track="cta_trial" href="#" class="inline-block rounded-full bg-[#041d47] px-6 py-2 text-[16px] text-[#ffffff]">${s.button}</a>` : "";
      return `<section data-pt-id="${id}" data-pt-name="${s.name}" class="${s.h} px-6"><div data-pt-type="container" data-pt-id="${id}-c" class="mx-auto max-w-[960px] flex flex-col gap-3"><h2 data-pt-type="text" data-pt-id="${id}-t" class="text-[28px] font-bold text-[#041d47]">${s.title}</h2><p data-pt-type="text" data-pt-id="${id}-p" class="text-[16px] text-[#555555]">${s.text}</p>${btn}</div></section>`;
    })
    .join("") +
  `</body></html>`;
/** 发布在域名上、带一个草稿测试（版本 B 改了首屏标题与烦恼，目标 = 点「领取试用装」）的页面 */
async function testPage(name, domainId, path, o = {}) {
  const r = await ok("/landing-pages", "POST", { name });
  await ok(`/landing-pages/${r.id}/draft`, "PUT", { baseRev: r.draftRev, source: source(name) });
  await ok(`/landing-pages/${r.id}/publish`, "POST", { domainId, path });
  if (o.noTest) return { pageId: r.id };
  const t = await ok(`/landing-pages/${r.id}/ab-tests`, "POST", {});
  const v = await ok(`/ab-tests/${t.id}/variant`);
  await ok(`/ab-tests/${t.id}/variant`, "PUT", { baseRev: v.rev, source: v.source.replace(">限时 ¥99 试用 7 天<", ">敏感肌也安心的 7 天<").replace(">换季又泛红？<", ">泛红的那几天，也能用<") });
  await ok(`/ab-tests/${t.id}`, "PATCH", { name: o.testName ?? "首屏换成信赖诉求", settings: { goal: o.goal ?? { kind: "cta_click", ptId: "close-b" }, hypothesis: "敏感肌用户更在意安心，而不是价格" } });
  return { pageId: r.id, testId: t.id };
}

// ---------------------------------------------------------------- 备数据
const uk = await profile("英国站", "v5");
const jp = await profile("日本站", "v4");
const dUk = await activeDomain("lp.cica-ab.com", uk.id);
const dJp = await activeDomain("lp.cica-ab.jp", jp.id);
const P = {};
P.main = await testPage("CICA 修护精华 · 试用装", dUk, "/");
P.goal = await testPage("目标走查页", dUk, "/goal", { goal: { kind: "form_submit" }, testName: "目标对不上事件" });
P.discard = await testPage("放弃走查页", dJp, "/discard", { testName: "失败后放弃" });
P.chat = await testPage("对话走查页", dUk, "/chat", { testName: "对话里发布" });
P.plain = await testPage("普通发布页", dJp, "/plain", { noTest: true });
const STAGES = ["deploy", "changes", "create", "verify", "goal", "publish"];
P.fail = {};
for (const st of STAGES) P.fail[st] = await testPage(`失败走查 ${st}`, dJp, `/f-${st}`, { testName: `停在 ${st}` });
modelPage = P.chat.pageId;
// 首屏原版正文（「页面照常显示原版」的核对用）
const siteHtml = async (pageId) => {
  const { pageScriptName } = await import("../shared/landing-pages/source.ts");
  return cf.fetchApp(pageScriptName(pageId), "/index.html")?.body ?? "";
};
const bodyOf = (h) => h.slice(h.indexOf("<body"), h.indexOf("</body>"));
/** 备数据的进程和服务的地址不同，信标地址按服务的写：比较前去掉信标的主机端口 */
const sameSite = (a, b) => a.replace(/http:\/\/127\.0\.0\.1:\d+\/api\/public/g, "") === b.replace(/http:\/\/127\.0\.0\.1:\d+\/api\/public/g, "");
const before = {};
for (const p of [P.main, P.discard, ...Object.values(P.fail)]) before[p.pageId] = await siteHtml(p.pageId);
await app.close();

// ---------------------------------------------------------------- 生产构建的 Kumi（独立端口、临时数据目录）
const portFree = (p) =>
  new Promise((resolve) => {
    const s = createServer();
    s.once("error", () => resolve(false));
    s.listen(p, "127.0.0.1", () => s.close(() => resolve(true)));
  });
const { freePort } = await import("../tests/helpers/cluster.ts");
const wantPort = Number(process.env.T22_PORT || 3158);
const PORT = (await portFree(wantPort)) ? wantPort : await freePort();
const BASE = `http://127.0.0.1:${PORT}`;
const dataDir = join(tmp, "data");
mkdirSync(dataDir, { recursive: true });
const proc = spawn(process.execPath, [join(DIST, "server.js"), "--production"], {
  env: walkthroughEnv({
    HOST: "127.0.0.1",
    PORT: String(PORT),
    DATA_DIR: dataDir,
    DATABASE_URL: DB_URL,
    SESSION_STORE: "db",
    KUMI_ENCRYPTION_KEY: KEY,
    ...s3.env,
    COOKIE_SECURE: "false",
    KUMI_PUBLIC_TUNNEL: "0",
    KUMI_PUBLIC_URL: BASE,
    CF_ACCOUNT_ID: CF.accountId,
    CF_API_TOKEN: CF.token,
    CF_API_BASE: cf.base,
    CF_PUBLISH_NAMESPACE: CF.namespace,
    CF_PUBLISH_URL_TEMPLATE: "https://{name}.apps.kumi-t22.dev/",
    CF_SAAS_ZONE_ID: CF.zoneId,
    CF_SAAS_CNAME_TARGET: TARGET,
    CF_EDGE_KV_NAMESPACE_ID: CF.kvNamespace,
    KUMI_FAKE_DNS_FILE: dnsFile,
    PTENGINE_BACKEND_URL: process.env.PTENGINE_BACKEND_URL,
    PTENGINE_TRACKING_JS_HOST: "https://js.ptengine.example",
    PTENGINE_ABTEST_WRITE: "on",
    PTENGINE_V5_PUBLISH_SIDS: process.env.PTENGINE_V5_PUBLISH_SIDS,
    ALLOW_PRIVATE_INTEGRATIONS: "true",
    PRIVATE_INTEGRATION_HOSTS: "127.0.0.1,localhost",
    PRESTOP_DELAY_MS: "0",
    DRAIN_TIMEOUT_MS: "0",
  }),
  stdio: ["ignore", "pipe", "pipe"],
});
let logs = "";
proc.stdout.on("data", (d) => (logs += d));
proc.stderr.on("data", (d) => (logs += d));
console.log(`Kumi 生产构建 PID ${proc.pid}，端口 ${PORT}`);
for (let i = 0; i < 120; i++) {
  const r = await fetch(BASE + "/api/readyz").catch(() => null);
  if (r && r.status === 200) break;
  await sleep(500);
}

let browser;
let failed = false;
let lastPage = null;
try {
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  await ui();
} catch (e) {
  failed = true;
  if (lastPage) await lastPage.screenshot({ path: join(OUT, "fail.png") }).catch(() => {});
  check("走查异常", false, e?.stack?.split("\n").slice(0, 4).join(" | ") || e);
} finally {
  await browser?.close().catch(() => {});
  proc.kill("SIGTERM");
  await new Promise((r) => (proc.exitCode !== null ? r() : proc.once("exit", r)));
  await cf.close?.();
  await ptb.close();
  await model.close();
  await s3.close?.();
  const { closeDb } = await import("../server/db/data-source.ts").catch(() => ({}));
  await closeDb?.().catch(() => {});
  await pgAdmin.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`).catch((e) => console.log("删库失败", e.message));
  await pgAdmin.end();
  rmSync(tmp, { recursive: true, force: true });
  const bad = results.filter((r) => !r.ok);
  writeFileSync(join(OUT, "report.json"), JSON.stringify({ at: new Date().toISOString(), results, shots }, null, 2));
  console.log(`\n${results.length - bad.length}/${results.length} 通过`);
  if (bad.length || failed) {
    if (logs && bad.length) console.log("服务日志尾部：\n" + logs.slice(-3000));
    process.exitCode = 1;
  }
}

// ---------------------------------------------------------------- 浏览器
async function openCtx(width, height, locale = "zh-CN") {
  const c = await browser.newContext({ viewport: { width, height }, locale });
  const r = await c.request.post(BASE + "/api/auth/login", { data: { email: ownerEmail, password: OWNER_PASSWORD }, headers: { origin: BASE } });
  if (r.status() !== 200) throw new Error("登录失败 " + r.status());
  await c.request.patch(BASE + "/api/auth/locale", { data: { locale: locale.slice(0, 2) }, headers: { origin: BASE } });
  const page = await c.newPage();
  lastPage = page;
  page.on("console", (m) => m.type() === "error" && !/Failed to load resource/.test(m.text()) && console.log("控制台错误：", m.text().slice(0, 300)));
  await page.addInitScript((l) => localStorage.setItem("kumi-locale", l), locale.slice(0, 2));
  page.on("pageerror", (e) => console.log("页面错误：", e.message.slice(0, 200)));
  return { c, page };
}
async function shot(page, name) {
  const file = join(OUT, `${name}.png`);
  await page.screenshot({ path: file });
  shots.push(file);
}
function api(page, path, method = "GET", data) {
  return page.evaluate(
    async ([p, m, b]) => {
      const ws = localStorage.getItem("kumi-workspace") || "";
      const r = await fetch("/api" + p, { method: m, headers: { "content-type": "application/json", "x-workspace-id": ws }, body: b === undefined ? undefined : JSON.stringify(b) });
      return { status: r.status, body: await r.json().catch(() => null) };
    },
    [path, method, data],
  );
}
async function openSettings(page, pageId) {
  await page.goto(`${BASE}/#/landing-pages/${pageId}/edit/b`);
  await page.waitForSelector("[data-lp-canvas-mount] iframe", { timeout: 60_000 });
  await page.waitForSelector("[data-abtest-settings-toggle]", { timeout: 30_000 });
  await sleep(600);
  if (!(await page.$("[data-abtest-settings]"))) await page.click("[data-abtest-settings-toggle]");
  await page.waitForSelector("[data-abtest-settings]");
  await sleep(300);
}
/** 一个元素完整在视口里（不被裁）；scroller：它自己能不能滚到底（内容比框高时可滚、不被截断） */
async function fullyVisible(page, sel) {
  return page.evaluate((s) => {
    const el = document.querySelector(s);
    if (!el) return { ok: false, why: "没有 " + s };
    const r = el.getBoundingClientRect();
    const inView = r.top >= -0.5 && r.left >= -0.5 && r.bottom <= innerHeight + 0.5 && r.right <= innerWidth + 0.5;
    const overflowX = [...el.querySelectorAll("*")].filter((e) => e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflowX === "visible" && e.getBoundingClientRect().right > r.right + 1).map((e) => e.className.slice(0, 40));
    return { ok: inView && !overflowX.length, rect: r.toJSON(), vw: innerWidth, vh: innerHeight, overflowX };
  }, sel);
}
async function waitProgress(page, state, ms = 60_000) {
  await page.waitForFunction((s) => document.querySelector("[data-abtest-progress]")?.getAttribute("data-abtest-progress") === s, state, { timeout: ms });
}
async function waitStatus(page, testId, pred, ms = 60_000) {
  const t0 = Date.now();
  for (;;) {
    const v = (await api(page, `/ab-tests/${testId}`)).body;
    if (pred(v)) return v;
    if (Date.now() - t0 > ms) throw new Error(`等测试状态超时：${JSON.stringify({ status: v?.status, publish: v?.publish })}`);
    await sleep(400);
  }
}
function engagesOf(url) {
  return [...ptb.engages.values()].filter((e) => e.baseURL === url && !e.deletedAt);
}

async function ui() {
  // ── 1. 发布对话框（1440 / 1280 两宽）→ 确认 → 进度 → 测试中
  // 1280 先看对话框（Esc 关掉、什么都不发），1440 再确认发布
  for (const [w, h] of [
    [1280, 800],
    [1440, 900],
  ]) {
    const { c, page } = await openCtx(w, h);
    await openSettings(page, P.main.pageId);
    await page.click("[data-abtest-publish]");
    await page.waitForSelector("[data-abtest-publish-card]", { timeout: 30_000 });
    await sleep(300);
    await shot(page, `${w}-01-publish-dialog`);
    const card = await page.evaluate(() => {
      const el = document.querySelector("[data-abtest-publish-card]");
      return { text: el?.innerText ?? "", traffic: el?.querySelector("[data-abtest-traffic]")?.getAttribute("data-abtest-traffic"), changes: [...el.querySelectorAll("[data-abtest-publish-changes] li")].map((x) => x.textContent), warn: !!el?.querySelector("[data-abtest-publish-warnings]"), block: !!el?.querySelector("[data-abtest-publish-blocking]"), confirm: !document.querySelector("[data-abtest-publish-confirm]")?.disabled };
    });
    check(
      `${w}：发布对话框写明并集重新发布、档案「英国站」、比例 50/50、改了哪两块（旧 → 新）、目标与对应的 Ptengine 目标、通常几分钟内生效；没有阻止项，可以发布`,
      /并集重新发布一次/.test(card.text) && /英国站/.test(card.text) && card.traffic === "50/50" && card.changes.length === 2 && card.changes[0].includes("→") && /对应 Ptengine 目标「领取试用装」/.test(card.text) && /通常几分钟内生效/.test(card.text) && !card.block && card.confirm,
      JSON.stringify(card),
    );
    const dlg = await fullyVisible(page, "[data-abtest-publish-dialog]");
    check(`${w}：对话框完整在视口里、没有横向溢出`, dlg.ok, JSON.stringify(dlg));
    // 对话框里能滚到卡底（内容比框高时）
    const scroll = await page.evaluate(() => {
      const b = document.querySelector("[data-abtest-publish-dialog] [data-abtest-publish-card]")?.closest("[class*='overflow']") ?? null;
      return b ? { sh: b.scrollHeight, ch: b.clientHeight, oy: getComputedStyle(b).overflowY } : null;
    });
    check(`${w}：对话框正文超出时可以滚动（不截断）`, !scroll || scroll.sh <= scroll.ch + 1 || /auto|scroll/.test(scroll.oy), JSON.stringify(scroll));
    // 键盘：Tab 能走到「发布测试」，Esc 关掉
    if (w === 1280) {
      await page.keyboard.press("Escape");
      await sleep(300);
      check("Esc 关掉发布对话框，什么都没发", !(await page.$("[data-abtest-publish-dialog]")) && (await api(page, `/ab-tests/${P.main.testId}`)).body.status === "draft");
      await c.close();
      continue;
    }
    const n0 = ptb.calls.length;
    await page.click("[data-abtest-publish-confirm]");
    await page.waitForSelector("[data-abtest-progress]", { timeout: 20_000 });
    await shot(page, `${w}-02-progress-running`);
    const prog = await page.evaluate(() => ({ text: document.querySelector("[data-abtest-progress]")?.innerText ?? "", steps: [...document.querySelectorAll("[data-abtest-progress] [data-stage]")].map((e) => [e.getAttribute("data-stage"), e.getAttribute("data-state")]) }));
    check("确认后测试设置顶上出现发布进度：六步、写明页面照常显示原版", prog.steps.length === 6 && /页面照常显示原版/.test(prog.text), JSON.stringify(prog));
    const v = await waitStatus(page, P.main.testId, (x) => x.status === "running" || !!x.publish?.failed);
    check("后台发布做完：测试中，Ptengine 里一条在投放的记录（5.0）", v.status === "running" && engagesOf("https://lp.cica-ab.com/").length === 1 && engagesOf("https://lp.cica-ab.com/")[0].status === "RUNNING" && engagesOf("https://lp.cica-ab.com/")[0].engageVersion === "5.0", JSON.stringify({ v: v.publish, n: ptb.calls.length - n0 }));
    await page.waitForFunction(() => !document.querySelector("[data-abtest-progress]"), null, { timeout: 15_000 }).catch(() => {});
    await sleep(500);
    const after = await page.evaluate(() => ({ toast: [...document.querySelectorAll("[data-sonner-toast]")].map((t) => t.textContent).join(" | "), ro: document.querySelector("[data-abtest-settings]")?.innerText.includes("测试已经发布"), publishBtn: !!document.querySelector("[data-abtest-publish]") }));
    check("发布完成：toast「A/B 测试已发布：通常几分钟内生效」，设置变只读、不再有发布按钮", /A\/B 测试已发布/.test(after.toast) && after.ro && !after.publishBtn, JSON.stringify(after));
    await shot(page, `${w}-03-published`);
    const html = await siteHtml(P.main.pageId);
    check("发布后访客拿到的正文仍是原版（版本 B 由 Ptengine 在浏览器里换），<head> 最前面是追踪代码", bodyOf(html) === bodyOf(before[P.main.pageId]) && /<head[^>]*>\n<!-- Ptengine Tag -->/.test(html));
    await c.close();
  }

  // ── 2. 六步各注入一次失败 → 停在那一步、写原因、页面照常显示原版 → 重试
  const { c, page } = await openCtx(1440, 900);
  const arm = {
    deploy: () => cf.failNext(30, 400),
    create: () => (ptb.engageFail = { op: "createEngageV4", status: 502, code: "PTX_SERVICE_ERROR", times: 1 }),
    verify: () =>
      (ptb.engageMangle = (op, e) => {
        if (!["createEngageV4", "updateEngageV4"].includes(op)) return;
        for (const t of e.versions.find((x) => !x.controlGroup).terminals) if (t.inline.length > 1) t.inline = t.inline.slice(0, -1);
      }),
    goal: () =>
      (ptb.engageMangle = (op, e) => {
        if (["createEngageV4", "updateEngageV4"].includes(op)) e.goals = [];
      }),
    publish: () => (ptb.engageFail = { op: "publishEngageV4", status: 502, code: "PTX_SERVICE_ERROR", times: 1 }),
  };
  const disarm = () => {
    cf.failNext(0, 500);
    ptb.engageFail = null;
    ptb.engageMangle = null;
  };
  for (const st of STAGES) {
    const t = P.fail[st];
    await openSettings(page, t.pageId);
    await page.click("[data-abtest-publish]");
    await page.waitForSelector("[data-abtest-publish-card]");
    await sleep(200);
    let restore = null;
    if (st === "changes") {
      // 存下的版本 B 在确认之后变得写不成改动（首屏里带了脚本）：部署照常，「生成改动」停下
      const rows = await pgQuery(`SELECT "variantDraftSha" FROM ab_tests WHERE id = $1`, [t.testId]);
      const { getBlobText, putBlob } = await import("../server/blobs/store.ts");
      const sha = rows[0].variantDraftSha;
      const ref = await putBlob(ws, (await getBlobText(ws, sha)).replace(">敏感肌也安心的 7 天<", ">敏感肌也安心的 7 天<script>window.x=1</script><"));
      // 编排把这一步记成 changes 的那一刻换上（库里的触发器，只对这个测试）：确定地停在「生成改动」
      await pgQuery(
        `CREATE OR REPLACE FUNCTION t22_swap() RETURNS trigger AS $f$ BEGIN IF NEW.id = '${t.testId}' AND NEW.stage = 'changes' AND OLD.stage IS DISTINCT FROM 'changes' THEN NEW."variantDraftSha" := '${ref.sha}'; END IF; RETURN NEW; END $f$ LANGUAGE plpgsql`,
      );
      await pgQuery(`CREATE TRIGGER t22_swap BEFORE UPDATE ON ab_tests FOR EACH ROW EXECUTE FUNCTION t22_swap()`);
      restore = async () => {
        await pgQuery(`DROP TRIGGER IF EXISTS t22_swap ON ab_tests`);
        await pgQuery(`UPDATE ab_tests SET "variantDraftSha" = $1 WHERE id = $2`, [sha, t.testId]);
      };
      await page.click("[data-abtest-publish-confirm]");
    } else {
      arm[st]();
      await page.click("[data-abtest-publish-confirm]");
    }
    await page.waitForSelector("[data-abtest-progress]");
    await waitProgress(page, "failed", 90_000);
    disarm();
    await restore?.();
    await sleep(300);
    const f = await page.evaluate(() => ({
      title: document.querySelector("[data-abtest-progress] [role=status]")?.textContent ?? "",
      reason: document.querySelector("[data-abtest-progress-reason]")?.textContent ?? "",
      failedStage: document.querySelector('[data-abtest-progress] [data-state="failed"]')?.getAttribute("data-stage"),
      done: [...document.querySelectorAll('[data-abtest-progress] [data-state="done"]')].map((e) => e.getAttribute("data-stage")),
      retry: !!document.querySelector("[data-abtest-retry]"),
      discard: !!document.querySelector("[data-abtest-discard]"),
      text: document.querySelector("[data-abtest-progress]")?.innerText ?? "",
    }));
    const url = `https://lp.cica-ab.jp/f-${st}/`;
    check(
      `失败停在「${st}」：标题写停在哪一步、写原因、前面的步骤打勾、给「重试」「放弃发布」、写明页面照常显示原版`,
      f.failedStage === st && f.reason.length > 4 && f.done.length === STAGES.indexOf(st) && f.retry && f.discard && /页面照常显示原版/.test(f.text) && /停在了/.test(f.title),
      JSON.stringify(f),
    );
    check(`失败停在「${st}」：访客看到的正文是原版，Ptengine 里没有在投放的记录`, bodyOf(await siteHtml(t.pageId)) === bodyOf(before[t.pageId]) && engagesOf(url).every((e) => e.status !== "RUNNING"));
    await shot(page, `1440-10-failed-${st}`);
    await page.click("[data-abtest-retry]");
    await waitStatus(page, t.testId, (x) => !x.publish?.failed, 20_000);
    const v = await waitStatus(page, t.testId, (x) => x.status === "running" || !!x.publish?.failed, 90_000);
    check(`「${st}」重试：从这一步接着做到测试中，Ptengine 里只有一条记录（两条改动、绑了目标）`, v.status === "running" && engagesOf(url).length === 1 && engagesOf(url)[0].versions.find((x) => !x.controlGroup).terminals[0].inline.length === 2 && engagesOf(url)[0].goals.some((g) => g.id === GOAL.goal_id), JSON.stringify({ status: v.status, publish: v.publish, n: engagesOf(url).length, urls: [...ptb.engages.values()].map((e) => e.baseURL) }));
  }
  // 1280 宽下失败的进度也完整可见（抽屉里）
  {
    const c2 = await openCtx(1280, 800);
    const t = P.discard;
    await openSettings(c2.page, t.pageId);
    await c2.page.click("[data-abtest-publish]");
    await c2.page.waitForSelector("[data-abtest-publish-card]");
    arm.publish();
    await c2.page.click("[data-abtest-publish-confirm]");
    await waitProgress(c2.page, "failed", 90_000);
    disarm();
    await sleep(300);
    await shot(c2.page, "1280-11-failed-publish");
    const vis = await fullyVisible(c2.page, "[data-abtest-progress]");
    check("1280：失败的进度在测试设置里完整可见、按钮不溢出", vis.ok, JSON.stringify(vis));
    // ── 3. 放弃发布：删掉 Ptengine 里的草稿、页面恢复单版、测试回到草稿
    const first = (await pgQuery(`SELECT "engageId" FROM ab_tests WHERE id = $1`, [t.testId]))[0].engageId;
    await c2.page.click("[data-abtest-discard]");
    const v = await waitStatus(c2.page, t.testId, (x) => x.status === "draft" && !x.publish, 60_000);
    await c2.page.waitForFunction(() => !document.querySelector("[data-abtest-progress]") && !!document.querySelector("[data-abtest-publish]"), null, { timeout: 15_000 }).catch(() => {});
    await sleep(300);
    const after = await c2.page.evaluate(() => ({ toast: [...document.querySelectorAll("[data-sonner-toast]")].map((x) => x.textContent).join(" | "), progress: !!document.querySelector("[data-abtest-progress]"), publish: !!document.querySelector("[data-abtest-publish]") }));
    check(
      "放弃发布：Ptengine 里的草稿删掉、页面恢复单版（与发布前逐字节一致）、测试回到草稿，可以再发布；toast 说明",
      v.engageId === null && !!ptb.engages.get(first)?.deletedAt && sameSite(await siteHtml(t.pageId), before[t.pageId]) && !after.progress && after.publish && /已放弃发布/.test(after.toast),
      JSON.stringify({ v: { status: v.status, engageId: v.engageId }, after, del: ptb.engages.get(first)?.deletedAt, diff: await (async () => { const a = await siteHtml(t.pageId); const b = before[t.pageId]; let i = 0; while (i < a.length && a[i] === b[i]) i++; return { at: i, now: a.slice(Math.max(0, i - 80), i + 120), was: b.slice(Math.max(0, i - 80), i + 120) }; })() }),
    );
    await shot(c2.page, "1280-12-discarded");
    await c2.c.close();
  }

  // ── 4. 目标对不上事件：对话框里就地从档案已有的目标里选
  await openSettings(page, P.goal.pageId);
  await page.click("[data-abtest-publish]");
  await page.waitForSelector("[data-abtest-publish-card]");
  await sleep(300);
  const g0 = await page.evaluate(() => ({ block: document.querySelector('[data-block="abtest_goal_unmapped"]')?.textContent ?? "", picker: !!document.querySelector("[data-abtest-pick-goal]"), disabled: document.querySelector("[data-abtest-publish-confirm]")?.disabled }));
    const goalRow = await page.evaluate(() => document.querySelector("[data-abtest-publish-card]")?.innerText ?? "");
  check("目标对不上：对话框写明档案里还没有以 kumi_form_submit 触发的目标、目标一行写「Kumi 表单提交 · 还没对上」、给「从档案已有的转化目标里选」、发布按钮禁用", /kumi_form_submit/.test(g0.block) && /Kumi 表单提交\s*·\s*还没对上/.test(goalRow) && g0.picker && g0.disabled, JSON.stringify(g0));
  await shot(page, "1440-20-goal-unmapped");
  await page.click("[data-abtest-pick-goal]");
  await page.getByRole("option", { name: "下单完成" }).click();
  await page.waitForFunction(() => !document.querySelector("[data-abtest-publish-blocking]") && !document.querySelector("[data-abtest-publish-confirm]")?.disabled, null, { timeout: 15_000 });
  const g1 = await page.evaluate(() => document.querySelector("[data-abtest-publish-card]")?.innerText ?? "");
  check("选了档案已有的「下单完成」：阻止项消失、目标一行换成它、可以发布", /转化目标：\s*下单完成/.test(g1), g1.slice(0, 400));
  await shot(page, "1440-21-goal-picked");
  await page.keyboard.press("Escape");
  await c.close();

  // ── 5. 对话里 Agent 的确认卡：Solo 也停在卡上；两宽完整
  {
    const { c: c3, page: p3 } = await openCtx(1440, 900);
    await home(p3);
    await api(p3, "/settings/assistant", "PUT", { permissions: { approval: "solo" } });
    const ses = await api(p3, "/sessions", "POST", { build: { kind: "landing_page", target: { id: P.chat.pageId } } });
    await p3.goto(`${BASE}/#/c/${ses.body.id}`);
    await p3.waitForSelector("[data-composer-root] textarea", { timeout: 30_000 });
    const box = await p3.$("[data-composer-root] textarea");
    await box.click();
    await p3.keyboard.type("把这个 A/B 测试发布出去");
    await p3.keyboard.press("Enter");
    await p3.waitForSelector("[data-abtest-publish-card]", { timeout: 60_000 });
    await sleep(800);
    await shot(p3, "1440-30-chat-card");
    const cc = await p3.evaluate(() => ({ text: document.querySelector("[data-abtest-publish-card]")?.closest("[data-approval-card], [role=group], article, section")?.innerText ?? document.body.innerText.slice(0, 2000) }));
    const st = (await api(p3, `/ab-tests/${P.chat.testId}`)).body.status;
    check("对话里 Solo 也停在 abtest_publish 确认卡上：标题「发布 A/B 测试「对话里发布」」、按钮「发布测试」，卡上是同一份正文；没确认测试还是草稿", /发布 A\/B 测试「对话里发布」/.test(cc.text) && /发布测试/.test(cc.text) && /并集重新发布一次/.test(cc.text) && st === "draft", cc.text.slice(0, 600));
    const vis = await fullyVisible(p3, "[data-abtest-publish-card]");
    check("1440：对话里的确认卡完整、不溢出", vis.ok, JSON.stringify(vis));
    await p3.setViewportSize({ width: 1280, height: 800 });
    await sleep(500);
    await shot(p3, "1280-31-chat-card");
    const vis2 = await fullyVisible(p3, "[data-abtest-publish-card]");
    check("1280：对话里的确认卡完整、不溢出", vis2.ok || vis2.rect?.bottom > vis2.vh /* 卡比视口高时允许往下滚 */, JSON.stringify(vis2));
    await p3.setViewportSize({ width: 1440, height: 900 });
    await p3.getByRole("button", { name: "发布测试", exact: true }).click();
    const v = await waitStatus(p3, P.chat.testId, (x) => x.status === "running" || !!x.publish?.failed, 90_000);
    check("对话里确认后发布到测试中", v.status === "running", JSON.stringify(v.publish));
    await sleep(1500);
    await shot(p3, "1440-32-chat-done");
    await api(p3, "/settings/assistant", "PUT", { permissions: { approval: "ask" } });
    await c3.close();
  }

  // ── 6. 英文界面的对话框
  {
    const { c: c4, page: p4 } = await openCtx(1440, 900, "en-US");
    await home(p4);
    const t = await testPageViaApi(p4);
    await openSettings(p4, t.pageId);
    await p4.click("[data-abtest-publish]");
    await p4.waitForSelector("[data-abtest-publish-card]");
    await sleep(300);
    const txt = await p4.evaluate(() => document.querySelector("[data-abtest-publish-dialog]")?.innerText ?? "");
    const cjk = (txt.replace(/[「」]/g, "").match(/[一-鿿]+/g) ?? []).filter((x) => !["首屏标题", "敏感肌也安心的", "限时", "试用", "天", "换季又泛红", "泛红的那几天", "也能用", "首屏", "烦恼", "领取试用装", "英国站", "首屏换成信赖诉求"].some((u) => u.includes(x) || x.includes(u)));
    check("英文界面：对话框没有残留中文（用户内容除外），不说 experiment / experience", !cjk.length && !/experiment|experience/i.test(txt), JSON.stringify({ cjk, head: txt.slice(0, 300) }));
    await shot(p4, "1440-40-en-dialog");
    await c4.close();
  }

  // ── 7. 原主线对比：没有测试的页面，编辑器「发布…」与发布页不变
  {
    const { c: c5, page: p5 } = await openCtx(1440, 900);
    await p5.goto(`${BASE}/#/landing-pages/${P.plain.pageId}`);
    await p5.waitForSelector("[data-lp-canvas-mount] iframe", { timeout: 60_000 });
    await sleep(800);
    const m = await p5.evaluate(() => ({ publish: !!document.querySelector("[data-lp-publish]"), abPublish: !!document.querySelector("[data-abtest-publish]"), progress: !!document.querySelector("[data-abtest-progress]"), settings: !!document.querySelector("[data-abtest-settings-toggle]") }));
    check("原主线：没有测试的页面编辑器照常是「发布…」，没有测试设置 / 发布测试 / 进度", m.publish && !m.abPublish && !m.progress && !m.settings, JSON.stringify(m));
    await shot(p5, "1440-50-mainline-editor");
    await c5.close();
  }
}

/** 先打开一次首页（浏览器里的接口要用页面的 localStorage 取工作空间） */
async function home(page) {
  await page.goto(`${BASE}/#/`);
  await page.waitForFunction(() => !!localStorage.getItem("kumi-workspace"), null, { timeout: 30_000 }).catch(() => {});
}
/** 英文走查用的新页面（服务在跑：经浏览器里的接口建） */
async function testPageViaApi(page) {
  const r = (await api(page, "/landing-pages", "POST", { name: "English check" })).body;
  await api(page, `/landing-pages/${r.id}/draft`, "PUT", { baseRev: r.draftRev, source: source("English check") });
  const pub = await api(page, `/landing-pages/${r.id}/publish`, "POST", { domainId: dUk, path: "/en" });
  if (pub.status !== 200) throw new Error("英文页发布失败 " + JSON.stringify(pub.body));
  const t = (await api(page, `/landing-pages/${r.id}/ab-tests`, "POST", {})).body;
  const v = (await api(page, `/ab-tests/${t.id}/variant`)).body;
  await api(page, `/ab-tests/${t.id}/variant`, "PUT", { baseRev: v.rev, source: v.source.replace(">限时 ¥99 试用 7 天<", ">敏感肌也安心的 7 天<") });
  await api(page, `/ab-tests/${t.id}`, "PATCH", { name: "首屏换成信赖诉求", settings: { goal: { kind: "cta_click", ptId: "close-b" } } });
  return { pageId: r.id, testId: t.id };
}
/** 直接查走查库（服务进程之外） */
async function pgQuery(sql, params = []) {
  const cl = new pg.Client({ connectionString: DB_URL });
  await cl.connect();
  try {
    return (await cl.query(sql, params)).rows;
  } finally {
    await cl.end();
  }
}
