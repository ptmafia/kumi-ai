// A/B 测试收尾的走查（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 24；设计 §4.4–4.6）。
// 假 Ptengine 后端（在本进程里）+ 假 Cloudflare + 本地边缘（本进程的分发 Worker + https 入口：客户域名 *.localhost，证书由临时 CA 签发、服务进程用 NODE_EXTRA_CA_CERTS 信任）
// + 临时 pg 库与对象存储 + 脚本化的假模型；生产构建起在独立端口（默认 3178），只按自己的 PID 停。推全的回读走真实的 https 请求到本地边缘。
// 访客视角：浏览器打开客户地址，Ptengine 的 SDK 由路由拦截换成一个按假后端里的体验记录下发改动的替身（记录在投放时按版本 B 的改动清单插入 / 替换，带防闪烁；停了就什么都不下发）。
// 走：判出胜者的测试（版本 B 改首屏 + 新加一块「用户口碑」）——访客看到的版本 B（SDK 叠改动）→ 资产详情结论框「推全版本 B…」（1440 / 1280 对话框完整：三件事）
//   → 确认 → 进度逐步打勾、等生效时「大约还要 N 分钟」→ 这时的访客页面：成品已是版本 B、SDK 还在插入，新块不重复（第二个被去重样式隐藏）
//   → 已推全（toast、结论那一句、撤回入口）→ 访客页面：SDK 不再下发、没有防闪烁、就是版本 B → 撤回推全（ConfirmDialog）→ 页面回到原版、测试仍是已推全
//   → 原版胜出的测试「保留原版并结束…」→ 已保留原版、页面单版 → 删除测试（不可逆确认卡）→ 资产库「A/B 测试」筛选 → 本体「A/B 测试」对象的结论
//   → 对话里 Solo 也停在 abtest_promote 确认卡 → 英文对话框 → 原主线：没有测试的页面「优化」页签「A/B 测试」只有新建入口。
// 用法：在 HEAD + 本任务改动的树里生产构建到 .superpowers/t24-dist（vite build --outDir .superpowers/t24-dist/client；esbuild server/index.ts → .superpowers/t24-dist/server.js），
//   再 node --import tsx scripts/native-t24-walkthrough.mjs。环境变量：T24_OUT（默认 ~/Downloads/kumi-mockups/ptengine-native/impl-t24）、T24_PORT（默认 3178）、T24_DIST、CHROME_PATH、T24_PG。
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

const DIST = process.env.T24_DIST || ".superpowers/t24-dist";
if (!existsSync(join(DIST, "server.js"))) throw new Error("先生产构建到 " + DIST);
const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const OUT = process.env.T24_OUT || join(homedir(), "Downloads/kumi-mockups/ptengine-native/impl-t24");
mkdirSync(OUT, { recursive: true });
const PG_ADMIN = process.env.T24_PG || "postgres://postgres:postgres@127.0.0.1:5433/postgres";
const tmp = mkdtempSync(join(tmpdir(), "kumi-t24-"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok: !!ok, detail: ok ? "" : String(detail).slice(0, 600) });
  console.log(`${ok ? "✓" : "✗"} ${name}${ok ? "" : `  —— ${String(detail).slice(0, 600)}`}`);
  return !!ok;
};
const shots = [];

// ---------------------------------------------------------------- 临时库、对象存储、假服务、本地边缘
const pgAdmin = new pg.Client({ connectionString: PG_ADMIN });
await pgAdmin.connect();
const DB = `kumi_t24w_${randomBytes(3).toString("hex")}`;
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
const s3 = await startFakeS3("kumi-t24-walk");
const KEY = testEncryptionKey();
const dnsFile = join(tmp, "dns.json");
writeFileSync(dnsFile, "{}");
const CF = { token: "t24-token", accountId: "acc-t24", namespace: "ns-t24", zoneId: "zone-t24", kvNamespace: "kv-t24" };
const TARGET = "domains.kumi-t24.localhost";
const HOST = "lp.cica-t24.localhost";
const { startFakeCloudflare } = await import("../tests/helpers/fake-cloudflare.ts");
const { startFakeBackend } = await import("../tests/helpers/fake-ptengine-backend.ts");
const { startFakeEdge } = await import("../tests/helpers/fake-edge.ts");
const { startHttpsEdge } = await import("../tests/helpers/https-edge.ts");
const cf = await startFakeCloudflare({ ...CF, activateAfterMs: 3_600_000, hostnameMode: "auto" });
const edge = await startFakeEdge(cf, "t24-dispatch-secret");
const tls = await startHttpsEdge(edge, [HOST, "*.apps.localhost"]);
const TEMPLATE = `https://{name}.apps.localhost:${tls.port}/`;
Object.assign(process.env, {
  TEST_DB: "pg",
  DB_SMOKE: "1",
  TEST_PG_URL: DB_URL,
  ...s3.env,
  KUMI_ENCRYPTION_KEY: KEY,
  ALLOW_PRIVATE_INTEGRATIONS: "true",
  PRIVATE_INTEGRATION_HOSTS: `localhost,127.0.0.1,${HOST}`,
  CF_ACCOUNT_ID: CF.accountId,
  CF_API_TOKEN: CF.token,
  CF_API_BASE: cf.base,
  CF_PUBLISH_NAMESPACE: CF.namespace,
  CF_PUBLISH_URL_TEMPLATE: TEMPLATE,
  CF_SAAS_ZONE_ID: CF.zoneId,
  CF_SAAS_CNAME_TARGET: TARGET,
  CF_EDGE_KV_NAMESPACE_ID: CF.kvNamespace,
  KUMI_FAKE_DNS_FILE: dnsFile,
  PTENGINE_TRACKING_JS_HOST: "https://js.ptengine.example",
  PTENGINE_ABTEST_WRITE: "on",
});
delete process.env.PTENGINE_BLOCK_CONFIG_WRITE;
delete process.env.PTENGINE_V5_PUBLISH_SIDS;
const ptb = await startFakeBackend();
process.env.PTENGINE_BACKEND_URL = ptb.url;
const GOAL = { goal_id: randomUUID(), name: "领取试用装", event: "cta_trial" };
ptb.goals.splice(0, ptb.goals.length, GOAL);
// 假模型：对话里「推全吧」→ 加载技能 → abtest_promote（停在确认卡）
const { startScriptedModel, startApp } = await import("../tests/helpers/scripted-model.ts");
const model = await startScriptedModel();
let chatTarget = "";
model.setScript("t24-agent", (i) => {
  if (!/你是 Kumi/.test(i.system)) return { text: "A/B 测试收尾" };
  const steps = [
    { name: "load_skill", args: { name: "landing-page-analysis" } },
    { name: "abtest_promote", args: { id: chatTarget } },
  ];
  const s = steps[i.toolResults.length];
  return s ? { calls: [{ id: `c${i.toolResults.length}_${randomBytes(3).toString("hex")}`, name: s.name, args: s.args }] } : { text: "推全在后台进行，大约 5 分钟后页面就是版本 B。" };
});

const { setupTestDb } = await import("../tests/helpers/db.ts");
await setupTestDb("t24-walk");
await import("../server/assets/hooks");
const app = await startApp();
{
  const r = await app.request("/resources", "POST", { kind: "provider", name: "走查模型", data: { protocol: "openai", baseUrl: model.base, model: "t24-agent", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
  if (r.status !== 201) throw new Error("建模型连接失败 " + r.status);
}
const { repo } = await import("../server/db/data-source.ts");
const { Memberships, Domains, PtengineProfiles, Users, AbTests } = await import("../server/db/entities.ts");
const S = await import("../server/domains/service.ts");
const { registerDomainJobs } = await import("../server/domains/jobs.ts");
const { verifyValue } = await import("../server/domains/token.ts");
const { createAsset } = await import("../server/assets/repo.ts");
const { encrypt } = await import("../server/store");
const sched = await import("../server/engine/scheduler.ts");
const PUB = await import("../server/abtests/publish.ts");
const O = await import("../server/abtests/ontology.ts");
registerDomainJobs();
await PUB.registerAbTestPublishJob();
await O.registerAbTestDailyJob();
await (await import("../server/landing-pages/code.ts")).registerCodeRedeployJob();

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
async function profile(name) {
  const sid = `t24${randomBytes(3).toString("hex")}`;
  ptb.profiles.push({ sid, name, area: "JP", domain: "", primaryDomain: "", timeZone: "Asia/Tokyo" });
  ptb.accounts.find((a) => a.aid === "aid-ops").profiles.push(sid);
  const nowSec = Math.floor(Date.now() / 1000);
  const token = ptb.sign("aid-ops", nowSec, nowSec + 30 * 86400);
  const prof = await createAsset(ctx, "ptengine_profile", name, { sid, area: "JP", status: "connected", domains: [] });
  const t = Date.now();
  await repo(PtengineProfiles).insert({
    id: prof.id, workspaceId: ws, sid, area: "JP", accountId: "aid-ops", accountUid: "uid-ops", accountEmail: "ops@kumi.example", timeZone: "Asia/Tokyo",
    domains: "[]", status: "connected", statusReason: null, secret: encrypt(token), tokenVer: 1, tokenIssuedAt: t, tokenExpiresAt: t + 30 * 86_400_000,
    renewingUntil: null, importedBy: ownerId, importedAt: t, connectedBy: ownerId, connectedAt: t, updatedAt: t, v5Status: "not_enabled", v5CheckedAt: t,
  });
  return { id: prof.id, sid };
}
const SECS = {
  hero: { name: "首屏", h: "py-24 bg-[#f6e9c8]", title: "限时 ¥99 试用 7 天", text: "香料为零的 CICA 92% 修护精华。" },
  pain: { name: "烦恼", h: "py-16", title: "换季又泛红？", text: "早上遮瑕越来越厚，晚上不敢用任何东西……" },
  proof: { name: "成分证据", h: "py-20 bg-[#f7faf7]", title: "CICA 92%、香料为零", text: "积雪草提取物，与皮肤科医生共同开发。" },
  close: { name: "收尾 CTA", h: "py-12 bg-[#eef1ff]", title: "就 7 天，给现在的皮肤。", text: "¥99 先试", button: "领取试用装" },
};
const source = (title) =>
  `<!DOCTYPE html><html lang="zh"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="lpx-format" content="4"><title>${title}</title>` +
  `<style type="text/tailwindcss" data-pt-id="theme">@theme { }</style></head><body data-pt-id="root">` +
  Object.keys(SECS)
    .map((id) => {
      const s = SECS[id];
      const btn = s.button ? `<a data-pt-type="button" data-pt-id="${id}-b" data-pt-name="${s.button}" data-pt-track="cta_trial" href="#" class="inline-block rounded-full bg-[#041d47] px-6 py-2 text-[16px] text-[#ffffff]">${s.button}</a>` : "";
      return `<section data-pt-id="${id}" data-pt-name="${s.name}" class="${s.h} px-6"><div data-pt-type="container" data-pt-id="${id}-c" class="mx-auto max-w-[960px] flex flex-col gap-3"><h2 data-pt-type="text" data-pt-id="${id}-t" class="text-[28px] font-bold text-[#041d47]">${s.title}</h2><p data-pt-type="text" data-pt-id="${id}-p" class="text-[16px] text-[#555555]">${s.text}</p>${btn}</div></section>`;
    })
    .join("") +
  `</body></html>`;
async function testPage(name, domainId, path, o = {}) {
  const r = await ok("/landing-pages", "POST", { name });
  await ok(`/landing-pages/${r.id}/draft`, "PUT", { baseRev: r.draftRev, source: source(name) });
  const pub = await ok(`/landing-pages/${r.id}/publish`, "POST", { domainId, path });
  if (o.noTest) return { pageId: r.id, url: pub.url };
  const t = await ok(`/landing-pages/${r.id}/ab-tests`, "POST", {});
  const v = await ok(`/ab-tests/${t.id}/variant`);
  let vsrc = v.source.replace(">限时 ¥99 试用 7 天<", ">敏感肌也安心的 7 天<");
  // 版本 B 在「成分证据」后面加一块「用户口碑」（推全过渡窗口里会被 SDK 再插一次：去重样式隐藏第二个）
  const at = vsrc.search(/<section\b[^>]*data-pt-id="close"/);
  vsrc = vsrc.slice(0, at) + '<section data-pt-id="voice" data-pt-name="用户口碑" class="py-12 px-6 bg-[#fff7ed]"><div data-pt-type="container" data-pt-id="voice-c" class="mx-auto max-w-[960px]"><h2 data-pt-type="text" data-pt-id="voice-t" class="text-[24px] font-bold text-[#041d47]">92% 的人说泛红少了</h2></div></section>' + vsrc.slice(at);
  await ok(`/ab-tests/${t.id}/variant`, "PUT", { baseRev: v.rev, source: vsrc });
  await ok(`/ab-tests/${t.id}`, "PATCH", { name: o.testName ?? "首屏：价格诉求 → 信赖诉求", settings: { goal: { kind: "cta_click", ptId: "close-b" }, hypothesis: "敏感肌用户更在意安心，而不是价格" } });
  const plan = await ok(`/ab-tests/${t.id}/publish-plan`);
  if (plan.blocking.length) throw new Error("发布被拦 " + JSON.stringify(plan.blocking));
  await ok(`/ab-tests/${t.id}/publish`, "POST", { fingerprint: plan.fingerprint });
  for (let i = 0; i < 80; i++) {
    await sched._tickSchedulerOnce(Date.now() + 6_000);
    const row = await repo(AbTests).findOneBy({ id: t.id });
    if (row.status === "running") break;
    if (row.error) throw new Error("发布停下 " + row.error);
    await sleep(20);
  }
  const row = await repo(AbTests).findOneBy({ id: t.id });
  const e = ptb.engages.get(row.engageId);
  return { pageId: r.id, url: pub.url, testId: t.id, engageId: row.engageId, control: e.versions.find((x) => x.controlGroup).id, b: e.versions.find((x) => !x.controlGroup).id };
}

// ---------------------------------------------------------------- 备数据
const uk = await profile("英国站");
const dUk = await activeDomain(HOST, uk.id);
{
  const { getOntology, saveDraft, ensureCore } = await import("../server/ontology/defs.ts");
  const { publish } = await import("../server/ontology/publish.ts");
  const { ptenginePack } = await import("../server/ontology/packs/ptengine.ts");
  await ensureCore(ctx, "zh");
  await saveDraft(ctx, "core", { definition: ptenginePack.fragment({ integration: "ptengine", settings: { ptengine_profile_id: uk.sid }, locale: "zh", timezone: "Asia/Tokyo" }), expectedDraftHash: (await getOntology(ctx, "core")).data.draftHash });
  await publish(ctx, "core");
}
const P = {};
P.win = await testPage("CICA 修护精华 · 试用装", dUk, "/trial");
P.keep = await testPage("CICA 夏季主推", dUk, "/summer", { testName: "首屏：价格诉求 → 安心诉求" });
P.chat = await testPage("CICA 对话里推全", dUk, "/chat", { testName: "对话里推全" });
P.del = await testPage("CICA 删除走查", dUk, "/del", { testName: "要删掉的测试" });
P.plain = await testPage("普通发布页", dUk, "/plain", { noTest: true });
chatTarget = P.chat.pageId;
const ago = (n) => Date.now() - n * 86_400_000;
for (const t of [P.win, P.chat]) {
  await repo(AbTests).update({ id: t.testId }, { publishedAt: ago(8) });
  ptb.abData.set(t.control, { views: 2410, conversions: 241 });
  ptb.abData.set(t.b, { views: 2388, conversions: 318 });
}
await repo(AbTests).update({ id: P.keep.testId }, { publishedAt: ago(10) });
ptb.abData.set(P.keep.control, { views: 2310, conversions: 300 });
ptb.abData.set(P.keep.b, { views: 2290, conversions: 238 });
// 胜率：版本 B 0.97（对照组 0.03）；保留原版的那个测试原版胜出——假后端只有一个全局胜率，按版本 id 换算（替身在报告里按 abProbBy 取）
ptb.abProb = 0.97;
ptb.abProbBy = new Map([[P.keep.b, 0.03], [P.keep.control, 0.97]]);
// 删除走查的测试：先停止并记结论（未判出胜者）
{
  const sp = await ok(`/ab-tests/${P.del.testId}/stop-plan`);
  await ok(`/ab-tests/${P.del.testId}/stop`, "POST", { fingerprint: sp.fingerprint, conclusion: true });
  for (let i = 0; i < 20 && (await repo(AbTests).findOneBy({ id: P.del.testId })).stage; i++) await sched._tickSchedulerOnce(Date.now() + 1000);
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
const wantPort = Number(process.env.T24_PORT || 3178);
const PORT = (await portFree(wantPort)) ? wantPort : await freePort();
const BASE = `http://127.0.0.1:${PORT}`;
const dataDir = join(tmp, "data");
mkdirSync(dataDir, { recursive: true });
const SETTLE_MS = 20_000;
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
    CF_PUBLISH_URL_TEMPLATE: TEMPLATE,
    CF_SAAS_ZONE_ID: CF.zoneId,
    CF_SAAS_CNAME_TARGET: TARGET,
    CF_EDGE_KV_NAMESPACE_ID: CF.kvNamespace,
    KUMI_FAKE_DNS_FILE: dnsFile,
    NODE_EXTRA_CA_CERTS: tls.caFile,
    PTENGINE_BACKEND_URL: process.env.PTENGINE_BACKEND_URL,
    PTENGINE_TRACKING_JS_HOST: "https://js.ptengine.example",
    PTENGINE_ABTEST_WRITE: "on",
    ALLOW_PRIVATE_INTEGRATIONS: "true",
    PRIVATE_INTEGRATION_HOSTS: `127.0.0.1,localhost,${HOST}`,
    ABTEST_PROMOTE_SETTLE_MS: String(SETTLE_MS),
    ABTEST_PROMOTE_READBACK_MS: "1500",
    PRESTOP_DELAY_MS: "0",
    DRAIN_TIMEOUT_MS: "0",
  }),
  stdio: ["ignore", "pipe", "pipe"],
});
let logs = "";
proc.stdout.on("data", (d) => (logs += d));
proc.stderr.on("data", (d) => (logs += d));
console.log(`Kumi 生产构建 PID ${proc.pid}，端口 ${PORT}；本地边缘 https 端口 ${tls.port}`);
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
  await tls.close();
  await edge.close();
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
  const c = await browser.newContext({ viewport: { width, height }, locale, ignoreHTTPSErrors: true });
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
async function shot(page, name, o = {}) {
  const file = join(OUT, `${name}.png`);
  await page.screenshot({ path: file, ...o });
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
async function waitStatus(page, testId, pred, ms = 90_000) {
  const t0 = Date.now();
  for (;;) {
    const v = (await api(page, `/ab-tests/${testId}`)).body;
    if (pred(v)) return v;
    if (Date.now() - t0 > ms) throw new Error(`等测试状态超时：${JSON.stringify({ status: v?.status, end: v?.end })}`);
    await sleep(500);
  }
}
async function openAsset(page, testId) {
  await page.goto(`${BASE}/#/assets/${testId}`);
  await page.waitForSelector("[data-abtest-asset]", { timeout: 60_000 });
}

/**
 * 访客视角：Ptengine SDK 的替身（路由拦截 https://js.ptengine.example/<sid>.js）——按假后端里这个档案在投放的体验记录，访客一律分到版本 B，
 * 照版本 B 的改动清单（53 隐藏 / 54 替换、插前、插后 / 56 挪）改页面；下发期间页面先隐藏（防闪烁），改完再显示。记录停了就什么都不下发。
 */
async function visitorCtx(width = 1280, height = 900) {
  const c = await browser.newContext({ viewport: { width, height }, ignoreHTTPSErrors: true });
  await c.route("https://js.ptengine.example/**", async (route) => {
    const sid = new URL(route.request().url()).pathname.replace(/^\//, "").replace(/\.js$/, "");
    const live = [...ptb.engages.values()].filter((e) => e.sid === sid && !e.deletedAt && e.status === "RUNNING");
    const list = live.map((e) => {
      const b = e.versions.find((x) => !x.controlGroup);
      return { url: e.baseURL, changes: (b?.terminals ?? []).find((t) => t.inline?.length)?.inline ?? [] };
    });
    const body = list.length
      ? `(function(){var L=${JSON.stringify(list)};var here=location.origin+location.pathname;var hit=L.filter(function(x){return x.url===here});if(!hit.length){window.__ptDone=true;window.__ptNone=true;return}` +
        `document.documentElement.classList.add("pt-async-hide");var st=document.createElement("style");st.id="pt-anti-flicker";st.textContent=".pt-async-hide{opacity:0!important}";document.head.appendChild(st);` +
        `function frag(h){var t=document.createElement("template");t.innerHTML=h;return t.content.firstElementChild}` +
        `function apply(){window.__ptApplied=0;hit.forEach(function(x){x.changes.forEach(function(c){` +
        `if(c.type===53){var e=document.querySelector(c.elementStyle.selector.string);if(e)e.style.setProperty(c.elementStyle.property.string,c.elementStyle.value.string,c.elementStyle.important&&c.elementStyle.important.boolean?"important":"")}` +
        `else if(c.type===54){var e2=document.querySelector(c.elementContent.selector.string);if(!e2)return;var n=frag(c.elementContent.html.string);var m=c.elementContent.mode;if(m===0)e2.replaceWith(n);else if(m===3)e2.before(n);else if(m===4)e2.after(n)}` +
        `else if(c.type===56){var a=document.querySelector(c.elementMove.selector.string),t2=document.querySelector(c.elementMove.targetSelector.string);if(a&&t2){if(c.elementMove.mode===2)t2.before(a);else t2.after(a)}}` +
        `window.__ptApplied++})});document.documentElement.classList.remove("pt-async-hide");window.__ptDone=true}` +
        `if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",apply);else apply()})();`
      : `/* 这个档案没有在投放的体验记录 */window.__ptDone=true;window.__ptNone=true;`;
    await route.fulfill({ status: 200, contentType: "application/javascript", body });
  });
  return c;
}
async function visit(c, url) {
  const page = await c.newPage();
  await page.goto(`${url}?v=${Date.now()}`, { waitUntil: "load" });
  await page.waitForFunction(() => window.__ptDone === true, null, { timeout: 10_000 }).catch(() => {});
  await sleep(300);
  const info = await page.evaluate(() => {
    const voices = [...document.querySelectorAll('[data-pt-id="voice"]')];
    return {
      hero: document.querySelector('[data-pt-id="hero-t"]')?.textContent ?? "",
      voices: voices.length,
      voicesVisible: voices.filter((v) => getComputedStyle(v).display !== "none").length,
      hidden: document.documentElement.classList.contains("pt-async-hide"),
      antiFlicker: !!document.getElementById("pt-anti-flicker"),
      sdkNone: window.__ptNone === true,
      applied: window.__ptApplied ?? 0,
      promoteMarker: document.querySelector("style[data-kumi-promote]")?.getAttribute("data-kumi-promote") ?? null,
    };
  });
  return { page, info };
}

async function ui() {
  // ── 1. 测试中，访客分到版本 B：成品是原版，SDK 在浏览器里叠版本 B 的改动（首屏换、插一块「用户口碑」）
  const vis = await visitorCtx();
  {
    const { page, info } = await visit(vis, P.win.url);
    check("测试中的访客（版本 B）：成品是原版、SDK 叠上版本 B（首屏「敏感肌也安心的 7 天」、插入「用户口碑」一块、防闪烁下发后撤掉）", info.hero === "敏感肌也安心的 7 天" && info.voices === 1 && info.applied >= 2 && !info.hidden, JSON.stringify(info));
    await shot(page, "1280-01-visitor-running-b");
    await page.close();
  }

  // ── 2. 资产详情：判出胜者的结论框里「推全版本 B…」为主、「保留原版并结束…」为次 → 推全对话框（1440 / 1280 完整、三件事）
  const { c, page } = await openCtx(1440, 900);
  await home(page);
  await openAsset(page, P.win.testId);
  await page.waitForSelector("[data-abtest-result='winner'] [data-abtest-end-actions='b']", { timeout: 60_000 });
  await page.locator("[data-abtest-result]").scrollIntoViewIfNeeded();
  await sleep(300);
  const btnOrder = await page.$$eval("[data-abtest-end-actions='b'] button", (els) => els.map((e) => e.textContent?.trim()));
  check("判出版本 B 胜出：结论框里先「推全版本 B…」（主按钮）后「保留原版并结束…」", btnOrder[0]?.startsWith("推全版本 B") && btnOrder[1]?.startsWith("保留原版并结束"), JSON.stringify(btnOrder));
  await shot(page, "1440-02-winner-actions");
  await page.click("[data-abtest-end-actions='b'] [data-abtest-promote]");
  await page.waitForSelector("[data-abtest-promote-card]", { timeout: 30_000 });
  await sleep(500);
  const cardText = await page.evaluate(() => document.querySelector("[data-abtest-promote-dialog]")?.innerText ?? "");
  check(
    "推全卡写明三件事：版本 B 写成页面的新修订并重新发布（第几版 → 新的一版、改了哪几块、可撤回）、Ptengine 里停止投放（先让所有访客看到版本 B，约 5 分钟）、结论写进本体（那一句话）",
    /版本 B 写成页面的新修订并重新发布/.test(cardText) && /线上第 \d+ 版 → 新的一版/.test(cardText) && /敏感肌也安心的 7 天/.test(cardText) && /可以撤回/.test(cardText) && /Ptengine 里这个测试停止投放/.test(cardText) && /约 5 分钟/.test(cardText) && /结论写进本体/.test(cardText) && /版本 B 胜出，胜率 97%，达成率 \+33%/.test(cardText),
    cardText.slice(0, 900),
  );
  check("推全卡顶上一行判胜数：版本 B 胜出 · 胜率 97% · 版本 B 达成率 +33% · 测了 9 天", /版本 B 胜出 · 胜率 97% · 版本 B 达成率 \+33% · 测了 9 天/.test(cardText), cardText.slice(0, 300));
  const dlg1 = await fullyVisible(page, "[data-abtest-promote-dialog]");
  check("1440：推全对话框完整在视口里、不横向溢出", dlg1.ok, JSON.stringify(dlg1));
  await shot(page, "1440-03-promote-dialog");
  await page.setViewportSize({ width: 1280, height: 800 });
  await sleep(400);
  const dlg2 = await page.evaluate(() => {
    const d = document.querySelector("[data-abtest-promote-dialog]");
    const r = d.getBoundingClientRect();
    const body = d.querySelector("[data-slot='dialog-body']") ?? d;
    return { top: r.top, bottom: r.bottom, vh: innerHeight, right: r.right, vw: innerWidth, scrolls: body.scrollHeight > body.clientHeight, footer: !!d.querySelector("[data-abtest-end-confirm]") && d.querySelector("[data-abtest-end-confirm]").getBoundingClientRect().bottom <= innerHeight };
  });
  check("1280×800：推全对话框不超出视口（正文可滚、确认按钮看得见）", dlg2.top >= 0 && dlg2.bottom <= dlg2.vh + 0.5 && dlg2.right <= dlg2.vw && dlg2.footer, JSON.stringify(dlg2));
  await shot(page, "1280-03-promote-dialog");
  await page.setViewportSize({ width: 1440, height: 900 });
  await sleep(300);
  // Esc 不推全
  await page.keyboard.press("Escape");
  await sleep(400);
  check("Esc 关掉对话框、测试还在测试中", (await api(page, `/ab-tests/${P.win.testId}`)).body.status === "running");

  // ── 3. 确认推全 → 进度逐步打勾 → 等新页面生效（大约还要 N 分钟）
  await page.click("[data-abtest-end-actions='b'] [data-abtest-promote]");
  await page.waitForSelector("[data-abtest-promote-card]");
  await page.click("[data-abtest-end-confirm]");
  await page.waitForSelector("[data-abtest-end='running']", { timeout: 30_000 });
  await waitStatus(page, P.win.testId, (v) => v.end?.stage === "promote_settle" && v.end?.waitUntil, 90_000);
  await page.waitForFunction(() => document.querySelector("[data-stage='promote_settle']")?.getAttribute("data-state") === "current", null, { timeout: 30_000 });
  await sleep(600);
  const prog = await page.evaluate(() => ({ text: document.querySelector("[data-abtest-end]")?.innerText ?? "", states: [...document.querySelectorAll("[data-abtest-end] [data-stage]")].map((e) => [e.getAttribute("data-stage"), e.getAttribute("data-state")]) }));
  check("推全进度：写修订、重新发布、过渡已打勾，当前「等新页面在各地生效（大约还要 1 分钟）」，说明页面一直能正常访问", prog.states.slice(0, 3).every((s) => s[1] === "done") && prog.states[3][1] === "current" && /大约还要 1 分钟/.test(prog.text) && /页面一直能正常访问/.test(prog.text), JSON.stringify(prog));
  await page.locator("[data-abtest-end]").scrollIntoViewIfNeeded();
  await shot(page, "1440-04-promoting-settle");

  // ── 4. 这时的访客：成品已是版本 B（单版 + 去重样式），SDK 还在下发插入改动 → DOM 里两块「用户口碑」，只看得到一块
  {
    const { page: vp, info } = await visit(vis, P.win.url);
    check("推全过渡窗口里的访客：成品已是版本 B、SDK 仍插入「用户口碑」——DOM 里 2 块、看得见的只有 1 块（第二个被去重样式隐藏），首屏是版本 B", info.hero === "敏感肌也安心的 7 天" && info.voices === 2 && info.voicesVisible === 1 && !!info.promoteMarker, JSON.stringify(info));
    await shot(vp, "1280-05-visitor-promoting");
    await vp.close();
  }

  // ── 5. 已推全：toast、结束说明、结论那一句、撤回入口；本体对象
  const done = await waitStatus(page, P.win.testId, (v) => v.status === "promoted" || !!v.end?.failed, SETTLE_MS + 60_000);
  check("等生效常量过后停掉 Ptengine 里的测试、写结论 → 已推全", done.status === "promoted" && done.conclusion?.kind === "b_won", JSON.stringify(done.end));
  check("Ptengine 里这条记录已停止、版本 B 100%", ptb.engages.get(P.win.engageId).status === "PAUSE" && ptb.engages.get(P.win.engageId).versions.find((x) => !x.controlGroup).rate === 1);
  await page.waitForSelector("[data-abtest-ended='promoted']", { timeout: 30_000 });
  await sleep(600);
  const ended = await page.evaluate(() => document.querySelector("[data-abtest-panel]")?.innerText ?? "");
  check("结束后写「已推全：页面现在就是版本 B（第 N 版）」、结论那一句（已写进本体）、「撤回推全…」", /已推全：页面现在就是版本 B（第 \d+ 版）/.test(ended) && /版本 B 胜出，胜率 97%/.test(ended) && /已写进本体/.test(ended) && !!(await page.$("[data-abtest-undo]")), ended.slice(0, 700));
  await shot(page, "1440-06-promoted");
  {
    const { page: vp, info } = await visit(vis, P.win.url);
    check("推全后的访客：SDK 对这一页什么都不下发（记录停了）、没有防闪烁遮罩，页面直接就是版本 B，「用户口碑」只有一块", info.sdkNone && !info.antiFlicker && !info.hidden && info.hero === "敏感肌也安心的 7 天" && info.voices === 1, JSON.stringify(info));
    await shot(vp, "1280-07-visitor-promoted");
    await vp.close();
  }

  // ── 6. 撤回推全：ConfirmDialog → 页面写回原版并重新发布；测试仍是已推全、不重新开始
  await page.click("[data-abtest-undo]");
  await page.waitForSelector("[data-abtest-undo-dialog]", { timeout: 30_000 });
  await sleep(400);
  const undoText = await page.evaluate(() => document.querySelector("[role=alertdialog]")?.innerText ?? "");
  check("撤回推全的确认：写明从第 N 版（版本 B）回到原版第 M 版、草稿也写回原版、测试不会重新开始", /从第 \d+ 版（版本 B）回到原版第 \d+ 版/.test(undoText) && /不会重新开始/.test(undoText), undoText.slice(0, 400));
  await shot(page, "1440-08-undo-dialog");
  await page.getByRole("button", { name: "撤回推全", exact: true }).click();
  const undone = await waitStatus(page, P.win.testId, (v) => !!v.undoneAt || !!v.end?.failed, 60_000);
  check("撤回推全做完：测试仍是已推全、记了撤回、结论留着", undone.status === "promoted" && !!undone.undoneAt && undone.conclusion?.kind === "b_won", JSON.stringify(undone.end));
  await page.waitForSelector("[data-abtest-ended='undone']", { timeout: 30_000 });
  await sleep(500);
  await shot(page, "1440-09-undone");
  {
    const { page: vp, info } = await visit(vis, P.win.url);
    check("撤回后的访客：页面回到原版（首屏「限时 ¥99 试用 7 天」、没有「用户口碑」），SDK 仍不下发（测试没有重新开始）", info.hero === "限时 ¥99 试用 7 天" && info.voices === 0 && info.sdkNone, JSON.stringify(info));
    await vp.close();
  }

  // ── 7. 原版胜出：「保留原版并结束…」为主 → 已保留原版、页面单版
  await openAsset(page, P.keep.testId);
  await page.waitForSelector("[data-abtest-end-actions='control']", { timeout: 60_000 });
  const order2 = await page.$$eval("[data-abtest-end-actions='control'] button", (els) => els.map((e) => e.textContent?.trim()));
  check("判出原版胜出：先「保留原版并结束…」（主按钮）后「推全版本 B…」", order2[0]?.startsWith("保留原版并结束") && order2[1]?.startsWith("推全版本 B"), JSON.stringify(order2));
  await page.click("[data-abtest-end-actions='control'] [data-abtest-keep]");
  await page.waitForSelector("[data-abtest-keep-card]", { timeout: 30_000 });
  await sleep(400);
  const keepText = await page.evaluate(() => document.querySelector("[data-abtest-keep-dialog]")?.innerText ?? "");
  check("保留原版卡：停止投放、页面恢复只有原版、结论（原版胜出）写进本体", /Ptengine 里这个测试停止投放/.test(keepText) && /页面恢复成只有原版/.test(keepText) && /原版胜出/.test(keepText), keepText.slice(0, 600));
  await shot(page, "1440-10-keep-dialog");
  await page.click("[data-abtest-end-confirm]");
  const kept = await waitStatus(page, P.keep.testId, (v) => v.status === "kept" && !v.end, 60_000);
  check("保留原版并结束 → 已保留原版、结论「原版胜出」", kept.conclusion?.kind === "control_won");
  await page.waitForSelector("[data-abtest-ended='kept']", { timeout: 30_000 });
  await sleep(400);
  await shot(page, "1440-11-kept");
  {
    const { page: vp, info } = await visit(vis, P.keep.url);
    check("保留原版后的访客：原版、没有 SDK 改动", info.hero === "限时 ¥99 试用 7 天" && info.voices === 0 && info.sdkNone, JSON.stringify(info));
    await vp.close();
  }

  // ── 8. 删除测试：资产详情底部「删除测试…」→ 不可逆确认卡 → 删掉、回到资产库
  await openAsset(page, P.del.testId);
  await page.click("[data-abtest-delete]");
  await page.waitForSelector("[data-abtest-delete-card]", { timeout: 30_000 });
  await sleep(400);
  const delText = await page.evaluate(() => document.querySelector("[role=alertdialog]")?.innerText ?? "");
  check("删除卡：不进回收站、Ptengine 里的记录一起删、写进本体的结论一起删、落地页不受影响", /不进回收站/.test(delText) && /Ptengine 里这条测试记录一起删掉/.test(delText) && /结论一起删掉/.test(delText) && /不受影响/.test(delText), delText.slice(0, 600));
  await shot(page, "1440-12-delete-dialog");
  await page.getByRole("button", { name: "删除测试", exact: true }).click();
  await page.waitForFunction(() => location.hash.startsWith("#/assets") && !location.hash.includes("ab_test"), null, { timeout: 30_000 });
  check("删除后回到资产库、Ptengine 里的记录删了", !!ptb.engages.get(P.del.engageId).deletedAt && (await api(page, `/ab-tests/${P.del.testId}`)).status === 404);

  // ── 9. 资产库「A/B 测试」筛选：看得到各个测试与状态
  await page.goto(`${BASE}/#/assets`);
  await page.waitForSelector("button[aria-label='类型']", { timeout: 30_000 });
  await page.click("button[aria-label='类型']");
  await page.getByRole("option", { name: "A/B 测试", exact: true }).click();
  await sleep(1200);
  const lib = await page.evaluate(() => document.querySelector("main")?.innerText ?? document.body.innerText);
  check("资产库「A/B 测试」筛选：列出推全的、保留原版的测试，状态写「已推全」「保留原版」；删掉的不在", /首屏：价格诉求 → 信赖诉求/.test(lib) && /已推全/.test(lib) && /保留原版/.test(lib) && !/要删掉的测试/.test(lib), lib.slice(0, 800));
  await shot(page, "1440-13-library-abtests");

  // ── 10. 本体「A/B 测试」对象：结论跟上
  await page.goto(`${BASE}/#/ontology/core?tab=objects&type=ab_test`);
  await sleep(3000);
  const onto = await page.evaluate(() => document.body.innerText);
  check("本体「A/B 测试」对象里看得到这几个测试与结论（b_won / control_won 以选项名显示）", /首屏：价格诉求 → 信赖诉求/.test(onto) && /首屏：价格诉求 → 安心诉求/.test(onto), onto.slice(0, 900));
  await shot(page, "1440-14-ontology-objects");
  await c.close();

  // ── 11. 对话里 Agent 的推全卡：Solo 也停在卡上（两宽完整），不确认就不动
  {
    const { c: c3, page: p3 } = await openCtx(1440, 900);
    await home(p3);
    await api(p3, "/settings/assistant", "PUT", { permissions: { approval: "solo" } });
    const ses = await api(p3, "/sessions", "POST", { build: { kind: "landing_page", target: { id: P.chat.pageId } } });
    await p3.goto(`${BASE}/#/c/${ses.body.id}`);
    await p3.waitForSelector("[data-composer-root] textarea", { timeout: 30_000 });
    await p3.click("[data-composer-root] textarea");
    await p3.keyboard.type("版本 B 赢了，推全吧");
    await p3.keyboard.press("Enter");
    await p3.waitForSelector("[data-abtest-promote-card]", { timeout: 60_000 });
    await sleep(800);
    const cc = await p3.evaluate(() => document.body.innerText);
    const st = (await api(p3, `/ab-tests/${P.chat.testId}`)).body.status;
    check("对话里 Solo 也停在推全确认卡：标题「推全 A/B 测试「对话里推全」的版本 B」、按钮「推全版本 B」、同一份三件事；没确认测试还在测试中", /推全 A\/B 测试「对话里推全」的版本 B/.test(cc) && /版本 B 写成页面的新修订并重新发布/.test(cc) && st === "running", cc.slice(0, 600));
    await shot(p3, "1440-15-chat-card");
    await p3.setViewportSize({ width: 1280, height: 800 });
    await sleep(500);
    await shot(p3, "1280-15-chat-card");
    const vis2 = await fullyVisible(p3, "[data-abtest-promote-card]");
    check("1280：对话里的推全卡宽度完整、不横向溢出（高时可往下滚）", vis2.rect && vis2.rect.right <= vis2.vw && !vis2.overflowX?.length, JSON.stringify(vis2));
    await api(p3, "/settings/assistant", "PUT", { permissions: { approval: "ask" } });
    await c3.close();
  }

  // ── 12. 英文对话框：无残留中文、不说 experiment
  {
    const { c: c4, page: p4 } = await openCtx(1440, 900, "en-US");
    await home(p4);
    await openAsset(p4, P.chat.testId);
    await p4.waitForSelector("[data-abtest-end-actions='b'] [data-abtest-promote]", { timeout: 60_000 });
    await p4.click("[data-abtest-end-actions='b'] [data-abtest-promote]");
    await p4.waitForSelector("[data-abtest-promote-card]", { timeout: 30_000 });
    await sleep(500);
    const en = await p4.evaluate(() => {
      const d = document.querySelector("[data-abtest-promote-dialog]");
      const clone = d.cloneNode(true);
      clone.querySelectorAll("[data-user-content]").forEach((x) => x.remove());
      // 测试名与页面名是用户写的内容（嵌在译好的句子里）：去掉再看有没有中文残留
      return { all: d.innerText, ui: clone.innerText.replaceAll("CICA 对话里推全", "").replaceAll("对话里推全", "").replaceAll("英国站", "") };
    });
    check("英文推全对话框：三件事都有英文、界面文字没有中文残留、不说 experiment", /Save version B as a new page revision and republish/.test(en.all) && /Ptengine/.test(en.all) && /Save the conclusion to the ontology/.test(en.all) && !/[一-鿿]/.test(en.ui) && !/experiment/i.test(en.all), en.ui.slice(0, 900));
    await shot(p4, "1440-16-promote-dialog-en");
    await c4.close();
  }

  // ── 13. 原主线：没有测试的页面，「优化」页签「A/B 测试」只有新建入口
  {
    const { c: c5, page: p5 } = await openCtx(1440, 900);
    await home(p5);
    await p5.goto(`${BASE}/#/landing-pages/${P.plain.pageId}/optimize`);
    await p5.waitForSelector("[data-lp-optimize-page] [data-lp-abtest]:not([data-lp-abtest='loading'])", { timeout: 60_000 });
    await sleep(500);
    const t = await p5.evaluate(() => document.querySelector("#lp-abtest")?.innerText ?? "");
    check("原主线：没有测试的页面「优化」页签没有收尾按钮、没有进度、没有已结束列表，只有「新建 A/B 测试」与「这页还没有做过 A/B 测试。」", /新建 A\/B 测试/.test(t) && /这页还没有做过 A\/B 测试/.test(t) && !(await p5.$("[data-abtest-promote]")) && !(await p5.$("[data-abtest-end]")) && !(await p5.$("[data-lp-abtest-ended]")), t.slice(0, 300));
    await shot(p5, "1440-17-mainline");
    await c5.close();
  }
  await vis.close();
}
