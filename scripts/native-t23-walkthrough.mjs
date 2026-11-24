// A/B 测试进行中的走查（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 23；设计 §4.3）。
// 假 Ptengine 后端（在本进程里）+ 假 Cloudflare + 临时 pg 库与对象存储 + 脚本化的假模型；生产构建起在独立端口（默认 3168），只按自己的 PID 停。
// 备数据（本进程直接调服务端函数）：几个发布到测试中的测试（样本不足 / 判出胜者 + 区块成绩按版本切 / 编辑器锁定 / 改流量与停止）、一个草稿测试（让 AI 写假设）、
//   一个没有测试的页面（原主线），公共本体里 Ptengine 数据包 v4，判出胜者的测试跑过日成绩与规则检查（有一条「推全版本 B」的提醒）。
// 走：落地页「优化」页签「A/B 测试」的进行中面板（1440 / 1024：样本不足写「—」与还差多少、判胜条件逐项、判出胜者、区块成绩、在 Ptengine 打开报告、提醒一行；不横向溢出）
//   → 资产详情（?intent=promote 停在结论处）→ 通知「推全版本 B」打开到测试结论处 → 编辑器原版里测试中的块标「测试中 · 停止或推全后可改」、改它当场撤回并说明（1440 / 1280）
//   → 测试设置顶上是同一份视图 → 改流量对话框（确认卡）→ 生效 → 停止（ConfirmDialog：确认卡 + 记一条结论）→ 已停止、页面恢复单版、「A/B 测试」回到「新建」并在「已结束」里列出这个测试
//   → 草稿测试设置里「✦ 让 AI 写」→ AI 写回测试名与假设 → 英文面板 → 原主线：没有测试的页面发布页、「优化」页签与编辑器不变。
// 用法：在 HEAD + 本任务改动的干净树里生产构建到 .superpowers/t23-dist（vite build --outDir .superpowers/t23-dist/client；esbuild server/index.ts → .superpowers/t23-dist/server.js），
//   再 node --import tsx scripts/native-t23-walkthrough.mjs。环境变量：T23_OUT（默认 ~/Downloads/kumi-mockups/ptengine-native/impl-t23）、T23_PORT（默认 3168）、T23_DIST、CHROME_PATH、T23_PG。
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

const DIST = process.env.T23_DIST || ".superpowers/t23-dist";
if (!existsSync(join(DIST, "server.js"))) throw new Error("先生产构建到 " + DIST);
const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const OUT = process.env.T23_OUT || join(homedir(), "Downloads/kumi-mockups/ptengine-native/impl-t23");
mkdirSync(OUT, { recursive: true });
const PG_ADMIN = process.env.T23_PG || "postgres://postgres:postgres@127.0.0.1:5433/postgres";
const tmp = mkdtempSync(join(tmpdir(), "kumi-t23-"));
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
const DB = `kumi_t23w_${randomBytes(3).toString("hex")}`;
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
const s3 = await startFakeS3("kumi-t23-walk");
const KEY = testEncryptionKey();
const dnsFile = join(tmp, "dns.json");
writeFileSync(dnsFile, "{}");
const CF = { token: "t23-token", accountId: "acc-t23", namespace: "ns-t23", zoneId: "zone-t23", kvNamespace: "kv-t23" };
const TARGET = "domains.kumi-t23.dev";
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
  CF_PUBLISH_URL_TEMPLATE: "https://{name}.apps.kumi-t23.dev/",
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
ptb.goals.splice(0, ptb.goals.length, GOAL);
// 假模型：测试设置里「让 AI 写」→ 照改动写测试名与假设（abtest_update）
const { startScriptedModel, startApp } = await import("../tests/helpers/scripted-model.ts");
const model = await startScriptedModel();
let draftTestId = "";
model.setScript("t23-agent", (i) => {
  if (!/你是 Kumi/.test(i.system)) return { text: "A/B 测试" };
  const steps = [
    { name: "abtest_status", args: { id: draftTestId } },
    { name: "abtest_update", args: { id: draftTestId, name: "首屏：价格诉求 → 信赖诉求", hypothesis: "敏感肌访客更在意「安不安全」：把首屏的「限时 ¥99」换成「敏感肌也安心的 7 天」，领取试用装的比例会更高。" } },
  ];
  const s = steps[i.toolResults.length];
  return s ? { calls: [{ id: `c${i.toolResults.length}_${randomBytes(3).toString("hex")}`, name: s.name, args: s.args }] } : { text: "写好了：测试名「首屏：价格诉求 → 信赖诉求」，假设写在测试设置里，可以再改。" };
});

const { setupTestDb } = await import("../tests/helpers/db.ts");
await setupTestDb("t23-walk");
await import("../server/assets/hooks");
const app = await startApp();
{
  const r = await app.request("/resources", "POST", { kind: "provider", name: "走查模型", data: { protocol: "openai", baseUrl: model.base, model: "t23-agent", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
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
const B = await import("../server/landing-pages/blocks.ts");
const M = await import("../server/landing-pages/block-measure.ts");
registerDomainJobs();
await PUB.registerAbTestPublishJob();
await O.registerAbTestDailyJob();
await B.registerBlockConfigJob();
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
  const sid = `t23${randomBytes(3).toString("hex")}`;
  ptb.profiles.push({ sid, name, area: "JP", domain: "", primaryDomain: "", timeZone: "Asia/Tokyo" });
  ptb.accounts.find((a) => a.aid === "aid-ops").profiles.push(sid);
  const nowSec = Math.floor(Date.now() / 1000);
  const token = ptb.sign("aid-ops", nowSec, nowSec + 30 * 86400);
  const prof = await createAsset(ctx, "ptengine_profile", name, { sid, area: "JP", status: "connected", domains: [] });
  const t = Date.now();
  await repo(PtengineProfiles).insert({
    id: prof.id, workspaceId: ws, sid, area: "JP", accountId: "aid-ops", accountUid: "uid-ops", accountEmail: "ops@kumi.example", timeZone: "Asia/Tokyo",
    domains: "[]", status: "connected", statusReason: null, secret: encrypt(token), tokenVer: 1, tokenIssuedAt: t, tokenExpiresAt: t + 30 * 86_400_000,
    renewingUntil: null, importedBy: ownerId, importedAt: t, connectedBy: ownerId, connectedAt: t, updatedAt: t, v5Status: "enabled", v5CheckedAt: t,
  });
  process.env.PTENGINE_V5_PUBLISH_SIDS = sid;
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
  await ok(`/landing-pages/${r.id}/publish`, "POST", { domainId, path });
  if (o.noTest) return { pageId: r.id };
  const t = await ok(`/landing-pages/${r.id}/ab-tests`, "POST", {});
  const v = await ok(`/ab-tests/${t.id}/variant`);
  let vsrc = v.source.replace(">限时 ¥99 试用 7 天<", ">敏感肌也安心的 7 天<").replace(">换季又泛红？<", ">泛红的那几天，也能用<");
  // 版本 B 在「成分证据」后面加一块「用户口碑」（编辑器原版里「成分证据」标「版本 B 新块挨着这块」）
  if (o.addBlock) {
    const at = vsrc.search(/<section\b[^>]*data-pt-id="close"/);
    if (at < 0) throw new Error("版本 B 里找不到「收尾 CTA」");
    vsrc = vsrc.slice(0, at) + '<section data-pt-id="voice" data-pt-name="用户口碑" class="py-12 px-6"><div data-pt-type="container" data-pt-id="voice-c" class="mx-auto max-w-[960px]"><h2 data-pt-type="text" data-pt-id="voice-t" class="text-[24px] font-bold text-[#041d47]">92% 的人说泛红少了</h2></div></section>' + vsrc.slice(at);
  }
  await ok(`/ab-tests/${t.id}/variant`, "PUT", { baseRev: v.rev, source: vsrc });
  await ok(`/ab-tests/${t.id}`, "PATCH", { ...(o.draft ? {} : { name: o.testName ?? "首屏换成信赖诉求" }), settings: { goal: { kind: "cta_click", ptId: "close-b" }, ...(o.draft ? {} : { hypothesis: "敏感肌用户更在意安心，而不是价格" }) } });
  if (o.draft) return { pageId: r.id, testId: t.id };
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
  return { pageId: r.id, testId: t.id, engageId: row.engageId, control: e.versions.find((x) => x.controlGroup).id, b: e.versions.find((x) => !x.controlGroup).id };
}

// ---------------------------------------------------------------- 备数据
const uk = await profile("英国站");
const dUk = await activeDomain("lp.cica-run.com", uk.id);
// 公共本体：Ptengine 数据包 v4（「A/B 测试」三个类型）
{
  const { getOntology, saveDraft, ensureCore } = await import("../server/ontology/defs.ts");
  const { publish } = await import("../server/ontology/publish.ts");
  const { ptenginePack } = await import("../server/ontology/packs/ptengine.ts");
  await ensureCore(ctx, "zh");
  await saveDraft(ctx, "core", { definition: ptenginePack.fragment({ integration: "ptengine", settings: { ptengine_profile_id: uk.sid }, locale: "zh", timezone: "Asia/Tokyo" }), expectedDraftHash: (await getOntology(ctx, "core")).data.draftHash });
  await publish(ctx, "core");
}
const P = {};
P.few = await testPage("CICA 修护精华 · 试用装", dUk, "/");
// 判出胜者的页面：开着写区块配置（测量替身），页面本身与版本 B 的区块配置都写进 Ptengine，区块成绩按版本切有数
process.env.PTENGINE_BLOCK_CONFIG_WRITE = "on";
M._setBlockMeasurerForTests(async (input) => {
  const index = input.resources.find((r) => r.url === new URL("index.html", input.pageUrl).toString());
  const ids = [...new TextDecoder().decode(index.body).matchAll(/data-pt-block="([^"]+)"/g)].map((m) => m[1]);
  const at = (h) => ids.map((id, i) => ({ id, yStart: 50 + i * h, yEnd: 50 + (i + 1) * h }));
  return { PC: { width: 1440, height: 50 + ids.length * 600, stable: true, blocks: at(600) }, MOBILE: { width: 375, height: 50 + ids.length * 800, stable: true, blocks: at(800) } };
});
P.win = await testPage("CICA 夏季主推 · 胜出", dUk, "/win", { testName: "首屏：价格诉求 → 信赖诉求" });
for (let i = 0; i < 12; i++) await sched._tickSchedulerOnce(Date.now() + 1_000 * (i + 1));
delete process.env.PTENGINE_BLOCK_CONFIG_WRITE;
P.lock = await testPage("CICA 锁定走查", dUk, "/lock", { testName: "测试中的块锁定", addBlock: true });
P.stop = await testPage("CICA 改流量与停止", dUk, "/stop", { testName: "改流量后停止" });
P.draft = await testPage("CICA 草稿测试", dUk, "/draft", { draft: true });
P.plain = await testPage("普通发布页", dUk, "/plain", { noTest: true });
draftTestId = P.draft.testId;
// 报告的数：样本不足（第 2 天）/ 判出胜者（第 9 天，胜率 97%）
const ago = (n) => Date.now() - n * 86_400_000;
await repo(AbTests).update({ id: P.few.testId }, { publishedAt: ago(1) });
ptb.abData.set(P.few.control, { views: 46, conversions: 3 });
ptb.abData.set(P.few.b, { views: 58, conversions: 5 });
await repo(AbTests).update({ id: P.win.testId }, { publishedAt: ago(8) });
ptb.abData.set(P.win.control, { views: 2410, conversions: 241 });
ptb.abData.set(P.win.b, { views: 2388, conversions: 318 });
ptb.abProb = 0.97;
for (const [v, hero, close] of [
  [P.win.control, 412, 160],
  [P.win.b, 196, 152],
])
  for (const dev of ["pc", "phone"]) {
    ptb.abBlockData.set(`${v}|${dev}|首屏`, { impressions: 2000, exits: dev === "phone" ? hero : Math.round(hero * 0.8), staySec: 4 });
    ptb.abBlockData.set(`${v}|${dev}|收尾 CTA`, { impressions: 900, exits: close, staySec: 6 });
  }
for (const t of [P.lock, P.stop]) {
  ptb.abData.set(t.control, { views: 380, conversions: 30 });
  ptb.abData.set(t.b, { views: 402, conversions: 37 });
}
// 判出胜者的测试：日成绩写进本体 → 规则检查 → 一条「A/B 测试判出胜者」提醒（推全版本 B）
{
  const job = await sched.getJob(ws, O.ABTEST_DAILY_JOB, P.win.testId);
  await O.runAbDaily(ws, P.win.testId, job?.payload);
  const R = await import("../server/ontology/rules.ts");
  const { getOntology } = await import("../server/ontology/defs.ts");
  await R.checkDueRules(ctx, (await getOntology(ctx, "core")).id, Date.now() + 86_400_000);
}
const siteHtml = async (pageId) => {
  const { pageScriptName } = await import("../shared/landing-pages/source.ts");
  return cf.fetchApp(pageScriptName(pageId), "/index.html")?.body ?? "";
};
await app.close();

// ---------------------------------------------------------------- 生产构建的 Kumi（独立端口、临时数据目录）
const portFree = (p) =>
  new Promise((resolve) => {
    const s = createServer();
    s.once("error", () => resolve(false));
    s.listen(p, "127.0.0.1", () => s.close(() => resolve(true)));
  });
const { freePort } = await import("../tests/helpers/cluster.ts");
const wantPort = Number(process.env.T23_PORT || 3168);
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
    CF_PUBLISH_URL_TEMPLATE: "https://{name}.apps.kumi-t23.dev/",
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
  M._setBlockMeasurerForTests(null);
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
/** 一个元素完整在视口宽度里、里面没有横向溢出 */
async function noOverflow(page, sel) {
  return page.evaluate((s) => {
    const el = document.querySelector(s);
    if (!el) return { ok: false, why: "没有 " + s };
    const r = el.getBoundingClientRect();
    const over = [...el.querySelectorAll("*")].filter((e) => e.getBoundingClientRect().right > r.right + 1 && getComputedStyle(e).position !== "fixed").map((e) => `${e.tagName}.${String(e.className).slice(0, 40)}`);
    return { ok: r.left >= -0.5 && r.right <= innerWidth + 0.5 && !over.length, rect: r.toJSON(), vw: innerWidth, over: over.slice(0, 5) };
  }, sel);
}
async function publishPage(page, pageId) {
  await page.goto(`${BASE}/#/landing-pages/${pageId}/publish`);
  await page.waitForSelector("[data-lp-publish-status]", { timeout: 60_000 });
}
/** 落地页「优化」页签（A/B 测试与站内触达并排） */
async function optimizePage(page, pageId) {
  await page.goto(`${BASE}/#/landing-pages/${pageId}/optimize`);
  await page.waitForSelector("[data-lp-optimize-page] [data-lp-abtest]:not([data-lp-abtest='loading'])", { timeout: 60_000 });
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
async function waitStatus(page, testId, pred, ms = 60_000) {
  const t0 = Date.now();
  for (;;) {
    const v = (await api(page, `/ab-tests/${testId}`)).body;
    if (pred(v)) return v;
    if (Date.now() - t0 > ms) throw new Error(`等测试状态超时：${JSON.stringify({ status: v?.status, running: v?.running })}`);
    await sleep(400);
  }
}
function panelText(page) {
  return page.evaluate(() => document.querySelector("[data-abtest-panel]")?.innerText ?? "");
}

async function ui() {
  // ── 1. 「优化」页签进行中面板：样本不足（1440 / 1024）
  for (const [w, h] of [
    [1440, 900],
    [1024, 768],
  ]) {
    const { c, page } = await openCtx(w, h);
    await optimizePage(page, P.few.pageId);
    await page.waitForSelector("[data-abtest-report='ready']", { timeout: 60_000 });
    await page.locator("[data-lp-abtest]").scrollIntoViewIfNeeded();
    await sleep(400);
    const t = await panelText(page);
    const cells = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll("[data-abtest-cell]")].map((x) => [x.getAttribute("data-abtest-cell"), x.textContent])));
    check(`${w}：样本不足——结论「样本还不够，先别下结论」、第 2 天、看到的人与达成照写、提升与胜率写「—」、写明每版还差多少`, /样本还不够/.test(t) && /第 2 天/.test(t) && cells["visitors:b"] === "58" && cells["uplift:b"] === "—" && cells["win_rate:b"] === "—" && /版本 B：还差 42 人看到/.test(t), JSON.stringify({ t: t.slice(0, 400), cells }));
    const conds = await page.$$eval("[data-abtest-condition]", (els) => els.map((e) => [e.getAttribute("data-abtest-condition"), e.getAttribute("data-met"), e.textContent]));
    check(`${w}：判胜条件逐项（天数 2 / 7、每版看到 46 / 100、每版达成 3 / 100、胜率 — / 95%）与估计天数`, conds.length === 4 && /2 \/ 7 天/.test(conds[0][2]) && /46 \/ 100 人/.test(conds[1][2]) && /3 \/ 100 个/.test(conds[2][2]) && /— \/ 95%/.test(conds[3][2]) && !!(await page.$("[data-abtest-estimate]")), JSON.stringify(conds));
    const of = await noOverflow(page, "[data-lp-abtest]");
    check(`${w}：进行中面板完整（不横向溢出）`, of.ok, JSON.stringify(of));
    // 5.0 记录不给「在 Ptengine 打开报告」（新界面按邮箱白名单放行，Kumi 判断不了；server/abtests/report.ts ptengineReportUrl）
    check(`${w}：测试中给「改流量…」「停止测试…」、提醒一行（5.0 记录没有「在 Ptengine 打开报告」）`, !!(await page.$("[data-abtest-traffic]")) && !!(await page.$("[data-abtest-stop]")) && !(await page.$("[data-abtest-open-ptengine]")) && !!(await page.$("[data-abtest-reminder]")));
    await page.locator("[data-lp-abtest]").screenshot({ path: join(OUT, `${w}-01-running-insufficient.png`) });
    shots.push(join(OUT, `${w}-01-running-insufficient.png`));
    await shot(page, `${w}-01b-optimize-page`);
    await c.close();
  }

  // ── 2. 判出胜者 + 区块成绩 + 在 Ptengine 打开报告（5.0 记录、档案开了新版分析）
  for (const [w, h] of [
    [1440, 900],
    [1024, 768],
  ]) {
    const { c, page } = await openCtx(w, h);
    await optimizePage(page, P.win.pageId);
    await page.waitForSelector("[data-abtest-result='winner']", { timeout: 60_000 });
    await page.locator("[data-lp-abtest]").scrollIntoViewIfNeeded();
    await sleep(400);
    const t = await panelText(page);
    check(`${w}：判出胜者——「版本 B 胜出」、胜率 97%、提升、判胜条件全部打勾`, /版本 B 胜出/.test(t) && /97%/.test(t) && (await page.$$eval("[data-abtest-condition][data-met='true']", (e) => e.length)) === 4, t.slice(0, 500));
    check(`${w}：区块成绩按版本切——「版本 B 的「首屏」流失率低 … 个百分点」与每块两个版本的流失率`, /版本 B 的「首屏」流失率低 \d+(\.\d+)? 个百分点/.test(t) && !!(await page.$("[data-abtest-block-rows]")), t.slice(0, 600));
    check(`${w}：5.0 记录不给「在 Ptengine 打开报告」（新界面按邮箱白名单放行）`, !(await page.$("[data-abtest-open-ptengine]")));
    const of = await noOverflow(page, "[data-lp-abtest]");
    check(`${w}：判出胜者面板完整（不横向溢出）`, of.ok, JSON.stringify(of));
    await page.locator("[data-lp-abtest]").screenshot({ path: join(OUT, `${w}-02-running-winner.png`) });
    shots.push(join(OUT, `${w}-02-running-winner.png`));
    await c.close();
  }

  // ── 3. 资产详情（同一份视图；提醒带来的 intent 停在结论处）
  for (const [w, h] of [
    [1440, 900],
    [1024, 768],
  ]) {
    const { c, page } = await openCtx(w, h);
    await page.goto(`${BASE}/#/assets/${P.win.testId}?intent=promote`);
    await page.waitForSelector("[data-abtest-asset] [data-abtest-result='winner']", { timeout: 60_000 });
    await sleep(500);
    // Task 24 起：有编辑权限、测试中时 intent=promote 直接打开「推全版本 B」确认框（结论处先滚到视口里并拿到焦点，关掉确认框焦点回到结论处）
    await page.waitForSelector("[data-abtest-promote-dialog]", { timeout: 15_000 }).catch(() => {});
    const resultInView = await page.evaluate(() => { const r = document.querySelector("[data-abtest-asset] [data-abtest-result]")?.getBoundingClientRect(); return !!r && r.top >= 0 && r.bottom <= innerHeight; });
    const promoteOpen = !!(await page.$("[data-abtest-promote-dialog]"));
    await shot(page, `${w}-03-asset-detail-promote-dialog`);
    await page.keyboard.press("Escape");
    await sleep(400);
    const focusInfo = await page.evaluate(() => { const e = document.activeElement; const r = e?.getBoundingClientRect(); return { result: !!e?.hasAttribute("data-abtest-result"), top: r ? Math.round(r.top) : null, bottom: r ? Math.round(r.bottom) : null, vh: innerHeight, dialog: !!document.querySelector("[role=dialog]") }; });
    const focused = focusInfo.result && !focusInfo.dialog && focusInfo.top >= 0 && focusInfo.bottom <= focusInfo.vh;
    check(`${w}：资产详情——测的是哪页、假设、目标、判胜条件 + 同一份视图；intent=promote 停在结论处（在视口里）并打开「推全版本 B」确认框，Esc 关掉后焦点回到结论处`, promoteOpen && resultInView && focused && /测的是落地页/.test(await page.innerText("[data-abtest-asset]")), JSON.stringify({ promoteOpen, resultInView, ...focusInfo }));
    await shot(page, `${w}-03-asset-detail`);
    await c.close();
  }

  // ── 4. 通知：「推全版本 B」直接打开测试结论处
  {
    const { c, page } = await openCtx(1440, 900);
    await page.goto(`${BASE}/#/`);
    await page.waitForFunction(() => !!localStorage.getItem("kumi-workspace"), null, { timeout: 30_000 }).catch(() => {});
    await page.click("button[aria-label^='通知']");
    await page.waitForSelector("[data-rule-notice-action='promote']", { timeout: 30_000 });
    await sleep(300);
    const text = await page.evaluate(() => document.querySelector("[data-rule-notice-action='promote']")?.closest("li")?.innerText ?? "");
    check("通知：「A/B 测试判出胜者 · 1 个A/B 测试：…」上直接给「推全版本 B」", /A\/B 测试判出胜者/.test(text) && /推全版本 B/.test(text), text);
    await shot(page, "1440-04-notification");
    await page.click("[data-rule-notice-action='promote']");
    await page.waitForSelector("[data-abtest-asset] [data-abtest-result='winner']", { timeout: 30_000 });
    check("点「推全版本 B」打开到这个测试的结论处（推全按钮由 Task 24 放在这里）", page.url().includes(`/assets/${P.win.testId}`) && page.url().includes("intent=promote"), page.url());
    await c.close();
  }

  // ── 5. 编辑器原版：测试中的块锁定（1440 / 1280）
  for (const [w, h] of [
    [1440, 900],
    [1280, 800],
  ]) {
    const { c, page } = await openCtx(w, h);
    await page.goto(`${BASE}/#/landing-pages/${P.lock.pageId}/edit`);
    await page.waitForSelector("[data-lp-canvas-mount] iframe", { timeout: 60_000 });
    await page.waitForSelector("[data-abtest-mark]", { timeout: 30_000 });
    await sleep(800);
    const marks = await page.$$eval("[data-abtest-mark]", (els) => [...new Set(els.map((e) => `${e.getAttribute("data-abtest-mark")}:${e.textContent}`))]);
    check(`${w}：原版里测试中的块（首屏、烦恼）标「测试中 · 停止或推全后可改」`, marks.some((m) => m.startsWith("hero:测试中")) && marks.some((m) => m.startsWith("pain:测试中")) && !marks.some((m) => m.startsWith("proof:测试中")), JSON.stringify(marks));
    check(`${w}：版本 B 新块挨着的原版块（成分证据）标「版本 B 新块挨着这块 · 别删或挪走」，悬停写是哪一块`, marks.includes("proof:版本 B 新块挨着这块 · 别删或挪走") && /用户口碑/.test(await page.getAttribute("[data-abtest-mark='proof'] span[title]", "title").catch(() => "")), JSON.stringify(marks));
    await shot(page, `${w}-05-editor-locked`);
    if (w === 1440) {
      // 在画布上改首屏标题：当场撤回、就地说明
      const frame = page.frameLocator("[data-lp-canvas-mount] iframe").first();
      await frame.locator("[data-pt-id='hero-t']").dblclick();
      await sleep(400);
      await page.keyboard.type("改");
      await sleep(300);
      await page.keyboard.press("Escape");
      const toast = await page.waitForSelector("[data-sonner-toast]:has-text('正在 A/B 测试中')", { timeout: 10_000 }).then((e) => e.innerText()).catch(() => "");
      check("在原版里改测试中的块：当场撤回，toast「「首屏」正在 A/B 测试中，两个版本都不能改」", /首屏.*正在 A\/B 测试中/.test(toast), toast);
      await shot(page, "1440-05b-editor-locked-toast");
      const draft = (await api(page, `/landing-pages/${P.lock.pageId}`)).body.draft;
      check("改动没有保存：草稿里首屏还是原来的", draft.includes(">限时 ¥99 试用 7 天<") && !draft.includes("限时 ¥99 试用 7 天改"), "");
      // 选中首屏：浮动工具条就地写「测试中 · 锁定」
      await frame.locator("[data-pt-id='hero-t']").click();
      await sleep(500);
      const tool = await page.evaluate(() => document.querySelector("[data-abtest-tool='locked']")?.textContent ?? "");
      check("选中测试中的块：浮动工具条就地写「测试中 · 锁定」（悬停说明原因）", /测试中 · 锁定/.test(tool), tool);
      await shot(page, "1440-05c-editor-locked-card");
      // 没在测试中的块照常改
      await frame.locator("[data-pt-id='proof-t']").dblclick();
      await sleep(300);
      await page.keyboard.press("End");
      await page.keyboard.type("！");
      await page.keyboard.press("Escape");
      await sleep(2500);
      const d2 = (await api(page, `/landing-pages/${P.lock.pageId}`)).body.draft;
      check("没在测试中的块（成分证据）照常改、自动保存", d2.includes("香料为零！"), d2.slice(d2.indexOf("proof-t"), d2.indexOf("proof-t") + 120));
      // 发布页：测试中可以发布新版本，换地址 / 下线不行
      await publishPage(page, P.lock.pageId);
      const live = await page.innerText("[data-lp-publish-live]").catch(() => "");
      check("发布页按状态说明：测试中可以照常发布新版本，测试中的块两版都锁定；换地址、下线要等结束或推全", /可以照常发布新版本/.test(live) && /换地址、下线要等结束或推全之后/.test(live), live);
      const badge = await page.waitForSelector('[data-lp-publish-status] [data-lp-optimize-badge="abtest"]', { timeout: 15_000 }).then((x) => x.textContent()).catch(() => null);
      check("测试中：发布页状态条上有小标签「A/B 测试中」（点了去「优化」页签）", /A\/B 测试中/.test(badge ?? ""), badge);
      const pub = await api(page, `/landing-pages/${P.lock.pageId}/publish`, "POST", {});
      const row = (await api(page, `/ab-tests/${P.lock.testId}`)).body;
      check("发布新版本（只改了成分证据）：成功，测试的对照组跟到新版本、仍在测试中", pub.status === 200 && row.baseVersion === pub.body.version && row.status === "running", JSON.stringify({ pub: pub.status, base: row.baseVersion, v: pub.body?.version }));
      const vb = (await api(page, `/ab-tests/${P.lock.testId}/variant`)).body.source;
      check("版本 B 跟着其余部分一起变（成分证据跟上，首屏还是 B 的）", vb.includes("香料为零！") && vb.includes(">敏感肌也安心的 7 天<"), "");
      await shot(page, "1440-05d-publish-live-note");
      // 「优化」页签的测试面板标注「测试期间原版发布过第 N 版（日期）」（取发布后的报告）
      await optimizePage(page, P.lock.pageId);
      await page.waitForSelector("[data-abtest-rebases]", { timeout: 60_000 }).catch(() => {});
      const rb = await page.innerText("[data-abtest-rebases]").catch(() => "");
      check("测试面板标注「测试期间原版发布过第 2 版（日期）」：没在测试中的块两个版本都换成了新内容", new RegExp(`测试期间原版发布过 第 ${pub.body?.version} 版（\\d{4}-\\d{2}-\\d{2}）`).test(rb), rb);
      await page.locator("[data-abtest-rebases]").scrollIntoViewIfNeeded().catch(() => {});
      await shot(page, "1440-11-rebases");
    }
    await c.close();
  }

  // ── 6. 测试设置顶上是同一份视图（版本 B 视图，1440 / 1280）
  for (const [w, h] of [
    [1440, 900],
    [1280, 800],
  ]) {
    const { c, page } = await openCtx(w, h);
    await openSettings(page, P.few.pageId);
    await page.waitForSelector("[data-abtest-drawer-running] [data-abtest-report='ready']", { timeout: 60_000 });
    await sleep(400);
    const of = await noOverflow(page, "[data-abtest-settings]");
    check(`${w}：测试设置顶上是进行中视图（与「优化」页签同一份），一列放得下（不横向溢出）`, of.ok && /样本还不够/.test(await page.innerText("[data-abtest-drawer-running]")), JSON.stringify(of));
    await shot(page, `${w}-06-drawer-running`);
    await c.close();
  }

  // ── 7. 改流量（确认卡）→ 生效；停止（ConfirmDialog：确认卡 + 记一条结论）→ 已停止
  {
    const { c, page } = await openCtx(1440, 900);
    await optimizePage(page, P.stop.pageId);
    await page.waitForSelector("[data-abtest-report='ready']", { timeout: 60_000 });
    await page.click("[data-abtest-traffic]");
    await page.waitForSelector("[data-abtest-traffic-dialog] [data-abtest-traffic-same]", { timeout: 30_000 });
    check("改流量对话框从现在的比例开始：说明「现在是原版 50% · 版本 B 50%」，没改之前不能确认", await page.isDisabled("[data-abtest-traffic-confirm]"), "");
    await page.focus("[data-abtest-traffic-slider] [role='slider']");
    for (let i = 0; i < 20; i++) await page.keyboard.press("ArrowLeft");
    await page.waitForFunction(() => /版本 B 30% → 原版 70% · 版本 B 30%|原版 70% · 版本 B 30%/.test(document.querySelector("[data-abtest-traffic-card]")?.textContent ?? ""), null, { timeout: 10_000 }).catch(() => {});
    await sleep(600);
    const card = await page.innerText("[data-abtest-traffic-card]");
    check("改流量对话框：确认卡写「原版 50% · 版本 B 50% → 原版 70% · 版本 B 30%」、之后进来的访客按新比例、在哪个档案生效", /原版 50% · 版本 B 50% → 原版 70% · 版本 B 30%/.test(card) && /英国站/.test(card), card);
    await shot(page, "1440-07-traffic-dialog");
    await page.click("[data-abtest-traffic-confirm]");
    const v = await waitStatus(page, P.stop.testId, (x) => !x.running && x.settings.traffic.b === 30, 60_000);
    const e = ptb.engages.get(P.stop.engageId);
    check("确认后：后台保存并重新发布，设置里的流量跟上、Ptengine 里两个版本 70 / 30", v.settings.traffic.b === 30 && e.versions.find((x) => !x.controlGroup).rate === 0.3, JSON.stringify(e.versions.map((x) => x.rate)));
    await page.waitForSelector("[data-sonner-toast]:has-text('流量已改')", { timeout: 15_000 }).catch(() => {});
    await shot(page, "1440-07b-traffic-done");
    await page.click("[data-abtest-stop]");
    await page.waitForSelector("[data-abtest-stop-dialog] [data-abtest-stop-card]", { timeout: 30_000 });
    await sleep(300);
    const sc = await page.innerText("[data-abtest-stop-dialog]");
    check("停止确认框（危险操作 ConfirmDialog）：Ptengine 里停止投放、页面恢复只有原版、默认勾「记一条结论：未判出胜者」", /Ptengine 里这个测试停止投放/.test(sc) && /恢复成只有原版/.test(sc) && (await page.isChecked("[data-abtest-stop-conclude]")), sc);
    await shot(page, "1440-07c-stop-dialog");
    await page.click("[role='alertdialog'] button:has-text('停止测试')");
    const s = await waitStatus(page, P.stop.testId, (x) => x.status === "stopped" && !x.running, 60_000);
    check("停止：Ptengine 里停了、测试已停止、记了结论「未判出胜者」", s.conclusion?.kind === "no_winner" && ptb.engages.get(P.stop.engageId).status === "PAUSE", JSON.stringify(s.conclusion));
    await page.waitForSelector("[data-lp-abtest-ended] [data-lp-abtest-ended-line='stopped']", { timeout: 30_000 });
    const ended = await page.evaluate(() => ({ n: document.querySelector("[data-lp-abtest-ended]")?.getAttribute("data-lp-abtest-ended"), text: document.querySelector("[data-lp-abtest-ended]")?.innerText ?? "", state: document.querySelector("[data-lp-abtest]")?.getAttribute("data-lp-abtest") }));
    check("「优化」页签「A/B 测试」回到「新建 A/B 测试」，「已结束」里列出「改流量后停止」·「已停止」", ended.state === "none" && !!(await page.$("[data-lp-abtest-new]")) && /已结束/.test(ended.text) && /改流量后停止/.test(ended.text) && /已停止/.test(ended.text), JSON.stringify(ended));
    const html = await siteHtml(P.stop.pageId);
    check("页面恢复单版：成品里没有版本 B 的块（与没有测试时逐字节一致由 tests/abtests-report.test.ts 核对）", !!html && !html.includes("敏感肌也安心") && !html.includes("泛红的那几天"), html.slice(0, 300));
    await shot(page, "1440-07d-stopped");
    await c.close();
  }

  // ── 7b. 判出胜者的测试点「停止测试…」：卡上提醒推全 / 保留原版更合适、停止不会记结论，不给「记一条结论」的勾选
  {
    const { c, page } = await openCtx(1440, 900);
    await optimizePage(page, P.win.pageId);
    await page.waitForSelector("[data-abtest-report='ready']", { timeout: 60_000 });
    await page.click("[data-abtest-stop]");
    await page.waitForSelector("[data-abtest-stop-dialog] [data-abtest-stop-winner]", { timeout: 30_000 });
    await sleep(300);
    const sc = await page.innerText("[data-abtest-stop-dialog]");
    check("判出胜者时停止：卡上写「推全比停止更合适。停止不会记结论」，没有「记一条结论」的勾选", /推全比停止更合适。停止不会记结论/.test(sc) && !(await page.$("[data-abtest-stop-conclude]")), sc);
    await shot(page, "1440-12-stop-winner");
    await page.keyboard.press("Escape");
    await c.close();
  }

  // ── 8. 草稿测试设置：「✦ 让 AI 写」→ AI 写回测试名与假设
  {
    const { c, page } = await openCtx(1440, 900);
    await openSettings(page, P.draft.pageId);
    await page.waitForSelector("[data-abtest-ai-hypothesis]:not([disabled])", { timeout: 30_000 });
    await shot(page, "1440-08-ai-hypothesis-button");
    await page.click("[data-abtest-ai-hypothesis]");
    await page.waitForSelector("[data-sonner-toast]:has-text('测试名和假设写好了')", { timeout: 90_000 });
    const v = (await api(page, `/ab-tests/${P.draft.testId}`)).body;
    check("「让 AI 写」：在 AI 面板里发出，AI 读改动后用 abtest_update 写回测试名与假设，提示「测试名和假设写好了 · 看测试设置」", v.name === "首屏：价格诉求 → 信赖诉求" && /敏感肌也安心的 7 天/.test(v.settings.hypothesis), JSON.stringify({ name: v.name, h: v.settings.hypothesis }));
    await shot(page, "1440-08b-ai-hypothesis-done");
    await page.click("[data-sonner-toast] button:has-text('看测试设置')").catch(() => {});
    await page.waitForSelector("[data-abtest-settings]", { timeout: 10_000 }).catch(() => {});
    await sleep(500);
    check("回到测试设置：假设一栏是 AI 写的", /敏感肌也安心的 7 天/.test(await page.inputValue("[data-abtest-hypothesis]").catch(() => "")), "");
    await shot(page, "1440-08c-ai-hypothesis-drawer");
    await c.close();
  }

  // ── 9. 英文面板（不残留中文、不说 experiment）
  {
    const { c, page } = await openCtx(1440, 900, "en-US");
    await optimizePage(page, P.few.pageId);
    await page.waitForSelector("[data-abtest-report='ready']", { timeout: 60_000 });
    await page.locator("[data-lp-abtest]").scrollIntoViewIfNeeded();
    await sleep(400);
    const t = await panelText(page);
    const cjk = (t.replace(/[「」]/g, "").match(/[一-鿿]+/g) ?? []).filter((x) => !/CICA|英国站|领取试用装/.test(x)); // 用户内容（页面名、档案名、Ptengine 转化目标名）照原样
    check("英文界面：进行中面板没有残留中文、不说 experiment", !cjk.length && !/experiment/i.test(t), JSON.stringify(cjk.slice(0, 5)));
    await page.locator("[data-lp-abtest]").screenshot({ path: join(OUT, "1440-09-running-en.png") });
    shots.push(join(OUT, "1440-09-running-en.png"));
    await c.close();
  }

  // ── 10. 原主线：没有测试的页面，发布页、「优化」页签与编辑器不变
  {
    const { c, page } = await openCtx(1440, 900);
    await publishPage(page, P.plain.pageId);
    await sleep(1000);
    check("原主线：没有测试的页面，发布页没有冻结说明、没有「A/B 测试中」小标签", !(await page.$("[data-lp-publish-live]")) && !(await page.$('[data-lp-optimize-badge="abtest"]')), "");
    await shot(page, "1440-10-mainline-publish");
    await optimizePage(page, P.plain.pageId);
    await sleep(500);
    check("原主线：没有测试的页面，「优化」页签「A/B 测试」只有新建入口与「这页还没有做过 A/B 测试。」、没有进行中面板", !!(await page.$("[data-lp-abtest-new]")) && !!(await page.$("[data-lp-abtest-empty]")) && !(await page.$("[data-abtest-panel]")), "");
    await shot(page, "1440-10a-mainline-optimize");
    await page.goto(`${BASE}/#/landing-pages/${P.plain.pageId}/edit`);
    await page.waitForSelector("[data-lp-canvas-mount] iframe", { timeout: 60_000 });
    await sleep(800);
    check("原主线：没有测试的页面编辑器没有锁定标记、仍是「发布…」", !(await page.$("[data-abtest-mark]")) && !!(await page.$("[data-lp-publish-open], button:has-text('发布')")), "");
    await shot(page, "1440-10b-mainline-editor");
    await c.close();
  }

  // ── 11. 本体里还没有 A/B 测试类型（数据包升级在公共本体草稿里等发布）：测试面板写明原因与谁能处理 → 去本体发布 → 本体页「待处理」那一行
  {
    const { getOntology, saveDraft, lockOntology, writeOntology } = await import("../server/ontology/defs.ts");
    const { publish } = await import("../server/ontology/publish.ts");
    const { getAsset } = await import("../server/assets/repo.ts");
    const cur = (await getOntology(ctx, "core")).data;
    const refsAb = (x) => /"ab_test(_variant|_daily)?"/.test(JSON.stringify(x)) || /^(ab_|ptengine_abtest)/.test(String(x?.name ?? ""));
    const stripped = Object.fromEntries(Object.entries(cur.published).map(([k, v]) => [k, Array.isArray(v) ? v.filter((x) => !refsAb(x)) : v]));
    await saveDraft(ctx, "core", { definition: stripped, expectedDraftHash: cur.draftHash });
    await publish(ctx, "core");
    const sys = { workspaceId: ws, userId: "", role: "owner", system: true };
    const coreId = (await getOntology(ctx, "core")).id;
    const { transaction } = await import("../server/store");
    await transaction(async () => {
      await lockOntology(sys, coreId);
      const a = await getAsset(sys, coreId, { kinds: ["ontology"] });
      await writeOntology(sys, a, { settings: { ...a.data.settings, packs: { ...a.data.settings.packs, ptengine: { version: "3", at: Date.now() } } } }, "edit");
    });
    await O.ensureAbOntology(ctx, "zh");
    const { invalidateLiveCache } = await import("../server/ontology/live-cache.ts");
    invalidateLiveCache(ws);
    await sleep(1500);
    const { c, page } = await openCtx(1440, 900);
    await optimizePage(page, P.few.pageId);
    await page.waitForSelector("[data-abtest-ontology='draft']", { timeout: 60_000 }).catch(() => {});
    const note = await page.innerText("[data-abtest-ontology]").catch(() => "");
    check("本体里还没有 A/B 测试类型：测试面板写明日成绩与「判出胜者」提醒为什么还没开始（在公共本体草稿里等发布），能发布的人看到「去本体发布」", /在公共本体草稿里等发布/.test(note) && /去本体发布/.test(note), note);
    await page.locator("[data-abtest-ontology]").scrollIntoViewIfNeeded().catch(() => {});
    await shot(page, "1440-13-ontology-note");
    await page.click("[data-abtest-ontology-open]");
    await page.waitForSelector("[data-ontology-pack-upgrade='ptengine']", { timeout: 60_000 }).catch(() => {});
    const row = await page.innerText("[data-ontology-pack-upgrade='ptengine']").catch(() => "");
    check("本体页「待处理」的数据包升级那一行写明 A/B 测试的日成绩与提醒也等这次发布", /A\/B 测试的日成绩和「判出胜者」提醒也等这次发布/.test(row), row);
    await shot(page, "1440-13b-ontology-pending");
    await c.close();
  }
}
