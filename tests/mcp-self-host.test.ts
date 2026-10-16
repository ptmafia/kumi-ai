/**
 * Kumi 自连（设计 §11.3；计划 T6.5）：把本机 Kumi 的 /mcp 当外部 MCP 接进另一个工作空间，用 Kumi 自己的 MCP 客户端与 OAuth 客户端
 * （另一套独立实现）走一遍：
 * - OAuth：Kumi 的 OAuth 客户端经元数据发现、动态注册（带 application_type）、PKCE、iss 校验拿到令牌；
 * - Kumi 作为 MCP Apps 宿主：只给界面的工具（kumi_confirm_decide / kumi_confirm_view）不进 Agent 的工具列表（visibleToModel）；
 *   写工具结果里的确认凭据只在 _meta，交给模型的内容（mcpToolResult）里没有。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1,localhost";
process.env.KUMI_MCP_TRUSTED_HOSTS = "kumi-local";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";

await setupTestDb("mcp-self-host");
await import("../server/assets/hooks");
const { startMcpTestServer, loginCookie, consent } = await import("./helpers/mcp.ts");
const srv = await startMcpTestServer();
after(async () => {
  delete process.env.KUMI_MCP_TRUSTED_HOSTS;
  await srv.close();
  await teardownTestDb();
});
const base = srv.base;
const { addResource } = await import("../server/store.ts");
const { connectMcp } = await import("../server/mcp.ts");
const { startMcpAuthorization, completeMcpAuthorization, takePendingAuth } = await import("../server/oauth.ts");
const { visibleToModel, mcpToolResult } = await import("../server/engine/ui/mcp.ts");

// 被连接的一方（Kumi 作为 MCP 服务端）
const target = "ws_self_target";
await seedWorkspace({ workspaceId: target, userId: "u_self", name: "被连接的空间" });
// 连接的一方（Kumi 作为 MCP 宿主），同一个人
const host = "ws_self_host";
const { ctx } = await seedWorkspace({ workspaceId: host, userId: "u_self_host", name: "宿主空间" });
const COOKIE = await loginCookie("u_self");

test("Kumi 的 OAuth 客户端连 Kumi 的授权服务：发现、动态注册、PKCE、同意、iss 校验、换令牌", async () => {
  const mcp = await addResource(ctx, "mcp", "Kumi（自连）", { url: base + "/mcp", auth: "oauth", uiEnabled: true });
  const { authorizationUrl } = await startMcpAuthorization(ctx, mcp.id, base);
  assert.ok(authorizationUrl, "要用户授权");
  assert.equal(authorizationUrl!.origin + authorizationUrl!.pathname, base + "/oauth/authorize");
  assert.equal(authorizationUrl!.searchParams.get("code_challenge_method"), "S256");
  assert.equal(authorizationUrl!.searchParams.get("resource"), base + "/mcp");
  const c = await consent(authorizationUrl!.toString(), COOKIE, { workspaceId: target, scopes: ["kumi:read", "kumi:write"] });
  const back = new URL(c.redirect);
  assert.equal(back.searchParams.get("iss"), base);
  const entry = await takePendingAuth(back.searchParams.get("state")!);
  assert.ok(entry);
  await completeMcpAuthorization(ctx, entry!, { code: back.searchParams.get("code")!, iss: back.searchParams.get("iss")! }, base);
  const conn = await connectMcp(ctx, mcp.id);
  try {
    const names = conn.tools.map((t) => t.name);
    assert.ok(names.includes("kumi_compute_metric") && names.includes("kumi_create_automation"));
    assert.ok(!names.includes("ask_kumi"), "没授权运行：不列 ask_kumi");
  } finally {
    await conn.close();
  }
});

test("Kumi 当宿主：只给界面的工具不进 Agent 工具列表；确认凭据只在 _meta，模型拿到的内容里没有", async () => {
  // 用一个令牌（bearer）连，客户端名 kumi-local 在测试里加进白名单
  const { authorizeAndToken } = await import("./helpers/mcp.ts");
  const tok = await authorizeAndToken(base, COOKIE, { workspaceId: target });
  const mcp = await addResource(ctx, "mcp", "Kumi（令牌）", { url: base + "/mcp", auth: "bearer", uiEnabled: true }, tok.access_token);
  const conn = await connectMcp(ctx, mcp.id);
  try {
    const all = conn.tools.map((t) => t.name);
    assert.ok(all.includes("kumi_confirm_decide") && all.includes("kumi_confirm_view"), "白名单宿主 + 声明了界面：服务端登记了只给界面的工具");
    const forModel = conn.tools.filter((t) => visibleToModel(t as never)).map((t) => t.name);
    assert.ok(!forModel.includes("kumi_confirm_decide") && !forModel.includes("kumi_confirm_view"), "Agent 的工具列表里没有它们");
    const raw = (await conn.callTool({ name: "kumi_create_automation", arguments: { title: "自连测试", instruction: "取上周花费写结论", schedule: { freq: "weekly", days: [1], time: "10:00" } } }, {})) as never as { _meta?: Record<string, any> };
    const token = raw._meta?.["kumi/confirm"]?.confirmToken;
    assert.match(String(token), /^kct_/);
    const toModel = mcpToolResult(raw as never, undefined);
    assert.ok(!JSON.stringify(toModel.content).includes(token), "模型拿到的内容里没有凭据");
  } finally {
    await conn.close();
  }
});
