// AI 读区块数据给可撤回改动的走查（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 16；设计 2026-11-22-ptengine-native-design.md §3.4）。
// 真实模型（anthropic 协议的连接，地址与 Key 取自环境变量 KUMI_TEST_MODEL_BASE_URL / KUMI_TEST_MODEL_API_KEY——先 `set -a; . ~/.kumi-test-model.env; set +a`；
// 只在备数据时存成工作空间的模型连接，不传给服务进程、不打印）。两种数据：
//   - 假后端（默认）：与 Task 15 走查同一份数据（中段 CTA 流失明显偏高），按真实流程备好；
//   - 真实账号（T16_REAL=1，再 source ~/.kumi-ptengine-test.env）：只读登录导入、只读找一个有区块数据的页面，在 Kumi 里建一页对到同一地址（只改 Kumi 的库，对 Ptengine 零写操作）。
// 浏览器：数据层打开 → AI 输入框上方的芯片 → 真实模型回建议卡（证据、改动摘要）→ 看改动（画布对照、逐处高亮、Esc 退出）→ 采用（toast「已改 · 撤回」、修订记来源与依据）→ 撤回（画布与修订历史回到原样）；
// 检视面板「这块的数据」与数据条红标行的「让 AI 改这块」；1440 / 1280 两宽量几何。截图前确认页面没有账号邮箱。
// 用法：先生产构建到 .superpowers/t16-dist（vite build --outDir .superpowers/t16-dist/client；esbuild server/index.ts → .superpowers/t16-dist/server.js），再 node --import tsx scripts/native-t16-walkthrough.mjs
// 环境变量：T16_REAL=1、T16_OUT（默认 ~/Downloads/kumi-mockups/ptengine-native/impl-t16）、T16_PORT（默认 3118）、T16_DIST（默认 .superpowers/t16-dist）、T16_MODEL（默认 claude-sonnet-5-5）、CHROME_PATH、
//   T16_PG（pg 管理连接；走查库临时建、跑完删）。有 ✗ 退出码 1。
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import pg from "pg";
import { chromium } from "playwright-core";
import { walkthroughEnv } from "./walkthrough-env.mjs";

const DIST = process.env.T16_DIST || ".superpowers/t16-dist";
if (!existsSync(join(DIST, "server.js"))) throw new Error("先生产构建到 " + DIST);
const REAL = process.env.T16_REAL === "1";
const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const OUT = process.env.T16_OUT || join(homedir(), "Downloads/kumi-mockups/ptengine-native/impl-t16");
mkdirSync(OUT, { recursive: true });
const PG_ADMIN = process.env.T16_PG || "postgres://postgres:postgres@127.0.0.1:5433/postgres";
const tmp = mkdtempSync(join(tmpdir(), "kumi-t16-"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok: !!ok, detail: ok ? "" : String(detail).slice(0, 600) });
  console.log(`${ok ? "✓" : "✗"} ${name}${ok ? "" : `  —— ${String(detail).slice(0, 600)}`}`);
  return !!ok;
};
const shots = [];
const { PTENGINE_TEST_BACKEND_URL: REAL_BACKEND, PTENGINE_TEST_EMAIL: REAL_EMAIL, PTENGINE_TEST_PASSWORD: REAL_PASSWORD } = process.env;
/** 写进报告的细节先去掉账号 */
const scrub = (x) => {
  let s = String(typeof x === "string" ? x : JSON.stringify(x));
  if (REAL_EMAIL) s = s.split(REAL_EMAIL).join("<账号>");
  if (REAL_PASSWORD) s = s.split(REAL_PASSWORD).join("<密码>");
  return s;
};
if (REAL && (!REAL_BACKEND || !REAL_EMAIL || !REAL_PASSWORD)) throw new Error("没有 Ptengine 测试账号的环境变量（先 source ~/.kumi-ptengine-test.env）");

// ---------------------------------------------------------------- 临时库、对象存储、假服务（导入服务端模块之前把环境变量备好）
const pgAdmin = new pg.Client({ connectionString: PG_ADMIN });
await pgAdmin.connect();
const DB = `kumi_t16w_${REAL ? "real" : "fake"}_${randomBytes(3).toString("hex")}`;
await pgAdmin.query(`CREATE DATABASE ${DB}`);
const DB_URL = PG_ADMIN.replace(/\/[^/]*$/, `/${DB}`);
// 备数据阶段出错退出时也删掉走查库与临时目录
for (const ev of ["uncaughtException", "unhandledRejection"]) process.on(ev, async (e) => {
  console.log("✗ 备数据出错", scrub(e?.stack?.split("\n").slice(0, 3).join(" | ") || e));
  await pgAdmin.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`).catch(() => {});
  rmSync(tmp, { recursive: true, force: true });
  process.exit(1);
});
const { startFakeS3, testEncryptionKey } = await import("../tests/helpers/cluster.ts");
const s3 = await startFakeS3("kumi-t16-walk");
const KEY = testEncryptionKey();
const dnsFile = join(tmp, "dns.json");
writeFileSync(dnsFile, "{}");
const CF = { token: "t16-token", accountId: "acc-t16", namespace: "ns-t16", zoneId: "zone-t16", kvNamespace: "kv-t16" };
const TARGET = "domains.kumi-t16.dev";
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
  CF_PUBLISH_URL_TEMPLATE: "https://{name}.apps.kumi-t16.dev/",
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
const ptb = REAL ? null : await startFakeBackend();
process.env.PTENGINE_BACKEND_URL = REAL ? REAL_BACKEND : ptb.url;
if (ptb)
  ptb.goals.splice(0, ptb.goals.length, { goal_id: "1001", name: "kumi_form_submit" }, { goal_id: "1002", name: "checkout_completed" });

const { setupTestDb } = await import("../tests/helpers/db.ts");
await setupTestDb("t16-walk");
await import("../server/assets/hooks");
const { startApp } = await import("../tests/helpers/scripted-model.ts");
const app = await startApp();
const { KUMI_TEST_MODEL_BASE_URL: MODEL_URL, KUMI_TEST_MODEL_API_KEY: MODEL_KEY, KUMI_TEST_MODEL_PROTOCOL: MODEL_PROTOCOL } = process.env;
if (!MODEL_URL || !MODEL_KEY) throw new Error("没有真实模型的环境变量（先 source ~/.kumi-test-model.env）");
{
  const r = await app.request("/resources", "POST", { kind: "provider", name: "真实模型", data: { protocol: MODEL_PROTOCOL || "anthropic", baseUrl: MODEL_URL, model: process.env.T16_MODEL || "claude-sonnet-5-5", contextWindow: 200000, maxRetries: 1 }, secret: MODEL_KEY });
  if (r.status !== 201) throw new Error("建模型连接失败 " + r.status);
}
const { repo } = await import("../server/db/data-source.ts");
const { Memberships, Domains, LandingPageVersions, LandingPageBlockConfigs, PtengineProfiles, Users } = await import("../server/db/entities.ts");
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
const { putBlob } = await import("../server/blobs/store.ts");
registerDomainJobs();
await registerCodeRedeployJob();
await (await import("../server/landing-pages/publish.ts")).registerScriptDownJob();
await (await import("../server/landing-pages/edge.ts")).registerAliasSweepJob();
await B.registerBlockConfigJob();
// 区块坐标：真实环境在执行服务的离线沙箱里量；走查用替身（按 data-pt-block 出现的顺序，PC 每块 400px、手机每块 600px）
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
const setSwitch = (on) => (on ? (process.env.PTENGINE_BLOCK_CONFIG_WRITE = "on") : delete process.env.PTENGINE_BLOCK_CONFIG_WRITE);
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
/** 页面源：每块一个区块，内容与高度各不相同（看得出区块边界） */
const SECS = {
  hero: { name: "首屏 · 共鸣", h: "py-28 bg-[#f6e9c8]", title: "7 日で、ゆらがない肌へ", text: "香りゼロの CICA 92% 美容液。まずは ¥99 で試す。" },
  pain: { name: "烦恼", h: "py-16", title: "季節の変わり目、また赤みが…", text: "朝のコンシーラー、もうやめたい。" },
  proof: { name: "证据 · 成分", h: "py-20 bg-[#f7faf7]", title: "CICA 92%、香料ゼロ", text: "香りゼロ。だから毎日使える。皮膚科医と共同開発。" },
  cta: { name: "中段 CTA", h: "py-10 bg-[#eef1ff]", title: "まずは 7 日間", text: "¥99 で始める" },
  voice: { name: "用户之声", h: "py-20", title: "3 人の 7 日間", text: "リピート率 41%。「朝のメイクが楽になった」" },
  howto: { name: "使用方法", h: "py-16 bg-[#fffdf4]", title: "使い方は 3 ステップ", text: "洗顔後、2 滴を手のひらに。" },
  faq: { name: "FAQ", h: "py-14", title: "よくある質問", text: "敏感肌でも使えますか？ → はい。" },
  close: { name: "收尾 CTA", h: "py-12 bg-[#eef1ff]", title: "今の肌に、7 日間だけ。", text: "¥99 で試す" },
  promo: { name: "限时优惠", h: "py-10 bg-[#fff1f0]", title: "今週だけ送料無料", text: "11/30 まで" },
};
const source = (title, ids, edits = {}) =>
  `<!DOCTYPE html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="lpx-format" content="4"><title>${title}</title>` +
  `<style type="text/tailwindcss" data-pt-id="theme">@theme { }</style></head><body data-pt-id="root">` +
  ids
    .map((id) => {
      const s = { ...SECS[id], ...(edits[id] ?? {}) };
      return `<section data-pt-id="${id}" data-pt-name="${s.name}" class="${s.h} px-6"><div data-pt-type="container" data-pt-id="${id}-c" class="mx-auto max-w-[960px] flex flex-col gap-3"><h2 data-pt-type="text" data-pt-id="${id}-t" class="text-[28px] font-bold text-[#041d47]">${s.title}</h2><p data-pt-type="text" data-pt-id="${id}-p" class="text-[16px] text-[#555555]">${s.text}</p></div></section>`;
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
async function age(pageId, by) {
  const st = await repo(LandingPageBlockConfigs).findOneBy({ pageId });
  const v = await repo(LandingPageVersions).findOneBy({ pageId, version: st.version });
  await repo(LandingPageVersions).update({ pageId, version: st.version }, { publishedAt: Number(v.publishedAt) - by });
  if (st.writtenAt) await repo(LandingPageBlockConfigs).update({ pageId }, { writtenAt: Number(st.writtenAt) - by });
}

// ---------------------------------------------------------------- 备数据
const pages = {};
let PAGE_NAME = "CICA 修护精华 · 试用装";
if (!REAL) {
  // 档案（真实连着假后端的令牌）
  const sid = `t16${randomBytes(3).toString("hex")}`;
  ptb.profiles.push({ sid, name: "英国站", area: "JP", domain: "", primaryDomain: "", timeZone: "Asia/Tokyo" });
  ptb.accounts.find((a) => a.aid === "aid-ops").profiles.push(sid);
  const nowSec = Math.floor(Date.now() / 1000);
  const token = ptb.sign("aid-ops", nowSec, nowSec + 30 * 86400);
  const prof = await createAsset(ctx, "ptengine_profile", "英国站", { sid, area: "JP", status: "connected", domains: [] });
  const t = Date.now();
  await repo(PtengineProfiles).insert({
    id: prof.id, workspaceId: ws, sid, area: "JP", accountId: "aid-ops", accountUid: "uid-ops", accountEmail: "ops@kumi.example", timeZone: "Asia/Tokyo",
    domains: "[]", status: "connected", statusReason: null, secret: encrypt(token), tokenVer: 1, tokenIssuedAt: t, tokenExpiresAt: t + 30 * DAY,
    renewingUntil: null, importedBy: ownerId, importedAt: t, connectedBy: ownerId, connectedAt: t, updatedAt: t, v5Status: "enabled", v5CheckedAt: t,
  });
  const host = "lp.cica-walk.com";
  const url = `https://${host}/`;
  const d = await activeDomain(host, prof.id);
  const V1 = ["hero", "pain", "proof", "cta", "voice", "faq", "close"];
  const V2 = ["hero", "pain", "proof", "cta", "voice", "howto", "faq", "close"];
  const id = await newPage(PAGE_NAME, V1);
  setSwitch(true);
  await ok(`/landing-pages/${id}/publish`, "POST", { domainId: d, path: "/" });
  await drain();
  const data = (dev, name, impressions, exits, staySec, cv) => ptb.blockData.set(`${sid}|${handleUrl(url)}|${dev}|${name}`, { impressions, exits, staySec, ...(cv ? { cv } : {}) });
  ptb.devicePv.set(`${sid}|${handleUrl(url)}|pc`, 1200);
  ptb.devicePv.set(`${sid}|${handleUrl(url)}|phone`, 2600);
  // 第 1 版的数（冻结后用作「上一版」对比）
  for (const [dev, pv] of [["pc", 1200], ["phone", 2600]]) {
    const rows = { hero: [1, 0.12, 8], pain: [0.86, 0.1, 5], proof: [0.74, 0.08, 10], cta: [0.66, 0.16, 4], voice: [0.45, 0.06, 6], faq: [0.38, 0.05, 12], close: [0.33, 0.33, 7] };
    for (const [k, [ir, er, st]] of Object.entries(rows)) data(dev, SECS[k].name, Math.round(ir * pv), Math.round(er * pv), st, { 1001: 0.018 });
  }
  await age(id, 9 * DAY);
  // 第 2 版：加了「使用方法」；发布时先冻结第 1 版的区块数据
  await editPage(id, PAGE_NAME, V2);
  await ok(`/landing-pages/${id}/publish`, "POST", { domainId: d, path: "/" });
  await drain();
  await age(id, 2 * DAY);
  setSwitch(false);
  for (const [dev, pv] of [["pc", 1200], ["phone", 2600]]) {
    // 第 2 版的数：中段 CTA 流失高、FAQ 样本少、使用方法新加没数据
    const rows = { hero: [1, 0.18, 9], pain: [0.82, 0.09, 5], proof: [0.73, 0.07, 11], cta: [0.61, 0.24, 4], voice: [0.42, 0.08, 6], close: [0.31, 0.31, 7] };
    for (const [k, [ir, er, st]] of Object.entries(rows)) data(dev, SECS[k].name, Math.round(ir * pv), Math.round(er * pv), st, { 1001: k === "close" ? 0.043 : 0.021 });
    data(dev, SECS.faq.name, 60, 3, 14, { 1001: 0.01 });
    ptb.blockData.delete(`${sid}|${handleUrl(url)}|${dev}|${SECS.howto.name}`);
  }
  ptb.pageData.set(`${sid}|${handleUrl(url)}`, { visits: 3400, pv: 3800, visitors: 2910, avgDuration: 41, bounceRate: 0.38, exitRate: 0.52, cv: { 1001: 0.024 } });
  // 草稿里又改了：FAQ 改了文字、加了「限时优惠」（还没发布）
  await editPage(id, PAGE_NAME, [...V2.slice(0, 7), "promo", "close"], { faq: { title: "よくある質問（更新）" } });
  pages.main = id;
  // 编辑器里另外加了三个预览画布（任意宽度）：数据层开着时它们都不能露出来
  await ok(`/landing-pages/${id}/settings`, "PUT", { settings: { previewFrames: [768, 1280, 414] } });
  // 在 Kumi 地址上的页面（未就绪：与发布页同一句话和按钮）
  const k = await newPage("Kumi 地址上的页面", ["hero", "pain", "cta"]);
  await ok(`/landing-pages/${k}/publish`, "POST", {});
  pages.kumi = k;
  // 区块配置在 Ptengine 里被删了（退到整页数据，说明原因）
  const host2 = "lp.cica-walk2.com";
  const d2 = await activeDomain(host2, prof.id);
  const g = await newPage("区块配置被删的页面", ["hero", "pain", "cta"]);
  setSwitch(true);
  await ok(`/landing-pages/${g}/publish`, "POST", { domainId: d2, path: "/" });
  await drain();
  setSwitch(false);
  await age(g, 2 * DAY);
  for (const [cid, c] of ptb.slpo) if (c.url === handleUrl(`https://${host2}/`)) ptb.slpo.delete(cid);
  ptb.pageData.set(`${sid}|${handleUrl(`https://${host2}/`)}`, { visits: 900, pv: 1000, visitors: 800, avgDuration: 33, bounceRate: 0.4, exitRate: 0.5 });
  pages.gone = g;
  // 草稿没改过的就绪页（端到端核对「画布上改过」不误报）
  const host3 = "lp.cica-walk3.com";
  const d3 = await activeDomain(host3, prof.id);
  const same = await newPage("草稿没改的页面", ["hero", "pain", "cta"]);
  setSwitch(true);
  await ok(`/landing-pages/${same}/publish`, "POST", { domainId: d3, path: "/" });
  await drain();
  setSwitch(false);
  await age(same, 2 * DAY);
  for (const k of ["hero", "pain", "cta"]) for (const dev of ["pc", "phone"]) ptb.blockData.set(`${sid}|${handleUrl(`https://${host3}/`)}|${dev}|${SECS[k].name}`, { impressions: 400, exits: 40, staySec: 6 });
  pages.same = same;
  pages.sid = sid;
  pages.url = url;
} else {
  // 真实账号：登录 + 只读导入
  const login = await app.request("/ptengine/login", "POST", { email: REAL_EMAIL, password: REAL_PASSWORD });
  if (!check("真实：测试账号登录、列出档案", login.status === 200 && login.body?.step === "pick" && login.body.profiles.length > 0, scrub(`${login.status} ${login.body?.code ?? ""}`))) process.exit(1);
  const imp = await ok("/ptengine/import", "POST", { ticket: login.body.ticket, sids: login.body.profiles.map((p) => p.sid) });
  const { loadProfile } = await import("../server/integrations/ptengine/profiles.ts");
  const { callProfileJson } = await import("../server/integrations/ptengine/proxy.ts");
  // 只读：按页面分组找有访问的页面，再看哪一页有 PC 区块配置与数据
  const rowsOf = (j) => {
    const r = j?.results?.[0];
    const names = (r?.metadata?.column_meta ?? []).map((c) => c.name);
    const cols = names.length ? names : (r?.columns ?? []).map(String);
    return { rows: (r?.rows ?? []).map((row) => (Array.isArray(row) ? Object.fromEntries(cols.map((n, i) => [n, row[i]])) : row)), meta: r?.metadata ?? {} };
  };
  let found = null;
  for (const it of imp.imported) {
    if (found) break;
    await _resetRateLimitsForTests("ptengine");
    const p = await loadProfile(ctx, it.assetId, "view").catch(() => null);
    if (!p) continue;
    const q = (scenario, params) => callProfileJson(ctx, p, { kind: "rest", method: "POST", path: "/api/v1/data-query", body: { profile_id: p.row.sid, scenario, params } }).catch(() => null);
    // 热图页面列表（按 PV 排的前几页；page_insight 不带地址按页分组在部分档案回 INTERNAL_ERROR）
    const ins = await q("heatmap_page_list", { kind: "pages", timeRange: { key: "lastDays", days: 30 }, limit: 30 });
    const listed = ins ? rowsOf(ins.json).rows : [];
    console.log("真实：档案只读探测", ins?.status, ins?.json?.status, ins?.json?.error?.code ?? "", listed.length);
    const pagesSeen = listed.filter((r) => !r.locked && /^https?:\/\//.test(String(r.url))).map((r) => String(r.url));
    if (listed.length) console.log("真实：可查页面", pagesSeen.length, "列", Object.keys(listed[0]).join(","), "锁", listed.filter((r) => r.locked).length, "样例", String(listed[0].url).replace(/^(https?:\/\/)?[^/]+/, "<主机>").slice(0, 30));
    for (const u of pagesSeen.slice(0, 30)) {
      await _resetRateLimitsForTests("ptengine");
      const bm = await q("page_block_metrics", { pageUrls: [u], deviceType: ["pc"], timeRange: { key: "lastDays", days: 30 } });
      const { rows, meta } = bm ? rowsOf(bm.json) : { rows: [], meta: {} };
      const configured = (meta.configuredBlocks ?? []).map((b) => b.blockName);
      if (configured.length || bm?.json?.status !== "success") console.log("真实：区块探测", bm?.status, bm?.json?.status, bm?.json?.error?.code ?? "", rows.length, configured.length);
      if (rows.length >= 3 && configured.length >= 3) {
        const bmPhone = await q("page_block_metrics", { pageUrls: [u], deviceType: ["phone"], timeRange: { key: "lastDays", days: 30 } });
        const phoneConfigured = bmPhone ? (rowsOf(bmPhone.json).meta.configuredBlocks ?? []).map((b) => b.blockName) : [];
        found = { assetId: it.assetId, sid: p.row.sid, url: u, configured, phoneConfigured };
        break;
      }
    }
  }
  if (!check("真实：只读找到一个有区块配置与数据的页面（PC）", !!found, "没找到")) process.exit(1);
  console.log(`真实页面：${found.configured.length} 个 PC 区块、${found.phoneConfigured.length} 个手机区块（地址不记录）`);
  const u = new URL(found.url);
  const d = await activeDomain(u.hostname, found.assetId);
  // 这页的区块：按 Ptengine 里配置的块数建（名字用 Ptengine 的块名，读起来就是同一页）
  const n = Math.min(found.configured.length, 12);
  const ids = Array.from({ length: n }, (_, i) => `rb${i + 1}`);
  for (const [i, id] of ids.entries()) SECS[id] = { name: found.configured[i].slice(0, 40), h: i % 2 ? "py-16" : "py-24 bg-[#f7faf7]", title: found.configured[i].slice(0, 40), text: `区块 ${i + 1}` };
  PAGE_NAME = "真实数据走查页";
  const id = await newPage(PAGE_NAME, ids);
  // 开关关着发布：不写 Ptengine（区块配置停在 computed），只在 Kumi 的库里记成「已写入」
  // Kumi 的地址只收字母、数字、-、_、/：发到同一目录，再把 Kumi 库里记的线上地址写成 Ptengine 里的那一个（index.html 之类；只改 Kumi 的库）
  const kumiPath = u.pathname.replace(/[^A-Za-z0-9/_-]/g, "-");
  await ok(`/landing-pages/${id}/publish`, "POST", { domainId: d, path: kumiPath });
  await drain();
  const { LandingPages } = await import("../server/db/entities.ts");
  await repo(LandingPages).update({ id }, { publishedUrl: found.url });
  const pv = (await repo(LandingPages).findOneBy({ id })).publishedVersion;
  await repo(LandingPageVersions).update({ pageId: id, version: pv }, { liveUrl: found.url });
  const page = await ok(`/landing-pages/${id}`);
  check("真实：Kumi 页面发布在同一地址", handleUrl(page.url ?? "") === handleUrl(found.url), "地址不一致");
  const st = await repo(LandingPageBlockConfigs).findOneBy({ pageId: id });
  const blocks = (dev) => (dev === "PC" ? found.configured : found.phoneConfigured).slice(0, n).map((name, i) => ({ id: ids[i], name, yStart: i * 400, yEnd: (i + 1) * 400 }));
  const snap = {
    sid: found.sid,
    url: page.url,
    version: page.publishedVersion,
    name: PAGE_NAME,
    blocks: ids.map((bid, i) => ({ id: bid, name: found.configured[i], selector: `[data-pt-block="${bid}"]` })),
    devices: { PC: { width: 1440, height: n * 400, stable: true, blocks: blocks("PC") }, MOBILE: { width: 375, height: n * 400, stable: true, blocks: blocks("MOBILE") } },
  };
  const ref = await putBlob(ws, JSON.stringify(snap));
  const now = Date.now();
  await repo(LandingPageBlockConfigs).update({ pageId: id }, { status: "written", reason: null, url: found.url, writtenAt: now - 31 * DAY, writtenVersion: st.version, writtenConfigSha: ref.sha, configSha: ref.sha, updatedAt: now });
  await repo(LandingPageVersions).update({ pageId: id, version: st.version }, { publishedAt: now - 31 * DAY });
  pages.main = id;
}
await app.close();

// ---------------------------------------------------------------- 生产构建的 Kumi
const portFree = (p) =>
  new Promise((resolve) => {
    const s = createServer();
    s.once("error", () => resolve(false));
    s.listen(p, "127.0.0.1", () => s.close(() => resolve(true)));
  });
const { freePort } = await import("../tests/helpers/cluster.ts");
const wantPort = Number(process.env.T16_PORT || 3118);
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
    CF_PUBLISH_URL_TEMPLATE: "https://{name}.apps.kumi-t16.dev/",
    CF_SAAS_ZONE_ID: CF.zoneId,
    CF_SAAS_CNAME_TARGET: TARGET,
    CF_EDGE_KV_NAMESPACE_ID: CF.kvNamespace,
    KUMI_FAKE_DNS_FILE: dnsFile,
    PTENGINE_BACKEND_URL: process.env.PTENGINE_BACKEND_URL,
    PTENGINE_TRACKING_JS_HOST: "https://js.ptengine.example",
    ...(REAL ? {} : { PTENGINE_BLOCK_CONFIG_WRITE: "on" }),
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
  if (REAL) await realUi();
  else await fakeUi();
} catch (e) {
  failed = true;
  if (lastPage) {
    await lastPage.screenshot({ path: join(OUT, "fail.png") }).catch(() => {});
    console.log("失败时的数据层：", scrub(await lastPage.evaluate(() => document.querySelector("[data-lp-data-strip]")?.outerHTML?.slice(0, 1500) ?? "（没有数据层）").catch(() => "")));
  }
  check("走查异常", false, scrub(e?.stack?.split("\n").slice(0, 4).join(" | ") || e));
} finally {
  await browser?.close().catch(() => {});
  proc.kill("SIGTERM");
  await new Promise((r) => (proc.exitCode !== null ? r() : proc.once("exit", r)));
  await cf.close?.();
  await ptb?.close();
  await s3.close?.();
  const { closeDb } = await import("../server/db/data-source.ts").catch(() => ({}));
  await closeDb?.().catch(() => {});
  await pgAdmin.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`).catch((e) => console.log("删库失败", e.message));
  await pgAdmin.end();
  rmSync(tmp, { recursive: true, force: true });
  const bad = results.filter((r) => !r.ok);
  writeFileSync(join(OUT, REAL ? "report-real.json" : "report.json"), scrub(JSON.stringify({ at: new Date().toISOString(), real: REAL, results, shots }, null, 2)));
  console.log(`\n${results.length - bad.length}/${results.length} 通过`);
  if (bad.length || failed) {
    if (logs && bad.length) console.log("服务日志尾部：\n" + scrub(logs.slice(-3000)));
    process.exitCode = 1;
  }
}

// ---------------------------------------------------------------- 浏览器
async function openCtx(width, height, locale = "zh-CN", theme = "light") {
  const c = await browser.newContext({ viewport: { width, height }, locale });
  const r = await c.request.post(BASE + "/api/auth/login", { data: { email: ownerEmail, password: OWNER_PASSWORD }, headers: { origin: BASE } });
  if (r.status() !== 200) throw new Error("登录失败 " + r.status());
  // 界面语言存在账号上（打开时以账号为准）
  await c.request.patch(BASE + "/api/auth/locale", { data: { locale: locale.slice(0, 2) }, headers: { origin: BASE } });
  await c.request.patch(BASE + "/api/auth/theme", { data: { theme }, headers: { origin: BASE } });
  const page = await c.newPage();
  lastPage = page;
  page.on("console", (m) => m.type() === "error" && console.log("控制台错误：", m.text().slice(0, 300)));
  await page.addInitScript((l) => localStorage.setItem("kumi-locale", l), locale.slice(0, 2));
  page.on("pageerror", (e) => console.log("页面错误：", e.message.slice(0, 200)));
  return { c, page };
}
async function shot(page, name) {
  const html = await page.content();
  if (REAL_EMAIL && html.includes(REAL_EMAIL)) throw new Error("页面上出现了测试账号邮箱，不截图");
  const file = join(OUT, `${name}.png`);
  await page.screenshot({ path: file });
  shots.push(file);
}
async function openEditor(page, id, hash = "") {
  await page.goto(`${BASE}/#/landing-pages/${id}${hash}`);
  await page.waitForSelector("[data-lp-canvas-mount] iframe", { timeout: 60_000 });
  await page.waitForFunction(() => !!document.querySelector("[data-lp-focus]"), null, { timeout: 30_000 });
  await sleep(800);
}
/** 打开下拉菜单再点其中一项（等上一个菜单的收起动画走完，免得点到正在消失的那份） */
async function pick(page, trigger, item) {
  await page.waitForSelector('[role="menu"]', { state: "detached", timeout: 5_000 }).catch(() => {});
  await page.click(trigger);
  await page.waitForSelector(`[role="menu"] ${item}`, { state: "visible", timeout: 5_000 });
  await sleep(150);
  await page.click(`[role="menu"] ${item}`);
}
/** 焦点帧以外还看得见的帧 / 帧栏（另一端 + 预览帧）：没隐藏且和画布可视区有交集 */
function othersVisible(page) {
  return page.evaluate(() => {
    const mount = document.querySelector("[data-lp-canvas-mount]").getBoundingClientRect();
    const focus = document.querySelector('[data-lp-focus][aria-checked="true"]')?.getAttribute("data-lp-focus");
    const all = [...document.querySelectorAll("[data-lp-canvas-mount] [data-pt-frame], [data-lp-canvas-mount] [data-pt-preview-frame], [data-lp-canvas-mount] [data-pt-frame-bar], [data-lp-canvas-mount] [data-pt-preview-bar]")];
    const seen = all
      .filter((f) => f.getAttribute("data-pt-frame") !== focus && f.getAttribute("data-pt-frame-bar") !== focus)
      .filter((f) => {
        const r = f.getBoundingClientRect();
        return getComputedStyle(f).visibility !== "hidden" && r.width > 0 && r.left < mount.right && r.right > mount.left && r.top < mount.bottom && r.bottom > mount.top;
      });
    return { previews: document.querySelectorAll("[data-lp-canvas-mount] [data-pt-preview-frame]").length, seen: seen.map((f) => f.outerHTML.slice(0, 70)) };
  });
}
function intersects(a, b) {
  return a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
}

/** 几何：数据条那一栏在画布右边、不盖帧可视区；条都在栏里；检视面板停在栏外侧；工具条不进栏；条顶对齐块顶 */
async function geometry(page, label) {
  const g = await page.evaluate(() => {
    const r = (el) => el?.getBoundingClientRect().toJSON() ?? null;
    const mount = r(document.querySelector("[data-lp-canvas-mount]"));
    const lane = r(document.querySelector("[data-lp-data-lane]"));
    const strip = r(document.querySelector("[data-lp-data-strip]"));
    const top = r(document.querySelector("[data-lp-topbar]"));
    const panel = r(document.querySelector("[data-lp-canvas-mount] > [data-pt-panel]"));
    const toolbar = r(document.querySelector("[data-lp-slot-toolbar]")?.firstElementChild);
    const bars = [...document.querySelectorAll("[data-lp-data-bar]")].map((b) => ({ id: b.getAttribute("data-lp-data-bar"), ...b.getBoundingClientRect().toJSON() }));
    // 焦点帧里各块在屏幕上的位置（帧是缩放过的 iframe）
    const focus = document.querySelector('[data-lp-focus][aria-checked="true"]')?.getAttribute("data-lp-focus");
    const frames = [...document.querySelectorAll("[data-lp-canvas-mount] iframe")];
    const fr = frames.find((f) => f.getAttribute("data-pt-frame") === focus) ?? frames[focus === "mobile" ? 1 : 0];
    const fRect = fr?.getBoundingClientRect();
    const scale = fRect && fr.contentDocument ? fRect.width / fr.contentDocument.documentElement.clientWidth : 1;
    const blocks = fr?.contentDocument
      ? bars.map((b) => {
          const el = fr.contentDocument.querySelector(`[data-pt-id="${b.id}"]`);
          const br = el?.getBoundingClientRect();
          return br ? { id: b.id, top: fRect.top + br.top * scale, height: br.height * scale } : null;
        })
      : [];
    return { mount, lane, strip, top, panel, toolbar, bars, blocks };
  });
  const issues = [];
  if (!g.lane) issues.push("没有数据条那一栏");
  else {
    if (g.mount && g.lane.left < g.mount.right - 1) issues.push(`栏盖住画布 ${g.lane.left} < ${g.mount.right}`);
    for (const b of g.bars) {
      const visible = b.bottom > g.lane.top && b.top < g.lane.bottom;
      if (visible && (b.left < g.lane.left - 0.5 || b.right > g.lane.right + 0.5)) issues.push(`条 ${b.id} 出了栏`);
    }
    if (g.panel && g.panel.left < g.lane.right - 1) issues.push(`检视面板压在栏上 ${g.panel.left} < ${g.lane.right}`);
    if (g.toolbar && intersects(g.toolbar, g.lane)) issues.push("工具条进了数据条那一栏");
    for (let i = 0; i < g.bars.length; i++) {
      const b = g.bars[i];
      const k = g.blocks[i];
      if (k && k.height >= 30 && Math.abs(b.top - (k.top + 1)) > 3 && b.top > g.lane.top) issues.push(`条 ${b.id} 没对齐块顶（${Math.round(b.top)} vs ${Math.round(k.top)}）`);
    }
    for (let i = 1; i < g.bars.length; i++) if (g.bars[i].top < g.bars[i - 1].bottom - 0.5) issues.push(`条 ${g.bars[i].id} 与上一条重叠`);
  }
  if (g.strip && g.top && g.strip.top < g.top.bottom - 0.5) issues.push("数据层那一条压在顶栏上");
  check(`${label}：几何（栏在画布外侧、条在栏里不重叠且对齐块顶、检视面板与工具条不压栏）`, !issues.length, issues.join("；"));
  return g;
}

/** 等 AI 这一轮跑完（真实模型）：输入框回到可发送、没有「运行中」 */
async function waitAiIdle(page, ms = 300_000) {
  await page.waitForFunction(() => !document.querySelector("[data-ai-panel] [data-run-status], [data-ai-panel] [aria-label='停止']"), null, { timeout: ms }).catch(() => {});
}
/** 打开 AI 抽屉（数据层开着时 AI 面板不停靠） */
async function openAi(page) {
  const open = await page.$eval("[data-lp-ai-toggle]", (e) => e.getAttribute("aria-pressed")).catch(() => null);
  if (open === "false") await page.click("[data-lp-ai-toggle]");
  await page.waitForSelector("[data-ai-panel] [data-composer-root]", { timeout: 15_000 });
}
async function revisions(id) {
  const { ModuleRevisions } = await import("../server/db/entities.ts");
  return repo(ModuleRevisions).find({ where: { assetId: id }, order: { rev: "ASC" } });
}
// 备数据用的测试应用已关：直接读库（草稿在对象存储里）
async function pageRow(id) {
  const { LandingPages } = await import("../server/db/entities.ts");
  return repo(LandingPages).findOneBy({ id });
}
async function draftOf(id) {
  const { getBlobText } = await import("../server/blobs/store.ts");
  const row = await pageRow(id);
  return getBlobText(row.workspaceId, row.draftSha);
}

/** 卡片已在会话里时，按宽度量几何：对照条在画布可视区里、不盖数据条那一栏与顶栏 */
async function previewGeometry(page, label) {
  const g = await page.evaluate(() => {
    const r = (el) => el?.getBoundingClientRect().toJSON() ?? null;
    return { bar: r(document.querySelector("[data-lp-preview-bar]")), lane: r(document.querySelector("[data-lp-data-lane]")), mount: r(document.querySelector("[data-lp-canvas-mount]")), top: r(document.querySelector("[data-lp-topbar]")), drawer: (() => { const d = document.querySelector("[data-lp-ai-drawer]"); return d && !d.classList.contains("hidden") ? r(d) : null; })() };
  });
  const issues = [];
  if (!g.bar) issues.push("没有对照条");
  else {
    if (g.lane && intersects(g.bar, g.lane)) issues.push("对照条盖住数据条");
    if (g.top && g.bar.top < g.top.bottom) issues.push("对照条压在顶栏上");
    if (g.mount && (g.bar.left < g.mount.left - 1 || g.bar.right > g.mount.right + 1)) issues.push("对照条出了画布");
    if (g.drawer && intersects(g.bar, g.drawer)) issues.push("AI 抽屉盖住对照条");
  }
  check(`${label}：对照条在画布上方正中，不盖数据条 / 顶栏，AI 抽屉让开`, !issues.length, issues.join("；") + JSON.stringify(g));
}

async function suggestFlow(page, tag, pageId, o = {}) {
  await openAi(page);
  const chips = await page.$$eval("[data-ai-chip]", (els) => els.map((e) => ({ id: e.getAttribute("data-ai-chip"), text: e.textContent })));
  check(`${tag}：AI 输入框上方有芯片「根据区块数据给建议」${o.why ? "与红标块的提问" : ""}`, chips.some((c) => c.id === "block-suggest" && /根据区块数据给建议/.test(c.text)) && (!o.why || chips.some((c) => c.id === "block-why")), JSON.stringify(chips));
  await shot(page, `${tag}-01-chips`);
  const revBefore = (await revisions(pageId)).length;
  const draftBefore = await draftOf(pageId);
  await page.click('[data-ai-chip="block-suggest"]');
  const t0 = Date.now();
  await page.waitForSelector("[data-lp-suggestions] [data-lp-suggestion]", { timeout: 360_000 });
  await waitAiIdle(page);
  await sleep(1500);
  const card = await page.$$eval("[data-lp-suggestion]", (els) => els.map((e) => ({ key: e.getAttribute("data-lp-suggestion"), status: e.getAttribute("data-status"), evidence: [...e.querySelectorAll("[data-lp-evidence]")].map((x) => x.textContent), changes: e.querySelector("[data-lp-suggestion-changes]")?.textContent, actions: [...e.querySelectorAll("button")].map((b) => b.textContent) })));
  console.log(`${tag} 真实模型 ${Math.round((Date.now() - t0) / 1000)} 秒出卡：`, scrub(JSON.stringify(card)).slice(0, 900));
  check(`${tag}：真实模型回 2–3 条建议，每条有证据（第几块 / 指标 / 与全页或上一版比）与改动摘要`, card.length >= 2 && card.length <= 3 && card.every((c) => c.evidence.length >= 1 && /第 \d+ 块|整页/.test(c.evidence[0]) && /改 \d+ 处/.test(c.changes ?? "")), scrub(JSON.stringify(card)));
  check(`${tag}：每条有「看改动」「采用」，没有「做成 A/B 测试」（第 3 期前不放）`, card.every((c) => c.actions.some((a) => /看改动/.test(a)) && c.actions.some((a) => /采用/.test(a)) && !c.actions.some((a) => /A\/B/.test(a))), JSON.stringify(card.map((c) => c.actions)));
  check(`${tag}：交建议不改页面`, (await draftOf(pageId)) === draftBefore && (await revisions(pageId)).length === revBefore, "草稿变了");
  const reply = await page.evaluate(() => [...document.querySelectorAll("[data-ai-panel] .prose-chat, [data-ai-panel] [data-assistant-text]")].map((e) => e.textContent).join(" ").slice(-400));
  console.log(`${tag} 回复尾部：`, scrub(reply));
  await page.$eval("[data-lp-suggestions]", (e) => e.scrollIntoView({ block: "start" }));
  await sleep(400);
  await shot(page, `${tag}-02-card`);

  // ---- 看改动：画布临时应用、逐处描边，对照条；AI 抽屉让开；Esc 回到原样
  const htmlBefore = await page.evaluate(() => document.querySelector('[data-lp-canvas-mount] iframe[data-pt-frame="pc"]')?.contentDocument?.body?.textContent?.length ?? 0);
  await page.click('[data-lp-suggestion="s1"] [data-lp-suggestion-preview]');
  await page.waitForSelector("[data-lp-preview-bar]", { timeout: 15_000 });
  await sleep(1200);
  const pv = await page.evaluate(() => {
    const main = document.querySelector('[data-lp-canvas-mount] iframe[data-pt-frame="pc"]')?.contentDocument?.body?.textContent?.length ?? 0;
    const layer = document.querySelector("[data-lp-preview-canvas]");
    const marked = [...(layer?.querySelectorAll("iframe") ?? [])].reduce((n, f) => n + (f.contentDocument?.querySelectorAll("[data-kumi-preview-changed]").length ?? 0), 0);
    return { text: document.querySelector("[data-lp-preview-bar]")?.textContent, focus: document.activeElement?.hasAttribute("data-lp-preview-exit"), main, layer: !!layer, marked, lane: getComputedStyle(document.querySelector("[data-lp-data-lane]") ?? document.body).opacity, notice: document.querySelector("[data-ai-notice]")?.textContent ?? null };
  });
  check(`${tag}：看改动——预览在另一层（用户画布不动）、改动处有强调与角标、对照条写着正在看哪条，焦点在「退出对照」，数据条淡下去`, /正在看建议 1 的改动/.test(pv.text ?? "") && pv.focus && pv.layer && pv.marked >= 1 && pv.main === htmlBefore && Number(pv.lane) < 1, scrub(JSON.stringify(pv)));
  await previewGeometry(page, tag);
  await shot(page, `${tag}-03-preview`);
  if (await page.$("[data-lp-preview-pos]")) {
    await page.keyboard.press("ArrowRight");
    await sleep(600);
    const pos = await page.$eval("[data-lp-preview-pos]", (e) => e.textContent);
    check(`${tag}：→ 切到下一处改动（${pos}）`, /^2\//.test(pos ?? ""), pos);
  }
  check(`${tag}：看改动不写草稿`, (await draftOf(pageId)) === draftBefore, "草稿变了");
  await page.keyboard.press("Escape");
  await page.waitForSelector("[data-lp-preview-bar]", { state: "detached", timeout: 5_000 });
  await sleep(800);
  const htmlAfter = await page.evaluate(() => document.querySelector('[data-lp-canvas-mount] iframe[data-pt-frame="pc"]')?.contentDocument?.body?.textContent?.length ?? 0);
  const drawerBack = await page.evaluate(() => { const d = document.querySelector("[data-lp-ai-drawer]"); return !d || !d.classList.contains("hidden"); });
  check(`${tag}：Esc 退出对照——画布回到原样、AI 抽屉放回`, htmlAfter === htmlBefore && drawerBack, `${htmlBefore} → ${htmlAfter}，抽屉 ${drawerBack}`);

  // ---- 采用：一笔修订（来源与依据）、toast「已改 · 撤回」、卡上「已采用」；不发布
  const pubBefore = (await pageRow(pageId)).publishedVersion;
  await page.click('[data-lp-suggestion="s1"] [data-lp-suggestion-adopt]');
  await page.waitForSelector('[data-sonner-toast]:has-text("已改")', { timeout: 20_000 });
  await sleep(1200);
  const revs = await revisions(pageId);
  const last = revs.at(-1);
  check(`${tag}：采用 = 一笔修订，标签「区块数据建议：…（依据：…）」，source ai`, revs.length === revBefore + 1 && /^区块数据建议：.+（依据：.+）$/.test(last?.label ?? "") && last?.source === "ai" && /^lpbs:/.test(last?.origin ?? ""), scrub(JSON.stringify(last)));
  const st1 = await page.$eval('[data-lp-suggestion="s1"]', (e) => ({ status: e.getAttribute("data-status"), text: e.textContent }));
  check(`${tag}：卡上第 1 条「已采用 · 修订 r…」并给撤回`, st1.status === "adopted" && /已采用 · 修订 r\d+/.test(st1.text), scrub(JSON.stringify(st1)));
  check(`${tag}：没有自动发布`, (await pageRow(pageId)).publishedVersion === pubBefore, "发布了");
  await shot(page, `${tag}-04-adopted`);
  // ---- toast 撤回：画布与修订历史都回去
  const toastBtn = await page.$('[data-sonner-toast]:has-text("已改") button:has-text("撤回")');
  if (toastBtn) await toastBtn.click();
  else await page.click('[data-lp-suggestion="s1"] [data-lp-suggestion-undo]');
  await page.waitForSelector('[data-sonner-toast]:has-text("已撤回")', { timeout: 15_000 });
  await sleep(2500);
  const revs2 = await revisions(pageId);
  const undone = revs2.at(-1);
  const draftNow = await draftOf(pageId);
  check(`${tag}：撤回——草稿回到采用前、历史里多一笔「撤回：区块数据建议…」`, draftNow === draftBefore && revs2.length === revBefore + 2 && /^撤回：区块数据建议：/.test(undone?.label ?? "") && undone?.origin === last?.origin, scrub(JSON.stringify(undone)));
  const st2 = await page.$eval('[data-lp-suggestion="s1"]', (e) => ({ status: e.getAttribute("data-status"), text: e.textContent }));
  check(`${tag}：卡上第 1 条「已撤回，可以再采用」`, st2.status === "undone" && /已撤回，可以再采用/.test(st2.text), scrub(JSON.stringify(st2)));
  const canvasOk = await page.evaluate(() => document.querySelector("[data-lp-save-status]")?.textContent ?? "");
  console.log(`${tag} 保存状态：`, canvasOk);
  await shot(page, `${tag}-05-undone`);
  return card;
}

async function fakeUi() {
  for (const [w, h] of [
    [1440, 900],
    [1280, 800],
  ]) {
    const tag = String(w);
    const { c, page } = await openCtx(w, h);
    await openEditor(page, pages.main, "/edit/data");
    await page.waitForSelector("[data-lp-data-bar]", { timeout: 60_000 });
    await sleep(1000);
    // ---- 原主线：数据层关着时 AI 面板没有芯片
    if (w === 1440) {
      const { c: c0, page: p0 } = await openCtx(w, h);
      await openEditor(p0, pages.main);
      await p0.waitForSelector("[data-ai-panel] [data-composer-root]", { timeout: 15_000 });
      check(`${tag}：原主线——数据层关着时 AI 面板只有原来的输入框，没有芯片`, !(await p0.$("[data-ai-chip]")), "有芯片");
      await shot(p0, `${tag}-00-off`);
      await c0.close();
      lastPage = page;
    }
    // ---- 红标行的「让 AI 改这块」、检视面板小卡的入口
    const laneAi = await page.$$eval("[data-lp-data-bar-ai]", (els) => els.map((e) => ({ id: e.getAttribute("data-lp-data-bar-ai"), visible: getComputedStyle(e).opacity !== "0", tab: e.getAttribute("tabindex") })));
    check(`${tag}：数据条红标行有「让 AI 改这块」（一直显示、可 Tab），其余行悬停才出现`, laneAi.some((x) => x.id === "cta" && x.visible && x.tab === "0") && laneAi.filter((x) => x.visible).length <= 2, JSON.stringify(laneAi));
    await geometry(page, `${tag} 数据条留出 AI 按钮后`);
    await page.click('[data-lp-data-bar="cta"]');
    await page.waitForSelector("[data-lp-data-card-ai]", { timeout: 10_000 });
    await shot(page, `${tag}-06-card-ai`);
    check(`${tag}：检视面板「这块的数据」底部有「让 AI 改这块」`, true);
    if (w === 1440) {
      await suggestFlow(page, tag, pages.main, { why: true });
      // 让 AI 改这块：带上这块的数字与范围（模型再取一遍）。AI 抽屉盖在数据条上，先收起；点了之后抽屉自己打开
      await page.click("[data-lp-ai-toggle]");
      await sleep(500);
      await page.click('[data-lp-data-bar-ai="cta"]');
      await page.waitForSelector("[data-ai-panel] [data-composer-root]", { timeout: 15_000 });
      await sleep(1500);
      const sent = await page.evaluate(() => [...document.querySelectorAll("[data-ai-panel] [data-user-message], [data-ai-panel] [data-message-role='user']")].map((e) => e.textContent).at(-1) ?? "");
      console.log("让 AI 改这块 发出的话：", sent.slice(0, 200));
      await page.waitForSelector("[data-lp-suggestions] >> nth=1", { timeout: 360_000 }).catch(() => {});
      await waitAiIdle(page);
      await sleep(1000);
      const n = (await page.$$("[data-lp-suggestions]")).length;
      check(`${tag}：「让 AI 改这块」（中段 CTA）回第二张建议卡`, n >= 2, `卡片 ${n} 张`);
      await shot(page, `${tag}-07-fix-block`);
    } else {
      // 1280：同一段对话里的卡片（刷新后状态从服务端来）、看改动的几何
      await openAi(page);
      await page.waitForSelector("[data-lp-suggestions] [data-lp-suggestion]", { timeout: 30_000 });
      await sleep(800);
      const st = await page.$eval('[data-lp-suggestion="s1"]', (e) => e.getAttribute("data-status"));
      check(`${tag}：刷新后卡上状态从服务端来（第 1 条已撤回）`, st === "undone", st);
      await shot(page, `${tag}-02-card`);
      await page.click('[data-lp-suggestion="s2"] [data-lp-suggestion-preview]');
      await page.waitForSelector("[data-lp-preview-bar]", { timeout: 15_000 });
      await sleep(1000);
      await previewGeometry(page, tag);
      await shot(page, `${tag}-03-preview`);
      await page.click("[data-lp-preview-exit]");
      await sleep(600);
    }
    await c.close();
  }
}

async function realUi() {
  const { c, page } = await openCtx(1440, 900);
  await openEditor(page, pages.main, "/edit/data");
  await page.waitForSelector("[data-lp-data-bar], [data-lp-data-page], [data-lp-data-error], [data-lp-data-not-ready]", { timeout: 90_000 });
  await sleep(1000);
  const mode = await page.$eval("[data-lp-data-strip]", (e) => e.getAttribute("data-lp-data-strip"));
  check(`真实：数据层拿到区块级数据（${mode}）`, mode === "blocks", mode);
  await suggestFlow(page, "real-1440", pages.main);
  await c.close();
  const { c: c2, page: p2 } = await openCtx(1280, 800);
  await openEditor(p2, pages.main, "/edit/data");
  await p2.waitForSelector("[data-lp-data-bar]", { timeout: 90_000 });
  await openAi(p2);
  await p2.waitForSelector("[data-lp-suggestions] [data-lp-suggestion]", { timeout: 30_000 });
  await sleep(800);
  await shot(p2, "real-1280-card");
  await c2.close();
}
