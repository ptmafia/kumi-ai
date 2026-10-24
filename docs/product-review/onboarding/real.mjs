// 对话式上手的真实模型复测（DeepSeek）：3008 库只读备份的副本里的模型连接（方法同 scripts/stability/setup.mjs：只读 backup + .encryption-key，
// 所有者换一次性密码，只写进副本；不读 .env、不碰 3008 进程）+ 假 Meta（tests/helpers/fake-ad-platforms.ts）。
// 副本里所有者新建一个工作空间（沿用他自己空间里的 DeepSeek，只读），走 A（所有者）一遍、再邀请一个成员走 B 一遍，经接口点选，记下 Kumi 每一步与模型的回答。
//   A：开始 → 广告投放 → 接 Meta（经接口填凭据）→ 第一个答案 → 中途问一句（真实模型回答）→ 接着做 → 好，每天早上 09:00（代答 create_rule，确认）→ 邀请 → 走完
//   B：成员开始 → 电商运营 → 团队口径 + 试一个 → 点第一个问题（真实模型 / 快速通道回答）→ 需要你的时候
// 用法（cwd = worktree，先 npm run build）：KUMI_REAL_ROOT=/tmp/kumi-onb/real node --import tsx docs/product-review/onboarding/real.mjs <out.jsonl>
import { spawn } from "node:child_process";
import { appendFileSync, copyFileSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { randomBytes, scryptSync } from "node:crypto";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { startFakePlatforms } from "../../../tests/helpers/fake-ad-platforms.ts";

const W = resolve(new URL("../../..", import.meta.url).pathname);
const ROOT = process.env.KUMI_REAL_ROOT || "/tmp/kumi-onb/real";
const SRC = "/Users/nathan/Downloads/pi-agent-studio-local/data";
const WS = "ws_083e2f4b988b46a2a2f4077b5920c8b6";
const OWNER = "usr_69c1a0fa43d643448e239241987b2069";
const DS = "provider_617f8b25af064e0a95283d3ad53f2b04";
const OUT = process.argv[2] || join(ROOT, "real.jsonl");
const DATA = join(ROOT, "data");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (s) => process.stderr.write(`[real] ${s}\n`);

// ---- 副本
rmSync(DATA, { recursive: true, force: true });
mkdirSync(DATA, { recursive: true });
const { default: Database } = await import(join(W, "node_modules/better-sqlite3/lib/index.js")).catch(() => import("better-sqlite3"));
const src = new Database(join(SRC, "kumi.sqlite"), { readonly: true, fileMustExist: true });
await src.backup(join(DATA, "kumi.sqlite"));
src.close();
if (existsSync(join(SRC, ".encryption-key"))) copyFileSync(join(SRC, ".encryption-key"), join(DATA, ".encryption-key"));
const pw = randomBytes(18).toString("base64url");
const salt = randomBytes(16).toString("hex");
let email;
{
  const db = new DatabaseSync(join(DATA, "kumi.sqlite"));
  db.prepare("UPDATE users SET password = ? WHERE id = ?").run(`${salt}:${scryptSync(pw, salt, 64).toString("hex")}`, OWNER);
  email = db.prepare("SELECT email FROM users WHERE id = ?").get(OWNER).email;
  const s = JSON.parse(db.prepare("SELECT settings FROM workspaces WHERE id = ?").get(WS).settings);
  s.assistant = { ...(s.assistant ?? {}), providerId: DS };
  db.prepare("UPDATE workspaces SET settings = ? WHERE id = ?").run(JSON.stringify(s), WS);
  db.close();
}

// ---- 假 Meta
const fake = await startFakePlatforms();
const day = (offset) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
fake.meta.campaigns.splice(0, Infinity, { id: "c1", name: "春季上新", status: "ACTIVE" }, { id: "c2", name: "秋季清仓 F", status: "ACTIVE" }, { id: "c3", name: "品牌词", status: "ACTIVE" });
for (let d = -21; d <= -1; d++)
  fake.meta.insights.push(
    { campaign_id: "c1", campaign_name: "春季上新", date_start: day(d), date_stop: day(d), spend: "4200.00", account_currency: "USD", impressions: "50000", clicks: "1200", actions: [{ action_type: "omni_purchase", value: "60" }], action_values: [{ action_type: "omni_purchase", value: "13020.00" }] },
    { campaign_id: "c2", campaign_name: "秋季清仓 F", date_start: day(d), date_stop: day(d), spend: "3100.00", account_currency: "USD", impressions: "40000", clicks: "900", actions: [{ action_type: "omni_purchase", value: "20" }], action_values: [{ action_type: "omni_purchase", value: d >= -7 ? "3720.00" : "7440.00" }] },
    { campaign_id: "c3", campaign_name: "品牌词", date_start: day(d), date_stop: day(d), spend: "2300.00", account_currency: "USD", impressions: "20000", clicks: "800", actions: [{ action_type: "omni_purchase", value: "40" }], action_values: [{ action_type: "omni_purchase", value: "7820.00" }] },
  );
const META = fake.integrations().meta;

// ---- 服务（被测 worktree 的生产构建）
const probe = createServer();
await new Promise((r) => probe.listen(0, "127.0.0.1", r));
const port = probe.address().port;
await new Promise((r) => probe.close(r));
const base = `http://127.0.0.1:${port}`;
const SYSTEM = ["PATH", "HOME", "USER", "LOGNAME", "SHELL", "TMPDIR", "LANG", "TZ", "TERM"];
const env = Object.fromEntries(SYSTEM.filter((k) => process.env[k]).map((k) => [k, process.env[k]]));
const server = spawn(process.execPath, [join(W, "dist/server.js"), "--production"], {
  cwd: W,
  env: { ...env, KUMI_SKIP_DOTENV: "1", KUMI_MEMORY_CONSOLIDATION: "off", KUMI_ANSWER_FIRST: "on", HOST: "127.0.0.1", PORT: String(port), DATA_DIR: DATA, COOKIE_SECURE: "false", KUMI_PUBLIC_TUNNEL: "0", ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "127.0.0.1", RATE_LIMIT_DISABLED: "1" },
  stdio: ["ignore", "pipe", "pipe"],
});
let logs = "";
server.stdout.on("data", (d) => (logs = (logs + d).slice(-400000)));
server.stderr.on("data", (d) => (logs = (logs + d).slice(-400000)));
for (let i = 0; i < 1200; i++) {
  try {
    if ((await fetch(base + "/api/auth/status")).ok) break;
  } catch {
    /* 还没起来 */
  }
  await sleep(100);
}

const client = (cookie = "", ws = "") => {
  const c = { cookie, ws };
  c.api = async (path, method = "GET", body) => {
    const r = await fetch(base + "/api" + path, { method, headers: { "content-type": "application/json", origin: base, cookie: c.cookie, ...(c.ws ? { "x-workspace-id": c.ws } : {}), "x-locale": "zh" }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    const sc = r.headers.get("set-cookie");
    if (sc) c.cookie = sc.split(";")[0];
    const text = await r.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      /* 不是 JSON */
    }
    return { status: r.status, body: json, text };
  };
  return c;
};
const until = async (fn, ms = 60_000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await sleep(500);
  }
  return null;
};
const waitRun = async (c, runId, done = (r) => !["running", "awaiting_approval", "queued"].includes(r.status), ms = 5 * 60_000) => until(async () => {
  const r = (await c.api(`/runs/${runId}`)).body;
  return r && done(r) ? r : null;
}, ms);
const textOf = (m) => (typeof m?.content === "string" ? m.content : Array.isArray(m?.content) ? m.content.map((x) => x?.text ?? "").join("") : "");
const runAnswer = async (c, sid, runId) => {
  const d = (await c.api(`/sessions/${sid}`)).body;
  const ms = (d.messages ?? []).filter((m) => m.runId === runId);
  return { answer: ms.filter((m) => m.role === "assistant").map(textOf).join("\n").trim().slice(0, 1500), tools: ms.filter((m) => m.role === "toolResult").map((m) => m.data?.toolName ?? "?") };
};
const notesOf = async (c, sid) => ((await c.api(`/sessions/${sid}`)).body.messages ?? []).filter((m) => m.data?.customType === "kumi.onboarding").map((m) => m.data.details);
const rec = { at: new Date().toISOString(), a: {}, b: {} };

try {
  const owner = client();
  const login = await owner.api("/auth/login", "POST", { email, password: pw });
  if (login.status !== 200) throw new Error("登录失败：" + login.text);
  owner.ws = WS;
  const w = await owner.api("/workspaces", "POST", { name: "上手复测" });
  owner.ws = w.body.id ?? w.body.workspace?.id;
  const boot = (await owner.api("/bootstrap")).body;
  rec.a.demoModel = !!boot.assistant?.demoModel;
  log(`新工作空间 ${owner.ws}，Kumi 用演示模型：${rec.a.demoModel}`);
  // ---- A
  const t0 = Date.now();
  const st = (await owner.api("/onboarding/start", "POST", {})).body;
  const sid = st.sessionId;
  await owner.api("/onboarding/act", "POST", { step: "role", choice: "pick", role: "ads" });
  const conn = (await owner.api("/onboarding/act", "POST", { step: "connect", choice: "platform", platform: "meta" })).body;
  const iid = conn.connect.integrationId;
  const full = (await owner.api(`/resources/${iid}`)).body;
  await owner.api(`/resources/${iid}`, "PUT", { kind: "integration", name: full.name, data: { ...full.data, baseUrl: META.data.baseUrl } });
  await owner.api(`/integrations/${iid}/credentials`, "PUT", { scope: "workspace", credentials: JSON.parse(META.secret) });
  await until(async () => (await owner.api("/onboarding")).body.state.current === "today");
  rec.a.firstAnswerMs = Date.now() - t0;
  const ns = await notesOf(owner, sid);
  rec.a.answer = ns.find((n) => n.step === "answer")?.text;
  log("A 第一个答案：" + rec.a.answer);
  // 中途问一句（真实模型）
  const mid = (await owner.api(`/sessions/${sid}/runs`, "POST", { input: "上周哪个活动最拖后腿？为什么？" })).body;
  const midRun = await waitRun(owner, mid.runId);
  rec.a.mid = { status: midRun?.status, ...(await runAnswer(owner, sid, mid.runId)), stepAfter: (await owner.api("/onboarding")).body.state.current };
  log("A 中途提问：" + rec.a.mid.status + " " + rec.a.mid.answer.slice(0, 200));
  await owner.api("/onboarding/resume", "POST", {});
  const acc = (await owner.api("/onboarding/act", "POST", { step: "today", choice: "accept", time: "09:00" })).body;
  const tr = (await owner.api(`/sessions/${sid}/runs`, "POST", { input: acc.send })).body;
  const waiting = await waitRun(owner, tr.runId, (r) => r.status === "awaiting_approval" || !["running", "queued"].includes(r.status));
  const action = waiting?.actions?.find((a) => a.status === "awaiting_approval");
  rec.a.rule = { card: !!action, tool: action?.name, callId: action?.toolCallId };
  if (action) await owner.api(`/actions/${action.id}/decision`, "POST", { approved: true });
  await waitRun(owner, tr.runId);
  rec.a.rule.closing = (await runAnswer(owner, sid, tr.runId)).answer;
  await until(async () => (await owner.api("/onboarding")).body.state.current === "invite", 30_000);
  const inv = (await owner.api("/members", "POST", { email: `onb-real-${Date.now()}@example.test`, role: "member" })).body;
  await owner.api("/onboarding/act", "POST", { step: "invite", choice: "done" });
  rec.a.finished = (await owner.api("/onboarding")).body.state.current === null;
  rec.a.steps = (await notesOf(owner, sid)).map((n) => n.step);
  log("A 走完：" + rec.a.finished + " " + rec.a.steps.join(","));
  // ---- B
  const token = String(inv.inviteUrl).split("/#/invite/")[1];
  const member = client();
  const acceptR = await member.api(`/invites/${token}/accept`, "POST", { name: "小林", password: "real-onboarding-pass-1" });
  if (acceptR.status !== 200) throw new Error("接受邀请失败：" + acceptR.text);
  member.ws = owner.ws;
  const t1 = Date.now();
  const mst = (await member.api("/onboarding/start", "POST", {})).body;
  const msid = mst.sessionId;
  rec.b.welcome = (await notesOf(member, msid))[0]?.text;
  await member.api("/onboarding/act", "POST", { step: "role", choice: "pick", role: "ecommerce" });
  const mns = await notesOf(member, msid);
  rec.b.rules = mns.find((n) => n.step === "rules")?.rules;
  const q = mns.find((n) => n.step === "try")?.questions?.[0];
  rec.b.question = q;
  const ask = (await member.api("/onboarding/act", "POST", { step: "try", choice: "ask", text: q })).body;
  const mr = (await member.api(`/sessions/${msid}/runs`, "POST", { input: ask.send })).body;
  const mrun = await waitRun(member, mr.runId);
  rec.b.ask = { status: mrun?.status, ...(await runAnswer(member, msid, mr.runId)) };
  rec.b.firstQuestionMs = Date.now() - t1;
  await until(async () => (await member.api("/onboarding")).body.state.current === null, 30_000);
  rec.b.steps = (await notesOf(member, msid)).map((n) => n.step);
  log("B 回答：" + rec.b.ask.status + " " + rec.b.ask.answer.slice(0, 200));
  log("B 步骤：" + rec.b.steps.join(","));
} catch (e) {
  rec.error = e instanceof Error ? e.stack : String(e);
  log("✖ " + rec.error);
  rec.serverTail = logs.slice(-3000);
} finally {
  appendFileSync(OUT, JSON.stringify(rec) + "\n");
  server.kill("SIGTERM");
  await fake.close();
  await sleep(500);
  // 副本里有解密连接要用的密钥与一次性密码：用完就删
  rmSync(DATA, { recursive: true, force: true });
}
process.exit(rec.error ? 1 : 0);
