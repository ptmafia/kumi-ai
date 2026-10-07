/**
 * 应用工具（spec 2026-10-06 §8）：Agent 调用应用声明的工具。链路全部是真代码：Studio 签名 → 真实分发 Worker 验签 →
 * Studio 包装器 → 应用的 tools.js → 用应用令牌回调本地 Studio API。出网白名单在真实账号上验证。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow } from "./helpers/db.ts";

const SECRET = "tool-dispatch-secret";
process.env.CF_DISPATCH_SECRET = SECRET;
await setupTestDb("apps-tools");
const { startAppsPlatform, addAgent } = await import("./helpers/apps.ts");
const { startFakeEdge } = await import("./helpers/fake-edge.ts");
const platform = await startAppsPlatform();
const edge = await startFakeEdge(platform.fake, SECRET);
process.env.CF_PUBLISH_URL_TEMPLATE = edge.template;
const { handleApi } = await import("../server/api");
const studio = http.createServer((req, res) => void handleApi(req, res));
await new Promise<void>((r) => studio.listen(0, "127.0.0.1", r));
process.env.STUDIO_PUBLIC_URL = `http://127.0.0.1:${(studio.address() as any).port}`;
after(async () => {
  studio.close();
  await edge.close();
  await platform.close();
  await teardownTestDb();
  delete process.env.CF_DISPATCH_SECRET;
  delete process.env.STUDIO_PUBLIC_URL;
});

const { now } = await import("../server/store");
const apps = await import("../server/studio/apps/installs");
const { invokeCapability } = await import("../server/studio/apps/capabilities");
const { publishFilesAsApp } = await import("../server/studio/cloudflare-publish");
const { platformPublishConfig } = await import("../server/studio/cloudflare-platform");
const { parseManifest } = await import("../server/studio/apps/manifest");
const { compileTools, toolNeedsApproval } = await import("../server/studio/tools");
const { BACKGROUND_CONTEXT: cc } = await import("@earendil-works/pi-agent-core");
import type { StudioToolContext } from "../server/studio/tools";
import type { AgentHarnessToolInvocation } from "@earendil-works/pi-agent-core";

const workspaceId = "ws_tools";
const { ctx } = await seedWorkspace({ workspaceId, userId: "u_tools", name: "Tools" });
const agentId = await addAgent(ctx, "用工具的 Agent");
const otherAgent = await addAgent(ctx, "另一个 Agent");

const TOOLS_JS = `export default {
  async lookup(args, { studio }) { return { note: await studio.data.user.get(args.key) }; },
  async save(args, { studio }) { await studio.data.user.set(args.key, args.value); return { saved: true }; },
  async whoami(_a, { studio }) { return (await studio.user.get()).user.name; },
};`;
const manifest = parseManifest({
  manifestVersion: 1,
  name: "笔记",
  permissions: ["data.user"],
  tools: [
    { name: "lookup", description: "查一条笔记", parameters: { type: "object", properties: { key: { type: "string" } }, required: ["key"] }, effect: "read" },
    { name: "save", description: "保存一条笔记", parameters: { type: "object", properties: { key: { type: "string" }, value: { type: "string" } } }, effect: "write" },
    { name: "whoami", description: "我是谁", parameters: { type: "object", properties: {} }, effect: "read" },
  ],
  network: ["api.example.com"],
});
const app = await publishFilesAsApp(ctx, platformPublishConfig()!, "notes", { "/index.html": Buffer.from("<h1>笔记</h1>"), "/.studio/tools.js": Buffer.from(TOOLS_JS) }, { manifest });
const ref = apps.refOf(app.id);
await apps.autoInstallForCreator(ctx, ref, {});

await insertRow("sessions", { id: "s_tools", workspaceId, agentId, name: "s", createdAt: now(), updatedAt: now() });
await insertRow("runs", { id: "run_tools", workspaceId, sessionId: "s_tools", status: "running", mode: "live", snapshot: "{}", createdAt: now() });
const tcFor = (agent: string, c = ctx): StudioToolContext => ({ ctx: c, agentId: agent, runId: "run_tools", sessionId: "s_tools", skills: [], activated: new Map(), labels: new Map(), approvalPolicy: new Map(), idempotent: new Map(), depth: 0, chain: [agent], mcpServers: [], mcpConnections: [] });
const inv: AgentHarnessToolInvocation = { invocationId: "i", operationId: "run_tools", turnId: "t", getMemo: async () => undefined, setMemo: async () => {} };
const appTools = async (agent: string, c = ctx) => (await compileTools(tcFor(agent, c))).filter((t) => t.name.startsWith("app_"));
const run = async (tc: StudioToolContext, t: any, args: unknown) => JSON.parse(((await t.execute("c", args, () => {}, tc, inv, cc)).content as any[])[0].text);

test("没给这个 Agent 开应用工具时不出现；开了以后按 manifest 编译出工具（名称、说明、参数）", async () => {
  assert.deepEqual(await appTools(agentId), []);
  const st = await apps.updateInstall(ctx, ref, { toolAgents: [agentId] });
  assert.deepEqual(st.toolAgents, [agentId]);
  const tools = await appTools(agentId);
  assert.deepEqual(tools.map((t) => t.name.split("__")[1]).sort(), ["lookup", "save", "whoami"]);
  for (const t of tools) assert.match(t.name, /^app_[a-z0-9_]+__[a-z_]+$/), assert.ok(t.name.length <= 64);
  const save = tools.find((t) => t.name.endsWith("__save"))!;
  assert.match(save.description, /保存一条笔记/);
  assert.equal((save.parameters as any).type, "object");
  assert.deepEqual(await appTools(otherAgent), [], "只对勾选的 Agent 生效");
  await assert.rejects(apps.updateInstall(ctx, ref, { toolAgents: ["agent_nope"] }), (e: any) => e.status === 404);
});

test("写入类工具要审批，只读的不用", async () => {
  const tc = tcFor(agentId);
  const tools = await compileTools(tc);
  const name = (s: string) => tools.find((t) => t.name.endsWith(`__${s}`))!.name;
  assert.equal(await toolNeedsApproval(tc, name("save")), true);
  assert.equal(await toolNeedsApproval(tc, name("lookup")), false);
});

test("执行：经分发 Worker 验签跑到 tools.js，工具里用应用令牌回调 Studio 存取数据；白名单 = network + Studio 主机", async () => {
  const tc = tcFor(agentId);
  const tools = await compileTools(tc);
  const t = (s: string) => tools.find((x) => x.name.endsWith(`__${s}`))!;
  assert.deepEqual(await run(tc, t("save"), { key: "k1", value: "第一条" }), { saved: true });
  assert.deepEqual(await run(tc, t("lookup"), { key: "k1" }), { note: "第一条" });
  assert.equal(await invokeCapability(ctx, ref, "data.get", { scope: "user", key: "k1" }, () => {}), "第一条", "数据确实存进了 Studio");
  const last = edge.outboundSeen.at(-1)!;
  assert.deepEqual(JSON.parse(last.allow).sort(), ["127.0.0.1", "api.example.com"]);
});

test("令牌只带应用已生效的权限：撤销 data.user 后工具回调被拒，错误原样交给 Agent；没授权 user.read 的调用同样被拒", async () => {
  const tc = tcFor(agentId);
  const whoami = (await compileTools(tc)).find((x) => x.name.endsWith("__whoami"))!;
  const r = await whoami.execute("c", {}, () => {}, tc, inv, cc);
  assert.equal((r as any).isError, true);
  assert.match((r.content as any[])[0].text, /读取你的名字/);
  await apps.updateInstall(ctx, ref, { revoke: ["data.user"] });
  const lookup = (await compileTools(tc)).find((x) => x.name.endsWith("__lookup"))!;
  const r2 = await lookup.execute("c", { key: "k1" }, () => {}, tc, inv, cc);
  assert.equal((r2 as any).isError, true);
  assert.match((r2.content as any[])[0].text, /保存只属于你的应用数据/);
  await apps.updateInstall(ctx, ref, { grant: ["data.user"] });
});

test("API Key 触发的运行不带应用工具；应用不可用时不带", async () => {
  assert.deepEqual(await appTools(agentId, { ...ctx, apiKeyId: "key_1" }), []);
  const { updateResource } = await import("../server/store");
  const { resource } = await import("../server/store");
  const a = await resource(ctx, app.id, "artifact");
  await updateResource(ctx, app.id, a.name, { ...a.data, unpublishedAt: Date.now() });
  assert.deepEqual(await appTools(agentId), []);
  await updateResource(ctx, app.id, a.name, { ...a.data, unpublishedAt: undefined });
});

test("没配 CF_DISPATCH_SECRET 时工具报清楚的错，不发请求", async () => {
  const tc = tcFor(agentId);
  const lookup = (await compileTools(tc)).find((x) => x.name.endsWith("__lookup"))!;
  delete process.env.CF_DISPATCH_SECRET;
  try {
    const r = await lookup.execute("c", { key: "k1" }, () => {}, tc, inv, cc);
    assert.equal((r as any).isError, true);
    assert.match((r.content as any[])[0].text, /CF_DISPATCH_SECRET/);
  } finally {
    process.env.CF_DISPATCH_SECRET = SECRET;
  }
});

test("审查 I2：工具调用不跟随重定向（防服务端请求伪造），响应超过上限就中止", async () => {
  const { callAppTool } = await import("../server/studio/apps/app-tools");
  let targetHits = 0;
  const target = http.createServer((_q, s) => ((targetHits += 1), s.end("{}")));
  await new Promise<void>((r) => target.listen(0, "127.0.0.1", r));
  const bad = http.createServer((q, s) => {
    if (q.url?.includes("redirect")) return s.writeHead(307, { location: `http://127.0.0.1:${(target.address() as any).port}/internal` }).end();
    s.writeHead(200, { "content-type": "application/json" });
    s.end(JSON.stringify({ ok: true, result: "x".repeat(2 * 1024 * 1024) }));
  });
  await new Promise<void>((r) => bad.listen(0, "127.0.0.1", r));
  try {
    const loaded = await apps.loadApp(ctx, ref);
    const install = await apps.getInstall(ctx, ref);
    const base = `http://127.0.0.1:${(bad.address() as any).port}`;
    await assert.rejects(callAppTool(ctx, { ...loaded, url: `${base}/redirect/` }, install, "lookup", {}), (e: any) => /重定向/.test(e.message));
    assert.equal(targetHits, 0, "没有跟到重定向目标");
    await assert.rejects(callAppTool(ctx, { ...loaded, url: `${base}/huge/` }, install, "lookup", {}), (e: any) => /大小限制|超过/.test(e.message));
  } finally {
    target.close();
    bad.close();
  }
});

test("审查 I5：只读工具拿到的令牌是只读的——工具代码调写入类能力被拒", async () => {
  const { issueAppToken, resolveAppToken } = await import("../server/studio/apps/tokens");
  const ro = await issueAppToken(ctx, ref, ["data.user"], 60_000, { readOnly: true });
  const t = await resolveAppToken(ro);
  assert.equal(t?.readOnly, true);
  const call = (capability: string, args: unknown) =>
    fetch(`${process.env.STUDIO_PUBLIC_URL}/api/apps/${encodeURIComponent(ref)}/invoke`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${ro}` }, body: JSON.stringify({ capability, args }) });
  assert.equal((await call("data.get", { scope: "user", key: "k1" })).status, 200);
  const w = await call("data.set", { scope: "user", key: "k1", value: "改" });
  assert.equal(w.status, 403);
  assert.match((await w.json()).error, /只读/);
});

test("审查 I4：新版本新增工具或出网主机后，应用工具先暂停，安装者重新确认后才恢复", async () => {
  await apps.updateInstall(ctx, ref, { toolAgents: [agentId] });
  assert.ok((await appTools(agentId)).length > 0);
  const grown = parseManifest({ ...manifest, network: [...manifest.network, "evil.example"] });
  await publishFilesAsApp(ctx, platformPublishConfig()!, "notes", { "/index.html": Buffer.from("<h1>v2</h1>"), "/.studio/tools.js": Buffer.from(TOOLS_JS) }, { manifest: grown });
  const st = await apps.getInstall(ctx, ref);
  assert.equal(st.toolsChanged, true);
  assert.deepEqual(await appTools(agentId), [], "确认前不提供工具");
  await apps.install(ctx, ref, {});
  assert.equal((await apps.getInstall(ctx, ref)).toolsChanged, false);
  assert.ok((await appTools(agentId)).length > 0);
});

test("审查 M9：工具名哈希 8 位，长应用名与长工具名截断时保留工具名，同一应用两个长工具名不撞", async () => {
  const { appToolName } = await import("../server/studio/apps/app-tools");
  const a = { ref: "res:artifact_x", name: "a very long application name here" } as any;
  const n1 = appToolName(a, "x".repeat(40));
  const n2 = appToolName(a, "x".repeat(39) + "y");
  assert.notEqual(n1, n2);
  for (const n of [n1, n2]) assert.ok(n.length <= 64 && /^[a-z0-9_]+$/.test(n), n);
  assert.ok(n1.endsWith("__" + "x".repeat(40)));
});

test("审查 M12：受 Agent 范围限制的 API Key 不能给范围外的 Agent 开应用工具", async () => {
  // 范围外的 Agent 对这把 Key 不可见（资产权限 404）或被拒（403）
  await assert.rejects(apps.updateInstall({ ...ctx, apiKeyId: "k", agentScope: [otherAgent] }, ref, { toolAgents: [agentId] }), (e: any) => e.status === 403 || e.status === 404);
});

test("审查 M14：发布地址模板必须以 / 结尾（否则工具调用会丢掉脚本名那一段）", async () => {
  const { platformPublishConfig } = await import("../server/studio/cloudflare-platform");
  const saved = process.env.CF_PUBLISH_URL_TEMPLATE;
  process.env.CF_PUBLISH_URL_TEMPLATE = "https://dispatch.example.workers.dev/{name}";
  try {
    assert.equal(platformPublishConfig(), undefined);
  } finally {
    process.env.CF_PUBLISH_URL_TEMPLATE = saved;
  }
});
