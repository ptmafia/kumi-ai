/**
 * Kumi 的「接入 MCP」搭建模式（单一主助手批 2 追加项 N2）。脚本化模型、Kumi 会话、本机假 MCP 服务：
 *   - POST /sessions { build: { kind: "mcp" } }：首轮有 save_mcp / list_mcp_tools / enable_mcp_tools；日常问答没有；
 *   - save_mcp 走确认、建出 MCP 连接（地址与授权方式），会话 build.target 是这个连接；同一地址再存是更新、不重复建；
 *   - list_mcp_tools 列出工具（只读 / 写，不列只给界面用的）与推荐（只读的；相关性交给模型）；enable_mcp_tools 走确认、enabledTools 正确；
 *     下一次运行 Kumi 的有效配置带上这个 MCP；
 *   - OAuth 服务：save_mcp / list_mcp_tools 返回 needsAuthorization（会话里挂授权卡），授权卡用的接口返回授权地址；
 *   - 运行中 start_build("mcp") 后下一轮就有这些工具；非所有者调用时直接说明只有所有者能接入（不弹确认）。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import http from "node:http";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";
import { startMcpUiServer } from "./helpers/mcp-ui-server.ts";

await setupTestDb("kumi-build-mcp");
await import("../server/assets/hooks");
const model = await startScriptedModel();
const app = await startApp();
const ui = await startMcpUiServer();
// 要 OAuth 的 MCP 服务：/mcp 一律 401；授权服务器元数据与动态注册（POST /mcp/:id/authorize 发起授权要用）
const oauth = http.createServer((req, res) => {
  const base = `http://127.0.0.1:${(oauth.address() as { port: number }).port}`;
  if (req.url === "/.well-known/oauth-authorization-server") {
    res.setHeader("Content-Type", "application/json");
    return res.end(
      JSON.stringify({
        issuer: base,
        authorization_endpoint: base + "/oauth/authorize",
        token_endpoint: base + "/oauth/token",
        registration_endpoint: base + "/oauth/register",
        response_types_supported: ["code"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["none"],
      }),
    );
  }
  if (req.url === "/oauth/register") {
    res.writeHead(201, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ client_id: "n2-client", client_id_issued_at: Math.floor(Date.now() / 1000), redirect_uris: ["http://127.0.0.1/api/mcp/oauth/callback"] }));
  }
  res.writeHead(401, { "WWW-Authenticate": "Bearer" });
  res.end();
});
await new Promise<void>((r) => oauth.listen(0, "127.0.0.1", r));
const oauthUrl = `http://127.0.0.1:${(oauth.address() as { port: number }).port}/mcp`;
after(async () => {
  await stopInflightRuns();
  await app.close();
  await model.close();
  await ui.close();
  await new Promise<void>((r) => oauth.close(() => r()));
  await teardownTestDb();
});

const p = await app.request("/resources", "POST", { kind: "provider", name: "测试模型", data: { protocol: "openai", baseUrl: model.base, model: "kumi-n2", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
assert.equal(p.status, 201, p.text);

const MCP_TOOLS = ["save_mcp", "list_mcp_tools", "enable_mcp_tools"];
const BM = await import("../server/engine/build-modes.ts");
const workspaceId = (await app.request("/bootstrap")).body.workspace.id as string;
/**
 * 建一个处在搭建里的 Kumi 会话：POST /sessions { build }。接口的 kind 枚举还没加 mcp / skill 时（server/api.ts 由主线改）
 * 退回「先建会话、再写会话标记」，与接口写的是同一个标记（build-modes.ts newBuild / writeSessionBuild）。
 */
export async function buildSession(kind: "mcp" | "skill", as?: { cookie?: string }): Promise<{ id: string; build: any }> {
  const r = await app.request("/sessions", "POST", { build: { kind } }, as);
  if (r.status === 201) return { id: r.body.id, build: r.body.build };
  assert.match(r.text, /build\.kind/, r.text);
  const s = await app.request("/sessions", "POST", {}, as);
  assert.equal(s.status, 201, s.text);
  const b = BM.newBuild(kind);
  await BM.writeSessionBuild(workspaceId, s.body.id, b);
  return { id: s.body.id, build: b };
}
const waitRun = async (runId: string, as: { cookie?: string } | undefined, done: (r: any) => boolean) => {
  for (let n = 0; n < 1500; n++) {
    const r = await app.request("/runs/" + runId, "GET", undefined, as);
    assert.equal(r.status, 200, r.text);
    if (done(r.body)) return r.body;
    await new Promise((res) => setTimeout(res, 20));
  }
  throw new Error("运行没有到达预期状态");
};
const kumiTurn = (i: ScriptInput) => /你是 Kumi/.test(i.system);
const buildOf = async (sid: string) => (await app.request(`/sessions/${sid}`)).body.session.build;
/** 发一条消息，遇到确认就同意（approve=false 时遇到确认算失败），直到运行结束 */
const send = async (sid: string, input: string, as?: { cookie?: string }, o: { approvals?: string[] } = {}) => {
  const r = await app.request(`/sessions/${sid}/runs`, "POST", { input }, as);
  assert.equal(r.status, 201, r.text);
  const runId = r.body.runId as string;
  for (;;) {
    const run = await waitRun(runId, as, (x) => x.status !== "running");
    if (run.status !== "awaiting_approval") {
      assert.equal(run.status, "completed", JSON.stringify(run));
      return runId;
    }
    const action = run.actions.find((a: any) => a.status === "pending") ?? run.actions[run.actions.length - 1];
    o.approvals?.push(action.tool ?? action.name);
    const d = await app.request(`/actions/${action.id}/decision`, "POST", { approved: true }, as);
    assert.equal(d.status, 200, d.text);
    await waitRun(runId, as, (x) => x.status !== "awaiting_approval" || x.actions.every((a: any) => a.id !== action.id || a.status !== "pending"));
  }
};
/** 工具结果正文（模型看到的前面带一行「[step:…]」） */
const bodyOf = (content: string) => content.replace(/^\[step:[^\]]*\]\n/, "");
const resultOf = (i: ScriptInput, n: number) => JSON.parse(bodyOf(i.toolResults[n].content));

test("接入 MCP：save_mcp 确认后建连接 → list_mcp_tools 列工具与推荐 → enable_mcp_tools 确认后保存；页头目标是这个连接", async () => {
  const turns: ScriptInput[] = [];
  let listed: any;
  model.setScript("kumi-n2", (i) => {
    if (!kumiTurn(i)) return { text: "标题" };
    turns.push(i);
    if (/接入图表/.test(i.lastUser)) {
      const n = i.toolResults.length;
      if (n === 0) return { calls: [{ id: "m1", name: "save_mcp", args: { name: "图表服务", url: ui.url, auth: "none", description: "画指标图" } }] };
      const saved = resultOf(i, 0);
      if (n === 1) return { calls: [{ id: "m2", name: "list_mcp_tools", args: { id: saved.mcp.id } }] };
      if (n === 2) {
        listed = resultOf(i, 1);
        return { calls: [{ id: "m3", name: "enable_mcp_tools", args: { id: saved.mcp.id, tools: ["show_chart"] } }] };
      }
      return { text: "接好了" };
    }
    return { text: "好" };
  });
  const s = { body: await buildSession("mcp") };
  assert.deepEqual({ kind: s.body.build.kind, active: s.body.build.active }, { kind: "mcp", active: true });
  const approvals: string[] = [];
  await send(s.body.id, "帮我接入图表 MCP", undefined, { approvals });
  // 首轮就有三件工具；系统提示词是接入 MCP 的做法
  for (const t of MCP_TOOLS) assert.ok(turns[0].tools.includes(t), `首轮该有 ${t}：${turns[0].tools.join(",")}`);
  assert.match(turns[0].system, /## 搭建模式：接入 MCP/);
  // save_mcp 与 enable_mcp_tools 走确认，list 不用
  assert.deepEqual(approvals, ["保存 MCP 连接", "启用 MCP 工具"]);
  const saved = resultOf(turns[1], 0);
  assert.equal(saved.saved, true);
  assert.equal(saved.created, true);
  assert.equal(saved.mcp.url, ui.url);
  assert.equal(saved.mcp.auth, "none");
  // 工具清单：只读 / 写；只给界面用的不列；默认推荐只读的（相关性交给模型）
  const names = listed.tools.map((x: any) => x.name);
  assert.ok(names.includes("show_chart") && names.includes("save_note"), names.join(","));
  assert.ok(!names.includes("list_points"), "只给界面用的工具不列");
  assert.equal(listed.tools.find((x: any) => x.name === "show_chart").access, "read");
  assert.equal(listed.tools.find((x: any) => x.name === "save_note").access, "write");
  assert.deepEqual(listed.recommended, ["show_chart", "only_structured", "ask_name"], "默认推荐全部只读工具（和目标相关的由模型挑：这里模型只启用 show_chart）");
  assert.ok(!listed.recommended.includes("save_note"));
  // 连接：地址、授权方式、已连接、启用的工具
  const r = await app.request(`/resources/${saved.mcp.id}`);
  assert.equal(r.status, 200, r.text);
  assert.deepEqual({ kind: r.body.kind, name: r.body.name, url: r.body.data.url, auth: r.body.data.auth, status: r.body.data.status, enabled: r.body.data.enabledTools }, { kind: "mcp", name: "图表服务", url: ui.url, auth: "none", status: "connected", enabled: ["show_chart"] });
  // 页头「正在接入 图表服务」
  const b = await buildOf(s.body.id);
  assert.deepEqual({ id: b.target?.id, name: b.target?.name, active: b.active }, { id: saved.mcp.id, name: "图表服务", active: true });

  // 同一地址再存（没带 id，换了个名字）：更新已有的连接、不重复建，也不悄悄改掉用户起的名字（走查 2026-10-15 P2-5）；
  // 结果明确写「已更新已有的连接「图表服务」（未新建）」，让 Kumi 告诉用户
  model.setScript("kumi-n2", (i) => {
    if (!kumiTurn(i)) return { text: "标题" };
    turns.push(i);
    if (!i.toolResults.length) return { calls: [{ id: "m4", name: "save_mcp", args: { name: "图表服务 2", url: `${ui.url} `, auth: "none", description: "新说明" } }] };
    return { text: "改好了" };
  });
  turns.length = 0;
  await send(s.body.id, "再接一次图表服务");
  const again = resultOf(turns[1], 0);
  assert.equal(again.created, false);
  assert.equal(again.updatedExisting, true);
  assert.equal(again.mcp.id, saved.mcp.id);
  assert.equal(again.mcp.name, "图表服务", "同一地址命中已有连接时不改名");
  assert.match(again.notice, /已更新已有的连接「图表服务」（未新建）/);
  assert.match(again.notice, /告诉用户/);
  let mine = (await app.request("/resources")).body.filter((x: any) => x.kind === "mcp" && x.data?.url === ui.url);
  assert.equal(mine.length, 1);
  assert.equal(mine[0].name, "图表服务");
  assert.equal(mine[0].data.description, "新说明", "地址、授权方式、说明照常更新");
  assert.deepEqual(mine[0].data.enabledTools, ["show_chart"], "已启用的工具不丢");
  assert.equal((await buildOf(s.body.id)).target?.name, "图表服务");

  // 明确改名（带 id）：照用户说的改
  model.setScript("kumi-n2", (i) => {
    if (!kumiTurn(i)) return { text: "标题" };
    turns.push(i);
    if (!i.toolResults.length) return { calls: [{ id: "m5", name: "save_mcp", args: { id: saved.mcp.id, name: "指标图表", url: ui.url, auth: "none" } }] };
    return { text: "改好了" };
  });
  turns.length = 0;
  await send(s.body.id, "把它改名叫指标图表");
  const renamed = resultOf(turns[1], 0);
  assert.equal(renamed.created, false);
  assert.equal(renamed.mcp.name, "指标图表");
  assert.equal(renamed.updatedExisting, undefined, "带 id 的修改不是「撞上同一地址」");
  mine = (await app.request("/resources")).body.filter((x: any) => x.kind === "mcp" && x.data?.url === ui.url);
  assert.deepEqual(mine.map((x: any) => x.name), ["指标图表"]);

  // 日常问答：没有这三件工具；Kumi 的有效配置带上了这个 MCP（按需加载）
  turns.length = 0;
  model.setScript("kumi-n2", (i) => {
    if (kumiTurn(i)) turns.push(i);
    return { text: "好" };
  });
  const daily = (await app.request("/sessions", "POST", {})).body.id as string;
  await send(daily, "上周花了多少");
  for (const t of MCP_TOOLS) assert.ok(!turns[0].tools.includes(t), `日常问答不该有 ${t}`);
  assert.ok(turns[0].tools.includes("load_mcp_tools"), `保存后 Kumi 能按需加载这个 MCP：${turns[0].tools.join(",")}`);
});

test("OAuth 服务：save_mcp / list_mcp_tools 返回 needsAuthorization；授权卡用的接口给出授权地址", async () => {
  const turns: ScriptInput[] = [];
  model.setScript("kumi-n2", (i) => {
    if (!kumiTurn(i)) return { text: "标题" };
    turns.push(i);
    const n = i.toolResults.length;
    if (n === 0) return { calls: [{ id: "o1", name: "save_mcp", args: { name: "OAuth 服务", url: oauthUrl, auth: "oauth" } }] };
    if (n === 1) return { calls: [{ id: "o2", name: "list_mcp_tools", args: { id: resultOf(i, 0).mcp.id } }] };
    return { text: "请先授权" };
  });
  const sid = (await buildSession("mcp")).id;
  await send(sid, "接入 OAuth 服务");
  const saved = resultOf(turns[1], 0);
  assert.equal(saved.needsAuthorization, true, JSON.stringify(saved));
  assert.equal(saved.mcp.auth, "oauth");
  assert.match(saved.next, /去授权/);
  assert.equal(saved.connectionsUrl, "#/connections/mcp");
  const listed = resultOf(turns[2], 1);
  assert.equal(listed.needsAuthorization, true, JSON.stringify(listed));
  // 授权卡「去授权」：与连接页同一个接口，返回授权服务器的地址并下发绑定浏览器的 Cookie
  const auth = await app.request(`/mcp/${saved.mcp.id}/authorize`, "POST", {});
  assert.equal(auth.status, 200, auth.text);
  assert.equal(auth.body.authorized, false);
  assert.ok(String(auth.body.authorizationUrl).includes("/oauth/authorize"), auth.text);
  // 授权卡的解析（前端纯函数）
  const { parseMcpAccessNeed } = await import("../src/features/cards/McpAuthorizeCard.tsx");
  assert.deepEqual(parseMcpAccessNeed(bodyOf(turns[1].toolResults[0].content)), { kind: "authorize", id: saved.mcp.id, name: "OAuth 服务" });
  assert.equal(parseMcpAccessNeed(JSON.stringify({ saved: true, mcp: { id: "x", name: "y" } })), undefined);
});

test("运行中 start_build(mcp) 后下一轮就有接入工具；非所有者进不了接入 MCP 的搭建（start_build 直接说明只有所有者能接入）", async () => {
  const turns: ScriptInput[] = [];
  model.setScript("kumi-n2", (i) => {
    if (!kumiTurn(i)) return { text: "标题" };
    turns.push(i);
    const n = i.toolResults.length;
    if (n === 0) return { calls: [{ id: "b1", name: "start_build", args: { kind: "mcp", name: "图表" } }] };
    return { text: "好" };
  });
  // 所有者：同一次运行里 start_build 之后下一轮就有接入工具
  const sid = (await app.request("/sessions", "POST", {})).body.id as string;
  await send(sid, "帮我接一个 MCP");
  for (const t of MCP_TOOLS) assert.ok(!turns[0].tools.includes(t), `进入前不该有 ${t}`);
  for (const t of MCP_TOOLS) assert.ok(turns[1].tools.includes(t), `start_build 后该有 ${t}：${turns[1].tools.join(",")}`);
  // 编辑者：start_build 被拒，说明只有所有者能接入，没有接入工具
  turns.length = 0;
  const editor = await app.addMember("editor");
  const esid = (await app.request("/sessions", "POST", {}, editor)).body.id as string;
  await send(esid, "帮我接一个 MCP", editor);
  assert.match(turns[1].toolResults[0].content, /只有工作空间所有者能接入 MCP 服务/);
  for (const t of MCP_TOOLS) assert.ok(!turns[1].tools.includes(t), `编辑者不该有 ${t}`);
});

test("推荐（纯函数）：默认推荐全部只读（不含只给服务界面用的）；写操作不默认推荐；相关性交给模型（不再按目标切词）", async () => {
  const { recommendMcpTools } = await import("../server/engine/mcp-build-tools.ts");
  const tools = [
    { name: "search_pages", description: "Search pages", annotations: { readOnlyHint: true } },
    { name: "get_page", description: "Read a page", annotations: { readOnlyHint: true } },
    { name: "create_page", description: "Create a page" },
    { name: "delete_page", description: "Delete a page", annotations: { destructiveHint: true } },
    { name: "widget_data", annotations: { readOnlyHint: true }, _meta: { ui: { visibility: ["app"] } } },
  ];
  assert.deepEqual(recommendMcpTools(tools), { recommended: ["search_pages", "get_page"] });
  const src = readFileSync(new URL("../server/engine/mcp-build-tools.ts", import.meta.url), "utf8");
  assert.doesNotMatch(src, /goalTerms|params\.goal/);
});
