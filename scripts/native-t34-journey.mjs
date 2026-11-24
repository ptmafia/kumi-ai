// Ptengine 原生接入收尾（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 34）：真实首次使用旅程，一次跑通——
//   导入档案 → 初始化清单 → 添加域名（本地假服务）→ 发布到域名 → 编辑器区块数据（测试账号已有数据的页面）→ AI 建议采用并撤回 →
//   新建 A/B 测试 → 发布（假后端）→ 推全 → 从企划画像新建站内触达 → 发布（假后端）→ 数据回到本体 → 新企划引用 A/B 与站内触达的结论。
// 结论写在 docs/superpowers/specs/2026-11-22-native-final.md。
//
// 环境：一个生产构建的 Kumi（dist/server.js --production，独立端口默认 3258、临时数据目录、临时 pg 库，用完删）；真实模型；
//   Ptengine「混合后端」= 本进程起的转发器：登录、档案列表、套餐、分群、目标、区块配置读取、data-query（区块 / 页面数据）原样转发到测试环境（只读）；
//   一切写（GraphQL mutation，除登录外）与体验记录（A/B 测试、站内触达）的读写都转给本进程里的假 Ptengine 后端（tests/helpers/fake-ptengine-backend.ts），
//   绝不发到测试环境——转发器默认拒绝：不认识的路径、任何 mutation 都不走真实；每次调用记下去向，结尾核对「发往测试环境的写 = 0」。
//   Cloudflare（SaaS 区、KV、自定义主机名、Workers）是本进程的假服务；DNS 是假解析文件。
// 与真实世界的差别（报告里写明）：
//   ① 区块配置写入（CP-4）未授权：页面发到测试账号已有区块配置与数据的那个地址，Kumi 这边把「这一版写进 Ptengine 的区块配置」记成 Ptengine 里现有的那份
//     （按块序对位，与第 2 期验收 native-p2 真实段同一做法），读的是真实数据；
//   ② 客户域名的真实 DNS 没指向 Kumi：推全的「等新页面生效」回读不到，走产品给的「跳过等待」出口；
//   ③ A/B 与站内触达的报告数据由假后端给（记录在假后端里），读法与测试账号真实记录的一致性已在第 3、5 期验收只读核对。
// 用法：在只含已提交内容的检出里 npm run build；`set -a; . ~/.kumi-test-model.env; . ~/.kumi-ptengine-test.env; set +a`；
//   node --import tsx scripts/native-t34-journey.mjs。环境变量 T34_PORT（默认 3258）、T34_OUT、CHROME_PATH、T34_PG、T34_MODEL_ID。有 ✗ 退出码 1。
import { spawn } from "node:child_process";
import { createServer as httpServer, request as httpRequest } from "node:http";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes, createHash } from "node:crypto";
import pg from "pg";

const { KUMI_TEST_MODEL_BASE_URL: MU, KUMI_TEST_MODEL_API_KEY: MK, KUMI_TEST_MODEL_PROTOCOL: MP, PTENGINE_TEST_EMAIL: PE, PTENGINE_TEST_PASSWORD: PP, PTENGINE_TEST_BACKEND_URL: PB } = process.env;
if (!MU || !MK) throw new Error("没有真实模型的环境变量（先 source ~/.kumi-test-model.env）");
if (!PE || !PP || !PB) throw new Error("没有 Ptengine 测试账号的环境变量（先 source ~/.kumi-ptengine-test.env）");
if (!existsSync("dist/server.js")) throw new Error("先 npm run build");
const MODEL_ID = process.env.T34_MODEL_ID || "claude-sonnet-5-5";
const OUT = process.env.T34_OUT || join(homedir(), "Downloads/kumi-mockups/ptengine-native/impl-t34/journey");
mkdirSync(OUT, { recursive: true });
const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const PORT = Number(process.env.T34_PORT || 3258);
const BASE = `http://127.0.0.1:${PORT}`;
const SECRETS = [PE, PP, MK, MU, PB].filter((s) => s && s.length > 3);
const scrub = (s) => SECRETS.reduce((a, x) => a.split(x).join("<redacted>"), String(s));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const notes = [];
const timings = {};
let step = "-";
const check = (name, ok, detail = "") => {
  results.push({ step, name, ok: !!ok, detail: ok ? "" : scrub(typeof detail === "string" ? detail : JSON.stringify(detail)).slice(0, 1200) });
  console.log(`${ok ? "✓" : "✗"} [${step}] ${name}${ok ? "" : `  —— ${scrub(typeof detail === "string" ? detail : JSON.stringify(detail)).slice(0, 800)}`}`);
  return !!ok;
};
const note = (t) => (notes.push({ step, text: scrub(t) }), console.log(`· [${step}] ${scrub(t)}`));
const begin = (s) => ((step = s), (timings[s] = Date.now()), console.log(`\n== ${s}`));
const done = () => (timings[step] = Date.now() - timings[step]);

// ---------------------------------------------------------------- 临时库与目录
const PG_ADMIN = process.env.T34_PG || "postgres://postgres:postgres@127.0.0.1:5433/postgres";
const admin = new pg.Client({ connectionString: PG_ADMIN });
await admin.connect();
const DB = `kumi_t34j_${randomBytes(3).toString("hex")}`;
await admin.query(`CREATE DATABASE ${DB}`);
const DB_URL = PG_ADMIN.replace(/\/[^/]*$/, `/${DB}`);
const tmp = mkdtempSync(join(tmpdir(), "kumi-t34j-"));
const DATA_DIR = join(tmp, "data");
mkdirSync(DATA_DIR, { recursive: true });
// 本进程也要往同一个库与对象存储写一份区块配置快照（见下文①）：服务端模块在加载时读这几个变量，先设好再 import
const KEY = randomBytes(32).toString("base64");
Object.assign(process.env, { DATABASE_URL: DB_URL, DATA_DIR, KUMI_ENCRYPTION_KEY: KEY });
const q = new pg.Client({ connectionString: DB_URL });
const cleanups = [];
let kumi = null;
async function cleanup() {
  for (const f of cleanups.reverse()) await f().catch(() => {});
  if (kumi && kumi.exitCode === null) {
    const exited = new Promise((r) => kumi.once("exit", r));
    kumi.kill("SIGTERM");
    await Promise.race([exited, sleep(20_000)]);
    if (kumi.exitCode === null) kumi.kill("SIGKILL");
  }
  await q.end().catch(() => {});
  await admin.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`).catch((e) => console.log("删库失败", e.message));
  await admin.end().catch(() => {});
  rmSync(tmp, { recursive: true, force: true });
}

// ---------------------------------------------------------------- 假 Cloudflare、假 DNS、假 Ptengine 与混合转发器
const dnsFile = join(tmp, "dns.json");
writeFileSync(dnsFile, "{}");
const CF = { token: "t34-token", accountId: "acc-t34", namespace: "ns-t34", zoneId: "zone-t34", kvNamespace: "kv-t34" };
const TARGET = "domains.kumi-t34.dev";
const { startFakeCloudflare } = await import("../tests/helpers/fake-cloudflare.ts");
const { startFakeBackend } = await import("../tests/helpers/fake-ptengine-backend.ts");
const cf = await startFakeCloudflare({ ...CF, activateAfterMs: 3_600_000, hostnameMode: "auto" });
cleanups.push(() => cf.close?.());
const ptb = await startFakeBackend();
cleanups.push(() => ptb.close());
const fakeAcct = ptb.accounts.find((a) => a.aid === "aid-ops");
const nowSec = Math.floor(Date.now() / 1000);
const FAKE_TOKEN = ptb.sign("aid-ops", nowSec, nowSec + 30 * 86400);
const routed = []; // { route, path, op }
const MUTATION_OK_REAL = /\b(newPtengineLogin|googleSecondVerification)\b/;
const ENGAGE = /\b(getEngageV4|queryEngageV4ListWithIds|queryHarnessExperienceList|getMultiVersionDetailReport|getEngageV4MetricsReport|getEngageV4CurveData|getEngageV4InsightReport|previewKey)\b/;
function routeOf(path, body) {
  if (path === "/graphql") {
    const qy = String(body?.query ?? "");
    if (/^\s*mutation\b/.test(qy) || /\bmutation\s/.test(qy)) return MUTATION_OK_REAL.test(qy) ? "real" : "fake";
    if (ENGAGE.test(qy)) return "fake";
    return "real";
  }
  if (path.startsWith("/api/v1/experience")) return "fake";
  if (path === "/api/v1/data-query") return /^experience/.test(String(body?.scenario ?? "")) || body?.params?.experienceId ? "fake" : "real";
  if (path === "/api/v1/data-query/catalog" || path === "/renewAuthToken") return "real";
  return "fake";
}
const opOf = (body) => /(?:query|mutation)\s+(\w+)/.exec(String(body?.query ?? ""))?.[1] ?? body?.scenario ?? "";
const hybrid = httpServer((req, res) => {
  const chunks = [];
  req.on("data", (d) => chunks.push(d));
  req.on("end", async () => {
    const raw = Buffer.concat(chunks);
    let body = null;
    try {
      body = raw.length ? JSON.parse(raw.toString("utf8")) : null;
    } catch {}
    const url = new URL(req.url ?? "/", "http://x");
    const route = req.method === "GET" && url.pathname !== "/graphql" ? (url.pathname.startsWith("/api/v1/experience") ? "fake" : "real") : routeOf(url.pathname, body);
    routed.push({ route, method: req.method, path: url.pathname, op: opOf(body) });
    const headers = { ...req.headers };
    for (const k of ["host", "content-length", "connection", "keep-alive", "transfer-encoding", "upgrade", "expect", "accept-encoding"]) delete headers[k];
    try {
      if (route === "fake") {
        const sid = String(req.headers.sid ?? body?.variables?.sid ?? body?.variables?.profileId ?? body?.profile_id ?? "");
        if (sid && !ptb.profiles.some((p) => p.sid === sid)) {
          ptb.profiles.push({ sid, name: "测试档案", area: "JP", domain: "", primaryDomain: "", timeZone: "Asia/Tokyo" });
          fakeAcct.profiles.push(sid);
        }
        headers.authorization = `Bearer ${FAKE_TOKEN}`;
        const u = new URL(ptb.url);
        const r2 = httpRequest({ host: u.hostname, port: u.port, path: req.url, method: req.method, headers: { ...headers, "content-length": raw.length } }, (r3) => {
          res.writeHead(r3.statusCode ?? 502, r3.headers);
          r3.pipe(res);
        });
        r2.on("error", (e) => (res.writeHead(502), res.end(String(e))));
        r2.end(raw);
      } else {
        const r = await fetch(PB.replace(/\/+$/, "") + req.url, { method: req.method, headers, body: ["GET", "HEAD"].includes(req.method) ? undefined : raw });
        const buf = Buffer.from(await r.arrayBuffer());
        const h = Object.fromEntries([...r.headers].filter(([k]) => !["content-encoding", "content-length", "transfer-encoding", "connection"].includes(k)));
        res.writeHead(r.status, h);
        res.end(buf);
      }
    } catch (e) {
      res.writeHead(502);
      res.end(String(e?.message ?? e));
    }
  });
});
await new Promise((r) => hybrid.listen(0, "127.0.0.1", r));
const HYBRID = `http://127.0.0.1:${hybrid.address().port}`;
cleanups.push(() => new Promise((r) => hybrid.close(r)));

// ---------------------------------------------------------------- 找测试账号里有区块配置与数据的页面（只读，直接读测试环境）
process.env.PTENGINE_BACKEND_URL = PB;
const C = await import("../server/integrations/ptengine/client.ts");
const acct = await C.ptengineLogin(PE, C.md5(PP));
const dq = async (sid, scenario, params) => (await C.ptengineJson({ token: acct.token, uid: acct.id, sid, path: "/api/v1/data-query", body: { profile_id: sid, scenario, params }, timeoutMs: 90_000, maxBytes: 4e6 })).body;
const rowsOf = (j) => {
  const r = j?.results?.[0];
  const n0 = (r?.metadata?.column_meta ?? []).map((c) => c.name);
  const cols = n0.length ? n0 : (r?.columns ?? []).map(String);
  return { rows: (r?.rows ?? []).map((row) => (Array.isArray(row) ? Object.fromEntries(cols.map((n, i) => [n, row[i]])) : row)), meta: r?.metadata ?? {} };
};
const profilesReal = await C.ptengineProfiles(acct.token, acct.id);
let found = null;
for (const p of profilesReal) {
  if (found) break;
  const l = await dq(p.sid, "heatmap_page_list", { kind: "pages", timeRange: { key: "lastDays", days: 30 }, limit: 30 }).catch(() => null);
  for (const u of rowsOf(l).rows.filter((r) => !r.locked && /^https?:\/\//.test(String(r.url))).map((r) => String(r.url)).slice(0, 15)) {
    const pc = rowsOf(await dq(p.sid, "page_block_metrics", { pageUrls: [u], deviceType: ["pc"], timeRange: { key: "lastDays", days: 30 } }).catch(() => null));
    if (pc.rows.length >= 3 && /^\/[A-Za-z0-9\-_/]*$/.test(new URL(u).pathname)) {
      found = { sid: p.sid, url: u, pc };
      break;
    }
  }
}
if (!found) throw new Error("测试账号里没找到有区块配置与数据、地址合规的页面");
const HOST = new URL(found.url).hostname;
const PATH = new URL(found.url).pathname.replace(/\/$/, "") || "/";
const pcNames = (found.pc.meta.configuredBlocks ?? []).filter((b) => String(b.deviceType ?? "pc") === "pc").map((b) => b.blockName);
console.log(`测试账号的页面：${pcNames.length} 块配置、${found.pc.rows.length} 行数据（地址不记录）`);

// ---------------------------------------------------------------- 起 Kumi（生产构建）
const SYSTEM = ["PATH", "HOME", "USER", "LOGNAME", "SHELL", "TMPDIR", "LANG", "TZ", "TERM"];
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => SYSTEM.includes(k) || k.startsWith("LC_")));
Object.assign(env, {
  KUMI_SKIP_DOTENV: "1", KUMI_MEMORY_CONSOLIDATION: "off", HOST: "127.0.0.1", PORT: String(PORT), DATA_DIR, DATABASE_URL: DB_URL,
  COOKIE_SECURE: "false", KUMI_PUBLIC_TUNNEL: "0", KUMI_PUBLIC_URL: BASE, KUMI_ENCRYPTION_KEY: KEY, RATE_LIMIT_DISABLED: "1", PRESTOP_DELAY_MS: "0", DRAIN_TIMEOUT_MS: "0",
  ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "localhost,127.0.0.1",
  CF_ACCOUNT_ID: CF.accountId, CF_API_TOKEN: CF.token, CF_API_BASE: cf.base, CF_PUBLISH_NAMESPACE: CF.namespace, CF_PUBLISH_URL_TEMPLATE: "https://{name}.apps.kumi-t34.dev/",
  CF_SAAS_ZONE_ID: CF.zoneId, CF_SAAS_CNAME_TARGET: TARGET, CF_EDGE_KV_NAMESPACE_ID: CF.kvNamespace, KUMI_FAKE_DNS_FILE: dnsFile,
  PTENGINE_BACKEND_URL: HYBRID, PTENGINE_ABTEST_WRITE: "on", PTENGINE_ONSITE_WRITE: "on",
  SCHEDULER_IDLE_POLL_MS: "1000", ABTEST_DAILY_INTERVAL_MS: "5000", ONSITE_DAILY_INTERVAL_MS: "5000", ONSITE_SYNC_INTERVAL_MS: "5000", ABTEST_PROMOTE_READBACK_MS: "300", ABTEST_PROMOTE_SETTLE_MS: "1000",
});
let logs = "";
kumi = spawn(process.execPath, ["dist/server.js", "--production"], { env, stdio: ["ignore", "pipe", "pipe"] });
kumi.stdout.on("data", (d) => (logs = (logs + d).slice(-400_000)));
kumi.stderr.on("data", (d) => (logs = (logs + d).slice(-400_000)));
console.log(`Kumi：PID ${kumi.pid}，${BASE}`);
for (let i = 0; ; i++) {
  if (kumi.exitCode !== null) throw new Error("服务退出：" + scrub(logs.slice(-2000)));
  if ((await fetch(BASE + "/api/readyz").catch(() => null))?.status === 200) break;
  if (i > 400) throw new Error("服务没起来");
  await sleep(500);
}
await q.connect();

let cookie = "";
let ws = "";
async function api(path, method = "GET", body) {
  const r = await fetch(BASE + "/api" + path, { method, headers: { "content-type": "application/json", origin: BASE, cookie, "x-locale": "zh", "x-time-zone": "Asia/Shanghai", ...(ws ? { "x-workspace-id": ws } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const sc = r.headers.get("set-cookie");
  if (sc) cookie = sc.split(";")[0];
  const text = await r.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {}
  return { status: r.status, body: json, text };
}
async function ok(path, method = "GET", body) {
  const r = await api(path, method, body);
  if (r.status >= 300) throw new Error(`${method} ${path} → ${r.status} ${scrub(r.text.slice(0, 400))}`);
  return r.body;
}
const OWNER = { email: `owner-${Date.now()}@example.test`, password: "test-only-password-928!" };
await ok("/auth/setup", "POST", { ...OWNER, name: "运营" });
ws = (await ok("/bootstrap")).workspace.id;
await ok("/resources", "POST", { kind: "provider", name: "真实模型", data: { protocol: MP || "anthropic", baseUrl: MU, model: MODEL_ID, contextWindow: 200000, maxRetries: 1 }, secret: MK });
const { turn } = await import("./stability/lib.mjs");
const client = { base: BASE, headers: () => ({ "content-type": "application/json", origin: BASE, cookie, "x-workspace-id": ws, "x-locale": "zh", "x-time-zone": "Asia/Shanghai" }), api: async (p, m, b, o = {}) => { const r = await api(p, m, b); if (!o.raw && r.status >= 300) throw new Error(`${m} ${p} → ${r.status}`); return o.raw ? { status: r.status, body: r.body } : r.body; } };
const say = (sid, input, o = {}) => turn(client, sid, input, { onAsk: "answer", onApproval: "stop", timeoutMs: 12 * 60_000, ...o });
const sessionJson = async (sid) => (await ok(`/sessions/${sid}`)) ?? {};
const blocksOf = (m) => (Array.isArray(m?.data?.content) ? m.data.content : Array.isArray(m?.content) ? m.content : []);
const textOf = (bs) => bs.filter((x) => x?.type === "text").map((x) => x.text).join("");
const lastReply = (msgs) => textOf(blocksOf([...msgs].reverse().find((m) => m.role === "assistant" && textOf(blocksOf(m)).trim()) ?? {}));
const pgq = async (sql, args = []) => (await q.query(sql, args)).rows;
async function waitFor(fn, ms, what) {
  const t = Date.now();
  for (;;) {
    const v = await fn().catch(() => undefined);
    if (v) return v;
    if (Date.now() - t > ms) throw new Error(`等不到：${what}`);
    await sleep(1000);
  }
}

// ---------------------------------------------------------------- 浏览器
const { chromium } = await import("playwright-core");
const browser = await chromium.launch({ executablePath: CHROME, headless: true });
cleanups.push(() => browser.close());
const ctxB = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "zh-CN" });
{
  const [name, ...rest] = cookie.split("=");
  await ctxB.addCookies([{ name, value: rest.join("="), url: BASE }]);
}
const page = await ctxB.newPage();
const pageErrors = [];
page.on("pageerror", (e) => pageErrors.push(e.message.slice(0, 200)));
let shotN = 0;
async function shot(name, w = 1440) {
  await page.setViewportSize({ width: w, height: 900 });
  await sleep(400);
  // 测试账号邮箱绝不进截图：页面上出现就先把那段文字换掉（档案详情「连接账号」）
  const leaked = await page.evaluate((e) => {
    let n = 0;
    const walk = (node) => {
      for (const c of node.childNodes) {
        if (c.nodeType === 3 && c.nodeValue.includes(e)) ((c.nodeValue = c.nodeValue.split(e).join("•••")), n++);
        else if (c.nodeType === 1) walk(c);
      }
    };
    walk(document.body);
    return n;
  }, PE);
  if (leaked) note(`截图 ${name} 前遮掉了 ${leaked} 处测试账号邮箱（档案连接账号）`);
  const html = await page.content();
  if (html.includes(PE)) throw new Error("页面里仍有测试账号邮箱，不截图");
  const file = join(OUT, `${String(++shotN).padStart(2, "0")}-${name}-${w}.png`);
  await page.screenshot({ path: file });
  return file;
}

let failed = false;
try {
  // ============================================================ 1 导入档案
  begin("1 导入档案");
  const login = await ok("/ptengine/login", "POST", { email: PE, password: PP });
  check(`测试账号登录、列出可导入的档案（${login.profiles?.length ?? 0} 个）`, login.step === "pick" && login.profiles?.some((p) => p.sid === found.sid), { step: login.step });
  const imp = await ok("/ptengine/import", "POST", { ticket: login.ticket, sids: [found.sid] });
  const prof = imp.imported?.[0];
  check("导入一个档案（有区块数据的那个）", !!prof?.assetId, imp);
  const PROFILE = prof.assetId;
  done();

  // ============================================================ 2 初始化清单
  begin("2 初始化清单");
  const { initItems } = await import("../shared/ptengine.ts");
  let init = await waitFor(async () => {
    const v = await ok(`/ptengine/profiles/${PROFILE}/init`);
    return v?.finishedAt ? v : undefined;
  }, 180_000, "初始化后台步骤做完");
  note(`初始化清单：${JSON.stringify(initItems(init))}；本体 ${init.ontology?.state}；推荐域名 ${JSON.stringify(init.recommend ?? init.suggestedHost ?? null)}`);
  check("初始化各项没有失败", !initItems(init).some((x) => x.tone === "failed"), initItems(init));
  if (init.ontology?.state === "later") {
    // 公共本体还空着：第一次打开首页时 Kumi 按默认口径生成（先答后建），数据包随之放进去
    const af = await ok("/ontology/answer-first", "POST", {});
    note(`先答后建：${af.state}`);
    init = await ok(`/ptengine/profiles/${PROFILE}/init`);
  }
  check(`本体接上了这个档案（${init.ontology?.state}）`, ["ready", "review"].includes(init.ontology?.state), init.ontology);
  await page.goto(`${BASE}/#/assets/${PROFILE}`);
  await sleep(3500);
  await shot("init-checklist");
  done();

  // ============================================================ 3 添加域名
  begin("3 添加域名");
  const dom = await ok("/domains", "POST", { host: HOST, profileAssetId: PROFILE });
  const dnsMap = {};
  const writeDns = async () => {
    const recs = (await ok(`/domains/${dom.id}`)).records ?? [];
    for (const r of recs) {
      if (r.type === "TXT") (dnsMap[r.name] ??= { txt: [] }).txt.includes(r.value) || dnsMap[r.name].txt.push(r.value);
      else dnsMap[r.name] = { ...(dnsMap[r.name] ?? {}), cname: r.value };
    }
    writeFileSync(dnsFile, JSON.stringify(dnsMap));
  };
  await writeDns();
  await api(`/domains/${dom.id}/check`, "POST", {});
  await sleep(3000);
  await writeDns();
  cf.setHostname(HOST, { status: "active", sslStatus: "active" });
  await sleep(11_000); // 同一域名 10 秒内只认一次「立即检测」
  await api(`/domains/${dom.id}/check`, "POST", {});
  const domV = await waitFor(async () => {
    const v = await ok(`/domains/${dom.id}`);
    if (v.status !== "active") await api(`/domains/${dom.id}/check`, "POST", {});
    return v.status === "active" ? v : undefined;
  }, 120_000, "域名已连接");
  check(`域名已连接（状态 ${domV.status}，Ptengine 采集：${domV.ptengineReg}）`, !!domV, domV);
  if (domV.ptengineReg !== "covered") {
    // CP-1 / CP-14 第 1 项：把这个主机登记进测试档案的采集域名是对测试环境的写，未授权——Kumi 照实给「需要你在 Ptengine 里登记」；这里按已登记往下走
    note(`Ptengine 采集：${domV.ptengineReg}（这个主机不在测试档案的采集域名里，Kumi 正确提示要去 Ptengine 登记；登记是测试环境写操作、未授权，按已登记继续）`);
    await page.goto(`${BASE}/#/assets/${dom.id}`);
    await sleep(2500);
    await shot("domain-needs-registration");
    await pgq(`UPDATE domains SET "ptengineReg" = 'covered' WHERE id = $1`, [dom.id]);
  }
  await page.goto(`${BASE}/#/assets/${dom.id}`);
  await sleep(2500);
  await shot("domain-connected");
  done();

  // ============================================================ 4 建落地页并发布到域名
  begin("4 发布到域名");
  const before = new Set(((await ok("/landing-pages")).pages ?? []).map((p) => p.id));
  const lpSession = (await ok("/sessions", "POST", { name: "试用装落地页" })).id;
  const st = await say(lpSession, `帮我做一个落地页：CICA 修护精华 7 天试用装，给换季容易泛红的 25–35 岁女性看，要有首屏、成分证据、用户评价、常见问题和领取试用装，一共 ${Math.min(Math.max(pcNames.length, 4), 8)} 个区块左右。按你的建议直接做，不用再问我。`);
  const lp = ((await ok("/landing-pages")).pages ?? []).find((p) => !before.has(p.id));
  check(`真实模型建出落地页（${Math.round((Date.now() - timings[step]) / 1000)} 秒）`, st.status === "completed" && !!lp, { status: st.status, asks: st.asks.length });
  const PAGE = lp.id;
  let lpRec = await ok(`/landing-pages/${PAGE}`);
  // 去掉挡发布的占位图等：交给 AI 改，再按产品的检查发布
  let pub = await api(`/landing-pages/${PAGE}/publish`, "POST", { domainId: dom.id, path: PATH });
  for (let i = 0; i < 2 && pub.status >= 300; i++) {
    const why = JSON.stringify(pub.body?.details ?? pub.body).slice(0, 1500);
    note(`发布被发布前检查挡住（${pub.body?.code}）：${why.slice(0, 400)}；像真实用户一样请 AI 先改好`);
    await say(lpSession, `点发布时被挡住了，检查结果是：${why}\n帮我把这些问题改好（占位图先去掉，没有的信息就删掉那一段），改好告诉我。`, { onApproval: "reject" });
    pub = await api(`/landing-pages/${PAGE}/publish`, "POST", { domainId: dom.id, path: PATH });
  }
  lpRec = await ok(`/landing-pages/${PAGE}`);
  if (!check(`发布到测试域名上与测试账号那一页同一地址`, pub.status < 300 && lpRec.status === "published" && (lpRec.url === found.url.replace(/\/$/, "") || lpRec.url === found.url), { status: pub.status, code: pub.body?.code, url: lpRec.url === found.url })) throw new Error("发布到域名没成");
  const routes = JSON.stringify(cf.kv ?? {}).includes(HOST) || JSON.stringify([...(cf.kvStore?.entries?.() ?? [])]).includes(HOST);
  note(`边缘路径表里有这个主机：${routes}`);
  // ① 区块配置：CP-4 未授权写，把「这一版写进 Ptengine 的配置」记成 Ptengine 里现有的那份（按块序对位）
  const secIds = [...String(lpRec.draft).matchAll(/<section[^>]*data-pt-id="([^"]+)"/g)].map((m) => m[1]);
  const n = Math.min(secIds.length, pcNames.length);
  const bc = (await pgq(`SELECT * FROM landing_page_block_configs WHERE "pageId" = $1`, [PAGE]))[0];
  note(`区块配置状态（开关关着）：${bc?.status}；页面 ${secIds.length} 块、Ptengine 配置 ${pcNames.length} 块，对位 ${n} 块`);
  {
    const { initDb } = await import("../server/db/data-source.ts");
    await initDb({});
    const { putBlob } = await import("../server/blobs/store.ts");
    const pv = Number((await pgq(`SELECT "publishedVersion" FROM landing_pages WHERE id = $1`, [PAGE]))[0].publishedVersion);
    const blocks = secIds.slice(0, n).map((id, i) => ({ id, name: pcNames[i], yStart: i * 400, yEnd: (i + 1) * 400 }));
    const snap = { sid: found.sid, url: found.url, version: pv, name: lpRec.name, blocks: secIds.slice(0, n).map((id, i) => ({ id, name: pcNames[i], selector: `[data-pt-block="${id}"]` })), devices: { PC: { width: 1440, height: n * 400, stable: true, blocks }, MOBILE: { width: 375, height: n * 400, stable: true, blocks } } };
    const ref = await putBlob(ws, JSON.stringify(snap));
    const now = Date.now();
    await pgq(`UPDATE landing_page_block_configs SET status = 'written', reason = NULL, url = $2, sid = $8, version = $4, blocks = $7, "writtenAt" = $3, "writtenVersion" = $4, "writtenConfigSha" = $5, "configSha" = $5, "updatedAt" = $6 WHERE "pageId" = $1`, [PAGE, found.url, now - 31 * 86_400_000, pv, ref.sha, now, n, found.sid]);
    const an = await ok(`/landing-pages/${PAGE}/analysis`).catch((e) => ({ error: e.message }));
    note(`「数据」页签「Ptengine 分析」：${an.state ?? an.analysis?.state ?? JSON.stringify(an).slice(0, 200)}，级别 ${an.level ?? an.analysis?.level}`);
    await pgq(`UPDATE landing_page_versions SET "publishedAt" = $3, "liveUrl" = $4 WHERE "pageId" = $1 AND version = $2`, [PAGE, pv, now - 31 * 86_400_000, found.url]);
  }
  done();

  // ============================================================ 5 编辑器区块数据
  begin("5 编辑器区块数据");
  const bm = await ok(`/landing-pages/${PAGE}/block-metrics?device=pc&fresh=1`);
  const withData = (bm.blocks ?? []).filter((b) => b.metrics);
  check(`区块数据是真实的（level ${bm.level}，${withData.length} 块有数，范围 ${bm.range?.from}–${bm.range?.to}）`, bm.level === "blocks" && withData.length >= 1, { level: bm.level, fallback: bm.fallback, state: bm.state?.state, blocks: (bm.blocks ?? []).length });
  // 与测试环境直接读的同一组数逐块核对（同一范围）
  const direct = rowsOf(await dq(found.sid, "page_block_metrics", { pageUrls: [found.url], deviceType: ["pc"], timeRange: { key: "custom", startTime: bm.range?.from, endTime: bm.range?.to } }));
  const mism = withData.filter((b, i) => {
    const row = direct.rows.find((r) => String(r.blockName ?? r.block_name ?? "") === pcNames[secIds.indexOf(b.id)]);
    return !row || Number(row.impressionNumber ?? row.impressions) !== Number(b.metrics.impressions);
  });
  check(`Kumi 区块数据与测试环境同参数直接读的曝光数一致（${withData.length} 块，对不上 ${mism.length}）`, mism.length === 0, mism.slice(0, 3));
  await page.goto(`${BASE}/#/landing-pages/${PAGE}/edit/data`);
  await page.waitForSelector("[data-lp-canvas-mount] iframe", { timeout: 60_000 });
  const bar = await page.waitForSelector("[data-lp-data-bar]", { timeout: 90_000 }).catch(() => null);
  check("编辑器里打开区块数据层，画布上每块有数据条", !!bar, "没有 data-lp-data-bar");
  await sleep(1500);
  await shot("editor-block-data");
  done();

  // ============================================================ 6 AI 建议采用并撤回（编辑器 AI 面板，真实模型）
  begin("6 AI 建议采用并撤回");
  {
    const draftOf = async () => (await ok(`/landing-pages/${PAGE}`)).draft;
    const revs = async () => (await pgq(`SELECT rev, label, source, origin FROM module_revisions WHERE "assetId" = $1 ORDER BY rev`, [PAGE]));
    const open = await page.$eval("[data-lp-ai-toggle]", (e) => e.getAttribute("aria-pressed")).catch(() => null);
    if (open === "false") await page.click("[data-lp-ai-toggle]");
    await page.waitForSelector("[data-ai-panel] [data-composer-root]", { timeout: 20_000 });
    const chips = await page.$$eval("[data-ai-chip]", (els) => els.map((e) => e.getAttribute("data-ai-chip")));
    check("数据层开着时 AI 输入框上方有「根据区块数据给建议」", chips.includes("block-suggest"), chips);
    const d0 = await draftOf();
    const r0 = (await revs()).length;
    const t = Date.now();
    await page.click('[data-ai-chip="block-suggest"]');
    await page.waitForSelector("[data-lp-suggestions] [data-lp-suggestion]", { timeout: 480_000 });
    await page.waitForFunction(() => !document.querySelector("[data-ai-panel] [aria-label='停止']"), null, { timeout: 480_000 }).catch(() => {});
    await sleep(1500);
    const card = await page.$$eval("[data-lp-suggestion]", (els) => els.map((e) => ({ key: e.getAttribute("data-lp-suggestion"), evidence: [...e.querySelectorAll("[data-lp-evidence]")].map((x) => x.textContent) })));
    check(`真实模型 ${Math.round((Date.now() - t) / 1000)} 秒给出 ${card.length} 条建议，每条带证据（数字由服务端从区块数据取）`, card.length >= 1 && card.every((c) => c.evidence.length >= 1 && /\d/.test(c.evidence[0])), card);
    check("给建议不改页面", (await draftOf()) === d0 && (await revs()).length === r0, "草稿变了");
    await page.$eval("[data-lp-suggestions]", (e) => e.scrollIntoView({ block: "start" }));
    await shot("ai-suggestions");
    await page.click('[data-lp-suggestion="s1"] [data-lp-suggestion-adopt]');
    await page.waitForSelector('[data-sonner-toast]:has-text("已改")', { timeout: 30_000 });
    await sleep(1200);
    const r1 = await revs();
    check("采用 = 一笔可撤回修订（区块数据建议：…（依据：…）），没有自动发布", r1.length === r0 + 1 && /^区块数据建议：/.test(r1.at(-1)?.label ?? "") && (await ok(`/landing-pages/${PAGE}`)).hasUnpublishedChanges, r1.at(-1));
    await shot("ai-adopted");
    const tb = await page.$('[data-sonner-toast]:has-text("已改") button:has-text("撤回")');
    if (tb) await tb.click();
    else await page.click('[data-lp-suggestion="s1"] [data-lp-suggestion-undo]');
    await page.waitForSelector('[data-sonner-toast]:has-text("已撤回")', { timeout: 20_000 });
    await sleep(2500);
    check("撤回后草稿回到采用前、卡上「已撤回」", (await draftOf()) === d0 && (await page.$eval('[data-lp-suggestion="s1"]', (e) => e.getAttribute("data-status"))) === "undone", "没回去");
    await shot("ai-undone");
  }
  done();

  // ============================================================ 7 新建 A/B 测试（真实模型）并发布（假后端）
  begin("7 A/B 测试发布");
  const pre = await ok(`/landing-pages/${PAGE}/ab-test-prereq`);
  check(`A/B 前提检查通过（真实档案套餐：${pre.ok ? "含 A/B" : pre.code}）`, pre.ok === true || !pre.code, pre);
  const HEAD_B = "换季泛红，先稳住再说";
  const abSes = (await ok("/sessions", "POST", { name: "A/B", build: { kind: "landing_page", target: { id: PAGE } } })).id;
  const abRun = await say(abSes, `把首屏标题改成「${HEAD_B}」做成 A/B 测试，先别发布`);
  const tests = (await ok(`/landing-pages/${PAGE}/ab-tests`)).tests ?? [];
  const test = tests[0];
  const varSrc = test ? (await ok(`/ab-tests/${test.id}/variant`)).source : "";
  check(`真实模型建出 A/B 测试、版本 B 里有新标题、原版没动（${abRun.status}）`, !!test && varSrc.includes(HEAD_B) && !(await ok(`/landing-pages/${PAGE}`)).draft.includes(HEAD_B), { status: abRun.status, tests: tests.length });
  const TEST = test.id;
  let tv = await ok(`/ab-tests/${TEST}`);
  if (!tv.settings?.goal) {
    const goals = tv.goals ?? tv.goalOptions ?? [];
    const g = goals.find((x) => x.goalId || x.id);
    await ok(`/ab-tests/${TEST}`, "PATCH", { settings: { goal: g ? { kind: "ptengine_goal", goalId: g.goalId ?? g.id } : { kind: "form_submit" } } }).catch((e) => note("设目标：" + e.message));
    tv = await ok(`/ab-tests/${TEST}`);
  }
  note(`A/B 目标：${JSON.stringify(tv.settings?.goal)}`);
  let pplan = await ok(`/ab-tests/${TEST}/publish-plan`);
  const unmapped = (pplan.blocking ?? []).find((b) => b.code === "abtest_goal_unmapped");
  if (unmapped?.details?.goals?.length) {
    // 档案里没有 Kumi 表单事件的目标（CP-8）：照卡上的说明，从档案已有的目标里选一个（真实目标列表，只读）
    const g = unmapped.details.goals[0];
    note(`目标：档案里没有 kumi_form_submit 事件目标，按卡上的说明从档案已有的 ${unmapped.details.goals.length} 个目标里选「${g.name}」`);
    await ok(`/ab-tests/${TEST}`, "PATCH", { settings: { goal: { kind: "ptengine_goal", goalId: g.id } } });
    pplan = await ok(`/ab-tests/${TEST}/publish-plan`);
  }
  if (!check("发布确认卡没有阻止项", !(pplan.blocking ?? []).length, pplan.blocking)) throw new Error("A/B 发布卡有阻止项");
  await shot("abtest-before-publish");
  await ok(`/ab-tests/${TEST}/publish`, "POST", { fingerprint: pplan.fingerprint });
  tv = await waitFor(async () => {
    const v = await ok(`/ab-tests/${TEST}`);
    return v.status === "running" || v.publish?.failed ? v : undefined;
  }, 240_000, "A/B 测试中");
  check(`人确认后发布成功：测试中（4.0 记录写在假后端）`, tv.status === "running" && !!tv.engageId && ptb.engages.has(tv.engageId), { status: tv.status, failed: tv.publish?.failed });
  done();

  // ============================================================ 8 推全
  begin("8 推全");
  {
    const e = ptb.engages.get(tv.engageId);
    const ctrl = e.versions.find((x) => x.controlGroup).id;
    const b = e.versions.find((x) => !x.controlGroup).id;
    const today = new Date().toISOString().slice(0, 10);
    const addDays = (d, k) => new Date(Date.parse(`${d}T00:00:00Z`) + k * 86_400_000).toISOString().slice(0, 10);
    const days = (v, c) => Object.fromEntries([9, 8, 7, 6, 5, 4, 3, 2, 1, 0].map((k) => [addDays(today, -k), { views: v, conversions: c }]));
    ptb.abData.set(ctrl, { views: 2400, conversions: 240, days: days(240, 24) });
    ptb.abData.set(b, { views: 2380, conversions: 330, days: days(238, 33) });
    ptb.abProbBy.set(b, 0.98);
    ptb.abProbBy.set(ctrl, 0.02);
    await pgq(`UPDATE ab_tests SET "publishedAt" = $2 WHERE id = $1`, [TEST, Date.now() - 10 * 86_400_000]);
    const rep = await ok(`/ab-tests/${TEST}/report?refresh=1`);
    check(`报告判出版本 B 胜出（${rep.judgement?.status}）`, rep.judgement?.status === "winner", rep.judgement);
    await page.goto(`${BASE}/#/assets/${TEST}`);
    await sleep(3000);
    await shot("abtest-running");
    const pr = await ok(`/ab-tests/${TEST}/promote-plan`);
    await ok(`/ab-tests/${TEST}/promote`, "POST", { fingerprint: pr.fingerprint });
    const waitEnd = await waitFor(async () => {
      const v = await ok(`/ab-tests/${TEST}`);
      return v.status === "promoted" || (v.end?.exits ?? []).includes("skip_wait") || (v.end?.failed && v.end.failed.code !== "abtest_promote_not_live") ? v : undefined;
    }, 300_000, "推全走到回读或完成");
    if (waitEnd.status !== "promoted" && (waitEnd.end?.exits ?? []).includes("skip_wait")) {
      note("推全停在「等新页面生效」：测试环境里客户域名的真实 DNS 没指向 Kumi，回读不到——用产品给的「跳过等待」出口（与第 3 期验收同一情况）");
      await ok(`/ab-tests/${TEST}/end/skip-wait`, "POST", {});
    }
    const fin = await waitFor(async () => {
      const v = await ok(`/ab-tests/${TEST}`);
      return v.status === "promoted" || v.end?.failed ? v : undefined;
    }, 240_000, "推全完成");
    const page2 = await ok(`/landing-pages/${PAGE}`);
    check(`推全完成：页面线上版是版本 B 的标题、Ptengine 记录已停（${fin.status}）`, fin.status === "promoted" && page2.draft.includes(HEAD_B) && ptb.engages.get(tv.engageId).status === "PAUSE", { status: fin.status, failed: fin.end?.failed });
    const art = String(cf.fetchApp ? JSON.stringify(cf.fetchApp((await import("../shared/landing-pages/source.ts")).pageScriptName(PAGE), "/index.html")?.body ?? "") : "");
    check("边缘上的成品是推全后的版本（含版本 B 的标题）", art.includes(HEAD_B), art.slice(0, 120));
  }
  done();

  // ============================================================ 9 从企划画像新建站内触达（真实模型）
  begin("9 从企划画像新建站内触达");
  const beforePlans = new Set(((await ok("/plans")).plans ?? []).map((p) => p.id));
  const planSes = (await ok("/sessions", "POST", { name: "冬季企划" })).id;
  await say(planSes, "帮我做一个企划：CICA 修护精华的冬季拉新，主要对象是换季容易泛红的 25–35 岁女性，渠道是 Meta 广告加落地页。按你的建议直接做，不用再问我。");
  const plan = ((await ok("/plans")).plans ?? []).find((p) => !beforePlans.has(p.id));
  let planV = plan ? await ok(`/plans/${plan.id}`) : null;
  const cand = planV?.candidates?.messaging;
  if (cand?.hash) await ok(`/plans/${plan.id}/candidates/messaging/adopt`, "POST", { hash: cand.hash });
  planV = plan ? await ok(`/plans/${plan.id}`) : null;
  const persona = planV?.draft?.messaging?.personas?.[0]?.name;
  check(`真实模型出企划候选、人采用后有画像（「${persona ?? ""}」）`, !!persona, { plan: !!plan, cand: !!cand });
  const sug = await api("/onsite-messages/persona-suggestions", "POST", { planId: plan.id, persona, profileId: PROFILE });
  note(`画像的人群推荐：${sug.status} ${JSON.stringify(sug.body).slice(0, 300)}`);
  const seg = sug.body?.segments?.[0] ?? sug.body?.items?.[0];
  if (seg?.ref ?? seg?.segment) await api("/onsite-messages/persona-link", "POST", { planId: plan.id, persona, segment: seg.ref ?? seg.segment });
  const om = await ok("/onsite-messages", "POST", { start: "persona", ref: { planId: plan.id, name: persona }, target: { pageId: PAGE }, profileId: PROFILE, form: "popup" });
  if (!(seg?.ref ?? seg?.segment) && sug.body?.conditions?.conditions?.length) {
    // AI 推荐的是条件人群（这个档案的分群里没有贴合画像的）：照推荐用条件人群
    const cur = await ok(`/onsite-messages/${om.id}`);
    const r = await api(`/onsite-messages/${om.id}/targeting`, "PUT", { baseUpdatedAt: cur.updatedAt, audience: { source: "condition", conditions: sug.body.conditions.conditions }, rules: cur.rules });
    note(`采用 AI 推荐的条件人群（${sug.body.conditions.reason}）：${r.status} ${r.body?.code ?? ""}`);
  } else if (!(seg?.ref ?? seg?.segment)) {
    // 这个档案在 Ptengine 里没有分群、AI 也没给条件人群：前提检查给「改成全部访客」，照它选
    const cur = await ok(`/onsite-messages/${om.id}`);
    const r = await api(`/onsite-messages/${om.id}/targeting`, "PUT", { baseUpdatedAt: cur.updatedAt, audience: { source: "all" }, rules: cur.rules });
    note(`没有可推荐的人群，改成全部访客：${r.status} ${r.body?.code ?? ""}`);
  }
  const tg = Date.now();
  const gen = await api(`/onsite-messages/${om.id}/generate`, "POST", { baseRev: 0 });
  const cr = gen.status === 200 ? await ok(`/onsite-messages/${om.id}/creative`) : null;
  check(`真实模型 ${Math.round((Date.now() - tg) / 1000)} 秒出弹窗文案 + 规则建议 + 依据`, gen.status === 200 && !!cr?.basis?.line && String(cr?.source ?? "").length > 50, { status: gen.status, body: gen.body?.code });
  await page.goto(`${BASE}/#/onsite-messages/${om.id}`);
  await sleep(4000);
  await shot("onsite-creative");
  done();

  // ============================================================ 10 站内触达发布（假后端）
  begin("10 站内触达发布");
  const opp = await ok("/onsite-messages/publish-plan", "POST", { ids: [om.id] });
  if (!check("发布确认卡没有阻止项", !(opp.blocking ?? []).length, opp.blocking)) throw new Error("站内触达发布卡有阻止项");
  await ok("/onsite-messages/publish", "POST", { ids: [om.id], fingerprint: opp.fingerprint });
  const live = await waitFor(async () => {
    const v = await ok(`/onsite-messages/${om.id}`);
    return v.status === "live" || v.error || v.job?.failed ? v : undefined;
  }, 240_000, "投放中");
  check(`人确认后投放中（4.0 POPUP 记录写在假后端）`, live.status === "live" && ptb.engages.get(live.engageId)?.engageType === "POPUP", { status: live.status, err: live.error ?? live.job?.failed });
  done();

  // ============================================================ 11 数据回到本体
  begin("11 数据回到本体");
  {
    const today = new Date().toISOString().slice(0, 10);
    const addDays = (d, k) => new Date(Date.parse(`${d}T00:00:00Z`) + k * 86_400_000).toISOString().slice(0, 10);
    ptb.onsiteData.set(live.engageId, Object.fromEntries([8, 7, 6, 5, 4, 3, 2, 1, 0].map((k) => [addDays(today, -k), { pc: { views: 140, clicks: 12, closes: 40 }, mobile: { views: 110, clicks: 6, closes: 38 } }])));
    await pgq(`UPDATE onsite_messages SET "publishedAt" = $2 WHERE id = $1`, [om.id, Date.now() - 9 * 86_400_000]);
    const orep = await ok(`/onsite-messages/${om.id}/report?refresh=1`);
    check(`数据页签有数（曝光 ${orep.totals?.views ?? orep.kpi?.views ?? "?"}）`, JSON.stringify(orep).includes("views"), JSON.stringify(orep).slice(0, 300));
    const types = await waitFor(async () => {
      const r = await pgq(`SELECT type, count(*)::int AS n FROM onto_objects WHERE "workspaceId" = $1 AND "deletedAt" IS NULL GROUP BY type`, [ws]);
      const m = Object.fromEntries(r.map((x) => [x.type, x.n]));
      return Object.keys(m).some((k) => /onsite/.test(k)) && Object.keys(m).some((k) => /ab_test/.test(k)) ? m : undefined;
    }, 120_000, "本体里有 A/B 与站内触达的对象");
    note(`本体对象：${JSON.stringify(types)}`);
    check("A/B 测试与站内触达的日成绩写进了本体", Object.keys(types).some((k) => /ab_test_daily|ab_variant|ab_test/.test(k)) && Object.keys(types).some((k) => /onsite/.test(k)), types);
    const sp = await ok(`/onsite-messages/${om.id}/stop-plan?conclusion=1`);
    await ok(`/onsite-messages/${om.id}/stop`, "POST", { fingerprint: sp.fingerprint, conclusion: true, note: "换季画像在试用装页的第一轮" });
    const stopped = await waitFor(async () => {
      const v = await ok(`/onsite-messages/${om.id}`);
      return v.status === "stopped" ? v : undefined;
    }, 120_000, "已停止");
    const after = await ok(`/onsite-messages/${om.id}/report`);
    check(`停止时记了一条结论（「${String(after.learnings?.[0]?.sentence ?? "").slice(0, 60)}」）`, !!stopped && (after.learnings ?? []).length >= 1, after.learnings);
    const abv = await ok(`/ab-tests/${TEST}`);
    check(`A/B 推全写了结论（${String(abv.conclusion?.sentence ?? JSON.stringify(abv.conclusion ?? null)).slice(0, 60)}）`, !!abv.conclusion, abv.conclusion);
  }
  done();

  // ============================================================ 12 新企划引用 A/B 与站内触达的结论（真实模型）
  begin("12 新企划引用结论");
  {
    const p2 = await ok("/plans", "POST", { name: "CICA 春季企划" });
    const point = (key, bullet, details) => ({ key, bullet, point: details, details });
    await ok(`/plans/${p2.id}/draft`, "PUT", { baseRev: p2.draftRev, messaging: { personas: [{ name: persona, analysis: [point("situation", "要完成的任务", "换季时想要不刺激、马上能用的修护")] }] } });
    const ses = (await ok("/sessions", "POST", { name: "结论回流", build: { kind: "plan", target: { id: p2.id } } })).id;
    const t = Date.now();
    const r = await say(ses, `给「${persona}」这个画像定诉求和首屏之前，先看看以前在「${lpRec.name}」这页和对这群人做过的 A/B 测试、站内触达效果怎么样，再给建议。`, { onApproval: "reject" });
    const sj = JSON.stringify(await sessionJson(ses));
    const msgs = (await sessionJson(ses)).messages ?? [];
    const reply = lastReply(msgs);
    writeFileSync(join(OUT, "new-plan-reply.txt"), scrub(reply));
    check(`新企划会话（${Math.round((Date.now() - t) / 1000)} 秒）：查背景（find_context）拿到 A/B 测试的结论`, sj.includes("find_context") && sj.includes(`abtest:${TEST}`), { status: r.status });
    check("同一会话也拿到站内触达的结论", sj.includes(`onsite:${om.id}:`), "没命中 onsite 结论");
    check("回答里引用了 A/B 与站内触达的结论（提到版本 B / 胜出 / 弹窗 / 站内触达）", /A\/B|版本 B|胜出/.test(reply) && /站内触达|弹窗/.test(reply), reply.slice(-600));
  }
  done();
} catch (e) {
  failed = true;
  check("旅程异常", false, scrub(e?.stack?.split("\n").slice(0, 6).join(" | ") || e));
  writeFileSync(join(OUT, "server.log"), scrub(logs.slice(-300_000)));
} finally {
  const realWrites = routed.filter((r) => r.route === "real" && (/mutation/i.test(r.op) || !["POST", "GET"].includes(r.method) || /^(create|update|delete|publish|pause|save|add|remove|set|stop)/i.test(r.op)));
  step = "安全";
  check(`浏览器里没有未捕获的页面错误（${pageErrors.length}）`, pageErrors.length === 0, pageErrors.slice(0, 3));
  check(`发往测试环境的写 = 0（转发 ${routed.filter((r) => r.route === "real").length} 次真实只读、${routed.filter((r) => r.route === "fake").length} 次假后端）`, realWrites.length === 0, realWrites);
  const ops = {};
  for (const r of routed) ops[`${r.route} ${r.path} ${r.op}`] = (ops[`${r.route} ${r.path} ${r.op}`] ?? 0) + 1;
  const bad = results.filter((r) => !r.ok);
  writeFileSync(join(OUT, "report.json"), scrub(JSON.stringify({ at: new Date().toISOString(), model: MODEL_ID, results, notes, timings, routed: ops, pageErrors }, null, 2)));
  console.log(`\n${results.length - bad.length}/${results.length} 通过${bad.length ? "；没过：" + bad.map((b) => `[${b.step}] ${b.name}`).join(" | ") : ""}`);
  console.log("各段耗时（秒）：", JSON.stringify(Object.fromEntries(Object.entries(timings).map(([k, v]) => [k, Math.round(v / 1000)]))));
  if (pageErrors.length) console.log("页面错误：", pageErrors.slice(0, 5));
  if (bad.length || failed) process.exitCode = 1;
  await cleanup();
}
process.exit(process.exitCode ?? 0);
