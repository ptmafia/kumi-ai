// Ptengine 原生接入第 1 期验收走查（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 11；设计 2026-11-22-ptengine-native-design.md §2.8 九条；
// 整改清单 2026-11-22-native-p1-no-compromise.md 的新增能力一并验收）。可重复运行，全部本地假服务，不调用任何真实 Cloudflare 接口：
//   - 假 Cloudflare API（sandbox/local-cloud/cf-api.mjs：自定义主机名含提前签发 TXT、o2o- / taken- / fail- 前缀，边缘 KV，脚本）；
//   - 本地边缘（sandbox/local-cloud/edge.mjs：workerd 里跑真实的分发 Worker，客户域名用 *.localhost）；
//   - 假 DNS 文件（KUMI_FAKE_DNS_FILE）、假 Ptengine 后端（tests/helpers/fake-ptengine-backend.ts）、假对象存储（tests/helpers/cluster.ts startFakeS3）；
//   - 两个生产构建的 Kumi 实例（dist/server.js --production），各自独立的 DATA_DIR，共享一个临时 pg 库与对象存储（第 8 条双实例）。
// 第 4 / 7 条的真实账号部分（NATIVE_WALK_REAL=1）：另起一个实例连 Ptengine 测试环境，只做登录与只读接口；凭据只从环境变量读
// （先 `set -a; . ~/.kumi-ptengine-test.env; set +a`），脚本不打印、不落盘账号与密码，截图里不出现账号邮箱。
//
// 用法：npm run build && node --import tsx scripts/native-p1-walkthrough.mjs
// 环境变量：NATIVE_WALK_PARTS=api,ui（默认两段都跑）、NATIVE_WALK_REAL=1、NATIVE_WALK_OUT（截图与 report.json，默认临时目录）、
//   NATIVE_WALK_PG（pg 管理连接，默认 postgres://postgres:postgres@127.0.0.1:5433/postgres；走查库临时建、跑完删）、CHROME_PATH、NATIVE_WALK_KEEP=1（失败时保留临时目录）。
// 结果：逐条打印「✓ / ✗ 第 N 条 · 验了什么」，写 report.json；有 ✗ 退出码 1。
import { spawn } from "node:child_process";
import { request as httpRequest } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { deflateSync } from "node:zlib";
import { randomBytes } from "node:crypto";
import pg from "pg";
import { chromium } from "playwright-core";
import { walkthroughEnv } from "./walkthrough-env.mjs";
import { startFakeCloudflare } from "../sandbox/local-cloud/cf-api.mjs";
import { startLocalEdge } from "../sandbox/local-cloud/edge.mjs";
import { startFakeBackend } from "../tests/helpers/fake-ptengine-backend.ts";
import { startFakeS3, freePort, testEncryptionKey } from "../tests/helpers/cluster.ts";
import { core } from "../server/landing-pages/core.ts";
import { setFontFamiliesOn, declaredOf } from "../shared/fonts/declaration.ts";
import { translate } from "../shared/i18n/index.ts";

if (!existsSync("dist/server.js")) throw new Error("先运行 npm run build");
const PARTS = new Set((process.env.NATIVE_WALK_PARTS || "api,ui").split(","));
const REAL = process.env.NATIVE_WALK_REAL === "1";
const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const OUT = process.env.NATIVE_WALK_OUT || mkdtempSync(join(tmpdir(), "kumi-native-p1-out-"));
mkdirSync(OUT, { recursive: true });
const PG_ADMIN = process.env.NATIVE_WALK_PG || "postgres://postgres:postgres@127.0.0.1:5433/postgres";
const tmp = mkdtempSync(join(tmpdir(), "kumi-native-p1-"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const t0 = Date.now();
const W = [
  { name: "1440", width: 1440, height: 900 },
  { name: "1024", width: 1024, height: 768 },
];
/** 简体中文才有的字（日文界面里出现说明漏翻）；用户内容（[data-user-content]）不算 */
const ZH_ONLY = /[这们设检测证书签发页录为时应链还没让给码择删认归档]/;

// ---------------------------------------------------------------- 结果
/** @type {{ item: string; name: string; ok: boolean; detail?: string }[]} */
const results = [];
/** 没验的项（要写进报告，不算通过） */
const untested = [];
const check = (item, name, ok, detail = "") => {
  results.push({ item, name, ok: !!ok, detail: ok ? "" : String(detail).slice(0, 600) });
  console.log(`${ok ? "✓" : "✗"} [${item}] ${name}${ok ? "" : `  —— ${String(detail).slice(0, 600)}`}`);
  return !!ok;
};
/** 界面走查失败时截一张图（uiWalk 里设） */
let onFail = null;
const step = async (item, name, fn) => {
  try {
    await fn();
  } catch (e) {
    check(item, name + "（异常）", false, e?.stack?.split("\n").slice(0, 3).join(" | ") || e);
    if (onFail) await onFail(name).catch(() => {});
  }
};
const until = async (fn, ms, what) => {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    last = await fn();
    if (last) return last;
    await sleep(400);
  }
  throw new Error(`等不到：${what}`);
};

// ---------------------------------------------------------------- 假服务
const pgAdmin = new pg.Client({ connectionString: PG_ADMIN });
await pgAdmin.connect();
const dbNames = [];
const createDb = async (tag) => {
  const name = `kumi_t11w_${tag}_${randomBytes(3).toString("hex")}`;
  await pgAdmin.query(`CREATE DATABASE ${name}`);
  dbNames.push(name);
  return PG_ADMIN.replace(/\/[^/]*$/, `/${name}`);
};

const dnsFile = join(tmp, "dns.json");
const dns = {};
writeFileSync(dnsFile, "{}");
const setDns = (patch) => {
  for (const [k, v] of Object.entries(patch)) {
    if (v === null) delete dns[k];
    else dns[k] = v;
  }
  writeFileSync(dnsFile, JSON.stringify(dns));
};
const CNAME_TARGET = "domains.apps.localhost";
const CF = { token: "walk-token", accountId: "local", namespace: "kumi-apps-local", zoneId: "local-saas", kvNamespace: "kumi-edge-local", secret: "walk-dispatch-secret" };
const scriptsDir = join(tmp, "cf-scripts");
mkdirSync(scriptsDir, { recursive: true });
let edge;
const cf = await startFakeCloudflare({
  token: CF.token,
  accountId: CF.accountId,
  namespace: CF.namespace,
  dir: scriptsDir,
  onChange: (s) => edge?.scriptChanged(s),
  zoneId: CF.zoneId,
  kvNamespace: CF.kvNamespace,
  stateDir: tmp,
  activateAfterMs: 2500,
  cnameTarget: CNAME_TARGET,
  dnsFile,
});
edge = await startLocalEdge({ scripts: cf.scripts, scriptsDir, secret: CF.secret, readKv: (k) => cf.kvGet(k), log: () => {} });
const EDGE = edge.port;
const s3 = await startFakeS3("kumi-native-walk");
const ptb = await startFakeBackend();
// 假档案的采集域名换成本地边缘能打开的 *.localhost（主域 walk.localhost / shop.localhost）
ptb.profiles.find((p) => p.sid === "site0001").domain = "walk.localhost";
ptb.profiles.find((p) => p.sid === "site0001").primaryDomain = "walk.localhost";
ptb.profiles.find((p) => p.sid === "site0002").domain = "shop.localhost";
ptb.profiles.find((p) => p.sid === "site0002").primaryDomain = "shop.localhost";
ptb.profiles.find((p) => p.sid === "site0003").domain = "lab.localhost";
ptb.profiles.find((p) => p.sid === "site0003").primaryDomain = "lab.localhost";

/** 打本地边缘：按客户主机名（Host 头）发请求，不跟跳转 */
const edgeGet = (host, path = "/", method = "GET") =>
  new Promise((resolve, reject) => {
    const req = httpRequest({ host: "127.0.0.1", port: EDGE, path, method, headers: { host: `${host}:${EDGE}` } }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        const buf = Buffer.concat(chunks);
        resolve({ status: res.statusCode, headers: res.headers, buf, text: buf.toString("utf8") });
      });
    });
    req.on("error", reject);
    req.end();
  });
const edgeUrl = (host, path = "/") => `http://${host}:${EDGE}${path}`;

// ---------------------------------------------------------------- Kumi 实例
const KEY = testEncryptionKey();
const procs = [];
let platformAdmin = "";
async function startKumi(name, databaseUrl, extra = {}) {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const dataDir = join(tmp, `data-${name}`);
  mkdirSync(dataDir, { recursive: true });
  const env = walkthroughEnv({
    HOST: "127.0.0.1",
    PORT: String(port),
    DATA_DIR: dataDir,
    DATABASE_URL: databaseUrl,
    SESSION_STORE: "db",
    KUMI_MULTI_NODE: "1",
    INSTANCE_ID: `walk-${name}`,
    KUMI_ENCRYPTION_KEY: KEY,
    ...s3.env,
    COOKIE_SECURE: "false",
    KUMI_PUBLIC_TUNNEL: "0",
    KUMI_PUBLIC_URL: base,
    KUMI_LOCAL_CLOUD: "1",
    CF_ACCOUNT_ID: CF.accountId,
    CF_API_TOKEN: CF.token,
    CF_API_BASE: cf.base,
    CF_PUBLISH_NAMESPACE: CF.namespace,
    CF_PUBLISH_URL_TEMPLATE: edge.template,
    CF_DISPATCH_SECRET: CF.secret,
    CF_SAAS_ZONE_ID: CF.zoneId,
    CF_SAAS_CNAME_TARGET: CNAME_TARGET,
    CF_EDGE_KV_NAMESPACE_ID: CF.kvNamespace,
    KUMI_FAKE_DNS_FILE: dnsFile,
    PTENGINE_BACKEND_URL: ptb.url,
    PTENGINE_TRACKING_JS_HOST: "https://js.ptengine.example",
    ALLOW_PRIVATE_INTEGRATIONS: "true",
    PRIVATE_INTEGRATION_HOSTS: "127.0.0.1,localhost",
    PRESTOP_DELAY_MS: "0",
    DRAIN_TIMEOUT_MS: "0",
    ...(platformAdmin ? { PLATFORM_ADMIN_USER_IDS: platformAdmin } : {}),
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
    proc,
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
      if (proc.exitCode !== null) throw new Error(`${name} 启动后退出了：\n${logs.slice(-3000)}`);
      try {
        return (await fetch(`${base}/api/readyz`)).status === 200;
      } catch {
        return false;
      }
    },
    120_000,
    `${name} 就绪`,
  );
  return node;
}

/** 登录态客户端：base 换实例就是换实例发；ws 换工作空间 */
function client(cookie, ws, locale = "zh") {
  const c = {
    cookie,
    ws,
    locale,
    async req(base, method, path, body, raw) {
      const headers = { origin: base, cookie: c.cookie, "x-locale": c.locale, ...(c.ws ? { "x-workspace-id": c.ws } : {}) };
      let payload;
      if (raw) {
        headers["content-type"] = raw.type;
        payload = raw.bytes;
      } else if (body !== undefined) {
        headers["content-type"] = "application/json";
        payload = JSON.stringify(body);
      }
      const r = await fetch(base + "/api" + path, { method, headers, body: payload, redirect: "manual" });
      const text = await r.text();
      let json = null;
      try {
        json = text ? JSON.parse(text) : null;
      } catch {
        /* 不是 JSON */
      }
      return { status: r.status, body: json, text };
    },
    async ok(base, method, path, body, raw) {
      const r = await c.req(base, method, path, body, raw);
      if (r.status >= 300) throw new Error(`${method} ${path} → ${r.status} ${r.text.slice(0, 400)}`);
      return r.body;
    },
  };
  return c;
}

// ---------------------------------------------------------------- 页面素材
/** 一张 8×8 的纯色 PNG（手写编码，不依赖图片库） */
function png() {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf) => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(8, 0);
  ihdr.writeUInt32BE(8, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const rows = Buffer.concat(Array.from({ length: 8 }, () => Buffer.from([0, ...Array.from({ length: 8 }, () => [200, 80, 40]).flat()])));
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}
const require = createRequire(import.meta.url);
const FONT = readFileSync(join(dirname(require.resolve("pdfjs-dist/package.json")), "standard_fonts", "LiberationSans-Regular.ttf"));

let A; // 实例 A
let B; // 实例 B
let me; // 所有者在工作空间一
let me2; // 同一个人在工作空间二
let fontFaces = null;
let takenExternalId = "";
let importedProfiles = {}; // sid → 档案资产 id
/** 新建一页：标题 + 一张图片 + 一款字体库字体（子资源都要在客户地址下能加载） */
async function newPage(c, base, name, o = {}) {
  const r = await c.ok(base, "POST", "/landing-pages", { name });
  const doc = core.parse(r.draft);
  let token = "";
  if (o.assets !== false) {
    if (!fontFaces) {
      const f = await c.ok(base, "POST", `/fonts?${new URLSearchParams({ name: "LiberationSans.ttf" })}`, undefined, { type: "application/octet-stream", bytes: FONT });
      fontFaces = [{ assetId: f.assetId, weight: f.weight, style: f.style, format: f.kind, url: f.url }];
    }
    const out = setFontFamiliesOn(doc, [{ source: "library", family: "Liberation Sans", faces: fontFaces }], { httpsOnly: false });
    if (!out.ok) throw new Error("字体声明失败 " + JSON.stringify(out));
    token = declaredOf(doc)[0].token;
  }
  let img = "";
  if (o.assets !== false) {
    const m = await c.ok(base, "POST", `/landing-pages/${r.id}/media`, undefined, { type: "image/png", bytes: png() });
    img = `<img data-pt-type="image" data-pt-id="pt-img${randomBytes(3).toString("hex")}" src="${m.url}" alt="${name} 主图" class="w-full">`;
  }
  const container = doc.querySelector('[data-pt-type="container"]');
  container.innerHTML = `<h1 data-pt-type="text" data-pt-id="pt-t${randomBytes(4).toString("hex")}" class="${token ? `font-${token} ` : ""}text-2xl">${name}</h1>${img}<p data-pt-type="text" data-pt-id="pt-p${randomBytes(4).toString("hex")}">${name} body</p>`;
  const s = await c.req(base, "PUT", `/landing-pages/${r.id}/draft`, { baseRev: r.draftRev, source: core.serialize(doc) });
  if (s.status !== 200) throw new Error("存草稿失败 " + s.text.slice(0, 300));
  return { id: r.id, slug: r.slug, name };
}

/** 添加域名，按接入指引把记录加进假 DNS，检测到「已连接」；返回 { id, ms }（添加到已连接的耗时） */
async function connectDomain(c, base, host, o = {}) {
  const start = Date.now();
  const d = await c.ok(base, "POST", "/domains", { host, ...(o.profileAssetId ? { profileAssetId: o.profileAssetId } : {}) });
  await addRecords(c, base, d.id, host);
  await waitStatus(c, base, d.id, "active");
  return { id: d.id, ms: Date.now() - start };
}
/** 把详情里的记录按用途加进假 DNS（http 验证：Kumi TXT + CNAME） */
async function addRecords(c, base, id, host) {
  const v = await c.ok(base, "GET", `/domains/${id}`);
  const patch = {};
  for (const r of v.records) {
    if (r.type === "TXT") patch[r.name] = { txt: [...new Set([...(dns[r.name]?.txt ?? []), r.value])] };
    else patch[r.name] = { cname: r.value };
  }
  setDns(patch);
  return v;
}
/** 等域名到某个状态：能立即检测就检测（10 秒一次，429 / 409 就等后台检测） */
async function waitStatus(c, base, id, status, ms = 60_000) {
  return until(
    async () => {
      const r = await c.req(base, "POST", `/domains/${id}/check`);
      const v = r.status === 200 ? r.body : await c.ok(base, "GET", `/domains/${id}`);
      return v.status === status ? v : null;
    },
    ms,
    `域名 ${id} 到 ${status}`,
  );
}

// ================================================================ 主流程
const shots = [];
let browser;
try {
  const dbUrl = await createDb("main");
  A = await startKumi("a", dbUrl);
  // 所有者：首次启动建账号（与真实首次使用一样走 /auth/setup）
  const setup = await fetch(A.base + "/api/auth/setup", { method: "POST", headers: { "content-type": "application/json", origin: A.base }, body: JSON.stringify({ name: "走查所有者", email: "owner@walk.example", password: "native-walk-pass-1" }) });
  if (!setup.ok) throw new Error("建所有者失败：" + (await setup.text()));
  const cookie = setup.headers.get("set-cookie").split(";")[0];
  const boot = await (await fetch(A.base + "/api/bootstrap", { headers: { cookie, origin: A.base } })).json();
  me = client(cookie, boot.workspace.id);
  const ws2 = await me.ok(A.base, "POST", "/workspaces", { name: "走查二号空间" });
  me2 = client(cookie, ws2.id ?? ws2.workspace?.id);
  platformAdmin = boot.user.id;
  B = await startKumi("b", dbUrl);
  console.log(`实例 A ${A.base} · 实例 B ${B.base} · 本地边缘 :${EDGE} · 假 CF ${cf.base}`);

  if (PARTS.has("api")) await apiWalk();
  if (PARTS.has("ui")) await uiWalk();
  if (REAL) await realWalk();
} catch (e) {
  check("走查", "环境 / 流程中断", false, e?.stack || e);
} finally {
  await browser?.close().catch(() => {});
  for (const p of procs) await p.stop().catch(() => {});
  await Promise.allSettled([edge?.close(), cf.close(), s3.close(), ptb.close()]);
  for (const n of dbNames) await pgAdmin.query(`DROP DATABASE IF EXISTS ${n} WITH (FORCE)`).catch((e) => console.warn("删库失败", n, e.message));
  await pgAdmin.end();
  const failed = results.filter((r) => !r.ok);
  writeFileSync(join(OUT, "report.json"), JSON.stringify({ at: new Date().toISOString(), seconds: Math.round((Date.now() - t0) / 1000), parts: [...PARTS], real: REAL, results, untested, shots }, null, 2));
  if (!(failed.length && process.env.NATIVE_WALK_KEEP === "1")) rmSync(tmp, { recursive: true, force: true });
  console.log(`\n${results.length - failed.length}/${results.length} 通过 · ${Math.round((Date.now() - t0) / 1000)} 秒 · 报告 ${join(OUT, "report.json")}`);
  for (const f of failed) console.log(`✗ [${f.item}] ${f.name}：${f.detail}`);
  for (const u of untested) console.log(`未验：${u}`);
  process.exit(failed.length ? 1 : 0);
}

// ================================================================ 服务端 + 边缘（第 1、2、3、5、6、7、8 条与整改新增）
async function apiWalk() {
  const base = A.base;
  // ---- 第 1 条：添加 → 已连接；三种 DNS 情况逐条检测与实际 DNS 一致
  await step("1", "添加到已连接 + 三种 DNS 情况", async () => {
    const host = "lp.first.localhost";
    const start = Date.now();
    const d = await me.ok(base, "POST", "/domains", { host });
    check("1", "新子域名（没有记录）走 http 验证：Kumi TXT + CNAME 两条记录", d.validation === "http" && d.records.map((r) => r.purpose).sort().join() === "cname,verify", JSON.stringify(d.records));
    const verify = d.records.find((r) => r.purpose === "verify");
    // 情况一：什么都没设
    let v = await me.ok(base, "POST", `/domains/${d.id}/check`);
    check("1", "没设：OWNERSHIP_NOT_FOUND，逐条 ownership=missing、cname=missing（与假 DNS 一致）", v.status === "dns_pending" && v.check.code === "OWNERSHIP_NOT_FOUND" && v.check.detail.ownership === "missing" && v.check.detail.cname === "missing", JSON.stringify(v.check));
    // 情况二：CNAME 指向别处（TXT 还没加）
    setDns({ [host]: { cname: "elsewhere.example-host.localhost" } });
    await sleep(10_200);
    v = await me.ok(base, "POST", `/domains/${d.id}/check`);
    check("1", "指向别处：逐条 cname=wrong_target，cnameValue 是实际指向", v.check.detail.cname === "wrong_target" && v.check.detail.cnameValue === "elsewhere.example-host.localhost" && v.check.detail.ownership === "missing", JSON.stringify(v.check));
    // 情况三：A 记录
    setDns({ [host]: { a: ["203.0.113.7"] } });
    await sleep(10_200);
    v = await me.ok(base, "POST", `/domains/${d.id}/check`);
    check("1", "A 记录：逐条 cname=a_record，a 是实际 A 记录", v.check.detail.cname === "a_record" && JSON.stringify(v.check.detail.a) === JSON.stringify(["203.0.113.7"]), JSON.stringify(v.check));
    // 改对：TXT + CNAME → 已连接
    setDns({ [verify.name]: { txt: [verify.value] }, [host]: { cname: CNAME_TARGET } });
    await sleep(10_200);
    v = await waitStatus(me, base, d.id, "active");
    const ms = Date.now() - start;
    check("1", `加好两条记录后到「已连接」（本地假服务，全程 ${Math.round(ms / 1000)} 秒，含三次 10 秒检测间隔；真实域名 ≤ 15 分钟是上线前验收）`, v.status === "active" && v.check.code === null, JSON.stringify(v.check));
    const list = await me.ok(base, "GET", "/domains");
    check("1", "列表里状态与详情一致", list.items.find((x) => x.id === d.id)?.status === "active");
    const routes = cf.kvGet(`host:${host}`);
    check("1", "连上时写了路径表（KV host:<主机>，空路由）", routes !== undefined && JSON.stringify(JSON.parse(routes).routes) === "{}", String(routes));
  });
  // 1b：TXT 加好时 CNAME 还指向别处（原来的网站）→ Kumi 改走提前签发；之后直接把 CNAME 切到 Kumi → 证书改 http 自动签发，不用再加证书 TXT
  await step("1", "TXT 先加、CNAME 还在别处、随后切 CNAME", async () => {
    const host = "lp.second.localhost";
    const d = await me.ok(base, "POST", "/domains", { host });
    const verify = d.records.find((r) => r.purpose === "verify");
    setDns({ [verify.name]: { txt: [verify.value] }, [host]: { cname: "old-site.example-host.localhost" } });
    const iss = await waitStatus(me, base, d.id, "issuing");
    check("1", "认领时主机名正在别处用：改走提前签发（validation=txt、CF_OWNERSHIP_PENDING），网站不中断", iss.validation === "txt" && iss.check.code === "CF_OWNERSHIP_PENDING", JSON.stringify({ v: iss.validation, c: iss.check.code }));
    setDns({ [host]: { cname: CNAME_TARGET } });
    await sleep(10_200);
    const act = await waitStatus(me, base, d.id, "active");
    check("1", "没加证书 TXT 就切了 CNAME：证书改 http 验证，照样连上", act.status === "active" && act.validation === "http", JSON.stringify({ s: act.status, v: act.validation }));
  });

  // ---- 第 2 条：根路径与两个子路径不串、子资源都能加载、改路径后旧路径 404；robots / sitemap；404 页
  const host2 = "lp.paths.localhost";
  let pages2 = [];
  let d2;
  await step("2", "根 + 两个子路径 + 子资源", async () => {
    d2 = (await connectDomain(me, base, host2)).id;
    pages2 = [await newPage(me, base, "根页面甲"), await newPage(me, base, "春季页乙"), await newPage(me, base, "春促页丙")];
    const paths = ["", "spring", "spring-sale"];
    for (const [i, p] of pages2.entries()) {
      const r = await me.ok(base, "POST", `/landing-pages/${p.id}/publish`, { domainId: d2, path: paths[i] });
      check("2", `发布到 ${host2}/${paths[i]}：routes=synced、地址带本地边缘协议与端口`, r.routes === "synced" && r.url === edgeUrl(host2, paths[i] ? `/${paths[i]}/` : "/"), JSON.stringify({ routes: r.routes, url: r.url }));
    }
    const urls = ["/", "/spring/", "/spring-sale/"];
    for (const [i, u] of urls.entries()) {
      const r = await edgeGet(host2, u);
      const others = pages2.filter((_, j) => j !== i).map((p) => p.name);
      check("2", `${u} 出「${pages2[i].name}」、不含别的页面`, r.status === 200 && r.text.includes(pages2[i].name) && others.every((n) => !r.text.includes(n)), `${r.status} ${r.text.slice(0, 200)}`);
      const imgs = [...r.text.matchAll(/src="(img\/[a-f0-9]{64}\.[a-z]+)"/g)].map((m) => m[1]);
      const fonts = [...r.text.matchAll(/url\(["']?(fonts\/[a-f0-9]{64}\.[a-z0-9]+)/g)].map((m) => m[1]);
      check("2", `${u} 有图片与字体子资源引用（相对路径）`, imgs.length >= 1 && fonts.length >= 1, `imgs=${imgs.length} fonts=${fonts.length}`);
      for (const sub of [...imgs, ...fonts]) {
        const s = await edgeGet(host2, u + sub);
        check("2", `${u}${sub.slice(0, 12)}… 子资源 200（${s.headers["content-type"]}）`, s.status === 200 && s.buf.length > 0 && /image|font/.test(String(s.headers["content-type"])), `${s.status} ${s.headers["content-type"]}`);
      }
    }
    const noSlash = await edgeGet(host2, "/spring");
    check("2", "/spring 不带斜杠 301 到 /spring/", noSlash.status === 301 && String(noSlash.headers.location).endsWith("/spring/"), `${noSlash.status} ${noSlash.headers.location}`);
    // robots / sitemap（整改 A2）
    const robots = await edgeGet(host2, "/robots.txt");
    check("2+", "robots.txt 由边缘按路径表生成，指向 sitemap", robots.status === 200 && robots.text.includes(`Sitemap: http://${host2}:${EDGE}/sitemap.xml`), `${robots.status} ${robots.text.slice(0, 200)}`);
    const sitemap = await edgeGet(host2, "/sitemap.xml");
    check("2+", "sitemap.xml 列出三页且带 lastmod", sitemap.status === 200 && urls.every((u) => sitemap.text.includes(`<loc>http://${host2}:${EDGE}${u}</loc>`)) && (sitemap.text.match(/<lastmod>/g) ?? []).length === 3, sitemap.text.slice(0, 500));
    // 改路径：旧路径 404，新路径生效
    const moved = await me.ok(base, "POST", `/landing-pages/${pages2[2].id}/address`, { domainId: d2, path: "/autumn" });
    check("2", "改路径接口返回新地址", moved.url === edgeUrl(host2, "/autumn/") || moved.publish?.url === edgeUrl(host2, "/autumn/"), JSON.stringify({ url: moved.url, p: moved.publish?.url }));
    const oldR = await edgeGet(host2, "/spring-sale/");
    const newR = await edgeGet(host2, "/autumn/");
    check("2", "改路径后旧路径立即 404（本地边缘无缓存；真实边缘 KV 缓存 ≤ 60 秒，上线前验收）、新路径出页", oldR.status === 404 && newR.status === 200 && newR.text.includes("春促页丙"), `old=${oldR.status} new=${newR.status}`);
    check("2", "中性 404 带 noindex、不缓存", oldR.headers["x-robots-tag"] === "noindex" && oldR.headers["cache-control"] === "no-store", JSON.stringify(oldR.headers));
  });

  // ---- 整改 C4：每个域名自己的 404 页
  await step("C4", "域名自己的 404 页", async () => {
    const p404 = await newPage(me, base, "找不到页面专页", { assets: false });
    await me.ok(base, "POST", `/landing-pages/${p404.id}/publish`, { domainId: d2, path: "/oops" });
    const set = await me.ok(base, "PUT", `/domains/${d2}/routing`, { notFoundPageId: p404.id });
    check("C4", "设置 404 页：详情 notFoundPage 是那一页", set.notFoundPage?.id === p404.id, JSON.stringify(set.notFoundPage));
    const r = await edgeGet(host2, "/no-such-page/");
    check("C4", "不存在的路径以 404 状态码返回那一页（noindex）", r.status === 404 && r.text.includes("找不到页面专页") && r.headers["x-robots-tag"] === "noindex", `${r.status} ${r.text.slice(0, 120)}`);
    const sm = await edgeGet(host2, "/sitemap.xml");
    check("C4", "sitemap 跳过用作 404 的页面", sm.status === 200 && !sm.text.includes("/oops/"), sm.text.slice(0, 300));
    await me.ok(base, "POST", `/landing-pages/${p404.id}/unpublish`);
    const after = await me.ok(base, "GET", `/domains/${d2}`);
    const r2 = await edgeGet(host2, "/no-such-page/");
    check("C4", "那一页下线后自动清空，边缘回中性 404", after.notFoundPage === null && r2.status === 404 && !r2.text.includes("找不到页面专页"), JSON.stringify({ nf: after.notFoundPage, s: r2.status }));
  });

  // ---- 第 3 条：/s/ 301 到新地址（含子资源、查询串）
  await step("3", "/s/ 301", async () => {
    const p = await newPage(me, base, "搬家页");
    const first = await me.ok(base, "POST", `/landing-pages/${p.id}/publish`, {});
    check("3", "先发在 Kumi 托管地址 /s/<slug>/", first.host === "kumi" && (await fetch(`${base}/s/${p.slug}/`)).status === 200, JSON.stringify({ host: first.host, url: first.url }));
    const html = await (await fetch(`${base}/s/${p.slug}/`)).text();
    const img = /src="(img\/[a-f0-9]{64}\.[a-z]+)"/.exec(html)?.[1];
    await me.ok(base, "POST", `/landing-pages/${p.id}/address`, { domainId: d2, path: "/moved" });
    const r = await fetch(`${base}/s/${p.slug}/?utm_source=print`, { redirect: "manual" });
    check("3", "/s/<slug>/?utm_source=print 301 到客户地址（保留查询串，缓存 5 分钟）", r.status === 301 && r.headers.get("location") === edgeUrl(host2, "/moved/?utm_source=print") && /max-age=300/.test(r.headers.get("cache-control") ?? ""), `${r.status} ${r.headers.get("location")} ${r.headers.get("cache-control")}`);
    const ri = await fetch(`${base}/s/${p.slug}/${img}`, { redirect: "manual" });
    check("3", "/s/ 下的图片也 301 到客户地址同一路径", ri.status === 301 && ri.headers.get("location") === edgeUrl(host2, `/moved/${img}`), `${ri.status} ${ri.headers.get("location")}`);
    const e = await edgeGet(host2, "/moved/");
    check("3", "新地址出页", e.status === 200 && e.text.includes("搬家页"));
  });

  // ---- 整改 A1 + C5：应用发布地址 301 / 改 slug 不重新部署 / 关开关 404
  await step("A1", "应用发布地址", async () => {
    await me.ok(base, "PATCH", "/settings/publish", { enabled: true });
    const p = await newPage(me, base, "应用地址页", { assets: false });
    const pub = await me.ok(base, "POST", `/landing-pages/${p.id}/publish`, {});
    const appsHost = `lp-${p.slug}.apps.localhost`;
    let r = await edgeGet(appsHost, "/");
    check("A1", "开了应用发布：页面发在应用发布地址（lp-<slug>.apps…）", pub.host === "edge" && r.status === 200 && r.text.includes("应用地址页"), `${pub.host} ${r.status}`);
    await me.ok(base, "POST", `/landing-pages/${p.id}/address`, { domainId: d2, path: "/apps-moved" });
    r = await edgeGet(appsHost, "/sub/?x=1");
    check("A1", "发到客户域名后应用发布地址 301 到客户地址（保留子路径与查询串，max-age=300）", r.status === 301 && r.headers.location === edgeUrl(host2, "/apps-moved/sub/?x=1") && /max-age=300/.test(String(r.headers["cache-control"])), `${r.status} ${r.headers.location} ${r.headers["cache-control"]}`);
    const putsBefore = cf.calls.filter((c) => c.method === "PUT" && /\/scripts\/lpp-/.test(c.path)).length;
    const renamed = await me.ok(base, "POST", `/landing-pages/${p.id}/address`, { slug: `${p.slug}-new` });
    const putsAfter = cf.calls.filter((c) => c.method === "PUT" && /\/scripts\/lpp-/.test(c.path)).length;
    check("A1", "页面在客户域名上时改 slug 不重新部署（边缘脚本上传次数不变）", putsAfter === putsBefore && renamed.slug === `${p.slug}-new`, `before=${putsBefore} after=${putsAfter}`);
    const oldAlias = await edgeGet(appsHost, "/");
    const newAlias = await edgeGet(`lp-${p.slug}-new.apps.localhost`, "/");
    check("A1", "改 slug 后旧应用地址 404、新应用地址 301 到客户地址", oldAlias.status === 404 && newAlias.status === 301, `old=${oldAlias.status} new=${newAlias.status}`);
    const cooling = await me.req(base, "POST", `/landing-pages/${pages2[0].id}/address`, { slug: p.slug });
    check("A1", "释放的旧 slug 冷却 60 秒内别的页面拿不走（409 slug_cooling，retryAfter 是剩余秒数）", cooling.status === 409 && cooling.body?.code === "slug_cooling" && cooling.body?.details?.retryAfter > 0 && cooling.body?.details?.retryAfter <= 60, cooling.text.slice(0, 200));
    await me.ok(base, "PATCH", "/settings/publish", { enabled: false });
    const gone = await until(async () => ((await edgeGet(`lp-${p.slug}-new.apps.localhost`, "/")).status === 404 ? true : null), 30_000, "关应用发布后应用地址 404");
    const still = await edgeGet(host2, "/apps-moved/");
    check("A1", "关应用发布开关后应用发布地址 404（后台 lp_alias_sweep），客户域名照常", gone && still.status === 200, `still=${still.status}`);
  });

  // ---- 整改 C2：www ↔ 根域跳转
  await step("C2", "整域跳转", async () => {
    const apex = await connectDomain(me, base, "redir.localhost");
    const www = await connectDomain(me, base, "www.redir.localhost");
    const set = await me.ok(base, "PUT", `/domains/${apex.id}/routing`, { redirectHost: "www.redir.localhost" });
    check("C2", "根域名设跳转到 www：详情 redirectHost、nextAction=redirecting", set.redirectHost === "www.redir.localhost" && set.nextAction === "redirecting", JSON.stringify({ r: set.redirectHost, n: set.nextAction }));
    const r = await edgeGet("redir.localhost", "/spring/?utm=x");
    check("C2", "边缘 301 到 www 同一路径与查询串，max-age=300", r.status === 301 && r.headers.location === edgeUrl("www.redir.localhost", "/spring/?utm=x") && /max-age=300/.test(String(r.headers["cache-control"])), `${r.status} ${r.headers.location}`);
    const chain = await me.req(base, "PUT", `/domains/${www.id}/routing`, { redirectHost: "redir.localhost" });
    check("C2", "不连跳：www 再跳回根域 409 domain_redirect_chain", chain.status === 409 && chain.body?.code === "domain_redirect_chain", chain.text.slice(0, 200));
    const p = await newPage(me, base, "跳转域名页", { assets: false });
    const blocked = await me.req(base, "POST", `/landing-pages/${p.id}/publish`, { domainId: apex.id, path: "/x" });
    check("C2", "设了跳转的域名不能发页面（409 lp_domain_redirects）", blocked.status === 409 && blocked.body?.code === "lp_domain_redirects", blocked.text.slice(0, 200));
    const wv = await me.ok(base, "GET", `/domains/${www.id}`);
    check("C2", "www 详情列出「跳到这里的域名」", JSON.stringify(wv.redirectedFrom ?? []).includes("redir.localhost"), JSON.stringify(wv.redirectedFrom));
  });

  // ---- 整改 C3：提前签发证书（不停机迁移）全流程 + 客户自己 Cloudflare 区不支持
  await step("C3", "提前签发证书", async () => {
    const host = "shop.prev.localhost";
    setDns({ [host]: { a: ["198.51.100.20"] } }); // 正在用的网站
    const d = await me.ok(base, "POST", "/domains", { host });
    check("C3", "添加前就看 DNS：主机名正在用 → validation=txt，第一屏只给 Kumi TXT 与「证书签好再切」的 CNAME", d.validation === "txt" && d.records.map((r) => r.purpose).sort().join() === "cname,verify" && d.records.find((r) => r.purpose === "cname")?.afterCert === true, JSON.stringify(d.records));
    const verify = d.records.find((r) => r.purpose === "verify");
    setDns({ [verify.name]: { txt: [verify.value] } });
    const issuing = await waitStatus(me, base, d.id, "issuing");
    check("C3", "Kumi TXT 通过后才建主机名：issuing、CF_OWNERSHIP_PENDING，出现 _cf-custom-hostname 记录", issuing.check.code === "CF_OWNERSHIP_PENDING" && issuing.records.some((r) => r.purpose === "cf_ownership"), JSON.stringify({ c: issuing.check.code, r: issuing.records.map((x) => x.purpose), p: issuing.pendingRecords }));
    const withSsl = await until(async () => {
      const v = await me.ok(base, "GET", `/domains/${d.id}`);
      if (v.records.some((r) => r.purpose === "ssl")) return v;
      await me.req(base, "POST", `/domains/${d.id}/check`);
      return null;
    }, 40_000, "证书 TXT 出现");
    check("C3", "证书 TXT（_acme-challenge）随后出现", withSsl.records.some((r) => r.purpose === "ssl"));
    await addRecords(me, base, d.id, host);
    // addRecords 也会把 CNAME 写上；提前签发这一步 CNAME 还不能切：恢复成原来的 A 记录
    setDns({ [host]: { a: ["198.51.100.20"] } });
    const ready = await waitStatus(me, base, d.id, "cert_ready");
    check("C3", "两条 TXT 都在、CNAME 还没切：cert_ready、CNAME_SWITCH_PENDING、nextAction=switch_cname", ready.check.code === "CNAME_SWITCH_PENDING" && ready.nextAction === "switch_cname", JSON.stringify({ c: ready.check.code, n: ready.nextAction }));
    check("C3", "cert_ready 前不写路径表（访客还在原网站）", cf.kvGet(`host:${host}`) === undefined);
    setDns({ [host]: { cname: CNAME_TARGET } });
    const active = await waitStatus(me, base, d.id, "active");
    check("C3", "切 CNAME 后 active，路径表写上", active.status === "active" && cf.kvGet(`host:${host}`) !== undefined);
    // o2o-：主机名在客户自己的 Cloudflare 区里，不支持提前签发 → 改直接切 CNAME
    const o2o = "o2o-www.prev.localhost";
    setDns({ [o2o]: { a: ["198.51.100.21"] } });
    const od = await me.ok(base, "POST", "/domains", { host: o2o });
    const ov = od.records.find((r) => r.purpose === "verify");
    setDns({ [ov.name]: { txt: [ov.value] } });
    const unsupported = await until(async () => {
      const r = await me.req(base, "POST", `/domains/${od.id}/check`);
      const v = r.status === 200 ? r.body : await me.ok(base, "GET", `/domains/${od.id}`);
      return v.check.code === "PREVALIDATION_UNSUPPORTED" || v.validation === "http" ? v : null;
    }, 60_000, "PREVALIDATION_UNSUPPORTED");
    check("C3", "o2o-（客户自己的 Cloudflare 区）：PREVALIDATION_UNSUPPORTED，改为直接切 CNAME", unsupported.check.code === "PREVALIDATION_UNSUPPORTED", JSON.stringify({ c: unsupported.check.code, v: unsupported.validation }));
    setDns({ [o2o]: { cname: CNAME_TARGET } });
    const oa = await waitStatus(me, base, od.id, "active");
    check("C3", "o2o- 切 CNAME 后照常连上", oa.status === "active");
  });

  // ---- 第 5 条：冲突
  await step("5", "冲突", async () => {
    const host = "lp.dup.localhost";
    const a = await me.ok(base, "POST", "/domains", { host });
    const b = await me2.ok(base, "POST", "/domains", { host });
    check("5", "两个工作空间都能先添加同一主机名（没证明所有权前不占用）", a.id && b.id);
    // 工作空间二先把 TXT 加好
    const bv = b.records.find((r) => r.purpose === "verify");
    setDns({ [bv.name]: { txt: [bv.value] }, [host]: { cname: CNAME_TARGET } });
    const bActive = await waitStatus(me2, base, b.id, "active");
    const av = await me.ok(base, "POST", `/domains/${a.id}/check`).catch(async () => me.ok(base, "GET", `/domains/${a.id}`));
    check("5", "先通过 TXT 的工作空间二得到（active）；工作空间一 HOSTNAME_TAKEN_KUMI、nextAction=resolve_conflict", bActive.status === "active" && av.check.code === "HOSTNAME_TAKEN_KUMI" && av.nextAction === "resolve_conflict", JSON.stringify({ b: bActive.status, a: av.check, n: av.nextAction }));
    const again = await me.req(base, "POST", "/domains", { host: "lp.dup2.localhost" });
    void again;
    const third = await me.req(base, "POST", "/domains", { host });
    check("5", "已被别的工作空间证明所有权后再添加：409 domain_taken_kumi 或 domain_exists（本空间已有那一行）", third.status === 409, third.text.slice(0, 200));
    // 被别的平台占用（假服务 taken-：CNAME 指向 Kumi，但主机名在别的 SaaS 区生效，一直停在签发中）
    const th = "taken-lp.ext.localhost";
    const t = await me.ok(base, "POST", "/domains", { host: th });
    await addRecords(me, base, t.id, th);
    const tv = await until(async () => {
      const r = await me.req(base, "POST", `/domains/${t.id}/check`);
      const v = r.status === 200 ? r.body : await me.ok(base, "GET", `/domains/${t.id}`);
      return v.status === "issuing" && v.check.at ? v : null;
    }, 40_000, "taken- 进签发中");
    check("5", "宽限期内照常「签发中」（nextAction=wait）", tv.check.code === null && tv.nextAction === "wait", JSON.stringify({ c: tv.check.code, n: tv.nextAction }));
    // 模拟过了 15 分钟宽限期：把认领 / 计时起点往前挪（直接改走查库）
    const db = new pg.Client({ connectionString: dbUrlOf() });
    await db.connect();
    await db.query(`UPDATE domains SET "ownershipAt" = "ownershipAt" - 960000, "verifySince" = "verifySince" - 960000 WHERE id = $1`, [t.id]);
    await db.end();
    await sleep(10_200);
    const tv2 = await me.ok(base, "POST", `/domains/${t.id}/check`);
    check("5", "被别的平台占用：HOSTNAME_TAKEN_EXTERNAL、nextAction=resolve_conflict（界面给「怎么解除」）", tv2.check.code === "HOSTNAME_TAKEN_EXTERNAL" && tv2.nextAction === "resolve_conflict" && tv2.status === "issuing", JSON.stringify({ c: tv2.check, n: tv2.nextAction, s: tv2.status }));
    takenExternalId = t.id;
  });

  // ---- 第 6 条：删除被拦 / 全部下线后删除 / 证书失败后重新签发恢复
  await step("6", "删除与重新签发", async () => {
    const host = "lp.del.localhost";
    const d = await connectDomain(me, base, host);
    const p = await newPage(me, base, "删除拦截页", { assets: false });
    await me.ok(base, "POST", `/landing-pages/${p.id}/publish`, { domainId: d.id, path: "/keep" });
    const blocked = await me.req(base, "DELETE", `/domains/${d.id}`);
    check("6", "有在线页面时删除被拦：409 domain_has_pages 并列出页面", blocked.status === 409 && blocked.body?.code === "domain_has_pages" && JSON.stringify(blocked.body?.details?.pages ?? []).includes(p.id), blocked.text.slice(0, 300));
    const del = await me.req(base, "DELETE", `/domains/${d.id}?takeDownAll=1`);
    const page = await me.ok(base, "GET", `/landing-pages/${p.id}`);
    const gone = await until(async () => ((await edgeGet(host, "/keep/")).status === 404 ? true : null), 20_000, "全部下线后边缘 404");
    check("6", "全部下线后删除：200，页面下线、边缘 404", del.status === 200 && !page.publishedVersion && gone, `${del.status} ${del.text.slice(0, 200)} pv=${page.publishedVersion}`);
    const released = await until(async () => (cf.hostname(host) === undefined ? true : null), 30_000, "进回收站后释放自定义主机名");
    check("6", "进回收站后后台释放自定义主机名", released);
    // 证书失败 → 重新签发
    const h2 = "lp.cert.localhost";
    const c = await connectDomain(me, base, h2);
    cf.setHostname(h2, { sslStatus: "validation_timed_out" });
    const att = await waitStatus(me, base, c.id, "attention");
    check("6", "证书签发失败：attention、SSL_FAILED、nextAction=reissue", att.check.code === "SSL_FAILED" && att.nextAction === "reissue", JSON.stringify({ c: att.check.code, n: att.nextAction }));
    const re = await me.ok(base, "POST", `/domains/${c.id}/reissue`);
    check("6", "「重新签发」后回到 issuing", re.status === "issuing", re.status);
    const back = await waitStatus(me, base, c.id, "active");
    check("6", "重新签发后恢复已连接", back.status === "active");
  });

  // ---- 第 7 条（假后端）：导入完成页三种情况 + 推荐子域名 + 已在档案域名上的页面重新部署带追踪代码
  await step("7", "导入档案（假后端）", async () => {
    // 导入前：工作空间里已有 lp.walk.localhost（没归档案）并发了一页
    const pre = await connectDomain(me, base, "lp.walk.localhost");
    const p = await newPage(me, base, "档案域名页", { assets: false });
    await me.ok(base, "POST", `/landing-pages/${p.id}/publish`, { domainId: pre.id, path: "/" });
    const before = await edgeGet("lp.walk.localhost", "/");
    check("7", "导入前页面在档案域名上、没有追踪代码", before.status === 200 && !before.text.includes("Ptengine Tag"));
    const login = await me.ok(base, "POST", "/ptengine/login", { email: "ops@kumi.example", password: "pw-ops-1" });
    check("7", "假后端登录列出档案", login.step === "pick" && login.profiles.length === 3, JSON.stringify(login).slice(0, 200));
    // 部分失败：日本站的新版分析探测回 500
    ptb.dataQueryError = { status: 500, code: "PTX_SERVICE_ERROR", times: 50, sid: "site0002" };
    const imp = await me.ok(base, "POST", "/ptengine/import", { ticket: login.ticket, sids: ["site0001", "site0002"] });
    check("7", "多档案导入两个", imp.imported.length === 2, JSON.stringify(imp).slice(0, 300));
    const ids = imp.imported.map((x) => x.assetId ?? x.id ?? x);
    for (const x of imp.imported) importedProfiles[x.sid] = x.assetId ?? x.id;
    const views = await until(async () => {
      const r = await me.ok(base, "GET", `/ptengine/init?ids=${ids.join(",")}`);
      return r.items.every((v) => v.finishedAt) ? r.items : null;
    }, 90_000, "初始化结束");
    const uk = views.find((v) => v.assigned?.some((a) => a.host === "lp.walk.localhost")) ?? views[0];
    const jp = views.find((v) => v !== uk);
    check("7", "英国站：已有的 lp.walk.localhost 自动归属到档案", uk.assigned?.some((a) => a.host === "lp.walk.localhost"), JSON.stringify(uk.assigned));
    check("7", "日本站：新版分析探测失败（部分失败），其余步骤照常、可重试", jp.v5?.state === "failed", JSON.stringify(jp.v5));
    check("7", "日本站推荐子域名 lp.shop.localhost（一键打开预填对话框的依据）", jp.domain?.state === "suggest" && jp.domain?.host === "lp.shop.localhost", JSON.stringify(jp.domain));
    const after = await until(async () => {
      const r = await edgeGet("lp.walk.localhost", "/");
      return r.text.includes("site0001.js") ? r : null;
    }, 60_000, "重新部署后带追踪代码");
    check("7", "已在档案域名上的页面重新部署后 <head> 带上档案的追踪代码", /<head[^>]*>\s*<!-- Ptengine Tag -->/.test(after.text) && after.text.includes("https://js.ptengine.example/site0001.js"), after.text.slice(0, 300));
    ptb.dataQueryError = null;
    const retried = await me.ok(base, "POST", `/ptengine/profiles/${jp.profileId}/init/retry`, { step: "v5" });
    void retried;
    const ok = await until(async () => {
      const v = await me.ok(base, "GET", `/ptengine/profiles/${jp.profileId}/init`);
      return v.v5?.state === "enabled" ? v : null;
    }, 60_000, "重试后新版分析探测成功");
    check("7", "部分失败的那一步重试后成功", ok.v5.state === "enabled");
    // 单档案
    const login2 = await me.ok(base, "POST", "/ptengine/login", { email: "ops@kumi.example", password: "pw-ops-1" });
    const one = await me.ok(base, "POST", "/ptengine/import", { ticket: login2.ticket, sids: ["site0003"] });
    const single = await until(async () => {
      const v = await me.ok(base, "GET", `/ptengine/profiles/${one.imported[0].assetId ?? one.imported[0].id ?? one.imported[0]}/init`);
      return v.finishedAt ? v : null;
    }, 60_000, "单档案初始化结束");
    check("7", "单档案导入：清单完成，推荐 lp.lab.localhost", single.domain?.state === "suggest" && single.domain?.host === "lp.lab.localhost", JSON.stringify(single.domain));
  });

  // ---- 第 4 条（假后端部分）：needs_action 引导 + 重新检查转 covered
  await step("4", "Ptengine 登记（假后端）", async () => {
    const d = await connectDomain(me, base, "lp.other-brand.localhost", { profileAssetId: importedProfiles.site0001 });
    const v = await me.ok(base, "GET", `/domains/${d.id}`);
    check("4", "域名的主域不在档案采集域名里：needs_action，ptengineRegDomain=other-brand.localhost，带档案设置链接", v.ptengineReg === "needs_action" && v.ptengineRegDomain === "other-brand.localhost" && /site0001|sid/.test(String(v.ptengine?.settingsUrl)), JSON.stringify({ r: v.ptengineReg, d: v.ptengineRegDomain, u: v.ptengine?.settingsUrl }));
    const r1 = await me.ok(base, "POST", `/domains/${d.id}/ptengine/recheck`);
    check("4", "重新检查：还没看到（not_found），文案只说档案设置里看到 / 没看到", r1.recheck?.result === "not_found" && /other-brand\.localhost/.test(r1.recheck?.message ?? ""), JSON.stringify(r1.recheck));
    ptb.profiles.find((x) => x.sid === "site0001").domain = "walk.localhost,other-brand.localhost";
    await sleep(10_200);
    const r2 = await me.ok(base, "POST", `/domains/${d.id}/ptengine/recheck`);
    check("4", "（假后端模拟在 Ptengine 加上主域）重新检查转 covered", r2.recheck?.result === "covered" && r2.ptengineReg === "covered", JSON.stringify(r2.recheck));
    const writes = ptb.calls.filter((c) => /addProfileTrackingDomain|removeProfileTrackingDomain|saveLpoConfig|createLpoConfig/.test(String(c.body?.query ?? "")));
    check("4", "开关关着：全程没有调用 Ptengine 写接口", writes.length === 0, writes.length);
  });

  // ---- 第 8 条：双实例
  await step("8", "双实例", async () => {
    const host = "lp.multi.localhost";
    const d = await connectDomain(me, base, host);
    const [p1, p2] = [await newPage(me, A.base, "甲节点页", { assets: false }), await newPage(me, A.base, "乙节点页", { assets: false })];
    const [r1, r2] = await Promise.all([me.req(A.base, "POST", `/landing-pages/${p1.id}/publish`, { domainId: d.id, path: "/one" }), me.req(B.base, "POST", `/landing-pages/${p2.id}/publish`, { domainId: d.id, path: "/two" })]);
    check("8", "两个实例同时发布同一域名下两页都成功", r1.status === 200 && r2.status === 200, `${r1.status} ${r2.status} ${r1.text.slice(0, 100)} ${r2.text.slice(0, 100)}`);
    const kv = await until(async () => {
      const v = cf.kvGet(`host:${host}`);
      const routes = v ? JSON.parse(v).routes : {};
      return routes["/one"] && routes["/two"] ? routes : null;
    }, 30_000, "KV 两条路由都在（含排队补写）");
    check("8", "KV 里两条路由都在", !!kv);
    const [e1, e2] = [await edgeGet(host, "/one/"), await edgeGet(host, "/two/")];
    check("8", "边缘两页都能打开", e1.text.includes("甲节点页") && e2.text.includes("乙节点页"));
    // 同时「立即检测」只建一个自定义主机名
    const h2 = "lp.race.localhost";
    const nd = await me.ok(A.base, "POST", "/domains", { host: h2 });
    const nv = await me.ok(A.base, "GET", `/domains/${nd.id}`);
    const patch = {};
    for (const r of nv.records) patch[r.name] = r.type === "TXT" ? { txt: [r.value] } : { cname: r.value };
    setDns(patch);
    await sleep(10_200);
    const creates0 = cf.calls.filter((c) => c.method === "POST" && /custom_hostnames$/.test(c.path.split("?")[0])).length;
    const rs = await Promise.all([me.req(A.base, "POST", `/domains/${nd.id}/check`), me.req(B.base, "POST", `/domains/${nd.id}/check`), me.req(A.base, "POST", `/domains/${nd.id}/check`), me.req(B.base, "POST", `/domains/${nd.id}/check`)]);
    await sleep(3000);
    const creates = cf.calls.filter((c) => c.method === "POST" && /custom_hostnames$/.test(c.path.split("?")[0])).length - creates0;
    const named = cf.hostnameNames().filter((n) => n === h2).length;
    check("8", `两个实例同时「立即检测」：只建一个自定义主机名（建主机名请求 ${creates} 次，结果 ${rs.map((r) => r.status).join("/")}）`, named === 1 && creates === 1, `creates=${creates}`);
    // 检测任务重启后接着跑：A 停掉，B 接着把域名检测到已连接
    const h3 = "lp.resume.localhost";
    const rd = await me.ok(A.base, "POST", "/domains", { host: h3 });
    await A.kill();
    const rv = await me.ok(B.base, "GET", `/domains/${rd.id}`);
    const p3 = {};
    for (const r of rv.records) p3[r.name] = r.type === "TXT" ? { txt: [r.value] } : { cname: r.value };
    setDns(p3);
    const resumed = await until(async () => {
      const v = await me.ok(B.base, "GET", `/domains/${rd.id}`);
      return v.status === "active" ? v : null;
    }, 300_000, "B 上的后台检测把域名检测到已连接");
    check("8", "A 被杀后，B 的后台检测任务接着把域名检测到已连接（不手动点检测）", resumed.status === "active");
    A = await startKumi("a2", dbUrlOf(A));
  });

  // ---- 整改 A15：平台管理「域名健康」
  await step("A15", "域名健康", async () => {
    const h = await me.ok(B.base, "GET", "/admin/domains");
    check("A15", "平台管理员能看域名健康（configured）", h.configured === true, JSON.stringify(h).slice(0, 200));
    const r = await me.ok(B.base, "POST", "/admin/domains/reconcile");
    const rep = await until(async () => {
      const v = await me.ok(B.base, "GET", "/admin/domains");
      return v.report && !v.running ? v : null;
    }, 90_000, "对账跑完");
    check("A15", `立即对账跑完：检查 ${rep.report.checked} 个、绑定 ${rep.report.binding}、孤儿 ${rep.report.counts?.orphans}、缺失 ${rep.report.counts?.missing}`, rep.report.checked > 0 && rep.report.counts.missing === 0 && rep.report.counts.repaired === 0 && rep.report.errors === 0, JSON.stringify(rep.report).slice(0, 400));
    void r;
  });
}
function dbUrlOf() {
  return PG_ADMIN.replace(/\/[^/]*$/, `/${dbNames[0]}`);
}

// ================================================================ 界面（第 9 条 + 第 7 条完成页 + 走查截图）
async function uiWalk() {
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "zh-CN" });
  await ctx.grantPermissions(["clipboard-read", "clipboard-write"], { origin: A.base });
  const page = await ctx.newPage();
  const pageErrors = [];
  page.on("pageerror", (e) => pageErrors.push(`[页面错误] ${e}`));
  page.on("console", (m) => m.type() === "error" && !/status of (400|401|403|404|409|429)/.test(m.text()) && pageErrors.push(`[console] ${m.text().split("\n")[0]}`));
  let LANG = "zh";
  onFail = async (name) => {
    const file = `fail-${LANG}-${name.replace(/[^\w\u4e00-\u9fff-]+/g, "_").slice(0, 40)}.png`;
    await page.screenshot({ path: join(OUT, file), fullPage: true });
    shots.push(file);
  };
  const shot = async (name, o = {}) => {
    for (const v of o.widths ?? W) {
      await page.setViewportSize({ width: v.width, height: v.height });
      await page.waitForTimeout(350);
      if (o.before) await o.before();
      const g = await page.evaluate(
        ({ zhOnly, lang }) => {
          const bad = [];
          const vw = window.innerWidth;
          const vh = window.innerHeight;
          const se = document.scrollingElement;
          if (se.scrollWidth > se.clientWidth + 1) bad.push(`页面横向滚动 ${se.scrollWidth}>${se.clientWidth}`);
          for (const d of document.querySelectorAll('[role="dialog"], [role="alertdialog"]')) {
            const r = d.getBoundingClientRect();
            if (r.width && (r.left < -1 || r.right > vw + 1 || r.top < -1 || r.bottom > vh + 1)) bad.push(`对话框超出视口 ${Math.round(r.left)},${Math.round(r.top)},${Math.round(r.right)},${Math.round(r.bottom)}`);
            // 对话框里的元素不超出对话框右边（被裁 / 遮挡）
            for (const el of d.querySelectorAll("button, p, li, td, span, a, input, label")) {
              const b = el.getBoundingClientRect();
              if (b.width && b.right > r.right + 1 && !el.closest("[class*=overflow-x-auto], [class*=overflow-auto]")) {
                bad.push(`对话框里「${(el.textContent || el.getAttribute("aria-label") || "").trim().slice(0, 20)}」超出右边`);
                break;
              }
            }
          }
          const a = document.activeElement;
          if (a && a !== document.body) {
            const r = a.getBoundingClientRect();
            if (r.width && (r.bottom < 0 || r.top > vh || r.right < 0 || r.left > vw)) bad.push(`焦点在视口外：${a.tagName} ${(a.textContent || "").trim().slice(0, 20)}`);
          }
          const text = document.body.innerText;
          if (/cloudflare|workers\.dev/i.test(text)) bad.push("界面出现供应商名");
          if (lang !== "zh") {
            const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
            const hits = [];
            for (let n = walker.nextNode(); n; n = walker.nextNode()) {
              const el = n.parentElement;
              if (!el || el.closest("[data-user-content], script, style, [aria-hidden=true], code, pre") || !el.getClientRects().length) continue;
              const t = n.textContent.replace(/开始使用 Kumi|走查[^\s]*|根页面甲|春季页乙|春促页丙|英国站|日本站|测试站|别人的站|[一-鿿]*页|[一-鿿]+(?=」|”|")/g, "");
              if (lang === "en" ? /[一-鿿]/.test(t) : zhOnly.test(t) && !/[぀-ヿ]/.test(t)) hits.push(t.trim().slice(0, 30));
            }
            if (hits.length) bad.push(`${lang} 界面里有没翻的中文：${[...new Set(hits)].slice(0, 4).join(" | ")}`);
          }
          return bad;
        },
        { zhOnly: ZH_ONLY, lang: LANG },
      ).catch((e) => [`几何检查出错 ${e.message}`]);
      const file = `${LANG}-${name}-${v.name}.png`;
      await page.screenshot({ path: join(OUT, file) });
      shots.push(file);
      check("9", `${LANG} ${name} @${v.name}：无横向溢出 / 对话框在视口内 / 焦点可见 / 无供应商名${LANG === "zh" ? "" : " / 无漏翻"}`, g.length === 0, g.join("；"));
    }
    await page.setViewportSize({ width: 1440, height: 900 });
  };
  /** 只按 Tab 把焦点移到目标上（证明键盘够得着），返回按了几次 */
  const tabTo = async (locator, max = 60) => {
    await locator.waitFor({ state: "visible", timeout: 15_000 });
    const h = await locator.elementHandle();
    for (let i = 0; i <= max; i++) {
      if (await page.evaluate((el) => el === document.activeElement || el.contains(document.activeElement), h)) return i;
      await page.keyboard.press("Tab");
    }
    throw new Error(`Tab ${max} 次够不着：${await locator.evaluate((el) => el.outerHTML.slice(0, 120))}`);
  };
  const focusVisible = () => page.evaluate(() => {
    const a = document.activeElement;
    if (!a || a === document.body) return false;
    const cs = getComputedStyle(a);
    return a.matches(":focus-visible") && (cs.outlineStyle !== "none" || cs.boxShadow !== "none");
  });
  const T = (zh, en, ja) => (LANG === "en" ? en : LANG === "ja" ? ja : zh);
  const L = (zh) => translate(LANG, zh);

  // 只跑界面时也让工作空间一里有档案（与先跑服务端那段一致：有档案时添加域名要选档案）
  if (!Object.keys(importedProfiles).length) {
    const login = await me.ok(A.base, "POST", "/ptengine/login", { email: "ops@kumi.example", password: "pw-ops-1" });
    const imp = await me.ok(A.base, "POST", "/ptengine/import", { ticket: login.ticket, sids: ["site0001"] });
    for (const x of imp.imported) importedProfiles[x.sid] = x.assetId;
  }
  // 登录：界面登录一次（等到登录接口回来），之后都用这个会话
  await page.goto(A.base);
  await page.locator('input[type="email"]').fill("owner@walk.example");
  await page.locator('input[type="password"]').fill("native-walk-pass-1");
  await Promise.all([page.waitForResponse((r) => r.url().includes("/api/auth/login"), { timeout: 20_000 }), page.locator('button[type="submit"]').click()]);
  await page.waitForTimeout(800);
  await page.evaluate((ws) => localStorage.setItem("kumi-workspace", ws), me.ws);

  for (const lang of (process.env.NATIVE_WALK_LANGS || "zh,en,ja").split(",")) {
    LANG = lang;
    me.locale = lang;
    await page.evaluate(async (l) => {
      await fetch("/api/auth/locale", { method: "PATCH", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ locale: l }) });
      localStorage.setItem("kumi-locale", l);
    }, lang);
    const host = `lp.ui-${lang}.localhost`;
    await step("9", `${lang} 键盘全流程（添加 → 复制记录 → 检测 → 发布）`, async () => {
      // 资产库「域名」
      await page.goto(`${A.base}/#/assets?kind=domain`);
      await page.reload();
      const addBtn = page.getByRole("button", { name: L("添加域名"), exact: true }).first();
      await addBtn.waitFor({ timeout: 20_000 });
      await shot("01-domains-list");
      await page.locator("body").focus();
      const n1 = await tabTo(addBtn);
      check("9", `${lang} Tab ${n1} 次到「添加域名」，焦点环可见`, await focusVisible());
      await page.keyboard.press("Enter");
      const dialog = page.getByRole("dialog");
      await dialog.waitFor({ timeout: 10_000 });
      const input = dialog.getByRole("textbox").first();
      check("9", `${lang} 添加对话框打开后焦点在主机名输入框`, await input.evaluate((el) => el === document.activeElement));
      await page.keyboard.type(host);
      await shot("02-add-dialog");
      // 工作空间里有能编辑的档案时要选一个（只有没档案时才能不选，设计 Q1）：键盘打开选择器、方向键选第一个
      const profilePicker = dialog.getByRole("combobox");
      if (await profilePicker.count()) {
        await tabTo(profilePicker.first());
        await page.keyboard.press("Enter");
        await page.getByRole("option").first().waitFor({ timeout: 5000 });
        await page.keyboard.press("ArrowDown");
        await page.keyboard.press("Enter");
        await page.waitForTimeout(500);
        check("9", `${lang} 键盘选好计入的档案`, (await profilePicker.first().innerText()).trim() !== L("选择档案"), await profilePicker.first().innerText());
        await shot("02b-add-dialog-profile");
      }
      const submit = dialog.getByRole("button", { name: L("添加并查看 DNS 设置") });
      await tabTo(submit);
      await page.keyboard.press("Enter");
      // 接入指引：记录表 + 复制
      const records = page.locator("[data-domain-records]").first();
      await records.waitFor({ timeout: 15_000 });
      await shot("03-setup-guide");
      const view = (await me.ok(A.base, "GET", "/domains")).items.find((x) => x.host === host);
      const detail = await me.ok(A.base, "GET", `/domains/${view.id}`);
      const copyBtns = records.getByRole("button");
      const nCopy = await copyBtns.count();
      const copied = [];
      for (let i = 0; i < nCopy; i++) {
        await tabTo(copyBtns.nth(i));
        await page.keyboard.press("Enter");
        await page.waitForTimeout(150);
        copied.push(await page.evaluate(() => navigator.clipboard.readText()));
      }
      const wanted = detail.records.flatMap((r) => [r.hostLabel, r.value]);
      check("9", `${lang} 键盘复制 ${nCopy} 个格子，剪贴板里正是记录值（${copied.length} 条）`, nCopy >= 2 && detail.records.every((r) => copied.includes(r.value)) && copied.every((c) => wanted.includes(c) || detail.records.some((r) => r.name === c)), JSON.stringify({ copied, wanted }));
      // 加记录（模拟在 DNS 服务商那里加好）→ 键盘点「已在 Ptengine 添加，重新检查」
      await addRecords(me, A.base, view.id, host);
      // 「立即检测」是 DNS 的检测；Ptengine 那一块的「已在 Ptengine 添加，重新检查」是另一件事（走查里曾被这个按钮的旧叫法「我已添加，重新检查」误导）
      const target = page.getByRole("button", { name: L("立即检测"), exact: true }).first();
      await tabTo(target);
      await page.keyboard.press("Enter");
      await until(async () => (await me.ok(A.base, "GET", `/domains/${view.id}`)).status !== "dns_pending", 30_000, "检测后离开等待 DNS");
      await waitStatus(me, A.base, view.id, "active");
      await page.waitForTimeout(1500);
      await page.goto(`${A.base}/#/assets/${view.id}`);
      await page.reload();
      await page.getByText(L("已连接"), { exact: false }).first().waitFor({ timeout: 20_000 });
      await shot("04-domain-connected");
      // 发布：发布页地址行选域名、填路径、发布（全键盘）
      const p = await newPage(me, A.base, `走查${lang}页`, { assets: false });
      await page.goto(`${A.base}/#/landing-pages/${p.id}/publish`);
      await page.reload();
      const picker = page.locator("[data-lp-domain-picker]").first();
      await picker.waitFor({ timeout: 20_000 });
      await page.locator("body").focus();
      await tabTo(picker);
      await page.keyboard.press("Enter");
      const opt = page.getByRole("option", { name: new RegExp(host.replace(/\./g, "\\.")) });
      await opt.waitFor({ timeout: 5000 });
      await shot("05-domain-picker-open", { widths: [W[0]] });
      // 键盘选项：方向键一项项移，焦点落在目标域名上再回车
      const highlighted = () => page.evaluate(() => { const el = document.querySelector('[role="option"][data-highlighted]') ?? (document.activeElement?.getAttribute("role") === "option" ? document.activeElement : null); return el ? (el.textContent ?? "").trim() : ""; });
      let onTarget = false;
      const seen = [];
      for (let i = 0; i < 60; i++) {
        const h = await highlighted();
        seen.push(h);
        if ((onTarget = h.includes(host))) break;
        await page.keyboard.press("ArrowDown");
        await page.waitForTimeout(40);
      }
      if (!onTarget) throw new Error(`方向键选不到 ${host}：${[...new Set(seen)].join(" / ").slice(0, 400)}`);
      await page.keyboard.press("Enter");
      check("9", `${lang} 键盘选中域名 ${host}`, (await picker.innerText()).includes(host), await picker.innerText());
      const pathInput = page.getByRole("textbox", { name: L("路径") }).first();
      await tabTo(pathInput);
      const prefilled = await pathInput.inputValue();
      check("9", `${lang} 选了域名后路径框预填页面的名字（${prefilled}），可以直接改`, prefilled === p.slug, prefilled);
      await page.keyboard.press("ControlOrMeta+A");
      await page.keyboard.type(`walk-${lang}`);
      await shot("06-publish-address");
      const pub = page.getByRole("button", { name: L("发布"), exact: true }).first();
      await tabTo(pub, 80);
      await page.keyboard.press("Enter");
      // 可能有确认对话框
      const confirm = page.getByRole("alertdialog").or(page.getByRole("dialog"));
      if (await confirm.first().isVisible().catch(() => false)) {
        await shot("07-publish-confirm");
        const ok = confirm.first().getByRole("button", { name: new RegExp(`^${L("发布")}`) }).first();
        await tabTo(ok);
        await page.keyboard.press("Enter");
      }
      const live = await until(async () => {
        const r = await edgeGet(host, `/walk-${lang}/`);
        return r.status === 200 && r.text.includes(`走查${lang}页`) ? r : null;
      }, 30_000, "边缘上出页");
      check("9", `${lang} 发布后客户地址出页`, !!live);
      await page.waitForTimeout(800);
      await shot("08-published");
    });
  }
  LANG = "zh";
  me.locale = "zh";
  await page.evaluate(async () => {
    await fetch("/api/auth/locale", { method: "PATCH", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ locale: "zh" }) });
    localStorage.setItem("kumi-locale", "zh");
  });

  // 第 7 条界面：工作空间二里导入两个档案（日本站新版分析探测失败 = 部分失败），完成页推荐子域名「添加」一键打开预填的添加对话框
  await step("7", "导入完成页（界面）", async () => {
    await page.evaluate((ws) => localStorage.setItem("kumi-workspace", ws), me2.ws);
    ptb.dataQueryError = { status: 500, code: "PTX_SERVICE_ERROR", times: 50, sid: "site0002" };
    await page.goto(`${A.base}/#/assets`);
    await page.reload();
    await page.getByRole("button", { name: L("新建") }).first().click();
    await page.locator("[data-assets-new-ptengine]").click();
    const dlg = page.getByRole("dialog");
    await dlg.locator('input[type="email"]').fill("ops@kumi.example");
    await dlg.locator('input[type="password"]').fill("pw-ops-1");
    await dlg.locator("[data-pt-login]").click();
    await dlg.locator("[data-pt-profiles]").waitFor({ timeout: 15_000 });
    // 选中英国站、日本站，别的不选（按复选框现在的状态点）
    for (const name of ["英国站", "日本站", "测试站"]) {
      const box = dlg.locator("[data-pt-profiles] li").filter({ hasText: name }).first().getByRole("checkbox");
      const want = name !== "测试站";
      if ((await box.isChecked()) !== want) await box.click();
    }
    await shot("20-import-pick");
    await dlg.locator("[data-pt-import]").click();
    await dlg.locator("[data-pt-finish]").waitFor({ timeout: 30_000 });
    await until(async () => ((await dlg.innerText()).includes("没完成") ? true : null), 90_000, "完成页写明有项没完成");
    await shot("21-import-done-partial");
    const add = dlg.getByRole("button", { name: /添加 lp\.shop\.localhost/ }).first();
    check("7", "完成页对日本站给「添加 lp.shop.localhost」（推荐子域名）", await add.isVisible());
    await add.click();
    const input = page.getByRole("dialog").getByRole("textbox").first();
    await input.waitFor({ timeout: 10_000 });
    const val = await page.getByRole("dialog").locator('input[value="lp.shop.localhost"]').count();
    check("7", "一键打开添加域名对话框，主机名已预填 lp.shop.localhost", val >= 1);
    await shot("22-import-add-prefilled");
    await page.keyboard.press("Escape");
    ptb.dataQueryError = null;
    await page.evaluate((ws) => localStorage.setItem("kumi-workspace", ws), me.ws);
  });

  // 被别的平台占用（第 5 条）的界面说明；域名健康（整改 A15，平台管理员，实例 B）
  if (takenExternalId)
    await step("5", "被别的平台占用（界面）", async () => {
      await page.goto(`${A.base}/#/assets?kind=domain`);
      await page.reload();
      const row = page.locator("[data-domain-group] li, [data-domain-group] tr, [data-domain-group] [role=row]").filter({ hasText: "taken-lp.ext.localhost" }).first();
      await row.waitFor({ timeout: 15_000 });
      check("5", "列表里写「正在别的平台上使用」并给「怎么解除」", (await row.innerText()).includes("正在别的平台上使用") && (await row.innerText()).includes("怎么解除"), await row.innerText());
      await shot("30-taken-external-list");
      await page.goto(`${A.base}/#/assets/${takenExternalId}`);
      await page.reload();
      await page.getByText("正在别的平台上使用").first().waitFor({ timeout: 15_000 });
      await shot("31-taken-external-detail");
    });
  await step("A15", "域名健康页（界面）", async () => {
    await page.goto(`${B.base}/#/domain-health`);
    await page.reload();
    await page.waitForTimeout(2500);
    const txt = await page.locator("body").innerText();
    check("A15", "平台管理员打开「域名健康」", /域名健康/.test(txt) && /对账/.test(txt), txt.slice(0, 200));
    const run = page.getByRole("button", { name: L("立即对账") }).first();
    await page.locator("body").focus();
    await tabTo(run);
    await page.keyboard.press("Enter");
    await until(async () => (/查了 \d+ 个域名/.test(await page.locator("body").innerText()) && !(await page.locator("body").innerText()).includes("正在对账") ? true : null), 90_000, "对账结果出来");
    await shot("40-domain-health");
  });
  check("9", "全程无页面错误 / 控制台报错", pageErrors.length === 0, pageErrors.slice(0, 5).join(" | "));
}

// ================================================================ 真实账号（第 4 / 7 条只读部分）
async function realWalk() {
  const { PTENGINE_TEST_BACKEND_URL: backend, PTENGINE_TEST_EMAIL: email, PTENGINE_TEST_PASSWORD: password } = process.env;
  if (!backend || !email || !password) {
    check("4/7 真实", "没有 Ptengine 测试账号的环境变量（先 source ~/.kumi-ptengine-test.env）", false, "跳过");
    return;
  }
  /** 详情里不能带出账号：所有写进报告的细节都先过一遍 */
  const scrub = (x) => String(typeof x === "string" ? x : JSON.stringify(x)).split(email).join("<账号>").split(password).join("<密码>");
  const R = await startKumi("real", await createDb("real"), { PTENGINE_BACKEND_URL: backend, PTENGINE_TRACKING_JS_HOST: "" });
  const setup = await fetch(R.base + "/api/auth/setup", { method: "POST", headers: { "content-type": "application/json", origin: R.base }, body: JSON.stringify({ name: "真实走查", email: "real@walk.example", password: "native-walk-pass-2" }) });
  const cookie = setup.headers.get("set-cookie").split(";")[0];
  const boot = await (await fetch(R.base + "/api/bootstrap", { headers: { cookie, origin: R.base } })).json();
  const rc = client(cookie, boot.workspace.id);
  let sid = "";
  let profileId = "";
  // ---- 第 7 条（真实）：登录 + 只读导入 + 完成页清单
  await step("7 真实", "测试账号只读导入", async () => {
    const login = await rc.req(R.base, "POST", "/ptengine/login", { email, password });
    if (!check("7 真实", "测试账号登录成功、列出档案", login.status === 200 && login.body?.step === "pick" && login.body.profiles.length > 0, scrub(`${login.status} ${login.body?.code ?? ""}`))) return;
    const profiles = login.body.profiles;
    const imp = await rc.ok(R.base, "POST", "/ptengine/import", { ticket: login.body.ticket, sids: profiles.map((p) => p.sid) });
    check("7 真实", `导入 ${imp.imported.length} / ${profiles.length} 个档案（只读）`, imp.imported.length === profiles.length, scrub(imp.skipped));
    const ids = imp.imported.map((x) => x.assetId);
    const views = await until(async () => {
      const r = await rc.ok(R.base, "GET", `/ptengine/init?ids=${ids.slice(0, 50).join(",")}`);
      return r.items.every((v) => v.finishedAt || v.error) ? r.items : null;
    }, 240_000, "真实档案初始化结束");
    const states = {};
    for (const v of views) states[v.v5?.state ?? "error"] = (states[v.v5?.state ?? "error"] ?? 0) + 1;
    const domainStates = {};
    for (const v of views) domainStates[v.domain?.state ?? "error"] = (domainStates[v.domain?.state ?? "error"] ?? 0) + 1;
    check("7 真实", `完成页清单与实际一致：每个档案都有结论（新版分析 ${JSON.stringify(states)}；域名 ${JSON.stringify(domainStates)}）`, views.every((v) => v.finishedAt && v.connection), scrub(views.filter((v) => !v.finishedAt).length));
    const failedV5 = views.filter((v) => v.v5?.state === "failed").length;
    check("7 真实", `没能判断新版分析的 ${failedV5} 个档案写「没能检查」可重试（不冒充已开通 / 未开通）`, views.filter((v) => v.v5?.state === "failed").every((v) => typeof v.v5.error === "string" && v.v5.error.length > 0));
    const pick = views.find((v) => v.v5?.state === "enabled") ?? views[0];
    profileId = pick.profileId;
    sid = imp.imported.find((x) => x.assetId === profileId).sid;
  });
  if (!profileId) return;
  // ---- 第 4 条（真实）：本地边缘 *.localhost 上的页面注入追踪代码、SDK 脚本加载；needs_action 引导与「重新检查」走真实只读接口
  await step("4 真实", "追踪代码与登记引导", async () => {
    const host = "lp.real-walk.localhost";
    const d = await connectDomain(rc, R.base, host, { profileAssetId: profileId });
    const p = await newPage(rc, R.base, "真实账号追踪页", { assets: false });
    const pub = await rc.ok(R.base, "POST", `/landing-pages/${p.id}/publish`, { domainId: d.id, path: "/" });
    check("4 真实", "发到绑了真实档案的域名：tracking=injected", pub.tracking === "injected", pub.tracking);
    const r = await edgeGet(host, "/");
    const tag = /<script src="(https:\/\/[^"]+\/(s[0-9a-z]+|[0-9a-z]+)\.js)"><\/script>/.exec(r.text);
    check("4 真实", "页面 <head> 最前面是档案的追踪代码（测试环境 JS 主机，sid 一致）", /<head[^>]*>\s*<!-- Ptengine Tag -->/.test(r.text) && tag && tag[1].endsWith(`/${sid}.js`) && tag[1].startsWith("https://devjs.ptengine.com/"), scrub(r.text.slice(0, 300)));
    // 浏览器里打开本地边缘上的页面：SDK 脚本 200 加载
    const b = browser ?? (browser = await chromium.launch({ executablePath: CHROME, headless: true }));
    const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } });
    // 基线：同一页、挡掉 SDK 脚本时的全局对象（差出来的才是 SDK 自己挂的）
    const blank = await ctx.newPage();
    await blank.route(`**/${sid}.js`, (rt) => rt.abort());
    await blank.goto(edgeUrl(host, "/"));
    await blank.waitForTimeout(1500);
    const baseline = new Set(await blank.evaluate(() => Object.getOwnPropertyNames(window)));
    await blank.close();
    const page = await ctx.newPage();
    const ptRequests = [];
    const sdkLogs = [];
    page.on("console", (m) => /pt|engine/i.test(m.text()) && sdkLogs.push(m.text().slice(0, 120)));
    page.on("request", (q) => /ptengine/i.test(new URL(q.url()).hostname) && ptRequests.push(new URL(q.url()).hostname));
    const sdk = page.waitForResponse((res) => res.url().endsWith(`/${sid}.js`), { timeout: 30_000 });
    await page.goto(edgeUrl(host, "/"));
    const res = await sdk;
    const body = await res.body().catch(() => Buffer.alloc(0));
    await page.waitForTimeout(4000);
    const added = await page.evaluate((base) => Object.getOwnPropertyNames(window).filter((k) => !base.includes(k)), [...baseline]);
    const ptType = await page.evaluate(() => typeof window.ptengine);
    // SDK 发包受档案采集域名白名单影响（*.localhost 不在白名单里，发包前就停下）：这里只验脚本加载并执行，发包要等真实域名（上线前验收）
    const whitelistStop = sdkLogs.some((l) => /no match domain/i.test(l));
    check("4 真实", `SDK 脚本加载 ${res.status()}（${body.length} 字节）并执行：主机不在档案采集域名里，SDK 自己停下（控制台「no match domain」，不发包，window.ptengine=${ptType}）——与「needs_action 要先在 Ptengine 加主域」一致；对 Ptengine 的请求只有 ${[...new Set(ptRequests)].join(", ")}`, res.status() === 200 && body.length > 1000 && (whitelistStop || ptType !== "undefined" || added.length > 0), `${res.status()} ${body.length} ${ptType} ${added.join(",")} ${sdkLogs.join("|")}`);
    if (whitelistStop) untested.push("第 4 条：SDK 发包——本地 *.localhost 不在档案采集域名白名单里，SDK 加载执行后自己停下（no match domain）；发包要在真实域名上、主域加进档案后验证（上线前验收，且加主域属 CP-14 写操作）");
    if (sdkLogs.length) console.log("SDK 控制台：", sdkLogs.slice(0, 5).map(scrub).join(" | "));
    await ctx.close();
    const v = await rc.ok(R.base, "GET", `/domains/${d.id}`);
    check("4 真实", `needs_action：要在 Ptengine 档案里加 ${v.ptengineRegDomain}，「打开 Ptengine 档案设置」指向测试环境的这个档案`, v.ptengineReg === "needs_action" && v.ptengineRegDomain === "real-walk.localhost" && String(v.ptengine?.settingsUrl).endsWith(`/${sid}`), scrub({ r: v.ptengineReg, d: v.ptengineRegDomain, u: v.ptengine?.settingsUrl }));
    const rec = await rc.ok(R.base, "POST", `/domains/${d.id}/ptengine/recheck`);
    // 界面：域名详情里的登记引导（截图前确认页面上没有账号邮箱）
    {
      const [cn, cv] = cookie.split("=");
      const sctx = await b.newContext({ viewport: { width: 1440, height: 900 }, locale: "zh-CN" });
      await sctx.addCookies([{ name: cn, value: cv, url: R.base }]);
      const sp = await sctx.newPage();
      await sp.goto(R.base);
      await sp.evaluate((ws) => (localStorage.setItem("kumi-workspace", ws), localStorage.setItem("kumi-locale", "zh")), rc.ws);
      await sp.goto(`${R.base}/#/assets/${d.id}`);
      await sp.reload();
      await sp.getByText("real-walk.localhost").first().waitFor({ timeout: 20_000 });
      await sp.waitForTimeout(1200);
      const txt = await sp.locator("body").innerText();
      const clean = !txt.includes(email);
      check("4 真实", "域名详情写明要在 Ptengine 档案里加 real-walk.localhost，并给「打开 Ptengine 档案设置」「重新检查」；页面上没有账号邮箱", clean && txt.includes("real-walk.localhost") && /重新检查/.test(txt), clean ? txt.slice(0, 200) : "页面含账号邮箱，未截图");
      if (clean)
        for (const v of W) {
          await sp.setViewportSize({ width: v.width, height: v.height });
          await sp.waitForTimeout(300);
          const file = `zh-50-real-needs-action-${v.name}.png`;
          await sp.screenshot({ path: join(OUT, file) });
          shots.push(file);
        }
      await sctx.close();
    }
    check("4 真实", `「重新检查」走真实只读接口：${rec.recheck?.result}（档案设置里还没看到 real-walk.localhost），状态仍 needs_action`, rec.recheck?.result === "not_found" && rec.ptengineReg === "needs_action", scrub(rec.recheck));
    untested.push("第 4 条：在 Ptengine 档案里手动加主域后「重新检查」转 covered——测试环境写操作（改档案采集域名），待用户授权（CP-14）");
  });
}
