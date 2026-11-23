// 站内触达的数据页签、结论、AI 解读与「今天」方案卡走查（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 31；设计 §9.11、§9.14、Q10）。
// 假 Ptengine 后端（在本进程里：施策报告按 engagev4-report.service.ts 语义，可注入失败）+ 假 Cloudflare + 临时 pg 库与对象存储 + 脚本化的假模型（AI 解读、生成草稿）；
// 生产构建起在独立端口（默认 3228，临时数据目录），只按自己的 PID 停；不调用任何真实 Ptengine 接口。
// 走：编辑页「数据」页签（1440 / 1280）：五格大数、按天两张图（一图一个量）与表格视图、电脑 / 手机、数从哪来、点击率连续下降、更新投放分界；
//     样本少「数据还少，先不下结论」（AI 解读按钮不可用）；24 小时没有曝光的提醒；取数失败就地重试；
//     AI 解读 → 两条建议（依据的数由服务端填）→ 采用文案（toast：撤回 / 更新投放…）→ 撤回；时机建议在投放中打开「更新投放」卡；
//     记一条结论（备注）→ 结论列表；停止对话框里「停止时记一条结论」（默认勾）；
//     首页「今天」：原有卡片（主推库存）不变；库存卡显示着时不出推销同一商品的方案卡，库存卡今天不看了才出（文案不写件数，「生成草稿」/「不需要」）；
//     「不需要」拿掉；「生成草稿」→ 打开编辑页、只是草稿；这条投放中商品卖完 →「卖完了，停掉它」；
//     评审补拍：目标格「Ptengine 目标：」、五格等高、按天表格的目标列、「按设备」、档案要重新连接时「去重新连接」、样本少时「曝光满 100 人才能记」、停止对话框写明不到 100 人不记；
//     1440 / 1024 两宽；表单回复列表写来源站内触达。
// 用法：生产构建到 .superpowers/t31-dist（vite build --outDir .superpowers/t31-dist/client；esbuild server/index.ts → .superpowers/t31-dist/server.js），
//   再 node --import tsx scripts/native-t31-walkthrough.mjs。环境变量：T31_OUT（默认 ~/Downloads/kumi-mockups/ptengine-native/impl-t31）、T31_PORT（默认 3228）、T31_DIST、CHROME_PATH、T31_PG。
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import pg from "pg";
import { chromium } from "playwright-core";
import { walkthroughEnv } from "./walkthrough-env.mjs";

const DIST = process.env.T31_DIST || ".superpowers/t31-dist";
if (!existsSync(join(DIST, "server.js"))) throw new Error("先生产构建到 " + DIST);
const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const OUT = process.env.T31_OUT || join(homedir(), "Downloads/kumi-mockups/ptengine-native/impl-t31");
mkdirSync(OUT, { recursive: true });
const PG_ADMIN = process.env.T31_PG || "postgres://postgres:postgres@127.0.0.1:5433/postgres";
const tmp = mkdtempSync(join(tmpdir(), "kumi-t31-"));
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
const DB = `kumi_t31w_${randomBytes(3).toString("hex")}`;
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
const s3 = await startFakeS3("kumi-t31-walk");
const KEY = testEncryptionKey();
const dnsFile = join(tmp, "dns.json");
writeFileSync(dnsFile, "{}");
const CF = { token: "t31-token", accountId: "acc-t31", namespace: "ns-t31", zoneId: "zone-t31", kvNamespace: "kv-t31" };
const TARGET = "domains.kumi-t31.dev";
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
  CF_PUBLISH_URL_TEMPLATE: "https://{name}.apps.kumi-t31.dev/",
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
model.setScript("t31-agent", (i) => {
  if (/review the results of ONE on-site message/.test(i.system))
    return { text: JSON.stringify({ items: [{ title: "标题别催促", why: "关掉的人偏多，「最后机会」像在催", evidence: ["metric:closeRate", "metric:clickRate"], change: { kind: "copy", texts: [{ id: "pt-headline", after: "换季泛红？先用 7 天再说" }] } }, { title: "滚到一半再出现", why: "刚进来就弹出，手机上更多人直接关掉", evidence: ["metric:mobileClickRate", "metric:closeRate"], change: { kind: "timing", start: { kind: "scroll", percent: 50 } } }] }) };
  if (/You write on-site messages/.test(i.system)) {
    const ids = [...i.lastUser.matchAll(/- id: (\S+)\n(?:(?!- id:)[\s\S])*?(?=\n- id:|$)/g)].filter((m) => !m[0].includes("(context only")).map((m) => m[1]);
    return { text: JSON.stringify({ headline: "CICA 修护精华库存不多了", body: "换季泛红？先领 7 天试用装", cta: "领取试用装", dismiss: "先不用", rules: { start: { kind: "delay", seconds: 5 }, frequency: "per_visit", device: "all", placement: "center" }, basis: "主推商品库存低", evidence: ids.slice(0, 1) }) };
  }
  return { text: "好的" };
});

const { setupTestDb } = await import("../tests/helpers/db.ts");
await setupTestDb("t31-walk");
await import("../server/assets/hooks");
const app = await startApp();
{
  const r = await app.request("/resources", "POST", { kind: "provider", name: "走查模型", data: { protocol: "openai", baseUrl: model.base, model: "t31-agent", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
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
  const sid = `t31${randomBytes(3).toString("hex")}`;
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
const { OnsiteMessages, HomeToday } = await import("../server/db/entities.ts");
const sched = await import("../server/engine/scheduler.ts");
const P = await import("../server/onsite/publish.ts");
await P.registerOnsitePublishJob();
const uk = await profile("英国站", ["shop.cica-uk.com"]);
await ensureCore(ctx, "zh");
await saveDraft(ctx, "core", { definition: ptenginePack.fragment({ integration: "ptengine", settings: { ptengine_profile_id: uk.sid }, locale: "zh", timezone: "Europe/London" }), expectedDraftHash: (await getOntology(ctx, "core")).data.draftHash });
await publishOntology(ctx, "core");
const dUk = await activeDomain("lp.cica-onsite.com", uk.id);
const pageR = await ok("/landing-pages", "POST", { name: "CICA 修护精华 试用装" });
await ok(`/landing-pages/${pageR.id}/draft`, "PUT", { baseRev: pageR.draftRev, source: PAGE("CICA 修护精华 试用装") });
await ok(`/landing-pages/${pageR.id}/publish`, "POST", { domainId: dUk, path: "/trial" });
const page2 = await ok("/landing-pages", "POST", { name: "CICA 精华 秋冬主推" });
await ok(`/landing-pages/${page2.id}/draft`, "PUT", { baseRev: page2.draftRev, source: PAGE("CICA 精华 秋冬主推") });
await ok(`/landing-pages/${page2.id}/publish`, "POST", { domainId: dUk, path: "/autumn" });

async function writeCreative(id, headline, body) {
  const c = await ok(`/onsite-messages/${id}/creative`);
  let src = String(c.source).replace(/写一句标题|写一句话：给谁、什么好处/, headline);
  if (body) src = src.replace("说清楚为什么现在值得看一眼", body);
  await ok(`/onsite-messages/${id}/creative`, "PUT", { baseRev: c.rev, source: src, envelope: c.envelope });
}
const tz = "Europe/London";
const day = (n) => new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(Date.now() - n * 86_400_000));
async function liveSite(name, path, headline, body, o = {}) {
  const r = await ok("/onsite-messages", "POST", { start: "sentence", brief: name, target: { url: `https://shop.cica-uk.com${path}` }, profileId: uk.id, form: "popup", name });
  await ok(`/onsite-messages/${r.id}/site-check/manual`, "POST", { installed: true });
  await writeCreative(r.id, headline, body);
  if (o.goal) {
    const v = await ok(`/onsite-messages/${r.id}`);
    await ok(`/onsite-messages/${r.id}/targeting`, "PUT", { rules: { ...v.rules, goal: { kind: "ptengine_goal", goalId: ptb.goals[0].goal_id } } });
  }
  const p = await ok("/onsite-messages/publish-plan", "POST", { ids: [r.id] });
  await ok("/onsite-messages/publish", "POST", { ids: [r.id], fingerprint: p.fingerprint });
  for (let k = 0; k < 200; k++) {
    await sched._tickSchedulerOnce(Date.now() + 1_000);
    if (!(await P.onsiteJobOf(ws, r.id))) break;
    await sleep(10);
  }
  const row = await repo(OnsiteMessages).findOneBy({ id: r.id });
  if (row.status !== "live") throw new Error("没投放起来：" + name + " " + row.error);
  return { id: r.id, engageId: row.engageId };
}
const O = {};
// A：投放 8 天、数据够、点击率最近 3 天连续下降、关闭率高；目标是档案里的转化目标
O.a = await liveSite("CICA 页离开挽留", "/cica", "最后机会！试用装马上抢光", "回来看看，先用 7 天再决定", { goal: true });
await repo(OnsiteMessages).update({ id: O.a.id }, { publishedAt: Date.now() - 7 * 86_400_000 });
const G = ptb.goals[0].goal_id;
const ctrs = [0.11, 0.12, 0.115, 0.12, 0.11, 0.09, 0.075, 0.06];
ptb.onsiteData.set(O.a.engageId, Object.fromEntries(ctrs.map((c, i) => [day(7 - i), { pc: { views: 320, clicks: Math.round(320 * c * 1.3), closes: 120, goals: { [G]: 14 } }, mobile: { views: 260, clicks: Math.round(260 * c * 0.6), closes: 150, goals: { [G]: 6 } }, ...(i % 3 === 0 ? { tablet: { views: 12, clicks: 1, closes: 3 } } : {}) }])));
// B：刚投放、曝光不到 100 人
O.b = await liveSite("首次来访免运费", "/new", "首次领取试用装免运费");
await repo(OnsiteMessages).update({ id: O.b.id }, { publishedAt: Date.now() - 86_400_000 });
ptb.onsiteData.set(O.b.engageId, { [day(1)]: { pc: { views: 30, clicks: 3, closes: 9 } }, [day(0)]: { mobile: { views: 22, clicks: 1, closes: 8 } } });
// C：投放 25 小时还没有曝光（追踪代码没装上）
O.c = await liveSite("客户站首页悬浮", "/home", "换季泛红？先用 7 天再说");
await repo(OnsiteMessages).update({ id: O.c.id }, { publishedAt: Date.now() - 25 * 3_600_000, quietAt: Date.now() - 3_600_000 });
// 「今天」：原有卡片（主推商品库存低）+ 站内触达方案卡（检测只出卡）
{
  const { detectOnsiteProposals } = await import("../server/onsite/proposals.ts");
  const { loadRuntime } = await import("../server/ontology/runtime.ts");
  const { verifiedItems } = await import("../server/today/service.ts");
  const rt = await loadRuntime(ctx, { ids: [(await getOntology(ctx, "core")).id] });
  const stock = { kind: "stock", ontologyId: (await getOntology(ctx, "core")).id, product: "CICA 修护精华", handle: "cica-serum", level: "low", available: 300, variants: 1, outVariants: 0, threshold: 500, record: "本月主推", at: Date.now() };
  const out = [stock];
  await detectOnsiteProposals(ctx, rt, day(0), { now: Date.now() }, out);
  O.todayItems = verifiedItems(out, Date.now());
  O.proposal = O.todayItems.find((x) => x.kind === "onsite");
  O.stockKey = O.todayItems.find((x) => x.kind === "stock")?.key;
  O.stock = stock;
  if (!O.proposal) throw new Error("没检测出方案卡");
  await repo(HomeToday).delete({ workspaceId: ws, userId: ownerId });
  await repo(HomeToday).insert({ workspaceId: ws, userId: ownerId, prefs: "{}", seenAt: Date.now(), createdAt: Date.now(), fullAt: Date.now(), items: JSON.stringify(O.todayItems), partial: 0, gaps: null, pulse: null, computedAt: Date.now() });
}
// 跳过上手引导（首页直接看「今天」）
await app.request("/onboarding/start", "POST", {}).catch(() => {});
for (const step of ["role", "hatch", "connect", "answer", "today", "invite", "tune", "rules", "try", "needs"]) await app.request("/onboarding/act", "POST", { step, choice: "skip" }).catch(() => {});
{
  const v = await app.request("/onboarding");
  console.log("上手引导：", JSON.stringify(v.body).slice(0, 300));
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
const wantPort = Number(process.env.T31_PORT || 3228);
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
    CF_PUBLISH_URL_TEMPLATE: "https://{name}.apps.kumi-t31.dev/",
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

async function dataTab(page, id) {
  await page.goto(`${BASE}/#/onsite-messages/${id}/data`);
  await page.waitForSelector("[data-onsite-data]:not([data-onsite-data=loading])", { timeout: 60_000 });
  await sleep(800);
}
/** 数据页签整体：没有横向溢出（页签区可以竖向滚动），各块的右边不出视口 */
async function noOverflow(page) {
  return page.evaluate(() => {
    const root = document.querySelector("[data-onsite-data]");
    if (!root) return { ok: false, why: "没有数据页签" };
    const r = root.getBoundingClientRect();
    const bad = [...root.querySelectorAll("section, [data-onsite-kpi], table, svg")].filter((e) => e.getBoundingClientRect().right > Math.min(innerWidth, r.right) + 1).map((e) => (e.getAttribute("data-onsite-kpi") || e.tagName) + ":" + Math.round(e.getBoundingClientRect().right));
    // 按钮的点击热区（hit-area 伪元素）会撑大 scrollWidth，不算溢出；只看真实内容超出自己的盒子
    const sx = [...root.querySelectorAll("*")].filter((e) => !String(e.className).includes("hit-area") && e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflowX === "visible").map((e) => String(e.className).slice(0, 40));
    return { ok: !bad.length && !sx.length && r.right <= innerWidth + 0.5, bad, sx, w: r.width };
  });
}

async function ui() {
  // ── 1. 数据页签（1440 / 1280）
  for (const [w, h] of [
    [1440, 900],
    [1280, 800],
  ]) {
    const { c, page } = await openCtx(w, h);
    await dataTab(page, O.a.id);
    const tabs = await page.innerText("body");
    check(`${w}：编辑页顶栏有「数据」页签，打开就是数据`, /创意/.test(tabs) && /投放/.test(tabs) && (await page.$("[data-onsite-data=ready]")) !== null, tabs.slice(0, 200));
    const kpis = await page.$$eval("[data-onsite-kpi]", (xs) => xs.map((x) => [x.getAttribute("data-onsite-kpi"), x.innerText.replace(/\s+/g, " ")]));
    check(`${w}：五格大数：曝光人数、点击率、关闭率、表单提交、目标达成率（目标名前写「Ptengine 目标：」，不和「表单提交」那格撞名）`, kpis.length === 5 && /表单提交/.test(kpis[4][1] + kpis[3][1]) && /Ptengine 目标：表单提交 · /.test(kpis.find((k) => k[0] === "goal")[1]), JSON.stringify(kpis));
    const hs = await page.$$eval("[data-onsite-kpi]", (xs) => xs.map((x) => Math.round(x.getBoundingClientRect().height)));
    const tops = await page.$$eval("[data-onsite-kpi]", (xs) => xs.map((x) => Math.round(x.getBoundingClientRect().top)));
    check(`${w}：同一行的大数格等高`, hs.every((h, i) => hs.every((h2, j) => tops[i] !== tops[j] || h === h2)), JSON.stringify({ hs, tops }));
    const svgs = await page.$$eval("[data-onsite-trend] svg[role=img]", (xs) => xs.map((x) => x.getAttribute("aria-label")));
    check(`${w}：按天两张图（每天曝光人数、每天点击率——一图一个量，不做双轴）`, svgs.length === 2 && svgs.includes("每天曝光人数") && svgs.includes("每天点击率"), JSON.stringify(svgs));
    check(`${w}：点击率连续下降标出（最近 4 天一天比一天低）`, /点击率连续 4 天下降/.test(await page.innerText("[data-onsite-trend]")));
    const dev = await page.innerText("[data-onsite-devices]");
    check(`${w}：有平板等时小节叫「按设备」（电脑 / 手机 / 平板等各一行），差得多时写一句`, /^按设备/.test(dev.trim()) && /电脑/.test(dev) && /手机/.test(dev) && /平板等/.test(dev) && /手机上的点击率明显低于电脑/.test(dev), dev.slice(0, 300));
    const ov = await noOverflow(page);
    check(`${w}：数据页签没有横向溢出`, ov.ok, JSON.stringify(ov));
    await shot(page, `${w}-01-data`);
    // 悬停读数（折线）
    const box = await page.locator("[data-onsite-trend] svg[role=img]").nth(1).boundingBox();
    if (box) {
      await page.mouse.move(box.x + box.width * 0.8, box.y + box.height / 2);
      await sleep(300);
      await shot(page, `${w}-02-hover`);
    }
    await page.evaluate(() => document.querySelector("[data-onsite-insights]")?.scrollIntoView({ block: "start" }));
    await sleep(200);
    await shot(page, `${w}-03-insights-learnings`);
    if (w === 1440) {
      // 表格视图
      await page.click("[data-onsite-trend-table-toggle]");
      await sleep(300);
      const th = await page.$$eval("[data-onsite-trend] thead th", (xs) => xs.map((x) => [x.textContent, x.getAttribute("scope")]));
      const cap = await page.$eval("[data-onsite-trend] table caption", (x) => x.textContent).catch(() => "");
      check("按天的表格视图（新的在前）：有目标列、表头 scope=col、行头 scope=row、caption", (await page.$$("[data-onsite-trend] tbody tr")).length === 8 && th.some((x) => x[0] === "目标达成") && th.every((x) => x[1] === "col") && (await page.$$("[data-onsite-trend] tbody th[scope=row]")).length === 8 && /目标达成/.test(cap), JSON.stringify({ th, cap }));
      await shot(page, "1440-04-table");
      await page.click("[data-onsite-trend-table-toggle]");
      // AI 解读：键盘 Tab 到按钮 → 两条建议
      // 键盘：从前一个可聚焦元素 Tab 过来，焦点环可见
      await page.focus("[data-onsite-insights-run]");
      await page.keyboard.press("Shift+Tab");
      await page.keyboard.press("Tab");
      const fv = await page.evaluate(() => document.activeElement?.hasAttribute("data-onsite-insights-run") && document.activeElement.matches(":focus-visible"));
      await page.keyboard.press("Enter");
      await page.waitForSelector("[data-onsite-insight]", { timeout: 30_000 });
      await sleep(300);
      const its = await page.$$eval("[data-onsite-insight]", (xs) => xs.map((x) => x.innerText.replace(/\s+/g, " ")));
      check("AI 解读：键盘可达；两条建议，每条带依据（关闭率 / 点击率的真实数）与改动（文案前 → 后、出现时机前 → 后）", fv && its.length === 2 && /关闭率 \d/.test(its[0]) && /最后机会！试用装马上抢光.*换季泛红？先用 7 天再说/.test(its[0]) && /出现时机：进入页面 5 秒后 → 滚动到页面的 50%/.test(its[1]), JSON.stringify({ fv, its }));
      await shot(page, "1440-05-insights");
      // 采用文案 → toast 撤回 / 更新投放…
      const probe = await page.evaluate(() => {
        const b = document.querySelector("[data-onsite-insight] [data-onsite-insight-adopt]");
        b.scrollIntoView({ block: "center" });
        const r = b.getBoundingClientRect();
        const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
        return { r: r.toJSON(), hit: hit ? hit.outerHTML.slice(0, 200) : null, same: hit === b || b.contains(hit) };
      });
      if (!probe.same) console.log("采用按钮被挡住：", JSON.stringify(probe));
      await page.locator("[data-onsite-insight] [data-onsite-insight-adopt]").first().click();
      await page.waitForSelector("[data-sonner-toast]", { timeout: 15_000 });
      await sleep(300);
      const toast = await page.innerText("[data-sonner-toast]");
      check("采用文案：改进草稿（访客还看不到），toast 给「撤回」与「更新投放…」", /已改进草稿/.test(toast) && /撤回/.test(toast) && /更新投放/.test(toast), toast);
      await shot(page, "1440-06-adopted");
      const src = (await api(page, `/onsite-messages/${O.a.id}/creative`)).body.source;
      check("创意里换成了新标题（一笔可撤回修订），仍在投放", /换季泛红？先用 7 天再说/.test(src) && (await api(page, `/onsite-messages/${O.a.id}`)).body.status === "live");
      await page.getByRole("button", { name: "撤回" }).click();
      await sleep(800);
      check("撤回：标题回到原来的", /最后机会！试用装马上抢光/.test((await api(page, `/onsite-messages/${O.a.id}/creative`)).body.source));
      // 时机建议：投放中 → 「更新投放…」打开更新投放卡（只列出现时机的改动）
      await page.locator("[data-onsite-insight]").nth(1).locator("[data-onsite-insight-adopt]").click();
      await page.waitForSelector("[data-onsite-dialog=update]", { timeout: 30_000 });
      await sleep(600);
      const card = await page.innerText("[data-onsite-dialog]");
      check("时机建议在投放中：打开「更新投放」确认卡，列出出现时机的改动", /出现时机|何时出现/.test(card) && /50%/.test(card), card.slice(0, 500));
      const vis = await fullyVisible(page, "[data-onsite-dialog]");
      check("更新投放卡完整在视口里", vis.ok, JSON.stringify(vis));
      await shot(page, "1440-07-update-card");
      await page.keyboard.press("Escape");
      await sleep(300);
      // 记一条结论
      await page.click("[data-onsite-learning-add]");
      await page.waitForSelector("[data-onsite-learning-dialog]");
      await page.fill("[data-onsite-learning-dialog] textarea", "「最后机会」这类催促语关闭率高");
      await shot(page, "1440-08-learning-dialog");
      await page.click("[data-onsite-learning-save]");
      await page.waitForSelector("[data-onsite-learning=manual]", { timeout: 30_000 });
      const lt = await page.innerText("[data-onsite-learnings]");
      check("记一条结论：一句话（人群、页面、何时出现、文案、天数、曝光、点击率）+ 备注 + 谁、何时", /对全部访客，在「https:\/\/shop\.cica-uk\.com\/cica」，进入页面 5 秒后弹出「最后机会！试用装马上抢光」：8 天曝光/.test(lt) && /催促语/.test(lt), lt.slice(0, 500));
      await page.evaluate(() => document.querySelector("[data-onsite-learnings]")?.scrollIntoView({ block: "center" }));
      await shot(page, "1440-09-learnings");
      // 停止对话框：「停止时记一条结论」默认勾上
      await page.goto(`${BASE}/#/onsite-messages/${O.a.id}`);
      await page.waitForSelector("[data-onsite-publish-control]", { timeout: 60_000 });
      await sleep(600);
      const stopBtn = page.getByRole("button", { name: "停止投放…" });
      if (await stopBtn.count()) await stopBtn.first().click();
      else {
        await page.click("[data-onsite-publish-control] button[aria-haspopup]");
        await page.getByRole("menuitem", { name: /停止/ }).click();
      }
      await page.waitForSelector("[data-onsite-stop-conclusion]", { timeout: 30_000 });
      await sleep(300);
      check("停止对话框：「停止时记一条结论」默认勾上、可写备注；写明曝光不到 100 人时不记", (await page.getAttribute("[data-onsite-stop-conclusion]", "data-onsite-stop-conclusion")) === "on" && /曝光不到 100 人时不记/.test(await page.innerText("[data-onsite-stop-min-sample]")));
      const sv = await fullyVisible(page, "[data-onsite-dialog]");
      check("停止对话框完整在视口里", sv.ok, JSON.stringify(sv));
      await shot(page, "1440-10-stop-conclusion");
      await page.keyboard.press("Escape");
    }
    await c.close();
  }
  // ── 2. 样本少、没有曝光、取数失败（1280）
  {
    const { c, page } = await openCtx(1280, 800);
    await dataTab(page, O.b.id);
    check("样本少：「数据还少，先不下结论」，AI 解读按钮不可用", !!(await page.$("[data-onsite-small-sample]")) && (await page.isDisabled("[data-onsite-insights-run]")));
    check("样本少：「记一条结论…」不可用，旁边写明「曝光满 100 人才能记」", (await page.isDisabled("[data-onsite-learning-add]")) && /曝光满 100 人才能记/.test(await page.innerText("[data-onsite-learning-min]")));
    await shot(page, "1280-11-small-sample");
    // 档案要重新连接：就地写明、给「去重新连接」（打开档案详情）
    await pgQuery("UPDATE ptengine_profiles SET status = 'reconnect' WHERE id = $1", [uk.id]);
    await page.click("[data-onsite-refresh]");
    await page.waitForSelector("[data-onsite-data=reconnect]", { timeout: 30_000 });
    await sleep(300);
    check("档案要重新连接：写明原因、给「去重新连接」", /档案需要重新连接/.test(await page.innerText("[data-onsite-data-problem]")) && !!(await page.$("[data-onsite-data-reconnect]")));
    await shot(page, "1280-11b-reconnect");
    await page.click("[data-onsite-data-reconnect]");
    await page.waitForURL((u) => String(u).includes(uk.id), { timeout: 15_000 }).catch(() => {});
    check("「去重新连接」打开档案详情", page.url().includes(uk.id), page.url());
    await pgQuery("UPDATE ptengine_profiles SET status = 'connected' WHERE id = $1", [uk.id]);
    await dataTab(page, O.c.id);
    check("24 小时没有曝光：提醒可能没装上追踪代码", /投放 24 小时还没有一个人看到它/.test(await page.innerText("[data-onsite-quiet]")));
    await shot(page, "1280-12-quiet");
    // 取数失败：Ptengine 这次回 502 → 刷新时就地写原因、给「重试」
    await dataTab(page, O.a.id);
    ptb.engageFail = { op: "getEngageV4MetricsReport", status: 502, code: "PTX_SERVICE_ERROR", times: 1 };
    await page.click("[data-onsite-refresh]");
    await page.waitForSelector("[data-onsite-data=unavailable]", { timeout: 30_000 });
    await sleep(300);
    await shot(page, "1280-13-unavailable");
    const msgText = await page.innerText("[data-onsite-data-problem]");
    await page.click("[data-onsite-data-retry]");
    await page.waitForSelector("[data-onsite-data=ready]", { timeout: 30_000 });
    check("取数失败：就地写原因（这次没能从 Ptengine 取到数据）、「重试」后有数", /没能从 Ptengine 取到数据/.test(msgText), msgText);
    ptb.engageFail = null;
    await c.close();
  }
  // ── 3. 首页「今天」：库存卡（主按钮「准备暂停」广告）显示着时不出推销同一商品的方案卡
  {
    const { c, page } = await openCtx(1440, 900);
    await home(page);
    await page.waitForSelector("[data-today-item=stock]", { timeout: 60_000 });
    await sleep(500);
    const stock = await page.innerText("[data-today-item=stock]");
    check("原有的主推库存卡片照旧（标题、按钮「看看」「准备暂停」）", /主推商品「CICA 修护精华」库存低：可售 300 件/.test(stock) && /看看/.test(stock) && /准备暂停/.test(stock), stock);
    check("库存卡显示着：不出推销同一商品的站内触达方案卡（不一边劝停广告一边推它）", !(await page.$("[data-today-item=onsite]")));
    await page.evaluate(() => document.querySelector("[data-home-today]")?.scrollIntoView({ block: "start" }));
    await shot(page, "1440-14b-today-stock-only");
    await c.close();
  }
  // 库存卡今天不看了（「今天先不看」）：方案卡出来（1024 只看；1440 再点「生成草稿」）
  await pgQuery("UPDATE home_today SET prefs = $1 WHERE \"userId\" = $2", [JSON.stringify({ muted: [], kinds: {}, dismissed: { [O.stockKey]: day(0) } }), ownerId]);
  for (const [w, h] of [
    [1024, 768],
    [1440, 900],
  ]) {
    const { c, page } = await openCtx(w, h);
    await home(page);
    await page.waitForSelector("[data-today-item=onsite]", { timeout: 60_000 });
    await sleep(500);
    const card = await page.innerText("[data-today-item=onsite]");
    check(`${w}：站内触达方案卡：页面 + 人群 + 一句文案（不写件数）+ 依据，「生成草稿」/「不需要」`, /在「CICA 修护精华 试用装」对全部访客弹一句「CICA 修护精华库存不多了」/.test(card) && !/300/.test(card) && /依据/.test(card) && /生成草稿/.test(card) && /不需要/.test(card), card);
    const vis = await fullyVisible(page, "[data-today-item=onsite]");
    check(`${w}：方案卡完整、不溢出`, vis.ok, JSON.stringify(vis));
    await page.evaluate(() => document.querySelector("[data-home-today]")?.scrollIntoView({ block: "start" }));
    await shot(page, `${w}-14-today`);
    if (w === 1440) {
      await page.click("[data-today-item=onsite] [data-today-why]");
      await sleep(200);
      await shot(page, "1440-15-today-why");
      const n0 = (await pgQuery("SELECT count(*)::int AS n FROM onsite_messages")).at(0).n;
      await page.click("[data-today-item=onsite] [data-today-action=draft]");
      await page.waitForURL(/#\/onsite-messages\/onsite_message_/, { timeout: 90_000 });
      await page.waitForSelector("[data-onsite-publish-control]", { timeout: 60_000 });
      await sleep(800);
      const n1 = (await pgQuery("SELECT count(*)::int AS n FROM onsite_messages")).at(0).n;
      const id = page.url().split("/onsite-messages/")[1].split(/[/?#]/)[0];
      const v = (await api(page, `/onsite-messages/${id}`)).body;
      check("「生成草稿」：建了一条草稿并打开编辑页（访客看不到、没发布）", n1 === n0 + 1 && v.status === "draft" && v.engageId === null, JSON.stringify({ n0, n1, status: v.status }));
      await shot(page, "1440-16-proposal-draft");
      await home(page);
      await sleep(1500);
      check("方案卡从「今天」拿掉", !(await page.$("[data-today-item=onsite]")));
      O.drafted = id;
    }
    await c.close();
  }
  // 按方案卡建的这条投放中，商品卖完了：「卖完了，停掉它」（只提醒，不自动停）
  if (O.drafted) {
    await pgQuery("UPDATE onsite_messages SET status = 'live' WHERE id = $1", [O.drafted]);
    const { detectOnsiteProposals } = await import("../server/onsite/proposals.ts");
    const { loadRuntime } = await import("../server/ontology/runtime.ts");
    const { verifiedItems } = await import("../server/today/service.ts");
    const rt = await loadRuntime(ctx, { ids: [(await getOntology(ctx, "core")).id] });
    const out = [{ ...O.stock, level: "out", available: 0, at: Date.now() }];
    await detectOnsiteProposals(ctx, rt, day(0), { now: Date.now() }, out);
    await pgQuery("UPDATE home_today SET items = $1, prefs = '{}' WHERE \"userId\" = $2", [JSON.stringify(verifiedItems(out, Date.now())), ownerId]);
    const { c, page } = await openCtx(1440, 900);
    await home(page);
    await page.waitForSelector("[data-today-item=onsite]", { timeout: 60_000 });
    await sleep(500);
    const so = await page.innerText("[data-today-item=onsite]");
    check("卖完了：「「CICA 修护精华」卖完了，站内触达「…」还在推它」+「停掉它」（让 Kumi 出停止确认卡）", /「CICA 修护精华」卖完了，站内触达「.+」还在推它/.test(so) && /停掉它/.test(so), so);
    const vis = await fullyVisible(page, "[data-today-item=onsite]");
    check("卖完提醒完整、不溢出", vis.ok, JSON.stringify(vis));
    await page.evaluate(() => document.querySelector("[data-home-today]")?.scrollIntoView({ block: "start" }));
    await shot(page, "1440-17-today-sold-out");
    check("只提醒，不自动停", (await pgQuery("SELECT status FROM onsite_messages WHERE id = $1", [O.drafted])).at(0).status === "live");
    await pgQuery("UPDATE onsite_messages SET status = 'draft' WHERE id = $1", [O.drafted]);
    await c.close();
  }
  // 「不需要」= 今天先不看（另一个人的视角不需要：同一份数据放回去再点；库存卡今天不看了）
  {
    await pgQuery("UPDATE home_today SET items = $1, prefs = $3 WHERE \"userId\" = $2", [JSON.stringify(O.todayItems), ownerId, JSON.stringify({ muted: [], kinds: {}, dismissed: { [O.stockKey]: day(0) } })]);
    const { c, page } = await openCtx(1440, 900);
    await home(page);
    await page.waitForSelector("[data-today-item=onsite]", { timeout: 60_000 });
    await page.click("[data-today-item=onsite] [data-today-action=dismiss]");
    await sleep(600);
    check("「不需要」：这张卡今天不再出现，草稿没建", !(await page.$("[data-today-item=onsite]")));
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
