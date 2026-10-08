/**
 * 跨分支：Agent「草稿 / 已发布」（review-a）× 「成员」角色（review-c，K-23）。
 * 成员对配置类（含 Agent）最多查看 → 只能用已发布的 Agent；草稿只有对它有编辑权限的人能用（编辑者能用）。
 * 服务端（POST /sessions、bootstrap 的 permission）与前端入口（首页 / Agent 列表 / 编辑器用的 canStartWith、⌘K 搜索）必须一致。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow } from "./helpers/db.ts";

await setupTestDb("member-draft-agent");
const { handleApi } = await import("../server/api.ts");
const { canStartWith } = await import("../src/features/agents/publish.ts");
const { searchEverything } = await import("../src/app/search.ts");
const app: Server = createServer((req, res) => void handleApi(req, res));
await new Promise<void>((r) => app.listen(0, "127.0.0.1", r));
const base = "http://127.0.0.1:" + (app.address() as any).port;
after(async () => {
  app.closeAllConnections();
  app.close();
  await teardownTestDb();
});
const { sha, addResource } = await import("../server/store");
const { addMember } = await import("./helpers/apps.ts");
const ws = "ws_member_draft";
const { ctx: owner } = await seedWorkspace({ workspaceId: ws, userId: "u_md_owner", name: "MD" });
await addMember(ws, "u_md_editor", "editor");
await addMember(ws, "u_md_member", "member");
await addMember(ws, "u_md_viewer", "viewer");
for (const u of ["u_md_owner", "u_md_editor", "u_md_member", "u_md_viewer"])
  await insertRow("auth_sessions", { token: sha(`tok_${u}`), userId: u, expiresAt: Date.now() + 3600_000 });
const call = async (user: string, path: string, method = "GET", body?: unknown) => {
  const r = await fetch(base + "/api" + path, {
    method,
    headers: { cookie: `kumi_session=tok_${user}`, "x-workspace-id": ws, "content-type": "application/json", origin: base },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  return { status: r.status, body: (await r.json().catch(() => null)) as any };
};
const provider = await addResource(owner, "provider", "主力模型", { protocol: "openai", baseUrl: "https://api.openai.com/v1", model: "gpt-x", contextWindow: 128000, inputCost: 0, outputCost: 0, cacheRetention: "short", supportsReasoning: false, supportsImages: false, maxRetries: 2 }, "sk");
const agentData = { description: "", prompt: "你是周报助手。", providerId: provider.id };

test("成员能用已发布的 Agent、不能用草稿；编辑者能用草稿；查看者都不能发起", async () => {
  const draft = (await call("u_md_owner", "/resources", "POST", { kind: "agent", name: "草稿助手", data: agentData })).body;
  const published = (await call("u_md_owner", "/resources", "POST", { kind: "agent", name: "发布助手", data: agentData })).body;
  assert.equal((await call("u_md_owner", `/agents/${published.id}/publish`, "POST", {})).status, 200);

  // 成员：草稿 403（说明写草稿），已发布 201
  const denied = await call("u_md_member", "/sessions", "POST", { agentId: draft.id });
  assert.equal(denied.status, 403, JSON.stringify(denied.body));
  assert.match(denied.body.error, /草稿/);
  assert.equal((await call("u_md_member", "/sessions", "POST", { agentId: published.id })).status, 201, "成员能用已发布的 Agent");
  // 编辑者：Agent 默认全员可编辑，能用草稿调试
  assert.equal((await call("u_md_editor", "/sessions", "POST", { agentId: draft.id })).status, 201, "编辑者能用草稿");
  // 查看者：不能发起会话
  assert.equal((await call("u_md_viewer", "/sessions", "POST", { agentId: published.id })).status, 403);

  // 前端入口与服务端一致：bootstrap 里成员对 Agent 只有 view → canStartWith 只放行已发布的
  const boot = (await call("u_md_member", "/bootstrap")).body;
  const mine = (id: string) => boot.resources.find((r: any) => r.id === id);
  assert.equal(mine(draft.id).permission, "view", "成员对配置类最多查看");
  assert.equal(canStartWith(mine(draft.id)), false);
  assert.equal(canStartWith(mine(published.id)), true);
  const searched = searchEverything(boot, "", { role: "member" }).agents.map((a: any) => a.id);
  assert.ok(searched.includes(published.id) && !searched.includes(draft.id), JSON.stringify(searched));

  const editorBoot = (await call("u_md_editor", "/bootstrap")).body;
  assert.equal(canStartWith(editorBoot.resources.find((r: any) => r.id === draft.id)), true, "编辑者的入口里有草稿");

  // 查看者：⌘K 不列「开始新会话」的 Agent（首页换成「共享给我的」）
  const viewerBoot = (await call("u_md_viewer", "/bootstrap")).body;
  assert.deepEqual(searchEverything(viewerBoot, "", { role: "viewer" }).agents, []);
});
