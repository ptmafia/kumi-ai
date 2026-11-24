// Ptengine 原生接入第 2 期验收走查（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 18；设计 2026-11-22-ptengine-native-design.md §3.6 七条）。
// 可重复运行。两段（各自独立的临时 pg 库，跑完删）：
//
// 一、假后端（默认）：本进程起假 Cloudflare、假 DNS、假 Ptengine 后端、假对象存储，与本地离线测量（sandbox/local-executor 的离线会话 = --network none 的
//     kumi-measure 镜像，npm run build:measure-image；没有镜像时第 7 条的手动复现记为未验）。先在进程内按真实流程备数据（加域名 → 发布到域名 → 后台写区块配置 →
//     改版再发布 → 冻结上一版），批量备数据时坐标用替身（按块顺序给高度）；再起三个生产构建的 Kumi（dist/server.js --production，共享同一个库与对象存储）：
//       A、B：PTENGINE_BLOCK_CONFIG_WRITE=on、PTENGINE_HEATMAP_LINK=on，坐标在本地离线容器里用真实 Chromium 量；C：两个开关都关（「等待 Ptengine 配置」状态）。
//     按七条逐条验：
//       2 改版再发布整份覆盖 / 新块「还没有数据」/ 换路径清旧 / 开关关着零写入 / 冲突（保留、接管）/ 暂时错误不落最终状态 / 写入被拒 / 出口自检门控；
//       3 十五种分析状态都真实触发，「数据」页签给对的按钮（没接上的七种是「先接上 Ptengine」前提卡，从没发布过的在「优化」页签看；三语 × 1440 / 1024）；
//       4 伪造 sid 被拒、只有对档案有 view 的人能看数据、只读成员不能触发写、热图深链要页面 edit；
//       6 企划构成数字与编辑器同一份；7 两个实例：区块配置写到一半节点被 kill -9 由另一节点接着写完、缓存跨节点失效（*-cluster 测试另在 test:pg 里跑）；
//     另验现状能力：热图深链、转化目标（usePageGoal）、本体「落地页区块」、编辑器数据层键盘（D / Tab / Esc）。
//
// 二、真实账号（NATIVE_P2_REAL=1，先 `set -a; . ~/.kumi-ptengine-test.env; set +a`）：只做登录与只读接口。只读导入档案、只读找一个 PC 与手机都有区块配置与数据的页面，
//     在 Kumi 里建一页对到同一地址（写区块配置的开关关着，只改 Kumi 自己的库）。第 1 条：Kumi 编辑器 / 接口里每块的曝光、曝光率、平均停留、流失、流失率
//     与 Ptengine 落地页看板区块表（compositeQuery landingPageBlocks，Ptengine x 应用 LandingPageDashboardPage 用的同一个接口）逐块比对，PC、手机各一次；
//     顺带与旧版热图叠加层的区块表（listPageAnalysisBlockMetricsReport，ES 管线）比对并记下差异（只记录，不判通过）。
//     加 NATIVE_P2_MODEL=1（再 source ~/.kumi-test-model.env）：第 5 条——真实模型在这页的真实数据上给建议卡（证据）→ 看改动 → 采用（一笔修订）→ 撤回 → 口头「按第 N 条改」采用 → 撤回。
//     凭据只从环境变量读，不打印、不落盘；截图前确认页面没有账号邮箱。
//
// 用法：npm run build && node --import tsx scripts/native-p2-walkthrough.mjs
// 环境变量：NATIVE_P2_REAL=1、NATIVE_P2_MODEL=1、NATIVE_P2_OUT（截图与 report*.json，默认 ~/Downloads/kumi-mockups/ptengine-native/impl-t18）、
//   NATIVE_P2_PG（pg 管理连接，默认 postgres://postgres:postgres@127.0.0.1:5433/postgres）、NATIVE_P2_MODEL_NAME（默认 claude-sonnet-5-5）、CHROME_PATH。有 ✗ 退出码 1。
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import pg from "pg";
import { chromium } from "playwright-core";
import { walkthroughEnv } from "./walkthrough-env.mjs";

if (!existsSync("dist/server.js")) throw new Error("先运行 npm run build");
const REAL = process.env.NATIVE_P2_REAL === "1";
const MODEL = process.env.NATIVE_P2_MODEL === "1";
const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const OUT = process.env.NATIVE_P2_OUT || join(homedir(), "Downloads/kumi-mockups/ptengine-native/impl-t18");
mkdirSync(OUT, { recursive: true });
const PG_ADMIN = process.env.NATIVE_P2_PG || "postgres://postgres:postgres@127.0.0.1:5433/postgres";
const tmp = mkdtempSync(join(tmpdir(), "kumi-native-p2-"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const t0 = Date.now();
const DAY = 86_400_000;
/** 简体中文才有的字（日文界面里出现说明漏翻）；用户内容（[data-user-content]）不算 */
const ZH_ONLY = /[这们设检测证书签发页录为时应链还没让给码择删认归档块区据数览]/;

// ---------------------------------------------------------------- 结果
const results = [];
const check = (item, name, ok, detail = "") => {
  results.push({ item, name, ok: !!ok, detail: ok ? "" : scrub(detail).slice(0, 700) });
  console.log(`${ok ? "✓" : "✗"} [${item}] ${name}${ok ? "" : `  —— ${scrub(detail).slice(0, 700)}`}`);
  return !!ok;
};
/** 只记录、不判通过的观察（例如两条 Ptengine 管线之间的差异） */
const notes = [];
const note = (item, text) => {
  notes.push({ item, text: scrub(text) });
  console.log(`· [${item}] ${scrub(text)}`);
};
const shots = [];
const { PTENGINE_TEST_BACKEND_URL: REAL_BACKEND, PTENGINE_TEST_EMAIL: REAL_EMAIL, PTENGINE_TEST_PASSWORD: REAL_PASSWORD } = process.env;
/** 写进报告与日志的细节先去掉账号 */
function scrub(x) {
  let s = String(typeof x === "string" ? x : JSON.stringify(x));
  if (REAL_EMAIL) s = s.split(REAL_EMAIL).join("<账号>");
  if (REAL_PASSWORD) s = s.split(REAL_PASSWORD).join("<密码>");
  return s;
}
if (REAL && (!REAL_BACKEND || !REAL_EMAIL || !REAL_PASSWORD)) throw new Error("没有 Ptengine 测试账号的环境变量（先 source ~/.kumi-ptengine-test.env）");
if (MODEL && !REAL) throw new Error("NATIVE_P2_MODEL=1 要和 NATIVE_P2_REAL=1 一起用（第 5 条在真实数据上验）");
const until = async (fn, ms, what) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await sleep(400);
  }
  throw new Error(`等不到：${what}`);
};

// ---------------------------------------------------------------- 临时库、对象存储、假服务（导入服务端模块之前把环境变量备好）
const pgAdmin = new pg.Client({ connectionString: PG_ADMIN });
await pgAdmin.connect();
const DB = `kumi_t18w_${REAL ? "real" : "fake"}_${randomBytes(3).toString("hex")}`;
await pgAdmin.query(`CREATE DATABASE ${DB}`);
const DB_URL = PG_ADMIN.replace(/\/[^/]*$/, `/${DB}`);
const procs = [];
let executor = null;
let browser;
const sessions = new Map();
async function cleanup() {
  for (const p of procs) await p.stop().catch(() => {});
  if (executor) await new Promise((r) => executor.close(() => r()));
  const { closeDb } = await import("../server/db/data-source.ts").catch(() => ({}));
  await closeDb?.().catch(() => {});
  await pgAdmin.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`).catch((e) => console.log("删库失败", e.message));
  await pgAdmin.end().catch(() => {});
  rmSync(tmp, { recursive: true, force: true });
}
for (const ev of ["uncaughtException", "unhandledRejection"])
  process.on(ev, async (e) => {
    console.log("✗ 走查异常退出", scrub(e?.stack?.split("\n").slice(0, 4).join(" | ") || e));
    await cleanup();
    process.exit(1);
  });

const { startFakeS3, testEncryptionKey, freePort } = await import("../tests/helpers/cluster.ts");
const s3 = await startFakeS3("kumi-t18-walk");
const KEY = testEncryptionKey();
const dnsFile = join(tmp, "dns.json");
writeFileSync(dnsFile, "{}");
const CF = { token: "t18-token", accountId: "acc-t18", namespace: "ns-t18", zoneId: "zone-t18", kvNamespace: "kv-t18" };
const TARGET = "domains.kumi-t18.dev";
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
  CF_PUBLISH_URL_TEMPLATE: "https://{name}.apps.kumi-t18.dev/",
  CF_SAAS_ZONE_ID: CF.zoneId,
  CF_SAAS_CNAME_TARGET: TARGET,
  CF_EDGE_KV_NAMESPACE_ID: CF.kvNamespace,
  KUMI_FAKE_DNS_FILE: dnsFile,
  PTENGINE_TRACKING_JS_HOST: "https://js.ptengine.example",
});
delete process.env.PTENGINE_BLOCK_CONFIG_WRITE;
delete process.env.PTENGINE_HEATMAP_LINK;
const { startFakeCloudflare } = await import("../tests/helpers/fake-cloudflare.ts");
const { startFakeBackend, handleUrl } = await import("../tests/helpers/fake-ptengine-backend.ts");
const cf = await startFakeCloudflare({ ...CF, activateAfterMs: 3_600_000, hostnameMode: "auto" });
process.env.CF_API_BASE = cf.base;
const ptb = REAL ? null : await startFakeBackend();
process.env.PTENGINE_BACKEND_URL = REAL ? REAL_BACKEND : ptb.url;
if (ptb) ptb.goals.splice(0, ptb.goals.length, { goal_id: "1001", name: "kumi_form_submit" }, { goal_id: "1002", name: "checkout_completed" });

// 本地离线测量（只有假后端那段的 A / B 用）：执行服务的离线会话在 --network none 的容器里跑 Dockerfile.measure 镜像
let SANDBOX = null;
if (!REAL) {
  const { offlineImage, createLocalExecutor } = await import("../sandbox/local-executor/server.mjs");
  if (spawnSync("docker", ["image", "inspect", offlineImage()], { stdio: "ignore" }).status === 0) {
    executor = createLocalExecutor({ rootDir: join(tmp, "executor"), authToken: "t18-measure-token" });
    await new Promise((r) => executor.listen(0, "127.0.0.1", () => r()));
    SANDBOX = { url: `http://127.0.0.1:${executor.address().port}/`, token: "t18-measure-token" };
  } else note("7", `本机没有离线测量镜像 ${offlineImage()}：A / B 上的真实坐标测量与第 7 条手动复现跳过（先 npm run build:measure-image）`);
}

const { setupTestDb } = await import("../tests/helpers/db.ts");
await setupTestDb("t18-walk");
await import("../server/assets/hooks");
await import("../server/ontology/instance-hooks.ts");
const { startApp } = await import("../tests/helpers/scripted-model.ts");
const app = await startApp();
if (MODEL) {
  const { KUMI_TEST_MODEL_BASE_URL: MODEL_URL, KUMI_TEST_MODEL_API_KEY: MODEL_KEY, KUMI_TEST_MODEL_PROTOCOL: MODEL_PROTOCOL } = process.env;
  if (!MODEL_URL || !MODEL_KEY) throw new Error("没有真实模型的环境变量（先 source ~/.kumi-test-model.env）");
  // 地址与 Key 只从环境变量读，存成工作空间的模型连接（加密进库），不打印、不传给服务进程
  const r = await app.request("/resources", "POST", { kind: "provider", name: "真实模型", data: { protocol: MODEL_PROTOCOL || "anthropic", baseUrl: MODEL_URL, model: process.env.NATIVE_P2_MODEL_NAME || "claude-sonnet-5-5", contextWindow: 200000, maxRetries: 1 }, secret: MODEL_KEY });
  if (r.status !== 201) throw new Error("建模型连接失败 " + r.status);
}
const { repo } = await import("../server/db/data-source.ts");
const E = await import("../server/db/entities.ts");
const S = await import("../server/domains/service.ts");
const { registerDomainJobs } = await import("../server/domains/jobs.ts");
const { registerCodeRedeployJob } = await import("../server/landing-pages/code.ts");
const B = await import("../server/landing-pages/blocks.ts");
const BM = await import("../server/landing-pages/block-metrics.ts");
const Mz = await import("../server/landing-pages/block-measure.ts");
const { verifyValue } = await import("../server/domains/token.ts");
const { createAsset, shareAsset } = await import("../server/assets/repo.ts");
const { encrypt } = await import("../server/store");
const { _tickSchedulerOnce } = await import("../server/engine/scheduler.ts");
const { _resetRateLimitsForTests } = await import("../server/cluster/ratelimit.ts");
const { putBlob } = await import("../server/blobs/store.ts");
registerDomainJobs();
await registerCodeRedeployJob();
await (await import("../server/landing-pages/publish.ts")).registerScriptDownJob();
await (await import("../server/landing-pages/edge.ts")).registerAliasSweepJob();
await B.registerBlockConfigJob();
// 进程内批量备数据时的坐标替身（按 data-pt-block 出现的顺序，PC 每块 400px、手机每块 600px）；A / B 上是本地离线容器里的真实 Chromium
Mz._setBlockMeasurerForTests(async (input) => {
  const index = input.resources.find((r) => r.url === new URL("index.html", input.pageUrl).toString());
  const ids = [...new TextDecoder().decode(index.body).matchAll(/data-pt-block="([^"]+)"/g)].map((m) => m[1]);
  const at = (h) => ids.map((id, i) => ({ id, yStart: i * h, yEnd: (i + 1) * h }));
  return { PC: { width: 1440, height: ids.length * 400, stable: true, blocks: at(400) }, MOBILE: { width: 375, height: ids.length * 600, stable: true, blocks: at(600) } };
});

const ws = app.workspace;
const ownerId = (await repo(E.Memberships).findOneBy({ workspaceId: ws, role: "owner" })).userId;
const ownerEmail = (await repo(E.Users).findOneBy({ id: ownerId })).email;
const PASSWORD = "test-only-password-928!";
const ctx = { workspaceId: ws, userId: ownerId, role: "owner" };
const setSwitch = (on) => (on ? (process.env.PTENGINE_BLOCK_CONFIG_WRITE = "on") : delete process.env.PTENGINE_BLOCK_CONFIG_WRITE);
async function drain(at = Date.now()) {
  await _resetRateLimitsForTests("ptengine");
  for (let i = 0; i < 80 && (await _tickSchedulerOnce(Math.max(at, Date.now()))) > 0; i++);
}
const ok = async (path, method = "GET", body, as) => {
  const r = await app.request(path, method, body, as);
  if (r.status !== 200) throw new Error(`${method} ${path} → ${r.status} ${r.text.slice(0, 300)}`);
  return r.body;
};
const dns = {};
async function activeDomain(host, profileAssetId, covered = true) {
  const r = await ok("/domains", "POST", { host, ...(profileAssetId ? { profileAssetId } : {}) });
  dns[`_kumi-verify.${host}`] = { txt: [verifyValue(ws, host)] };
  dns[host] = { cname: TARGET };
  writeFileSync(dnsFile, JSON.stringify(dns));
  await S.runCheck(ws, r.id);
  cf.setHostname(host, { status: "active", sslStatus: "active" });
  await S.runCheck(ws, r.id);
  if (covered) await repo(E.Domains).update({ id: r.id }, { ptengineReg: "covered" });
  return r.id;
}
/** 页面源：每块一个顶层区块 */
const SECS = {
  hero: { name: "首屏 · 7 日见效", h: "py-28 bg-[#f6e9c8]", title: "7 日で、ゆらがない肌へ", text: "香りゼロの CICA 92% 美容液。" },
  pain: { name: "换季泛红的烦恼", h: "py-16", title: "季節の変わり目、また赤みが…", text: "朝のコンシーラー、もうやめたい。" },
  proof: { name: "CICA 92% 的证据", h: "py-20 bg-[#f7faf7]", title: "CICA 92%、香料ゼロ", text: "皮膚科医と共同開発。" },
  cta: { name: "中段 · ¥99 试用", h: "py-10 bg-[#eef1ff]", title: "まずは 7 日間", text: "¥99 で始める" },
  promo: { name: "限时优惠", h: "py-10 bg-[#fff1f0]", title: "今週だけ送料無料", text: "11/30 まで" },
  faq: { name: "常见问题", h: "py-14", title: "よくある質問", text: "敏感肌でも使えますか？ → はい。" },
  close: { name: "收尾 · 限时试用", h: "py-12 bg-[#eef1ff]", title: "今の肌に、7 日間だけ。", text: "¥99 で試す" },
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
async function newPage(name, ids, as) {
  const r = await ok("/landing-pages", "POST", { name }, as);
  await ok(`/landing-pages/${r.id}/draft`, "PUT", { baseRev: r.draftRev, source: source(name, ids) }, as);
  return r.id;
}
async function editPage(id, name, ids, edits) {
  const g = await ok(`/landing-pages/${id}`);
  await ok(`/landing-pages/${id}/draft`, "PUT", { baseRev: g.draftRev, source: source(name, ids, edits) });
}
/** 把这一版的上线时间与区块配置写入时间往前挪（数据进入「就绪」） */
async function age(pageId, by) {
  const st = await repo(E.LandingPageBlockConfigs).findOneBy({ pageId });
  const v = await repo(E.LandingPageVersions).findOneBy({ pageId, version: st.version });
  await repo(E.LandingPageVersions).update({ pageId, version: st.version }, { publishedAt: Number(v.publishedAt) - by });
  if (st.writtenAt) await repo(E.LandingPageBlockConfigs).update({ pageId }, { writtenAt: Number(st.writtenAt) - by });
}
/** 档案（连着假后端的令牌）：status / v5Status 按需要 */
async function addProfile(name, o = {}) {
  const sid = `t18${randomBytes(3).toString("hex")}`;
  ptb.profiles.push({ sid, name, area: "JP", domain: "", primaryDomain: "", timeZone: "Asia/Tokyo" });
  ptb.accounts.find((a) => a.aid === "aid-ops").profiles.push(sid);
  const nowSec = Math.floor(Date.now() / 1000);
  const token = ptb.sign("aid-ops", nowSec, nowSec + 30 * 86400);
  const prof = await createAsset(ctx, "ptengine_profile", name, { sid, area: "JP", status: "connected", domains: [] });
  const t = Date.now();
  await repo(E.PtengineProfiles).insert({
    id: prof.id, workspaceId: ws, sid, area: "JP", accountId: "aid-ops", accountUid: "uid-ops", accountEmail: "ops@kumi.example", timeZone: "Asia/Tokyo",
    domains: "[]", status: "connected", statusReason: null, secret: encrypt(token), tokenVer: 1, tokenIssuedAt: t, tokenExpiresAt: t + 30 * DAY,
    renewingUntil: null, importedBy: ownerId, importedAt: t, connectedBy: ownerId, connectedAt: t, updatedAt: t, v5Status: o.v5Status ?? "enabled", v5CheckedAt: t,
  });
  return { id: prof.id, sid, token };
}
/** 邀请一个成员（返回登录态与用户 id / 邮箱，界面登录用同一个密码） */
async function member(role, label) {
  const m = await app.addMember(role, label);
  const u = await repo(E.Users).findOneBy({ name: label });
  return { as: m, id: u.id, email: u.email, label };
}
const slpoOf = (sid, url) => [...ptb.slpo.values()].filter((c) => c.profileId === sid && c.url === handleUrl(url));
const slpoCalls = (since) => ptb.calls.slice(since).filter((c) => /SlpoConfig|PageAnalysisBE/.test(String(c.body?.query ?? ""))).length;
const dqCalls = (since, scenario) => ptb.calls.slice(since).filter((c) => c.path === "/api/v1/data-query" && (!scenario || c.body?.scenario === scenario)).length;
const setData = (sid, url, dev, ids, rows) => {
  for (const id of ids) {
    const r = rows[id];
    if (!r) ptb.blockData.delete(`${sid}|${handleUrl(url)}|${dev}|${SECS[id].name}`);
    else ptb.blockData.set(`${sid}|${handleUrl(url)}|${dev}|${SECS[id].name}`, r);
  }
};

// ================================================================ 真实账号那段（第 1、5 条）
if (REAL) {
  await realPhase();
} else {
  await fakePhase();
}

async function finish() {
  const bad = results.filter((r) => !r.ok);
  writeFileSync(join(OUT, REAL ? "report-real.json" : "report.json"), scrub(JSON.stringify({ at: new Date().toISOString(), real: REAL, model: MODEL, minutes: Math.round((Date.now() - t0) / 60000), results, notes, shots }, null, 2)));
  console.log(`\n${results.length - bad.length}/${results.length} 通过，用时 ${Math.round((Date.now() - t0) / 60000)} 分钟；截图 ${shots.length} 张 → ${OUT}`);
  if (bad.length) {
    console.log("未通过：\n" + bad.map((b) => `  [${b.item}] ${b.name}`).join("\n"));
    process.exitCode = 1;
  }
}

// ================================================================ 生产构建的 Kumi
async function startKumi(name, extra = {}) {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const dataDir = join(tmp, `data-${name}`);
  mkdirSync(dataDir, { recursive: true });
  const env = walkthroughEnv({
    HOST: "127.0.0.1",
    PORT: String(port),
    DATA_DIR: dataDir,
    DATABASE_URL: DB_URL,
    SESSION_STORE: "db",
    KUMI_MULTI_NODE: "1",
    INSTANCE_ID: `t18-${name}`,
    KUMI_ENCRYPTION_KEY: KEY,
    ...s3.env,
    COOKIE_SECURE: "false",
    KUMI_PUBLIC_TUNNEL: "0",
    KUMI_PUBLIC_URL: base,
    CF_ACCOUNT_ID: CF.accountId,
    CF_API_TOKEN: CF.token,
    CF_API_BASE: cf.base,
    CF_PUBLISH_NAMESPACE: CF.namespace,
    CF_PUBLISH_URL_TEMPLATE: "https://{name}.apps.kumi-t18.dev/",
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
    PLATFORM_ADMIN_USER_IDS: ownerId,
    ...extra,
  });
  const proc = spawn(process.execPath, ["dist/server.js", "--production"], { env, stdio: ["ignore", "pipe", "pipe"] });
  let logs = "";
  proc.stdout.on("data", (d) => (logs += d));
  proc.stderr.on("data", (d) => (logs += d));
  const exited = new Promise((r) => proc.on("exit", (c) => r(c)));
  const node = {
    name,
    base,
    pid: proc.pid,
    logs: () => logs,
    stop: async () => {
      if (proc.exitCode === null && proc.signalCode === null) proc.kill("SIGTERM");
      await Promise.race([exited, sleep(20_000)]);
      if (proc.exitCode === null && proc.signalCode === null) proc.kill("SIGKILL");
      await exited;
    },
    kill: async () => {
      if (proc.exitCode === null && proc.signalCode === null) proc.kill("SIGKILL");
      await exited;
    },
  };
  procs.push(node);
  await until(
    async () => {
      if (proc.exitCode !== null) throw new Error(`${name} 启动后退出了：\n${scrub(logs.slice(-3000))}`);
      try {
        return (await fetch(`${base}/api/readyz`)).status === 200;
      } catch {
        return false;
      }
    },
    120_000,
    `${name} 就绪`,
  );
  console.log(`Kumi ${name}：PID ${proc.pid}，${base}`);
  return node;
}
/** 登录一次拿会话 cookie（按实例 + 邮箱缓存：登录接口按 IP 每分钟限流） */
async function sessionCookie(base, email) {
  const k = `${base}|${email}`;
  if (!sessions.has(k)) {
    let r;
    for (let i = 0; i < 6; i++) {
      r = await fetch(base + "/api/auth/login", { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ email, password: PASSWORD }) });
      if (r.status !== 429) break;
      await sleep(15_000);
    }
    if (r.status !== 200) throw new Error("登录失败 " + r.status);
    sessions.set(k, r.headers.get("set-cookie").split(";")[0]);
  }
  return sessions.get(k);
}
/** 登录态客户端（按 base 换实例） */
async function login(base, email) {
  const cookie = await sessionCookie(base, email);
  return async (b, method, path, body) => {
    const res = await fetch(b + "/api" + path, { method, headers: { origin: b, cookie, "x-workspace-id": ws, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      /* 不是 JSON */
    }
    return { status: res.status, body: json, text };
  };
}

// ================================================================ 浏览器公共
async function openCtx(base, email, width, height, locale = "zh") {
  const c = await browser.newContext({ viewport: { width, height }, locale: { zh: "zh-CN", en: "en-US", ja: "ja-JP" }[locale] });
  const [name, ...rest] = (await sessionCookie(base, email)).split("=");
  await c.addCookies([{ name, value: rest.join("="), url: base }]);
  await c.request.patch(base + "/api/auth/locale", { data: { locale }, headers: { origin: base } });
  const page = await c.newPage();
  await page.addInitScript((l) => localStorage.setItem("kumi-locale", l), locale);
  page.on("pageerror", (e) => console.log("页面错误：", e.message.slice(0, 200)));
  page.on("console", (m) => m.type() === "error" && !/status of (400|401|403|404|409|429)/.test(m.text()) && console.log("控制台错误：", m.text().slice(0, 200)));
  return { c, page };
}
/** 截图 + 几何（无横向溢出、对话框在视口内、焦点不在视口外、无供应商名、英日不漏翻） */
async function shot(page, item, name, lang = "zh") {
  const html = await page.content();
  if (REAL_EMAIL && html.includes(REAL_EMAIL)) throw new Error("页面上出现了测试账号邮箱，不截图");
  const g = await page
    .evaluate(
      ({ zhOnly, lang }) => {
        const bad = [];
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const se = document.scrollingElement;
        if (se.scrollWidth > se.clientWidth + 1) bad.push(`页面横向滚动 ${se.scrollWidth}>${se.clientWidth}`);
        for (const d of document.querySelectorAll('[role="dialog"], [role="alertdialog"]')) {
          const r = d.getBoundingClientRect();
          if (r.width && (r.left < -1 || r.right > vw + 1 || r.top < -1 || r.bottom > vh + 1)) bad.push("对话框超出视口");
        }
        const a = document.activeElement;
        if (a && a !== document.body) {
          const r = a.getBoundingClientRect();
          if (r.width && (r.bottom < 0 || r.top > vh || r.right < 0 || r.left > vw)) bad.push(`焦点在视口外：${a.tagName}`);
        }
        const text = document.body.innerText;
        if (/cloudflare|workers\.dev|\be2b\b/i.test(text)) bad.push("界面出现供应商名");
        if (lang !== "zh") {
          const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
          const hits = [];
          for (let n = walker.nextNode(); n; n = walker.nextNode()) {
            const el = n.parentElement;
            if (!el || el.closest("[data-user-content], script, style, [aria-hidden=true], code, pre, iframe, [data-lp-canvas-mount], [data-outline-section] h3") || !el.getClientRects().length) continue;
            // 用户数据（页面名、块名、企划段落名、档案名、会话标题）不算
            const t = n.textContent.replace(/[A-Za-z0-9]+的工作空间|先说出换季泛红的困扰[^\n]*|要传达的内容|[^\s]*要点|[^\s]*的详情|[^\s]*的标题|[^\s]*的正文。?|春季试用[^\s」"]*|开始使用 Kumi|[一-鿿·¥0-9 ]*(试用|见效|烦恼|证据|优惠|问题|限时试用)|英国站|日本站|新档案站|重连站|[一-鿿]*页[一-鿿]*|[一-鿿]+(?=」|”|"|\))/g, "");
            if (lang === "en" ? /[一-鿿]/.test(t) : new RegExp(zhOnly).test(t) && !/[぀-ヿ]/.test(t)) hits.push(t.trim().slice(0, 30));
          }
          if (hits.length) bad.push(`${lang} 界面里有没翻的中文：${[...new Set(hits)].slice(0, 4).join(" | ")}`);
        }
        return bad;
      },
      { zhOnly: ZH_ONLY.source, lang },
    )
    .then((b) => b)
    .catch((e) => [`几何检查出错 ${e.message}`]);
  const vw = page.viewportSize()?.width;
  // 等上一处焦点的浮层淡出完（Tab 走过时浮层有淡出动画）
  await sleep(500);
  const file = `${lang}-${name}-${vw}.png`;
  await page.screenshot({ path: join(OUT, file) });
  shots.push(file);
  check(item, `${lang} ${name} @${vw}：无横向溢出 / 对话框在视口内 / 焦点可见 / 无供应商名${lang === "zh" ? "" : " / 无漏翻"}`, g.length === 0, g.join("；"));
}
/** 只按 Tab 把焦点移到目标上（证明键盘够得着），返回按了几次 */
async function tabTo(page, selector, max = 80) {
  await page.waitForSelector(selector, { state: "visible", timeout: 20_000 });
  for (let i = 0; i <= max; i++) {
    if (await page.evaluate((s) => { const el = document.querySelector(s); return !!el && (el === document.activeElement || el.contains(document.activeElement)); }, selector)) return i;
    await page.keyboard.press("Tab");
  }
  throw new Error(`Tab ${max} 次够不着 ${selector}`);
}
async function focusRing(page) {
  return page.evaluate(() => {
    const a = document.activeElement;
    if (!a || a === document.body) return false;
    const s = getComputedStyle(a);
    return (s.outlineStyle !== "none" && parseFloat(s.outlineWidth) > 0) || (s.boxShadow && s.boxShadow !== "none");
  });
}
async function openEditor(page, base, id, hash = "") {
  await page.goto(`${base}/#/landing-pages/${id}${hash}`);
  await page.waitForSelector("[data-lp-canvas-mount] iframe", { timeout: 60_000 });
  await page.waitForFunction(() => !!document.querySelector("[data-lp-focus]"), null, { timeout: 30_000 });
  await sleep(800);
}

// ================================================================ 一、假后端
async function fakePhase() {
  const P = {}; // 页面
  const owner = await member("editor", "kobayashi"); // 有页面 edit、档案只有 view：区块配置写不进（denied）、不能接管
  const plain = await member("member", "zhou"); // 看得到页面、看不到档案（no_access）
  // 档案：英国站（主档案，私有：只有所有者与「编辑者小林」能看）、重连站（之后令牌失效）、新档案站（未开通新版分析）
  const P1 = await addProfile("英国站");
  const P2 = await addProfile("重连站");
  const P3 = await addProfile("新档案站", { v5Status: "not_enabled" });
  await shareAsset(ctx, P1.id, { visibility: "private", grants: [{ userId: owner.id, permission: "view" }] });
  // 公共本体放好 Ptengine 数据包 v3（带「落地页区块」），发布页面之前
  {
    const { ensureCore, getOntology, saveDraft } = await import("../server/ontology/defs.ts");
    const { publish } = await import("../server/ontology/publish.ts");
    const { ptenginePack, PTENGINE_PACK_VERSION } = await import("../server/ontology/packs/ptengine.ts");
    await ensureCore(ctx, "zh");
    await saveDraft(ctx, "core", { definition: ptenginePack.fragment({ integration: "ptengine", settings: { ptengine_profile_id: P1.sid }, locale: "zh", timezone: "Asia/Tokyo" }), expectedDraftHash: (await getOntology(ctx, "core")).data.draftHash });
    await publish(ctx, "core");
    const def = (await getOntology(ctx, "core")).data.published;
    check("现状", `本体：Ptengine 数据包 v${PTENGINE_PACK_VERSION} 带「落地页区块」类型（landing_page_block）`, String(PTENGINE_PACK_VERSION) === "3" && def.types.some((t) => t.name === "landing_page_block"), JSON.stringify(def.types.map((t) => t.name)));
  }
  const D1 = await activeDomain("lp.p2-walk.com", P1.id);
  const D2 = await activeDomain("lp.p2-reconnect.com", P2.id);
  const D3 = await activeDomain("lp.p2-v5.com", P3.id);
  const D4 = await activeDomain("lp.p2-nopro.com", null);
  const D5 = await activeDomain("lp.p2-reg.com", P1.id, false);
  const D6 = await activeDomain("lp.p2-issue.com", P1.id);
  const URL1 = (p) => `https://lp.p2-walk.com${p}`;

  // ---------------------------------------------------------------- 第 2 条：改版再发布整份覆盖
  setSwitch(true);
  const V1 = ["hero", "pain", "proof", "cta", "faq", "close"];
  const V2 = ["hero", "proof", "cta", "promo", "faq", "close"];
  P.main = await newPage("春季试用 · 主页", V1);
  await ok(`/landing-pages/${P.main}/publish`, "POST", { domainId: D1, path: "/" });
  await drain();
  {
    const st = await repo(E.LandingPageBlockConfigs).findOneBy({ pageId: P.main });
    const cfgs = slpoOf(P1.sid, URL1("/"));
    const names = (dev) => cfgs.find((c) => c.deviceType === dev)?.blocks.map((b) => b.name) ?? [];
    const sels = cfgs.flatMap((c) => c.blocks.map((b) => b.elements.map((e) => e.selector).join()));
    check("2", "第 1 版发布：区块配置写进 Ptengine（PC、手机各一份），6 块，选择器都是 [data-pt-block=\"<块 id>\"]，状态 written", st?.status === "written" && cfgs.length === 2 && names("PC").length === 6 && names("MOBILE").length === 6 && sels.every((s) => /^\[data-pt-block="[a-z]+"\]$/.test(s)), JSON.stringify({ st: st?.status, n: cfgs.length, pc: names("PC") }));
  }
  // 第 1 版的数据（冻结后作「上一版」）
  const pv = { pc: 1200, phone: 2600 };
  ptb.devicePv.set(`${P1.sid}|${handleUrl(URL1("/"))}|pc`, pv.pc);
  ptb.devicePv.set(`${P1.sid}|${handleUrl(URL1("/"))}|phone`, pv.phone);
  const rowsV1 = { hero: [1, 0.12, 8], pain: [0.86, 0.1, 5], proof: [0.74, 0.08, 10], cta: [0.66, 0.16, 4], faq: [0.38, 0.05, 12], close: [0.33, 0.33, 7] };
  for (const dev of ["pc", "phone"]) setData(P1.sid, URL1("/"), dev, V1, Object.fromEntries(Object.entries(rowsV1).map(([k, [ir, er, st]]) => [k, { impressions: Math.round(ir * pv[dev]), exits: Math.round(er * pv[dev]), staySec: st, cv: { 1001: 0.018 } }])));
  await age(P.main, 9 * DAY);
  // ---------------------------------------------------------------- 第 6 条备数据：企划交接（第 2 版发布前，段落进区块清单）
  {
    const { casSettings } = await import("../server/landing-pages/seo.ts");
    const { recordHandoff } = await import("../server/plans/handoff.ts");
    const outline = {
      storyline: "先说出换季泛红的困扰，再用成分建立信任，最后用 ¥99 试用降低门槛。",
      audience: [],
      sections: V2.map((k, i) => ({ name: SECS[k].name, purpose: i === 0 ? "first-view" : i === V2.length - 1 ? "cta" : ["empathy", "authority", "offer", "faq"][(i - 1) % 4], bullets: [{ bullet: "要传达的内容", point: `${SECS[k].name}要点`, details: `${SECS[k].name}的详情` }], copy: { headline: `${SECS[k].name} 的标题`, description: `${SECS[k].name} 的正文。` } })),
    };
    const r = await app.request("/plans", "POST", { name: "春季试用企划" });
    await ok(`/plans/${r.body.id}/draft`, "PUT", { baseRev: r.body.draftRev, outline });
    P.plan = r.body.id;
    await casSettings(ctx, P.main, (cur) => ({ ...cur, plan: { planAssetId: P.plan, planRev: 1, act: "wireframe", at: Date.now(), digest: "walk", kickoffSha: null, kickoffFor: null, sections: V2.map((k) => ({ block: k, name: SECS[k].name })) } }), { touch: false });
    await recordHandoff(ctx, P.plan, { pageId: P.main, planRev: 1, at: Date.now(), act: "wireframe" });
  }
  await editPage(P.main, "春季试用 · 主页", V2);
  const callsBefore = ptb.calls.length;
  await ok(`/landing-pages/${P.main}/publish`, "POST", { domainId: D1, path: "/" });
  await drain();
  {
    const st = await repo(E.LandingPageBlockConfigs).findOneBy({ pageId: P.main });
    const cfgs = slpoOf(P1.sid, URL1("/"));
    const pc = cfgs.find((c) => c.deviceType === "PC")?.blocks.map((b) => b.name) ?? [];
    const mob = cfgs.find((c) => c.deviceType === "MOBILE")?.blocks.map((b) => b.name) ?? [];
    const want = V2.map((k) => SECS[k].name);
    check("2", "改版再发布（删「换季泛红的烦恼」、加「限时优惠」）：Ptengine 里整份换成新版 6 块，没有旧块残留，没多建配置（每设备一份）", cfgs.length === 2 && JSON.stringify(pc) === JSON.stringify(want) && JSON.stringify(mob) === JSON.stringify(want) && !pc.includes(SECS.pain.name), JSON.stringify({ pc, mob, n: cfgs.length }));
    check("2", "写入的是线上第 2 版（状态行 version / writtenVersion = 2）", st.status === "written" && st.version === 2 && st.writtenVersion === 2, JSON.stringify({ s: st.status, v: st.version, w: st.writtenVersion }));
    check("2", "改版写入前先冻结了第 1 版的区块数据（读 page_block_metrics，PC + 手机）", dqCalls(callsBefore, "page_block_metrics") >= 2, `调用 ${dqCalls(callsBefore, "page_block_metrics")} 次`);
  }
  await age(P.main, 2 * DAY);
  const rowsV2 = { hero: [1, 0.18, 9], proof: [0.73, 0.07, 11], cta: [0.61, 0.24, 4], faq: [0.05, 0.003, 14], close: [0.31, 0.31, 7] };
  for (const dev of ["pc", "phone"]) setData(P1.sid, URL1("/"), dev, V2, Object.fromEntries(Object.entries(rowsV2).map(([k, [ir, er, st]]) => [k, { impressions: Math.round(ir * pv[dev]), exits: Math.round(er * pv[dev]), staySec: st, cv: { 1001: k === "close" ? 0.043 : 0.021, 1002: 0.009 } }])));
  ptb.pageData.set(`${P1.sid}|${handleUrl(URL1("/"))}`, { visits: 3400, pv: 3800, visitors: 2910, avgDuration: 41, bounceRate: 0.38, exitRate: 0.52, cv: { 1001: 0.024, 1002: 0.011 } });
  {
    const m = await BM.blockMetrics(ctx, P.main, { device: "pc" });
    const by = Object.fromEntries(m.blocks.map((b) => [b.id, b]));
    check("2", "新加的「限时优惠」：isNew、状态 no_data（界面「这一版新加，还没有数据」）；老块有上一版对比", m.level === "blocks" && by.promo?.isNew === true && by.promo?.status === "no_data" && !!by.hero?.previous && by.hero.isNew === false, JSON.stringify({ level: m.level, promo: by.promo, heroPrev: by.hero?.previous }));
    check("2", "样本不足：常见问题曝光 < 100 标 low_sample", by.faq?.status === "low_sample", JSON.stringify(by.faq));
  }
  // 换路径：旧地址上 Kumi 写的块清掉（lp_block_cleanup），新地址整份写入
  P.move = await newPage("换路径页", ["hero", "cta", "close"]);
  await ok(`/landing-pages/${P.move}/publish`, "POST", { domainId: D1, path: "/old/" });
  await drain();
  const oldBefore = slpoOf(P1.sid, URL1("/old/")).reduce((n, c) => n + c.blocks.length, 0);
  await ok(`/landing-pages/${P.move}/publish`, "POST", { domainId: D1, path: "/new/" });
  await drain();
  {
    const oldAfter = slpoOf(P1.sid, URL1("/old/")).reduce((n, c) => n + c.blocks.length, 0);
    const neu = slpoOf(P1.sid, URL1("/new/")).reduce((n, c) => n + c.blocks.length, 0);
    check("2", "换路径再发布：旧地址上 Kumi 写的块删掉，新地址整份写入（PC + 手机 各 3 块）", oldBefore === 6 && oldAfter === 0 && neu === 6, JSON.stringify({ oldBefore, oldAfter, neu }));
  }
  // 暂时错误（Ptengine 502 两次）：不落最终状态、退避后接着写完
  P.flaky = await newPage("暂时失败页", ["hero", "cta"]);
  ptb.slpoFail = 2;
  await ok(`/landing-pages/${P.flaky}/publish`, "POST", { domainId: D1, path: "/flaky/" });
  await drain();
  const mid = await repo(E.LandingPageBlockConfigs).findOneBy({ pageId: P.flaky });
  for (let i = 1; i <= 6 && (await repo(E.LandingPageBlockConfigs).findOneBy({ pageId: P.flaky }))?.status !== "written"; i++) await drain(Date.now() + i * 10 * 60_000);
  {
    const fin = await repo(E.LandingPageBlockConfigs).findOneBy({ pageId: P.flaky });
    check("2", "Ptengine 暂时出错（502）：中途不落 failed、不审计，退避重试后写完", mid?.status !== "failed" && fin?.status === "written", JSON.stringify({ mid: mid?.status, fin: fin?.status }));
  }
  ptb.slpoFail = 0;
  // 写入被拒（updateSlpoConfig 返回 false）→ failed / SAVE_REJECTED（blocks_failed 状态）
  P.failed = await newPage("写入被拒页", ["hero", "cta"]);
  ptb.slpoSaveFalse = true;
  await ok(`/landing-pages/${P.failed}/publish`, "POST", { domainId: D1, path: "/rejected/" });
  await drain();
  const midFailed = await repo(E.LandingPageBlockConfigs).findOneBy({ pageId: P.failed });
  for (let i = 1; i <= 8 && (await repo(E.LandingPageBlockConfigs).findOneBy({ pageId: P.failed }))?.status !== "failed"; i++) await drain(Date.now() + i * 30 * 60_000);
  ptb.slpoSaveFalse = false;
  {
    const st = await repo(E.LandingPageBlockConfigs).findOneBy({ pageId: P.failed });
    check("2", "Ptengine 拒绝保存：第一次不落最终状态，连续几次都被拒后才落 failed、原因 SAVE_REJECTED（分析区给「重试」）", midFailed?.status !== "failed" && st?.status === "failed" && st?.reason === "SAVE_REJECTED", JSON.stringify({ mid: midFailed?.status, s: st?.status, r: st?.reason }));
  }
  // 冲突：地址上已有不是 Kumi 写的区块配置 → 两个设备都先检查完、一份都不写
  for (const [path, key] of [["/conflict/", "conflict"], ["/conflict-keep/", "conflictKeep"]]) {
    for (const dev of ["PC", "MOBILE"]) ptb.seedSlpo({ profileId: P1.sid, url: handleUrl(URL1(path)), deviceType: dev, name: "运营手画的区块", blocks: [{ name: "首屏（手画）", yStart: 0, yEnd: 500, elements: [{ selector: "#hero", content: "首屏", bottom: 500 }] }] });
    P[key] = await newPage(key === "conflict" ? "冲突页" : "冲突页（保留）", ["hero", "cta", "close"]);
    await ok(`/landing-pages/${P[key]}/publish`, "POST", { domainId: D1, path });
    await drain();
  }
  {
    const st = await repo(E.LandingPageBlockConfigs).findOneBy({ pageId: P.conflict });
    const cfgs = slpoOf(P1.sid, URL1("/conflict/"));
    check("2", "冲突：状态 conflict，Ptengine 里原有的「运营手画的区块」两份都没被动", st?.status === "conflict" && cfgs.length === 2 && cfgs.every((c) => c.blocks.length === 1 && c.blocks[0].name === "首屏（手画）"), JSON.stringify({ s: st?.status, cfgs: cfgs.map((c) => c.blocks.map((b) => b.name)) }));
    const kept = await ok(`/landing-pages/${P.conflictKeep}/block-config/keep`, "POST", { keep: true });
    await editPage(P.conflictKeep, "冲突页（保留）", ["hero", "cta", "close"], { hero: { title: "改了一句" } });
    const n0 = ptb.calls.length;
    await ok(`/landing-pages/${P.conflictKeep}/publish`, "POST", { domainId: D1, path: "/conflict-keep/" });
    await drain();
    const kst = await repo(E.LandingPageBlockConfigs).findOneBy({ pageId: P.conflictKeep });
    const kc = slpoOf(P1.sid, URL1("/conflict-keep/"));
    check("2", "冲突时「保留」：记在服务端（keptBy），之后再发布也不写 Ptengine，原配置不动", kept.status === "conflict" && !!kst.keptBy && slpoCalls(n0) <= 1 && kc.every((c) => c.blocks[0].name === "首屏（手画）"), JSON.stringify({ kept, keptBy: !!kst.keptBy, writes: slpoCalls(n0) }));
    const a = await BM.analysisState(ctx, P.conflictKeep);
    check("2", "保留后分析状态仍是 blocks_conflict（带 kept），按钮只剩「改为接管」", a.state === "blocks_conflict" && !!a.kept && a.actions.some((x) => x.kind === "takeover_blocks"), JSON.stringify({ s: a.state, kept: a.kept, acts: a.actions.map((x) => x.kind) }));
  }
  // 开关关着：只计算、存快照，零写入（blocks_pending / blocks_waiting_ptengine 两个状态都用这一页）
  setSwitch(false);
  {
    P.off = await newPage("开关关着时发布的页", ["hero", "cta", "close"]);
    const n0 = ptb.calls.length;
    await ok(`/landing-pages/${P.off}/publish`, "POST", { domainId: D1, path: "/off/" });
    await drain();
    const st = await repo(E.LandingPageBlockConfigs).findOneBy({ pageId: P.off });
    check("2", "开关 PTENGINE_BLOCK_CONFIG_WRITE 关着：状态 computed（快照算好存进对象存储），对 Ptengine 零区块配置调用", st?.status === "computed" && !!st.configSha && slpoCalls(n0) === 0, JSON.stringify({ s: st?.status, sha: !!st?.configSha, calls: slpoCalls(n0) }));
    const a = await BM.analysisState(ctx, P.off);
    check("3", "开关关着：状态 blocks_waiting_ptengine（整页数字照常，不伪造区块）", a.state === "blocks_waiting_ptengine" && a.level === "page", JSON.stringify(a));
  }
  setSwitch(true);

  // ---------------------------------------------------------------- 第 3 条：其余状态（真实流程造；改库的写明）
  P.draft = await newPage("还没发布的页", ["hero", "cta"]);
  P.kumi = await newPage("Kumi 地址上的页", ["hero", "cta"]);
  await ok(`/landing-pages/${P.kumi}/publish`, "POST", {});
  P.noprofile = await newPage("域名没绑档案的页", ["hero", "cta"]);
  await ok(`/landing-pages/${P.noprofile}/publish`, "POST", { domainId: D4, path: "/" });
  P.reg = await newPage("等待登记的页", ["hero", "cta"]);
  await ok(`/landing-pages/${P.reg}/publish`, "POST", { domainId: D5, path: "/" });
  P.v5 = await newPage("未开通新版分析的页", ["hero", "cta"]);
  await ok(`/landing-pages/${P.v5}/publish`, "POST", { domainId: D3, path: "/" });
  P.issue = await newPage("域名出问题的页", ["hero", "cta"]);
  await ok(`/landing-pages/${P.issue}/publish`, "POST", { domainId: D6, path: "/" });
  P.fresh = await newPage("刚上线的页", ["hero", "cta", "close"]);
  await ok(`/landing-pages/${P.fresh}/publish`, "POST", { domainId: D1, path: "/fresh/" });
  P.reconnect = await newPage("档案要重新连接的页", ["hero", "cta"]);
  await ok(`/landing-pages/${P.reconnect}/publish`, "POST", { domainId: D2, path: "/" });
  await drain();
  await age(P.reconnect, 2 * DAY);
  // 编辑者小林（页面 edit、档案只有 view）发布：区块配置写不进（denied · profile_edit）
  P.denied = await newPage("编辑者发布的页", ["hero", "cta"]);
  await shareAsset(ctx, P.denied, { grants: [{ userId: owner.id, permission: "edit" }] });
  await ok(`/landing-pages/${P.denied}/publish`, "POST", { domainId: D1, path: "/by-editor/" }, owner.as);
  await drain();
  // 域名出问题：域名状态改成 attention（改库；怎么进 attention 是第 1 期的事，这里只看分析区的推导与按钮）
  await repo(E.Domains).update({ id: D6 }, { status: "attention" });
  // 重连：假后端让重连站的令牌失效，取一次数（真实流程：Ptengine 拒绝凭证 → Kumi 标记档案需要重新连接）
  ptb.valid.clear();
  {
    const nowSec = Math.floor(Date.now() / 1000);
    // 只让英国站与新档案站的令牌重新有效（重连站的不再有效）
    for (const p of [P1, P3]) {
      const tok = ptb.sign("aid-ops", nowSec, nowSec + 30 * 86400);
      await repo(E.PtengineProfiles).update({ id: p.id }, { secret: encrypt(tok) });
    }
    await BM.blockMetrics(ctx, P.reconnect, { device: "pc", fresh: true }).catch(() => null);
  }
  // 无法看到档案：成员小周（看得到页面，档案私有没给他）
  const expect = {
    draft: "not_published",
    kumi: "kumi_address",
    issue: "domain_issue",
    noprofile: "no_profile",
    reconnect: "reconnect",
    reg: "awaiting_registration",
    v5: "v5_not_enabled",
    conflict: "blocks_conflict",
    denied: "blocks_denied",
    failed: "blocks_failed",
    fresh: "collecting",
    main: "ready",
  };
  const states = {};
  for (const [k, want] of Object.entries(expect)) {
    const a = await BM.analysisState(ctx, P[k]);
    states[k] = a;
    check("3", `状态 ${want}：${k} 页推导正确，按钮 ${a.actions.map((x) => `${x.kind}${x.allowed ? "" : "（不能做）"}`).join(" / ") || "（无）"}`, a.state === want, JSON.stringify({ got: a.state, reason: a.reason }));
  }
  {
    const st = await repo(E.LandingPageBlockConfigs).findOneBy({ pageId: P.denied });
    check("3", "blocks_denied 的原因是 profile_edit（发布人对档案只有 view）", st?.status === "denied" && states.denied.reason === "profile_edit", JSON.stringify({ s: st?.status, r: states.denied.reason }));
  }
  await shareAsset(ctx, P.main, { grants: [{ userId: owner.id, permission: "view" }, { userId: plain.id, permission: "view" }] });
  const noAccess = await ok(`/landing-pages/${P.main}/analysis`, "GET", undefined, plain.as);
  check("3", "状态 no_access：成员看得到页面、看不到档案 → 「请 X 把这个档案共享给你」（request_access 不能做、带联系人）", noAccess.state === "no_access" && noAccess.actions.some((x) => x.kind === "request_access" && !x.allowed && x.contact?.name), JSON.stringify(noAccess));
  // blocks_pending：开关关着时发布、之后开关打开（A / B 是开着的）——在 A 上看（retry_blocks）

  // ---------------------------------------------------------------- 第 4 条：伪造 sid、可见范围、只读成员不能写
  {
    const n0 = ptb.calls.length;
    const r1 = await app.request(`/landing-pages/${P.main}/block-metrics?device=pc&sid=${P3.sid}`);
    const r2 = await app.request(`/landing-pages/${P.main}/block-metrics?device=pc&profile_id=${P3.sid}`);
    check("4", "区块数据接口不收站点参数：带 sid / profile_id 一律 400（站点从页面所在域名的档案推出来）", r1.status === 400 && r2.status === 400 && dqCalls(n0) === 0, `${r1.status} ${r2.status}`);
    const r3 = await app.request(`/ptengine/${P1.id}/rest/api/v1/data-query`, "POST", { profile_id: P3.sid, scenario: "page_block_metrics", params: { pageUrls: [URL1("/")], deviceType: ["pc"], timeRange: { key: "lastDays", days: 7 } } });
    const r4 = await app.request(`/ptengine/${P1.id}/graphql`, "POST", { query: "query q($sid: String!) { getHeatmapPrivilege(sid: $sid) }", variables: { sid: P3.sid } });
    check("4", "代理：经英国站调 data-query 时正文 profile_id 写别的站点 → 403；GraphQL 变量 sid 写别的站点 → 403；都没发给 Ptengine", r3.status === 403 && r4.status === 403 && dqCalls(n0) === 0, `${r3.status} ${r3.text.slice(0, 120)} | ${r4.status} ${r4.text.slice(0, 120)}`);
    const n1 = ptb.calls.length;
    const m = await ok(`/landing-pages/${P.main}/block-metrics?device=pc`, "GET", undefined, plain.as);
    check("4", "看不到档案的成员：区块数据 level none、fallback no_access，不问 Ptengine", m.level === "none" && m.fallback === "no_access" && !m.blocks.length && dqCalls(n1) === 0, JSON.stringify({ level: m.level, f: m.fallback, calls: dqCalls(n1) }));
    const m2 = await ok(`/landing-pages/${P.main}/block-metrics?device=pc`, "GET", undefined, owner.as);
    check("4", "对档案有 view 的编辑者：拿到区块级数据（与所有者同一份）", m2.level === "blocks" && m2.blocks.length === 6, JSON.stringify({ level: m2.level, n: m2.blocks.length }));
    await shareAsset(ctx, P.draft, { visibility: "private" });
    const r5 = await app.request(`/landing-pages/${P.draft}/analysis`, "GET", undefined, plain.as);
    check("4", "看不到页面：分析接口 404", r5.status === 404, String(r5.status));
    const n2 = ptb.calls.length;
    await shareAsset(ctx, P.conflict, { grants: [{ userId: owner.id, permission: "edit" }] });
    const r6 = await app.request(`/landing-pages/${P.conflict}/block-config/takeover`, "POST", { confirm: true }, owner.as);
    const r7 = await app.request(`/landing-pages/${P.denied}/block-config/retry`, "POST", {}, owner.as);
    check("4", "对档案只有 view 的人：不能接管（403）、不能以自己的权限重写（403），对 Ptengine 零写入", r6.status === 403 && r7.status === 403 && slpoCalls(n2) === 0, `${r6.status} ${r7.status} 写 ${slpoCalls(n2)}`);
  }

  // ---------------------------------------------------------------- 第 6 条：企划构成数字与编辑器同一份（交接在第 2 版发布之前记下，段落进第 2 版的区块清单）
  {
    const sm = (await ok(`/plans/${P.plan}/section-metrics`)).metrics;
    const q = sm.range.kind === "custom" ? `&range=custom&from=${sm.range.from}&to=${sm.range.to}` : "";
    const em = await ok(`/landing-pages/${P.main}/block-metrics?device=${sm.device}${q}&fresh=1`);
    const diffs = sm.sections.filter((s) => {
      const b = em.blocks.find((x) => x.id === s.blockId);
      return !b || (b.metrics?.impressionRate ?? null) !== s.impressionRate || (b.metrics?.avgStaySec ?? null) !== s.avgStaySec || b.status !== s.status;
    });
    check("6", `企划构成每段（${sm.sections.length} 段，${sm.device}，${sm.range.from}–${sm.range.to}）的曝光率 / 平均停留 / 状态与编辑器区块数据逐块相同`, sm.sections.length === 6 && diffs.length === 0, JSON.stringify(diffs.slice(0, 2)));
    P.planDevice = sm.device;
  }

  // ---------------------------------------------------------------- 热图深链（开关 PTENGINE_HEATMAP_LINK）：先在进程内验开关关着
  {
    const r = await app.request(`/landing-pages/${P.main}/heatmap-link`, "POST", { device: "pc" });
    check("现状", "热图深链开关关着：409 ptengine_heatmap_link_off，分析区给「在 Ptengine 打开」（档案首页）", r.status === 409 && r.body?.code === "ptengine_heatmap_link_off" && states.main.actions.some((x) => x.kind === "open_ptengine"), `${r.status} ${r.body?.code}`);
  }
  await app.close();

  // ================================================================ 生产构建的实例
  const sandboxEnv = SANDBOX ? { CF_SANDBOX_URL: SANDBOX.url, CF_SANDBOX_TOKEN: SANDBOX.token } : {};
  const on = { PTENGINE_BLOCK_CONFIG_WRITE: "on", PTENGINE_HEATMAP_LINK: "on", SCHEDULER_STALE_MS: "30000", ...sandboxEnv };
  const A = await startKumi("a", on);
  const Bn = await startKumi("b", on);
  const asOwner = await login(A.base, ownerEmail);
  const asEditor = await login(A.base, owner.email);

  // A / B 上：blocks_pending（开关开了，状态行还是 computed）
  {
    const a = (await asOwner(A.base, "GET", `/landing-pages/${P.off}/analysis`)).body;
    check("3", "状态 blocks_pending：开关打开后这页的区块配置还是只算过（computed）→ 「写入区块配置」（retry_blocks）", a.state === "blocks_pending" && a.pending === false && a.actions.some((x) => x.kind === "retry_blocks" && x.allowed), JSON.stringify({ s: a.state, p: a.pending, acts: a.actions }));
    states.off = a;
  }
  // 出口自检（平台管理）：离线容器里四条出口都挡住才算通过
  if (SANDBOX) {
    const r = await asOwner(A.base, "POST", "/admin/measure-probe/run", {});
    const p = r.body?.probe;
    check("2", "离线测量的出口自检：https_example / http_ip / udp_dns / metadata 四条都挡住（ok），结果进库各节点共用", r.status === 200 && p?.ok === true && p.checks?.length === 4 && p.checks.every((c) => c.blocked), `${r.status} ${JSON.stringify(p).slice(0, 300)}`);
    const g = await asOwner(Bn.base, "GET", "/admin/measure-probe");
    check("7", "B 读到 A 测的自检结果（存在库里，不在进程里）", g.status === 200 && !!p?.at && g.body?.probe?.at === p.at, JSON.stringify(g.body).slice(0, 200));
  }

  // ---------------------------------------------------------------- 第 7 条：两个实例手动复现
  if (SANDBOX) {
    // (a) 区块配置写到一半，认领它的节点被 kill -9：另一节点接着写完（真实 Chromium 在离线容器里量坐标）
    const id = (await asOwner(A.base, "POST", "/landing-pages", { name: "续跑页" })).body.id;
    const g = (await asOwner(A.base, "GET", `/landing-pages/${id}`)).body;
    await asOwner(A.base, "PUT", `/landing-pages/${id}/draft`, { baseRev: g.draftRev, source: source("续跑页", ["hero", "proof", "close"]) });
    ptb.slpoDelayMs = 180_000;
    const tPub = Date.now();
    const pub = await asOwner(A.base, "POST", `/landing-pages/${id}/publish`, { domainId: D1, path: "/resume/" });
    check("7", "发布不等区块配置（后台步骤）", pub.status === 200 && Date.now() - tPub < 60_000, `${pub.status} ${Date.now() - tPub}ms`);
    const n0 = ptb.calls.length;
    const running = await until(async () => {
      const j = await repo(E.ScheduledJobs).findOneBy({ workspaceId: ws, kind: "lp_block_config", key: id });
      const asked = ptb.calls.slice(n0).some((c) => /getSlpoConfigs/.test(String(c.body?.query ?? "")));
      return j && j.status === "running" && asked ? j : undefined;
    }, 180_000, "区块配置做到问 Ptengine");
    const holder = running.instanceId === "t18-a" ? A : Bn;
    const survivor = holder === A ? Bn : A;
    await holder.kill();
    ptb.slpoDelayMs = 0;
    const tKill = Date.now();
    const st = await until(async () => {
      const row = await repo(E.LandingPageBlockConfigs).findOneBy({ pageId: id });
      return row?.status === "written" ? row : undefined;
    }, 240_000, `${survivor.name} 接着写完`);
    const cfgs = slpoOf(P1.sid, URL1("/resume/"));
    const okGeom = cfgs.every((c) => c.blocks.length === 3 && c.blocks.every((b, i) => b.yEnd > b.yStart && (i === 0 || b.yStart >= c.blocks[i - 1].yEnd)));
    check("7", `kill -9 认领任务的 ${holder.name} 后，${survivor.name} 回收过期认领接着写完（${Math.round((Date.now() - tKill) / 1000)} 秒）：PC + 手机各一份、3 块、真实坐标从上往下不重叠，没有重复建配置`, st.status === "written" && cfgs.length === 2 && okGeom, JSON.stringify(cfgs.map((c) => [c.deviceType, c.blocks.map((b) => [b.yStart, b.yEnd])])));
    // 被杀的节点重新起来（同一个 INSTANCE_ID），后面界面走查还要用两个实例
    procs.splice(procs.indexOf(holder), 1);
    const re = await startKumi(holder.name, on);
    if (holder === A) Object.assign(A, re);
    else Object.assign(Bn, re);
  } else note("7", "两个实例手动复现「写到一半被 kill -9 由另一节点接着写完」未跑：没有离线测量镜像");
  {
    // (b) 缓存跨节点失效：A、B 各取一次后都命中缓存；A 刷新后 B 丢掉缓存只重取一次，拿到新数
    const path = `/landing-pages/${P.main}/block-metrics?device=phone`;
    const heroImp = (r) => r.body?.blocks?.find((b) => b.id === "hero")?.metrics?.impressions;
    const n0 = ptb.calls.length;
    const a1 = await asOwner(A.base, "GET", path);
    const b1 = await asOwner(Bn.base, "GET", path);
    const n1 = ptb.calls.length;
    const a2 = await asOwner(A.base, "GET", path);
    const b2 = await asOwner(Bn.base, "GET", path);
    const n2 = ptb.calls.length;
    check("7", "缓存：A、B 各取一次（每节点一份），之后再取都命中缓存、不问 Ptengine，数一致", dqCalls(n0, "page_block_metrics") === 2 && dqCalls(n1) === 0 && heroImp(a1) === heroImp(b2) && heroImp(a2) === heroImp(b1), JSON.stringify({ first: dqCalls(n0, "page_block_metrics"), again: dqCalls(n1), a: heroImp(a1), b: heroImp(b1) }));
    ptb.blockData.set(`${P1.sid}|${handleUrl(URL1("/"))}|phone|${SECS.hero.name}`, { impressions: 2777, exits: 400, staySec: 9 });
    const a3 = await asOwner(A.base, "GET", path + "&fresh=1");
    await sleep(800);
    const n3 = ptb.calls.length;
    const b3 = await asOwner(Bn.base, "GET", path);
    const n4 = ptb.calls.length;
    const b4 = await asOwner(Bn.base, "GET", path);
    check("7", "A 刷新拿到新数（2777）后，B 经跨节点通道丢掉缓存：下一次只重取一次、拿到同一个新数，再取又命中缓存", heroImp(a3) === 2777 && heroImp(b3) === 2777 && dqCalls(n3, "page_block_metrics") === 1 && dqCalls(n4) === 0 && heroImp(b4) === 2777 && n2 >= n1, JSON.stringify({ a3: heroImp(a3), b3: heroImp(b3), refetch: dqCalls(n3, "page_block_metrics"), after: dqCalls(n4) }));
    ptb.blockData.set(`${P1.sid}|${handleUrl(URL1("/"))}|phone|${SECS.hero.name}`, { impressions: pv.phone, exits: Math.round(0.18 * pv.phone), staySec: 9 });
    await asOwner(A.base, "GET", path + "&fresh=1");
  }
  // 热图深链（开关开着）：要页面 edit；回叠加热图的客户页面地址，配置按这页的地址、设备
  {
    const n0 = ptb.heatmapLinks.size;
    const r = await asOwner(A.base, "POST", `/landing-pages/${P.main}/heatmap-link`, { device: "phone" });
    const cfg = [...ptb.heatmapLinks.values()].at(-1);
    const u = r.body?.url ? new URL(r.body.url) : null;
    check("现状", "热图深链（开关开着）：所有者拿到 <页面地址>?ptengine_heatmap_token=…&pt_sid=…，假后端存了一份这页、手机的热图配置", r.status === 200 && u && handleUrl(u.origin + u.pathname) === handleUrl(URL1("/")) && u.searchParams.get("pt_sid") === P1.sid && !!u.searchParams.get("ptengine_heatmap_token") && ptb.heatmapLinks.size === n0 + 1 && /MOBILE|phone/i.test(JSON.stringify(cfg ?? {})), `${r.status} ${scrub(r.text).slice(0, 200)}`);
    const r2 = await asEditor(A.base, "POST", `/landing-pages/${P.main}/heatmap-link`, { device: "pc" });
    check("4", "热图深链是长期分享链接：只有页面 view 的人拿不到（403）", r2.status === 403, `${r2.status} ${r2.text.slice(0, 120)}`);
  }

  // ================================================================ 界面
  const C = await startKumi("c", { SCHEDULER_STALE_MS: "30000" }); // 两个开关都关
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try {
    await uiStates(A, C, P, states, owner, plain);
    await uiConflictKeyboard(A, P);
    await uiEditor(A, P);
    await uiPlan(A, P);
  } finally {
    await browser.close().catch(() => {});
    await ptb.close();
    await cf.close?.();
    await s3.close?.();
    await cleanup();
    await finish();
  }
}

// ---------------------------------------------------------------- 界面：十五种状态（「数据」页签最上面的「Ptengine 分析」卡；没接上时是「先接上 Ptengine」前提卡）
// 没接上 Ptengine 的七种状态在前提卡上（[data-lp-connect=<状态>][data-lp-connect-step=1|2|3]），其余在分析卡上（[data-lp-analysis=<状态>]）；
// 从没发布过的页面「数据」页签不出这块（下面的空状态说先发布），前提卡在「优化」页签顶部看。
const CONNECT_STEP = { not_published: 1, kumi_address: 1, domain_issue: 1, no_profile: 2, no_access: 2, awaiting_registration: 3, reconnect: 3 };
const stateView = (want) => {
  const connect = want in CONNECT_STEP;
  const attr = connect ? "data-lp-connect" : "data-lp-analysis";
  return { tab: want === "not_published" ? "optimize" : "data", attr, sel: `[${attr}]:not([${attr}="loading"]):not([${attr}="error"])`, label: connect ? "「先接上 Ptengine」前提卡" : "「Ptengine 分析」卡" };
};
async function uiStates(A, C, P, states, editor, plain) {
  const list = [
    ["draft", "not_published"],
    ["kumi", "kumi_address"],
    ["issue", "domain_issue"],
    ["noprofile", "no_profile"],
    ["main", "no_access", plain],
    ["reconnect", "reconnect"],
    ["reg", "awaiting_registration"],
    ["v5", "v5_not_enabled"],
    ["off", "blocks_pending"],
    ["off", "blocks_waiting_ptengine", null, C],
    ["conflict", "blocks_conflict"],
    ["denied", "blocks_denied"],
    ["failed", "blocks_failed"],
    ["fresh", "collecting"],
    ["main", "ready"],
  ];
  const widths = [
    [1440, 900],
    [1024, 768],
  ];
  const seen = new Set();
  for (const [w, h] of widths) {
    const ctxs = {};
    for (const [key, want, who, node] of list) {
      const base = (node ?? A).base;
      const email = who ? who.email : ownerEmail;
      const k = `${base}|${email}`;
      ctxs[k] ??= await openCtx(base, email, w, h);
      const { page } = ctxs[k];
      const view = stateView(want);
      await page.goto(`${base}/#/landing-pages/${P[key]}/${view.tab}`);
      const got = await page.waitForSelector(view.sel, { timeout: 30_000 }).then((x) => x.getAttribute(view.attr));
      await page.locator(`[${view.attr}]`).first().scrollIntoViewIfNeeded();
      await sleep(400);
      const ui = await page.evaluate((attr) => {
        const s = document.querySelector(`[${attr}]`);
        return { text: s?.innerText ?? "", step: s?.getAttribute("data-lp-connect-step") ?? null, actions: [...s.querySelectorAll("[data-lp-analysis-action]")].map((b) => b.getAttribute("data-lp-analysis-action")), rect: s?.getBoundingClientRect().toJSON(), clipped: [...s.querySelectorAll("button, a, p, h2, h3")].filter((e) => e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflow === "hidden").length };
      }, view.attr);
      await shot(page, "3", `state-${want}`);
      // 前提卡：三步走到对的那一步；从没发布过的页面「数据」页签不出这块
      const stepOk = !(want in CONNECT_STEP) || ui.step === String(CONNECT_STEP[want]);
      const noDataCard = want !== "not_published" || (await page.goto(`${base}/#/landing-pages/${P[key]}/data`).then(() => page.waitForSelector("[data-lp-data-page]", { timeout: 30_000 })).then(() => sleep(1500)).then(() => page.evaluate(() => !document.querySelector("[data-lp-data-page] [data-lp-analysis], [data-lp-data-page] [data-lp-connect]"))));
      // API 里能做的动作都有按钮（不能做的写「请 X …」）
      const api = (await (await login(base, email))(base, "GET", `/landing-pages/${P[key]}/analysis`)).body;
      const allowed = api.actions.filter((x) => x.allowed && x.kind !== "keep_blocks").map((x) => x.kind);
      const missing = allowed.filter((kd) => !ui.actions.includes(kd) && !(kd === "open_heatmap" && ui.actions.includes("open_heatmap")));
      const contactOk = api.actions.filter((x) => !x.allowed && x.contact?.name).every((x) => ui.text.includes(x.contact.name));
      check("3", `@${w} 「${view.tab === "data" ? "数据" : "优化"}」页签${view.label}：${want}（${key}${node ? " · 开关关着的实例" : ""}）——状态一致${want in CONNECT_STEP ? `、停在第 ${CONNECT_STEP[want]} 步` : ""}、能做的动作都有按钮${api.actions.some((x) => !x.allowed) ? "、不能做的写明找谁" : ""}、不截断${want === "not_published" ? "；「数据」页签不出这块" : ""}`, got === want && api.state === want && stepOk && noDataCard && missing.length === 0 && contactOk && ui.clipped === 0, JSON.stringify({ got, api: api.state, step: ui.step, noDataCard, missing, ui: ui.actions, contactOk, clipped: ui.clipped }));
      if (!seen.has(want)) seen.add(want);
    }
    for (const c of Object.values(ctxs)) await c.c.close();
  }
  check("3", "十五种状态都真实出现在「数据」/「优化」页签", seen.size === 15, [...seen].join(","));
  // 三语：就绪、未开通、冲突、等待登记 × 两宽
  for (const lang of ["en", "ja"]) {
    for (const [w, h] of widths) {
      const { c, page } = await openCtx(A.base, ownerEmail, w, h, lang);
      for (const [key, want] of [["main", "ready"], ["v5", "v5_not_enabled"], ["conflict", "blocks_conflict"], ["reg", "awaiting_registration"]]) {
        const view = stateView(want);
        await page.goto(`${A.base}/#/landing-pages/${P[key]}/${view.tab}`);
        await page.waitForSelector(`[${view.attr}="${want}"]`, { timeout: 30_000 });
        await page.locator(`[${view.attr}]`).first().scrollIntoViewIfNeeded();
        await sleep(400);
        await shot(page, "3", `state-${want}`, lang);
      }
      await c.close();
    }
  }
  // 就绪（「数据」页签）：三项数字、转化目标（与编辑器共用 settings.analysisGoal）、热图菜单（PC / 手机）；发布页本体区「区块指标：已接上 N 个区块」
  {
    const { c, page } = await openCtx(A.base, ownerEmail, 1440, 900);
    await page.goto(`${A.base}/#/landing-pages/${P.main}/publish`);
    const onto = await page.waitForSelector("[data-lp-onto-blocks]", { timeout: 30_000 }).then((x) => x.evaluate((e) => e.closest("[data-lp-ontology]")?.innerText ?? ""));
    check("现状", "发布页「这页在本体里」写「区块指标：已接上 6 个区块」", /区块指标/.test(onto) && /已接上 6 个区块/.test(onto), onto.slice(0, 200));
    await page.goto(`${A.base}/#/landing-pages/${P.main}/data`);
    await page.waitForSelector('[data-lp-data-page] [data-lp-analysis="ready"] [data-lp-analysis-metric]', { timeout: 30_000 });
    const nums = await page.$$eval("[data-lp-analysis-metric]", (xs) => xs.map((x) => [x.getAttribute("data-lp-analysis-metric"), x.innerText.replace(/\s+/g, " ")]));
    check("现状", `就绪：本版上线以来三项数字（${nums.map((x) => x[1]).join(" | ")}）`, nums.length === 3 && nums.some(([, t]) => /2,?910/.test(t)), JSON.stringify(nums));
    const goal = await page.$eval("[data-lp-analysis-goal]", (e) => e.getAttribute("data-lp-analysis-goal"));
    check("现状", "转化目标默认是 Kumi 表单提交（档案里名为 kumi_form_submit 的目标 1001）", goal === "1001", goal);
    await page.click('[data-lp-analysis-action="open_heatmap"]');
    const items = await page.waitForSelector("[data-lp-heatmap-device]", { timeout: 10_000 }).then(() => page.$$eval("[data-lp-heatmap-device]", (xs) => xs.map((x) => x.getAttribute("data-lp-heatmap-device"))));
    check("现状", "「打开热图」是 PC / 手机两项的菜单（开关开着时代替「在 Ptengine 打开」）", items.join() === "pc,phone", items.join());
    await shot(page, "现状", "ready-heatmap-menu");
    await page.keyboard.press("Escape");
    await c.close();
  }
}

// ---------------------------------------------------------------- 界面：冲突接管（全键盘）
async function uiConflictKeyboard(A, P) {
  // 中文最后：中文这一轮会真的接管掉冲突
  for (const lang of ["en", "ja", "zh"]) {
    const { c, page } = await openCtx(A.base, ownerEmail, 1440, 900, lang);
    await page.goto(`${A.base}/#/landing-pages/${P.conflict}/data`);
    await page.waitForSelector('[data-lp-analysis="blocks_conflict"]', { timeout: 30_000 });
    if (lang !== "zh") {
      await shot(page, "3", "conflict", lang);
      await c.close();
      continue;
    }
    // 先「保留」再撤回（toast 撤回）
    await tabTo(page, '[data-lp-analysis-action="keep_blocks"]');
    check("键盘", "冲突：Tab 到「保留」有焦点环", await focusRing(page), "");
    await page.keyboard.press("Enter");
    const toast = await page.waitForSelector("[data-sonner-toast]", { timeout: 15_000 }).then((x) => x.innerText());
    await sleep(500);
    const kept = await page.$eval("[data-lp-analysis]", (e) => [...e.querySelectorAll("[data-lp-analysis-action]")].map((b) => b.getAttribute("data-lp-analysis-action")));
    check("键盘", `「保留」后收成一句话、按钮变成「改为接管」，toast 可撤回（${toast.replace(/\s+/g, " ").slice(0, 40)}）`, /撤回/.test(toast) && kept.includes("takeover_blocks") && !kept.includes("keep_blocks"), JSON.stringify(kept));
    await shot(page, "键盘", "conflict-kept");
    await page.click('[data-sonner-toast] button:has-text("撤回")');
    await page.waitForFunction(() => !!document.querySelector('[data-lp-analysis-action="keep_blocks"]'), null, { timeout: 15_000 });
    check("键盘", "撤回保留：回到「接管 / 保留」两个按钮", true);
    // 接管：Tab → Enter → 确认框（危险）→ 焦点在框里 → 确认 → 写入
    await tabTo(page, '[data-lp-analysis-action="takeover_blocks"]');
    await page.keyboard.press("Enter");
    await page.waitForSelector('[role="alertdialog"], [role="dialog"]', { timeout: 10_000 });
    await sleep(300);
    const dlg = await page.evaluate(() => {
      const d = document.querySelector('[role="alertdialog"], [role="dialog"]');
      return { text: d?.innerText ?? "", focusIn: d?.contains(document.activeElement) };
    });
    check("键盘", "接管先二次确认：说明原配置会被整份覆盖、不保留，焦点落在对话框里", dlg.focusIn && /覆盖/.test(dlg.text), dlg.text.slice(0, 200));
    await shot(page, "键盘", "conflict-takeover-confirm");
    // 只按 Tab 在对话框里走到「接管」那个按钮
    let reached = false;
    for (let i = 0; i < 10 && !reached; i++) {
      reached = await page.evaluate(() => { const a = document.activeElement; return a?.tagName === "BUTTON" && !!a.closest('[role="alertdialog"], [role="dialog"]') && /接管/.test(a.textContent ?? ""); });
      if (!reached) await page.keyboard.press("Tab");
    }
    check("键盘", "确认框里 Tab 能到「接管」（危险色主按钮）", reached, "");
    await page.keyboard.press("Enter");
    await until(async () => (await repo(E.LandingPageBlockConfigs).findOneBy({ pageId: P.conflict }))?.status === "written", 120_000, "接管后写入");
    const cfgs = [...ptb.slpo.values()].filter((x) => x.url === handleUrl("https://lp.p2-walk.com/conflict/"));
    check("2", "接管后：Ptengine 里这个地址的配置整份换成 Kumi 的 3 块（原「首屏（手画）」不在了），审计记 block_config_takeover", cfgs.length === 2 && cfgs.every((x) => x.blocks.length === 3 && !x.blocks.some((b) => b.name === "首屏（手画）")) && (await repo(E.Audit).count({ where: { workspaceId: ws, action: "landing_page.block_config_takeover", target: P.conflict } })) === 1, JSON.stringify(cfgs.map((x) => x.blocks.map((b) => b.name))));
    await page.waitForFunction(() => document.querySelector("[data-lp-analysis]")?.getAttribute("data-lp-analysis") !== "blocks_conflict", null, { timeout: 30_000 }).catch(() => {});
    await shot(page, "键盘", "conflict-taken-over");
    await c.close();
  }
}

// ---------------------------------------------------------------- 界面：编辑器数据层（D / Tab / Esc，两宽三语）
async function uiEditor(A, P) {
  for (const lang of ["zh", "en", "ja"]) {
    for (const [w, h] of [
      [1440, 900],
      [1280, 800],
    ]) {
      const { c, page } = await openCtx(A.base, ownerEmail, w, h, lang);
      await openEditor(page, A.base, P.main);
      // 键盘：D 打开数据层
      await page.locator("body").click({ position: { x: 5, y: 300 } }).catch(() => {});
      await page.keyboard.press("d");
      await page.waitForSelector("[data-lp-data-bar]", { timeout: 60_000 });
      await sleep(1200);
      const bars = await page.$$eval("[data-lp-data-bar]", (xs) => xs.map((x) => ({ id: x.getAttribute("data-lp-data-bar"), label: x.getAttribute("aria-label") ?? "", kind: x.getAttribute("data-kind") })));
      if (lang === "zh") {
        const cta = bars.find((b) => b.id === "cta");
        check("键盘", `@${w} 按 D 打开数据层：每个顶层区块一条（${bars.length}），读屏读「区块 3（中段 · ¥99 试用） · 曝光率 …，平均停留 …，流失率 …」`, bars.length === 6 && /^区块 3（中段 · ¥99 试用） · 曝光率 \d+%，平均停留 [\d.]+ 秒，流失率 \d+%/.test(cta?.label ?? ""), JSON.stringify(cta));
        const promo = bars.find((b) => b.id === "promo");
        check("2", `@${w} 编辑器里新加的「限时优惠」写着这一版新加、还没有数据`, /新加|还没有数据/.test(promo?.label ?? "") || promo?.kind === "new_block", JSON.stringify(promo));
        await tabTo(page, "[data-lp-data-bar]", 120);
        check("键盘", `@${w} Tab 能到数据条，有焦点环`, await focusRing(page), "");
      }
      const clipped = await page.$$eval('[data-lp-data-bar] > span[aria-hidden]:not(.absolute)', (xs) => xs.filter((e) => e.scrollWidth > e.clientWidth + 1 || e.scrollHeight > e.clientHeight + 1).map((e) => e.textContent));
      check("2", `${lang} @${w} 数据条上没有数字的说明（新加的块等）完整显示、不被截断`, clipped.length === 0, JSON.stringify(clipped));
      await shot(page, "键盘", "editor-data-layer", lang);
      await page.keyboard.press("Escape");
      await page.waitForSelector("[data-lp-data-bar]", { state: "detached", timeout: 10_000 }).catch(() => {});
      const closed = await page.evaluate(() => !document.querySelector("[data-lp-data-bar]") && !location.hash.includes("/edit/data"));
      if (lang === "zh") check("键盘", `@${w} Esc 关闭数据层、地址去掉 /edit/data`, closed, "");
      await c.close();
    }
  }
}

// ---------------------------------------------------------------- 界面：企划构成数字 → 编辑器同一块
async function uiPlan(A, P) {
  for (const lang of ["zh", "en", "ja"]) {
    for (const [w, h] of [
      [1440, 900],
      [1024, 768],
    ]) {
      const { c, page } = await openCtx(A.base, ownerEmail, w, h, lang);
      await page.goto(`${A.base}/#/plans/${P.plan}/outline`);
      await page.waitForSelector("[data-outline-live]", { timeout: 60_000 });
      await sleep(800);
      await page.evaluate(() => document.querySelector("[data-outline-count]")?.scrollIntoView({ block: "start" }));
      await sleep(300);
      await shot(page, "6", "plan-outline-live", lang);
      if (lang === "zh" && w === 1440) {
        const chip = await page.$eval('[data-section-metric="cta"]', (x) => x.textContent.trim());
        await page.focus('[data-section-metric="cta"]');
        check("键盘", "企划构成的数字能键盘聚焦并有焦点环", await focusRing(page), "");
        await page.keyboard.press("Enter");
        await page.waitForSelector('[data-lp-data-bar="cta"]', { timeout: 60_000 });
        await sleep(1500);
        const bar = await page.$eval('[data-lp-data-bar="cta"]', (x) => x.textContent);
        const [, ir] = chip.match(/(\d+)%/) ?? [];
        const [, st] = chip.match(/([\d.]+) ?秒/) ?? [];
        check("6", `点构成旁的数字（${chip}）→ 编辑器数据层定位到中段 CTA，数据条上是同样的曝光率与停留`, !!ir && bar.includes(`${ir}%`) && !!st && bar.includes(st), `${chip} | ${bar}`);
        await shot(page, "6", "plan-to-editor");
      }
      await c.close();
    }
  }
}

// ================================================================ 二、真实账号（第 1、5 条）
async function realPhase() {
  const { md5, ptengineJson } = await import("../server/integrations/ptengine/client.ts");
  const login0 = await app.request("/ptengine/login", "POST", { email: REAL_EMAIL, password: REAL_PASSWORD });
  if (!check("1", "真实：测试账号登录、列出档案（只读）", login0.status === 200 && login0.body?.step === "pick" && login0.body.profiles.length > 0, `${login0.status} ${login0.body?.code ?? ""}`)) return finishReal();
  const imp = await ok("/ptengine/import", "POST", { ticket: login0.body.ticket, sids: login0.body.profiles.map((p) => p.sid) });
  // 直接读 Ptengine（对照用）：另登录一次拿令牌，只调查询
  const { ptengineLogin } = await import("../server/integrations/ptengine/client.ts");
  const acct = await ptengineLogin(REAL_EMAIL, md5(REAL_PASSWORD));
  const H = (sid) => ({ token: acct.token, uid: acct.id, sid });
  const dq = async (sid, scenario, params) => (await ptengineJson({ ...H(sid), path: "/api/v1/data-query", body: { profile_id: sid, scenario, params }, timeoutMs: 90_000, maxBytes: 4e6 })).body;
  const gql = async (sid, name, query, variables) => (await ptengineJson({ ...H(sid), path: "/graphql", body: { operationName: name, query, variables }, timeoutMs: 90_000, maxBytes: 4e6 })).body;
  const rowsOf = (j) => {
    const r = j?.results?.[0];
    const n0 = (r?.metadata?.column_meta ?? []).map((c) => c.name);
    const cols = n0.length ? n0 : (r?.columns ?? []).map(String);
    return { rows: (r?.rows ?? []).map((row) => (Array.isArray(row) ? Object.fromEntries(cols.map((n, i) => [n, row[i]])) : row)), meta: r?.metadata ?? {} };
  };
  let found = null;
  for (const it of imp.imported) {
    if (found) break;
    const sid = it.sid;
    const l = await dq(sid, "heatmap_page_list", { kind: "pages", timeRange: { key: "lastDays", days: 30 }, limit: 30 }).catch(() => null);
    const urls = rowsOf(l).rows.filter((r) => !r.locked && /^https?:\/\//.test(String(r.url))).map((r) => String(r.url));
    for (const u of urls.slice(0, 30)) {
      const pc = rowsOf(await dq(sid, "page_block_metrics", { pageUrls: [u], deviceType: ["pc"], timeRange: { key: "lastDays", days: 30 } }).catch(() => null));
      if (pc.rows.length < 3) continue;
      const ph = rowsOf(await dq(sid, "page_block_metrics", { pageUrls: [u], deviceType: ["phone"], timeRange: { key: "lastDays", days: 30 } }).catch(() => null));
      if (ph.rows.length < 1) continue;
      found = { assetId: it.assetId, sid, url: u, pc, ph };
      break;
    }
  }
  if (!check("1", "真实：只读找到一个 PC 与手机都有区块配置与数据的页面", !!found, "没找到")) return finishReal();
  const tz = (await repo(E.PtengineProfiles).findOneBy({ id: found.assetId })).timeZone;
  console.log(`真实页面：PC ${found.pc.meta.configuredBlocks?.length ?? 0} 块配置 / ${found.pc.rows.length} 行；手机 ${found.ph.meta.configuredBlocks?.length ?? 0} 块配置 / ${found.ph.rows.length} 行（地址不记录）`);
  // Kumi 里建一页：块名照 Ptengine 里 PC 的块配置（读起来就是同一页），发布到同一地址（开关关着不写 Ptengine），只在 Kumi 库里把区块配置记成已写入
  const pcNames = (found.pc.meta.configuredBlocks ?? []).map((b) => b.blockName);
  const phNames = (found.ph.meta.configuredBlocks ?? []).map((b) => b.blockName);
  const n = Math.min(pcNames.length, 16);
  const ids = Array.from({ length: n }, (_, i) => `rb${i + 1}`);
  for (const [i, id] of ids.entries()) SECS[id] = { name: pcNames[i].slice(0, 60), h: i % 2 ? "py-16" : "py-24 bg-[#f7faf7]", title: pcNames[i].slice(0, 60), text: `区块 ${i + 1}` };
  const u = new URL(found.url);
  const d = await activeDomain(u.hostname, found.assetId);
  const id = await newPage("真实数据验收页", ids);
  await ok(`/landing-pages/${id}/publish`, "POST", { domainId: d, path: u.pathname.replace(/[^A-Za-z0-9/_-]/g, "-") });
  await drain();
  await repo(E.LandingPages).update({ id }, { publishedUrl: found.url });
  const pvNum = (await repo(E.LandingPages).findOneBy({ id })).publishedVersion;
  await repo(E.LandingPageVersions).update({ pageId: id, version: pvNum }, { liveUrl: found.url });
  const st = await repo(E.LandingPageBlockConfigs).findOneBy({ pageId: id });
  check("1", "真实：区块配置开关关着，Kumi 没写 Ptengine（状态 computed）", st.status === "computed", st.status);
  const snapBlocks = (names) => ids.map((bid, i) => ({ id: bid, name: names[i] ?? pcNames[i], yStart: i * 400, yEnd: (i + 1) * 400 })).filter((b, i) => i < names.length);
  const snap = {
    sid: found.sid,
    url: found.url,
    version: pvNum,
    name: "真实数据验收页",
    blocks: ids.map((bid, i) => ({ id: bid, name: pcNames[i], selector: `[data-pt-block="${bid}"]` })),
    devices: { PC: { width: 1440, height: n * 400, stable: true, blocks: snapBlocks(pcNames) }, MOBILE: { width: 375, height: n * 400, stable: true, blocks: snapBlocks(phNames) } },
  };
  const ref = await putBlob(ws, JSON.stringify(snap));
  const now = Date.now();
  await repo(E.LandingPageBlockConfigs).update({ pageId: id }, { status: "written", reason: null, url: found.url, writtenAt: now - 31 * DAY, writtenVersion: st.version, writtenConfigSha: ref.sha, configSha: ref.sha, updatedAt: now });
  await repo(E.LandingPageVersions).update({ pageId: id, version: st.version }, { publishedAt: now - 31 * DAY });
  await app.close();

  // ---- 第 1 条：Kumi 的数与 Ptengine 落地页看板区块表逐块比对（同一日期范围，PC、手机）
  const K = await startKumi("real");
  const asOwner = await login(K.base, ownerEmail);
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date());
  const from = new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date(Date.now() - 29 * DAY));
  const COMPOSITE = "query compositeQuery($input: CompositeQueryInput!) { compositeQuery(input: $input) { module success data error } }";
  const HEATMAP = "query listPageAnalysisBlockMetricsReport($input: [QueryPageAnalysisBlockMetricsInput!]!) { listPageAnalysisBlockMetricsReport(input: $input) { blockId blockName impressionNumber impressionRate avgStayTime exitNumber exitRate } }";
  const midnight = (day) => {
    const g = Date.parse(`${day}T00:00:00Z`);
    const f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
    const p = Object.fromEntries(f.formatToParts(new Date(g)).map((x) => [x.type, x.value]));
    const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
    return g - (asUtc - g);
  };
  const kumiByDevice = {};
  for (const [dev, gdev] of [["pc", "PC"], ["phone", "MOBILE"]]) {
    const r = await asOwner(K.base, "GET", `/landing-pages/${id}/block-metrics?device=${dev}&range=custom&from=${from}&to=${today}&fresh=1`);
    const km = r.body;
    kumiByDevice[dev] = km;
    const c = await gql(found.sid, "compositeQuery", COMPOSITE, { input: { module: "landingPageBlocks", params: { pageUrls: [found.url], timeRange: { key: "custom", startTime: from, endTime: today }, deviceType: [dev] } } });
    const data = typeof c?.data?.compositeQuery?.data === "string" ? JSON.parse(c.data.compositeQuery.data) : c?.data?.compositeQuery?.data;
    const table = data?.blocks;
    const col = (row, name) => {
      const i = (table?.columnHeaders ?? []).findIndex((h) => (h.name ?? h.key ?? h) === name);
      const v = i >= 0 ? row[i] : undefined;
      return v && typeof v === "object" ? (v.raw ?? v.value) : v;
    };
    const dash = (table?.rows ?? []).map((row) => ({ name: String(col(row, "blockName") ?? ""), impressions: Number(col(row, "impressionNumber")), impressionRate: Number(col(row, "impressionRate")), exits: Number(col(row, "exitNumber")), exitRate: Number(col(row, "exitRate")), avgStaySec: Number(col(row, "avgStayTime")) }));
    const kBlocks = (km?.blocks ?? []).filter((b) => b.metrics);
    const diffs = [];
    let compared = 0;
    // 这一设备上每块在 Ptengine 里的块名（走查页手机端的块名按序取自 Ptengine 手机配置，见上面的快照）
    const nameOn = (b) => (dev === "pc" ? pcNames : phNames)[ids.indexOf(b.id)];
    for (const b of kBlocks) {
      const row = dash.find((x) => x.name === nameOn(b));
      if (!row) {
        diffs.push(`${b.name.slice(0, 10)}：看板没有这一块`);
        continue;
      }
      compared++;
      const m = b.metrics;
      const eq = (a, x, tol = 1e-6) => Math.abs(Number(a) - Number(x)) <= tol;
      if (!eq(m.impressions, row.impressions) || !eq(m.exits, row.exits) || !eq(m.impressionRate, row.impressionRate, 1e-4) || !eq(m.exitRate, row.exitRate, 1e-4) || !eq(m.avgStaySec, row.avgStaySec, 1e-3))
        diffs.push(`${b.name.slice(0, 10)}：Kumi ${m.impressions}/${m.impressionRate}/${m.avgStaySec}/${m.exits}/${m.exitRate} vs 看板 ${row.impressions}/${row.impressionRate}/${row.avgStaySec}/${row.exits}/${row.exitRate}`);
    }
    check("1", `真实 ${dev}：Kumi 区块数据（${km?.level}，${km?.range?.from}–${km?.range?.to}）与 Ptengine 落地页看板区块表（compositeQuery landingPageBlocks）逐块一致：曝光、曝光率、平均停留、流失、流失率（比对 ${compared} 块）`, r.status === 200 && km?.level === "blocks" && c?.data?.compositeQuery?.success && compared >= 1 && diffs.length === 0, `${r.status} ${c?.data?.compositeQuery?.error ?? ""} ${diffs.slice(0, 3).join(" | ")}`);
    // 旧版热图叠加层的区块表（ES 管线）：只记录差异
    const hm = await gql(found.sid, "listPageAnalysisBlockMetricsReport", HEATMAP, { input: [{ sid: found.sid, urlParam: found.url, configUrl: found.url, deviceType: gdev, startTime: midnight(from), endTime: midnight(today) + DAY - 1, timeZone: tz, rangeType: "MERGE_URL", filter: [], paramList: [], advanceRangeParam: "", conversionIds: [], historyHeatmap: "" }] });
    const rep = hm?.data?.listPageAnalysisBlockMetricsReport?.[0] ?? [];
    const cmp = kBlocks
      .map((b) => {
        const h = rep.find((x) => x.blockName === nameOn(b));
        return h ? { imp: [b.metrics.impressions, h.impressionNumber], exitRate: [b.metrics.exitRate, Number(h.exitRate.toFixed(4))], stay: [b.metrics.avgStaySec, h.avgStayTime / 1000] } : null;
      })
      .filter(Boolean);
    const maxImp = Math.max(0, ...cmp.map((x) => Math.abs(x.imp[0] - x.imp[1]) / Math.max(1, x.imp[1])));
    const maxExit = Math.max(0, ...cmp.map((x) => Math.abs(x.exitRate[0] - x.exitRate[1])));
    const maxStay = Math.max(0, ...cmp.map((x) => Math.abs(x.stay[0] - x.stay[1])));
    note("1", `真实 ${dev}：与旧版热图叠加层区块表（listPageAnalysisBlockMetricsReport，ES 管线）对照 ${cmp.length} 块——曝光最大相对差 ${(maxImp * 100).toFixed(2)}%、流失率最大差 ${(maxExit * 100).toFixed(2)} 个百分点、平均停留最大差 ${maxStay.toFixed(2)} 秒（叠加层停留为整秒、口径不同）。前三块：${JSON.stringify(cmp.slice(0, 3))}`);
  }
  // 编辑器数据层：界面上的数与接口同一份（PC、手机）
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try {
    for (const dev of ["pc", "phone"]) {
      const { c, page } = await openCtx(K.base, ownerEmail, 1440, 900);
      await openEditor(page, K.base, id, "/edit/data");
      if (dev === "phone") {
        await page.click('[data-lp-focus="mobile"]').catch(() => {});
        await sleep(1500);
      }
      await page.waitForSelector("[data-lp-data-bar]", { timeout: 90_000 });
      await sleep(1500);
      const labels = await page.$$eval("[data-lp-data-bar]", (xs) => xs.map((x) => ({ id: x.getAttribute("data-lp-data-bar"), label: x.getAttribute("aria-label") ?? "" })));
      const km = (await asOwner(K.base, "GET", `/landing-pages/${id}/block-metrics?device=${dev}`)).body;
      const mism = labels
        .map((l) => {
          const b = km.blocks.find((x) => x.id === l.id);
          if (!b?.metrics) return null;
          const ir = l.label.match(/曝光率 (\d+(?:\.\d+)?)%/)?.[1];
          return ir !== undefined && Math.abs(Number(ir) - b.metrics.impressionRate * 100) <= 0.51 ? null : `${l.id}: ${l.label.slice(0, 60)} vs ${b.metrics.impressionRate}`;
        })
        .filter(Boolean);
      check("1", `真实 ${dev}：编辑器数据层每条的曝光率与接口一致（${labels.length} 条）`, labels.length >= 1 && mism.length === 0, mism.slice(0, 3).join(" | "));
      await shot(page, "1", `real-editor-${dev}`);
      if (dev === "pc" && MODEL) await modelFlow(page, K, id);
      await c.close();
    }
  } finally {
    await browser.close().catch(() => {});
    await cf.close?.();
    await s3.close?.();
    await cleanup();
    await finish();
  }
}
async function finishReal() {
  await app.close().catch(() => {});
  await cf.close?.();
  await s3.close?.();
  await cleanup();
  await finish();
}

// ---------------------------------------------------------------- 第 5 条：真实模型
async function modelFlow(page, K, pageId) {
  const revisions = async () => repo(E.ModuleRevisions).find({ where: { assetId: pageId }, order: { rev: "ASC" } });
  const draftOf = async () => {
    const { getBlobText } = await import("../server/blobs/store.ts");
    const row = await repo(E.LandingPages).findOneBy({ id: pageId });
    return getBlobText(row.workspaceId, row.draftSha);
  };
  const waitIdle = (ms = 360_000) => page.waitForFunction(() => !document.querySelector("[data-ai-panel] [data-run-status], [data-ai-panel] [aria-label='停止']"), null, { timeout: ms }).catch(() => {});
  const open = await page.$eval("[data-lp-ai-toggle]", (e) => e.getAttribute("aria-pressed")).catch(() => null);
  if (open === "false") await page.click("[data-lp-ai-toggle]");
  await page.waitForSelector("[data-ai-panel] [data-composer-root]", { timeout: 15_000 });
  const chips = await page.$$eval("[data-ai-chip]", (els) => els.map((e) => e.getAttribute("data-ai-chip")));
  check("5", "数据层开着时 AI 输入框上方有「根据区块数据给建议」", chips.includes("block-suggest"), JSON.stringify(chips));
  const revBefore = (await revisions()).length;
  const draftBefore = await draftOf();
  const tAsk = Date.now();
  await page.click('[data-ai-chip="block-suggest"]');
  await page.waitForSelector("[data-lp-suggestions] [data-lp-suggestion]", { timeout: 420_000 });
  await waitIdle();
  await sleep(1500);
  const card = await page.$$eval("[data-lp-suggestion]", (els) => els.map((e) => ({ key: e.getAttribute("data-lp-suggestion"), status: e.getAttribute("data-status"), evidence: [...e.querySelectorAll("[data-lp-evidence]")].map((x) => x.textContent), changes: e.querySelector("[data-lp-suggestion-changes]")?.textContent, why: e.querySelector("[data-lp-suggestion-why]")?.textContent ?? "" })));
  console.log(`真实模型 ${Math.round((Date.now() - tAsk) / 1000)} 秒出卡：`, scrub(JSON.stringify(card)).slice(0, 1200));
  check("5", `真实模型在真实数据上给 ${card.length} 条建议，每条带证据（第几块 / 指标 / 与全页或上一版比，数字由服务端从区块数据取）与改动摘要`, card.length >= 1 && card.every((c) => c.evidence.length >= 1 && /第 \d+ 块|整页/.test(c.evidence[0]) && /\d/.test(c.evidence[0]) && /改 \d+ 处/.test(c.changes ?? "")), scrub(JSON.stringify(card)));
  check("5", "交建议不改页面（草稿与修订都没变）", (await draftOf()) === draftBefore && (await revisions()).length === revBefore, "草稿变了");
  await page.$eval("[data-lp-suggestions]", (e) => e.scrollIntoView({ block: "start" }));
  await shot(page, "5", "real-model-card");
  // 看改动 → Esc
  await page.click('[data-lp-suggestion="s1"] [data-lp-suggestion-preview]');
  await page.waitForSelector("[data-lp-preview-bar]", { timeout: 15_000 });
  await sleep(1000);
  await shot(page, "5", "real-model-preview");
  check("5", "看改动不写草稿", (await draftOf()) === draftBefore, "草稿变了");
  await page.keyboard.press("Escape");
  await page.waitForSelector("[data-lp-preview-bar]", { state: "detached", timeout: 5_000 });
  // 采用 → 撤回
  await page.click('[data-lp-suggestion="s1"] [data-lp-suggestion-adopt]');
  await page.waitForSelector('[data-sonner-toast]:has-text("已改")', { timeout: 30_000 });
  await sleep(1200);
  const revs = await revisions();
  const last = revs.at(-1);
  check("5", "采用 = 一笔可撤回修订：标签「区块数据建议：…（依据：…）」、来源 ai、origin lpbs:…，没有自动发布", revs.length === revBefore + 1 && /^区块数据建议：.+（依据：.+）$/.test(last?.label ?? "") && last?.source === "ai" && /^lpbs:/.test(last?.origin ?? ""), scrub(JSON.stringify(last)));
  await shot(page, "5", "real-model-adopted");
  const tb = await page.$('[data-sonner-toast]:has-text("已改") button:has-text("撤回")');
  if (tb) await tb.click();
  else await page.click('[data-lp-suggestion="s1"] [data-lp-suggestion-undo]');
  await page.waitForSelector('[data-sonner-toast]:has-text("已撤回")', { timeout: 20_000 });
  await sleep(2500);
  const revs2 = await revisions();
  check("5", "撤回：草稿回到采用前，修订历史多一笔「撤回：区块数据建议…」（同一 origin），卡上「已撤回，可以再采用」", (await draftOf()) === draftBefore && revs2.length === revBefore + 2 && /^撤回：区块数据建议：/.test(revs2.at(-1)?.label ?? "") && revs2.at(-1)?.origin === last?.origin && (await page.$eval('[data-lp-suggestion="s1"]', (e) => e.getAttribute("data-status"))) === "undone", scrub(JSON.stringify(revs2.at(-1))));
  await shot(page, "5", "real-model-undone");
  // 口头采用：「按第 N 条改」
  const nth = card.length >= 2 ? 2 : 1;
  const box = await page.waitForSelector("[data-ai-panel] textarea", { timeout: 10_000 });
  await box.fill(`按第 ${nth} 条改`);
  await page.keyboard.press("Enter");
  await page.waitForFunction((k) => document.querySelector(`[data-lp-suggestion="s${k}"]`)?.getAttribute("data-status") === "adopted", nth, { timeout: 420_000 }).catch(() => {});
  await waitIdle();
  await sleep(1500);
  const revs3 = await revisions();
  const st3 = await page.$eval(`[data-lp-suggestion="s${nth}"]`, (e) => e.getAttribute("data-status")).catch(() => null);
  check("5", `口头「按第 ${nth} 条改」：AI 按那条建议采用（卡上第 ${nth} 条「已采用」，修订来源与依据同按钮采用）`, st3 === "adopted" && revs3.length === revBefore + 3 && /^区块数据建议：/.test(revs3.at(-1)?.label ?? "") && /^lpbs:/.test(revs3.at(-1)?.origin ?? ""), scrub(JSON.stringify({ st3, last: revs3.at(-1) })));
  await shot(page, "5", "real-model-verbal-adopt");
  const undoBtn = await page.$(`[data-lp-suggestion="s${nth}"] [data-lp-suggestion-undo]`);
  if (undoBtn) {
    await undoBtn.click();
    await page.waitForSelector('[data-sonner-toast]:has-text("已撤回")', { timeout: 20_000 }).catch(() => {});
    await sleep(2500);
    check("5", "口头采用的那笔也能撤回（草稿回到最初）", (await draftOf()) === draftBefore, "草稿没回去");
  } else check("5", "口头采用的那笔也能撤回（卡上有撤回）", false, "没有撤回按钮");
}
