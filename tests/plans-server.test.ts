/**
 * 企划服务端（设计 docs/superpowers/specs/2026-11-19-plan-and-assets-design.md §5、§5.4；概念 2026-11-20-kikaku-concept.md §5）：
 * 对象协议、完整性校验、提案 → 采用（候选、逐项采用、作废、hash 校验）、离开条件、过时判定（引用内容 / 简报 / 构成）、
 * 线框用 lp-editor-core 校验、修订与乐观锁、一次性能力（后台任务、可续、计量来源、应用）、查证来源构成、模拟用户、存回本体、技能挂载。
 * 替身模型（_setCompleteOnceForTests）。sqlite / pg 都跑。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { type ToolInvocation } from "../server/engine/agent-types.ts";
import { setupTestDb, teardownTestDb, insertRow, countRows } from "./helpers/db.ts";
import { addMember } from "./helpers/apps.ts";
import { learnSetup } from "./helpers/learn-setup.ts";
import type { Context } from "../server/store";
import type { SessionBuild } from "../shared/types";
import type { ToolContext } from "../server/engine/tools";

await setupTestDb("plans-server");
const env = await learnSetup();
after(async () => {
  _setCompleteOnceForTests(null);
  await env.close();
  await teardownTestDb();
});
const app = env.app;
const owner = env.owner;
const ws = env.ws;
const { resource, now } = await import("../server/store");
const { compileTools } = await import("../server/engine/tools");
const { BACKGROUND_CONTEXT } = await import("../server/engine/agent-types.ts");
const { kumiAgentId, resolveKumiConfig } = await import("../server/engine/kumi.ts");
const BM = await import("../server/engine/build-modes.ts");
await import("../server/modules/tools.ts");
const S = await import("../server/plans/service.ts");
const O = await import("../server/plans/oneshot.ts");
await O.registerPlanAiJob();
const { _tickSchedulerOnce } = await import("../server/engine/scheduler.ts");
const { _setCompleteOnceForTests } = await import("../server/engine/complete.ts");
const { applyMessagingObjects, applyOutlineObjects } = await import("../shared/plans/ops.ts");
const { messagingGaps } = await import("../shared/plans/completeness.ts");
const { leaveState, normalizeMessaging, emptyDraft } = await import("../shared/plans/schema.ts");
const { measureComposition, levelOf } = await import("../shared/plans/sources.ts");
const { withPlanSkills } = await import("../server/plans/skills.ts");
const { builtinNamesFor, BUILTIN_SKILLS } = await import("../server/engine/builtin-skills.ts");
const { KUMI_BUILTIN_GROUPS, PLAN_VARIANT_SKILLS } = await import("../shared/builtin-skills.ts");
const { repo } = await import("../server/db/data-source.ts");
const { OntoObjects, ModuleRevisions, ScheduledJobs, Plans } = await import("../server/db/entities.ts");
const { loadInstanceRuntime } = await import("../server/ontology/catalog.ts");
const { updateObject } = await import("../server/ontology/objects.ts");

// ── 夹具 ──────────────────────────────────────────────────────────

const pt = (key: string, details = `${key} 的详情（来源：https://example.com/${key}）`) => ({ key, bullet: key, point: `${key} 结论`, details });
const persona = (name: string, missing?: string) => ({ type: "persona", name, analysis: ["situation", "problems", "criteria", "worries", "habit"].map((k) => pt(k, k === missing ? "待补充" : undefined)) });
const card = (facet: string, keys: string[]) => ({ type: "overview", facet, title: facet, summary: `${facet} 概要`, points: keys.map((k) => pt(k)) });
const competitor = { type: "overview", facet: "competitor", title: "竞品", summary: "竞品概要", points: [{ kind: "direct", bullet: "A 牌", point: "便宜", details: "价格低" }, { kind: "direct", bullet: "B 牌", point: "近", details: "门店多" }, { kind: "indirect", bullet: "自己做", point: "省钱", details: "自己动手" }, { kind: "indirect", bullet: "不买", point: "习惯", details: "将就" }, { kind: "baseline", bullet: "常规", details: "都包邮" }] };
const benefit = { type: "overview", facet: "benefit", title: "理由", summary: "为什么选我们", points: [{ bullet: "轻", axis: "不累", proof: "200g", edge: "比 A 轻" }, { bullet: "快", axis: "省时", proof: "当天发", edge: "比 B 快" }] };
const axes = { type: "axes", items: [{ bullet: "不累", details: "回应顾虑" }, { bullet: "省时", details: "回应推力" }, { bullet: "安心", details: "回应习惯" }] };
const zeitgeist = { type: "zeitgeist", points: [{ bullet: "通勤", point: "回到办公室", details: "2026 年回办公室（来源：https://example.com/z）" }] };
const copies = (n = 20, prefix = "文案") => ({ type: "copies", action: "append", items: Array.from({ length: n }, (_, i) => ({ headline: `${prefix}${i + 1}`, subhead: "副标", reference: i < 4 ? "新车检查" : "", use: ["hook", "explore", "emotion", "logic", "trust", "compare", "reassure", "convert"][i % 8] })) });
const fullMessaging = () => [persona("久站的销售"), card("product", ["features", "credibility", "purchase", "functional", "emotional"]), competitor, card("channel", ["source", "keywords", "device", "promise", "arrival"]), card("goal", ["conversion", "success", "prior", "barrier"]), zeitgeist, axes, benefit, copies()];
const section = (name: string, purpose = "product") => ({ type: "section", name, purpose, bullets: [1, 2, 3, 4].map((i) => ({ bullet: `b${i}`, point: `p${i}`, details: `d${i}` })), copy: { headline: `${name} 标题`, description: `${name} 正文。` } });
const wfHtml = (name: string) => `<section data-pt-type="section" class="py-10"><div data-pt-type="container" class="flex flex-col sm:flex-row"><h2 class="text-ink">${name}</h2><img data-pt-type="media" data-pt-placeholder data-pt-image-prompt="角色：信赖（实拍）" src="" alt="x" class="aspect-4/3"></div></section>`;

let n = 0;
async function planRun(planId?: string) {
  const sid = `s_plan_${++n}`;
  const aid = await kumiAgentId(owner);
  const build: SessionBuild = { kind: "plan", active: true, startedAt: Date.now(), ...(planId ? { target: { id: planId, name: "企划" } } : {}) };
  await insertRow("sessions", { id: sid, workspaceId: ws, agentId: aid, name: "企划", createdAt: now(), updatedAt: now(), build: JSON.stringify(build) });
  const runId = `run_${sid}`;
  await insertRow("runs", { id: runId, workspaceId: ws, sessionId: sid, status: "running", mode: "live", snapshot: "{}", createdAt: now() });
  const tc: ToolContext = { ctx: owner, agentId: aid, runId, sessionId: sid, skills: [], activated: new Map(), labels: new Map(), approvalPolicy: new Map(), idempotent: new Map(), depth: 0, chain: [aid], mcpServers: [], mcpConnections: [], build };
  tc.effectiveCfg = await withPlanSkills(owner, BM.withBuildFlags(await resolveKumiConfig(owner, await resource(owner, aid, "agent")), "plan", owner.role), build);
  const tools = await compileTools(tc);
  const inv: ToolInvocation = { invocationId: "i", operationId: tc.runId, turnId: "t", getMemo: async () => undefined, setMemo: async () => {} };
  const call = async (name: string, params: unknown) => {
    const tool = tools.find((t) => t.name === name);
    assert.ok(tool, "应编译出 " + name);
    const r = await tool!.execute("c", params as never, () => {}, tc, inv, BACKGROUND_CONTEXT);
    const text = String((r.content as { text: string }[]).map((b) => b.text).join("\n"));
    return { isError: !!(r as { isError?: boolean }).isError, text, json: (() => { try { return JSON.parse(text.slice(text.indexOf("{"))); } catch { return null; } })() };
  };
  return { sid, tc, tools, call };
}

/** 建一份企划（REST），返回 id 与 rev */
async function newPlan(intake: Record<string, unknown> = {}) {
  const r = await app.request("/plans", "POST", { name: `企划 ${++n}`, initial: { intake: { language: "zh", ...intake } } });
  assert.equal(r.status, 201, r.text);
  return r.body as { id: string; draftRev: number };
}
const getPlan = async (id: string) => (await app.request(`/plans/${id}`)).body;

/** 用会话里的 AI 交候选再由人全部采用，把一幕写进定稿 */
async function adoptVia(id: string, act: string, objects: unknown[]) {
  const r = await planRun(id);
  const read = await r.call("module_read", { id });
  const e = await r.call("module_edit", { id, baseRev: read.json.rev, label: `写${act}`, change: { act, objects } });
  assert.equal(e.isError, false, e.text);
  const a = await app.request(`/plans/${id}/candidates/${act}/adopt`, "POST", { hash: e.json.candidate.hash });
  assert.equal(a.status, 200, a.text);
  return a.body as { rev: number };
}

// ── 纯函数 ─────────────────────────────────────────────────────────

test("requirements object protocol applies and resets", () => {
  let id = 0;
  const gen = () => `c${++id}`;
  const r = applyMessagingObjects(normalizeMessaging({}), [persona("甲"), persona("乙"), persona("丙"), card("product", ["features"]), axes, zeitgeist, copies(3)], gen);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.next.personas.map((p) => p.name), ["甲", "乙", "丙"]);
  assert.equal(r.next.copies.length, 3);
  assert.equal(r.next.coreCopyId, "c1", "第一批的第一条成为核心");
  assert.equal(r.next.copies[0].status, "adopted");
  // 同名整份替换；第 4 个新画像被拒；不认识的类型被拒
  const r2 = applyMessagingObjects(r.next, [{ ...persona("甲"), analysis: [pt("situation", "新的任务")] }, persona("丁"), { type: "proposition" }], gen);
  assert.equal(r2.errors.length, 2, JSON.stringify(r2.errors));
  assert.equal(r2.next.personas[0].analysis[0].details, "新的任务");
  // reset：清掉画像、卡片、诉求轴、时代气氛，文案池保留；replace 换掉文案池只留避免的
  const avoided = { ...r.next, copies: r.next.copies.map((c, i) => (i === 1 ? { ...c, status: "avoided" as const } : c)) };
  const r3 = applyMessagingObjects(avoided, [{ type: "reset" }, persona("戊"), { type: "copies", action: "replace", items: [{ headline: "全新文案", use: "hook" }] }], gen);
  assert.deepEqual(r3.errors, []);
  assert.deepEqual(r3.next.personas.map((p) => p.name), ["戊"]);
  assert.deepEqual(r3.next.overview, []);
  assert.deepEqual(r3.next.axes, []);
  assert.deepEqual(r3.next.copies.map((c) => c.text), ["文案2", "全新文案"]);
  assert.equal(r3.next.copies.find((c) => c.id === r3.next.coreCopyId)?.text, "全新文案");
});

test("placeholder text counts as missing", () => {
  const m = applyMessagingObjects(normalizeMessaging({}), fullMessaging(), () => "x" + Math.random()).next;
  assert.deepEqual(messagingGaps(m).map((g) => g.code), []);
  const bad = applyMessagingObjects(normalizeMessaging({}), [persona("甲", "worries"), card("goal", ["conversion", "success", "prior"])], () => "y").next;
  const gaps = messagingGaps(bad, { materialHasData: true });
  const codes = gaps.map((g) => g.code);
  assert.ok(gaps.some((g) => g.code === "persona_slots" && g.slots?.includes("worries")), "「待补充」算缺项：" + JSON.stringify(gaps));
  assert.ok(gaps.some((g) => g.code === "card_slots" && g.target === "goal" && g.slots?.includes("barrier")));
  for (const c of ["data_card_missing", "zeitgeist_missing", "axes", "benefits", "card_missing"]) assert.ok(codes.includes(c), c);
  // 竞品不够数：直接 / 间接各 ≥2、要有行业常规
  const thin = normalizeMessaging({ overview: [{ facet: "competitor", title: "c", summary: "s", points: [{ kind: "direct", bullet: "A", details: "a" }, { kind: "indirect", bullet: "B", details: "待确认" }] }] });
  const tc = messagingGaps(thin).map((g) => g.code);
  for (const c of ["competitor_direct", "competitor_indirect", "competitor_baseline"]) assert.ok(tc.includes(c), c);
  // TBD / 要確認 同样算空
  const tbd = normalizeMessaging({ personas: [{ name: "A", analysis: ["situation", "problems", "criteria", "worries", "habit"].map((k) => ({ key: k, bullet: k, details: k === "habit" ? "TBD" : k === "criteria" ? "価格は要確認" : "ok" })) }] });
  assert.deepEqual(messagingGaps(tbd).find((g) => g.code === "persona_slots")?.slots, ["criteria", "habit"]);
});

test("outline insert replace delete", () => {
  const base = applyOutlineObjects({ storyline: "", audience: [], sections: [] }, [{ type: "storyline", summary: "假设" }, section("首屏", "first-view"), section("痛点", "empathy"), section("证明", "authority")]).next;
  const r = applyOutlineObjects(base, [
    { ...section("新痛点", "empathy"), type: "replace-section", originalName: "痛点" },
    { ...section("价格", "offer"), type: "insert-section", index: 3 },
    { type: "delete-section", index: 0 },
    { ...section("收尾", "cta"), type: "insert-section", index: 3 },
  ]);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.next.sections.map((s) => s.name), ["新痛点", "证明", "价格", "收尾"]);
  const bad = applyOutlineObjects(base, [{ ...section("x"), type: "replace-section", originalName: "没有" }, { type: "delete-section", index: 9 }, { ...section("证明"), type: "insert-section", index: 0 }]);
  assert.equal(bad.errors.length, 3, JSON.stringify(bad.errors));
  const reset = applyOutlineObjects(base, [{ type: "reset" }, section("只有一块")]);
  assert.deepEqual(reset.next.sections.map((s) => s.name), ["只有一块"]);
  assert.equal(reset.next.storyline, "");
});

test("explain-source composition by chars", () => {
  const text = "轻到 200g（来源：https://example.com/a）。适合通勤。一定会喜欢。";
  const c = measureComposition(text, [
    { claim: "轻到 200g", kind: "user-material", source: "商品" },
    { claim: "适合通勤", kind: "research", source: "调研" },
  ]);
  // 计数只算字母数字：「轻到200g」6、「适合通勤」4、「一定会喜欢」5（没有 claim → 推断）；出处括号与 URL 不计
  assert.equal(Math.round(c["user-material"] * 15), 6);
  assert.equal(Math.round(c.research * 15), 4);
  assert.equal(Math.round(c.inference * 15), 5);
  assert.equal(levelOf(c), "high");
  assert.equal(levelOf({ "user-material": 0.2, research: 0.2, "earlier-step": 0, inference: 0.6 }), "low");
  assert.equal(levelOf({ "user-material": 0.3, research: 0.3, "earlier-step": 0.4, inference: 0 }), "medium");
  // 原文里找不到的 claim 按自己的字数计入
  const m = measureComposition("abc", [{ claim: "xyz", kind: "research", source: "" }]);
  assert.ok(m.research > 0 && m.inference > 0);
});

test("leave conditions", () => {
  const d = emptyDraft();
  assert.deepEqual(leaveState(d), { messaging: false, outline: false, wireframe: false });
  d.messaging.personas.push({ name: "A", analysis: [] });
  d.outline.sections = ["a", "b", "c"].map((x) => ({ name: x, purpose: "product", bullets: [], copy: { headline: x, description: x } }));
  d.wireframe.sections = [{ name: "a", html: "<section></section>" }, { name: "b", html: "<section></section>" }];
  assert.deepEqual(leaveState(d), { messaging: true, outline: true, wireframe: false }, "线框没画完不能离开");
  d.wireframe.sections.push({ name: "c", html: "<section></section>" });
  assert.equal(leaveState(d).wireframe, true);
});

// ── 服务端 ─────────────────────────────────────────────────────────

test("candidate adopt all / partial / stale-invalidated", async () => {
  const p = await newPlan();
  const r = await planRun(p.id);
  // 只开在企划搭建里的采用工具
  assert.ok(r.tools.some((t) => t.name === "module_adopt"));
  const e = await r.call("module_edit", { id: p.id, baseRev: 1, label: "写诉求设计", change: { act: "messaging", objects: fullMessaging().slice(0, 3), request: "给久站的销售做" } });
  assert.equal(e.isError, false, e.text);
  assert.equal(e.json.rev, 1, "候选不改定稿、修订号不变");
  assert.equal(await countRows("module_revisions", { assetId: p.id }), 0, "候选不记修订");
  // 同一个会话接着交：叠到同一份候选上
  const e2 = await r.call("module_edit", { id: p.id, baseRev: 1, label: "补卡片", change: { act: "messaging", objects: fullMessaging().slice(3) } });
  assert.equal(e2.isError, false, e2.text);
  const view = await getPlan(p.id);
  const cand = view.candidates.messaging;
  assert.equal(cand.hash, e2.json.candidate.hash);
  assert.equal(cand.label, "写诉求设计");
  assert.equal(cand.prompt, "给久站的销售做");
  assert.ok(cand.items.some((i: any) => i.id === "persona:久站的销售"));
  assert.ok(cand.items.some((i: any) => i.id === "copies"));
  assert.deepEqual(cand.gaps, []);
  assert.equal(view.draft.messaging.personas.length, 0, "定稿没变");
  // 逐项采用：只采用画像
  const a = await app.request(`/plans/${p.id}/candidates/messaging/adopt`, "POST", { hash: cand.hash, items: ["persona:久站的销售"] });
  assert.equal(a.status, 200, a.text);
  assert.equal(a.body.rev, 2);
  assert.deepEqual(a.body.draft.messaging.personas.map((x: any) => x.name), ["久站的销售"]);
  assert.deepEqual(a.body.draft.messaging.overview, []);
  const rev = await repo(ModuleRevisions).findOneByOrFail({ assetId: p.id, rev: 2 });
  assert.equal(rev.source, "user");
  assert.match(rev.label, /采用部分候选：写诉求设计（「给久站的销售做」）/);
  assert.equal((await app.request(`/plans/${p.id}/candidates/messaging`)).status, 404, "采用后候选清掉");
  // 审阅期间候选涉及的单元被改了：候选作废（改的是它不涉及的画像时不作废）
  const r2 = await planRun(p.id);
  const e3 = await r2.call("module_edit", { id: p.id, baseRev: 2, label: "写卡片", change: { act: "messaging", objects: fullMessaging().slice(1) } });
  assert.equal(e3.isError, false, e3.text);
  let plan = await getPlan(p.id);
  let put = await app.request(`/plans/${p.id}/draft`, "PUT", { baseRev: plan.draftRev, messaging: { ...plan.draft.messaging, personas: [{ name: "改过的", analysis: [] }] } });
  assert.equal(put.status, 200, put.text);
  assert.equal((await getPlan(p.id)).candidates.messaging.stale, false, "画像不在这份候选里");
  plan = await getPlan(p.id);
  put = await app.request(`/plans/${p.id}/draft`, "PUT", { baseRev: plan.draftRev, messaging: { ...plan.draft.messaging, overview: [{ facet: "product", title: "人写的商品卡", summary: "s", points: [] }] } });
  assert.equal(put.status, 200, put.text);
  assert.equal((await getPlan(p.id)).candidates.messaging.stale, true);
  const stale = await app.request(`/plans/${p.id}/candidates/messaging/adopt`, "POST", { hash: e3.json.candidate.hash });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.code, "candidate_stale");
  assert.equal((await app.request(`/plans/${p.id}/candidates/messaging`)).status, 404, "作废的候选删掉了");
  // 全部采用 = 候选本身
  const r3 = await planRun(p.id);
  const cur = await getPlan(p.id);
  const e4 = await r3.call("module_edit", { id: p.id, baseRev: cur.draftRev, label: "整份", change: { act: "messaging", objects: [{ type: "reset" }, ...fullMessaging()] } });
  const all = await app.request(`/plans/${p.id}/candidates/messaging/adopt`, "POST", { hash: e4.json.candidate.hash });
  assert.equal(all.status, 200, all.text);
  assert.equal(all.body.draft.messaging.personas[0].name, "久站的销售");
  assert.equal(all.body.draft.messaging.copies.length, 20);
  // 丢弃
  const e5 = await r3.call("module_edit", { id: p.id, baseRev: all.body.rev, label: "再改", change: { act: "messaging", objects: [persona("另一个")] } });
  assert.equal((await app.request(`/plans/${p.id}/candidates/messaging?hash=${e5.json.candidate.hash}`, "DELETE")).status, 200);
  assert.equal((await app.request(`/plans/${p.id}/candidates/messaging`)).status, 404);
});

test("module_adopt hash mismatch rejected", async () => {
  const p = await newPlan();
  const r = await planRun(p.id);
  const e = await r.call("module_edit", { id: p.id, baseRev: 1, label: "写诉求设计", change: { act: "messaging", objects: fullMessaging() } });
  const bad = await r.call("module_adopt", { id: p.id, act: "messaging", hash: "0000000000000000" });
  assert.equal(bad.isError, true);
  assert.match(bad.text, /candidate_hash_mismatch/);
  assert.equal((await getPlan(p.id)).draft.messaging.personas.length, 0);
  const ok = await r.call("module_adopt", { id: p.id, act: "messaging", hash: e.json.candidate.hash, items: ["persona:久站的销售", "axes"] });
  assert.equal(ok.isError, false, ok.text);
  assert.equal(ok.json.rev, 2);
  const after1 = await getPlan(p.id);
  assert.equal(after1.draft.messaging.personas.length, 1);
  assert.equal(after1.draft.messaging.axes.length, 3);
  assert.equal(after1.draft.messaging.overview.length, 0);
  const rev = await repo(ModuleRevisions).findOneByOrFail({ assetId: p.id, rev: 2 });
  assert.equal(rev.source, "ai");
  assert.equal(rev.sessionId, r.sid);
  // Agent 的采用可以撤回
  const u = await r.call("module_undo", { id: p.id });
  assert.equal(u.isError, false, u.text);
  assert.equal((await getPlan(p.id)).draft.messaging.personas.length, 0);
  // Agent 的撤回进撤回链：restoredFrom 是它撤掉的那一笔
  const undoRow = await repo(ModuleRevisions).findOneOrFail({ where: { assetId: p.id }, order: { rev: "DESC" } });
  assert.equal(Number(undoRow.restoredFrom), 2);
  // 没有候选时
  const none = await r.call("module_adopt", { id: p.id, act: "outline", hash: "1234567890abcdef" });
  assert.match(none.text, /candidate_missing/);
});

test("plan stale baseRev rejected", async () => {
  const p = await newPlan();
  const r = await planRun(p.id);
  const ok = await app.request(`/plans/${p.id}/draft`, "PUT", { baseRev: 1, intake: { notes: "补充说明", language: "zh", refs: [] } });
  assert.equal(ok.status, 200, ok.text);
  assert.equal(ok.body.rev, 2);
  const e = await r.call("module_edit", { id: p.id, baseRev: 1, label: "写", change: { act: "messaging", objects: [persona("A")] } });
  assert.equal(e.isError, true);
  assert.match(e.text, /stale_rev/);
  assert.match(e.text, /"currentRev": 2/);
  const put = await app.request(`/plans/${p.id}/draft`, "PUT", { baseRev: 1, intake: { notes: "x" } });
  assert.equal(put.status, 409);
  assert.equal(put.body.code, "stale_rev");
  // 改输入直接写（一笔可撤回的修订）
  const i = await r.call("module_edit", { id: p.id, baseRev: 2, label: "改成文章型", change: { intake: { lpType: "article" } } });
  assert.equal(i.isError, false, i.text);
  assert.equal(i.json.rev, 3);
  const d = await getPlan(p.id);
  assert.equal(d.draft.intake.lpType, "article");
  assert.equal(d.draft.intake.notes, "补充说明", "改输入只覆盖给了的字段");
  assert.equal(await countRows("module_revisions", { assetId: p.id, source: "ai" }), 1);
});

test("wireframe section validated by core", async () => {
  const p = await newPlan();
  // AI 写构成前要先采用过画像；画线框前构成要至少 3 块
  const r0 = await planRun(p.id);
  const locked = await r0.call("module_edit", { id: p.id, baseRev: 1, label: "构成", change: { act: "outline", objects: [section("首屏")] } });
  assert.match(locked.text, /plan_step_locked/);
  await adoptVia(p.id, "messaging", fullMessaging());
  const lockedWf = await r0.call("module_edit", { id: p.id, baseRev: 2, label: "线框", change: { act: "wireframe", objects: [{ type: "wf-section", name: "首屏", html: wfHtml("首屏") }] } });
  assert.match(lockedWf.text, /plan_step_locked/);
  await adoptVia(p.id, "outline", [{ type: "storyline", summary: "假设" }, section("首屏", "first-view"), section("痛点", "empathy"), section("收尾", "cta")]);
  const r = await planRun(p.id);
  const rev = (await getPlan(p.id)).draftRev;
  // 结构问题：事件属性、两个顶层、不允许的前缀、调色板类 → 整笔不生效，列出区块与规则
  const bad = await r.call("module_edit", { id: p.id, baseRev: rev, label: "线框", change: { act: "wireframe", objects: [{ type: "wf-section", name: "首屏", html: `<section data-pt-type="section"><button onclick="x()">买</button></section>` }, { type: "wf-section", name: "痛点", html: `<div>a</div><section></section>` }, { type: "wf-section", name: "收尾", html: `<section data-pt-type="section"><p data-pt-type="text" class="text-gray-500 lg:flex">x</p></section>` }] } });
  assert.equal(bad.isError, true);
  assert.match(bad.text, /invalid_wireframe/);
  for (const rule of ["SCRIPT_FORBIDDEN", "ONE_SECTION", "VARIANT_FORBIDDEN", "NATIVE_PALETTE"]) assert.match(bad.text, new RegExp(rule));
  // 名字必须是构成里的
  const off = await r.call("module_edit", { id: p.id, baseRev: rev, label: "线框", change: { act: "wireframe", objects: [{ type: "wf-section", name: "不存在的块", html: wfHtml("x") }] } });
  assert.match(off.text, /invalid_objects/);
  // 合格的：sm: 改成 md:、只有文字的元素补 text，不写 id
  const good = await r.call("module_edit", { id: p.id, baseRev: rev, label: "线框", change: { act: "wireframe", objects: ["收尾", "首屏", "痛点"].map((x) => ({ type: "wf-section", name: x, html: wfHtml(x) })) } });
  assert.equal(good.isError, false, good.text);
  const cand = (await app.request(`/plans/${p.id}/candidates/wireframe`)).body;
  assert.deepEqual(cand.content.sections.map((s: any) => s.name), ["首屏", "痛点", "收尾"], "按构成的顺序");
  assert.match(cand.content.sections[0].html, /md:flex-row/);
  assert.doesNotMatch(cand.content.sections[0].html, /sm:/);
  assert.match(cand.content.sections[0].html, /<h2 class="text-ink" data-pt-type="text">/);
  assert.doesNotMatch(cand.content.sections[0].html, /data-pt-id/);
  const a = await app.request(`/plans/${p.id}/candidates/wireframe/adopt`, "POST", { hash: cand.hash });
  assert.equal(a.status, 200, a.text);
  const done = await getPlan(p.id);
  assert.deepEqual(done.leave, { messaging: true, outline: true, wireframe: true });
  // 构成里确认过的标题没逐字出现在线框块里：不拦，记成缺项让 AI 补
  const lost = done.gaps.wireframe.filter((g: any) => g.code === "wf_copy_missing");
  assert.deepEqual(lost.map((g: any) => g.target), ["首屏", "痛点", "收尾"]);
  assert.deepEqual(lost[0].slots, ["headline"]);
  assert.equal(done.stage, "wireframe");
  // 编辑器手改同样校验
  const put = await app.request(`/plans/${p.id}/draft`, "PUT", { baseRev: done.draftRev, wireframe: { sections: [{ name: "首屏", html: `<section style="color:red"></section>` }] } });
  assert.equal(put.status, 400);
  assert.equal(put.body.code, "invalid_wireframe");
  // 整页 = 公共骨架 + 各块
  const html = (await app.request(`/plans/${p.id}/wireframe-html`)).body.html;
  assert.match(html, /<meta name="lpx-format" content="4">/);
  assert.match(html, /--color-ink:/);
  assert.match(html, /<html lang="zh-CN">/);
});

test("outline audience object: traffic only with measured data; compiled wireframe render; team method title", async () => {
  // 素材里没有实测数据：冷 / 热比例丢掉
  const p = await newPlan();
  await adoptVia(p.id, "messaging", fullMessaging());
  const aud = { type: "audience", items: [{ name: "冷流量新客", analysis: [{ bullet: "从哪来", details: "信息流" }], traffic: { cold: 70, warm: 30, source: "编的" } }] };
  const r = await planRun(p.id);
  const e = await r.call("module_edit", { id: p.id, baseRev: (await getPlan(p.id)).draftRev, label: "构成", change: { act: "outline", objects: [{ type: "storyline", summary: "假设" }, aud, section("首屏", "first-view"), section("痛点", "empathy"), section("收尾", "cta")] } });
  assert.equal(e.isError, false, e.text);
  const cand = (await app.request(`/plans/${p.id}/candidates/outline`)).body;
  assert.equal(cand.content.audience[0].name, "冷流量新客");
  assert.equal(cand.content.audience[0].traffic, undefined);
  assert.ok(cand.items.some((i: any) => i.id === "audience" && i.op === "add"));
  // 逐项：拒绝受众分析，其余采用
  const a = await app.request(`/plans/${p.id}/candidates/outline/adopt`, "POST", { hash: cand.hash, items: cand.items.map((i: any) => i.id).filter((x: string) => x !== "audience") });
  assert.equal(a.status, 200, a.text);
  assert.deepEqual(a.body.draft.outline.audience, []);
  assert.equal(a.body.draft.outline.sections.length, 3);
  // reset 不清受众分析（人改过的是下一轮的基线）
  const { applyOutlineObjects: ap } = await import("../shared/plans/ops.ts");
  const kept = ap({ storyline: "x", audience: [{ name: "A", analysis: [] }], sections: [] }, [{ type: "reset" }]).next;
  assert.deepEqual(kept.audience.map((g) => g.name), ["A"]);
  // 素材里有实测数据：比例留下（合计 100）
  const q = await newPlan({ notes: "上月 CVR 3.2%，n=1200 的问卷：72% 是冷流量" });
  await adoptVia(q.id, "messaging", [...fullMessaging(), card("data", ["d1"])]);
  const r2 = await planRun(q.id);
  const e2 = await r2.call("module_edit", { id: q.id, baseRev: (await getPlan(q.id)).draftRev, label: "构成", change: { act: "outline", objects: [{ ...aud, items: [{ ...aud.items[0], traffic: { cold: 72, warm: 28, source: "问卷 n=1200" } }] }, section("首屏", "first-view"), section("痛点", "empathy"), section("收尾", "cta")] } });
  assert.equal(e2.isError, false, e2.text);
  const c2 = (await app.request(`/plans/${q.id}/candidates/outline`)).body;
  assert.deepEqual(c2.content.audience[0].traffic, { cold: 72, warm: 28, source: "问卷 n=1200" });
  // 线框编译：导出用的单文件（Tailwind 已编译、没有 text/tailwindcss）+ 画布样式（含提案里的块）+ 画布附加样式
  await app.request(`/plans/${q.id}/candidates/outline/adopt`, "POST", { hash: c2.hash });
  await adoptVia(q.id, "wireframe", ["首屏", "痛点", "收尾"].map((x) => ({ type: "wf-section", name: x, html: wfHtml(x) })));
  const r3 = await planRun(q.id);
  const extraHtml = `<section data-pt-type="section" class="py-24"><h2 class="text-ink-soft">痛点</h2></section>`;
  const e3 = await r3.call("module_edit", { id: q.id, baseRev: (await getPlan(q.id)).draftRev, label: "线框", change: { act: "wireframe", objects: [{ type: "replace-wf-section", name: "痛点", html: extraHtml }] } });
  assert.equal(e3.isError, false, e3.text);
  const comp = (await app.request(`/plans/${q.id}/wireframe-html?compiled=1`)).body;
  assert.doesNotMatch(comp.html, /text\/tailwindcss/);
  assert.match(comp.html, /<style>/);
  assert.match(comp.html, /首屏/);
  assert.doesNotMatch(comp.html, /py-24/, "导出的是定稿，不含提案");
  assert.match(comp.css, /\.py-10/);
  assert.match(comp.css, /\.py-24/, "画布样式也覆盖提案里的块");
  assert.match(comp.canvasCss, /data-pt-placeholder/);
  assert.match(comp.bodyClass, /font-sans/);
  // 团队的方法读不到时标 missing
  const put = await app.request(`/plans/${q.id}/draft`, "PUT", { baseRev: (await getPlan(q.id)).draftRev, intake: { ...(await getPlan(q.id)).draft.intake, methodology: "object:not_there" } });
  assert.equal(put.status, 200, put.text);
  assert.deepEqual((await getPlan(q.id)).teamMethod, { title: "", missing: true });
  // 编辑器手改同样：素材里没有实测数据时 PUT 进来的冷热比例不收
  const pd = await getPlan(p.id);
  const put2 = await app.request(`/plans/${p.id}/draft`, "PUT", { baseRev: pd.draftRev, outline: { ...pd.draft.outline, audience: [{ name: "新客", analysis: [], traffic: { cold: 60, warm: 40, source: "编的" } }] } });
  assert.equal(put2.status, 200, put2.text);
  assert.equal(put2.body.draft.outline.audience[0].traffic, undefined);
  assert.equal((await getPlan(p.id)).teamMethod, null);
});

test("outdated digest includes referenced object content and brief", async () => {
  // 引用一条本体里的背景记录（团队原则）
  const p = await newPlan({ refs: [{ kind: "object", id: env.oldOid, type: "strategy", title: "Meta 花费占比", slot: "reference", note: "预算原则" }] });
  const read = await (await planRun(p.id)).call("module_read", { id: p.id });
  assert.match(read.json.content.materials, /Meta 花费占比不超过 60%/, "引用的内容现取给 AI");
  await adoptVia(p.id, "messaging", fullMessaging());
  await adoptVia(p.id, "outline", [{ type: "storyline", summary: "假设" }, section("首屏", "first-view"), section("痛点", "empathy"), section("收尾", "cta")]);
  await adoptVia(p.id, "wireframe", ["首屏", "痛点", "收尾"].map((x) => ({ type: "wf-section", name: x, html: wfHtml(x) })));
  const outdated = async () => (await app.request(`/plans/${p.id}/outdated`)).body;
  assert.deepEqual(await outdated(), { outline: false, wireframe: false });
  // 只追加没采用的候选文案：简报不变，下游不过时
  let d = await getPlan(p.id);
  const m = d.draft.messaging;
  let put = await app.request(`/plans/${p.id}/draft`, "PUT", { baseRev: d.draftRev, messaging: { ...m, copies: [...m.copies, { id: "extra1", text: "新候选", status: "candidate" }] } });
  assert.equal(put.status, 200, put.text);
  assert.deepEqual(await outdated(), { outline: false, wireframe: false });
  // 只改诉求假设（storyline）：线框不过时
  d = await getPlan(p.id);
  put = await app.request(`/plans/${p.id}/draft`, "PUT", { baseRev: d.draftRev, outline: { ...d.draft.outline, storyline: "改过的假设" } });
  assert.deepEqual(await outdated(), { outline: false, wireframe: false });
  // 换核心文案：简报变了 → 构成与线框都过时
  d = await getPlan(p.id);
  put = await app.request(`/plans/${p.id}/draft`, "PUT", { baseRev: d.draftRev, messaging: { ...d.draft.messaging, coreCopyId: d.draft.messaging.copies[5].id } });
  assert.deepEqual(await outdated(), { outline: true, wireframe: true });
  // 换回来：又不过时
  d = await getPlan(p.id);
  put = await app.request(`/plans/${p.id}/draft`, "PUT", { baseRev: d.draftRev, messaging: { ...d.draft.messaging, coreCopyId: m.coreCopyId } });
  assert.deepEqual(await outdated(), { outline: false, wireframe: false });
  // 改构成的一块：线框过时，构成不过时
  d = await getPlan(p.id);
  const secs = d.draft.outline.sections.map((s: any, i: number) => (i === 1 ? { ...s, copy: { ...s.copy, headline: "改过的标题" } } : s));
  put = await app.request(`/plans/${p.id}/draft`, "PUT", { baseRev: d.draftRev, outline: { ...d.draft.outline, sections: secs } });
  assert.deepEqual(await outdated(), { outline: false, wireframe: true });
  // 引用的本体对象内容变了：构成过时
  const irt = await loadInstanceRuntime(ws);
  await updateObject({ ...owner, trusted: false }, irt, env.oldOid, { principle: "Meta 花费占比不超过 50%" });
  assert.deepEqual(await outdated(), { outline: true, wireframe: true });
  // 候选在审阅期间输入变了也作废：给构成交一份候选，再改引用内容
  const r = await planRun(p.id);
  d = await getPlan(p.id);
  const e = await r.call("module_edit", { id: p.id, baseRev: d.draftRev, label: "重写构成", change: { act: "outline", objects: [section("新块")] } });
  assert.equal(e.isError, false, e.text);
  await updateObject({ ...owner, trusted: false }, irt, env.oldOid, { principle: "Meta 花费占比不超过 40%" });
  const st = await app.request(`/plans/${p.id}/candidates/outline/adopt`, "POST", { hash: e.json.candidate.hash });
  assert.equal(st.body.code, "candidate_stale");
});

// ── 一次性能力（后台任务） ─────────────────────────────────────────

type Call = { system: string; user: string; source: string; sourceRef: string | null };
let calls: Call[] = [];
let reply: (c: Call) => string = () => "";
_setCompleteOnceForTests(async (_ctx, p, o) => {
  const c = { system: p.system, user: typeof p.user === "string" ? p.user : "", source: o.source, sourceRef: o.sourceRef };
  calls.push(c);
  return reply(c);
});
const tick = async () => {
  await _tickSchedulerOnce(Date.now() + 1000);
};
async function runAi(id: string, op: string, body: unknown) {
  const s = await app.request(`/plans/${id}/ai/${op}`, "POST", body);
  assert.equal(s.status, 202, s.text);
  await tick();
  const t = await app.request(`/plans/${id}/ai/${s.body.id}`);
  assert.equal(t.status, 200, t.text);
  return t.body;
}
const copyReply = (prefix: string) => "```json\n" + JSON.stringify(Array.from({ length: 20 }, (_, i) => ({ headline: `${prefix}${i + 1}`, subhead: "副", reference: i < 4 ? "金标准" : "", use: ["hook", "explore", "emotion", "logic", "trust", "compare", "reassure", "convert"][i % 8] }))) + "\n```";

test("one-shot jobs resumable and metered", async () => {
  const p = await newPlan();
  // 没有画像时不写文案
  assert.equal((await app.request(`/plans/${p.id}/ai/copies`, "POST", {})).body.code, "plan_step_locked");
  await adoptVia(p.id, "messaging", fullMessaging().slice(0, -1));
  calls = [];
  reply = () => copyReply("批次");
  const t = await runAi(p.id, "copies", { direction: "更口语" });
  assert.equal(t.status, "done", JSON.stringify(t));
  assert.equal(t.result.added.length, 20);
  assert.deepEqual(t.result.gaps, []);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].source, "plan_ai", "计量来源");
  assert.equal(calls[0].sourceRef, p.id);
  assert.match(calls[0].user, /更口语/);
  assert.match(calls[0].user, /Value proposition — catch copies/, "规则取自内置技能");
  let d = await getPlan(p.id);
  assert.equal(d.draft.messaging.copies.length, 20);
  assert.equal(d.draft.messaging.coreCopyId, d.draft.messaging.copies[0].id, "第一批第一条成为核心");
  const last = await repo(ModuleRevisions).findOne({ where: { assetId: p.id }, order: { rev: "DESC" } });
  assert.match(last!.label, /AI 再写了一批文案（方向：更口语）/);
  // 可续：生成好的内容已存进任务（节点挂在写入前）→ 重跑不再调模型、不重复追加
  calls = [];
  const s = await app.request(`/plans/${p.id}/ai/copies`, "POST", {});
  const job = await repo(ScheduledJobs).findOneByOrFail({ kind: O.PLAN_AI_JOB, key: s.body.id });
  const payload = JSON.parse(job.payload);
  payload.stash = { items: [{ id: "stash-1", headline: "续跑的文案一", use: "hook" }, { id: "stash-2", headline: "续跑的文案二", use: "logic" }] };
  await repo(ScheduledJobs).update({ id: job.id }, { payload: JSON.stringify(payload) });
  await tick();
  assert.equal(calls.length, 0, "重跑不再调模型");
  d = await getPlan(p.id);
  assert.equal(d.draft.messaging.copies.filter((c: any) => c.id.startsWith("stash-")).length, 2);
  // 再被认领一次（把状态改回进行中）也不会重复追加
  const again = JSON.parse((await repo(ScheduledJobs).findOneByOrFail({ id: job.id })).payload);
  again.task.status = "running";
  await repo(ScheduledJobs).update({ id: job.id }, { payload: JSON.stringify(again), nextRunAt: 0 } as never);
  await tick();
  assert.equal((await getPlan(p.id)).draft.messaging.copies.length, 22);
  // 只给发起人看
  const other = await app.addMember("editor");
  assert.equal((await app.request(`/plans/${p.id}/ai/${s.body.id}`, "GET", undefined, other)).status, 404);
  // 离开再回来：GET /plans/:id/ai 列出这个人在这份企划上的任务（新的在前，带发起时的输入）
  const mine = (await app.request(`/plans/${p.id}/ai`)).body.tasks;
  assert.ok(mine.length >= 2, JSON.stringify(mine));
  assert.ok(mine.some((x: any) => x.task.id === s.body.id && x.task.status === "done"));
  assert.ok(mine.some((x: any) => x.task.op === "copies" && x.input.direction === "更口语"));
  assert.ok(mine[0].task.startedAt >= mine[mine.length - 1].task.startedAt);
  assert.equal((await app.request(`/plans/${p.id}/ai`, "GET", undefined, other)).status, 404, "看不到企划的人列不出");
  // 补用途
  d = await getPlan(p.id);
  const untagged = d.draft.messaging.copies.map((c: any, i: number) => (i < 2 ? { id: c.id, text: c.text, status: c.status } : c));
  await app.request(`/plans/${p.id}/draft`, "PUT", { baseRev: d.draftRev, messaging: { ...d.draft.messaging, copies: untagged } });
  reply = () => '```json\n["trust","convert"]\n```';
  const cl = await runAi(p.id, "classify", {});
  assert.equal(cl.result.tagged, 2);
  assert.deepEqual((await getPlan(p.id)).draft.messaging.copies.slice(0, 2).map((c: any) => c.use), ["trust", "convert"]);
  // 没有模型：任务失败并说明
  _setCompleteOnceForTests(async () => {
    throw Object.assign(new Error("demo"), { skip: true });
  });
  const nm = await runAi(p.id, "sim", { act: "messaging", question: "你会买吗？" });
  assert.equal(nm.status, "failed");
  assert.equal(nm.code, "no_model");
  _setCompleteOnceForTests(async (_ctx, pp, o) => {
    const c = { system: pp.system, user: typeof pp.user === "string" ? pp.user : "", source: o.source, sourceRef: o.sourceRef };
    calls.push(c);
    return reply(c);
  });
});

test("refine variants apply once and not over others' edits", async () => {
  const p = await newPlan();
  await adoptVia(p.id, "messaging", fullMessaging());
  reply = () => ["A", "B", "C"].map((v) => "```json\n" + JSON.stringify({ ...persona("久站的销售"), analysis: [pt("situation", `版本${v}`), ...["problems", "criteria", "worries", "habit"].map((k) => pt(k))] }) + "\n```").join("\n");
  const t = await runAi(p.id, "refine", { target: { kind: "persona", name: "久站的销售" }, instruction: "更具体", versions: 3 });
  assert.equal(t.status, "done", JSON.stringify(t));
  assert.equal(t.result.variants.length, 3);
  assert.equal((await getPlan(p.id)).draft.messaging.personas[0].analysis[0].details.startsWith("situation"), true, "只出结果，不写定稿");
  const ap = await app.request(`/plans/${p.id}/ai/${t.id}/apply`, "POST", { variant: 1 });
  assert.equal(ap.status, 200, ap.text);
  assert.equal(ap.body.draft.messaging.personas[0].analysis[0].details, "版本B");
  assert.equal((await app.request(`/plans/${p.id}/ai/${t.id}/apply`, "POST", { variant: 0 })).body.code, "plan_ai_applied");
  // 发起后那一项被别处改过：不覆盖
  const t2 = await runAi(p.id, "refine", { target: { kind: "persona", name: "久站的销售" }, instruction: "再改", versions: 1 });
  const d = await getPlan(p.id);
  await app.request(`/plans/${p.id}/draft`, "PUT", { baseRev: d.draftRev, messaging: { ...d.draft.messaging, personas: [{ ...d.draft.messaging.personas[0], analysis: [pt("situation", "人改的")] }] } });
  assert.equal((await app.request(`/plans/${p.id}/ai/${t2.id}/apply`, "POST", { variant: 0 })).body.code, "plan_item_changed");
  // 改写：读用户指定的网页（读不到时如实说明、不引用）
  reply = (c) => (c.system.startsWith("You rewrite") ? "```text\n改写后的任务\n```" : "");
  const cur = await getPlan(p.id);
  const rw = await runAi(p.id, "rewrite", { act: "messaging", path: "/messaging/personas/0/analysis/0/details", text: cur.draft.messaging.personas[0].analysis[0].details, instruction: "换个说法", url: "http://127.0.0.1:9/nothing" });
  assert.equal(rw.status, "done", JSON.stringify(rw));
  assert.equal(rw.result.pageRead, false);
  assert.match(calls[calls.length - 1].user, /could not be read/);
  const ra = await app.request(`/plans/${p.id}/ai/${rw.id}/apply`, "POST", {});
  assert.equal(ra.status, 200, ra.text);
  assert.equal(ra.body.draft.messaging.personas[0].analysis[0].details, "改写后的任务");
  // 选中的文字已经变了：不发起
  assert.equal((await app.request(`/plans/${p.id}/ai/rewrite`, "POST", { act: "messaging", path: "/messaging/personas/0/analysis/0/details", text: "旧的", instruction: "x" })).body.code, "plan_item_changed");
});

test("explain-source job measures composition on the text", async () => {
  const p = await newPlan({ refs: [{ kind: "object", id: env.oldOid, type: "strategy", title: "预算原则", slot: "reference" }], notes: "主打轻" });
  await adoptVia(p.id, "messaging", fullMessaging());
  const text = "轻到 200g。适合通勤。";
  reply = () => "```json\n" + JSON.stringify({ reason: "大部分有依据", claims: [{ claim: "轻到 200g", kind: "user-material", source: "补充说明", ref: "notes" }, { claim: "适合通勤", kind: "research", source: "调研", url: "https://example.com/z" }, { claim: "伪造", kind: "user-material", ref: "r99", source: "x" }] }) + "\n```";
  const t = await runAi(p.id, "explain", { act: "messaging", text, label: "任务" });
  assert.equal(t.status, "done", JSON.stringify(t));
  assert.equal(t.result.level, "high");
  assert.equal(t.result.claims[0].ref, "notes");
  assert.equal(t.result.claims[2].ref, undefined, "素材里没有的 ref 不收");
  assert.equal(t.result.refs.r1.id, env.oldOid);
  // 「轻到200g」6 字 + 原文里找不到的「伪造」按自己的 2 字计入；「适合通勤」4 字
  assert.ok(Math.abs(t.result.composition["user-material"] - 8 / 12) < 1e-9, JSON.stringify(t.result.composition));
  assert.match(calls[calls.length - 1].user, /ref: r1/);
});

test("sim stance strict format", async () => {
  const p = await newPlan();
  await adoptVia(p.id, "messaging", fullMessaging());
  reply = () => "我不会买：页面没说价格。";
  const def = await runAi(p.id, "sim", { act: "messaging", question: "你会买吗？" });
  assert.equal(def.status, "done");
  assert.equal(def.result.answer, "我不会买：页面没说价格。");
  assert.equal(def.result.persona, "久站的销售");
  assert.equal(def.result.stance, "default");
  assert.doesNotMatch(calls[calls.length - 1].system, /STRICT REVIEW MODE/);
  assert.match(calls[calls.length - 1].user, /<you-are>久站的销售<\/you-are>/);
  assert.match(calls[calls.length - 1].user, /<artifact act="messaging">/);
  const strict = await runAi(p.id, "sim", { act: "messaging", question: "你会买吗？", stance: "strict", persona: "不存在的人" });
  assert.equal(strict.result.stance, "strict");
  assert.match(calls[calls.length - 1].system, /STRICT REVIEW MODE/);
  assert.match(calls[calls.length - 1].system, /up to THREE concrete things/);
  assert.match(calls[calls.length - 1].system, /change your mind/);
});

test("save-to-ontology creates context record", async () => {
  const p = await newPlan();
  await adoptVia(p.id, "messaging", fullMessaging());
  const r = await app.request(`/plans/${p.id}/save-context`, "POST", { kind: "persona", name: "久站的销售" });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.inserted.length, 1);
  const rows = (await repo(OntoObjects).find({ where: { workspaceId: ws, type: "market_insight" } })).filter((x) => x.deletedAt == null);
  assert.equal(rows.length, 1, "第一次存时按模板建「市场与受众洞察」这一类");
  assert.match(JSON.stringify(rows[0]), /久站的销售/);
  assert.match(JSON.stringify(rows[0]), /企划「/);
  const c = await app.request(`/plans/${p.id}/save-context`, "POST", { kind: "card", facet: "competitor" });
  assert.equal(c.status, 200, c.text);
  assert.equal(c.body.inserted.length, 5, "竞品每个一条（含行业常规）");
  // 同一份企划再存一次：改写已有的那几条，不重复记
  const again = await app.request(`/plans/${p.id}/save-context`, "POST", { kind: "persona", name: "久站的销售" });
  assert.equal(again.status, 200, again.text);
  assert.deepEqual(again.body.inserted, []);
  assert.deepEqual(again.body.updated, r.body.inserted);
  assert.equal((await repo(OntoObjects).find({ where: { workspaceId: ws, type: "market_insight" } })).filter((x) => x.deletedAt == null).length, 6);
  // 按企划 id 认：企划改了名（来源文字变了）再存，仍改写同一条
  await app.request(`/assets/${p.id}`, "PATCH", { name: "改过名的企划" });
  const renamed = await app.request(`/plans/${p.id}/save-context`, "POST", { kind: "persona", name: "久站的销售" }, { headers: { "x-locale": "en" } });
  assert.deepEqual(renamed.body.inserted, []);
  assert.deepEqual(renamed.body.updated, r.body.inserted);
  // 别的企划存同一个画像：另记一条
  const other = await newPlan();
  await adoptVia(other.id, "messaging", fullMessaging());
  assert.equal((await app.request(`/plans/${other.id}/save-context`, "POST", { kind: "persona", name: "久站的销售" })).body.inserted.length, 1);
  assert.equal((await app.request(`/plans/${p.id}/save-context`, "POST", { kind: "card", facet: "data" })).body.code, "plan_item_missing");
});

test("plan basics, list stage and permissions", async () => {
  const p = await newPlan();
  assert.equal((await app.request(`/plans/${p.id}/basics`)).body.basics, null);
  await adoptVia(p.id, "messaging", fullMessaging());
  const b = (await app.request(`/plans/${p.id}/basics`)).body.basics;
  assert.match(b.text, /#### Personas/);
  assert.match(b.text, /example\.com/);
  assert.doesNotMatch(b.text, /https:\/\//, "出处只写域名");
  assert.doesNotMatch(b.text, /Value proposition/, "只有 01 前提信息");
  const list = (await app.request("/plans")).body.plans;
  assert.equal(list.find((x: any) => x.id === p.id).stage, "messaging");
  assert.ok(list.find((x: any) => x.id === p.id).ownerName, "列表带所有者名字");
  // 新建页的跨类型搜索：没有本体时返回空（不报错），空搜索词也是空
  assert.deepEqual((await app.request("/plans/sources?q=")).body.objects, []);
  // 发布过的本体里的对象（背景记录）按名字搜得到；一个字不搜；别人看不到的本体搜不到
  const { insertObject } = await import("../server/ontology/objects.ts");
  const irt = await loadInstanceRuntime(ws);
  const rec = await insertObject({ ...owner, trusted: false }, irt, "strategy", { principle: "新品首发只投老客", area: "budget", source: "对话录入" });
  const found = (await app.request(`/plans/sources?q=${encodeURIComponent("新品首发只投老客")}`)).body.objects;
  assert.ok(found.some((o: any) => o.oid === String(rec.object._oid) && o.type === "strategy" && o.mode === "stored"), JSON.stringify(found));
  assert.deepEqual((await app.request(`/plans/sources?q=${encodeURIComponent("新")}`)).body.objects, [], "一个字不搜");
  // 企划默认私有：别人看不到
  const other = await app.addMember("editor");
  assert.equal((await app.request(`/plans/${p.id}`, "GET", undefined, other)).status, 404);
  // 复制：整份内容、不带交接
  const copy = await app.request("/plans", "POST", { copyFrom: p.id });
  assert.equal(copy.status, 201, copy.text);
  assert.equal(copy.body.draft.messaging.personas.length, 1);
  assert.match(copy.body.name, /副本/);
  // 修订列表与回到某一笔之前
  const revs = (await app.request(`/plans/${p.id}/revisions`)).body.revisions;
  assert.ok(revs.length >= 1);
  const d = await getPlan(p.id);
  const back = await app.request(`/plans/${p.id}/revisions/${revs[0].rev}/restore`, "POST", { baseRev: d.draftRev });
  assert.equal(back.status, 200, back.text);
  assert.equal(back.body.draft.messaging.personas.length, 0);
  // 修订记录里的「回到这一笔之前」当普通改动记（不进撤回链）；⌘Z / ⌘⇧Z（chain）发起的才记 restoredFrom
  const revs2 = (await app.request(`/plans/${p.id}/revisions`)).body.revisions;
  assert.equal(revs2[0].restoredFrom, null);
  const d2 = await getPlan(p.id);
  const undo = await app.request(`/plans/${p.id}/revisions/${revs2[0].rev}/restore`, "POST", { baseRev: d2.draftRev, chain: true });
  assert.equal(undo.status, 200, undo.text);
  assert.equal(undo.body.draft.messaging.personas.length, 1, "撤掉了那次回退");
  const revs3 = (await app.request(`/plans/${p.id}/revisions`)).body.revisions;
  assert.equal(revs3[0].restoredFrom, revs2[0].rev);
  // 方法预设按语言
  const en = await app.request("/plans/methodologies", "GET", undefined, { headers: { "x-locale": "en" } });
  assert.equal(en.body.presets.length, 16);
  assert.equal(en.body.presets.find((x: any) => x.slug === "btob-saas").id, "preset:btob-saas");
});

test("rewrite only touches copy fields", async () => {
  const p = await newPlan();
  await adoptVia(p.id, "messaging", fullMessaging());
  await adoptVia(p.id, "outline", [{ type: "storyline", summary: "假设" }, section("首屏", "first-view"), section("痛点", "empathy"), section("收尾", "cta")]);
  const d = await getPlan(p.id);
  const bad = async (body: Record<string, unknown>) => (await app.request(`/plans/${p.id}/ai/rewrite`, "POST", { instruction: "改", ...body })).body.code;
  // 结构字段一律不行：名字、摘要、状态、id、栏位 key
  assert.equal(await bad({ act: "messaging", path: "/messaging/personas/0/name", text: "久站的销售" }), "plan_path_not_editable");
  assert.equal(await bad({ act: "outline", path: "/outline/inputDigest", text: d.draft.outline.inputDigest }), "plan_path_not_editable");
  assert.equal(await bad({ act: "messaging", path: "/messaging/copies/0/status", text: "adopted" }), "plan_path_not_editable");
  assert.equal(await bad({ act: "messaging", path: "/messaging/personas/0/analysis/0/key", text: "situation" }), "plan_path_not_editable");
  assert.equal(await bad({ act: "outline", path: "/outline/sections/0/name", text: "首屏" }), "plan_path_not_editable");
  // 线框整块 HTML 不走改写
  assert.equal(await bad({ act: "wireframe", path: "/wireframe/sections/0/html", text: "x" }), "invalid_input");
  // 文案字段可以：区块完稿文案、诉求假设；写完那一幕整份归一
  reply = (c) => (c.system.startsWith("You rewrite") ? "```text\n" + "很长".repeat(400) + "\n```" : "");
  const t = await runAi(p.id, "rewrite", { act: "outline", path: "/outline/sections/0/copy/headline", text: "首屏 标题", instruction: "写长一点" });
  assert.equal(t.status, "done", JSON.stringify(t));
  const ap = await app.request(`/plans/${p.id}/ai/${t.id}/apply`, "POST", {});
  assert.equal(ap.status, 200, ap.text);
  assert.equal(ap.body.draft.outline.sections[0].copy.headline.length, 300, "归一时按上限截断");
  assert.equal(ap.body.draft.outline.inputDigest, d.draft.outline.inputDigest, "过时摘要不受影响");
  // 区块要点的详情也能改（要点是对象：指到它的 details / point / bullet）
  assert.equal(O.rewritablePath("/outline/sections/0/bullets/1/details"), true);
  assert.equal(O.rewritablePath("/outline/sections/0/bullets/1"), false);
  reply = (c) => (c.system.startsWith("You rewrite") ? "```text\n新的假设\n```" : "");
  const s = await runAi(p.id, "rewrite", { act: "outline", path: "/outline/storyline", text: "假设", instruction: "换个说法" });
  assert.equal((await app.request(`/plans/${p.id}/ai/${s.id}/apply`, "POST", {})).body.draft.outline.storyline, "新的假设");
});

test("re-run reuses the stored model reply", async () => {
  const p = await newPlan();
  await adoptVia(p.id, "messaging", fullMessaging());
  calls = [];
  const s = await app.request(`/plans/${p.id}/ai/sim`, "POST", { act: "messaging", question: "你会买吗？" });
  const job = await repo(ScheduledJobs).findOneByOrFail({ kind: O.PLAN_AI_JOB, key: s.body.id });
  const payload = JSON.parse(job.payload);
  payload.stash = { raw: { sim: "上一个节点已经拿到的回答" } };
  await repo(ScheduledJobs).update({ id: job.id }, { payload: JSON.stringify(payload) });
  await tick();
  assert.equal(calls.length, 0, "重跑不再调模型");
  assert.equal((await app.request(`/plans/${p.id}/ai/${s.body.id}`)).body.result.answer, "上一个节点已经拿到的回答");
});

test("messaging candidate survives copy changes during review", async () => {
  const p = await newPlan();
  await adoptVia(p.id, "messaging", fullMessaging());
  const r = await planRun(p.id);
  const d0 = await getPlan(p.id);
  const e = await r.call("module_edit", { id: p.id, baseRev: d0.draftRev, label: "改画像", change: { act: "messaging", objects: [{ ...persona("久站的销售"), analysis: [pt("situation", "新的任务"), ...["problems", "criteria", "worries", "habit"].map((k) => pt(k))] }] } });
  assert.equal(e.isError, false, e.text);
  assert.deepEqual(e.json.candidate.items.map((i: any) => i.id), ["persona:久站的销售"]);
  // 审阅期间：用户标了文案（避免第 3 条），又让 AI 再写了一批
  const d1 = await getPlan(p.id);
  await app.request(`/plans/${p.id}/draft`, "PUT", { baseRev: d1.draftRev, messaging: { ...d1.draft.messaging, copies: d1.draft.messaging.copies.map((c: any, i: number) => (i === 2 ? { ...c, status: "avoided" } : c)) } });
  reply = () => copyReply("审阅中");
  const job = await runAi(p.id, "copies", {});
  assert.equal(job.status, "done", JSON.stringify(job));
  const mid = await getPlan(p.id);
  assert.equal(mid.candidates.messaging.stale, false, "画像候选没作废");
  assert.deepEqual(mid.candidates.messaging.items.map((i: any) => i.id), ["persona:久站的销售"], "只列它涉及的单元");
  const a = await app.request(`/plans/${p.id}/candidates/messaging/adopt`, "POST", { hash: e.json.candidate.hash });
  assert.equal(a.status, 200, a.text);
  assert.equal(a.body.draft.messaging.personas[0].analysis[0].details, "新的任务");
  assert.equal(a.body.draft.messaging.copies.length, 40, "审阅期间新写的文案还在");
  assert.equal(a.body.draft.messaging.copies[2].status, "avoided", "用户标的状态还在");
  // 但候选涉及的画像在审阅期间被改了：作废
  const e2 = await r.call("module_edit", { id: p.id, baseRev: a.body.rev, label: "再改画像", change: { act: "messaging", objects: [persona("久站的销售")] } });
  const d2 = await getPlan(p.id);
  await app.request(`/plans/${p.id}/draft`, "PUT", { baseRev: d2.draftRev, messaging: { ...d2.draft.messaging, personas: [{ ...d2.draft.messaging.personas[0], analysis: [pt("situation", "人改的")] }] } });
  assert.equal((await app.request(`/plans/${p.id}/candidates/messaging/adopt`, "POST", { hash: e2.json.candidate.hash })).body.code, "candidate_stale");
});

test("same-session follow-up builds on the current definitive, not the old candidate", async () => {
  const p = await newPlan();
  await adoptVia(p.id, "messaging", fullMessaging());
  const r = await planRun(p.id);
  const d0 = await getPlan(p.id);
  const core = d0.draft.messaging.coreCopyId;
  const e = await r.call("module_edit", { id: p.id, baseRev: d0.draftRev, label: "改画像", change: { act: "messaging", objects: [{ ...persona("久站的销售"), analysis: [pt("situation", "新的任务"), ...["problems", "criteria", "worries", "habit"].map((k) => pt(k))] }] } });
  assert.equal(e.isError, false, e.text);
  // 审阅中：用户把第 3 条文案标成避免
  const d1 = await getPlan(p.id);
  const x = d1.draft.messaging.copies[2].id;
  await app.request(`/plans/${p.id}/draft`, "PUT", { baseRev: d1.draftRev, messaging: { ...d1.draft.messaging, copies: d1.draft.messaging.copies.map((c: any) => (c.id === x ? { ...c, status: "avoided" } : c)) } });
  // 同一个会话接着交一批文案（叠到同一份候选上）
  const d2 = await getPlan(p.id);
  const e2 = await r.call("module_edit", { id: p.id, baseRev: d2.draftRev, label: "加文案", change: { act: "messaging", objects: [copies(3, "追加")] } });
  assert.equal(e2.isError, false, e2.text);
  assert.deepEqual(e2.json.candidate.items.map((i: any) => i.id).sort(), ["copies", "persona:久站的销售"]);
  const a = await app.request(`/plans/${p.id}/candidates/messaging/adopt`, "POST", { hash: e2.json.candidate.hash });
  assert.equal(a.status, 200, a.text);
  const m = a.body.draft.messaging;
  assert.equal(m.copies.find((c: any) => c.id === x).status, "avoided", "审阅中标的避免没被旧候选盖回");
  assert.equal(m.coreCopyId, core, "核心文案不变");
  assert.equal(m.copies.length, 23);
  assert.equal(m.personas[0].analysis[0].details, "新的任务");
});

test("collaborator without access to a referenced asset: not outdated, can adopt", async () => {
  const { createAsset } = await import("../server/assets/repo.ts");
  const secret = await createAsset({ ...owner, trusted: false }, "page", "所有者的私密资料", { content: "<p>只有所有者能看</p>", description: "", agentId: "", sessionId: "" });
  const p = await newPlan({ refs: [{ kind: "asset", id: secret.id, type: "page", title: "所有者的私密资料", slot: "reference" }] });
  await adoptVia(p.id, "messaging", fullMessaging());
  await adoptVia(p.id, "outline", [{ type: "storyline", summary: "假设" }, section("首屏", "first-view"), section("痛点", "empathy"), section("收尾", "cta")]);
  // 所有者交一份构成候选，把企划分享给同事（可编辑）
  const r = await planRun(p.id);
  const d = await getPlan(p.id);
  const e = await r.call("module_edit", { id: p.id, baseRev: d.draftRev, label: "加一块", change: { act: "outline", objects: [{ ...section("价格", "offer"), type: "insert-section", index: 2 }] } });
  assert.equal(e.isError, false, e.text);
  assert.equal((await app.request(`/assets/${p.id}/sharing`, "PUT", { visibility: "edit" })).status, 200);
  const colleague = await app.addMember("editor");
  const view = await app.request(`/plans/${p.id}`, "GET", undefined, colleague);
  assert.equal(view.status, 200, view.text);
  assert.deepEqual(view.body.missingRefs, ["所有者的私密资料"], "给同事的素材按他的权限：看不到就标出来");
  assert.deepEqual(view.body.outdated, { outline: false, wireframe: false }, "看不到引用不等于内容变了");
  assert.equal(view.body.candidates.outline.stale, false);
  const a = await app.request(`/plans/${p.id}/candidates/outline/adopt`, "POST", { hash: e.json.candidate.hash }, colleague);
  assert.equal(a.status, 200, a.text);
  assert.deepEqual(a.body.draft.outline.sections.map((s: any) => s.name), ["首屏", "痛点", "价格", "收尾"]);
});

test("new plan keeps its attachments as assets in the intake; the session still claims the same uploads", async () => {
  const { saveHomeUpload } = await import("../server/engine/uploads.ts");
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
  const img = await saveHomeUpload({ ...owner, trusted: false }, { name: "ad.png", mimeType: "image/png", bytes: png });
  const doc = await saveHomeUpload({ ...owner, trusted: false }, { name: "旧构思.pdf", mimeType: "application/pdf", bytes: Buffer.from("%PDF-1.4 plan notes") });
  const r = await app.request("/plans", "POST", { initial: { intake: { start: "ad", notes: "看广告" } }, uploads: [img.id, doc.id] });
  assert.equal(r.status, 201, r.text);
  const att = r.body.draft.intake.attachments;
  assert.deepEqual(att.map((a: any) => a.name), ["ad.png", "旧构思.pdf"]);
  assert.equal(r.body.draftRev, 1, "新建时补附件不多出一版");
  for (const a of att) {
    const asset = await app.request(`/assets/${a.assetId}`);
    assert.equal(asset.status, 200, asset.text);
  }
  // 会话照旧认领同一批上传（随第一句发给模型）
  const s = await app.request("/sessions", "POST", { build: { kind: "plan", target: { id: r.body.id } }, attachments: [img.id, doc.id] });
  assert.equal(s.status, 201, s.text);
  // 不存在的上传：建企划之前就拒收，企划数不变
  const before = (await app.request("/plans")).body.plans.length;
  assert.equal((await app.request("/plans", "POST", { uploads: ["up_00000000000000000000"] })).status, 404);
  assert.equal((await app.request("/plans")).body.plans.length, before, "拒收时不留企划");
  // 读得出来、却存不进去（标成 PNG 的坏图）：刚建的企划回滚掉，企划数不变，重试不会多一份
  const bad = await saveHomeUpload({ ...owner, trusted: false }, { name: "坏图.png", mimeType: "image/png", bytes: Buffer.from("not really a png") });
  const br = await app.request("/plans", "POST", { uploads: [bad.id] });
  assert.ok(br.status >= 400, br.text);
  assert.equal((await app.request("/plans")).body.plans.length, before, "存附件失败时新建的企划已回滚");
});

test("lp-type skill exclusive mount", async () => {
  const p = await newPlan({ lpType: "article", language: "ja", methodology: "preset:btob-saas" });
  const r = await planRun(p.id);
  const cfg = r.tc.effectiveCfg as any;
  assert.deepEqual(cfg.planSkills, ["lp-type-article", "jp-page-taste"]);
  const names = await builtinNamesFor(owner, cfg);
  for (const s of ["plan-messaging", "plan-outline", "plan-wireframe", "lp-type-article", "jp-page-taste"]) assert.ok(names.includes(s), s);
  for (const s of PLAN_VARIANT_SKILLS.filter((x) => x !== "lp-type-article" && x !== "jp-page-taste")) assert.ok(!names.includes(s), `${s} 不挂`);
  // 类型是用户自己写的、语言中文：不挂类型技能，品味技能换成 web-de-slop
  const p2 = await newPlan({ lpType: "採用ページ", language: "zh" });
  const cfg2 = (await planRun(p2.id)).tc.effectiveCfg as any;
  assert.deepEqual(cfg2.planSkills, ["web-de-slop"]);
  // 不是企划搭建：不挂
  const formCfg = await withPlanSkills(owner, { ...cfg, planEditor: false }, { kind: "form", active: true, startedAt: 0 });
  assert.equal(formCfg.planSkills, undefined);
  // module_read 告诉 AI 读哪一个
  const read = await r.call("module_read", { id: p.id });
  assert.deepEqual(read.json.content.skills, { lpType: "lp-type-article", taste: "jp-page-taste" });
  // 构成要读的方法：预设指到技能里的那一份（日文页读日文版）
  assert.deepEqual(read.json.content.outlineGuide.methodology, { kind: "preset", slug: "btob-saas", skill: "plan-outline", file: "references/methodology/ja/btob-saas.md" });
  assert.ok(BUILTIN_SKILLS["plan-outline"][read.json.content.outlineGuide.methodology.file]);
});

test("skill list contains three plan skills + types + presets", () => {
  const plan = KUMI_BUILTIN_GROUPS.find((g) => g.id === "planEditor")!;
  assert.deepEqual([...plan.skills], ["plan-messaging", "plan-outline", "plan-wireframe"]);
  for (const s of ["plan-messaging", "plan-outline", "plan-wireframe", "lp-type-site", "lp-type-long-form", "lp-type-article", "lp-type-survey", "lp-type-catalog", "jp-page-taste", "web-de-slop"]) {
    assert.ok(BUILTIN_SKILLS[s]?.["SKILL.md"], `${s}/SKILL.md`);
    assert.match(BUILTIN_SKILLS[s]["SKILL.md"], new RegExp(`name: ${s}\\n`));
    assert.match(BUILTIN_SKILLS[s]["SKILL.md"], /builtin: "true"/);
  }
  const outline = BUILTIN_SKILLS["plan-outline"];
  const zh = Object.keys(outline).filter((f) => f.startsWith("references/methodology/zh/"));
  const ja = Object.keys(outline).filter((f) => f.startsWith("references/methodology/ja/"));
  assert.equal(zh.length, 16);
  assert.equal(ja.length, 16);
  assert.ok(outline["references/methodology/index.md"].includes("English"));
  assert.ok(BUILTIN_SKILLS["plan-messaging"]["references/lp-appeal-analysis.md"]);
  assert.ok(BUILTIN_SKILLS["plan-messaging"]["references/copywriting-ja.md"].includes("## Japanese claims"));
  // 线框与落地页共用一份 v4 格式说明（不维护两套）
  assert.equal(BUILTIN_SKILLS["plan-wireframe"]["references/v4-format.md"], BUILTIN_SKILLS["lp-generation"]["references/v4-format.md"]);
  // 埋点与交互组件的约定也与落地页共用一份
  assert.equal(BUILTIN_SKILLS["plan-wireframe"]["references/tracking-and-components.md"], BUILTIN_SKILLS["lp-generation"]["references/tracking-and-components.md"]);
  assert.ok(BUILTIN_SKILLS["plan-wireframe"]["references/structure-to-wireframe-v4.md"]);
  for (const f of ["references/event-tracking.md", "references/interactive-components.md"]) assert.equal(BUILTIN_SKILLS["plan-wireframe"][f], undefined, `${f} 已换成共用的一份`);
  // 搬过来的规则里不留别家的工具名、契约与供应商名
  const all = Object.entries(BUILTIN_SKILLS).filter(([k]) => k.startsWith("plan-") || k.startsWith("lp-type-") || k === "jp-page-taste" || k === "web-de-slop").flatMap(([, files]) => Object.values(files));
  for (const t of all) assert.doesNotMatch(t, /read-studio-asset|page-fetcher|`web-search`|pt-context-data|interactive-components|event-tracking|Ptengine|mastra/i);
});

test("migration moves old plan drafts into blobs and drops plan_versions", async () => {
  const { getDataSource } = await import("../server/db/data-source.ts");
  const { PlanContent1758000081500 } = await import("../server/db/migrations/1758000081500-PlanContent.ts");
  const { getBlobText } = await import("../server/blobs/store.ts");
  const q = getDataSource().createQueryRunner();
  try {
    const pg = q.connection.options.type === "postgres";
    const p = (i: number) => (pg ? `$${i}` : "?");
    // 造一份迁移前的样子：plans 有 draft 列、这一行没有 sha；还有 plan_versions
    await q.query(`ALTER TABLE "plans" ADD COLUMN "draft" TEXT NULL`);
    await q.query(`CREATE TABLE IF NOT EXISTS "plan_versions"("planId" TEXT NOT NULL, "version" INTEGER NOT NULL, PRIMARY KEY ("planId", "version"))`);
    await q.query(`INSERT INTO "plans"("id", "workspaceId", "draft", "draftSha", "draftSize", "draftRev", "stage", "updatedAt") VALUES (${p(1)}, ${p(2)}, ${p(3)}, '', 0, 3, 'messaging', 1)`, ["plan_old_mig", ws, '{"v":1,"intake":{"notes":"旧企划"}}']);
    await new PlanContent1758000081500().up(q);
    const rows = (await q.query(`SELECT "draftSha" FROM "plans" WHERE "id" = ${p(1)}`, ["plan_old_mig"])) as { draftSha: string }[];
    assert.ok(rows[0].draftSha);
    assert.match(await getBlobText(ws, rows[0].draftSha), /旧企划/);
    const cols = pg ? ((await q.getTable("plans"))?.columns.map((c) => c.name) ?? []) : ((await q.query(`PRAGMA table_info("plans")`)) as { name: string }[]).map((c) => c.name);
    assert.ok(!cols.includes("draft"), "旧列删掉");
    const versions = pg ? await q.hasTable("plan_versions") : (await q.query(`SELECT name FROM sqlite_master WHERE type='table' AND name='plan_versions'`)).length > 0;
    assert.equal(versions, false);
    // 可重复执行
    await new PlanContent1758000081500().up(q);
    await repo(Plans).delete({ id: "plan_old_mig" });
  } finally {
    await q.release();
  }
});
