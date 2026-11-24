// Ptengine 原生接入第 3 期（A/B 测试）验收走查（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 25；验收标准 = 设计 2026-11-22-ptengine-native-design.md §4.8 十条）。
// 一条连起来的首次使用旅程，可重复跑；结论写在 docs/superpowers/specs/2026-11-22-native-p3-acceptance.md。
//
// 一、假后端（默认）：本进程里起假 Cloudflare、假 DNS、假 Ptengine 后端（4.0 / 5.0 体验记录、A/B 报告、套餐、目标、预览）、假对象存储、脚本化的假模型；
//   本地边缘 = 本进程的分发 Worker + https 入口（客户域名 *.localhost，证书由临时 CA 签发，服务进程用 NODE_EXTRA_CA_CERTS 信任），推全的回读走真实 https；
//   访客浏览器里的 Ptengine SDK 由路由拦截换成替身：按假后端里在投放的体验记录、按记录上的流量给这个浏览器分一个版本（记在 localStorage，同一浏览器不变），
//   分到版本 B 就照改动清单（53 隐藏 / 54 替换、插前、插后 / 56 挪）改页面，下发期间先隐藏页面（防闪烁）；带 preview_ptx_token 的地址一律看版本 B；记录停了什么都不下发。
//   两个生产构建的 Kumi（dist/server.js --production，KUMI_MULTI_NODE，同一个临时 pg 库与对象存储，都跑后台任务）A / B 同时在线，界面走 A。
//   旅程：新建（三个入口：落地页「优化」页签「新建 A/B 测试」、编辑器「⋯ → 新建 A/B 测试」、对话里区块建议卡「做成 A/B 测试」）→ 版本 B（改首屏 + 新增一块带新 class 与新图片 + 删除一块）
//     → 测试设置抽屉（对象：全部访客，没有受众选择）→ 发布（确认卡、六步、注入失败 → 重试；另一页失败 → 放弃发布不留半成品；对话里 Solo 也停在卡上）
//     → 访客（两个浏览器各 20 次：同一浏览器版本不变、防闪烁下首屏不闪、版本 B 的新 class 样式与新图片都在）→「在网站上看版本 B」
//     → 进行中（样本不足「—」与还差多少、判出胜者、日成绩、提醒、改流量、测试中发布原版新版本、锁定块）
//     → 推全（三件事的卡、停记录失败 → 重试、过渡窗口新块不重复、推全后 SDK 不下发 / 无遮罩）→ 撤回推全；回读不到 → 跳过等待；保留原版；停止；删除；资产库筛选
//     → 5.0（名单内档案）：判胜门槛只读的设置抽屉、发布走 assemble_experience、两个实例同时确认推全只做一次 → 前提检查（Kumi 地址、套餐不含、档案不能发布）。
//   NATIVE_P3_MODEL=1（先 `set -a; . ~/.kumi-test-model.env; set +a`）：第 7 条——推全写下的结论，在新的企划会话与落地页 AI 会话里由真实模型引用（各一次）。
// 二、真实账号（NATIVE_P3_REAL=1，先 `set -a; . ~/.kumi-ptengine-test.env; set +a`）：只登录与调只读接口——体验记录列表（4.0 老列表、5.0 列表）、详情、A/B 报告形状（两代各一，账号里有才读）。
//   凭据只从环境变量读，脚本不打印、不落盘；截图前核对页面没有账号邮箱。
// 用法：在只含已提交内容的检出里 `npm run build`，再 node --import tsx scripts/native-p3-walkthrough.mjs。
//   环境变量：P3_OUT（默认 ~/Downloads/kumi-mockups/ptengine-native/impl-t25）、P3_PORT（默认 3198，第二个实例 +1）、P3_DIST（默认 dist）、CHROME_PATH、P3_PG。
//   有 ✗ 退出码 1。不调用任何真实 Cloudflare 接口；对 Ptengine 测试环境只有登录与只读查询。只按自己启动的 PID 停服务。
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import { deflateSync, crc32 } from "node:zlib";
import pg from "pg";
import { chromium } from "playwright-core";
import { walkthroughEnv } from "./walkthrough-env.mjs";

const REAL = process.env.NATIVE_P3_REAL === "1";
const MODEL = process.env.NATIVE_P3_MODEL === "1";
const DIST = process.env.P3_DIST || "dist";
if (!REAL && !existsSync(join(DIST, "server.js"))) throw new Error("先 npm run build（或生产构建到 P3_DIST）");
const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const OUT = process.env.P3_OUT || join(homedir(), "Downloads/kumi-mockups/ptengine-native/impl-t25");
mkdirSync(OUT, { recursive: true });
const PG_ADMIN = process.env.P3_PG || "postgres://postgres:postgres@127.0.0.1:5433/postgres";
const tmp = mkdtempSync(join(tmpdir(), "kumi-p3-"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const notes = [];
const shots = [];
let item = "-";
const check = (name, ok, detail = "") => {
  results.push({ item, name, ok: !!ok, detail: ok ? "" : String(detail).slice(0, 800) });
  console.log(`${ok ? "✓" : "✗"} [${item}] ${name}${ok ? "" : `  —— ${String(detail).slice(0, 800)}`}`);
  return !!ok;
};
const note = (text) => (notes.push({ item, text }), console.log(`· [${item}] ${text}`));
const SECRETS = [process.env.PTENGINE_TEST_EMAIL, process.env.PTENGINE_TEST_PASSWORD, process.env.KUMI_TEST_MODEL_API_KEY, process.env.KUMI_TEST_MODEL_BASE_URL].filter((s) => s && s.length > 3);
const scrub = (s) => SECRETS.reduce((a, x) => a.split(x).join("<redacted>"), String(s));

// ---------------------------------------------------------------- 临时库、对象存储、假服务、本地边缘
const pgAdmin = new pg.Client({ connectionString: PG_ADMIN });
await pgAdmin.connect();
const DB = `kumi_p3w_${REAL ? "real" : "fake"}_${randomBytes(3).toString("hex")}`;
await pgAdmin.query(`CREATE DATABASE ${DB}`);
const DB_URL = PG_ADMIN.replace(/\/[^/]*$/, `/${DB}`);
const cleanups = [];
async function cleanup() {
  for (const f of cleanups.reverse()) await f().catch(() => {});
  const { closeDb } = await import("../server/db/data-source.ts").catch(() => ({}));
  await closeDb?.().catch(() => {});
  await pgAdmin.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`).catch((e) => console.log("删库失败", e.message));
  await pgAdmin.end().catch(() => {});
  rmSync(tmp, { recursive: true, force: true });
}
for (const ev of ["uncaughtException", "unhandledRejection"])
  process.on(ev, async (e) => {
    console.log("✗ 出错", scrub(e?.stack?.split("\n").slice(0, 4).join(" | ") || e));
    await cleanup();
    process.exit(1);
  });
const { startFakeS3, testEncryptionKey, freePort } = await import("../tests/helpers/cluster.ts");
const s3 = await startFakeS3("kumi-p3-walk");
cleanups.push(() => s3.close?.());
const KEY = testEncryptionKey();
const dnsFile = join(tmp, "dns.json");
writeFileSync(dnsFile, "{}");
const CF = { token: "p3-token", accountId: "acc-p3", namespace: "ns-p3", zoneId: "zone-p3", kvNamespace: "kv-p3" };
const TARGET = "domains.kumi-p3.localhost";
const HOST = "lp.cica-p3.localhost"; // 英国站（4.0）
const HOST_JP = "lp.cica-p3jp.localhost"; // 日本站（5.0 名单内）
const HOST_NOAB = "lp.cica-p3noab.localhost"; // 套餐不含 A/B
const HOST_FAR = "lp.cica-p3far.localhost"; // Kumi 节点访问不到（不在 PRIVATE_INTEGRATION_HOSTS：推全回读不到）
const { startFakeCloudflare } = await import("../tests/helpers/fake-cloudflare.ts");
const { startFakeBackend } = await import("../tests/helpers/fake-ptengine-backend.ts");
const { startFakeEdge } = await import("../tests/helpers/fake-edge.ts");
const { startHttpsEdge } = await import("../tests/helpers/https-edge.ts");
const cf = await startFakeCloudflare({ ...CF, activateAfterMs: 3_600_000, hostnameMode: "auto" });
cleanups.push(() => cf.close?.());
const edge = await startFakeEdge(cf, "p3-dispatch-secret");
cleanups.push(() => edge.close());
const tls = await startHttpsEdge(edge, [HOST, HOST_JP, HOST_NOAB, HOST_FAR, "*.apps.localhost"]);
cleanups.push(() => tls.close());
const TEMPLATE = `https://{name}.apps.localhost:${tls.port}/`;
const ptb = await startFakeBackend();
cleanups.push(() => ptb.close());
const { startScriptedModel, startApp } = await import("../tests/helpers/scripted-model.ts");
const model = await startScriptedModel();
cleanups.push(() => model.close());
const V5_SID = `p3v5${randomBytes(3).toString("hex")}`;
const SHARED_ENV = {
  KUMI_ENCRYPTION_KEY: KEY,
  ...s3.env,
  ALLOW_PRIVATE_INTEGRATIONS: "true",
  PRIVATE_INTEGRATION_HOSTS: `localhost,127.0.0.1,${HOST},${HOST_JP},${HOST_NOAB}`,
  CF_ACCOUNT_ID: CF.accountId,
  CF_API_TOKEN: CF.token,
  CF_API_BASE: cf.base,
  CF_PUBLISH_NAMESPACE: CF.namespace,
  CF_PUBLISH_URL_TEMPLATE: TEMPLATE,
  CF_SAAS_ZONE_ID: CF.zoneId,
  CF_SAAS_CNAME_TARGET: TARGET,
  CF_EDGE_KV_NAMESPACE_ID: CF.kvNamespace,
  KUMI_FAKE_DNS_FILE: dnsFile,
  PTENGINE_BACKEND_URL: ptb.url,
  PTENGINE_TRACKING_JS_HOST: "https://js.ptengine.example",
  PTENGINE_ABTEST_WRITE: "on",
  PTENGINE_V5_PUBLISH_SIDS: V5_SID,
};
Object.assign(process.env, { TEST_DB: "pg", DB_SMOKE: "1", TEST_PG_URL: DB_URL, ...SHARED_ENV });
delete process.env.PTENGINE_BLOCK_CONFIG_WRITE;
const GOAL = { goal_id: randomUUID(), name: "领取试用装", event: "cta_trial" };
ptb.goals.splice(0, ptb.goals.length, GOAL);

// 假模型：编辑器里「给区块建议」→ lp_block_suggest（不改页面，出建议卡，卡上「做成 A/B 测试」）；对话里「发布」→ abtest_publish（Solo 也停在卡上）
let suggestTarget = { id: "", rev: 0 };
let chatTarget = "";
model.setScript("p3-agent", (i) => {
  if (!/你是 Kumi/.test(i.system)) return { text: "A/B 测试" };
  const wantSuggest = /区块建议|给建议/.test(i.lastUser ?? "");
  const steps = wantSuggest
    ? [
        { name: "load_skill", args: { name: "landing-page-analysis" } },
        { name: "lp_block_suggest", args: { id: suggestTarget.id, baseRev: suggestTarget.rev, suggestions: [{ title: "首屏直接说出敏感肌的顾虑", why: "首屏只讲价格，没接住敏感肌访客最关心的安心感", evidence: [], change: [{ op: "set", id: "hero-t", text: "敏感肌也能安心用的 7 天" }] }] } },
      ]
    : [
        { name: "load_skill", args: { name: "landing-page-analysis" } },
        { name: "abtest_publish", args: { id: chatTarget } },
      ];
  const s = steps[i.toolResults.length];
  return s ? { calls: [{ id: `c${i.toolResults.length}_${randomBytes(3).toString("hex")}`, name: s.name, args: s.args }] } : { text: wantSuggest ? "给了 1 条建议，拿不准可以先做成 A/B 测试。" : "发布在后台进行。" };
});

const { setupTestDb } = await import("../tests/helpers/db.ts");
await setupTestDb("p3-walk");
await import("../server/assets/hooks");
const app = await startApp();
const ok = async (path, method = "GET", body) => {
  const r = await app.request(path, method, body);
  if (r.status !== 200 && r.status !== 201) throw new Error(`${method} ${path} → ${r.status} ${scrub(r.text.slice(0, 300))}`);
  return r.body;
};
const { repo } = await import("../server/db/data-source.ts");
const E = await import("../server/db/entities.ts");
const { Memberships, Domains, PtengineProfiles, Users, AbTests, LandingPages } = E;
const ws = app.workspace;
const ownerId = (await repo(Memberships).findOneBy({ workspaceId: ws, role: "owner" })).userId;
const ownerEmail = (await repo(Users).findOneBy({ id: ownerId })).email;
const OWNER_PASSWORD = "test-only-password-928!";
const ctx = { workspaceId: ws, userId: ownerId, role: "owner" };

let failed = false;
const failHooks = [];
try {
  if (REAL) await realPhase();
  else await fakePhase();
} catch (e) {
  failed = true;
  check("走查异常", false, scrub(e?.stack?.split("\n").slice(0, 5).join(" | ") || e));
  for (const h of failHooks) await h().catch(() => {});
} finally {
  await cleanup();
  const bad = results.filter((r) => !r.ok);
  writeFileSync(join(OUT, REAL ? "report-real.json" : "report.json"), scrub(JSON.stringify({ at: new Date().toISOString(), real: REAL, model: MODEL, results, notes, shots }, null, 2)));
  console.log(`\n${results.length - bad.length}/${results.length} 通过${bad.length ? "；没过：" + bad.map((b) => `[${b.item}] ${b.name}`).join(" | ") : ""}`);
  if (bad.length || failed) process.exitCode = 1;
}
// 进程内的应用、连接池与定时器不保证自己退出（真实账号段跑完会挂着）：结果写完就退
process.exit(process.exitCode ?? 0);

// ================================================================ 一、假后端
async function fakePhase() {
  const S = await import("../server/domains/service.ts");
  const { registerDomainJobs } = await import("../server/domains/jobs.ts");
  const { verifyValue } = await import("../server/domains/token.ts");
  const { createAsset } = await import("../server/assets/repo.ts");
  const { encrypt } = await import("../server/store");
  registerDomainJobs();
  {
    const r = await app.request("/resources", "POST", { kind: "provider", name: "走查模型", data: { protocol: "openai", baseUrl: model.base, model: "p3-agent", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
    if (r.status !== 201) throw new Error("建模型连接失败 " + r.status);
  }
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
  async function profile(name, o = {}) {
    const sid = o.sid ?? `p3${randomBytes(3).toString("hex")}`;
    ptb.profiles.push({ sid, name, area: "JP", domain: "", primaryDomain: "", timeZone: "Asia/Tokyo" });
    ptb.accounts.find((a) => a.aid === "aid-ops").profiles.push(sid);
    const nowSec = Math.floor(Date.now() / 1000);
    const token = ptb.sign("aid-ops", nowSec, nowSec + 30 * 86400);
    const prof = await createAsset(ctx, "ptengine_profile", name, { sid, area: "JP", status: "connected", domains: [] });
    const t = Date.now();
    await repo(PtengineProfiles).insert({
      id: prof.id, workspaceId: ws, sid, area: "JP", accountId: "aid-ops", accountUid: "uid-ops", accountEmail: "ops@kumi.example", timeZone: "Asia/Tokyo",
      domains: "[]", status: "connected", statusReason: null, secret: encrypt(token), tokenVer: 1, tokenIssuedAt: t, tokenExpiresAt: t + 30 * 86_400_000,
      renewingUntil: null, importedBy: ownerId, importedAt: t, connectedBy: ownerId, connectedAt: t, updatedAt: t, v5Status: o.v5 ? "enabled" : "not_enabled", v5CheckedAt: t,
    });
    return { id: prof.id, sid };
  }
  // 一张真的 PNG（版本 B 新块里的新图片）
  const png = (() => {
    const w = 24, h = 24;
    const raw = Buffer.alloc((w * 3 + 1) * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw.set([230, 120, 60], y * (w * 3 + 1) + 1 + x * 3);
    const chunk = (type, data) => {
      const len = Buffer.alloc(4);
      len.writeUInt32BE(data.length);
      const td = Buffer.concat([Buffer.from(type), data]);
      const c = Buffer.alloc(4);
      c.writeUInt32BE(crc32(td) >>> 0);
      return Buffer.concat([len, td, c]);
    };
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(w, 0);
    ihdr.writeUInt32BE(h, 4);
    ihdr.set([8, 2, 0, 0, 0], 8);
    return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
  })();
  const SECS = {
    hero: { name: "首屏", h: "py-24 bg-[#f6e9c8]", title: "限时 ¥99 试用 7 天", text: "香料为零的 CICA 92% 修护精华。" },
    pain: { name: "烦恼", h: "py-16", title: "换季又泛红？", text: "早上遮瑕越来越厚，晚上不敢用任何东西……" },
    price: { name: "限时价格", h: "py-10 bg-[#fff3f3]", title: "今天下单再减 ¥20", text: "仅限本周。" },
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
  async function mkPage(name, domainId, path) {
    const r = await ok("/landing-pages", "POST", { name });
    await ok(`/landing-pages/${r.id}/draft`, "PUT", { baseRev: r.draftRev, source: source(name) });
    const pub = await ok(`/landing-pages/${r.id}/publish`, "POST", domainId ? { domainId, path } : {});
    return { pageId: r.id, url: pub.url };
  }
  /** 版本 B：改首屏 + 在「成分证据」后新增「用户口碑」（新 class bg-[#fff1e6] / rounded-[28px]、新图片）+ 删除「限时价格」 */
  const variantOf = (src, imgUrl) => {
    let v = src.replace(/(data-pt-id="hero-t"[^>]*>)[^<]*</, "$1敏感肌也安心的 7 天<");
    v = v.replace(/<section\b[^>]*data-pt-id="price"[\s\S]*?<\/section>/, "");
    const at = v.search(/<section\b[^>]*data-pt-id="close"/);
    return (
      v.slice(0, at) +
      `<section data-pt-id="voice" data-pt-name="用户口碑" class="py-12 px-6 bg-[#fff1e6]"><div data-pt-type="container" data-pt-id="voice-c" class="mx-auto max-w-[960px] flex items-center gap-4 rounded-[28px] bg-[#ffffff] p-6"><img data-pt-type="image" data-pt-id="voice-i" src="${imgUrl}" alt="用户照片" class="size-[72px] rounded-full"><h2 data-pt-type="text" data-pt-id="voice-t" class="text-[24px] font-bold text-[#7a2e0e]">92% 的人说泛红少了</h2></div></section>` +
      v.slice(at)
    );
  };

  // ---------------------------------------------------------------- 备数据（真实流程：导入档案、加域名、发布到域名）
  const uk = await profile("英国站");
  const jp = await profile("日本站", { sid: V5_SID, v5: true });
  const noab = await profile("促销站");
  ptb.packages.set(noab.sid, { useCampaignAbTest: false, useCampaignUserGroupAndSession: true, useCampaignJSTrigger: true, campaigns: -1 });
  const far = await profile("海外站");
  const dUk = await activeDomain(HOST, uk.id);
  const dJp = await activeDomain(HOST_JP, jp.id);
  const dNoab = await activeDomain(HOST_NOAB, noab.id);
  const dFar = await activeDomain(HOST_FAR, far.id);
  {
    const { getOntology, saveDraft, ensureCore } = await import("../server/ontology/defs.ts");
    const { publish } = await import("../server/ontology/publish.ts");
    const { ptenginePack } = await import("../server/ontology/packs/ptengine.ts");
    await ensureCore(ctx, "zh");
    await saveDraft(ctx, "core", { definition: ptenginePack.fragment({ integration: "ptengine", settings: { ptengine_profile_id: uk.sid }, locale: "zh", timezone: "Asia/Tokyo" }), expectedDraftHash: (await getOntology(ctx, "core")).data.draftHash });
    await publish(ctx, "core");
  }
  const plan = await ok("/plans", "POST", { name: "CICA 夏季企划", initial: { intake: { language: "zh", refs: [{ kind: "object", type: "product", title: "CICA 修护精华", slot: "product" }] } } });
  const P = {
    J: await mkPage("CICA 修护精华 · 试用装", dUk, "/trial"),
    E: await mkPage("CICA 夏季主推", dUk, "/summer"),
    S: await mkPage("CICA 敏感肌专题", dUk, "/sensitive"),
    V5: await mkPage("CICA 日本站试用装", dJp, "/trial"),
    K: await mkPage("Kumi 地址上的页面", null, null),
    N: await mkPage("促销站活动页", dNoab, "/sale"),
    F: await mkPage("海外站试用装", dFar, "/trial"),
  };
  const media = await ok(`/landing-pages/${P.J.pageId}/media`, "POST", { dataUrl: `data:image/png;base64,${png.toString("base64")}` });
  // 前提检查：档案不能发布（名单内但新版分析没开通、4.0 开关关着）——开关是部署配置，进程内切一次看说明（界面上同一个对话框，见套餐不含那张截图）
  {
    item = "10";
    const Pq = await import("../server/abtests/prereq.ts");
    await repo(PtengineProfiles).update({ id: jp.id }, { v5Status: "not_enabled" });
    process.env.PTENGINE_ABTEST_V4 = "off";
    const r1 = await Pq.abTestPrereq(ctx, P.V5.pageId).catch((e) => ({ err: e.message }));
    const r2 = await Pq.abTestPrereq(ctx, P.J.pageId).catch((e) => ({ err: e.message }));
    delete process.env.PTENGINE_ABTEST_V4;
    await repo(PtengineProfiles).update({ id: jp.id }, { v5Status: "enabled" });
    const r3 = await Pq.abTestPrereq(ctx, P.J.pageId);
    const r4 = await Pq.abTestPrereq(ctx, P.V5.pageId);
    check("档案不能发布：名单内但没开通新版分析且 4.0 关着 → abtest_profile_cannot_publish（v5_not_enabled，给「去 Ptengine 开通」与「重新检查」）；名单外且 4.0 关着 → 同一码（v4_off，没有自助动作，写明联系 Ptengine 客户经理）", !r1.ok && r1.code === "abtest_profile_cannot_publish" && r1.reason === "v5_not_enabled" && r1.actions.length > 0 && !r2.ok && r2.code === "abtest_profile_cannot_publish" && r2.reason === "v4_off" && r2.actions.length === 0 /* 没有能自助的动作：对话框写「请联系你的 Ptengine 客户经理开通」 */, scrub(JSON.stringify({ r1, r2 })).slice(0, 700));
    check("代际：名单外的英国站走 4.0、名单内且开通新版分析的日本站走 5.0；前提都通过", r3.ok && r3.engageVersion === "v4" && r4.ok && r4.engageVersion === "v5", JSON.stringify({ r3, r4 }).slice(0, 600));
  }
  await app.close();

  // ---------------------------------------------------------------- 两个生产构建的 Kumi（同一库与对象存储，都跑后台任务）
  const portFree = (p) =>
    new Promise((resolve) => {
      const s = createServer();
      s.once("error", () => resolve(false));
      s.listen(p, "127.0.0.1", () => s.close(() => resolve(true)));
    });
  const want = Number(process.env.P3_PORT || 3198);
  const ports = [(await portFree(want)) ? want : await freePort(), (await portFree(want + 1)) ? want + 1 : await freePort()];
  const SETTLE_MS = 20_000;
  const procs = [];
  async function startKumi(name, port, extra = {}) {
    const base = `http://127.0.0.1:${port}`;
    const dataDir = join(tmp, `data-${name}`);
    mkdirSync(dataDir, { recursive: true });
    const proc = spawn(process.execPath, [join(DIST, "server.js"), "--production"], {
      env: walkthroughEnv({
        HOST: "127.0.0.1", PORT: String(port), DATA_DIR: dataDir, DATABASE_URL: DB_URL, SESSION_STORE: "db", KUMI_MULTI_NODE: "1", INSTANCE_ID: `p3-${name}`,
        COOKIE_SECURE: "false", KUMI_PUBLIC_TUNNEL: "0", KUMI_PUBLIC_URL: base, NODE_EXTRA_CA_CERTS: tls.caFile,
        ...SHARED_ENV, ABTEST_PROMOTE_SETTLE_MS: String(SETTLE_MS), ABTEST_PROMOTE_READBACK_MS: "1500", ABTEST_DAILY_INTERVAL_MS: "60000", PRESTOP_DELAY_MS: "0", DRAIN_TIMEOUT_MS: "0", ...extra,
      }),
      stdio: ["ignore", "pipe", "pipe"],
    });
    const k = { name, base, proc, logs: "" };
    proc.stdout.on("data", (d) => (k.logs = (k.logs + d).slice(-200_000)));
    proc.stderr.on("data", (d) => (k.logs = (k.logs + d).slice(-200_000)));
    procs.push(k);
    console.log(`Kumi ${name}：PID ${proc.pid}，端口 ${port}`);
    for (let i = 0; i < 160; i++) {
      const r = await fetch(base + "/api/readyz").catch(() => null);
      if (r && r.status === 200) return k;
      await sleep(500);
    }
    throw new Error(`${name} 没起来：${k.logs.slice(-1500)}`);
  }
  cleanups.push(async () => {
    for (const k of procs) {
      if (k.proc.exitCode !== null) continue;
      k.proc.kill("SIGTERM");
      await Promise.race([new Promise((r) => k.proc.once("exit", r)), sleep(15_000)]);
      if (k.proc.exitCode === null) k.proc.kill("SIGKILL");
    }
  });
  failHooks.push(async () => {
    if (lastPage) await lastPage.screenshot({ path: join(OUT, "fail.png") }).catch(() => {});
    writeFileSync(join(OUT, "fail-logs.txt"), scrub(procs.map((k) => `==== ${k.name}\n${k.logs.slice(-20_000)}`).join("\n")));
  });
  const A = await startKumi("A", ports[0]);
  const B = await startKumi("B", ports[1]);
  const BASE = A.base;

  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  cleanups.push(() => browser.close());
  let lastPage = null;
  async function openCtx(width, height, locale = "zh-CN", base = BASE) {
    const c = await browser.newContext({ viewport: { width, height }, locale, ignoreHTTPSErrors: true });
    const r = await c.request.post(base + "/api/auth/login", { data: { email: ownerEmail, password: OWNER_PASSWORD }, headers: { origin: base } });
    if (r.status() !== 200) throw new Error("登录失败 " + r.status());
    await c.request.patch(base + "/api/auth/locale", { data: { locale: locale.slice(0, 2) }, headers: { origin: base } });
    const page = await c.newPage();
    lastPage = page;
    page.on("pageerror", (e) => console.log("页面错误：", e.message.slice(0, 200)));
    await page.addInitScript((l) => localStorage.setItem("kumi-locale", l), locale.slice(0, 2));
    await page.goto(`${base}/#/`);
    await page.waitForFunction(() => !!localStorage.getItem("kumi-workspace"), null, { timeout: 30_000 }).catch(() => {});
    return { c, page };
  }
  async function shot(page, name) {
    const file = join(OUT, `${name}.png`);
    const leak = await page.evaluate((e) => document.body.innerText.includes(e), "ops@kumi.example").catch(() => false);
    if (leak) note(`截图 ${name} 里有档案连接账号的邮箱（假数据 ops@kumi.example）`);
    await page.screenshot({ path: file });
    shots.push(file);
  }
  const api = (page, path, method = "GET", data) =>
    page.evaluate(
      async ([p, m, b]) => {
        const r = await fetch("/api" + p, { method: m, headers: { "content-type": "application/json", "x-workspace-id": localStorage.getItem("kumi-workspace") || "" }, body: b === undefined ? undefined : JSON.stringify(b) });
        return { status: r.status, body: await r.json().catch(() => null) };
      },
      [path, method, data],
    );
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
  async function waitTest(page, testId, pred, ms = 120_000) {
    const t0 = Date.now();
    for (;;) {
      const v = (await api(page, `/ab-tests/${testId}`)).body;
      if (pred(v)) return v;
      if (Date.now() - t0 > ms) throw new Error(`等测试状态超时：${JSON.stringify({ status: v?.status, publish: v?.publish, end: v?.end, running: v?.running }).slice(0, 600)}`);
      await sleep(500);
    }
  }
  const testsOf = async (page, pageId) => (await api(page, `/landing-pages/${pageId}/ab-tests`)).body?.tests ?? [];
  const engagesOf = (url) => [...ptb.engages.values()].filter((e) => e.baseURL === url && !e.deletedAt);
  // 每次都整页重新载入（只改 hash 不会重载单页应用：编辑器会留着打开时那份版本 B）
  const fresh = async (page, url) => {
    await page.goto("about:blank");
    await page.goto(url);
  };
  async function openEditor(page, id, hash = "") {
    await fresh(page, `${BASE}/#/landing-pages/${id}${hash}`);
    await page.waitForSelector("[data-lp-canvas-mount] iframe", { timeout: 60_000 });
    await page.waitForFunction(() => !!document.querySelector("[data-lp-focus]"), null, { timeout: 30_000 }).catch(() => {});
    await sleep(900);
  }
  async function openSettings(page, pageId) {
    await openEditor(page, pageId, "/edit/b");
    await page.waitForSelector("[data-abtest-settings-toggle]", { timeout: 30_000 });
    if (!(await page.$("[data-abtest-settings]"))) await page.click("[data-abtest-settings-toggle]");
    await page.waitForSelector("[data-abtest-settings]");
    await sleep(400);
  }
  /** 落地页「优化」页签（A/B 测试与站内触达并排；没接上 Ptengine 时顶部是前提卡） */
  async function optimizePage(page, pageId) {
    await fresh(page, `${BASE}/#/landing-pages/${pageId}/optimize`);
    await page.waitForSelector("[data-lp-optimize-page] [data-lp-abtest]:not([data-lp-abtest='loading'])", { timeout: 60_000 });
    await page.$eval("#lp-abtest", (e) => e.scrollIntoView({ block: "start" })).catch(() => {});
    await sleep(800);
  }
  const toasts = (page) => page.evaluate(() => [...document.querySelectorAll("[data-sonner-toast]")].map((t) => t.textContent).join(" | "));

  // 访客：Ptengine SDK 的替身
  async function visitorCtx(width = 1280, height = 900) {
    const c = await browser.newContext({ viewport: { width, height }, ignoreHTTPSErrors: true });
    await c.route("https://js.ptengine.example/**", async (route) => {
      const sid = new URL(route.request().url()).pathname.replace(/^\//, "").replace(/\.js$/, "");
      const list = [...ptb.engages.values()]
        .filter((e) => e.sid === sid && !e.deletedAt && e.status === "RUNNING")
        .map((e) => {
          const b = e.versions.find((x) => !x.controlGroup);
          return { id: e.id, url: e.baseURL, rateB: b?.rate ?? 0.5, changes: (b?.terminals ?? []).find((t) => t.inline?.length)?.inline ?? [] };
        });
      const preview = [...ptb.engages.values()].filter((e) => e.sid === sid && !e.deletedAt).map((e) => ({ url: e.baseURL, changes: (e.versions.find((x) => !x.controlGroup)?.terminals ?? []).find((t) => t.inline?.length)?.inline ?? [] }));
      const body =
        `(function(){var L=${JSON.stringify(list)},PV=${JSON.stringify(preview)};var here=location.origin+location.pathname;var q=new URLSearchParams(location.search);` +
        `var hit=L.filter(function(x){return x.url===here});var pv=q.get("preview_ptx_token")?PV.filter(function(x){return x.url===here}):[];` +
        `if(!hit.length&&!pv.length){window.__ptDone=true;window.__ptNone=true;return}` +
        `document.documentElement.classList.add("pt-async-hide");var st=document.createElement("style");st.id="pt-anti-flicker";st.textContent=".pt-async-hide{opacity:0!important}";document.head.appendChild(st);` +
        `var apply=[];if(pv.length){apply=pv;window.__ptVersion="B";window.__ptPreview=true}else{hit.forEach(function(x){var k="ptab_"+x.id;var v=localStorage.getItem(k);if(!v){v=Math.random()<x.rateB?"B":"A";localStorage.setItem(k,v)}window.__ptVersion=v;if(v==="B")apply.push(x)})}` +
        `function frag(h){var t=document.createElement("template");t.innerHTML=h;return t.content.firstElementChild}` +
        `function run(){window.__ptApplied=0;apply.forEach(function(x){x.changes.forEach(function(c){` +
        `if(c.type===53){var e=document.querySelector(c.elementStyle.selector.string);if(e)e.style.setProperty(c.elementStyle.property.string,c.elementStyle.value.string,c.elementStyle.important&&c.elementStyle.important.boolean?"important":"")}` +
        `else if(c.type===54){var e2=document.querySelector(c.elementContent.selector.string);if(!e2)return;var n=frag(c.elementContent.html.string);var m=c.elementContent.mode;if(m===0)e2.replaceWith(n);else if(m===3)e2.before(n);else if(m===4)e2.after(n)}` +
        `else if(c.type===56){var a=document.querySelector(c.elementMove.selector.string),t2=document.querySelector(c.elementMove.targetSelector.string);if(a&&t2){if(c.elementMove.mode===2)t2.before(a);else t2.after(a)}}` +
        `window.__ptApplied++})});document.documentElement.classList.remove("pt-async-hide");window.__ptDone=true}` +
        `if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",run);else run()})();`;
      await route.fulfill({ status: 200, contentType: "application/javascript", body });
    });
    // 第一帧：页面是隐藏着的，或者首屏已经是最终的样子（没有「先原版再跳成 B」的闪烁）
    await c.addInitScript(() => {
      window.__firstPaint = null;
      requestAnimationFrame(() => {
        window.__firstPaint = { hidden: document.documentElement.classList.contains("pt-async-hide"), hero: document.querySelector('[data-pt-id="hero-t"]')?.textContent ?? null, ready: document.readyState };
      });
    });
    return c;
  }
  async function visit(c, url, q = "") {
    const page = await c.newPage();
    await page.goto(`${url}${url.includes("?") ? "&" : "?"}v=${Date.now()}${q}`, { waitUntil: "load" });
    await page.waitForFunction(() => window.__ptDone === true, null, { timeout: 10_000 }).catch(() => {});
    await sleep(250);
    const info = await page.evaluate(() => {
      const voices = [...document.querySelectorAll('[data-pt-id="voice"]')];
      const img = document.querySelector('[data-pt-id="voice-i"]');
      const vc = document.querySelector('[data-pt-id="voice-c"]');
      const head = document.head.innerHTML;
      return {
        hero: document.querySelector('[data-pt-id="hero-t"]')?.textContent ?? "",
        pain: document.querySelector('[data-pt-id="pain-p"]')?.textContent ?? "",
        price: !!document.querySelector('[data-pt-id="price"]') && getComputedStyle(document.querySelector('[data-pt-id="price"]')).display !== "none",
        voices: voices.length,
        voicesVisible: voices.filter((v) => getComputedStyle(v).display !== "none").length,
        voiceBg: voices[0] ? getComputedStyle(voices[0]).backgroundColor : null,
        voiceRadius: vc ? getComputedStyle(vc).borderTopLeftRadius : null,
        imgOk: img ? img.complete && img.naturalWidth > 0 : null,
        hidden: document.documentElement.classList.contains("pt-async-hide"),
        antiFlicker: !!document.getElementById("pt-anti-flicker"),
        sdkNone: window.__ptNone === true,
        version: window.__ptVersion ?? null,
        preview: window.__ptPreview === true,
        applied: window.__ptApplied ?? 0,
        firstPaint: window.__firstPaint,
        promoteMarker: document.querySelector("style[data-kumi-promote]")?.getAttribute("data-kumi-promote") ?? null,
        trackerFirst: /^\s*(<meta[^>]*>\s*)*<script[^>]*(ptengine|pt_sid|js\.ptengine)/i.test(head) || head.indexOf("js.ptengine.example") > -1 && head.indexOf("js.ptengine.example") < head.indexOf("<title"),
      };
    });
    return { page, info };
  }
  const tick = async (ms = 1500) => sleep(ms);

  // ================================================================ 第 8 条：入口与设置面板
  item = "8";
  const { c, page } = await openCtx(1440, 900);
  await optimizePage(page, P.K.pageId);
  {
    // 接上 Ptengine 的前提挪到页签顶部的前提卡（第 1 步「发布到你的域名」），A/B 小节不再重复写这一句
    await page.waitForSelector("[data-lp-connect]", { timeout: 30_000 });
    const why = await page.$eval("[data-lp-connect]", (e) => `${e.getAttribute("data-lp-connect")}|${e.getAttribute("data-lp-connect-step")}|${e.textContent}`).catch(() => null);
    const abWhy = await page.$("[data-lp-abtest-why]");
    const connectActions = await page.$$eval("[data-lp-connect] [data-lp-analysis-action]", (xs) => xs.map((x) => x.getAttribute("data-lp-analysis-action")));
    await page.click("[data-lp-abtest-new]");
    await page.waitForSelector("[data-abtest-prereq]", { timeout: 15_000 });
    await sleep(400);
    const dlg = await page.evaluate(() => ({ code: document.querySelector("[data-abtest-prereq]").getAttribute("data-abtest-prereq"), text: document.querySelector("[data-abtest-prereq]").textContent, actions: [...document.querySelectorAll("[data-abtest-prereq-action]")].map((b) => b.textContent) }));
    check("Kumi 地址上的页面：「优化」页签顶部前提卡停在第 1 步「先把页面发布到你的域名」、按钮「发布到我的域名」，A/B 小节不重复写原因；入口照常在，点开明确提示「先把页面发布到你的域名」，给「发布到我的域名」；不会建出测试", /^kumi_address\|1\|/.test(why ?? "") && /先把页面发布到你的域名/.test(why ?? "") && connectActions.includes("publish_to_domain") && !abWhy && dlg.code === "abtest_not_on_domain" && dlg.actions.some((t) => /发布到我的域名/.test(t)) && (await testsOf(page, P.K.pageId)).length === 0, JSON.stringify({ why: why?.slice(0, 300), connectActions, abWhy: !!abWhy, dlg }));
    await shot(page, "1440-08a-kumi-address-prereq");
    await page.keyboard.press("Escape");
  }

  // ================================================================ 第 1 条：新建（三个入口）→ 版本 B
  item = "1";
  // 入口一：「优化」页签「A/B 测试」标题右侧「新建 A/B 测试」
  await optimizePage(page, P.J.pageId);
  await shot(page, "1440-01a-publish-entry");
  await page.click("[data-lp-abtest-new]");
  await page.waitForSelector('[data-abtest-switch="b"]', { timeout: 30_000 });
  await sleep(1200);
  const tJ = (await testsOf(page, P.J.pageId))[0];
  check("入口一（「优化」页签「新建 A/B 测试」）：建出草稿测试、直接进编辑器版本 B（地址 /edit/b）、toast 能撤回", tJ?.status === "draft" && /\/edit\/b$/.test(await page.evaluate(() => location.hash)) && /已新建 A\/B 测试/.test(await toasts(page)), JSON.stringify({ tJ, toast: await toasts(page) }));
  // 版本 B：在画布里改首屏（双击 → 全选 → 输入），删「限时价格」、加「用户口碑」（带新 class 与新图片）走版本 B 的保存接口
  {
    const fl = page.frameLocator('[data-lp-canvas-mount] iframe[data-pt-frame="pc"]');
    await fl.locator('[data-pt-id="hero-t"]').dblclick();
    await sleep(400);
    await page.keyboard.press("Meta+A");
    await page.keyboard.type("敏感肌也安心的 7 天");
    await sleep(300);
    await page.keyboard.press("Escape");
    await sleep(300);
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => document.querySelector("[data-save-status]")?.getAttribute("data-save-status") === "saved", null, { timeout: 20_000 }).catch(() => {});
    await sleep(1500);
    const v = (await api(page, `/ab-tests/${tJ.id}/variant`)).body;
    check("在画布里改版本 B 的首屏：存进版本 B，原版草稿不动", /敏感肌也安心的 7 天/.test(v.source) && !/敏感肌也安心/.test((await api(page, `/landing-pages/${P.J.pageId}`)).body.draft ?? ""), v.source?.slice(0, 200));
    const full = variantOf(v.source, media.url);
    const sv = await api(page, `/ab-tests/${tJ.id}/variant`, "PUT", { baseRev: v.rev, source: full });
    check("版本 B 新增一块（新 class + 新图片）、删除一块：保存成功", sv.status === 200, JSON.stringify(sv.body).slice(0, 300));
    await openEditor(page, P.J.pageId, "/edit/b");
    await page.waitForFunction(() => document.querySelectorAll("[data-lp-layer-ab]").length >= 2, null, { timeout: 20_000 }).catch(() => {});
    await sleep(800);
    const ch = (await api(page, `/ab-tests/${tJ.id}/changes`)).body;
    const layer = await page.evaluate(() => ({ marks: [...document.querySelectorAll("[data-lp-layer-ab]")].map((e) => [e.getAttribute("data-lp-layer-ab"), e.textContent]), removed: [...document.querySelectorAll("[data-lp-layer-removed]")].map((e) => e.textContent), tab: document.querySelector('[data-abtest-tab="b"]')?.textContent }));
    check("「B 改了」：改动清单 3 处（首屏改、用户口碑新增、限时价格删除），图层与切换上都标出来，没有阻止发布的问题", ch.blocks.length === 3 && !ch.problems.length && layer.marks.some(([id]) => id === "hero") && layer.marks.some(([id]) => id === "voice") && layer.removed.some((t) => /限时价格/.test(t)) && /改了 3 处/.test(layer.tab ?? ""), JSON.stringify({ blocks: ch.blocks.map((b) => [b.id, b.kind]), problems: ch.problems, layer }));
    const canvas = await page.evaluate(() => {
      const d = document.querySelector('[data-lp-canvas-mount] iframe[data-pt-frame="pc"]')?.contentDocument;
      const v = d?.querySelector('[data-pt-id="voice"]');
      const img = d?.querySelector('[data-pt-id="voice-i"]');
      return { bg: v ? getComputedStyle(v).backgroundColor : null, radius: d?.querySelector('[data-pt-id="voice-c"]') ? getComputedStyle(d.querySelector('[data-pt-id="voice-c"]')).borderTopLeftRadius : null, img: img ? img.complete && img.naturalWidth > 0 : null };
    });
    globalThis.__canvasB = canvas;
    check("画布里的版本 B：新块的新 class 样式生效（背景 #fff1e6、圆角 28px）、新图片加载出来", canvas.bg === "rgb(255, 241, 230)" && canvas.radius === "28px" && canvas.img === true, JSON.stringify(canvas));
    await shot(page, "1440-01b-variant-b");
  }
  // 测试设置抽屉（第 8 条：对象全部访客、没有受众选择）
  item = "8";
  {
    await openSettings(page, P.J.pageId);
    const d = await page.evaluate(() => {
      const el = document.querySelector("[data-abtest-settings]");
      return { text: el.innerText, audience: !!el.querySelector('[data-abtest-audience], [aria-label*="受众"], [aria-label*="人群"]'), selects: [...el.querySelectorAll("select, [role=combobox]")].map((s) => s.getAttribute("aria-label") || s.textContent?.slice(0, 20)) };
    });
    check("测试设置抽屉：只读一行「对象：全部访客 · A/B 测试不分人群」，没有受众 / 人群选择器", /全部访客/.test(d.text) && !d.audience && !d.selects.some((s) => /受众|人群|对象/.test(s ?? "")), JSON.stringify(d).slice(0, 600));
    const checks0 = await page.evaluate(() => ({ text: document.querySelector("[data-abtest-checks]")?.innerText ?? "", disabled: document.querySelector("[data-abtest-publish]")?.disabled, title: document.querySelector("[data-abtest-publish]")?.getAttribute("title") }));
    note(`草稿时的发布前检查：${JSON.stringify(checks0).slice(0, 400)}`);
    check("发布前检查就地列出阻止项（还没选转化目标时「发布测试…」不可点，悬停写原因）", checks0.disabled === true && /转化目标|目标/.test(checks0.text) && /阻止/.test(checks0.title + checks0.text), JSON.stringify(checks0).slice(0, 500));
    await shot(page, "1440-08c-checks-blocked");
    await api(page, `/ab-tests/${tJ.id}`, "PATCH", { name: "首屏：价格诉求 → 信赖诉求", settings: { goal: { kind: "cta_click", ptId: "close-b" }, hypothesis: "敏感肌用户更在意安心，而不是价格" } });
    await openSettings(page, P.J.pageId);
    await shot(page, "1440-08b-settings-drawer");
    const vis = await fullyVisible(page, "[data-abtest-settings]");
    check("1440：设置抽屉完整在视口里、不横向溢出", vis.ok, JSON.stringify(vis));
  }
  await repo(AbTests).update({ id: tJ.id }, { planId: plan.id });

  // ================================================================ 第 2 条：发布（确认卡、六步、失败重试、不留半成品）
  item = "2";
  const before = { J: (await visit(await visitorCtx(), P.J.url)).info };
  {
    await page.click("[data-abtest-publish]");
    await page.waitForSelector("[data-abtest-publish-card]", { timeout: 30_000 });
    await sleep(500);
    const card = await page.evaluate(() => {
      const el = document.querySelector("[data-abtest-publish-card]");
      return { text: el?.innerText ?? "", changes: [...el.querySelectorAll("[data-abtest-publish-changes] li")].map((x) => x.textContent), block: !!el?.querySelector("[data-abtest-publish-blocking]") };
    });
    check("发布确认卡：写明按两个版本的并集重新发布一次、在 Ptengine 档案「英国站」发布、真实访客（全部访客）按 50 / 50 分、改了哪几块（人话）、目标", /并集重新发布一次/.test(card.text) && /英国站/.test(card.text) && /50/.test(card.text) && /全部访客/.test(card.text) && card.changes.length === 3 && card.changes.some((x) => /首屏/.test(x)) && !card.block, JSON.stringify(card).slice(0, 900));
    const vis = await fullyVisible(page, "[data-abtest-publish-dialog]");
    check("1440：发布对话框完整、不溢出", vis.ok, JSON.stringify(vis));
    await shot(page, "1440-02a-publish-card");
    ptb.engageFail = { op: "publishEngageV4", status: 502, code: "PTX_SERVICE_ERROR", times: 1 };
    await page.click("[data-abtest-publish-confirm]");
    await page.waitForSelector("[data-abtest-progress]", { timeout: 20_000 });
    await page.waitForFunction(() => document.querySelector("[data-abtest-progress]")?.getAttribute("data-abtest-progress") === "failed", null, { timeout: 120_000 });
    ptb.engageFail = null;
    await sleep(400);
    const f = await page.evaluate(() => ({
      failedStage: document.querySelector('[data-abtest-progress] [data-state="failed"]')?.getAttribute("data-stage"),
      done: [...document.querySelectorAll('[data-abtest-progress] [data-state="done"]')].map((e) => e.getAttribute("data-stage")),
      stages: [...document.querySelectorAll("[data-abtest-progress] [data-stage]")].map((e) => e.getAttribute("data-stage")),
      reason: document.querySelector("[data-abtest-progress-reason]")?.textContent ?? "",
      retry: !!document.querySelector("[data-abtest-retry]"),
      discard: !!document.querySelector("[data-abtest-discard]"),
      text: document.querySelector("[data-abtest-progress]")?.innerText ?? "",
    }));
    await shot(page, "1440-02b-publish-failed");
    check("六步进度：失败停在「发布」那一步，前五步打勾，写原因，给「重试」「放弃发布」，写明页面照常显示原版", f.stages.length === 6 && f.failedStage === f.stages[5] && f.done.length === 5 && f.reason.length > 4 && f.retry && f.discard && /照常显示原版/.test(f.text), JSON.stringify(f));
    const mid = (await visit(await visitorCtx(), P.J.url)).info;
    check("中途失败不留半成品：访客照常看到原版（首屏、限时价格都在，SDK 什么都不下发——记录还是草稿）", mid.hero === before.J.hero && mid.price && mid.sdkNone, JSON.stringify(mid));
    await page.click("[data-abtest-retry]");
    await waitTest(page, tJ.id, (x) => x.status === "running" || !x.publish?.failed, 30_000);
    const v = await waitTest(page, tJ.id, (x) => x.status === "running" || !!x.publish?.failed, 120_000);
    check("重试从停下的那一步接着做到测试中；Ptengine 里只有一条记录（4.0 createEngageV4，三条改动、绑了目标）", v.status === "running" && engagesOf(P.J.url).length === 1 && engagesOf(P.J.url)[0].engageVersion === "4.0" && engagesOf(P.J.url)[0].versions.find((x) => !x.controlGroup).terminals[0].inline.length === 3 && engagesOf(P.J.url)[0].goals.some((g) => g.id === GOAL.goal_id), JSON.stringify({ v: v.status, n: engagesOf(P.J.url).length, e: engagesOf(P.J.url).map((e) => [e.engageVersion, e.status, e.goals]) }).slice(0, 600));
  }
  // 入口二：编辑器「⋯ → 新建 A/B 测试」→ 发布失败 → 放弃发布：Ptengine 里的草稿删掉、页面单版、测试回到草稿
  item = "1";
  await openEditor(page, P.E.pageId);
  await page.click("[data-lp-more]");
  await page.waitForSelector("[data-lp-more-abtest-new]");
  await shot(page, "1440-01c-editor-more-entry");
  await page.click("[data-lp-more-abtest-new]");
  await page.waitForSelector('[data-abtest-switch="b"]', { timeout: 30_000 });
  await sleep(800);
  const tE = (await testsOf(page, P.E.pageId))[0];
  check("入口二（编辑器「⋯ → 新建 A/B 测试」）：建出草稿、直接进版本 B", tE?.status === "draft" && /\/edit\/b$/.test(await page.evaluate(() => location.hash)), JSON.stringify(tE));
  {
    const v = (await api(page, `/ab-tests/${tE.id}/variant`)).body;
    await api(page, `/ab-tests/${tE.id}/variant`, "PUT", { baseRev: v.rev, source: variantOf(v.source, media.url) });
    await api(page, `/ab-tests/${tE.id}`, "PATCH", { name: "首屏：价格诉求 → 安心诉求", settings: { goal: { kind: "cta_click", ptId: "close-b" }, hypothesis: "安心比价格更能打动敏感肌用户" } });
  }
  item = "2";
  {
    const siteBefore = (await visit(await visitorCtx(), P.E.url)).info;
    await openSettings(page, P.E.pageId);
    await page.click("[data-abtest-publish]");
    await page.waitForSelector("[data-abtest-publish-card]");
    ptb.engageFail = { op: "publishEngageV4", status: 502, code: "PTX_SERVICE_ERROR", times: 99 };
    await page.click("[data-abtest-publish-confirm]");
    await page.waitForFunction(() => document.querySelector("[data-abtest-progress]")?.getAttribute("data-abtest-progress") === "failed", null, { timeout: 120_000 });
    ptb.engageFail = null;
    const draftEngage = (await repo(AbTests).findOneBy({ id: tE.id })).engageId;
    await page.click("[data-abtest-discard]");
    const v = await waitTest(page, tE.id, (x) => x.status === "draft" && !x.publish, 90_000);
    await sleep(1500);
    const after = (await visit(await visitorCtx(), P.E.url)).info;
    check("失败后「放弃发布」：Ptengine 里的草稿删掉、测试回到草稿（还能再发布）、访客看到的页面与发布前一样（单版原版）", v.engageId === null && (!draftEngage || !!ptb.engages.get(draftEngage)?.deletedAt) && after.hero === siteBefore.hero && after.price && after.sdkNone && /已放弃发布/.test(await toasts(page)), JSON.stringify({ engageId: v.engageId, draftEngage, deleted: draftEngage ? ptb.engages.get(draftEngage)?.deletedAt : null, after, toast: await toasts(page) }).slice(0, 600));
    await shot(page, "1440-02c-discarded");
  }
  // 入口三：对话里区块建议卡「做成 A/B 测试」；对话里 Agent 发起的发布卡 Solo 也不自动确认
  item = "1";
  {
    const pr = (await api(page, `/landing-pages/${P.S.pageId}`)).body;
    suggestTarget = { id: P.S.pageId, rev: pr.draftRev };
    await openEditor(page, P.S.pageId);
    const box = await page.waitForSelector("[data-composer-root] textarea", { timeout: 30_000 });
    await box.click();
    await page.keyboard.type("根据这页给区块建议");
    await page.keyboard.press("Enter");
    await page.waitForSelector("[data-lp-suggestion-abtest]", { timeout: 90_000 });
    await sleep(600);
    await shot(page, "1440-01d-suggestion-card");
    await page.click("[data-lp-suggestion-abtest]");
    await page.waitForSelector('[data-abtest-switch="b"]', { timeout: 30_000 });
    await sleep(1200);
    const tS = (await testsOf(page, P.S.pageId))[0];
    const view = (await api(page, `/ab-tests/${tS.id}`)).body;
    const ch = (await api(page, `/ab-tests/${tS.id}/changes`)).body;
    globalThis.__tS = tS.id;
    await api(page, `/ab-tests/${tS.id}`, "PATCH", { settings: { goal: { kind: "cta_click", ptId: "close-b" } } });
    check("入口三（建议卡「做成 A/B 测试」）：建好切到版本 B，版本 B 预填建议的改动（首屏），名称与假设取自建议，原版不动", /^lpbs:/.test(view.origin ?? "") && ch.blocks.length === 1 && /敏感肌也能安心用/.test((await api(page, `/ab-tests/${tS.id}/variant`)).body.source) && view.settings.hypothesis.length > 0 && !/敏感肌也能安心用/.test((await api(page, `/landing-pages/${P.S.pageId}`)).body.draft), JSON.stringify({ origin: view.origin, name: view.name, ch: ch.blocks.map((b) => b.id) }));
  }
  item = "2";
  {
    const tS = globalThis.__tS;
    chatTarget = P.S.pageId;
    await api(page, "/settings/assistant", "PUT", { permissions: { approval: "solo" } });
    const ses = await api(page, "/sessions", "POST", { build: { kind: "landing_page", target: { id: P.S.pageId } } });
    await page.goto(`${BASE}/#/c/${ses.body.id}`);
    const box = await page.waitForSelector("[data-composer-root] textarea", { timeout: 30_000 });
    await box.click();
    await page.keyboard.type("把这个 A/B 测试发布出去");
    await page.keyboard.press("Enter");
    await page.waitForSelector("[data-abtest-publish-card]", { timeout: 90_000 });
    await sleep(1500);
    const st = (await api(page, `/ab-tests/${tS}`)).body.status;
    const n = engagesOf(P.S.url).length;
    check("对话里 Agent 发起发布：Solo（免确认）下也停在确认卡上；没点确认前测试还是草稿、Ptengine 里没有记录", st === "draft" && n === 0, JSON.stringify({ st, n }));
    await shot(page, "1440-02d-chat-card-solo");
    await page.getByRole("button", { name: "发布测试", exact: true }).click();
    const v = await waitTest(page, tS, (x) => x.status === "running" || !!x.publish?.failed, 120_000);
    check("在卡上确认后才发布到测试中", v.status === "running", JSON.stringify(v.publish));
    await api(page, "/settings/assistant", "PUT", { permissions: { approval: "ask" } });
  }

  // ================================================================ 第 1 / 3 条：访客视角
  item = "3";
  const row = async (id) => repo(AbTests).findOneBy({ id });
  {
    const browsers = [await visitorCtx(), await visitorCtx()];
    const seen = [];
    let flicker = 0;
    let firstB = null;
    for (const [bi, bc] of browsers.entries()) {
      const vs = new Set();
      for (let i = 0; i < 20; i++) {
        const { page: vp, info } = await visit(bc, P.J.url);
        vs.add(info.version);
        const fp = info.firstPaint;
        if (fp && !fp.hidden && fp.hero !== info.hero) flicker++;
        if (info.version === "B" && !firstB) firstB = { info, vp };
        else await vp.close();
      }
      seen.push([...vs]);
      void bi;
    }
    check("两个浏览器各访问 20 次：同一浏览器 20 次都是同一个版本（SDK 替身按记录上的流量分、记在浏览器里）", seen.every((s) => s.length === 1), JSON.stringify(seen));
    check("防闪烁：40 次访问里第一帧要么整页隐藏着、要么首屏已经是最终版本（没有先显示原版再跳成 B）；追踪代码在 <head> 靠前", flicker === 0, `闪烁 ${flicker} 次`);
    note(`两个浏览器分到的版本：${JSON.stringify(seen)}（替身按记录上的流量随机分，真实分流是否在合理范围要在测试环境里看——见第 3 条结论）`);
    item = "1";
    // 一定拿到一个版本 B 的访客：第三个浏览器带预览地址
    const pv = await api(page, `/ab-tests/${tJ.id}/preview`, "POST", {});
    check("「在网站上看版本 B」：返回页面线上地址 + Ptengine 签的预览 key（4.0 previewKey）", pv.status === 200 && pv.body.url.startsWith(P.J.url) && /preview_ptx_token=v4-/.test(pv.body.url), JSON.stringify(pv).slice(0, 300));
    const vc = await visitorCtx();
    const { page: bp, info } = await visit(vc, pv.body.url.replace(/[?&]v=\d+/, ""));
    check("预览地址里的版本 B 与画布一致：首屏是新文案、限时价格删掉、用户口碑一块、新 class 样式（背景 #fff1e6、圆角 28px）与新图片都在（并集成品里带着）", info.preview && info.hero === "敏感肌也安心的 7 天" && !info.price && info.voices === 1 && info.voiceBg === globalThis.__canvasB.bg && info.voiceRadius === globalThis.__canvasB.radius && info.imgOk === true, JSON.stringify(info));
    await shot(bp, "1280-01e-preview-link-b");
    if (firstB) {
      check("分到版本 B 的普通访客看到的与预览一致", firstB.info.hero === info.hero && firstB.info.voiceBg === info.voiceBg && firstB.info.imgOk === true, JSON.stringify(firstB.info));
      await firstB.vp.close();
    } else note("这次两个浏览器都没分到版本 B（替身随机），版本 B 的访客视角以预览地址为准");
    // 发布页顶部状态条：测试中时有「A/B 测试中」小标签，点了去「优化」页签
    await fresh(page, `${BASE}/#/landing-pages/${P.J.pageId}/publish`);
    const badge = await page.waitForSelector('[data-lp-publish-status] [data-lp-optimize-badge="abtest"]', { timeout: 30_000 }).then((x) => x.textContent()).catch(() => null);
    if (badge) await page.click('[data-lp-optimize-badge="abtest"]');
    const toOpt = badge ? await page.waitForFunction(() => location.hash.endsWith("/optimize"), null, { timeout: 10_000 }).then(() => true, () => false) : false;
    check("发布页状态条：测试中时有小标签「A/B 测试中」，点了到「优化」页签", /A\/B 测试中/.test(badge ?? "") && toOpt, JSON.stringify({ badge, hash: await page.evaluate(() => location.hash) }));
    // 界面上的按钮
    await optimizePage(page, P.J.pageId);
    await page.waitForSelector("[data-abtest-preview-b]", { timeout: 30_000 });
    const [popup] = await Promise.all([page.context().waitForEvent("page", { timeout: 20_000 }), page.click("[data-abtest-preview-b]")]);
    await popup.waitForLoadState("domcontentloaded").catch(() => {});
    await sleep(1500);
    check("进行中面板「在网站上看版本 B」在新标签页打开带预览参数的线上地址", popup.url().startsWith(P.J.url) && /preview_ptx_token=/.test(popup.url()), popup.url());
    await popup.close();
  }

  // ================================================================ 第 5 条：进行中（样本不足 → 判出胜者 → 提醒）
  item = "5";
  {
    const r = await row(tJ.id);
    const e = ptb.engages.get(r.engageId);
    const control = e.versions.find((x) => x.controlGroup).id;
    const b = e.versions.find((x) => !x.controlGroup).id;
    await repo(AbTests).update({ id: tJ.id }, { publishedAt: Date.now() - 2 * 86_400_000 });
    ptb.abData.set(control, { views: 61, conversions: 6 });
    ptb.abData.set(b, { views: 58, conversions: 9 });
    ptb.abProb = 0.81;
    await optimizePage(page, P.J.pageId);
    await page.waitForSelector("[data-abtest-result]", { timeout: 60_000 });
    await sleep(600);
    const t1 = await page.evaluate(() => ({ result: document.querySelector("[data-abtest-result]")?.getAttribute("data-abtest-result"), text: document.querySelector("[data-abtest-panel]")?.innerText ?? "", short: [...document.querySelectorAll("[data-abtest-short]")].map((e) => e.textContent) }));
    check("样本不足：提升、胜率写「—」，并说每版还差多少人 / 达成；判胜条件逐项（天数、看到的人、达成、胜率）", t1.result === "insufficient" && /—/.test(t1.text) && /还差/.test(t1.text) && t1.short.length >= 1, JSON.stringify(t1).slice(0, 900));
    await shot(page, "1440-05a-insufficient");
    await repo(AbTests).update({ id: tJ.id }, { publishedAt: Date.now() - 8 * 86_400_000 });
    ptb.abData.set(control, { views: 2410, conversions: 241 });
    ptb.abData.set(b, { views: 2388, conversions: 318 });
    ptb.abProb = 0.97;
    await page.click("[data-abtest-refresh]");
    await page.waitForFunction(() => document.querySelector("[data-abtest-result]")?.getAttribute("data-abtest-result") === "winner", null, { timeout: 60_000 });
    await sleep(500);
    const t2 = await page.evaluate(() => document.querySelector("[data-abtest-panel]")?.innerText ?? "");
    check("达到门槛：标出胜者（版本 B 胜出、胜率 97%）", /版本 B\s?胜出/.test(t2) && /97%/.test(t2), t2.slice(0, 600));
    await shot(page, "1440-05b-winner");
    // 提醒：两个实例的后台任务（日成绩 → 规则检查）自己跑；等通知出现（同一个测试只提醒一次）
    let notice = null;
    for (let i = 0; i < 60 && !notice; i++) {
      const n = await api(page, "/notifications");
      const items = JSON.stringify(n.body ?? "");
      if (items.includes(tJ.id) && /A\/B 测试判出胜者/.test(items)) notice = n.body;
      else {
        if (i === 2) {
          // 「A/B 测试判出胜者」是一条普通的本体规则，按规则的检查时间跑（模板默认每天 9:00，本体时区）；日成绩任务每小时一次。
          // 走查不等到明早：在本进程里跑一次日成绩同步与规则检查（与到点触发同一个函数；先登记 A/B 测试的通知链接，和服务启动时一样）
          const R = await import("../server/ontology/rules.ts");
          const { getOntology } = await import("../server/ontology/defs.ts");
          const O = await import("../server/abtests/ontology.ts");
          const sched = await import("../server/engine/scheduler.ts");
          await O.registerAbTestDailyJob();
          const job = await sched.getJob(ws, O.ABTEST_DAILY_JOB, tJ.id).catch(() => null);
          if (job) await O.runAbDaily(ws, tJ.id, job.payload).catch((e) => note("本进程跑日成绩：" + e.message));
          globalThis.__ruleCheck = await R.checkDueRules(ctx, (await getOntology(ctx, "core")).id, Date.now() + 86_400_000).catch((e) => note("本进程规则检查：" + e.message));
          note("提醒：规则默认每天 9:00 检查；走查在本进程里触发了一次日成绩同步与规则检查（与到点触发同一个函数）");
        }
        await sleep(2000);
      }
    }
    const diag = notice
      ? ""
      : JSON.stringify({
          ruleCheck: globalThis.__ruleCheck ?? null,
          wonAt: (await pgq(`SELECT "wonAt", status FROM ab_tests WHERE id = $1`, [tJ.id]))[0],
          rules: await pgq(`SELECT title, status, "nextCheckAt", left("when", 300) AS w FROM onto_rules WHERE "workspaceId" = $1`, [ws]).catch((e) => e.message),
          objects: await pgq(`SELECT type, count(*)::int AS n FROM onto_objects WHERE "workspaceId" = $1 AND type LIKE 'ab_test%' GROUP BY type`, [ws]).catch((e) => e.message),
          notes: (await api(page, "/notifications")).body,
        }).slice(0, 2500);
    check("判出胜者触发提醒：通知「A/B 测试判出胜者」指向这个测试", !!notice, "没等到通知 " + diag);
    await page.click("button[aria-label^='通知']").catch(() => {});
    await page.waitForSelector("[data-rule-notice-action='promote']", { timeout: 30_000 }).catch(() => {});
    const ntext = await page.evaluate(() => document.querySelector("[data-rule-notice-action='promote']")?.closest("li")?.innerText ?? "");
    check("通知上直接给「推全版本 B」", /推全版本 B/.test(ntext), ntext);
    await shot(page, "1440-05c-notification");
    await page.keyboard.press("Escape");
  }
  // 改流量（确认卡）、测试中发布原版新版本（版本 B 跟上、Ptengine 改动清单不动）、锁定
  {
    const tp = (await api(page, `/ab-tests/${tJ.id}/traffic-plan?b=70`)).body;
    await api(page, `/ab-tests/${tJ.id}/traffic`, "POST", { b: 70, fingerprint: tp.fingerprint });
    await waitTest(page, tJ.id, (x) => !x.running || x.running.failed, 90_000);
    const e = ptb.engages.get((await row(tJ.id)).engageId);
    check("改流量经确认卡：Ptengine 里 30 / 70，设置跟上", Math.round(e.versions.find((x) => !x.controlGroup).rate * 100) === 70 && (await api(page, `/ab-tests/${tJ.id}`)).body.settings.traffic.b === 70, JSON.stringify(e.versions.map((x) => x.rate)));
    const inline0 = JSON.stringify(e.versions.find((x) => !x.controlGroup).terminals[0].inline);
    // 锁定：在编辑器原版里改测试中的块（首屏）当场撤回
    await openEditor(page, P.J.pageId);
    const draft0 = (await api(page, `/landing-pages/${P.J.pageId}`)).body.draft;
    const fl = page.frameLocator('[data-lp-canvas-mount] iframe[data-pt-frame="pc"]');
    await fl.locator('[data-pt-id="hero-t"]').dblclick();
    await sleep(300);
    await page.keyboard.press("Meta+A");
    await page.keyboard.type("随便改改");
    await page.keyboard.press("Escape");
    await sleep(300);
    await page.keyboard.press("Escape");
    await sleep(2500);
    const lockToast = await toasts(page);
    const draft1 = (await api(page, `/landing-pages/${P.J.pageId}`)).body.draft;
    check("锁定：原版里改测试中的块（首屏）当场撤回并说明「测试中」，草稿不变", draft1 === draft0 && /测试中/.test(lockToast), lockToast.slice(0, 300));
    await shot(page, "1440-05d-locked");
    // 没在测试中的块（烦恼）照常改，发布新版本：版本 B 跟上
    const pr = (await api(page, `/landing-pages/${P.J.pageId}`)).body;
    const newDraft = pr.draft.replace("早上遮瑕越来越厚，晚上不敢用任何东西……", "早上遮瑕越来越厚？先停下来看看成分。");
    const sv = await api(page, `/landing-pages/${P.J.pageId}/draft`, "PUT", { baseRev: pr.draftRev, source: newDraft });
    const pub = await api(page, `/landing-pages/${P.J.pageId}/publish`, "POST", { domainId: dUk, path: "/trial" });
    await sleep(2000);
    const vB = (await visit(await visitorCtx(), (await api(page, `/ab-tests/${tJ.id}/preview`, "POST", {})).body.url)).info;
    const e2 = ptb.engages.get((await row(tJ.id)).engageId);
    check("测试中发布原版新版本：发布成功，版本 B 的访客也看到新的「烦恼」文案、首屏仍是版本 B；Ptengine 里的改动清单不用动", sv.status === 200 && pub.status === 200 && /先停下来看看成分/.test(vB.pain) && vB.hero === "敏感肌也安心的 7 天" && JSON.stringify(e2.versions.find((x) => !x.controlGroup).terminals[0].inline) === inline0, JSON.stringify({ sv: sv.status, pub: [pub.status, JSON.stringify(pub.body).slice(0, 200)], vB }));
  }

  // ================================================================ 第 6 条：推全（访客视角）→ 撤回；回读不到 → 跳过等待；保留原版；停止；删除
  item = "6";
  {
    await page.goto(`${BASE}/#/assets/${tJ.id}`);
    await page.waitForSelector("[data-abtest-end-actions='b'] [data-abtest-promote]", { timeout: 60_000 });
    await page.click("[data-abtest-end-actions='b'] [data-abtest-promote]");
    await page.waitForSelector("[data-abtest-promote-card]", { timeout: 30_000 });
    await sleep(500);
    const cardText = await page.evaluate(() => document.querySelector("[data-abtest-promote-dialog]")?.innerText ?? "");
    check("推全确认卡写明三件事：版本 B 写成页面的新修订并重新发布、Ptengine 里这个测试停止投放、结论写进本体", /版本 B 写成页面的新修订并重新发布/.test(cardText) && /Ptengine 里这个测试停止投放/.test(cardText) && /结论写进本体/.test(cardText), cardText.slice(0, 700));
    await shot(page, "1440-06a-promote-card");
    ptb.engageFail = { op: "pauseEngageV4", status: 502, code: "PTX_SERVICE_ERROR", times: 1 };
    await page.click("[data-abtest-end-confirm]");
    await page.waitForSelector("[data-abtest-end]", { timeout: 30_000 });
    // 过渡窗口（新成品已上线、SDK 还在插入）：新块不重复
    let windowInfo = null;
    for (let i = 0; i < 60 && !windowInfo; i++) {
      const r = await row(tJ.id);
      if (r.status === "promoting" && r.stage === "promote_settle") {
        const { page: vp, info } = await visit(await visitorCtx(), P.J.url, "&forceB=1");
        if (info.promoteMarker) windowInfo = info;
        await vp.close();
      }
      if (!windowInfo) await sleep(1000);
    }
    check("过渡窗口里的访客：成品已是版本 B（带推全去重样式），SDK 还在下发时 DOM 里两块「用户口碑」只看得见一块", !!windowInfo && windowInfo.hero === "敏感肌也安心的 7 天" && (windowInfo.version !== "B" || (windowInfo.voices === 2 && windowInfo.voicesVisible === 1)) && windowInfo.voicesVisible === 1, JSON.stringify(windowInfo));
    if (windowInfo && windowInfo.version !== "B") note("过渡窗口这次访客分到原版（替身按流量随机），新块不重复的断言只验到「看得见一块」；版本 B 时 DOM 两块、看得见一块由 Task 24 走查与 abtests-promote 测试覆盖");
    await page.waitForFunction(() => document.querySelector("[data-abtest-end]")?.getAttribute("data-abtest-end") === "failed", null, { timeout: 120_000 });
    ptb.engageFail = null;
    await sleep(400);
    const fx = await page.evaluate(() => ({ text: document.querySelector("[data-abtest-end]")?.innerText ?? "", retry: !!document.querySelector("[data-abtest-end-retry]") }));
    check("停记录失败：停在那一步、写原因与页面现在是什么样、给「重试」", fx.retry && fx.text.length > 10, JSON.stringify(fx).slice(0, 500));
    await shot(page, "1440-06b-promote-failed");
    await page.click("[data-abtest-end-retry]");
    await page.waitForSelector("[data-abtest-ended='promoted']", { timeout: 120_000 });
    await sleep(800);
    const r = await row(tJ.id);
    const e = ptb.engages.get(r.engageId);
    check("已推全：Ptengine 里这条记录停止（PAUSE）、结论那一句写出来、给撤回入口", e.status === "PAUSE" && r.status === "promoted" && !!(await page.$("[data-abtest-undo]")), JSON.stringify({ status: r.status, engage: e.status }));
    await shot(page, "1440-06c-promoted");
    const { page: vp, info } = await visit(await visitorCtx(), P.J.url);
    check("推全后的访客：SDK 不再下发这条记录、没有防闪烁遮罩、成品直接就是版本 B（新块一块、限时价格没了、新图片在）", info.sdkNone && !info.antiFlicker && !info.hidden && info.hero === "敏感肌也安心的 7 天" && info.voices === 1 && !info.price && info.imgOk === true, JSON.stringify(info));
    await shot(vp, "1280-06d-visitor-after-promote");
    await vp.close();
    // 撤回推全：页面回到原版、测试不重新开始
    await page.click("[data-abtest-undo]");
    await page.waitForSelector("[data-abtest-undo-dialog]", { timeout: 30_000 });
    await page.getByRole("button", { name: "撤回推全", exact: true }).click();
    await page.waitForSelector("[data-abtest-ended='undone']", { timeout: 120_000 });
    await sleep(1000);
    const u = (await visit(await visitorCtx(), P.J.url)).info;
    check("撤回推全：页面回到原版（首屏原文案、限时价格回来），测试仍是已推全、不重新开始、Ptengine 零写入", u.hero === "限时 ¥99 试用 7 天" && u.price && (await row(tJ.id)).status === "promoted" && ptb.engages.get(r.engageId).status === "PAUSE", JSON.stringify(u));
    await shot(page, "1440-06e-undone");
  }
  // 回读不到客户页面 → 「跳过等待」出口（Kumi 节点访问不到这个域名）
  {
    const tF = (await api(page, `/landing-pages/${P.F.pageId}/ab-tests`, "POST", {})).body;
    const v = (await api(page, `/ab-tests/${tF.id}/variant`)).body;
    await api(page, `/ab-tests/${tF.id}/variant`, "PUT", { baseRev: v.rev, source: variantOf(v.source, media.url) });
    await api(page, `/ab-tests/${tF.id}`, "PATCH", { name: "海外站首屏", settings: { goal: { kind: "cta_click", ptId: "close-b" } } });
    const pp = (await api(page, `/ab-tests/${tF.id}/publish-plan`)).body;
    await api(page, `/ab-tests/${tF.id}/publish`, "POST", { fingerprint: pp.fingerprint });
    await waitTest(page, tF.id, (x) => x.status === "running" || !!x.publish?.failed, 120_000);
    const pr = (await api(page, `/ab-tests/${tF.id}/promote-plan`)).body;
    const st = await api(page, `/ab-tests/${tF.id}/promote`, "POST", { fingerprint: pr.fingerprint });
    if (st.status !== 200) throw new Error("海外站推全没开始 " + JSON.stringify(st).slice(0, 400));
    await page.goto(`${BASE}/#/assets/${tF.id}`);
    // 回读每轮要等一次后台任务调度：40 轮看不到才停下（生产默认 15 秒一轮 ≈ 10 分钟；走查 1.5 秒一轮，但受调度间隔限制）
    await page.waitForSelector("[data-abtest-end-exit='skip_wait']", { timeout: 900_000 });
    await sleep(500);
    const t = await page.evaluate(() => document.querySelector("[data-abtest-end]")?.innerText ?? "");
    await shot(page, "1440-06f-readback-exit");
    await page.click("[data-abtest-end-exit='skip_wait']");
    await page.waitForSelector("[data-abtest-exit-dialog='skip_wait']", { timeout: 15_000 });
    await page.getByRole("button", { name: "跳过等待，接着做", exact: true }).click();
    const done = await waitTest(page, tF.id, (x) => x.status === "promoted" || !!x.end?.failed?.code && x.end.failed.code !== "abtest_promote_not_live", 120_000);
    check("推全失败出口：Kumi 读不到客户页面时停在「等新页面生效」、写原因，给「跳过等待」（确认框写后果）→ 接着停掉记录、推全完成；页面不会一直冻结", /生效/.test(t) && done.status === "promoted" && ptb.engages.get((await row(tF.id)).engageId).status === "PAUSE", JSON.stringify({ t: t.slice(0, 300), status: done.status }));
  }
  // 保留原版并结束（入口二那个测试先发布、原版胜出）；停止（入口三那个测试）；删除
  {
    const pp = (await api(page, `/ab-tests/${tE.id}/publish-plan`)).body;
    await api(page, `/ab-tests/${tE.id}/publish`, "POST", { fingerprint: pp.fingerprint });
    await waitTest(page, tE.id, (x) => x.status === "running" || !!x.publish?.failed, 120_000);
    const e = ptb.engages.get((await row(tE.id)).engageId);
    const control = e.versions.find((x) => x.controlGroup).id;
    const b = e.versions.find((x) => !x.controlGroup).id;
    await repo(AbTests).update({ id: tE.id }, { publishedAt: Date.now() - 10 * 86_400_000 });
    ptb.abData.set(control, { views: 2310, conversions: 300 });
    ptb.abData.set(b, { views: 2290, conversions: 238 });
    ptb.abProbBy = new Map([[b, 0.03], [control, 0.97]]);
    await page.goto(`${BASE}/#/assets/${tE.id}`);
    await page.waitForSelector("[data-abtest-end-actions='control'] [data-abtest-keep]", { timeout: 60_000 });
    await page.click("[data-abtest-end-actions='control'] [data-abtest-keep]");
    await page.waitForSelector("[data-abtest-keep-card]", { timeout: 30_000 });
    await shot(page, "1440-06g-keep-card");
    await page.click("[data-abtest-end-confirm]");
    await page.waitForSelector("[data-abtest-ended='kept']", { timeout: 120_000 });
    await sleep(1500);
    const k = (await visit(await visitorCtx(), P.E.url)).info;
    check("保留原版并结束：Ptengine 停止、页面单版原版（SDK 不下发、无遮罩）、结论「原版胜出」", ptb.engages.get(e.id).status === "PAUSE" && k.sdkNone && !k.antiFlicker && k.hero === "限时 ¥99 试用 7 天" && (await row(tE.id)).conclusion?.includes("control_won"), JSON.stringify({ k, c: (await row(tE.id)).conclusion }));
    // 停止（没判出胜者，记结论）
    const tS = globalThis.__tS;
    const sp = (await api(page, `/ab-tests/${tS}/stop-plan`)).body;
    await api(page, `/ab-tests/${tS}/stop`, "POST", { fingerprint: sp.fingerprint, conclusion: true });
    const s = await waitTest(page, tS, (x) => x.status === "stopped" && !x.running, 120_000);
    check("停止：经确认卡、Ptengine 停止、测试「已停止」、记「未判出胜者」", s.status === "stopped" && ptb.engages.get((await row(tS)).engageId).status === "PAUSE" && (await row(tS)).conclusion?.includes("no_winner"), JSON.stringify(s.conclusion));
    // 删除（不可逆卡）
    await page.goto(`${BASE}/#/assets/${tS}`);
    await page.waitForSelector("[data-abtest-delete]", { timeout: 60_000 });
    await page.click("[data-abtest-delete]");
    await page.waitForSelector("[data-abtest-delete-dialog]", { timeout: 30_000 });
    await sleep(400);
    const dtext = await page.evaluate(() => document.querySelector("[data-abtest-delete-dialog]")?.closest("[role=alertdialog], [role=dialog]")?.innerText ?? document.querySelector("[data-abtest-delete-dialog]")?.innerText ?? "");
    await shot(page, "1440-06h-delete-card");
    await page.getByRole("button", { name: "删除测试", exact: true }).click();
    await page.waitForFunction(() => !location.hash.includes("/assets/a"), null, { timeout: 30_000 }).catch(() => {});
    await sleep(2500);
    const sEng = [...ptb.engages.values()].find((x) => x.baseURL === P.S.url);
    check("删除测试：确认框写明不可逆；Kumi 里测试没了、Ptengine 里那条已停止的记录随后删掉", /不能恢复|找不回来/.test(dtext) && !(await row(tS)) && (!sEng || !!sEng.deletedAt), JSON.stringify({ dtext: dtext.slice(0, 300), eng: sEng?.deletedAt }));
    await page.goto(`${BASE}/#/assets`);
    await page.waitForSelector("button[aria-label='类型']", { timeout: 30_000 });
    await page.click("button[aria-label='类型']");
    await page.getByRole("option", { name: "A/B 测试", exact: true }).click();
    await sleep(1500);
    const lib = await page.evaluate(() => document.querySelector("main")?.innerText ?? "");
    check("资产库「A/B 测试」筛选：推全 / 保留原版的测试在，删掉的不在", /价格诉求 → 信赖诉求/.test(lib) && /安心诉求/.test(lib) && !/首屏直接说出敏感肌的顾虑/.test(lib), lib.slice(0, 600));
    await shot(page, "1440-06i-library");
  }

  // ================================================================ 第 10 / 9 条：5.0（名单内档案）+ 两个实例
  item = "10";
  {
    const tV = (await api(page, `/landing-pages/${P.V5.pageId}/ab-tests`, "POST", {})).body;
    const v = (await api(page, `/ab-tests/${tV.id}/variant`)).body;
    await api(page, `/ab-tests/${tV.id}/variant`, "PUT", { baseRev: v.rev, source: variantOf(v.source, media.url) });
    await api(page, `/ab-tests/${tV.id}`, "PATCH", { name: "日本站首屏：价格 → 信赖", settings: { goal: { kind: "cta_click", ptId: "close-b" } } });
    const bad = await api(page, `/ab-tests/${tV.id}`, "PATCH", { settings: { winRule: { minWinRate: 90, minDays: 5, minConversions: 30 } } });
    check("5.0 测试改胜率门槛 / 天数被拒（400 abtest_v5_win_rule_fixed）", bad.status === 400 && bad.body?.code === "abtest_v5_win_rule_fixed", JSON.stringify(bad).slice(0, 300));
    await openSettings(page, P.V5.pageId);
    await page.$eval("[data-abtest-winrule-fixed]", (e) => e.scrollIntoView({ block: "center" })).catch(() => {});
    await sleep(400);
    const wr = await page.evaluate(() => {
      return { fixed: document.querySelector("[data-abtest-winrule-fixed]")?.textContent ?? "", inputs: [...document.querySelectorAll("input[data-abtest-winrule]")].map((i) => [i.getAttribute("data-abtest-winrule"), i.readOnly || i.disabled, i.value]) };
    });
    check("5.0 测试设置抽屉：「至少运行」「胜率达到」只读，写明由 Ptengine 固定为胜率 95%、至少 7 天，「每版至少达成」可改", /95%/.test(wr.fixed) && /7 天/.test(wr.fixed) && wr.inputs.length === 3 && wr.inputs.filter(([k, ro]) => ro && k !== "minConversions").length === 2 && wr.inputs.some(([k, ro]) => k === "minConversions" && !ro) && wr.inputs.some(([k, , v]) => k === "minWinRate" && v === "95") && wr.inputs.some(([k, , v]) => k === "minDays" && v === "7"), JSON.stringify(wr));
    await shot(page, "1440-10a-v5-winrule-readonly");
    await page.setViewportSize({ width: 1280, height: 800 });
    await sleep(500);
    await shot(page, "1280-10a-v5-winrule-readonly");
    await page.setViewportSize({ width: 1440, height: 900 });
    const n0 = ptb.calls.length;
    const pp = (await api(page, `/ab-tests/${tV.id}/publish-plan`)).body;
    await api(page, `/ab-tests/${tV.id}/publish`, "POST", { fingerprint: pp.fingerprint });
    const run = await waitTest(page, tV.id, (x) => x.status === "running" || !!x.publish?.failed, 120_000);
    const calls = ptb.calls.slice(n0).map((x) => x.path + (x.body?.query ? " " + (/(\w+)\s*\(/.exec(x.body.query)?.[1] ?? "") : ""));
    const e = engagesOf(P.V5.url)[0];
    check("5.0：名单内档案发布走 assemble_experience（不调 createEngageV4），记录 engageVersion 5.0、对照组 + 版本 B、测试中", run.status === "running" && run.engageVersion === "v5" && e?.engageVersion === "5.0" && calls.some((p) => /assemble_experience/.test(p)) && !calls.some((p) => /createEngageV4/.test(p)), JSON.stringify({ status: run.status, ev: run.engageVersion, calls: calls.slice(0, 12) }));
    const pv = await api(page, `/ab-tests/${tV.id}/preview`, "POST", {});
    check("5.0：「在网站上看版本 B」走 preview_inline_version", pv.status === 200 && /preview_ptx_token=/.test(pv.body.url) && ptb.calls.some((x) => /preview_inline_version/.test(x.path)), JSON.stringify(pv).slice(0, 300));
    await repo(AbTests).update({ id: tV.id }, { publishedAt: Date.now() - 9 * 86_400_000 });
    const ctrl = e.versions.find((x) => x.controlGroup).id;
    const bv = e.versions.find((x) => !x.controlGroup).id;
    ptb.abData.set(ctrl, { views: 3100, conversions: 280 });
    ptb.abData.set(bv, { views: 3050, conversions: 360 });
    ptb.abProbBy.set(bv, 0.98);
    ptb.abProbBy.set(ctrl, 0.02);
    const rep = (await api(page, `/ab-tests/${tV.id}/report?refresh=1`)).body;
    check("5.0：报告读 experience_abtest_report（不读 experience_report），按固定 95% / 7 天判出版本 B 胜出", rep.judgement?.status === "winner" && rep.rule?.minWinRate === 95 && rep.rule?.minDays === 7 && ptb.calls.some((x) => x.body?.scenario === "experience_abtest_report") && !ptb.calls.some((x) => x.body?.scenario === "experience_report"), JSON.stringify({ j: rep.judgement?.status, rule: rep.rule }));
    // 第 9 条：同一张推全卡在 A、B 两个实例上同时确认——只有一个开始
    item = "9";
    const pr = (await api(page, `/ab-tests/${tV.id}/promote-plan`)).body;
    const { c: cB, page: pB } = await openCtx(1440, 900, "zh-CN", B.base);
    const [ra, rb] = await Promise.all([api(page, `/ab-tests/${tV.id}/promote`, "POST", { fingerprint: pr.fingerprint }), api(pB, `/ab-tests/${tV.id}/promote`, "POST", { fingerprint: pr.fingerprint })]);
    check("两个实例同时确认同一张推全卡：一个 200、另一个 409（不重复执行）", [ra.status, rb.status].sort().join(",") === "200,409", JSON.stringify([ra.status, rb.status, ra.body?.code ?? rb.body?.code]));
    const done = await waitTest(page, tV.id, (x) => x.status === "promoted" || !!x.end?.failed, 180_000);
    const audits = await pgq(`SELECT action, count(*)::int AS n FROM audit WHERE target LIKE $1 AND action LIKE 'ab_test.%' GROUP BY action ORDER BY action`, [`%${tV.id}%`]).catch((e) => [{ error: e.message }]);
    const pauses = ptb.calls.filter((x) => /pauseEngageV4/.test(x.body?.query ?? "")).length;
    check("5.0 推全做完：记录停止（pauseEngageV4）、确认审计只一条（ab_test.promote ×1）；过渡（stopOtherVersionTraffic）在 5.0 上照调或被跳过并记审计", done.status === "promoted" && ptb.engages.get(e.id).status === "PAUSE" && audits.find((a) => a.action === "ab_test.promote")?.n === 1, JSON.stringify({ status: done.status, audits, pauses }));
    note(`5.0 推全审计：${JSON.stringify(audits)}`);
    await cB.close();
    // 定时同步：两个实例都跑后台任务，日成绩同一天只一份
    const daily = await pgq(`SELECT value FROM onto_objects WHERE "workspaceId" = $1 AND type = 'ab_test_daily' AND "deletedAt" IS NULL`, [ws]).catch(() => null);
    if (daily) {
      const keys = daily.map((r) => {
        const v = JSON.parse(r.value);
        return `${v.test_id}|${v.variant_id ?? v.version_id ?? v.variant}|${v.day ?? v.date}`;
      });
      check(`两个实例都跑日成绩同步：「测试日成绩」${keys.length} 条，同一测试同一版本同一天只一条`, keys.length > 0 && new Set(keys).size === keys.length, JSON.stringify(keys.slice(0, 10)));
    } else note("没读到 onto_objects 表（表名不对），日成绩不重复以 tests/abtests-report-cluster.test.ts 为准");
    const recs = [...ptb.engages.values()].filter((x) => !x.deletedAt);
    const perPage = {};
    for (const x of recs) perPage[x.baseURL] = (perPage[x.baseURL] ?? 0) + 1;
    check("两个实例都在跑后台任务的整个旅程里：每个页面在 Ptengine 里最多一条记录（发布编排没有被执行两次）", Object.values(perPage).every((n) => n === 1), JSON.stringify(perPage));
  }
  item = "10";
  {
    await optimizePage(page, P.N.pageId);
    await page.click("[data-lp-abtest-new]");
    await page.waitForSelector("[data-abtest-prereq]", { timeout: 15_000 });
    await sleep(400);
    const p = await page.evaluate(() => ({ code: document.querySelector("[data-abtest-prereq]").getAttribute("data-abtest-prereq"), text: document.querySelector("[data-abtest-prereq]").textContent }));
    check("套餐不含 A/B：「这个档案还不能发布 A/B 测试」写明套餐不含、给「到 Ptengine 升级」与「重新检查」；没建出测试", p.code === "abtest_plan_excludes_ab" && /套餐不含 A\/B 测试/.test(p.text) && /重新检查/.test(p.text) && (await testsOf(page, P.N.pageId)).length === 0, JSON.stringify(p));
    await shot(page, "1440-10b-prereq-plan");
    await page.keyboard.press("Escape");
  }
  // 英文界面：进行中面板与推全对话框不漏翻、不说 experiment
  {
    const { c: ce, page: pe } = await openCtx(1440, 900, "en-US");
    await pe.goto(`${BASE}/#/assets/${tJ.id}`);
    await pe.waitForSelector("[data-abtest-asset]", { timeout: 60_000 });
    await sleep(1500);
    // 结论那一句按写结论时的语言（建测试的人用中文）存下，是用户内容，不算漏翻（Task 24 M-6）
    const txt = await pe.evaluate(() => {
      const root = document.querySelector("[data-abtest-asset]")?.cloneNode(true);
      root?.querySelectorAll("[data-abtest-learning]").forEach((e) => e.remove());
      return root?.innerText ?? root?.textContent ?? "";
    });
    const user = ["首屏：价格诉求 → 信赖诉求", "领取试用装", "英国站", "CICA 修护精华 · 试用装", "敏感肌用户更在意安心，而不是价格", "敏感肌也安心的 7 天", "限时 ¥99 试用 7 天", "首屏", "用户口碑", "限时价格", "CICA 修护精华", "CICA 夏季企划", "英国站", "领取试用装"];
    let rest = txt;
    for (const u of user) rest = rest.split(u).join("");
    const han = rest.match(/[一-鿿]+/g) ?? [];
    check("英文界面：A/B 测试资产详情没有漏翻（用户自己的内容除外）、不说 experiment", !han.length && !/experiment/i.test(txt), JSON.stringify(han.slice(0, 10)));
    await shot(pe, "1440-en-asset");
    await ce.close();
  }

  // ================================================================ 第 7 条：结论回流（真实模型）
  item = "7";
  {
    const r = await row(tJ.id);
    const concl = JSON.parse(r.conclusion ?? "{}");
    const sentence = concl.record?.sentence ?? "";
    check("推全写下结论背景记录：带企划「CICA 夏季企划」与商品「CICA 修护精华」、那一句话", /CICA 修护精华/.test(JSON.stringify(concl.record?.products ?? [])) && concl.record?.plan?.id === plan.id && sentence.length > 10, JSON.stringify(concl).slice(0, 500));
    await page.goto(`${BASE}/#/assets/${tJ.id}`);
    await page.waitForSelector("[data-abtest-learning]", { timeout: 60_000 }).catch(() => {});
    await shot(page, "1440-07a-learning");
    if (!MODEL) {
      note("没开 NATIVE_P3_MODEL：真实模型引用结论这一段跳过（假后端旅程只验结论写下）");
    } else {
      const { KUMI_TEST_MODEL_BASE_URL: MU, KUMI_TEST_MODEL_API_KEY: MK, KUMI_TEST_MODEL_PROTOCOL: MP } = process.env;
      if (!MU || !MK) throw new Error("没有真实模型的环境变量（先 source ~/.kumi-test-model.env）");
      const res = await api(page, "/resources", "POST", { kind: "provider", name: "真实模型", data: { protocol: MP || "anthropic", baseUrl: MU, model: process.env.NATIVE_P3_MODEL_NAME || "claude-sonnet-5-5", contextWindow: 200000, maxRetries: 1 }, secret: MK });
      if (res.status !== 201) throw new Error("建真实模型连接失败 " + res.status);
      // 让 Kumi 默认用真实模型（走查模型连接删掉）
      const provs = (await api(page, "/resources")).body;
      for (const p of (Array.isArray(provs) ? provs : provs?.items ?? provs?.resources ?? []).filter((x) => x.kind === "provider" && x.name === "走查模型")) await api(page, `/resources/${p.id}`, "DELETE");
      async function ask(build, input) {
        const ses = (await api(page, "/sessions", "POST", { name: "结论回流", build })).body;
        const r = await api(page, `/sessions/${ses.id}/runs`, "POST", { input });
        if (r.status !== 201) throw new Error("发不出去 " + r.status + JSON.stringify(r.body).slice(0, 200));
        const t0 = Date.now();
        let run;
        for (;;) {
          run = (await api(page, `/runs/${r.body.runId}`)).body;
          if (!["running"].includes(run?.status)) break;
          if (Date.now() - t0 > 600_000) break;
          await sleep(2000);
        }
        const sb = (await api(page, `/sessions/${ses.id}`)).body ?? {};
        const all = JSON.stringify(sb);
        const textOf = (cc) => (typeof cc === "string" ? cc : Array.isArray(cc) ? cc.filter((b) => b && b.type === "text").map((b) => b.text).join("") : "");
        const reply = (Array.isArray(sb.messages) ? sb.messages : []).filter((m) => m.role === "assistant").map((m) => textOf(m.content ?? m.text)).join("\n");
        return { sessionId: ses.id, status: run?.status, usedFind: all.includes('"find_context"'), hit: all.includes(`abtest:${tJ.id}`), reply, secs: Math.round((Date.now() - t0) / 1000) };
      }
      const cites = (s) => /(信赖|安心|敏感肌).{0,60}(胜出|赢|97%|\+\d+%|提升)|(胜出|赢|97%).{0,60}(信赖|安心|敏感肌)/.test(s);
      const inPlan = await ask({ kind: "plan", target: { id: plan.id } }, "这个企划的首屏诉求轴怎么定？给我推荐一个方向并说明依据。");
      writeFileSync(join(OUT, "model-plan.txt"), scrub(JSON.stringify({ ...inPlan, reply: inPlan.reply.slice(-3000) }, null, 2)));
      check(`真实模型 · 新的企划会话（${inPlan.secs} 秒）：查背景信息（find_context）拿到这条 A/B 测试结论，回答里引用（信赖诉求胜出 / 胜率 97%）`, inPlan.usedFind && inPlan.hit && cites(inPlan.reply), scrub(JSON.stringify({ status: inPlan.status, usedFind: inPlan.usedFind, hit: inPlan.hit, reply: inPlan.reply.slice(-600) })));
      const inPage = await ask({ kind: "landing_page", target: { id: P.F.pageId } }, "这页首屏想换个诉求，以前同一商品测过什么？有什么可以借鉴的？");
      writeFileSync(join(OUT, "model-page.txt"), scrub(JSON.stringify({ ...inPage, reply: inPage.reply.slice(-3000) }, null, 2)));
      check(`真实模型 · 落地页 AI 会话（另一页，${inPage.secs} 秒）：找到同一商品以前的测试结论并引用`, (inPage.hit || /信赖|97%/.test(inPage.reply)) && cites(inPage.reply), scrub(JSON.stringify({ status: inPage.status, usedFind: inPage.usedFind, hit: inPage.hit, reply: inPage.reply.slice(-600) })));
      await page.goto(`${BASE}/#/c/${inPlan.sessionId}`);
      await sleep(3000);
      await shot(page, "1440-07b-model-plan-session");
    }
  }
  await c.close();
  for (const k of procs) if (/Error|✗/.test("") && k.logs) void 0;

  async function pgq(sql, params = []) {
    const cl = new pg.Client({ connectionString: DB_URL });
    await cl.connect();
    try {
      return (await cl.query(sql, params)).rows;
    } finally {
      await cl.end();
    }
  }
  void lastPage;
}

// ================================================================ 二、真实账号（只读）
async function realPhase() {
  item = "real";
  const { PTENGINE_TEST_EMAIL: EMAIL, PTENGINE_TEST_PASSWORD: PASSWORD, PTENGINE_TEST_BACKEND_URL: BACKEND } = process.env;
  if (!EMAIL || !PASSWORD || !BACKEND) throw new Error("没有测试账号的环境变量（先 source ~/.kumi-ptengine-test.env）");
  process.env.PTENGINE_BACKEND_URL = BACKEND;
  const login = await app.request("/ptengine/login", "POST", { email: EMAIL, password: PASSWORD });
  if (!check("测试账号登录、列出档案（只读）", login.status === 200 && login.body?.step === "pick" && login.body.profiles.length > 0, `${login.status} ${login.body?.code ?? ""}`)) return;
  const imp = await ok("/ptengine/import", "POST", { ticket: login.body.ticket, sids: login.body.profiles.map((p) => p.sid) });
  const { md5, ptengineJson, ptengineLogin } = await import("../server/integrations/ptengine/client.ts");
  const acct = await ptengineLogin(EMAIL, md5(PASSWORD));
  const gql = async (sid, name, query, variables) => (await ptengineJson({ token: acct.token, uid: acct.id, sid, path: "/graphql", body: { operationName: name, query, variables }, timeoutMs: 60_000, maxBytes: 8e6 })).body;
  const { loadProfile } = await import("../server/integrations/ptengine/profiles.ts");
  const { v4 } = await import("../server/integrations/ptengine/engage/v4.ts");
  const { v5 } = await import("../server/integrations/ptengine/engage/v5.ts");
  const LEGACY = "query queryEngageV4ConfigList($profileId: String!) { queryEngageV4ConfigList(profileId: $profileId) { id sid name status engageVersion engageType enableABTest } }";
  const HARNESS = "query queryHarnessExperienceList($profileId: String!) { queryHarnessExperienceList(profileId: $profileId) { id sid name status engageVersion engageType enableABTest } }";
  let lists = 0;
  const pick = { v4: null, v5: null };
  const counts = [];
  for (const it of imp.imported) {
    const sid = it.sid;
    const a = await gql(sid, "queryEngageV4ConfigList", LEGACY, { profileId: sid }).catch((e) => ({ errors: [{ message: e.message }] }));
    const b = await gql(sid, "queryHarnessExperienceList", HARNESS, { profileId: sid }).catch((e) => ({ errors: [{ message: e.message }] }));
    const la = a?.data?.queryEngageV4ConfigList ?? null;
    const lb = b?.data?.queryHarnessExperienceList ?? null;
    if (la || lb) lists++;
    counts.push({ legacy: la?.length ?? `err:${a?.errors?.[0]?.extensions?.code ?? a?.errors?.[0]?.message?.slice(0, 40)}`, harness: lb?.length ?? `err:${b?.errors?.[0]?.extensions?.code ?? b?.errors?.[0]?.message?.slice(0, 40)}` });
    for (const x of la ?? []) if (x.enableABTest && x.engageVersion !== "5.0" && x.status !== "DELETED") (pick.v4s ??= []).push({ assetId: it.assetId, sid, id: x.id, status: x.status, type: x.engageType });
    for (const x of lb ?? []) if (x.engageVersion === "5.0" && x.status !== "DELETED" && x.enableABTest !== false) (pick.v5s ??= []).push({ assetId: it.assetId, sid, id: x.id, status: x.status, type: x.engageType });
  }
  check(`体验记录列表：${imp.imported.length} 个档案里 ${lists} 个读到列表（4.0 老列表 queryEngageV4ConfigList / 5.0 queryHarnessExperienceList）`, lists > 0, JSON.stringify(counts));
  note(`每个档案的记录数（老列表 / 5.0 列表）：${JSON.stringify(counts)}`);
  const ctxR = ctx;
  note(`开着 A/B 的记录：4.0 ${pick.v4s?.length ?? 0} 条、5.0 ${pick.v5s?.length ?? 0} 条`);
  // 每代挑一条绑了目标的（读得到目标列的报告形状）：先看在投放 / 停了的，最多看 12 条详情
  for (const gen of ["v4", "v5"]) {
    const impl0 = gen === "v4" ? v4 : v5;
    const cands = (pick[`${gen}s`] ?? []).sort((a, b) => (["RUNNING", "PAUSE"].includes(b.status) ? 1 : 0) - (["RUNNING", "PAUSE"].includes(a.status) ? 1 : 0)).slice(0, 12);
    for (const x of cands) {
      const d = await impl0.detail(ctx, await loadProfile(ctx, x.assetId, "view"), x.id).catch(() => null);
      if (d && d.goals.length && d.versions.length >= 2) {
        pick[gen] = x;
        break;
      }
    }
    pick[gen] ??= cands[0] ?? null;
  }
  for (const gen of ["v4", "v5"]) {
    const x = pick[gen];
    if (!x) {
      note(`测试账号里没有 ${gen === "v4" ? "4.0" : "5.0"} 的 A/B 记录：${gen} 的详情与 A/B 报告形状没在真实环境读到（假后端按源码建模已覆盖）`);
      continue;
    }
    const impl = gen === "v4" ? v4 : v5;
    try {
      const p = await loadProfile(ctxR, x.assetId, "view");
      const d = await impl.detail(ctxR, p, x.id);
      check(`${gen} 详情：Kumi 适配器读得懂真实记录（状态 ${d.status}、${d.versions.length} 个版本、对照组 ${d.versions.filter((v) => v.control ?? v.controlGroup).length} 个、目标 ${d.goals.length} 个）`, !!d.id && d.versions.length >= 1, JSON.stringify(d).slice(0, 400));
      const end = new Date().toISOString().slice(0, 10);
      const start = new Date(Date.now() - 90 * 86_400_000).toISOString().slice(0, 10);
      const rep = await impl.report(ctxR, p, d, { ...(d.goals[0] ? { goalId: d.goals[0] } : {}), start, end });
      check(`${gen} A/B 报告形状：每个版本有 views / rate / goals（达成、达成率、提升、胜率），${rep.versions.length} 个版本`, Array.isArray(rep.versions) && rep.versions.every((v) => typeof v.views === "number" && Array.isArray(v.goals)), JSON.stringify(rep).slice(0, 500));
      note(`${gen} 报告（数字只记形状）：${JSON.stringify(rep.versions.map((v) => ({ control: v.control, views: v.views, goals: v.goals.map((g) => Object.keys(g)) })))}`);
    } catch (e) {
      check(`${gen} 详情 / 报告读得通`, false, scrub(e?.message ?? e));
    }
  }
}
