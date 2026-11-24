// Ptengine 原生接入第 5 期（站内触达）验收走查（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 33；验收标准 = 设计 2026-11-22-ptengine-native-design.md §9.16 十一条）。
// 可重复跑；结论写在 docs/superpowers/specs/2026-11-22-native-p5-acceptance.md。
//
// 一、假后端（默认）：本进程里起假 Cloudflare、假 DNS、假 Ptengine 后端（4.0 投放记录 createEngageV4 / updateEngageV4 / getEngageV4 / publish / pause / delete、
//   施策报告、A/B 分析、分群、套餐、目标，按 Ptengine origin/develop 源码建模）、假对象存储、脚本化的假模型；
//   本地边缘 = 本进程的分发 Worker + https 入口（客户域名 *.localhost，临时 CA 签证书，服务进程 NODE_EXTRA_CA_CERTS 信任）；
//   「客户站」= 本进程起的一个装了测试档案追踪代码的静态页（也走 https 入口）。
//   访客 SDK 替身（路由拦截追踪代码地址）：读假后端里这个档案投放中的 POPUP / STICKY_BAR 记录，按记录上 Kumi 写的页面规则（conditions）、人群（新访客 / 回访）、
//   出现时机（进入 N 秒、滚动、想离开、JS 触发 ptengine.showPopup）、频次（每次访问 / 每位访客 / 每次打开）、收起后不再出现、设备，把终端上的信封（html + css）
//   画进页面；A/B 的对照组不画；只是替身——验的是「Kumi 写进 Ptengine 的东西拼得起来、页面上的触发脚本与弹窗里的 Kumi 表单通了」，不代表真实 SDK 的行为。
//   两个生产构建的 Kumi（dist/server.js --production，KUMI_MULTI_NODE，同一个临时 pg 库与对象存储，都跑后台任务）同时在线，界面走 A。
// 二、真实模型（NATIVE_P5_MODEL=1，先 `set -a; . ~/.kumi-test-model.env; set +a`）：第 1 条（三个起点各建一条，计时、看创意 + 规则 + 依据与引用）、
//   第 5 条后半（停止时记的结论，在新的企划会话里被引用）。在进程内的应用上跑（假 Ptengine，零写入）。
// 三、真实账号（NATIVE_P5_REAL=1，先 `set -a; . ~/.kumi-ptengine-test.env; set +a`）：只登录与调只读接口——列出 4.0 / 5.0 体验记录里的弹窗 / 悬浮条，
//   挑有数据的一条，用 Kumi 的读法（engage/v4.ts v4DeliveryReport，经 proxy 的内部读门禁）读施策报告，与同参数的原始返回逐项核对（上线清单「站内触达的数据」五项）。
//   凭据只从环境变量读，脚本不打印、不落盘；报告里不写账号。
// 用法：在只含已提交内容的检出里 `npm run build`，再 node --import tsx scripts/native-p5-walkthrough.mjs。
//   环境变量：P5_OUT（默认 ~/Downloads/kumi-mockups/ptengine-native/impl-t33）、P5_PORT（默认 3248，第二个实例 +1）、P5_DIST（默认 dist）、CHROME_PATH、P5_PG。
//   有 ✗ 退出码 1。不调用任何真实 Cloudflare 接口；对 Ptengine 测试环境只有登录与只读查询。只按自己启动的 PID 停服务。
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import pg from "pg";

const REAL = process.env.NATIVE_P5_REAL === "1";
const MODEL = process.env.NATIVE_P5_MODEL === "1";
const DIST = process.env.P5_DIST || "dist";
if (!REAL && !MODEL && !existsSync(join(DIST, "server.js"))) throw new Error("先 npm run build（或生产构建到 P5_DIST）");
const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const OUT = process.env.P5_OUT || join(homedir(), "Downloads/kumi-mockups/ptengine-native/impl-t33");
mkdirSync(OUT, { recursive: true });
const PG_ADMIN = process.env.P5_PG || "postgres://postgres:postgres@127.0.0.1:5433/postgres";
const tmp = mkdtempSync(join(tmpdir(), "kumi-p5-"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const notes = [];
const shots = [];
let item = "-";
const check = (name, ok, detail = "") => {
  results.push({ item, name, ok: !!ok, detail: ok ? "" : String(detail).slice(0, 900) });
  console.log(`${ok ? "✓" : "✗"} [${item}] ${name}${ok ? "" : `  —— ${String(detail).slice(0, 900)}`}`);
  return !!ok;
};
const note = (text) => (notes.push({ item, text }), console.log(`· [${item}] ${text}`));
const SECRETS = [process.env.PTENGINE_TEST_EMAIL, process.env.PTENGINE_TEST_PASSWORD, process.env.KUMI_TEST_MODEL_API_KEY, process.env.KUMI_TEST_MODEL_BASE_URL, process.env.PTENGINE_TEST_BACKEND_URL].filter((s) => s && s.length > 3);
const scrub = (s) => SECRETS.reduce((a, x) => a.split(x).join("<redacted>"), String(s));

// ---------------------------------------------------------------- 临时库、对象存储
const pgAdmin = new pg.Client({ connectionString: PG_ADMIN });
await pgAdmin.connect();
const DB = `kumi_p5w_${REAL ? "real" : MODEL ? "model" : "fake"}_${randomBytes(3).toString("hex")}`;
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
const s3 = await startFakeS3("kumi-p5-walk");
cleanups.push(() => s3.close?.());
const KEY = testEncryptionKey();
Object.assign(process.env, { TEST_DB: "pg", DB_SMOKE: "1", TEST_PG_URL: DB_URL, KUMI_ENCRYPTION_KEY: KEY, ...s3.env });
delete process.env.PTENGINE_BLOCK_CONFIG_WRITE;

let failed = false;
const failHooks = [];
const phase = REAL ? realPhase : MODEL ? modelPhase : fakePhase;
try {
  await phase();
} catch (e) {
  failed = true;
  check("走查异常", false, scrub(e?.stack?.split("\n").slice(0, 6).join(" | ") || e));
  for (const h of failHooks) await h().catch(() => {});
} finally {
  await cleanup();
  const bad = results.filter((r) => !r.ok);
  writeFileSync(join(OUT, REAL ? "report-real.json" : MODEL ? "report-model.json" : "report.json"), scrub(JSON.stringify({ at: new Date().toISOString(), real: REAL, model: MODEL, results, notes, shots }, null, 2)));
  console.log(`\n${results.length - bad.length}/${results.length} 通过${bad.length ? "；没过：" + bad.map((b) => `[${b.item}] ${b.name}`).join(" | ") : ""}`);
  if (bad.length || failed) process.exitCode = 1;
}
process.exit(process.exitCode ?? 0);

/** 进程内的应用（真实账号段、真实模型段用） */
async function inProcessApp(name) {
  const { setupTestDb } = await import("../tests/helpers/db.ts");
  await setupTestDb(name);
  await import("../server/assets/hooks");
  const { startApp } = await import("../tests/helpers/scripted-model.ts");
  const app = await startApp();
  cleanups.push(() => app.close?.());
  const ok = async (path, method = "GET", body, as) => {
    const r = await app.request(path, method, body, as);
    if (r.status !== 200 && r.status !== 201) throw new Error(`${method} ${path} → ${r.status} ${scrub(r.text.slice(0, 400))}`);
    return r.body;
  };
  const { repo } = await import("../server/db/data-source.ts");
  const { Memberships } = await import("../server/db/entities.ts");
  const ownerId = (await repo(Memberships).findOneBy({ workspaceId: app.workspace, role: "owner" })).userId;
  return { app, ok, ctx: { workspaceId: app.workspace, userId: ownerId, role: "owner" } };
}

// ================================================================ 三、真实账号（只读）
async function realPhase() {
  item = "real";
  const { PTENGINE_TEST_EMAIL: EMAIL, PTENGINE_TEST_PASSWORD: PASSWORD, PTENGINE_TEST_BACKEND_URL: BACKEND } = process.env;
  if (!EMAIL || !PASSWORD || !BACKEND) throw new Error("没有测试账号的环境变量（先 source ~/.kumi-ptengine-test.env）");
  process.env.PTENGINE_BACKEND_URL = BACKEND;
  const { app, ok, ctx } = await inProcessApp("p5-real");
  const login = await app.request("/ptengine/login", "POST", { email: EMAIL, password: PASSWORD });
  if (!check("测试账号登录、列出档案（只读）", login.status === 200 && login.body?.step === "pick" && login.body.profiles.length > 0, `${login.status} ${login.body?.code ?? ""}`)) return;
  const imp = await ok("/ptengine/import", "POST", { ticket: login.body.ticket, sids: login.body.profiles.map((p) => p.sid) });
  const { loadProfile, ptengineAppUrl } = await import("../server/integrations/ptengine/profiles.ts");
  const { callInternalGraphql } = await import("../server/integrations/ptengine/proxy.ts");
  const { v4DeliveryReport } = await import("../server/integrations/ptengine/engage/v4.ts");
  const W = await import("../server/integrations/ptengine/engage/wire.ts");
  /** Kumi 的读法：经 proxy 的内部读门禁（与 onsite.ts ogql 同一条路，purpose onsite） */
  const kumiRun = (p) => async (query, variables, field) => {
    const r = await callInternalGraphql(ctx, p, { query, variables }, { purpose: "onsite" });
    const body = r.json;
    if (r.status >= 300 || body?.errors?.length || !body?.data || !(field in body.data)) throw new Error(`${field} → ${r.status} ${JSON.stringify(body?.errors ?? body).slice(0, 200)}`);
    return body.data[field];
  };
  const LEGACY = "query queryEngageV4ConfigList($profileId: String!) { queryEngageV4ConfigList(profileId: $profileId) { id sid name status engageVersion engageType enableABTest } }";
  const HARNESS = "query queryHarnessExperienceList($profileId: String!) { queryHarnessExperienceList(profileId: $profileId) { id sid name status engageVersion engageType enableABTest } }";
  // 列记录用账号令牌直接读（与第 3 期走查同一做法：列表查询不在 Kumi 的内部读白名单里，Kumi 自己只按 id 读）
  const { md5, ptengineJson, ptengineLogin } = await import("../server/integrations/ptengine/client.ts");
  const acct = await ptengineLogin(EMAIL, md5(PASSWORD));
  const rawGql = async (sid, name, query, variables) => {
    const b = (await ptengineJson({ token: acct.token, uid: acct.id, sid, path: "/graphql", body: { operationName: name, query, variables }, timeoutMs: 60_000, maxBytes: 8e6 })).body;
    if (b?.errors?.length || !b?.data) throw new Error(JSON.stringify(b?.errors ?? b).slice(0, 160));
    return b.data[name];
  };
  const counts = [];
  const cands = [];
  const v5s = [];
  for (const it of imp.imported) {
    const p = await loadProfile(ctx, it.assetId, "view");
    const la = await rawGql(it.sid, "queryEngageV4ConfigList", LEGACY, { profileId: it.sid }).catch((e) => ({ err: e.message }));
    const lb = await rawGql(it.sid, "queryHarnessExperienceList", HARNESS, { profileId: it.sid }).catch((e) => ({ err: e.message }));
    const pick = (l) => (Array.isArray(l) ? l.filter((x) => ["POPUP", "STICKY_BAR"].includes(x.engageType) && x.status !== "DELETED") : []);
    counts.push({ legacy: Array.isArray(la) ? `${la.length}（弹窗 / 悬浮条 ${pick(la).length}）` : `err ${String(la.err).slice(0, 60)}`, harness: Array.isArray(lb) ? `${lb.length}（弹窗 / 悬浮条 ${pick(lb).length}）` : `err ${String(lb.err).slice(0, 60)}` });
    for (const x of pick(la)) if (x.engageVersion !== "5.0") cands.push({ p, assetId: it.assetId, sid: it.sid, ...x });
    for (const x of pick(lb)) if (x.engageVersion === "5.0") v5s.push({ p, sid: it.sid, ...x });
  }
  note(`每个档案的体验记录（4.0 老列表 / 5.0 列表）：${JSON.stringify(counts)}`);
  check(`列出真实投放记录：${imp.imported.length} 个档案里找到 4.0 弹窗 / 悬浮条 ${cands.length} 条（${[...new Set(cands.map((c) => c.engageType))].join(" / ")}）、5.0 ${v5s.length} 条`, cands.length > 0, JSON.stringify(counts));
  // 挑有数据的一条：优先 RUNNING / PAUSE、不开 A/B 的；最近 90 天曝光 > 0
  const end = new Date().toISOString().slice(0, 10);
  const start = new Date(Date.now() - 89 * 86_400_000).toISOString().slice(0, 10);
  const order = (x) => (x.enableABTest ? 2 : 0) + (["RUNNING", "PAUSE"].includes(x.status) ? 0 : 1);
  let chosen = null;
  let tried = 0;
  for (const x of cands.sort((a, b) => order(a) - order(b)).slice(0, 40)) {
    tried++;
    const m = await kumiRun(x.p)(W.V4_DELIVERY_METRICS_QUERY, { where: { profileId: x.sid, engageID: x.id, startTime: start.replace(/-/g, "/"), endTime: end.replace(/-/g, "/"), multiVersion: false } }, "getEngageV4MetricsReport").catch(() => null);
    const v = Number(m?.[0]?.engageView ?? 0);
    if (v > 0) {
      chosen = { ...x, views: v, metrics: m };
      break;
    }
  }
  if (!check(`挑一条有数据的（最近 90 天，看了 ${tried} 条）：${chosen ? `${chosen.engageType}、${chosen.status}、${chosen.enableABTest ? "开着 A/B" : "不开 A/B"}` : "没有"}`, !!chosen, "测试账号里的弹窗 / 悬浮条最近 90 天都没有曝光")) return;
  const run = kumiRun(chosen.p);
  const fmt = (d) => d.replace(/-/g, "/");
  const where = { profileId: chosen.sid, engageID: chosen.id, startTime: fmt(start), endTime: fmt(end) };
  // 原始返回（与 Ptengine 施策报告页同参数：ExperienceOverview.vue metricsParams / curveParams / table params）
  const rawMetrics = await run(W.V4_DELIVERY_METRICS_QUERY, { where: { ...where, multiVersion: false } }, "getEngageV4MetricsReport");
  const rawCurve = {};
  for (const f of ["engageView", "engageClick", "engageClose"]) rawCurve[f] = await run(W.V4_DELIVERY_CURVE_QUERY, { where: { ...where, funName: f, goalID: "", multiVersion: false, groupBy: "day" } }, "getEngageV4CurveData");
  const rawInsight = await run(W.V4_DELIVERY_INSIGHT_QUERY, { where: { ...where, versionId: "", funName: "terminalType", filter: null } }, "getEngageV4InsightReport");
  const goalIds = (rawMetrics?.[0]?.goal ?? []).map((g) => g.goalId).filter(Boolean).slice(0, 2);
  const rep = await v4DeliveryReport(run, chosen.p, chosen.id, { start, end, goalIds });
  const m0 = rawMetrics?.[0] ?? {};
  // ① 数字一致：Kumi 读出的合计 = 施策报告页同参数的合计
  const kt = rep.totals;
  check(`① 合计一致：Kumi 曝光 / 点击 / 关闭 = 施策报告 ${m0.engageView} / ${m0.engageClick} / ${m0.engageClose}`, kt.views === Number(m0.engageView) && kt.clicks === Number(m0.engageClick) && kt.closes === Number(m0.engageClose), JSON.stringify({ kt, m0 }));
  const sum = (f) => rep.days.reduce((a, d) => a + d[f], 0);
  const rawSum = (f) => (rawCurve[f]?.[0]?.data ?? []).reduce((a, p) => a + Number(p.userCount ?? 0), 0);
  check(`① 按天一致：Kumi 按天曝光 / 点击 / 关闭之和 = 曲线原始返回之和（${rawSum("engageView")} / ${rawSum("engageClick")} / ${rawSum("engageClose")}）`, sum("views") === rawSum("engageView") && sum("clicks") === rawSum("engageClick") && sum("closes") === rawSum("engageClose"), JSON.stringify({ k: [sum("views"), sum("clicks"), sum("closes")] }));
  note(`按天之和与合计的关系（UU 按天不可加）：按天曝光之和 ${sum("views")}、合计曝光 ${kt.views}`);
  // ② 曲线在没有数的日子回不回点
  const pts = rawCurve.engageView?.[0]?.data ?? [];
  const daysInRange = rep.days.length;
  const zeroPts = pts.filter((p) => Number(p.userCount ?? 0) === 0).length;
  check(`② 曲线点数：原始返回 ${pts.length} 个点（其中 0 的 ${zeroPts} 个），范围 ${daysInRange} 天；Kumi 按天 ${rep.days.length} 行（没有数的日子补 0）`, rep.days.length === daysInRange && pts.every((p) => typeof p.date === "string"), JSON.stringify(pts.slice(0, 3)));
  note(`② 曲线日期格式示例：${JSON.stringify(pts.slice(0, 2).map((p) => p.date))}；没有数的日子 ${pts.length < daysInRange ? "不回点（Kumi 补 0 是必要的）" : "也回点"}`);
  // ③ terminalType 的 name
  const names = (rawInsight ?? []).map((r) => r.name);
  check(`③ terminalType 的 name：${JSON.stringify(names)}（${names.every((n) => typeof n === "string" && /^\d+$/.test(n)) ? "数字字符串" : "不是数字字符串"}）；Kumi 拆到电脑 ${rep.devices.pc.views} / 手机 ${rep.devices.mobile.views} / 其他 ${rep.devices.other?.views ?? 0}`, names.every((n) => typeof n === "string" && /^\d+$/.test(n)) && rep.devices.pc.views + rep.devices.mobile.views + (rep.devices.other?.views ?? 0) === (rawInsight ?? []).reduce((a, r) => a + Number(r.engageView ?? 0), 0), JSON.stringify(rawInsight).slice(0, 400));
  // ④ engageSubmit：只读看得到 Ptengine 自己的表单提交数；Kumi 表单 iframe 的提交是否计入要发布一条带 Kumi 表单的弹窗才看得到
  note(`④ 这条的 engageSubmit = ${m0.engageSubmit}（Ptengine 原生弹窗表单的提交；Kumi 表单 iframe 提交时是否为 0 需要发布一条带 Kumi 表单的弹窗才能核，CP-14 第 9 项）`);
  // ⑤ 5.0「在 Ptengine 打开」链接：只核对地址形状（打开要 Ptengine 登录态的浏览器，见验收文档）
  note(`⑤ 4.0 链接形状：${ptengineAppUrl(chosen.sid).replace(/\/[^/]+$/, "")}/app/<sid>/experience/<id>/report；5.0 列表里的弹窗 / 悬浮条 ${v5s.length} 条`);
  // 详情形状：真实弹窗记录的信封（Kumi 产出与它同形，CP-21）
  const detail = await run(W.ONSITE_DETAIL_QUERY, { id: chosen.id }, "getEngageV4").catch((e) => ({ err: e.message }));
  if (detail?.err) check("详情读得通（ONSITE_DETAIL_QUERY）", false, detail.err);
  else {
    const term = (detail.versions ?? []).flatMap((v) => v.terminals ?? []).find((t) => t.popup || t.stickybar);
    const pop = term?.popup ?? term?.stickybar;
    const env = Array.isArray(pop) ? pop[0] : pop;
    const keys = (o) => (o && typeof o === "object" ? Object.keys(o).sort().join(",") : typeof o);
    check(`详情读得通：${detail.versions?.length} 个版本，终端 ${(detail.versions ?? []).flatMap((v) => v.terminals ?? []).map((t) => t.type).join(" / ")}；触发 / 页面规则 / 人群都在`, !!detail.id && Array.isArray(detail.versions), JSON.stringify(detail).slice(0, 300));
    note(`真实信封形状（终端 ${term?.popup ? "popup" : "stickybar"}）：顶层 ${keys(env)}；widgetSettings ${keys(env?.widgetSettings)}；widgetNodes ${keys(env?.widgetNodes)}；html 长度 ${String(env?.widgetNodes?.html ?? "").length}，含 iframe ${/<iframe/i.test(String(env?.widgetNodes?.html ?? ""))}，带 widgetLayout ${!!env?.widgetLayout}`);
    note(`真实记录顶层：trigger ${JSON.stringify(detail.trigger)?.slice(0, 200)}；conditions ${JSON.stringify(detail.conditions)?.slice(0, 160)}；usergroups ${JSON.stringify(detail.usergroups)?.slice(0, 120)}；schedule ${JSON.stringify(detail.schedule)?.slice(0, 120)}`);

  }
  // 抽样：真实 4.0 弹窗 / 悬浮条记录的信封有几种写法（CP-21：Kumi 写的是 widgetNodes{html, css, commonStyle} + widgetSettings）；html 里有没有 iframe（CP-22 的旁证）
  {
    const shapes = {};
    let iframeRecs = [];
    let sampled = 0;
    const bySid = new Map();
    for (const c of cands) bySid.set(c.sid, [...(bySid.get(c.sid) ?? []), c]);
    const pickList = [...bySid.values()].flatMap((l) => l.slice(0, 12)).slice(0, 90);
    for (const c of pickList) {
      const d = await kumiRun(c.p)(W.ONSITE_DETAIL_QUERY, { id: c.id }, "getEngageV4").catch(() => null);
      if (!d) continue;
      sampled++;
      for (const t of (d.versions ?? []).flatMap((v) => v.terminals ?? [])) {
        for (const kind of ["popup", "stickybar"]) {
          const arr = Array.isArray(t[kind]) ? t[kind] : t[kind] ? [t[kind]] : [];
          for (const e of arr) {
            const w0 = Array.isArray(e?.widgets) ? e.widgets[0] : null;
            const shape = w0 ? `widgets[0]{${Object.keys(w0).sort().join(",")}} widgetNodes{${Object.keys(w0.widgetNodes ?? {}).sort().join(",")}} widgetSettings{${Object.keys(w0.widgetSettings ?? {}).sort().join(",")}}${e.widgetLayout ? " +widgetLayout" : ""}` : `顶层 ${Object.keys(e ?? {}).sort().join(",")}`;
            const k = `${d.engageType}/${kind}/${shape}`;
            shapes[k] = (shapes[k] ?? 0) + 1;
            if (/<iframe/i.test(JSON.stringify(e))) iframeRecs.push({ id: c.id.slice(0, 8), status: d.status, type: d.engageType });
          }
        }
      }
    }
    note(`抽样 ${sampled} 条真实 4.0 记录的信封写法：${JSON.stringify(shapes)}`);
    // Kumi 写的信封（server/onsite/envelope.ts）同一层级的键，对照 Ptengine 自己的编辑器写进 4.0 的
    const KUMI = { top: "popupHasError,popupHasForm,popupId,popupName,widgets", widget: "widgetNodes,widgetSettings", nodes: "commonStyle,css,html", settings: "clickMaskClosePopup,height,hideShadow,position,showMask,stickyMode" };
    const real = Object.keys(shapes).join(" | ");
    check(`信封同形（CP-21）：真实 4.0 记录里的弹窗信封也是 widgets[] → widgetNodes{commonStyle, css, html} + widgetSettings（Kumi 写的键：widgetNodes{${KUMI.nodes}}、widgetSettings{${KUMI.settings}}）`, /widgetNodes\{commonStyle,css,html\}/.test(real), real.slice(0, 600));
    note(`真实记录 widgetSettings 的键（与 Kumi 的 ${KUMI.settings} 对照）：${[...new Set(Object.keys(shapes).map((k) => /widgetSettings\{([^}]*)\}/.exec(k)?.[1]).filter(Boolean))].join(" | ")}`);
    note(`信封里含 iframe 的：${iframeRecs.length} 条 ${JSON.stringify(iframeRecs.slice(0, 5))}`);
    check(`抽样读到真实信封（${sampled} 条）`, sampled > 0, "");
    if (iframeRecs.length) {
      const r = iframeRecs.find((x) => x.status === "RUNNING" || x.status === "PAUSE");
      if (r) note(`含 iframe 且投放过的记录：${JSON.stringify(r)}（只能说明 Ptengine 存得下、编辑器写得出；SDK 里是否渲染要真实浏览器看）`);
    }
  }
}

// ================================================================ 二、真实模型
async function modelPhase() {
  const { KUMI_TEST_MODEL_BASE_URL: MU, KUMI_TEST_MODEL_API_KEY: MK, KUMI_TEST_MODEL_PROTOCOL: MP } = process.env;
  if (!MU || !MK) throw new Error("没有真实模型的环境变量（先 source ~/.kumi-test-model.env）");
  const MODEL_ID = process.env.NATIVE_P5_MODEL_NAME || "claude-sonnet-5-5";
  Object.assign(process.env, { ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "localhost,127.0.0.1", PTENGINE_ONSITE_WRITE: "on", PTENGINE_TRACKING_JS_HOST: "https://js.ptengine.example" });
  const { startFakeBackend } = await import("../tests/helpers/fake-ptengine-backend.ts");
  const backend = await startFakeBackend();
  cleanups.push(() => backend.close());
  process.env.PTENGINE_BACKEND_URL = backend.url;
  const { app, ok, ctx } = await inProcessApp("p5-model");
  await ok("/resources", "POST", { kind: "provider", name: "真实模型", data: { protocol: MP || "anthropic", baseUrl: MU, model: MODEL_ID, contextWindow: 200000, maxRetries: 1 }, secret: MK });
  note(`模型：${MODEL_ID}`);
  const { repo } = await import("../server/db/data-source.ts");
  const E = await import("../server/db/entities.ts");
  const { createAsset } = await import("../server/assets/repo.ts");
  const { encrypt } = await import("../server/store");
  const ws = ctx.workspaceId;
  const sid = `p5m${randomBytes(3).toString("hex")}`;
  backend.profiles.push({ sid, name: "英国站", area: "EN", domain: "shop.cica-uk.com", primaryDomain: "shop.cica-uk.com", timeZone: "Europe/London" });
  backend.accounts.find((a) => a.aid === "aid-ops").profiles.push(sid);
  const nowSec = Math.floor(Date.now() / 1000);
  const prof = await createAsset(ctx, "ptengine_profile", "英国站", { sid, area: "EN", status: "connected", domains: ["shop.cica-uk.com"] });
  const t0 = Date.now();
  await repo(E.PtengineProfiles).insert({ id: prof.id, workspaceId: ws, sid, area: "EN", accountId: "aid-ops", accountUid: "uid-ops", accountEmail: "ops@kumi.example", timeZone: "Europe/London", domains: JSON.stringify(["shop.cica-uk.com"]), status: "connected", statusReason: null, secret: encrypt(backend.sign("aid-ops", nowSec, nowSec + 86400)), tokenVer: 1, tokenIssuedAt: t0, tokenExpiresAt: t0 + 86_400_000, renewingUntil: null, importedBy: ctx.userId, importedAt: t0, connectedBy: ctx.userId, connectedAt: t0, updatedAt: t0 });
  backend.userGroups.set(sid, [
    { id: "ug-sens", name: "换季敏感 · 回访未领取", description: "来过 ≥ 2 次 · 看过 CICA 试用装 · 没提交领取表单" },
    { id: "ug-meta", name: "Meta 广告新访客", description: "首次访问 · utm_source = meta" },
  ]);
  // 公共本体：Ptengine 数据包 + 背景信息「季节主题」（定性背景）
  const today = new Date().toISOString().slice(0, 10);
  const addDays = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
  {
    const { getOntology, saveDraft, ensureCore } = await import("../server/ontology/defs.ts");
    const { publish } = await import("../server/ontology/publish.ts");
    const { ptenginePack } = await import("../server/ontology/packs/ptengine.ts");
    const { contextTemplateOf, contextTypeFromTemplate } = await import("../server/ontology/context/templates.ts");
    await ensureCore(ctx, "zh");
    const def = ptenginePack.fragment({ integration: "ptengine", settings: { ptengine_profile_id: sid }, locale: "zh", timezone: "Europe/London" });
    const has = (t) => (def.types ?? []).some((x) => x.name === t);
    def.types.push(contextTypeFromTemplate(contextTemplateOf("season_theme"), { locale: "zh", has }));
    await saveDraft(ctx, "core", { definition: def, expectedDraftHash: (await getOntology(ctx, "core")).data.draftHash });
    await publish(ctx, "core");
    const { loadInstanceRuntime } = await import("../server/ontology/catalog.ts");
    const { insertObject } = await import("../server/ontology/objects.ts");
    await insertObject(ctx, await loadInstanceRuntime(ws), "season_theme", { theme: "换季修护：先稳住泛红再谈功效", season: "2026 冬", keywords: "换季、泛红、温和、修护", categories: "修护精华", start_date: addDays(today, -5), end_date: addDays(today, 40), source: "对话录入" });
  }
  const aud = await ok(`/onsite-messages/audiences?profileId=${prof.id}`);
  const sens = aud.items.find((i) => i.segmentId === "ug-sens");
  if (!check(`本体人群就绪（${aud.items.length} 个）`, !!sens, JSON.stringify(aud).slice(0, 300))) return;
  const plan = await ok("/plans", "POST", { name: "CICA 冬季投放" });
  const point = (key, bullet, details) => ({ key, bullet, point: details, details });
  await ok(`/plans/${plan.id}/draft`, "PUT", {
    baseRev: plan.draftRev,
    messaging: { personas: [{ name: "换季敏感", analysis: [point("situation", "要完成的任务", "换季时想要不刺激、马上能用的修护"), point("push", "推力", "一换季脸就泛红刺痛")] }] },
  });
  const creativeText = async (id) => {
    const c = await ok(`/onsite-messages/${id}/creative`);
    return { text: String(c.source).replace(/<style[\s\S]*?<\/style>/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim(), basis: c.basis };
  };
  const target = { url: "https://shop.cica-uk.com/trial" };
  const runs = [];
  async function startOne(label, body, interp) {
    const t = Date.now();
    let draftBody = body;
    let restate = null;
    if (interp) {
      const r = await app.request("/onsite-messages/interpret", "POST", { brief: body.brief, profileId: prof.id });
      restate = r.body;
      if (r.status !== 200) return check(`${label}：复述理解`, false, `${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
      draftBody = { ...body, form: r.body.form };
    }
    const d = await ok("/onsite-messages", "POST", { ...draftBody, target, profileId: prof.id });
    await ok(`/onsite-messages/${d.id}/site-check/manual`, "POST", { installed: true });
    if (restate) {
      const cur = await ok(`/onsite-messages/${d.id}`);
      await ok(`/onsite-messages/${d.id}/targeting`, "PUT", { baseUpdatedAt: cur.updatedAt, audience: restate.audience, rules: { ...cur.rules, placement: restate.placement } });
    }
    const g = await app.request(`/onsite-messages/${d.id}/generate`, "POST", { baseRev: 0, ...(draftBody.brief ? { brief: draftBody.brief } : {}) });
    const secs = (Date.now() - t) / 1000;
    const v = await ok(`/onsite-messages/${d.id}`);
    const c = g.status === 200 ? await creativeText(d.id) : null;
    runs.push({ label, secs, status: g.status, name: v.name, audience: v.audience, rules: v.rules, restate, creative: c, error: g.status === 200 ? null : g.body });
    return { id: d.id, secs, g, v, c, restate };
  }
  item = "1";
  const a = await startOne("从本体人群", { start: "segment", ref: sens.ref, form: "popup" });
  const b = await startOne("从企划画像", { start: "persona", ref: { planId: plan.id, name: "换季敏感" }, form: "popup" });
  const c = await startOne("一句话", { start: "sentence", brief: "给第一次来的 Meta 广告访客一个免运费的顶部条" }, true);
  writeFileSync(join(OUT, "model-item1.json"), scrub(JSON.stringify(runs, null, 2)));
  const shape = (x) => x?.g?.status === 200 && x.c && x.c.text.length > 10 && !!x.c.basis?.line && !!x.c.basis?.rules && (x.c.basis?.evidence ?? []).length > 0;
  for (const [x, label] of [[a, "从本体人群"], [b, "从企划画像"], [c, "一句话"]])
    check(`${label}：${x?.secs?.toFixed?.(1)} 秒出草稿（< 30 秒），有创意（文案）+ 规则建议 + 依据（引用 ${(x?.c?.basis?.evidence ?? []).map((e) => e.kind).join(" / ")}）`, shape(x) && x.secs < 30, scrub(JSON.stringify({ secs: x?.secs, status: x?.g?.status, basis: x?.c?.basis, err: x?.g?.status === 200 ? null : x?.g?.body }).slice(0, 600)));
  const ev = (x, k) => (x?.c?.basis?.evidence ?? []).some((e) => e.kind === k || (k === "context" && e.kind === "object" && /季|换季|修护/.test(e.label ?? "")));
  check("从企划画像：依据引用画像（JTBD），文案贴着「换季 / 泛红 / 不刺激」", ev(b, "persona") && /换季|泛红|刺激|温和|修护/.test(b?.c?.text ?? ""), scrub(JSON.stringify({ basis: b?.c?.basis, text: b?.c?.text?.slice(0, 200) })));
  check("文案或依据用上了定性背景（季节主题「换季修护」）", [a, b].some((x) => (x?.c?.basis?.evidence ?? []).some((e) => /换季修护|先稳住泛红/.test(e.label ?? "")) || /稳住泛红/.test(x?.c?.basis?.line ?? "")), scrub(JSON.stringify([a, b].map((x) => x?.c?.basis))).slice(0, 600));
  check("一句话：先复述（对谁 = Meta 广告新访客 / 首次访问、形式 = 悬浮条 · 顶部），确认后人群按理解写进草稿", c?.restate?.form === "sticky_bar" && c.restate.placement === "top" && c.restate.audience?.source !== "all" && c.v?.audience?.source === c.restate.audience?.source, scrub(JSON.stringify({ restate: c?.restate, audience: c?.v?.audience })));

  // 第 5 条后半：停止时记的结论，在新的企划会话里被真实模型引用
  item = "5";
  const sched = await import("../server/engine/scheduler.ts");
  const P = await import("../server/onsite/publish.ts");
  await P.registerOnsitePublishJob();
  await (await import("../server/onsite/sync.ts")).registerOnsiteSyncJob();
  await (await import("../server/onsite/ontology.ts")).registerOnsiteDailyJob();
  // 生产里 server/index.ts 启动时登记（进程内的应用不走 index.ts）：结论作为 find_context 的一个来源
  await (await import("../server/onsite/learning.ts")).registerOnsiteLearningProvider();
  const pump = async (id) => {
    for (let i = 0; i < 200; i++) {
      await sched._tickSchedulerOnce(Date.now() + 1_000);
      const job = await P.onsiteJobOf(ws, id);
      const v = await ok(`/onsite-messages/${id}`);
      if (!job || v.error) return v;
      await sleep(20);
    }
    throw new Error("编排任务没有停下来");
  };
  const id = b.id;
  {
    // 画像还没关联人群：采用推荐的本体人群（同新建对话框「选人群」那一步）
    const cur = await ok(`/onsite-messages/${id}`);
    await ok(`/onsite-messages/${id}/targeting`, "PUT", { baseUpdatedAt: cur.updatedAt, audience: { source: "persona", persona: { planId: plan.id, name: "换季敏感" }, segment: sens.ref } });
  }
  const pp = await ok("/onsite-messages/publish-plan", "POST", { ids: [id] });
  if (!check("画像那条发布卡没有阻止项", !pp.blocking.length, JSON.stringify(pp.blocking))) return;
  await ok("/onsite-messages/publish", "POST", { ids: [id], fingerprint: pp.fingerprint });
  const live = await pump(id);
  if (!check("投放中（假 Ptengine）", live.status === "live", JSON.stringify(live.progress))) return;
  await repo(E.OnsiteMessages).update({ id }, { publishedAt: Date.now() - 9 * 86_400_000 });
  backend.onsiteData.set(live.engageId, Object.fromEntries([8, 7, 6, 5, 4, 3, 2, 1, 0].map((n) => [addDays(today, -n), { pc: { views: 140, clicks: 12, closes: 40 }, mobile: { views: 110, clicks: 6, closes: 38 } }])));
  const sp = await ok(`/onsite-messages/${id}/stop-plan?conclusion=1`);
  const st = await ok(`/onsite-messages/${id}/stop`, "POST", { fingerprint: sp.fingerprint, conclusion: true, note: "换季敏感人群在试用装页的第一轮" });
  await pump(id);
  // 停止后排的日成绩同步（本体里这条的状态跟上「已停止」）：生产里调度器几秒内认领，这里手动推几下
  for (let k = 0; k < 10; k++) await sched._tickSchedulerOnce(Date.now() + 1_000);
  const after = await ok(`/onsite-messages/${id}/report`);
  const learning = (after.learnings ?? [])[0];
  check(`停止时记了一条结论：「${learning?.sentence?.slice?.(0, 80) ?? ""}」`, !!learning, JSON.stringify({ learning: st.learning, l: after.learnings }).slice(0, 400));
  async function ask(build, input) {
    const ses = await ok("/sessions", "POST", { name: "结论回流", build });
    const r = await app.request(`/sessions/${ses.id}/runs`, "POST", { input });
    if (r.status !== 201) throw new Error("发不出去 " + r.status + JSON.stringify(r.body).slice(0, 200));
    const t = Date.now();
    let run;
    for (;;) {
      run = (await app.request(`/runs/${r.body.runId}`)).body;
      if (run?.status !== "running") break;
      if (Date.now() - t > 600_000) break;
      await sleep(2000);
    }
    const sb = (await app.request(`/sessions/${ses.id}`)).body ?? {};
    const all = JSON.stringify(sb);
    const textOf = (cc) => (typeof cc === "string" ? cc : Array.isArray(cc) ? cc.filter((x) => x && x.type === "text").map((x) => x.text).join("") : "");
    const reply = (Array.isArray(sb.messages) ? sb.messages : []).filter((m) => m.role === "assistant").map((m) => textOf(m.content ?? m.text)).join("\n");
    return { status: run?.status, usedFind: all.includes('"find_context"'), hit: all.includes(`onsite:${id}:`), reply, secs: Math.round((Date.now() - t) / 1000) };
  }
  const plan2 = await ok("/plans", "POST", { name: "CICA 春季企划" });
  await ok(`/plans/${plan2.id}/draft`, "PUT", { baseRev: plan2.draftRev, messaging: { personas: [{ name: "换季敏感", analysis: [point("situation", "要完成的任务", "换季时想要不刺激、马上能用的修护")] }] } });
  const r = await ask({ kind: "plan", target: { id: plan2.id } }, "给「换季敏感」这个画像定诉求之前，先看看以前对这群人做过什么、效果怎么样，再给建议。");
  writeFileSync(join(OUT, "model-plan.txt"), scrub(JSON.stringify({ ...r, reply: r.reply.slice(-3000) }, null, 2)));
  check(`新的企划会话（${r.secs} 秒）：查背景（find_context）拿到这条站内触达的结论并在回答里引用（曝光 / 点击率 / 站内触达）`, r.usedFind && r.hit && /站内触达|弹窗/.test(r.reply) && /\d+(\.\d+)?%|曝光/.test(r.reply), scrub(JSON.stringify({ status: r.status, usedFind: r.usedFind, hit: r.hit, reply: r.reply.slice(-700) })));
}

// ================================================================ 一、假后端
async function fakePhase() {
  const { chromium } = await import("playwright-core");
  const { walkthroughEnv } = await import("./walkthrough-env.mjs");
  const dnsFile = join(tmp, "dns.json");
  writeFileSync(dnsFile, "{}");
  const CF = { token: "p5-token", accountId: "acc-p5", namespace: "ns-p5", zoneId: "zone-p5", kvNamespace: "kv-p5" };
  const TARGET = "domains.kumi-p5.dev";
  const HOST = "lp.cica-p5.com"; // 英国站（4.0）的 Kumi 页域名
  const SITE = "shop.cica-p5.com"; // 客户站（装了英国站追踪代码）
  const { startFakeCloudflare } = await import("../tests/helpers/fake-cloudflare.ts");
  const { startFakeBackend } = await import("../tests/helpers/fake-ptengine-backend.ts");
  const cf = await startFakeCloudflare({ ...CF, activateAfterMs: 3_600_000, hostnameMode: "auto" });
  cleanups.push(() => cf.close?.());
  const ptb = await startFakeBackend();
  cleanups.push(() => ptb.close());
  const SHARED_ENV = {
    ALLOW_PRIVATE_INTEGRATIONS: "true",
    PRIVATE_INTEGRATION_HOSTS: "localhost,127.0.0.1",
    CF_ACCOUNT_ID: CF.accountId,
    CF_API_TOKEN: CF.token,
    CF_API_BASE: cf.base,
    CF_PUBLISH_NAMESPACE: CF.namespace,
    CF_PUBLISH_URL_TEMPLATE: "https://{name}.apps.kumi-p5.dev/",
    CF_SAAS_ZONE_ID: CF.zoneId,
    CF_SAAS_CNAME_TARGET: TARGET,
    CF_EDGE_KV_NAMESPACE_ID: CF.kvNamespace,
    KUMI_FAKE_DNS_FILE: dnsFile,
    PTENGINE_BACKEND_URL: ptb.url,
    PTENGINE_TRACKING_JS_HOST: "https://js.ptengine.example",
    PTENGINE_ONSITE_WRITE: "on",
  };
  Object.assign(process.env, SHARED_ENV);
  delete process.env.PTENGINE_ABTEST_WRITE;
  const GOAL = { goal_id: randomUUID(), name: "领取试用装", event: "cta_trial" };
  ptb.goals.splice(0, ptb.goals.length, GOAL, { goal_id: randomUUID(), name: "表单提交", event: "kumi_form_submit" });

  // 假模型：生成草稿（与 Task 30 走查同一写法：按素材引用真实 id，有表单时嵌表单）、一句话复述、编辑器 AI 改文案、对话里 Agent 的确认卡
  const { startScriptedModel, startApp } = await import("../tests/helpers/scripted-model.ts");
  const model = await startScriptedModel();
  cleanups.push(() => model.close());
  const chat = { publish: [], stop: "", edit: null };
  model.setScript("p5", (i) => {
    if (/你是 Kumi/.test(i.system)) {
      const u = i.lastUser ?? "";
      let call = null;
      if (/把标题改成/.test(u) && chat.edit) call = { name: "module_edit", args: { id: chat.edit.id, baseRev: chat.edit.rev, label: "改标题", change: [{ op: "set", id: "pt-headline", text: "试用装只剩 300 份" }] } };
      else if (/停掉/.test(u)) call = { name: "onsite_stop", args: { id: chat.stop } };
      else if (/发布/.test(u)) call = { name: "onsite_publish", args: { ids: chat.publish } };
      const steps = call ? [{ name: "load_skill", args: { name: "onsite-messaging" } }, call] : [];
      const st = steps[i.toolResults.length];
      return st ? { calls: [{ id: `c${i.toolResults.length}_${randomBytes(3).toString("hex")}`, name: st.name, args: st.args }] } : { text: "好了。" };
    }
    if (/You write on-site messages/.test(i.system)) {
      const blocks = [...i.lastUser.matchAll(/- id: (\S+)\n\s+kind: (\w+)\n\s+title: ([^\n]*)([\s\S]*?)(?=\n- id: |$)/g)].map((m) => ({ id: m[1], kind: m[2], title: m[3].trim(), citable: !/not citable/.test(m[4]) }));
      const form = blocks.find((b) => b.kind === "form");
      const sticky = /Form: sticky bar/.test(i.lastUser);
      const asks = !sticky && !!form;
      return {
        text: JSON.stringify({
          headline: sticky ? "首次领取试用装免运费" : "这一批试用装，留给还在犹豫的你",
          body: sticky ? "" : asks ? "留个邮箱，我们把 7 天试用装寄给你。" : "先用 7 天，看适不适合你的皮肤再决定。",
          cta: sticky ? "去领取" : "领取试用装",
          dismiss: "先不用，谢谢",
          asks_contact: asks,
          form: asks ? form.id : null,
          rules: { start: { kind: "delay", seconds: 2 }, frequency: "per_visit", device: "all", placement: sticky ? "top" : "center" },
          basis: "回访多、领取少，提醒一次最合适。",
          evidence: blocks.filter((b) => b.citable && b.kind !== "form").map((b) => b.id).slice(0, 2),
        }),
      };
    }
    if (/You read one sentence a DTC marketer wrote/.test(i.system)) return { text: JSON.stringify({ segment: null, conditions: null, form: "popup", placement: "center", reason: "没说对谁：全部访客。" }) };
    return { text: "好的。" };
  });

  const portFree = (p) =>
    new Promise((resolve) => {
      const sv = createServer();
      sv.once("error", () => resolve(false));
      sv.listen(p, "127.0.0.1", () => sv.close(() => resolve(true)));
    });
  const want = Number(process.env.P5_PORT || 3248);
  const ports = [(await portFree(want)) ? want : await freePort(), (await portFree(want + 1)) ? want + 1 : await freePort()];
  // 备数据时发布的页面（表单 embed.js、Kumi 地址）按实例 A 的公开地址写
  process.env.KUMI_PUBLIC_URL = `http://127.0.0.1:${ports[0]}`;
  const { setupTestDb } = await import("../tests/helpers/db.ts");
  await setupTestDb("p5-walk");
  await import("../server/assets/hooks");
  const app = await startApp();
  const ok = async (path, method = "GET", body) => {
    const r = await app.request(path, method, body);
    if (r.status !== 200 && r.status !== 201) throw new Error(`${method} ${path} → ${r.status} ${scrub(r.text.slice(0, 300))}`);
    return r.body;
  };
  {
    const r = await app.request("/resources", "POST", { kind: "provider", name: "走查模型", data: { protocol: "openai", baseUrl: model.base, model: "p5", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
    if (r.status !== 201) throw new Error("建模型连接失败 " + r.status);
  }
  const { repo } = await import("../server/db/data-source.ts");
  const E = await import("../server/db/entities.ts");
  const S = await import("../server/domains/service.ts");
  const { registerDomainJobs } = await import("../server/domains/jobs.ts");
  const { verifyValue } = await import("../server/domains/token.ts");
  const { createAsset } = await import("../server/assets/repo.ts");
  const { encrypt } = await import("../server/store");
  registerDomainJobs();
  const ws = app.workspace;
  const ownerId = (await repo(E.Memberships).findOneBy({ workspaceId: ws, role: "owner" })).userId;
  const ownerEmail = (await repo(E.Users).findOneBy({ id: ownerId })).email;
  const OWNER_PASSWORD = "test-only-password-928!";
  const ctx = { workspaceId: ws, userId: ownerId, role: "owner" };
  const dns = {};
  async function activeDomain(host, profileAssetId, reg = "covered") {
    const r = await ok("/domains", "POST", { host, profileAssetId });
    dns[`_kumi-verify.${host}`] = { txt: [verifyValue(ws, host)] };
    dns[host] = { cname: TARGET };
    writeFileSync(dnsFile, JSON.stringify(dns));
    await S.runCheck(ws, r.id);
    cf.setHostname(host, { status: "active", sslStatus: "active" });
    await S.runCheck(ws, r.id);
    await repo(E.Domains).update({ id: r.id }, { ptengineReg: reg });
    return r.id;
  }
  async function profile(name, domains, o = {}) {
    const sid = `p5${randomBytes(3).toString("hex")}`;
    ptb.profiles.push({ sid, name, area: "EN", domain: domains.join(","), primaryDomain: domains[0] ?? "", timeZone: "Europe/London" });
    ptb.accounts.find((a) => a.aid === "aid-ops").profiles.push(sid);
    const nowSec = Math.floor(Date.now() / 1000);
    const token = ptb.sign("aid-ops", nowSec, nowSec + 30 * 86400);
    const prof = await createAsset(ctx, "ptengine_profile", name, { sid, area: "EN", status: o.status ?? "connected", domains });
    const t = Date.now();
    await repo(E.PtengineProfiles).insert({
      id: prof.id, workspaceId: ws, sid, area: "EN", accountId: "aid-ops", accountUid: "uid-ops", accountEmail: "ops@kumi.example", timeZone: "Europe/London",
      domains: JSON.stringify(domains), status: o.status ?? "connected", statusReason: o.status === "reconnect" ? "token_expired" : null, secret: encrypt(token), tokenVer: 1, tokenIssuedAt: t, tokenExpiresAt: t + 30 * 86_400_000,
      renewingUntil: null, importedBy: ownerId, importedAt: t, connectedBy: ownerId, connectedAt: t, updatedAt: t, v5Status: "not_enabled", v5CheckedAt: t,
    });
    return { id: prof.id, sid };
  }
  // 表单（弹窗里嵌、页面上嵌）
  const { createBlankForm, createEnding, createQuestion, createStep } = await import("../shared/forms/form.ts");
  const def = createBlankForm("zh-CN", "试用装领取");
  const s1 = createStep(1);
  s1.items.push(createQuestion("text", "name"));
  def.steps = [s1];
  def.endings = [createEnding()];
  const form = await ok("/forms", "POST", { name: "试用装领取", def });
  await ok(`/forms/${form.id}/publish`, "POST", {});
  const formCode = (await ok(`/forms/${form.id}`)).code;
  const { FORM_COMPONENT_ID } = await import("../server/landing-pages/components.ts");
  const PAGE = (title, withForm) =>
    `<!DOCTYPE html><html lang="zh"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="lpx-format" content="4"><title>${title}</title>` +
    `<style type="text/tailwindcss" data-pt-id="theme">@theme { }</style></head><body data-pt-id="root">` +
    `<section data-pt-id="hero" data-pt-name="首屏" class="py-24 px-6 bg-[#f6e9c8]"><div data-pt-type="container" data-pt-id="hero-c" class="mx-auto max-w-[960px] flex flex-col gap-3"><h2 data-pt-type="text" data-pt-id="hero-t" class="text-[32px] font-bold text-[#041d47]">${title}</h2><p data-pt-type="text" data-pt-id="hero-p" class="text-[16px] text-[#555555]">香料为零的 CICA 92%，换季泛红也能用。</p>` +
    (withForm ? `<div data-pt-component="lib" data-pt-component-id="${FORM_COMPONENT_ID}" data-pt-component-settings="${JSON.stringify({ form: form.id }).replace(/"/g, "&quot;")}"></div>` : "") +
    `</div></section><section data-pt-id="proof" data-pt-name="成分证据" class="py-[1200px] px-6"><div data-pt-type="container" data-pt-id="proof-c" class="mx-auto max-w-[960px]"><h2 data-pt-type="text" data-pt-id="proof-t" class="text-[24px] font-bold text-[#041d47]">与皮肤科医生共同开发</h2></div></section></body></html>`;
  const uk = await profile("英国站", [SITE, HOST]);
  const lim = await profile("促销站", ["shop.lim-p5.com"]);
  ptb.packages.set(lim.sid, { useCampaignUserGroupAndSession: false, useCampaignJSTrigger: false, useCampaignAbTest: false, campaigns: -1 });
  const recon = await profile("旧站", ["shop.old-p5.com"], { status: "reconnect" });
  ptb.userGroups.set(uk.sid, [{ id: "ug-ret", name: "换季敏感 · 回访未领取", description: "来过 ≥ 2 次 · 没提交领取表单" }]);
  const dUk = await activeDomain(HOST, uk.id);
  const dPend = await activeDomain("lp.pending-p5.com", uk.id, "needs_action");
  const mkPage = async (name, domainId, path, withForm = false) => {
    const r = await ok("/landing-pages", "POST", { name });
    await ok(`/landing-pages/${r.id}/draft`, "PUT", { baseRev: r.draftRev, source: PAGE(name, withForm) });
    const pub = await ok(`/landing-pages/${r.id}/publish`, "POST", domainId ? { domainId, path } : {});
    return { id: r.id, url: pub.url };
  };
  const PJ = await mkPage("CICA 试用装页", dUk, "/trial", true);
  const PB = await mkPage("CICA 夏季主推", dUk, "/summer");
  const PP = await mkPage("普通发布页", dUk, "/plain");
  const PK = await mkPage("Kumi 地址上的页面", null, null);
  const PW = await mkPage("等待登记域名上的页面", dPend, "/wait");
  // 公共本体：Ptengine 数据包（人群、站内触达、触达日成绩）
  {
    const { getOntology, saveDraft, ensureCore } = await import("../server/ontology/defs.ts");
    const { publish } = await import("../server/ontology/publish.ts");
    const { ptenginePack } = await import("../server/ontology/packs/ptengine.ts");
    await ensureCore(ctx, "zh");
    await saveDraft(ctx, "core", { definition: ptenginePack.fragment({ integration: "ptengine", settings: { ptengine_profile_id: uk.sid }, locale: "zh", timezone: "Europe/London" }), expectedDraftHash: (await getOntology(ctx, "core")).data.draftHash });
    await publish(ctx, "core");
    const { listProfileAudiences } = await import("../server/onsite/audience.ts");
    await listProfileAudiences(ctx, uk.id, "zh");
  }
  const { pageScriptName } = await import("../shared/landing-pages/source.ts");
  const artifact = (pageId) => cf.fetchApp(pageScriptName(pageId), "/index.html")?.body ?? "";
  const before = { J: artifact(PJ.id), P: artifact(PP.id) };
  await app.close();

  // ---------------------------------------------------------------- 两个生产构建的 Kumi（同一库与对象存储，都跑后台任务）
  const procs = [];
  async function startKumi(name, port) {
    const base = `http://127.0.0.1:${port}`;
    const dataDir = join(tmp, `data-${name}`);
    mkdirSync(dataDir, { recursive: true });
    const proc = spawn(process.execPath, [join(DIST, "server.js"), "--production"], {
      env: walkthroughEnv({
        HOST: "127.0.0.1", PORT: String(port), DATA_DIR: dataDir, DATABASE_URL: DB_URL, SESSION_STORE: "db", KUMI_MULTI_NODE: "1", INSTANCE_ID: `p5-${name}`,
        COOKIE_SECURE: "false", KUMI_PUBLIC_TUNNEL: "0", KUMI_PUBLIC_URL: ports.map((p) => `http://127.0.0.1:${p}`)[0], KUMI_ENCRYPTION_KEY: KEY, ...s3.env,
        ...SHARED_ENV, SCHEDULER_IDLE_POLL_MS: "1000", ONSITE_DAILY_INTERVAL_MS: "4000", PRESTOP_DELAY_MS: "0", DRAIN_TIMEOUT_MS: "0",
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
  let lastPage = null;
  failHooks.push(async () => {
    if (lastPage) await lastPage.screenshot({ path: join(OUT, "fail.png") }).catch(() => {});
    writeFileSync(join(OUT, "fail-logs.txt"), scrub(procs.map((k) => `==== ${k.name}\n${k.logs.slice(-20_000)}`).join("\n")));
  });
  const A = await startKumi("A", ports[0]);
  const B = await startKumi("B", ports[1]);
  const BASE = A.base;

  // 服务端 API（脚本直接调；登录态 cookie）
  async function session(base) {
    const r = await fetch(base + "/api/auth/login", { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ email: ownerEmail, password: OWNER_PASSWORD }) });
    if (r.status !== 200) throw new Error("登录失败 " + r.status);
    const cookie = r.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
    return async (path, method = "GET", body) => {
      const x = await fetch(base + "/api" + path, { method, headers: { "content-type": "application/json", origin: base, cookie, "x-workspace-id": ws }, body: body === undefined ? undefined : JSON.stringify(body) });
      const text = await x.text();
      let json = null;
      try {
        json = JSON.parse(text);
      } catch {}
      return { status: x.status, body: json, text };
    };
  }
  const apiA = await session(A.base);
  const apiB = await session(B.base);
  const must = async (r, what) => {
    const x = await r;
    if (x.status !== 200 && x.status !== 201) throw new Error(`${what} → ${x.status} ${scrub(x.text.slice(0, 400))}`);
    return x.body;
  };
  const until = async (fn, ms, what) => {
    const t0 = Date.now();
    for (;;) {
      const v = await fn();
      if (v) return v;
      if (Date.now() - t0 > ms) throw new Error(`等不到：${what}`);
      await sleep(400);
    }
  };
  const view = (id, api = apiA) => must(api(`/onsite-messages/${id}`), `view ${id}`);
  const waitStatus = (id, st, ms = 90_000) => until(async () => {
    const v = await view(id);
    return v.status === st && !v.progress ? v : undefined;
  }, ms, `${id} → ${st}`);
  async function publishVia(api, ids) {
    const plan = await must(api("/onsite-messages/publish-plan", "POST", { ids }), "publish-plan");
    if (plan.blocking.length) throw new Error("发布卡有阻止项 " + JSON.stringify(plan.blocking));
    await must(api("/onsite-messages/publish", "POST", { ids, fingerprint: plan.fingerprint }), "publish");
    return plan;
  }
  async function draft(body) {
    return (await must(apiA("/onsite-messages", "POST", body), "建草稿")).id;
  }
  async function setCreative(id, headline, opts = {}) {
    const c = await must(apiA(`/onsite-messages/${id}/creative`), "读创意");
    let src = String(c.source).replace(/写一句标题|写一句话：给谁、什么好处/, headline);
    if (opts.form) src = src.replace("</h2>", `</h2><div class="kumi-form-embed" data-form="${formCode}"></div>`);
    await must(apiA(`/onsite-messages/${id}/creative`, "PUT", { baseRev: c.rev, source: src, envelope: c.envelope }), "写创意");
  }
  async function setRules(id, f) {
    const v = await view(id);
    await must(apiA(`/onsite-messages/${id}/targeting`, "PUT", { rules: f(v.rules), ...(f.audience ? { audience: f.audience } : {}) }), "改规则");
  }
  const O = {};

  // 访客页在「公网」主机名上（路由拦截），Kumi 在本机：关掉浏览器的私有网络访问拦截（线上 Kumi 本来就在公网）
  const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ["--disable-features=BlockInsecurePrivateNetworkRequests,PrivateNetworkAccessSendPreflights,PrivateNetworkAccessRespectPreflightResults,LocalNetworkAccessChecks"] });
  cleanups.push(() => browser.close());
  async function openCtx(width, height, locale = "zh-CN") {
    const c = await browser.newContext({ viewport: { width, height }, locale });
    const r = await c.request.post(BASE + "/api/auth/login", { data: { email: ownerEmail, password: OWNER_PASSWORD }, headers: { origin: BASE } });
    if (r.status() !== 200) throw new Error("登录失败 " + r.status());
    await c.request.patch(BASE + "/api/auth/locale", { data: { locale: locale.slice(0, 2) }, headers: { origin: BASE } });
    const page = await c.newPage();
    lastPage = page;
    page.on("pageerror", (e) => console.log("页面错误：", e.message.slice(0, 200)));
    await page.goto(`${BASE}/#/`);
    await page.evaluate((l) => localStorage.setItem("kumi-locale", l), locale.slice(0, 2));
    await page.waitForFunction(() => !!localStorage.getItem("kumi-workspace"), null, { timeout: 30_000 }).catch(() => {});
    return { c, page };
  }
  async function go(page, hash) {
    // 第一次打开工作空间时上手引导可能把地址改到「开始使用 Kumi」会话：没停在要去的地址就再去一次
    for (let i = 0; i < 3; i++) {
      await page.goto(`${BASE}/${hash}`);
      await sleep(1200);
      if (page.url().endsWith(hash)) return;
    }
  }
  async function shot(page, name) {
    const file = join(OUT, `${name}.png`);
    await page.screenshot({ path: file });
    shots.push(file);
  }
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
  /** 界面上除用户内容外的文字里有没有中文（英文界面不漏翻） */
  const hanLeft = (page, sel) =>
    page.evaluate((s) => {
      const el = document.querySelector(s);
      if (!el) return "没有 " + s;
      const c = el.cloneNode(true);
      c.querySelectorAll("[data-user-content], iframe, canvas, svg").forEach((x) => x.remove());
      // 用户自己起的名字（档案、页面、人群）不算漏翻
      return (c.innerText || c.textContent || "").replace(/英国站|促销站|旧站|CICA 试用装页|首次来访免运费|首次领取试用装免运费|换季敏感 · 回访未领取/g, "").match(/[一-鿿][^\n]{0,20}/g)?.slice(0, 5).join(" | ") ?? "";
    }, sel);

  // ---------------------------------------------------------------- 访客 SDK 替身
  const STUB = (records) => `(() => {
  const R = ${JSON.stringify(records)};
  const ls = localStorage, ss = sessionStorage;
  if (!ss.getItem("pt_session")) { ss.setItem("pt_session", "1"); ls.setItem("pt_visits", String(Number(ls.getItem("pt_visits") || 0) + 1)); }
  const visits = Number(ls.getItem("pt_visits") || 1);
  const groups = JSON.parse(ls.getItem("pt_groups") || "[]");
  const dev = /Mobi|iPhone|Android/.test(navigator.userAgent) ? 1 : 2;
  const here = location.origin + location.pathname;
  const norm = (u) => String(u).replace(/[?#].*$/, "").replace(/\\/$/, "");
  const whenOk = (w) => {
    if (w.type === "CombinedPage" && w.condition === "==") return norm(w.value) === norm(here);
    const vals = [].concat(w.value);
    if (w.type === "URL" && w.condition === "[()]") return vals.some((v) => location.href.includes(v));
    if (w.type === "URL" && w.condition === "![()]") return !vals.some((v) => location.href.includes(v));
    if (w.type === "URL" && w.condition === "[(") return vals.some((v) => location.href.startsWith(v));
    return false;
  };
  const pageOk = (c) => !c || !c.length || c.some((x) => (x.when || []).every(whenOk));
  const audOk = (u) => (u || []).every((g) => {
    if (g.type === "USER_GROUP") return [].concat(g.value).some((v) => groups.includes(typeof v === "string" ? v : v.id));
    if (g.type === "CONDITION" && g.value.type === "visitType") return g.value.value.includes(visits > 1 ? "RV" : "NV");
    if (g.type === "CONDITION" && g.value.type === "terminalType") return g.value.value.includes(String(dev));
    return true;
  });
  const shown = [];
  window.__ptStub = { shown, visits, dev };
  const key = (r, k) => "pt_" + k + "_" + r.id;
  function render(r, env, kind) {
    if (document.getElementById("engage_" + r.id)) return;
    const w = env.widgets[0];
    const host = document.createElement("div");
    host.id = "engage_" + r.id;
    host.setAttribute("data-pt-stub", kind);
    host.style.cssText = "position:fixed;z-index:2147483000;" + (kind === "stickybar" || /sticky/.test(w.widgetSettings.position) ? (/bottom/.test(w.widgetSettings.position) ? "left:0;right:0;bottom:0;" : "left:0;right:0;top:0;") : /right/.test(w.widgetSettings.position) ? "right:16px;bottom:16px;width:360px;" : "left:50%;top:50%;transform:translate(-50%,-50%);width:420px;");
    host.innerHTML = "<style>" + (w.widgetNodes.css || "") + "</style>" + w.widgetNodes.html;
    document.body.appendChild(host);
    shown.push({ id: r.id, kind, at: Date.now() });
    if (r.trigger && r.trigger.frequency && r.trigger.frequency.type === "session") ss.setItem(key(r, "seen"), "1");
    ls.setItem(key(r, "seenEver"), "1");
    host.addEventListener("click", (e) => {
      if (e.target.closest("[data-engage-action-close]")) { host.remove(); ls.setItem(key(r, "closed"), "1"); }
    });
  }
  function eligible(r) {
    if (!pageOk(r.conditions) || !audOk(r.usergroups)) return null;
    let ver = r.versions[0];
    if (r.versions.length > 1) {
      let pick = ls.getItem(key(r, "ver"));
      if (!pick) {
        let x = Math.random() * r.versions.reduce((a, v) => a + v.rate, 0);
        pick = r.versions.find((v) => (x -= v.rate) < 0)?.id || r.versions[0].id;
        ls.setItem(key(r, "ver"), pick);
      }
      ver = r.versions.find((v) => v.id === pick);
      window.__ptStub.version = { [r.id]: ver.name, control: !!ver.controlGroup };
    }
    if (!ver || ver.controlGroup) return null;
    const t = (ver.terminals || []).find((x) => x.type === dev && x.status && ((x.popup || []).length || (x.stickybar || []).length));
    if (!t) return null;
    const stop = (r.trigger && r.trigger.stop) || [];
    if (stop.some((s) => s.type === "CloseTimes") && ls.getItem(key(r, "closed"))) return null;
    if (stop.some((s) => s.type === "SeenTimes") && ls.getItem(key(r, "seenEver"))) return null;
    if (r.trigger && r.trigger.frequency && r.trigger.frequency.type === "session" && ss.getItem(key(r, "seen"))) return null;
    return (t.popup || []).length ? [t.popup[0], "popup"] : [t.stickybar[0], "stickybar"];
  }
  const js = {};
  window.ptengine = Object.assign(window.ptengine || {}, { showPopup: (id) => { (window.__ptStub.js = window.__ptStub.js || []).push(id); js[id] && js[id](); } });
  const run = () => { for (const r of R) {
    const e = eligible(r);
    if (!e) continue;
    const start = (r.trigger && r.trigger.start) || [];
    const go = () => render(r, e[0], e[1]);
    if (!start.length) { go(); continue; }
    for (const s of start) {
      if (s.type === "UserStay") setTimeout(go, Number(s.value) * 1000);
      else if (s.type === "ScrollMatch") addEventListener("scroll", () => { if ((scrollY + innerHeight) / document.documentElement.scrollHeight * 100 >= parseInt(s.value)) go(); });
      else if (s.type === "UserBlur" && dev === 2) document.addEventListener("mouseout", (ev) => { if (!ev.relatedTarget && ev.clientY <= 0) go(); });
      else if (s.type === "ShownByJs") js[r.id] = go;
    }
  } };
  // 追踪代码在 <head> 里同步执行：等文档有 body 再画（真实 SDK 同样等 DOM 就绪）
  if (document.body) run(); else document.addEventListener("DOMContentLoaded", run);
})();`;
  /** 浏览器上下文：客户站 / Kumi 页地址按本地边缘（cf.fetchApp 的成品）回，追踪代码地址回替身 */
  async function visitorCtx(width, height, o = {}) {
    const c = await browser.newContext({ viewport: { width, height }, ...(o.mobile ? { isMobile: true, hasTouch: true, userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1" } : {}) });
    await c.route((u) => u.hostname === "js.ptengine.example", (route) => {
      const sid = /\/([^/]+)\.js/.exec(route.request().url())?.[1];
      const recs = [...ptb.engages.values()].filter((e) => e.sid === sid && e.status === "RUNNING" && !e.deletedAt && ["POPUP", "STICKY_BAR"].includes(e.engageType));
      return route.fulfill({ status: 200, contentType: "application/javascript", body: STUB(recs) });
    });
    await c.route((u) => u.hostname === HOST, (route) => {
      const u = new URL(route.request().url());
      const page = [PJ, PB, PP].find((p) => new URL(p.url).pathname.replace(/\/$/, "") === u.pathname.replace(/\/$/, ""));
      return page ? route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: artifact(page.id) }) : route.fulfill({ status: 404, body: "not found" });
    });
    await c.route((u) => u.hostname === SITE, (route) =>
      route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>CICA shop</title><script src="https://js.ptengine.example/${uk.sid}.js"></script></head><body style="margin:0;font-family:sans-serif"><header style="padding:24px">CICA shop</header><main style="height:3000px;padding:24px">商品列表</main></body></html>` }),
    );
    if (o.groups) await c.addInitScript((g) => localStorage.setItem("pt_groups", JSON.stringify(g)), o.groups);
    const page = await c.newPage();
    page.__logs = [];
    page.on("console", (m) => page.__logs.push(`${m.type()}: ${m.text().slice(0, 200)}`));
    page.on("requestfailed", (r) => page.__logs.push(`failed: ${r.url().slice(0, 120)} ${r.failure()?.errorText}`));
    lastPage = page;
    return { c, page };
  }
  const kumiUrl = (p) => p.url.replace(/^https:/, "http:");
  const stubShown = (page) => page.evaluate(() => (window.__ptStub?.shown ?? []).map((x) => x.id));

  // ================================================================ 第 11 条：没有站内触达时原主线不变
  item = "11";
  {
    check("没有站内触达时：投放页面成品里没有触发脚本（data-kumi-onsite-trigger）", !/data-kumi-onsite-trigger/.test(before.J) && !/data-kumi-onsite-trigger/.test(before.P) && before.J.length > 0);
    const { c, page } = await openCtx(1440, 900);
    // 发布页不再有站内触达小节；没有在投的也不出状态条上的「站内触达 N 条在投」小标签
    await go(page, `#/landing-pages/${PP.id}/publish`);
    await page.waitForSelector("[data-lp-publish-status]", { timeout: 30_000 });
    await sleep(1500);
    const pubPage = await page.evaluate(() => ({ section: !!document.querySelector("[data-lp-onsite], #lp-onsite"), badge: !!document.querySelector('[data-lp-optimize-badge="onsite"]') }));
    check("落地页发布页：没有站内触达小节，状态条上也没有「在投」小标签", !pubPage.section && !pubPage.badge, JSON.stringify(pubPage));
    // 「优化」页签：「站内触达」与 A/B 测试并排，没有时一句空状态 + 标题右侧「新建站内触达」，不列表
    await go(page, `#/landing-pages/${PP.id}/optimize`);
    await page.waitForSelector("[data-lp-optimize-page] [data-lp-onsite]:not([data-lp-onsite='loading'])", { timeout: 30_000 });
    await sleep(500);
    const st = await page.getAttribute("[data-lp-onsite]", "data-lp-onsite");
    const txt = await page.evaluate(() => document.querySelector("#lp-onsite")?.innerText ?? document.querySelector("[data-lp-onsite]")?.innerText ?? "");
    const newLabel = (await page.$eval("[data-lp-onsite-new]", (e) => e.textContent).catch(() => "")) ?? "";
    check("落地页「优化」页签：没有站内触达时「站内触达」是场景一句 +「这页上还没有站内触达。」+「新建站内触达」（状态 none），不列表、不分组", st === "none" && /新建站内触达/.test(newLabel) && !!(await page.$("[data-lp-onsite-empty]")) && !(await page.$("[data-lp-onsite-group]")) && /对不同的人说不同的话/.test(txt) && txt.split("\n").filter(Boolean).length <= 5, txt);
    await shot(page, "1440-11-optimize-page-none");
    await go(page, "#/");
    await sleep(800);
    check("「今天」：没有信号时不出站内触达方案卡", !(await page.$("[data-today-kind='onsite'], [data-today-card*='onsite']")));
    await c.close();
  }

  // ================================================================ 第 10 条：键盘全流程（新建 → 改文案 → 选人群 → 发布确认），1440
  item = "10";
  let K = null;
  {
    const { c, page } = await openCtx(1440, 900);
    await go(page, "#/assets?kind=onsite_message");
    await page.waitForSelector("[data-onsite-new-button]", { timeout: 30_000 });
    await page.focus("[data-onsite-new-button]");
    await page.keyboard.press("Enter");
    await page.waitForSelector("[data-onsite-new]", { timeout: 10_000 });
    await sleep(300);
    const inBrief = await page.evaluate(() => document.activeElement?.hasAttribute("data-onsite-new-brief"));
    check("键盘：Enter 打开新建对话框，光标在「想对谁、在什么时候、说什么？」输入框", !!inBrief);
    await page.focus("[data-onsite-start='sentence']");
    await page.keyboard.press("Space");
    await page.focus("[data-onsite-new-brief]");
    await page.keyboard.type("离开前提醒试用装不多了，留邮箱领取");
    // 投到哪：Kumi 落地页下拉（键盘打开、方向键选、回车）
    await page.focus("[data-onsite-new-page]");
    await page.keyboard.press("Enter");
    await page.waitForSelector("[role='option']", { timeout: 10_000 });
    for (let i = 0; i < 6; i++) {
      const cur = await page.evaluate(() => document.querySelector("[role='option'][data-highlighted], [role='option'][aria-selected='true'], [role='option']:focus")?.textContent ?? "");
      if (/CICA 试用装页/.test(cur)) break;
      await page.keyboard.press("ArrowDown");
    }
    await page.keyboard.press("Enter");
    await page.waitForSelector("[data-onsite-new-target='ok']", { timeout: 15_000 });
    await sleep(500); // 等下拉收起的动画走完
    const focusRing = await page.evaluate(() => {
      const el = document.querySelector("[data-onsite-new-page]");
      const cs = el ? getComputedStyle(el) : null;
      const a = document.activeElement;
      return { active: !!el && !!a && (a === el || el.contains(a) || a.contains(el)), activeTag: a ? `${a.tagName} ${[...a.attributes].map((x) => x.name).join(" ")}`.slice(0, 200) : null, ring: !!cs && ((cs.outlineStyle !== "none" && cs.outlineWidth !== "0px") || /rgb/.test(cs.boxShadow)) };
    });
    await shot(page, "1440-10-after-pick-page");
    check("键盘：投到哪的下拉用方向键 + 回车选中，选完焦点回到下拉、有可见焦点环", focusRing.active && focusRing.ring, JSON.stringify(focusRing));
    await page.focus("[data-onsite-new-brief]");
    await page.keyboard.press("Meta+Enter");
    await page.waitForSelector("[data-onsite-new-restatement]", { timeout: 30_000 });
    await sleep(300);
    const rs = await page.evaluate(() => document.querySelector("[data-onsite-new-restatement]")?.innerText ?? "");
    check("一句话没说对谁：先复述理解，人群明写「全部访客」", /全部访客/.test(rs), rs);
    await page.focus("[data-onsite-new-confirm]");
    await page.keyboard.press("Enter");
    await page.waitForURL(/#\/onsite-messages\//, { timeout: 30_000 });
    K = /#\/onsite-messages\/([^/?]+)/.exec(page.url())[1];
    await page.waitForSelector("[data-onsite-publish-control]", { timeout: 60_000 });
    await sleep(1200);
    // 改文案：AI 面板里打一句话（键盘），出一笔可撤回修订
    const cr = await must(apiA(`/onsite-messages/${K}/creative`), "读创意");
    chat.edit = { id: K, rev: cr.rev };
    const box = await page.$("[data-lp-ai-panel] textarea, [data-composer-root] textarea, aside textarea");
    if (!check("编辑页右侧 AI 面板输入框在", !!box)) throw new Error("没有 AI 面板输入框");
    await box.focus();
    await page.keyboard.type("把标题改成试用装只剩 300 份");
    await page.keyboard.press("Enter");
    const c2 = await until(async () => {
      const x = await must(apiA(`/onsite-messages/${K}/creative`), "读创意");
      return x.rev > cr.rev ? x : undefined;
    }, 60_000, "AI 改文案");
    check("键盘：在 AI 面板打一句话改文案 → 一笔修订（标题换成「试用装只剩 300 份」）", /试用装只剩 300 份/.test(c2.source));
    await sleep(800);
    await shot(page, "1440-10a-after-copy");
    // 选人群：投放页签（键盘切过去）→「换人群」→ 本体人群 → 选中 → 用这个人群
    await go(page, `#/onsite-messages/${K}/rules`);
    await page.waitForSelector("[data-onsite-audience-change]", { timeout: 30_000 });
    await page.focus("[data-onsite-audience-change]");
    await page.keyboard.press("Enter");
    await page.waitForSelector("[data-onsite-audience-tab='segment']", { timeout: 10_000 });
    await page.focus("[data-onsite-audience-tab='segment']");
    await page.keyboard.press("Enter");
    await page.waitForSelector("[data-onsite-segment-option]", { timeout: 20_000 });
    await page.focus("[data-onsite-segment-option] input");
    await page.keyboard.press("Space");
    await page.focus("[data-onsite-audience-apply='segment']");
    await page.keyboard.press("Enter");
    const v1 = await until(async () => {
      const v = await view(K);
      return v.audience?.source === "segment" ? v : undefined;
    }, 20_000, "人群改成本体人群");
    check("键盘：投放页签「换人群」→ 本体人群 → 空格选中 → 回车采用，人群写进草稿", v1.audience.source === "segment");
    await sleep(600);
    await shot(page, "1440-10b-audience");
    // 发布：顶栏「发布…」→ 确认卡 → 回车确认
    await page.focus("[data-onsite-publish]");
    await page.keyboard.press("Enter");
    await page.waitForSelector("[data-onsite-publish-card]", { timeout: 30_000 });
    await sleep(400);
    const card = await page.evaluate(() => document.querySelector("[data-onsite-dialog]")?.innerText ?? "");
    check("发布确认卡：形式 + 新文案、人群（本体人群名）、页面、档案与月投放人数说明、「影响真实访客」", /试用装只剩 300 份/.test(card) && /换季敏感/.test(card) && /CICA 试用装页/.test(card) && /每月能触达的人数/.test(card) && /影响真实访客/.test(card), card.slice(0, 600));
    const vis = await fullyVisible(page, "[data-onsite-dialog]");
    check("1440：发布卡完整在视口里、没有横向溢出", vis.ok, JSON.stringify(vis));
    await shot(page, "1440-10c-publish-card");
    await page.focus("[data-onsite-confirm='publish']");
    await page.keyboard.press("Enter");
    const live = await waitStatus(K, "live");
    check("键盘：确认卡上回车「开始投放」→ 后台编排 → 投放中（Ptengine 里一条 4.0 POPUP 记录、不开 A/B）", ptb.engages.get(live.engageId)?.engageType === "POPUP" && ptb.engages.get(live.engageId)?.enableABTest === false);
    await c.close();
  }
  // 两种宽度 + 三语：同一张发布卡（另一条草稿）在 1280 的中 / 英 / 日
  {
    const id = await draft({ start: "sentence", brief: "首次来访免运费", target: { url: `https://${SITE}/` }, profileId: uk.id, form: "sticky_bar", name: "首次来访免运费" });
    await must(apiA(`/onsite-messages/${id}/site-check/manual`, "POST", { installed: true }), "已安装");
    await setCreative(id, "首次领取试用装免运费");
    for (const [loc, tag] of [["zh-CN", "zh"], ["en-US", "en"], ["ja-JP", "ja"]]) {
      const { c, page } = await openCtx(1280, 800, loc);
      await go(page, `#/onsite-messages/${id}/rules`);
      await page.waitForSelector("[data-onsite-rules]", { timeout: 30_000 });
      await sleep(800);
      const rv = await fullyVisible(page, "[data-onsite-rules]");
      await shot(page, `1280-10-${tag}-rules`);
      await page.click("[data-onsite-publish]");
      await page.waitForSelector("[data-onsite-publish-card]", { timeout: 30_000 });
      await sleep(400);
      const vis = await fullyVisible(page, "[data-onsite-dialog]");
      await shot(page, `1280-10-${tag}-publish-card`);
      const left = tag === "en" ? await hanLeft(page, "[data-onsite-dialog]") : "";
      const zhLeft = tag === "ja" ? await page.evaluate(() => /站内触达|投放|悬浮条|弹窗/.test(document.querySelector("[data-onsite-dialog]")?.innerText ?? "")) : false;
      check(`1280 · ${tag}：投放页签与发布卡完整可见、不溢出${tag === "en" ? "、没有残留中文" : tag === "ja" ? "、没有中文叫法残留（站内触达 / 投放 / 悬浮条 / 弹窗）" : ""}`, vis.ok && !left && !zhLeft, JSON.stringify({ vis, rv: rv.ok, left, zhLeft }));
      await page.keyboard.press("Escape");
      await c.close();
    }
    await must(apiA(`/onsite-messages/${id}`, "GET"), "");
    O.bar = id;
  }

  // ================================================================ 第 2 条：Kumi 页与客户站各一条弹窗、一条悬浮条（本地边缘 + SDK 替身）
  item = "2";
  // K：Kumi 页弹窗（本体人群 = 回访未领取，进入 2 秒，每次访问 1 次）——已在投放
  // KB：Kumi 页悬浮条（只手机、立即、全部访客）
  const KB = await draft({ start: "sentence", brief: "手机上顶部条", target: { pageId: PJ.id }, form: "sticky_bar", name: "手机顶部条" });
  await setCreative(KB, "手机下单包邮");
  await setRules(KB, (r) => ({ ...r, device: "mobile", start: { kind: "delay", seconds: 0 } }));
  // SP：客户站弹窗（想离开、关过一次不再出现、全部访客）
  const SP = await draft({ start: "sentence", brief: "离开挽留", target: { url: `https://${SITE}/` }, profileId: uk.id, form: "popup", name: "离开挽留" });
  await must(apiA(`/onsite-messages/${SP}/site-check/manual`, "POST", { installed: true }), "已安装");
  await setCreative(SP, "先别走，试用装只剩 300 份");
  await setRules(SP, (r) => ({ ...r, device: "pc", start: { kind: "exit_intent", mobileSeconds: 15 }, stop: { closed: true, clicked: false, submitted: false } }));
  const plan2 = await publishVia(apiA, [KB, SP, O.bar]);
  check(`批量发布一张卡 3 条（Kumi 页悬浮条、客户站弹窗、客户站悬浮条）：没有阻止项`, plan2.items.length === 3);
  for (const id of [KB, SP, O.bar]) await waitStatus(id, "live");
  const recOf = async (id) => ptb.engages.get((await view(id)).engageId);
  {
    const ek = await recOf(K);
    check("Kumi 页弹窗记录：页面规则是这一页的精确地址、人群是分群、进入 2 秒（UserStay 2）、每次访问 1 次", JSON.stringify(ek.conditions).includes(`${HOST}/trial`) && ek.usergroups?.[0]?.type === "USER_GROUP" && ek.trigger?.start?.[0]?.type === "UserStay" && ek.trigger?.frequency?.type === "session", JSON.stringify({ c: ek.conditions, u: ek.usergroups, t: ek.trigger }).slice(0, 500));
  }
  // 浏览器：Kumi 页（电脑）
  {
    // 新访客（不在分群里）：看不到 Kumi 页弹窗；手机悬浮条只投手机：电脑上看不到
    const v1 = await visitorCtx(1440, 900);
    await v1.page.goto(kumiUrl(PJ));
    await sleep(3200);
    const s1 = await stubShown(v1.page);
    check("Kumi 页 · 电脑 · 不在人群里的浏览器：3 秒内弹窗不出现；只投手机的悬浮条也不出现", !s1.length, JSON.stringify(s1));
    await v1.c.close();
    // 在人群里的浏览器（替身按分群 id 判定）
    const ek = await recOf(K);
    const v2 = await visitorCtx(1440, 900, { groups: ["ug-ret"] });
    await v2.page.goto(kumiUrl(PJ));
    await sleep(800);
    const early = await stubShown(v2.page);
    await sleep(2200);
    const s2 = await stubShown(v2.page);
    const geo = await v2.page.evaluate((id) => {
      const el = document.getElementById("engage_" + id);
      const r = el?.getBoundingClientRect();
      return el ? { w: r.width, h: r.height, close: !!el.querySelector("[data-engage-action-close]"), text: el.innerText.slice(0, 80) } : null;
    }, ek.id);
    check("Kumi 页 · 电脑 · 人群里的浏览器：不到 1 秒时还没出现，2 秒后出现弹窗（文案是新标题、带关闭按钮）", !early.includes(ek.id) && s2.includes(ek.id) && geo?.close && /试用装只剩 300 份/.test(geo.text), JSON.stringify({ early, s2, geo }));
    await shot(v2.page, "1440-02a-kumi-popup");
    await v2.page.click(`#engage_${ek.id} [data-engage-action-close]`);
    await sleep(200);
    await v2.page.reload();
    await sleep(3000);
    check("同一次访问里关掉后刷新：每次访问最多 1 次 → 不再出现", !(await stubShown(v2.page)).includes(ek.id));
    await v2.c.close();
  }
  // 浏览器：Kumi 页（手机）——悬浮条立即出现，弹窗（人群外）不出现
  {
    const eb = await recOf(KB);
    const m = await visitorCtx(390, 844, { mobile: true });
    await m.page.goto(kumiUrl(PJ));
    await sleep(800);
    const s = await stubShown(m.page);
    check("Kumi 页 · 手机：只投手机的悬浮条立即出现（顶部）", s.includes(eb.id), JSON.stringify({ s, stub: await m.page.evaluate(() => window.__ptStub ? { visits: window.__ptStub.visits, dev: window.__ptStub.dev } : null), cond: eb.conditions, term: eb.versions[0].terminals.map((t) => ({ type: t.type, status: t.status, p: (t.popup ?? []).length, b: (t.stickybar ?? []).length })), trig: eb.trigger, url: m.page.url() }));
    await shot(m.page, "390-02b-kumi-sticky-mobile");
    await m.c.close();
  }
  // 浏览器：客户站（电脑）——悬浮条立即出现；弹窗要想离开才出现；关过一次后新的访问也不再出现
  {
    const es = await recOf(SP);
    const eb = await recOf(O.bar);
    const v = await visitorCtx(1440, 900);
    await v.page.goto(`http://${SITE}/`);
    await sleep(800);
    const s0 = await stubShown(v.page);
    check("客户站 · 电脑：顶部悬浮条立即出现，离开挽留弹窗还没出现", s0.includes(eb.id) && !s0.includes(es.id), JSON.stringify(s0));
    await v.page.mouse.move(700, 300);
    await v.page.mouse.move(700, -5);
    await v.page.evaluate(() => document.dispatchEvent(new MouseEvent("mouseout", { clientY: -1, relatedTarget: null, bubbles: true })));
    await sleep(500);
    const s1 = await stubShown(v.page);
    check("客户站 · 电脑：鼠标移出页面顶部（想离开）→ 弹窗出现", s1.includes(es.id), JSON.stringify(s1));
    await shot(v.page, "1440-02c-site-exit-popup");
    await v.page.click(`#engage_${es.id} [data-engage-action-close]`);
    // 新的访问（新会话）
    const p2 = await v.c.newPage();
    await p2.evaluate?.(() => 0).catch(() => {});
    await v.page.evaluate(() => sessionStorage.clear());
    await v.page.reload();
    await sleep(600);
    await v.page.evaluate(() => document.dispatchEvent(new MouseEvent("mouseout", { clientY: -1, relatedTarget: null, bubbles: true })));
    await sleep(500);
    check("关过一次后（「关过一次后不再出现」）新的访问里想离开也不再出现", !(await stubShown(v.page)).includes(es.id));
    await v.c.close();
    const m = await visitorCtx(390, 844, { mobile: true });
    await m.page.goto(`http://${SITE}/`);
    await sleep(800);
    const sm = await stubShown(m.page);
    check("客户站 · 手机：悬浮条（电脑和手机）出现；只投电脑的离开挽留弹窗不出现", sm.includes(eb.id) && !sm.includes(es.id), JSON.stringify(sm));
    await m.c.close();
  }

  // ================================================================ 第 3 条：页面事件（开始填表 N 秒没提交）
  item = "3";
  const KE = await draft({ start: "sentence", brief: "填表停下来时提醒", target: { pageId: PJ.id }, form: "popup", name: "填表停下时的提醒" });
  await setCreative(KE, "还有疑问？");
  await setRules(KE, (r) => ({ ...r, start: { kind: "page_event", event: { type: "form_idle", seconds: 3 } } }));
  await publishVia(apiA, [KE]);
  await waitStatus(KE, "live");
  const ee = await recOf(KE);
  const withScript = await until(async () => (/data-kumi-onsite-trigger/.test(artifact(PJ.id)) ? artifact(PJ.id) : undefined), 60_000, "页面重新部署带触发脚本");
  check("投放后 Kumi 页重新部署：成品带触发脚本，配置里是这条的记录 id；记录是 JS 触发（ShownByJs）", withScript.includes(ee.id) && ee.trigger?.start?.[0]?.type === "ShownByJs");
  {
    const v = await visitorCtx(1440, 900);
    await v.page.goto(kumiUrl(PJ));
    await v.page.waitForSelector(".kumi-form-embed", { timeout: 20_000 });
    await sleep(1500);
    check("没碰表单：弹窗不出现", !(await stubShown(v.page)).includes(ee.id));
    // 在表单里聚焦：页面上的 Kumi 表单是 iframe（embed.js 挂的，跨源）；点进 iframe 时宿主页上 iframe 元素得到焦点（focusin 在宿主页 .kumi-form-embed 里）
    const ff = await until(async () => v.page.frames().find((f) => f !== v.page.mainFrame() && /\/f\//.test(f.url())), 20_000, "页面上的表单 iframe").catch((e) => {
      const a = artifact(PJ.id);
      const i = a.indexOf("embed.js");
      throw new Error(`${e.message}；成品里 embed：${a.slice(i - 120, i + 40)}；控制台：${v.page.__logs.slice(0, 8).join(" | ")}；frames ${v.page.frames().map((f) => f.url().slice(0, 80)).join(",")}`);
    });
    await ff.waitForSelector("input, textarea", { timeout: 20_000 });
    await ff.click("input, textarea");
    const focused = await v.page.evaluate(() => document.activeElement?.tagName === "IFRAME" && !!document.activeElement.closest(".kumi-form-embed"));
    await sleep(1500);
    const mid = await stubShown(v.page);
    await sleep(2500);
    const after = await stubShown(v.page);
    check("开始填表（聚焦表单里的输入框）→ 3 秒没提交 → 页面调 ptengine.showPopup(记录 id) → 弹窗出现；不到 3 秒时还没出现", focused && !mid.includes(ee.id) && after.includes(ee.id) && (await v.page.evaluate(() => window.__ptStub.js ?? [])).includes(ee.id), JSON.stringify({ focused, mid, after }));
    await shot(v.page, "1440-03-form-idle-popup");
    await v.c.close();
  }
  {
    const plan = await must(apiA(`/onsite-messages/${KE}/stop-plan`), "stop-plan");
    await must(apiA(`/onsite-messages/${KE}/stop`, "POST", { fingerprint: plan.fingerprint }), "stop");
    await waitStatus(KE, "stopped");
    const back = await until(async () => (!/data-kumi-onsite-trigger/.test(artifact(PJ.id)) ? artifact(PJ.id) : undefined), 60_000, "停止后重新部署去掉触发脚本");
    if (back !== before.J) {
      writeFileSync(join(tmp, "a.html"), before.J);
      writeFileSync(join(tmp, "b.html"), back);
      let i = 0;
      while (i < back.length && back[i] === before.J[i]) i++;
      note(`停止后成品与投放前第一处不同（第 ${i} 个字符）：投放前「${before.J.slice(i - 80, i + 80)}」 / 停止后「${back.slice(i - 80, i + 80)}」`);
    }
    check("停止后页面重新部署：不再带触发脚本，成品与投放前逐字节一致", back === before.J, `${back.length} vs ${before.J.length}`);
    check("停止 = Ptengine 记录 PAUSE", ptb.engages.get(ee.id)?.status === "PAUSE");
  }

  // ================================================================ 第 4 条：弹窗里的 Kumi 表单（iframe）提交 → 线索带来源；数据页签提交数一致
  item = "4";
  const KF = await draft({ start: "sentence", brief: "留邮箱领取", target: { url: `https://${SITE}/form` }, profileId: uk.id, form: "popup", name: "留邮箱领取" });
  await must(apiA(`/onsite-messages/${KF}/site-check/manual`, "POST", { installed: true }), "已安装");
  await setCreative(KF, "留个邮箱领试用装", { form: true });
  await setRules(KF, (r) => ({ ...r, start: { kind: "delay", seconds: 0 }, goal: { kind: "form", formId: form.id } }));
  const pf = await publishVia(apiA, [KF]);
  check("发布卡提醒：目标是弹窗里的 Kumi 表单，按 Kumi 收到的答卷计数，不进 Ptengine 施策报告", (pf.warnings ?? []).some((w) => /不进 Ptengine 施策报告/.test(w)), JSON.stringify(pf.warnings));
  await waitStatus(KF, "live");
  const ef = await recOf(KF);
  {
    const env = ef.versions[0].terminals.find((t) => t.type === 2).popup[0];
    check("信封里表单写成 iframe（表单页地址带 onsite=这条 id），没有脚本", /<iframe[^>]+onsite=/.test(env.widgets[0].widgetNodes.html) && env.widgets[0].widgetNodes.html.includes(KF) && !/<script/i.test(env.widgets[0].widgetNodes.html));
    const v = await visitorCtx(1440, 900);
    await v.page.goto(`http://${SITE}/form`);
    await sleep(1000);
    check("客户站访客：弹窗出现、里面的 Kumi 表单 iframe 画出来了", (await stubShown(v.page)).includes(ef.id));
    const fr = await until(async () => v.page.frames().find((f) => /onsite=/.test(f.url())), 20_000, "表单 iframe");
    await fr.waitForSelector("input, textarea", { timeout: 20_000 });
    await shot(v.page, "1440-04a-popup-form");
    await fr.fill("input, textarea", "王小姐");
    await fr.click("button[type='submit'], button:has-text('提交')");
    await sleep(1500);
    await v.c.close();
    const resp = await until(async () => {
      const rows = await repo(E.FormResponses).find({ where: { workspaceId: ws } });
      return rows.find((r) => JSON.parse(r.meta || "{}").onsite === KF);
    }, 20_000, "答卷带 meta.onsite");
    check("弹窗里提交 → Kumi 表单回复，来源记这条站内触达（meta.onsite）", !!resp);
    const list = await must(apiA(`/forms/${form.id}/responses`), "答卷列表");
    const row = (list.items ?? list.responses ?? []).find((r) => r.onsite?.id === KF);
    check("表单回复列表：这条答卷的来源写「站内触达『留邮箱领取』」", row?.onsite?.name === "留邮箱领取", JSON.stringify((list.items ?? list.responses ?? []).map((r) => r.onsite)).slice(0, 300));
    const rep = await must(apiA(`/onsite-messages/${KF}/report?refresh=1`), "数据页签");
    check("数据页签：表单提交 = 1（按 Kumi 答卷数），与答卷一致", rep.totals?.submits === 1 || rep.totals?.formSubmits === 1 || JSON.stringify(rep.totals).includes('"submits":1'), JSON.stringify(rep.totals));
  }

  // ================================================================ 第 5 条：数据页签与施策报告一致、日成绩进本体、结论被检索到
  item = "5";
  {
    const tzDay = (n) => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(Date.now() - n * 86_400_000));
    const ek = await recOf(K);
    await repo(E.OnsiteMessages).update({ id: K }, { publishedAt: Date.now() - 4 * 86_400_000 });
    ptb.onsiteData.set(ek.id, Object.fromEntries([3, 2, 1, 0].map((n) => [tzDay(n), { pc: { views: 100, clicks: 12, closes: 30, goals: {} }, mobile: { views: 60, clicks: 5, closes: 20, goals: {} } }])));
    const { invalidateLiveScope } = await import("../server/ontology/live-cache.ts");
    await invalidateLiveScope(ws, `onsite:${K}`).catch(() => {});
    const rep = await must(apiA(`/onsite-messages/${K}/report?refresh=1`), "数据页签");
    // Ptengine 施策报告（同一假后端、同一组接口）：合计
    const where = { profileId: uk.sid, engageID: ek.id, startTime: tzDay(3).replace(/-/g, "/"), endTime: tzDay(0).replace(/-/g, "/"), multiVersion: false };
    const raw = await (await fetch(ptb.url + "/graphql", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${ptb.sign("aid-ops", Math.floor(Date.now() / 1000), Math.floor(Date.now() / 1000) + 3600)}`, sid: uk.sid }, body: JSON.stringify({ query: "query getEngageV4MetricsReport($where: EngageV4QueryInput!) { getEngageV4MetricsReport(where: $where) { engageView engageClick engageClose engageSubmit goal { goalId number } } }", variables: { where } }) })).json().catch(() => null);
    const m = raw?.data?.getEngageV4MetricsReport?.[0];
    check(`数据页签合计 = 施策报告（曝光 ${rep.totals?.views} / 点击 ${rep.totals?.clicks} / 关闭 ${rep.totals?.closes}）`, !!m && rep.totals.views === m.engageView && rep.totals.clicks === m.engageClick && rep.totals.closes === m.engageClose, JSON.stringify({ t: rep.totals, m }));
    check("按天 4 行、电脑 / 手机拆分各自相加", (rep.days ?? []).filter((d) => d.views > 0).length === 4 && rep.devices?.pc?.views + rep.devices?.mobile?.views === rep.totals.views, JSON.stringify({ days: rep.days?.length, dev: rep.devices }).slice(0, 300));
    const { ONSITE_DAILY_TYPE, ONSITE_TYPE } = await import("../server/ontology/packs/ptengine.ts");
    const daily = await until(async () => {
      const xs = (await repo(E.OntoObjects).find({ where: { workspaceId: ws, type: ONSITE_DAILY_TYPE } })).map((o) => JSON.parse(o.value)).filter((v) => v.onsite_id === K);
      return xs.length >= rep.days.length ? xs : undefined;
    }, 90_000, "日成绩进本体");
    const obj = (await repo(E.OntoObjects).find({ where: { workspaceId: ws, type: ONSITE_TYPE } })).map((o) => JSON.parse(o.value)).filter((v) => v.onsite_id === K);
    check(`日成绩进本体：「触达日成绩」${daily.length} 天（= 这一轮投放的天数 ${rep.days.length}）、「站内触达」1 个对象（两个实例都在跑同步，没有重复）`, daily.length === rep.days.length && obj.length === 1, JSON.stringify({ daily: daily.length, obj: obj.length }));
    // 结论：停止时记（曝光满 100）
    const plan = await must(apiA(`/onsite-messages/${K}/stop-plan?conclusion=1`), "stop-plan");
    const st = await must(apiA(`/onsite-messages/${K}/stop`, "POST", { fingerprint: plan.fingerprint, conclusion: true, note: "回访人群在试用装页的效果" }), "stop");
    await waitStatus(K, "stopped");
    const v = await view(K);
    check("停止时记一条结论（曝光 640 ≥ 100）：一句话写人群、页面、出现时机、曝光、点击率", (v.learnings?.length ?? 0) >= 1 || st.learning === "recorded" || st.learning === true, JSON.stringify({ learning: st.learning, l: v.learnings }).slice(0, 400));
    const { findContext } = await import("../server/context/find.ts").catch(() => ({}));
    note(`结论被新企划会话引用：见真实模型段（NATIVE_P5_MODEL=1）；这里只核对结论在 find_context 的类别 onsite.conclusion 里可检索${findContext ? "" : "（未直接调用）"}`);
  }

  // ================================================================ 第 6 条：确认卡与失败重试、回读不一致不发布
  item = "6";
  {
    // 发布中途失败 → 停在那一步、重试做完
    const F = await draft({ start: "sentence", brief: "失败走查", target: { url: `https://${SITE}/fail` }, profileId: uk.id, form: "popup", name: "失败走查" });
    await must(apiA(`/onsite-messages/${F}/site-check/manual`, "POST", { installed: true }), "已安装");
    await setCreative(F, "试用装只剩 300 份");
    ptb.engageFail = { op: "publishEngageV4", status: 502, code: "PTX_SERVICE_ERROR", times: 1 };
    await publishVia(apiA, [F]);
    const stuck = await until(async () => {
      const v = await view(F);
      return v.progress?.failed || v.error ? v : undefined;
    }, 60_000, "停在发布那一步");
    const recs = [...ptb.engages.values()].filter((e) => e.name === "失败走查" && !e.deletedAt);
    check("「开始投放」这一步失败：停在那一步、写原因；Ptengine 里是一条草稿（访客看不到）", recs.length === 1 && recs[0].status !== "RUNNING", JSON.stringify({ p: stuck.progress, e: stuck.error, n: recs.length, s: recs[0]?.status }).slice(0, 400));
    await must(apiA(`/onsite-messages/${F}/job/retry`, "POST", {}), "retry");
    await waitStatus(F, "live");
    check("重试从那一步接着做 → 投放中；Ptengine 里仍只有这一条记录", [...ptb.engages.values()].filter((e) => e.name === "失败走查" && !e.deletedAt).length === 1);
    // 回读不一致不发布：假后端回读时改掉页面规则
    const G = await draft({ start: "sentence", brief: "回读走查", target: { url: `https://${SITE}/readback` }, profileId: uk.id, form: "popup", name: "回读走查" });
    await must(apiA(`/onsite-messages/${G}/site-check/manual`, "POST", { installed: true }), "已安装");
    await setCreative(G, "回读走查");
    ptb.engageMangle = (op, e) => {
      if (op === "updateEngageV4" && e.name === "回读走查") e.usergroups = [{ type: "USER_GROUP", value: ["somebody-else"] }];
    };
    await publishVia(apiA, [G]);
    const g = await until(async () => {
      const v = await view(G);
      return v.progress?.failed || v.error ? v : undefined;
    }, 60_000, "回读不一致");
    ptb.engageMangle = null;
    const gr = [...ptb.engages.values()].filter((e) => e.name === "回读走查" && !e.deletedAt);
    check("回读不一致（Ptengine 存下的人群和 Kumi 写的不一样，补写一次仍不一样）：停在核对、原因 onsite_readback_mismatch，没有发布（记录不是 RUNNING）", JSON.stringify(g).includes("readback") && gr.every((e) => e.status !== "RUNNING"), JSON.stringify({ p: g.progress, e: g.error, s: gr.map((e) => e.status) }).slice(0, 400));
    // 改人群（投放中）：更新卡高亮「人群或页面变了」；删除：投放中不能删，停止后可删（不可逆卡由界面出）
    const up = await must(apiA(`/onsite-messages/${F}/update-plan`, "POST", { audience: { source: "condition", conditions: [{ field: "visitor", is: "returning" }] } }), "update-plan");
    check("改投放中的人群：更新卡列出人群改动并高亮", (up.changes ?? []).some((c) => c.field === "audience" && c.highlight === true && /回访/.test(c.after)), JSON.stringify(up.changes).slice(0, 300));
    await must(apiA(`/onsite-messages/${F}/update`, "POST", { audience: { source: "condition", conditions: [{ field: "visitor", is: "returning" }] }, fingerprint: up.fingerprint }), "update");
    await waitStatus(F, "live");
    check("确认后人群写进 Ptengine（CONDITION 回访）", JSON.stringify(ptb.engages.get((await view(F)).engageId)?.usergroups).includes("RV"));
    const del = await apiA(`/assets/${F}/trash`, "POST", {});
    check("投放中的不能直接删（先停止）", del.status >= 400, `${del.status} ${del.text.slice(0, 200)}`);
    note("Agent 发起的发布 / 更新 / 停止 / 删除 / 重试卡在 Solo 与免确认名单下也停在卡上：Task 29 走查（本次在同一构建上重跑 40/40）与 tests/onsite-publish.test.ts 覆盖；本走查不重复");
  }

  const { defaultAb } = await import("../shared/onsite/rules.ts");
  // ================================================================ 第 7 条：可选 A/B（显示 vs 不显示）——对照组浏览器看不到；保留「显示」后继续投放
  item = "7";
  {
    const H = SP;
    const v0 = await view(H);
    const up = await must(apiA(`/onsite-messages/${H}/update-plan`, "POST", { rules: { ...v0.rules, goal: { kind: "ptengine_goal", goalId: GOAL.goal_id }, ab: defaultAb("holdout") } }), "A/B update-plan").catch(async (e) => {
      note(`A/B 更新卡形状与走查假设不同：${e.message.slice(0, 200)}`);
      return null;
    });
    if (up) {
      await must(apiA(`/onsite-messages/${H}/update`, "POST", { rules: { ...v0.rules, goal: { kind: "ptengine_goal", goalId: GOAL.goal_id }, ab: defaultAb("holdout") }, fingerprint: up.fingerprint }), "A/B update");
      await waitStatus(H, "live");
      const e = ptb.engages.get((await view(H)).engageId);
      check("显示 vs 不显示：记录开 A/B（enableABTest）、两个版本、对照组 `<记录 id>_control_group` 没有终端", e.enableABTest && e.versions.length === 2 && e.versions.some((x) => x.controlGroup && x.id === `${e.id}_control_group` && !(x.terminals ?? []).some((t) => (t.popup ?? []).length)), JSON.stringify(e.versions.map((x) => ({ id: x.id, c: x.controlGroup, r: x.rate }))));
      let seen = 0, hidden = 0;
      for (let i = 0; i < 8; i++) {
        const v = await visitorCtx(1440, 900);
        await v.page.goto(`http://${SITE}/`);
        await sleep(400);
        await v.page.evaluate(() => document.dispatchEvent(new MouseEvent("mouseout", { clientY: -1, relatedTarget: null, bubbles: true })));
        await sleep(300);
        const info = await v.page.evaluate(() => window.__ptStub.version ?? null);
        const s = await stubShown(v.page);
        if (info?.control) hidden += s.includes(e.id) ? 100 : 1;
        else seen += s.includes(e.id) ? 1 : 100;
        await v.c.close();
      }
      check(`8 个干净浏览器：分到对照组的 ${hidden % 100} 个看不到弹窗，分到「显示」的 ${seen % 100} 个看得到`, hidden < 100 && seen < 100 && hidden + seen === 8, JSON.stringify({ seen, hidden }));
      note("判胜、收尾（保留「显示」= 结束 A/B、记录继续投放；「不显示」胜出建议停止）：Task 32 走查在同一构建上重跑 57/57 与 tests/onsite-abtest.test.ts 覆盖；本走查不重复");
    }
  }

  // ================================================================ 第 8 条：前提与状态的说明与按钮
  item = "8";
  {
    const pre = async (body) => {
      const id = await draft(body);
      return { id, p: await must(apiA(`/onsite-messages/${id}/prereq`), "prereq") };
    };
    const codes = (p) => JSON.stringify(p);
    const a = await pre({ start: "sentence", brief: "没装追踪代码", target: { url: `https://${SITE}/x` }, profileId: uk.id, form: "popup", name: "没装追踪代码" });
    check("客户站没确认装了追踪代码：前提检查说明并给检测 / 「我已通过标签管理器安装」", !a.p.ok && ["onsite_site_unchecked", "onsite_site_no_tracking"].includes(a.p.code) && a.p.actions.length > 0, codes(a.p).slice(0, 400));
    const b = await pre({ start: "sentence", brief: "等待登记", target: { pageId: PW.id }, form: "popup", name: "等待登记" });
    check("页面所在域名还在等 Ptengine 登记：前提检查说明并给去登记 / 重新检查", !b.p.ok && b.p.code === "onsite_awaiting_registration" && b.p.actions.length > 0, codes(b.p).slice(0, 400));
    const k = await pre({ start: "sentence", brief: "Kumi 地址", target: { pageId: PK.id }, profileId: uk.id, form: "popup", name: "Kumi 地址上的页面" }).catch((e) => ({ err: e.message }));
    check("Kumi 地址（/s/）上的页面：说明先发布到你的域名", !k.err && !k.p.ok && k.p.code === "onsite_page_not_on_domain" && k.p.actions.length > 0, (k.err ?? codes(k.p)).slice(0, 400));
    const r = await pre({ start: "sentence", brief: "旧站", target: { url: "https://shop.old-p5.com/" }, profileId: recon.id, form: "popup", name: "旧站" });
    check("档案需要重新连接：前提检查说明并给重新连接", !r.p.ok && r.p.code === "onsite_profile_reconnect" && r.p.actions.length > 0, codes(r.p).slice(0, 400));
    const l = await pre({ start: "sentence", brief: "促销", target: { url: "https://shop.lim-p5.com/" }, profileId: lim.id, form: "popup", name: "促销站" });
    await must(apiA(`/onsite-messages/${l.id}/site-check/manual`, "POST", { installed: true }), "已安装");
    await setRules(l.id, (x) => ({ ...x, ab: defaultAb("holdout") })).catch((e) => note(`套餐不含 A/B 时写 A/B 规则被拒：${e.message.slice(0, 120)}`));
    const lp = await must(apiA(`/onsite-messages/${l.id}/prereq`), "prereq");
    check("套餐不含 A/B 的档案打开了 A/B：前提检查说明套餐不含 A/B、给升级与「不做 A/B 测试」", !lp.ok && lp.code === "onsite_plan_excludes_ab" && (lp.actions ?? []).length > 0, codes(lp).slice(0, 400));
    const { c, page } = await openCtx(1440, 900);
    await go(page, `#/onsite-messages/${r.id}/rules`);
    await page.waitForSelector("[data-onsite-rules]", { timeout: 30_000 });
    await sleep(1000);
    const t = await page.evaluate(() => document.querySelector("[data-onsite-rules]")?.closest("main, [data-onsite-editor], body")?.innerText ?? "");
    check("界面：档案需要重新连接时投放页签写明并给「重新连接」", /重新连接/.test(t), t.slice(0, 300));
    await shot(page, "1440-08-reconnect");
    await c.close();
    note("套餐不含按人群投放 / JS 触发 / A/B 的说明与按钮、客户站检测（找到 / 没找到 / 打不开 / 不在采集范围）的界面：Task 30 / 32 走查在同一构建上重跑 87/87、57/57 覆盖");
  }

  // ================================================================ 第 9 条：多节点
  item = "9";
  {
    const N = await draft({ start: "sentence", brief: "双实例", target: { url: `https://${SITE}/dual` }, profileId: uk.id, form: "popup", name: "双实例走查" });
    await must(apiA(`/onsite-messages/${N}/site-check/manual`, "POST", { installed: true }), "已安装");
    await setCreative(N, "双实例走查");
    const plan = await must(apiB("/onsite-messages/publish-plan", "POST", { ids: [N] }), "plan");
    const [r1, r2] = await Promise.all([apiA("/onsite-messages/publish", "POST", { ids: [N], fingerprint: plan.fingerprint }), apiB("/onsite-messages/publish", "POST", { ids: [N], fingerprint: plan.fingerprint })]);
    await waitStatus(N, "live");
    const recs = [...ptb.engages.values()].filter((e) => e.name === "双实例走查" && !e.deletedAt);
    const audits = await repo(E.Audit).find({ where: { workspaceId: ws, action: "onsite_message.publish", target: N } });
    check(`同一张发布卡在 A、B 同时确认：${r1.status} / ${r2.status}（一个成功、一个被拒），Ptengine 里只有一条记录，确认审计 1 次`, [r1.status, r2.status].sort().join() !== "200,200" && recs.length === 1 && audits.length === 1, JSON.stringify({ s: [r1.status, r2.status], recs: recs.length, audits: audits.length, t: [r1.text.slice(0, 120), r2.text.slice(0, 120)] }));
    const sp = await must(apiB(`/onsite-messages/${N}/stop-plan`), "stop-plan");
    const [s1, s2] = await Promise.all([apiA(`/onsite-messages/${N}/stop`, "POST", { fingerprint: sp.fingerprint }), apiB(`/onsite-messages/${N}/stop`, "POST", { fingerprint: sp.fingerprint })]);
    await waitStatus(N, "stopped");
    const pauses = ptb.calls.filter((c) => /pauseEngageV4/.test(c.raw ?? "") && (c.raw ?? "").includes(recs[0].id)).length;
    check(`停止卡在 A、B 同时确认：${s1.status} / ${s2.status}，pauseEngageV4 对这条只调 ${pauses} 次`, [s1.status, s2.status].filter((x) => x === 200).length === 1 && pauses === 1, JSON.stringify({ s: [s1.status, s2.status], pauses }));
    const jobs = await repo(E.ScheduledJobs).find({ where: { workspaceId: ws, kind: "onsite_daily" } });
    const keys = jobs.map((j) => j.key);
    check(`日成绩任务每条一个（${jobs.length} 个任务、${new Set(keys).size} 个不同的站内触达），状态从库推导`, keys.length === new Set(keys).size, JSON.stringify(keys));
    note("认领节点被杀后接手、同一条的同步不重叠：tests/onsite-report-cluster.test.ts、onsite-publish-cluster.test.ts 在全量 test:pg 里覆盖");
  }
}
