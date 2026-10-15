/**
 * 本体搭建迁到 Kumi 的搭建模式（单一主助手批 2 S2-2）：
 *   - BUILD_PHASES / phaseOf：模板路 11 步、从零路 8 步归并成页头的 5 大步；工具结果的进度带 phase；
 *   - 页头标签与会话列表「搭建 · X」的纯函数模型（buildBadge / buildListLabel）；
 *   - Kumi 本体搭建会话里 update_build_progress 驱动会话步数（第 N/5 步、target 是在搭的本体），发 build_mode 事件；
 *   - 本体发布成功后，在搭这套本体的会话退出（outcome published、step=5）；target 没有 id 但草稿进度里记过的会话也退出；别的会话不动；
 *   - 本体构建助手已删：POST /ontology/assistant 不再存在。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns, eventsOfRun } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";
import { coreDef } from "./helpers/ontology-defs.ts";

(globalThis as any).localStorage ??= { getItem: () => null, setItem: () => {} };

const { BUILD_PHASES, BUILD_STEPS, SCRATCH_STEPS, phaseOf, buildProgressData } = await import("../shared/ontology/build/progress.ts");
const { buildBadge, buildListLabel, buildListTag } = await import("../src/features/conversation/buildBadge.ts");

test("BUILD_PHASES：5 大步；模板路 0–10、从零路 0–7 归并到 1–5，单调不减，首尾对齐", () => {
  assert.equal(BUILD_PHASES.length, 5);
  assert.deepEqual(
    BUILD_STEPS.map((_, i) => phaseOf(i, "template")),
    [1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 5],
  );
  assert.deepEqual(
    SCRATCH_STEPS.map((_, i) => phaseOf(i, "scratch")),
    [1, 1, 2, 3, 3, 4, 5, 5],
  );
  assert.equal(phaseOf(6), 4, "不写路 = 模板路（第 6 步口径 → ④ 定指标口径）");
  assert.equal(phaseOf(99, "scratch"), 5);
  assert.equal(phaseOf(-1), 1);
  assert.equal(buildProgressData({ step: 3, path: "scratch", decisions: [] }).phase, 3, "工具结果的进度带 phase");
});

test("页头标签：进行中 / 发布后 / 退出后；只有进行中才有「结束搭建」；会话列表「搭建 · X」", () => {
  assert.deepEqual(buildBadge({ kind: "ontology", active: true, step: 2, total: 5 }), { text: "正在搭建本体 · 第 2/5 步", action: "正在搭建本体 · 第 2/5 步", tone: "info", canEnd: true, endLabel: "结束搭建" });
  assert.equal(buildBadge({ kind: "ontology", active: true })!.text, "正在搭建本体 · 第 1/5 步", "没有步数时从第 1 步");
  assert.equal(buildBadge({ kind: "ontology", active: true, step: 2, target: { name: "Meta 投放复盘", layer: "scenario" } })!.text, "正在搭建场景本体 · 第 2/5 步", "新建场景本体时页头写明场景本体");
  assert.equal(buildBadge({ kind: "app", active: true })!.text, "正在新建应用");
  assert.equal(buildBadge({ kind: "integration", active: true, target: { name: "Shopify" } })!.text, "正在接入 Shopify");
  assert.equal(buildBadge({ kind: "integration", active: true })!.text, "正在接入数据");
  assert.deepEqual(buildBadge({ kind: "ontology", active: false, outcome: "published", step: 5, total: 5 }), { text: "本体已发布 · 5/5", action: "本体已发布 · 5/5", tone: "ok", canEnd: false });
  assert.equal(buildBadge({ kind: "ontology", active: false, outcome: "ended", step: 3, total: 5 }), null, "结束搭建后回到日常问答：页头只有会话名");
  assert.equal(buildBadge({ kind: "app", active: false, outcome: "idle" }), null);
  assert.deepEqual(buildBadge({ kind: "app", active: false, outcome: "published", target: { id: "app_1", name: "周报" } }), { text: "应用已发布", action: "应用已发布", tone: "ok", canEnd: false });
  assert.equal(buildBadge({ kind: "integration", active: false, outcome: "published", step: 5, total: 5 }), null, "接入不显示步数");
  assert.equal(buildBadge({ kind: "mcp", active: true } as any)!.text, "正在接入 MCP");
  assert.equal(buildBadge({ kind: "mcp", active: true, target: { name: "Notion" } } as any)!.text, "正在接入 Notion");
  assert.equal(buildBadge({ kind: "skill", active: true } as any)!.text, "正在新建技能");
  assert.equal(buildBadge({ kind: "whatever", active: true } as any)!.text, "正在搭建", "未知种类不报错");
  assert.equal(buildBadge(null), null);
  // 页头分两段（UX 审查 #9）：接入类有名字时动作与名字分开（名字截断、动作不截），结束按钮写「结束接入」
  const conn = buildBadge({ kind: "integration", active: true, target: { name: "Shopify 海外旗舰店" } })!;
  assert.deepEqual([conn.action, conn.name, conn.endLabel], ["正在接入", "Shopify 海外旗舰店", "结束接入"]);
  assert.equal(buildBadge({ kind: "mcp", active: true, target: { name: "Notion" } } as any)!.endLabel, "结束接入");
  assert.equal(buildBadge({ kind: "app", active: true })!.endLabel, "结束搭建");
  assert.equal(buildBadge({ kind: "integration", active: true })!.name, undefined, "没有名字时整句就是动作");
  // 会话列表的标签（UX 审查 #10）：搭建中 / 搭建过
  assert.equal(buildListTag({ kind: "ontology", active: true }), "搭建中");
  assert.equal(buildListTag({ kind: "ontology", active: false, outcome: "ended" }), "搭建");
  assert.equal(buildListTag(null), null);
  // 发布收尾退出的（演示走查：发布后侧栏仍是「搭建」，看着像还没完）：写「已发布」，与页头「本体已发布 · 5/5」一致
  assert.equal(buildListTag({ kind: "ontology", active: false, outcome: "published", step: 5, total: 5 }), "已发布");
  assert.equal(buildListTag({ kind: "app", active: false, outcome: "published" }), "已发布");

  assert.equal(buildListLabel({ kind: "ontology", active: true, target: { name: "DTC 投放" } }), "搭建 · DTC 投放");
  assert.equal(buildListLabel({ kind: "ontology", active: false, outcome: "ended" }, "10 月复盘"), "搭建 · 10 月复盘", "侧栏没有名字时用会话名");
  assert.equal(buildListLabel({ kind: "integration", active: false }), "搭建 · 数据接入");
  assert.equal(buildListLabel({ kind: "app", active: true }), "搭建 · 应用");
  assert.equal(buildListLabel(null), null);
});

// ---------------------------------------------------------------- 端到端（Kumi 会话）

await setupTestDb("ontology-build-mode");
await import("../server/assets/hooks");
const model = await startScriptedModel();
const app = await startApp();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await model.close();
  await teardownTestDb();
});

const { repo } = await import("../server/db/data-source.ts");
const { Memberships, Runs } = await import("../server/db/entities.ts");
const { saveDraft, getOntology } = await import("../server/ontology/defs.ts");
const { publish } = await import("../server/ontology/publish.ts");
const BM = await import("../server/engine/build-modes.ts");

const ws = app.workspace;
const ownerRow = await repo(Memberships).findOneBy({ workspaceId: ws, role: "owner" });
const owner = { workspaceId: ws, userId: ownerRow!.userId, role: "owner" as const };

const p = await app.request("/resources", "POST", { kind: "provider", name: "测试模型", data: { protocol: "openai", baseUrl: model.base, model: "onto-build", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
assert.equal(p.status, 201, p.text);

const waitRunRow = async (runId: string) => {
  for (let n = 0; n < 1500; n++) {
    const row = await repo(Runs).findOneBy({ id: runId });
    if (row && !["running", "awaiting_approval"].includes(row.status)) return row;
    await new Promise((res) => setTimeout(res, 20));
  }
  throw new Error("运行没有结束");
};
const send = async (sessionId: string, input: string) => {
  const r = await app.request(`/sessions/${sessionId}/runs`, "POST", { input });
  assert.equal(r.status, 201, r.text);
  const row = await waitRunRow(r.body.runId);
  assert.equal(row.status, "completed", JSON.stringify(row));
  return r.body.runId as string;
};
const buildOf = async (sid: string) => (await app.request(`/sessions/${sid}`)).body.session.build;
const jsonOf = (content: string) => JSON.parse(content.replace(/^\s*\[step:[^\]]+\]\s*/, "").replace(/^[^{]*/, ""));

// 公共本体草稿：只有团队维护的类型（不依赖平台集成，能直接发布），还没发布
const nativeDef = () => {
  const d = coreDef();
  return { ...d, types: d.types.filter((t) => t.origin === "native"), links: [], measures: [], metrics: [], groupingRules: [], actions: d.actions };
};
const core = await getOntology(owner, "core");
await saveDraft(owner, "core", { definition: nativeDef() as never, expectedDraftHash: core.data.draftHash });

test("页头的搭建标记取会话页与侧栏里较新的一份（演示走查：发布后侧栏已是「搭建」，页头还停在「第 3/5 步」）", async () => {
  const { freshBuild } = await import("../src/features/conversation/buildBadge.ts");
  type B = import("../shared/types.ts").SessionBuild;
  const building: B = { kind: "ontology", active: true, step: 3, total: 5, startedAt: 100 };
  const published: B = { kind: "ontology", active: false, step: 5, total: 5, outcome: "published", startedAt: 100, endedAt: 200 };
  // 会话页没收到退出事件（别的窗口发起的运行、从本体页发布、空闲退出）：侧栏那份已经退出 → 用侧栏的
  assert.deepEqual(freshBuild(building, published), published);
  assert.equal(buildBadge(freshBuild(building, published))!.text, "本体已发布 · 5/5");
  // 会话页自己收到了退出事件、侧栏还没刷新：用会话页的
  assert.deepEqual(freshBuild(published, building), published);
  // 同一次搭建、都在进行中：会话页按事件更新步数，用会话页的
  assert.deepEqual(freshBuild({ ...building, step: 4 }, building), { ...building, step: 4 });
  // 退出后又「接着搭」（新的一次搭建，开始时间更晚）：用新的那份
  const again = { ...building, step: 1, startedAt: 300 };
  assert.deepEqual(freshBuild(again, published), again);
  assert.deepEqual(freshBuild(published, again), again);
  // 只有一边有
  assert.deepEqual(freshBuild(undefined, building), building);
  assert.deepEqual(freshBuild(building, undefined), building);
  assert.equal(freshBuild(null, undefined), null);
  // 会话页这份已经过期（要重新拉一次会话，接上「已发布」卡）
  const { staleBuild } = await import("../src/features/conversation/buildBadge.ts");
  assert.equal(staleBuild(building, published), true);
  assert.equal(staleBuild(published, building), false);
  assert.equal(staleBuild(building, building), false);
});

test("POST /ontology/assistant 已删除（本体搭建在 Kumi 会话里）", async () => {
  const r = await app.request("/ontology/assistant", "POST", {});
  assert.equal(r.status, 404, r.text);
});

let sid = "";
test("Kumi 本体搭建会话：update_build_progress 驱动页头步数（第 N/5 步）、target 是在搭的本体，发 build_mode 事件", async () => {
  const seen: Record<string, any> = {};
  model.setScript("onto-build", (i: ScriptInput) => {
    if (!/你是 Kumi/.test(i.system)) return { text: "标题" };
    const n = i.toolResults.length;
    if (n === 0) {
      seen.tools = i.tools;
      return { calls: [{ id: "c1", name: "update_build_progress", args: { step: 6, decisions: [{ id: "roas", title: "ROAS 按哪种口径", recommended: "平台口径" }] } }] };
    }
    if (n === 1) {
      seen.progress = jsonOf(i.toolResults[0].content);
      return { calls: [{ id: "c2", name: "get_ontology", args: {} }] };
    }
    if (n === 2) {
      seen.ontology = jsonOf(i.toolResults[1].content);
      return { text: "现在定口径。" };
    }
    return { text: "好" };
  });
  const s = await app.request("/sessions", "POST", { build: { kind: "ontology" } });
  assert.equal(s.status, 201, s.text);
  sid = s.body.id;
  assert.equal((await buildOf(sid)).step, 1);
  const runId = await send(sid, "帮我把口径定下来");
  assert.ok(seen.tools.includes("update_build_progress"), "本体搭建模式首轮就有搭建工具");
  assert.equal(seen.progress.progress.phase, 4, "第 6 步口径 → ④ 定指标口径");
  assert.equal(seen.ontology.build.progress.phase, 4, "get_ontology 的进度也带 phase");
  const b = await buildOf(sid);
  assert.equal(b.active, true);
  assert.equal(b.step, 4);
  assert.equal(b.total, 5);
  assert.equal(b.target.id, core.id);
  assert.equal(b.target.layer, "core");
  assert.equal(b.target.name, undefined, "公共本体的默认名不当搭建对象的名字（业务名由 update_build_progress 的 name 给，见 kumi-build-naming）");
  const ev = (await eventsOfRun(runId)).filter((e: any) => e.type === "build_mode");
  assert.ok(ev.length >= 1, "发 build_mode 事件（页头实时更新）");
  assert.equal(JSON.parse((ev.at(-1) as any).data).build.step, 4);
});

test("日常问答（不在搭建里）调不到 update_build_progress，会话标记不动", async () => {
  let tools: string[] = [];
  model.setScript("onto-build", (i: ScriptInput) => {
    if (!/你是 Kumi/.test(i.system)) return { text: "标题" };
    tools = i.tools;
    return { text: "好" };
  });
  const s = await app.request("/sessions", "POST", {});
  await send(s.body.id, "上周花了多少");
  assert.ok(!tools.includes("update_build_progress"));
  assert.equal((await buildOf(s.body.id)) ?? null, null);
});

test("发布收尾：在搭这套本体的会话退出（published、5/5）；target 没有 id 但进度里记过的会话也退出；别的会话不动", async () => {
  // 另一个本体搭建会话：标记没有 target.id，但在草稿的构建进度里记过（这个会话里搭的）
  const s2 = (await app.request("/sessions", "POST", { build: { kind: "ontology" } })).body.id as string;
  const { writeBuildMeta } = await import("../server/ontology/builder-tools.ts");
  const { mergeSessionBuild } = await import("../shared/ontology/build/progress.ts");
  await writeBuildMeta(owner, "core", (d: any) => ({ build: mergeSessionBuild(d.build as Record<string, unknown> | undefined, { step: 8 }, { at: Date.now(), sessionId: s2 }).build }));
  // 本体搭建打到第 5 大步（检查并发布）
  for (const [id, step] of [[sid, 9], [s2, 8]] as const) await writeBuildMeta(owner, "core", (d: any) => ({ build: mergeSessionBuild(d.build, { step }, { at: Date.now(), sessionId: id }).build }));
  // 搭建中途发布（还在第 3 大步，例如从零搭建先发布长出来的类型再导入数据）：不退出
  const mid = (await app.request("/sessions", "POST", { build: { kind: "ontology", target: { id: core.id } } })).body.id as string;
  await writeBuildMeta(owner, "core", (d: any) => ({ build: mergeSessionBuild(d.build, { step: 4 }, { at: Date.now(), sessionId: mid }).build }));
  // 在搭别的本体的会话、接入数据的会话：不动
  const other = (await app.request("/sessions", "POST", { build: { kind: "ontology", target: { id: "onto_other", name: "别的" } } })).body.id as string;
  const integ = (await app.request("/sessions", "POST", { build: { kind: "integration", target: { name: "Shopify" } } })).body.id as string;
  assert.deepEqual((await buildOf(s2)).target, { layer: "core" }, "公共本体还是空的：不带目标的本体搭建默认搭公共本体（没有 id）");

  const r = await publish(owner, "core");
  assert.equal(r.v, 1);
  for (const id of [sid, s2]) {
    const b = await buildOf(id);
    assert.equal(b.active, false, id);
    assert.equal(b.outcome, "published");
    assert.equal(b.step, 5);
    assert.deepEqual(buildBadge(b), { text: "本体已发布 · 5/5", action: "本体已发布 · 5/5", tone: "ok", canEnd: false });
  }
  assert.equal((await buildOf(other)).active, true, "在搭别的本体");
  assert.equal((await buildOf(mid)).active, true, "搭建中途发布不算收尾");
  assert.equal((await buildOf(integ)).active, true, "接入数据");
  // 会话列表照旧带标记（「搭建 · X」）
  const list = (await app.request("/sessions")).body;
  const items = list.items ?? list.sessions ?? list;
  assert.equal(items.find((x: any) => x.id === sid)?.build?.outcome, "published");
});

test("finishOntologyBuilds 纯函数：按 target.id 匹配；没有 id 时按草稿进度里记过的会话", async () => {
  const { isBuildingOntology, buildSessionsOf, midBuild } = await import("../server/ontology/build/finish-builds.ts");
  const built = buildSessionsOf({ step: 3, sessionId: "s_a", sessions: { s_b: {} }, createdInSession: "s_c" });
  assert.deepEqual([...built].sort(), ["s_a", "s_b", "s_c"]);
  assert.equal(isBuildingOntology({ kind: "ontology", active: true, target: { id: "o1" } }, "x", "o1", built), true);
  assert.equal(isBuildingOntology({ kind: "ontology", active: true, target: { id: "o2" } }, "s_a", "o1", built), false, "有 id 时只看 id");
  assert.equal(isBuildingOntology({ kind: "ontology", active: true }, "s_b", "o1", built), true);
  assert.equal(isBuildingOntology({ kind: "ontology", active: true }, "s_z", "o1", built), false);
  assert.equal(isBuildingOntology({ kind: "ontology", active: false, target: { id: "o1" } }, "x", "o1", built), false);
  assert.equal(isBuildingOntology({ kind: "app", active: true, target: { id: "o1" } }, "x", "o1", built), false);
  assert.equal(midBuild({ sessions: { a: { step: 4, decisions: [] }, b: { step: 9, decisions: [] }, c: { step: 6, path: "scratch", decisions: [] } } }, "a"), true);
  assert.equal(midBuild({ sessions: { b: { step: 9, decisions: [] } } }, "b"), false);
  assert.equal(midBuild({ sessions: { c: { step: 6, path: "scratch", decisions: [] } } }, "c"), false, "从零路第 6 步 = 第 5 大步");
  assert.equal(midBuild({}, "z"), false, "没有记录：当作收尾");
  assert.equal(midBuild({ scratch: { imports: [{ sessionId: "z", type: "x" }] } }, "z"), true, "从文件长出的类型还没导入：发布是为了导入");
  assert.equal(midBuild({ scratch: { imports: [{ sessionId: "z", type: "x", importedAt: 1 }] } }, "z"), false);
  void BM;
});
