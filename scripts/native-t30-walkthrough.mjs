// 站内触达的界面走查（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 30；设计 §9.4、§9.5、§9.7–§9.9、§9.15；静态稿 p5-01 / p5-02 / p5-04 / p5-07）。
// 假 Ptengine 后端（档案、分群、套餐、投放记录）+ 假 Cloudflare（本地边缘）+ 临时 pg 库与对象存储 + 脚本化的假模型（生成草稿、画像推荐人群）；
// 生产构建起在独立端口（默认 3218），只按自己的 PID 停；不调用任何真实 Ptengine 接口。
// 走：原主线（还没有档案时资产库、企划画像卡与原来一样，落地页「优化」页签照常有「站内触达」；「新建」菜单多一项）→ 资产库空状态三个起点 → 新建对话框（从本体人群：档案、人群、投到哪、生成中、做好打开编辑页；
//     一句话 + 客户站：检测打不开、生成失败重试；取消后关掉移到回收站）→ 编辑页「创意 | 投放」两宽 → 投放页签（改了就存、撤销、采用建议、换人群：画像 AI 推荐并关联、
//     客户站检测、套餐不含按人群投放、冲突提示、投放中改动先留在本地 → 更新投放卡）→ 资产库专用列两宽、行菜单、档案筛选、需要重新连接横幅 →
//     各处入口（本体人群抽屉、企划画像卡菜单与批量、落地页「优化」页签与 A/B 测试并排的「站内触达」、档案详情一行）→ 英文界面。
// 用法：在只含本任务改动的干净树里生产构建到 .superpowers/t30-dist（vite build --outDir ../t30-dist/client；esbuild server/index.ts → ../t30-dist/server.js），
//   再 node --import tsx scripts/native-t30-walkthrough.mjs。环境变量：T30_OUT（默认 ~/Downloads/kumi-mockups/ptengine-native/impl-t30）、T30_PORT（默认 3218）、T30_DIST、CHROME_PATH、T30_PG。
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import pg from "pg";
import { chromium } from "playwright-core";
import { walkthroughEnv } from "./walkthrough-env.mjs";

// 默认：在仓库根目录跑用 .superpowers/t30-dist；在干净树（.superpowers/t30-clean）里跑用 ../t30-dist
const DIST = process.env.T30_DIST || (existsSync(".superpowers/t30-dist/server.js") ? ".superpowers/t30-dist" : "../t30-dist");
if (!existsSync(join(DIST, "server.js"))) throw new Error("先生产构建到 " + DIST);
const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const OUT = process.env.T30_OUT || join(homedir(), "Downloads/kumi-mockups/ptengine-native/impl-t30");
mkdirSync(OUT, { recursive: true });
const PG_ADMIN = process.env.T30_PG || "postgres://postgres:postgres@127.0.0.1:5433/postgres";
const tmp = mkdtempSync(join(tmpdir(), "kumi-t30-"));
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
const DB = `kumi_t30w_${randomBytes(3).toString("hex")}`;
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
const s3 = await startFakeS3("kumi-t30-walk");
const KEY = testEncryptionKey();
const dnsFile = join(tmp, "dns.json");
writeFileSync(dnsFile, "{}");
const CF = { token: "t30-token", accountId: "acc-t30", namespace: "ns-t30", zoneId: "zone-t30", kvNamespace: "kv-t30" };
const TARGET = "domains.kumi-t30.dev";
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
  CF_PUBLISH_URL_TEMPLATE: "https://{name}.apps.kumi-t30.dev/",
  CF_SAAS_ZONE_ID: CF.zoneId,
  CF_SAAS_CNAME_TARGET: TARGET,
  CF_EDGE_KV_NAMESPACE_ID: CF.kvNamespace,
  KUMI_FAKE_DNS_FILE: dnsFile,
  PTENGINE_TRACKING_JS_HOST: "https://js.ptengine.example",
  PTENGINE_ONSITE_WRITE: "on",
});
const { startFakeCloudflare } = await import("../tests/helpers/fake-cloudflare.ts");
const { startFakeBackend } = await import("../tests/helpers/fake-ptengine-backend.ts");
const cf = await startFakeCloudflare({ ...CF, activateAfterMs: 3_600_000, hostnameMode: "auto" });
process.env.CF_API_BASE = cf.base;
const ptb = await startFakeBackend();
process.env.PTENGINE_BACKEND_URL = ptb.url;

// 假模型：生成草稿（按素材引用真实 id；slow 时慢一点好截「生成中」，failNext 时回 503）、画像推荐人群（挑第一个分群）
const { startScriptedModel, startApp } = await import("../tests/helpers/scripted-model.ts");
const model = await startScriptedModel();
const knob = { slow: 0, failNext: 0 };
const chat = { ids: [] };
model.setScript("t30", (i) => {
  // 对话里的 Agent（确认卡截图）：先加载技能，再对批量那几条调 onsite_publish
  if (/你是 Kumi/.test(i.system)) {
    const steps = [{ name: "load_skill", args: { name: "onsite-messaging" } }, { name: "onsite_publish", args: { ids: chat.ids } }];
    const st = steps[i.toolResults.length];
    return st ? { calls: [{ id: `c${i.toolResults.length}_${randomBytes(3).toString("hex")}`, name: st.name, args: st.args }] } : { text: "卡在上面，你确认后才会投放。" };
  }
  const en = /Write (the reason )?in English/.test(i.lastUser);
  if (/You write on-site messages/.test(i.system)) {
    if (knob.failNext > 0) {
      knob.failNext--;
      return { httpError: 503, text: "" };
    }
    // 假模型也按这一条的素材写：人群 / 画像名进标题与依据，有表单时嵌表单（与真实模型的形状一致，截图不误导）
    const blocks = [...i.lastUser.matchAll(/- id: (\S+)\n\s+kind: (\w+)\n\s+title: ([^\n]*)([\s\S]*?)(?=\n- id: |$)/g)].map((m) => ({ id: m[1], kind: m[2], title: m[3].trim(), citable: !/not citable/.test(m[4]) }));
    const persona = blocks.find((b) => b.kind === "persona");
    const seg = blocks.find((b) => b.kind === "segment" && b.citable);
    const form = blocks.find((b) => b.kind === "form");
    const page = blocks.find((b) => b.kind === "page");
    const sticky = /Form: sticky bar/.test(i.lastUser);
    const who = persona?.title ?? seg?.title ?? (en ? "first-time visitors" : "第一次来的访客");
    const asks = !sticky && !!form;
    const headline = sticky ? (en ? "Free shipping on your first trial kit" : "首次领取试用装免运费") : persona ? (en ? `${persona.title}: try it for 7 days first` : `${persona.title}？先试用 7 天`) : en ? "Your trial kit is waiting" : "这一批试用装，留给还在犹豫的你";
    return {
      delayMs: knob.slow,
      text: JSON.stringify({
        headline,
        body: sticky ? "" : asks ? (en ? "Leave your email and we'll send the trial kit." : "留个邮箱，我们把 7 天试用装寄给你。") : en ? "See if it suits your skin before you decide." : "先用 7 天，看适不适合你的皮肤再决定。",
        cta: sticky ? (en ? "Claim" : "去领取") : en ? "Get the trial kit" : "领取试用装",
        dismiss: en ? "Not now" : "先不用，谢谢",
        asks_contact: asks,
        form: asks ? form.id : null,
        rules: { start: { kind: "exit_intent", mobileSeconds: 15 }, frequency: "per_visit", device: "all", placement: sticky ? "top" : "center" },
        basis: en ? `${who} on ${page?.title ?? "this page"} come back without claiming; a nudge when they are about to leave fits.` : `「${who}」在「${page?.title ?? "这一页"}」回访多、领取少，离开前提醒一次最合适。`,
        evidence: blocks.filter((b) => b.citable && b.kind !== "form").map((b) => b.id).slice(0, 2),
      }),
    };
  }
  if (/You read one sentence a DTC marketer wrote/.test(i.system)) {
    const meta = /id=(\S+) \| Meta 广告新访客/.exec(i.lastUser)?.[1];
    const bar = /顶部条|top bar|bar/i.test(i.lastUser);
    return { text: JSON.stringify(meta && /Meta/.test(i.lastUser.split("Segments of this site")[0]) ? { segment: meta, conditions: null, form: bar ? "sticky_bar" : "popup", placement: bar ? "top" : "center", reason: en ? "First-time visitors from Meta ads." : "首次通过 Meta 广告来的访客。" } : { segment: null, conditions: [{ field: "visitor", is: "new" }, { field: "source", op: "is", values: ["ad"] }], form: bar ? "sticky_bar" : "popup", placement: bar ? "top" : "center", reason: en ? "First-time visitors from ads." : "第一次从广告进来的访客。" }) };
  }
  if (/You match a marketing persona/.test(i.system)) {
    const persona = /Persona: ([^\n]*)/.exec(i.lastUser)?.[1] ?? "";
    const m = /\d+\. id=(\S+) \| ([^|\n]*)/.exec(i.lastUser);
    return { text: JSON.stringify({ segments: m ? [{ id: m[1], reason: `画像「${persona}」的要完成的任务和「${m[2].trim()}」这群人的来访行为最接近` }] : [], conditions: { conditions: [{ field: "visitor", is: "returning" }], reason: `画像「${persona}」多是回访后再决定` } }) };
  }
  return { text: "好的。" };
});

const { setupTestDb } = await import("../tests/helpers/db.ts");
await setupTestDb("t30-walk");
await import("../server/assets/hooks");
const app = await startApp();
{
  const r = await app.request("/resources", "POST", { kind: "provider", name: "走查模型", data: { protocol: "openai", baseUrl: model.base, model: "t30", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
  if (r.status !== 201) throw new Error("建模型连接失败 " + r.status);
}
const { repo } = await import("../server/db/data-source.ts");
const { Memberships, Domains, PtengineProfiles, Users, Assets, OnsiteMessages } = await import("../server/db/entities.ts");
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
  if (r.status !== 200 && r.status !== 201) throw new Error(`${method} ${path} → ${r.status} ${r.text.slice(0, 300)}`);
  return r.body;
};
const dns = {};
async function activeDomain(host) {
  const r = await ok("/domains", "POST", { host });
  dns[`_kumi-verify.${host}`] = { txt: [verifyValue(ws, host)] };
  dns[host] = { cname: TARGET };
  writeFileSync(dnsFile, JSON.stringify(dns));
  await S.runCheck(ws, r.id);
  cf.setHostname(host, { status: "active", sslStatus: "active" });
  await S.runCheck(ws, r.id);
  return r.id;
}
async function profile(name, domains, area = "JP") {
  const sid = `t30${randomBytes(3).toString("hex")}`;
  ptb.profiles.push({ sid, name, area, domain: domains.join(","), primaryDomain: domains[0] ?? "", timeZone: area === "EN" ? "Europe/London" : "Asia/Tokyo" });
  ptb.accounts.find((a) => a.aid === "aid-ops").profiles.push(sid);
  const nowSec = Math.floor(Date.now() / 1000);
  const token = ptb.sign("aid-ops", nowSec, nowSec + 30 * 86400);
  const prof = await createAsset(ctx, "ptengine_profile", name, { sid, area, status: "connected", domains });
  const t = Date.now();
  await repo(PtengineProfiles).insert({
    id: prof.id, workspaceId: ws, sid, area, accountId: "aid-ops", accountUid: "uid-ops", accountEmail: "ops@kumi.example", timeZone: area === "EN" ? "Europe/London" : "Asia/Tokyo",
    domains: JSON.stringify(domains), status: "connected", statusReason: null, secret: encrypt(token), tokenVer: 1, tokenIssuedAt: t, tokenExpiresAt: t + 30 * 86_400_000,
    renewingUntil: null, importedBy: ownerId, importedAt: t, connectedBy: ownerId, connectedAt: t, updatedAt: t, v5Status: "not_enabled", v5CheckedAt: t,
  });
  return { id: prof.id, sid };
}
const PAGE = (title) =>
  `<!DOCTYPE html><html lang="zh"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="lpx-format" content="4"><title>${title}</title>` +
  `<style type="text/tailwindcss" data-pt-id="theme">@theme { }</style></head><body data-pt-id="root">` +
  `<section data-pt-id="hero" data-pt-name="首屏" class="py-24 px-6 bg-[#f6e9c8]"><div data-pt-type="container" data-pt-id="hero-c" class="mx-auto max-w-[960px] flex flex-col gap-3"><h2 data-pt-type="text" data-pt-id="hero-t" class="text-[32px] font-bold text-[#041d47]">${title}</h2><p data-pt-type="text" data-pt-id="hero-p" class="text-[16px] text-[#555555]">香料为零的 CICA 92%，换季泛红也能用。</p><a data-pt-type="button" data-pt-id="hero-cta" href="#proof" class="inline-block rounded-full bg-[#041d47] px-6 py-3 text-white">领取 7 天试用装</a></div></section>` +
  `<section data-pt-id="proof" data-pt-name="成分证据" class="py-20 px-6"><div data-pt-type="container" data-pt-id="proof-c" class="mx-auto max-w-[960px]"><h2 data-pt-type="text" data-pt-id="proof-t" class="text-[24px] font-bold text-[#041d47]">与皮肤科医生共同开发</h2></div></section></body></html>`;

// ---------------------------------------------------------------- 备数据：先没有档案（原主线对比），之后再导入
const domId = await activeDomain("lp.cica-onsite.com");
const pageR = await ok("/landing-pages", "POST", { name: "CICA 修护精华 · 试用装" });
await ok(`/landing-pages/${pageR.id}/draft`, "PUT", { baseRev: pageR.draftRev, source: PAGE("CICA 修护精华 · 7 天试用装") });
await ok(`/landing-pages/${pageR.id}/publish`, "POST", { domainId: domId, path: "/trial" });
const page2 = await ok("/landing-pages", "POST", { name: "春季保湿乳" });
const formR = await ok("/forms", "POST", { name: "试用装领取", template: "lead_capture" });
await ok(`/forms/${formR.id}/publish`, "POST", {});
const planR = await ok("/plans", "POST", { name: "CICA 秋季投放" });
const point = (key, bullet, details) => ({ key, bullet, point: details, details });
await ok(`/plans/${planR.id}/draft`, "PUT", {
  baseRev: planR.draftRev,
  messaging: {
    personas: [
      { name: "换季敏感", analysis: [point("situation", "要完成的任务", "换季时想要不刺激、马上能用的修护")] },
      { name: "春季干燥", analysis: [point("situation", "要完成的任务", "天一干就紧绷，想要一用就润的")] },
      { name: "成分党", analysis: [point("situation", "要完成的任务", "想先看懂成分和检测再决定")] },
    ],
  },
});
const { kumiAgentId } = await import("../server/engine/kumi.ts");
await kumiAgentId(ctx);
await app.addMember("editor");
const editorId = (await repo(Memberships).find({ where: { workspaceId: ws, role: "editor" } }))[0].userId;
await repo(Users).update({ id: editorId }, { name: "Ken" });

/** 导入档案（原主线对比之后，在服务跑着时由本进程写库） */
let uk, jp, segs;
async function importProfiles() {
  uk = await profile("英国站", ["shop.cica-uk.com", "lp.cica-onsite.com"], "EN");
  jp = await profile("日本站", ["shop.cica-jp.com"]);
  await repo(Domains).update({ id: domId }, { profileAssetId: uk.id, ptengineReg: "covered" });
  ptb.userGroups.set(uk.sid, [
    { id: "ug-sens", name: "换季敏感 · 回访未领取", description: "来过 ≥ 2 次 · 看过 CICA 试用装 · 没提交领取表单" },
    { id: "ug-member", name: "会员", description: "已登录 · 有购买" },
    { id: "ug-meta", name: "Meta 广告新访客", description: "首次访问 · utm_source = meta" },
  ]);
  ptb.userGroups.set(jp.sid, [{ id: "ug-jp", name: "日本 · 新访客", description: "首次访问" }]);
  // 日本站的套餐不含按人群投放（读套餐有 10 分钟缓存：导入时就定好）
  ptb.packages.set(jp.sid, { useCampaignUserGroupAndSession: false });
}
/** 公共本体发布「人群」类型（只发这一类）并把两个档案的分群同步进来 */
async function publishAudienceType() {
  const { getOntology, saveDraft, ensureCore } = await import("../server/ontology/defs.ts");
  const { publish: publishOntology } = await import("../server/ontology/publish.ts");
  const { ptenginePack, AUDIENCE_TYPE } = await import("../server/ontology/packs/ptengine.ts");
  await ensureCore(ctx, "zh");
  const frag = ptenginePack.fragment({ integration: "ptengine", settings: { ptengine_profile_id: "seed" }, locale: "zh", timezone: "Europe/London" });
  const only = Object.fromEntries(Object.entries(frag).map(([k, v]) => [k, Array.isArray(v) ? (k === "types" ? v.filter((t) => t.name === AUDIENCE_TYPE) : []) : v]));
  await saveDraft(ctx, "core", { definition: only, expectedDraftHash: (await getOntology(ctx, "core")).data.draftHash });
  await publishOntology(ctx, "core");
  const { listProfileAudiences } = await import("../server/onsite/audience.ts");
  const { _resetRateLimitsForTests } = await import("../server/cluster/ratelimit.ts");
  _resetRateLimitsForTests();
  const a = await listProfileAudiences(ctx, uk.id, "zh");
  await listProfileAudiences(ctx, jp.id, "zh");
  segs = Object.fromEntries(a.items.map((x) => [x.name, x.ref]));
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
const wantPort = Number(process.env.T30_PORT || 3218);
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
    CF_PUBLISH_URL_TEMPLATE: "https://{name}.apps.kumi-t30.dev/",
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
  await sleep(350); // 等对话框、菜单的进场动画结束（不截半透明的残影）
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
async function go(page, hash) {
  if (!page.url().startsWith(BASE)) {
    await page.goto(`${BASE}/#/`);
    await page.waitForFunction(() => !!localStorage.getItem("kumi-workspace"), null, { timeout: 30_000 }).catch(() => {});
  }
  await page.goto(`${BASE}/${hash}`);
  await sleep(700);
}
/** 元素完整在视口里、没有横向溢出；页面本身也没有横向滚动 */
async function fits(page, sel) {
  return page.evaluate((s) => {
    const el = document.querySelector(s);
    if (!el) return { ok: false, why: "没有 " + s };
    const r = el.getBoundingClientRect();
    const inView = r.left >= -0.5 && r.right <= innerWidth + 0.5 && r.top >= -0.5;
    const overflowX = [...el.querySelectorAll("*")].filter((e) => e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflowX === "visible" && e.getBoundingClientRect().right > r.right + 1).map((e) => String(e.className).slice(0, 50));
    const pageX = document.documentElement.scrollWidth > innerWidth + 1;
    return { ok: inView && !overflowX.length && !pageX, rect: r.toJSON(), vw: innerWidth, overflowX, pageX };
  }, sel);
}
/** 两组元素两两不相交（顶栏里的页签与别的按钮） */
async function noOverlap(page, a, b) {
  return page.evaluate(
    ([x, y]) => {
      const A = document.querySelector(x)?.getBoundingClientRect();
      if (!A) return { ok: false, why: "没有 " + x };
      const bad = [...document.querySelectorAll(y)]
        .map((e) => e.getBoundingClientRect())
        .filter((B) => B.width && !(A.right <= B.left || B.right <= A.left || A.bottom <= B.top || B.bottom <= A.top));
      return { ok: !bad.length, bad: bad.map((r) => r.toJSON()) };
    },
    [a, b],
  );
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
/** 新建对话框里「投到哪」选 CICA 那一页 */
async function pickPage(page) {
  await page.click("[data-onsite-new-page]");
  await page.click("[role='option']:has-text('CICA')");
  await sleep(300);
}
function txt(page, sel) {
  return page.evaluate((s) => document.querySelector(s)?.innerText ?? "", sel);
}
function editorId_(page) {
  return /#\/onsite-messages\/([^/?]+)/.exec(page.url())?.[1] ?? null;
}

async function ui() {
  // ── 0. 原主线：还没有档案时，资产库、企划画像卡与原来一样，落地页「优化」页签照常有「站内触达」；「新建」菜单多一项「站内触达…」
  {
    const { c, page } = await openCtx(1440, 900);
    await go(page, "#/assets");
    await page.click("[data-assets-new]");
    await sleep(300);
    const menu = await page.evaluate(() => [...document.querySelectorAll("[role='menuitem']")].map((e) => e.textContent.trim()));
    check("原主线：资产库「新建」菜单原有几项都在，多一项「站内触达…」", ["目录", "设计规范…", "导入 Ptengine 档案…", "站内触达…"].every((x) => menu.includes(x)), menu.join(" | "));
    await shot(page, "1440-00-mainline-new-menu");
    await page.keyboard.press("Escape");
    await go(page, `#/landing-pages/${pageR.id}/publish`);
    await page.waitForSelector("[data-lp-publish-status]", { timeout: 30_000 });
    await sleep(800);
    check("原主线：发布页不再有「站内触达」「A/B 测试」小节（挪到「优化」页签）", !(await page.$("[data-lp-onsite], #lp-onsite")) && !(await page.$("[data-lp-abtest], #lp-abtest")));
    await shot(page, "1440-00-mainline-publish");
    await go(page, `#/landing-pages/${pageR.id}/optimize`);
    await page.waitForSelector("[data-lp-optimize-page] [data-lp-onsite]:not([data-lp-onsite='loading'])", { timeout: 30_000 });
    await sleep(800);
    const st0 = await page.getAttribute("[data-lp-onsite]", "data-lp-onsite");
    check("还没有档案时：「优化」页签照常有「站内触达」（与 A/B 测试并排），这页上还没有时写「这页上还没有站内触达。」", st0 === "none" && !!(await page.$("[data-lp-onsite-empty]")) && !!(await page.$("[data-lp-abtest]")), st0);
    await shot(page, "1440-00-mainline-optimize");
    await go(page, `#/plans/${planR.id}`);
    await page.waitForSelector("[data-plan-card='persona:换季敏感']", { timeout: 30_000 });
    await page.hover("[data-plan-card='persona:换季敏感']");
    await sleep(300);
    check("原主线：还没有档案时，企划画像卡只有「AI 修改」「存回本体」，没有站内触达菜单、没有关联标记", !!(await page.$("[data-plan-card='persona:换季敏感'] [data-card-refine]")) && !(await page.$("[data-onsite-persona-menu]")) && !(await page.$("[data-persona-audience]")));
    await shot(page, "1440-00-mainline-persona");
    await c.close();
  }
  await importProfiles();

  // ── 1. 资产库「类型：站内触达」空状态：三个起点直接打开新建对话框并预选（两宽）
  for (const [w, h] of [
    [1440, 900],
    [1024, 768],
  ]) {
    const { c, page } = await openCtx(w, h);
    await go(page, "#/assets?kind=onsite_message");
    await page.waitForSelector("[data-onsite-list-empty]", { timeout: 30_000 });
    const empty = await txt(page, "[data-onsite-list-empty]");
    check(`${w}：空状态写场景（对不同的人说不同的话）并给三个起点`, /对不同的人，说不同的话/.test(empty) && (await page.$$("[data-onsite-empty-start]")).length === 3, empty);
    const f = await fits(page, "[data-onsite-list-empty]");
    check(`${w}：空状态完整、没有横向溢出`, f.ok, JSON.stringify(f));
    await shot(page, `${w}-01-list-empty`);
    await page.click("[data-onsite-empty-start='persona']");
    await page.waitForSelector("[data-onsite-new]", { timeout: 10_000 });
    await sleep(500);
    const checked = await page.evaluate(() => document.querySelector("[data-onsite-start='persona'] input")?.checked);
    check(`${w}：点「从企划画像」打开对话框、起点已选好、列出企划里的画像`, checked && !!(await page.$("[data-onsite-new-persona='春季干燥']")));
    const fd = await fits(page, "[data-onsite-new]");
    check(`${w}：新建对话框完整在视口里、没有横向溢出`, fd.ok, JSON.stringify(fd));
    await shot(page, `${w}-01b-new-from-persona`);
    await page.keyboard.press("Escape");
    await sleep(300);
    check(`${w}：Esc 关掉对话框、没有建任何东西`, !(await page.$("[data-onsite-new]")) && (await api(page, "/onsite-messages")).body.items.length === 0);
    await c.close();
  }

  // ── 2. 新建：本体里还没有「人群」类型时如实说明 → 发布后从本体人群 → 投到 Kumi 落地页 → 生成中 → 打开编辑页（名字换成标题）
  let A;
  {
    const { c, page } = await openCtx(1440, 900);
    await go(page, "#/assets?kind=onsite_message");
    await page.click("[data-onsite-new-button]");
    await page.waitForSelector("[data-onsite-new-segments]", { timeout: 10_000 });
    await page.waitForFunction(() => /还在草稿里/.test(document.querySelector("[data-onsite-new-segments]")?.textContent ?? ""), null, { timeout: 20_000 });
    check("本体里的「人群」类型还没发布：起点下写明等发布，不报错；有两个档案时可以选档案", !!(await page.$("[data-onsite-new-profile]")));
    await shot(page, "1440-02a-segments-pending");
    await page.keyboard.press("Escape");
    await publishAudienceType();
    await go(page, "#/assets");
    await go(page, "#/assets?kind=onsite_message");
    await page.click("[data-onsite-new-button]");
    await page.waitForSelector("[data-onsite-new-segments]", { timeout: 10_000 });
    await page.waitForSelector("[data-onsite-new-segment]", { timeout: 20_000 });
    await page.fill("[data-onsite-new-brief]", "对回访但没领取试用装的人，离开时提醒库存不多了，顺便让他留邮箱领取");
    await page.click("[data-onsite-new-segment='换季敏感 · 回访未领取']");
    await pickPage(page);
    await page.waitForSelector("[data-onsite-new-target='ok']", { timeout: 10_000 });
    const st = await txt(page, "[data-onsite-new-target]");
    check("投到 Kumi 落地页：写明在档案「英国站」的域名上、已带追踪代码", /英国站/.test(st), st);
    await shot(page, "1440-02-new-segment");
    knob.slow = 2500;
    await page.click("[data-onsite-new-generate]");
    await page.waitForSelector("[data-onsite-new-working='generate']", { timeout: 10_000 });
    const w = await txt(page, "[data-onsite-new-working]");
    check("生成中：写明 AI 在按哪些写（人群、页面、那句话）、约 20 秒，可以取消", /换季敏感/.test(w) && /CICA/.test(w) && /约 20 秒/.test(w) && !!(await page.$("[data-onsite-new-cancel]")), w);
    await shot(page, "1440-02b-generating");
    await page.waitForURL(/#\/onsite-messages\//, { timeout: 30_000 });
    knob.slow = 0;
    A = editorId_(page);
    const v = (await api(page, `/onsite-messages/${A}`)).body;
    check("做好直接打开编辑页「创意」；名字换成 AI 写的标题；人群是本体人群、投在这一页", v.name === "这一批试用装，留给还在犹豫的你" && v.audience.source === "segment" && v.pageRefs[0] === pageR.id && v.creativeRev === 1, JSON.stringify({ name: v.name, a: v.audience, rev: v.creativeRev }));
    const cr = (await api(page, `/onsite-messages/${A}/creative`)).body;
    check("文案要访客留邮箱时，弹窗里嵌了 Kumi 表单（主按钮换成表单提交）；AI 的出现时机默认已用上，记着之前的设置", /kumi-form/.test(cr.source) && !/data-pt-id="pt-cta"/.test(cr.source) && v.rules.start.kind === "exit_intent" && !!cr.basis?.prev, JSON.stringify({ start: v.rules.start, prev: cr.basis?.prev }));
    await c.close();
  }

  // ── 3. 一句话 + 客户站：检测打不开如实写；生成失败 → 重试；取消 → 关掉移到回收站
  let B;
  {
    const { c, page } = await openCtx(1440, 900);
    await go(page, "#/assets?kind=onsite_message");
    await page.click("[data-onsite-new-button]");
    await page.click("[data-onsite-start='sentence']");
    await page.fill("[data-onsite-new-brief]", "给第一次来的 Meta 广告访客一个免运费的顶部条");
    check("一句话起点不再单独选形式（由 AI 复述、人确认）", !(await page.$("[data-onsite-new] [aria-label='形式']")));
    await page.click("[data-onsite-new] [role='radio']:has-text('客户站网址')");
    await page.fill("[data-onsite-new-url]", "https://shop.cica-uk.com/");
    await page.keyboard.press("Enter");
    await page.waitForSelector("[data-onsite-new-target='unreachable'], [data-onsite-new-target='missing'], [data-onsite-new-target='found']", { timeout: 30_000 });
    const t3 = await txt(page, "[data-onsite-new-target]");
    check("客户站：按采集范围推出档案后抓一次页面；打不开时如实写原因、草稿可以先做", /草稿可以先做|没找到|找到了/.test(t3), t3);
    await shot(page, "1440-03-new-site");
    await page.click("[data-onsite-new-generate]");
    await page.waitForSelector("[data-onsite-new-restatement]", { timeout: 30_000 });
    await sleep(300);
    const rs = await txt(page, "[data-onsite-new-restatement]");
    check("一句话起点先复述理解：人群（本体人群 Meta 广告新访客）、形式·位置（悬浮条 · 顶部）、页面，每项可点改", /Meta 广告新访客/.test(rs) && /悬浮条 · 顶部/.test(rs) && /shop\.cica-uk\.com/.test(rs) && !!(await page.$("[data-onsite-interp-audience='segment']")), rs);
    await shot(page, "1440-03a-restatement");
    // 改一项：形式改成悬浮条 · 底部
    await page.click("[data-onsite-interp-placement]");
    await page.click("[role='menuitem']:has-text('悬浮条 · 底部')");
    await sleep(200);
    check("点「形式」可以改（悬浮条 · 底部）", (await page.getAttribute("[data-onsite-interp-placement]", "data-onsite-interp-placement")) === "sticky_bar:bottom");
    knob.failNext = 1;
    await page.click("[data-onsite-new-confirm]");
    await page.waitForSelector("[data-onsite-new-failed]", { timeout: 30_000 });
    const ft = await txt(page, "[data-onsite-new-failed]");
    check("生成失败：先给人话（模型暂时没有响应，可以重试），技术细节折叠；写的那句话还在，给「重试」「先建空白草稿」", /模型暂时没有响应/.test(ft) && !!(await page.$("[data-onsite-new-failed] details:not([open])")) && !!(await page.$("[data-onsite-new-retry]")) && !!(await page.$("[data-onsite-new-blank]")) && /还在/.test(ft), ft);
    await shot(page, "1440-03b-new-failed");
    await page.click("[data-onsite-new-retry]");
    await page.waitForURL(/#\/onsite-messages\//, { timeout: 30_000 });
    B = editorId_(page);
    const v = (await api(page, `/onsite-messages/${B}`)).body;
    check("重试成功：同一条草稿（没多建），悬浮条 · 底部、客户站网址；人群按确认的理解写进去（本体人群，不是全部访客）", v.form === "sticky_bar" && v.rules.placement === "bottom" && v.audience.source === "segment" && v.siteUrl === "https://shop.cica-uk.com/" && (await api(page, "/onsite-messages")).body.items.length === 2, JSON.stringify({ form: v.form, place: v.rules.placement, a: v.audience, url: v.siteUrl }));
    // 取消：建好的空白草稿在关掉对话框时移到回收站
    await go(page, "#/assets?kind=onsite_message");
    await page.click("[data-onsite-new-button]");
    await page.click("[data-onsite-start='sentence']");
    await page.fill("[data-onsite-new-brief]", "取消走查");
    await pickPage(page);
    knob.slow = 8000;
    await page.click("[data-onsite-new-generate]");
    await page.waitForSelector("[data-onsite-new-confirm]", { timeout: 30_000 });
    await page.click("[data-onsite-new-confirm]");
    await page.waitForSelector("[data-onsite-new-working='generate']", { timeout: 10_000 });
    const steps = await page.evaluate(() => [...document.querySelectorAll("[data-onsite-new-working] [data-step-state]")].map((e) => e.getAttribute("data-step-state")));
    check("生成中按真实步骤打勾（建草稿 ✓、设人群与位置 ✓、AI 在写）", steps.join(",") === "done,done,doing", steps.join(","));
    await shot(page, "1440-03d-steps");
    await page.click("[data-onsite-new-cancel]");
    await page.waitForSelector("[data-onsite-new-note]", { timeout: 10_000 });
    check("取消：回到对话框，写明草稿还没写好，给「先建空白草稿」与重新生成", /已停下/.test(await txt(page, "[data-onsite-new-note]")) && !!(await page.$("[data-onsite-new-blank]")));
    await shot(page, "1440-03c-new-cancelled");
    await page.keyboard.press("Escape");
    await sleep(1200);
    knob.slow = 0;
    const left = (await api(page, "/onsite-messages")).body.items.map((i) => i.id);
    check("关掉对话框：取消时建的那条移到回收站（列表里没有它）", left.length === 2 && left.includes(A) && left.includes(B), left.join(","));
    await c.close();
  }

  // ── 4. 编辑页顶栏「创意 | 投放」两宽：页签不压别的按钮、顶栏不溢出；投放页签盖住画布、画布不可聚焦
  for (const [w, h] of [
    [1440, 900],
    [1280, 800],
  ]) {
    const { c, page } = await openCtx(w, h);
    // 记下表单子帧发来的握手消息（只在主文档装：子帧里读不到也不需要）
    await page.addInitScript(() => {
      if (window !== window.top) return;
      window.__kfReady = 0;
      window.addEventListener("message", (e) => e.data && e.data.__kumiLpForm === 1 && (window.__kfReady += 1));
    });
    await go(page, `#/onsite-messages/${A}`);
    await page.waitForSelector("[data-onsite-publish-control]", { timeout: 60_000 });
    await sleep(1200);
    const tabs = await page.evaluate(() => [...document.querySelectorAll("[data-lp-onsite-topbar] [aria-label='站内触达的页签'] [role='radio']")].map((e) => e.textContent));
    check(`${w}：顶栏有「创意 | 投放」（还没投放没有「数据」）`, tabs.join("|") === "创意|投放", tabs.join("|"));
    const ov = await noOverlap(page, "[data-lp-onsite-topbar] [aria-label='站内触达的页签']", "[data-lp-onsite-topbar] button:not([role='radio']), [data-lp-onsite-topbar] h1, [data-onsite-form-label]");
    const bar = await page.evaluate(() => {
      const b = document.querySelector("[data-lp-onsite-topbar]");
      return b.scrollWidth <= b.clientWidth + 1;
    });
    check(`${w}：页签不压顶栏里的别的按钮，顶栏不溢出`, ov.ok && bar, JSON.stringify(ov));
    // 弹窗里嵌的 Kumi 表单在画布上画出预览（标题、题目、提交按钮），不是一块空白
    let formPreview = "";
    for (let k = 0; k < 20 && !formPreview; k++) {
      for (const f of page.frames()) formPreview ||= await f.evaluate(() => document.querySelector(".kumi-form-embed")?.innerText ?? "").catch(() => "");
      if (!formPreview) await sleep(500);
    }
    const readyAt = await page.evaluate(() => window.__kfReady);
    await sleep(2500);
    const readyLater = await page.evaluate(() => window.__kfReady);
    check(`${w}：弹窗里的 Kumi 表单在画布上有预览（不是空白）；子帧只握手一次，没有重试循环`, /提交/.test(formPreview) && readyAt >= 1 && readyLater === readyAt, JSON.stringify({ preview: formPreview.slice(0, 120), readyAt, readyLater }));
    await shot(page, `${w}-04-creative`);
    await page.click("[data-lp-onsite-topbar] [role='radio']:has-text('投放')");
    await page.waitForSelector("[data-onsite-rules]", { timeout: 20_000 });
    await sleep(1200);
    check(`${w}：切到「投放」：地址变成 /rules，画布那层不可聚焦（inert）`, /\/rules$/.test(page.url()) && (await page.evaluate(() => !!document.querySelector("[data-lp-canvas]")?.closest("[inert]"))));
    const fr = await fits(page, "[data-onsite-rules]");
    check(`${w}：投放页签完整、没有横向溢出；右侧「这条会这样投放」写出人群与页面`, fr.ok && /换季敏感/.test(await txt(page, "[data-onsite-summary]")) && /CICA/.test(await txt(page, "[data-onsite-summary]")), JSON.stringify(fr));
    await shot(page, `${w}-05-rules`);
    await c.close();
  }

  // ── 5. 投放页签：改了就存、撤销、采用建议；客户站检测；换人群（画像 AI 推荐并关联）
  {
    const { c, page } = await openCtx(1440, 900);
    await go(page, `#/onsite-messages/${A}/rules`);
    await page.waitForSelector("[data-onsite-rules]", { timeout: 30_000 });
    await sleep(1000);
    const before = (await api(page, `/onsite-messages/${A}`)).body.rules;
    await page.click("[data-onsite-start-option='scroll'] label");
    await page.waitForFunction(() => /已保存/.test(document.querySelector("[data-onsite-rules-status]")?.textContent ?? ""), null, { timeout: 10_000 });
    const after = (await api(page, `/onsite-messages/${A}`)).body.rules;
    check("草稿改了就存：出现时机换成滚动到 50%，状态写「已保存 · 草稿不影响访客」", after.start.kind === "scroll" && after.start.percent === 50, JSON.stringify(after.start));
    await page.focus("[data-onsite-rules-card='onsite-rules-frequency'] [role='radio']");
    await page.keyboard.press("Meta+z");
    await sleep(1500);
    const undone = (await api(page, `/onsite-messages/${A}`)).body.rules;
    check("⌘Z 撤回上一步：出现时机回到原来的", JSON.stringify(undone.start) === JSON.stringify(before.start), JSON.stringify(undone.start));
    // AI 的建议第一次生成时已经用上：写明并给「恢复我的设置」，恢复后可撤回
    const applied = await txt(page, "[data-onsite-basis]");
    check("AI 为什么这样建议：按这一条的人群与页面写；出现时机等已按建议设好，给「恢复我的设置」", applied.includes("换季敏感") && applied.includes("CICA") && !!(await page.$("[data-onsite-restore-mine]")), applied);
    await shot(page, "1440-06-ai-applied");
    await page.click("[data-onsite-restore-mine]");
    await sleep(1500);
    const restored = (await api(page, `/onsite-messages/${A}`)).body.rules;
    check("恢复我的设置：出现时机回到建之前的（进入页面 5 秒）", restored.start.kind === "delay" && restored.start.seconds === 5, JSON.stringify(restored.start));
    const adopt = await page.$("[data-onsite-adopt-suggestion]");
    if (adopt) {
      await adopt.click();
      await sleep(1500);
    }
    check("再「采用建议」：回到想离开时", (await api(page, `/onsite-messages/${A}`)).body.rules.start.kind === "exit_intent");
    // 换人群：画像 → AI 推荐 → 用这个人群并关联到画像
    await page.click("[data-onsite-audience-change]");
    await page.waitForSelector("[data-onsite-audience-picker]", { timeout: 10_000 });
    await page.waitForSelector("[data-onsite-segment-option]", { timeout: 20_000 });
    await shot(page, "1440-07-audience-picker");
    const fp = await fits(page, "[data-onsite-audience-picker]");
    check("换人群弹层完整：本体人群 / 企划画像 / 条件 / 全部访客四页，列出档案的人群", fp.ok && (await page.$$("[data-onsite-audience-tab]")).length === 4 && (await page.$$("[data-onsite-segment-option]")).length === 3, JSON.stringify(fp));
    await page.focus("[data-onsite-audience-tab='segment']");
    await page.keyboard.press("ArrowRight");
    await sleep(500);
    check("键盘：左右键在四页之间切换（到企划画像）", await page.evaluate(() => document.querySelector("[data-onsite-audience-tab='persona']")?.getAttribute("data-state") === "active"));
    await page.waitForSelector("[data-onsite-persona-option='春季干燥']", { timeout: 20_000 });
    await page.click("[data-onsite-persona-option='春季干燥']");
    await page.click("[data-onsite-persona-suggest]");
    await page.waitForSelector("[data-onsite-persona-suggestions]", { timeout: 30_000 });
    await shot(page, "1440-07b-persona-suggest");
    await page.click("[data-onsite-audience-apply='persona-link']");
    await page.waitForSelector("[data-onsite-audience-picker]", { state: "detached", timeout: 10_000 });
    await sleep(1500);
    const va = (await api(page, `/onsite-messages/${A}`)).body;
    const plan = (await api(page, `/plans/${planR.id}`)).body;
    check("用推荐的人群并关联到画像：这条的人群是画像 + 人群；企划里画像记下关联", va.audience.source === "persona" && va.audience.persona.name === "春季干燥" && !!va.audience.segment && (plan.draft.personaAudiences ?? []).some((x) => x.persona === "春季干燥"), JSON.stringify({ a: va.audience, links: plan.draft.personaAudiences }));
    await c.close();
  }
  {
    const { c, page } = await openCtx(1440, 900);
    await go(page, `#/onsite-messages/${B}/rules`);
    await page.waitForSelector("[data-onsite-sitecheck]", { timeout: 30_000 });
    await sleep(800);
    const s0 = await page.getAttribute("[data-onsite-sitecheck]", "data-onsite-sitecheck");
    check("客户站：投放页签里有追踪代码检测一行（三态之一或还没检测）", ["unchecked", "found", "missing", "manual"].includes(s0), s0);
    if (s0 !== "manual" && s0 !== "found") {
      await page.click("[data-onsite-sitecheck-run]");
      await sleep(2500);
    }
    await shot(page, "1440-08-site-check");
    check("客户站：地址规则可以加、可以加排除", !!(await page.$("[data-onsite-add-url]")) && !!(await page.$("[data-onsite-add-exclude]")));
    await c.close();
  }

  // ── 6. 套餐不含按人群投放：日本站的草稿选了人群 → 投放页签写明、给「投给全部访客」「到 Ptengine 升级」
  let J;
  {
    const { c, page } = await openCtx(1440, 900);
    await go(page, "#/");
    const jSeg = (await api(page, `/onsite-messages/audiences?profileId=${jp.id}`)).body.items[0].ref;
    J = (await api(page, "/onsite-messages", "POST", { start: "segment", ref: jSeg, target: { url: "https://shop.cica-jp.com/spring" }, form: "popup", name: "春季干燥，先用一周再决定" })).body.id;
    await repo(OnsiteMessages).update({ id: J }, { createdBy: editorId });
    await go(page, `#/onsite-messages/${J}/rules`);
    await page.waitForSelector("[data-onsite-prereq='onsite_plan_excludes_audience']", { timeout: 30_000 });
    const t = await txt(page, "[data-onsite-prereq='onsite_plan_excludes_audience']");
    check("套餐不含按人群投放：只在右侧「发布前还差一步」写一处，给「投给全部访客」「到 Ptengine 升级」", t.includes("按人群投放") && t.includes("投给全部访客") && t.includes("升级") && !(await page.$("[data-onsite-plan-audience]")), t);
    await shot(page, "1440-09-plan-audience");
    await c.close();
  }

  // ── 7. 发布 A（开始投放）→ 另一条同页同人群的草稿：冲突提醒；投放中改动先留在本地 → 更新投放卡
  {
    const { c, page } = await openCtx(1440, 900);
    await go(page, `#/onsite-messages/${A}`);
    await page.waitForSelector("[data-onsite-publish]", { timeout: 60_000 });
    await page.click("[data-onsite-publish]");
    await page.waitForSelector("[data-onsite-confirm='publish']:not([disabled])", { timeout: 30_000 });
    await page.click("[data-onsite-confirm='publish']");
    await waitView(page, A, (v) => v.status === "live" && !v.progress, 90_000);
    await page.keyboard.press("Escape");
    // 第二条：同一页、全部访客的弹窗
    const C = (await api(page, "/onsite-messages", "POST", { start: "sentence", brief: "还有疑问？三个最常见的问题", target: { pageId: pageR.id }, form: "popup", name: "还有疑问？三个最常见的问题" })).body.id;
    await go(page, `#/onsite-messages/${C}/rules`);
    await page.waitForSelector("[data-onsite-conflict]", { timeout: 30_000 });
    const cf_ = await txt(page, "[data-onsite-conflict]");
    check("同一页已有投放中的弹窗（一边是全部访客）：右侧提醒可能同时出现，给「打开那一条」", /可能在同一次访问里都出现/.test(cf_) && /打开那一条/.test(cf_), cf_);
    await shot(page, "1440-10-conflict");
    // 投放中的 A：改频次 → 底部「还没投出去的改动」→ 更新投放卡
    await go(page, `#/onsite-messages/${A}/rules`);
    await page.waitForSelector("[data-onsite-rules='live']", { timeout: 30_000 });
    await sleep(800);
    await page.click("[data-onsite-rules-card='onsite-rules-frequency'] [role='radio']:has-text('每位访客只 1 次')");
    await page.waitForSelector("[data-onsite-pending]", { timeout: 10_000 });
    const pend = await txt(page, "[data-onsite-pending]");
    const still = (await api(page, `/onsite-messages/${A}`)).body.rules.frequency;
    check("投放中：改动先留在本地（库里没变），只在底部一组「放弃改动 · 更新投放…」（顶栏不重复）", /频次与收起/.test(pend) && still === "per_visit" && !!(await page.$("[data-onsite-pending-discard]")) && !(await page.$("[data-onsite-update]")), pend);
    const fp = await fits(page, "[data-onsite-pending]");
    check("底部改动条完整、不压内容（贴底）", fp.ok, JSON.stringify(fp));
    await shot(page, "1440-11-live-pending");
    await page.click("[data-onsite-pending-update]");
    await page.waitForSelector("[data-onsite-dialog='update']", { timeout: 20_000 });
    await sleep(1500);
    const card = await txt(page, "[data-onsite-dialog]");
    check("更新投放卡只列改动：频次", /频次|每位访客只看到 1 次/.test(card), card.slice(0, 500));
    await shot(page, "1440-11b-update-card");
    await page.keyboard.press("Escape");
    await sleep(400);
    await page.click("[data-onsite-pending-discard]");
    await sleep(400);
    check("放弃改动：底部改动条消失", !(await page.$("[data-onsite-pending]")));
    await c.close();
  }

  // ── 8. 资产库专用列（两宽）：形式与文案、人群、投放在、近 7 天、状态；档案筛选；行菜单；需要重新连接横幅
  for (const [w, h] of [
    [1440, 900],
    [1024, 768],
  ]) {
    const { c, page } = await openCtx(w, h);
    await go(page, "#/assets?kind=onsite_message");
    await page.waitForSelector("[data-onsite-list]", { timeout: 30_000 });
    await sleep(1200);
    const rows = await page.$$("[data-onsite-row]");
    const head = await page.evaluate(() => [...document.querySelectorAll("[data-onsite-list-head] > span")].filter((e) => e.offsetParent !== null).map((e) => e.textContent).join("|"));
    check(`${w}：专用列（站内触达、人群、投放在、状态${w >= 1200 ? "、近 7 天" : "；窄时近 7 天收起"}）；${rows.length} 行`, rows.length >= 4 && /人群/.test(head) && /投放在/.test(head) && (w < 1200 ? !/近 7 天/.test(head) : /近 7 天/.test(head)), `${rows.length} 行 · ${head}`);
    const rowA = await txt(page, `[data-onsite-row='${A}']`);
    check(`${w}：行上写形式 + 文案 + 出现时机 · 频次、人群（画像）、页面 + 档案名、状态`, /弹窗/.test(rowA) && /这一批试用装/.test(rowA) && /画像：春季干燥/.test(rowA) && /CICA/.test(rowA) && /英国站/.test(rowA) && /投放中/.test(rowA), rowA);
    check(`${w}：别人建的草稿写「草稿 · Ken」；有两个档案时出现档案筛选`, /草稿 · Ken/.test(await txt(page, `[data-onsite-row='${J}']`)) && !!(await page.$("[data-onsite-profile-filter]")));
    const fl = await fits(page, "[data-onsite-list]");
    check(`${w}：列表完整、没有横向溢出`, fl.ok, JSON.stringify(fl));
    await shot(page, `${w}-12-list`);
    if (w === 1440) {
      await page.focus(`[data-onsite-row='${A}'] [data-onsite-row-menu]`);
      await page.keyboard.press("Enter");
      await sleep(400);
      const items = await page.evaluate(() => [...document.querySelectorAll("[role='menuitem']")].map((e) => e.textContent.trim()));
      check("键盘打开行菜单：打开、投放设置、复制为新草稿、停止投放…、移到回收站（投放中的先停止，置灰）", ["打开", "投放设置", "复制为新草稿", "停止投放…"].every((x) => items.includes(x)) && items.some((x) => /先停止/.test(x)), items.join(" | "));
      await shot(page, "1440-12b-row-menu");
      await page.keyboard.press("Escape");
      // 需要重新连接
      await repo(PtengineProfiles).update({ id: jp.id }, { status: "reconnect" });
      await go(page, "#/assets");
      await go(page, "#/assets?kind=onsite_message");
      await page.waitForSelector("[data-onsite-profile-note='reconnect']", { timeout: 30_000 });
      check("档案需要重新连接：列表上方写明投放照常、数据暂时不更新，给「重新连接」", /重新连接/.test(await txt(page, "[data-onsite-profile-note='reconnect']")));
      await shot(page, "1440-12c-reconnect");
      await repo(PtengineProfiles).update({ id: jp.id }, { status: "connected" });
    }
    await c.close();
  }

  // ── 9. 各处入口：本体人群抽屉、企划画像卡（一个 / 全部）、落地页「优化」页签「站内触达」、档案详情一行（两宽各看一处）
  for (const [w, h] of [
    [1440, 900],
    [1024, 768],
  ]) {
    const { c, page } = await openCtx(w, h);
    const oid = segs["换季敏感 · 回访未领取"].oid;
    await go(page, `#/ontology/core?tab=objects&type=audience_segment&oid=${oid}`);
    await page.waitForSelector("[data-onsite-segment-section]", { timeout: 30_000 });
    await sleep(800);
    const sec = await txt(page, "[data-onsite-segment-section]");
    check(`${w}：本体人群抽屉：「对这个人群做站内触达」+ 投给它的站内触达`, /对这个人群做站内触达/.test(sec) && /站内触达 · \d 条/.test(sec), sec);
    await shot(page, `${w}-13-touch-segment`);
    await page.click("[data-onsite-segment-new]");
    await page.waitForSelector("[data-onsite-new-segment]", { timeout: 20_000 });
    await sleep(600);
    const pre = await page.evaluate(() => document.querySelector("[data-onsite-new-segment='换季敏感 · 回访未领取'] input")?.checked);
    check(`${w}：从人群打开的对话框已选好这个人群、光标在输入框`, pre && (await page.evaluate(() => document.activeElement?.hasAttribute("data-onsite-new-brief"))));
    await shot(page, `${w}-13b-touch-segment-dialog`);
    await page.keyboard.press("Escape");
    await c.close();
  }
  {
    const { c, page } = await openCtx(1440, 900);
    await go(page, `#/plans/${planR.id}`);
    await page.waitForSelector("[data-plan-card='persona:春季干燥']", { timeout: 30_000 });
    check("企划画像卡：关联了人群的画像标「已关联人群」", !!(await page.$("[data-plan-card='persona:春季干燥'] [data-persona-audience]")) && !(await page.$("[data-plan-card='persona:成分党'] [data-persona-audience]")));
    await page.hover("[data-plan-card='persona:换季敏感']");
    await page.click("[data-plan-card='persona:换季敏感'] [data-onsite-persona-menu]");
    await sleep(300);
    await shot(page, "1440-14-touch-persona-menu");
    await page.click("[data-onsite-persona-all]");
    await page.waitForSelector("[data-onsite-new-batch]", { timeout: 10_000 });
    await pickPage(page);
    await sleep(800);
    const gen = await page.textContent("[data-onsite-new-generate]");
    check("给所有画像做站内触达：列出三个画像（都勾着），按钮写「生成 3 条草稿」", (await page.$$("[data-onsite-new-batch] button[role='checkbox'][data-state='checked']")).length === 3 && /生成 3 条草稿/.test(gen), gen);
    await shot(page, "1440-14b-touch-persona-batch");
    await page.click("[data-onsite-new-generate]");
    await page.waitForSelector("[data-onsite-new-batch-progress='done']", { timeout: 60_000 });
    const done = await txt(page, "[data-onsite-new-batch-progress]");
    const titles = (await page.evaluate(() => [...document.querySelectorAll("[data-onsite-new-batch-item] [data-user-content]")].map((e) => e.textContent))).join("|");
    check("批量：一条条写完，写明建好 3 / 3 条，给「一起发布…」；文案各写各的（按画像）", /3 \/ 3/.test(done) && !!(await page.$("[data-onsite-new-publish-all]")) && titles.includes("换季敏感？先试用") && titles.includes("成分党？先试用"), done + " | " + titles);
    const missing = await page.$$("[data-needs-audience='1']");
    check("批量：画像还没关联人群的两条就地标出「还没选人群」+「选人群」，上方写明发布前要选", missing.length === 2 && done.includes("2 条的画像还没关联人群"), String(missing.length));
    await shot(page, "1440-14c-batch-done");
    await page.click("[data-needs-audience='1'] [data-onsite-new-batch-pick]");
    // 停在这一条的画像上（下一步就是让 AI 推荐人群）；也可以换到「本体人群」直接选
    await page.waitForSelector("[data-onsite-persona-picked]", { timeout: 20_000 });
    const pickedPersona = await page.getAttribute("[data-onsite-persona-picked]", "data-onsite-persona-picked");
    check("批量里点「选人群」：选人群弹层直接停在这一条的画像上，给「让 AI 推荐人群」", !!pickedPersona && !!(await page.$("[data-onsite-persona-suggest]")), String(pickedPersona));
    await shot(page, "1440-14e-batch-pick");
    await page.click("[data-onsite-audience-tab='segment']");
    await page.waitForSelector("[data-onsite-segment-option]", { timeout: 20_000 });
    await page.click("[data-onsite-segment-option='会员']");
    await page.click("[data-onsite-audience-apply='segment']");
    await page.waitForSelector("[data-onsite-audience-picker]", { state: "detached", timeout: 10_000 });
    await sleep(800);
    check("就地选好一条的人群：那一行写人群名，只剩 1 条要选", (await page.$$("[data-needs-audience='1']")).length === 1 && (await txt(page, "[data-onsite-new-batch-progress]")).includes("会员"));
    chat.ids = await page.evaluate(() => [...document.querySelectorAll("[data-onsite-batch-id]")].map((e) => e.getAttribute("data-onsite-batch-id")));
    await page.click("[data-onsite-new-publish-all]");
    await page.waitForSelector("[data-onsite-dialog='publish'] [data-onsite-publish-card]", { timeout: 30_000 });
    await sleep(800);
    const card = await txt(page, "[data-onsite-dialog]");
    const order = await page.evaluate(() => {
      const b = document.querySelector("[data-onsite-plan-blocking]");
      const rows = document.querySelector("[data-onsite-card-rows]");
      return !!b && !!rows && !!(b.compareDocumentPosition(rows) & Node.DOCUMENT_POSITION_FOLLOWING);
    });
    check("一起发布：阻止项在最前、写明是哪一条；下面一行一条（文案、人群），形式只写一次", order && /先试用 7 天」：/.test(card) && (await page.$$("[data-onsite-card-rows] > li")).length === 3, card.slice(0, 500));
    await shot(page, "1440-14d-batch-publish-card");
    await page.keyboard.press("Escape");
    await c.close();
  }
  // 对话里 Agent 的确认卡（批量 3 条，Solo 也停在卡上）
  {
    const { c, page } = await openCtx(1440, 900);
    await go(page, "#/");
    await api(page, "/settings/assistant", "PUT", { permissions: { approval: "solo" } });
    // 剩下那条也选好人群（还有没选的会被拦下、不出卡——上面对话框的确认卡已经拍了这种情况）
    for (const id of chat.ids) {
      const v = (await api(page, `/onsite-messages/${id}`)).body;
      if (v.audience.source === "persona" && !v.audience.segment) await api(page, `/onsite-messages/${id}/targeting`, "PUT", { baseUpdatedAt: v.updatedAt, audience: { source: "segment", segment: segs["换季敏感 · 回访未领取"] } });
    }
    // 站内触达创意的 AI 会话（onsite-messaging 技能绑在这里，与 Task 29 走查同一入口）
    const ses = (await api(page, "/sessions", "POST", { build: { kind: "landing_page", target: { id: chat.ids[0] } } })).body;
    await page.goto(`${BASE}/#/c/${ses.id}`);
    await page.waitForSelector("[data-composer-root] textarea", { timeout: 30_000 });
    await page.click("[data-composer-root] textarea");
    await page.keyboard.type("把企划里这三条一起发出去");
    await page.keyboard.press("Enter");
    await page.waitForSelector("[data-onsite-publish-card]", { timeout: 60_000 }).catch(async (e) => {
      await shot(page, "debug-17");
      console.log("会话：", JSON.stringify((await api(page, `/sessions/${ses.id}`)).body.messages.filter((m) => m.role === "toolResult").slice(1).map((m) => m.content)).slice(0, 3000));
      throw e;
    });
    await sleep(800);
    check("对话里的批量确认卡：同一份紧凑结构（一行一条），Solo 也停在卡上", (await page.$$("[data-onsite-publish-card] [data-onsite-card-rows] > li")).length === 3);
    await shot(page, "1440-17-chat-batch-card");
    await c.close();
  }
  for (const [w, h] of [
    [1440, 900],
    [1024, 768],
  ]) {
    const { c, page } = await openCtx(w, h);
    // 发布页状态条：有在投的站内触达时小标签「站内触达 1 条在投」，点了去「优化」页签
    await go(page, `#/landing-pages/${pageR.id}/publish`);
    const badge = await page.waitForSelector('[data-lp-publish-status] [data-lp-optimize-badge="onsite"]', { timeout: 30_000 }).then((x) => x.textContent()).catch(() => null);
    if (badge) await page.click('[data-lp-optimize-badge="onsite"]');
    const toOpt = badge ? await page.waitForFunction(() => location.hash.endsWith("/optimize"), null, { timeout: 10_000 }).then(() => true, () => false) : false;
    check(`${w}：发布页状态条有小标签「站内触达 1 条在投」，点了到「优化」页签`, /站内触达 1 条在投/.test(badge ?? "") && toOpt, JSON.stringify({ badge, toOpt }));
    if (!toOpt) await go(page, `#/landing-pages/${pageR.id}/optimize`);
    await page.waitForSelector("[data-lp-optimize-page] [data-lp-onsite='some']", { timeout: 30_000 });
    await sleep(600);
    const s = await txt(page, "#lp-onsite");
    const groups = await page.evaluate(() => ({
      live: [...document.querySelectorAll("#lp-onsite [data-lp-onsite-group='live'] [data-onsite-line]")].map((e) => e.textContent),
      draft: document.querySelectorAll("#lp-onsite [data-lp-onsite-group='draft'] [data-onsite-line]").length,
      stopped: document.querySelectorAll("#lp-onsite [data-lp-onsite-group='stopped']").length,
      more: document.querySelector("#lp-onsite [data-lp-onsite-more]")?.textContent ?? null,
      lines: document.querySelectorAll("#lp-onsite [data-onsite-line]").length,
    }));
    check(
      `${w}：「优化」页签「站内触达」：场景一句、「新建站内触达」；按状态分组——「投放中 · 1」列出这一批试用装、草稿直接列出、已停止的收起（「另有 N 条已停止的」）`,
      /对不同的人说不同的话/.test(s) && /新建站内触达/.test(s) && /投放中 · 1/.test(s) && groups.live.length === 1 && /这一批试用装/.test(groups.live[0] ?? "") && (groups.draft > 0 || !!groups.more) && (groups.draft === 0 || /草稿 · \d+/.test(s)) && groups.stopped === 0 && (!groups.more || /另有 \d+ 条已停止的/.test(groups.more)) && groups.lines === groups.live.length + groups.draft,
      JSON.stringify({ groups, s: s.slice(0, 400) }),
    );
    // lg（≥1024，1440 与 1024 都是）两栏：A/B 测试在左、站内触达在右，同一行、互不重叠
    const side = await page.evaluate(() => {
      const a = document.querySelector("#lp-abtest")?.getBoundingClientRect();
      const b = document.querySelector("#lp-onsite")?.getBoundingClientRect();
      if (!a || !b) return { ok: false, why: "缺小节" };
      const overlap = !(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top);
      return { ok: Math.abs(a.top - b.top) <= 1 && b.left >= a.right - 0.5 && !overlap, a: a.toJSON(), b: b.toJSON() };
    });
    const f = await fits(page, "#lp-onsite");
    check(`${w}：「站内触达」与「A/B 测试」左右并排（同一行、互不重叠），完整不溢出`, side.ok && f.ok, JSON.stringify({ side, f }));
    if (groups.more) {
      await page.click("#lp-onsite [data-lp-onsite-more]");
      await sleep(300);
      const opened = await page.evaluate(() => ({ stopped: document.querySelectorAll("#lp-onsite [data-lp-onsite-group='stopped'] [data-onsite-line]").length, label: document.querySelector("#lp-onsite [data-lp-onsite-more]")?.textContent ?? "", expanded: document.querySelector("#lp-onsite [data-lp-onsite-more]")?.getAttribute("aria-expanded") }));
      check(`${w}：点「另有 N 条已停止的」展开已停止分组，按钮变「收起已停止的」`, opened.stopped > 0 && /收起已停止的/.test(opened.label) && opened.expanded === "true", JSON.stringify(opened));
      await page.click("#lp-onsite [data-lp-onsite-more]");
    }
    await page.evaluate(() => document.querySelector("#lp-onsite")?.scrollIntoView({ block: "center" }));
    await sleep(300);
    await shot(page, `${w}-15-touch-optimize`);
    if (w === 1440) {
      await page.click("[data-lp-onsite-new]");
      await page.waitForSelector("[data-onsite-new-target='ok']", { timeout: 20_000 });
      check("从「优化」页签打开：投到哪已选好这一页", /英国站/.test(await txt(page, "[data-onsite-new-target]")));
      await page.keyboard.press("Escape");
      await go(page, `#/assets/${uk.id}`);
      await page.waitForSelector("[data-pt-onsite]", { timeout: 30_000 });
      await sleep(800);
      const line = await txt(page, "[data-pt-onsite]");
      check("档案详情：「这个档案的站内触达」一行计数，链到资产库筛选", /投放中 1/.test(line) && /草稿/.test(line) && !!(await page.$("[data-pt-onsite-view]")), line);
      await page.evaluate(() => document.querySelector("[data-pt-onsite]")?.scrollIntoView({ block: "center" }));
      await shot(page, "1440-16-touch-profile");
      await page.click("[data-pt-onsite-view]");
      await page.waitForSelector("[data-onsite-list]", { timeout: 30_000 });
      await sleep(800);
      check("点「在资产库查看」：资产库站内触达列表按这个档案筛好", /#\/assets\?kind=onsite_message&profile=/.test(page.url()) && (await page.$$("[data-onsite-row]")).length >= 1 && !(await page.$(`[data-onsite-row='${J}']`)));
    }
    await c.close();
  }

  // ── 10. 英文界面：列表与投放页签没有残留中文（用户内容除外）
  {
    const { c, page } = await openCtx(1440, 900, "en-US");
    await go(page, "#/assets?kind=onsite_message");
    await page.waitForSelector("[data-onsite-list]", { timeout: 30_000 });
    await sleep(1000);
    const zh = await page.evaluate(() => {
      const el = document.querySelector("[data-onsite-list]");
      const clone = el.cloneNode(true);
      clone.querySelectorAll("[data-user-content]").forEach((x) => x.remove());
      return (clone.textContent.match(/[一-鿿]+/g) ?? []).slice(0, 10);
    });
    check("英文：资产库专用列没有残留中文", !zh.length, zh.join(" "));
    await shot(page, "en-01-list");
    await go(page, `#/onsite-messages/${B}/rules`);
    await page.waitForSelector("[data-onsite-rules]", { timeout: 30_000 });
    await sleep(1200);
    const zh2 = await page.evaluate(() => {
      const el = document.querySelector("[data-onsite-rules]");
      const clone = el.cloneNode(true);
      clone.querySelectorAll("[data-user-content], input").forEach((x) => x.remove());
      return (clone.textContent.match(/[一-鿿]+/g) ?? []).slice(0, 10);
    });
    check("英文：投放页签没有残留中文", !zh2.length, zh2.join(" "));
    await shot(page, "en-02-rules");
    await c.close();
  }
  // ── 11. 日文界面：列表、新建对话框、投放页签（截图 + 没有残留中文）
  {
    const { c, page } = await openCtx(1440, 900, "ja-JP");
    const noZh = (sel) =>
      page.evaluate((s) => {
        const el = document.querySelector(s);
        if (!el) return ["(没有 " + s + ")"];
        const clone = el.cloneNode(true);
        clone.querySelectorAll("[data-user-content], input, textarea").forEach((x) => x.remove());
        // 日文里的汉字也是 CJK：只看只有中文才用的字（简体字）
        return (clone.textContent.match(/[这们说触达档页签设开没还为发选]+/g) ?? []).slice(0, 10);
      }, sel);
    await go(page, "#/assets?kind=onsite_message");
    await page.waitForSelector("[data-onsite-list]", { timeout: 30_000 });
    await sleep(800);
    const z1 = await noZh("[data-onsite-list]");
    check("日文：资产库专用列没有残留中文", !z1.length, z1.join(" "));
    await shot(page, "ja-01-list");
    await page.click("[data-onsite-new-button]");
    await page.waitForSelector("[data-onsite-new]", { timeout: 10_000 });
    await sleep(800);
    const z2 = await noZh("[data-onsite-new]");
    check("日文：新建对话框没有残留中文", !z2.length, z2.join(" "));
    await shot(page, "ja-02-new");
    await page.keyboard.press("Escape");
    await go(page, `#/onsite-messages/${A}/rules`);
    await page.waitForSelector("[data-onsite-rules]", { timeout: 30_000 });
    await sleep(1200);
    const z3 = await noZh("[data-onsite-rules]");
    check("日文：投放页签没有残留中文", !z3.length, z3.join(" "));
    await shot(page, "ja-03-rules");
    await c.close();
  }
}
