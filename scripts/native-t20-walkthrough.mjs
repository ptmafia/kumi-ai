// 编辑器里的版本 B 与测试设置界面的走查（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 20；设计 2026-11-22-ptengine-native-design.md §4.1–4.2；静态稿 p3-01 / p3-02）。
// 假 Ptengine 后端 + 假 Cloudflare + 临时 pg 库与对象存储；生产构建起在独立端口（默认 3138），只按自己的 PID 停。
// 走：没有测试时顶栏与落地页「优化」页签（原主线对比）→ 顶栏「⋯ → 新建 A/B 测试」直接进版本 B（toast 能撤回）→ 在版本 B 里改字、删块 →「B 改了」在图层与画布上、版本 B 的源里没有标记样式、原版草稿不动 →
//     键盘切版本（← → / ⌥B）→ 原版里「B 有另一版」→ 字体 / 代码页签的就地说明 → 测试设置抽屉（目标就地修复、流量滑杆键盘、名称、判胜、发布前检查阻止 vs 提醒）→
//     两宽（1440 / 1280）切换与抽屉不遮挡工具条、顶栏不溢出 → 前提不满足的入口（Kumi 地址、套餐不含）→「优化」页签「A/B 测试」（1440 / 1024，与「站内触达」并排）→ 撤回新建、删除与恢复。
// T20_MODEL=1（先 `set -a; . ~/.kumi-test-model.env; set +a`）再走一段真实模型：区块数据建议卡上的「做成 A/B 测试」（版本 B 预填建议的改动）、在版本 B 里让 AI 改（只改版本 B）。
// 用法：在 HEAD + 本任务改动的干净树里生产构建到 .superpowers/t20-dist（vite build --outDir .superpowers/t20-dist/client；esbuild server/index.ts → .superpowers/t20-dist/server.js），
//   再 node --import tsx scripts/native-t20-walkthrough.mjs。环境变量：T20_OUT（默认 ~/Downloads/kumi-mockups/ptengine-native/impl-t20）、T20_PORT（默认 3138）、T20_DIST、CHROME_PATH、T20_PG。有 ✗ 退出码 1。
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import pg from "pg";
import { chromium } from "playwright-core";
import { walkthroughEnv } from "./walkthrough-env.mjs";

const DIST = process.env.T20_DIST || ".superpowers/t20-dist";
if (!existsSync(join(DIST, "server.js"))) throw new Error("先生产构建到 " + DIST);
const MODEL = process.env.T20_MODEL === "1";
const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const OUT = process.env.T20_OUT || join(homedir(), "Downloads/kumi-mockups/ptengine-native/impl-t20");
mkdirSync(OUT, { recursive: true });
const PG_ADMIN = process.env.T20_PG || "postgres://postgres:postgres@127.0.0.1:5433/postgres";
const tmp = mkdtempSync(join(tmpdir(), "kumi-t20-"));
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
const DB = `kumi_t20w_${randomBytes(3).toString("hex")}`;
await pgAdmin.query(`CREATE DATABASE ${DB}`);
const DB_URL = PG_ADMIN.replace(/\/[^/]*$/, `/${DB}`);
for (const ev of ["uncaughtException", "unhandledRejection"])
  process.on(ev, async (e) => {
    console.log("✗ 备数据出错", e?.stack?.split("\n").slice(0, 3).join(" | ") || e);
    await pgAdmin.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`).catch(() => {});
    rmSync(tmp, { recursive: true, force: true });
    process.exit(1);
  });
const { startFakeS3, testEncryptionKey } = await import("../tests/helpers/cluster.ts");
const s3 = await startFakeS3("kumi-t20-walk");
const KEY = testEncryptionKey();
const dnsFile = join(tmp, "dns.json");
writeFileSync(dnsFile, "{}");
const CF = { token: "t20-token", accountId: "acc-t20", namespace: "ns-t20", zoneId: "zone-t20", kvNamespace: "kv-t20" };
const TARGET = "domains.kumi-t20.dev";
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
  CF_PUBLISH_URL_TEMPLATE: "https://{name}.apps.kumi-t20.dev/",
  CF_SAAS_ZONE_ID: CF.zoneId,
  CF_SAAS_CNAME_TARGET: TARGET,
  CF_EDGE_KV_NAMESPACE_ID: CF.kvNamespace,
  KUMI_FAKE_DNS_FILE: dnsFile,
  PTENGINE_TRACKING_JS_HOST: "https://js.ptengine.example",
});
delete process.env.PTENGINE_BLOCK_CONFIG_WRITE;
const { startFakeCloudflare } = await import("../tests/helpers/fake-cloudflare.ts");
const { startFakeBackend, handleUrl } = await import("../tests/helpers/fake-ptengine-backend.ts");
const cf = await startFakeCloudflare({ ...CF, activateAfterMs: 3_600_000, hostnameMode: "auto" });
process.env.CF_API_BASE = cf.base;
const ptb = await startFakeBackend();
process.env.PTENGINE_BACKEND_URL = ptb.url;
ptb.goals.splice(0, ptb.goals.length, { goal_id: "1001", name: "kumi_form_submit" }, { goal_id: "1002", name: "checkout_completed" });

const { setupTestDb } = await import("../tests/helpers/db.ts");
await setupTestDb("t20-walk");
await import("../server/assets/hooks");
const { startApp } = await import("../tests/helpers/scripted-model.ts");
const app = await startApp();
if (MODEL || process.env.T20_COMPARE === "1") {
  const { KUMI_TEST_MODEL_BASE_URL: MODEL_URL, KUMI_TEST_MODEL_API_KEY: MODEL_KEY, KUMI_TEST_MODEL_PROTOCOL: MODEL_PROTOCOL } = process.env;
  if (!MODEL_URL || !MODEL_KEY) throw new Error("没有真实模型的环境变量（先 source ~/.kumi-test-model.env）");
  const r = await app.request("/resources", "POST", { kind: "provider", name: "真实模型", data: { protocol: MODEL_PROTOCOL || "anthropic", baseUrl: MODEL_URL, model: process.env.T20_MODEL_ID || "claude-sonnet-5-5", contextWindow: 200000, maxRetries: 1 }, secret: MODEL_KEY });
  if (r.status !== 201) throw new Error("建模型连接失败 " + r.status);
}
const { repo } = await import("../server/db/data-source.ts");
const { Memberships, Domains, PtengineProfiles, Users, LandingPageVersions, LandingPageBlockConfigs } = await import("../server/db/entities.ts");
const S = await import("../server/domains/service.ts");
const { registerDomainJobs } = await import("../server/domains/jobs.ts");
const { registerCodeRedeployJob } = await import("../server/landing-pages/code.ts");
const B = await import("../server/landing-pages/blocks.ts");
const Mz = await import("../server/landing-pages/block-measure.ts");
const { verifyValue } = await import("../server/domains/token.ts");
const { createAsset } = await import("../server/assets/repo.ts");
const { encrypt } = await import("../server/store");
const { _tickSchedulerOnce } = await import("../server/engine/scheduler.ts");
const { _resetRateLimitsForTests } = await import("../server/cluster/ratelimit.ts");
registerDomainJobs();
await registerCodeRedeployJob();
await (await import("../server/landing-pages/publish.ts")).registerScriptDownJob();
await (await import("../server/landing-pages/edge.ts")).registerAliasSweepJob();
await B.registerBlockConfigJob();
Mz._setBlockMeasurerForTests(async (input) => {
  const index = input.resources.find((r) => r.url === new URL("index.html", input.pageUrl).toString());
  const ids = [...new TextDecoder().decode(index.body).matchAll(/data-pt-block="([^"]+)"/g)].map((m) => m[1]);
  const at = (h) => ids.map((id, i) => ({ id, yStart: i * h, yEnd: (i + 1) * h }));
  return { PC: { width: 1440, height: ids.length * 400, stable: true, blocks: at(400) }, MOBILE: { width: 375, height: ids.length * 600, stable: true, blocks: at(600) } };
});

const ws = app.workspace;
const ownerId = (await repo(Memberships).findOneBy({ workspaceId: ws, role: "owner" })).userId;
const ownerEmail = (await repo(Users).findOneBy({ id: ownerId })).email;
const OWNER_PASSWORD = "test-only-password-928!";
const ctx = { workspaceId: ws, userId: ownerId, role: "owner" };
const DAY = 86_400_000;
async function drain() {
  await _resetRateLimitsForTests("ptengine");
  for (let i = 0; i < 80 && (await _tickSchedulerOnce(Date.now())) > 0; i++);
}
const ok = async (path, method = "GET", body) => {
  const r = await app.request(path, method, body);
  if (r.status !== 200) throw new Error(`${method} ${path} → ${r.status} ${r.text.slice(0, 300)}`);
  return r.body;
};
const dns = {};
async function activeDomain(host, profileAssetId) {
  const r = await ok("/domains", "POST", { host, ...(profileAssetId ? { profileAssetId } : {}) });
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
  const sid = `t20${randomBytes(3).toString("hex")}`;
  ptb.profiles.push({ sid, name, area: "JP", domain: "", primaryDomain: "", timeZone: "Asia/Tokyo" });
  ptb.accounts.find((a) => a.aid === "aid-ops").profiles.push(sid);
  const nowSec = Math.floor(Date.now() / 1000);
  const token = ptb.sign("aid-ops", nowSec, nowSec + 30 * 86400);
  const prof = await createAsset(ctx, "ptengine_profile", name, { sid, area: "JP", status: "connected", domains: [] });
  const t = Date.now();
  await repo(PtengineProfiles).insert({
    id: prof.id, workspaceId: ws, sid, area: "JP", accountId: "aid-ops", accountUid: "uid-ops", accountEmail: "ops@kumi.example", timeZone: "Asia/Tokyo",
    domains: "[]", status: "connected", statusReason: null, secret: encrypt(token), tokenVer: 1, tokenIssuedAt: t, tokenExpiresAt: t + 30 * DAY,
    renewingUntil: null, importedBy: ownerId, importedAt: t, connectedBy: ownerId, connectedAt: t, updatedAt: t, v5Status: "enabled", v5CheckedAt: t,
  });
  return { id: prof.id, sid };
}
/** 页面源：每块一个区块（首屏带按钮），读得出边界 */
const SECS = {
  hero: { name: "首屏", h: "py-24 bg-[#f6e9c8]", title: "限时 ¥99 试用 7 天", text: "香料为零的 CICA 92% 修护精华。", button: "先试 7 天" },
  pain: { name: "烦恼", h: "py-16", title: "换季又泛红？", text: "早上遮瑕越来越厚，晚上不敢用任何东西……" },
  proof: { name: "成分证据", h: "py-20 bg-[#f7faf7]", title: "CICA 92%、香料为零", text: "积雪草提取物，与皮肤科医生共同开发。" },
  price: { name: "限时价格", h: "py-10 bg-[#fff1f0]", title: "本周送料无料", text: "11/30 之前" },
  voice: { name: "用户之声", h: "py-20", title: "3 个人的 7 天", text: "复购率 41%。「早上化妆轻松多了」" },
  close: { name: "收尾 CTA", h: "py-12 bg-[#eef1ff]", title: "就 7 天，给现在的皮肤。", text: "¥99 先试", button: "领取试用装" },
};
const source = (title, ids, edits = {}) =>
  `<!DOCTYPE html><html lang="zh"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="lpx-format" content="4"><title>${title}</title>` +
  `<style type="text/tailwindcss" data-pt-id="theme">@theme { }</style></head><body data-pt-id="root">` +
  ids
    .map((id) => {
      const s = { ...SECS[id], ...(edits[id] ?? {}) };
      const btn = s.button ? `<a data-pt-type="button" data-pt-id="${id}-b" href="#" class="inline-block rounded-full bg-[#041d47] px-6 py-2 text-[16px] text-[#ffffff]">${s.button}</a>` : "";
      return `<section data-pt-id="${id}" data-pt-name="${s.name}" class="${s.h} px-6"><div data-pt-type="container" data-pt-id="${id}-c" class="mx-auto max-w-[960px] flex flex-col gap-3"><h2 data-pt-type="text" data-pt-id="${id}-t" class="text-[28px] font-bold text-[#041d47]">${s.title}</h2><p data-pt-type="text" data-pt-id="${id}-p" class="text-[16px] text-[#555555]">${s.text}</p>${btn}</div></section>`;
    })
    .join("") +
  `</body></html>`;
async function newPage(name, ids) {
  const r = await ok("/landing-pages", "POST", { name });
  await ok(`/landing-pages/${r.id}/draft`, "PUT", { baseRev: r.draftRev, source: source(name, ids) });
  return r.id;
}
async function editPage(id, name, ids, edits) {
  const g = await ok(`/landing-pages/${id}`);
  await ok(`/landing-pages/${id}/draft`, "PUT", { baseRev: g.draftRev, source: source(name, ids, edits) });
}

// ---------------------------------------------------------------- 备数据
const PAGE_NAME = "CICA 修护精华 · 试用装";
const ALL = ["hero", "pain", "proof", "price", "voice", "close"];
const uk = await profile("英国站");
const host = "lp.cica-walk.com";
const url = `https://${host}/`;
const d1 = await activeDomain(host, uk.id);
const pages = {};
pages.main = await newPage(PAGE_NAME, ALL);
process.env.PTENGINE_BLOCK_CONFIG_WRITE = "on";
await ok(`/landing-pages/${pages.main}/publish`, "POST", { domainId: d1, path: "/" });
await drain();
// 区块数据（真实模型那一段的建议卡用）：首屏流失明显偏高
{
  const data = (dev, name, impressions, exits, staySec) => ptb.blockData.set(`${uk.sid}|${handleUrl(url)}|${dev}|${name}`, { impressions, exits, staySec, cv: { 1001: 0.02 } });
  for (const [dev, pv] of [["pc", 1200], ["phone", 2600]]) {
    ptb.devicePv.set(`${uk.sid}|${handleUrl(url)}|${dev}`, pv);
    const rows = { hero: [1, 0.48, 6], pain: [0.52, 0.1, 5], proof: [0.44, 0.08, 10], price: [0.38, 0.06, 4], voice: [0.33, 0.06, 6], close: [0.3, 0.3, 7] };
    for (const [k, [ir, er, st]] of Object.entries(rows)) data(dev, SECS[k].name, Math.round(ir * pv), Math.round(er * pv), st);
  }
  ptb.pageData.set(`${uk.sid}|${handleUrl(url)}`, { visits: 3400, pv: 3800, visitors: 2910, avgDuration: 41, bounceRate: 0.38, exitRate: 0.52, cv: { 1001: 0.024 } });
  const st = await repo(LandingPageBlockConfigs).findOneBy({ pageId: pages.main });
  const v = await repo(LandingPageVersions).findOneBy({ pageId: pages.main, version: st.version });
  await repo(LandingPageVersions).update({ pageId: pages.main, version: st.version }, { publishedAt: Number(v.publishedAt) - 3 * DAY });
}
delete process.env.PTENGINE_BLOCK_CONFIG_WRITE;
// 草稿里又改了一处（还没发布）：发布前检查要提醒「原版有还没发布的改动」
await editPage(pages.main, PAGE_NAME, ALL, { voice: { title: "3 个人的 7 天（更新）" } });
// 在 Kumi 地址上的页面：入口照常在，点开说明「先把页面发布到你的域名」
pages.kumi = await newPage("Kumi 地址上的页面", ["hero", "pain", "close"]);
await ok(`/landing-pages/${pages.kumi}/publish`, "POST", {});
// 套餐不含 A/B 测试的档案上的页面
const jp = await profile("日本站");
ptb.packages.set(jp.sid, { useCampaignAbTest: false });
const d2 = await activeDomain("lp.cica-walk.jp", jp.id);
pages.plan = await newPage("套餐不含 A/B 的页面", ["hero", "pain", "close"]);
await ok(`/landing-pages/${pages.plan}/publish`, "POST", { domainId: d2, path: "/" });
// 撤回新建用的页面（在英国站的另一个地址）
pages.undo = await newPage("撤回走查页", ["hero", "pain", "close"]);
await ok(`/landing-pages/${pages.undo}/publish`, "POST", { domainId: d1, path: "/undo" });
await drain();
// 小对照（T20_COMPARE=1，真实模型）：编辑器上下文——基线（消息不带 editorContext，人在看版本 B）/ 修后（带 view: b）各 2 次，看 AI 改到哪一版；
// 再加「在原版里说」（带 view: original）2 次，确认不串到版本 B
if (process.env.T20_COMPARE === "1") {
  const { getBlobText } = await import("../server/blobs/store.ts");
  const { LandingPages } = await import("../server/db/entities.ts");
  const draftNow = async () => getBlobText(ws, (await repo(LandingPages).findOneBy({ id: pages.main })).draftSha);
  const test = await ok(`/landing-pages/${pages.main}/ab-tests`, "POST", {});
  const rows = [];
  for (const [tag, view] of [["基线", null], ["修后", "b"], ["原版里说", "original"]])
    for (let i = 1; i <= 2; i++) {
      const title = `今天就领试用装 ${tag}${i}`;
      const ses = await app.request("/sessions", "POST", { name: "对照", build: { kind: "landing_page", target: { id: pages.main } } });
      const r = await app.request(`/sessions/${ses.body.id}/runs`, "POST", { input: `把收尾 CTA 的标题改成「${title}」`, ...(view ? { editorContext: { module: "landing_page", assetId: pages.main, view, abTestId: test.id } } : {}) });
      if (r.status !== 201) throw new Error("发不出去 " + r.status + r.text);
      const run = await app.waitRun(r.body.runId, undefined, 400_000);
      const v = await ok(`/ab-tests/${test.id}/variant`);
      const inB = v.source.includes(title);
      const inOriginal = (await draftNow()).includes(title);
      rows.push({ tag, i, status: run.status, inB, inOriginal });
      console.log(`对照 ${tag} 第 ${i} 次：运行 ${run.status}，改到版本 B ${inB}，改到原版 ${inOriginal}`);
    }
  writeFileSync(join(OUT, "compare.json"), JSON.stringify(rows, null, 2));
  await app.close();
  await cf.close?.();
  await ptb.close();
  await s3.close?.();
  const { closeDb } = await import("../server/db/data-source.ts");
  await closeDb().catch(() => {});
  await pgAdmin.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`).catch(() => {});
  await pgAdmin.end();
  rmSync(tmp, { recursive: true, force: true });
  process.exit(0);
}
// 只有查看权限的成员（页头入口按权限叫：「查看页面」「退出预览」，不出现「回到编辑」）
const VIEWER_EMAIL = `viewer-${randomBytes(3).toString("hex")}@example.test`;
{
  const inv = await app.request("/members", "POST", { email: VIEWER_EMAIL, role: "viewer" });
  if (inv.status !== 200) throw new Error("邀请查看者失败 " + inv.status);
  const token = String(inv.body.inviteUrl).split("/#/invite/")[1];
  const r = await fetch(app.base + `/api/invites/${token}/accept`, { method: "POST", headers: { "content-type": "application/json", origin: app.base }, body: JSON.stringify({ name: "viewer", password: OWNER_PASSWORD }) });
  if (r.status !== 200) throw new Error("查看者接受邀请失败 " + r.status);
  // 「撤回走查页」分享给工作空间（只读）：查看者看得到
  const sh = await app.request(`/assets/${pages.undo}/sharing`, "PUT", { visibility: "view" });
  if (sh.status !== 200) throw new Error("分享失败 " + sh.status);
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
const wantPort = Number(process.env.T20_PORT || 3138);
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
    CF_PUBLISH_URL_TEMPLATE: "https://{name}.apps.kumi-t20.dev/",
    CF_SAAS_ZONE_ID: CF.zoneId,
    CF_SAAS_CNAME_TARGET: TARGET,
    CF_EDGE_KV_NAMESPACE_ID: CF.kvNamespace,
    KUMI_FAKE_DNS_FILE: dnsFile,
    PTENGINE_BACKEND_URL: process.env.PTENGINE_BACKEND_URL,
    PTENGINE_TRACKING_JS_HOST: "https://js.ptengine.example",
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
  if (MODEL) await modelUi();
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
  await s3.close?.();
  const { closeDb } = await import("../server/db/data-source.ts").catch(() => ({}));
  await closeDb?.().catch(() => {});
  await pgAdmin.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`).catch((e) => console.log("删库失败", e.message));
  await pgAdmin.end();
  rmSync(tmp, { recursive: true, force: true });
  const bad = results.filter((r) => !r.ok);
  writeFileSync(join(OUT, MODEL ? "report-model.json" : "report.json"), JSON.stringify({ at: new Date().toISOString(), results, shots }, null, 2));
  console.log(`\n${results.length - bad.length}/${results.length} 通过`);
  if (bad.length || failed) {
    if (logs && bad.length) console.log("服务日志尾部：\n" + logs.slice(-3000));
    process.exitCode = 1;
  }
}

// ---------------------------------------------------------------- 浏览器
async function openCtx(width, height, locale = "zh-CN", email = ownerEmail) {
  const c = await browser.newContext({ viewport: { width, height }, locale });
  const r = await c.request.post(BASE + "/api/auth/login", { data: { email, password: OWNER_PASSWORD }, headers: { origin: BASE } });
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
  return page.evaluate(async ([p, m, b]) => {
  const ws = localStorage.getItem("kumi-workspace") || "";
  const r = await fetch("/api" + p, { method: m, headers: { "content-type": "application/json", "x-workspace-id": ws }, body: b === undefined ? undefined : JSON.stringify(b) });
  return { status: r.status, body: await r.json().catch(() => null) };
  }, [path, method, data]);
}
async function openEditor(page, id, hash = "") {
  await page.goto(`${BASE}/#/landing-pages/${id}${hash}`);
  await page.waitForSelector("[data-lp-canvas-mount] iframe", { timeout: 60_000 });
  await page.waitForFunction(() => !!document.querySelector("[data-lp-focus]"), null, { timeout: 30_000 });
  await sleep(900);
}
async function waitSaved(page) {
  await page.waitForFunction(() => document.querySelector("[data-save-status]")?.getAttribute("data-save-status") === "saved", null, { timeout: 20_000 });
}
function intersects(a, b) {
  return a && b && a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
}
/** 顶栏：所有按钮都在顶栏里、不溢出、不互相重叠 */
async function topbarFits(page, label) {
  const g = await page.evaluate(() => {
    const bar = document.querySelector("[data-lp-topbar]");
    const r = bar.getBoundingClientRect();
    const kids = [...bar.querySelectorAll("button, h1, [role=status], [role=tablist]")].filter((e) => e.getBoundingClientRect().width > 0).map((e) => ({ t: (e.getAttribute("aria-label") || e.textContent || "").slice(0, 20), ...e.getBoundingClientRect().toJSON() }));
    return { r: r.toJSON(), sw: bar.scrollWidth, cw: bar.clientWidth, kids };
  });
  const issues = [];
  if (g.sw > g.cw + 1) issues.push(`顶栏溢出 ${g.sw} > ${g.cw}`);
  for (const k of g.kids) if (k.right > g.r.right + 0.5 || k.left < g.r.left - 0.5) issues.push(`「${k.t}」出了顶栏`);
  const tops = g.kids.filter((k) => !g.kids.some((o) => o !== k && o.left <= k.left && o.right >= k.right && o.top <= k.top && o.bottom >= k.bottom));
  for (let i = 0; i < tops.length; i++) for (let j = i + 1; j < tops.length; j++) if (intersects(tops[i], tops[j])) issues.push(`「${tops[i].t}」与「${tops[j].t}」重叠`);
  const sw = await page.evaluate(() => {
    const w = document.querySelector("[data-abtest-switch]");
    return w ? { box: Math.round(w.parentElement.getBoundingClientRect().width), sw: Math.round(w.getBoundingClientRect().width), label: w.querySelector('[data-abtest-tab="b"]')?.innerText } : null;
  });
  if (sw) console.log(`  ${label} 切换：格宽 ${sw.box} 切换宽 ${sw.sw}「${sw.label}」`);
  check(`${label}：顶栏不溢出、按钮不重叠`, !issues.length, issues.join("；"));
}
/**
 * 编辑器外层永不滚动：对深处元素程序化 scrollIntoView（居中）与 focus 之后，document.scrollingElement 与编辑器根的 scrollTop 都是 0、
 * 编辑器根以外（含根）没有被带着滚的祖先，顶栏顶边在视口里。sel 取最后一个匹配的元素（最靠下、最深）。
 */
async function outerStill(page, sel, label) {
  const g = await page.evaluate((sel) => {
    const all = document.querySelectorAll(sel);
    const el = all[all.length - 1];
    if (!el) return { missing: true };
    el.scrollIntoView({ block: "center" });
    if (el.matches("button, input, textarea, select, a[href], [tabindex]")) el.focus();
    else el.querySelector("button, input, textarea, select, a[href], [tabindex]")?.focus();
    const root = document.querySelector("[data-lp-editor]");
    const moved = [];
    for (let a = root; a; a = a.parentElement) if (a.scrollTop || a.scrollLeft) moved.push(`${a.tagName.toLowerCase()}${a.id ? "#" + a.id : ""}.${String(a.className).split(" ").slice(0, 4).join(".")}:${a.scrollTop}/${a.scrollLeft}`);
    const bar = document.querySelector("[data-lp-topbar]").getBoundingClientRect();
    // 诊断：根以内哪些元素越过了根的底边、又没有被裁切的祖先挡住（它们撑出了外层的滚动范围）
    const over = [];
    if (moved.length) {
      const m = document.querySelector("#kumi-main");
      const st = m.scrollTop;
      m.scrollTop = 0;
      const rb = root.getBoundingClientRect().bottom;
      const clipped = (e) => { for (let a = e.parentElement; a && a !== root; a = a.parentElement) { const cs = getComputedStyle(a); if (cs.overflowY !== "visible" || cs.overflowX !== "visible") return true; } return false; };
      for (const e of root.querySelectorAll("*")) {
        const r = e.getBoundingClientRect();
        if (r.bottom > rb + 1 && !clipped(e)) over.push(`${e.tagName.toLowerCase()}.${String(e.className).slice(0, 80)} [${[...e.attributes].filter((x) => x.name.startsWith("data-")).map((x) => x.name).join(",")}] pos=${getComputedStyle(e).position} b=${Math.round(r.bottom - rb)}`);
      }
      m.scrollTop = st;
      over.unshift(`main sh=${m.scrollHeight} ch=${m.clientHeight} rootH=${Math.round(root.getBoundingClientRect().height)} kids=${[...m.children].map((k) => k.tagName + ":" + Math.round(k.getBoundingClientRect().height)).join(",")}`);
      const chain = (e) => { const out = []; for (let a = e; a && a !== root; a = a.parentElement) out.push(`${a.tagName.toLowerCase()}[${[...a.attributes].filter((x) => x.name.startsWith("data-")).map((x) => x.name).join(",")}] h=${Math.round(a.getBoundingClientRect().height)} sh=${a.scrollHeight} ov=${getComputedStyle(a).overflowY}`); return out; };
      over.push(...chain(el));
    }
    return { doc: document.scrollingElement.scrollTop, root: root?.scrollTop ?? null, moved, barTop: bar.top, barBottom: bar.bottom, over: over.slice(0, 12) };
  }, sel);
  await sleep(300);
  check(`${label}：对深处元素 scrollIntoView / focus 后编辑器外层不滚（文档与编辑器根 scrollTop 0，顶栏在视口里）`, !g.missing && g.doc === 0 && g.root === 0 && !g.moved.length && g.barTop >= 0, JSON.stringify(g));
}
/** 数据层打开时同样：深处元素 scrollIntoView / focus 后外层不滚（关掉数据层收尾） */
async function dataLayerStill(page, label) {
  await page.click("[data-lp-data-toggle]");
  await page.waitForSelector("[data-lp-data]", { timeout: 20_000 });
  await sleep(1200);
  await outerStill(page, "[data-lp-data] button, [data-lp-data-strip], [data-lp-data-legend]", `${label} 数据层`);
  await page.click("[data-lp-data-toggle]");
  await sleep(500);
}
/** 直接查走查库（服务进程之外；只用来核对与造「测试进入发布」的状态） */
async function pgQuery(sql, params = []) {
  const c = new pg.Client({ connectionString: DB_URL });
  await c.connect();
  try {
    return (await c.query(sql, params)).rows;
  } finally {
    await c.end();
  }
}
async function frameText(page, sel) {
  return page.evaluate((s) => document.querySelector('[data-lp-canvas-mount] iframe[data-pt-frame="pc"]')?.contentDocument?.querySelector(s)?.textContent ?? null, sel);
}
/** 画布外覆盖层上的标记（块 id → 角标文字）；帧里不该有任何注入的样式 */
async function marksIn(page) {
  return page.evaluate(() => {
    const m = [...document.querySelectorAll('[data-abtest-mark-frame="pc"]')].map((e) => `${e.getAttribute("data-abtest-mark")}:${e.textContent}`).join(" | ");
    const injected = [...document.querySelectorAll("[data-lp-canvas-mount] iframe")].some((f) => f.contentDocument?.querySelector("style[data-kumi-ab-marks]"));
    return injected ? "INJECTED " + m : m;
  });
}

async function ui() {
  const { c, page } = await openCtx(1440, 900);
  // ── 原主线：没有测试时顶栏不变（只多一个「⋯」入口）；「A/B 测试」在落地页「优化」页签
  await openEditor(page, pages.main);
  const noTest = await page.evaluate(() => ({ sw: !!document.querySelector("[data-abtest-switch]"), bar: !!document.querySelector("[data-abtest-bar]"), more: !!document.querySelector("[data-lp-more]"), publish: !!document.querySelector("[data-lp-publish]"), check: !!document.querySelector("[data-lp-check]"), versions: !!document.querySelector("[data-lp-versions]"), data: !!document.querySelector("[data-lp-data-toggle]"), marks: !!document.querySelector("[data-lp-layer-ab]") }));
  check("原主线：没有测试时没有版本切换、没有版本 B 横幅、图层没有标记；发布… / 页面检查 / 版本 / 区块数据都在；只多「⋯」", !noTest.sw && !noTest.bar && !noTest.marks && noTest.publish && noTest.check && noTest.versions && noTest.data && noTest.more, JSON.stringify(noTest));
  await topbarFits(page, "1440 没有测试");
  await dataLayerStill(page, "1440");
  await shot(page, "1440-00-no-test");
  await page.goto(`${BASE}/#/landing-pages/${pages.main}/publish`);
  await page.waitForSelector("[data-lp-publish-status]", { timeout: 20_000 });
  await sleep(1000);
  const pubNo = await page.evaluate(() => ({ section: !!document.querySelector("[data-lp-abtest], #lp-abtest"), badge: !!document.querySelector("[data-lp-optimize-badge]") }));
  check("发布页：不再有「A/B 测试」小节，没有测试时状态条上也没有小标签", !pubNo.section && !pubNo.badge, JSON.stringify(pubNo));
  await page.goto(`${BASE}/#/landing-pages/${pages.main}/optimize`);
  await page.waitForSelector("[data-lp-optimize-page] [data-lp-abtest]", { timeout: 20_000 });
  await page.waitForSelector("[data-lp-abtest-profile]", { timeout: 20_000 });
  const sec = await page.evaluate(() => ({ state: document.querySelector("[data-lp-abtest]").getAttribute("data-lp-abtest"), btn: document.querySelector("#lp-abtest [data-lp-abtest-new]")?.textContent, empty: document.querySelector("[data-lp-abtest-empty]")?.textContent, profile: document.querySelector("[data-lp-abtest-profile]")?.textContent, connect: !!document.querySelector("[data-lp-connect]") }));
  check("「优化」页签：「A/B 测试」（还没有测试）有一句说明、标题右侧「新建 A/B 测试」、「这页还没有做过 A/B 测试。」、档案与地址一行；页面已接上 Ptengine，顶部没有前提卡", sec.state === "none" && /新建 A\/B 测试/.test(sec.btn ?? "") && /这页还没有做过 A\/B 测试/.test(sec.empty ?? "") && /英国站/.test(sec.profile ?? "") && /lp\.cica-walk\.com/.test(sec.profile ?? "") && !sec.connect, JSON.stringify(sec));
  await page.$eval("#lp-abtest", (e) => e.scrollIntoView({ block: "center" }));
  await shot(page, "1440-10-optimize-no-test");

  // ── 编辑器顶栏「⋯ → 新建 A/B 测试」：不弹对话框，直接进版本 B，toast 能撤回
  await openEditor(page, pages.main);
  const draftBefore = (await api(page, `/landing-pages/${pages.main}`)).body.draft;
  await page.click("[data-lp-more]");
  await page.waitForSelector("[data-lp-more-abtest-new]");
  await shot(page, "1440-01-more-menu");
  await page.click("[data-lp-more-abtest-new]");
  // 原版草稿有没发布的改动：先问「先发布原版再建」/「按线上版本建」（评审 I7）
  await page.waitForSelector("[data-abtest-ask-draft]", { timeout: 15_000 });
  await sleep(400);
  const ask = await page.$eval("[data-abtest-ask-draft]", (e) => e.textContent);
  check("原版有没发布的改动：新建前先问一句，写明测试比的是线上第 1 版，给「先发布原版再建」「按线上版本建」", /线上第 1 版/.test(ask) && /先发布原版再建/.test(ask) && /按线上版本建/.test(ask), ask);
  await shot(page, "1440-01b-ask-draft");
  await page.click("[data-abtest-ask-live]");
  await page.waitForSelector('[data-abtest-switch="b"]', { timeout: 20_000 });
  await sleep(500);
  await page.waitForSelector("[data-abtest-bar]");
  await waitSaved(page).catch(() => {});
  await sleep(1200);
  const tests = (await api(page, `/landing-pages/${pages.main}/ab-tests`)).body.tests;
  const testId = tests[0]?.id;
  const entered = await page.evaluate(() => ({ hash: location.hash, toast: [...document.querySelectorAll("[data-sonner-toast]")].map((t) => t.textContent).join(" | "), tab: document.querySelector('[data-abtest-tab="b"]')?.getAttribute("aria-selected"), settings: !!document.querySelector("[data-abtest-settings-toggle]"), publish: !!document.querySelector("[data-lp-publish]"), check: !!document.querySelector("[data-lp-check]"), versions: !!document.querySelector("[data-lp-versions]") }));
  check("新建：一个草稿测试、地址带 /edit/b、版本 B 选中、toast「已新建 A/B 测试」带撤回；顶栏换成「测试设置」，页面检查 / 版本收起", tests.length === 1 && tests[0].status === "draft" && /\/edit\/b$/.test(entered.hash) && entered.tab === "true" && /已新建 A\/B 测试/.test(entered.toast) && /撤回/.test(entered.toast) && entered.settings && !entered.publish && !entered.check && !entered.versions, JSON.stringify({ tests, entered }));
  await topbarFits(page, "1440 版本 B");
  await shot(page, "1440-02-b-new");
  await outerStill(page, "[data-lp-layer]", "1440 版本 B（图层最后一项）");

  // ── 在版本 B 里改首屏标题（双击进富文本、全选、输入）
  const fl = page.frameLocator('[data-lp-canvas-mount] iframe[data-pt-frame="pc"]');
  await fl.locator('[data-pt-id="hero-t"]').dblclick();
  await sleep(400);
  await page.keyboard.press("Meta+A");
  await page.keyboard.type("皮肤科医生测试过的 CICA 7 日修护");
  await sleep(300);
  await page.keyboard.press("Escape");
  await sleep(300);
  await page.keyboard.press("Escape");
  await sleep(1500);
  await waitSaved(page);
  // 删掉「限时价格」：图层里选中后右键菜单删除
  await page.click('[data-lp-layer="price"] [data-lp-layer-label]');
  await sleep(300);
  await fl.locator('[data-pt-id="price"]').click({ button: "right", position: { x: 20, y: 10 } });
  await sleep(300);
  const delItem = await page.$('[data-lp-slot-context-menu] [role="menuitem"]:has-text("删除"), [role="menu"] [role="menuitem"]:has-text("删除")');
  if (delItem) await delItem.click();
  else {
    await fl.locator('[data-pt-id="price"]').click({ position: { x: 20, y: 10 } });
    await page.keyboard.press("Delete");
  }
  await sleep(1500);
  await waitSaved(page);
  await page.waitForFunction(() => document.querySelectorAll("[data-lp-layer-ab]").length >= 1, null, { timeout: 15_000 }).catch(() => {});
  await sleep(800);
  const v = (await api(page, `/ab-tests/${testId}/variant`)).body;
  const draftAfter = (await api(page, `/landing-pages/${pages.main}`)).body.draft;
  const ch = (await api(page, `/ab-tests/${testId}/changes`)).body.blocks;
  const marks = await marksIn(page);
  const layer = await page.evaluate(() => ({ marks: [...document.querySelectorAll("[data-lp-layer-ab]")].map((e) => [e.getAttribute("data-lp-layer-ab"), e.textContent]), removed: [...document.querySelectorAll("[data-lp-layer-removed]")].map((e) => e.textContent), tab: document.querySelector('[data-abtest-tab="b"]')?.textContent }));
  check("版本 B 存上了：标题改了、「限时价格」删掉；原版草稿一个字没动", /皮肤科医生测试过的/.test(v?.source ?? "") && !/data-pt-id="price"/.test(v?.source ?? "") && draftAfter === draftBefore, JSON.stringify({ rev: v?.rev, hero: /皮肤科医生/.test(v?.source ?? ""), price: /data-pt-id="price"/.test(v?.source ?? ""), same: draftAfter === draftBefore }));
  check("「B 改了」：图层上首屏「B 改了」、末尾列出「限时价格 · B 删掉」，切换写「版本 B · 改了 2 处」", ch.length === 2 && layer.marks.some(([id, t]) => id === "hero" && /B 改了/.test(t)) && layer.removed.some((t) => /限时价格/.test(t)) && /改了 2 处/.test(layer.tab ?? ""), JSON.stringify({ ch, layer }));
  const markBox = await page.evaluate(() => {
    const m = document.querySelector('[data-abtest-mark="hero"][data-abtest-mark-frame="pc"]')?.getBoundingClientRect();
    const fr = document.querySelector('[data-lp-canvas-mount] iframe[data-pt-frame="pc"]');
    const el = fr?.contentDocument?.querySelector('[data-pt-id="hero"]')?.getBoundingClientRect();
    const fb = fr?.getBoundingClientRect();
    const scale = fb && fr.contentDocument ? fb.width / fr.contentDocument.documentElement.clientWidth : 1;
    return m && el && fb ? { dx: Math.abs(m.left - (fb.left + el.left * scale)), dy: Math.abs(m.top - (fb.top + el.top * scale)), dw: Math.abs(m.width - el.width * scale) } : null;
  });
  check("画布上首屏有紫框与「B 改了」角标：画在画布外的覆盖层上、对齐那一块（帧里没有注入任何样式）", /hero:B 改了/.test(marks) && !/^INJECTED/.test(marks) && !!markBox && markBox.dx < 3 && markBox.dy < 3 && markBox.dw < 3, marks.slice(0, 200) + JSON.stringify(markBox));
  await shot(page, "1440-03-b-changed");

  // ── 选中被 B 改过的块：浮动工具条上就有「对照线上版本 / 还原」（评审 I3）
  await page.click('[data-lp-layer="hero"] [data-lp-layer-label]');
  await sleep(500);
  const tb = await page.evaluate(() => ({ compare: !!document.querySelector('[data-lp-toolbar] [data-abtest-tool="compare"]'), revert: !!document.querySelector('[data-lp-toolbar] [data-abtest-tool="revert"]') }));
  check("选中被 B 改过的首屏：浮动工具条上有「对照线上版本」与「还原」", tb.compare && tb.revert, JSON.stringify(tb));
  await page.click('[data-lp-toolbar] [data-abtest-tool="compare"]');
  await sleep(600);
  check("工具条「对照线上版本」：画布上临时显示线上版本的首屏", /限时 ¥99/.test((await frameText(page, '[data-pt-id="hero-t"]')) ?? ""), "");
  await shot(page, "1440-04a-b-toolbar-compare");
  await page.click('[data-lp-toolbar] [data-abtest-tool="compare"]');
  await sleep(400);
  await page.click('[data-lp-tool="settings"]');
  const card = await page.waitForSelector("[data-abtest-block-card]", { timeout: 5_000 }).then(() => true, () => false);
  if (card) {
    await page.click("[data-abtest-compare]");
    await sleep(600);
    const cmp = await frameText(page, '[data-pt-id="hero-t"]');
    const cardText = await page.$eval("[data-abtest-block-card]", (e) => e.textContent);
    check("检视面板「B 改了」小卡：叫「线上版本（对照组）」，「看线上版本（对照组）」画布上临时显示它的首屏", /限时 ¥99/.test(cmp ?? "") && /线上版本（对照组）/.test(cardText), cmp);
    await shot(page, "1440-04-b-compare");
    await page.click("[data-abtest-compare]");
    await sleep(400);
    check("再点「看版本 B」回到版本 B；对照期间版本 B 没被改", /皮肤科医生/.test((await frameText(page, '[data-pt-id="hero-t"]')) ?? "") && (await api(page, `/ab-tests/${testId}/variant`)).body.rev === v.rev, "");
  } else check("检视面板「B 改了」小卡", false, "没出现（检视面板没开？）");
  await page.keyboard.press("Escape");
  await page.mouse.click(700, 60);

  // ── 键盘切换：Tab 到切换，← 到原版、→ 回版本 B；⌥B 也能切
  await page.focus('[data-abtest-tab="b"]');
  await page.keyboard.press("ArrowLeft");
  await page.waitForSelector('[data-abtest-switch="original"]', { timeout: 10_000 });
  await sleep(1500);
  const orig = await page.evaluate(() => ({ hash: location.hash, focus: document.activeElement?.getAttribute("data-abtest-tab"), bar: !!document.querySelector("[data-abtest-bar]"), publish: !!document.querySelector("[data-lp-publish]") }));
  const origTitle = await frameText(page, '[data-pt-id="hero-t"]');
  const origMarks = await marksIn(page);
  check("← 切到原版：地址回到 /edit、焦点留在「原版」、画布是原版（标题「限时 ¥99」）、顶栏回到发布…", !/\/edit\/b/.test(orig.hash) && orig.focus === "original" && !orig.bar && orig.publish && /限时 ¥99/.test(origTitle ?? ""), JSON.stringify({ orig, origTitle }));
  check("原版里被 B 改过的首屏标「B 有另一版」、限时价格标「B 里删掉了」", /B 有另一版/.test(origMarks) && /B 里删掉了/.test(origMarks), origMarks.slice(0, 300));
  await page.click('[data-lp-layer="hero"] [data-lp-layer-label]');
  await sleep(500);
  await page.click('[data-lp-tool="settings"]');
  await sleep(500);
  const origCard = await page.$eval("[data-abtest-block-card]", (e) => e.textContent).catch(() => null);
  check("原版里选中首屏、打开检视面板：就地说明「在原版里改它，版本 B 不会跟着变」", /版本 B 不会跟着变/.test(origCard ?? ""), origCard);
  await shot(page, "1440-05-original-view");
  // 在原版里改被 B 改过的首屏：就地提醒一次「版本 B 里『首屏』不会跟着变」；⌘Z 撤回
  await fl.locator('[data-pt-id="hero-p"]').dblclick();
  await sleep(300);
  await page.keyboard.type("（原版）");
  await sleep(300);
  await page.keyboard.press("Escape");
  await sleep(900);
  const warnToast = await page.evaluate(() => [...document.querySelectorAll("[data-sonner-toast]")].map((t) => t.textContent).join(" | "));
  check("在原版里改首屏：就地提醒「版本 B 里『首屏』不会跟着变」", /版本 B 里「首屏」不会跟着变/.test(warnToast), warnToast);
  await page.keyboard.press("Escape");
  await page.mouse.click(700, 60);
  await page.keyboard.press("Meta+z");
  await sleep(1500);
  await page.focus('[data-abtest-tab="original"]');
  await page.keyboard.press("ArrowRight");
  await page.waitForSelector('[data-abtest-switch="b"]', { timeout: 10_000 });
  await sleep(1200);
  check("→ 切回版本 B", /皮肤科医生/.test((await frameText(page, '[data-pt-id="hero-t"]')) ?? ""), "");
  await page.mouse.click(700, 60);
  await page.keyboard.press("Alt+KeyB");
  await page.waitForSelector('[data-abtest-switch="original"]', { timeout: 10_000 }).then(() => check("⌥B 切到原版", true), () => check("⌥B 切到原版", false, "没切"));
  await sleep(1000);
  await page.keyboard.press("Alt+KeyB");
  await page.waitForSelector('[data-abtest-switch="b"]', { timeout: 10_000 }).then(() => check("再按 ⌥B 回到版本 B", true), () => check("再按 ⌥B 回到版本 B", false, "没切"));
  await sleep(1000);

  // ── 版本 B 里字体 / 代码页签：两版共用，就地说明
  await page.click('[data-lp-left-tab="fonts"]');
  const shared = await page.$eval("[data-abtest-shared]", (e) => e.textContent).catch(() => null);
  check("版本 B 里的「字体」页签：两版共用、在原版里改，给「切到原版」", /两版共用/.test(shared ?? "") && /切到原版/.test(shared ?? ""), shared);
  await shot(page, "1440-06-b-fonts-shared");
  await page.click('[data-lp-left-tab="layers"]');

  // ── 测试设置抽屉
  await page.click("[data-abtest-settings-toggle]");
  await page.waitForSelector("[data-abtest-settings]");
  await sleep(800);
  const s0 = await page.evaluate(() => ({ checks: [...document.querySelectorAll("[data-abtest-check]")].map((e) => [e.getAttribute("data-abtest-check"), e.getAttribute("data-level")]), name: document.querySelector("[data-abtest-name]")?.value, audience: document.querySelector("[data-abtest-settings]")?.textContent.includes("全部访客"), profile: /英国站\s*· 由 lp\.cica-walk\.com 推出/.test(document.querySelector("[data-abtest-settings]")?.textContent ?? ""), focus: !!document.activeElement?.closest("[data-abtest-settings]") }));
  console.log("抽屉初始：", JSON.stringify(s0));
  check("测试设置：焦点进抽屉；只读「对象：全部访客」、档案一行由域名推出；发布前检查提醒「原版有还没发布的改动」", s0.focus && s0.audience && s0.profile && s0.checks.some(([k, l]) => k === "unpublished" && l === "warn"), JSON.stringify(s0));
  // 目标：没有就阻止，给「用页面的转化目标」就地修复（这页没表单：档案里的 kumi_form_submit = Kumi 表单提交）
  const goalBlocked = s0.checks.some(([k, l]) => k === "no_goal" && l === "block");
  if (goalBlocked) {
    await page.click('[data-abtest-check="no_goal"] [data-abtest-fix]');
    await sleep(1200);
  } else {
    await page.click("[data-abtest-goal]");
    await page.click('[role="option"]:has-text("点击「先试 7 天」")');
    await sleep(1200);
  }
  const g1 = (await api(page, `/ab-tests/${testId}`)).body.settings.goal;
  check(`转化目标：${goalBlocked ? "「还没有转化目标」阻止项的就地修复一点就设好" : "从下拉里选页面上的按钮"}，阻止项消失`, !!g1 && !(await page.$('[data-abtest-check="no_goal"]')), JSON.stringify(g1));
  // 流量滑杆：键盘 → 五次 = 版本 B 55%（原版 45%），合计 100%
  await page.focus('[data-abtest-traffic] [role="slider"]');
  for (let i = 0; i < 5; i++) await page.keyboard.press("ArrowRight");
  await sleep(1200);
  const tr = (await api(page, `/ab-tests/${testId}`)).body.settings.traffic;
  check("流量滑杆用键盘拖：原版 45% / 版本 B 55%，合计 100%（存进测试）", tr.control === 45 && tr.b === 55, JSON.stringify(tr));
  // 名称：改了失焦就存
  await page.fill("[data-abtest-name]", "首屏：价格诉求 → 信赖诉求");
  await page.keyboard.press("Enter");
  await sleep(1000);
  check("测试名改了就存（资产名跟着变）", (await api(page, `/ab-tests/${testId}`)).body.name === "首屏：价格诉求 → 信赖诉求", "");
  // 判胜：不合法的值不存，就地说范围
  await page.fill('[data-abtest-winrule="minWinRate"]', "40");
  await page.keyboard.press("Enter");
  await sleep(600);
  const wr = await page.evaluate(() => ({ v: document.querySelector('[data-abtest-winrule="minWinRate"]').value, alert: document.querySelector("[data-abtest-settings] [role=alert]")?.textContent }));
  check("判胜条件写了 40% 不存，回到 95 并说明范围", wr.v === "95" && /50–99%/.test(wr.alert ?? ""), JSON.stringify(wr));
  await page.fill('[data-abtest-winrule="minWinRate"]', "90");
  await page.keyboard.press("Enter");
  await sleep(1000);
  const s1 = await page.evaluate(() => [...document.querySelectorAll("[data-abtest-check]")].map((e) => [e.getAttribute("data-abtest-check"), e.getAttribute("data-level")]));
  const pubBtn = await page.$eval("[data-abtest-publish]", (b) => ({ disabled: b.disabled, text: b.textContent })).catch(() => null);
  check("发布前检查：没有阻止项；提醒「原版有还没发布的改动」「胜率门槛低于 95%」「还没写假设」；草稿时底栏有可点的「发布测试…」（Task 22）", !s1.some(([, l]) => l === "block") && ["unpublished", "low_win_rate", "no_hypothesis"].every((k) => s1.some(([x, l]) => x === k && l === "warn")) && !!pubBtn && !pubBtn.disabled && /发布测试/.test(pubBtn.text), JSON.stringify({ s1, pubBtn }));
  await page.fill("[data-abtest-hypothesis]", "敏感肌访客在首屏缺「安不安全」的证据才离开；换成医生测试后领取率会提高。");
  await page.click("[data-abtest-name]");
  await sleep(1200);
  check("假设失焦就存", /敏感肌/.test((await api(page, `/ab-tests/${testId}`)).body.settings.hypothesis), "");
  // 只滚抽屉自己（scrollIntoView 会连外层一起滚）
  await page.$eval("[data-abtest-settings] .overflow-y-auto", (e) => (e.scrollTop = e.scrollHeight));
  await sleep(300);
  await shot(page, "1440-07-settings");
  // 几何：选中一个元素让浮动工具条出现，抽屉不盖工具条、不盖画布、在顶栏下面
  await page.$eval("[data-abtest-settings] .overflow-y-auto", (e) => (e.scrollTop = 0));
  await outerStill(page, "[data-abtest-settings] .overflow-y-auto > :last-child", "1440 测试设置抽屉");
  await page.$eval("[data-abtest-settings] .overflow-y-auto", (e) => (e.scrollTop = 0));
  await settingsGeometry(page, "1440");
  await shot(page, "1440-08-settings-top");
  // Esc 关抽屉、焦点回到按钮
  await page.click("[data-abtest-name]");
  await page.keyboard.press("Escape");
  await sleep(400);
  const closed = await page.evaluate(() => ({ open: !!document.querySelector("[data-abtest-settings]"), focus: document.activeElement?.hasAttribute("data-abtest-settings-toggle") }));
  check("Esc 关掉测试设置，焦点回到「测试设置」按钮", !closed.open && closed.focus, JSON.stringify(closed));

  // ── 共用项：版本 B 里一步动了外壳（这里用代码栏外的方式不好触发，走 API 交一份改了 <head> 的版本 B）→ 409 abtest_shell_changed 就地说明
  {
    const cur = (await api(page, `/ab-tests/${testId}/variant`)).body;
    const bad = cur.source.replace("<title>", '<meta name="x-walk" content="1"><title>');
    const r = await api(page, `/ab-tests/${testId}/variant`, "PUT", { baseRev: cur.rev, source: bad });
    check("版本 B 交来的外壳和原版不一致：服务端 409 abtest_shell_changed（编辑器据此横幅说明并给重新载入）", r.status === 409 && r.body?.code === "abtest_shell_changed", JSON.stringify(r).slice(0, 200));
  }

  // ── 1280：切换与抽屉不遮挡工具条、顶栏不溢出
  const n = await openCtx(1280, 800);
  await openEditor(n.page, pages.main, "/edit/b");
  await n.page.waitForSelector('[data-abtest-switch="b"]');
  await topbarFits(n.page, "1280 版本 B");
  await shot(n.page, "1280-02-b");
  await n.page.click("[data-abtest-settings-toggle]");
  await n.page.waitForSelector("[data-abtest-settings]");
  await sleep(600);
  await settingsGeometry(n.page, "1280");
  await shot(n.page, "1280-07-settings");
  await outerStill(n.page, "[data-abtest-settings] .overflow-y-auto > :last-child", "1280 测试设置抽屉");
  await n.page.$eval("[data-abtest-settings] .overflow-y-auto", (e) => (e.scrollTop = 0));
  await outerStill(n.page, "[data-lp-layer]", "1280 版本 B（图层最后一项）");
  await n.page.focus('[data-abtest-tab="b"]');
  await n.page.keyboard.press("ArrowLeft");
  await n.page.waitForSelector('[data-abtest-switch="original"]', { timeout: 10_000 });
  await sleep(1200);
  await topbarFits(n.page, "1280 原版（有测试）");
  await shot(n.page, "1280-05-original-view");
  await dataLayerStill(n.page, "1280");
  await n.c.close();

  // ── 「优化」页签有测试时（1440 / 1024）
  await page.goto(`${BASE}/#/landing-pages/${pages.main}/optimize`);
  await page.waitForSelector('[data-lp-abtest="draft"]', { timeout: 20_000 });
  await page.waitForFunction(() => /改了 \d+ 处/.test(document.querySelector("#lp-abtest")?.textContent ?? ""), null, { timeout: 15_000 }).catch(() => {});
  const sec2 = await page.$eval("#lp-abtest", (e) => e.textContent);
  check("「优化」页签「A/B 测试」：测试名、草稿、版本 B 改了 2 处、「在编辑器里改版本 B」，有没结束的测试时不给「新建」", /首屏：价格诉求 → 信赖诉求/.test(sec2) && /草稿/.test(sec2) && /改了 2 处/.test(sec2) && /在编辑器里改版本 B/.test(sec2) && !(await page.$("[data-lp-abtest-new]")), sec2);
  await page.$eval("#lp-abtest", (e) => e.scrollIntoView({ block: "center" }));
  await shot(page, "1440-11-optimize-draft");
  const m = await openCtx(1024, 800);
  await m.page.goto(`${BASE}/#/landing-pages/${pages.main}/optimize`);
  await m.page.waitForSelector('[data-lp-abtest="draft"]', { timeout: 20_000 });
  await m.page.$eval("#lp-abtest", (e) => e.scrollIntoView({ block: "center" }));
  const g1024 = await m.page.evaluate(() => {
    const s = document.querySelector("#lp-abtest").getBoundingClientRect();
    const b = document.querySelector("[data-lp-abtest-open]").getBoundingClientRect();
    const o = document.querySelector("#lp-onsite")?.getBoundingClientRect();
    return { s: s.toJSON(), b: b.toJSON(), o: o?.toJSON() ?? null, vw: innerWidth, sw: document.querySelector("#lp-abtest").scrollWidth, cw: document.querySelector("#lp-abtest").clientWidth };
  });
  check("1024：「A/B 测试」与按钮完整可见、不溢出", g1024.s.right <= g1024.vw && g1024.b.right <= g1024.s.right && g1024.sw <= g1024.cw + 1, JSON.stringify(g1024));
  // lg（≥1024）两栏：A/B 测试在左、站内触达在右，同一行、互不重叠
  check("1024：「A/B 测试」与「站内触达」左右并排、顶端对齐、互不重叠", !!g1024.o && Math.abs(g1024.o.top - g1024.s.top) <= 1 && g1024.o.left >= g1024.s.right - 0.5 && g1024.o.right <= g1024.vw, JSON.stringify({ ab: g1024.s, onsite: g1024.o }));
  await shot(m.page, "1024-11-optimize-draft");
  await m.page.click("[data-lp-abtest-open]");
  await m.page.waitForSelector('[data-abtest-switch="b"]', { timeout: 30_000 });
  check("「优化」页签「在编辑器里改版本 B」直接打开版本 B", /\/edit\/b$/.test(await m.page.evaluate(() => location.hash)), "");
  await m.c.close();

  // ── 前提不满足：Kumi 地址上的页面（「优化」页签与编辑器「⋯」同一个对话框、同一个按钮）；接上 Ptengine 的原因在页签顶部前提卡，A/B 小节不重复
  await page.goto(`${BASE}/#/landing-pages/${pages.kumi}/optimize`);
  await page.waitForSelector("[data-lp-abtest-new]", { timeout: 20_000 });
  await page.waitForSelector("[data-lp-connect]", { timeout: 20_000 });
  const why = await page.$eval("[data-lp-connect]", (e) => `${e.getAttribute("data-lp-connect")}|${e.getAttribute("data-lp-connect-step")}|${e.textContent}`).catch(() => null);
  const abWhy = await page.$("[data-lp-abtest-why]");
  await page.click("[data-lp-abtest-new]");
  await page.waitForSelector("[data-abtest-prereq]", { timeout: 10_000 });
  const dlg = await page.evaluate(() => ({ code: document.querySelector("[data-abtest-prereq]").getAttribute("data-abtest-prereq"), text: document.querySelector("[data-abtest-prereq]").textContent, primary: [...document.querySelectorAll("[data-abtest-prereq-action]")].map((b) => b.textContent) }));
  check("Kumi 地址：入口照常在，原因写在页签顶部前提卡（第 1 步「先把页面发布到你的域名」、A/B 小节不重复）；点开说明「先把页面发布到你的域名」并给「发布到我的域名」", /^kumi_address\|1\|/.test(why ?? "") && /先把页面发布到你的域名/.test(why ?? "") && !abWhy && dlg.code === "abtest_not_on_domain" && /先把页面发布到你的域名/.test(dlg.text) && dlg.primary.some((t) => /发布到我的域名/.test(t)), JSON.stringify({ why: why?.slice(0, 300), abWhy: !!abWhy, dlg }));
  await sleep(500);
  await shot(page, "1440-20-prereq-kumi");
  await page.click('[data-abtest-prereq-action="publish_to_domain"]');
  await sleep(800);
  await page.waitForFunction(() => location.hash.endsWith("/publish"), null, { timeout: 10_000 }).catch(() => {});
  await sleep(600);
  const picked = await page.evaluate(() => ({ dialog: !!document.querySelector("[data-abtest-prereq]"), hash: location.hash, picker: !!document.querySelector("[data-lp-domain-picker]"), open: !!document.querySelector('[role="listbox"]') || document.querySelector("[data-lp-domain-picker]")?.getAttribute("aria-expanded") === "true" }));
  check("点「发布到我的域名」：对话框关掉，切到发布页签、地址行展开域名下拉（与前提卡同一个动作）", !picked.dialog && picked.hash.endsWith("/publish") && picked.picker && picked.open, JSON.stringify(picked));
  await page.keyboard.press("Escape");
  const tk = (await api(page, `/landing-pages/${pages.kumi}/ab-tests`)).body.tests;
  check("前提不满足时不会建出测试", tk.length === 0, JSON.stringify(tk));
  await openEditor(page, pages.kumi);
  await page.click("[data-lp-more]");
  await page.click("[data-lp-more-abtest-new]");
  await page.waitForSelector("[data-abtest-prereq]", { timeout: 10_000 });
  check("编辑器「⋯ → 新建 A/B 测试」同一个对话框", (await page.$eval("[data-abtest-prereq]", (e) => e.getAttribute("data-abtest-prereq"))) === "abtest_not_on_domain", "");
  await page.keyboard.press("Escape");
  // 套餐不含
  await page.goto(`${BASE}/#/landing-pages/${pages.plan}/optimize`);
  await page.waitForSelector("[data-lp-abtest-new]", { timeout: 20_000 });
  await page.click("[data-lp-abtest-new]");
  await page.waitForSelector("[data-abtest-prereq]", { timeout: 15_000 });
  const plan = await page.evaluate(() => ({ code: document.querySelector("[data-abtest-prereq]").getAttribute("data-abtest-prereq"), text: document.querySelector("[data-abtest-prereq]").textContent, href: document.querySelector('[data-abtest-prereq-action="upgrade_plan"]')?.getAttribute("href"), target: document.querySelector('[data-abtest-prereq-action="upgrade_plan"]')?.getAttribute("target") }));
  check("套餐不含：「这个档案还不能发布 A/B 测试」写明套餐不含，主按钮「到 Ptengine 升级 ↗」新标签页，另有「重新检查」", plan.code === "abtest_plan_excludes_ab" && /这个档案还不能发布 A\/B 测试/.test(plan.text) && /套餐不含 A\/B 测试/.test(plan.text) && !!plan.href && plan.target === "_blank" && /重新检查/.test(plan.text), JSON.stringify(plan));
  await sleep(500);
  await shot(page, "1440-21-prereq-plan");
  await page.keyboard.press("Escape");

  // ── 撤回新建：「优化」页签新建 → 直接进编辑器版本 B → toast「撤回」→ 回原版、测试进回收站
  await page.goto(`${BASE}/#/landing-pages/${pages.undo}/optimize`);
  await page.waitForSelector("[data-lp-abtest-new]", { timeout: 20_000 });
  await page.click("[data-lp-abtest-new]");
  await page.waitForSelector('[data-abtest-switch="b"]', { timeout: 30_000 });
  await sleep(800);
  await page.click('[data-sonner-toast] button:has-text("撤回")');
  await page.waitForFunction(() => !document.querySelector("[data-abtest-switch]"), null, { timeout: 15_000 });
  await sleep(600);
  const ut = (await api(page, `/landing-pages/${pages.undo}/ab-tests`)).body.tests;
  const trashed = await pgQuery("SELECT count(*)::int AS n FROM assets WHERE kind = 'ab_test' AND \"deletedAt\" IS NOT NULL");
  check("「优化」页签新建直接进版本 B；toast「撤回」= 彻底删掉（不留回收站条目）、回到原版、切换消失", ut.length === 0 && trashed[0].n === 0 && !/\/edit\/b/.test(await page.evaluate(() => location.hash)), JSON.stringify({ ut, trashed }));

  // ── 原版发布了新版本（草稿阶段）：测试还对着旧的 → 版本 B 视图顶上提示，「对齐到新线上版本」；两边都改了首屏 → 逐块选；对齐可撤回（Task 21 的 align）
  {
    const rec = (await api(page, `/landing-pages/${pages.main}`)).body;
    const r1 = await api(page, `/landing-pages/${pages.main}/draft`, "PUT", { baseRev: rec.draftRev, source: rec.draft.replace("限时 ¥99 试用 7 天", "限时 ¥79 试用 7 天") });
    const r2 = await api(page, `/landing-pages/${pages.main}/publish`, "POST", {});
    check("（备）原版改了首屏并发布第 2 版", r1.status === 200 && r2.status === 200, JSON.stringify([r1.status, r2.status, r2.body?.code]));
    await openEditor(page, pages.main, "/edit/b");
    await page.waitForSelector('[data-abtest-health="outdated"]', { timeout: 20_000 });
    const bar = await page.$eval('[data-abtest-health="outdated"]', (e) => e.textContent);
    check("版本 B 视图：原版发布了第 2 版、测试还对着第 1 版——顶上提示并给「对齐到新线上版本」", /第 2 版/.test(bar) && /第 1 版/.test(bar) && /对齐到新线上版本/.test(bar), bar);
    await shot(page, "1440-12-outdated");
    await page.click("[data-abtest-align-open]");
    await page.waitForSelector("[data-abtest-align]", { timeout: 15_000 });
    await sleep(400);
    const conf = await page.$$eval("[data-abtest-align-conflict]", (els) => els.map((e) => e.getAttribute("data-abtest-align-conflict")));
    check("两边都改了首屏：对齐框列出「首屏」让人选用版本 B 的还是线上的", conf.includes("hero"), JSON.stringify(conf));
    await shot(page, "1440-13-align-conflict");
    await page.click('[data-abtest-align-conflict="hero"] [data-abtest-align-choice="keep_b"]');
    await page.click("[data-abtest-align-confirm]");
    await page.waitForSelector("[data-abtest-align]", { state: "detached", timeout: 15_000 });
    await sleep(1500);
    const tv = (await api(page, `/ab-tests/${testId}`)).body;
    const vs = (await api(page, `/ab-tests/${testId}/variant`)).body.source;
    check("对齐后：对照组是第 2 版，版本 B 留着自己的首屏，提示消失", tv.baseVersion === 2 && /皮肤科医生测试过的/.test(vs) && !(await page.$('[data-abtest-health="outdated"]')), JSON.stringify({ base: tv.baseVersion }));
    await page.click('[data-sonner-toast] button:has-text("撤回")');
    await sleep(1500);
    check("对齐的 toast「撤回」：对照组回到第 1 版、提示回来", (await api(page, `/ab-tests/${testId}`)).body.baseVersion === 1 && !!(await page.waitForSelector('[data-abtest-health="outdated"]', { timeout: 10_000 }).catch(() => null)), "");
    // 再对齐一次，后面接着用
    await page.click("[data-abtest-align-open]");
    await page.waitForSelector("[data-abtest-align]", { timeout: 15_000 });
    await page.click('[data-abtest-align-conflict="hero"] [data-abtest-align-choice="keep_b"]');
    await page.click("[data-abtest-align-confirm]");
    await page.waitForSelector("[data-abtest-align]", { state: "detached", timeout: 15_000 });
    await sleep(800);
  }

  // ── 删除与恢复（设置抽屉底栏「删除测试」，toast 能撤回）
  await openEditor(page, pages.main, "/edit/b");
  await page.click("[data-abtest-settings-toggle]");
  await page.waitForSelector("[data-abtest-delete]");
  await page.click("[data-abtest-delete]");
  await page.waitForFunction(() => !document.querySelector("[data-abtest-switch]"), null, { timeout: 15_000 });
  const gone = (await api(page, `/landing-pages/${pages.main}/ab-tests`)).body.tests.length;
  await page.click('[data-sonner-toast] button:has-text("撤回")');
  await page.waitForSelector("[data-abtest-switch]", { timeout: 15_000 }).catch(() => {});
  const back = (await api(page, `/landing-pages/${pages.main}/ab-tests`)).body.tests;
  check("删除测试：进回收站、切换消失、回到原版；toast「撤回」恢复，切换回来", gone === 0 && back.length === 1 && back[0].id === testId && !!(await page.$("[data-abtest-switch]")), JSON.stringify({ gone, back }));

  // ── 测试进入发布（这里直接把状态写成「测试中」）：发布页就地说明不能发布新版本 / 换地址 / 下线，下线确认框写原因、确认不可用（Task 21 的 409 abtest_page_live）
  await pgQuery(`UPDATE ab_tests SET status = 'running' WHERE id = $1`, [testId]);
  await page.goto(`${BASE}/#/landing-pages/${pages.main}/publish`);
  await page.waitForSelector("[data-lp-publish-live]", { timeout: 20_000 });
  const liveNote = await page.$eval("[data-lp-publish-live]", (e) => e.textContent);
  const abBadge = await page.waitForSelector('[data-lp-publish-status] [data-lp-optimize-badge="abtest"]', { timeout: 15_000 }).then((x) => x.textContent()).catch(() => null);
  check("测试中：发布页状态条上有小标签「A/B 测试中」（点了去「优化」页签）", /A\/B 测试中/.test(abBadge ?? ""), abBadge);
  await page.click("[data-lp-unpublish]");
  await page.waitForSelector('[role="alertdialog"]', { timeout: 10_000 });
  await sleep(300);
  const off = await page.evaluate(() => {
    const d = document.querySelector('[role="alertdialog"]');
    const btns = [...d.querySelectorAll("button")];
    return { text: d.textContent, disabled: btns.some((b) => /^下线$/.test(b.textContent.trim()) && b.disabled) };
  });
  check("测试进入发布后：发布页顶上就地写「这页正在 A/B 测试……」，下线确认框写同一句、「下线」不可用", /这页正在 A\/B 测试/.test(liveNote) && /这页正在 A\/B 测试/.test(off.text) && off.disabled, JSON.stringify({ liveNote, off }));
  await shot(page, "1440-14-page-live");
  await page.keyboard.press("Escape");
  // 版本 B 视图：测试已经发布 / 正在发布 / 发布失败等重试——顶上按状态说明为什么不能改，不说「只能查看」
  for (const [state, sql, want] of [
    ["running", `UPDATE ab_tests SET status = 'running', error = NULL WHERE id = $1`, /已经发布，版本 B 现在不能改/],
    ["publishing", `UPDATE ab_tests SET status = 'publishing', stage = 'deploy', error = NULL WHERE id = $1`, /正在发布，版本 B 现在不能改/],
    ["failed", `UPDATE ab_tests SET status = 'publishing', stage = 'create', error = '{"stage":"create","code":"timeout","message":"x","at":1}' WHERE id = $1`, /发布没成功.*重试/],
  ]) {
    await pgQuery(sql, [testId]);
    // 同一个地址 goto 不会重新载入：整页刷新，按库里的新状态打开
    await page.goto(`${BASE}/#/landing-pages/${pages.main}/edit/b`);
    await page.reload();
    await page.waitForSelector("[data-lp-canvas-mount] iframe", { timeout: 60_000 });
    const b = await page.waitForSelector("[data-abtest-lock]", { timeout: 15_000 }).then((e) => e.evaluate((x) => ({ lock: x.getAttribute("data-abtest-lock"), text: x.textContent })), () => null);
    const ro = await page.$('[data-editor-banner="readonly"]');
    check(`版本 B 视图（测试${state === "running" ? "已经发布" : state === "publishing" ? "正在发布" : "发布失败等重试"}）：顶上按状态说明版本 B 不能改，没有「只能查看」`, !!b && b.lock === state && want.test(b.text) && !ro, JSON.stringify(b));
    if (state === "running") await shot(page, "1440-15-b-locked");
  }
  await pgQuery(`UPDATE ab_tests SET status = 'draft', stage = NULL, error = NULL WHERE id = $1`, [testId]);

  // ── 只有查看权限的成员：发布页右上角是「查看页面」（进只读编辑器），预览里是「退出预览」，发布前检查里是「在编辑器里看」——没有「回到编辑」
  {
    const v = await openCtx(1440, 900, "zh-CN", VIEWER_EMAIL);
    await v.page.goto(`${BASE}/#/landing-pages/${pages.undo}/publish`);
    await v.page.waitForSelector("[data-lp-back-edit]", { timeout: 20_000 });
    await sleep(600);
    const head = await v.page.evaluate(() => ({ mode: document.querySelector("[data-lp-back-edit]")?.getAttribute("data-lp-back-edit"), text: document.querySelector("[data-lp-back-edit]")?.textContent, check: document.querySelector("[data-lp-check-open]")?.textContent, edit: [...document.querySelectorAll("button, a")].some((b) => /^(回到编辑|去编辑器)$/.test((b.textContent ?? "").trim())) }));
    check("查看者：发布页右上角「查看页面」、发布前检查「在编辑器里看」，页面上没有「回到编辑 / 去编辑器」", head.mode === "view" && /查看页面/.test(head.text ?? "") && /在编辑器里看/.test(head.check ?? "") && !head.edit, JSON.stringify(head));
    await shot(v.page, "1440-40-viewer-publish");
    await v.page.click("[data-lp-back-edit]");
    await v.page.waitForSelector("[data-lp-canvas-mount] iframe", { timeout: 60_000 });
    await v.page.waitForSelector('[data-editor-banner="readonly"]', { timeout: 15_000 }).catch(() => null);
    check("查看者点「查看页面」进只读编辑器（顶上写只能查看）", !!(await v.page.$('[data-editor-banner="readonly"]')), "");
    await v.page.click("[data-lp-preview]");
    await sleep(1500);
    // 窄于 1500 时按钮只留图标：按读屏名字核对
    const pv = await v.page.evaluate(() => ({ label: document.querySelector("[data-lp-preview]")?.getAttribute("aria-label"), edit: [...document.querySelectorAll("[data-lp-topbar] button")].some((b) => /回到编辑/.test(`${b.getAttribute("aria-label") ?? ""}${b.textContent}`)) }));
    check("查看者在预览里：按钮是「退出预览」，没有「回到编辑」", /退出预览/.test(pv.label ?? "") && !pv.edit, JSON.stringify(pv));
    await shot(v.page, "1440-41-viewer-preview");
    await v.c.close();
  }

  // ── 英文界面：文案只叫 A/B test，不出现 experiment / experience
  const e = await openCtx(1440, 900, "en-US");
  await openEditor(e.page, pages.main, "/edit/b");
  await e.page.click("[data-abtest-settings-toggle]");
  await e.page.waitForSelector("[data-abtest-settings]");
  await sleep(600);
  // 用户内容（页面名、测试名、假设、块名）不算：去掉 h1、输入框与 data-user-content 再取文字
  const enText = await e.page.evaluate(() =>
    ["[data-lp-topbar]", "[data-abtest-bar]", "[data-abtest-settings]"]
      .map((s) => {
        const c = document.querySelector(s).cloneNode(true);
        c.querySelectorAll("h1, input, textarea, [data-user-content]").forEach((x) => x.remove());
        return c.textContent;
      })
      .join(" "),
  );
  check("英文界面：顶栏、版本 B 横幅、测试设置都是英文，不出现 experiment / experience、不残留中文", !/experiment|experience/i.test(enText) && !/[㐀-鿿]/.test(enText), JSON.stringify(enText.match(/.{0,30}[㐀-鿿]+.{0,30}/g)));
  await shot(e.page, "1440-en-settings");
  await e.c.close();
  await c.close();
}

/** 抽屉在顶栏下面、在画布右边（不盖画布）；选中元素后的浮动工具条不被抽屉盖住、也不被切换 / 横幅盖住 */
async function settingsGeometry(page, label) {
  // 版本 B 里的首屏：选中让工具条出来
  await page.click('[data-lp-layer="hero"] [data-lp-layer-label]').catch(() => {});
  await sleep(700);
  const g = await page.evaluate(() => {
    const r = (s) => document.querySelector(s)?.getBoundingClientRect().toJSON() ?? null;
    const tb = document.querySelector("[data-lp-slot-toolbar]")?.firstElementChild;
    return { drawer: r("[data-abtest-settings]"), top: r("[data-lp-topbar]"), bar: r("[data-abtest-bar]"), mount: r("[data-lp-canvas-mount]"), toolbar: tb ? tb.getBoundingClientRect().toJSON() : null, footer: r("[data-abtest-settings-footer]"), vh: innerHeight, vw: innerWidth };
  });
  const issues = [];
  if (!g.drawer) issues.push("没有抽屉");
  else {
    if (g.top && g.drawer.top < g.top.bottom - 0.5) issues.push("抽屉压在顶栏上");
    if (g.mount && g.drawer.left < g.mount.right - 1 && intersects(g.drawer, g.mount)) issues.push(`抽屉盖住画布 ${g.drawer.left} < ${g.mount.right}`);
    if (g.toolbar && intersects(g.toolbar, g.drawer)) issues.push("工具条被抽屉盖住");
    if (g.footer && (g.footer.bottom > g.vh + 0.5 || g.footer.right > g.vw + 0.5)) issues.push("抽屉底栏出了视口");
  }
  if (g.toolbar && g.bar && intersects(g.toolbar, g.bar)) issues.push("工具条压在版本 B 横幅上");
  if (g.toolbar && g.top && intersects(g.toolbar, g.top)) issues.push("工具条压在顶栏上");
  if (!g.toolbar) issues.push("没量到工具条");
  check(`${label}：测试设置抽屉在顶栏下、画布右边，不盖画布与浮动工具条，底栏在视口里`, !issues.length, issues.join("；") + " " + JSON.stringify(g));
}

/** 真实模型：建议卡「做成 A/B 测试」；在版本 B 里让 AI 改只改版本 B */
async function modelUi() {
  const { c, page } = await openCtx(1440, 900);
  await page.goto(`${BASE}/#/landing-pages`);
  await sleep(800);
  // 先删掉已有的测试（同一页同时只能有一个）
  const cur = (await api(page, `/landing-pages/${pages.main}/ab-tests`)).body.tests;
  for (const x of cur) await api(page, `/assets/${x.id}`, "DELETE");
  await openEditor(page, pages.main, "/edit/data");
  await page.waitForSelector('[data-ai-chip="block-suggest"]', { timeout: 60_000 }).catch(async () => {
    await page.click("[data-lp-ai-toggle]").catch(() => {});
    await page.waitForSelector('[data-ai-chip="block-suggest"]', { timeout: 30_000 });
  });
  await page.click('[data-ai-chip="block-suggest"]');
  await page.waitForSelector("[data-lp-suggestions] [data-lp-suggestion]", { timeout: 360_000 });
  await page.waitForSelector('[data-editor-banner="ai"]', { state: "detached", timeout: 400_000 }).catch(() => {});
  await sleep(1500);
  const btns = await page.$$eval("[data-lp-suggestion]", (els) => els.map((e) => [...e.querySelectorAll("button")].map((b) => b.textContent)));
  check("模型：建议卡每条有「看改动」「采用」「做成 A/B 测试」", btns.length >= 1 && btns.every((b) => b.some((x) => /做成 A\/B 测试/.test(x))), JSON.stringify(btns));
  await page.$eval("[data-lp-suggestions]", (e) => e.scrollIntoView({ block: "start" }));
  await shot(page, "1440-30-suggest-card");
  const draftBefore = (await api(page, `/landing-pages/${pages.main}`)).body.draft;
  await page.click('[data-lp-suggestion="s1"] [data-lp-suggestion-abtest]');
  if (await page.waitForSelector("[data-abtest-ask-draft]", { timeout: 3000 }).catch(() => null)) await page.click("[data-abtest-ask-live]");
  await page.waitForSelector('[data-abtest-switch="b"]', { timeout: 30_000 });
  await sleep(1500);
  const t = (await api(page, `/landing-pages/${pages.main}/ab-tests`)).body.tests[0];
  const view = (await api(page, `/ab-tests/${t.id}`)).body;
  const ch = (await api(page, `/ab-tests/${t.id}/changes`)).body.blocks;
  check("「做成 A/B 测试」：建好切到版本 B，版本 B 预填建议的改动（改了 ≥1 处），名称与假设取自建议，原版不动", ch.length >= 1 && /^lpbs:/.test(view.origin ?? "") && view.settings.hypothesis.length > 0 && (await api(page, `/landing-pages/${pages.main}`)).body.draft === draftBefore, JSON.stringify({ ch, origin: view.origin, name: view.name }));
  await shot(page, "1440-31-b-from-suggestion");
  const inb = await page.$eval('[data-lp-suggestion="s1"] [data-lp-suggestion-inb]', (e) => e.textContent).catch(() => null);
  check("在版本 B 里，建议卡那一条只写状态「现在的版本 B 就是按这条建议做的」（不再给看改动 / 采用）", /就是按这条建议做的/.test(inb ?? "") && !(await page.$('[data-lp-suggestion="s1"] [data-lp-suggestion-adopt]')), inb);
  // 在版本 B 里让 AI 改：输入框里有不可删的「版本 B」标签；发出去的话不加字，消息上标「在版本 B 里」
  const chip = await page.evaluate(() => ({ text: document.querySelector('[data-ai-panel] [data-composer-chip="context"]')?.textContent ?? null, x: !!document.querySelector('[data-ai-panel] [data-composer-chip="context"] button') }));
  check("版本 B 里 AI 输入框有「版本 B」上下文标签（不可删）", /版本 B/.test(chip.text ?? "") && !chip.x, JSON.stringify(chip));
  const vBefore = (await api(page, `/ab-tests/${t.id}/variant`)).body;
  await page.fill("[data-ai-panel] [data-composer-root] textarea", "把收尾 CTA 的标题改成「今天就领取试用装」");
  await page.keyboard.press("Enter");
  // 这一轮开始（编辑器顶上「AI 正在改」）到结束
  await page.waitForSelector('[data-editor-banner="ai"]', { timeout: 30_000 }).catch(() => {});
  await page.waitForSelector('[data-editor-banner="ai"]', { state: "detached", timeout: 400_000 }).catch(() => {});
  await sleep(2500);
  const vAfter = (await api(page, `/ab-tests/${t.id}/variant`)).body;
  const draftNow = (await api(page, `/landing-pages/${pages.main}`)).body.draft;
  const tag = await page.evaluate(() => ({ tags: document.querySelectorAll('[data-ai-panel] [data-user-editor="b"]').length, prefix: /在版本 B 里改：/.test(document.querySelector("[data-ai-panel]")?.textContent ?? "") }));
  check("在版本 B 里让 AI 改：改到版本 B（收尾 CTA 标题），原版草稿不动；消息不加前缀、上方标「在版本 B 里」", /今天就领取试用装/.test(vAfter.source) && vAfter.rev > vBefore.rev && draftNow === draftBefore && !/今天就领取试用装/.test(draftNow) && tag.tags >= 1 && !tag.prefix, JSON.stringify({ rev: [vBefore.rev, vAfter.rev], tag }));
  check("画布上同步看到 AI 在版本 B 里的改动", /今天就领取试用装/.test((await frameText(page, '[data-pt-id="close-t"]')) ?? ""), "");
  await shot(page, "1440-32-b-ai-edit");
  await c.close();
}
