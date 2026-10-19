/**
 * WP1 决策服务（server/engine/decide/；设计 §3.4）。不调真实模型：分类器换成假的（_setIntentClassifierForTests）。三库都跑。
 *   - 注册表：六道题、预算、阈值、评估集、默认模式（ontology_pick、route on，其余 shadow）、开关；
 *   - 读答案：intent 每类阈值（connect_platform 0.85）、route deep ≥ 0.6、leak ≥ 0.6、copy 0.7 / 0.5、pii 每列 ≥ 0.5（没答的列 = 未判定）；
 *   - 合问：同一份 state 的题合成一次请求、按题拆回；state 不同 / 键重名 → 各自请求；提交时按评估结论 ontology_pick + intent 合问、route 单独一个请求同时发；
 *   - 失败交给主模型：超时（每道题按自己的预算）、出错、拿不准、没有分类器、off、skipped；shadow 照常问、actionable 为假；
 *   - 端到端：Kumi 的一条新消息 → 两个请求（ontology_pick+intent、route）；每个请求一行计量（sourceRef = 合问的题）；三个 span（mode、request、材料长度与哈希，不含用户原文）；
 *     同一运行里单独问两次 leak → 两行计量（不被 meterKey 去重吞掉）；平台托管时两个请求都带平台 Key，上游回显 Key 时 Key 不进 span / 计量 / 日志。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
for (const k of Object.keys(process.env)) if (k.startsWith("KUMI_MODEL_KEY_") || k.startsWith("KUMI_DECIDE")) delete process.env[k];
delete process.env.KUMI_REGION;
delete process.env.KUMI_JEV_PICK;
delete process.env.KUMI_JEV_MODEL;
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";
import { startFakePlatforms } from "./helpers/fake-ad-platforms.ts";
import { addFakeIntegrations, publishDtcCore, publishPromo, promoScenario } from "./helpers/ontology-live.ts";
import type { ClassifierContext, ClassifierResult } from "@earendil-works/pi-ai";

const PLATFORM_KEY = "sk-or-platform-wp1-8d2e4f6a1c3b";
// 控制台与 log.* 全程截下来：都不能出现 Key
const printed: string[] = [];
for (const level of ["log", "info", "warn", "error"] as const) {
  const orig = console[level].bind(console);
  console[level] = (...a: unknown[]) => {
    printed.push(a.map((x) => (x instanceof Error ? x.stack : typeof x === "string" ? x : JSON.stringify(x))).join(" "));
    orig(...a);
  };
}

await setupTestDb("lang-wp1-decide");
await import("../server/assets/hooks");
const { log } = await import("../server/log.ts");
for (const level of ["debug", "info", "warn", "error"] as const) {
  const orig = log[level];
  (log as Record<string, unknown>)[level] = (m: string, f?: Record<string, unknown>) => {
    printed.push(m + " " + JSON.stringify(f ?? {}, (_k, v) => (v instanceof Error ? { message: v.message, stack: v.stack } : v)));
    return orig(m, f);
  };
}
const model = await startScriptedModel();
const app = await startApp();
const fake = await startFakePlatforms();

// 假 OpenRouter /systemone：每道题都答（ontology 选 d11、intent ask_data、route deep），或回显 Key 的 401
const seenUpstream: { url: string; authorization: string; body: any }[] = [];
let upstreamMode: "ok" | "echo401" = "ok";
const upstream = createServer(async (req, res) => {
  if (req.method === "HEAD") return void (res.writeHead(404), res.end());
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const body = JSON.parse(Buffer.concat(chunks).toString() || "{}");
  seenUpstream.push({ url: req.url ?? "", authorization: String(req.headers.authorization ?? ""), body });
  if (upstreamMode === "echo401") {
    res.writeHead(401, { "content-type": "application/json" });
    return void res.end(JSON.stringify({ error: { message: `invalid key: ${req.headers.authorization}` } }));
  }
  const pick: Record<string, string> = { ontology: "d11", intent: "ask_data", route: "deep" };
  const answers: Record<string, unknown> = {};
  for (const [k, q] of Object.entries(body.questions ?? {}) as [string, { criteria: Record<string, string> }][]) {
    const crit = Object.keys(q.criteria);
    const probabilities = Object.fromEntries(crit.map((c) => [c, c === pick[k] ? 0.93 : 0.07 / (crit.length - 1)]));
    answers[k] = { type: "choice", choice: pick[k], probabilities, confidence: 0.9 };
  }
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ model: body.model, answers, usage: { input_tokens: 1500, output_tokens: 0 } }));
});
await new Promise<void>((r) => upstream.listen(0, "127.0.0.1", r));
const upstreamBase = `http://127.0.0.1:${(upstream.address() as { port: number }).port}/api/v1`;

after(async () => {
  await stopInflightRuns();
  await app.close();
  await model.close();
  await fake.close();
  await new Promise<void>((r) => {
    upstream.closeAllConnections();
    upstream.close(() => r());
  });
  await teardownTestDb();
  for (const l of printed) assert.ok(!l.includes(PLATFORM_KEY), "日志 / 控制台里不能有 Key：" + l.slice(0, 300));
});

const decide = await import("../server/engine/decide/index.ts");
const request = await import("../server/engine/decide/request.ts");
const ic = await import("../server/engine/intent-classifier.ts");
const { intentKind, readIntent } = await import("../server/engine/decide/kinds/intent.ts");
const { routeKind, readRoute } = await import("../server/engine/decide/kinds/route.ts");
const { leakKind, readLeak } = await import("../server/engine/decide/kinds/leak.ts");
const { copyAbsoluteKind, readCopy } = await import("../server/engine/decide/kinds/copy-absolute.ts");
const { piiColumnsPrompt, readPiiColumns } = await import("../server/engine/decide/kinds/pii-columns.ts");
const { ontologyPickKind } = await import("../server/engine/decide/kinds/ontology-pick.ts");
const { NO_ONTOLOGY } = await import("../server/engine/durable/classifier.ts");
const { repo } = await import("../server/db/data-source.ts");
const { Memberships, Runs, Spans, UsageEvents } = await import("../server/db/entities.ts");
type Ctx = import("../server/store.ts").Context;

const ws = app.workspace;
const ownerRow = await repo(Memberships).findOneByOrFail({ workspaceId: ws, role: "owner" });
const owner: Ctx = { workspaceId: ws, userId: ownerRow.userId, role: "owner" };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- 假分类器：按请求里的每道题作答

/** 每道题（questions 的键）怎么答：choice 给概率，bool 给 probability；没写的题不答 */
type Fake = { choice?: Record<string, Record<string, number>>; bool?: Record<string, number>; delayMs?: number; /** 请求里有这道题（questions 的键）时按它的延迟 */ delayFor?: Record<string, number>; stop?: "stop" | "error"; tokens?: number; throws?: boolean };
let fakeAnswer: Fake = {};
let calls: ClassifierContext[] = [];
function result(model: string, answers: ClassifierResult["answers"], f: Fake): ClassifierResult {
  return {
    api: "typesafe-system-one",
    provider: "openrouter",
    model,
    answers,
    stopReason: f.stop ?? "stop",
    ...(f.stop === "error" ? { errorMessage: "upstream 500" } : {}),
    usage: { input: f.tokens ?? 2000, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: f.tokens ?? 2000, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    timestamp: Date.now(),
  } as ClassifierResult;
}
function fakeClassify(m: unknown, context: ClassifierContext, options?: { signal?: AbortSignal }): Promise<ClassifierResult> {
  calls.push(context);
  const f = fakeAnswer;
  if (f.throws) return Promise.reject(new Error("boom"));
  return new Promise((resolve) => {
    const done = () => {
      const answers: ClassifierResult["answers"] = {};
      if (f.stop !== "error")
        for (const [k, q] of Object.entries(context.questions)) {
          if (q.type === "choice" && f.choice?.[k]) {
            const crit = Object.keys((q as { criteria: Record<string, string> }).criteria);
            const probabilities = Object.fromEntries(crit.map((c) => [c, f.choice![k][c] ?? 0]));
            const top = Object.entries(probabilities).sort((a, b) => b[1] - a[1])[0][0];
            answers[k] = { type: "choice", choice: top, probabilities, confidence: probabilities[top] };
          } else if (q.type === "bool" && f.bool?.[k] !== undefined) answers[k] = { type: "bool", value: f.bool[k] >= 0.5, probability: f.bool[k], confidence: 0.9 } as never;
        }
      resolve(result((m as { id: string }).id, answers, f));
    };
    const keyed = Object.keys(context.questions).find((k) => f.delayFor?.[k] !== undefined);
    const t = setTimeout(done, keyed ? f.delayFor![keyed] : (f.delayMs ?? 0));
    options?.signal?.addEventListener("abort", () => clearTimeout(t), { once: true });
  });
}
const useFake = () => ic._setIntentClassifierForTests(() => ({ classify: fakeClassify as never, model: ic.intentModel(), via: "test", managed: true, providerId: null }));
useFake();

const scope = (): import("../server/engine/decide/index.ts").DecideScope => ({ ctx: owner });
const CANDS = [
  { slug: "d11", title: "双 11 投放", description: "双 11 复盘。", terms: [["双11", 2]] as [string, number][] },
  { slug: "p618", title: "618 投放", description: "618 复盘。", terms: [["618", 2]] as [string, number][] },
];
const submitInput = (message: string) => ({ ontology_pick: { input: { message, candidates: CANDS } }, intent: { input: { message } }, route: { input: { message } } });
const ALL_GOOD: Fake = { choice: { ontology: { d11: 0.93, p618: 0.04, [NO_ONTOLOGY]: 0.03 }, intent: { ask_data: 0.9 }, route: { deep: 0.7, normal: 0.3 } } };

// ---------------------------------------------------------------- 注册表与开关

test("注册表：六道题齐全、预算与阈值按设计 §3.4、每道题写明评估集", () => {
  assert.deepEqual([...decide.DECISION_KINDS], ["ontology_pick", "intent", "route", "leak", "pii_columns", "copy_absolute"]);
  const budget = { ontology_pick: 900, intent: 600, route: 500, leak: 600, pii_columns: 1500, copy_absolute: 600 };
  for (const k of decide.DECISION_KINDS) {
    const spec = decide.KINDS[k];
    assert.equal(spec.id, k);
    assert.equal(spec.budgetMs, budget[k], k);
    assert.match(spec.evalSet, /^server\/evals\/multilingual\//, k);
    assert.ok(Object.keys(spec.thresholds).length > 0, k);
  }
  // margin 0.8：WP16 按 E-decide-pick 调（领先不到 0.8 时按「几个都可能」）
  assert.deepEqual(decide.KINDS.ontology_pick.thresholds, { pick: 0.8, margin: 0.8, ask: 0.1 });
  assert.equal(decide.KINDS.route.thresholds.deep, 0.6);
  assert.equal(decide.KINDS.leak.thresholds.leak, 0.6);
  assert.equal(decide.KINDS.intent.thresholds.connect_platform, 0.85);
  assert.deepEqual(decide.KINDS.copy_absolute.thresholds, { rewrite: 0.7, log: 0.5 });
});

test("开关：默认 ontology_pick、pii_columns（WP3）、route（WP21）、intent（WP13）on，其余 shadow；KUMI_DECIDE_<KIND>=on|shadow|off；KUMI_DECIDE=off 全关", () => {
  for (const k of decide.DECISION_KINDS) assert.equal(decide.decideMode(k), ["ontology_pick", "pii_columns", "route", "intent"].includes(k) ? "on" : "shadow", k);
  process.env.KUMI_DECIDE_INTENT = "on";
  process.env.KUMI_DECIDE_PII_COLUMNS = "off";
  process.env.KUMI_DECIDE_ONTOLOGY_PICK = "shadow";
  try {
    assert.equal(decide.decideMode("intent"), "on");
    assert.equal(decide.decideMode("pii_columns"), "off");
    assert.equal(decide.decideMode("ontology_pick"), "shadow");
    process.env.KUMI_DECIDE = "off";
    for (const k of decide.DECISION_KINDS) assert.equal(decide.decideMode(k), "off", k);
  } finally {
    for (const k of ["KUMI_DECIDE", "KUMI_DECIDE_INTENT", "KUMI_DECIDE_PII_COLUMNS", "KUMI_DECIDE_ONTOLOGY_PICK"]) delete process.env[k];
    // 下面的用例验的是 WP1 的影子模式语义（shadow 照常问、只记录、不改行为）：intent 自 WP13 起默认 on，这里显式开 shadow
    process.env.KUMI_DECIDE_INTENT = "shadow";
  }
});

// ---------------------------------------------------------------- 读答案

const ok = (answers: ClassifierResult["answers"]) => result("m", answers, {});
const choice = (probabilities: Record<string, number>) => ({ type: "choice" as const, choice: Object.entries(probabilities).sort((a, b) => b[1] - a[1])[0][0], probabilities, confidence: 0.9 });

test("读答案：intent 每类阈值（connect_platform 要 0.85，默认 0.6，WP13 按评估集逐类调过）；不认识的类别不算", () => {
  assert.deepEqual(readIntent(ok({ intent: choice({ copywriting: 0.62 }) })), { value: "copywriting", p: 0.62 });
  assert.equal(readIntent(ok({ intent: choice({ copywriting: 0.55 }) })), null, "不到 0.6 拿不准");
  assert.equal(readIntent(ok({ intent: choice({ "connect_platform:meta": 0.8 }) })), null, "代答类要 0.85");
  assert.deepEqual(readIntent(ok({ intent: choice({ "connect_platform:meta": 0.9 }) })), { value: "connect_platform:meta", p: 0.9 });
  assert.equal(readIntent(ok({ intent: choice({ nonsense: 0.99 }) })), null);
});

test("读答案：route deep ≥ 0.6 才是 deep，fast ≥ 0.6 才是 fast，其余 normal（只会慢、不会错）", () => {
  assert.equal(readRoute(ok({ route: choice({ deep: 0.61, normal: 0.39 }) }))?.value, "deep");
  assert.equal(readRoute(ok({ route: choice({ deep: 0.55, normal: 0.45 }) }))?.value, "normal", "deep 领先但不到 0.6");
  assert.equal(readRoute(ok({ route: choice({ fast: 0.7, normal: 0.3 }) }))?.value, "fast");
  assert.equal(readRoute(ok({ route: choice({ fast: 0.5, normal: 0.5 }) }))?.value, "normal");
});

test("读答案：leak ≥ 0.6 外露；copy ≥ 0.7 重写、0.5–0.7 只记录；pii 每列「不是个人信息」< 0.5 时取最高档，没答的列是 null（未判定）", () => {
  const bool = (probability: number) => ({ type: "bool" as const, value: probability >= 0.5, probability, confidence: 0.9 }) as never;
  assert.deepEqual(readLeak(ok({ problem: bool(0.65) })), { value: true, p: 0.65 });
  assert.deepEqual(readLeak(ok({ problem: bool(0.55) })), { value: false, p: 0.55 });
  assert.equal(readCopy(ok({ absolute: bool(0.75) }))?.value, "rewrite");
  assert.equal(readCopy(ok({ absolute: bool(0.6) }))?.value, "log");
  assert.equal(readCopy(ok({ absolute: bool(0.2) }))?.value, "ok");
  const input = { columns: [{ header: "전화번호", shapes: ["###-####-####"] }, { header: "주문금액", shapes: ["#,###"] }, { header: "Nome", shapes: ["Aaaa Aaaa"] }, { header: "x", shapes: [] }] };
  const ctx = piiColumnsPrompt(input.columns);
  assert.deepEqual(Object.keys(ctx.questions), ["c0", "c1", "c2", "c3"], "一张表一次请求、每列一道题");
  assert.match(String(ctx.state.columns), /c0: 전화번호 \| ###-####-####/);
  const r = readPiiColumns(ok({ c0: choice({ none: 0.1, contact: 0.8, identity: 0.1 }), c1: choice({ none: 0.9, identity: 0.1 }), c2: choice({ none: 0.45, contact: 0.2, identity: 0.35 }) }), input);
  assert.deepEqual(r?.value, { 전화번호: "contact", 주문금액: "none", Nome: "identity", x: null });
  assert.equal(decide.KINDS.pii_columns.show(r!.value), "contact,none,identity,?", "span 里只写档位，不写表头");
});

// ---------------------------------------------------------------- 请求编排

test("合问：同一份 state、键不重名的题合成一个请求；state 不同或键重名时各自一个；merge = false 时一题一个", () => {
  const p = ontologyPickKind.prompt({ message: "光棍节", candidates: CANDS });
  const i = intentKind.prompt({ message: "光棍节" });
  const r = routeKind.prompt({ message: "光棍节" });
  const l = leakKind.prompt({ question: "光棍节", answer: "x" });
  const g = request.groupRequests(
    [
      { kind: "ontology_pick", ctx: p },
      { kind: "intent", ctx: i },
      { kind: "route", ctx: r },
      { kind: "leak", ctx: l },
    ],
    { merge: true },
  );
  assert.equal(g.length, 2);
  assert.deepEqual(g[0].kinds, ["ontology_pick", "intent", "route"]);
  assert.deepEqual(Object.keys(g[0].ctx.questions), ["ontology", "intent", "route"]);
  assert.deepEqual(g[0].ctx.state, { message: "光棍节" });
  assert.deepEqual(g[1].kinds, ["leak"]);
  assert.equal(request.groupRequests([{ kind: "intent", ctx: i }, { kind: "route", ctx: intentKind.prompt({ message: "光棍节" }) as never }], { merge: true }).length, 2, "键重名不合");
  assert.equal(request.groupRequests([{ kind: "intent", ctx: i }, { kind: "route", ctx: r }], { merge: false }).length, 2);
  // 只合集合里的题：提交时 ontology_pick + intent 合问，route 单独
  assert.deepEqual(request.groupRequests([{ kind: "ontology_pick", ctx: p }, { kind: "intent", ctx: i }, { kind: "route", ctx: r }], { merge: decide.MERGE_AT_SUBMIT }).map((x) => x.kinds), [["ontology_pick", "intent"], ["route"]]);
  const split = request.answersFor(ok({ ontology: choice({ d11: 1 }), intent: choice({ chat: 1 }) }), ["intent"]);
  assert.deepEqual(Object.keys(split.answers), ["intent"]);
  assert.equal(copyAbsoluteKind.prompt({ copy: "全网最低价" }).questions.absolute.type, "bool");
});

test("提交时：ontology_pick + intent 一次请求、按题拆回，route 另一个请求同时发；ontology_pick / route on 可以用（route 自 WP21 起），intent shadow 只记录（actionable 为假）", async () => {
  calls = [];
  fakeAnswer = ALL_GOOD;
  const d = decide.decideAtSubmit(scope(), submitInput("去年光棍节那波，深入分析一下"));
  assert.deepEqual(d.kinds, ["ontology_pick", "intent", "route"]);
  const [p, i, r] = await Promise.all([d.get("ontology_pick"), d.get("intent"), d.get("route")]);
  assert.equal(calls.length, 2, "两个请求");
  assert.deepEqual(Object.keys(calls[0].questions), ["ontology", "intent"]);
  assert.deepEqual(Object.keys(calls[1].questions), ["route"]);
  assert.deepEqual(p.value, { kind: "one", slug: "d11" });
  assert.equal(p.mode, "on");
  assert.equal(i.value, "ask_data");
  assert.equal(i.mode, "shadow");
  assert.equal(r.value, "deep");
  for (const x of [p, i, r]) {
    assert.equal(x.status, "decided");
    assert.equal(x.inputTokens, 2000);
  }
  assert.equal(p.request, "ontology_pick+intent");
  assert.equal(i.request, "ontology_pick+intent");
  assert.equal(r.request, "route");
  assert.deepEqual([...decide.MERGE_AT_SUBMIT], ["ontology_pick", "intent"]);
  assert.ok(decide.actionable(p) && decide.actionable(r));
  assert.equal(r.mode, "on");
  assert.ok(!decide.actionable(i), "shadow 不能用来改行为");
  assert.equal(i.probs?.ask_data, 0.9, "各选项的概率照给");
});

test("提交时：每道题按自己的预算——route 的请求 900ms 才回时它在 500ms 超时，合问的另两道（300ms 回）照常用上", async () => {
  calls = [];
  fakeAnswer = { ...ALL_GOOD, delayFor: { route: 900, ontology: 300 } };
  const t0 = performance.now();
  const d = decide.decideAtSubmit(scope(), submitInput("光棍节"));
  const r = await d.get("route");
  const tr = performance.now() - t0;
  assert.equal(r.status, "timeout");
  // 下限按预算；上限只防「等到了请求回来」（负载高时事件循环会晚几十到几百毫秒）
  assert.ok(tr >= 480 && tr < 880, `route 等了 ${Math.round(tr)}ms`);
  assert.equal((await d.get("ontology_pick")).status, "decided");
  assert.equal((await d.get("intent")).status, "decided");
  assert.equal(calls.length, 2);
});

test("合问时预算更短的题到点先返回 timeout，结果晚到也不再改；同组的其余题照常用上", async () => {
  calls = [];
  fakeAnswer = { ...ALL_GOOD, delayMs: 700 };
  const shortRoute = { ...decide.KINDS.route, budgetMs: 200 };
  const longPick = { ...decide.KINDS.ontology_pick, budgetMs: 1500 };
  const h = decide.startDecisions(
    [
      { spec: longPick, input: { message: "光棍节", candidates: CANDS } },
      { spec: shortRoute, input: { message: "光棍节" } },
    ],
    scope(),
    { merge: true },
  );
  assert.equal(calls.length, 0, "找分类器是异步的");
  const r = await h.get("route")!.done;
  assert.equal(r.status, "timeout");
  assert.equal(r.request, "ontology_pick+route");
  assert.ok(r.ms < 650, `route 在 ${Math.round(r.ms)}ms 返回`);
  const p = await h.get("ontology_pick")!.done;
  assert.equal(p.status, "decided");
  assert.equal(calls.length, 1, "一个请求");
  assert.equal(h.get("route")!.result?.status, "timeout", "结果晚到也不改");
});

test("提交时：都超过预算 → timeout（各按各的预算：选本体 900ms、意图 600ms、route 500ms）；出错、抛错 → error；拿不准 → unsure（带概率）", async () => {
  fakeAnswer = { ...ALL_GOOD, delayMs: 3000 };
  const t0 = performance.now();
  const d = decide.decideAtSubmit(scope(), submitInput("光棍节"));
  const all = await Promise.all([d.get("ontology_pick"), d.get("intent"), d.get("route")]);
  const ms = performance.now() - t0;
  assert.deepEqual(all.map((x) => x.status), ["timeout", "timeout", "timeout"]);
  assert.ok(ms >= 850 && ms < 1050, `等了 ${Math.round(ms)}ms`);

  fakeAnswer = { ...ALL_GOOD, stop: "error" };
  const e = decide.decideAtSubmit(scope(), submitInput("光棍节"));
  assert.deepEqual((await Promise.all([e.get("ontology_pick"), e.get("intent")])).map((x) => x.status), ["error", "error"]);
  fakeAnswer = { throws: true };
  assert.equal((await decide.decideAtSubmit(scope(), submitInput("光棍节")).get("route")).status, "error");

  fakeAnswer = { choice: { ontology: { d11: 0.5, p618: 0.45 }, intent: { ask_data: 0.4, chat: 0.35 }, route: { normal: 0.5, deep: 0.5 } } };
  const u = decide.decideAtSubmit(scope(), submitInput("光棍节"));
  const ui = await u.get("intent");
  assert.equal(ui.status, "unsure");
  assert.equal(ui.probs?.ask_data, 0.4);
  assert.equal((await u.get("ontology_pick")).status, "decided", "两个都可能 = ask，按评估阈值仍算结论");
});

test("提交时：off 的题不进请求；KUMI_DECIDE=off 不发请求；skip 的题 skipped；没给的题 get 返回 skipped；没有分类器 → unavailable", async () => {
  calls = [];
  fakeAnswer = ALL_GOOD;
  process.env.KUMI_DECIDE_INTENT = "off";
  try {
    const d = decide.decideAtSubmit(scope(), submitInput("光棍节"));
    assert.equal((await d.get("intent")).status, "off");
    assert.equal((await d.get("route")).status, "decided");
    assert.deepEqual(calls.map((c) => Object.keys(c.questions)), [["ontology"], ["route"]]);
  } finally {
    process.env.KUMI_DECIDE_INTENT = "shadow";
  }
  calls = [];
  process.env.KUMI_DECIDE = "off";
  try {
    const d = decide.decideAtSubmit(scope(), submitInput("光棍节"));
    assert.deepEqual((await Promise.all([d.get("ontology_pick"), d.get("intent"), d.get("route")])).map((x) => x.status), ["off", "off", "off"]);
    assert.equal(calls.length, 0);
  } finally {
    delete process.env.KUMI_DECIDE;
  }
  calls = [];
  const s = decide.decideAtSubmit(scope(), { ...submitInput("帮我搭一个场景"), ontology_pick: { input: { message: "x", candidates: CANDS }, skip: async () => true } });
  assert.equal((await s.get("ontology_pick")).status, "skipped");
  assert.equal((await s.get("intent")).status, "decided");
  assert.deepEqual(calls.map((c) => Object.keys(c.questions)), [["intent"], ["route"]], "跳过的题不进请求");
  const only = decide.decideAtSubmit(scope(), { route: { input: { message: "x" } } });
  assert.equal((await only.get("intent")).status, "skipped");
  assert.equal((await only.get("intent")).mode, "shadow");

  calls = [];
  ic._setIntentClassifierForTests(() => null);
  try {
    const n = decide.decideAtSubmit(scope(), submitInput("光棍节"));
    assert.deepEqual((await Promise.all([n.get("ontology_pick"), n.get("intent"), n.get("route")])).map((x) => x.status), ["unavailable", "unavailable", "unavailable"]);
    assert.equal(calls.length, 0);
  } finally {
    useFake();
  }
});

test("单独问一道（decideOnce）：leak 用回答做材料、单独一个请求；可以改预算；超时当作交给调用方", async () => {
  calls = [];
  fakeAnswer = { bool: { problem: 0.72 } };
  const d = await decide.decideOnce(scope(), "leak", { question: "¿Vamos bien con la meta de ROAS?", answer: "El usuario pidió ... vuelve a llamar con scope=all" });
  assert.equal(d.status, "decided");
  assert.equal(d.value, true);
  assert.equal(d.mode, "shadow");
  assert.equal(d.request, "leak");
  assert.deepEqual(Object.keys(calls[0].state), ["question", "answer"]);
  fakeAnswer = { bool: { problem: 0.72 }, delayMs: 400 };
  const t0 = performance.now();
  const late = await decide.decideOnce(scope(), "leak", { question: "q", answer: "a" }, { budgetMs: 200 });
  assert.equal(late.status, "timeout");
  assert.ok(performance.now() - t0 < 320);
  fakeAnswer = { choice: { c0: { none: 0.1, contact: 0.9 } }, delayMs: 900 };
  const pii = await decide.decideOnce(scope(), "pii_columns", { columns: [{ header: "Telefone", shapes: ["(##) #####-####"] }] });
  assert.equal(pii.status, "decided", "pii 的预算 1500ms，不在首字路径上");
  assert.deepEqual(pii.value, { Telefone: "contact" });
  const ctrl = new AbortController();
  fakeAnswer = { bool: { absolute: 0.9 }, delayMs: 300 };
  const p = decide.decideOnce(scope(), "copy_absolute", { copy: "史上最低价" }, { signal: ctrl.signal });
  ctrl.abort();
  assert.equal((await p).status, "aborted", "运行取消时不再等");
});

// ---------------------------------------------------------------- 端到端

await addFakeIntegrations(owner, fake);
await publishDtcCore(owner);
await publishPromo(owner);
{
  const { saveDraft, createScenario, getOntology } = await import("../server/ontology/defs.ts");
  const { publish } = await import("../server/ontology/publish.ts");
  const base = promoScenario();
  const def = { ...base, description: "双 11 期间各渠道投放的复盘口径。", extends: {}, guidance: [{ name: "scope", text: "双 11 只看相关的广告活动。", triggers: ["双11", "双十一"] }], metrics: [{ reuse: "spend" }] };
  const a = await createScenario(owner, { name: "双 11 投放", slug: "d11", uses: def.uses });
  const cur = await getOntology(owner, a.id);
  await saveDraft(owner, a.id, { definition: def as never, expectedDraftHash: cur.data.draftHash });
  await publish(owner, a.id);
}
const prov = await app.request("/resources", "POST", { kind: "provider", name: "测试模型", data: { protocol: "openai", baseUrl: model.base, model: "wp1-decide", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
assert.equal(prov.status, 201, prov.text);
const kumiTurn = (i: ScriptInput) => /你是 Kumi/.test(i.system);
model.setScript("wp1-decide", (i) => (kumiTurn(i) ? { text: "好的" } : { text: "标题" }));
const waitRunRow = async (runId: string) => {
  for (let n = 0; n < 1500; n++) {
    const row = await repo(Runs).findOneBy({ id: runId });
    if (row && !["running", "awaiting_approval"].includes(row.status)) return row;
    await sleep(20);
  }
  throw new Error("运行没有结束");
};
// 回答写完后质量把关的 d2（WP15，tests/lang-wp15-d2.test.ts）每条回答都会再问一次 leak；端到端用例只数提交时的请求，跑的时候关掉它
const ask = async (input: string) => {
  const prev = process.env.KUMI_DECIDE_LEAK;
  process.env.KUMI_DECIDE_LEAK = "off";
  try {
    const sid = (await app.request("/sessions", "POST", {})).body.id;
    const r = await app.request(`/sessions/${sid}/runs`, "POST", { input });
    assert.equal(r.status, 201, r.text);
    const row = await waitRunRow(r.body.runId);
    assert.equal(row.status, "completed", JSON.stringify(row));
    return r.body.runId as string;
  } finally {
    if (prev === undefined) delete process.env.KUMI_DECIDE_LEAK;
    else process.env.KUMI_DECIDE_LEAK = prev;
  }
};
const spansOf = async (runId: string, prefix: string, n: number) => {
  for (let i = 0; i < 150; i++) {
    const rows = (await repo(Spans).find({ where: { runId } })).filter((s) => s.name.startsWith(prefix));
    if (rows.length >= n) return rows;
    await sleep(20);
  }
  return (await repo(Spans).find({ where: { runId } })).filter((s) => s.name.startsWith(prefix));
};

test("端到端：Kumi 的一条新消息 → 两个请求（ontology_pick+intent、route）；每个请求一行计量（来源 intent）；三个 span，不写用户原文", async () => {
  calls = [];
  fakeAnswer = { ...ALL_GOOD, tokens: 2400 };
  const runId = await ask("去年光棍节那波的情况");
  assert.deepEqual(calls.map((c) => Object.keys(c.questions)), [["ontology", "intent"], ["route"]]);
  let ue: { sourceRef: string | null; inputTokens: unknown }[] = [];
  for (let n = 0; n < 100 && ue.length < 2; n++) {
    ue = await repo(UsageEvents).find({ where: { runId, source: "intent" } });
    if (ue.length < 2) await sleep(20);
  }
  assert.deepEqual(ue.map((u) => u.sourceRef).sort(), ["ontology_pick+intent", "route"]);
  for (const u of ue) assert.equal(Number(u.inputTokens), 2400);
  const spans = await spansOf(runId, "kumi.decide.", 3);
  const by = Object.fromEntries(spans.map((s) => [s.name, JSON.parse(s.attributes)]));
  assert.deepEqual(Object.keys(by).sort(), ["kumi.decide.intent", "kumi.decide.ontology_pick", "kumi.decide.route"]);
  assert.equal(by["kumi.decide.ontology_pick"].mode, "on");
  assert.equal(by["kumi.decide.ontology_pick"].value, "one:d11");
  assert.equal(by["kumi.decide.intent"].mode, "shadow");
  assert.equal(by["kumi.decide.intent"].value, "ask_data");
  assert.equal(by["kumi.decide.route"].value, "deep");
  assert.equal(by["kumi.decide.ontology_pick"].request, "ontology_pick+intent");
  assert.equal(by["kumi.decide.intent"].request, "ontology_pick+intent");
  assert.equal(by["kumi.decide.route"].request, "route");
  for (const a of Object.values(by)) {
    assert.equal(a.inputTokens, 2400);
    assert.ok(a.inputLen > 0);
    assert.match(a.inputHash, /^[0-9a-f]{12}$/);
  }
  assert.ok(by["kumi.decide.ontology_pick"].credits > 0 && by["kumi.decide.intent"].credits === 0, "合问的积分只记在第一道题上（一次请求一行计量）");
  assert.ok(by["kumi.decide.route"].credits > 0);
  assert.ok(!JSON.stringify(spans).includes("光棍节"), "span 里不写用户的话");
});

test("端到端：intent（shadow）与 route 的结论都不改隐藏提示——与 intent / route 关掉时逐字相同（route 只管思考等级，见 lang-wp21-auto-effort）", async () => {
  const hints: string[] = [];
  model.setScript("wp1-decide", (i) => {
    if (kumiTurn(i)) hints.push(JSON.stringify(i.messages).replace(/"id":"[^"]*"|\d{4}-\d{2}-\d{2}T[\d:.]+Z|run_[0-9a-z]+|ses_[0-9a-z]+/g, ""));
    return kumiTurn(i) ? { text: "好的" } : { text: "标题" };
  });
  fakeAnswer = { ...ALL_GOOD, choice: { ...ALL_GOOD.choice, intent: { "connect_platform:meta": 0.99 } } };
  await ask("去年光棍节那波的情况");
  process.env.KUMI_DECIDE_INTENT = "off";
  process.env.KUMI_DECIDE_ROUTE = "off";
  try {
    await ask("去年光棍节那波的情况");
  } finally {
    process.env.KUMI_DECIDE_INTENT = "shadow";
    delete process.env.KUMI_DECIDE_ROUTE;
    model.setScript("wp1-decide", (i) => (kumiTurn(i) ? { text: "好的" } : { text: "标题" }));
  }
  assert.equal(hints.length, 2);
  // 隐藏提示块（<xxx_hint>…</xxx_hint>）逐字相同
  const hidden = (s: string) => [...s.replace(/\\n/g, "\n").matchAll(/<([a-z_]+_hint)>[\s\S]*?<\/\1>/g)].map((m) => m[0]).join("\n");
  assert.match(hidden(hints[0]), /<ontology_hint>/);
  assert.equal(hidden(hints[0]), hidden(hints[1]));
});

test("端到端：同一运行里单独问两次 leak → 两行计量（不被去重吞掉）、两个 span", async () => {
  fakeAnswer = { ...ALL_GOOD, tokens: 2000 };
  const runId = await ask("去年光棍节那波的情况");
  fakeAnswer = { bool: { problem: 0.3 }, tokens: 900 };
  const sc = { ctx: owner, runId };
  await decide.decideOnce(sc, "leak", { question: "q", answer: "a1" });
  await decide.decideOnce(sc, "leak", { question: "q", answer: "a2" });
  const spans = await spansOf(runId, "kumi.decide.leak", 2);
  assert.equal(spans.length, 2);
  for (let i = 0; i < 100; i++) {
    if ((await repo(UsageEvents).find({ where: { runId, source: "intent", sourceRef: "leak" } })).length >= 2) break;
    await sleep(20);
  }
  const ue = await repo(UsageEvents).find({ where: { runId, source: "intent", sourceRef: "leak" } });
  assert.equal(ue.length, 2);
});

test("没有目录（只有一套场景）的消息也问 intent / route（各一个请求）", async () => {
  calls = [];
  fakeAnswer = ALL_GOOD;
  const tc = { ctx: owner, runId: "", agentId: "a", userText: "上周花费多少", pickOntology: true } as any;
  const { startSubmitDecisions } = await import("../server/engine/decide/submit.ts");
  startSubmitDecisions(tc);
  assert.deepEqual(tc.decisions.kinds, ["intent", "route"]);
  assert.equal((await tc.decisions.get("route")).status, "decided");
  assert.deepEqual(calls.map((c) => Object.keys(c.questions)), [["intent"], ["route"]]);
  assert.equal(tc.pickOntology, false, "一次运行只发一次");
  startSubmitDecisions(tc);
  assert.equal(calls.length, 2);
  // 在搭建里：intent 不问，route 照问
  calls = [];
  const b = { ctx: owner, runId: "", agentId: "a", userText: "加一个指标", pickOntology: true, build: { kind: "ontology", active: true } } as any;
  startSubmitDecisions(b);
  assert.deepEqual(b.decisions.kinds, ["route"]);
  assert.equal((await b.decisions.get("route")).status, "decided");
});

test("平台托管：两个请求都带平台 Key 发到 /systemone；上游回显 Key 的错误三道题都标 error，Key 不进 span / 计量 / 日志 / 控制台", async () => {
  ic._setIntentClassifierForTests(null);
  const { _setUpstreamBaseUrlForTests } = await import("../server/billing/kumi-catalog.ts");
  _setUpstreamBaseUrlForTests("openrouter", upstreamBase);
  process.env.KUMI_MODEL_KEY_OPENROUTER = PLATFORM_KEY;
  try {
    upstreamMode = "ok";
    seenUpstream.length = 0;
    const runId = await ask("去年光棍节那波的情况");
    assert.equal(seenUpstream.length, 2);
    for (const u of seenUpstream) {
      assert.equal(u.url, "/api/v1/systemone");
      assert.equal(u.authorization, `Bearer ${PLATFORM_KEY}`);
      assert.equal(u.body.model, "typesafe/jev-1.14");
    }
    assert.deepEqual(seenUpstream.map((u) => Object.keys(u.body.questions)).sort(), [["ontology", "intent"], ["route"]]);
    const spans = await spansOf(runId, "kumi.decide.", 3);
    for (const sp of spans) {
      const a = JSON.parse(sp.attributes);
      assert.equal(a.via, "platform");
      assert.equal(a.status, "decided", sp.name);
    }
    upstreamMode = "echo401";
    const runId2 = await ask("那次大促各渠道的效果");
    const spans2 = await spansOf(runId2, "kumi.decide.", 3);
    assert.equal(spans2.length, 3);
    for (const sp of spans2) assert.equal(JSON.parse(sp.attributes).status, "error", sp.name);
    const all = JSON.stringify([await repo(Spans).find({ where: { runId: runId2 } }), await repo(UsageEvents).find({ where: { runId: runId2 } })]);
    assert.ok(!all.includes(PLATFORM_KEY), "span / 计量里没有 Key");
  } finally {
    delete process.env.KUMI_MODEL_KEY_OPENROUTER;
    _setUpstreamBaseUrlForTests("openrouter", undefined);
    upstreamMode = "ok";
    useFake();
  }
  assert.ok(!printed.some((l) => l.includes(PLATFORM_KEY)), "日志 / 控制台里没有 Key");
});
