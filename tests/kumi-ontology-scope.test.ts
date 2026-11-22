/**
 * 主助手 Kumi 的本体范围：目录 + 按需描述 + 出处（单一主助手设计 §3.2；计划 S1-2）。脚本化模型，三库都跑：
 *   - 只有公共本体 + 一个场景：系统提示词照旧放完整摘要，没有目录；
 *   - 40 个本体：系统提示词只放 <ontology_catalog>（≤ 40 行），公共本体在最前、触发词命中的场景排在前面；整份系统提示词 ≤ 8,100 tokens（2026-10-19 由 8,000 放宽：r14 的「名字照原样」与「先给我确认时确认卡就是确认」两句各自经稳定性对照验证，合在一起超 21 tokens，改写会让对照失效），
 *     首轮工具数 ≤ 40；用户的话命中触发词时请求里有一行隐藏提示（排在用户消息前面）；
 *   - describe_ontology(ontology) 给那一套的摘要，之后 compute_metric 不写 ontology 用在用的那一套；sources_used 事件写本体名与版本，
 *     会话详情的 runs[].sources 刷新后也有；
 *   - 两套场景都在用、取数没写 ontology → 工具错误「请指明用哪个本体」；多个场景都命中 → 提示先 ask_user 让用户选；
 *   - 纯函数：目录截断与末行、排序（最近用过 → 触发词 → 名称）。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns, eventsOfRun } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";
import { startFakePlatforms } from "./helpers/fake-ad-platforms.ts";
import { addFakeIntegrations, publishDtcCore, publishPromo, promoScenario } from "./helpers/ontology-live.ts";

await setupTestDb("kumi-ontology-scope");
await import("../server/assets/hooks");
const model = await startScriptedModel();
const app = await startApp();
const fake = await startFakePlatforms();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await model.close();
  await fake.close();
  await teardownTestDb();
});

const { repo } = await import("../server/db/data-source.ts");
const { Memberships, Runs } = await import("../server/db/entities.ts");
const { estimateTokens, catalogLines, rankCatalog, CATALOG_MAX_LINES } = await import("../server/ontology/summary.ts");
type Ctx = import("../server/store.ts").Context;

const ws = app.workspace;
const ownerRow = await repo(Memberships).findOneByOrFail({ workspaceId: ws, role: "owner" });
const owner: Ctx = { workspaceId: ws, userId: ownerRow.userId, role: "owner" };

await addFakeIntegrations(owner, fake);
// 公共本体带一个动作：目录模式下首轮不激活，用到公共本体（或带上它的场景）时才激活
const coreId = await publishDtcCore(owner, (def) => {
  def.actions = [
    { name: "set_budget", title: "改预算", on: "marketing_initiative", kind: "internal", op: "update", parameters: { type: "object", properties: { amount: { type: "number", title: "预算" } }, required: ["amount"] } } as never,
  ];
});
const promoId = await publishPromo(owner);
const p = await app.request("/resources", "POST", { kind: "provider", name: "测试模型", data: { protocol: "openai", baseUrl: model.base, model: "kumi-scope", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
assert.equal(p.status, 201, p.text);

/** 再建一个场景并发布：复用公共本体的花费，带一条有触发词的 AI 指令 */
async function publishScenario(name: string, slug: string, triggers: string[], description: string): Promise<string> {
  const { saveDraft, createScenario, getOntology } = await import("../server/ontology/defs.ts");
  const { publish } = await import("../server/ontology/publish.ts");
  const base = promoScenario();
  const def = { ...base, description, extends: {}, guidance: [{ name: "scope", text: `${name}只看相关的广告活动。`, triggers }], metrics: [{ reuse: "spend" }] };
  const a = await createScenario(owner, { name, slug, uses: def.uses });
  const cur = await getOntology(owner, a.id);
  await saveDraft(owner, a.id, { definition: def as never, expectedDraftHash: cur.data.draftHash });
  await publish(owner, a.id);
  return a.id;
}

/** 等运行结束 */
const waitRunRow = async (runId: string) => {
  for (let n = 0; n < 1500; n++) {
    const row = await repo(Runs).findOneBy({ id: runId });
    if (row && !["running", "awaiting_approval"].includes(row.status)) return row;
    await new Promise((res) => setTimeout(res, 20));
  }
  throw new Error("运行没有结束");
};
/** 只记 Kumi 回答的请求（会话标题也走这个模型） */
const kumiTurn = (i: ScriptInput) => /你是 Kumi/.test(i.system);
const ask = async (input: string, sessionId?: string) => {
  const sid = sessionId ?? (await app.request("/sessions", "POST", {})).body.id;
  const r = await app.request(`/sessions/${sid}/runs`, "POST", { input });
  assert.equal(r.status, 201, r.text);
  const row = await waitRunRow(r.body.runId);
  assert.equal(row.status, "completed", JSON.stringify(row));
  return { sessionId: sid as string, runId: r.body.runId as string };
};
const sourcesOf = async (runId: string) => {
  const ev = await eventsOfRun(runId, "sources_used");
  return ev.length ? (JSON.parse(ev.at(-1)!.data).items as any[]) : [];
};

test("公共本体 + 一个场景：照旧放完整摘要，没有目录；问数后出处写本体名与版本", async () => {
  let seen = null as ScriptInput | null;
  let step = 0;
  model.setScript("kumi-scope", (i) => {
    if (!kumiTurn(i)) return { text: "标题" };
    if (!i.toolResults.length) {
      seen = i;
      step = 0;
    }
    if (step++ === 0) return { calls: [{ id: "m1", name: "compute_metric", args: { metric: "spend", periodKind: "rolling", period: "last_7_days" } }] };
    return { text: "花了这么多" };
  });
  // 这条看的是摘要与出处，不是单指标问数的快速通道（它会代答头两轮，tests/fast-answer-run.test.ts 另测）：这一条关掉
  process.env.KUMI_FAST_ANSWER = "off";
  const { runId, sessionId } = await ask("上周花费多少").finally(() => delete process.env.KUMI_FAST_ANSWER);
  assert.ok(seen);
  assert.match(seen!.system, /<ontology core="v1" scenarios="promo@1">/, "完整摘要");
  assert.doesNotMatch(seen!.system, /<ontology_catalog/);
  assert.ok(!seen!.tools.includes("describe_ontology") || !seen!.toolDefs.find((d: any) => d.function?.name === "compute_metric")?.function?.parameters?.properties?.ontology, "不是目录模式：没有 ontology 参数");
  const src = await sourcesOf(runId);
  const onto = src.find((s) => s.kind === "ontology");
  assert.ok(onto, JSON.stringify(src));
  assert.equal(onto.version, 1);
  assert.ok([coreId, promoId].includes(onto.id));
  assert.ok(onto.detail.some((d: string) => d.startsWith("metric:")), "明细写了指标");
  // 会话详情：刷新后也有
  const detail = await app.request(`/sessions/${sessionId}`);
  const run = detail.body.runs.find((r: any) => r.id === runId);
  assert.ok(run.sources?.some((s: any) => s.kind === "ontology"), JSON.stringify(run));
});

let d11Id = "";

test("40 个本体：系统提示词只放目录（≤ 40 行），触发词命中的排前面并有隐藏提示；系统提示词 ≤ 8,100 tokens、首轮工具数 ≤ 40", async (t) => {
  // 40 个本体：公共本体 + 大促复盘 + 双 11 投放 + 37 个
  d11Id = await publishScenario("双 11 投放", "d11", ["双11", "双十一"], "双 11 期间各渠道投放的复盘口径。");
  for (let n = 1; n <= 37; n++) await publishScenario(`渠道场景 ${String(n).padStart(2, "0")}`, `ch${String(n).padStart(2, "0")}`, [`渠道${n}号`], `第 ${n} 个渠道的投放分析，看花费与转化。`);
  let seen = null as ScriptInput | null;
  model.setScript("kumi-scope", (i) => {
    if (!kumiTurn(i)) return { text: "标题" };
    seen ??= i;
    return { text: "好的" };
  });
  await ask("双11 各渠道花了多少？");
  assert.ok(seen);
  const sys = seen!.system;
  const block = /<ontology_catalog count="40">[\s\S]*?<\/ontology_catalog>/.exec(sys)?.[0];
  assert.ok(block, "有目录");
  assert.doesNotMatch(sys, /<ontology core=/, "没有完整摘要");
  const lines = block!.split("\n").filter((l) => /^- .* `[a-z0-9_]+` v\d/.test(l));
  assert.ok(lines.length <= CATALOG_MAX_LINES, `目录 ${lines.length} 行`);
  assert.match(lines[0], /`core`/, "公共本体在最前");
  assert.match(lines[1], /双 11 投放 `d11`/, "触发词命中的场景排在前面");
  assert.match(block!, /另有 \d+ 个，用 describe_ontology 带 query 按关键词查/);
  const catalogTokens = estimateTokens(lines.join("\n"));
  assert.ok(catalogTokens <= 800, `目录 ${catalogTokens} tokens`);
  const total = estimateTokens(sys);
  assert.ok(total <= 8100, `系统提示词 ${total} tokens`);
  t.diagnostic(`系统提示词约 ${total} tokens（目录 ${lines.length} 行、${catalogTokens} tokens），首轮工具 ${seen!.tools.length} 个`);
  assert.ok(seen!.tools.length <= 40, `首轮工具 ${seen!.tools.length} 个：${seen!.tools.join(", ")}`);
  assert.ok(!seen!.tools.some((t) => t.startsWith("onto_")), "本体动作首轮不激活");
  assert.ok(!seen!.tools.includes("today_brief") && !seen!.tools.includes("run_subtasks"), "满了时 today_brief、run_subtasks 让位");
  assert.ok(seen!.tools.includes("update_ui_config"), "改界面照样在首轮");
  const metricDef = seen!.toolDefs.find((d: any) => d.function?.name === "compute_metric");
  assert.ok(metricDef.function.parameters.properties.ontology, "目录模式：取数工具有 ontology 参数");
  // 隐藏提示：写了双 11 投放，排在用户消息前面
  const all = JSON.stringify(seen!.messages);
  assert.match(all, /ontology_hint[\s\S]*这一条可能相关：场景·双 11 投放（d11）/);
  const idxHint = seen!.messages.findIndex((m: any) => JSON.stringify(m.content).includes("<ontology_hint>"));
  const idxUser = seen!.messages.findIndex((m: any) => JSON.stringify(m.content).includes("各渠道花了多少"));
  assert.ok(idxHint >= 0 && idxHint < idxUser, `提示在用户消息前面（${idxHint} < ${idxUser}）`);
});

test("40 个本体 + 刚导入的 Ptengine 档案（还有初始化记录）：ptengine_query、ptengine_init 进 load_integration 目录（按需加载）、首轮不激活，系统提示词 ≤ 8,100 tokens、首轮工具数 ≤ 40（评审 M4）", async (t) => {
  const { createAsset } = await import("../server/assets/repo.ts");
  const { PtengineProfiles, ScheduledJobs, Assets } = await import("../server/db/entities.ts");
  const { encrypt } = await import("../server/store");
  const { ensureJob } = await import("../server/engine/scheduler.ts");
  const a = await createAsset(owner, "ptengine_profile", "预算站", { sid: "sbudget01", area: "JP", status: "connected", domains: ["brand-budget.com"] });
  const tm = Date.now();
  await repo(PtengineProfiles).insert({
    id: a.id, workspaceId: ws, sid: "sbudget01", area: "JP", accountId: "acc", accountUid: "uid", accountEmail: "ops@example.test", timeZone: "Asia/Tokyo",
    domains: JSON.stringify(["brand-budget.com"]), status: "connected", statusReason: null, secret: encrypt("tok"), tokenVer: 1, tokenIssuedAt: tm, tokenExpiresAt: tm + 86_400_000,
    renewingUntil: null, importedBy: owner.userId, importedAt: tm, connectedBy: owner.userId, connectedAt: tm, updatedAt: tm,
  });
  // 初始化记录（导入后 30 天内都在）：排在很久以后，测试里不会被认领
  await ensureJob(ws, "ptengine_init", a.id, tm + 30 * 86_400_000, { v: 1 });
  try {
    let seen = null as ScriptInput | null;
    model.setScript("kumi-scope", (i) => {
      if (!kumiTurn(i)) return { text: "标题" };
      seen ??= i;
      return { text: "好的" };
    });
    await ask("双11 各渠道花了多少？");
    assert.ok(seen);
    const total = estimateTokens(seen!.system);
    t.diagnostic(`系统提示词约 ${total} tokens，首轮工具 ${seen!.tools.length} 个`);
    assert.ok(!seen!.tools.includes("ptengine_init") && !seen!.tools.includes("ptengine_query"), "两个 Ptengine 工具首轮不激活");
    const loader = seen!.toolDefs.find((d: any) => d.function?.name === "load_integration");
    assert.ok(loader, seen!.tools.join(", "));
    assert.match(loader.function.description, /- Ptengine 档案（2 个动作）/);
    assert.ok(total <= 8100, `系统提示词 ${total} tokens`);
    assert.ok(seen!.tools.length <= 40, `首轮工具 ${seen!.tools.length} 个：${seen!.tools.join(", ")}`);
  } finally {
    // 移到回收站再彻底删除（钩子一起删初始化记录与明细），后面的用例回到没有档案的工作空间
    const { trashAsset, purgeAsset } = await import("../server/assets/repo.ts");
    await trashAsset(owner, a.id);
    await purgeAsset(owner, a.id);
    assert.equal(await repo(ScheduledJobs).countBy({ workspaceId: ws, kind: "ptengine_init", key: a.id }), 0);
    assert.equal(await repo(Assets).countBy({ id: a.id }), 0);
    assert.equal(await repo(PtengineProfiles).countBy({ id: a.id }), 0);
  }
});

test("40 个本体：这句话按固定说法就是几件相互独立的事时 run_subtasks 不让位（与「今天」的快路同理：这句话要用的工具不撤）", async () => {
  let seen = null as ScriptInput | null;
  model.setScript("kumi-scope", (i) => {
    if (!kumiTurn(i)) return { text: "标题" };
    seen ??= i;
    return { text: "好的" };
  });
  await ask("分别分析 Meta、Google、Shopify 上周的投放表现，再出一份总复盘");
  assert.ok(seen);
  assert.ok(seen!.tools.includes("run_subtasks"), seen!.tools.join(", "));
});

test("describe_ontology(ontology) 给那一套的摘要；之后取数不写 ontology 用在用的那一套；出处写本体名与版本", async () => {
  const results: string[] = [];
  const toolsAt: string[][] = [];
  let step = 0;
  model.setScript("kumi-scope", (i) => {
    if (!kumiTurn(i)) return { text: "标题" };
    if (!i.toolResults.length) step = 0;
    results.push(...i.toolResults.map((r) => r.content));
    toolsAt.push(i.tools);
    switch (step++) {
      case 0:
        return { calls: [{ id: "d1", name: "describe_ontology", args: { ontology: "d11" } }] };
      case 1:
        return { calls: [{ id: "m1", name: "compute_metric", args: { metric: "spend", periodKind: "rolling", period: "last_7_days" } }] };
      default:
        return { text: "完成" };
    }
  });
  const { runId, sessionId } = await ask("双11 花了多少");
  assert.ok(!toolsAt[0].includes("onto_set_budget"), "本体动作首轮不在");
  assert.ok(toolsAt[1].includes("onto_set_budget"), "描述了带公共本体的场景后，同一次运行里动作就能用（setActiveTools）");
  const desc = results.find((r) => r.includes("双 11 投放") && r.includes("summary"));
  assert.ok(desc, "describe 的结果里有摘要：" + results.join("\n---\n").slice(0, 600));
  assert.match(desc!, /<ontology core=\\"v1\\" scenarios=\\"d11@1\\">/, "摘要是那一套（带公共本体）");
  const metric = results.find((r) => r.includes("\"metric\"") && r.includes("spend"));
  assert.ok(metric && !/请指明用哪个本体/.test(metric), "取数成功：" + results.at(-1));
  const src = await sourcesOf(runId);
  const d11 = src.find((s) => s.kind === "ontology" && s.id === d11Id);
  assert.ok(d11, JSON.stringify(src));
  assert.equal(d11.name, "双 11 投放");
  assert.equal(d11.version, 1);
  assert.equal(d11.layer, "scenario");
  // 接着问：本会话上一次只用了双 11 投放，这次直接取数也能用它
  results.length = 0;
  model.setScript("kumi-scope", (i) => {
    if (!kumiTurn(i)) return { text: "标题" };
    if (!i.toolResults.length) return { calls: [{ id: "m2", name: "compute_metric", args: { metric: "spend", periodKind: "rolling", period: "last_30_days" } }] };
    results.push(...i.toolResults.map((r) => r.content));
    return { text: "好" };
  });
  const next = await ask("那上个月呢", sessionId);
  assert.ok(!results.some((r) => /请指明用哪个本体/.test(r)), results.join("\n"));
  assert.ok((await sourcesOf(next.runId)).some((s) => s.id === d11Id), "接着问也记了双 11 投放");
});

test("两套场景都在用、取数没写 ontology：工具错误「请指明用哪个本体」；写了就行", async () => {
  const results: string[] = [];
  let step = 0;
  model.setScript("kumi-scope", (i) => {
    if (!kumiTurn(i)) return { text: "标题" };
    if (!i.toolResults.length) step = 0;
    results.push(...i.toolResults.map((r) => r.content));
    switch (step++) {
      case 0:
        return { calls: [{ id: "a", name: "describe_ontology", args: { ontology: "d11" } }] };
      case 1:
        // 名称不认，只认标识 / id（语言无关设计 #144）：报错里列出可用的标识
        return { calls: [{ id: "b0", name: "describe_ontology", args: { ontology: "大促复盘" } }] };
      case 2:
        return { calls: [{ id: "b", name: "describe_ontology", args: { ontology: "promo" } }] };
      case 3:
        return { calls: [{ id: "c", name: "compute_metric", args: { metric: "spend", periodKind: "rolling", period: "last_7_days" } }] };
      case 4:
        return { calls: [{ id: "e", name: "compute_metric", args: { metric: "spend", periodKind: "rolling", period: "last_7_days", ontology: "promo" } }] };
      default:
        return { text: "完成" };
    }
  });
  const { runId } = await ask("对比一下两个场景的花费");
  assert.ok(results.some((r) => /请在 ontology 参数里指明用哪个本体/.test(r)), results.join("\n---\n").slice(-800));
  assert.ok(results.some((r) => /没有本体「大促复盘」[\s\S]*promo/.test(r)), "写名称时报错并列出标识");
  const src = await sourcesOf(runId);
  assert.ok(src.some((s) => s.id === promoId) && src.some((s) => s.id === d11Id), "两套都记了出处");
});

test("几个场景都被点了名（各自独有的触发词）：不再要求先问用哪个（WP9：用户已经说了，两个都用）；describe_ontology(query) 找本体", async () => {
  let seen = null as ScriptInput | null;
  const results: string[] = [];
  let step = 0;
  model.setScript("kumi-scope", (i) => {
    if (!kumiTurn(i)) return { text: "标题" };
    if (!i.toolResults.length) {
      seen = i;
      step = 0;
    }
    results.push(...i.toolResults.map((r) => r.content));
    if (step++ === 0) return { calls: [{ id: "q", name: "describe_ontology", args: { query: "渠道7号" } }] };
    return { text: "好" };
  });
  await ask("渠道3号和渠道5号的花费");
  assert.doesNotMatch(JSON.stringify(seen!.messages), /可能和多个场景本体有关|系统没能确定/);
  const found = results.find((r) => r.includes("ontologies"));
  assert.ok(found && /ch07/.test(found), found);
});

test("目录：超过 40 行截断并写末行；排序是公共本体 → 最近用过 → 触发词 → 名称；超预算先去掉说明再截行", () => {
  const mk = (n: number, extra: Partial<import("../server/ontology/summary.ts").CatalogEntry> = {}) => ({
    id: `o${n}`,
    slug: `s${n}`,
    layer: "scenario" as const,
    title: `场景 ${String(n).padStart(2, "0")}`,
    v: 1,
    description: "一句很长很长的说明，用来把每一行撑得比较宽，看看预算怎么截断这些行的说明部分。",
    types: 3,
    triggers: [],
    terms: [[`场景 ${n}`, 3]] as [string, number][],
    ...extra,
  });
  const entries = [...Array.from({ length: 60 }, (_, i) => mk(i + 1)), { ...mk(0), id: "core", slug: "core", layer: "core" as const, title: "公共本体" }];
  const ranked = rankCatalog(entries, { recent: ["o50"], userText: "看看场景 7 的情况" });
  assert.deepEqual(ranked.slice(0, 3).map((e) => e.id), ["core", "o50", "o7"]);
  assert.equal(ranked[3].id, "o1", "其余按名称");
  const { lines, omitted } = catalogLines(ranked);
  assert.ok(lines.length <= 40);
  assert.equal(omitted, 61 - lines.length);
  assert.ok(estimateTokens(lines.join("\n")) <= 800);
  assert.ok(!lines.at(-1)!.includes("一句很长"), "预算不够时先去掉末尾几行的说明");
});

test("出处里的资产与记忆：读过的页面、@ 的资产、注入的「关于你」都记下；搜索命中不算", async () => {
  const { createAsset } = await import("../server/assets/repo.ts");
  const { writeMemory } = await import("../server/memory/store.ts");
  const page = await createAsset(owner, "page", "双11复盘", { content: "各渠道目标：ROAS 及格线 2.0", description: "" }, { parentId: null });
  const brief = await createAsset(owner, "page", "投放简报", { content: "简报正文", description: "" }, { parentId: null });
  await writeMemory({ workspaceId: ws, userId: owner.userId }, { content: "你偏好先给结论", category: "preference", origin: "user" }, Date.now());
  let step = 0;
  model.setScript("kumi-scope", (i) => {
    if (!kumiTurn(i)) return { text: "标题" };
    if (!i.toolResults.length) step = 0;
    switch (step++) {
      case 0:
        return { calls: [{ id: "s", name: "search_assets", args: { query: "简报" } }] };
      case 1:
        return { calls: [{ id: "r", name: "read_reference", args: { id: page.id } }] };
      default:
        return { text: "好" };
    }
  });
  const sid = (await app.request("/sessions", "POST", {})).body.id;
  const r = await app.request(`/sessions/${sid}/runs`, "POST", { input: "看看复盘里的目标", references: [brief.id] });
  assert.equal(r.status, 201, r.text);
  assert.equal((await waitRunRow(r.body.runId)).status, "completed");
  const src = await sourcesOf(r.body.runId);
  const read = src.find((s) => s.id === page.id);
  assert.ok(read && read.kind === "asset" && read.detail.includes("read"), JSON.stringify(src));
  assert.ok(src.some((s) => s.id === brief.id && s.detail.includes("mention")), "@ 的资产");
  assert.ok(src.some((s) => s.kind === "memory" && s.name === "你偏好先给结论"), "注入的关于你");
  assert.equal(src.filter((s) => s.kind === "asset").length, 2, "搜索命中不算用到");
});
