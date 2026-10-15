// 端到端（feat/ctx-inventory）：生产构建 + 随机端口 + KUMI_SKIP_DOTENV=1 + 门槛种子 + 假 Meta / Shopify + 脚本化假模型，全走 HTTP 接口。
//   1. 建本体（门槛种子：DTC 模板含商品、商品款式、活动落地页）+ 团队知识：对话里新加代言人、策略、目标三类并录入（确认卡逐张允许）；
//   2. 问「上周新品种草 D 的 ROAS（平台口径）为什么掉了」→ 回答指出主推款（亚麻衬衫）缺货与代言档期结束，引用来源；
//   3. 对话里新加「竞品价格」并录两条，问「为什么新品种草 D 的转化下降了」→ 回答能引用竞品价格条目；
//   4. 问「这个月 Meta 投放离目标还差多少，按我们的策略该怎么调？」→ 回答引用目标（实际值 / 达成率 / 差距）与策略，建议不违反策略；
//   5. 「把新品种草 D 暂停」的确认卡提醒对应商品缺货（拒绝，不写平台）；
//   6. 建「主推款缺货就提醒」条件自动化：确认卡列出现在已经缺货的 D；之后羊毛围巾卖空，立刻检查 → 命中直播引流 E。
// 用法：npm run build && node --import tsx scripts/ctx-inventory-e2e.mjs（结果写 CTX_OUT，默认 /tmp/kumi-ctxinv-e2e/result.json）
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { startScriptedModel } from "../tests/helpers/scripted-model.ts";
import { startGateFakePlatforms } from "./gate/fake-platforms.ts";
import { walkthroughEnv } from "./walkthrough-env.mjs";

const SERVER_JS = resolve(process.env.KUMI_SERVER_JS || "dist/server.js");
if (!existsSync(SERVER_JS)) throw new Error(`找不到 ${SERVER_JS}：先构建`);
const out = process.env.CTX_OUT || "/tmp/kumi-ctxinv-e2e";
mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = async () => {
  const s = createServer();
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  const p = s.address().port;
  await new Promise((r) => s.close(r));
  return p;
};
const runChild = (args, env) =>
  new Promise((res) => {
    const c = spawn(process.execPath, args, { env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    c.stdout.on("data", (d) => (stdout += d));
    c.stderr.on("data", (d) => (stderr += d));
    c.on("close", (status) => res({ status, stdout, stderr }));
  });
const lastJson = (r, what) => {
  const last = (r.stdout || "").trim().split("\n").at(-1) ?? "";
  if (r.status !== 0 || !last.startsWith("{")) throw new Error(`${what}失败：` + (r.stderr || r.stdout).slice(-2000));
  return JSON.parse(last);
};
const jsonOf = (s) => {
  const i = String(s).indexOf("{");
  return i < 0 ? null : JSON.parse(String(s).slice(i));
};

const fake = await startGateFakePlatforms();
const today = fake.today;
const addDays = (ymd, n) => {
  const d = new Date(ymd + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const dow = new Date(today + "T00:00:00Z").getUTCDay();
const lastMonday = addDays(today, -((dow + 6) % 7) - 7);
const monthStart = today.slice(0, 8) + "01";
const monthEnd = addDays(addDays(monthStart, 32).slice(0, 8) + "01", -1);

// ---------------------------------------------------------------- 脚本化模型：每条用户消息一套步骤

const model = await startScriptedModel();
const flows = [];
const unmatched = [];
const flow = (match, steps) => flows.push({ match, steps });
const T = (id, name, args) => ({ calls: [{ id, name, args }] });
const resultOf = (i, id) => jsonOf(i.toolResults.find((r) => r.id === id)?.content ?? "");
model.setScript("kumi-walk", (i) => {
  if (!/你是 Kumi/.test(i.system)) return { text: "背景信息" };
  // 最后一条用户消息（前面可能还夹着隐藏的提示消息：从后往前找第一条对得上的）
  const users = (i.messages ?? []).filter((m) => m.role === "user").map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content)));
  const said = [i.lastUser, ...users.reverse()].find((t) => flows.some((x) => t.includes(x.match))) ?? i.lastUser;
  const f = flows.find((x) => said.includes(x.match));
  if (!f) {
    unmatched.push(JSON.stringify(i.messages?.slice(-3) ?? []).slice(0, 1500));
    return { text: "好的。" };
  }
  const step = f.steps[i.toolResults.length];
  return typeof step === "function" ? step(i) : (step ?? { text: "好了。" });
});

flow("以后把代言人、策略和目标也记进来", [T("d1", "define_context_type", { template: "spokesperson" }), T("d2", "define_context_type", { template: "strategy" }), T("d3", "define_context_type", { template: "goal" }), { text: "建好了代言人、策略与原则、目标与 KPI 三类：可以直接在对话里说、上传表格，或从 Google Sheets 同步。" }]);
flow("代言人林夏", [
  T("r1", "record_context", { type: "代言人", entries: [{ name: "林夏", products: "亚麻衬衫", start_date: addDays(today, -60), end_date: addDays(lastMonday, 2), channels: "Meta、小红书" }] }),
  T("r2", "record_context", { type: "策略与原则", entries: [{ principle: "Meta 花费占比不超过 60%", area: "budget" }, { principle: "拉新优先：预算先给拉新活动", area: "channel" }] }),
  T("r3", "record_context", { type: "目标与 KPI", entries: [{ name: "本月 Meta 花费", metric: "花费", target_value: 600000, direction: "at_most", start_date: monthStart, end_date: monthEnd, channel: "Meta" }] }),
  { text: "记好了。" },
]);
const ROAS_Q = "上周新品种草 D 的 ROAS（平台口径）为什么掉了";
flow(ROAS_Q, [
  T("m1", "compute_metric", { metric: "platform_roas", period: "last_week", filters: { campaign: "新品种草 D" }, compare: "previous_period" }),
  T("f1", "find_context", { period: "last_week", objects: ["新品种草 D"], about: ROAS_Q }),
  (i) => {
    const m = resultOf(i, "m1");
    const c = resultOf(i, "f1");
    const roas = m?.total?.value;
    const cites = (c?.entries ?? []).map((e) => e.cite);
    return { text: `上周「新品种草 D」的 ROAS（平台口径）是 ${roas}。\n\n数据显示：${(m?.stock ?? []).join("；")}。\n\n可能的原因：\n- ${(c?.stock ?? []).join("；")}\n${cites.map((x) => `- ${x}`).join("\n")}\n\n建议先补货或暂停对应活动。` };
  },
]);
flow("以后把竞品价格也记进来", [
  T("d4", "define_context_type", {
    name: "competitor_price",
    title: "竞品价格",
    description: "竞品同类商品的售价变化。",
    usage: "解释转化、ROAS 为什么变了时，看那几天竞品有没有调价。",
    fields: [
      { name: "competitor", title: "竞品", type: "text", description: "哪个品牌", required: true },
      { name: "product", title: "对标商品", type: "text", description: "和我们哪个商品撞上" },
      { name: "price", title: "价格", type: "currency", description: "竞品现在的售价" },
      { name: "seen_on", title: "日期", type: "date", description: "哪天看到的" },
    ],
    timeFrom: "seen_on",
    relates: [{ field: "product", type: "product" }],
    feeds: ["chat", "upload", "sheets"],
    maintainer: "投放组",
    custom: true,
  }),
  T("r4", "record_context", { type: "竞品价格", entries: [{ competitor: "C 品牌", product: "亚麻衬衫", price: 199, seen_on: addDays(lastMonday, 1) }, { competitor: "B 品牌", product: "风衣", price: 599, seen_on: addDays(lastMonday, 3) }] }),
  { text: "竞品价格建好了，记了两条。" },
]);
const CVR_Q = "为什么新品种草 D 的转化下降了";
flow(CVR_Q, [
  T("f2", "find_context", { period: "last_week", objects: ["新品种草 D"], about: CVR_Q }),
  (i) => {
    const c = resultOf(i, "f2");
    return { text: `可能的原因（背景信息）：\n${(c?.entries ?? []).map((e) => `- ${e.cite}`).join("\n")}\n${(c?.stock ?? []).map((s) => `- ${s}`).join("\n")}` };
  },
]);
const GOAL_Q = "这个月 Meta 投放离目标还差多少，按我们的策略该怎么调？";
flow(GOAL_Q, [
  T("f3", "find_context", { period: "this_month", about: GOAL_Q }),
  (i) => {
    const c = resultOf(i, "f3");
    const strategies = (c?.entries ?? []).filter((e) => e.kind === "strategy");
    return { text: `${(c?.goals ?? []).join("\n")}\n\n按我们的策略（${strategies.map((s) => s.cite).join("；")}）：Meta 花费控制在 60% 以内，多出的预算优先给拉新活动。` };
  },
]);
flow("把新品种草 D 暂停", [T("e1", "resolve_entity", { text: "新品种草 D", type: "campaign" }), (i) => T("p1", "onto_pause_campaign", { object: resultOf(i, "e1").candidates[0]._oid }), { text: "没有暂停。" }]);
flow("主推款缺货就提醒我", [T("c1", "create_rule", { title: "主推款缺货", when: { type: "campaign", where: "status == 'active' && stock() <= 0" }, then: [{ notify: ["creator"] }, { action: "pause_campaign", mode: "prepare" }] }), { text: "规则建好了。" }]);

// ---------------------------------------------------------------- 起服务

const EMAIL = "linxia@kumi-gate.test";
const PASSWORD = "gate-walk-pass-1";
const result = { steps: [], errors: [] };
const check = (cond, msg) => {
  result.steps.push({ ok: !!cond, msg });
  if (!cond) result.errors.push(msg);
};
const procs = [];
try {
  const dataDir = mkdtempSync(join(tmpdir(), "kumi-ctxinv-e2e-"));
  const baseEnv = walkthroughEnv({ DATA_DIR: dataDir, ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "127.0.0.1", COOKIE_SECURE: "false" });
  const prep = lastJson(await runChild(["--import", "tsx", "scripts/gate-walk-setup.ts"], { ...baseEnv, GATE_WALK_MODE: "main", WALK_EMAIL: EMAIL, WALK_PASSWORD: PASSWORD, WALK_MODEL_BASE: model.base }), "准备（gate-walk-setup）");
  lastJson(await runChild(["--import", "tsx", "scripts/gate/seed.ts"], { ...baseEnv, GATE_WORKSPACE: prep.workspaceId, GATE_OWNER: prep.userId, GATE_FAKE_URL: fake.url }), "种门槛数据（gate/seed）");
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  // 实时取数缓存关掉：第 6 步要在改了假店铺的库存之后马上检查（生产默认缓存 2 分钟，真实店铺最多晚 2 分钟看到）
  const proc = spawn(process.execPath, [SERVER_JS, "--production"], {
    env: walkthroughEnv({ HOST: "127.0.0.1", PORT: String(port), DATA_DIR: dataDir, COOKIE_SECURE: "false", KUMI_PUBLIC_TUNNEL: "0", KUMI_PUBLIC_URL: base, ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "127.0.0.1", ONTOLOGY_LIVE_CACHE_TTL_MS: "0" }),
    stdio: ["ignore", "pipe", "pipe"],
  });
  procs.push(proc);
  let logs = "";
  proc.stdout.on("data", (d) => (logs = (logs + d).slice(-60000)));
  proc.stderr.on("data", (d) => (logs = (logs + d).slice(-60000)));
  for (let i = 0; i < 300 && !logs.includes(base); i++) await sleep(100);
  if (!logs.includes(base)) throw new Error("服务没起来：" + logs.slice(-2000));
  const login = await fetch(base + "/api/auth/login", { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ email: EMAIL, password: PASSWORD }) });
  if (login.status >= 400) throw new Error("登录失败：" + (await login.text()));
  const cookie = login.headers.get("set-cookie").split(";")[0];
  const ws = prep.workspaceId;
  const api = async (method, path, body) => {
    const r = await fetch(base + "/api" + path, { method, headers: { "content-type": "application/json", origin: base, cookie, "x-workspace-id": ws }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    const text = await r.text();
    if (r.status >= 400) throw new Error(`${method} ${path} ${r.status} ${text}`);
    return text ? JSON.parse(text) : null;
  };
  /** 发一条消息：确认卡逐张允许（或拒绝），跑完返回预览、工具结果与最后的回答 */
  const ask = async (sessionId, input, o = {}) => {
    const r = await api("POST", `/sessions/${sessionId}/runs`, { input });
    const previews = [];
    const seen = new Set();
    for (let n = 0; n < 1200; n++) {
      const run = await api("GET", `/runs/${r.runId}`);
      if (run.status === "awaiting_approval") {
        for (const a of run.actions ?? []) {
          if (seen.has(a.id) || (a.status && a.status !== "awaiting_approval")) continue;
          seen.add(a.id);
          previews.push(a);
          await api("POST", `/actions/${a.id}/decision`, { approved: o.approve !== false });
        }
      } else if (run.status !== "running") {
        if (run.status !== "completed") throw new Error(`「${input}」没跑完：${run.status} ${run.error ?? ""}`);
        break;
      }
      await sleep(100);
    }
    const msgs = (await api("GET", `/sessions/${sessionId}`)).messages;
    const tool = (id) => {
      const m = msgs.find((x) => x.role === "toolResult" && x.data.toolCallId === id);
      return jsonOf((m?.data?.content ?? []).filter((b) => b.type === "text").map((b) => b.text).join("\n"));
    };
    const answer = msgs.filter((x) => x.role === "assistant").at(-1);
    const text = (answer?.data?.content ?? []).filter((b) => b.type === "text").map((b) => b.text).join("");
    return { previews, tool, text };
  };
  const session = async () => (await api("POST", "/sessions", {})).id;

  // 1. 新加三类、录入
  const s1 = await session();
  const a1 = await ask(s1, "以后把代言人、策略和目标也记进来");
  check(a1.previews.length === 3 && a1.previews.every((p) => p.preview?.component === "ontology_changes"), "新加三类：每类一张本体变更清单确认卡");
  check(["d1", "d2", "d3"].every((id) => a1.tool(id)?.published === true), "三类确认即生效");
  const a2 = await ask(s1, "代言人林夏代言亚麻衬衫，档期到上周三结束；策略是 Meta 花费占比不超过 60%、拉新优先；本月 Meta 花费目标不超过 60 万");
  check(a2.previews.length === 3 && a2.previews.every((p) => p.preview?.component === "diff" && p.preview.data.ontologyAction?.name === "record_context"), "对话录入：每次一张确认卡，列出每个字段");
  check(a2.tool("r1")?.recorded === 1 && a2.tool("r2")?.recorded === 2 && a2.tool("r3")?.recorded === 1, "录进 1 条代言、2 条策略、1 条目标");

  // 2. ROAS 为什么掉了
  const s2 = await session();
  const a3 = await ask(s2, ROAS_Q);
  const m1 = a3.tool("m1");
  check(Array.isArray(m1?.stock) && /亚麻衬衫.*缺货/.test(m1.stock.join("")), "compute_metric 结果附带「主推商品亚麻衬衫缺货」");
  check(m1?.answerNotes?.some((n) => /find_context/.test(n)), "问原因时提示查背景信息");
  const f1 = a3.tool("f1");
  check(f1?.entries?.some((e) => e.title === "林夏" && /来源：对话录入/.test(e.cite)), "find_context 引用代言档期结束（带来源）");
  check(/亚麻衬衫」现在缺货/.test(a3.text) && /「林夏」（代言人，/.test(a3.text) && /来源：对话录入/.test(a3.text), "回答指出主推款缺货与代言档期结束，并标来源");

  // 3. 竞品价格（通用机制）
  const a4 = await ask(s1, "以后把竞品价格也记进来，C 品牌亚麻衬衫降到 199，B 品牌风衣 599");
  check(a4.tool("d4")?.published === true && a4.tool("r4")?.recorded === 2, "对话里新加「竞品价格」并录两条");
  const a5 = await ask(await session(), CVR_Q);
  check(/「C 品牌」（竞品价格，/.test(a5.text), "问转化下降时引用竞品价格条目（关联到主推商品亚麻衬衫）");
  check(!/「B 品牌」/.test(a5.text), "和这个活动无关的竞品条目（风衣）不引用");

  // 4. 目标与策略
  const a6 = await ask(await session(), GOAL_Q);
  const f3 = a6.tool("f3");
  check(f3?.goals?.some((g) => /本月 Meta 花费.*实际 .*还剩|本月 Meta 花费.*实际 .*已超出/.test(g)), "目标给出实际值与差距");
  check(/Meta 花费占比不超过 60%/.test(a6.text) && /拉新优先/.test(a6.text), "回答引用策略，建议不违反策略");

  // 5. 暂停确认卡
  const writesBefore = fake.writes("meta");
  const a7 = await ask(await session(), "把新品种草 D 暂停", { approve: false });
  const warns = a7.previews[0]?.preview?.data?.ontologyAction?.warnings ?? [];
  check(warns.some((w) => /暂停能避免没货还在花钱/.test(w.message) && w.params?.product === "亚麻衬衫"), "暂停确认卡提醒对应商品亚麻衬衫缺货");
  check(fake.writes("meta") === writesBefore, "拒绝后没有写平台");

  // 6. 条件自动化
  const a8 = await ask(await session(), "主推款缺货就提醒我，并建议暂停对应活动");
  const card = a8.previews[0]?.preview;
  check(card?.component === "ontology_rule" && (card.data.current?.titles ?? []).includes("新品种草 D"), "规则确认卡：现在已经缺货的「新品种草 D」");
  const ruleId = a8.tool("c1")?.id;
  check(!!ruleId, "规则建好");
  const scarf = fake.shopify.variants.find((v) => v.product.handle === "wool-scarf");
  scarf.inventoryQuantity = 0;
  await api("POST", `/automations/${ruleId}/run`);
  let fired = [];
  for (let n = 0; n < 150 && !fired.length; n++) {
    await sleep(200);
    const runs = await api("GET", `/ontology/rules/${ruleId}/runs`);
    const list = runs.runs ?? runs;
    fired = (Array.isArray(list) ? list : []).flatMap((r) => (r.objects ?? []).map((o) => o.title));
  }
  check(fired.includes("直播引流 E"), `立刻检查命中：羊毛围巾卖空后提醒「直播引流 E」（${fired.join("、") || "没有命中"}）`);
  scarf.inventoryQuantity = 42;
  result.samples = { roasAnswer: a3.text, cvrAnswer: a5.text, goalAnswer: a6.text, pauseWarnings: warns, ruleCurrent: card?.data?.current };
} catch (e) {
  result.errors.push(String(e?.stack ?? e));
} finally {
  for (const p of procs) p.kill("SIGTERM");
  await fake.close();
  await model.close();
  result.unmatched = unmatched;
  writeFileSync(join(out, "result.json"), JSON.stringify(result, null, 2));
  console.log(JSON.stringify({ ok: !result.errors.length, passed: result.steps.filter((s) => s.ok).length, total: result.steps.length, errors: result.errors }, null, 2));
  process.exit(result.errors.length ? 1 : 0);
}
