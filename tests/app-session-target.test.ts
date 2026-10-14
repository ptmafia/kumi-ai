/**
 * 应用搭建只改这个对话的应用（2026-10-14 晚复测 P0）：会话自己的应用从没建成（搭建目标没有 id），用户说「图谱是空白的，修一下」，
 * Kumi 按名字搜到用户另一个应用「Ontology Atlas」，没问就 open_app_project 并在沙箱里装依赖 / 构建 / 预览。
 * 规则：open_app_project 只打开这个对话关联的应用，或用户这一轮明确点名（消息 / 插话里写了名字）、在提问卡上选了的应用；
 * 否则退回说明（先 ask_user 问），沙箱里什么也不写。重新进入的提示词也说清楚：目标没有 id 时不去资产库按名字找别的应用。
 */
import { type ToolInvocation } from "../server/engine/agent-types.ts";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow } from "./helpers/db.ts";

await setupTestDb("app-session-target");
await import("../server/assets/hooks");
const { startAppsPlatform, addMember, publishTestApp } = await import("./helpers/apps.ts");
const platform = await startAppsPlatform();
const { resource, now, id } = await import("../server/store");
const { compileTools } = await import("../server/engine/tools");
const { prepareSandbox } = await import("../server/engine/sandbox");
const { startFakeSandbox } = await import("./helpers/fake-sandbox");
const { BACKGROUND_CONTEXT } = await import("../server/engine/agent-types.ts");
const { kumiAgentId, resolveKumiConfig } = await import("../server/engine/kumi.ts");
const BM = await import("../server/engine/build-modes.ts");
const { mentionsApp } = await import("../server/engine/apps/session-target.ts");
import type { Context } from "../server/store";
import type { SessionBuild } from "../shared/types";
import type { ToolContext } from "../server/engine/tools";

const sbx = await startFakeSandbox();
after(async () => {
  await sbx.stop();
  await platform.close();
  await teardownTestDb();
});

const ws = "ws_app_target";
await seedWorkspace({ workspaceId: ws, userId: "u_at_owner", name: "AT" });
const owner: Context = { workspaceId: ws, userId: "u_at_owner", role: "owner" };
const other = await addMember(ws, "u_at_other", "editor");
process.env.CF_SANDBOX_URL = sbx.url;
process.env.CF_SANDBOX_TOKEN = sbx.token;
{
  const { repo } = await import("../server/db/data-source.ts");
  const { Workspaces } = await import("../server/db/entities.ts");
  const { updateRows } = await import("./helpers/db.ts");
  const row = await repo(Workspaces).findOneByOrFail({ id: ws });
  const keep = JSON.parse(row.settings || "{}");
  await updateRows("workspaces", { id: ws }, { settings: JSON.stringify({ ...keep, publish: { enabled: true } }) });
}
const cc = BACKGROUND_CONTEXT;

let n = 0;
/** Kumi 在应用搭建里的一次运行（与 wiring 运行开始时的编译一致）：build 是会话标记，userText 是这一轮用户说的话 */
async function kumiRun(ctx: Context, o: { build: SessionBuild; userText: string; sid?: string }) {
  const sid = o.sid ?? `s_at_${++n}`;
  const aid = await kumiAgentId(ctx);
  if (!o.sid) await insertRow("sessions", { id: sid, workspaceId: ws, agentId: aid, name: "s", createdAt: now(), updatedAt: now(), build: JSON.stringify(o.build) });
  const runId = `run_${sid}_${++n}`;
  await insertRow("runs", { id: runId, workspaceId: ws, sessionId: sid, status: "running", mode: "live", snapshot: "{}", createdAt: now() });
  const tc: ToolContext = { ctx, agentId: aid, runId, sessionId: sid, skills: [], activated: new Map(), labels: new Map(), approvalPolicy: new Map(), idempotent: new Map(), depth: 0, chain: [aid], mcpServers: [], mcpConnections: [], build: o.build, userText: o.userText };
  tc.effectiveCfg = BM.withBuildFlags(await resolveKumiConfig(ctx, await resource(ctx, aid, "agent")), "app", ctx.role);
  const setup = await prepareSandbox(ctx, sid, []);
  assert.ok("env" in setup);
  tc.env = setup.env;
  const tools = await compileTools(tc);
  const inv: ToolInvocation = { invocationId: "i", operationId: tc.runId, turnId: "t", getMemo: async () => undefined, setMemo: async () => {} };
  const open = async (params: unknown, name = "open_app_project") => {
    const tool = tools.find((t) => t.name === name);
    assert.ok(tool, "应编译出 " + name);
    const r = await tool!.execute("c", params as never, () => {}, tc, inv, cc);
    const text = String((r.content as { text: string }[])[0].text);
    return { isError: !!(r as { isError?: boolean }).isError, text };
  };
  return { sid, runId, env: setup.env, open, tc };
}

// 用户自己的另一个应用（别的会话做的）、另一个成员的应用
const atlas = await publishTestApp(owner, "Ontology Atlas");
const othersApp = await publishTestApp(other, "达人报价收集");
const unbuilt: SessionBuild = { kind: "app", target: { name: "Meta 花费与 ROAS 日报看板" }, active: true, startedAt: Date.now() };

test("会话的应用从没建成、用户说「图谱是空白的，修一下」：按名字打开别的应用被退回，要求先问；沙箱里没写任何东西", async () => {
  const r = await kumiRun(owner, { build: unbuilt, userText: "图谱是空白的，修一下" });
  const byName = await r.open({ app: "Ontology Atlas" });
  assert.equal(byName.isError, true, byName.text);
  assert.match(byName.text, /没有打开「Ontology Atlas」/);
  assert.match(byName.text, /ask_user/);
  assert.match(byName.text, /是要改「Ontology Atlas」吗/);
  const byId = await r.open({ app: atlas.id });
  assert.equal(byId.isError, true, "按 id 也一样");
  const others = await r.open({ app: othersApp.id });
  assert.equal(others.isError, true, "别人的应用也一样");
  assert.equal((await r.env.fileInfo("/home/user/projects", cc)).ok && (await r.env.listDir("/home/user/projects", cc)).ok ? ((await r.env.listDir("/home/user/projects", cc)) as { value: unknown[] }).value.length : 0, 0, "沙箱里没有恢复任何项目");
  // 打开会话自己的（没建成的）应用：说明没有源码，不要去资产库按名字找
  const own = await r.open({ app: "Meta 花费与 ROAS 日报看板" });
  assert.equal(own.isError, true);
  assert.match(own.text, /还没有发布过/);
  assert.match(own.text, /不要去资产库按名字找别的应用/);
});

test("用户在提问卡上选了「改「Ontology Atlas」」之后才能打开；选了「不是」时仍然退回", async () => {
  const r = await kumiRun(owner, { build: unbuilt, userText: "图谱是空白的，修一下" });
  const form = { type: "object", properties: { target: { type: "string", title: "是要改「Ontology Atlas」吗？", oneOf: [{ const: "atlas", title: "改「Ontology Atlas」" }, { const: "here", title: "不是，在这个对话里接着做" }] } }, required: ["target"] };
  const ask = (answer: string) =>
    insertRow("actions", { id: id("act"), workspaceId: ws, runId: r.runId, toolCallId: "q" + answer, name: "提问", args: JSON.stringify({ title: "是要改「Ontology Atlas」吗？", form }), status: "answered", kind: "question", answer: JSON.stringify({ target: answer }), createdAt: now(), updatedAt: now() });
  await ask("here");
  assert.equal((await r.open({ app: "Ontology Atlas" })).isError, true, "选了「不是」");
  await ask("atlas");
  const ok = await r.open({ app: "Ontology Atlas" });
  assert.equal(ok.isError, false, ok.text);
  assert.equal(JSON.parse(ok.text).app.id, atlas.id);
});

test("用户这一轮点了名（消息里、或运行中的插话里写了应用名）可以直接打开", async () => {
  const named = await kumiRun(owner, { build: unbuilt, userText: "Ontology Atlas 的图谱是空白的，修一下" });
  assert.equal((await named.open({ app: atlas.id })).isError, false);
  const steered = await kumiRun(owner, { build: unbuilt, userText: "图谱是空白的，修一下" });
  await insertRow("events", { workspaceId: ws, runId: steered.runId, type: "steered", data: JSON.stringify({ mode: "steer", input: "我说的是 ontology atlas 那个应用", entryId: "1" }), createdAt: now() });
  assert.equal((await steered.open({ app: "Ontology Atlas" })).isError, false, "插话里点名（大小写、空格不敏感）");
});

test("这个对话自己的应用（搭建目标带 id、或这个对话发布过）不用点名就能打开", async () => {
  const withId: SessionBuild = { kind: "app", target: { id: atlas.id, name: "Ontology Atlas" }, active: true, startedAt: Date.now() };
  const r = await kumiRun(owner, { build: withId, userText: "图谱是空白的，修一下" });
  const mine = await r.open({ app: atlas.id });
  assert.equal(mine.isError, false, mine.text);
  // 「制作中」登记了这个对话在改的应用
  const weekly = await publishTestApp(owner, "周报助手");
  const s2 = await kumiRun(owner, { build: unbuilt, userText: "修一下" });
  await insertRow("app_builds", { sessionId: s2.sid, workspaceId: ws, userId: owner.userId, title: "x", mode: "iterate", appId: weekly.id, publishedAt: null, createdAt: now(), updatedAt: now() });
  const building = await s2.open({ app: weekly.id });
  assert.equal(building.isError, false, building.text);
  // 模板起步不受限制（是新应用）
  assert.equal(typeof mentionsApp, "function");
});

test("重新进入的提示词：目标没有 id 时说清楚不去资产库按名字找别的应用、名字对得上先问；有 id 时只改它", () => {
  const ended: SessionBuild = { ...unbuilt, active: false, outcome: "ended", endedAt: 1 };
  const s = BM.buildModeSectionText(ended, { kumi: true, role: "owner", runStartedAt: 2 })!;
  assert.match(s, /还没发布过/);
  assert.match(s, /不要用 search_assets 按名字去找别的应用/);
  assert.match(s, /ask_user 问「是要改「X」吗？」/);
  const withId = BM.buildModeSectionText({ ...ended, target: { id: "artifact_x", name: "Ontology Atlas" } }, { kumi: true, role: "owner", runStartedAt: 2 })!;
  assert.match(withId, /start_build（kind: "app", id: "artifact_x"）/);
  assert.match(withId, /不要去改别的应用/);
  const active = BM.buildModeSectionText(unbuilt, { kumi: true, role: "owner" })!;
  assert.match(active, /只改这个对话的应用/);
});

test("start_build 带别的应用的 id 也一样：没点名、没选就退回，会话目标不变成别的应用", async () => {
  const r = await kumiRun(owner, { build: { ...unbuilt, active: false, outcome: "ended", endedAt: 1 }, userText: "图谱是空白的，修一下" });
  const res = await r.open({ kind: "app", id: atlas.id }, "start_build");
  assert.equal(res.isError, true, res.text);
  assert.match(res.text, /没有打开「Ontology Atlas」/);
  const after = await BM.readSessionBuild(ws, r.sid);
  assert.equal(after?.target?.id, undefined, "目标没被换成 Ontology Atlas");
  assert.equal(after?.active, false, "没有进入搭建");
  const named = await kumiRun(owner, { build: { ...unbuilt, active: false, outcome: "ended", endedAt: 1 }, userText: "去改 Ontology Atlas" });
  assert.equal((await named.open({ kind: "app", id: atlas.id }, "start_build")).isError, false);
});
