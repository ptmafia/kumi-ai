// 站内触达的创意：弹窗画布走查（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 27；设计 §9.6；静态稿 p5-03）。
// 假 Ptengine 后端 + 假 Cloudflare + 临时 pg 库与对象存储；生产构建起在独立端口（默认 3188），只按自己的 PID 停。不调任何真实 Ptengine 接口。
// 走：原主线（落地页编辑器非 onsite 模式顶栏与按钮不变）→ 资产 id 打开站内触达进弹窗画布 → 底图（Kumi 页成品）+ 弹窗真实尺寸 → 依据行 → 两宽（1440 / 1280）弹窗与悬浮条不被工具条 / 顶栏遮挡 →
//     键盘选中弹窗内组件（图层）、画布里 Esc 退出选择 → 删关闭按钮当场撤回 → 弹窗设置（右下角、遮罩、⌘Z 撤回）→ 手机全屏遮罩被检查拦下、一键换回 → 插入优惠码 → 预览 →
//     客户站悬浮条（示意底图、上传截图入口）→ 英文界面。截图到 ~/Downloads/kumi-mockups/ptengine-native/impl-t27/。
// 用法：生产构建到 .superpowers/t27-dist（vite build --outDir .superpowers/t27-dist/client；esbuild server/index.ts → .superpowers/t27-dist/server.js），再 node --import tsx scripts/native-t27-walkthrough.mjs。
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import pg from "pg";
import { chromium } from "playwright-core";
import { walkthroughEnv } from "./walkthrough-env.mjs";

const DIST = process.env.T27_DIST || ".superpowers/t27-dist";
if (!existsSync(join(DIST, "server.js"))) throw new Error("先生产构建到 " + DIST);
const MODEL = process.env.T27_MODEL === "1";
const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const OUT = process.env.T27_OUT || join(homedir(), "Downloads/kumi-mockups/ptengine-native/impl-t27");
mkdirSync(OUT, { recursive: true });
const PG_ADMIN = process.env.T27_PG || "postgres://postgres:postgres@127.0.0.1:5433/postgres";
const tmp = mkdtempSync(join(tmpdir(), "kumi-t27-"));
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
const DB = `kumi_t27w_${randomBytes(3).toString("hex")}`;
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
const s3 = await startFakeS3("kumi-t27-walk");
const KEY = testEncryptionKey();
const dnsFile = join(tmp, "dns.json");
writeFileSync(dnsFile, "{}");
const CF = { token: "t27-token", accountId: "acc-t27", namespace: "ns-t27", zoneId: "zone-t27", kvNamespace: "kv-t27" };
const TARGET = "domains.kumi-t27.dev";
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
  CF_PUBLISH_URL_TEMPLATE: "https://{name}.apps.kumi-t27.dev/",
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
await setupTestDb("t27-walk");
await import("../server/assets/hooks");
const { startApp } = await import("../tests/helpers/scripted-model.ts");
const app = await startApp();
if (MODEL || process.env.T27_COMPARE === "1") {
  const { KUMI_TEST_MODEL_BASE_URL: MODEL_URL, KUMI_TEST_MODEL_API_KEY: MODEL_KEY, KUMI_TEST_MODEL_PROTOCOL: MODEL_PROTOCOL } = process.env;
  if (!MODEL_URL || !MODEL_KEY) throw new Error("没有真实模型的环境变量（先 source ~/.kumi-test-model.env）");
  const r = await app.request("/resources", "POST", { kind: "provider", name: "真实模型", data: { protocol: MODEL_PROTOCOL || "anthropic", baseUrl: MODEL_URL, model: process.env.T27_MODEL_ID || "claude-sonnet-5-5", contextWindow: 200000, maxRetries: 1 }, secret: MODEL_KEY });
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
  const sid = `t27${randomBytes(3).toString("hex")}`;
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
const uk = await profile("英国站");
const host = "lp.cica-t27.com";
const d1 = await activeDomain(host, uk.id);
const PAGE_SRC =
  `<!DOCTYPE html><html lang="zh"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="lpx-format" content="4"><title>CICA</title>` +
  `<style type="text/tailwindcss" data-pt-id="theme">@theme { }</style></head><body data-pt-id="root">` +
  `<section data-pt-id="hero" data-pt-name="首屏" id="hero" class="py-24 px-6 bg-[#f6e9c8]"><div data-pt-type="container" data-pt-id="hero-c" class="mx-auto max-w-[960px] flex flex-col gap-3"><h2 data-pt-type="text" data-pt-id="hero-t" class="text-[40px] font-bold text-[#041d47]">换季泛红？先试 7 天</h2><p data-pt-type="text" data-pt-id="hero-p" class="text-[18px] text-[#555555]">香料为零的 CICA 92% 修护精华。</p></div></section>` +
  `<section data-pt-id="faq" data-pt-name="常见问题" id="faq" class="py-20 px-6"><div data-pt-type="container" data-pt-id="faq-c" class="mx-auto max-w-[960px] flex flex-col gap-3"><h2 data-pt-type="text" data-pt-id="faq-t" class="text-[28px] font-bold text-[#041d47]">常见问题</h2><p data-pt-type="text" data-pt-id="faq-p" class="text-[16px] text-[#555555]">敏感肌能用吗？可以，我们与皮肤科医生共同开发。</p></div></section>` +
  `<section data-pt-id="close" data-pt-name="收尾" class="py-16 px-6 bg-[#eef1ff]"><div data-pt-type="container" data-pt-id="close-c" class="mx-auto max-w-[960px]"><h2 data-pt-type="text" data-pt-id="close-t" class="text-[28px] font-bold text-[#041d47]">就 7 天，给现在的皮肤。</h2></div></section></body></html>`;
const pageR = await ok("/landing-pages", "POST", { name: "CICA 修护精华 · 试用装" });
await ok(`/landing-pages/${pageR.id}/draft`, "PUT", { baseRev: pageR.draftRev, source: PAGE_SRC });
await ok(`/landing-pages/${pageR.id}/publish`, "POST", { domainId: d1, path: "/" });
await drain();
const popup = await ok("/onsite-messages", "POST", { start: "sentence", brief: "试用装只剩 300 份，提醒回访的人离开前来领", target: { pageId: pageR.id }, form: "popup", name: "试用装只剩 300 份" });
const bar = await ok("/onsite-messages", "POST", { start: "sentence", brief: "给第一次来的 Meta 广告访客一个免运费的顶部条", target: { url: "https://shop.cica-t27.example/" }, profileId: uk.id, form: "sticky_bar", name: "首次领取免运费" });
{
  // 弹窗：AI 生成草稿时的样子（依据 + 文案），写成一笔修订（与 /generate 同一个写口）
  const C = await import("../server/onsite/creative.ts");
  const { core } = await import("../server/landing-pages/core.ts");
  const blank = await C.blankCreative(ctx, "popup", "zh");
  const d = core.parse(blank.source);
  const set = (id, t) => (d.querySelector(`[data-pt-id="${id}"]`).textContent = t);
  set("pt-headline", "试用装只剩 300 份");
  set("pt-body", "换季泛红的时候，先用 7 天再决定。留个邮箱，我们把试用装寄给你，运费我们出。");
  set("pt-cta", "领取试用装");
  const basis = { line: "人群「换季敏感 · 回访未领取」1,240 人 / 周 · 画像 JTBD「换季时想要不刺激、马上能用的修护」· 库存：试用装剩 300 份", evidence: [{ kind: "object", id: "seg_x", label: "换季敏感 · 回访未领取" }, { kind: "object", id: "ctx_stock", label: "试用装库存 300 份" }], rules: { start: { kind: "exit_intent", mobileSeconds: 20 }, frequency: "per_visit", device: "all", placement: "center" }, at: Date.now() };
  await C.writeCreative(ctx, popup.id, 0, { ...blank, source: core.serialize(d), basis }, { label: "AI 生成草稿", source: "ai" });
  const bb = await C.blankCreative(ctx, "sticky_bar", "zh");
  const db = core.parse(bb.source);
  db.querySelector('[data-pt-id="pt-headline"]').textContent = "首次领取试用装免运费";
  db.querySelector('[data-pt-id="pt-cta"]').textContent = "去领取";
  await C.writeCreative(ctx, bar.id, 0, { ...bb, source: core.serialize(db) }, { label: "AI 生成草稿", source: "ai" });
}

// 小对照（T27_COMPARE=1，真实模型）：在站内触达的搭建会话里说「标题温和一点、16 字以内」；
// 基线 = 按落地页搭建的做法与技能（lp-generation；_setOnsiteModeForTests(false)），修后 = 站内触达的做法与按需技能 onsite-messaging；各 2 次
if (process.env.T27_COMPARE === "1") {
  const TS = await import("../server/engine/target-skills.ts");
  const C = await import("../server/onsite/creative.ts");
  const { estimateTokens } = await import("../server/ontology/summary.ts");
  const { hasCloseButton } = await import("../shared/onsite/creative.ts");
  const { JSDOM } = await import("jsdom");
  const rows = [];
  for (const [tag, on] of [["基线", false], ["修后", true]])
    for (let i = 1; i <= 2; i++) {
      TS._setOnsiteModeForTests(on);
      const before = await C.loadCreative(ctx, popup.id, "view");
      const ses = await app.request("/sessions", "POST", { name: "对照", build: { kind: "landing_page", target: { id: popup.id, name: "试用装只剩 300 份" } } });
      const r = await app.request(`/sessions/${ses.body.id}/runs`, "POST", { input: "把弹窗的标题改温和一点，别制造焦虑，16 个字以内" });
      if (r.status !== 201) throw new Error("发不出去 " + r.status + r.text);
      const run = await app.waitRun(r.body.runId, undefined, 400_000);
      const after = await C.loadCreative(ctx, popup.id, "view");
      const doc = new JSDOM(after.doc.source).window.document;
      const title = doc.querySelector('[data-pt-id="pt-headline"]')?.textContent?.trim() ?? "";
      const sess = (await app.request(`/sessions/${ses.body.id}`)).body;
      const tools = (sess.messages ?? []).filter((m) => m.role === "toolResult").map((m) => m.data?.toolName ?? m.data?.name ?? "").filter(Boolean);
      const loaded = (sess.messages ?? []).some((m) => JSON.stringify(m).includes("onsite-messaging"));
      rows.push({ tag, i, status: run.status, changed: after.rev > before.rev, title, titleLen: [...title].length, closeKept: hasCloseButton(doc.body), revs: after.rev - before.rev, tools, skillSeen: loaded });
      console.log(`对照 ${tag} 第 ${i} 次：${run.status}，改了 ${after.rev - before.rev} 笔，标题「${title}」（${[...title].length} 字），关闭按钮 ${hasCloseButton(doc.body)}，工具 ${tools.join(",")}`);
      // 回到同一个起点
      await C.writeCreative(ctx, popup.id, after.rev, before.doc, { label: "对照复位", source: "user" });
    }
  TS._setOnsiteModeForTests(true);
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
await app.close();
// ---------------------------------------------------------------- 生产构建的 Kumi（独立端口、临时数据目录）
const portFree = (p) =>
  new Promise((resolve) => {
    const s = createServer();
    s.once("error", () => resolve(false));
    s.listen(p, "127.0.0.1", () => s.close(() => resolve(true)));
  });
const { freePort } = await import("../tests/helpers/cluster.ts");
const wantPort = Number(process.env.T27_PORT || 3188);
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
    CF_PUBLISH_URL_TEMPLATE: "https://{name}.apps.kumi-t27.dev/",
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
/** 所有页面（含各个帧）的控制台错误与未捕获异常；资源 404 另算（假后端），不在这里 */
const consoleErrors = [];
let lastPage = null;
try {
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  await ui();
  await liveLockUi();
  await outerStillUi();
  {
    const { c, page } = await openCtx(1440, 900);
    await page.goto(`${BASE}/api/readyz`);
    const bd = await page.evaluate(async ({ id, ws }) => (await fetch(`/api/onsite-messages/${id}/backdrop`, { headers: { "x-workspace-id": ws } })).json(), { id: popup.id, ws }).catch((e) => ({ error: String(e) }));
    await c.close();
    check("控制台零错误（编辑器、弹窗画布与 Kumi 页底图帧、各面板、1440 / 1280）；底图成品里没有脚本（只当展示，不跑也不报 Blocked script execution）", !consoleErrors.length && bd.kind === "page" && !!bd.html && !/<script/i.test(bd.html), JSON.stringify({ consoleErrors: consoleErrors.slice(0, 5), kind: bd.kind, scripts: (bd.html?.match(/<script/gi) ?? []).length }));
  }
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
  page.on("console", (m) => {
    if (m.type() !== "error" || /Failed to load resource/.test(m.text())) return;
    consoleErrors.push(`${m.text().slice(0, 300)} @ ${m.location()?.url?.slice(0, 80) ?? ""}`);
    console.log("控制台错误：", m.text().slice(0, 300));
  });
  // 只在主文档里设：init script 会注入每个帧（含底图那种不给 allow-same-origin 的沙箱帧），在那里读 localStorage 会抛——那是走查自己的错
  await page.addInitScript((l) => {
    if (window.top === window) localStorage.setItem("kumi-locale", l);
  }, locale.slice(0, 2));
  page.on("pageerror", (e) => {
    consoleErrors.push(`pageerror: ${e.message.slice(0, 200)}`);
    console.log("页面错误：", e.message.slice(0, 200));
  });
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

async function openOnsite(page, id, tab = "") {
  await page.goto(`${BASE}/#/onsite-messages/${id}${tab}`);
  if (tab) return void (await sleep(1500));
  await page.waitForSelector("[data-lp-onsite-canvas] iframe[data-pt-frame]", { timeout: 60_000 });
  await page.waitForFunction(() => !!document.querySelector('[data-lp-onsite-canvas] iframe[data-pt-frame="pc"]')?.contentDocument?.querySelector("[data-pt-popup]"), null, { timeout: 30_000 });
  await sleep(1500);
}
/** 帧里某个元素在屏幕上的位置（帧的位置 × 缩放） */
async function frameRect(page, sel, device = "pc") {
  return page.evaluate(([s, d]) => {
    const f = document.querySelector(`[data-lp-onsite-canvas] iframe[data-pt-frame="${d}"]`);
    const el = f?.contentDocument?.querySelector(s);
    if (!f || !el) return null;
    const fr = f.getBoundingClientRect();
    const scale = fr.width / Number(f.style.width.replace("px", ""));
    const r = el.getBoundingClientRect();
    return { left: fr.left + r.left * scale, top: fr.top + r.top * scale, right: fr.left + r.right * scale, bottom: fr.top + r.bottom * scale };
  }, [sel, device]);
}
function rectOf(page, sel) {
  return page.evaluate((s) => document.querySelector(s)?.getBoundingClientRect().toJSON() ?? null, sel);
}
function selectedLayer(page) {
  return page.evaluate(() => [...document.querySelectorAll("[role=treeitem][aria-selected=true]")].map((e) => e.querySelector("[data-lp-layer]")?.getAttribute("data-lp-layer")).filter(Boolean));
}

/** 弹窗 / 悬浮条在两帧里都完整可见：不被顶栏、缩放控件盖住，在画布区域里 */
async function notCovered(page, label, device = "pc") {
  const want = device === "pc" ? "pc" : "mobile";
  if ((await page.$eval("[data-lp-onsite-canvas]", (e) => e.getAttribute("data-lp-focus-only")).catch(() => want)) !== want) {
    await page.click(`[data-lp-focus="${want}"]`);
    await sleep(900);
  }
  const box = await frameRect(page, "[data-pt-popup]", device);
  const top = await rectOf(page, "[data-lp-topbar]");
  const zoom = await rectOf(page, "[data-pt-zoom-controls]");
  const canvas = await rectOf(page, "[data-lp-canvas]");
  const tb = await rectOf(page, "[data-lp-slot-toolbar] > *");
  const issues = [];
  if (!box) issues.push("找不到弹窗盒子");
  else {
    if (intersects(box, top)) issues.push("顶栏盖住了弹窗");
    if (zoom && intersects(box, zoom)) issues.push("缩放控件盖住了弹窗");
    if (box.top < canvas.top - 0.5 || box.left < canvas.left - 0.5 || box.right > canvas.right + 0.5) issues.push(`弹窗出了画布 ${JSON.stringify(box)} vs ${JSON.stringify(canvas)}`);
  }
  check(`${label}：${device === "pc" ? "PC" : "手机"}帧里的${label.includes("悬浮条") ? "悬浮条" : "弹窗"}完整可见，不被顶栏 / 缩放控件遮挡`, !issues.length, issues.join("；"));
  return { box, tb };
}

/** 两种看法：聚焦弹窗（默认：底图按宽度放得下、整页宽度不裁，帧水平居中、弹窗在画布正中；Task 30 复核 7）/ 看整页（整帧放得下、水平居中、帧顶可见） */
async function viewChecks(page, label) {
  if ((await page.$eval("[data-lp-onsite-canvas]", (e) => e.getAttribute("data-lp-focus-only"))) !== "pc") {
    await page.click('[data-lp-focus="pc"]');
    await sleep(900);
  }
  if ((await page.$eval("[data-onsite-view]", (e) => e.getAttribute("data-onsite-view"))) !== "popup") {
    await page.click('[data-onsite-view-option="popup"]');
    await sleep(900);
  }
  // 窄屏时右栏是盖在画布上的抽屉：看得见的画布是抽屉左边那一块
  const canvas = await page.evaluate(() => {
    const c = document.querySelector("[data-lp-canvas]").getBoundingClientRect().toJSON();
    const d = document.querySelector("[data-lp-ai-drawer]");
    const dr = d && getComputedStyle(d).display !== "none" ? d.getBoundingClientRect() : null;
    if (dr && dr.width > 0 && dr.left < c.right) c.right = dr.left;
    c.width = c.right - c.left;
    return c;
  });
  const box = await frameRect(page, "[data-pt-popup]");
  const pcF = await rectOf(page, '[data-lp-onsite-canvas] iframe[data-pt-frame="pc"]');
  const z = pcF.width / 1440;
  const want = Math.min(1, (canvas.width - 96) / 1440);
  check(`${label} 聚焦弹窗（默认）：底图按宽度放得下（${Math.round(want * 100)}%），弹窗居中、整页宽度不裁`, Math.abs(z - want) < 0.02 && Math.abs((box.left + box.right) / 2 - (canvas.left + canvas.right) / 2) < 6 && Math.abs((box.top + box.bottom) / 2 - (canvas.top + canvas.bottom) / 2) < 30, JSON.stringify({ z, want, box, canvas }));
  await shot(page, `${label}-01-focus-popup`);
  await page.click('[data-onsite-view-option="page"]');
  await sleep(900);
  const f2 = await rectOf(page, '[data-lp-onsite-canvas] iframe[data-pt-frame="pc"]');
  check(`${label} 看整页：整帧在视野里、水平居中、帧顶可见`, f2.top >= canvas.top + 40 && f2.bottom <= canvas.bottom + 1 && f2.left >= canvas.left - 1 && f2.right <= canvas.right + 1 && Math.abs((f2.left + f2.right) / 2 - (canvas.left + canvas.right) / 2) < 6, JSON.stringify({ f2, canvas }));
  await shot(page, `${label}-02-whole-page`);
  await page.click('[data-onsite-view-option="popup"]');
  await sleep(900);
}

async function ui() {
  const { c, page } = await openCtx(1440, 900);
  // ── 原主线：落地页编辑器非 onsite 模式不变
  await page.goto(`${BASE}/#/landing-pages/${pageR.id}`);
  await page.waitForSelector("[data-lp-canvas-mount] iframe", { timeout: 60_000 });
  await sleep(1200);
  const lp = await page.evaluate(() => ({
    onsite: !!document.querySelector("[data-lp-onsite-topbar], [data-lp-onsite-canvas], [data-onsite-backdrop]"),
    publish: !!document.querySelector("[data-lp-publish]"), check: !!document.querySelector("[data-lp-check]"), versions: !!document.querySelector("[data-lp-versions]"), data: !!document.querySelector("[data-lp-data-toggle]"),
    tabs: [...document.querySelectorAll("[data-lp-left-tab]")].map((e) => e.getAttribute("data-lp-left-tab")).join(","),
    insert: !!document.querySelector("[data-lp-insert-menu]") && !document.querySelector("[data-lp-insert-group='onsite']"),
    frames: [...document.querySelectorAll("[data-lp-canvas-mount] iframe[data-pt-frame]")].map((f) => `${f.getAttribute("data-pt-frame")}:${f.style.width}:${f.style.background || getComputedStyle(f).backgroundColor}`).join(" "),
  }));
  check("原主线：落地页编辑器没有弹窗画布的任何东西；发布… / 页面检查 / 版本 / 区块数据、四个左栏页签、原来的插入组、PC 1920 / 手机 375 白底帧都在", !lp.onsite && lp.publish && lp.check && lp.versions && lp.data && lp.tabs === "layers,components,fonts,code" && lp.insert && /pc:1920px/.test(lp.frames) && /mobile:375px/.test(lp.frames) && !/transparent|rgba\(0, 0, 0, 0\)/.test(lp.frames), JSON.stringify(lp));
  await topbarFits(page, "1440 落地页（原主线）");
  await shot(page, "1440-00-landing-page-unchanged");

  // ── 弹窗画布（Kumi 页底图）
  await openOnsite(page, popup.id);
  const st = await page.evaluate(() => ({
    backdrop: document.querySelector("[data-onsite-backdrop]")?.getAttribute("data-onsite-backdrop"),
    frames: [...document.querySelectorAll("[data-lp-onsite-canvas] iframe[data-pt-frame]")].map((f) => `${f.getAttribute("data-pt-frame")}:${f.style.width}:${getComputedStyle(f).backgroundColor}`).join(" "),
    tabs: [...document.querySelectorAll("[data-lp-left-tab]")].map((e) => e.getAttribute("data-lp-left-tab")).join(","),
    publish: !!document.querySelector("[data-lp-publish]"),
    basis: document.querySelector("[data-onsite-basis]")?.textContent ?? "",
    form: document.querySelector("[data-onsite-form-label]")?.textContent,
    title: document.title,
  }));
  check("资产 id 打开站内触达进弹窗画布：底图是 Kumi 页成品、帧 PC 1440 / 手机 375 透明、左栏只有图层、插入组是弹窗组件集、没有「发布…」", st.backdrop === "page" && /pc:1440px:rgba\(0, 0, 0, 0\)/.test(st.frames) && /mobile:375px:rgba\(0, 0, 0, 0\)/.test(st.frames) && st.tabs === "layers" && !st.publish && st.form === "弹窗", JSON.stringify(st));
  await page.click("[data-lp-insert-menu]");
  await sleep(300);
  const items = await page.evaluate(() => [...document.querySelectorAll("[role=menu] [data-lp-insert]")].map((e) => e.getAttribute("data-lp-insert")).join(","));
  check("插入菜单只有弹窗组件集（标题、小标题、正文、按钮、图片、优惠码、Kumi 表单、容器）", items === "h2,h3,p,button,image,coupon,form,container", items);
  await shot(page, "1440-01b-insert-menu");
  await page.keyboard.press("Escape");
  check("AI 面板顶上固定一行依据（人群、画像 JTBD、库存）与引用的对象", /1,240/.test(st.basis) && /换季敏感 · 回访未领取/.test(st.basis) && /试用装库存 300 份/.test(st.basis), st.basis);
  const bd = await page.evaluate(() => {
    const f = document.querySelector('[data-onsite-backdrop-frame="pc"] iframe');
    return { has: !!f, w: document.querySelector('[data-onsite-backdrop-frame="pc"]')?.getBoundingClientRect().width };
  });
  const fr = await rectOf(page, '[data-lp-onsite-canvas] iframe[data-pt-frame="pc"]');
  check("底图与 PC 帧对齐（同位置同宽）", bd.has && Math.abs(bd.w - fr.width) < 2, JSON.stringify({ bd, fr }));
  await notCovered(page, "1440 弹窗", "pc");
  await notCovered(page, "1440 弹窗", "mobile");
  const pcBox = await frameRect(page, "[data-pt-popup]", "pc");
  const pcFrame = await rectOf(page, '[data-lp-onsite-canvas] iframe[data-pt-frame="pc"]');
  const scale = pcFrame.width / 1440;
  check("弹窗按真实尺寸：PC 宽 440px（× 画布缩放）、在帧里居中", Math.abs((pcBox.right - pcBox.left) / scale - 440) < 2 && Math.abs((pcBox.left + pcBox.right) / 2 - (pcFrame.left + pcFrame.right) / 2) < 3, JSON.stringify({ pcBox, pcFrame, scale }));
  await viewChecks(page, "1440");
  await page.click('[data-lp-focus="mobile"]');
  await sleep(900);
  await shot(page, "1440-01c-mobile");
  const mBox = await frameRect(page, "[data-pt-popup]", "mobile");
  const mFrame = await rectOf(page, '[data-lp-onsite-canvas] iframe[data-pt-frame="mobile"]');
  check("手机端默认底部小弹窗（贴近帧底、没有遮罩）", mFrame.bottom - mBox.bottom < 40 * (mFrame.width / 375) + 2, JSON.stringify({ mBox, mFrame }));
  await page.click('[data-lp-focus="pc"]');
  await sleep(900);
  await topbarFits(page, "1440 弹窗画布");
  await shot(page, "1440-01-popup-canvas");

  // ── 键盘：图层里选中弹窗内组件（Tab 到图层、Enter），画布里 Esc 退出选择
  await page.focus('[data-lp-layer="pt-headline"] [data-lp-layer-label]').catch(() => {});
  const focused = await page.evaluate(() => document.activeElement?.closest("[data-lp-layer]")?.getAttribute("data-lp-layer"));
  await page.keyboard.press("Enter");
  await sleep(400);
  const sel1 = await selectedLayer(page);
  check("键盘：图层里聚焦「标题」按回车选中它", focused === "pt-headline" && sel1.includes("pt-headline"), JSON.stringify({ focused, sel1 }));
  await shot(page, "1440-02-selected-headline");
  // 浮动工具条不盖住弹窗里选中的元素
  const hb = await frameRect(page, '[data-pt-id="pt-headline"]');
  const tbar = await rectOf(page, "[data-lp-slot-toolbar] [role=toolbar], [data-lp-slot-toolbar] > div");
  check("浮动工具条不盖住选中的标题", !tbar || !intersects(hb, tbar), JSON.stringify({ hb, tbar }));
  // 图层里按 Esc：退出选择
  await page.keyboard.press("Escape");
  await sleep(300);
  const sel2 = await selectedLayer(page);
  check("画布外（图层 / 工具条）按 Esc 退出选择", sel2.length === 0, JSON.stringify(sel2));
  // 画布里：点标题选中，Esc 一层层退出，按到底没有选中
  const hb2 = await frameRect(page, '[data-pt-id="pt-headline"]');
  await page.mouse.click((hb2.left + hb2.right) / 2, (hb2.top + hb2.bottom) / 2);
  await sleep(400);
  const selC = await selectedLayer(page);
  for (let i = 0; i < 5; i++) {
    await page.keyboard.press("Escape");
    await sleep(250);
  }
  const sel3 = await selectedLayer(page);
  check("画布里点选标题后按 Esc 一层层退出，到底没有选中", selC.includes("pt-headline") && sel3.length === 0, JSON.stringify({ selC, sel3 }));

  // ── 删关闭按钮：当场撤回并说明
  const cb = await frameRect(page, '[data-pt-id="pt-close"]');
  await page.mouse.click((cb.left + cb.right) / 2, (cb.top + cb.bottom) / 2);
  await sleep(400);
  const selClose = await selectedLayer(page);
  await page.keyboard.press("Delete");
  await sleep(300);
  await page.keyboard.press("Backspace");
  await sleep(800);
  console.log("  选中的是", JSON.stringify(selClose));
  const closeStill = await page.evaluate(() => !!document.querySelector('[data-lp-onsite-canvas] iframe[data-pt-frame="pc"]').contentDocument.querySelector('[data-pt-id="pt-close"]'));
  const toast1 = await page.evaluate(() => [...document.querySelectorAll("[data-sonner-toast]")].map((t) => t.textContent).join(" | "));
  check("删关闭按钮：当场撤回，toast「关闭按钮必须保留」", closeStill && /关闭按钮必须保留/.test(toast1), JSON.stringify({ closeStill, toast1 }));
  const note = await page.evaluate(() => document.querySelector("[data-onsite-close-note]")?.textContent ?? "");
  await shot(page, "1440-03-close-required");
  await page.keyboard.press("Escape");

  // ── 弹窗设置：右下角、遮罩；⌘Z 撤回
  await page.click("[data-onsite-settings-toggle]");
  await page.waitForSelector("[data-onsite-settings]");
  await shot(page, "1440-04-settings");
  // 先改一笔创意（关遮罩，进撤销栈），再改位置（投放规则，不进撤销栈、不重开编辑器）：撤销栈还在
  await page.click("[data-onsite-mask]");
  await sleep(500);
  const maskOf = () => page.evaluate(() => document.querySelector('[data-lp-onsite-canvas] iframe[data-pt-frame="pc"]').contentDocument.querySelector("[data-pt-popup-mask]").style.background);
  check("关掉遮罩：帧里遮罩透明", /transparent/.test(await maskOf()), await maskOf());
  await page.evaluate(() => document.querySelector('[data-lp-onsite-canvas] iframe[data-pt-frame="pc"]').setAttribute("data-walk-marker", "1"));
  await page.click('[data-onsite-settings] [role=radio]:has-text("右下角")');
  await page.waitForFunction(() => [...document.querySelectorAll("[data-sonner-toast]")].some((t) => /位置改好了/.test(t.textContent)), null, { timeout: 20_000 });
  await sleep(800);
  const toastP = await page.evaluate(() => [...document.querySelectorAll("[data-sonner-toast]")].map((t) => t.textContent).join(" | "));
  const br = await frameRect(page, "[data-pt-popup]");
  const pcF = await rectOf(page, '[data-lp-onsite-canvas] iframe[data-pt-frame="pc"]');
  const sc = pcF.width / 1440;
  const rules = await pgQuery(`SELECT rules FROM onsite_messages WHERE id = $1`, [popup.id]);
  const sameFrame = await page.evaluate(() => document.querySelector('[data-lp-onsite-canvas] iframe[data-pt-frame="pc"]').getAttribute("data-walk-marker") === "1");
  check("改成右下角：写进投放规则（rules.placement），就地重画（编辑器没重开），弹窗贴到帧右下；toast 写明「位置随投放规则保存，不在 ⌘Z 里」并给撤回", JSON.parse(rules[0].rules).placement === "bottom_right" && sameFrame && pcF.right - br.right < 20 * sc + 2 && pcF.bottom - br.bottom < 20 * sc + 2 && /不在 ⌘Z 里/.test(toastP) && /撤回/.test(toastP), JSON.stringify({ br, pcF, rules, sameFrame, toastP }));
  const toastBox = await rectOf(page, "[data-sonner-toast]");
  const panelBox = await rectOf(page, "[data-onsite-settings]");
  check("提示放在画布下方正中，不压右栏的弹窗设置", toastBox && panelBox && !intersects(toastBox, panelBox), JSON.stringify({ toastBox, panelBox }));
  await notCovered(page, "1440 弹窗右下角（改位置后相机跟过去）", "pc");
  await shot(page, "1440-05-bottom-right");
  await page.click("[data-lp-undo]");
  await sleep(600);
  const br2 = await frameRect(page, "[data-pt-popup]");
  check("⌘Z 撤销栈还在：撤回的是遮罩那一笔，位置仍在右下角", /rgba/.test(await maskOf()) && Math.abs(br2.right - br.right) < 2, JSON.stringify({ br, br2 }));
  // toast 的「撤回」= 把规则改回居中
  await page.click('[data-sonner-toast] button:has-text("撤回")');
  await sleep(1500);
  const rules2 = await pgQuery(`SELECT rules FROM onsite_messages WHERE id = $1`, [popup.id]);
  const back = await frameRect(page, "[data-pt-popup]");
  const pcF2 = await rectOf(page, '[data-lp-onsite-canvas] iframe[data-pt-frame="pc"]');
  check("toast「撤回」：规则改回居中、弹窗回到居中", JSON.parse(rules2[0].rules).placement === "center" && Math.abs((back.left + back.right) / 2 - (pcF2.left + pcF2.right) / 2) < 3, JSON.stringify({ back, pcF2, rules2 }));
  await waitSaved(page);
  if (!(await page.$("[data-onsite-settings]"))) await page.click("[data-onsite-settings-toggle]");

  // ── 手机全屏遮罩被检查拦下，一键换回
  await page.click('[data-onsite-settings] [data-onsite-mobile-mask]');
  await waitSaved(page);
  await sleep(1500);
  await page.click("[data-onsite-check-toggle]");
  await page.waitForSelector("[data-onsite-check]");
  await page.waitForSelector('[data-onsite-check-item="ONSITE_MOBILE_MASK"]', { timeout: 15_000 });
  const ck = await page.evaluate(() => ({ items: [...document.querySelectorAll("[data-onsite-check-item]")].map((e) => `${e.getAttribute("data-severity")}:${e.getAttribute("data-onsite-check-item")}`), size: document.querySelector("[data-onsite-size]")?.textContent, top: document.querySelector("[data-onsite-check-toggle]")?.getAttribute("aria-label") }));
  check("检查：手机全屏遮罩阻止发布，顶栏写「1 项阻止发布」，弹窗大小 / 上限", ck.items.includes("block:ONSITE_MOBILE_MASK") && /1 项阻止发布/.test(ck.top) && /上限 128KB/.test(ck.size), JSON.stringify(ck));
  await shot(page, "1440-06-check-mobile-mask");
  await page.click('[data-onsite-fix="mobile-mask"]');
  await waitSaved(page);
  await sleep(1800);
  const ck2 = await page.evaluate(() => [...document.querySelectorAll("[data-onsite-check-item]")].map((e) => e.getAttribute("data-onsite-check-item")));
  check("「换成底部小弹窗」一键修好，阻止项消失", !ck2.includes("ONSITE_MOBILE_MASK"), JSON.stringify(ck2));

  // ── 插入优惠码（「更多」菜单）
  await page.click('[data-lp-layer="pt-body"] [data-lp-layer-label]');
  await page.click("[data-lp-insert-menu]");
  await page.waitForSelector('[data-lp-insert="coupon"]');
  await shot(page, "1440-07-insert-more");
  await page.click('[data-lp-insert="coupon"]');
  await sleep(700);
  const coupon = await page.evaluate(() => !!document.querySelector('[data-lp-onsite-canvas] iframe[data-pt-frame="pc"]').contentDocument.querySelector("[data-onsite-coupon]"));
  check("插入优惠码：弹窗里出现优惠码块", coupon);
  await waitSaved(page);
  await shot(page, "1440-08-coupon");

  // ── 1280 宽
  await page.setViewportSize({ width: 1280, height: 860 });
  await sleep(1200);
  await viewChecks(page, "1280");
  await notCovered(page, "1280 弹窗", "pc");
  await notCovered(page, "1280 弹窗", "mobile");
  await topbarFits(page, "1280 弹窗画布");
  await shot(page, "1280-01-popup-canvas");
  await page.setViewportSize({ width: 1440, height: 900 });

  // ── 预览：发布时的成品叠在目标页面上
  await openOnsite(page, popup.id, "/preview");
  await page.waitForSelector("[data-onsite-preview] iframe", { timeout: 30_000 });
  await sleep(2500);
  await shot(page, "1440-09-preview");
  check("预览：成品叠在页面上（PC / 手机切换）", !!(await page.$("[data-onsite-preview] iframe")));

  // ── 客户站悬浮条：示意底图 + 上传截图入口，两宽不被遮挡
  await openOnsite(page, bar.id);
  const sb = await page.evaluate(() => ({ backdrop: document.querySelector("[data-onsite-backdrop]")?.getAttribute("data-onsite-backdrop"), shot: document.querySelector("[data-onsite-shot]")?.textContent, form: document.querySelector("[data-onsite-form-label]")?.textContent }));
  check("客户站悬浮条：示意底图、给「上传网站截图」、形式写「悬浮条」", sb.backdrop === "site" && /上传网站截图/.test(sb.shot ?? "") && sb.form === "悬浮条", JSON.stringify(sb));
  const barBox = await frameRect(page, "[data-pt-popup]");
  const barFrame = await rectOf(page, '[data-lp-onsite-canvas] iframe[data-pt-frame="pc"]');
  check("悬浮条贴帧顶、满宽", Math.abs(barBox.top - barFrame.top) < 2 && Math.abs(barBox.right - barBox.left - barFrame.width) < 2, JSON.stringify({ barBox, barFrame }));
  await notCovered(page, "1440 悬浮条", "pc");
  await shot(page, "1440-10-sticky-bar");
  await page.setViewportSize({ width: 1280, height: 860 });
  await sleep(1200);
  await notCovered(page, "1280 悬浮条", "pc");
  await shot(page, "1280-02-sticky-bar");
  await c.close();

  // ── 英文界面
  const en = await openCtx(1440, 900, "en-US");
  await openOnsite(en.page, popup.id);
  const enText = await en.page.evaluate(() => document.querySelector("[data-lp-onsite-topbar]")?.textContent ?? "");
  check("英文界面：顶栏没有残留中文", !/[一-鿿]/.test(enText.replace(/试用装只剩 300 份/, "")), enText);
  await shot(en.page, "en-01-popup-canvas");
  await en.c.close();
}

/** 投放中：弹窗设置里的「出现位置」置灰点不动、提示行写明去「更新投放」；界面调的同一个接口（PUT targeting）409 onsite_live_edit；规则不动 */
async function liveLockUi() {
  const before = JSON.parse((await pgQuery(`SELECT rules FROM onsite_messages WHERE id = $1`, [popup.id]))[0].rules).placement;
  await pgQuery(`UPDATE onsite_messages SET status = 'live' WHERE id = $1`, [popup.id]);
  const { c, page } = await openCtx(1440, 900);
  try {
    await openOnsite(page, popup.id);
    await page.click("[data-onsite-settings-toggle]");
    await page.waitForSelector("[data-onsite-settings]");
    const st = await page.evaluate(() => {
      const fs = document.querySelector("[data-onsite-settings] [data-onsite-placement-locked]");
      return { locked: !!fs, disabled: !!fs?.disabled, radiosDisabled: [...(fs?.querySelectorAll("[role=radio]") ?? [])].every((b) => b.matches(":disabled")), hint: document.querySelector("[data-onsite-settings]").textContent.includes("投放中的位置在「更新投放」里改") };
    });
    const other = before === "center" ? "右下角" : "居中";
    await page.click(`[data-onsite-settings] [role=radio]:has-text("${other}")`, { force: true }).catch(() => {});
    await sleep(1200);
    const toast = await page.evaluate(() => [...document.querySelectorAll("[data-sonner-toast]")].map((t) => t.textContent).join(" | "));
    const put = await page.evaluate(async ({ id, ws }) => {
      const h = { "content-type": "application/json", "x-workspace-id": ws };
      const v = await (await fetch(`/api/onsite-messages/${id}`, { headers: h })).json();
      const r = await fetch(`/api/onsite-messages/${id}/targeting`, { method: "PUT", headers: h, body: JSON.stringify({ baseUpdatedAt: v.updatedAt, rules: { ...v.rules, placement: v.rules.placement === "center" ? "bottom_right" : "center" } }) });
      return { status: r.status, code: (await r.json().catch(() => ({}))).code };
    }, { id: popup.id, ws });
    const after = JSON.parse((await pgQuery(`SELECT rules FROM onsite_messages WHERE id = $1`, [popup.id]))[0].rules).placement;
    check("投放中：「出现位置」置灰点不动、提示行写明在「更新投放」里改；点了没有「位置改好了」；界面调的接口 409 onsite_live_edit；规则没动", st.locked && st.disabled && st.radiosDisabled && st.hint && !/位置改好了/.test(toast) && put.status === 409 && put.code === "onsite_live_edit" && after === before, JSON.stringify({ st, toast, put, before, after }));
    await shot(page, "1440-22-live-placement-locked");
  } finally {
    await pgQuery(`UPDATE onsite_messages SET status = 'draft' WHERE id = $1`, [popup.id]);
    await c.close();
  }
}

/** 编辑器外层永不滚动：深处元素程序化 scrollIntoView（居中）与 focus 后，文档与编辑器根 scrollTop 都是 0、根以外没有被带着滚的祖先、顶栏在视口里（取最后一个匹配） */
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
    for (let a = root; a; a = a.parentElement) if (a.scrollTop || a.scrollLeft) moved.push(`${a.tagName.toLowerCase()}${a.id ? "#" + a.id : ""}:${a.scrollTop}/${a.scrollLeft}`);
    return { doc: document.scrollingElement.scrollTop, root: root?.scrollTop ?? null, moved, barTop: document.querySelector("[data-lp-topbar]").getBoundingClientRect().top };
  }, sel);
  check(`${label}：深处元素 scrollIntoView / focus 后编辑器外层不滚（文档与编辑器根 scrollTop 0，顶栏在视口里）`, !g.missing && g.doc === 0 && g.root === 0 && !g.moved.length && g.barTop >= 0, JSON.stringify(g));
}
async function outerStillUi() {
  for (const [w, h] of [[1440, 900], [1280, 800]]) {
    const { c, page } = await openCtx(w, h);
    try {
      await openOnsite(page, popup.id);
      await outerStill(page, "[data-lp-layer]", `${w} 弹窗画布（图层最后一项）`);
      await page.click("[data-onsite-settings-toggle]");
      await page.waitForSelector("[data-onsite-settings]");
      await outerStill(page, "[data-onsite-settings] button, [data-onsite-settings] input", `${w} 弹窗设置`);
      await page.click("[data-onsite-check-toggle]");
      await page.waitForSelector("[data-onsite-check]");
      await sleep(800);
      await outerStill(page, "[data-onsite-check] li, [data-onsite-check] button", `${w} 发布前检查`);
    } finally {
      await c.close();
    }
  }
}

/**
 * 真实模型（T27_MODEL=1，先 source ~/.kumi-test-model.env）：用户先手改一笔（圆角），再让 AI「遮罩关掉、换到右下角、按钮改大一点」。断言：
 * 这一轮里位置先就地换到右下角（写进规则、有提示带撤回），遮罩等这一轮结束才写进信封；编辑器不重开；AI 那一步 ⌘Z 撤得回；用户此前的历史还在。
 */
async function modelUi() {
  const { c, page } = await openCtx(1440, 900);
  await openOnsite(page, popup.id);
  const frameDoc = () => page.evaluate(() => {
    const d = document.querySelector('[data-lp-onsite-canvas] iframe[data-pt-frame="pc"]').contentDocument;
    const box = d.querySelector("[data-pt-popup]");
    return { mask: d.querySelector("[data-pt-popup-mask]").style.background, radius: box.style.borderRadius };
  });
  // 用户先手改一笔：圆角 16 → 4（进撤销栈）
  await page.click("[data-onsite-settings-toggle]");
  await page.waitForSelector("[data-onsite-settings]");
  const radius = page.locator('[data-onsite-settings] input[aria-label="圆角"]');
  await radius.fill("4");
  await radius.press("Enter");
  await sleep(600);
  check("真实模型前：用户手改圆角 4px", (await frameDoc()).radius === "4px", JSON.stringify(await frameDoc()));
  await waitSaved(page);
  await page.click("[data-onsite-settings-toggle]");
  await page.evaluate(() => document.querySelector('[data-lp-onsite-canvas] iframe[data-pt-frame="pc"]').setAttribute("data-walk-marker", "ai"));
  const revBefore = Number((await pgQuery(`SELECT "creativeRev" FROM onsite_messages WHERE id = $1`, [popup.id]))[0].creativeRev);
  // 发给 AI
  const box = page.locator("[data-composer-root] textarea");
  await box.fill("把遮罩关掉、换到右下角、按钮改大一点");
  await box.press("Enter");
  // 这一轮进行中：每 400ms 看一次画布与库
  const seen = { midMaskStill: false, movedMid: false, toast: "" };
  const t0 = Date.now();
  let finished = false;
  while (Date.now() - t0 < 360_000) {
    await sleep(400);
    const runs = await pgQuery(`SELECT status FROM runs WHERE "workspaceId" = $1 ORDER BY "createdAt" DESC LIMIT 1`, [ws]);
    const st = runs[0]?.status;
    const fd = await frameDoc();
    const row = (await pgQuery(`SELECT "creativeRev", rules FROM onsite_messages WHERE id = $1`, [popup.id]))[0];
    const placed = JSON.parse(row.rules).placement === "bottom_right";
    const toastNow = await page.evaluate(() => [...document.querySelectorAll("[data-sonner-toast]")].map((t) => t.textContent).join(" | "));
    if (/AI 改了位置/.test(toastNow)) seen.toast = toastNow;
    if (st === "running" && Number(row.creativeRev) > revBefore && /rgba/.test(fd.mask)) seen.midMaskStill = true;
    if (st === "running" && placed) {
      const br = await frameRect(page, "[data-pt-popup]");
      const f = await rectOf(page, '[data-lp-onsite-canvas] iframe[data-pt-frame="pc"]');
      if (br && f && f.right - br.right < 40) seen.movedMid = true;
    }
    if (st && st !== "running" && st !== "queued" && Date.now() - t0 > 3000) {
      finished = true;
      break;
    }
  }
  await sleep(1500);
  const after = await frameDoc();
  const row = (await pgQuery(`SELECT "creativeRev", rules FROM onsite_messages WHERE id = $1`, [popup.id]))[0];
  const same = await page.evaluate(() => document.querySelector('[data-lp-onsite-canvas] iframe[data-pt-frame="pc"]')?.getAttribute("data-walk-marker") === "ai");
  const br = await frameRect(page, "[data-pt-popup]");
  const f = await rectOf(page, '[data-lp-onsite-canvas] iframe[data-pt-frame="pc"]');
  console.log("  AI 这一轮：", JSON.stringify({ finished, seen, after, rev: row.creativeRev, rules: JSON.parse(row.rules).placement }));
  check("真实模型：这一轮结束了，AI 改了创意（修订号变大）", finished && Number(row.creativeRev) > revBefore, JSON.stringify({ finished, rev: row.creativeRev, revBefore }));
  check("真实模型：位置写进投放规则（bottom_right），画布就地换到右下角，并有「AI 改了位置」提示带撤回", JSON.parse(row.rules).placement === "bottom_right" && f.right - br.right < 40 && /AI 改了位置/.test(seen.toast) && /撤回/.test(seen.toast), JSON.stringify({ seen, br, f }));
  check("真实模型：遮罩在这一轮里没动（库里已改、画布还是原样），结束后才写进信封（关掉了）", seen.midMaskStill && /transparent/.test(after.mask), JSON.stringify({ seen, after }));
  check("真实模型：编辑器没重开（同一个帧元素），用户的圆角仍是 4px", same && after.radius === "4px", JSON.stringify({ same, after }));
  await shot(page, "1440-20-ai-frame-after");
  // AI 那一步撤得回：第一下撤回遮罩（解锁后写进信封的那一步）
  await page.click("[data-lp-undo]");
  await sleep(700);
  const u1 = await frameDoc();
  check("真实模型：⌘Z 第一下撤回 AI 关遮罩那一步（遮罩回来）", /rgba/.test(u1.mask), JSON.stringify(u1));
  // 再往回撤（AI 的按钮改动若是另一步），直到用户的圆角改动也撤掉：历史还在
  let radiusBack = false;
  for (let i = 0; i < 6 && !radiusBack; i++) {
    const can = await page.$eval("[data-lp-undo]", (b) => !b.disabled);
    if (!can) break;
    await page.click("[data-lp-undo]");
    await sleep(500);
    radiusBack = (await frameDoc()).radius === "16px";
  }
  check("真实模型：AI 之前用户那一笔（圆角 4px）还在撤销历史里，继续 ⌘Z 回到 16px", radiusBack, JSON.stringify(await frameDoc()));
  await shot(page, "1440-21-ai-undo-history");
  await c.close();
}
