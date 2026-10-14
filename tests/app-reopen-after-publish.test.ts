/**
 * 发布后接着改这个对话自己的应用（3008，2026-10-14 21:01，会话 session_f456fb51…「Ontology Atlas」，应用 artifact_8c347125…）：
 *   根因（只读备份核对）：不是 session-target 误拒——会话标记 target.id、app_builds.appId 都是这个应用，checkAppTarget 认它是本会话的。
 *   真正的原因：上一轮 21:01:22 publish_app 发布收尾，搭建模式退出（build.active=false，outcome=published），搭建工具随之撤掉；
 *   用户接着说「不显式了」，模型直接调 open_app_project，pi-durable 回「Tool open_app_project is not available」，步骤「打开应用源码」标红，
 *   下一轮才 start_build 再 open。同一个会话里这样失败了 4 次（17:21、17:39、20:37、21:02）。
 * 修法：这个对话搭过、发布过的应用（搭建标记 kind=app、带 id、不是用户点「结束搭建」结束的），搭建结束后 open_app_project 仍然编译；
 *   调它打开本会话的应用（或用户这一轮点名的应用）时自动重新进入应用搭建、换上搭建工具，再恢复源码——不再出现「不可用」的红色失败步骤。
 */
import { type ToolInvocation } from "../server/engine/agent-types.ts";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow } from "./helpers/db.ts";

await setupTestDb("app-reopen-after-publish");
await import("../server/assets/hooks");
const { startAppsPlatform, publishTestApp } = await import("./helpers/apps.ts");
const platform = await startAppsPlatform();
const { resource, now } = await import("../server/store");
const { compileTools } = await import("../server/engine/tools");
const { prepareSandbox } = await import("../server/engine/sandbox");
const { startFakeSandbox } = await import("./helpers/fake-sandbox");
const { BACKGROUND_CONTEXT } = await import("../server/engine/agent-types.ts");
const { kumiAgentId, resolveKumiConfig } = await import("../server/engine/kumi.ts");
const BM = await import("../server/engine/build-modes.ts");
import type { Context } from "../server/store";
import type { SessionBuild } from "../shared/types";
import type { ToolContext } from "../server/engine/tools";

const sbx = await startFakeSandbox();
after(async () => {
  await sbx.stop();
  await platform.close();
  await teardownTestDb();
});

const ws = "ws_app_reopen";
await seedWorkspace({ workspaceId: ws, userId: "u_ar_owner", name: "AR" });
const owner: Context = { workspaceId: ws, userId: "u_ar_owner", role: "owner" };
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
/** 与 wiring 运行开始时一致：搭建已结束时有效配置不带搭建开关（withBuildFlags(cfg, null)） */
async function kumiRun(ctx: Context, o: { build: SessionBuild; userText: string }) {
  const sid = `s_ar_${++n}`;
  const aid = await kumiAgentId(ctx);
  await insertRow("sessions", { id: sid, workspaceId: ws, agentId: aid, name: "Ontology Atlas", createdAt: now(), updatedAt: now(), build: JSON.stringify(o.build) });
  const runId = `run_${sid}`;
  await insertRow("runs", { id: runId, workspaceId: ws, sessionId: sid, status: "running", mode: "live", snapshot: "{}", createdAt: now() });
  const tc: ToolContext = { ctx, agentId: aid, runId, sessionId: sid, skills: [], activated: new Map(), labels: new Map(), approvalPolicy: new Map(), idempotent: new Map(), depth: 0, chain: [aid], mcpServers: [], mcpConnections: [], build: o.build, userText: o.userText };
  tc.effectiveCfg = BM.withBuildFlags(await resolveKumiConfig(ctx, await resource(ctx, aid, "agent")), BM.activeBuild(o.build)?.kind, ctx.role);
  const setup = await prepareSandbox(ctx, sid, []);
  assert.ok("env" in setup);
  tc.env = setup.env;
  const tools = await compileTools(tc);
  const inv: ToolInvocation = { invocationId: "i", operationId: tc.runId, turnId: "t", getMemo: async () => undefined, setMemo: async () => {} };
  const call = async (name: string, params: unknown) => {
    const tool = tools.find((t) => t.name === name);
    assert.ok(tool, "应编译出 " + name);
    const r = await tool!.execute("c", params as never, () => {}, tc, inv, cc);
    return { isError: !!(r as { isError?: boolean }).isError, text: String((r.content as { text: string }[]).map((b) => b.text).join("\n")) };
  };
  return { sid, tc, tools, call };
}

const atlas = await publishTestApp(owner, "Ontology Atlas");
const weekly = await publishTestApp(owner, "周报助手");
/** 真实会话 21:01 那一刻的搭建标记（发布收尾退出） */
const published = (id: string): SessionBuild => ({ kind: "app", target: { id, name: "Ontology Atlas" }, active: false, startedAt: 1791981453629, skillGiven: true, outcome: "published", endedAt: 1791982882113 });

test("发布收尾后用户说「不显式了」：open_app_project 仍可调，打开本会话的应用时自动重新进入应用搭建，不再是「不可用」", async () => {
  const r = await kumiRun(owner, { build: published(atlas.id), userText: "不显式了" });
  assert.ok(!r.tools.some((t) => t.name === "publish_app"), "搭建外不带发布工具");
  const res = await r.call("open_app_project", { app: atlas.id, into: "ontology-atlas", overwrite: true });
  assert.equal(res.isError, false, res.text);
  const body = JSON.parse(res.text.slice(res.text.indexOf("{")));
  assert.equal(body.opened, true);
  assert.equal(body.app.id, atlas.id);
  assert.match(body.reentered ?? "", /重新进入应用搭建/);
  const b = await BM.readSessionBuild(ws, r.sid);
  assert.equal(b?.active, true, "会话回到搭建中");
  assert.equal(b?.target?.id, atlas.id);
  assert.equal(r.tc.build?.active, true, "这次运行的搭建标记跟着变");
  assert.equal(r.tc.effectiveCfg?.appCreator, true, "有效配置打开了做应用的开关（下一步就有 publish_app）");
});

test("搭建结束后打开别的应用（用户没点名）：照样退回要求先问，不重新进入", async () => {
  const r = await kumiRun(owner, { build: published(atlas.id), userText: "不显式了" });
  const res = await r.call("open_app_project", { app: weekly.id });
  assert.equal(res.isError, true, res.text);
  assert.match(res.text, /没有打开「周报助手」/);
  assert.equal((await BM.readSessionBuild(ws, r.sid))?.active, false, "没有进入搭建");
});

test("用户自己点了「结束搭建」、或这个对话没搭过应用：搭建外不编译 open_app_project（要改先 start_build）", async () => {
  const byUser = await kumiRun(owner, { build: { ...published(atlas.id), outcome: "ended", endedBy: "user" }, userText: "看看" });
  assert.ok(!byUser.tools.some((t) => t.name === "open_app_project"));
  const noId = await kumiRun(owner, { build: { kind: "app", target: { name: "x" }, active: false, startedAt: 1, outcome: "ended", endedAt: 2 }, userText: "看看" });
  assert.ok(!noId.tools.some((t) => t.name === "open_app_project"));
  const onto = await kumiRun(owner, { build: { kind: "ontology", active: false, startedAt: 1, outcome: "published", endedAt: 2 }, userText: "看看" });
  assert.ok(!onto.tools.some((t) => t.name === "open_app_project"));
});
