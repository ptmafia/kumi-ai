// 改进建议（本体 P1 E1，设计 §12.1）：记录、门槛、评判模型提议的五种分流、校验降级、撤销冷却、没配评判模型、隐私边界。三库都跑。
// - 记：次数与人数（去重）、叫法截到 80 字、每次运行最多 10 条；评估 / 调试会话、构建助手、基准问题评估不记；
// - 门槛：最近 30 天 ≥ 3 次（纠正 ≥ 2 次），一次最多处理 10 条；
// - 分流：同义词自动应用成新版本并通知编辑者；别名写 onto_aliases（resolve_entity 随即 full）；说明进草稿待处理（评审卡带依据）；
//   缺指标进待处理并预填「让助手处理」；不是本体的问题 → dismissed + 提醒；
// - 撞名降级为待处理；撤销自动加的别名后 30 天内不再自动加；没配评判模型时全部进待处理；
// - onto_gaps 里没有整句话：叫法 ≤ 80 字，asked 行只有问题哈希。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.INTEGRATION_TIMEOUT_MS = "5000";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace, findRows } from "./helpers/db.ts";
import { startFakePlatforms, seedDouble11 } from "./helpers/fake-ad-platforms.ts";
import { addFakeIntegrations, publishDtcCore } from "./helpers/ontology-live.ts";

await setupTestDb("ontology-gaps");
const fake = await startFakePlatforms();
after(async () => {
  await fake.close();
  await teardownTestDb();
});
await import("../server/assets/hooks");
await import("../server/ontology/instance-hooks.ts");
await import("../server/ontology/jobs.ts");
const { repo } = await import("../server/db/data-source.ts");
const { OntoAliases, OntoGaps, Sessions, Workspaces } = await import("../server/db/entities.ts");
const { loadRuntime } = await import("../server/ontology/runtime.ts");
const { resolveEntity } = await import("../server/ontology/resolve.ts");
const { insertObject } = await import("../server/ontology/objects.ts");
const { getOntology } = await import("../server/ontology/defs.ts");
const gapsMod = await import("../server/ontology/gaps.ts");
const { recordGap, upsertGap, processGaps, removeAlias, newProposedGaps, noteMetricComputed, recordAsked, usageStatus, aliasesOf } = gapsMod;
const { dailyStepNames } = await import("../server/ontology/rules.ts");
const { gapKey, gapEvidenceText, GAP_TERM_MAX } = await import("../shared/ontology/gaps.ts");
const { pendingOverview } = await import("../shared/ontology/changes.ts");
const { noteText } = await import("../shared/ontology/build/profile.ts");
const { addMember } = await import("./helpers/apps.ts");

const ws = "ws_onto_gaps";
const { ctx } = await seedWorkspace({ workspaceId: ws, userId: "u_gap_owner", name: "Gaps" });
await addMember(ws, "u_gap_a", "editor");
await addMember(ws, "u_gap_b", "member");
await addMember(ws, "u_gap_c", "member");
await addFakeIntegrations(ctx, fake);
const coreId = await publishDtcCore(ctx);
seedDouble11(fake);
const rt = await loadRuntime(ctx, { ids: [coreId] });
const { object: d11 } = await insertObject(ctx, rt, "marketing_initiative", { code: "d11", name: "双 11 大促" });
await insertObject(ctx, rt, "marketing_initiative", { code: "x618", name: "618 年中大促" });

const DAY = 86_400_000;
const data = async () => (await getOntology(ctx, coreId)).data as unknown as { v: number; published: any; draft: any; layer: "core" };
const gapRow = async (kind: string, term: string) => repo(OntoGaps).findOne({ where: { workspaceId: ws, ontologyId: coreId, kind, key: gapKey(kind as never, term) } });
const tcOf = (o: { runId: string; sessionId?: string; agentId?: string; userId?: string; userText?: string; ontologyEval?: { id: string; draft: boolean } }) =>
  ({ ctx: { workspaceId: ws, userId: o.userId ?? "u_gap_owner", role: "owner" }, runId: o.runId, sessionId: o.sessionId ?? "sess_none", agentId: o.agentId ?? "agent_x", userText: o.userText, ontologyEval: o.ontologyEval }) as never;
const session = async (id: string, kind: string) =>
  repo(Sessions).insert({ id, workspaceId: ws, agentId: "agent_x", name: id, archived: false, activeRun: null, createdAt: Date.now(), updatedAt: Date.now(), storagePath: null, activeBranch: null, lastPreview: null, needsResume: false, migratedAt: null, appRef: null, appUserId: null, kind, createdBy: null, approvalMode: null, lastFinishedAt: null } as never);
/** 同一个叫法被 users 里的人各说一次 */
const seed = async (kind: string, term: string, users: string[], extra: { expected?: string } = {}) => {
  for (const u of users) await upsertGap(ws, { ontologyId: coreId, kind: kind as never, term, userId: u, runId: "r", ...(extra.expected ? { detail: { expected: extra.expected } } : {}) });
};
const ABC = ["u_gap_owner", "u_gap_a", "u_gap_b"];

/** 假评判模型：按叫法给提议 */
const answers = new Map<string, unknown>();
const prompts: string[] = [];
const judge = async (prompt: string) => {
  prompts.push(prompt);
  const term = JSON.parse(/^Term: (.*)$/m.exec(prompt)![1]) as string;
  return JSON.stringify(answers.get(term) ?? { kind: "none", reason: "不是本体的问题" });
};

test("记：次数与人数去重；叫法截到 80 字；每次运行最多 10 条；评估 / 调试 / 构建助手 / 基准问题评估不记", async () => {
  await recordGap(tcOf({ runId: "run_a" }), { ontologyId: coreId, kind: "resolve_none", term: "双十一大促" });
  await recordGap(tcOf({ runId: "run_b", userId: "u_gap_a" }), { ontologyId: coreId, kind: "resolve_none", term: "双十一 大促" });
  await recordGap(tcOf({ runId: "run_c", userId: "u_gap_a" }), { ontologyId: coreId, kind: "resolve_none", term: "双十一大促" });
  const row = await gapRow("resolve_none", "双十一大促");
  assert.equal(row!.count, 3, "规范化后同一个叫法");
  assert.deepEqual(JSON.parse(row!.users), ["u_gap_owner", "u_gap_a"]);
  assert.equal(row!.status, "open");

  const long = "很长的叫法".repeat(40);
  await recordGap(tcOf({ runId: "run_long" }), { ontologyId: coreId, kind: "resolve_none", term: long });
  const lr = await gapRow("resolve_none", long.slice(0, GAP_TERM_MAX));
  assert.ok(lr && lr.term.length <= GAP_TERM_MAX);

  for (let i = 0; i < 15; i++) await recordGap(tcOf({ runId: "run_many" }), { ontologyId: coreId, kind: "resolve_none", term: `叫法${i}` });
  assert.equal((await findRows("onto_gaps", { workspaceId: ws, kind: "resolve_none" })).filter((r: any) => r.term.startsWith("叫法")).length, 10);

  await session("sess_eval", "eval");
  await session("sess_debug", "debug");
  await repo(Workspaces).update({ id: ws }, { settings: JSON.stringify({ ontologyBuilder: { agentId: "agent_builder" } }) });
  await recordGap(tcOf({ runId: "run_eval", sessionId: "sess_eval" }), { ontologyId: coreId, kind: "resolve_none", term: "评估里的叫法" });
  await recordGap(tcOf({ runId: "run_debug", sessionId: "sess_debug" }), { ontologyId: coreId, kind: "resolve_none", term: "调试里的叫法" });
  await recordGap(tcOf({ runId: "run_builder", agentId: "agent_builder" }), { ontologyId: coreId, kind: "resolve_none", term: "助手里的叫法" });
  await recordGap(tcOf({ runId: "run_onto_eval", ontologyEval: { id: coreId, draft: false } }), { ontologyId: coreId, kind: "resolve_none", term: "基准评估里的叫法" });
  for (const t of ["评估里的叫法", "调试里的叫法", "助手里的叫法", "基准评估里的叫法"]) assert.equal(await gapRow("resolve_none", t), null, t);
  await repo(OntoGaps).delete({ workspaceId: ws });
});

test("成功的提问：只存问题哈希、人、次数、最近 3 个 runId 与指标的规范名；评估会话不记；没有整句话", async () => {
  const text = "上周 ROAS 怎么样？顺便看看双 11 的花费，我的客户名单在附件里";
  for (const [i, u] of ["u_gap_owner", "u_gap_a", "u_gap_a", "u_gap_b"].entries()) {
    const runId = `run_asked_${i}`;
    await noteMetricComputed(tcOf({ runId, userId: u, userText: text }), coreId, "roas");
    await noteMetricComputed(tcOf({ runId, userId: u, userText: text }), coreId, "spend");
    await recordAsked({ workspaceId: ws, userId: u, runId, sessionId: "sess_none", agentId: "agent_x", status: "completed", demo: false });
  }
  await noteMetricComputed(tcOf({ runId: "run_asked_eval", sessionId: "sess_eval", userText: text }), coreId, "roas");
  await recordAsked({ workspaceId: ws, userId: "u_gap_owner", runId: "run_asked_eval", sessionId: "sess_eval", agentId: "agent_x", status: "completed", demo: false });
  const rows = await findRows("onto_gaps", { workspaceId: ws, kind: "asked" });
  assert.equal(rows.length, 1);
  const r = rows[0] as any;
  assert.equal(r.key, gapKey("asked", text));
  assert.equal(r.term, "");
  assert.equal(r.count, 4);
  assert.deepEqual(JSON.parse(r.users), ["u_gap_owner", "u_gap_a", "u_gap_b"]);
  const detail = JSON.parse(r.detail);
  assert.deepEqual(detail.runIds, ["run_asked_1", "run_asked_2", "run_asked_3"]);
  assert.deepEqual(detail.metrics.sort(), ["roas", "spend"]);
  const all = JSON.stringify(await findRows("onto_gaps", { workspaceId: ws }));
  assert.ok(!all.includes("ROAS 怎么样") && !all.includes("客户名单"), "原话不进 onto_gaps");
  await repo(OntoGaps).delete({ workspaceId: ws });
});

test("门槛：没到 3 次的不处理；纠正 2 次就处理；一次最多 10 条，按次数排", async () => {
  answers.clear();
  for (let i = 0; i < 12; i++) await seed("resolve_none", `门槛${i}`, ABC);
  await seed("resolve_none", "只有两次", ABC.slice(0, 2));
  await seed("correction", "预热期", ABC.slice(0, 2), { expected: "双 11 还要算上预热期" });
  await upsertGap(ws, { ontologyId: coreId, kind: "resolve_none", term: "门槛0", userId: "u_gap_c", runId: "r" });
  const first = await processGaps(ctx, coreId, Date.now(), { completer: judge });
  assert.equal(first.processed, 10);
  assert.equal(first.dismissed, 10, "假评判模型对没写答案的叫法都回 none");
  assert.equal((await gapRow("resolve_none", "门槛0"))!.status, "dismissed", "次数最多的先处理");
  const second = await processGaps(ctx, coreId, Date.now(), { completer: judge });
  assert.equal(second.processed, 3, "剩下的两条 + 纠正");
  assert.equal((await gapRow("correction", "预热期"))!.status, "dismissed");
  assert.equal((await gapRow("resolve_none", "只有两次"))!.status, "open");
  assert.ok(prompts.some((p) => p.includes("双 11 还要算上预热期")), "纠正带用户期望的意思");
  const info = first.items.filter((i) => i.status === "info");
  assert.equal(info.length, 10);
  assert.match(noteText(info[0].text, "zh"), /不用在本体里补/);
  await repo(OntoGaps).delete({ workspaceId: ws });
});

test("五种分流：同义词自动应用并通知、别名写表、说明进待处理、缺指标进待处理带预填、none 驳回", async () => {
  answers.clear();
  answers.set("回报率", { kind: "synonym", targetRef: "metric", targetName: "roas", reason: "回报率就是 ROAS" });
  answers.set("光棍节", { kind: "alias", objectId: d11._oid, objectType: "marketing_initiative", reason: "光棍节就是双 11" });
  answers.set("净额", { kind: "guidance", text: "净额指扣掉退款后的订单金额", triggers: ["净额", "退款"], metric: "net_sales", reason: "要提醒口径" });
  answers.set("复购金额", { kind: "metric", need: "老客户再次下单的金额合计", reason: "本体里没有" });
  answers.set("天气", { kind: "none", reason: "天气不在营销数据里" });
  for (const t of ["回报率", "光棍节", "净额", "复购金额", "天气"]) await seed("resolve_none", t, ABC);
  const v0 = (await data()).v;
  const r = await processGaps(ctx, coreId, Date.now(), { completer: judge });
  assert.equal(r.processed, 5);

  // 同义词：自动应用成新版本，编辑者收到通知
  const d = await data();
  assert.equal(d.v, v0 + 1);
  assert.ok(d.published.metrics.find((m: any) => m.name === "roas").synonyms.includes("回报率"));
  assert.equal((await gapRow("resolve_none", "回报率"))!.status, "applied");
  const ntf = await findRows("notifications", { workspaceId: ws, kind: "ontology_auto_apply" });
  assert.ok(ntf.length >= 1);
  const synItem = r.items.find((i) => i.status === "applied" && i.kind === "usage_gap")!;
  assert.equal(noteText(synItem.text, "zh"), "已把「回报率」加成「ROAS」的另一个叫法（最近 30 天问到 3 次 · 3 个人）");

  // 别名：写表，resolve_entity 随即 full；对象抽屉能看到，编辑者可删
  const alias = await repo(OntoAliases).findOne({ where: { workspaceId: ws, aliasNorm: "光棍节" } });
  assert.equal(alias!.objectId, d11._oid);
  assert.equal(alias!.source, "gap");
  const res = await resolveEntity(ctx, await loadRuntime(ctx, { ids: [coreId] }), { text: "光棍节" });
  assert.equal(res.coverage, "full");
  assert.equal(res.candidates[0].matchedBy, "alias");
  const aliasItem = r.items.find((i) => i.kind === "usage_alias")!;
  assert.equal(aliasItem.alias, alias!.id);
  assert.equal(noteText(aliasItem.text, "zh"), "现在说「光棍节」也能找到营销活动「双 11 大促」（最近 30 天问到 3 次 · 3 个人）");
  assert.deepEqual((await aliasesOf(ctx, d11._oid)).map((a) => [a.alias, a.canRemove]), [["光棍节", true]]);

  // 说明：进草稿、待处理；评审卡的条目带依据
  const after = await data();
  assert.ok(after.draft.guidance.some((g: any) => g.text === "净额指扣掉退款后的订单金额" && g.metric === "net_sales" && g.triggers.includes("退款")));
  assert.ok(!after.published.guidance.some((g: any) => g.text === "净额指扣掉退款后的订单金额"), "说明要评审，不自动发布");
  const ov = pendingOverview({ published: after.published, draft: after.draft, layer: "core" });
  const gItem = ov.items.find((i) => i.kind === "guidance");
  assert.ok(gItem, "说明出现在「待处理」");
  assert.equal(gItem!.evidence?.usage?.term, "净额");
  assert.equal(gapEvidenceText({ kind: gItem!.evidence!.usage!.kind, term: "净额", count: 3, users: 3 }, "zh"), "最近 30 天有 3 次问到「净额」没找到 · 3 个人");

  // 缺指标：待处理、按钮是「让助手处理」、预填写好缺什么
  const mItem = ov.drift.find((i) => i.kind === "usage_gap" && /复购金额/.test(noteText(i.text, "zh")))!;
  assert.ok(mItem, "缺指标在「待处理」");
  assert.equal(mItem.next?.kind, "assistant");
  assert.match(noteText((mItem.next as { prefill: any }).prefill, "zh"), /^补指标「复购金额」：老客户再次下单的金额合计/);

  // none：dismissed + 提醒
  assert.equal((await gapRow("resolve_none", "天气"))!.status, "dismissed");
  assert.ok(r.items.some((i) => i.status === "info" && /天气不在营销数据里/.test(noteText(i.text, "zh"))));

  // 自动规则的来源：新进待处理的（说明、缺指标）
  const fresh = await newProposedGaps(ctx, coreId, Date.now() - 60_000);
  assert.deepEqual(fresh.map((x) => x.term).sort(), ["净额", "复购金额"]);

  // GET /usage 的数据：报告与其中还没处理掉的待处理
  const u = await usageStatus(ctx, coreId);
  assert.equal(u.report!.items.length, 5);
  assert.equal(u.pending.length, 2);

  // 审计
  assert.equal((await findRows("audit", { workspaceId: ws, action: "ontology.gap.process" })).length >= 1, true);
  assert.equal((await findRows("audit", { workspaceId: ws, action: "ontology.alias.add" })).length, 1);
});

test("撞名降级为待处理；撤销自动加的别名后 30 天内不再自动加", async () => {
  answers.set("花费", { kind: "synonym", targetRef: "metric", targetName: "roas", reason: "错的" });
  answers.set("618年中大促", { kind: "alias", objectId: d11._oid, objectType: "marketing_initiative", reason: "错的" });
  await seed("resolve_none", "花费", ABC);
  await seed("resolve_none", "618年中大促", ABC);
  const v0 = (await data()).v;
  const r = await processGaps(ctx, coreId, Date.now(), { completer: judge });
  assert.equal((await data()).v, v0, "没发布");
  assert.equal(r.pending, 2, JSON.stringify(r.items.map((i) => [i.status, noteText(i.text, "zh")])));
  for (const t of ["花费", "618年中大促"]) {
    const row = await gapRow("resolve_none", t);
    assert.equal(row!.status, "proposed", t);
    assert.equal(row!.proposal, null, `${t}：降级为交给助手`);
  }
  assert.equal(await repo(OntoAliases).count({ where: { workspaceId: ws, aliasNorm: "618年中大促" } }), 0, "和别的对象的标题一样");

  // 撤销「光棍节」
  const alias = (await repo(OntoAliases).findOne({ where: { workspaceId: ws, aliasNorm: "光棍节" } }))!;
  const member = { workspaceId: ws, userId: "u_gap_b", role: "member" as const };
  await assert.rejects(() => removeAlias(member, alias.id), (e: any) => e.status === 403);
  await removeAlias(ctx, alias.id);
  assert.equal(await repo(OntoAliases).count({ where: { workspaceId: ws, aliasNorm: "光棍节" } }), 0);
  assert.equal((await gapRow("resolve_none", "光棍节"))!.status, "dismissed");
  assert.ok(!(await usageStatus(ctx, coreId)).report!.items.some((i) => i.alias === alias.id), "处理结果里那条去掉了");
  assert.equal((await findRows("audit", { workspaceId: ws, action: "ontology.alias.remove" })).length, 1);
  // 冷却期内又被问到：只记次数，不重新打开、不再自动加
  await seed("resolve_none", "光棍节", ABC);
  assert.equal((await gapRow("resolve_none", "光棍节"))!.status, "dismissed");
  await processGaps(ctx, coreId, Date.now(), { completer: judge });
  assert.equal(await repo(OntoAliases).count({ where: { workspaceId: ws, aliasNorm: "光棍节" } }), 0);
  // 过了冷却期：从头算
  await repo(OntoGaps).update({ workspaceId: ws, key: gapKey("resolve_none", "光棍节") }, { processedAt: Date.now() - 31 * DAY });
  await upsertGap(ws, { ontologyId: coreId, kind: "resolve_none", term: "光棍节", userId: "u_gap_a", runId: "r" });
  const reopened = await gapRow("resolve_none", "光棍节");
  assert.deepEqual([reopened!.status, reopened!.count], ["open", 1]);
});

test("佐证门槛（Semantica 建议 3）：只有 1 个人用过的说法，次数够了也不自动加同义词 / 别名，进待处理", async () => {
  answers.set("投入产出", { kind: "synonym", targetRef: "metric", targetName: "roas", reason: "投入产出就是 ROAS" });
  answers.set("十一大促", { kind: "alias", objectId: d11._oid, objectType: "marketing_initiative", reason: "就是双 11" });
  for (const t of ["投入产出", "十一大促"]) await seed("resolve_none", t, ["u_gap_a", "u_gap_a", "u_gap_a"]);
  assert.equal((await gapRow("resolve_none", "投入产出"))!.count, 3);
  const v0 = (await data()).v;
  const r = await processGaps(ctx, coreId, Date.now(), { completer: judge });
  assert.equal((await data()).v, v0, "没自动发布");
  const d = await data();
  assert.ok(!d.published.metrics.find((m: any) => m.name === "roas").synonyms.includes("投入产出"));
  assert.ok(d.draft.metrics.find((m: any) => m.name === "roas").synonyms.includes("投入产出"), "同义词进草稿待处理");
  assert.equal((await gapRow("resolve_none", "投入产出"))!.status, "proposed");
  const syn = r.items.find((x) => /投入产出/.test(noteText(x.text, "zh")))!;
  assert.equal(syn.status, "pending");
  assert.match(noteText(syn.text, "zh"), /^建议把「投入产出」加成「ROAS」的另一个叫法（最近 30 天问到 3 次 · 1 个人）/);
  assert.equal(await repo(OntoAliases).count({ where: { workspaceId: ws, aliasNorm: "十一大促" } }), 0, "别名也不自动写");
  assert.equal((await gapRow("resolve_none", "十一大促"))!.status, "proposed");
  // 2 个人用过（共 3 次）：自动应用
  answers.set("产出比", { kind: "synonym", targetRef: "metric", targetName: "roas", reason: "产出比就是 ROAS" });
  await seed("resolve_none", "产出比", ["u_gap_a", "u_gap_b", "u_gap_a"]);
  await processGaps(ctx, coreId, Date.now(), { completer: judge });
  assert.ok((await data()).published.metrics.find((m: any) => m.name === "roas").synonyms.includes("产出比"), "2 个人就自动应用");
});

test("没配评判模型：全部进待处理，交给构建助手", async () => {
  await seed("resolve_none", "笔记本", ABC);
  await seed("correction", "大促期", ABC.slice(0, 2), { expected: "大促期从 10 月 20 日算起" });
  const r = await processGaps(ctx, coreId, Date.now(), { completer: null });
  assert.equal(r.processed, 2, "笔记本、大促期（重新打开的光棍节只有 1 次）");
  assert.equal(r.pending, 2);
  assert.ok(r.items.every((i) => i.status === "pending" && i.next?.kind === "assistant"));
  assert.ok(r.items.some((i) => noteText(i.text, "zh") === "「大促期」被纠正了 2 次（2 个人）：大促期从 10 月 20 日算起。让助手看看本体要不要改"));
  assert.ok(r.items.some((i) => noteText(i.text, "zh") === "「笔记本」在本体里对不上（最近 30 天问到 3 次 · 3 个人），让助手看看要补什么"));
});

test("对上次的结果：说明被撤回 → dismissed；缺的指标补上了 → applied；每日任务登记了缺口处理与补基准题", async () => {
  const d = await data();
  // 撤回草稿里的说明（回到已发布的定义）
  const { saveDraft } = await import("../server/ontology/defs.ts");
  const cur = await getOntology(ctx, coreId);
  const draft = structuredClone(d.draft);
  draft.guidance = structuredClone(d.published.guidance);
  await saveDraft(ctx, coreId, { definition: draft, expectedDraftHash: (cur.data as any).draftHash });
  await processGaps(ctx, coreId, Date.now(), { completer: judge });
  assert.equal((await gapRow("resolve_none", "净额"))!.status, "dismissed");
  assert.deepEqual(dailyStepNames().filter((n) => n === "gaps" || n === "benchmark"), ["gaps", "benchmark"]);
});

test("保留期：open 90 天没再出现的删掉；asked 30 天没再出现的删掉；最近的留着", async () => {
  const { pruneGaps } = await import("../server/ontology/retention.ts");
  const now = Date.now();
  await seed("resolve_none", "很久以前", ABC);
  await repo(OntoGaps).update({ workspaceId: ws, key: gapKey("resolve_none", "很久以前") }, { lastSeenAt: now - 91 * DAY });
  await repo(OntoGaps).insert({ id: "gap_old_asked", workspaceId: ws, ontologyId: coreId, kind: "asked", key: "k_old", term: "", count: 1, users: "[]", detail: "{}", status: "open", firstSeenAt: now - 40 * DAY, lastSeenAt: now - 31 * DAY, processedAt: null, proposal: null, changeIds: null });
  await repo(OntoGaps).insert({ id: "gap_new_asked", workspaceId: ws, ontologyId: coreId, kind: "asked", key: "k_new", term: "", count: 1, users: "[]", detail: "{}", status: "open", firstSeenAt: now, lastSeenAt: now, processedAt: null, proposal: null, changeIds: null });
  assert.ok((await pruneGaps(now)) >= 2);
  assert.equal(await gapRow("resolve_none", "很久以前"), null);
  assert.equal(await repo(OntoGaps).count({ where: { workspaceId: ws, id: "gap_old_asked" } }), 0);
  assert.equal(await repo(OntoGaps).count({ where: { workspaceId: ws, id: "gap_new_asked" } }), 1);
  assert.ok(await gapRow("resolve_none", "笔记本"), "最近的留着");
});
