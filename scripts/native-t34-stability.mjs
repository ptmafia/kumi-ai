// 合并前稳定性矩阵（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 34）：同一组主线用例在 main（基线）与本分支各跑同样次数，
// 比成功率与耗时。结论写在 docs/superpowers/specs/2026-11-22-native-stability.md。
//
// 主线用例（每次一轮，按顺序；真实模型、真实 Ptengine 测试账号只读）：
//   lp_create  在 Kumi 对话里说一句要做什么落地页 → 建出落地页且有 ≥ 3 个区块
//   lp_edit    同一对话里「把首屏标题改成『…』」→ 草稿里有这句
//   lp_publish 发布对话框点发布；被发布前检查挡住时让 AI 先改好再点一次 → 已发布、Kumi 地址打得开
//   lp_data    同一对话里「这个落地页现在数据怎么样」→ 调了查数据的工具、回答不空
//   pt_import  登录 Ptengine 测试账号、导入一个档案（第 i 轮导第 i 个，两边同一个）→ 导入成功
//   plan       在 Kumi 对话里说要做一个企划 → 建出企划且有内容
// lp_create 没建出页面时，后三例用接口建的同一份固定页面接着跑（各例互不连累）。
//
// 用法：先在被测树里 npm run build；`set -a; . ~/.kumi-test-model.env; . ~/.kumi-ptengine-test.env; set +a`；
//   node scripts/native-t34-stability.mjs --w <被测树> --label main|branch [--repeats 3]
//   结果追加到 T34_OUT/stability-<label>.json（默认 ~/Downloads/kumi-mockups/ptengine-native/impl-t34）。
//   每次起一个临时 pg 库与临时数据目录，跑完删；只按自己启动的 PID 停服务。凭据只从环境变量读，不打印、不落盘。
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";

const argv = process.argv.slice(2);
const arg = (k, d) => {
  const i = argv.indexOf(k);
  return i >= 0 ? argv[i + 1] : d;
};
const W = arg("--w", new URL("..", import.meta.url).pathname.replace(/\/$/, ""));
const LABEL = arg("--label", "run");
const REPEATS = Number(arg("--repeats", 3));
const ONLY = arg("--cases")?.split(",");
const OUT = process.env.T34_OUT || join(homedir(), "Downloads/kumi-mockups/ptengine-native/impl-t34");
mkdirSync(OUT, { recursive: true });
const { KUMI_TEST_MODEL_BASE_URL: MU, KUMI_TEST_MODEL_API_KEY: MK, KUMI_TEST_MODEL_PROTOCOL: MP, PTENGINE_TEST_EMAIL: PE, PTENGINE_TEST_PASSWORD: PP, PTENGINE_TEST_BACKEND_URL: PB } = process.env;
if (!MU || !MK) throw new Error("没有真实模型的环境变量");
if (!PE || !PP || !PB) throw new Error("没有 Ptengine 测试账号的环境变量");
if (!existsSync(join(W, "dist/server.js"))) throw new Error(`先在 ${W} 里 npm run build`);
const MODEL_ID = process.env.T34_MODEL_ID || "claude-sonnet-5-5";
const SECRETS = [PE, PP, MK, MU, PB].filter((s) => s && s.length > 3);
const scrub = (s) => SECRETS.reduce((a, x) => a.split(x).join("<redacted>"), String(s));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...s) => console.log(`[${new Date().toLocaleTimeString("zh-CN", { hour12: false })}]`, ...s.map(scrub));

const pg = (await import(join(W, "node_modules/pg/lib/index.js"))).default;
const PG_ADMIN = process.env.T34_PG || "postgres://postgres:postgres@127.0.0.1:5433/postgres";
const admin = new pg.Client({ connectionString: PG_ADMIN });
await admin.connect();
const DB = `kumi_t34s_${LABEL.replace(/\W/g, "")}_${randomBytes(3).toString("hex")}`;
await admin.query(`CREATE DATABASE ${DB}`);
const DB_URL = PG_ADMIN.replace(/\/[^/]*$/, `/${DB}`);
const tmp = mkdtempSync(join(tmpdir(), "kumi-t34s-"));
let child = null;
async function cleanup() {
  if (child && child.exitCode === null) {
    const exited = new Promise((r) => child.once("exit", r));
    child.kill("SIGTERM");
    await Promise.race([exited, sleep(20_000)]);
    if (child.exitCode === null) child.kill("SIGKILL");
  }
  await admin.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`).catch((e) => log("删库失败", e.message));
  await admin.end().catch(() => {});
  rmSync(tmp, { recursive: true, force: true });
}
for (const ev of ["SIGINT", "SIGTERM"]) process.on(ev, async () => (await cleanup(), process.exit(130)));

const freePort = () =>
  new Promise((r) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const p = s.address().port;
      s.close(() => r(p));
    });
  });
const port = Number(arg("--port", 0)) || (await freePort());
const base = `http://127.0.0.1:${port}`;
const SYSTEM = ["PATH", "HOME", "USER", "LOGNAME", "SHELL", "TMPDIR", "LANG", "TZ", "TERM"];
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => SYSTEM.includes(k) || k.startsWith("LC_")));
Object.assign(env, {
  KUMI_SKIP_DOTENV: "1", KUMI_ANSWER_FIRST: "off", KUMI_MEMORY_CONSOLIDATION: "off", HOST: "127.0.0.1", PORT: String(port), DATA_DIR: join(tmp, "data"), DATABASE_URL: DB_URL,
  COOKIE_SECURE: "false", KUMI_PUBLIC_TUNNEL: "0", KUMI_PUBLIC_URL: base, KUMI_ENCRYPTION_KEY: randomBytes(32).toString("base64"), RATE_LIMIT_DISABLED: "1",
  PTENGINE_BACKEND_URL: PB, PRESTOP_DELAY_MS: "0", DRAIN_TIMEOUT_MS: "0",
});
mkdirSync(env.DATA_DIR, { recursive: true });
let logs = "";
child = spawn(process.execPath, [join(W, "dist/server.js"), "--production"], { cwd: W, env, stdio: ["ignore", "pipe", "pipe"] });
child.stdout.on("data", (d) => (logs = (logs + d).slice(-300_000)));
child.stderr.on("data", (d) => (logs = (logs + d).slice(-300_000)));
log(`${LABEL}：服务 PID ${child.pid}，${base}`);
for (let i = 0; ; i++) {
  if (child.exitCode !== null) throw new Error("服务退出：" + scrub(logs.slice(-2000)));
  const r = await fetch(base + "/api/auth/status").catch(() => null);
  if (r?.ok) break;
  if (i > 600) throw new Error("服务没起来");
  await sleep(300);
}

class Client {
  constructor() {
    this.base = base;
    this.cookie = "";
    this.workspace = "";
  }
  headers() {
    return { "content-type": "application/json", origin: this.base, cookie: this.cookie, ...(this.workspace ? { "x-workspace-id": this.workspace } : {}), "x-locale": "zh", "x-time-zone": "Asia/Shanghai" };
  }
  async api(path, method = "GET", body, { raw = false } = {}) {
    const r = await fetch(this.base + "/api" + path, { method, headers: this.headers(), body: body === undefined ? undefined : JSON.stringify(body) });
    const sc = r.headers.get("set-cookie");
    if (sc) this.cookie = sc.split(";")[0];
    const text = await r.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {}
    if (!r.ok && !raw) throw new Error(`${method} ${path} → ${r.status} ${scrub(text.slice(0, 300))}`);
    return raw ? { status: r.status, body: json } : json;
  }
}
const c = new Client();
await c.api("/auth/setup", "POST", { email: `owner-${Date.now()}@example.test`, name: "owner", password: "test-only-password-928!" });
c.workspace = (await c.api("/bootstrap")).workspace.id;
await c.api("/resources", "POST", { kind: "provider", name: "真实模型", data: { protocol: MP || "anthropic", baseUrl: MU, model: MODEL_ID, contextWindow: 200000, maxRetries: 1 }, secret: MK });

const { turn } = await import(join(W, "scripts/stability/lib.mjs")).catch(() => ({}));
if (!turn) throw new Error("被测树里没有 scripts/stability/lib.mjs");

async function messagesOf(sessionId) {
  const s = await c.api(`/sessions/${sessionId}`);
  return Array.isArray(s?.messages) ? s.messages : [];
}
const blocksOf = (m) => (Array.isArray(m?.data?.content) ? m.data.content : Array.isArray(m?.content) ? m.content : []);
const toolCallsOf = (msgs) => msgs.flatMap((m) => [...(m.role === "assistant" ? blocksOf(m).filter((b) => b?.type === "toolCall").map((b) => b.name) : []), ...(m.role === "toolResult" && (m.data?.toolName || m.toolName) ? [m.data?.toolName || m.toolName] : [])]);
const textOf = (cc) => (typeof cc === "string" ? cc : Array.isArray(cc) ? cc.filter((x) => x?.type === "text").map((x) => x.text).join("") : "");
const lastReply = (msgs) => textOf(blocksOf([...msgs].reverse().find((m) => m.role === "assistant" && textOf(blocksOf(m)).trim())));
const say = (sid, input, o = {}) => turn(c, sid, input, { onAsk: "answer", onApproval: "approve", timeoutMs: 12 * 60_000, ...o });
const FALLBACK =
  `<!DOCTYPE html><html lang="zh"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="lpx-format" content="4"><title>CICA 试用装</title>` +
  `<style type="text/tailwindcss" data-pt-id="theme">@theme { }</style></head><body data-pt-id="root">` +
  `<section data-pt-id="hero" data-pt-name="首屏" class="py-24 px-6"><div data-pt-type="container" data-pt-id="hero-c" class="mx-auto max-w-[960px]"><h2 data-pt-type="text" data-pt-id="hero-t" class="text-[32px] font-bold">CICA 修护精华 7 天试用</h2></div></section>` +
  `<section data-pt-id="proof" data-pt-name="成分证据" class="py-16 px-6"><div data-pt-type="container" data-pt-id="proof-c" class="mx-auto max-w-[960px]"><h2 data-pt-type="text" data-pt-id="proof-t" class="text-[24px] font-bold">积雪草 92%</h2></div></section>` +
  `<section data-pt-id="close" data-pt-name="领取" class="py-16 px-6"><div data-pt-type="container" data-pt-id="close-c" class="mx-auto max-w-[960px]"><a data-pt-type="button" data-pt-id="close-b" href="#" class="rounded-full px-6 py-2">领取试用装</a></div></section></body></html>`;
const sectionCount = (src) => (String(src ?? "").match(/<section\b/g) ?? []).length;
let ptProfiles = null;

const CASES = ["lp_create", "lp_edit", "lp_publish", "lp_data", "pt_import", "plan"].filter((k) => !ONLY || ONLY.includes(k));
const rows = [];
const record = (r, k, t0, ok, detail) => {
  const row = { label: LABEL, round: r, case: k, ok: !!ok, ms: Date.now() - t0, detail: scrub(typeof detail === "string" ? detail : JSON.stringify(detail)).slice(0, 1200) };
  rows.push(row);
  log(`${ok ? "✓" : "✗"} 第 ${r} 轮 ${k} ${(row.ms / 1000).toFixed(1)} 秒 ${ok ? "" : row.detail.slice(0, 400)}`);
  writeFileSync(join(OUT, `stability-${LABEL}.json`), JSON.stringify({ label: LABEL, w: W, model: MODEL_ID, repeats: REPEATS, rows }, null, 2));
};

try {
  for (let r = 1; r <= REPEATS; r++) {
    let sid = null;
    let pageId = null;
    const TITLE = `换季泛红，先稳住再说 ${r}`;
    if (CASES.includes("lp_create")) {
      const t0 = Date.now();
      const before = new Set(((await c.api("/landing-pages")).pages ?? []).map((p) => p.id));
      sid = (await c.api("/sessions", "POST", { name: `稳定性 ${r}` })).id;
      const st = await say(sid, "帮我做一个落地页：CICA 修护精华 7 天试用装，给换季容易泛红的 25–35 岁女性看，要有首屏、成分证据、用户评价和领取试用装。按你的建议直接做，不用再问我。");
      const created = ((await c.api("/landing-pages")).pages ?? []).filter((p) => !before.has(p.id));
      pageId = created[0]?.id ?? null;
      const page = pageId ? await c.api(`/landing-pages/${pageId}`) : null;
      const n = sectionCount(page?.draft);
      record(r, "lp_create", t0, st.status === "completed" && pageId && n >= 3, { status: st.status, outcome: st.outcome, created: created.length, sections: n, asks: st.asks.length, errors: st.errors });
    }
    if (!pageId && CASES.some((k) => k.startsWith("lp_") && k !== "lp_create")) {
      const p = await c.api("/landing-pages", "POST", { name: `稳定性固定页 ${r}`, source: FALLBACK });
      pageId = p.id;
      sid = (await c.api("/sessions", "POST", { name: `稳定性固定页 ${r}`, build: { kind: "landing_page", target: { id: pageId } } })).id;
    }
    if (CASES.includes("lp_edit")) {
      const t0 = Date.now();
      const st = await say(sid, `把首屏标题改成「${TITLE}」`);
      const page = await c.api(`/landing-pages/${pageId}`);
      record(r, "lp_edit", t0, st.status === "completed" && String(page.draft ?? "").includes(TITLE), { status: st.status, outcome: st.outcome, hasTitle: String(page.draft ?? "").includes(TITLE), errors: st.errors });
    }
    if (CASES.includes("lp_publish")) {
      // 发布 = 人在发布对话框里点发布（POST publish）；被发布前检查挡住（AI 做的页常留占位图）时，像真实用户一样让 AI 先改好，再点一次
      const t0 = Date.now();
      let p1 = await c.api(`/landing-pages/${pageId}/publish`, "POST", {}, { raw: true });
      let fix = null;
      if (p1.status >= 300) {
        fix = { code: p1.body?.code, st: (await say(sid, "发布前检查没过，帮我把挡着发布的问题改好（占位图先去掉，没有的信息就删掉那一段），改好告诉我。", { onApproval: "reject" })).status };
        p1 = await c.api(`/landing-pages/${pageId}/publish`, "POST", {}, { raw: true });
      }
      const page = await c.api(`/landing-pages/${pageId}`);
      let live = null;
      if (page.url) live = await fetch(page.url).then((x) => x.status).catch((e) => String(e.message));
      record(r, "lp_publish", t0, p1.status < 300 && page.status === "published" && live === 200, { publish: p1.status, code: p1.body?.code, fix, pageStatus: page.status, live });
    }
    if (CASES.includes("lp_data")) {
      const t0 = Date.now();
      const st = await say(sid, "这个落地页现在数据怎么样？");
      const msgs = await messagesOf(sid);
      if (r === 1) writeFileSync(join(OUT, `stability-${LABEL}-msgs-sample.json`), scrub(JSON.stringify(msgs.slice(-6), null, 1)).slice(0, 20000));
      const tools = toolCallsOf(msgs.slice(-40));
      const reply = lastReply(msgs);
      const dataTool = tools.some((t) => /stats|analysis|metric|report|block/.test(t));
      record(r, "lp_data", t0, st.status === "completed" && dataTool && reply.trim().length > 10, { status: st.status, tools: [...new Set(tools)], reply: reply.slice(0, 300), errors: st.errors });
    }
    if (CASES.includes("pt_import")) {
      const t0 = Date.now();
      let ok = false;
      let detail = {};
      try {
        const l = await c.api("/ptengine/login", "POST", { email: PE, password: PP }, { raw: true });
        if (l.status === 200 && l.body?.step === "pick") {
          ptProfiles ??= l.body.profiles.map((p) => p.sid);
          const sidPick = ptProfiles[(r - 1) % ptProfiles.length];
          const im = await c.api("/ptengine/import", "POST", { ticket: l.body.ticket, sids: [sidPick] }, { raw: true });
          ok = im.status === 200 && (im.body?.imported?.length ?? 0) === 1;
          detail = { login: l.status, import: im.status, imported: im.body?.imported?.length, failed: im.body?.failed ?? im.body?.errors ?? null, code: im.body?.code };
        } else detail = { login: l.status, step: l.body?.step, code: l.body?.code };
      } catch (e) {
        detail = { error: e.message };
      }
      record(r, "pt_import", t0, ok, detail);
    }
    if (CASES.includes("plan")) {
      const t0 = Date.now();
      const before = new Set(((await c.api("/plans")).plans ?? (await c.api("/plans")).items ?? []).map((p) => p.id));
      const psid = (await c.api("/sessions", "POST", { name: `稳定性企划 ${r}` })).id;
      const st = await say(psid, "帮我做一个企划：CICA 修护精华的冬季拉新，主要对象是换季容易泛红的 25–35 岁女性，渠道是 Meta 广告加落地页。按你的建议直接做，不用再问我。");
      const list = await c.api("/plans");
      const created = (list.plans ?? list.items ?? []).filter((p) => !before.has(p.id));
      let filled = false;
      if (created[0]) {
        const p = await c.api(`/plans/${created[0].id}`);
        if (r === 1) writeFileSync(join(OUT, `stability-${LABEL}-plan-sample.json`), scrub(JSON.stringify(p, null, 1)).slice(0, 20000));
        const d = p.draft ?? {};
        // 企划是「AI 出候选、人采用」：一轮对话后应有候选（诉求设计等）或已写进定稿的内容
        filled = Object.values(p.candidates ?? {}).some((x) => (x?.items ?? []).length > 0) || ["messaging", "outline", "wireframe"].some((k) => JSON.stringify(d[k] ?? {}).length > 200);
      }
      record(r, "plan", t0, st.status === "completed" && created.length >= 1 && filled, { status: st.status, outcome: st.outcome, created: created.length, filled, asks: st.asks.length, errors: st.errors });
    }
  }
} catch (e) {
  log("中断：", e?.stack?.split("\n").slice(0, 4).join(" | ") ?? e);
  rows.push({ label: LABEL, aborted: scrub(String(e?.message ?? e)) });
  writeFileSync(join(OUT, `stability-${LABEL}.json`), JSON.stringify({ label: LABEL, w: W, model: MODEL_ID, repeats: REPEATS, rows }, null, 2));
  writeFileSync(join(OUT, `stability-${LABEL}.server.log`), scrub(logs.slice(-200_000)));
} finally {
  const by = {};
  for (const x of rows.filter((x) => x.case)) {
    by[x.case] ??= { ok: 0, n: 0, ms: [] };
    by[x.case].n++;
    if (x.ok) by[x.case].ok++;
    by[x.case].ms.push(x.ms);
  }
  for (const [k, v] of Object.entries(by)) log(`${LABEL} ${k}：${v.ok}/${v.n}，耗时中位 ${(v.ms.sort((a, b) => a - b)[Math.floor(v.ms.length / 2)] / 1000).toFixed(1)} 秒`);
  await cleanup();
}
process.exit(0);
