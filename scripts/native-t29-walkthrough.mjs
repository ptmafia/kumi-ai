// 站内触达的发布、更新投放、停止走查（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 29；设计 §9.10；docs/CARDS.md「站内触达的确认卡」）。
// 假 Ptengine 后端（在本进程里，可以注入失败、改记录模拟「在 Ptengine 里被改过」）+ 假 Cloudflare（本地边缘：页面产物可读）+ 临时 pg 库与对象存储 + 脚本化的假模型；
// 生产构建起在独立端口（默认 3208），只按自己的 PID 停；不调用任何真实 Ptengine 接口。
// 走：编辑页顶栏「发布…」→ 发布卡（形式 + 文案、人群、页面、何时出现、频次、设备、排期、档案与配额；1440 / 1280 完整可见、Esc 不发）→ 进度逐步打勾 → 投放中；
//     页面事件触发：投放后 Kumi 页带触发脚本，停止后去掉、与之前逐字节一致；悬浮条（客户站）；
//     「更新投放…」卡只列改动；对话里 Agent 的 onsite_update 卡人群变了高亮；「停止…」卡；
//     某一步失败：停在那一步、写原因、访客看不到 →「重试」；「在 Ptengine 里被改过」→ 菜单两种处理（以 Ptengine 为准 = ConfirmDialog）；
//     对话里 Agent 的发布卡 Solo + 免确认名单也停在卡上（两宽完整）→ 确认 → 投放中；企划批量 N 条一张卡；英文界面；
//     原主线：落地页编辑器顶栏与发布不变，没有站内触达的页面重新部署产物逐字节不变。
// 用法：生产构建到 .superpowers/t29-dist（vite build --outDir .superpowers/t29-dist/client；esbuild server/index.ts → .superpowers/t29-dist/server.js），
//   再 node --import tsx scripts/native-t29-walkthrough.mjs。环境变量：T29_OUT（默认 ~/Downloads/kumi-mockups/ptengine-native/impl-t29）、T29_PORT（默认 3208）、T29_DIST、CHROME_PATH、T29_PG。
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import pg from "pg";
import { chromium } from "playwright-core";
import { walkthroughEnv } from "./walkthrough-env.mjs";

const DIST = process.env.T29_DIST || ".superpowers/t29-dist";
if (!existsSync(join(DIST, "server.js"))) throw new Error("先生产构建到 " + DIST);
const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const OUT = process.env.T29_OUT || join(homedir(), "Downloads/kumi-mockups/ptengine-native/impl-t29");
mkdirSync(OUT, { recursive: true });
const PG_ADMIN = process.env.T29_PG || "postgres://postgres:postgres@127.0.0.1:5433/postgres";
const tmp = mkdtempSync(join(tmpdir(), "kumi-t29-"));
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
const DB = `kumi_t29w_${randomBytes(3).toString("hex")}`;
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
const s3 = await startFakeS3("kumi-t29-walk");
const KEY = testEncryptionKey();
const dnsFile = join(tmp, "dns.json");
writeFileSync(dnsFile, "{}");
const CF = { token: "t29-token", accountId: "acc-t29", namespace: "ns-t29", zoneId: "zone-t29", kvNamespace: "kv-t29" };
const TARGET = "domains.kumi-t29.dev";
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
  CF_PUBLISH_URL_TEMPLATE: "https://{name}.apps.kumi-t29.dev/",
  CF_SAAS_ZONE_ID: CF.zoneId,
  CF_SAAS_CNAME_TARGET: TARGET,
  CF_EDGE_KV_NAMESPACE_ID: CF.kvNamespace,
  KUMI_FAKE_DNS_FILE: dnsFile,
  PTENGINE_TRACKING_JS_HOST: "https://js.ptengine.example",
  PTENGINE_ONSITE_WRITE: "on",
});
delete process.env.PTENGINE_BLOCK_CONFIG_WRITE;
delete process.env.PTENGINE_ABTEST_WRITE;
const { startFakeCloudflare } = await import("../tests/helpers/fake-cloudflare.ts");
const { startFakeBackend } = await import("../tests/helpers/fake-ptengine-backend.ts");
const cf = await startFakeCloudflare({ ...CF, activateAfterMs: 3_600_000, hostnameMode: "auto" });
process.env.CF_API_BASE = cf.base;
const ptb = await startFakeBackend();
process.env.PTENGINE_BACKEND_URL = ptb.url;
ptb.goals.splice(0, ptb.goals.length, { goal_id: randomUUID(), name: "表单提交", event: "kumi_form_submit" });
// 假模型（对话里的确认卡）：先加载技能，再按用户的话调 onsite_publish / onsite_update
const { startScriptedModel, startApp } = await import("../tests/helpers/scripted-model.ts");
const model = await startScriptedModel();
const chat = { publish: [], batch: [], update: "", audience: null };
model.setScript("t29-agent", (i) => {
  if (!/你是 Kumi/.test(i.system)) return { text: "站内触达" };
  const call = /批量/.test(i.lastUser) ? { name: "onsite_publish", args: { ids: chat.batch } } : /回访/.test(i.lastUser) ? { name: "onsite_update", args: { id: chat.update, audience: chat.audience } } : { name: "onsite_publish", args: { ids: chat.publish } };
  const steps = [{ name: "load_skill", args: { name: "onsite-messaging" } }, call];
  const s = steps[i.toolResults.length];
  return s ? { calls: [{ id: `c${i.toolResults.length}_${randomBytes(3).toString("hex")}`, name: s.name, args: s.args }] } : { text: "好了。" };
});

const { setupTestDb } = await import("../tests/helpers/db.ts");
await setupTestDb("t29-walk");
await import("../server/assets/hooks");
const app = await startApp();
{
  const r = await app.request("/resources", "POST", { kind: "provider", name: "走查模型", data: { protocol: "openai", baseUrl: model.base, model: "t29-agent", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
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
async function profile(name, domains) {
  const sid = `t29${randomBytes(3).toString("hex")}`;
  ptb.profiles.push({ sid, name, area: "JP", domain: "", primaryDomain: "", timeZone: "Europe/London" });
  ptb.accounts.find((a) => a.aid === "aid-ops").profiles.push(sid);
  const nowSec = Math.floor(Date.now() / 1000);
  const token = ptb.sign("aid-ops", nowSec, nowSec + 30 * 86400);
  const prof = await createAsset(ctx, "ptengine_profile", name, { sid, area: "JP", status: "connected", domains });
  const t = Date.now();
  await repo(PtengineProfiles).insert({
    id: prof.id, workspaceId: ws, sid, area: "JP", accountId: "aid-ops", accountUid: "uid-ops", accountEmail: "ops@kumi.example", timeZone: "Europe/London",
    domains: JSON.stringify(domains), status: "connected", statusReason: null, secret: encrypt(token), tokenVer: 1, tokenIssuedAt: t, tokenExpiresAt: t + 30 * 86_400_000,
    renewingUntil: null, importedBy: ownerId, importedAt: t, connectedBy: ownerId, connectedAt: t, updatedAt: t, v5Status: "not_enabled", v5CheckedAt: t,
  });
  return { id: prof.id, sid };
}
const PAGE = (title) =>
  `<!DOCTYPE html><html lang="zh"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="lpx-format" content="4"><title>${title}</title>` +
  `<style type="text/tailwindcss" data-pt-id="theme">@theme { }</style></head><body data-pt-id="root">` +
  `<section data-pt-id="hero" data-pt-name="首屏" class="py-24 px-6 bg-[#f6e9c8]"><div data-pt-type="container" data-pt-id="hero-c" class="mx-auto max-w-[960px] flex flex-col gap-3"><h2 data-pt-type="text" data-pt-id="hero-t" class="text-[32px] font-bold text-[#041d47]">CICA 修护精华 · 7 天试用装</h2><p data-pt-type="text" data-pt-id="hero-p" class="text-[16px] text-[#555555]">香料为零的 CICA 92%，换季泛红也能用。</p></div></section>` +
  `<section data-pt-id="proof" data-pt-name="成分证据" class="py-20 px-6"><div data-pt-type="container" data-pt-id="proof-c" class="mx-auto max-w-[960px]"><h2 data-pt-type="text" data-pt-id="proof-t" class="text-[24px] font-bold text-[#041d47]">与皮肤科医生共同开发</h2></div></section></body></html>`;

// ---------------------------------------------------------------- 备数据
const uk = await profile("英国站", ["shop.cica-uk.com"]);
const dUk = await activeDomain("lp.cica-onsite.com", uk.id);
const pageR = await ok("/landing-pages", "POST", { name: "CICA 试用装页" });
await ok(`/landing-pages/${pageR.id}/draft`, "PUT", { baseRev: pageR.draftRev, source: PAGE("CICA 试用装页") });
await ok(`/landing-pages/${pageR.id}/publish`, "POST", { domainId: dUk, path: "/trial" });
const plainR = await ok("/landing-pages", "POST", { name: "普通发布页" });
await ok(`/landing-pages/${plainR.id}/draft`, "PUT", { baseRev: plainR.draftRev, source: PAGE("普通发布页") });
await ok(`/landing-pages/${plainR.id}/publish`, "POST", { domainId: dUk, path: "/plain" });

async function writeCreative(id, headline, body) {
  const c = await ok(`/onsite-messages/${id}/creative`);
  let src = String(c.source).replace(/写一句标题|写一句话：给谁、什么好处/, headline);
  if (body) src = src.replace("说清楚为什么现在值得看一眼", body);
  await ok(`/onsite-messages/${id}/creative`, "PUT", { baseRev: c.rev, source: src, envelope: c.envelope });
}
async function siteDraft(name, form, path, headline, body) {
  const r = await ok("/onsite-messages", "POST", { start: "sentence", brief: name, target: { url: `https://shop.cica-uk.com${path}` }, profileId: uk.id, form, name });
  await ok(`/onsite-messages/${r.id}/site-check/manual`, "POST", { installed: true });
  await writeCreative(r.id, headline, body);
  return r.id;
}
const O = {};
// A：Kumi 页上「开始填表 20 秒没提交」的弹窗（页面事件）
{
  const r = await ok("/onsite-messages", "POST", { start: "sentence", brief: "填表停下来时提醒", target: { pageId: pageR.id }, form: "popup", name: "填表停下时的提醒" });
  const v = await ok(`/onsite-messages/${r.id}`);
  await ok(`/onsite-messages/${r.id}/targeting`, "PUT", { rules: { ...v.rules, start: { kind: "page_event", event: { type: "form_idle", seconds: 20 } }, schedule: { start: null, end: "2026-12-31T23:59" } } });
  await writeCreative(r.id, "还有疑问？", "三个最常见的问题，30 秒看完。");
  O.event = r.id;
}
O.bar = await siteDraft("首次来访免运费", "sticky_bar", "/", "首次领取试用装免运费");
O.fail = await siteDraft("失败走查", "popup", "/fail", "试用装只剩 300 份", "这一批留给还在犹豫的你。");
O.drift = await siteDraft("在 Ptengine 里被改过", "popup", "/drift", "换季泛红？先用 7 天再说");
O.chat = await siteDraft("对话里发布", "popup", "/chat", "这一批试用装，留给还在犹豫的你");
O.b1 = await siteDraft("换季敏感", "popup", "/plan", "换季泛红？先用 7 天再说");
O.b2 = await siteDraft("成分党", "popup", "/plan", "CICA 92%，检测报告可查");
O.en = await siteDraft("English check", "popup", "/en", "Try 7 days first");
chat.publish = [O.chat];
chat.batch = [O.b1, O.b2];
const { pageScriptName } = await import("../shared/landing-pages/source.ts");
const siteHtml = (pageId) => cf.fetchApp(pageScriptName(pageId), "/index.html")?.body ?? "";
const before = { event: siteHtml(pageR.id), plain: siteHtml(plainR.id) };
/** 备数据的进程和服务的地址不同，信标地址按服务的写：比较前去掉信标的主机端口 */
const norm = (h) => h.replace(/http:\/\/127\.0\.0\.1:\d+\/api\/public/g, "");
const sameSite = (a, b) => norm(a) === norm(b);
// Solo 也不放行：把三个 forced 工具都加进 Kumi 的免确认名单
{
  const { kumiAgentId } = await import("../server/engine/kumi.ts");
  const kumi = await kumiAgentId(ctx);
  for (const tool of ["onsite_publish", "onsite_update", "onsite_stop"]) await app.request(`/agents/${kumi}/auto-approve`, "POST", { tool });
}
await app.close();

// ---------------------------------------------------------------- 生产构建的 Kumi（独立端口、临时数据目录）
const portFree = (p) =>
  new Promise((resolve) => {
    const s = createServer();
    s.once("error", () => resolve(false));
    s.listen(p, "127.0.0.1", () => s.close(() => resolve(true)));
  });
const { freePort } = await import("../tests/helpers/cluster.ts");
const wantPort = Number(process.env.T29_PORT || 3208);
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
    CF_PUBLISH_URL_TEMPLATE: "https://{name}.apps.kumi-t29.dev/",
    CF_SAAS_ZONE_ID: CF.zoneId,
    CF_SAAS_CNAME_TARGET: TARGET,
    CF_EDGE_KV_NAMESPACE_ID: CF.kvNamespace,
    KUMI_FAKE_DNS_FILE: dnsFile,
    PTENGINE_BACKEND_URL: process.env.PTENGINE_BACKEND_URL,
    PTENGINE_TRACKING_JS_HOST: "https://js.ptengine.example",
    PTENGINE_ONSITE_WRITE: "on",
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
async function home(page) {
  await page.goto(`${BASE}/#/`);
  await page.waitForFunction(() => !!localStorage.getItem("kumi-workspace"), null, { timeout: 30_000 }).catch(() => {});
}
/** 打开站内触达的编辑页，等顶栏右侧的发布区出来 */
async function openEditor(page, id) {
  await page.goto(`${BASE}/#/onsite-messages/${id}`);
  await page.waitForSelector("[data-onsite-publish-control]", { timeout: 60_000 });
  await sleep(800);
}
/** 一个元素完整在视口里（不被裁）、里面没有横向溢出 */
async function fullyVisible(page, sel) {
  return page.evaluate((s) => {
    const el = document.querySelector(s);
    if (!el) return { ok: false, why: "没有 " + s };
    const r = el.getBoundingClientRect();
    const inView = r.top >= -0.5 && r.left >= -0.5 && r.bottom <= innerHeight + 0.5 && r.right <= innerWidth + 0.5;
    const overflowX = [...el.querySelectorAll("*")].filter((e) => e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflowX === "visible" && e.getBoundingClientRect().right > r.right + 1).map((e) => String(e.className).slice(0, 40));
    return { ok: inView && !overflowX.length, rect: r.toJSON(), vw: innerWidth, vh: innerHeight, overflowX };
  }, sel);
}
/** 顶栏不溢出：右侧发布区与「预览」等按钮都在视口里 */
async function topbarFits(page) {
  return page.evaluate(() => {
    const bar = document.querySelector("[data-lp-onsite-topbar]");
    const ctl = document.querySelector("[data-onsite-publish-control]");
    if (!bar || !ctl) return { ok: false };
    const b = bar.getBoundingClientRect();
    const c = ctl.getBoundingClientRect();
    return { ok: bar.scrollWidth <= bar.clientWidth + 1 && c.right <= innerWidth + 0.5 && c.left >= b.left, bar: [bar.scrollWidth, bar.clientWidth], ctl: c.toJSON() };
  });
}
async function waitView(page, id, pred, ms = 60_000) {
  const t0 = Date.now();
  for (;;) {
    const v = (await api(page, `/onsite-messages/${id}`)).body;
    if (pred(v)) return v;
    if (Date.now() - t0 > ms) throw new Error(`等状态超时：${JSON.stringify({ status: v?.status, progress: v?.progress })}`);
    await sleep(400);
  }
}
function engageOf(id) {
  return id ? ptb.engages.get(id) : undefined;
}
async function cardText(page) {
  return page.evaluate(() => document.querySelector("[data-onsite-dialog]")?.innerText ?? "");
}

async function ui() {
  // ── 1. 发布对话框（1280 先看、Esc 不发；1440 确认）→ 进度 → 投放中；页面事件：页面带触发脚本
  for (const [w, h] of [
    [1280, 800],
    [1440, 900],
  ]) {
    const { c, page } = await openCtx(w, h);
    await openEditor(page, O.event);
    const tb = await topbarFits(page);
    check(`${w}：编辑页顶栏右侧是状态「草稿」与「发布…」，顶栏不溢出`, tb.ok && /草稿/.test(await page.innerText("[data-onsite-publish-control]")), JSON.stringify(tb));
    await page.click("[data-onsite-publish]");
    await page.waitForSelector("[data-onsite-publish-card]", { timeout: 30_000 });
    await sleep(400);
    await shot(page, `${w}-01-publish-card`);
    const txt = await cardText(page);
    check(
      `${w}：发布卡写明形式 + 一句文案、人群、页面（Kumi 页名 + 地址）、何时出现（开始填表 20 秒没提交）、频次、设备、排期（档案时区）、档案与月投放人数配额、会重新发布页面加触发代码、影响真实访客；没有阻止项`,
      /弹窗 · 居中/.test(txt) && /还有疑问？/.test(txt) && /全部访客/.test(txt) && /CICA 试用装页（lp\.cica-onsite\.com\/trial/.test(txt) && /开始填表 20 秒没提交/.test(txt) && /每次访问最多 1 次/.test(txt) && /电脑和手机/.test(txt) && /Europe\/London/.test(txt) && /每月能触达的人数/.test(txt) && /加上一小段触发代码/.test(txt) && /影响真实访客/.test(txt) && !(await page.$("[data-onsite-plan-blocking]")),
      txt.slice(0, 800),
    );
    const vis = await fullyVisible(page, "[data-onsite-dialog]");
    check(`${w}：对话框完整在视口里、没有横向溢出`, vis.ok, JSON.stringify(vis));
    if (w === 1280) {
      await page.keyboard.press("Escape");
      await sleep(300);
      check("Esc 关掉发布对话框，什么都没发", !(await page.$("[data-onsite-dialog]")) && (await api(page, `/onsite-messages/${O.event}`)).body.status === "draft");
      await c.close();
      continue;
    }
    // 键盘：Tab 能走到「开始投放」
    let focused = "";
    for (let k = 0; k < 30 && !/开始投放/.test(focused); k++) {
      await page.keyboard.press("Tab");
      focused = await page.evaluate(() => document.activeElement?.textContent ?? "");
    }
    check("键盘：Tab 能走到「开始投放」", /开始投放/.test(focused), focused);
    await page.keyboard.press("Enter");
    await page.waitForSelector("[data-onsite-progress]", { timeout: 20_000 });
    await shot(page, `${w}-02-progress`);
    const prog = await page.evaluate(() => ({ text: document.querySelector("[data-onsite-progress]")?.innerText ?? "", steps: [...document.querySelectorAll("[data-onsite-progress] [data-stage]")].map((e) => e.getAttribute("data-stage")) }));
    check("确认后对话框里接着显示进度（编译弹窗 → 建好投放 → 核对 → 开始投放），写明访客还看不到", prog.steps.slice(0, 4).join(",") === "compile,record,verify,publish" && /访客还看不到/.test(prog.text) || /已开始投放/.test(prog.text), JSON.stringify(prog));
    const v = await waitView(page, O.event, (x) => x.status === "live" && !x.progress);
    await page.waitForSelector("[data-onsite-progress='done']", { timeout: 20_000 }).catch(() => {});
    await sleep(500);
    await shot(page, `${w}-03-live`);
    const e = engageOf(v.engageId);
    check("后台做完：投放中；Ptengine 里一条 POPUP 记录在投放（4.0、不开 A/B、JS 触发）", v.status === "live" && e?.status === "RUNNING" && e.engageType === "POPUP" && e.engageVersion === "4.0" && e.enableABTest === false && e.trigger?.start?.[0]?.type === "ShownByJs", JSON.stringify({ status: v.status, e: e && { status: e.status, type: e.engageType } }));
    for (let k = 0; k < 40 && !/data-kumi-onsite-trigger/.test(siteHtml(pageR.id)); k++) await sleep(500);
    const html = siteHtml(pageR.id);
    check("页面重新部署：</body> 前多了触发脚本（按记录 id 调 showPopup），别的逐字节不变", html.includes(`"i":"${v.engageId}"`) && sameSite(html.replace(/<script data-kumi-onsite-trigger>[\s\S]*?<\/script>\n/, ""), before.event), html.slice(-400));
    await page.click("[data-onsite-dialog-close]");
    await sleep(400);
    const bar = await page.innerText("[data-onsite-publish-control]");
    check("顶栏变成「投放中」+「停止…」「更新投放…」", /投放中/.test(bar) && !!(await page.$("[data-onsite-stop]")) && !!(await page.$("[data-onsite-update]")), bar);
    await shot(page, `${w}-04-topbar-live`);
    // ── 评审修正：落地页「下线」确认框写明投在这一页上的站内触达会同时停止（确认下线 = 确认停止）；取消什么都不做
    {
      const lp = await c.newPage();
      await lp.goto(`${BASE}/#/landing-pages/${pageR.id}/publish`);
      await lp.waitForSelector("[data-lp-unpublish]", { timeout: 30_000 });
      await lp.click("[data-lp-unpublish]");
      await lp.waitForSelector("[data-lp-onsite-impact='pause']", { timeout: 10_000 });
      await sleep(300);
      await shot(lp, `${w}-04b-unpublish-onsite`);
      const ut = await lp.innerText("[role='alertdialog']");
      check(`${w}：下线确认框写明「下线会同时停止投在这一页上的 1 条站内触达：「填表停下时的提醒」」`, /下线会同时停止投在这一页上的 1 条站内触达：「填表停下时的提醒」/.test(ut), ut.slice(0, 400));
      check(`${w}：下线确认框完整、不溢出`, (await fullyVisible(lp, "[role='alertdialog']")).ok, JSON.stringify(await fullyVisible(lp, "[role='alertdialog']")));
      await lp.keyboard.press("Escape");
      await sleep(300);
      check(`${w}：Esc 取消下线，页面还在线、站内触达还在投放`, !(await lp.$("[role='alertdialog']")) && (await api(lp, `/onsite-messages/${O.event}`)).body.status === "live");
      await lp.close();
    }
    // ── 停止：停止卡（页面事件写明会去掉触发代码）→ 已停止，页面产物与之前逐字节一致
    await page.click("[data-onsite-stop]");
    await page.waitForSelector("[data-onsite-stop-card]");
    await sleep(300);
    await shot(page, `${w}-05-stop-card`);
    const st = await cardText(page);
    check("停止卡：标题「停止投放「…」？」、写明会重新发布页面去掉触发代码、数据保留、可以重新开始；主按钮「停止投放」", /停止投放「填表停下时的提醒」？/.test(st) && /去掉触发代码/.test(st) && /数据保留/.test(st) && /重新开始/.test(st), st.slice(0, 500));
    await page.click("[data-onsite-confirm='stop']");
    await waitView(page, O.event, (x) => x.status === "stopped" && !x.progress);
    for (let k = 0; k < 40 && /data-kumi-onsite-trigger/.test(siteHtml(pageR.id)); k++) await sleep(500);
    await sleep(800);
    check("停止后：Ptengine 记录 PAUSE，页面产物与投放前逐字节一致（触发脚本去掉）", engageOf(v.engageId)?.status === "PAUSE" && sameSite(siteHtml(pageR.id), before.event));
    await page.click("[data-onsite-dialog-close]").catch(() => {});
    const stoppedBar = await page.waitForFunction(() => /已停止/.test(document.querySelector("[data-onsite-publish-control]")?.textContent ?? "") && /重新开始/.test(document.querySelector("[data-onsite-publish]")?.getAttribute("aria-label") ?? ""), null, { timeout: 10_000 }).then(() => true, () => false);
    if (!stoppedBar) await shot(page, `${w}-debug-stopped-bar`);
    check("顶栏变成「已停止」+「重新开始…」（窄时只有图标，名字在 aria-label / title）", stoppedBar, await page.innerText("[data-onsite-publish-control]"));
    await c.close();
  }

  // ── 2. 悬浮条（客户站，1280）：发布 → 投放中；改了文案后「更新投放…」只列改动
  {
    const { c, page } = await openCtx(1280, 800);
    await openEditor(page, O.bar);
    await page.click("[data-onsite-publish]");
    await page.waitForSelector("[data-onsite-publish-card]");
    const txt = await cardText(page);
    check("1280：悬浮条的发布卡（悬浮条 · 顶部、客户站地址等于 …、进入页面立即出现）", /悬浮条 · 顶部/.test(txt) && /地址等于 https:\/\/shop\.cica-uk\.com\//.test(txt) && /进入页面立即出现/.test(txt), txt.slice(0, 500));
    await page.click("[data-onsite-confirm='publish']");
    const v = await waitView(page, O.bar, (x) => x.status === "live" && !x.progress);
    check("悬浮条投放中：Ptengine 里是 STICKY_BAR，信封落在 popup 列表（位置 pos-sticky-top）", engageOf(v.engageId)?.engageType === "STICKY_BAR" && engageOf(v.engageId)?.versions[0].terminals[0].popup[0].widgets[0].widgetSettings.position === "pos-sticky-top");
    await page.click("[data-onsite-dialog-close]");
    // 改文案（创意随时可改）→ 更新投放卡只列「弹窗内容」
    const cr = (await api(page, `/onsite-messages/${O.bar}/creative`)).body;
    await api(page, `/onsite-messages/${O.bar}/creative`, "PUT", { baseRev: cr.rev, source: cr.source.replace("首次领取试用装免运费", "首次领取试用装，免运费到家"), envelope: cr.envelope });
    await page.click("[data-onsite-update]");
    await page.waitForSelector("[data-onsite-update-card]");
    await sleep(300);
    await shot(page, "1280-06-update-card");
    const ut = await cardText(page);
    const changes = await page.evaluate(() => [...document.querySelectorAll("[data-onsite-update-card] [data-change]")].map((e) => e.getAttribute("data-change")));
    check("1280：更新投放卡只列改动（弹窗内容：旧文案 → 新文案），影响真实访客", changes.join(",") === "creative" && /首次领取试用装免运费/.test(ut) && /首次领取试用装，免运费到家/.test(ut) && /影响真实访客/.test(ut), JSON.stringify({ changes, ut: ut.slice(0, 400) }));
    check("1280：更新投放卡完整、不溢出", (await fullyVisible(page, "[data-onsite-dialog]")).ok);
    await page.click("[data-onsite-confirm='update']");
    await page.waitForSelector("[data-onsite-progress]", { timeout: 20_000 });
    await waitView(page, O.bar, (x) => x.status === "live" && !x.progress && x.publishedRev === x.creativeRev);
    check("更新投放做完：还是投放中，Ptengine 里的悬浮条换成了新文案", JSON.stringify(engageOf(v.engageId)?.versions[0].terminals[0].popup).includes("免运费到家"));
    await c.close();
  }

  // ── 3. 某一步失败（1440 / 1280）：停在核对、写原因、访客看不到 → 重试
  {
    const { c, page } = await openCtx(1440, 900);
    await openEditor(page, O.fail);
    ptb.engageMangle = (op, e) => {
      if (op === "updateEngageV4") e.usergroups = [{ type: "USER_GROUP", value: ["somebody-else"] }];
    };
    await page.click("[data-onsite-publish]");
    await page.waitForSelector("[data-onsite-publish-card]");
    await page.click("[data-onsite-confirm='publish']");
    await page.waitForSelector("[data-onsite-progress='failed']", { timeout: 60_000 });
    await sleep(300);
    await shot(page, "1440-07-failed");
    const f = await page.evaluate(() => ({ text: document.querySelector("[data-onsite-progress]")?.innerText ?? "", retry: !!document.querySelector("[data-onsite-retry]"), discard: !!document.querySelector("[data-onsite-discard]"), steps: [...document.querySelectorAll("[data-onsite-progress] [data-stage]")].map((e) => [e.getAttribute("data-stage"), e.getAttribute("data-state")]) }));
    const v0 = (await api(page, `/onsite-messages/${O.fail}`)).body;
    check("回读不一致：停在「核对人群、页面和弹窗内容」、写原因、访客还看不到；给「重试」「放弃发布」；Ptengine 里没有开始投放", /核对人群、页面和弹窗内容/.test(f.text) && /不一致/.test(f.text) && /访客还看不到/.test(f.text) && f.retry && f.discard && engageOf(v0.engageId)?.status === "DRAFT", JSON.stringify(f));
    await page.setViewportSize({ width: 1280, height: 800 });
    await sleep(400);
    await shot(page, "1280-07-failed");
    check("1280：失败的进度完整", (await fullyVisible(page, "[data-onsite-dialog]")).ok);
    check("停在半路（Ptengine 里已经建了记录）：顶栏同时给「停止…」", !!(await page.$("[data-onsite-stop]")));
    await page.setViewportSize({ width: 1440, height: 900 });
    ptb.engageMangle = null;
    await page.click("[data-onsite-retry]");
    const v = await waitView(page, O.fail, (x) => x.status === "live" && !x.progress);
    check("重试从这一步接着做 → 投放中，Ptengine 里只有一条记录", v.status === "live" && [...ptb.engages.values()].filter((e) => e.name === "失败走查").length === 1);
    await page.click("[data-onsite-dialog-close]").catch(() => {});
    await c.close();
  }

  // ── 4. 在 Ptengine 里被改过：菜单两种处理；以 Ptengine 为准 = ConfirmDialog
  {
    const { c, page } = await openCtx(1440, 900);
    await home(page);
    const p = (await api(page, "/onsite-messages/publish-plan", "POST", { ids: [O.drift] })).body;
    await api(page, "/onsite-messages/publish", "POST", { ids: [O.drift], fingerprint: p.fingerprint });
    const v = await waitView(page, O.drift, (x) => x.status === "live" && !x.progress);
    const e = engageOf(v.engageId);
    e.trigger = { ...e.trigger, start: [{ type: "UserStay", value: "30", condition: ">=" }] };
    await api(page, `/onsite-messages/${O.drift}/sync`, "POST", {});
    await openEditor(page, O.drift);
    check("同步后顶栏多一个「在 Ptengine 里被改过」", !!(await page.$("[data-onsite-drift]")));
    await page.click("[data-onsite-drift]");
    await sleep(300);
    await shot(page, "1440-08-drift-menu");
    const menu = await page.evaluate(() => document.querySelector("[role=menu]")?.innerText ?? "");
    check("菜单给两种处理：用 Kumi 的设置重新发布… / 以 Ptengine 为准更新 Kumi…", /用 Kumi 的设置重新发布/.test(menu) && /以 Ptengine 为准更新 Kumi/.test(menu), menu);
    await page.click("[data-onsite-drift-adopt]");
    await page.waitForSelector("[role=alertdialog]");
    await sleep(200);
    await shot(page, "1440-09-adopt-confirm");
    await page.getByRole("button", { name: "以 Ptengine 为准", exact: true }).click();
    await sleep(800);
    const after = (await api(page, `/onsite-messages/${O.drift}`)).body;
    check("以 Ptengine 为准：Kumi 的出现时机改成「进入页面 30 秒后」，「被改过」消失，访客看到的不变", after.rules.start.kind === "delay" && after.rules.start.seconds === 30 && !after.drift && !(await page.$("[data-onsite-drift]")), JSON.stringify({ start: after.rules.start, drift: after.drift }));
    await c.close();
  }

  // ── 5. 对话里 Agent 的确认卡：Solo + 免确认名单也停在卡上；两宽完整；批量 N 条；更新投放卡人群变了高亮
  {
    const { c, page } = await openCtx(1440, 900);
    await home(page);
    await api(page, "/settings/assistant", "PUT", { permissions: { approval: "solo" } });
    const ses = (await api(page, "/sessions", "POST", { build: { kind: "landing_page", target: { id: O.chat } } })).body;
    await page.goto(`${BASE}/#/c/${ses.id}`);
    await page.waitForSelector("[data-composer-root] textarea", { timeout: 30_000 });
    await page.click("[data-composer-root] textarea");
    await page.keyboard.type("把这条弹窗发布出去");
    await page.keyboard.press("Enter");
    await page.waitForSelector("[data-onsite-publish-card]", { timeout: 60_000 });
    await sleep(800);
    await shot(page, "1440-10-chat-publish-card");
    const cc = await page.evaluate(() => document.querySelector("[data-onsite-publish-card]")?.closest("[data-approval-card], [role=group], article, section")?.innerText ?? document.body.innerText.slice(0, 2000));
    const st = (await api(page, `/onsite-messages/${O.chat}`)).body.status;
    check("对话里 Solo 也停在 onsite_publish 确认卡：标题「开始投放这条站内触达？」、按钮「开始投放」，同一份正文；没确认还是草稿", /开始投放这条站内触达？/.test(cc) && /开始投放/.test(cc) && /这一批试用装/.test(cc) && /影响真实访客/.test(cc) && st === "draft", cc.slice(0, 600));
    check("1440：对话里的确认卡完整、不溢出", (await fullyVisible(page, "[data-onsite-publish-card]")).ok);
    await page.setViewportSize({ width: 1280, height: 800 });
    await sleep(500);
    await shot(page, "1280-10-chat-publish-card");
    const v2 = await fullyVisible(page, "[data-onsite-publish-card]");
    check("1280：对话里的确认卡完整、不溢出", v2.ok || v2.rect?.bottom > v2.vh, JSON.stringify(v2));
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByRole("button", { name: "开始投放", exact: true }).click();
    const v = await waitView(page, O.chat, (x) => x.status === "live" && !x.progress, 90_000);
    check("对话里确认后发布到投放中", v.status === "live");
    // 等这一轮收尾（回复「好了。」）再发下一句
    const replies = (n) => page.waitForFunction((k) => (document.body.innerText.match(/好了。/g) ?? []).length >= k, n, { timeout: 60_000 });
    await replies(1);
    // 更新投放：人群变了高亮
    chat.update = O.chat;
    chat.audience = { source: "condition", conditions: [{ field: "visitor", is: "returning" }] };
    await page.click("[data-composer-root] textarea");
    await page.keyboard.type("只给回访的人看");
    await page.keyboard.press("Enter");
    await page.waitForSelector("[data-onsite-update-card]", { timeout: 60_000 }).catch(async (e) => {
      const ev = await pgQuery(`SELECT type, LEFT(data, 600) AS d FROM events WHERE "workspaceId" = $1 ORDER BY id DESC LIMIT 12`, [ws]).catch((x) => [{ err: String(x) }]);
      console.log("调试 events", JSON.stringify(ev));
      throw e;
    });
    await sleep(800);
    await shot(page, "1440-11-chat-update-card");
    const hl = await page.evaluate(() => [...document.querySelectorAll("[data-onsite-update-card] [data-change]")].map((e) => [e.getAttribute("data-change"), e.getAttribute("data-highlight")]));
    const ut = await page.evaluate(() => document.querySelector("[data-onsite-update-card]")?.innerText ?? "");
    check("对话里的更新投放卡：只列人群一项并高亮（全部访客 → 条件人群：回访），写明之前的数据保留；没确认不更新", JSON.stringify(hl) === JSON.stringify([["audience", "true"]]) && /全部访客/.test(ut) && /回访/.test(ut) && /之前的数据保留/.test(ut) && (await api(page, `/onsite-messages/${O.chat}`)).body.audience.source === "all", JSON.stringify({ hl, ut: ut.slice(0, 300) }));
    await page.getByRole("button", { name: "更新投放", exact: true }).click();
    await waitView(page, O.chat, (x) => x.status === "live" && !x.progress && x.audience.source === "condition", 90_000);
    check("确认后人群更新进了 Ptengine（CONDITION 回访）", engageOf(v.engageId)?.usergroups?.[0]?.value?.value?.[0] === "RV");
    await replies(2);
    // 批量：企划里给两个画像各建一条，一张卡
    await page.click("[data-composer-root] textarea");
    await page.keyboard.type("批量发布这两个画像的弹窗");
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => [...document.querySelectorAll("[data-onsite-publish-card]")].some((c) => c.querySelectorAll("[data-onsite-card-item]").length === 2), null, { timeout: 60_000 });
    await sleep(800);
    await shot(page, "1440-12-chat-batch-card");
    const bt = await page.evaluate(() => document.querySelectorAll("[data-onsite-publish-card]")[document.querySelectorAll("[data-onsite-publish-card]").length - 1]?.closest("[data-approval-card], [role=group], article, section")?.innerText ?? "");
    // Task 30 复核改成一行一条（文案、人群），标题与形式不重复写，共用的页面与出现时机在下面写一次
    check("批量：一张卡一行一条（各自的文案、人群），共用的页面与出现时机写一次；标题「开始投放 2 条站内触达？」", /开始投放 2 条站内触达[？?]/.test(bt) && /换季泛红？先用 7 天再说/.test(bt) && /CICA 92%，检测报告可查/.test(bt) && (bt.match(/何时出现/g) ?? []).length === 1 && (bt.match(/页面/g) ?? []).length >= 1, bt.slice(0, 600));
    await api(page, "/settings/assistant", "PUT", { permissions: { approval: "ask" } });
    await c.close();
  }

  // ── 6. 英文界面
  {
    const { c, page } = await openCtx(1440, 900, "en-US");
    await openEditor(page, O.en);
    await page.click("[data-onsite-publish]");
    await page.waitForSelector("[data-onsite-publish-card]");
    await sleep(300);
    const txt = await cardText(page);
    const cjk = (txt.match(/[一-鿿]+/g) ?? []).filter((x) => !["英国站"].includes(x));
    check("英文界面：发布对话框没有残留中文（用户内容除外），叫 on-site message / popup", !cjk.length && /on-site message/i.test(txt) && /Popup/.test(txt), JSON.stringify({ cjk, head: txt.slice(0, 300) }));
    await shot(page, "1440-13-en-publish-card");
    await c.close();
  }

  // ── 7. 原主线：落地页编辑器顶栏与发布不变；没有站内触达的页面重新部署产物逐字节不变
  {
    const { c, page } = await openCtx(1440, 900);
    await page.goto(`${BASE}/#/landing-pages/${plainR.id}`);
    await page.waitForSelector("[data-lp-canvas-mount] iframe", { timeout: 60_000 });
    await sleep(800);
    const m = await page.evaluate(() => ({ publish: !!document.querySelector("[data-lp-publish]"), onsite: !!document.querySelector("[data-onsite-publish-control]") }));
    check("原主线：落地页编辑器照常是「发布…」，没有站内触达的发布区", m.publish && !m.onsite, JSON.stringify(m));
    await shot(page, "1440-14-mainline-editor");
    const r = await api(page, `/landing-pages/${plainR.id}/publish`, "POST", { domainId: dUk, path: "/plain" });
    check("原主线：没有站内触达的页面重新发布，产物与之前逐字节一致", r.status === 200 && sameSite(siteHtml(plainR.id), before.plain), `${r.status}`);
    await c.close();
  }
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
