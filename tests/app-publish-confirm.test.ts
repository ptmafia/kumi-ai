/**
 * 发布应用的确认卡（第七轮真实模型走查 Issue 6）：确认卡写明这次是「新建」还是「更新已有应用「X」」；
 * 地址标识被别人的应用用着、或要更新的应用你不能编辑时，不发确认卡、工具直接失败并说明原因；
 * 用户起的名字（title）就是应用名：确认卡、资产名、manifest.name 一致。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow, updateRows, actionsOfRun } from "./helpers/db.ts";

await setupTestDb("app-publish-confirm");
await import("../server/assets/hooks");
const { startAppsPlatform, addMember } = await import("./helpers/apps.ts");
const platform = await startAppsPlatform();
const { addResource, resource, now, encrypt, id } = await import("../server/store");
const { compileTools } = await import("../server/engine/tools");
const { CallRefused, createApprovalHook } = await import("../server/engine/approval");
const { _setE2bBackendForTests, _resetE2bPoolsForTests, prepareSandbox } = await import("../server/engine/sandbox");
const { fakeE2bBackend } = await import("./helpers/fake-e2b");
const { shareAsset } = await import("../server/assets/repo");
const { summarizeApproval } = await import("../src/features/conversation/approvalSummary.ts");
const { ApprovalCard } = await import("../src/features/conversation/ApprovalCard.tsx");
const { BACKGROUND_CONTEXT } = await import("@earendil-works/pi-agent-core");
import type { Context } from "../server/store";
import type { AgentConfig } from "../shared/types";
import type { ToolContext } from "../server/engine/tools";
import type { PreviewView } from "../shared/cards/types";
import type { AgentHarnessToolInvocation } from "@earendil-works/pi-agent-core";

const backend = fakeE2bBackend();
_setE2bBackendForTests(() => backend);
after(async () => {
  _setE2bBackendForTests(undefined);
  await _resetE2bPoolsForTests();
  await platform.close();
  await teardownTestDb();
});

const ws = "ws_app_confirm";
await seedWorkspace({ workspaceId: ws, userId: "u_pc_me", name: "PC" });
const me: Context = { workspaceId: ws, userId: "u_pc_me", role: "owner" };
const kobayashi = await addMember(ws, "u_pc_kobayashi", "editor");
await updateRows("users", { id: kobayashi.userId }, { name: "小林" });
await updateRows("workspaces", { id: ws }, { settings: JSON.stringify({ publish: { enabled: true }, sandboxMode: "e2b" }), secret: encrypt("e2b-key") });
const cc = BACKGROUND_CONTEXT;

const agentData = {
  description: "", prompt: "p", color: "blue", providerId: "demo", model: "", skillIds: [], toolIds: [], mcpIds: [],
  memoryEnabled: false, memoryWrite: false, artifactEnabled: true, sandboxTools: true, appCreator: true, maxTurns: 12, maxTokens: 4096,
  timeoutSeconds: 180, approvalTimeoutSeconds: 300, autoApprove: [], subAgentIds: [], reasoningLevel: "off",
  temperature: 0.3, starters: [], promptTemplates: [], status: "ready",
} as unknown as AgentConfig;
const agent = await addResource(me, "agent", "应用构建助手", agentData);

let n = 0;
/** 一个会话（沙箱里放好一个构建好的项目）：preview = 确认卡的预览，publish = 执行 publish_app，hook = 审批钩子 */
async function session(ctx: Context, projectName = "event-signup") {
  const sid = `s_pc_${++n}`;
  await insertRow("sessions", { id: sid, workspaceId: ws, agentId: agent.id, name: "s", createdAt: now(), updatedAt: now() });
  const runId = `run_${sid}`;
  await insertRow("runs", { id: runId, workspaceId: ws, sessionId: sid, status: "running", mode: "live", snapshot: "{}", createdAt: now() });
  const tc: ToolContext = { ctx, agentId: agent.id, runId, sessionId: sid, skills: [], activated: new Map(), labels: new Map(), approvalPolicy: new Map(), idempotent: new Map(), depth: 0, chain: [agent.id], mcpServers: [], mcpConnections: [] };
  const setup = await prepareSandbox(ctx, sid, []);
  assert.ok("env" in setup);
  tc.env = setup.env;
  const dir = `/home/user/projects/${projectName}`;
  // 项目里的 manifest 名字是技术名（模型照模板写的），和用户起的名字不一样
  await setup.env.writeFile(`${dir}/kumi-app.json`, JSON.stringify({ manifestVersion: 2, name: projectName, description: "报名", permissions: ["data.user"] }), cc);
  await setup.env.writeFile(`${dir}/dist/index.html`, "<h1>报名</h1>", cc);
  const tools = await compileTools(tc);
  const tool = tools.find((t) => t.name === "publish_app");
  assert.ok(tool, "应编译出 publish_app");
  const inv: AgentHarnessToolInvocation = { invocationId: "i", operationId: runId, turnId: "t", getMemo: async () => undefined, setMemo: async () => {} };
  const path = `${dir}/dist`;
  return {
    path,
    runId,
    preview: (args: Record<string, unknown>) => tc.previews!.get("publish_app")!({ path, ...args }, cc) as Promise<PreviewView>,
    publish: async (args: Record<string, unknown>) => JSON.parse(((await tool!.execute("c", { path, ...args } as never, () => {}, tc, inv, cc)).content as any[])[0].text),
    hook: () =>
      createApprovalHook(() => ({
        ctx,
        agent,
        needsApproval: () => true,
        labelFor: (x) => x,
        previewFor: (name, args, context) => tc.previews?.get(name)?.(args, context) ?? Promise.resolve(undefined),
      })),
  };
}
const summary = (args: Record<string, unknown>, preview: PreviewView) => summarizeApproval("publish_app", args, [], preview)!;

let myAppId = "";

test("新的地址标识：确认卡写「新建应用「用户起的名字」」；发布后资产名与 manifest.name 都是用户起的名字", async () => {
  const s = await session(me);
  const args = { name: "event-signup", title: "团建活动报名" };
  const p = await s.preview(args);
  assert.equal(p.component, "app_publish");
  assert.equal((p.data as any).mode, "create");
  const sum = summary(args, p);
  assert.equal(sum.title, "新建应用「团建活动报名」");
  assert.ok(sum.facts.includes("地址标识：event-signup"));
  assert.ok(sum.facts.includes("发布后只有你能看到，可以再分享"));
  // 确认卡上摘要的事实照样列出（发布应用的预览没有单独的面板）
  const html = renderToStaticMarkup(
    h(ApprovalCard, { approval: { actionId: "a1", name: "发布应用", tool: "publish_app", args, preview: p } as any, source: null, label: "发布应用", summary: sum, timeoutSeconds: 300, canEdit: true, onDecide: async () => {} }),
  );
  assert.match(html, /新建应用「团建活动报名」/);
  assert.match(html, /地址标识：event-signup/);

  const out = await s.publish(args);
  assert.equal(out.created, true);
  const app = await resource(me, out.id, "artifact");
  assert.equal(app.name, "团建活动报名");
  assert.equal(app.data.manifest.name, "团建活动报名", "manifest.name 跟用户起的名字走，不是项目里的 event-signup");
  myAppId = out.id;
});

test("没传 title 的新应用：显示名用 kumi-app.json 里的 name（确认卡与发布结果一致）", async () => {
  const s = await session(me, "周报助手");
  const p = await s.preview({ name: "weekly-report" });
  assert.equal(summary({ name: "weekly-report" }, p).title, "新建应用「周报助手」");
  const out = await s.publish({ name: "weekly-report" });
  assert.equal((await resource(me, out.id, "artifact")).name, "周报助手");
});

test("同一个地址标识、自己的应用：确认卡写「更新已有应用「X」」与版本；发布更新同一个应用", async () => {
  const s = await session(me);
  const args = { name: "Event-Signup", changes: "加了场次" };
  const p = await s.preview(args);
  assert.equal((p.data as any).mode, "update");
  const sum = summary(args, p);
  assert.equal(sum.title, "更新已有应用「团建活动报名」");
  assert.ok(sum.facts.includes("版本：v1 → v2"));
  assert.ok(sum.facts.includes("这一版：加了场次"));
  assert.ok(!sum.facts.includes("发布后只有你能看到，可以再分享"), "更新不改分享设置");
  // 显示名改了：卡上写清楚
  assert.ok(summary({ ...args, title: "活动报名 2.0" }, await s.preview({ ...args, title: "活动报名 2.0" })).facts.includes("发布后改名为「活动报名 2.0」"));
  const out = await s.publish(args);
  assert.equal(out.id, myAppId);
  assert.equal(out.version, 2);
  const app = await resource(me, myAppId, "artifact");
  assert.equal(app.name, "团建活动报名", "没传 title 沿用原来的显示名");
  assert.equal(app.data.manifest.name, "团建活动报名");
});

test("地址标识被别人的应用用着、你只能查看：不发确认卡，工具失败并说明是谁的哪个应用；不新建", async () => {
  await shareAsset(me, myAppId, { grants: [{ userId: kobayashi.userId, permission: "view" }] });
  const s = await session(kobayashi);
  const args = { name: "event-signup", title: "报名表" };
  await assert.rejects(s.preview(args), (e: unknown) => e instanceof CallRefused && /地址标识「event-signup」已经被.*的应用「团建活动报名」用了，你不能编辑那个应用/.test((e as Error).message));
  // 审批钩子：直接拦下（模型看到原因），不留等待确认的记录
  const r = await s.hook().handler({ lane: "main", runId: s.runId, toolCallId: "tc_refused", toolName: "publish_app", args: { path: s.path, ...args } }, cc);
  assert.match(String(r?.block?.reason), /你不能编辑那个应用：这次不会发布/);
  assert.equal((await actionsOfRun(s.runId)).length, 0, "不发确认卡");
  // 执行时同样拒绝（预览与执行之间情况可能变了，工具自己再查一次）
  const before = platform.fake.scripts.size;
  await assert.rejects(s.publish(args), /你不能编辑那个应用/);
  assert.equal(platform.fake.scripts.size, before, "没有上传");
});

test("地址标识被别人的应用用着、你能编辑：按名字仍拒绝（不悄悄覆盖），告诉 Agent 传 appId；传 appId 时确认卡写更新与作者", async () => {
  await shareAsset(me, myAppId, { grants: [{ userId: kobayashi.userId, permission: "edit" }] });
  const s = await session(kobayashi);
  await assert.rejects(s.preview({ name: "event-signup" }), (e: unknown) => e instanceof CallRefused && (e as Error).message.includes(`传 appId: "${myAppId}"`));
  await assert.rejects(s.publish({ name: "event-signup" }), /也不会覆盖它/);
  const p = await s.preview({ appId: myAppId });
  const sum = summary({ appId: myAppId }, p);
  assert.equal(sum.title, "更新已有应用「团建活动报名」");
  assert.ok(sum.facts.some((f) => f.startsWith("这是") && f.includes("的应用：作者不变")), sum.facts.join(" | "));
  const out = await s.publish({ appId: myAppId });
  assert.equal(out.version, 3);
  assert.equal((await resource(me, myAppId, "artifact")).data.ownerId, me.userId, "作者不变");
});

test("别人的私有应用占着这个地址标识：拒绝，但不透露那个应用的名字", async () => {
  const s = await session(kobayashi);
  // 另一个成员的私有应用（小林看不到）
  const other = await addMember(ws, "u_pc_other", "editor");
  const so = await session(other, "secret");
  await so.publish({ name: "secret-plan", title: "保密计划" });
  const err = await s.preview({ name: "secret-plan" }).then(() => null, (e: Error) => e);
  assert.ok(err instanceof CallRefused);
  assert.match(err!.message, /地址标识「secret-plan」已经被工作空间里其他成员的应用用了/);
  assert.doesNotMatch(err!.message, /保密计划/);
});

test("appId 指向只能查看的应用：确认前就拒绝", async () => {
  await shareAsset(me, myAppId, { grants: [{ userId: kobayashi.userId, permission: "view" }] });
  const s = await session(kobayashi);
  const r = await s.hook().handler({ lane: "main", runId: s.runId, toolCallId: id("tc"), toolName: "publish_app", args: { path: s.path, appId: myAppId } }, cc);
  assert.match(String(r?.block?.reason), /只有查看权限，不能发布新版本/);
});

test("工作空间里已有同名（显示名）的应用：不拦，确认卡提醒会有两个同名应用", async () => {
  const s = await session(me);
  const args = { name: "team-signup", title: "团建活动报名" };
  const sum = summary(args, await s.preview(args));
  assert.equal(sum.title, "新建应用「团建活动报名」");
  assert.ok(sum.facts.includes("工作空间里已经有一个叫「团建活动报名」的应用，发布后会有两个同名的应用"));
});

test("没有预览时（旧记录）：摘要用显示名，不再用地址标识", () => {
  assert.equal(summarizeApproval("publish_app", { name: "event-signup", title: "团建活动报名" })!.title, "发布应用「团建活动报名」");
  assert.equal(summarizeApproval("publish_app", { name: "event-signup" })!.title, "发布应用「event-signup」");
});
