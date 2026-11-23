// 站内触达的可选 A/B 走查（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 32；设计 §9.12）。
// 假 Ptengine 后端（在本进程里：4.0 A/B 分析与 deleteAndUpdateEngageVersions 按 backend engagev4 源码语义建模）+ 假 Cloudflare + 临时 pg 库与对象存储 + 脚本化的假模型；
// 生产构建起在独立端口（默认 3238，临时数据目录），只按自己的 PID 停；不调用任何真实 Ptengine 接口。
// 走：投放页签「目标」卡之后的「做成 A/B 测试」（关着时只有开关与一句说明——原主线不变；打开后两种、流量、判胜条件；两版创意「编辑版本 B」→ 创意页签「原版 | 版本 B」与说明条；
//     目标是弹窗里的表单时就地说明；套餐不含 A/B 时开关不可开、写明并给升级）1440 / 1280；投放中打开 A/B → 底部「还没投出去的改动：A/B 测试」→ 更新投放卡「A/B 测试」高亮；
//     数据页签顶上的进行中面板（复用 RunningPanel）：「显示」胜出 → 保留「显示」继续投放…（确认卡 → 进度 → 记录只留一个版本、继续投放、面板收起、结论进本体）；
//     「不显示」胜出 → 写明没帮上忙、主按钮「停止这条站内触达…」（停止卡默认记结论）；还没判出 →「也可以现在收尾」；两宽无溢出；英文界面无中文残留。
// 用法：生产构建到 .superpowers/t32-dist（vite build --outDir .superpowers/t32-dist/client；esbuild server/index.ts → .superpowers/t32-dist/server.js），
//   再 node --import tsx scripts/native-t32-walkthrough.mjs。环境变量：T32_OUT（默认 ~/Downloads/kumi-mockups/ptengine-native/impl-t32）、T32_PORT（默认 3238）、T32_DIST、CHROME_PATH、T32_PG。
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import pg from "pg";
import { chromium } from "playwright-core";
import { walkthroughEnv } from "./walkthrough-env.mjs";

const DIST = process.env.T32_DIST || ".superpowers/t32-dist";
if (!existsSync(join(DIST, "server.js"))) throw new Error("先生产构建到 " + DIST);
const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const OUT = process.env.T32_OUT || join(homedir(), "Downloads/kumi-mockups/ptengine-native/impl-t32");
mkdirSync(OUT, { recursive: true });
const PG_ADMIN = process.env.T32_PG || "postgres://postgres:postgres@127.0.0.1:5433/postgres";
const tmp = mkdtempSync(join(tmpdir(), "kumi-t32-"));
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
const DB = `kumi_t32w_${randomBytes(3).toString("hex")}`;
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
const s3 = await startFakeS3("kumi-t32-walk");
const KEY = testEncryptionKey();
const dnsFile = join(tmp, "dns.json");
writeFileSync(dnsFile, "{}");
const CF = { token: "t32-token", accountId: "acc-t32", namespace: "ns-t32", zoneId: "zone-t32", kvNamespace: "kv-t32" };
const TARGET = "domains.kumi-t32.dev";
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
  CF_PUBLISH_URL_TEMPLATE: "https://{name}.apps.kumi-t32.dev/",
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
model.setScript("t32-agent", () => ({ text: "好的" }));

const { setupTestDb } = await import("../tests/helpers/db.ts");
await setupTestDb("t32-walk");
await import("../server/assets/hooks");
const app = await startApp();
{
  const r = await app.request("/resources", "POST", { kind: "provider", name: "走查模型", data: { protocol: "openai", baseUrl: model.base, model: "t32-agent", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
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
  const sid = `t32${randomBytes(3).toString("hex")}`;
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
const { getOntology, saveDraft, ensureCore } = await import("../server/ontology/defs.ts");
const { publish: publishOntology } = await import("../server/ontology/publish.ts");
const { ptenginePack } = await import("../server/ontology/packs/ptengine.ts");
const { OnsiteMessages } = await import("../server/db/entities.ts");
const sched = await import("../server/engine/scheduler.ts");
const P = await import("../server/onsite/publish.ts");
await P.registerOnsitePublishJob();
const uk = await profile("英国站", ["shop.cica-uk.com"]);
const basic = await profile("日本站（基础套餐）", ["shop.cica-jp.com"]);
ptb.packages.set(basic.sid, { useCampaignAbTest: false });
await ensureCore(ctx, "zh");
await saveDraft(ctx, "core", { definition: ptenginePack.fragment({ integration: "ptengine", settings: { ptengine_profile_id: uk.sid }, locale: "zh", timezone: "Europe/London" }), expectedDraftHash: (await getOntology(ctx, "core")).data.draftHash });
await publishOntology(ctx, "core");
const G = ptb.goals[0].goal_id;

async function writeCreative(id, headline, body) {
  const c = await ok(`/onsite-messages/${id}/creative`);
  let src = String(c.source).replace(/写一句标题|写一句话：给谁、什么好处/, headline);
  if (body) src = src.replace("说清楚为什么现在值得看一眼", body);
  await ok(`/onsite-messages/${id}/creative`, "PUT", { baseRev: c.rev, source: src, envelope: c.envelope });
}
async function writeVariant(id, headline) {
  const c = await ok(`/onsite-messages/${id}/creative`);
  const src = String(c.variant?.source ?? c.source).replace(/>[^<>]{1,40}<\/h2>/, `>${headline}</h2>`);
  await ok(`/onsite-messages/${id}/creative`, "PUT", { baseRev: c.rev, source: src, envelope: c.envelope, variant: "b" });
}
async function pumpJobs(id) {
  for (let k = 0; k < 200; k++) {
    await sched._tickSchedulerOnce(Date.now() + 1_000);
    if (!(await P.onsiteJobOf(ws, id))) break;
    await sleep(10);
  }
}
const AB = (kind) => ({ enabled: true, kind, traffic: { control: 50, b: 50 }, winRule: { minConversions: 100, minDays: 7, minWinRate: 95 } });
async function onsite(name, path, headline, o = {}) {
  const prof = o.profile ?? uk;
  const host = prof === uk ? "shop.cica-uk.com" : "shop.cica-jp.com";
  const r = await ok("/onsite-messages", "POST", { start: "sentence", brief: name, target: { url: `https://${host}${path}` }, profileId: prof.id, form: "popup", name });
  await ok(`/onsite-messages/${r.id}/site-check/manual`, "POST", { installed: true });
  await writeCreative(r.id, headline, o.body);
  const v = await ok(`/onsite-messages/${r.id}`);
  await ok(`/onsite-messages/${r.id}/targeting`, "PUT", { rules: { ...v.rules, ...(o.goal === false ? {} : { goal: { kind: "ptengine_goal", goalId: G } }), ...(o.ab ? { ab: AB(o.ab) } : {}) } });
  if (o.variant) await writeVariant(r.id, o.variant);
  if (o.publish) {
    const p = await ok("/onsite-messages/publish-plan", "POST", { ids: [r.id] });
    if (p.blocking.length) throw new Error("发布卡有阻止项：" + JSON.stringify(p.blocking));
    await ok("/onsite-messages/publish", "POST", { ids: [r.id], fingerprint: p.fingerprint });
    await pumpJobs(r.id);
    const row = await repo(OnsiteMessages).findOneBy({ id: r.id });
    if (row.status !== "live") throw new Error("没投放起来：" + name + " " + row.error);
    return { id: r.id, engageId: row.engageId, versions: JSON.parse(row.publishedSpec).versionIds };
  }
  return { id: r.id };
}
const O = {};
// 草稿：有目标、没开 A/B（原主线对比：投放页签只多一张收起的「做成 A/B 测试」卡）
O.draft = await onsite("CICA 页离开挽留", "/cica", "最后机会！试用装马上抢光", { body: "回来看看，先用 7 天再决定" });
// 草稿：开着 A/B、目标没选（就地说明判胜要 Ptengine 目标）
O.noGoal = await onsite("首页悬浮条", "/home", "首次领取试用装免运费", { goal: false, ab: "holdout" });
// 套餐不含 A/B 的档案
O.basic = await onsite("日本站弹窗", "/jp", "敏感肌也能用的 CICA", { profile: basic });
// 投放中、没开 A/B（投放中打开 A/B → 更新投放卡）
O.liveNoAb = await onsite("秋冬主推弹窗", "/autumn", "秋冬换季，先修护再保湿", { publish: true });
// 显示 vs 不显示：「显示」胜出（测了 9 天）
O.show = await onsite("试用装库存提醒", "/trial", "CICA 试用装只剩 300 份", { ab: "holdout", publish: true, body: "换季泛红？先领 7 天试用装" });
ptb.abData.set(`${O.show.engageId}_control_group`, { views: 2140, conversions: 128 });
ptb.abData.set(O.show.versions.a, { views: 2163, conversions: 197 });
ptb.abProbBy.set(O.show.versions.a, 0.98);
ptb.abProbBy.set(`${O.show.engageId}_control_group`, 0.02);
await repo(OnsiteMessages).update({ id: O.show.id }, { abStartedAt: Date.now() - 9 * 86_400_000, publishedAt: Date.now() - 9 * 86_400_000 });
const tz = "Europe/London";
const dayStr = (n) => new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(Date.now() - n * 86_400_000));
/** 施策报告（整条）与 A/B 报告同一口径：10 天、曝光 = 两组合计、目标达成 = 两组合计 */
const delivery = (engageId, views, goals) => ptb.onsiteData.set(engageId, Object.fromEntries([...Array(10).keys()].map((n) => [dayStr(9 - n), { pc: { views: Math.round(views * 0.6 / 10), clicks: Math.round(views * 0.05 / 10), closes: Math.round(views * 0.2 / 10), goals: { [G]: Math.round(goals * 0.6 / 10) } }, mobile: { views: Math.round(views * 0.4 / 10), clicks: Math.round(views * 0.03 / 10), closes: Math.round(views * 0.15 / 10), goals: { [G]: Math.round(goals * 0.4 / 10) } } }])));
delivery(O.show.engageId, 4303, 325);
// 显示 vs 不显示：「不显示」胜出
O.hide = await onsite("离开时弹优惠码", "/leave", "离开前领一张 9 折券", { ab: "holdout", publish: true });
ptb.abData.set(`${O.hide.engageId}_control_group`, { views: 1880, conversions: 231 });
ptb.abData.set(O.hide.versions.a, { views: 1905, conversions: 142 });
ptb.abProbBy.set(`${O.hide.engageId}_control_group`, 0.99);
ptb.abProbBy.set(O.hide.versions.a, 0.01);
await repo(OnsiteMessages).update({ id: O.hide.id }, { abStartedAt: Date.now() - 10 * 86_400_000, publishedAt: Date.now() - 10 * 86_400_000 });
delivery(O.hide.engageId, 3785, 373);
// 两版创意：还没判出（样本不够）
O.creative = await onsite("会员日悬浮条", "/member", "会员日全场 8 折", { ab: "creative", variant: "会员日第二件半价", publish: true });
ptb.abData.set(O.creative.versions.a, { views: 412, conversions: 21 });
ptb.abData.set(O.creative.versions.b, { views: 398, conversions: 29 });
await repo(OnsiteMessages).update({ id: O.creative.id }, { abStartedAt: Date.now() - 3 * 86_400_000, publishedAt: Date.now() - 3 * 86_400_000 });
await app.close();

// ---------------------------------------------------------------- 生产构建的 Kumi（独立端口、临时数据目录）
const portFree = (p) =>
  new Promise((resolve) => {
    const s = createServer();
    s.once("error", () => resolve(false));
    s.listen(p, "127.0.0.1", () => s.close(() => resolve(true)));
  });
const { freePort } = await import("../tests/helpers/cluster.ts");
const wantPort = Number(process.env.T32_PORT || 3238);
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
    CF_PUBLISH_URL_TEMPLATE: "https://{name}.apps.kumi-t32.dev/",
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
  // 只在主文档设（画布底图是不给 allow-same-origin 的沙箱帧，读 localStorage 会抛）
  await page.addInitScript((l) => window === window.top && localStorage.setItem("kumi-locale", l), locale.slice(0, 2));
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

async function rulesTab(page, id) {
  await page.goto(`${BASE}/#/onsite-messages/${id}/rules`);
  await page.waitForSelector("[data-onsite-rules] [data-onsite-ab-card]", { timeout: 60_000 });
  await sleep(700);
}
async function dataTab(page, id) {
  await page.goto(`${BASE}/#/onsite-messages/${id}/data`);
  await page.waitForSelector("[data-onsite-ab]:not([data-onsite-ab-report=loading])", { timeout: 60_000 });
  await sleep(700);
}
/** 区域里没有横向溢出，右边不出视口 */
async function noOverflowIn(page, sel) {
  return page.evaluate((s) => {
    const root = document.querySelector(s);
    if (!root) return { ok: false, why: "没有 " + s };
    const r = root.getBoundingClientRect();
    const bad = [...root.querySelectorAll("*")].filter((e) => {
      const b = e.getBoundingClientRect();
      return b.width > 0 && (b.right > innerWidth + 0.5 || b.right > r.right + 1);
    }).map((e) => `${e.tagName}.${String(e.className).slice(0, 40)}`);
    return { ok: !bad.length && r.right <= innerWidth + 0.5, bad: bad.slice(0, 5) };
  }, sel);
}

async function ui() {
  // ── 1. 投放页签：「做成 A/B 测试」卡（1440 / 1280）
  for (const [w, h] of [
    [1440, 900],
    [1280, 800],
  ]) {
    const { c, page } = await openCtx(w, h);
    // 原主线：没开 A/B 时卡片顺序与之前一样，「目标」之后只多一张收起的卡（开关 + 一句说明），「这条会这样投放」不提 A/B
    await rulesTab(page, O.draft.id);
    const cards = await page.$$eval("[data-onsite-rules-card]", (xs) => xs.map((x) => x.getAttribute("data-onsite-rules-card")));
    check(`${w}：不开 A/B 时卡片与之前一样（人群、页面、何时出现、频次、位置排期、目标），「目标」之后多一张「做成 A/B 测试」`, JSON.stringify(cards) === JSON.stringify(["onsite-rules-audience", "onsite-rules-pages", "onsite-rules-start", "onsite-rules-frequency", "onsite-rules-schedule", "onsite-rules-goal", "onsite-rules-ab"]), JSON.stringify(cards));
    const off = await page.$eval("[data-onsite-ab-card]", (x) => ({ state: x.getAttribute("data-onsite-ab-card"), h: Math.round(x.getBoundingClientRect().height), text: x.innerText, slider: !!x.querySelector("[data-abtest-traffic]") }));
    check(`${w}：关着时只有开关与一句说明（没有流量、判胜等字段）`, off.state === "off" && !off.slider && off.h < 110 && /做成 A\/B 测试/.test(off.text) && /拿不准时让数据决定/.test(off.text), JSON.stringify(off));
    check(`${w}：「这条会这样投放」不提 A/B（原主线不变）`, !/A\/B/.test(await page.innerText("[data-onsite-summary]")));
    await page.evaluate(() => document.querySelector("[data-onsite-ab-card]")?.scrollIntoView({ block: "center" }));
    await shot(page, `${w}-01-rules-ab-off`);
    // 打开（键盘：Tab 到开关、空格）
    await page.focus("[data-onsite-ab-switch]");
    const ring = await page.evaluate(() => getComputedStyle(document.activeElement).boxShadow);
    await page.keyboard.press("Space");
    await page.waitForSelector("[data-onsite-ab-card=holdout]", { timeout: 10_000 });
    await sleep(800);
    check(`${w}：键盘能开（焦点在开关上、有焦点环，空格打开）`, ring && ring !== "none", ring);
    const on = await page.innerText("[data-onsite-ab-card]");
    check(`${w}：打开后：两种（显示 vs 不显示 / 两版创意，各写一句）、流量（不显示 / 显示 各 50%）、判胜条件三项`, /显示 vs 不显示/.test(on) && /两版创意/.test(on) && /测这条站内触达到底有没有用/.test(on) && /不显示\s*50%/.test(on) && /显示\s*50%/.test(on) && /每个版本至少达成/.test(on) && /胜率达到/.test(on), on.slice(0, 600));
    await page.evaluate(() => document.querySelector("[data-onsite-ab-card]")?.scrollIntoView({ block: "start" }));
    await sleep(300);
    const ov = await noOverflowIn(page, "[data-onsite-ab-card]");
    check(`${w}：A/B 卡没有横向溢出`, ov.ok, JSON.stringify(ov));
    await shot(page, `${w}-02-ab-holdout`);
    // 草稿改了就存
    await page.waitForFunction(() => /已保存/.test(document.querySelector("[data-onsite-rules-status]")?.textContent ?? ""), null, { timeout: 15_000 }).catch(() => {});
    const saved = (await api(page, `/onsite-messages/${O.draft.id}`)).body;
    check(`${w}：草稿：打开就存进规则（rules.ab）`, saved.rules.ab.enabled === true && saved.rules.ab.kind === "holdout", JSON.stringify(saved.rules.ab));
    // 两版创意：版本 B 还没有 → 「编辑版本 B」
    await page.click("[data-onsite-ab-kind=creative]");
    await page.waitForSelector("[data-onsite-ab-card=creative] [data-onsite-ab-variant=missing]", { timeout: 10_000 });
    await sleep(300);
    const cv = await page.innerText("[data-onsite-ab-variant]");
    check(`${w}：两版创意：写明还没有版本 B、给「编辑版本 B」；流量写原版 / 版本 B`, /还没有版本 B/.test(cv) && !!(await page.$("[data-onsite-ab-edit-variant]")) && /原版\s*50%/.test(await page.innerText("[data-onsite-ab-card]")), cv);
    await page.evaluate(() => document.querySelector("[data-onsite-ab-card]")?.scrollIntoView({ block: "start" }));
    await shot(page, `${w}-03-ab-creative`);
    // 编辑版本 B：创意页签顶上「原版 | 版本 B」、说明条，画布是版本 B（还没有时是原版的复制）
    await page.click("[data-onsite-ab-edit-variant]");
    await page.waitForSelector("[data-abtest-switch=b]", { timeout: 30_000 });
    await page.waitForSelector("[data-abtest-bar]", { timeout: 30_000 });
    await sleep(1500);
    check(`${w}：「编辑版本 B」打开创意页签的版本 B（地址 /b、顶栏「原版 | 版本 B」选中版本 B、说明条只改文案图片按钮）`, page.url().endsWith(`/onsite-messages/${O.draft.id}/b`) && /只改文案、图片和按钮/.test(await page.innerText("[data-abtest-bar]")), page.url());
    const tb = await topbarFits(page);
    check(`${w}：顶栏放得下（页签、版本切换、发布区都在视口里）`, tb.ok, JSON.stringify(tb));
    await shot(page, `${w}-04-variant-b`);
    if (w === 1440) {
      // 版本 B 视图打开弹窗设置：两版共用，只读，说明指向原版（与服务端沿用原版信封、AI 在版本 B 上改被拒同一条）
      await page.click("[data-onsite-settings-toggle]");
      await page.waitForSelector("[data-onsite-settings]", { timeout: 10_000 });
      await sleep(300);
      const st = await page.innerText("[data-onsite-settings]");
      check(`${w}：版本 B 里打开弹窗设置：只读（位置置灰），写明「两版共用：切回「原版」改」`, !!(await page.$("[data-onsite-settings] [data-onsite-placement-locked]")) && /两版共用：切回「原版」改/.test(st), st.slice(0, 300));
      await shot(page, `${w}-04b-variant-b-settings-shared`);
      await page.click("[data-onsite-settings-toggle]");
      await sleep(300);
    }
    // ⌥B 切回原版
    await page.mouse.click(5, 300).catch(() => {});
    await page.keyboard.press("Alt+KeyB");
    await page.waitForSelector("[data-abtest-switch=original]", { timeout: 15_000 }).catch(() => {});
    check(`${w}：⌥B 切回原版（地址回到创意页签、说明条收起）`, !page.url().endsWith("/b") && !(await page.$("[data-abtest-bar]")), page.url());
    // 关掉 A/B（恢复草稿，免得影响下一宽）
    await rulesTab(page, O.draft.id);
    await page.click("[data-onsite-ab-switch]");
    await page.waitForSelector("[data-onsite-ab-card=off]", { timeout: 10_000 });
    await sleep(900);
    // 目标没选：就地说明判胜要 Ptengine 目标
    await rulesTab(page, O.noGoal.id);
    await page.evaluate(() => document.querySelector("[data-onsite-ab-card]")?.scrollIntoView({ block: "start" }));
    await sleep(300);
    const goal = await page.innerText("[data-onsite-ab-goal]").catch(() => "");
    check(`${w}：目标没选：A/B 卡里就地说明「按 Ptengine 里的转化目标判胜」、去「目标」里选`, /按 Ptengine 里的转化目标判胜/.test(goal) && /「目标」/.test(goal), goal);
    await shot(page, `${w}-05-ab-no-goal`);
    // 套餐不含 A/B：开关不可开、写明并给升级
    await rulesTab(page, O.basic.id);
    await page.evaluate(() => document.querySelector("[data-onsite-ab-card]")?.scrollIntoView({ block: "center" }));
    await sleep(300);
    const ex = await page.innerText("[data-onsite-ab-excluded]").catch(() => "");
    check(`${w}：套餐不含 A/B：开关不可开，写明「套餐不含 A/B 测试」并给「到 Ptengine 升级」`, (await page.isDisabled("[data-onsite-ab-switch]")) && /套餐不含 A\/B 测试/.test(ex) && /到 Ptengine 升级/.test(ex), ex);
    await shot(page, `${w}-06-ab-plan-excluded`);
    await c.close();
  }

  // ── 2. 投放中打开 A/B：留在本地 → 更新投放卡上「A/B 测试」高亮（1440）
  {
    const { c, page } = await openCtx(1440, 900);
    await rulesTab(page, O.liveNoAb.id);
    await page.click("[data-onsite-ab-switch]");
    await page.waitForSelector("[data-onsite-pending]", { timeout: 10_000 });
    const pend = await page.innerText("[data-onsite-pending]");
    check("投放中打开 A/B：先留在本地，底部写「还没投出去的改动：A/B 测试」", /A\/B 测试/.test(pend), pend);
    await page.click("[data-onsite-pending-update]");
    await page.waitForSelector("[data-onsite-dialog=update] [data-change=ab]", { timeout: 30_000 });
    await sleep(500);
    const card = await cardText(page);
    check("更新投放卡：「A/B 测试」一项高亮（不做 A/B 测试 → 显示 vs 不显示：不显示 50% · 显示 50%；胜率 ≥ 95%…）", (await page.getAttribute("[data-onsite-dialog] [data-change=ab]", "data-highlight")) === "true" && /不做 A\/B 测试/.test(card) && /显示 vs 不显示：不显示 50% · 显示 50%/.test(card), card.slice(0, 600));
    check("更新投放卡：只改了 A/B 时不说「人群或页面变了」，另起一句「A/B 测试变了：从更新生效那一刻重新算…」", !/人群或页面变了/.test(card) && /A\/B 测试变了：从更新生效那一刻重新算/.test(await page.innerText("[data-onsite-dialog] [data-onsite-update-ab-note]").catch(() => "")), card.slice(0, 800));
    const fv = await fullyVisible(page, "[data-onsite-dialog]");
    check("更新投放卡完整在视口里", fv.ok, JSON.stringify(fv));
    await shot(page, "1440-07-live-ab-update-card");
    await page.keyboard.press("Escape");
    await c.close();
  }

  // ── 3. 数据页签：进行中面板（复用 RunningPanel），「显示」胜出（1280 先看，1440 看完再收尾）
  for (const [w, h] of [
    [1280, 800],
    [1440, 900],
  ]) {
    const { c, page } = await openCtx(w, h);
    await dataTab(page, O.show.id);
    const p = await page.innerText("[data-onsite-ab]");
    check(`${w}：数据页签最上面是 A/B 测试面板：显示 vs 不显示、第 N 天、目标、两边流量`, /A\/B 测试/.test(p) && /显示 vs 不显示/.test(p) && /第 10 天/.test(p) && /目标「表单提交」/.test(p) && /不显示 50% · 显示 50%/.test(p), p.slice(0, 400));
    check(`${w}：结论「「显示」胜出」、胜率与提升；两个版本的表（列：不显示 / 显示 · 胜出）与判胜条件`, /「显示」胜出/.test(p) && /胜率 98%/.test(p) && !!(await page.$("[data-onsite-ab] [data-abtest-versions]")) && /显示\s*· 胜出/.test(await page.innerText("[data-onsite-ab] [data-abtest-versions]")) && (await page.$$("[data-onsite-ab] [data-abtest-condition]")).length === 4, p.slice(0, 600));
    check(`${w}：收尾：主按钮「保留「显示」继续投放…」、次按钮「停止这条站内触达…」`, (await page.getAttribute("[data-onsite-ab-keep=b]", "class"))?.includes("bg-") && !!(await page.$("[data-onsite-ab-stop]")) && /保留「显示」继续投放…/.test(p));
    const ov = await noOverflowIn(page, "[data-onsite-ab]");
    check(`${w}：A/B 面板没有横向溢出`, ov.ok, JSON.stringify(ov));
    check(`${w}：提醒一行「判出胜者时会提醒建这条的人 · 管理提醒」`, !!(await page.$("[data-onsite-ab-reminder]")));
    await shot(page, `${w}-08-data-show-wins`);
    if (w === 1440) {
      // 保留「显示」继续投放：确认卡（Esc 不做）→ 确认 → 进度 → 记录只留一个版本、继续投放；面板收起，结论在结论列表
      await page.click("[data-onsite-ab-keep=b]");
      await page.waitForSelector("[data-onsite-dialog=end_ab] [data-onsite-ab-end-facts]", { timeout: 30_000 });
      await sleep(500);
      const card = await cardText(page);
      check("确认卡：标题「结束「…」的 A/B 测试？」、A/B 测试 → 只留「显示」继续投放、判胜一句、结论会写进本体、主按钮「结束测试，留下「显示」」", /结束「试用装库存提醒」的 A\/B 测试？/.test(card) && /结束 A\/B 测试，只留「显示」继续投放/.test(card) && /「显示」胜出：胜率 98%/.test(card) && /结论写进本体/.test(card) && /结束测试，留下「显示」/.test(card), card.slice(0, 800));
      const fv = await fullyVisible(page, "[data-onsite-dialog]");
      check("确认卡完整在视口里", fv.ok, JSON.stringify(fv));
      await shot(page, "1440-09-end-dialog");
      await page.keyboard.press("Escape");
      await sleep(400);
      check("Esc 关掉不结束（还在 A/B）", (await api(page, `/onsite-messages/${O.show.id}`)).body.ab?.kind === "holdout");
      await page.click("[data-onsite-ab-keep=b]");
      await page.waitForSelector("[data-onsite-confirm=end_ab]:not([disabled])", { timeout: 30_000 });
      await page.click("[data-onsite-confirm=end_ab]");
      const v = await waitView(page, O.show.id, (x) => !x.progress && !x.ab);
      check("结束后：还是投放中、规则里 A/B 关了", v.status === "live" && v.rules.ab.enabled === false, JSON.stringify({ status: v.status, ab: v.rules.ab }));
      const e = engageOf(v.engageId);
      check("Ptengine：关掉 A/B、只留「显示」一个版本（id 不变）、照常投放；对照组的配置存进已删版本", e && e.enableABTest === false && e.versions.length === 1 && e.versions[0].id === O.show.versions.a && e.status === "RUNNING" && ptb.deletedVersions.some((x) => x.id === `${O.show.engageId}_control_group`), JSON.stringify({ en: e?.enableABTest, n: e?.versions.length, st: e?.status }));
      await page.waitForFunction(() => /A\/B 测试已结束/.test(document.querySelector("[data-onsite-dialog]")?.textContent ?? ""), null, { timeout: 30_000 }).catch(() => {});
      await sleep(300);
      const doneText = await cardText(page);
      check("对话框写「A/B 测试已结束：留下的这一版继续投放」", /A\/B 测试已结束/.test(doneText), doneText.slice(0, 300));
      await shot(page, "1440-10-ended-dialog");
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => !document.querySelector("[data-onsite-ab]"), null, { timeout: 20_000 }).catch(() => {});
      check("面板收起（没在跑 A/B 了）", !(await page.$("[data-onsite-ab]")));
      await page.waitForSelector("[data-onsite-learning]", { timeout: 30_000 }).catch(() => {});
      const lt = await page.innerText("[data-onsite-learnings]").catch(() => "");
      check("结论列表里有这一条：「A/B 测试（显示 vs 不显示）：「显示」胜出……留下「显示」继续投放」", /A\/B 测试（显示 vs 不显示）：「显示」胜出.*留下「显示」继续投放/s.test(lt), lt.slice(0, 500));
      await page.evaluate(() => document.querySelector("[data-onsite-learnings]")?.scrollIntoView({ block: "center" }));
      await shot(page, "1440-10b-learning");
    }
    await c.close();
  }

  // ── 4. 「不显示」胜出：建议停止（1440 / 1280）；还没判出：也可以现在收尾（1280）
  for (const [w, h] of [
    [1440, 900],
    [1280, 800],
  ]) {
    const { c, page } = await openCtx(w, h);
    await dataTab(page, O.hide.id);
    const p = await page.innerText("[data-onsite-ab]");
    check(`${w}：「不显示」胜出：写明没帮上忙、主按钮「停止这条站内触达…」，没有「保留「不显示」」`, /「不显示」胜出/.test(p) && /不显示反而更好/.test(p) && /没有帮上忙/.test(p) && (await page.getAttribute("[data-onsite-ab-stop]", "class"))?.includes("bg-") && !(await page.$("[data-onsite-ab-keep=control]")), p.slice(0, 500));
    await shot(page, `${w}-11-hide-wins`);
    if (w === 1440) {
      await page.click("[data-onsite-ab-stop]");
      await page.waitForSelector("[data-onsite-stop-conclusion]", { timeout: 30_000 });
      await sleep(300);
      check("停止卡：「停止时记一条结论」默认勾上", (await page.getAttribute("[data-onsite-stop-conclusion]", "data-onsite-stop-conclusion")) === "on");
      const fv = await fullyVisible(page, "[data-onsite-dialog]");
      check("停止卡完整在视口里", fv.ok, JSON.stringify(fv));
      await shot(page, "1440-12-hide-stop-dialog");
      await page.keyboard.press("Escape");
    }
    await dataTab(page, O.creative.id);
    const q = await page.innerText("[data-onsite-ab]");
    check(`${w}：两版创意还没判出：样本还不够、还差多少，「也可以现在收尾：保留「原版」… / 保留「版本 B」…」`, /样本还不够/.test(q) && /两版创意/.test(q) && /也可以现在收尾/.test(q) && !!(await page.$("[data-onsite-ab-keep=control]")) && !!(await page.$("[data-onsite-ab-keep=b]")) && /还差/.test(q), q.slice(0, 500));
    await shot(page, `${w}-13-creative-not-yet`);
    await c.close();
  }

  // ── 5. 英文界面：A/B 卡与面板无中文残留（用户内容除外）
  {
    const { c, page } = await openCtx(1440, 900, "en-US");
    await rulesTab(page, O.noGoal.id);
    await page.evaluate(() => document.querySelector("[data-onsite-ab-card]")?.scrollIntoView({ block: "start" }));
    await sleep(300);
    const t = await page.$eval("[data-onsite-ab-card]", (x) => x.innerText);
    check("英文：A/B 卡（Make an A/B test、Show vs. hide、Two creatives、Traffic split）无中文", /Make an A\/B test/.test(t) && /Show vs\. hide/.test(t) && /Two creatives/.test(t) && !/[㐀-鿿]/.test(t), t.slice(0, 400));
    await shot(page, "1440-14-en-ab-card");
    await dataTab(page, O.hide.id);
    // 目标名是档案里的用户内容（data-user-content 之外只有它是中文）：去掉再查
    const d = await page.$eval("[data-onsite-ab]", (x) => { const c = x.cloneNode(true); c.querySelectorAll("[title]").forEach((e) => /「|"/.test(e.textContent) && e.remove()); return c.innerText; });
    check("英文：A/B 面板（“Hide” wins、Stop this on-site message…）无中文", /“Hide” wins/.test(d) && /Stop this on-site message…/.test(d) && !/[㐀-鿿]/.test(d), d.slice(0, 400));
    await shot(page, "1440-15-en-ab-panel");
    await c.close();
  }
}

async function pgQuery(sql, params = []) {
  const cl = new pg.Client({ connectionString: DB_URL });
  await cl.connect();
  try {
    return (await cl.query(sql, params)).rows;
  } finally {
    await cl.end();
  }
}
