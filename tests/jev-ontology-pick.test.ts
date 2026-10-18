/**
 * 多场景时选哪个本体：关键词之上的意图判断（Jev；server/ontology/ontology-pick.ts、server/engine/intent-classifier.ts）。
 * 不调真实模型：分类器换成假的（_setIntentClassifierForTests），Key 的那条用本地假 OpenRouter（/systemone）。三库都跑：
 *   - 纯函数：请求写法（与评估 v2 同一写法）、什么时候问、候选、结论怎么改 relevant；
 *   - 命中 → 只提示那一个；拿不准 / 超时 / 出错 → 照旧用关键词；几个都可能 → 提问卡；开关 KUMI_JEV_PICK=off、点名说中、接着问都不问；
 *   - 并行：发起后过了一段别的启动工作再等，等的时间接近 0；超时最多等到预算（900ms）；
 *   - 端到端：隐藏提示写判断出的场景；计量一行（来源 intent、按 Jev 目录价折积分）；运行追踪一个 span（超时标 error）；
 *   - 平台托管：请求带平台 Key、发到 OpenRouter 的 /systemone、模型 typesafe/jev-1.14；上游回显 Key 的错误不进 span、日志、控制台。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
for (const k of Object.keys(process.env)) if (k.startsWith("KUMI_MODEL_KEY_")) delete process.env[k];
delete process.env.KUMI_REGION;
delete process.env.KUMI_JEV_PICK;
delete process.env.KUMI_JEV_MODEL;
// 这里只验 ontology_pick：提交时同一批的 intent / route（默认 shadow）关掉，请求里只有这一道题（合问见 tests/lang-wp1-decide.test.ts）
process.env.KUMI_DECIDE_INTENT = "off";
process.env.KUMI_DECIDE_ROUTE = "off";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";
import { startFakePlatforms } from "./helpers/fake-ad-platforms.ts";
import { addFakeIntegrations, publishDtcCore, publishPromo, promoScenario } from "./helpers/ontology-live.ts";
import type { ClassifierContext, ClassifierResult } from "@earendil-works/pi-ai";

const PLATFORM_KEY = "sk-or-platform-jev-5c1d9e7a3b2f";

// 控制台与 log.* 全程截下来：都不能出现 Key
const printed: string[] = [];
for (const level of ["log", "info", "warn", "error"] as const) {
  const orig = console[level].bind(console);
  console[level] = (...a: unknown[]) => {
    printed.push(a.map((x) => (x instanceof Error ? x.stack : typeof x === "string" ? x : JSON.stringify(x))).join(" "));
    orig(...a);
  };
}

await setupTestDb("jev-ontology-pick");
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

// 假 OpenRouter：/systemone 按 mode 回答案、回显 Key 的 401、或不回
type Seen = { url: string; authorization: string; body: any };
const seenUpstream: Seen[] = [];
let upstreamMode: "ok" | "echo401" = "ok";
/** 运行开始时的连接预热（HEAD，不带 Key） */
const warmups: { url: string; authorization: string }[] = [];
const upstream = createServer(async (req, res) => {
  if (req.method === "HEAD") {
    warmups.push({ url: req.url ?? "", authorization: String(req.headers.authorization ?? "") });
    res.writeHead(404);
    return void res.end();
  }
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const body = JSON.parse(Buffer.concat(chunks).toString() || "{}");
  seenUpstream.push({ url: req.url ?? "", authorization: String(req.headers.authorization ?? ""), body });
  if (upstreamMode === "echo401") {
    res.writeHead(401, { "content-type": "application/json" });
    return void res.end(JSON.stringify({ error: { message: `invalid key: ${req.headers.authorization}` } }));
  }
  const crit = Object.keys(body.questions?.ontology?.criteria ?? {});
  const probs = Object.fromEntries(crit.map((k) => [k, k === "d11" ? 0.93 : 0.07 / (crit.length - 1)]));
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ model: body.model, answers: { ontology: { type: "choice", choice: "d11", probabilities: probs, confidence: 0.9 } }, usage: { input_tokens: 1630, output_tokens: 0 } }));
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

const { repo } = await import("../server/db/data-source.ts");
const { Memberships, Runs, Spans, UsageEvents } = await import("../server/db/entities.ts");
const pick = await import("../server/ontology/ontology-pick.ts");
const submit = await import("../server/engine/decide/submit.ts");
const ic = await import("../server/engine/intent-classifier.ts");
const decide = await import("../server/engine/decide/index.ts");
const candEn = await import("../server/ontology/candidate-en.ts");
const { rankCatalog, relevantScenarios } = await import("../server/ontology/summary.ts");
const { NO_ONTOLOGY } = await import("../server/engine/durable/classifier.ts");
const { creditsMilliFromCost } = await import("../shared/billing/credits.ts");
type Ctx = import("../server/store.ts").Context;
type RankedEntry = import("../server/ontology/kumi-scope.ts").RankedEntry;
type CatalogEntry = import("../server/ontology/summary.ts").CatalogEntry;

const ws = app.workspace;
const ownerRow = await repo(Memberships).findOneByOrFail({ workspaceId: ws, role: "owner" });
const owner: Ctx = { workspaceId: ws, userId: ownerRow.userId, role: "owner" };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- 假分类器

type Fake = { probs?: Record<string, number>; delayMs?: number; stop?: "stop" | "error"; tokens?: number };
let fakeAnswer: Fake = {};
let fakeCalls: ClassifierContext[] = [];
function fakeClassify(model: unknown, context: ClassifierContext, options?: { signal?: AbortSignal }): Promise<ClassifierResult> {
  fakeCalls.push(context);
  const f = fakeAnswer;
  return new Promise((resolve) => {
    const done = () => {
      const crit = Object.keys((context.questions.ontology as { criteria: Record<string, string> }).criteria);
      const probabilities = Object.fromEntries(crit.map((k) => [k, f.probs?.[k] ?? 0]));
      const top = Object.entries(probabilities).sort((a, b) => b[1] - a[1])[0][0];
      resolve({
        api: "typesafe-system-one",
        provider: "openrouter",
        model: (model as { id: string }).id,
        answers: f.stop === "error" ? {} : { ontology: { type: "choice", choice: top, probabilities, confidence: 0.9 } },
        stopReason: f.stop ?? "stop",
        ...(f.stop === "error" ? { errorMessage: "upstream 500" } : {}),
        usage: { input: f.tokens ?? 1630, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: f.tokens ?? 1630, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
        timestamp: Date.now(),
      } as ClassifierResult);
    };
    const t = setTimeout(done, f.delayMs ?? 0);
    options?.signal?.addEventListener("abort", () => clearTimeout(t), { once: true });
  });
}
const useFake = () => ic._setIntentClassifierForTests(() => ({ classify: fakeClassify as never, model: ic.intentModel(), via: "test", managed: true, providerId: null }));
useFake();

// ---------------------------------------------------------------- 纯函数

const entry = (slug: string, title: string, triggers: string[], words: string[] = []): CatalogEntry => ({
  id: "onto_" + slug,
  slug,
  layer: "scenario",
  title,
  v: 1,
  description: `${title}的复盘。`,
  types: 2,
  triggers: triggers.slice(0, 3),
  terms: [[title, 3], [slug, 3], ...triggers.map((w) => [w, 2] as [string, number]), ...words.map((w) => [w, 1] as [string, number])],
});
const CORE: CatalogEntry = { ...entry("core", "公共本体", []), id: "onto_core", layer: "core" };
const D11 = entry("d11", "双 11 投放", ["双11", "大促"], ["花费", "ROAS"]);
const P618 = entry("p618", "618 投放", ["618", "年中大促"], ["花费", "ROAS"]);
const POINTS = entry("points", "会员积分", ["积分兑换量"], ["会员", "积分流水"]);
const ENTRIES = [CORE, D11, P618, POINTS];

/** 一个只够 startOntologyPick / settleOntologyPick 用的工具上下文（没有 runId：不计量、不写 span） */
function fakeTc(text: string, o: { inUse?: string[] } = {}) {
  const entries = rankCatalog(ENTRIES, { userText: text }) as RankedEntry[];
  return {
    ctx: { workspaceId: ws, userId: ownerRow.userId, role: "owner" },
    runId: "",
    agentId: "a",
    userText: text,
    pickOntology: true,
    ontologyInUse: new Set(o.inUse ?? []),
    ontologyCatalog: { entries, relevant: relevantScenarios(entries) as RankedEntry[], scopes: new Map() },
  } as any;
}
const slugs = (tc: any) => tc.ontologyCatalog.relevant.map((e: RankedEntry) => e.slug);

test("请求写法：没有英文写法时与评估 v2 相同；有英文写法时名称保留原文、说明与叫法用英文；另有「都不相关」；用户的话截到 500 字", () => {
  const many = Array.from({ length: 20 }, (_, i) => `叫法${i}`);
  const { en: _stored, ...big } = entry("big", "大场景", ["t1", "t2"], many);
  const c = pick.ontologyPickPrompt("x".repeat(800), [big]);
  assert.equal((c.state as { message: string }).message.length, 500);
  const q = c.questions.ontology as { type: string; criteria: Record<string, string>; instructions: string };
  assert.equal(q.type, "choice");
  assert.deepEqual(Object.keys(q.criteria), ["big", NO_ONTOLOGY]);
  assert.equal(q.criteria.big, `大场景: 大场景的复盘。 Covers: t1, t2, ${many.slice(0, 10).join(", ")}`, "名称与标识不算叫法；叫法最多 12 个");
  assert.match(q.criteria[NO_ONTOLOGY], /shared live advertising data for a recent period/);
  assert.match(q.criteria[NO_ONTOLOGY], /Not for questions about past promotions or sales events in general/);
  assert.match(q.instructions, /spread the probability evenly across all the promotion scenarios/);
  const en = pick.ontologyPickPrompt("hola", [{ ...big, en: { name: "Big scene", description: "Review of the big scene.", covers: ["term one", "term two"] } }]);
  assert.equal((en.questions.ontology as { criteria: Record<string, string> }).criteria.big, "大场景 (Big scene): Review of the big scene. Covers: term one, term two");
});

test("开关：默认 on；KUMI_DECIDE=off 全关；KUMI_DECIDE_ONTOLOGY_PICK=shadow|off；兼容 KUMI_JEV_PICK=off", () => {
  assert.equal(decide.decideMode("ontology_pick"), "on");
  for (const [k, v, want] of [["KUMI_DECIDE", "off", "off"], ["KUMI_DECIDE_ONTOLOGY_PICK", "shadow", "shadow"], ["KUMI_DECIDE_ONTOLOGY_PICK", "off", "off"], ["KUMI_JEV_PICK", "off", "off"]] as const) {
    process.env[k] = v;
    assert.equal(decide.decideMode("ontology_pick"), want, `${k}=${v}`);
    delete process.env[k];
  }
});

test("什么时候问：点名说中唯一命中的不问（快路）；泛指、没命中、命中多个的问；候选是关键词命中的在前、最多 12 个", () => {
  const all = rankCatalog(ENTRIES, {}) as RankedEntry[];
  const rel = (t: string) => relevantScenarios(rankCatalog(ENTRIES, { userText: t }));
  const should = (t: string) => pick.shouldPick(rel(t), t, all);
  assert.equal(should("618 的 ROAS"), false, "触发词 618 点名说中");
  assert.equal(should("双 11 投放花了多少"), false, "名称说中");
  assert.equal(should("大促一共花了多少"), true, "「大促」别的场景里也有（年中大促），不算点名");
  assert.equal(should("光棍节那波怎么样"), true, "没命中");
  assert.equal(pick.shouldPick([], "  ", all), false, "没有话");
  assert.equal(should("618 和双11 的 ROAS"), false, "命中的两个都点名说中");
  const ranked = rankCatalog([...ENTRIES, ...Array.from({ length: 15 }, (_, i) => entry(`s${i}`, `场景${i}`, [`词${i}`]))], { userText: "积分兑换量" }) as RankedEntry[];
  const cands = pick.pickCandidates(ranked);
  assert.equal(cands.length, 12);
  assert.equal(cands[0].slug, "points", "命中的在前");
  assert.ok(!cands.some((e) => e.layer === "core"), "公共本体不是候选（「都不相关」就是它）");
});

test("结论怎么改 relevant；交给主模型时列哪些候选（有概率按概率、≥ 0.1、不含「都不相关」，否则按关键词命中，最多 4 个）", () => {
  const cands = [D11, P618, POINTS].map((e, i) => ({ ...e, score: i === 2 ? 2 : 0 }));
  assert.deepEqual(pick.relevantFromPick({ kind: "one", slug: "p618" }, cands)!.map((e) => e.slug), ["p618"]);
  assert.deepEqual(pick.relevantFromPick({ kind: "ask", slugs: ["d11", "p618"] }, cands)!.map((e) => e.slug), ["d11", "p618"]);
  assert.deepEqual(pick.relevantFromPick({ kind: "none" }, cands), []);
  assert.equal(pick.relevantFromPick({ kind: "one", slug: "nope" }, cands), null);
  assert.equal(pick.relevantFromPick({ kind: "ask", slugs: ["d11", "nope"] }, cands), null);
  assert.equal(pick.relevantFromPick(null, cands), null);
  assert.deepEqual(pick.handoffCandidates({ probs: { d11: 0.3, p618: 0.5, points: 0.05, [NO_ONTOLOGY]: 0.15 } }, cands).map((e) => e.slug), ["p618", "d11", "points"], "Jev 的在前，再补关键词的");
  assert.deepEqual(pick.handoffCandidates(undefined, cands).map((e) => e.slug), ["points"], "没有概率：关键词命中的");
  assert.deepEqual(pick.handoffCandidates(undefined, cands, [cands[0], cands[1]]).map((e) => e.slug), ["d11", "p618"], "关键词一侧可以传 candidateScenes 的结果");
});

test("判断出一个：只留它（关键词一个都没命中）", async () => {
  fakeCalls = [];
  fakeAnswer = { probs: { d11: 0.91, p618: 0.04, [NO_ONTOLOGY]: 0.05 } };
  const tc = fakeTc("去年光棍节那波怎么样");
  assert.deepEqual(slugs(tc), [], "关键词没命中");
  submit.startSubmitDecisions(tc);
  await pick.settleOntologyPick(tc);
  assert.equal(fakeCalls.length, 1);
  assert.deepEqual(slugs(tc), ["d11"]);
  assert.equal(tc.ontologyCatalog.pick.applied, true);
  assert.equal(tc.ontologyCatalog.pick.outcome.status, "decided");
  assert.deepEqual(tc.ontologyCatalog.pick.outcome.value, { kind: "one", slug: "d11" });
  assert.equal(tc.ontologyCatalog.pick.handoff, undefined);
});

test("几个都可能（≥ 2 个概率 ≥ 0.1）→ relevant 是那几个（提问卡让用户选）", async () => {
  fakeAnswer = { probs: { d11: 0.44, p618: 0.41, [NO_ONTOLOGY]: 0.15 } };
  const tc = fakeTc("哪次活动效果最好");
  submit.startSubmitDecisions(tc);
  await pick.settleOntologyPick(tc);
  assert.deepEqual(slugs(tc).sort(), ["d11", "p618"]);
  assert.equal(tc.ontologyCatalog.pick.outcome.value.kind, "ask");
});

test("拿不准 → 交给主模型：不退回关键词（relevant 清空），候选按 Jev 的概率排", async () => {
  fakeAnswer = { probs: { p618: 0.6, [NO_ONTOLOGY]: 0.35, d11: 0.05 } };
  const tc = fakeTc("大促一共花了多少");
  assert.deepEqual(slugs(tc), ["d11"], "关键词：「大促」只是双 11 的触发词");
  submit.startSubmitDecisions(tc);
  await pick.settleOntologyPick(tc);
  assert.deepEqual(slugs(tc), []);
  assert.equal(tc.ontologyCatalog.pick.applied, false);
  assert.equal(tc.ontologyCatalog.pick.outcome.status, "unsure");
  assert.deepEqual(tc.ontologyCatalog.pick.handoff.map((e: RankedEntry) => e.slug), ["p618", "d11"], "按概率（≥ 0.1）的在前，再补关键词可能相关的（泛指「大促」时同类场景）");
});

test("出错 / 没有分类器 → 交给主模型，候选按关键词命中", async () => {
  fakeAnswer = { stop: "error" };
  const tc = fakeTc("大促一共花了多少");
  submit.startSubmitDecisions(tc);
  await pick.settleOntologyPick(tc);
  assert.deepEqual(slugs(tc), []);
  assert.equal(tc.ontologyCatalog.pick.outcome.status, "error");
  assert.deepEqual(tc.ontologyCatalog.pick.handoff.map((e: RankedEntry) => e.slug), ["d11", "p618"], "关键词命中的双 11，加上泛指「大促」时同类的 618");
  ic._setIntentClassifierForTests(() => null);
  try {
    const tc2 = fakeTc("大促一共花了多少");
    submit.startSubmitDecisions(tc2);
    await pick.settleOntologyPick(tc2);
    assert.equal(tc2.ontologyCatalog.pick.outcome.status, "unavailable");
    assert.deepEqual(tc2.ontologyCatalog.pick.handoff.map((e: RankedEntry) => e.slug), ["d11", "p618"]);
  } finally {
    useFake();
  }
});

test("超时：最多等到 900ms 预算，之后交给主模型", async () => {
  fakeAnswer = { probs: { p618: 0.99 }, delayMs: 3000 };
  const tc = fakeTc("大促一共花了多少");
  const t0 = performance.now();
  submit.startSubmitDecisions(tc);
  await pick.settleOntologyPick(tc);
  const ms = performance.now() - t0;
  assert.ok(ms >= pick.PICK_BUDGET_MS - 50 && ms < pick.PICK_BUDGET_MS + 150, `等了 ${Math.round(ms)}ms`);
  assert.equal(tc.ontologyCatalog.pick.outcome.status, "timeout");
  assert.deepEqual(slugs(tc), []);
  assert.deepEqual(tc.ontologyCatalog.pick.handoff.map((e: RankedEntry) => e.slug), ["d11", "p618"]);
});

test("shadow：照常问、记下结果，但不改 relevant（照旧按关键词）", async () => {
  process.env.KUMI_DECIDE_ONTOLOGY_PICK = "shadow";
  try {
    fakeAnswer = { probs: { p618: 0.95 } };
    const tc = fakeTc("大促一共花了多少");
    submit.startSubmitDecisions(tc);
    await pick.settleOntologyPick(tc);
    assert.equal(tc.ontologyCatalog.pick.outcome.status, "decided");
    assert.deepEqual(slugs(tc), ["d11"], "关键词结果");
    assert.equal(tc.ontologyCatalog.pick.handoff, undefined);
  } finally {
    delete process.env.KUMI_DECIDE_ONTOLOGY_PICK;
  }
});

test("并行：发起后别的启动工作做了 350ms，判断（300ms）早已做完，提交前等的时间接近 0", async () => {
  fakeAnswer = { probs: { d11: 0.95 }, delayMs: 300 };
  const tc = fakeTc("光棍节那波");
  submit.startSubmitDecisions(tc);
  await sleep(350); // 子工具集、会话打开、模型配置……
  const waited = await pick.settleOntologyPick(tc);
  assert.ok(waited < 40, `提交前多等了 ${Math.round(waited)}ms`);
  assert.deepEqual(slugs(tc), ["d11"]);
  // 判断比别的启动工作慢时，只多等差额
  fakeAnswer = { probs: { d11: 0.95 }, delayMs: 400 };
  const tc2 = fakeTc("光棍节那波");
  submit.startSubmitDecisions(tc2);
  await sleep(250);
  const waited2 = await pick.settleOntologyPick(tc2);
  assert.ok(waited2 > 100 && waited2 < 250, `只多等差额（约 150ms），实际 ${Math.round(waited2)}ms`);
});

test("事件循环被同步工作占住、超过预算时：已经到达的结果照样用上（不按先到期的计时器扔掉）", async () => {
  // 一个真实的本地 HTTP 服务 300ms 后回答；发起后同步占住事件循环 750ms（模拟启动时编译工具）
  const srv = createServer((_req, res) => setTimeout(() => res.end(JSON.stringify({ p: 0.95 })), 300));
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(srv.address() as { port: number }).port}/`;
  ic._setIntentClassifierForTests(() => ({
    classify: (async (model: { id: string }, context: ClassifierContext, options?: { signal?: AbortSignal }) => {
      const body = await (await fetch(url, { signal: options?.signal })).json();
      const crit = Object.keys((context.questions.ontology as { criteria: Record<string, string> }).criteria);
      return { api: "typesafe-system-one", provider: "openrouter", model: model.id, answers: { ontology: { type: "choice", choice: "d11", probabilities: Object.fromEntries(crit.map((k) => [k, k === "d11" ? body.p : 0.01])), confidence: 0.9 } }, stopReason: "stop", timestamp: Date.now() };
    }) as never,
    model: ic.intentModel(),
    via: "test",
    managed: true,
    providerId: null,
  }));
  try {
    const tc = fakeTc("光棍节那波");
    submit.startSubmitDecisions(tc);
    await sleep(20); // 请求已经发出去
    const until = performance.now() + 750;
    while (performance.now() < until) {
      /* 同步占住 */
    }
    await pick.settleOntologyPick(tc);
    assert.equal(tc.ontologyCatalog.pick.outcome?.status, "decided", JSON.stringify(tc.ontologyCatalog.pick.outcome));
    assert.deepEqual(slugs(tc), ["d11"]);
  } finally {
    srv.close();
    useFake();
  }
});

test("不问的情况：开关关着、点名说中、接着问（这次对话在用某个场景）、续跑 / 子运行（pickOntology 没开）、在搭建里", async () => {
  fakeCalls = [];
  fakeAnswer = { probs: { p618: 0.99 } };
  for (const [k, v] of [["KUMI_JEV_PICK", "off"], ["KUMI_DECIDE", "off"], ["KUMI_DECIDE_ONTOLOGY_PICK", "off"]]) {
    process.env[k] = v;
    const off = fakeTc("大促一共花了多少");
    submit.startSubmitDecisions(off);
    await pick.settleOntologyPick(off);
    delete process.env[k];
    assert.equal(off.ontologyCatalog.pick, undefined, k);
    assert.deepEqual(slugs(off), ["d11"], "关着时照旧按关键词");
  }
  const named = fakeTc("618 的 ROAS");
  submit.startSubmitDecisions(named);
  const cont = fakeTc("大促一共花了多少", { inUse: [D11.id] });
  submit.startSubmitDecisions(cont);
  const resumed = fakeTc("大促一共花了多少");
  resumed.pickOntology = undefined;
  submit.startSubmitDecisions(resumed);
  assert.equal(fakeCalls.length, 0);
  // 在搭建里、或这句话明确要搭建：选场景用不上，不问
  const building = fakeTc("大促一共花了多少");
  building.build = { kind: "ontology", active: true };
  submit.startSubmitDecisions(building);
  const buildAsk = fakeTc("帮我搭一个分析大促投放的本体");
  submit.startSubmitDecisions(buildAsk);
  await pick.settleOntologyPick(buildAsk);
  assert.equal(buildAsk.ontologyCatalog.pick?.outcome?.status, "skipped");
  assert.equal(buildAsk.ontologyCatalog.pick?.handoff, undefined, "跳过时照旧按关键词");
  assert.equal(fakeCalls.length, 0);
  // 一次运行只判断一次
  const once = fakeTc("光棍节那波");
  submit.startSubmitDecisions(once);
  const first = once.ontologyCatalog.pick;
  once.ontologyCatalog = { ...once.ontologyCatalog, pick: undefined };
  submit.startSubmitDecisions(once);
  await first.handle.done;
  assert.equal(once.ontologyCatalog.pick, undefined, "重装目录后不再发起");
  assert.equal(fakeCalls.length, 1);
});

// ---------------------------------------------------------------- 端到端

await addFakeIntegrations(owner, fake);
await publishDtcCore(owner);
await publishPromo(owner);
/** 双 11 场景的本体 id 与定义（候选英文写法的测试要再发几版） */
let D11_ID = "";
let D11_DEF: Record<string, unknown> = {};
{
  const { saveDraft, createScenario, getOntology } = await import("../server/ontology/defs.ts");
  const { publish } = await import("../server/ontology/publish.ts");
  const base = promoScenario();
  const def = { ...base, description: "双 11 期间各渠道投放的复盘口径。", extends: {}, guidance: [{ name: "scope", text: "双 11 只看相关的广告活动。", triggers: ["双11", "双十一"] }], metrics: [{ reuse: "spend" }] };
  const a = await createScenario(owner, { name: "双 11 投放", slug: "d11", uses: def.uses });
  const cur = await getOntology(owner, a.id);
  await saveDraft(owner, a.id, { definition: def as never, expectedDraftHash: cur.data.draftHash });
  await publish(owner, a.id);
  D11_ID = a.id;
  D11_DEF = def;
}
const prov = await app.request("/resources", "POST", { kind: "provider", name: "测试模型", data: { protocol: "openai", baseUrl: model.base, model: "jev-pick", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
assert.equal(prov.status, 201, prov.text);

const kumiTurn = (i: ScriptInput) => /你是 Kumi/.test(i.system);
let seen: ScriptInput | null = null;
model.setScript("jev-pick", (i) => {
  if (!kumiTurn(i)) return { text: "标题" };
  seen ??= i;
  return { text: "好的" };
});
const waitRunRow = async (runId: string) => {
  for (let n = 0; n < 1500; n++) {
    const row = await repo(Runs).findOneBy({ id: runId });
    if (row && !["running", "awaiting_approval"].includes(row.status)) return row;
    await sleep(20);
  }
  throw new Error("运行没有结束");
};
const ask = async (input: string) => {
  seen = null;
  const sid = (await app.request("/sessions", "POST", {})).body.id;
  const r = await app.request(`/sessions/${sid}/runs`, "POST", { input });
  assert.equal(r.status, 201, r.text);
  const row = await waitRunRow(r.body.runId);
  assert.equal(row.status, "completed", JSON.stringify(row));
  return r.body.runId as string;
};
const spansOf = async (runId: string, name: string) => {
  for (let n = 0; n < 100; n++) {
    const rows = await repo(Spans).find({ where: { runId, name } });
    if (rows.length) return rows;
    await sleep(20);
  }
  return [];
};
/** 请求里的 <ontology_hint> 块（没有时空串） */
const hintOf = () => /<ontology_hint>[\s\S]*?<\/ontology_hint>/.exec(JSON.stringify(seen?.messages ?? []).replace(/\\n/g, "\n").replace(/\\"/g, '"'))?.[0] ?? "";

test("端到端：判断出双 11 → 隐藏提示只写它；计量一行（来源 intent、0.018 积分左右）；运行追踪有 span", async () => {
  useFake();
  fakeCalls = [];
  fakeAnswer = { probs: { d11: 0.92, promo: 0.04, [NO_ONTOLOGY]: 0.04 }, tokens: 1630 };
  const runId = await ask("去年光棍节那波的情况");
  assert.equal(fakeCalls.length, 1, "问了一次");
  const crit = Object.keys((fakeCalls[0].questions.ontology as { criteria: Record<string, string> }).criteria);
  assert.deepEqual(crit.sort(), ["_none", "d11", "promo"], "候选是全部场景（公共本体不在里面）");
  assert.match(hintOf(), /按整句话判断，这一条说的是：场景·双 11 投放（d11）。先 describe_ontology 带 ontology="d11" 看摘要再取数，不用再看别的场景/);
  const ue = await repo(UsageEvents).find({ where: { runId, source: "intent" } });
  assert.equal(ue.length, 1, "计量一行");
  assert.equal(ue[0].model, "typesafe/jev-1.14");
  assert.equal(Number(ue[0].inputTokens), 1630);
  assert.equal(Number(ue[0].managed), 1);
  assert.equal(Number(ue[0].costMicros), Math.ceil(1630 * 0.042), "按 Jev 目录价（0.042 美元 / 百万输入 tokens）");
  assert.equal(Number(ue[0].credits), creditsMilliFromCost(Math.ceil(1630 * 0.042)), "约 0.018 积分");
  const spans = await spansOf(runId, "kumi.decide.ontology_pick");
  assert.equal(spans.length, 1);
  const attrs = JSON.parse(spans[0].attributes);
  assert.equal(spans[0].status, "ok");
  assert.equal(attrs.status, "decided");
  assert.equal(attrs.value, "one:d11");
  assert.equal(attrs.mode, "on");
  assert.ok(!JSON.stringify(spans[0]).includes("光棍节"), "span 里不写用户的话");
});

test("端到端：几个都可能 → 隐藏提示要先 ask_user 让用户选", async () => {
  fakeAnswer = { probs: { d11: 0.45, promo: 0.45, [NO_ONTOLOGY]: 0.1 } };
  await ask("哪次活动的效果最好");
  assert.match(hintOf(), /可能和多个场景本体有关[^"]*(双 11 投放（d11）|大促复盘（promo）)[^"]*(双 11 投放（d11）|大促复盘（promo）)[^"]*先用 ask_user/);
});

test("端到端：超时 → span 标 error、不计量；不用超时的结论，交给模型；关键词一个都没命中、场景只有几个时都列给模型（不按词表补）", async () => {
  fakeAnswer = { probs: { promo: 0.99 }, delayMs: 3000 };
  const runId = await ask("双十一那几天各渠道的花费");
  // 双十一是双 11 投放的触发词（点名说中）：快路，不问
  const spans0 = await repo(Spans).find({ where: { runId, name: "kumi.decide.ontology_pick" } });
  assert.equal(spans0.length, 0, "点名说中不问");
  assert.match(hintOf(), /这一条可能相关：场景·双 11 投放（d11）/, "快路照旧提示它");
  const runId2 = await ask("那次大促各渠道的效果");
  const spans = await spansOf(runId2, "kumi.decide.ontology_pick");
  assert.equal(spans.length, 1);
  assert.equal(spans[0].status, "error");
  assert.match(String(spans[0].error), /超过 900ms，交给主模型/);
  assert.equal(JSON.parse(spans[0].attributes).status, "timeout");
  assert.equal((await repo(UsageEvents).find({ where: { runId: runId2, source: "intent" } })).length, 0);
  const hint = hintOf();
  assert.doesNotMatch(hint, /按整句话判断，这一条说的是/, "没有用超时的结论");
  // 原来按「大促 / 促销 / sale」词表只把大促复盘补成候选（审计 #79）：词表删了；Jev 没给候选、关键词没命中、场景不多时都列，由模型按整句话判断
  assert.match(hint, /系统没能确定是哪一个。候选：[\s\S]*大促复盘（promo）[\s\S]*双 11 投放（d11）|系统没能确定是哪一个。候选：[\s\S]*双 11 投放（d11）[\s\S]*大促复盘（promo）/, hint);
});

test("端到端：拿不准 → 交给主模型：提示里列出候选让模型判断（不出关键词的提示）", async () => {
  fakeAnswer = { probs: { d11: 0.6, [NO_ONTOLOGY]: 0.4 } };
  await ask("那波活动的转化");
  const hint = hintOf();
  assert.match(hint, /系统没能确定。最可能的是：\n- 场景·双 11 投放（d11）：/, hint);
  assert.match(hint, /先 describe_ontology 带 ontology="d11" 看摘要/);
  assert.doesNotMatch(hint, /是这套场景里的叫法/, "话里没有这套场景的叫法时不写");
  assert.doesNotMatch(hint, /这一条可能相关/);
});

test("平台托管：请求带平台 Key 发到 /systemone、模型 typesafe/jev-1.14；按积分计量；上游回显 Key 的错误不进 span / 日志 / 控制台", async () => {
  ic._setIntentClassifierForTests(null);
  const { _setUpstreamBaseUrlForTests } = await import("../server/billing/kumi-catalog.ts");
  _setUpstreamBaseUrlForTests("openrouter", upstreamBase);
  process.env.KUMI_MODEL_KEY_OPENROUTER = PLATFORM_KEY;
  try {
    upstreamMode = "ok";
    seenUpstream.length = 0;
    warmups.length = 0;
    const runId = await ask("去年光棍节那波的情况");
    assert.equal(seenUpstream.length, 1, "调了一次假 OpenRouter");
    assert.equal(warmups.length, 1, "运行开始时预热了一次连接");
    assert.equal(warmups[0].url, "/api/v1");
    assert.equal(warmups[0].authorization, "", "预热不带 Key");
    assert.equal(seenUpstream[0].url, "/api/v1/systemone");
    assert.equal(seenUpstream[0].authorization, `Bearer ${PLATFORM_KEY}`);
    assert.equal(seenUpstream[0].body.model, "typesafe/jev-1.14");
    assert.match(hintOf(), /按整句话判断，这一条说的是：场景·双 11 投放（d11）/);
    const ue = await repo(UsageEvents).find({ where: { runId, source: "intent" } });
    assert.equal(ue.length, 1);
    assert.equal(Number(ue[0].managed), 1);
    assert.equal(ue[0].providerId, null, "平台托管不记在任何连接上");
    assert.ok(Number(ue[0].credits) > 0);
    const spans = await spansOf(runId, "kumi.decide.ontology_pick");
    assert.equal(JSON.parse(spans[0].attributes).via, "platform");

    upstreamMode = "echo401";
    const runId2 = await ask("那次大促各渠道的效果");
    const spans2 = await spansOf(runId2, "kumi.decide.ontology_pick");
    assert.equal(spans2.length, 1);
    assert.equal(JSON.parse(spans2[0].attributes).status, "error");
    const all = JSON.stringify(await repo(Spans).find({ where: { runId: runId2 } }));
    assert.ok(!all.includes(PLATFORM_KEY), "span 里没有 Key");
    // KUMI_JEV_MODEL 可改
    process.env.KUMI_JEV_MODEL = "~typesafe/jev-latest";
    upstreamMode = "ok";
    seenUpstream.length = 0;
    await ask("去年光棍节那波的情况");
    assert.equal(seenUpstream[0]?.body.model, "~typesafe/jev-latest");
  } finally {
    delete process.env.KUMI_JEV_MODEL;
    delete process.env.KUMI_MODEL_KEY_OPENROUTER;
    _setUpstreamBaseUrlForTests("openrouter", undefined);
    useFake();
  }
  assert.ok(!printed.some((l) => l.includes(PLATFORM_KEY)), "日志 / 控制台里没有 Key");
});

test("没有分类器（不是 global 区平台托管、也没有 OpenRouter 连接）：不发请求、不记 span，交给主模型（不出关键词的提示）", async () => {
  ic._setIntentClassifierForTests(null);
  try {
    seenUpstream.length = 0;
    const runId = await ask("去年光棍节那波的情况");
    await sleep(200);
    assert.equal((await repo(Spans).find({ where: { runId, name: "kumi.decide.ontology_pick" } })).length, 0, "没有分类器时不记 span");
    assert.equal(seenUpstream.length, 0);
    assert.doesNotMatch(hintOf(), /场景·双 11 投放（d11）/);
  } finally {
    useFake();
  }
});

test("判「都不相关」、关键词原本命中几个：提示用公共本体的实时数据（不因为清空了相关场景而少这句；不再按原话认「当下」）", async () => {
  const { saveDraft, createScenario, getOntology } = await import("../server/ontology/defs.ts");
  const { publish } = await import("../server/ontology/publish.ts");
  for (const [name, slug] of [["黑五投放", "bf"], ["年货节投放", "cny"]]) {
    const base = promoScenario();
    const def = { ...base, description: `${name}的复盘。`, extends: {}, guidance: [{ name: "scope", text: `${name}只看相关的广告活动。`, triggers: ["大促"] }], metrics: [{ reuse: "spend" }] };
    const a = await createScenario(owner, { name, slug, uses: def.uses });
    const cur = await getOntology(owner, a.id);
    await saveDraft(owner, a.id, { definition: def as never, expectedDraftHash: cur.data.draftHash });
    await publish(owner, a.id);
  }
  useFake();
  fakeCalls = [];
  fakeAnswer = { probs: { [NO_ONTOLOGY]: 0.95 } };
  await ask("本周大促里哪个渠道花得多");
  assert.equal(fakeCalls.length, 1);
  const hint = hintOf();
  assert.match(hint, /按整句话判断，这一条不用场景本体：要取数就用公共本体/, hint);
  assert.doesNotMatch(hint, /可能和多个场景本体有关/);
});

test("候选的英文写法：场景发布后译好、按版本存进 onto_versions；重启（缓存清空）后第一条消息就用英文；下一版内容没变时沿用、不再调模型；交给模型时的候选说明也用英文", async () => {
  const { saveDraft, getOntology } = await import("../server/ontology/defs.ts");
  const { publish } = await import("../server/ontology/publish.ts");
  const { OntoVersions } = await import("../server/db/entities.ts");
  const { clearRuntimeCache } = await import("../server/ontology/runtime-cache.ts");
  candEn._resetCandidateEnSchedule();
  const seen: string[][] = [];
  candEn._setCandidateTranslatorForTests(async (_ctx, _providerId, _model, items) => {
    seen.push(items.map((x) => x.slug));
    return Object.fromEntries(items.map((x) => [x.slug, { name: x.slug === "d11" ? "Double 11 campaigns" : `EN ${x.slug}`, description: `English description of ${x.slug}.`, covers: ["english term", "english term", " "] }]));
  });
  const storedAt = async (v: number) => {
    for (let i = 0; i < 200; i++) {
      const row = await repo(OntoVersions).findOneBy({ workspaceId: ws, ontologyId: D11_ID, v });
      if (row?.candidateEn) return candEn.parseStoredCandidateEn(row.candidateEn);
      await sleep(20);
    }
    return null;
  };
  const republish = async (text: string) => {
    const cur = await getOntology(owner, D11_ID);
    await saveDraft(owner, D11_ID, { definition: { ...D11_DEF, guidance: [{ name: "scope", text, triggers: ["双11", "双十一"] }] } as never, expectedDraftHash: cur.data.draftHash });
    return (await publish(owner, D11_ID)).v as number;
  };
  try {
    // 1. 发布：后台译好，存进这一版
    const v1 = await republish("双 11 只看相关的广告活动（第二版）。");
    const stored = await storedAt(v1);
    assert.ok(stored, "发布后存下了英文写法");
    assert.deepEqual(stored!.en, { name: "Double 11 campaigns", description: "English description of d11.", covers: ["english term"] }, "清洗：重复、空的叫法去掉");
    assert.ok(seen.some((s) => s.includes("d11")));
    // 2. 重启：已发布定义的缓存清空，从库里读出来——第一条消息的请求里就是英文（名称保留原文）
    clearRuntimeCache();
    useFake();
    fakeCalls = [];
    fakeAnswer = { probs: { d11: 0.92 } };
    await ask("去年光棍节那波的情况");
    assert.equal((fakeCalls[0].questions.ontology as { criteria: Record<string, string> }).criteria.d11, "双 11 投放 (Double 11 campaigns): English description of d11. Covers: english term");
    // 3. 下一版只改了 AI 指令的正文（名称、说明、叫法都没变）：沿用上一版的，不再调模型
    const before = seen.length;
    const v2 = await republish("双 11 只看相关的广告活动（第三版）。");
    const again = await storedAt(v2);
    assert.equal(again?.key, stored!.key);
    assert.equal(seen.slice(before).filter((s) => s.includes("d11")).length, 0, "内容没变不再译");
    // 4. 交给模型时：候选说明用英文
    fakeAnswer = { probs: { d11: 0.6, [NO_ONTOLOGY]: 0.4 } };
    await ask("那波活动的转化");
    assert.match(hintOf(), /- 场景·双 11 投放（d11）：English description of d11\./);
    // 5. 内容摘要对不上（例如说明改了）：不用旧的，照用原文
    const e = { title: "双 11 投放", description: "改过的说明。", terms: [] as [string, number][], en: stored! };
    assert.equal(candEn.candidateEn(ws, e), undefined);
  } finally {
    candEn._setCandidateTranslatorForTests(null);
  }
});

test("交给模型时几个都可能：列出候选并附现成的场景提问卡参数（模型自己决定问不问）", async () => {
  useFake();
  fakeAnswer = { stop: "error" };
  await ask("上个月大促各渠道花得多");
  const hint = hintOf();
  assert.match(hint, /年货节投放（cny）：[^\n]*（用户说的「大促」是这套场景里的叫法）/, "话里出现了这套场景自己的叫法：写出来");
  assert.match(hint, /系统没能确定是哪一个。候选：[\s\S]*年货节投放（cny）[\s\S]*黑五投放（bf）[\s\S]*第一步就调用 ask_user 让用户选（先别 describe_ontology、先别取数），参数可以原样用：\{"title":"先确认一下"/, hint);
});
