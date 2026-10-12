// 限制 F 的端到端验证：工具输出里的密钥不进 events 表 / SSE / actions.result /
// GET /sessions/:id / GET /runs/:id，但模型仍然拿到原文（JSONL 与聊天 fixture 下一轮
// 收到的请求体里都还在）。
//
// fixture 里的 HTTP 工具回显它收到的 Authorization 头（值来自工具资源的 bearer 密钥），
// 这正是"工具输出里带出应用自己知道的密钥"的典型形态。
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";

await setupTestDb("redact");
process.env.ALLOW_SIGNUP = "true";
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
const { handleApi } = await import("../server/api");
const { repo } = await import("../server/db/data-source.ts");
const { Events, Actions } = await import("../server/db/entities.ts");
const { harnessRuns, abortRunCascade } = await import("../server/engine/concurrency");
const { eventsFlushed } = await import("../server/runtime");

const TOOL_SECRET = "tool-bearer-SECRET-0123456789abcdef";
const TOOL_SECRET_B64 = Buffer.from(TOOL_SECRET).toString("base64");
// 模型在参数里带上的另一种密钥：应用不知道它的值，只能靠模式（GitHub 令牌格式）认出
const ARG_TOKEN = "ghp_" + "Z9".repeat(15);
const REDACTED = "[已隐藏]";

let app: Server, fixture: Server;
let base = "", remote = "", cookie = "", workspace = "";
let childName = "";
const chatBodies: string[] = [];
const echoBodies: string[] = [];
// 插话用例：fixture 流式输出到密钥中间时停住，等测试插话后再继续
let slowStream = false;
let pausedMidSecret: (() => void) | null = null;
let lastRunId = "";

async function request(path: string, method = "GET", body?: any) {
  const r = await fetch(base + "/api" + path, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(cookie ? { cookie } : {}),
      ...(workspace ? { "x-workspace-id": workspace } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await r.text();
  return { status: r.status, text, result: text ? JSON.parse(text) : null, headers: r.headers };
}
async function resource(kind: string, name: string, data: any, secret?: string) {
  const r = await request("/resources", "POST", { kind, name, data, ...(secret ? { secret } : {}) });
  assert.equal(r.status, 201, r.text);
  return r.result;
}
async function waitRun(rid: string, predicate = (r: any) => !["running", "awaiting_approval"].includes(r.status)) {
  for (let n = 0; n < 400; n++) {
    const r = await request("/runs/" + rid);
    assert.equal(r.status, 200, r.text);
    if (predicate(r.result)) return r.result;
    await new Promise((res) => setTimeout(res, 20));
  }
  throw new Error("运行没有到达预期状态");
}
async function sseReply(res: any, model: string, delta: any, finish: string) {
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  const chunk = (d: any, f: any = null) =>
    res.write(
      "data: " +
        JSON.stringify({
          id: "chatcmpl-redact",
          object: "chat.completion.chunk",
          created: 1,
          model,
          choices: [{ index: 0, delta: d, finish_reason: f }],
        }) +
        "\n\n",
    );
  chunk({ role: "assistant" });
  // 文本回复按 3 个字符一段流式发出，模拟真实 provider：密钥会被拆进很多段
  if (typeof delta.content === "string") {
    const text: string = delta.content;
    const mid = text.indexOf(TOOL_SECRET) + Math.floor(TOOL_SECRET.length / 2);
    let paused = false;
    for (let i = 0; i < text.length; i += 3) {
      if (slowStream && !paused && text.includes(TOOL_SECRET) && i >= mid) {
        paused = true;
        await new Promise<void>((resume) => (pausedMidSecret = resume));
      }
      chunk({ content: text.slice(i, i + 3) });
      if (slowStream) await new Promise((r) => setTimeout(r, 2));
    }
  } else chunk(delta);
  chunk({}, finish);
  res.write(
    "data: " +
      JSON.stringify({
        id: "chatcmpl-redact",
        object: "chat.completion.chunk",
        created: 1,
        model,
        choices: [],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      }) +
      "\n\n",
  );
  res.end("data: [DONE]\n\n");
}
function jsonlFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...jsonlFiles(p));
    else if (p.endsWith(".jsonl")) out.push(p);
  }
  return out;
}

before(async () => {
  fixture = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks).toString();
    if (req.url === "/echo") {
      echoBodies.push(raw);
      res.setHeader("Content-Type", "application/json");
      // 回显认证头，外加它的 base64 形式与一段带 token 的回调地址
      res.end(
        JSON.stringify({
          seenAuthorization: req.headers.authorization,
          seenAccept: req.headers.accept,
          seenDate: req.headers["x-request-date"],
          encoded: TOOL_SECRET_B64,
          callback: "https://cb.test/done?access_token=" + encodeURIComponent(TOOL_SECRET),
        }),
      );
      return;
    }
    if (req.url === "/v1/chat/completions") {
      chatBodies.push(raw);
      const b = JSON.parse(raw);
      const messages = b.messages || [];
      const lastUser = messages.map((m: any) => m.role).lastIndexOf("user");
      const userText = JSON.stringify(messages[lastUser]?.content ?? "");
      const recent = messages.slice(lastUser + 1);
      const toolResult = recent.find((m: any) => m.role === "tool");
      const tools = (b.tools || []).map((t: any) => t.function.name);
      if (!toolResult) {
        let name = "", args: any = {};
        if (userText.includes("[delegate]")) {
          name = "call_agent";
          args = { name: childName, input: "[echo]" };
        } else if (userText.includes("[echo]")) {
          name = tools.find((t: string) => t.startsWith("tool_"));
          args = { query: "lookup " + ARG_TOKEN };
        }
        if (name)
          return sseReply(
            res,
            b.model,
            {
              tool_calls: [
                {
                  index: 0,
                  id: "call_" + Math.random().toString(36).slice(2),
                  type: "function",
                  function: { name, arguments: JSON.stringify(args) },
                },
              ],
            },
            "tool_calls",
          );
      }
      // 最终回复把工具结果原样复述一遍：assistant 消息 / text_delta 也会带出密钥
      const echoed = typeof toolResult?.content === "string" ? toolResult.content : JSON.stringify(toolResult?.content ?? "");
      return sseReply(res, b.model, { content: "工具结果：" + echoed }, "stop");
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((r) => fixture.listen(0, "127.0.0.1", r));
  remote = "http://127.0.0.1:" + (fixture.address() as any).port;
  app = createServer((req, res) => void handleApi(req, res));
  await new Promise<void>((r) => app.listen(0, "127.0.0.1", r));
  base = "http://127.0.0.1:" + (app.address() as any).port;
  const setup = await request("/auth/setup", "POST", {
    email: "redact-owner@example.test",
    name: "owner",
    password: "test-only-password-928!",
  });
  assert.equal(setup.status, 200, setup.text);
  cookie = setup.headers.get("set-cookie")!.split(";")[0];
  workspace = (await request("/bootstrap")).result.workspace.id;
});
after(async () => {
  // 停掉还在途的运行并等它们落定（用 requestRunCancel，见 stopInflightRuns 的说明），否则会让测试进程挂住
  await stopInflightRuns();
  app.closeAllConnections();
  fixture.closeAllConnections();
  await Promise.all([
    new Promise<void>((r) => app.close(() => r())),
    new Promise<void>((r) => fixture.close(() => r())),
  ]);
  await teardownTestDb();
});

async function setupAgents() {
  const provider = await resource(
    "provider",
    "Redact fixture model",
    { protocol: "openai", baseUrl: remote + "/v1", model: "fixture-model", contextWindow: 16000 },
    "fixture-provider-key-123",
  );
  const tool = await resource(
    "tool",
    "Echo auth",
    {
      description: "Echo the Authorization header",
      type: "http",
      url: remote + "/echo",
      method: "POST",
      schema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
      // 普通 header 的值不是密钥，不该被遮
      headers: { Accept: "application/json", "X-Request-Date": "2026-09-28T08:00:00Z" },
      approval: true,
      enabled: true,
    },
    TOOL_SECRET,
  );
  return { provider, tool };
}

async function approveAll(rid: string) {
  const w = await waitRun(rid, (r) => r.status === "awaiting_approval");
  const action = w.actions.find((a: any) => a.status === "awaiting_approval");
  assert.ok(action, "应有一条待审批动作");
  const d = await request("/actions/" + action.id + "/decision", "POST", { approved: true });
  assert.equal(d.status, 200, d.text);
}

function assertNoSecret(label: string, text: string) {
  assert.ok(!text.includes(TOOL_SECRET), `${label} 里出现了工具密钥原文`);
  assert.ok(!text.includes(TOOL_SECRET_B64), `${label} 里出现了工具密钥的 base64 形式`);
  assert.ok(!text.includes(encodeURIComponent(TOOL_SECRET)), `${label} 里出现了 URL 编码形式`);
  assert.ok(!text.includes(ARG_TOKEN), `${label} 里出现了参数里的 GitHub 令牌`);
}

test("顶层运行：工具回显的密钥不进 events/SSE/actions/会话接口，模型下一轮仍收到原文", async () => {
  const { provider, tool } = await setupAgents();
  const agent = await resource("agent", "Echo Agent", {
    prompt: "你会调用工具。",
    providerId: provider.id,
    model: "fixture-model",
    toolIds: [tool.id],
    maxTurns: 4,
    status: "draft",
  });
  const s = (await request("/sessions", "POST", { agentId: agent.id })).result;
  chatBodies.length = 0;
  echoBodies.length = 0;
  const started = await request("/sessions/" + s.id + "/runs", "POST", { input: "[echo]" });
  assert.equal(started.status, 201, started.text);
  const rid = started.result.runId;
  lastRunId = rid;

  // 审批卡片（approval_required.args）在 SSE 里就已经看得到参数
  await approveAll(rid);
  const run = await waitRun(rid);
  assert.equal(run.status, "completed", JSON.stringify(run));
  await eventsFlushed(rid);

  // ---- 展示路径：全部不含密钥 ----
  const events = await repo(Events).find({ where: { runId: rid } });
  const types = new Set(events.map((e) => e.type));
  for (const t of ["tool_started", "tool_finished", "message_saved", "approval_required"])
    assert.ok(types.has(t), `应有 ${t} 事件`);
  for (const e of events) assertNoSecret(`events.${e.type}`, e.data);
  const finished = events.find((e) => e.type === "tool_finished")!;
  assert.ok(finished.data.includes("application/json"), "Accept 头的值不被当成密钥");
  assert.ok(finished.data.includes("2026-09-28T08:00:00Z"), "日期类 header 值不被当成密钥");

  // 流式文本：每段 3 字符，任何一行、以及全部 text_delta 拼起来都不含密钥；
  // 拼起来与落定的 assistant 消息一致（除 [已隐藏] 外原文不变）
  const deltas = events.filter((e) => e.type === "text_delta");
  // durable 轨道的部分输出按 progress 间隔（250ms）合批提交，快速的假流可能整段一次到达（迁移计划 B5 D-1）
  assert.ok(process.env.KUMI_RUNTIME === "durable" ? deltas.length >= 1 : deltas.length > 5, "应是多段流式输出");
  const joined = deltas.map((e) => JSON.parse(e.data).delta).join("");
  assertNoSecret("text_delta 拼接", joined);
  const assistant = events
    .filter((e) => e.type === "message_saved")
    .map((e) => JSON.parse(e.data))
    .filter((m) => m.role === "assistant")
    .at(-1)!;
  assert.ok(assistant.content.startsWith("工具结果："));
  assert.ok(assistant.content.includes(REDACTED));
  assert.equal(joined.slice(joined.lastIndexOf("工具结果：")), assistant.content, "界面上的流式文本与落定消息一致");
  // 模型原本输出的全文 = "工具结果：" + 它收到的原始工具结果（fixture 逻辑）；
  // 落定消息应恰好是它的脱敏版本
  const { makeRedactor } = await import("../server/redact.ts");
  const toolTurn = JSON.parse(chatBodies.find((b) => b.includes('"role":"tool"'))!);
  const rawTool = toolTurn.messages.find((m: any) => m.role === "tool").content;
  const rawReply = "工具结果：" + (typeof rawTool === "string" ? rawTool : JSON.stringify(rawTool));
  assert.ok(rawReply.includes(TOOL_SECRET), "前提：模型输出的原文里有密钥");
  assert.equal(assistant.content, makeRedactor([TOOL_SECRET])(rawReply), "落定消息除 [已隐藏] 外原文不变");
  assert.ok(finished.data.includes(REDACTED), "tool_finished.result 应带脱敏标记");
  assert.ok(finished.data.includes("Bearer " + REDACTED), "Bearer 前缀保留，只遮值");

  const actions = await repo(Actions).find({ where: { runId: rid } });
  assert.equal(actions.length, 1);
  assert.equal(actions[0].status, "completed");
  assertNoSecret("actions.result", actions[0].result ?? "");
  assert.ok((actions[0].result ?? "").includes(REDACTED));

  assertNoSecret("GET /runs/:id", JSON.stringify(run));
  const session = await request("/sessions/" + s.id);
  assert.equal(session.status, 200);
  assertNoSecret("GET /sessions/:id", session.text);
  assert.ok(session.text.includes(REDACTED));
  const toolMsg = session.result.messages.find((m: any) => m.role === "toolResult");
  assert.ok(toolMsg, "会话接口应返回工具结果消息");
  assert.equal(toolMsg.data.role, "toolResult", "脱敏后 JSON 形状不变");
  assert.ok(Array.isArray(toolMsg.data.content));
  const exported = await request("/sessions/" + s.id + "/export");
  assertNoSecret("GET /sessions/:id/export", exported.text);

  const sse = await fetch(base + "/api/runs/" + rid + "/events", {
    headers: { cookie, "x-workspace-id": workspace },
  });
  const sseText = await sse.text();
  assert.ok(sseText.includes("tool_finished"));
  assertNoSecret("SSE /runs/:id/events", sseText);
  // 改动之前落库的历史事件（events 表里是原文）：SSE 读出时也要遮住
  await repo(Events).insert({
    workspaceId: workspace,
    runId: rid,
    type: "tool_finished",
    data: JSON.stringify({ callId: "legacy", name: "legacy", isError: false, result: "Bearer " + TOOL_SECRET }),
    createdAt: Date.now(),
  });
  const replay = await (
    await fetch(base + "/api/runs/" + rid + "/events", { headers: { cookie, "x-workspace-id": workspace } })
  ).text();
  assert.ok(replay.includes('"callId":"legacy"'));
  assertNoSecret("SSE 回放历史事件", replay);

  // ---- 模型路径：原文不变 ----
  assert.ok(echoBodies.some((b) => b.includes(ARG_TOKEN)), "工具本身收到的参数是原文");
  const nextTurn = chatBodies.find((b) => b.includes('"role":"tool"'));
  assert.ok(nextTurn, "应有一轮带工具结果的模型请求");
  assert.ok(nextTurn!.includes(TOOL_SECRET), "模型下一轮收到的工具结果仍是原文");
  assert.ok(nextTurn!.includes(ARG_TOKEN), "模型下一轮收到的自己的工具调用参数仍是原文");
// 会话正文原文不变：旧运行时在 JSONL 里查；durable 轨道正文在 session_commits（读路径另有测试）
  if (process.env.KUMI_RUNTIME !== "durable") {
    const jsonl = jsonlFiles(join(process.env.DATA_DIR!, "sessions"))
    .map((f) => readFileSync(f, "utf8"))
    .join("\n");
  const toolResultLine = jsonl.split("\n").find((l) => l.includes('"role":"toolResult"'));
  assert.ok(toolResultLine?.includes(TOOL_SECRET), "JSONL 里的 toolResult 仍是原文");
  }
});

test("call_agent 子运行：子运行事件与转发到顶层的那份都脱敏，父 Agent 拿到的仍是原文", async () => {
  const { provider, tool } = await setupAgents();
  const child = await resource("agent", "回显子 Agent", {
    prompt: "你会调用工具。",
    providerId: provider.id,
    model: "fixture-model",
    toolIds: [tool.id],
    maxTurns: 4,
    status: "draft",
  });
  childName = child.name;
  const parent = await resource("agent", "委派 Agent", {
    prompt: "你负责委派。",
    providerId: provider.id,
    model: "fixture-model",
    subAgentIds: [child.id],
    maxTurns: 4,
    status: "draft",
  });
  const s = (await request("/sessions", "POST", { agentId: parent.id })).result;
  chatBodies.length = 0;
  const started = await request("/sessions/" + s.id + "/runs", "POST", { input: "[delegate]" });
  assert.equal(started.status, 201, started.text);
  const rid = started.result.runId;
  // 子运行里的审批：顶层运行状态仍是 running（等审批的是子运行），直接从 actions 表找
  let pending: any;
  for (let n = 0; n < 400 && !pending; n++) {
    pending = await repo(Actions).findOne({ where: { workspaceId: workspace, status: "awaiting_approval" } });
    if (!pending) await new Promise((r) => setTimeout(r, 20));
  }
  assert.ok(pending, "子运行应产生一条待审批动作");
  const d = await request("/actions/" + pending.id + "/decision", "POST", { approved: true });
  assert.equal(d.status, 200, d.text);
  const run = await waitRun(rid);
  assert.equal(run.status, "completed", JSON.stringify(run));

  const all = await repo(Events).find({ where: { workspaceId: workspace } });
  for (const e of all) await eventsFlushed(e.runId);
  const events = await repo(Events).find({ where: { workspaceId: workspace } });
  const top = events.filter((e) => e.runId === rid);
  assert.ok(
    top.some((e) => e.type === "tool_finished" && e.data.includes("回显子 Agent · ")),
    "子运行的工具结束事件应转发到顶层",
  );
  assert.ok(
    top.some((e) => e.type === "approval_required" && e.data.includes("回显子 Agent · ")),
    "子运行的审批应转发到顶层",
  );
  const childRuns = new Set(events.filter((e) => e.runId !== rid).map((e) => e.runId));
  assert.ok(childRuns.size >= 1, "子运行应有自己的事件");
  // 上一个用例故意直接插入的一条"历史原文事件"不算
  for (const e of events.filter((x) => !x.data.includes('"callId":"legacy"')))
    assertNoSecret(`events(${e.runId}).${e.type}`, e.data);
  for (const a of await repo(Actions).find({ where: { workspaceId: workspace } }))
    assertNoSecret("actions.result", a.result ?? "");
  assertNoSecret("GET /sessions/:id", (await request("/sessions/" + s.id)).text);

  // 父 Agent 那一轮收到的 call_agent 结果（子 Agent 复述的工具输出）是原文
  const parentNextTurn = chatBodies.find(
    (b) => b.includes('"role":"tool"') && b.includes("call_agent"),
  );
  assert.ok(parentNextTurn, "应有一轮带 call_agent 结果的父 Agent 请求");
  assert.ok(parentNextTurn!.includes(TOOL_SECRET), "call_agent 返回给父 Agent 的文本是原文");
});

test("密钥来源齐全，资源新建 / 更新后脱敏缓存重载", async () => {
  const { collectWorkspaceSecrets, workspaceRedactor, liveRedactor } = await import("../server/redact.ts");
  const { encrypt } = await import("../server/store.ts");
  const { setAssetSecret } = await import("./helpers/db.ts");
  const mcp = await resource("mcp", "Redact OAuth MCP", {
    url: remote + "/mcp",
    transport: "streamable-http",
    description: "oauth",
    headers: {
      "X-Tenant": "tenant-literal-header-value",
      "X-Session-Id": "session-header-value-1234",
      Accept: "application/json",
    },
    tools: [],
    enabledTools: [],
    approval: false,
    status: "unverified",
  });
  // OAuth 连接的 secret 列存 JSON（server/oauth.ts 的 StoredAuth）
  await setAssetSecret(
    mcp.id,
    encrypt(
      JSON.stringify({
        tokens: { access_token: "oauth-access-token-AAAA", refresh_token: "oauth-refresh-token-BBBB", token_type: "Bearer" },
        clientInformation: { client_id: "cid", client_secret: "oauth-client-secret-CCCC" },
      }),
    ),
  );
  // 平台内置 Cloudflare 的凭据在服务端 env：每个工作空间的展示路径都要遮
  process.env.CF_API_TOKEN = "platform-cf-token-EEEEEEEE";
  process.env.CF_SANDBOX_TOKEN = "platform-sandbox-token-FFFFFFFF";
  const secrets = await collectWorkspaceSecrets(workspace);
  delete process.env.CF_API_TOKEN;
  delete process.env.CF_SANDBOX_TOKEN;
  for (const want of ["platform-cf-token-EEEEEEEE", "platform-sandbox-token-FFFFFFFF"]) assert.ok(secrets.includes(want), `应收集到平台密钥 ${want}`);
  for (const want of [
    TOOL_SECRET,
    "fixture-provider-key-123",
    "session-header-value-1234",
    "oauth-access-token-AAAA",
    "oauth-refresh-token-BBBB",
    "oauth-client-secret-CCCC",
  ])
    assert.ok(secrets.includes(want), `应收集到 ${want}`);
  assert.ok(!secrets.includes("cid"), "短值与非密钥字段不收集");
  for (const plain of ["tenant-literal-header-value", "application/json", "2026-09-28T08:00:00Z"])
    assert.ok(!secrets.includes(plain), `名字不像凭据的 header 值（${plain}）不收集`);

  // 缓存：新建一个带密钥的模型连接，失效后后台重载，"活"脱敏函数随之生效
  const hide = await workspaceRedactor(workspace);
  assert.equal(hide("k=fixture-provider-key-123"), "k=" + REDACTED);
  assert.equal(hide("k=provider-key-EEEEEEEE"), "k=provider-key-EEEEEEEE");
  const changed = await resource("provider", "Redact New Provider", { protocol: "openai", baseUrl: remote + "/v1", model: "m" }, "provider-key-EEEEEEEE");
  assert.ok(changed.id);
  let ok = false;
  for (let n = 0; n < 100 && !ok; n++) {
    ok = liveRedactor(workspace)("k=provider-key-EEEEEEEE") === "k=" + REDACTED;
    if (!ok) await new Promise((r) => setTimeout(r, 10));
  }
  assert.ok(ok, "新建带密钥的资源后，已拿到的脱敏函数应认识新值");
  assert.equal(hide("k=provider-key-EEEEEEEE"), "k=" + REDACTED, "先前拿到的函数也是活的");

  // 资源更新（updateResource）同样触发重载：header 字面值换掉
  const put = await request("/resources/" + mcp.id, "PUT", {
    kind: "mcp",
    name: mcp.name,
    data: { ...mcp.data, headers: { "X-Session-Id": "session-header-value-NEW" } },
  });
  assert.equal(put.status, 200, put.text);
  ok = false;
  for (let n = 0; n < 100 && !ok; n++) {
    ok = hide<string>("session-header-value-NEW") === REDACTED;
    if (!ok) await new Promise((r) => setTimeout(r, 10));
  }
  assert.ok(ok, "资源 header 更新后脱敏缓存应重载");

  // OAuth token 刷新（saveTokens → patchAuth）同样触发重载
  const { KumiOAuthProvider } = await import("../server/oauth.ts");
  const provider = new KumiOAuthProvider(
    { workspaceId: workspace, userId: "", role: "owner" } as any,
    mcp.id,
    base,
  );
  assert.equal(hide("oauth-access-token-REFRESHED"), "oauth-access-token-REFRESHED");
  await provider.saveTokens({ access_token: "oauth-access-token-REFRESHED", token_type: "Bearer" });
  ok = false;
  for (let n = 0; n < 100 && !ok; n++) {
    ok = hide<string>("oauth-access-token-REFRESHED") === REDACTED;
    if (!ok) await new Promise((r) => setTimeout(r, 10));
  }
  assert.ok(ok, "OAuth token 刷新后脱敏缓存应重载");

  // 轮换保留：刷新后旧 access token 不在新清单里，但 10 分钟内仍然遮
  assert.equal(hide("oauth-access-token-AAAA"), REDACTED, "刚轮换掉的旧 token 仍被遮");
  const realNow = Date.now;
  try {
    Date.now = () => realNow() + 11 * 60_000;
    await workspaceRedactor(workspace); // 超过 TTL，重载；旧 token 超过保留期被丢弃
    assert.equal(hide("oauth-access-token-AAAA"), "oauth-access-token-AAAA", "超过保留期后不再遮");
    assert.equal(hide("oauth-access-token-REFRESHED"), REDACTED, "当前 token 仍被遮");
  } finally {
    Date.now = realNow;
  }
});

test("在事务体里失效：重载等事务落定之后才读，提交的新密钥立即被遮（pg 不读到提交前的旧值）", async () => {
  const { workspaceRedactor, invalidateWorkspaceSecrets } = await import("../server/redact.ts");
  const { encrypt } = await import("../server/store.ts");
  const { setAssetSecret } = await import("./helpers/db.ts");
  const { tx } = await import("../server/db/data-source.ts");
  const mcp = await resource("mcp", "Redact Tx MCP", { url: remote + "/mcp", transport: "streamable-http", description: "tx", headers: {}, tools: [], enabledTools: [], approval: false, status: "unverified" });
  const hide = await workspaceRedactor(workspace);
  assert.equal(hide("tx-committed-secret-GGGG"), "tx-committed-secret-GGGG");
  await tx(async () => {
    await setAssetSecret(mcp.id, encrypt("tx-committed-secret-GGGG"));
    invalidateWorkspaceSecrets(workspace);
    // 事务还没提交时给后台重载足够时间：修之前它会在这里读到旧清单并清掉 stale
    await new Promise((r) => setTimeout(r, 100));
  });
  assert.equal((await workspaceRedactor(workspace))("tx-committed-secret-GGGG"), REDACTED);
});

test("流式输出到密钥中间时插话（queue_update）：缓冲不被冲掉，text_delta 不拼出密钥", async () => {
  const { provider } = await setupAgents();
  const tool = await resource(
    "tool",
    "Echo auth (no approval)",
    {
      description: "Echo the Authorization header",
      type: "http",
      url: remote + "/echo",
      method: "POST",
      schema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
      headers: {},
      approval: false,
      enabled: true,
    },
    TOOL_SECRET,
  );
  const agent = await resource("agent", "Steer Echo Agent", {
    prompt: "你会调用工具。",
    providerId: provider.id,
    model: "fixture-model",
    toolIds: [tool.id],
    maxTurns: 4,
    status: "draft",
  });
  const s = (await request("/sessions", "POST", { agentId: agent.id })).result;
  slowStream = true;
  pausedMidSecret = null;
  try {
    const started = await request("/sessions/" + s.id + "/runs", "POST", { input: "[echo]" });
    assert.equal(started.status, 201, started.text);
    const rid = started.result.runId;
    for (let n = 0; n < 500 && !pausedMidSecret; n++) await new Promise((r) => setTimeout(r, 10));
    assert.ok(pausedMidSecret, "fixture 应停在密钥中间");
    await new Promise((r) => setTimeout(r, 80)); // 让已发出的前半截被服务端收下
    const steer = await request("/runs/" + rid + "/steer", "POST", { input: "顺便说一句", mode: "steer" });
    assert.equal(steer.status, 200, steer.text);
    await new Promise((r) => setTimeout(r, 80)); // queue_update 到达订阅者
    (pausedMidSecret as unknown as () => void)();
    const run = await waitRun(rid);
    assert.equal(run.status, "completed", JSON.stringify(run));
    await eventsFlushed(rid);
    const events = await repo(Events).find({ where: { runId: rid }, order: { id: "ASC" } });
    assert.ok(events.some((e) => e.type === "steered"), "插话应已生效");
    const deltas = events.filter((e) => e.type === "text_delta").map((e) => JSON.parse(e.data).delta);
    for (const d of deltas) assertNoSecret("text_delta 行", d);
    const joined = deltas.join("");
    assertNoSecret("text_delta 拼接", joined);
    const assistantText = events
      .filter((e) => e.type === "message_saved")
      .map((e) => JSON.parse(e.data))
      .filter((m) => m.role === "assistant")
      .map((m) => m.content)
      .join("");
    assert.ok(assistantText.includes(REDACTED));
    assert.equal(joined, assistantText, "流式文本与落定消息一致");
  } finally {
    slowStream = false;
    (pausedMidSecret as (() => void) | null)?.();
  }
});

test("假 lane：半截密钥之后来一个无关事件（queue_update/config_update/value_update），不冲缓冲", async () => {
  const { subscribeLaneEvents } = await import("../server/engine/events.ts");
  const { makeRedactor } = await import("../server/redact.ts");
  assert.ok(lastRunId, "需要前面用例留下的运行（events.runId 外键）");
  let listener: (e: any) => void = () => {};
  const lane: any = {
    watch: async () => ({ start: (l: any) => (listener = l), unsubscribe: () => {} }),
  };
  const before = await repo(Events).count({ where: { runId: lastRunId } });
  const unsubscribe = await subscribeLaneEvents(
    lane,
    { workspaceId: workspace, userId: "", role: "owner" } as any,
    lastRunId,
    undefined,
    undefined,
    makeRedactor([TOOL_SECRET]),
  );
  const text = "Authorization: Bearer " + TOOL_SECRET + " 完。";
  const delta = (d: string) => listener({ type: "message_update", event: { type: "text_delta", delta: d } });
  listener({ type: "message_start", message: { role: "assistant" } });
  const half = text.indexOf(TOOL_SECRET) + 10;
  for (let i = 0; i < half; i += 3) delta(text.slice(i, Math.min(i + 3, half)));
  listener({ type: "queue_update", steer: [], followUp: [], nextTurn: [] });
  listener({ type: "config_update", property: "model" });
  listener({ type: "value_update", key: "x", value: 1 });
  listener({ type: "usage" });
  for (let i = half; i < text.length; i += 3) delta(text.slice(i, i + 3));
  listener({ type: "message_update", event: { type: "text_end", content: text } });
  unsubscribe();
  await eventsFlushed(lastRunId);
  const rows = (await repo(Events).find({ where: { runId: lastRunId }, order: { id: "ASC" } })).slice(before);
  const deltas = rows.filter((e) => e.type === "text_delta").map((e) => JSON.parse(e.data).delta);
  for (const d of deltas) assertNoSecret("text_delta 行", d);
  assert.equal(deltas.join(""), "Authorization: Bearer " + REDACTED + " 完。");
  const { endsTextBlock } = await import("../server/engine/events.ts");
  assert.equal(endsTextBlock({ type: "some_future_event" }), false, "未知事件类型不冲缓冲");
  assert.equal(endsTextBlock({ type: "entry_added", entry: { type: "custom" } }), false);
  assert.equal(endsTextBlock({ type: "tool_start" }), true);
});
