/**
 * 官方模块的 AI 编辑层（docs/superpowers/specs/2026-11-18-official-modules-design.md §6、§14-1）：
 * 绑定资产的搭建会话里，Agent 用 module_create / module_read / module_edit / module_undo / module_publish / module_stats 改表单与落地页。
 * 这里用测试内注册的假适配器（change = 字符串、内容 = 字符串）核对编辑层本身：乐观锁（baseRev）、修订记录、module_edited 事件、
 * 撤回只在没人手改过时生效、发布要确认、模块关掉后工具不挂。
 */
import { type ToolInvocation } from "../server/engine/agent-types.ts";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow, countRows, eventsOfRun } from "./helpers/db.ts";

await setupTestDb("module-edit-layer");
await import("../server/assets/hooks");
const { resource, now } = await import("../server/store");
const { compileTools, toolNeedsApproval } = await import("../server/engine/tools");
const { BACKGROUND_CONTEXT } = await import("../server/engine/agent-types.ts");
const { kumiAgentId, resolveKumiConfig } = await import("../server/engine/kumi.ts");
const BM = await import("../server/engine/build-modes.ts");
const { registerModuleAdapter, staleRev } = await import("../server/modules/adapter.ts");
const { recordRevision } = await import("../server/modules/revisions.ts");
const { setModuleEnabled } = await import("../server/modules/settings.ts");
const { createAsset } = await import("../server/assets/repo.ts");
import type { Context } from "../server/store";
import type { SessionBuild } from "../shared/types";
import type { ToolContext } from "../server/engine/tools";
import type { ModuleAdapter } from "../server/modules/adapter.ts";
import type { ModuleId } from "../shared/modules/registry.ts";

after(async () => {
  await teardownTestDb();
});

const ws = "ws_module_edit";
await seedWorkspace({ workspaceId: ws, userId: "u_me_owner", name: "ME" });
const owner: Context = { workspaceId: ws, userId: "u_me_owner", role: "owner" };

/** 假适配器：内容是一个字符串，存在内存里 */
const store = new Map<string, { rev: number; content: string }>();
let published = 0;
function fake(id: ModuleId): ModuleAdapter<string> {
  const get = (aid: string) => {
    const s = store.get(aid);
    if (!s) throw new Error("没有这份内容");
    return s;
  };
  return {
    id,
    async create(ctx, input) {
      const a = await createAsset(ctx, id, input.name, null);
      store.set(a.id, { rev: 1, content: String(input.initial ?? "") });
      return { id: a.id, rev: 1 };
    },
    async read(_c, aid) {
      const s = get(aid);
      return { rev: s.rev, content: s.content };
    },
    async applyChange(_c, aid, baseRev, change) {
      const s = get(aid);
      if (s.rev !== baseRev) staleRev(s.rev);
      s.rev += 1;
      s.content = change;
      return { rev: s.rev, summary: [`内容改成 ${change}`], event: { content: change } };
    },
    async snapshot(_c, aid) {
      const s = get(aid);
      return { rev: s.rev, snapshot: s.content };
    },
    async restore(_c, aid, snapshot, baseRev) {
      const s = get(aid);
      if (s.rev !== baseRev) staleRev(s.rev);
      s.rev += 1;
      s.content = snapshot;
      return { rev: s.rev, event: { content: snapshot } };
    },
    async publish() {
      published += 1;
      return { url: "https://example.com/p", version: 1, status: "published" };
    },
    async publishPreview() {
      return { url: "https://example.com/p", summary: ["首次发布"], blocking: [] };
    },
    async stats() {
      return { views: 3 };
    },
  };
}
// 真适配器（server/forms/adapter.ts）随编辑层工具加载时注册：先加载，再用假适配器盖掉
await import("../server/modules/tools.ts");
registerModuleAdapter(fake("form"));
registerModuleAdapter(fake("landing_page"));

let n = 0;
async function moduleRun(kind: "form" | "landing_page") {
  const sid = `s_me_${++n}`;
  const aid = await kumiAgentId(owner);
  const build: SessionBuild = { kind, active: true, startedAt: Date.now() };
  await insertRow("sessions", { id: sid, workspaceId: ws, agentId: aid, name: "改落地页", createdAt: now(), updatedAt: now(), build: JSON.stringify(build) });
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
    return { isError: !!(r as { isError?: boolean }).isError, text, json: (() => { try { return JSON.parse(text.slice(text.indexOf("{"))); } catch { return null; } })() };
  };
  return { sid, runId, tc, tools, call };
}

const MODULE_TOOLS = ["module_create", "module_read", "module_edit", "module_undo", "module_publish", "module_stats"];

test("module_create 建资产、会话的搭建目标指向它", async () => {
  const r = await moduleRun("landing_page");
  const c = await r.call("module_create", { module: "landing_page", name: "双 11 落地页", initial: "a" });
  assert.equal(c.isError, false, c.text);
  assert.ok(c.json.id);
  assert.equal(c.json.rev, 1);
  const b = await BM.readSessionBuild(ws, r.sid);
  assert.equal(b?.target?.id, c.json.id);
  const read = await r.call("module_read", { id: c.json.id });
  assert.equal(read.isError, false, read.text);
  assert.equal(read.json.rev, 1);
  assert.equal(read.json.content, "a");
});

test("stale baseRev is rejected with current rev", async () => {
  const r = await moduleRun("landing_page");
  const c = await r.call("module_create", { module: "landing_page", name: "P1", initial: "a" });
  store.get(c.json.id)!.rev = 3;
  const e = await r.call("module_edit", { id: c.json.id, baseRev: 2, label: "改标题", change: "b" });
  assert.equal(e.isError, true, e.text);
  assert.match(e.text, /stale_rev/);
  assert.match(e.text, /3/);
  assert.equal(store.get(c.json.id)!.content, "a");
  assert.equal(await countRows("module_revisions", { assetId: c.json.id }), 0);
});

test("edit records revision and emits module_edited", async () => {
  const r = await moduleRun("landing_page");
  const c = await r.call("module_create", { module: "landing_page", name: "P2", initial: "a" });
  store.get(c.json.id)!.rev = 3;
  const e = await r.call("module_edit", { id: c.json.id, baseRev: 3, label: "改标题", change: "b" });
  assert.equal(e.isError, false, e.text);
  assert.equal(e.json.rev, 4);
  assert.deepEqual(e.json.summary, ["内容改成 b"]);
  assert.equal(await countRows("module_revisions", { assetId: c.json.id, source: "ai" }), 1);
  const evs = await eventsOfRun(r.runId, "module_edited");
  assert.equal(evs.length, 1);
  const d = JSON.parse(evs[0].data);
  assert.equal(d.assetId, c.json.id);
  assert.equal(d.module, "landing_page");
  assert.equal(d.rev, 4);
  assert.equal(d.baseRev, 3);
  assert.equal(d.label, "改标题");
  assert.equal(d.content, "b");
});

test("undo restores previous snapshot only when untouched", async () => {
  const r = await moduleRun("form");
  const c = await r.call("module_create", { module: "form", name: "报名表", initial: "a" });
  const id = c.json.id;
  const e1 = await r.call("module_edit", { id, baseRev: 1, label: "加一题", change: "b" });
  assert.equal(e1.isError, false, e1.text);
  const u1 = await r.call("module_undo", { id });
  assert.equal(u1.isError, false, u1.text);
  assert.equal(store.get(id)!.content, "a");
  assert.equal(u1.json.rev, 3);
  const evs = await eventsOfRun(r.runId, "module_edited");
  assert.equal(JSON.parse(evs.at(-1)!.data).content, "a");
  // 撤回过的那一笔不能再撤一次
  const again = await r.call("module_undo", { id });
  assert.equal(again.isError, true, again.text);
  assert.equal(store.get(id)!.content, "a");

  // AI 改完之后有人在编辑器里手改过：撤回被拒、内容不动
  const e2 = await r.call("module_edit", { id, baseRev: 3, label: "改选项", change: "c" });
  assert.equal(e2.isError, false, e2.text);
  const s = store.get(id)!;
  await recordRevision(owner, { assetId: id, rev: s.rev + 1, label: "手动修改", source: "user", snapshot: s.content });
  s.rev += 1;
  s.content = "d";
  const u2 = await r.call("module_undo", { id });
  assert.equal(u2.isError, true, u2.text);
  assert.equal(store.get(id)!.content, "d");
});

test("publish requires approval", async () => {
  const r = await moduleRun("landing_page");
  assert.equal(await toolNeedsApproval(r.tc, "module_publish", { id: "x", action: "publish" }), true);
  assert.equal(await toolNeedsApproval(r.tc, "module_read", { id: "x" }), false);
  assert.ok(r.tc.forced?.get("module_publish"), "Solo / 免确认名单也不放行");
  const c = await r.call("module_create", { module: "landing_page", name: "P3", initial: "a" });
  const pv = await r.tc.previews!.get("module_publish")!({ id: c.json.id, action: "publish" });
  assert.equal(pv?.component, "module_publish");
  assert.deepEqual((pv!.data as { summary: string[] }).summary, ["首次发布"]);
  const p = await r.call("module_publish", { id: c.json.id, action: "publish" });
  assert.equal(p.isError, false, p.text);
  assert.equal(published, 1);
  assert.equal(p.json.url, "https://example.com/p");
  const st = await r.call("module_stats", { id: c.json.id });
  assert.equal(st.isError, false, st.text);
  assert.equal(st.json.stats.views, 3);
});

test("tools hidden when module disabled", async () => {
  await setModuleEnabled(owner, "form", false);
  const r = await moduleRun("landing_page");
  const create = r.tools.find((t) => t.name === "module_create");
  assert.ok(create);
  const schema = JSON.stringify((create!.parameters as { properties: { module: unknown } }).properties.module);
  assert.ok(!schema.includes('"form"'), schema);
  assert.ok(schema.includes('"landing_page"'), schema);
  // 关掉的模块：已有资产的 id 也不能改
  const f = await createAsset(owner, "form", "旧表单", null);
  store.set(f.id, { rev: 1, content: "x" });
  const e = await r.call("module_edit", { id: f.id, baseRev: 1, label: "改", change: "y" });
  assert.equal(e.isError, true);
  assert.match(e.text, /module_disabled/);

  // 模块全关（企划也关）时一个模块工具都不挂
  await setModuleEnabled(owner, "landing_page", false);
  await setModuleEnabled(owner, "plan", false);
  const r2 = await moduleRun("landing_page");
  for (const name of MODULE_TOOLS) assert.ok(!r2.tools.some((t) => t.name === name), name + " 不应挂上");
  await setModuleEnabled(owner, "form", true);
  await setModuleEnabled(owner, "landing_page", true);
  await setModuleEnabled(owner, "plan", true);
});

test("没注册适配器的模块：工具说清楚，不抛异常", async () => {
  const { _unregisterModuleAdapterForTests } = await import("../server/modules/adapter.ts");
  _unregisterModuleAdapterForTests("form");
  try {
    const r = await moduleRun("form");
    const c = await r.call("module_create", { module: "form", name: "X" });
    assert.equal(c.isError, true);
    assert.match(c.text, /module_unavailable/);
  } finally {
    registerModuleAdapter(fake("form"));
  }
});

test("修订每个资产只留最近 50 条", async () => {
  const a = await createAsset(owner, "landing_page", "留 50 条", null);
  for (let i = 1; i <= 55; i++) await recordRevision(owner, { assetId: a.id, rev: i, label: `第 ${i} 笔`, source: i % 2 ? "ai" : "user", snapshot: String(i), sessionId: "s_x" });
  assert.equal(await countRows("module_revisions", { assetId: a.id }), 50);
  assert.equal(await countRows("module_revisions", { assetId: a.id, rev: 5 }), 0);
  assert.equal(await countRows("module_revisions", { assetId: a.id, rev: 6 }), 1);
});

test("表单 / 落地页搭建：模块关掉时进不去；进去后带上对应的内置技能", async () => {
  const { builtinNamesFor } = await import("../shared/builtin-skills.ts");
  assert.ok(builtinNamesFor(BM.withBuildFlags({} as never, "form", "editor"), { sandbox: false, publish: false }).includes("form-designer"));
  assert.ok(builtinNamesFor(BM.withBuildFlags({} as never, "landing_page", "owner"), { sandbox: false, publish: false }).includes("lp-generation"));
  assert.deepEqual(BM.withBuildFlags({} as never, "form", "member").formEditor, false);
  await setModuleEnabled(owner, "form", false);
  try {
    await assert.rejects(BM.startBuild(owner, "s_me_1", "form"), (e: { code?: string }) => e.code === "module_disabled");
  } finally {
    await setModuleEnabled(owner, "form", true);
  }
});
