// 编辑器「区块数据」层走查（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 15；设计 2026-11-22-ptengine-native-design.md §3.2）。
// 两种跑法：
//   - 假后端（默认）：本进程里起假 Cloudflare（sandbox/local-cloud/cf-api.mjs）、假 DNS 文件、假 Ptengine 后端（tests/helpers/fake-ptengine-backend.ts）、假对象存储，
//     按真实流程（加域名 → 发布到域名 → 区块配置后台任务写进假后端 → 改版再发布冻结上一版）在临时 pg 库里备好数据；再起一个生产构建的 Kumi（dist/server.js --production）
//     连同一个库与对象存储，用浏览器逐个状态走一遍：就绪、手机、样本不足、新加的区块、草稿已改、看上一版、自定义时间、转化目标、未就绪、取数失败重试、区块配置被删退整页、深链、Esc / D、Tab 顺序、读屏文案，
//     1440 / 1280 两宽量几何（数据条不盖帧与工具条、检视面板停在数据条外侧）。
//   - 真实账号（T15_REAL=1，先 `set -a; . ~/.kumi-ptengine-test.env; set +a`）：本进程连 Ptengine 测试环境登录、只读导入档案、只读找一个有区块数据的页面，
//     在 Kumi 里建一页、发布到同一地址（写区块配置的开关关着，不写 Ptengine），把区块配置记成「已写入」并把块名对到这页的区块（只改 Kumi 自己的库）；
//     浏览器里打开编辑器数据层，看真实数字。对 Ptengine 没有任何写操作；账号与密码只从环境变量读，不打印、不落盘，截图前确认页面没有账号邮箱。
// 用法：npm run build && node --import tsx scripts/native-t15-walkthrough.mjs
// 环境变量：T15_REAL=1、T15_OUT（截图与 report.json，默认 ~/Downloads/kumi-mockups/ptengine-native/impl-t15）、T15_PORT（默认 3108，被占用时换空闲端口）、CHROME_PATH、
//   T15_PG（pg 管理连接，默认 postgres://postgres:postgres@127.0.0.1:5433/postgres；走查库临时建、跑完删）。有 ✗ 退出码 1。
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import pg from "pg";
import { chromium } from "playwright-core";
import { walkthroughEnv } from "./walkthrough-env.mjs";

if (!existsSync("dist/server.js")) throw new Error("先运行 npm run build");
const REAL = process.env.T15_REAL === "1";
const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const OUT = process.env.T15_OUT || join(homedir(), "Downloads/kumi-mockups/ptengine-native/impl-t15");
mkdirSync(OUT, { recursive: true });
const PG_ADMIN = process.env.T15_PG || "postgres://postgres:postgres@127.0.0.1:5433/postgres";
const tmp = mkdtempSync(join(tmpdir(), "kumi-t15-"));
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
const DB = `kumi_t15w_${REAL ? "real" : "fake"}_${randomBytes(3).toString("hex")}`;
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
const s3 = await startFakeS3("kumi-t15-walk");
const KEY = testEncryptionKey();
const dnsFile = join(tmp, "dns.json");
writeFileSync(dnsFile, "{}");
const CF = { token: "t15-token", accountId: "acc-t15", namespace: "ns-t15", zoneId: "zone-t15", kvNamespace: "kv-t15" };
const TARGET = "domains.kumi-t15.dev";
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
  CF_PUBLISH_URL_TEMPLATE: "https://{name}.apps.kumi-t15.dev/",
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
await setupTestDb("t15-walk");
await import("../server/assets/hooks");
const { startApp } = await import("../tests/helpers/scripted-model.ts");
const app = await startApp();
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
  const sid = `t15${randomBytes(3).toString("hex")}`;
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
const wantPort = Number(process.env.T15_PORT || 3108);
const PORT = (await portFree(wantPort)) ? wantPort : await freePort();
const BASE = `http://127.0.0.1:${PORT}`;
const dataDir = join(tmp, "data");
mkdirSync(dataDir, { recursive: true });
const proc = spawn(process.execPath, ["dist/server.js", "--production"], {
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
    CF_PUBLISH_URL_TEMPLATE: "https://{name}.apps.kumi-t15.dev/",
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

async function fakeUi() {
  for (const [w, h] of [
    [1440, 900],
    [1280, 800],
  ]) {
    const tag = String(w);
    const { c, page } = await openCtx(w, h);
    await openEditor(page, pages.main);
    // ---- 原主线：开关默认关，编辑器照旧
    const off = await page.evaluate(() => ({ toggle: document.querySelector("[data-lp-data-toggle]")?.getAttribute("data-lp-data-toggle"), strip: !!document.querySelector("[data-lp-data-strip]"), lane: !!document.querySelector("[data-lp-data-lane]") }));
    check(`${tag}：开关默认关，画布上没有数据层`, off.toggle === "off" && !off.strip && !off.lane, JSON.stringify(off));
    await shot(page, `${tag}-01-off`);
    const camBefore = await page.evaluate(() => ({ zoom: document.querySelector("[data-lp-frame-bar]")?.textContent, left: Math.round(document.querySelector('[data-lp-canvas-mount] iframe[data-pt-frame="pc"]')?.getBoundingClientRect().left ?? 0) }));
    // ---- 打开：就绪（PC）
    await page.click("[data-lp-data-toggle]");
    await page.waitForSelector("[data-lp-data-bar]", { timeout: 30_000 });
    await sleep(900);
    // 专注布局：AI 面板不停靠、左栏收起；只看焦点那一帧（另一帧整个在视野外），1440 下 PC 约一半大小
    const focusLayout = await page.evaluate(() => {
      const mount = document.querySelector("[data-lp-canvas-mount]").getBoundingClientRect();
      // 焦点帧以外的所有帧（另一端 + 预览帧）：看得见 = 没隐藏且和画布可视区有交集；帧栏同理
      const focus = document.querySelector('[data-lp-focus][aria-checked="true"]')?.getAttribute("data-lp-focus");
      const others = [...document.querySelectorAll("[data-lp-canvas-mount] [data-pt-frame], [data-lp-canvas-mount] [data-pt-preview-frame], [data-lp-canvas-mount] [data-pt-frame-bar], [data-lp-canvas-mount] [data-pt-preview-bar]")].filter((f) => f.getAttribute("data-pt-frame") !== focus && f.getAttribute("data-pt-frame-bar") !== focus);
      const seen = others.filter((f) => {
        const r = f.getBoundingClientRect();
        return getComputedStyle(f).visibility !== "hidden" && r.width > 0 && r.left < mount.right && r.right > mount.left && r.top < mount.bottom && r.bottom > mount.top;
      });
      const previews = document.querySelectorAll("[data-lp-canvas-mount] [data-pt-preview-frame]").length;
      const zoom = Number(/(\d+)%/.exec(document.querySelector("[data-lp-frame-bar]")?.textContent ?? "")?.[1] ?? 0);
      const drawer = document.querySelector("[data-lp-ai-drawer]");
      return { zoom, previews, otherVisible: seen.length > 0, seen: seen.map((f) => f.outerHTML.slice(0, 60)), leftPanel: !!document.querySelector("[data-lp-left]"), aiDocked: !!document.querySelector("[data-composer-root]") && (!drawer || !drawer.classList.contains("hidden")) };
    });
    check(`${tag}：专注布局——AI 面板收起、左栏收起、只露焦点那一帧（另一端与 3 个预览帧都不露；PC ${focusLayout.zoom}%）`, !focusLayout.aiDocked && !focusLayout.leftPanel && focusLayout.previews === 3 && !focusLayout.otherVisible && focusLayout.zoom >= (w === 1440 ? 45 : 38), JSON.stringify(focusLayout));
    const url = page.url();
    check(`${tag}：开关写进地址（#/landing-pages/<id>/edit/data）`, url.includes("/edit/data"), url);
    const bars = await page.$$eval("[data-lp-data-bar]", (els) => els.map((e) => ({ id: e.getAttribute("data-lp-data-bar"), kind: e.getAttribute("data-kind"), changed: e.hasAttribute("data-changed"), label: e.getAttribute("aria-label") })));
    check(`${tag}：每个顶层区块一条（9 块：线上 8 块 + 草稿新加 1 块）`, bars.length === 9, JSON.stringify(bars.map((b) => b.id)));
    const kinds = Object.fromEntries(bars.map((b) => [b.id, b.kind]));
    check(`${tag}：状态——样本不足 FAQ、新加的「使用方法」、草稿新加的「限时优惠」`, kinds.faq === "low_sample" && kinds.howto === "new_block" && kinds.promo === "draft_only" && kinds.hero === "ok", JSON.stringify(kinds));
    check(`${tag}：画布上改过的 FAQ 带虚线标记`, bars.find((b) => b.id === "faq")?.changed === true && bars.filter((b) => b.changed).length === 1, JSON.stringify(bars.filter((b) => b.changed).map((b) => b.id)));
    const cta = bars.find((b) => b.id === "cta");
    check(`${tag}：读屏文案「区块 4（中段 CTA） · 曝光率 61%，平均停留 4 秒，流失率 24%…」`, /^区块 4（中段 CTA） · 曝光率 61%，平均停留 4 秒，流失率 24%/.test(cta?.label ?? ""), cta?.label);
    const notice = await page.$eval("[data-lp-data-strip]", (e) => e.textContent);
    check(`${tag}：草稿已改未发布的提示（数据是线上第 2 版的，N 处改动）`, /数据是线上第 2 版的，画布有未发布的改动（\d+ 处）/.test(notice), notice);
    check(`${tag}：时间范围默认「这一版上线以来」`, /这一版上线以来/.test(notice), notice);
    const legend = await page.$("[data-lp-data-legend]");
    check(`${tag}：图例在（窄时只留色阶，悬停看说明）`, !!legend, "没有图例");
    const heads = await page.$$eval("[data-lp-data-head] span", (els) => els.map((e) => e.textContent));
    check(`${tag}：数据条是表格——列头 曝光 / 停留 / 流失 / 转化`, heads.join("/") === "曝光/停留/流失/转化", heads.join("/"));
    await geometry(page, `${tag} PC`);
    await shot(page, `${tag}-02-ready-pc`);
    // ---- 选中一块：检视面板顶上「这块的数据」；画布照常可选中
    await page.click('[data-lp-data-bar="cta"]');
    await page.waitForSelector("[data-lp-data-card]", { timeout: 10_000 });
    const card = await page.$eval("[data-lp-data-card]", (e) => e.textContent);
    check(`${tag}：「这块的数据」小卡（四项 + 与全页平均比 + 上一版）`, /这块的数据/.test(card) && /比全页平均高 \d+ 个点/.test(card) && /第 1 版/.test(card), card);
    await geometry(page, `${tag} 选中后`);
    await shot(page, `${tag}-03-selected-card`);
    // ---- 手机
    await page.click('[data-lp-focus="mobile"]');
    await page.waitForFunction(() => document.querySelector("[data-lp-data-source]")?.textContent?.includes("手机"), null, { timeout: 20_000 });
    await page.waitForSelector("[data-lp-data-bar]");
    await sleep(800);
    await geometry(page, `${tag} 手机`);
    const phoneOthers = await othersVisible(page);
    check(`${tag}：看手机时只露手机这一帧（PC 帧与 ${phoneOthers.previews} 个预览帧都不露）`, phoneOthers.previews === 3 && !phoneOthers.seen.length, JSON.stringify(phoneOthers));
    await shot(page, `${tag}-04-phone`);
    await page.click('[data-lp-focus="pc"]');
    await sleep(800);
    if (w === 1440) {
      // ---- 转化目标：默认 Kumi 表单提交（档案里有同名目标），转化率出现在条上与读屏里
      const goal = await page.$eval("[data-lp-data-goal]", (e) => e.textContent);
      const heroLabel = await page.$eval('[data-lp-data-bar="hero"]', (e) => e.getAttribute("aria-label"));
      check("转化目标默认 Kumi 表单提交，条上读得到转化率", /Kumi 表单提交/.test(goal) && /转化率 2\.1%/.test(heroLabel), `${goal} | ${heroLabel}`);
      await pick(page, "[data-lp-data-goal]", '[data-lp-data-goal-item="1002"]');
      await page.waitForFunction(() => document.querySelector('[data-lp-data-bar="hero"]')?.getAttribute("aria-label")?.includes("转化率 0%"), null, { timeout: 15_000 });
      const saved = await page.evaluate(async (id) => (await (await fetch(`/api/landing-pages/${id}`, { headers: { "x-workspace-id": localStorage.getItem("kumi-workspace") ?? "" } })).json()).settings?.analysisGoal, pages.main);
      check("换转化目标：存进页面设置（与发布页同一个），条上按新目标算", saved === "1002", String(saved));
      await pick(page, "[data-lp-data-goal]", '[data-lp-data-goal-item="1001"]');
      await sleep(800);
      // ---- 时间范围：7 天 / 自定义 / 看上一版
      await page.click("[data-lp-data-range]");
      await page.waitForSelector('[role="menu"]', { state: "visible" });
      await sleep(400);
      await shot(page, "1440-05-range-menu");
      await page.click('[data-lp-data-range-item="7d"]');
      await page.waitForFunction(() => document.querySelector("[data-lp-data-range]")?.textContent?.includes("最近 7 天"), null, { timeout: 15_000 });
      await page.waitForSelector("[data-lp-data-bar]");
      const n7 = await page.$eval("[data-lp-data-strip]", (e) => e.textContent);
      check("最近 7 天：起点早于这一版上线时提示「时间范围早于这一版上线」", /时间范围早于这一版上线/.test(n7), n7);
      await pick(page, "[data-lp-data-range]", '[data-lp-data-range-item="custom"]');
      await page.waitForSelector("[data-lp-data-custom] input");
      await shot(page, "1440-06-custom-range");
      const inputs = await page.$$("[data-lp-data-custom] input");
      await inputs[0].fill("2026-11-30");
      await inputs[1].fill("2026-11-01");
      const badRange = await page.$eval("[data-lp-data-custom]", (e) => e.textContent);
      check("自定义：开始晚于结束时就地提示、不能提交", /开始日期不能晚于结束日期/.test(badRange), badRange);
      const today = new Date().toISOString().slice(0, 10);
      const from = new Date(Date.now() - 4 * DAY).toISOString().slice(0, 10);
      await inputs[0].fill(from);
      await inputs[1].fill(today);
      await page.click('[data-lp-data-custom] button[type="submit"]');
      await page.waitForFunction((f) => document.querySelector("[data-lp-data-range]")?.textContent?.includes(f.slice(5)), from, { timeout: 15_000 });
      check("自定义时间范围生效", true);
      await pick(page, "[data-lp-data-range]", '[data-lp-data-range-item="prev"]');
      await page.waitForSelector('[data-lp-data-notice="viewing_old"]', { timeout: 15_000 });
      const old = await page.$$eval("[data-lp-data-bar]", (els) => Object.fromEntries(els.map((e) => [e.getAttribute("data-lp-data-bar"), e.getAttribute("data-kind")])));
      check("看上一版（第 1 版，冻结数据）：第 1 版没有的「使用方法」「限时优惠」标「第 1 版没有这块」", old.howto === "absent" && old.promo === "absent" && old.hero === "ok", JSON.stringify(old));
      await geometry(page, "1440 看上一版");
      await shot(page, "1440-07-previous-version");
      await page.click("[data-lp-data-back]");
      await page.waitForFunction(() => !document.querySelector('[data-lp-data-notice="viewing_old"]'), null, { timeout: 15_000 });
      await page.waitForSelector("[data-lp-data-bar]", { timeout: 15_000 });
      await sleep(500);
      // ---- 键盘：Tab 顺序、聚焦读屏、Esc 关闭、D 打开
      await page.focus("[data-lp-data-range]");
      const order = [];
      for (let i = 0; i < 16; i++) {
        order.push(await page.evaluate(() => {
          const a = document.activeElement;
          return a?.getAttribute("data-lp-data-bar") ? `bar:${a.getAttribute("data-lp-data-bar")}` : a?.hasAttribute("data-lp-data-range") ? "range" : a?.hasAttribute("data-lp-data-goal") ? "goal" : a?.hasAttribute("data-lp-data-source") ? "source" : a?.hasAttribute("data-lp-data-legend") ? "legend" : a?.hasAttribute("data-lp-data-refresh") ? "refresh" : a?.hasAttribute("data-lp-data-close") ? "close" : a?.tagName === "IFRAME" ? "canvas" : a?.closest?.("[data-lp-canvas-mount]") ? "canvas" : (a?.getAttribute("aria-label") ?? a?.tagName ?? "?");
        }));
        await page.keyboard.press("Tab");
      }
      const firstBar = order.findIndex((x) => x.startsWith("bar:"));
      const barSeq = order.filter((x) => x.startsWith("bar:")).map((x) => x.slice(4));
      const want = ["hero", "pain", "proof", "cta", "voice", "howto", "faq", "promo", "close"];
      check(
        `Tab 顺序：时间范围 → 转化目标 → 来源 → 图例 → 刷新 → 关闭 → 数据条（按块从上到下）→ 画布：${order.join(" › ")}`,
        order.slice(0, 6).join(",") === "range,goal,source,legend,refresh,close" && firstBar === 6 && barSeq.join(",") === want.join(",") && order[15] === "canvas",
        order.join(" › "),
      );
      await page.focus('[data-lp-data-bar="voice"]');
      await sleep(400);
      const hl = await page.evaluate(() => document.activeElement?.getAttribute("aria-label"));
      check("聚焦数据条：读屏读区块与数字", /^区块 5（用户之声） · 曝光率 \d+%/.test(hl ?? ""), hl);
      await shot(page, "1440-08-bar-focus");
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => !document.querySelector("[data-lp-data-strip]"), null, { timeout: 5_000 });
      const afterEsc = await page.evaluate(() => ({ focus: document.activeElement?.getAttribute("data-lp-data-toggle"), url: location.hash }));
      check("Esc 关闭数据层，焦点回到顶栏开关，地址去掉 /edit/data", afterEsc.focus === "off" && !afterEsc.url.includes("/edit/data"), JSON.stringify(afterEsc));
      await sleep(800);
      const camAfter = await page.evaluate(() => ({ zoom: document.querySelector("[data-lp-frame-bar]")?.textContent, left: Math.round(document.querySelector('[data-lp-canvas-mount] iframe[data-pt-frame="pc"]')?.getBoundingClientRect().left ?? 0), left2: !!document.querySelector("[data-lp-left]"), ai: !!document.querySelector("[data-composer-root]") }));
      const back = await othersVisible(page);
      check("关闭后预览帧与另一端照常显示", back.seen.length > 0, JSON.stringify(back));
      check("关闭后画布回到打开前的缩放与位置，左栏与 AI 面板回来", camAfter.zoom === camBefore.zoom && Math.abs(camAfter.left - camBefore.left) <= 2 && camAfter.left2 && camAfter.ai, JSON.stringify({ camBefore, camAfter }));
      await page.keyboard.press("d");
      await page.waitForSelector("[data-lp-data-strip]", { timeout: 5_000 });
      check("D 打开数据层", true);
      // ---- 取数失败 → 重试
      ptb.dataQueryError = { status: 502, code: "UPSTREAM_ERROR", times: 6, sid: pages.sid };
      await page.click("[data-lp-data-refresh]");
      await page.waitForSelector("[data-lp-data-error]", { timeout: 30_000 });
      const lane = await page.$("[data-lp-data-lane]");
      check("取数失败：说明 + 重试，画布照常（不占数据条那一栏）", !lane, "栏还在");
      await shot(page, "1440-09-error");
      ptb.dataQueryError = null;
      await page.click("[data-lp-data-retry]");
      await page.waitForSelector("[data-lp-data-bar]", { timeout: 30_000 });
      check("重试后恢复区块数据", true);
      // ---- 深链：从发布页「在编辑器里看区块数据」过来
      await page.goto(`${BASE}/#/landing-pages/${pages.main}/edit/data`);
      await page.waitForSelector("[data-lp-data-bar]", { timeout: 60_000 });
      check("深链 #/landing-pages/<id>/edit/data 打开就开着数据层", true);
      // ---- 草稿没改：没有虚线、没有「草稿已改」提示（编辑器里打开、什么都不动）
      await openEditor(page, pages.same, "/edit/data");
      await page.waitForSelector("[data-lp-data-bar]", { timeout: 30_000 });
      await sleep(1500);
      const same = await page.evaluate(() => ({ changed: document.querySelectorAll("[data-lp-data-bar][data-changed]").length, notice: !!document.querySelector('[data-lp-data-notice="draft_changed"]'), rows: document.querySelectorAll("[data-lp-data-bar]").length }));
      check("草稿没改：没有改过的区块、没有「草稿已改」提示", same.rows === 3 && same.changed === 0 && !same.notice, JSON.stringify(same));
      // ---- 未就绪：Kumi 地址
      await openEditor(page, pages.kumi, "/edit/data");
      await page.waitForSelector("[data-lp-data-not-ready]", { timeout: 30_000 });
      const nr = await page.$eval("[data-lp-data-not-ready]", (e) => ({ state: e.getAttribute("data-lp-data-not-ready"), text: e.textContent }));
      check("未就绪（Kumi 地址）：与发布页同一句话和主按钮「发布到我的域名」", nr.state === "kumi_address" && /Ptengine 只能采集你自己域名上的页面/.test(nr.text) && /发布到我的域名/.test(nr.text), JSON.stringify(nr));
      await shot(page, "1440-10-not-ready");
      await page.click('[data-lp-data-action="publish_to_domain"]');
      await page.waitForFunction(() => location.hash.includes("/publish"), null, { timeout: 10_000 });
      check("「发布到我的域名」带到发布页", true);
      // ---- 区块配置被删：退到整页数据，说明原因
      await openEditor(page, pages.gone, "/edit/data");
      await page.waitForSelector("[data-lp-data-page]", { timeout: 30_000 });
      const gone = await page.$eval("[data-lp-data-page]", (e) => ({ f: e.getAttribute("data-lp-data-page"), text: e.textContent }));
      check("页面级回退（Ptengine 里区块配置被删）：说明原因 + 整页数字", gone.f === "no_config" && /没有区块配置/.test(gone.text) && /访客/.test(gone.text), JSON.stringify(gone));
      await shot(page, "1440-11-page-fallback");
      // ---- 英文、日文界面各一张
      for (const lang of ["en", "ja"]) {
        const x = await openCtx(1440, 900, lang === "en" ? "en-US" : "ja-JP");
        await x.page.addInitScript((l) => localStorage.setItem("kumi-locale", l), lang);
        await openEditor(x.page, pages.main, "/edit/data");
        await x.page.waitForSelector("[data-lp-data-bar]", { timeout: 30_000 });
        await sleep(600);
        const t = await x.page.$eval("[data-lp-data-strip]", (e) => e.textContent);
        check(`${lang}：数据层文案已翻译`, lang === "en" ? /This version|Conv/.test(t) : /この版|コンバージョン/.test(t), t);
        await shot(x.page, `1440-12-${lang}`);
        await x.c.close();
      }
    }
    await c.close();
  }
  // ---- 暗色：两宽各一张（就绪 + 选中小卡）
  for (const [w, h] of [
    [1440, 900],
    [1280, 800],
  ]) {
    const { c, page } = await openCtx(w, h, "zh-CN", "dark");
    await openEditor(page, pages.main, "/edit/data");
    await page.waitForSelector("[data-lp-data-bar]", { timeout: 30_000 });
    await sleep(900);
    await geometry(page, `${w} 暗色`);
    await page.click('[data-lp-data-bar="cta"]');
    await page.waitForSelector("[data-lp-data-card]", { timeout: 10_000 });
    await sleep(400);
    await shot(page, `${w}-13-dark`);
    await c.request.patch(BASE + "/api/auth/theme", { data: { theme: "light" }, headers: { origin: BASE } });
    await c.close();
  }
}

async function realUi() {
  const { c, page } = await openCtx(1440, 900);
  await openEditor(page, pages.main, "/edit/data");
  await page.waitForSelector("[data-lp-data-bar], [data-lp-data-page], [data-lp-data-error], [data-lp-data-not-ready]", { timeout: 90_000 });
  await sleep(1000);
  const mode = await page.$eval("[data-lp-data-strip]", (e) => e.getAttribute("data-lp-data-strip"));
  const strip = await page.$eval("[data-lp-data-strip]", (e) => e.textContent);
  check(`真实：数据层拿到区块级数据（${mode}）`, mode === "blocks", scrub(strip));
  if (mode === "blocks") {
    const bars = await page.$$eval("[data-lp-data-bar]", (els) => els.map((e) => ({ kind: e.getAttribute("data-kind"), label: e.getAttribute("aria-label") })));
    check(`真实：${bars.filter((b) => b.kind === "ok" || b.kind === "low_sample").length} / ${bars.length} 块有数字`, bars.some((b) => /曝光率 \d/.test(b.label)), scrub(bars.slice(0, 3)));
    console.log("真实读屏样例：", bars.slice(0, 3).map((b) => b.label.replace(/（[^）]*）/, "（…）")).join(" | "));
    await geometry(page, "真实 1440");
    await shot(page, "real-1440-ready");
    await page.click('[data-lp-focus="mobile"]');
    await sleep(2500);
    await shot(page, "real-1440-phone");
  } else await shot(page, "real-1440-state");
  await c.close();
}
