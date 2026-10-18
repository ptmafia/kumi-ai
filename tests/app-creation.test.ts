/**
 * 应用的创建入口与持续迭代（docs/superpowers/specs/2026-10-07-app-creation-design.md）：
 * 源码快照与发布历史、open_app_project 在新会话恢复、按 appId 发布新版本（编辑者可、查看者不可、作者不变）、回滚、
 * 团队模板、前置条件、创建入口（Kumi 会话进入应用搭建 + 发起 app-creator + 登记制作中）、Kumi 不当应用插槽的回答者、目录里的阶段字段。
 */
import { type ToolInvocation } from "../server/engine/agent-types.ts";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { unzipSync, strFromU8 } from "fflate";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow, updateRows, countRows } from "./helpers/db.ts";

await setupTestDb("app-creation");
await import("../server/assets/hooks");
const { startAppsPlatform, addMember } = await import("./helpers/apps.ts");
const platform = await startAppsPlatform();
const { handleApi } = await import("../server/api.ts");
const server: Server = createServer((req, res) => void handleApi(req, res));
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const base = "http://127.0.0.1:" + (server.address() as any).port;
const { addResource, resource, now, sha } = await import("../server/store");
const { compileTools } = await import("../server/engine/tools");
const { prepareSandbox } = await import("../server/engine/sandbox");
const { startFakeSandbox, withoutPlatformSandbox } = await import("./helpers/fake-sandbox");
const { readStoredBytes } = await import("../server/engine/assets");
const { publishFilesAsApp, rollbackApp, readAppBundle, HISTORY_MAX } = await import("../server/engine/cloudflare-publish");
const { projectRootOf } = await import("../server/engine/apps/project");
const { BACKGROUND_CONTEXT } = await import("../server/engine/agent-types.ts");
const { kumiAgentId, resolveKumiConfig } = await import("../server/engine/kumi.ts");
const { withBuildFlags } = await import("../server/engine/build-modes.ts");
import type { Context } from "../server/store";
import type { AgentConfig } from "../shared/types";
import type { ToolContext } from "../server/engine/tools";

const sbx = await startFakeSandbox();
after(async () => {
  await sbx.stop();
  server.closeAllConnections();
  server.close();
  await platform.close();
  await teardownTestDb();
});

const ws = "ws_app_create";
await seedWorkspace({ workspaceId: ws, userId: "u_ac_owner", name: "AC" });
const owner: Context = { workspaceId: ws, userId: "u_ac_owner", role: "owner" };
const editor = await addMember(ws, "u_ac_editor", "editor");
const other = await addMember(ws, "u_ac_other", "editor");
const viewer = await addMember(ws, "u_ac_viewer", "viewer");
const cc = BACKGROUND_CONTEXT;
const cfg = { accountId: "0123456789abcdef0123456789abcdef", namespace: "ns-apps", apiToken: "cf-apps-token", urlTemplate: "https://{name}.apps.example.com/" };

async function configure(o: { publish?: boolean; sandbox?: boolean } = {}) {
  const settings: Record<string, unknown> = { publish: { enabled: o.publish !== false } };
  // 执行服务是平台级的（服务端 env）：sandbox:false = 平台没开通
  if (o.sandbox === false) withoutPlatformSandbox();
  else {
    process.env.CF_SANDBOX_URL = sbx.url;
    process.env.CF_SANDBOX_TOKEN = sbx.token;
  }
  const { repo } = await import("../server/db/data-source.ts");
  const { Workspaces } = await import("../server/db/entities.ts");
  const row = await repo(Workspaces).findOneByOrFail({ id: ws });
  const keep = JSON.parse(row.settings || "{}");
  await updateRows("workspaces", { id: ws }, { settings: JSON.stringify({ ...(keep.assistant ? { assistant: keep.assistant } : {}), ...settings }) });
}
await configure();

const agentData = {
  description: "", prompt: "p", color: "blue", providerId: "demo", model: "", skillIds: [], toolIds: [], mcpIds: [],
  memoryEnabled: false, memoryWrite: false, artifactEnabled: true, sandboxTools: true, appCreator: true, maxTurns: 12, maxTokens: 4096,
  timeoutSeconds: 180, approvalTimeoutSeconds: 300, autoApprove: [], subAgentIds: [], reasoningLevel: "off",
  temperature: 0.3, starters: [], promptTemplates: [], status: "ready",
} as unknown as AgentConfig;
const agent = await addResource(owner, "agent", "做应用的 Agent", agentData);

let n = 0;
/** 一个新会话（新沙箱）里的工具集；kumi：以 Kumi 在应用搭建模式里的有效配置编译（与运行开始时 wiring 的做法一致） */
async function session(ctx: Context, existing?: string, o: { kumi?: boolean } = {}) {
  const sid = existing ?? `s_ac_${++n}`;
  const aid = o.kumi ? await kumiAgentId(ctx) : agent.id;
  if (!existing) await insertRow("sessions", { id: sid, workspaceId: ws, agentId: aid, name: "s", createdAt: now(), updatedAt: now() });
  await insertRow("runs", { id: `run_${sid}`, workspaceId: ws, sessionId: sid, status: "running", mode: "live", snapshot: "{}", createdAt: now() });
  const tc: ToolContext = { ctx, agentId: aid, runId: `run_${sid}`, sessionId: sid, skills: [], activated: new Map(), labels: new Map(), approvalPolicy: new Map(), idempotent: new Map(), depth: 0, chain: [aid], mcpServers: [], mcpConnections: [] };
  // 用户这一轮点了要改的应用（open_app_project 只打开这个对话的应用或用户点名的应用，tests/app-session-target.test.ts）
  tc.userText = "接着改周报助手";
  if (o.kumi) tc.effectiveCfg = withBuildFlags(await resolveKumiConfig(ctx, await resource(ctx, aid, "agent")), "app", ctx.role);
  const setup = await prepareSandbox(ctx, sid, []);
  assert.ok("env" in setup);
  tc.env = setup.env;
  const tools = await compileTools(tc);
  const inv: ToolInvocation = { invocationId: "i", operationId: tc.runId, turnId: "t", getMemo: async () => undefined, setMemo: async () => {} };
  const call = async (name: string, params: unknown) => {
    const tool = tools.find((t) => t.name === name);
    assert.ok(tool, `应编译出 ${name}`);
    const r = await tool!.execute("c", params as never, () => {}, tc, inv, cc);
    return JSON.parse((r.content as any[])[0].text);
  };
  return { sid, env: setup.env, call, tc };
}

const manifest = { manifestVersion: 2, name: "周报助手", description: "写周报", agents: {}, permissions: ["data.user"] };
async function writeProject(env: any, dir: string, title: string) {
  await env.writeFile(`${dir}/kumi-app.json`, JSON.stringify(manifest), cc);
  await env.writeFile(`${dir}/package.json`, JSON.stringify({ name: "weekly", scripts: { build: "vite build" } }), cc);
  await env.writeFile(`${dir}/src/main.ts`, `document.body.textContent = ${JSON.stringify(title)};`, cc);
  await env.writeFile(`${dir}/node_modules/vite/index.js`, "// 依赖，不进源码快照", cc);
  await env.writeFile(`${dir}/.git/HEAD`, "ref: refs/heads/main", cc);
  await env.writeFile(`${dir}/dist/index.html`, `<h1>${title}</h1>`, cc);
}
const zipNames = async (ctx: Context, shaHex: string) => Object.keys(unzipSync(new Uint8Array(await readStoredBytes(ctx, shaHex)))).sort();

test("projectRootOf：manifest 所在目录优先；没有 manifest 时 dist / build / out 取上级，否则就是发布目录", () => {
  assert.equal(projectRootOf("/home/user/projects/a/dist", "/home/user/projects/a"), "/home/user/projects/a");
  assert.equal(projectRootOf("/home/user/projects/a/dist/"), "/home/user/projects/a");
  assert.equal(projectRootOf("/home/user/projects/a/out"), "/home/user/projects/a");
  assert.equal(projectRootOf("/home/user/projects/site"), "/home/user/projects/site");
});

let appId = "";
test("publish_app 同时保存源码快照（跳过 node_modules、.git 与构建目录）与发布历史；结果告诉 Agent 之后怎么接着改", async () => {
  const s = await session(owner);
  await writeProject(s.env, "/home/user/projects/weekly", "v1");
  await s.env.writeFile("/home/user/projects/weekly/APP_NOTES.md", "# weekly\n## 关键决定\n周报只自己可见", cc);
  const out = await s.call("publish_app", { path: "/home/user/projects/weekly/dist", name: "weekly", changes: "首个版本：填写要点生成周报" });
  assert.equal(out.published, true, JSON.stringify(out));
  assert.equal(out.sourceSaved, true);
  assert.match(out.iterate, new RegExp(`open_app_project.*${out.id}`));
  appId = out.id;
  const app = await resource(owner, appId, "artifact");
  assert.ok(app.data.sourceSha);
  assert.deepEqual(await zipNames(owner, app.data.sourceSha), ["APP_NOTES.md", "kumi-app.json", "package.json", "src/main.ts"]);
  assert.equal(app.data.history[0].changes, "首个版本：填写要点生成周报");
  assert.equal(app.data.history.length, 1);
  assert.equal(app.data.history[0].version, 1);
  assert.equal(app.data.history[0].sourceSha, app.data.sourceSha);
  assert.equal(app.data.history[0].publishedBy, owner.userId);
  assert.equal(app.data.history[0].manifest.name, "周报助手");
});

test("发布目录就是项目根（纯静态）：源码 = 发布目录本身（含 manifest），公开文件里仍不含 manifest；项目放在家目录根时不存源码并说明原因", async () => {
  const s = await session(owner);
  await s.env.writeFile("/home/user/projects/plain/index.html", "<h1>plain</h1>", cc);
  await s.env.writeFile("/home/user/projects/plain/kumi-app.json", JSON.stringify({ ...manifest, name: "plain" }), cc);
  const out = await s.call("publish_app", { path: "/home/user/projects/plain", name: "plain" });
  const app = await resource(owner, out.id, "artifact");
  assert.deepEqual(await zipNames(owner, app.data.sourceSha), ["index.html", "kumi-app.json"]);
  assert.equal((await readAppBundle(owner, out.id))["/kumi-app.json"], undefined);
  await s.env.writeFile("/home/user/dist/index.html", "<h1>loose</h1>", cc);
  const loose = await s.call("publish_app", { path: "/home/user/dist", name: "loose" });
  assert.equal(loose.published, true);
  assert.equal(loose.sourceSaved, false);
  assert.match(loose.sourceNote, /范围太大/);
});

test("open_app_project：在新会话（新沙箱）里恢复源码；目录已有文件时拒绝、overwrite 覆盖；按名字也能找到；next 指向带 appId 的发布", async () => {
  const s = await session(owner);
  const opened = await s.call("open_app_project", { app: appId });
  assert.equal(opened.opened, true);
  assert.equal(opened.from, "source");
  assert.equal(opened.path, "/home/user/projects/weekly", "默认目录名用发布时的应用名");
  assert.equal(opened.app.id, appId);
  assert.equal(opened.app.canPublish, true);
  assert.match(opened.next, new RegExp(`appId: "${appId}"`));
  // 跨会话的上下文：项目说明 + 最近几版改了什么
  assert.match(opened.context.notes, /周报只自己可见/);
  assert.deepEqual(opened.context.recentChanges.map((c: any) => [c.version, c.changes]), [[1, "首个版本：填写要点生成周报"]]);
  assert.match(opened.contextHint, /先读 context\.notes/);
  const main = await s.env.readTextFile(`${opened.path}/src/main.ts`, cc);
  assert.ok(main.ok && main.value.includes("v1"));
  assert.equal((await s.env.fileInfo(`${opened.path}/node_modules`, cc)).ok, false, "依赖不在快照里，要重新 npm install");
  await assert.rejects(s.call("open_app_project", { app: appId, into: opened.path.split("/").pop() }), /已经有/);
  const again = await s.call("open_app_project", { app: appId, into: opened.path.split("/").pop(), overwrite: true });
  assert.equal(again.files, opened.files);
  const byName = await s.call("open_app_project", { app: "周报助手", into: "by-name" });
  assert.equal(byName.app.id, appId);
  await assert.rejects(s.call("open_app_project", { app: "不存在的应用" }), /找不到应用/);
  await assert.rejects(s.call("open_app_project", {}), /恰好给一个/);
  const escaped = await s.call("open_app_project", { app: appId, into: "../../etc" });
  assert.equal(escaped.path, "/home/user/projects/etc", "目录名只取安全字符，不会跳出 projects");
});

test("按 appId 发布新版本：有编辑权限的成员可以（作者、名字、脚本名不变，版本 +1，历史记发布人）；查看权限的不行", async () => {
  const { shareAsset } = await import("../server/assets/repo");
  await shareAsset(owner, appId, { grants: [{ userId: editor.userId, permission: "edit" }, { userId: other.userId, permission: "view" }] });
  const before = await resource(owner, appId, "artifact");
  const s = await session(editor);
  const opened = await s.call("open_app_project", { app: appId });
  await s.env.writeFile(`${opened.path}/dist/index.html`, "<h1>v2 by editor</h1>", cc);
  const out = await s.call("publish_app", { path: `${opened.path}/dist`, appId });
  assert.equal(out.id, appId);
  assert.equal(out.version, 2);
  const app = await resource(owner, appId, "artifact");
  assert.equal(app.data.ownerId, owner.userId, "作者不变");
  assert.equal(app.data.scriptName, before.data.scriptName);
  assert.equal(app.name, before.name);
  assert.equal(app.data.history.length, 2);
  assert.equal(app.data.history[1].publishedBy, editor.userId);
  assert.match(platform.fake.fetchApp(app.data.scriptName, "/")!.body, /v2 by editor/);

  const v = await session(other);
  const o2 = await v.call("open_app_project", { app: appId });
  assert.equal(o2.app.canPublish, false, "查看者可以打开源码参考");
  assert.match(o2.next, /只有查看权限/);
  await assert.rejects(v.call("publish_app", { path: `${o2.path}/dist`, appId }), /只有查看权限/);
  assert.equal((await resource(owner, appId, "artifact")).data.version, 2);
});

test("回滚：历史里某一版的构建产物与源码重新发布成新版本（note 记来源）；当前版本、不存在的版本、查看者都不行", async () => {
  const app3 = await rollbackApp(owner, appId, 1);
  assert.equal(app3.data.version, 3);
  const h = app3.data.history!;
  assert.equal(h[2].note, "rollback:v1");
  assert.equal(h[2].sourceSha, h[0].sourceSha, "源码快照指回那一版");
  assert.equal(app3.data.sourceSha, h[0].sourceSha);
  assert.match(platform.fake.fetchApp(app3.data.scriptName, "/")!.body, /v1/);
  await assert.rejects(rollbackApp(owner, appId, 3), /已经是这个版本/);
  await assert.rejects(rollbackApp(owner, appId, 99), /找不到版本/);
  await assert.rejects(rollbackApp(other, appId, 2), /只有查看权限/);
});

test("发布历史最多保留 HISTORY_MAX 条（更早的丢掉）", async () => {
  let last: any;
  for (let i = 0; i < HISTORY_MAX + 2; i++) last = await publishFilesAsApp(owner, cfg, "many", { "/index.html": Buffer.from(`<p>${i}</p>`) }, {});
  assert.equal(last.data.history.length, HISTORY_MAX);
  assert.equal(last.data.history[0].version, 3);
  assert.equal(last.data.history.at(-1).version, HISTORY_MAX + 2);
});

test("没有源码快照的应用：open_app_project 恢复构建产物 + manifest + tools.js 作为起点，并说明", async () => {
  const bare = await publishFilesAsApp(owner, cfg, "bare", { "/index.html": Buffer.from("<h1>bare</h1>"), "/.kumi/tools.js": Buffer.from("export default {}") }, { manifest: { ...manifest, name: "bare" } as any });
  assert.equal(bare.data.sourceSha, undefined);
  const s = await session(owner);
  s.tc.userText = "改一下 bare";
  const opened = await s.call("open_app_project", { app: bare.id });
  assert.equal(opened.from, "bundle");
  assert.match(opened.note, /没有保存源码/);
  assert.equal(opened.context.notesMissing, true);
  assert.match(opened.contextHint, /还没有 APP_NOTES\.md/);
  for (const f of ["index.html", "kumi-app.json", "tools.js"]) assert.equal((await s.env.fileInfo(`${opened.path}/${f}`, cc)).ok, true, f);
  assert.equal((await s.env.fileInfo(`${opened.path}/.kumi`, cc)).ok, false);
});

test("资产库「发布为应用」也保存源码：HTML 是它自己；项目包是除构建目录外的文件", async () => {
  const { publishAsset } = await import("../server/engine/cloudflare-publish");
  const html = await addResource(owner, "artifact", "看板", { format: "html", content: "<h1>看板</h1>", description: "", agentId: "", sessionId: "" });
  const app = await publishAsset(owner, html.id, { name: "board" });
  assert.deepEqual(await zipNames(owner, app.data.sourceSha!), ["index.html"]);
});

// ---- HTTP：前置条件、创建入口、制作中、版本、模板 ----
const cookieOf = async (userId: string) => {
  await insertRow("auth_sessions", { token: sha("tok_" + userId), userId, expiresAt: Date.now() + 3600_000 });
  return `kumi_session=tok_${userId}`;
};
const OWNER = await cookieOf(owner.userId);
const EDITOR = await cookieOf(editor.userId);
const OTHER = await cookieOf(other.userId);
const VIEWER = await cookieOf(viewer.userId);
const call = async (cookie: string, path: string, method = "GET", body?: unknown) => {
  const r = await fetch(base + "/api" + path, {
    method,
    headers: { "content-type": "application/json", origin: base, "x-workspace-id": ws, cookie },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await r.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* 非 JSON */
  }
  return { status: r.status, body: json };
};
async function waitIdle(sessionId: string, cookie = EDITOR) {
  for (let i = 0; i < 400; i++) {
    const r = await call(cookie, `/sessions/${sessionId}`);
    if (r.status === 200 && !r.body.session.activeRun) return;
    await new Promise((res) => setTimeout(res, 25));
  }
  throw new Error("运行没有结束");
}

test("前置条件：逐条说明缺什么；查看者、没开发布、没配执行服务；所有者与成员区分", async () => {
  let r = await call(OWNER, "/apps/create/readiness");
  assert.equal(r.status, 200);
  assert.equal(r.body.canCreate, true, JSON.stringify(r.body));
  assert.equal(r.body.isOwner, true);
  assert.ok(r.body.agents.some((a: any) => a.id === agent.id), "开了「能做应用」的专用 Agent 可选");
  const kumiId = await kumiAgentId(owner);
  assert.ok(!r.body.agents.some((a: any) => a.id === kumiId), "Kumi 不在可选列表里（不选就是 Kumi 做）");
  assert.equal("builderAgentId" in r.body, false);
  assert.equal(r.body.noProvider, true);
  r = await call(VIEWER, "/apps/create/readiness");
  assert.deepEqual(r.body.missing, ["viewer"]);
  await configure({ publish: false, sandbox: false });
  r = await call(EDITOR, "/apps/create/readiness");
  assert.deepEqual(r.body.missing, ["publish_disabled", "sandbox_missing"]);
  assert.equal(r.body.isOwner, false);
  assert.equal((await call(EDITOR, "/apps/create", "POST", { mode: "describe", description: "做个表单" })).status, 400);
  await configure();
});

test("创建入口：描述起步 → Kumi 会话进入应用搭建（不再建应用构建助手）→ 以 app-creator 发起 → 登记制作中；发布后离开制作中", async () => {
  const kumiId = await kumiAgentId(owner);
  const { resources } = await import("../server/store");
  const agentsBefore = (await resources(owner, "agent")).length;
  const [a, b] = await Promise.all([
    call(EDITOR, "/apps/create", "POST", { mode: "describe", description: "做一个报销申请表单\n要有金额和事由" }),
    call(EDITOR, "/apps/create", "POST", { mode: "describe", description: "客户名录" }),
  ]);
  assert.equal(a.status, 201, JSON.stringify(a.body));
  assert.equal(b.status, 201, JSON.stringify(b.body));
  assert.equal(a.body.agentId, kumiId, "没选 Agent 时由 Kumi 做");
  assert.equal(b.body.agentId, kumiId);
  assert.equal(a.body.build.kind, "app");
  assert.equal(a.body.build.active, true);
  assert.equal(a.body.build.target.name, "做一个报销申请表单");
  const { repo } = await import("../server/db/data-source.ts");
  const { Workspaces } = await import("../server/db/entities.ts");
  const settings = JSON.parse((await repo(Workspaces).findOneByOrFail({ id: ws })).settings || "{}");
  assert.equal(settings.appBuilder, undefined, "不再记应用构建助手");
  const agents = await resources(owner, "agent");
  assert.ok(!agents.some((x) => x.name === "应用构建助手"), "工作空间里不会再建应用构建助手");
  assert.equal(agents.length, agentsBefore, "没有多建 Agent");
  await waitIdle(a.body.sessionId);
  await waitIdle(b.body.sessionId);
  const detail = await call(EDITOR, `/sessions/${a.body.sessionId}`);
  assert.equal(detail.status, 200);
  assert.equal(detail.body.session.agentId, kumiId);
  assert.equal(detail.body.session.name, "做一个报销申请表单");
  assert.equal(detail.body.session.build.kind, "app", "会话标记：应用搭建");
  assert.equal(detail.body.session.build.active, true);
  const run = await call(EDITOR, `/runs/${a.body.runId}`);
  assert.equal(run.body.status, "completed", "以 app-creator 发起的一轮被接受（Kumi 在应用搭建里有这个内置技能）");
  assert.equal(run.body.snapshot.data.appCreator, true, "这次运行的有效配置打开了「能做应用」");
  assert.match(JSON.stringify(detail.body.messages), /app-creator/);

  let builds = await call(EDITOR, "/apps/builds");
  assert.deepEqual(builds.body.map((x: any) => x.title).sort(), ["做一个报销申请表单", "客户名录"].sort());
  assert.equal((await call(OTHER, "/apps/builds")).body.length, 0, "只列自己的");
  const { markBuildPublished } = await import("../server/engine/apps/builds");
  await markBuildPublished(editor, a.body.sessionId, appId);
  builds = await call(EDITOR, "/apps/builds");
  assert.deepEqual(builds.body.map((x: any) => x.sessionId), [b.body.sessionId]);
  assert.equal((await call(EDITOR, `/apps/builds/${b.body.sessionId}`, "DELETE")).status, 200);
  assert.equal((await call(EDITOR, "/apps/builds")).body.length, 0);
  assert.equal((await call(VIEWER, "/apps/create", "POST", { mode: "describe", description: "x" })).status, 403);
  assert.equal((await call(EDITOR, "/apps/create", "POST", { mode: "describe", description: "  " })).status, 400);
});

test("创建入口：选了没开「能做应用」的 Agent 拒绝（只开沙箱也不行）；迭代模式要编辑权限，第一条消息带上 appId 与 open_app_project", async () => {
  const plain = await addResource(owner, "agent", "普通 Agent", { ...agentData, sandboxTools: false, appCreator: false } as AgentConfig);
  assert.equal((await call(OWNER, "/apps/create", "POST", { mode: "describe", description: "x", agentId: plain.id })).status, 400);
  const sandboxOnly = await addResource(owner, "agent", "只能运行代码", { ...agentData, sandboxTools: true, appCreator: false } as AgentConfig);
  const refused = await call(OWNER, "/apps/create", "POST", { mode: "describe", description: "x", agentId: sandboxOnly.id });
  assert.equal(refused.status, 400);
  assert.match(refused.body.error, /还不能新建应用/);
  assert.doesNotMatch(refused.body.error, /沙箱工具/);
  assert.equal((await call(OTHER, "/apps/create", "POST", { mode: "iterate", description: "加一个导出按钮", appId })).status, 403, "只有查看权限");
  const r = await call(EDITOR, "/apps/create", "POST", { mode: "iterate", description: "加一个导出按钮", appId, agentId: agent.id });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  await waitIdle(r.body.sessionId);
  const msgs = JSON.stringify((await call(EDITOR, `/sessions/${r.body.sessionId}`)).body.messages);
  assert.match(msgs, new RegExp(appId));
  assert.match(msgs, /open_app_project/);
  const builds = (await call(EDITOR, "/apps/builds")).body;
  assert.equal(builds[0].mode, "iterate");
  assert.equal(builds[0].appId, appId);
});

test("目录与详情：能编辑、有源码、版本数、最近发布的会话（自己看得到时）；版本历史带发布人；应用令牌不能调这些接口", async () => {
  const cat = (await call(EDITOR, "/apps")).body.find((x: any) => x.ref === `res:${appId}`);
  assert.equal(cat.canEdit, true);
  assert.equal(cat.hasSource, true);
  assert.equal(cat.versions, 3);
  assert.equal(cat.listed, false);
  const otherView = (await call(OTHER, "/apps")).body.find((x: any) => x.ref === `res:${appId}`);
  assert.equal(otherView.canEdit, false);
  const versions = await call(OTHER, `/apps/res:${appId}/versions`);
  assert.equal(versions.status, 200);
  assert.deepEqual(versions.body.map((v: any) => v.version), [3, 2, 1]);
  assert.equal(versions.body[0].current, true);
  assert.equal(versions.body[0].note, "rollback:v1");
  assert.equal(versions.body[1].publishedByName, editor.userId);
  assert.equal((await call(OTHER, `/apps/res:${appId}/rollback`, "POST", { version: 2 })).status, 403);
  const rb = await call(EDITOR, `/apps/res:${appId}/rollback`, "POST", { version: 2 });
  assert.equal(rb.status, 200, JSON.stringify(rb.body));
  assert.equal(rb.body.version, 4);
});

test("团队模板：有编辑权限且有源码才能存；默认全员可查看、出现在资产库；从模板起步恢复到新目录并作为新应用发布", async () => {
  assert.equal((await call(OTHER, `/apps/res:${appId}/template`, "POST", {})).status, 403);
  const t = await call(EDITOR, `/apps/res:${appId}/template`, "POST", { name: "周报模板", prompt: "团队周报的起点" });
  assert.equal(t.status, 201, JSON.stringify(t.body));
  const tpl = await resource(other, t.body.id, "template");
  assert.equal(tpl.permission, "view");
  assert.equal(tpl.data.sourceAppId, appId);
  const lib = await call(OTHER, "/assets?kind=template");
  assert.ok(JSON.stringify(lib.body).includes(t.body.id), "资产库里看得到");
  const bare = await publishFilesAsApp(owner, cfg, "bare2", { "/index.html": Buffer.from("x") }, {});
  assert.equal((await call(OWNER, `/apps/res:${bare.id}/template`, "POST", {})).status, 400, "没有源码");

  const s = await session(other);
  const opened = await s.call("open_app_project", { template: t.body.id, into: "my-weekly" });
  assert.equal(opened.from, "template");
  assert.equal(opened.path, "/home/user/projects/my-weekly");
  assert.match(opened.next, /不传 appId/);
  await s.env.writeFile(`${opened.path}/kumi-app.json`, JSON.stringify({ ...manifest, name: "我的周报" }), cc);
  await s.env.writeFile(`${opened.path}/dist/index.html`, "<h1>mine</h1>", cc);
  const out = await s.call("publish_app", { path: `${opened.path}/dist`, name: "my-weekly" });
  assert.notEqual(out.id, appId, "新应用");
  assert.equal((await resource(other, out.id, "artifact")).data.ownerId, other.userId);

  const r = await call(OTHER, "/apps/create", "POST", { mode: "template", templateId: t.body.id, description: "改成日报" });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  await waitIdle(r.body.sessionId, OTHER);
  assert.match(JSON.stringify((await call(OTHER, `/sessions/${r.body.sessionId}`)).body.messages), new RegExp(t.body.id));
  assert.ok((await countRows("asset_templates")) >= 1);
});

test("在会话里显式调用 app-creator 也登记制作中", async () => {
  const s = await call(EDITOR, "/sessions", "POST", { agentId: agent.id });
  assert.equal(s.status, 201, JSON.stringify(s.body));
  const sid = s.body.id ?? s.body.session?.id;
  const r = await call(EDITOR, `/sessions/${sid}/runs`, "POST", { skill: "app-creator", input: "做一个打卡应用" });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  await waitIdle(sid);
  assert.ok((await call(EDITOR, "/apps/builds")).body.some((b: any) => b.sessionId === sid && b.title === "做一个打卡应用"));
});

test("首页「新建应用」（POST /sessions 带 build: app）发出第一条：登记制作中，标题用要做的应用", async () => {
  const s = await call(EDITOR, "/sessions", "POST", { build: { kind: "app" } });
  assert.equal(s.status, 201, JSON.stringify(s.body));
  const sid = s.body.id;
  const r = await call(EDITOR, `/sessions/${sid}/runs`, "POST", { input: "帮我新建一个应用：团队周报收集页" });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  await waitIdle(sid);
  const b = (await call(EDITOR, "/apps/builds")).body.find((x: any) => x.sessionId === sid);
  assert.ok(b, "出现在「我的 → 制作中」");
  assert.equal(b.title, "团队周报收集页");
  // 会话页「+ → 做应用」先进入搭建再发：同样登记
  const s2 = (await call(EDITOR, "/sessions", "POST", {})).body.id;
  assert.equal((await call(EDITOR, `/sessions/${s2}/build/start`, "POST", { kind: "app" })).status, 200);
  assert.equal((await call(EDITOR, `/sessions/${s2}/runs`, "POST", { input: "做一个客户回访表" })).status, 201);
  await waitIdle(s2);
  assert.ok((await call(EDITOR, "/apps/builds")).body.some((x: any) => x.sessionId === s2 && x.title === "做一个客户回访表"));
});

test("上下文延续：迭代默认回到最近一次发布所在的会话（同一个 harness 会话接着跑）；看不到那个会话的人在新会话里继续，靠项目说明与改动记录", async () => {
  const created = await call(EDITOR, "/sessions", "POST", { agentId: agent.id });
  const sid = created.body.id ?? created.body.session?.id;
  const s = await session(editor, sid);
  await writeProject(s.env, "/home/user/projects/cont", "c1");
  const out = await s.call("publish_app", { path: "/home/user/projects/cont/dist", name: "cont", changes: "首个版本" });
  assert.equal((await resource(editor, out.id, "artifact")).data.sessionId, sid);
  await updateRows("runs", { id: `run_${sid}` }, { status: "completed" });
  const cat = (await call(EDITOR, "/apps")).body.find((x: any) => x.ref === `res:${out.id}`);
  assert.equal(cat.buildSessionId, sid, "自己看得到最近发布的会话");

  const r = await call(EDITOR, "/apps/create", "POST", { mode: "iterate", appId: out.id, description: "加一个筛选" });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.continued, true);
  assert.equal(r.body.sessionId, sid, "回到原会话");
  await waitIdle(sid);
  const msgs = JSON.stringify((await call(EDITOR, `/sessions/${sid}`)).body.messages);
  assert.match(msgs, /加一个筛选/);
  assert.match(msgs, /APP_NOTES\.md/);
  assert.ok((await call(EDITOR, "/apps/builds")).body.some((b: any) => b.sessionId === sid && b.mode === "iterate"), "回到制作中");

  // 不想要原会话的上下文：明确要新会话
  const fresh = await call(EDITOR, "/apps/create", "POST", { mode: "iterate", appId: out.id, description: "重新整理", continueSession: false });
  assert.equal(fresh.body.continued, false);
  assert.notEqual(fresh.body.sessionId, sid);
  await waitIdle(fresh.body.sessionId);

  // 别人（有编辑权限、看不到原会话）：新会话，第一条消息要求先读上下文
  const { shareAsset } = await import("../server/assets/repo");
  await shareAsset(editor, out.id, { grants: [{ userId: other.userId, permission: "edit" }] });
  assert.equal((await call(OTHER, "/apps")).body.find((x: any) => x.ref === `res:${out.id}`).buildSessionId, undefined, "别人的会话不给");
  const theirs = await call(OTHER, "/apps/create", "POST", { mode: "iterate", appId: out.id, description: "改配色", agentId: agent.id });
  assert.equal(theirs.status, 201, JSON.stringify(theirs.body));
  assert.equal(theirs.body.continued, false);
  await waitIdle(theirs.body.sessionId, OTHER);
  assert.match(JSON.stringify((await call(OTHER, `/sessions/${theirs.body.sessionId}`)).body.messages), /读结果里的 context/);

  const versions = (await call(OTHER, `/apps/res:${out.id}/versions`)).body;
  assert.equal(versions[0].changes, "首个版本");
});

test("插槽默认 Kumi（2026-10-14 走查）：Kumi 发布后自动安装绑 Kumi；授权页列表含 Kumi（最前）也能换专用 Agent；指向已删 Agent 的绑定按 Kumi 回答", async () => {
  const kumiId = await kumiAgentId(owner);
  const slotted = { ...manifest, name: "写作助手", agents: { writer: { description: "负责写周报的 Agent" } }, permissions: ["data.user", "agents.chat:writer"] };
  const s = await session(editor, undefined, { kumi: true });
  for (const [dir, agents, want] of [["kw1", undefined, kumiId], ["kw2", { writer: agent.id }, agent.id]] as const) {
    await s.env.writeFile(`/home/user/projects/${dir}/kumi-app.json`, JSON.stringify(slotted), cc);
    await s.env.writeFile(`/home/user/projects/${dir}/dist/index.html`, "<h1>w</h1>", cc);
    const out = await s.call("publish_app", { path: `/home/user/projects/${dir}/dist`, name: dir, ...(agents ? { agents } : {}) });
    assert.equal(out.published, true, JSON.stringify(out));
    const st = (await call(EDITOR, `/apps/res:${out.id}`)).body;
    assert.deepEqual(st.install.agentBindings, { writer: want }, `${dir}：插槽绑 ${want === kumiId ? "Kumi" : "指定的 Agent"}`);
    assert.deepEqual(st.install.unboundSlots, [], "不用再去授权页选");
    assert.equal(st.agents[0]?.id, kumiId, "授权页给插槽选 Agent 的列表里 Kumi 在最前");
    assert.ok(st.agents.some((a: any) => a.id === agent.id));
    const toKumi = await call(EDITOR, `/apps/res:${out.id}/install`, "POST", { agentBindings: { writer: kumiId } });
    assert.equal(toKumi.status, 200, JSON.stringify(toKumi.body));
    assert.deepEqual(toKumi.body.agentBindings, { writer: kumiId });
    const ok = await call(EDITOR, `/apps/res:${out.id}/install`, "POST", { agentBindings: { writer: agent.id } });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.deepEqual(ok.body.agentBindings, { writer: agent.id });
  }
  // 指向已经不存在的 Agent（迁移删掉的原搭建 Agent / 示例 Agent）：按 Kumi 回答，不要求重新选
  const { repo } = await import("../server/db/data-source.ts");
  const { AppInstalls } = await import("../server/db/entities.ts");
  const row = (await repo(AppInstalls).find({ where: { workspaceId: ws, userId: editor.userId } })).find((r) => r.agentBindings.includes(agent.id))!;
  await repo(AppInstalls).update({ id: row.id }, { agentBindings: JSON.stringify({ writer: "agent_gone" }) });
  const st = (await call(EDITOR, `/apps/${encodeURIComponent(row.appRef)}`)).body;
  assert.deepEqual(st.install.agentBindings, { writer: kumiId });
  assert.deepEqual(st.install.unboundSlots, []);
});

test("接着改 Kumi 做的应用：回到原 Kumi 会话，重新进入应用搭建（目标是这个应用）；指定的 Agent 是 Kumi 时也走 Kumi", async () => {
  const kumiId = await kumiAgentId(owner);
  const created = await call(EDITOR, "/sessions", "POST", { agentId: kumiId });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const sid = created.body.id ?? created.body.session?.id;
  const s = await session(editor, sid, { kumi: true });
  await writeProject(s.env, "/home/user/projects/kcont", "k1");
  const out = await s.call("publish_app", { path: "/home/user/projects/kcont/dist", name: "kcont", changes: "首个版本" });
  assert.equal(out.published, true, JSON.stringify(out));
  await updateRows("runs", { id: `run_${sid}` }, { status: "completed" });
  const { startBuild, endBuild, readSessionBuild } = await import("../server/engine/build-modes.ts");
  await startBuild(editor, sid, "app", { name: "kcont" });
  await endBuild(editor, sid, "published");
  assert.equal((await readSessionBuild(ws, sid))?.active, false);

  const r = await call(EDITOR, "/apps/create", "POST", { mode: "iterate", appId: out.id, description: "加一个筛选" });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.continued, true);
  assert.equal(r.body.sessionId, sid, "回到原 Kumi 会话");
  assert.equal(r.body.agentId, kumiId);
  assert.equal(r.body.build.kind, "app");
  assert.equal(r.body.build.active, true, "重新进入应用搭建");
  assert.equal(r.body.build.target.id, out.id);
  await waitIdle(sid);
  assert.match(JSON.stringify((await call(EDITOR, `/sessions/${sid}`)).body.messages), /加一个筛选/);

  const fresh = await call(EDITOR, "/apps/create", "POST", { mode: "iterate", appId: out.id, description: "重新整理", continueSession: false, agentId: kumiId });
  assert.equal(fresh.status, 201, JSON.stringify(fresh.body));
  assert.equal(fresh.body.continued, false);
  assert.equal(fresh.body.agentId, kumiId);
  assert.equal(fresh.body.build.target.id, out.id);
  await waitIdle(fresh.body.sessionId);
});

// ---- 终审回归 ----
test("终审 I6：应用令牌调不了创建、制作中、版本、回滚、存模板接口", async () => {
  const { issueAppToken } = await import("../server/engine/apps/tokens");
  const token = await issueAppToken(owner, `res:${appId}`, ["data.user"], 60_000);
  const hit = (path: string, method = "GET", body?: unknown) =>
    fetch(base + "/api" + path, { method, headers: { "content-type": "application/json", authorization: `Bearer ${token}`, "x-workspace-id": ws }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) }).then((r) => r.status);
  for (const [path, method, body] of [
    ["/apps/create/readiness", "GET"],
    ["/apps/create", "POST", { mode: "describe", description: "x" }],
    ["/apps/builds", "GET"],
    [`/apps/res:${appId}/versions`, "GET"],
    [`/apps/res:${appId}/rollback`, "POST", { version: 1 }],
    [`/apps/res:${appId}/template`, "POST", {}],
  ] as [string, string, unknown?][])
    assert.ok([401, 403].includes(await hit(path, method, body)), `${method} ${path} 应拒绝应用令牌`);
});

test("终审 I1：同一个应用按名字（作者）与按 appId（编辑者）同时发布，排队执行，版本号各不相同、历史不丢", async () => {
  const base1 = await publishFilesAsApp(owner, cfg, "race-app", { "/index.html": Buffer.from("<p>0</p>") }, {});
  const { shareAsset } = await import("../server/assets/repo");
  await shareAsset(owner, base1.id, { grants: [{ userId: editor.userId, permission: "edit" }] });
  const results = await Promise.all([
    publishFilesAsApp(owner, cfg, "race-app", { "/index.html": Buffer.from("<p>by name</p>") }, {}),
    publishFilesAsApp(editor, cfg, "", { "/index.html": Buffer.from("<p>by id</p>") }, { appId: base1.id }),
    publishFilesAsApp(owner, cfg, "", { "/index.html": Buffer.from("<p>owner by id</p>") }, { appId: base1.id }),
  ]);
  assert.deepEqual(results.map((r) => r.data.version).sort(), [2, 3, 4]);
  const final = await resource(owner, base1.id, "artifact");
  assert.deepEqual(final.data.history.map((h: any) => h.version), [1, 2, 3, 4]);
});

test("终审 I2：作者下线后，编辑者不能按 appId 把它发回线上；作者可以", async () => {
  const { unpublishApp } = await import("../server/engine/cloudflare-publish");
  const a = await publishFilesAsApp(owner, cfg, "offline-app", { "/index.html": Buffer.from("x") }, {});
  const { shareAsset } = await import("../server/assets/repo");
  await shareAsset(owner, a.id, { grants: [{ userId: editor.userId, permission: "edit" }] });
  await unpublishApp(owner, a.id);
  await assert.rejects(publishFilesAsApp(editor, cfg, "", { "/index.html": Buffer.from("y") }, { appId: a.id }), /只有作者能重新发布/);
  const back = await publishFilesAsApp(owner, cfg, "", { "/index.html": Buffer.from("z") }, { appId: a.id });
  assert.equal(back.data.unpublishedAt, undefined);
});

test("终审 I3：源码快照不带 .env、.npmrc、私钥等；常见配置点文件保留；放所有项目的目录不当项目根", async () => {
  const s = await session(owner);
  const dir = "/home/user/projects/secret-app";
  await writeProject(s.env, dir, "s1");
  for (const [f, c] of [[".env", "TOKEN=abc"], [".env.local", "X=1"], [".npmrc", "//registry/:_authToken=t"], ["deploy.pem", "-----BEGIN"], [".gitignore", "node_modules"]])
    await s.env.writeFile(`${dir}/${f}`, c, cc);
  const out = await s.call("publish_app", { path: `${dir}/dist`, name: "secret-app" });
  const names = await zipNames(owner, (await resource(owner, out.id, "artifact")).data.sourceSha);
  assert.ok(names.includes(".gitignore"));
  for (const bad of [".env", ".env.local", ".npmrc", "deploy.pem"]) assert.ok(!names.includes(bad), bad);
  await s.env.writeFile("/home/user/projects/dist/index.html", "<p>x</p>", cc);
  const broad = await s.call("publish_app", { path: "/home/user/projects/dist", name: "broad-app" });
  assert.equal(broad.sourceSaved, false);
});

test("终审 I4：manifest 没变的版本不重复存；回滚到哪一版用那一版生效的 manifest；迭代不清空简介", async () => {
  const m1 = { ...manifest, name: "m-app", permissions: ["data.user"] };
  const m2 = { ...manifest, name: "m-app", permissions: ["data.user", "data.shared"] };
  const a = await publishFilesAsApp(owner, cfg, "m-app", { "/index.html": Buffer.from("1") }, { manifest: m1 as any, description: "简介" });
  await publishFilesAsApp(owner, cfg, "m-app", { "/index.html": Buffer.from("2") }, { manifest: m1 as any });
  await publishFilesAsApp(owner, cfg, "m-app", { "/index.html": Buffer.from("3") }, { manifest: m2 as any });
  const h = (await resource(owner, a.id, "artifact")).data.history;
  assert.ok(h[0].manifest && !h[1].manifest && h[2].manifest, "第 2 版与第 1 版相同，不再存");
  const back = await rollbackApp(owner, a.id, 2);
  assert.deepEqual(back.data.manifest.permissions, ["data.user"], "v2 生效的是 v1 的 manifest");
  assert.equal(back.data.description, "简介");
  const { appendHistory } = await import("../server/engine/cloudflare-publish");
  let hist: any[] = [];
  for (let v = 1; v <= HISTORY_MAX + 5; v++) hist = appendHistory(hist, { version: v, bundleSha: "x", manifest: m1 as any, publishedAt: v, publishedBy: "u", sessionId: "" });
  assert.equal(hist.length, HISTORY_MAX);
  assert.ok(hist[0].manifest, "截断后留下的第一条补上生效的 manifest");
  assert.equal(hist.filter((e) => e.manifest).length, 1);
});

test("终审：查看者调创建接口是 403；发起失败不留空会话", async () => {
  assert.equal((await call(VIEWER, "/apps/create", "POST", { mode: "describe", description: "x" })).status, 403);
  const before = await countRows("sessions");
  const { _setRunQuotaForTests } = (await import("../server/engine/wiring")) as any;
  void _setRunQuotaForTests;
  // API Key 限定了别的 Agent：建会话前就会被拒（runWithHarness 的 Agent 范围检查）
  const { startAppBuild } = await import("../server/engine/apps/creation");
  await assert.rejects(startAppBuild({ ...editor, agentScope: ["agent_other"] }, { mode: "describe", description: "做个表单", agentId: agent.id }, "zh"));
  assert.equal(await countRows("sessions"), before, "失败后会话被清掉");
});

test("第六轮走查：创建应用的会话名——给了应用名用应用名，否则是 ≤ 24 字的短标题（描述里说的名字不按句式认，由 start_build / publish_app 的名字改，WP12 #134）", async () => {
  const long = "活动报名表：填写姓名、邮箱、场次，同一邮箱同一场次不能重复报名，顶部按场次统计人数，还要报名名单分页和撤销";
  const { appBuildTitle } = await import("../shared/session-title.ts");
  const cases: [Record<string, unknown>, string][] = [
    [{ description: `应用名叫「走查 6 · 活动报名表」。${long}` }, appBuildTitle(`应用名叫「走查 6 · 活动报名表」。${long}`)],
    [{ description: long, name: "活动报名" }, "活动报名"],
  ];
  for (const [body, want] of cases) {
    const r = await call(EDITOR, "/apps/create", "POST", { mode: "describe", ...body });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    await waitIdle(r.body.sessionId);
    assert.equal((await call(EDITOR, `/sessions/${r.body.sessionId}`)).body.session.name, want);
    if (body.name) assert.match(JSON.stringify((await call(EDITOR, `/sessions/${r.body.sessionId}`)).body), /应用名：活动报名/, "应用名也告诉 Agent");
  }
  const r = await call(EDITOR, "/apps/create", "POST", { mode: "describe", description: long });
  await waitIdle(r.body.sessionId);
  const name = (await call(EDITOR, `/sessions/${r.body.sessionId}`)).body.session.name as string;
  assert.ok(Array.from(name).length <= 24 && name.endsWith("…"), name);
  assert.ok(name.startsWith("活动报名表"), name);
});

test("走查周报助手：代码用 kumi.data.user、kumi-app.json 没申请——publish_app 拒发并说明；已发布的老应用里，作者在应用页一键补上权限并授予自己，别人下次打开按「新权限」确认", async () => {
  const s = await session(editor);
  const dir = "/home/user/projects/weekly-perm";
  await s.env.writeFile(`${dir}/kumi-app.json`, JSON.stringify({ ...manifest, name: "周报权限", permissions: ["data.shared"] }), cc);
  await s.env.writeFile(`${dir}/dist/index.html`, "<script>const k=window.kumi;k.data.user.get('draft')</script>", cc);
  await assert.rejects(s.call("publish_app", { path: `${dir}/dist`, name: "weekly-perm" }), (e: any) => e.status === 400 && /data\.user/.test(e.message) && /permissions/.test(e.message));

  // 已经发出去的老应用（发布检查之前）：直接造一个 manifest 缺 data.user 的
  await s.env.writeFile(`${dir}/dist/index.html`, "<h1>ok</h1>", cc);
  const out = await s.call("publish_app", { path: `${dir}/dist`, name: "weekly-perm" });
  assert.equal(out.published, true, JSON.stringify(out));
  const ref = `res:${out.id}`;
  const denied = await call(EDITOR, `/apps/${ref}/invoke`, "POST", { capability: "data.get", args: { scope: "user", key: "draft" } });
  assert.equal(denied.status, 403);
  assert.equal(denied.body.code, "permission_denied");
  assert.deepEqual({ scope: denied.body.details.scope, declared: denied.body.details.declared }, { scope: "data.user", declared: false }, "宿主拿得到缺的是哪项、应用申请没申请");
  assert.match(denied.body.details.label, /只属于你的应用数据/);

  const fixed = await call(EDITOR, `/apps/${ref}/permissions`, "POST", { scope: "data.user" });
  assert.equal(fixed.status, 200, JSON.stringify(fixed.body));
  assert.ok(fixed.body.manifest.permissions.includes("data.user"), "补进了当前版本的 manifest");
  assert.ok(fixed.body.install.grantedScopes.includes("data.user"), "并授予了自己");
  assert.equal((await call(EDITOR, `/apps/${ref}/invoke`, "POST", { capability: "data.get", args: { scope: "user", key: "draft" } })).status, 200, "补上后马上能用");
  // 插槽、本体、集成这类要另外声明的权限不能一键补
  assert.equal((await call(EDITOR, `/apps/${ref}/permissions`, "POST", { scope: "agents.chat:writer" })).status, 400);
  // 看得到但不能编辑应用的人：不能补申请
  const { shareAsset } = await import("../server/assets/repo");
  await shareAsset(editor, out.id, { grants: [{ userId: other.userId, permission: "view" }] });
  assert.equal((await call(OTHER, `/apps/${ref}/permissions`, "POST", { scope: "assets.read" })).status, 403);
});

test("接着改带附件与引用（用户反馈：「要改什么」只有纯文本框）：首页式上传的附件、@ 的资产随第一条进新会话 / 回到原会话", async () => {
  const created = await call(EDITOR, "/sessions", "POST", { agentId: agent.id });
  const s = await session(editor, created.body.id ?? created.body.session?.id);
  await writeProject(s.env, "/home/user/projects/attach-it", "a1");
  const out = await s.call("publish_app", { path: "/home/user/projects/attach-it/dist", name: "attach-it" });
  await updateRows("runs", { id: `run_${s.sid}` }, { status: "completed" });
  const up = async (name: string, body: string) => {
    const r = await fetch(base + `/api/uploads?name=${encodeURIComponent(name)}`, { method: "POST", headers: { cookie: EDITOR, "x-workspace-id": ws, "content-type": "text/plain", origin: base }, body });
    return ((await r.json()) as { id: string }).id;
  };
  const note = await addResource(editor, "artifact", "改版说明", { format: "html", content: "<p>REF-MARK 按钮改成蓝色</p>", description: "", agentId: "", sessionId: "" });
  for (const continueSession of [false, true]) {
    const file = await up("标注.txt", `UPLOAD-MARK-${continueSession}`);
    const r = await call(EDITOR, "/apps/create", "POST", { mode: "iterate", appId: out.id, description: "按附件改", continueSession, attachments: [file], references: [note.id] });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.continued, continueSession);
    await waitIdle(r.body.sessionId);
    const msgs = JSON.stringify((await call(EDITOR, `/sessions/${r.body.sessionId}`)).body.messages);
    assert.match(msgs, /标注\.txt/, `附件进了会话（continue=${continueSession}）`);
    assert.match(msgs, /改版说明/, "引用的资产进了这条消息");
    assert.deepEqual((await call(EDITOR, "/uploads")).body, [], "首页那份已认领走");
  }
  // 别人的 / 不存在的附件：不建会话、不发起
  const bad = await call(EDITOR, "/apps/create", "POST", { mode: "iterate", appId: out.id, description: "x", continueSession: false, attachments: ["up_00000000000000000000"] });
  assert.equal(bad.status, 400);
});
