/**
 * 企划与资产补齐的地基（docs/superpowers/specs/2026-11-19-plan-and-assets-design.md §1「前置的去硬编码」、§4、§5.1）：
 * 第三个官方模块「企划」只是注册表一条——工具、搭建模式开关、BUILD_TOOL_KINDS、编辑器地址都从注册表派生；
 * 新资产类型 plan（业务表 plans / 待采用候选 plan_candidates）与 design_spec（明细表 asset_design_specs）能建、进回收站、彻底删除时清干净。
 */
import { type ToolInvocation } from "../server/engine/agent-types.ts";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow, countRows } from "./helpers/db.ts";

await setupTestDb("plan-assets-foundation");
await import("../server/assets/hooks");
const { resource, now } = await import("../server/store");
const { compileTools } = await import("../server/engine/tools");
const { BACKGROUND_CONTEXT } = await import("../server/engine/agent-types.ts");
const { kumiAgentId, resolveKumiConfig } = await import("../server/engine/kumi.ts");
const BM = await import("../server/engine/build-modes.ts");
const { setModuleEnabled, getModuleSettings } = await import("../server/modules/settings.ts");
const { createAsset, trashAsset, purgeAsset, getAsset, updateAsset } = await import("../server/assets/repo.ts");
const { OFFICIAL_MODULES, MODULE_IDS, moduleOf } = await import("../shared/modules/registry.ts");
const { BUILD_TOOL_KINDS } = await import("../shared/build-tools.ts");
const { SESSION_BUILD_KINDS } = await import("../shared/assistant.ts");
const { KUMI_BUILTIN_GROUPS } = await import("../shared/builtin-skills.ts");
const { moduleUrl } = await import("../server/modules/tools.ts");
const { adapterFor } = await import("../server/modules/adapter.ts");
import type { Context } from "../server/store";
import type { SessionBuild, SessionBuildKind } from "../shared/types";
import type { ToolContext } from "../server/engine/tools";

after(async () => {
  await teardownTestDb();
});

const ws = "ws_plan_found";
await seedWorkspace({ workspaceId: ws, userId: "u_pf_owner", name: "PF" });
const owner: Context = { workspaceId: ws, userId: "u_pf_owner", role: "owner" };

let n = 0;
async function buildRun(kind: SessionBuildKind) {
  const sid = `s_pf_${++n}`;
  const aid = await kumiAgentId(owner);
  const build: SessionBuild = { kind, active: true, startedAt: Date.now() };
  await insertRow("sessions", { id: sid, workspaceId: ws, agentId: aid, name: "企划", createdAt: now(), updatedAt: now(), build: JSON.stringify(build) });
  const runId = `run_${sid}`;
  await insertRow("runs", { id: runId, workspaceId: ws, sessionId: sid, status: "running", mode: "live", snapshot: "{}", createdAt: now() });
  const tc: ToolContext = { ctx: owner, agentId: aid, runId, sessionId: sid, skills: [], activated: new Map(), labels: new Map(), approvalPolicy: new Map(), idempotent: new Map(), depth: 0, chain: [aid], mcpServers: [], mcpConnections: [], build };
  tc.effectiveCfg = BM.withBuildFlags(await resolveKumiConfig(owner, await resource(owner, aid, "agent")), kind, owner.role);
  const tools = await compileTools(tc);
  const inv: ToolInvocation = { invocationId: "i", operationId: tc.runId, turnId: "t", getMemo: async () => undefined, setMemo: async () => {} };
  const call = async (name: string, params: unknown) => {
    const tool = tools.find((t) => t.name === name);
    assert.ok(tool, "应编译出 " + name);
    const r = await tool!.execute("c", params as never, () => {}, tc, inv, BACKGROUND_CONTEXT);
    const text = String((r.content as { text: string }[]).map((b) => b.text).join("\n"));
    return { isError: !!(r as { isError?: boolean }).isError, text };
  };
  return { tools, call, tc };
}
const moduleParam = (tools: { name: string; parameters: unknown }[]) =>
  JSON.stringify((tools.find((t) => t.name === "module_create")?.parameters as { properties: { module: unknown } } | undefined)?.properties.module ?? null);

test("registry drives tools and build modes", async () => {
  // 注册表：三个模块，企划在最后；每条有搭建开关、编辑器地址、工具里的叫法
  assert.deepEqual(MODULE_IDS, ["landing_page", "form", "plan"]);
  assert.equal(moduleOf("plan"), "plan");
  const plan = OFFICIAL_MODULES.find((m) => m.id === "plan")!;
  assert.equal(plan.editorFlag, "planEditor");
  assert.equal(plan.url("p 1"), "#/plans/p%201");
  assert.equal(plan.toolLabel, "企划");
  assert.equal(OFFICIAL_MODULES.find((m) => m.id === "form")!.url("f1"), "#/forms/f1");
  assert.equal(OFFICIAL_MODULES.find((m) => m.id === "landing_page")!.url("l1"), "#/landing-pages/l1");
  assert.equal(moduleUrl("plan", "p1"), "#/plans/p1");
  // 默认开着
  assert.equal((await getModuleSettings(ws)).plan, true);

  for (const m of OFFICIAL_MODULES) {
    // 搭建种类、搭建开关、模块工具能用的搭建、内置技能组都按注册表来
    assert.ok(SESSION_BUILD_KINDS.includes(m.buildKind), m.id);
    assert.equal((BM.withBuildFlags({} as never, m.buildKind, "editor") as Record<string, unknown>)[m.editorFlag], true, m.id);
    for (const other of OFFICIAL_MODULES) if (other.id !== m.id) assert.equal((BM.withBuildFlags({} as never, m.buildKind, "editor") as Record<string, unknown>)[other.editorFlag], false);
    assert.equal((BM.withBuildFlags({} as never, m.buildKind, "member") as Record<string, unknown>)[m.editorFlag], false, "成员进不了搭建");
    for (const tool of ["module_create", "module_read", "module_edit", "module_undo", "module_publish", "module_stats"]) assert.ok(BUILD_TOOL_KINDS[tool].includes(m.buildKind), `${tool} ${m.id}`);
    assert.ok(BUILD_TOOL_KINDS.end_build.includes(m.buildKind));
    assert.ok(KUMI_BUILTIN_GROUPS.some((g) => g.id === m.editorFlag), m.editorFlag);
  }
  // 落地页专用的工具仍只在落地页搭建里
  assert.deepEqual(BUILD_TOOL_KINDS.figma_read, ["landing_page"]);

  // 三个模块都开着：每种模块搭建里 module 参数列出三个
  for (const m of OFFICIAL_MODULES) {
    const r = await buildRun(m.buildKind);
    const schema = moduleParam(r.tools);
    for (const id of MODULE_IDS) assert.ok(schema.includes(`"${id}"`), `${m.id} 搭建里应列出 ${id}：${schema}`);
    assert.equal(r.tools.some((t) => t.name === "figma_read"), m.id === "landing_page", "Figma 只在落地页搭建里");
  }

  // 企划的适配器随编辑层工具注册（Task 8）：module_create 建出企划；只有企划搭建里有 module_adopt
  assert.ok(adapterFor("plan"));
  const pr = await buildRun("plan");
  const c = await pr.call("module_create", { module: "plan", name: "春季企划" });
  assert.equal(c.isError, false, c.text);
  assert.ok(pr.tools.some((t) => t.name === "module_adopt"));
  assert.ok(!(await buildRun("form")).tools.some((t) => t.name === "module_adopt"));

  // 关掉企划：module 参数不再有 plan，进不了企划搭建；表单 / 落地页照旧
  await setModuleEnabled(owner, "plan", false);
  try {
    const r = await buildRun("landing_page");
    const schema = moduleParam(r.tools);
    assert.ok(!schema.includes('"plan"'), schema);
    assert.ok(schema.includes('"landing_page"') && schema.includes('"form"'), schema);
    await assert.rejects(BM.startBuild(owner, "s_pf_1", "plan"), (e: { code?: string }) => e.code === "module_disabled");
    // 三个都关：企划搭建里一个模块工具都不挂
    await setModuleEnabled(owner, "form", false);
    await setModuleEnabled(owner, "landing_page", false);
    const off = await buildRun("plan");
    assert.equal(moduleParam(off.tools), "null", "模块都关掉时不挂模块工具");
  } finally {
    for (const id of MODULE_IDS) await setModuleEnabled(owner, id, true);
  }
  // 关掉别的模块不影响企划：只开企划时 module 参数只有 plan
  await setModuleEnabled(owner, "form", false);
  await setModuleEnabled(owner, "landing_page", false);
  try {
    const only = await buildRun("plan");
    assert.deepEqual(JSON.parse(moduleParam(only.tools)), { type: "string", const: "plan" });
  } finally {
    for (const id of MODULE_IDS) await setModuleEnabled(owner, id, true);
  }
});

test("plan and design_spec assets purge clean", async () => {
  const t = Date.now();
  // 企划：资产 + 业务表；默认私有；可进回收站、进了不删业务行；彻底删除清业务表、版本、修订与图片引用
  const plan = await createAsset(owner, "plan", "春季上新企划", null);
  assert.equal(plan.kind, "plan");
  assert.equal(plan.visibility, "private");
  await insertRow("plans", { id: plan.id, workspaceId: ws, draftSha: "", draftSize: 0, draftRev: 1, stage: "messaging", updatedAt: t });
  await insertRow("plan_candidates", { planId: plan.id, act: "outline", workspaceId: ws, contentSha: "", contentSize: 0, baseRev: 1, baseKey: "k", hash: "h", inputDigest: null, label: "构成", trigger: "chat", prompt: null, sessionId: null, createdBy: owner.userId, createdAt: t });
  await insertRow("module_revisions", { assetId: plan.id, rev: 1, workspaceId: ws, label: "init", source: "user", snapshotSha: "", snapshotSize: 0, sessionId: null, createdAt: t });
  await insertRow("module_media", { id: "mm_pf_1", workspaceId: ws, ownerAssetId: plan.id, sha256: "b".repeat(64), mime: "image/png", bytes: 10, fileAssetId: null, createdAt: t });
  await trashAsset(owner, plan.id);
  assert.ok((await getAsset(owner, plan.id, { includeDeleted: true, withData: false })).deletedAt);
  assert.equal(await countRows("plans", { id: plan.id }), 1, "进回收站不删业务数据");
  await purgeAsset(owner, plan.id);
  assert.equal(await countRows("plans", { id: plan.id }), 0);
  assert.equal(await countRows("plan_candidates", { planId: plan.id }), 0);
  assert.equal(await countRows("module_revisions", { assetId: plan.id }), 0);
  assert.equal(await countRows("module_media", { ownerAssetId: plan.id }), 0);

  // 设计规范：明细行随资产写、读回、改了留版本；可放进目录与回收站；彻底删除清明细、版本与图片引用
  const folder = await createAsset(owner, "folder", "品牌", null);
  const spec = { brandName: "Kumi", colors: [{ name: "主色", hex: "#112233", usage: "按钮", percentage: 100 }], fonts: [], tone: "亲切" };
  const ds = await createAsset(owner, "design_spec", "Kumi 品牌规范", { ...spec, status: "draft" }, { parentId: folder.id });
  assert.equal(ds.kind, "design_spec");
  assert.equal(await countRows("asset_design_specs", { id: ds.locatorId }), 1);
  const read = await getAsset(owner, ds.id);
  assert.equal(read.data.brandName, "Kumi");
  assert.equal(read.data.status, "draft");
  assert.equal(read.data.colors[0].hex, "#112233");
  assert.equal((read.summary as { brandName?: string }).brandName, "Kumi");
  await updateAsset(owner, ds.id, { data: { ...spec, brandName: "Kumi Studio", status: "generated" } });
  const v2 = await getAsset(owner, ds.id);
  assert.equal(v2.data.brandName, "Kumi Studio");
  assert.equal(v2.version, 1, "设计规范有版本历史");
  await insertRow("module_media", { id: "mm_pf_2", workspaceId: ws, ownerAssetId: ds.id, sha256: "c".repeat(64), mime: "image/png", bytes: 10, fileAssetId: null, createdAt: t });
  await trashAsset(owner, ds.id);
  assert.equal(await countRows("asset_design_specs", { id: ds.locatorId }), 1, "进回收站不删明细");
  await purgeAsset(owner, ds.id);
  assert.equal(await countRows("asset_design_specs", { id: ds.locatorId }), 0);
  assert.equal(await countRows("module_media", { ownerAssetId: ds.id }), 0);
  assert.equal(await countRows("asset_versions", { assetId: ds.id }), 0);
});

test("plan routes round-trip and assets open in their pages", async () => {
  const { parseHash, toHash } = await import("../src/app/routes.ts");
  const { assetRoute } = await import("../src/app/assetRoute.ts");
  const cases: [string, unknown][] = [
    ["#/plans", { name: "plans" }],
    ["#/plans/new", { name: "planNew" }],
    ["#/plans/plan_1", { name: "planEdit", id: "plan_1" }],
    ["#/plans/plan_1/outline", { name: "planEdit", id: "plan_1", step: "outline" }],
    ["#/plans/plan_1/wireframe", { name: "planEdit", id: "plan_1", step: "wireframe" }],
  ];
  for (const [hash, route] of cases) {
    assert.deepEqual(parseHash(hash), route, hash);
    assert.equal(toHash(route as never), hash);
  }
  assert.deepEqual(parseHash("#/plans/plan_1/bogus"), { name: "planEdit", id: "plan_1" });
  assert.equal(toHash({ name: "planEdit", id: "plan_1", step: "requirements" }), "#/plans/plan_1");
  assert.deepEqual(assetRoute("plan", "plan_1"), { name: "planEdit", id: "plan_1" });
  assert.deepEqual(assetRoute("design_spec", "ds_1"), { name: "asset", assetId: "ds_1" });
  // 注册表里的编辑器地址与前端路由一致
  for (const m of OFFICIAL_MODULES) assert.deepEqual(parseHash(m.url("x_1")), assetRoute(m.assetKind, "x_1"), m.id);
});

test("asset library lists match the server: folderable and trashable kinds", async () => {
  const lib = await import("../src/features/assets/library.ts");
  const { FOLDERABLE } = await import("../server/assets/repo.ts");
  const { TRASHABLE } = await import("../server/assets/api.ts");
  // 前端「移动到…」「移到回收站」与服务端同一张表（之前漏了表单、落地页、组件：移动菜单不出现，删除说「无法恢复」）
  assert.deepEqual([...lib.FOLDERABLE].sort(), [...FOLDERABLE].sort());
  assert.deepEqual([...lib.TRASHABLE].sort(), [...TRASHABLE].sort());
  for (const kind of ["form", "lp_component", "plan", "design_spec"] as const) assert.equal(lib.trashWithoutConfirm({ kind }), true, kind);
  // 落地页进回收站即下线：先确认，说清下线与恢复后要再发布
  assert.equal(lib.trashWithoutConfirm({ kind: "landing_page" }), false);
  const copy = lib.deleteCopy({ kind: "landing_page", name: "春季", deletedAt: null });
  assert.equal(copy.confirmLabel, "移到回收站");
  assert.match(copy.description, /下线/);
});
