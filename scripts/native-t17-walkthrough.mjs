// 本体区块指标 + 企划构成数据回流走查（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 17）。
// 假后端：本进程里起假 Cloudflare、假 DNS、假 Ptengine 后端、假对象存储，按真实流程（加域名 → 企划做成页面（段落进区块清单）→ 发布到域名 → 区块配置写进假后端
// → 改版再发布冻结上一版）在临时 pg 库里备好数据；公共本体是 Ptengine 数据包 v3。再起一个生产构建的 Kumi（dist/server.js --production）连同一个库，浏览器走：
// 没有上线数据的企划构成照原样 / 有上线数据时出处行与每段数字（1440、1280 量几何：数字在标题上一行、不挤标题、不截断）/ 点数字进编辑器数据层定位那一块且数字一致 /
// 发布页「区块指标：已接上 N 个区块」/ 本体对象页的「落地页区块」/ 存回本体 / 英日界面。
// 用法：npm run build && node --import tsx scripts/native-t17-walkthrough.mjs（T17_PORT 默认 3128、T17_OUT 默认 ~/Downloads/kumi-mockups/ptengine-native/impl-t17、T17_PG）。只按自己起的 PID 停服务，临时库与目录跑完删。
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import pg from "pg";
import { chromium } from "playwright-core";
import { walkthroughEnv } from "./walkthrough-env.mjs";

/** 生产构建的目录（默认 dist；与别的走查并行时可以单独构建到别处：T17_DIST） */
const DIST = process.env.T17_DIST || "dist";
if (!existsSync(join(DIST, "server.js"))) throw new Error("先运行 npm run build");
const REAL = process.env.T17_REAL === "1";
const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const OUT = process.env.T17_OUT || join(homedir(), "Downloads/kumi-mockups/ptengine-native/impl-t17");
mkdirSync(OUT, { recursive: true });
const PG_ADMIN = process.env.T17_PG || "postgres://postgres:postgres@127.0.0.1:5433/postgres";
const tmp = mkdtempSync(join(tmpdir(), "kumi-t17-"));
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
const DB = `kumi_t17w_${REAL ? "real" : "fake"}_${randomBytes(3).toString("hex")}`;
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
const s3 = await startFakeS3("kumi-t17-walk");
const KEY = testEncryptionKey();
const dnsFile = join(tmp, "dns.json");
writeFileSync(dnsFile, "{}");
const CF = { token: "t17-token", accountId: "acc-t17", namespace: "ns-t17", zoneId: "zone-t17", kvNamespace: "kv-t17" };
const TARGET = "domains.kumi-t17.dev";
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
  CF_PUBLISH_URL_TEMPLATE: "https://{name}.apps.kumi-t17.dev/",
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
await setupTestDb("t17-walk");
await import("../server/assets/hooks");
await import("../server/ontology/instance-hooks.ts");
const { startApp } = await import("../tests/helpers/scripted-model.ts");
const app = await startApp();
// 真实模型（T17_MODEL=1，先 `set -a; . ~/.kumi-test-model.env; set +a`）：建一个模型连接给 Kumi 用；地址与 Key 只从环境变量读，不打印、不落盘
const MODEL = process.env.T17_MODEL === "1";
if (MODEL) {
  const { KUMI_TEST_MODEL_BASE_URL: MODEL_URL, KUMI_TEST_MODEL_API_KEY: MODEL_KEY, KUMI_TEST_MODEL_PROTOCOL: MODEL_PROTOCOL } = process.env;
  if (!MODEL_URL || !MODEL_KEY) throw new Error("没有真实模型的环境变量（先 source ~/.kumi-test-model.env）");
  const r = await app.request("/resources", "POST", { kind: "provider", name: "真实模型", data: { protocol: MODEL_PROTOCOL || "anthropic", baseUrl: MODEL_URL, model: process.env.T17_MODEL_NAME || "claude-sonnet-5-5", contextWindow: 200000, maxRetries: 1 }, secret: MODEL_KEY });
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

// ---------------------------------------------------------------- 备数据（假后端）
const pages = {};
let PAGE_NAME = "CICA 修护精华 · 试用装";
// 公共本体：Ptengine 数据包 v3（带「落地页区块」）；发布落地页时官方模块补「落地页」并连上
async function publishPack(sid) {
  const { ensureCore, getOntology, saveDraft } = await import("../server/ontology/defs.ts");
  const { publish } = await import("../server/ontology/publish.ts");
  const { ptenginePack } = await import("../server/ontology/packs/ptengine.ts");
  await ensureCore(ctx, "zh");
  await saveDraft(ctx, "core", { definition: ptenginePack.fragment({ integration: "ptengine", settings: { ptengine_profile_id: sid }, locale: "zh", timezone: "Asia/Tokyo" }), expectedDraftHash: (await getOntology(ctx, "core")).data.draftHash });
  await publish(ctx, "core");
}
const ORDER = ["hero", "pain", "proof", "cta", "voice", "faq", "close"];
const SEC_NAME = { hero: "首屏 · 7 日见效", pain: "换季泛红的烦恼", proof: "CICA 92% 的证据", cta: "中段 · ¥99 试用", voice: "三位用户的 7 日", faq: "常见问题", close: "收尾 · 限时试用" };
for (const k of ORDER) SECS[k] = { ...SECS[k], name: SEC_NAME[k] };
const outlineOf = (names) => ({
  storyline: "先说出换季泛红的困扰，再用成分与用户之声建立信任，最后用 ¥99 试用降低门槛。",
  audience: [],
  sections: names.map((n, i) => ({ name: n, purpose: i === 0 ? "first-view" : i === names.length - 1 ? "cta" : ["empathy", "authority", "offer", "testimonial", "faq"][(i - 1) % 5], bullets: [{ bullet: "要传达的内容", point: `${n}要点`, details: `${n}的详情` }], copy: { headline: `${n} 的标题`, description: `${n} 的正文。` } })),
});
async function newPlan(name, names) {
  const r = await app.request("/plans", "POST", { name });
  if (r.status !== 201) throw new Error("建企划失败 " + r.text);
  const put = await app.request(`/plans/${r.body.id}/draft`, "PUT", { baseRev: r.body.draftRev, outline: outlineOf(names) });
  if (put.status !== 200) throw new Error("写构成失败 " + put.text);
  return r.body.id;
}
const { casSettings } = await import("../server/landing-pages/seo.ts");
const { recordHandoff } = await import("../server/plans/handoff.ts");
if (!REAL) {
const sid = `t17${randomBytes(3).toString("hex")}`;
  ptb.profiles.push({ sid, name: "英国站", area: "JP", domain: "", primaryDomain: "", timeZone: "Asia/Tokyo" });
  ptb.accounts.find((a) => a.aid === "aid-ops").profiles.push(sid);
  {
    const nowSec = Math.floor(Date.now() / 1000);
    const token = ptb.sign("aid-ops", nowSec, nowSec + 30 * 86400);
    const prof = await createAsset(ctx, "ptengine_profile", "英国站", { sid, area: "JP", status: "connected", domains: [] });
    const t = Date.now();
    await repo(PtengineProfiles).insert({
      id: prof.id, workspaceId: ws, sid, area: "JP", accountId: "aid-ops", accountUid: "uid-ops", accountEmail: "ops@kumi.example", timeZone: "Asia/Tokyo",
      domains: "[]", status: "connected", statusReason: null, secret: encrypt(token), tokenVer: 1, tokenIssuedAt: t, tokenExpiresAt: t + 30 * DAY,
      renewingUntil: null, importedBy: ownerId, importedAt: t, connectedBy: ownerId, connectedAt: t, updatedAt: t, v5Status: "enabled", v5CheckedAt: t,
    });
    pages.profileId = prof.id;
  }
  
  await publishPack(sid);
{
  const planId = await newPlan("CICA 春季试用企划", ORDER.map((k) => SEC_NAME[k]));
  const host = "lp.cica-t17.com";
  const url = `https://${host}/`;
  const d = await activeDomain(host, pages.profileId);
  const id = await newPage(PAGE_NAME, ORDER);
  // 交接时记下的段落（handoffSource 算的 { block, name }）
  await casSettings(ctx, id, (cur) => ({ ...cur, plan: { planAssetId: planId, planRev: 1, act: "wireframe", at: Date.now(), digest: "walk", kickoffSha: null, kickoffFor: null, sections: ORDER.map((k) => ({ block: k, name: SEC_NAME[k] })) } }), { touch: false });
  await recordHandoff(ctx, planId, { pageId: id, planRev: 1, at: Date.now(), act: "wireframe" });
  setSwitch(true);
  await ok(`/landing-pages/${id}/publish`, "POST", { domainId: d, path: "/" });
  await drain();
  ptb.devicePv.set(`${sid}|${handleUrl(url)}|pc`, 900);
  ptb.devicePv.set(`${sid}|${handleUrl(url)}|phone`, 2600);
  const data = (dev, k, impressions, exits, staySec) => ptb.blockData.set(`${sid}|${handleUrl(url)}|${dev}|${SEC_NAME[k]}`, { impressions, exits, staySec });
  for (const [dev, pv] of [["pc", 900], ["phone", 2600]]) {
    const rows = { hero: [1, 0.12, 8], pain: [0.86, 0.1, 5], proof: [0.74, 0.08, 10], cta: [0.66, 0.12, 4], voice: [0.45, 0.06, 6], faq: [0.38, 0.05, 12], close: [0.33, 0.33, 7] };
    for (const [k, [ir, er, st]] of Object.entries(rows)) data(dev, k, Math.round(ir * pv), Math.round(er * pv), st);
  }
  await age(id, 40 * DAY);
  // 第 2 版（文案改了，块不变）：发布前冻结第 1 版
  await editPage(id, PAGE_NAME, ORDER, { cta: { text: "¥99 で 7 日間" } });
  await ok(`/landing-pages/${id}/publish`, "POST", { domainId: d, path: "/" });
  await drain();
  await age(id, 20 * DAY);
  setSwitch(false);
  for (const [dev, pv] of [["pc", 900], ["phone", 2600]]) {
    // 第 2 版：中段 CTA 流失比上一版高 12 个百分点；常见问题样本少
    const rows = { hero: [1, 0.13, 9], pain: [0.84, 0.09, 5.5], proof: [0.73, 0.07, 11], cta: [0.62, 0.24, 4.2], voice: [0.43, 0.07, 6], close: [0.31, 0.31, 7] };
    for (const [k, [ir, er, st]] of Object.entries(rows)) data(dev, k, Math.round(ir * pv), Math.round(er * pv), st);
    data(dev, "faq", 60, 3, 14);
  }
  ptb.pageData.set(`${sid}|${handleUrl(url)}`, { visits: 3400, pv: 3800, visitors: 2910, avgDuration: 41, bounceRate: 0.38, exitRate: 0.52 });
  pages.main = id;
  pages.plan = planId;
  // 没做成页面的企划（对照：构成照原样，什么都不多）
  pages.bare = await newPlan("夏季新品企划（还没做成页面）", ORDER.map((k) => SEC_NAME[k]));
  // 数据包升级等人确认：模拟老工作空间（版本记录 2、有一个来源还是 v2 的写法），人搭过的本体 → 升级进草稿，本体页「待处理」说明
  {
    const { getOntology, saveDraft, writeOntology } = await import("../server/ontology/defs.ts");
    const { publish } = await import("../server/ontology/publish.ts");
    const { upgradePlatformPack } = await import("../server/ontology/default-core.ts");
    const cur = await getOntology(ctx, "core");
    const def = structuredClone(cur.data.published);
    for (const t of def.types) if (t.name === "site_visit_daily") t.sources = t.sources.map((x) => ({ ...x, pack: { ...x.pack, version: "2" } }));
    await saveDraft(ctx, "core", { definition: def, expectedDraftHash: cur.data.draftHash });
    await publish(ctx, "core");
    const a = await getOntology(ctx, "core", { need: "edit" });
    await writeOntology(ctx, a, { settings: { ...a.data.settings, packs: { ptengine: { version: "2", at: 1 } } } });
    const up = await upgradePlatformPack(ctx, "ptengine", "zh");
    check("备数据：人搭过的本体升级数据包进草稿", up.status === "draft", JSON.stringify(up));
  }
}
} else {
  // 真实账号：登录 + 只读导入
  const login = await app.request("/ptengine/login", "POST", { email: REAL_EMAIL, password: REAL_PASSWORD });
  if (!check("真实：测试账号登录、列出档案", login.status === 200 && login.body?.step === "pick" && login.body.profiles.length > 0, scrub(`${login.status} ${login.body?.code ?? ""}`))) process.exit(1);
  const imp = await ok("/ptengine/import", "POST", { ticket: login.body.ticket, sids: login.body.profiles.map((p) => p.sid) });
  // 公共本体先放好 Ptengine 数据包 v3（发布页面之前，免得和官方模块补类型写同一份草稿）
  await publishPack(login.body.profiles[0].sid);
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
  
  const id = await newPage(PAGE_NAME, ids);
  // 当成企划做成的页面：段落 = Ptengine 里的块名（交接时 handoffSource 记下的 { block, name }）
  const planId = await newPlan("真实数据走查企划", ids.map((bid) => SECS[bid].name));
  await casSettings(ctx, id, (cur) => ({ ...cur, plan: { planAssetId: planId, planRev: 1, act: "wireframe", at: Date.now(), digest: "walk", kickoffSha: null, kickoffFor: null, sections: ids.map((bid) => ({ block: bid, name: SECS[bid].name })) } }), { touch: false });
  await recordHandoff(ctx, planId, { pageId: id, planRev: 1, at: Date.now(), act: "wireframe" });
  pages.plan = planId;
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
  // 只读一次：本体的「落地页区块」与企划构成的数字，都和编辑器数据层同一份
  await _resetRateLimitsForTests("ptengine");
  const { blockRecords } = await import("../server/landing-pages/ontology.ts");
  const { planSectionMetrics } = await import("../server/plans/handoff.ts");
  const BMm = await import("../server/landing-pages/block-metrics.ts");
  const recs = (await blockRecords(ctx, { pageId: id })).records.filter((r) => r.device === "pc");
  const ed = await BMm.blockMetrics(ctx, id, { device: "pc" });
  const same = recs.length > 0 && recs.every((r) => {
    const b = ed.blocks.find((x) => x.id === r.block_id);
    return b && (b.metrics ? r.exit_rate === Math.round(b.metrics.exitRate * 1000) / 10 && r.impressions === b.metrics.impressions : r.exit_rate === null);
  });
  check("真实：本体「落地页区块」（PC）与编辑器数据层逐块一致", same, JSON.stringify(recs.slice(0, 2).map((r) => [r.position, r.status, r.exit_rate, r.impressions])));
  console.log("真实：落地页区块", recs.length, "块，有数", recs.filter((r) => r.status === "ok" || r.status === "low_sample").length);
  const sm = await planSectionMetrics(ctx, planId);
  check("真实：企划构成的上线数据有数（段落对上区块）", !!sm && sm.sections.length > 0, JSON.stringify(sm && { device: sm.device, range: sm.range.kind, n: sm.sections.length }));
  if (sm) {
    const edm = await BMm.blockMetrics(ctx, id, { device: sm.device, ...(sm.range.kind === "custom" ? { range: "custom", from: sm.range.from, to: sm.range.to } : {}) });
    check("真实：构成旁的数字与编辑器数据层（同一设备、同一段日期）一致", sm.sections.every((x) => { const b = edm.blocks.find((y) => y.id === x.blockId); return (b?.metrics?.impressionRate ?? null) === x.impressionRate && (b?.metrics?.avgStaySec ?? null) === x.avgStaySec; }), "");
    pages.realRange = sm.range;
  }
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
const wantPort = Number(process.env.T17_PORT || 3128);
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
    CF_PUBLISH_URL_TEMPLATE: "https://{name}.apps.kumi-t17.dev/",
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
  if (REAL) await realUi();
  else if (MODEL) await modelUi();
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
// ---------------------------------------------------------------- 浏览器
async function openPlan(page, id) {
  await page.goto(`${BASE}/#/plans/${id}/outline`);
  await page.waitForSelector("[data-outline-board]", { timeout: 60_000 });
  await sleep(900);
}
/** 几何：每张卡上的数字在标题上面一行（不和标题同一行、不挤标题），不超出卡片；标题宽 = 标题那一栏的宽 */
async function cardGeometry(page) {
  return page.evaluate(() =>
    [...document.querySelectorAll("[data-outline-section]")].map((li) => {
      const card = li.querySelector("article").getBoundingClientRect();
      const chip = li.querySelector("[data-section-metric]")?.getBoundingClientRect() ?? null;
      const titleBox = li.querySelector("header .text-heading.font-medium");
      const title = titleBox.getBoundingClientRect();
      const col = titleBox.parentElement.getBoundingClientRect();
      const chipText = li.querySelector("[data-section-metric] .truncate");
      return {
        name: li.getAttribute("data-outline-section"),
        chip: chip && { top: chip.top, bottom: chip.bottom, left: chip.left, right: chip.right },
        title: { top: title.top, width: title.width },
        colWidth: col.width,
        cardRight: card.right,
        cardLeft: card.left,
        chipClipped: chipText ? chipText.scrollWidth > chipText.clientWidth + 1 : false,
      };
    }),
  );
}
async function fakeUi() {
  for (const [w, h] of [[1440, 900], [1280, 800]]) {
    const { c, page } = await openCtx(w, h);
    // 1. 没有上线数据的企划：和现在一样（没有出处行、没有数字）
    await openPlan(page, pages.bare);
    const bare = await page.evaluate(() => ({ live: !!document.querySelector("[data-outline-live]"), chips: document.querySelectorAll("[data-section-metric]").length, cards: document.querySelectorAll("[data-outline-section]").length }));
    check(`${w}：没做成页面的企划构成照原样（没有出处行、没有数字）`, !bare.live && bare.chips === 0 && bare.cards === 7, JSON.stringify(bare));
    await page.evaluate(() => document.querySelector("[data-outline-count]")?.scrollIntoView({ block: "start" }));
    await sleep(300);
    await shot(page, `${w}-01-plan-no-live-data`);
    // 2. 做成页面并上线的企划：出处行 + 每段数字
    await openPlan(page, pages.plan);
    await page.waitForSelector("[data-outline-live]", { timeout: 30_000 });
    const src = await page.textContent("[data-outline-live-source]");
    check(`${w}：出处行写哪一页第几版、近 14 天、设备`, /^上线数据 · 落地页「CICA 修护精华 · 试用装」第 2 版 · 近 14 天 · 手机$/.test(src.trim()), src);
    const chips = await page.$$eval("[data-section-metric]", (xs) => xs.map((x) => ({ id: x.getAttribute("data-section-metric"), text: x.textContent.trim(), label: x.getAttribute("aria-label") })));
    check(`${w}：每段旁都有对应区块的数字（7 段）`, chips.length === 7, JSON.stringify(chips));
    const cta = chips.find((x) => x.id === "cta");
    check(`${w}：中段 CTA 是「曝光 62% · 停留 4.2 秒」`, cta?.text === "曝光 62% · 停留 4.2 秒", JSON.stringify(cta));
    const faq = chips.find((x) => x.id === "faq");
    check(`${w}：常见问题注明样本不足`, /样本不足/.test(faq?.text ?? ""), JSON.stringify(faq));
    check(`${w}：读屏说法完整（第几块、曝光率、平均停留、去编辑器）`, /^页面第 4 块：曝光率 62%，平均停留 4\.2 秒。在编辑器里看这一块$/.test(cta?.label ?? ""), cta?.label);
    const g = await cardGeometry(page);
    const bad = g.filter((x) => !x.chip || x.chip.bottom > x.title.top + 1 || x.chip.right > x.cardRight + 0.5 || x.chipClipped || x.title.width < x.colWidth - 1);
    check(`${w}：数字在标题上面一行，不挤标题、不超出卡片、不截断`, bad.length === 0, JSON.stringify(bad.slice(0, 2)));
    await page.evaluate(() => document.querySelector("[data-outline-count]")?.scrollIntoView({ block: "start" }));
    await sleep(300);
    await shot(page, `${w}-02-plan-live-data`);
    // 键盘：数字可 Tab 聚焦、有焦点环
    await page.focus('[data-section-metric="cta"]');
    const ring = await page.evaluate(() => getComputedStyle(document.activeElement).boxShadow);
    check(`${w}：数字能键盘聚焦并有焦点环`, ring && ring !== "none", ring);
    if (w === 1440) await page.locator('[data-outline-section="中段 · ¥99 试用"]').screenshot({ path: join(OUT, `${w}-02b-card-focus.png`) });
    // 3. 点数字 → 编辑器数据层定位到那一块，数字一致
    await page.click('[data-section-metric="cta"]');
    await page.waitForSelector("[data-lp-data-lane]", { timeout: 60_000 });
    await page.waitForSelector('[data-lp-data-bar="cta"]', { timeout: 30_000 });
    await page.waitForFunction(() => location.hash.endsWith("/edit/data"), null, { timeout: 20_000 });
    await sleep(1500);
    const ed = await page.evaluate(() => ({
      hash: location.hash,
      focus: document.querySelector('[data-lp-focus][aria-checked="true"]')?.getAttribute("data-lp-focus"),
      bar: document.querySelector('[data-lp-data-bar="cta"]')?.textContent ?? "",
      range: document.querySelector("[data-lp-data-range]")?.textContent ?? "",
      current: document.querySelector('[data-lp-data-bar][aria-current="true"]')?.getAttribute("data-lp-data-bar") ?? null,
      inView: (() => {
        const b = document.querySelector('[data-lp-data-bar="cta"]')?.getBoundingClientRect();
        const m = document.querySelector("[data-lp-canvas-mount]")?.getBoundingClientRect();
        return !!b && !!m && b.top >= m.top && b.bottom <= m.bottom;
      })(),
      toolbar: document.querySelector("[data-lp-slot-toolbar]")?.textContent ?? "",
    }));
    check(`${w}：编辑器打开数据层、地址去掉定位参数、切到手机帧`, ed.hash.endsWith("/edit/data") && ed.focus === "mobile", JSON.stringify(ed));
    check(`${w}：数据层按同一段日期取数（自定义 14 天）`, /\d{2}-\d{2}/.test(ed.range) && !/上线以来/.test(ed.range), ed.range);
    check(`${w}：定位到中段 CTA（选中那一块、带进视野）`, ed.current === "cta" && ed.inView, JSON.stringify({ current: ed.current, inView: ed.inView }));
    check(`${w}：数据条上的数字和构成旁的一致`, /62%/.test(ed.bar) && /4\.2/.test(ed.bar), ed.bar);
    await shot(page, `${w}-03-editor-located`);
    // 4. 发布页「这页在本体里」：区块指标已接上 7 个区块
    await page.goto(`${BASE}/#/landing-pages/${pages.main}/publish`);
    await page.waitForSelector("[data-lp-onto-blocks]", { timeout: 30_000 });
    const row = await page.evaluate(() => document.querySelector("[data-lp-onto-blocks]")?.closest("[data-lp-ontology]")?.textContent ?? "");
    check(`${w}：发布页本体区写「区块指标：已接上 7 个区块」`, /区块指标/.test(row) && /已接上 7 个区块/.test(row), row.slice(0, 300));
    await page.locator("[data-lp-onto-blocks]").scrollIntoViewIfNeeded();
    await sleep(300);
    await shot(page, `${w}-04-publish-ontology`);
    // 「在本体里看」带这页的筛选；「建一条提醒」把条件预填进首页输入框（不自动发送）
    if (w === 1440) {
      await page.click("[data-lp-onto-blocks]");
      await page.waitForFunction(() => location.hash.includes("eq=page_id"), null, { timeout: 15_000 });
      await page.waitForFunction(() => document.body.textContent.includes("#4 中段"), null, { timeout: 60_000 }).catch(() => {});
      const f = await page.evaluate(() => ({ chip: document.body.textContent.includes("落地页编号"), rows: document.body.textContent.includes("CICA 修护精华 · 试用装 · #1") }));
      check("在本体里看：带这页的筛选（落地页编号 等于 这页）", f.chip && f.rows, JSON.stringify(f));
      await shot(page, `${w}-04b-ontology-filtered`);
      await page.goto(`${BASE}/#/landing-pages/${pages.main}/publish`);
      await page.waitForSelector("[data-lp-onto-blocks-rule]", { timeout: 30_000 });
      await page.click("[data-lp-onto-blocks-rule]");
      const box = await page.waitForSelector("textarea", { timeout: 20_000 });
      await sleep(600);
      const v = await box.inputValue();
      check("建一条提醒：预填的是业务人员看得懂的一句话（没有技术条件串）", v === "落地页「CICA 修护精华 · 试用装」任何区块的流失率比上一版高出达到或超过 10 个百分点（且这一版曝光达到或超过 100 次）时提醒我", v.slice(0, 200));
      await shot(page, `${w}-04c-rule-prefill`);
    }
    if (w === 1440) {
      // 5. 本体里的「落地页区块」
      await page.goto(`${BASE}/#/ontology/core?tab=objects&type=landing_page_block`);
      await page.waitForFunction(() => document.body.textContent.includes("#4 中段"), null, { timeout: 60_000 }).catch(() => {});
      await sleep(800);
      const has = await page.evaluate(() => document.body.textContent.includes("CICA 修护精华 · 试用装 · #4 中段 · ¥99 试用"));
      check("本体对象页能看到「落地页区块」（标题是 落地页 · #第几块 区块名）", has, "");
      await shot(page, `${w}-05-ontology-blocks`);
      // 6. 存回本体：数据洞察
      await openPlan(page, pages.plan);
      await page.waitForSelector("[data-outline-live-save]", { timeout: 30_000 });
      await page.click("[data-outline-live-save]");
      const toast = await page.waitForSelector("[data-sonner-toast]", { timeout: 15_000 }).then((x) => x.textContent());
      check("存回本体：记成「市场与受众洞察」7 条", /已存回本体「市场与受众洞察」：新增 7 条/.test(toast ?? ""), toast);
      await shot(page, `${w}-06-saved-insights`);
      // 口径直接写出来
      check("出处行下写着曝光 / 停留的口径（不只在悬停提示里）", /曝光：打开页面的人里/.test((await page.textContent("[data-outline-live-defs]")) ?? ""), "");
      // 本体页「待处理」：数据包升级说明
      await page.goto(`${BASE}/#/ontology/core?open=pending`);
      const note = await page.waitForSelector("[data-ontology-pack-upgrade]", { timeout: 30_000 }).then((x) => x.textContent()).catch(() => "");
      check("本体页说明「Ptengine 数据包已升级（v2 → v3），新增 N 项待确认」", /Ptengine 数据包已升级（v2 → v3），新增 \d+ 项待确认/.test(note ?? ""), note);
      await page.locator("[data-ontology-pack-upgrade]").scrollIntoViewIfNeeded().catch(() => {});
      await shot(page, `${w}-08-pack-upgrade-pending`);
      // 企划之后改了段落名：出处行写「N 段已改名，对不上区块」
      const pr = await page.evaluate(async (id) => (await fetch(`/api/plans/${id}`)).json(), pages.plan);
      const outline = { ...pr.draft.outline, sections: pr.draft.outline.sections.map((x, i) => (i === 1 ? { ...x, name: `${x.name}（改）` } : x)) };
      await page.evaluate(async ([id, rev, o]) => fetch(`/api/plans/${id}/draft`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ baseRev: rev, outline: o }) }), [pages.plan, pr.draftRev, outline]);
      await openPlan(page, pages.plan);
      const ren = await page.waitForSelector("[data-outline-live-renamed]", { timeout: 20_000 }).then((x) => x.textContent()).catch(() => "");
      check("段落改名后出处行写「1 段已改名，对不上区块」", /1 段已改名，对不上区块/.test(ren ?? ""), ren);
      await page.evaluate(() => document.querySelector("[data-outline-count]")?.scrollIntoView({ block: "start" }));
      await sleep(300);
      await shot(page, `${w}-09-plan-renamed`);
      // 改回去（后面的宽度、语言还要用原来的段落名）
      const pr2 = await page.evaluate(async (id) => (await fetch(`/api/plans/${id}`)).json(), pages.plan);
      await page.evaluate(async ([id, rev, o]) => fetch(`/api/plans/${id}/draft`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ baseRev: rev, outline: o }) }), [pages.plan, pr2.draftRev, pr.draft.outline]);
    }
    await c.close();
  }
  // 英文 / 日文界面
  for (const [loc, w] of [["en-US", 1440], ["ja-JP", 1280]]) {
    const { c, page } = await openCtx(w, w === 1440 ? 900 : 800, loc);
    await openPlan(page, pages.plan);
    await page.waitForSelector("[data-outline-live]", { timeout: 30_000 });
    const src = await page.textContent("[data-outline-live-source]");
    const chip = await page.textContent('[data-section-metric="cta"]');
    const re = loc === "en-US" ? { s: /^Live data · Landing page "CICA 修护精华 · 试用装" v2 · Last 14 days · Mobile$/, c: /^Seen 62% · Time 4\.2/ } : { s: /^公開後データ · ランディングページ「CICA 修护精华 · 试用装」第\s2\s版 · 直近\s14\s日 · スマートフォン$/, c: /^到達 62% · 滞在 4\.2/ };
    check(`${loc}：出处行与数字`, re.s.test(src.trim()) && re.c.test(chip.trim()), `${src} | ${chip}`);
    const g = await cardGeometry(page);
    const bad = g.filter((x) => !x.chip || x.chip.bottom > x.title.top + 1 || x.chip.right > x.cardRight + 0.5 || x.chipClipped);
    check(`${loc}：数字不挤标题、不截断`, bad.length === 0, JSON.stringify(bad.slice(0, 2)));
    await page.evaluate(() => document.querySelector("[data-outline-count]")?.scrollIntoView({ block: "start" }));
    await sleep(300);
    await shot(page, `${w}-07-plan-live-${loc.slice(0, 2)}`);
    await c.close();
  }
}

/** 真实账号：只看企划构成（数字来自测试账号的真实区块数据）与点进编辑器 */
async function realUi() {
  const { c, page } = await openCtx(1440, 900);
  await openPlan(page, pages.plan);
  const live = await page.waitForSelector("[data-outline-live]", { timeout: 60_000 }).then(() => true, () => false);
  check("真实：企划构成显示上线数据", live, "");
  const g = await cardGeometry(page);
  check("真实：数字不挤标题、不截断", g.filter((x) => x.chip && (x.chip.bottom > x.title.top + 1 || x.chipClipped)).length === 0, "");
  await shot(page, "real-1440-plan-live-data");
  await c.close();
}

/** 真实模型：发布页「建一条提醒」→ 预填的一句话 → 发送 → Kumi 用 create_rule 出确认卡：句子可读、条件表达式只在技术细节里且正确 */
async function modelUi() {
  const { c, page } = await openCtx(1440, 900);
  await page.goto(`${BASE}/#/landing-pages/${pages.main}/publish`);
  await page.waitForSelector("[data-lp-onto-blocks-rule]", { timeout: 30_000 });
  await page.click("[data-lp-onto-blocks-rule]");
  const box = await page.waitForSelector("textarea", { timeout: 20_000 });
  await sleep(600);
  const v = await box.inputValue();
  check("真实模型：预填的是一句业务话", !/metric\(/.test(v) && /达到或超过 10 个百分点/.test(v), v);
  await page.click('button[aria-label="发送"]');
  const card = await page.waitForSelector("[data-ontology-rule-preview]", { timeout: 300_000 }).catch(() => null);
  if (!check("真实模型：Kumi 出了建规则的确认卡", !!card, await page.evaluate(() => document.querySelector("main")?.textContent?.slice(-600) ?? ""))) return;
  await sleep(800);
  const sentence = (await page.textContent("[data-rule-sentence]")) ?? "";
  check("真实模型：确认卡上是可读的句子（不露条件表达式）", sentence.length > 0 && !/metric\(|&&|block_exit_rate_change/.test(sentence), sentence);
  await page.click("[data-rule-tech] summary");
  const where = (await page.textContent("[data-rule-tech-where]")) ?? "";
  check(
    "真实模型：技术细节里的条件正确（比上一版高出达到或超过 10 个百分点（>=）、曝光达到或超过 100、只看这一页）",
    /^(?:[a-z_]+\.)?landing_page_block:/.test(where) && /(?:metric\(\s*['"](?:[a-z_]+\.)?block_exit_rate_change['"]\s*\)|\bexit_rate_change)\s*>=\s*10\b/.test(where) && /impressions\s*>=\s*100\b/.test(where) && (where.includes(`"${pages.main}"`) || where.includes(`'${pages.main}'`) || where.includes("CICA 修护精华 · 试用装")),
    where,
  );
  // 条件真的能成立：第 2 版的中段 CTA（PC、手机）比上一版高 12 个百分点，卡上「现在符合的」写着它
  const current = (await page.textContent("[data-rule-current]").catch(() => "")) ?? "";
  check("真实模型：确认卡上「现在符合的」就是中段 CTA（条件确实成立）", /中段/.test(current) && !/没有符合/.test(current), current);
  await page.locator("[data-ontology-rule-preview]").scrollIntoViewIfNeeded();
  await shot(page, "model-1440-rule-card");
  await c.close();
}
