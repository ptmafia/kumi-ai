import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { createServer, type Server } from "node:http";
import { zipSync, strToU8 } from "fflate";

import { setupTestDb, teardownTestDb, findRow, updateRows, countRows, assetSecretRow, setAssetSecret, stopInflightRuns } from "./helpers/db.ts";

await setupTestDb("test");
process.env.ALLOW_SIGNUP = "true";
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
const { handleApi } = await import("../server/api");
const { authorize, encrypt, decrypt } = await import("../server/store");
const { unpackSkill } = await import("../server/skills");
const { exampleSkill } = await import("../server/seed");
const { repairTranscript } = await import("../server/runtime");
const { harnessRuns, abortRunCascade } = await import(
  "../server/engine/concurrency"
);
let app: Server,
  fixture: Server,
  base = "",
  remote = "";
let calls = 0,
  observedSkillRef = false,
  memoryTargetId = "",
  subAgentName = "",
  selfLoopName = "",
  oauthTokenCalls = 0,
  lastToolNames: string[] = [];
let accountA: any,
  accountB: any,
  workspaceA = "",
  workspaceB = "",
  demoAgent: any;
async function request(
  path: string,
  method = "GET",
  body?: any,
  account?: any,
  workspace?: string,
) {
  const r = await fetch(base + "/api" + path, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(account ? { cookie: account.cookie } : {}),
      ...(workspace ? { "x-workspace-id": workspace } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const result = await r.json();
  return { status: r.status, result, headers: r.headers };
}
/** 添加成员（邀请链接流程，server/invites.ts）：所有者生成邀请 → 受邀人用链接自己设密码建号并加入。返回与 request() 同形。 */
async function addMember(body: { name: string; email: string; password: string; role: string }, account: any, workspace: string) {
  const inv = await request("/members", "POST", { email: body.email, role: body.role }, account, workspace);
  if (inv.status !== 200) return inv;
  const token = String(inv.result.inviteUrl).split("/#/invite/")[1];
  return request(`/invites/${token}/accept`, "POST", { name: body.name, password: body.password });
}
async function createAccount(email: string, setup = false) {
  const r = await request("/auth/" + (setup ? "setup" : "signup"), "POST", {
    email,
    name: email.split("@")[0],
    password: "test-only-password-928!",
  });
  assert.equal(r.status, 200, JSON.stringify(r.result));
  return {
    id: r.result.user.id,
    cookie: r.headers.get("set-cookie")!.split(";")[0],
  };
}
async function waitRun(
  rid: string,
  predicate = (r: any) => !["running", "awaiting_approval"].includes(r.status),
) {
  for (let n = 0; n < 300; n++) {
    const r = await request(
      "/runs/" + rid,
      "GET",
      undefined,
      accountA,
      workspaceA,
    );
    assert.equal(r.status, 200);
    if (predicate(r.result)) return r.result;
    if (!["running", "awaiting_approval"].includes(r.result.status))
      throw new Error(
        "Unexpected terminal run: " +
          JSON.stringify(r.result) +
          " history: " +
          JSON.stringify(
            (
              await request(
                "/sessions/" + r.result.sessionId,
                "GET",
                undefined,
                accountA,
                workspaceA,
              )
            ).result.messages,
          ),
      );
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error("Run did not reach expected state");
}
async function resource(
  kind: string,
  name: string,
  data: any,
  secret?: string,
) {
  // 新建 Agent 不能直接给「已发布」（POST 返回 400 use_publish）：这里的用例只需要所有者能用，按草稿建
  const body = kind === "agent" && data?.status === "ready" ? { ...data, status: "draft" } : data;
  const r = await request(
    "/resources",
    "POST",
    { kind, name, data: body, ...(secret ? { secret } : {}) },
    accountA,
    workspaceA,
  );
  assert.equal(r.status, 201, JSON.stringify(r.result));
  return r.result;
}
async function sessionFor(agentId: string) {
  const r = await request(
    "/sessions",
    "POST",
    { agentId },
    accountA,
    workspaceA,
  );
  assert.equal(r.status, 201);
  return r.result;
}
async function begin(sid: string, input: string) {
  const r = await request(
    "/sessions/" + sid + "/runs",
    "POST",
    { input },
    accountA,
    workspaceA,
  );
  assert.equal(r.status, 201, JSON.stringify(r.result));
  return r.result.runId;
}
before(async () => {
  fixture = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c);
    const rawBody = Buffer.concat(chunks).toString();
    let b: any = {};
    try {
      b = JSON.parse(rawBody || "{}");
    } catch {
      // Form-encoded bodies (OAuth token/registration) are not JSON.
      b = Object.fromEntries(new URLSearchParams(rawBody));
    }
    if (req.url === "/business") {
      calls++;
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ verified: true, input: b }));
      return;
    }
    if (req.url === "/mcp") {
      if (b.id == null) {
        res.writeHead(202);
        res.end();
        return;
      }
      const results: Record<string, any> = {
        initialize: {
          protocolVersion: b.params?.protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: "test-fixture", version: "1.0" },
        },
        "tools/list": {
          tools: [
            {
              name: "lookup_campaign",
              description: "Fixture campaign lookup",
              inputSchema: {
                type: "object",
                properties: { query: { type: "string" } },
                required: ["query"],
              },
            },
          ],
        },
        "tools/call": {
          content: [{ type: "text", text: "MCP_FIXTURE_RESULT" }],
        },
      };
      res.setHeader("Content-Type", "application/json");
      res.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id: b.id,
          result: results[b.method] || {},
        }),
      );
      return;
    }
    if (req.url === "/v1/chat/completions") {
      const messages = b.messages || [],
        last = messages.map((m: any) => m.role).lastIndexOf("user"),
        recent = messages.slice(last + 1);
      const rawUser = messages[last]?.content || "";
      const user =
        typeof rawUser === "string"
          ? rawUser
          : rawUser.map((x: any) => x.text || "").join("");
      const available = (b.tools || []).map((t: any) => t.function);
      lastToolNames = available.map((t: any) => t.name);
      const used = (name: string) =>
        recent.some(
          (m: any) =>
            m.role === "assistant" &&
            m.tool_calls?.some((t: any) => t.function.name === name),
        );
      let name = "",
        args: any = {};
      if (String(user).includes("[http]")) {
        name = available.find((t: any) => t.name.startsWith("tool_"))?.name;
        args = { query: "fixture-business" };
      }
      if (String(user).includes("[mcp]")) {
        name = available.find((t: any) => t.name.startsWith("mcp_"))?.name;
        args = { query: "fixture-mcp" };
      }
      if (String(user).includes("[remember]")) {
        name = "remember";
        args = { title: "可追溯记忆", content: "用户明确要求保存的测试事实", kind: "fact", flags: { secret: false, others_pii: false, business_number: false, one_off: false } };
      }
      if (String(user).includes("[mem-new]")) {
        name = "remember";
        args = { title: "记忆维护测试", content: "首次写入的内容", kind: "fact", flags: { secret: false, others_pii: false, business_number: false, one_off: false } };
      }
      if (String(user).includes("[mem-again]")) {
        name = "remember";
        args = { title: "记忆维护测试", content: "同名记忆的更新内容", kind: "fact", flags: { secret: false, others_pii: false, business_number: false, one_off: false } };
      }
      if (String(user).includes("[update-memory]")) {
        name = "update_memory";
        args = { id: memoryTargetId, content: "被更新记忆改写的内容" };
      }
      if (String(user).includes("[forget-memory]")) {
        name = "forget_memory";
        args = { id: memoryTargetId };
      }
      if (String(user).includes("[slow-loop]")) {
        // Keep the agent busy for a few turns so a steering message can land.
        //
        // 这里的延迟是这个 fixture 的立身之本，不是可有可无的装饰：它要保证运行
        // 持续到测试有机会插话。原先没有任何延迟，只靠"多跑几轮"来拖时间——在旧
        // 运行时下恰好够慢，切到 harness 之后整个运行在 begin() 的 HTTP 响应回到
        // 测试之前就跑完了，steer 循环 60 次拿到的全是 409「这个运行已经结束」。
        await new Promise((r) => setTimeout(r, 120));
        const seen = messages.filter(
          (m: any) => m.role === "assistant" && !m.tool_calls,
        ).length;
        if (seen < 2) {
          name = available.find((t: any) => t.name.startsWith("tool_"))?.name;
          args = { query: "slow-" + seen };
        }
      }
      if (String(user).includes("[call-agent]")) {
        name = "call_agent";
        args = { name: subAgentName, input: "请给出结论" };
      }
      if (String(user).includes("[self-loop]")) {
        name = "call_agent";
        args = { name: selfLoopName, input: "[self-loop]" };
      }
      if (String(user).includes("[search-shared]")) {
        name = "search_memory";
        args = { query: "季度预算" };
      }
      if (String(user).includes("[search-memory]")) {
        name = "search_memory";
        args = { query: "记忆维护测试" };
      }
      if (String(user).includes("[skill-ref]")) {
        if (!used("load_skill")) {
          name = "load_skill";
          args = { name: "fixture-skill" };
        } else if (!used("read_skill_file")) {
          name = "read_skill_file";
          args = { name: "fixture-skill", path: "references/guide.md" };
        }
      }
      if (
        recent.some(
          (m: any) =>
            m.role === "tool" &&
            String(m.content).includes("REFERENCE_EVIDENCE"),
        )
      )
        observedSkillRef = true;
      if (name && used(name)) name = "";
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      const chunk = (delta: any, finish: any = null) =>
        res.write(
          "data: " +
            JSON.stringify({
              id: "chatcmpl-fixture",
              object: "chat.completion.chunk",
              created: 1,
              model: b.model,
              choices: [{ index: 0, delta, finish_reason: finish }],
            }) +
            "\n\n",
        );
      chunk({ role: "assistant" });
      if (name) {
        chunk({
          tool_calls: [
            {
              index: 0,
              id: "call_" + Math.random().toString(36).slice(2),
              type: "function",
              function: { name, arguments: JSON.stringify(args) },
            },
          ],
        });
        chunk({}, "tool_calls");
      } else {
        chunk({ content: "适配链路测试完成。" });
        chunk({}, "stop");
      }
      res.write(
        "data: " +
          JSON.stringify({
            id: "chatcmpl-fixture",
            object: "chat.completion.chunk",
            created: 1,
            model: b.model,
            choices: [],
            usage: {
              prompt_tokens: 30,
              completion_tokens: 10,
              total_tokens: 40,
            },
          }) +
          "\n\n",
      );
      res.end("data: [DONE]\n\n");
      return;
    }
    if (req.url === "/.well-known/oauth-authorization-server") {
      res.setHeader("Content-Type", "application/json");
      res.end(
        JSON.stringify({
          issuer: remote,
          authorization_endpoint: remote + "/oauth/authorize",
          token_endpoint: remote + "/oauth/token",
          registration_endpoint: remote + "/oauth/register",
          response_types_supported: ["code"],
          grant_types_supported: ["authorization_code", "refresh_token"],
          code_challenge_methods_supported: ["S256"],
          token_endpoint_auth_methods_supported: ["none"],
        }),
      );
      return;
    }
    if (req.url === "/oauth/register") {
      res.writeHead(201, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          client_id: "fixture-client-id",
          client_id_issued_at: Math.floor(Date.now() / 1000),
          redirect_uris: ["http://127.0.0.1/api/mcp/oauth/callback"],
        }),
      );
      return;
    }
    if (req.url === "/oauth/token") {
      oauthTokenCalls++;
      res.setHeader("Content-Type", "application/json");
      res.end(
        JSON.stringify({
          access_token: "fixture-access-token-abc",
          token_type: "Bearer",
          expires_in: 3600,
          refresh_token: "fixture-refresh-token-xyz",
        }),
      );
      return;
    }
    if (req.url === "/v1/models") {
      res.setHeader("Content-Type", "application/json");
      res.end(
        JSON.stringify({
          data: [
            {
              id: "anthropic/claude-sonnet-4.5",
              name: "Anthropic: Claude Sonnet 4.5",
              context_length: 200000,
            },
            { id: "openai/gpt-5", context_length: 400000 },
            { id: "broken/no-context" },
          ],
        }),
      );
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((r) => fixture.listen(0, "127.0.0.1", r));
  remote = "http://127.0.0.1:" + (fixture.address() as any).port;
  process.env.OPENROUTER_BASE_URL = remote + "/v1";
  app = createServer((req, res) => void handleApi(req, res));
  await new Promise<void>((r) => app.listen(0, "127.0.0.1", r));
  base = "http://127.0.0.1:" + (app.address() as any).port;
  accountA = await createAccount("owner-a@example.test", true);
  accountB = await createAccount("owner-b@example.test");
  const a = await request("/bootstrap", "GET", undefined, accountA);
  workspaceA = a.result.workspace.id;
  // 这里的用例测 Agent 自己的记忆（remember 写成记忆资产）：关掉工作空间的个人记忆，否则 remember 默认写进个人记忆
  // （个人记忆的行为见 tests/personal-memory.test.ts）
  assert.equal((await request("/settings/personal-memory", "PATCH", { enabled: false }, accountA, workspaceA)).status, 200);
  // 演示模式的 Agent：新工作空间不再带示例 Agent（单一主助手 S1-1，只有 Kumi；Kumi 跟随工作空间默认模型，
  // 后面的用例加了模型连接后就不再是演示模式）。这里照原示例 Agent 建一个：示例技能 + 示例工具，固定演示模型（演示模型发布不了，留草稿：所有者能用草稿发起会话）
  const created = await request(
    "/resources",
    "POST",
    {
      kind: "agent",
      name: "落地页诊断助手",
      data: {
        prompt: "你是营销分析助手。",
        providerId: "demo",
        skillIds: a.result.resources.filter((r: any) => r.kind === "skill").map((r: any) => r.id),
        toolIds: a.result.resources.filter((r: any) => r.kind === "tool").map((r: any) => r.id),
        status: "draft",
      },
    },
    accountA,
    workspaceA,
  );
  assert.equal(created.status, 201, JSON.stringify(created.result));
  demoAgent = (await request(`/resources/${created.result.id}`, "GET", undefined, accountA, workspaceA)).result;
  workspaceB = (await request("/bootstrap", "GET", undefined, accountB)).result
    .workspace.id;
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
  // 关库并删掉 setupTestDb 建的临时 DATA_DIR
  await teardownTestDb();
});

test("authentication, workspace boundaries, encrypted secrets and viewer permissions", async () => {
  assert.equal((await request("/bootstrap")).status, 401);
  assert.equal(
    (
      await request(
        "/resources/" + demoAgent.id,
        "GET",
        undefined,
        accountB,
        workspaceB,
      )
    ).status,
    404,
  );
  assert.equal(
    (await request("/bootstrap", "GET", undefined, accountB, workspaceA))
      .status,
    403,
  );
  await assert.rejects(() => authorize(accountB.id, workspaceA));
  const cipher = encrypt("sample-key-not-a-real-credential");
  assert.notEqual(cipher, "sample-key-not-a-real-credential");
  assert.equal(decrypt(cipher), "sample-key-not-a-real-credential");
  const add = await addMember({
      name: "Viewer",
      email: "viewer@example.test",
      password: "test-viewer-password",
      role: "viewer",
    },
    accountA,
    workspaceA,
  );
  assert.equal(add.status, 200);
  const login = await request("/auth/login", "POST", {
    email: "viewer@example.test",
    password: "test-viewer-password",
  });
  const viewer = { cookie: login.headers.get("set-cookie")!.split(";")[0] };
  assert.equal(
    (await request("/bootstrap", "GET", undefined, viewer, workspaceA)).status,
    200,
  );
  assert.equal(
    (
      await request(
        "/sessions",
        "POST",
        { agentId: demoAgent.id },
        viewer,
        workspaceA,
      )
    ).status,
    403,
  );
  const bad = await request(
    "/resources",
    "POST",
    {
      kind: "agent",
      name: "bad",
      data: {
        ...demoAgent.data,
        status: "draft",
        skillIds: [
          (
            await request("/bootstrap", "GET", undefined, accountB)
          ).result.resources.find((x: any) => x.kind === "skill").id,
        ],
      },
    },
    accountA,
    workspaceA,
  );
  assert.equal(bad.status, 404);
});
test("Pi Core executes progressive skill loading and real tool loop in explicit demo mode", async () => {
  const s = await sessionFor(demoAgent.id),
    rid = await begin(s.id, "分析转化率变化");
  const concurrent = await request(
    "/sessions/" + s.id + "/runs",
    "POST",
    { input: "concurrent" },
    accountA,
    workspaceA,
  );
  assert.equal(concurrent.status, 409);
  const result = await waitRun(rid);
  assert.equal(result.status, "completed", result.error);
  assert.equal(result.mode, "demo");
  assert.equal(result.turns, 3);
  assert.equal(result.toolCalls, 2);
  const saved = (
    await request("/sessions/" + s.id, "GET", undefined, accountA, workspaceA)
  ).result;
  assert.ok(saved.messages.some((m: any) => m.data.toolName === "load_skill"));
  assert.ok(saved.messages.some((m: any) => m.content.includes("DEMO_ONLY")));
  assert.ok(saved.messages.some((m: any) => m.content.includes("演示模式")));
  assert.equal(saved.session.activeRun, null);
  const second = await begin(s.id, "继续分析");
  assert.equal((await waitRun(second)).status, "completed");
});
test("skill ZIP preserves references and blocks path traversal, duplicates and malformed metadata", () => {
  const md =
    "---\nname: fixture-skill\ndescription: Fixture analysis\n---\nRead references/guide.md";
  const zip = zipSync({
    "fixture-skill/SKILL.md": strToU8(md),
    "fixture-skill/references/guide.md": strToU8("REFERENCE_EVIDENCE"),
  });
  const parsed = unpackSkill("fixture.zip", zip);
  assert.equal(parsed.meta.name, "fixture-skill");
  assert.equal(
    Buffer.from(parsed.files["references/guide.md"]).toString(),
    "REFERENCE_EVIDENCE",
  );
  assert.throws(() =>
    unpackSkill("bad.zip", zipSync({ "../SKILL.md": strToU8(md) })),
  );
  assert.throws(() => unpackSkill("bad.md", strToU8("no frontmatter")));
  assert.throws(() =>
    unpackSkill("bad.zip", zipSync({ "wrong-name/SKILL.md": strToU8(md) })),
  );
});
test("OpenAI-compatible adapter, tool approval, MCP discovery/call, skill references and memory writes", async () => {
  const p = await resource(
    "provider",
    "Fixture model",
    {
      protocol: "openai",
      baseUrl: remote + "/v1",
      model: "fixture-model",
      contextWindow: 16000,
    },
    "fixture-only-key",
  );
  assert.equal(p.hasSecret, true);
  assert.equal("secret" in p, false);
  assert.ok(
    !String(
      ((await assetSecretRow(p.id)) as any).secret,
    ).includes("fixture-only-key"),
  );
  assert.equal(
    (
      await request(
        "/providers/" + p.id + "/test",
        "POST",
        {},
        accountA,
        workspaceA,
      )
    ).status,
    200,
  );
  const http = await resource("tool", "Fixture HTTP", {
    description: "Fixture business call",
    type: "http",
    url: remote + "/business",
    method: "POST",
    schema: {
      type: "object",
      properties: { query: { type: "string" } },
      required: ["query"],
    },
    headers: {},
    approval: true,
    enabled: true,
  });
  const mcp = await resource("mcp", "Fixture MCP", {
    url: remote + "/mcp",
    transport: "streamable-http",
    description: "Test MCP",
    headers: {},
    tools: [],
    enabledTools: [],
    approval: false,
    status: "unverified",
  });
  const discovery = await request(
    "/mcp/" + mcp.id + "/discover",
    "POST",
    {},
    accountA,
    workspaceA,
  );
  assert.equal(discovery.status, 200, JSON.stringify(discovery.result));
  assert.equal(discovery.result.data.tools[0].name, "lookup_campaign");
  assert.equal(
    (
      await request(
        "/resources/" + mcp.id,
        "PUT",
        {
          kind: "mcp",
          name: mcp.name,
          data: { ...discovery.result.data, enabledTools: ["lookup_campaign"] },
        },
        accountA,
        workspaceA,
      )
    ).status,
    200,
  );
  const zip = zipSync({
    "fixture-skill/SKILL.md": strToU8(
      "---\nname: fixture-skill\ndescription: Fixture test\n---\nRead references/guide.md",
    ),
    "fixture-skill/references/guide.md": strToU8("REFERENCE_EVIDENCE"),
  });
  const sk = await request(
    "/skills",
    "POST",
    { filename: "fixture.zip", base64: Buffer.from(zip).toString("base64") },
    accountA,
    workspaceA,
  );
  assert.equal(sk.status, 201);
  const a = await resource("agent", "Fixture Agent", {
    ...demoAgent.data,
    providerId: p.id,
    toolIds: [http.id],
    mcpIds: [mcp.id],
    skillIds: [sk.result.id],
    memoryEnabled: true,
    memoryWrite: true,
  });
  const s = await sessionFor(a.id),
    rid = await begin(s.id, "[http]");
  const waiting = await waitRun(rid, (r) => r.status === "awaiting_approval");
  assert.equal(calls, 0);
  const action = waiting.actions.find(
    (a: any) => a.status === "awaiting_approval",
  );
  assert.ok(action);
  assert.equal(
    (
      await request(
        "/actions/" + action.id + "/decision",
        "POST",
        { approved: true },
        accountB,
        workspaceB,
      )
    ).status,
    404,
  );
  assert.equal(
    (
      await request(
        "/actions/" + action.id + "/decision",
        "POST",
        { approved: true },
        accountA,
        workspaceA,
      )
    ).status,
    200,
  );
  const finished = await waitRun(rid);
  assert.equal(finished.status, "completed", finished.error);
  assert.equal(calls, 1);
  assert.equal(finished.actions[0].status, "completed");
  const rejected = await begin(s.id, "[http]"),
    w = await waitRun(rejected, (r) => r.status === "awaiting_approval");
  await request(
    "/actions/" + w.actions[0].id + "/decision",
    "POST",
    { approved: false },
    accountA,
    workspaceA,
  );
  assert.equal((await waitRun(rejected)).status, "completed");
  assert.equal(calls, 1);
  const revoked = await begin(s.id, "[http]"),
    revokedWaiting = await waitRun(
      revoked,
      (r) => r.status === "awaiting_approval",
    );
  await request(
    "/resources/" + a.id,
    "PUT",
    { kind: "agent", name: a.name, data: { ...a.data, toolIds: [] } },
    accountA,
    workspaceA,
  );
  await request(
    "/actions/" + revokedWaiting.actions[0].id + "/decision",
    "POST",
    { approved: true },
    accountA,
    workspaceA,
  );
  assert.equal((await waitRun(revoked)).status, "completed");
  assert.equal(
    calls,
    1,
    "Revoking an approved tool must prevent its external call",
  );
  await request(
    "/resources/" + a.id,
    "PUT",
    { kind: "agent", name: a.name, data: a.data },
    accountA,
    workspaceA,
  );
  const cancelledApproval = await begin(s.id, "[http]"),
    pendingApproval = await waitRun(
      cancelledApproval,
      (r) => r.status === "awaiting_approval",
    );
  await request(
    "/runs/" + cancelledApproval + "/cancel",
    "POST",
    {},
    accountA,
    workspaceA,
  );
  assert.equal((await waitRun(cancelledApproval)).status, "cancelled");
  assert.equal(calls, 1);
  assert.equal(
    (
      await request(
        "/actions/" + pendingApproval.actions[0].id + "/decision",
        "POST",
        { approved: true },
        accountA,
        workspaceA,
      )
    ).status,
    409,
  );
  for (const prompt of ["[mcp]", "[skill-ref]", "[remember]"]) {
    const run = await begin(s.id, prompt);
    const done = await waitRun(run);
    assert.equal(done.status, "completed", JSON.stringify(done));
  }
  const history = (
    await request("/sessions/" + s.id, "GET", undefined, accountA, workspaceA)
  ).result.messages;
  assert.ok(history.some((m: any) => m.content.includes("MCP_FIXTURE_RESULT")));
  assert.ok(observedSkillRef);
  const all = (
    await request("/resources", "GET", undefined, accountA, workspaceA)
  ).result;
  assert.ok(
    all.some((r: any) => r.kind === "memory" && r.data.source === "agent"),
  );
});
test("取消能打断正在输出的模型流", async () => {
  // 与上一条互补：上一条的取消落在运行起步阶段，这一条等到流真的开始吐字
  // （至少一条 text_delta 已落库）再取消，证明取消信号能打断在飞的生成，
  // 而不是只在工具边界或起步阶段生效。
  const s = await sessionFor(demoAgent.id),
    rid = await begin(s.id, "流中途取消");
  const deltas = () => countRows("events", { runId: rid, type: "text_delta" });
  for (let n = 0; n < 200 && (await deltas()) === 0; n++)
    await new Promise((r) => setTimeout(r, 10));
  assert.ok((await deltas()) > 0, "流应当已开始输出");
  assert.equal(
    (await request("/runs/" + rid + "/cancel", "POST", {}, accountA, workspaceA))
      .status,
    200,
  );
  const run = await waitRun(rid);
  assert.equal(run.status, "cancelled");
  assert.equal(run.error, "用户停止了运行");
});
test("cancellation ends run, expiry prevents approval, and transcript repair never re-executes tools", async () => {
  const s = await sessionFor(demoAgent.id),
    rid = await begin(s.id, "取消测试");
  // 两层分开守：接口返回 200 是一层，运行真的落成 cancelled 是另一层。限制 H
  // 期间第二层曾被放宽到"cancelled 或 completed"，那时只剩这一层证明取消接口
  // 在工作；现在第二层已收紧，这一层依然保留——它们守的不是同一件事。
  assert.equal(
    (await request("/runs/" + rid + "/cancel", "POST", {}, accountA, workspaceA))
      .status,
    200,
    "取消接口本身必须成功",
  );
  // 这里曾因限制 H 放宽成"cancelled 或 completed"。H 的真正根因是竞态而不是
  // "流上没有检查点"：begin 之后立刻 cancel，请求落在 lane 登记/accept 之前，
  // cancelKumiRun 查不到 lane 就静默返回 ok，取消被整个丢掉。修复后早到的取消
  // 会被记下、在 accept 前后补发，所以这里重新断言 cancelled。
  assert.equal((await waitRun(rid)).status, "cancelled");
  const fixed = repairTranscript([
    {
      role: "assistant",
      content: [
        {
          type: "toolCall",
          id: "missing-result",
          name: "write",
          arguments: {},
        },
      ],
      stopReason: "toolUse",
    },
  ]);
  assert.equal(fixed[1].role, "toolResult");
  assert.equal(fixed[1].isError, true);
  assert.ok(fixed[1].content[0].text.includes("不要自动重复"));
});
test("OpenRouter provider: protocol accepted, live call works, model catalogue is owner-only", async () => {
  const p = await resource(
    "provider",
    "OpenRouter fixture",
    {
      protocol: "openrouter",
      baseUrl: remote + "/v1",
      model: "anthropic/claude-sonnet-4.5",
      contextWindow: 200000,
    },
    "openrouter-fixture-key",
  );
  assert.equal(
    (
      await request(
        "/providers/" + p.id + "/test",
        "POST",
        {},
        accountA,
        workspaceA,
      )
    ).status,
    200,
  );
  const list = await request(
    "/providers/openrouter/models",
    "GET",
    undefined,
    accountA,
    workspaceA,
  );
  assert.equal(list.status, 200, JSON.stringify(list.result));
  assert.deepEqual(list.result.models[0], {
    id: "anthropic/claude-sonnet-4.5",
    name: "Anthropic: Claude Sonnet 4.5",
    contextWindow: 200000,
  });
  assert.deepEqual(list.result.models[1], {
    id: "openai/gpt-5",
    name: "openai/gpt-5",
    contextWindow: 400000,
  });
  assert.equal(list.result.models[2].contextWindow, 0);
  const add = await addMember({
      name: "Router viewer",
      email: "router-viewer@example.test",
      password: "test-viewer-password",
      role: "editor",
    },
    accountA,
    workspaceA,
  );
  assert.equal(add.status, 200, JSON.stringify(add.result));
  const login = await request("/auth/login", "POST", {
    email: "router-viewer@example.test",
    password: "test-viewer-password",
  });
  const editor = { cookie: login.headers.get("set-cookie")!.split(";")[0] };
  assert.equal(
    (
      await request(
        "/providers/openrouter/models",
        "GET",
        undefined,
        editor,
        workspaceA,
      )
    ).status,
    403,
  );
});
test("记忆可以被更新、软删除，同名 remember 转为更新而非新增", async () => {
  const p = await resource(
    "provider",
    "Memory fixture model",
    {
      protocol: "openai",
      baseUrl: remote + "/v1",
      model: "fixture-model",
      contextWindow: 16000,
    },
    "fixture-only-key",
  );
  const agent = await resource("agent", "记忆 Agent", {
    prompt: "你负责维护业务记忆。",
    providerId: p.id,
    model: "fixture-model",
    memoryEnabled: true,
    memoryWrite: true,
    maxTurns: 4,
    status: "draft",
  });
  const s = await sessionFor(agent.id);
  const memories = async () =>
    (
      (await request("/resources", "GET", undefined, accountA, workspaceA))
        .result as any[]
    ).filter((r) => r.kind === "memory" && r.name === "记忆维护测试");

  assert.equal(
    (await waitRun(await begin(s.id, "[mem-new]"))).status,
    "completed",
  );
  let found = await memories();
  assert.equal(found.length, 1, "首次写入产生一条记忆");
  memoryTargetId = found[0].id;

  assert.equal(
    (await waitRun(await begin(s.id, "[mem-again]"))).status,
    "completed",
  );
  found = await memories();
  assert.equal(found.length, 1, "同名 remember 不应产生第二条");
  assert.equal(found[0].data.content, "同名记忆的更新内容");

  assert.equal(
    (await waitRun(await begin(s.id, "[update-memory]"))).status,
    "completed",
  );
  found = await memories();
  assert.equal(found[0].data.content, "被更新记忆改写的内容");

  assert.equal(
    (await waitRun(await begin(s.id, "[forget-memory]"))).status,
    "completed",
  );
  found = await memories();
  assert.equal(found.length, 1, "软删除保留行");
  assert.equal(found[0].data.enabled, false, "软删除置为不启用");

  const searchRun = await waitRun(await begin(s.id, "[search-memory]"));
  assert.equal(searchRun.status, "completed");
  const history = (
    await request("/sessions/" + s.id, "GET", undefined, accountA, workspaceA)
  ).result.messages;
  const searchResult = history
    .filter((m: any) => m.role === "toolResult")
    .map((m: any) => m.content)
    .join("\n");
  assert.ok(
    !searchResult.includes("被更新记忆改写的内容"),
    "软删除后不应再被检索到",
  );
});
test("审批可带拒绝理由，autoApprove 白名单跳过审批，审批超时只终止单个动作", async () => {
  const p = await resource(
    "provider",
    "HITL fixture model",
    {
      protocol: "openai",
      baseUrl: remote + "/v1",
      model: "fixture-model",
      contextWindow: 16000,
    },
    "fixture-only-key",
  );
  const http = await resource("tool", "HITL HTTP", {
    description: "Fixture business call",
    type: "http",
    url: remote + "/business",
    method: "POST",
    schema: {
      type: "object",
      properties: { query: { type: "string" } },
      required: ["query"],
    },
    headers: {},
    approval: true,
  });
  const toolName = "tool_" + http.id.slice(-12);
  const agent = await resource("agent", "HITL Agent", {
    prompt: "你负责调用业务接口。",
    providerId: p.id,
    model: "fixture-model",
    toolIds: [http.id],
    maxTurns: 4,
    status: "draft",
  });
  const s = await sessionFor(agent.id);

  // 1. 拒绝时带上理由，理由要回到模型看得见的工具结果里
  const rid = await begin(s.id, "[http]");
  const waiting = await waitRun(rid, (r) => r.status === "awaiting_approval");
  const action = waiting.actions.find(
    (a: any) => a.status === "awaiting_approval",
  );
  assert.ok(action);
  assert.equal(
    (
      await request(
        "/actions/" + action.id + "/decision",
        "POST",
        { approved: false, reason: "这个客户本月已停投，不要再调接口" },
        accountA,
        workspaceA,
      )
    ).status,
    200,
  );
  await waitRun(rid);
  const history = (
    await request("/sessions/" + s.id, "GET", undefined, accountA, workspaceA)
  ).result.messages;
  assert.ok(
    JSON.stringify(history).includes("这个客户本月已停投"),
    "拒绝理由应出现在工具结果中",
  );
  const stored = (
    await request("/runs/" + rid, "GET", undefined, accountA, workspaceA)
  ).result.actions.find((a: any) => a.id === action.id);
  assert.equal(stored.status, "rejected");
  assert.equal(stored.reason, "这个客户本月已停投，不要再调接口");
  assert.ok(stored.decidedBy, "应记录裁决人");

  // 2. autoApprove 命中后不再产生审批请求
  await request(
    "/resources/" + agent.id,
    "PUT",
    {
      kind: "agent",
      name: "HITL Agent",
      data: {
        prompt: "你负责调用业务接口。",
        providerId: p.id,
        model: "fixture-model",
        toolIds: [http.id],
        maxTurns: 4,
        status: "ready",
        autoApprove: [toolName],
      },
    },
    accountA,
    workspaceA,
  );
  const autoSession = await sessionFor(agent.id);
  const autoRun = await waitRun(await begin(autoSession.id, "[http]"));
  assert.equal(autoRun.status, "completed", JSON.stringify(autoRun));
  assert.ok(
    autoRun.actions.every((a: any) => a.status !== "awaiting_approval"),
    "白名单工具不应停在审批",
  );
  assert.equal(autoRun.actions[0].status, "completed");
});
async function bearerRequest(
  path: string,
  method = "GET",
  body?: any,
  key?: string,
  extra: Record<string, string> = {},
) {
  const r = await fetch(base + "/api" + path, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(key ? { Authorization: "Bearer " + key } : {}),
      ...extra,
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await r.text();
  return {
    status: r.status,
    result: text ? JSON.parse(text) : null,
    headers: r.headers,
  };
}

test("API Key 可从外部驱动 Agent：作用域、幂等、吊销与跨站放行", async () => {
  const p = await resource(
    "provider",
    "API fixture model",
    {
      protocol: "openai",
      baseUrl: remote + "/v1",
      model: "fixture-model",
      contextWindow: 16000,
    },
    "fixture-only-key",
  );
  const allowed = await resource("agent", "对外 Agent", {
    prompt: "你是对外服务的助手。",
    providerId: p.id,
    model: "fixture-model",
    maxTurns: 3,
    status: "draft",
  });
  const blocked = await resource("agent", "内部 Agent", {
    prompt: "你只服务内部。",
    providerId: p.id,
    model: "fixture-model",
    maxTurns: 3,
    status: "ready",
  });

  const created = await request(
    "/api-keys",
    "POST",
    { name: "CI 集成", role: "editor", agentIds: [allowed.id] },
    accountA,
    workspaceA,
  );
  assert.equal(created.status, 201, JSON.stringify(created.result));
  const secret = created.result.key as string;
  assert.ok(secret.startsWith("kumi_"), "明文 key 应带 kumi_ 前缀");
  assert.equal(created.result.record.key, undefined, "记录中不应回显明文");
  assert.ok(
    !String(
      (
        (await findRow("api_keys", { id: created.result.record.id })) as any
      ).hash,
    ).includes(secret),
    "库中只存哈希",
  );

  const listed = await request(
    "/api-keys",
    "GET",
    undefined,
    accountA,
    workspaceA,
  );
  assert.equal(listed.status, 200);
  assert.ok(listed.result.some((k: any) => k.id === created.result.record.id));
  assert.ok(
    listed.result.every((k: any) => !("hash" in k) && !("key" in k)),
    "列表不得泄露哈希或明文",
  );

  // 跨站 Origin 对 Bearer 请求不适用，应当放行
  const run = await bearerRequest(
    "/agents/" + allowed.id + "/runs",
    "POST",
    { input: "你好" },
    secret,
    { Origin: "https://another.example" },
  );
  assert.equal(run.status, 201, JSON.stringify(run.result));
  assert.ok(run.result.runId);
  assert.ok(run.result.sessionId);

  // 作用域外的 agent 必须被拒
  const denied = await bearerRequest(
    "/agents/" + blocked.id + "/runs",
    "POST",
    { input: "你好" },
    secret,
  );
  assert.equal(denied.status, 403, JSON.stringify(denied.result));

  // 同一 Idempotency-Key 返回同一个 runId
  const first = await bearerRequest(
    "/agents/" + allowed.id + "/runs",
    "POST",
    { input: "幂等测试" },
    secret,
    { "Idempotency-Key": "fixed-key-001" },
  );
  assert.equal(first.status, 201);
  const second = await bearerRequest(
    "/agents/" + allowed.id + "/runs",
    "POST",
    { input: "幂等测试" },
    secret,
    { "Idempotency-Key": "fixed-key-001" },
  );
  assert.equal(second.status, 200);
  assert.equal(second.result.runId, first.result.runId);

  // 无效 key 与吊销后的 key 都是 401
  assert.equal(
    (
      await bearerRequest(
        "/agents/" + allowed.id + "/runs",
        "POST",
        { input: "x" },
        "kumi_not_a_real_key",
      )
    ).status,
    401,
  );
  assert.equal(
    (
      await request(
        "/api-keys/" + created.result.record.id,
        "DELETE",
        undefined,
        accountA,
        workspaceA,
      )
    ).status,
    200,
  );
  assert.equal(
    (
      await bearerRequest(
        "/agents/" + allowed.id + "/runs",
        "POST",
        { input: "x" },
        secret,
      )
    ).status,
    401,
  );
});

test("API Key 的一步式调用支持 SSE 流式返回", async () => {
  const p = await resource(
    "provider",
    "Stream fixture model",
    {
      protocol: "openai",
      baseUrl: remote + "/v1",
      model: "fixture-model",
      contextWindow: 16000,
    },
    "fixture-only-key",
  );
  const agent = await resource("agent", "流式 Agent", {
    prompt: "你负责流式回答。",
    providerId: p.id,
    model: "fixture-model",
    maxTurns: 3,
    status: "ready",
  });
  const created = await request(
    "/api-keys",
    "POST",
    { name: "流式集成", role: "editor", agentIds: [] },
    accountA,
    workspaceA,
  );
  const secret = created.result.key as string;

  const r = await fetch(base + "/api/agents/" + agent.id + "/runs?stream=1", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + secret,
    },
    body: JSON.stringify({ input: "流式你好" }),
  });
  assert.equal(r.status, 200);
  assert.ok(
    r.headers.get("content-type")?.includes("text/event-stream"),
    "应返回 SSE 流",
  );
  const body = await r.text();
  assert.ok(body.includes("data:"), "流中应包含 SSE 数据帧");
  assert.ok(body.includes("run_finished"), "流应一直推送到运行结束");
});
test("Agent 可以调用子 Agent，成本归集到父运行，自调用被环检测阻止", async () => {
  const p = await resource(
    "provider",
    "Subagent fixture model",
    {
      protocol: "openai",
      baseUrl: remote + "/v1",
      model: "fixture-model",
      contextWindow: 16000,
    },
    "fixture-only-key",
  );
  const child = await resource("agent", "结论子 Agent", {
    prompt: "你负责给结论。",
    providerId: p.id,
    model: "fixture-model",
    maxTurns: 3,
    status: "ready",
  });
  subAgentName = child.name;
  const parent = await resource("agent", "编排 Agent", {
    prompt: "你负责编排。",
    providerId: p.id,
    model: "fixture-model",
    subAgentIds: [child.id],
    maxTurns: 4,
    status: "ready",
  });

  const s = await sessionFor(parent.id);
  const run = await waitRun(await begin(s.id, "[call-agent]"));
  assert.equal(run.status, "completed", JSON.stringify(run));
  const history = (
    await request("/sessions/" + s.id, "GET", undefined, accountA, workspaceA)
  ).result.messages;
  assert.ok(
    JSON.stringify(history).includes("适配链路测试完成"),
    "父 Agent 应拿到子 Agent 的输出",
  );
  assert.ok(run.inputTokens > 0, "子运行的 token 应计入父运行");

  const selfLooping = await resource("agent", "自环 Agent", {
    prompt: "你会调用自己。",
    providerId: p.id,
    model: "fixture-model",
    maxTurns: 3,
    status: "ready",
  });
  selfLoopName = selfLooping.name;
  await request(
    "/resources/" + selfLooping.id,
    "PUT",
    {
      kind: "agent",
      name: selfLooping.name,
      data: {
        prompt: "你会调用自己。",
        providerId: p.id,
        model: "fixture-model",
        subAgentIds: [selfLooping.id],
        maxTurns: 3,
        status: "ready",
      },
    },
    accountA,
    workspaceA,
  );
  const loopSession = await sessionFor(selfLooping.id);
  const loopRun = await waitRun(await begin(loopSession.id, "[self-loop]"));
  const loopHistory = (
    await request(
      "/sessions/" + loopSession.id,
      "GET",
      undefined,
      accountA,
      workspaceA,
    )
  ).result.messages;
  assert.ok(
    JSON.stringify(loopHistory).includes("调用环"),
    "自调用应被环检测拦下：" + JSON.stringify(loopRun),
  );
});
test("资源每次修改自动存档，可以列出历史并回滚", async () => {
  const tool = await resource("tool", "版本测试工具", {
    description: "第一版描述",
    type: "builtin",
    builtin: "calculator",
    schema: { type: "object", properties: {} },
    headers: {},
    approval: false,
  });
  const save = async (description: string) =>
    await request(
      "/resources/" + tool.id,
      "PUT",
      {
        kind: "tool",
        name: "版本测试工具",
        data: {
          description,
          type: "builtin",
          builtin: "calculator",
          schema: { type: "object", properties: {} },
          headers: {},
          approval: false,
        },
      },
      accountA,
      workspaceA,
    );
  assert.equal((await save("第二版描述")).status, 200);
  assert.equal((await save("第三版描述")).status, 200);

  const versions = await request(
    "/resources/" + tool.id + "/versions",
    "GET",
    undefined,
    accountA,
    workspaceA,
  );
  assert.equal(versions.status, 200);
  assert.equal(versions.result.length, 2, "两次修改应存下两个历史版本");
  assert.equal(versions.result[0].version, 2, "最新历史在前");
  assert.equal(versions.result[0].data.description, "第二版描述");
  assert.equal(versions.result[1].data.description, "第一版描述");

  const back = await request(
    "/resources/" + tool.id + "/rollback",
    "POST",
    { version: 1 },
    accountA,
    workspaceA,
  );
  assert.equal(back.status, 200, JSON.stringify(back.result));
  assert.equal(back.result.data.description, "第一版描述");

  const after = await request(
    "/resources/" + tool.id + "/versions",
    "GET",
    undefined,
    accountA,
    workspaceA,
  );
  assert.equal(after.result.length, 3, "回滚本身也应留下一个版本");
  assert.equal(after.result[0].data.description, "第三版描述");
});
test("关键操作写入审计日志，仅所有者可查", async () => {
  const before = (
    await request("/audit", "GET", undefined, accountA, workspaceA)
  ).result.entries.length;
  const p = await resource(
    "provider",
    "审计测试连接",
    {
      protocol: "openai",
      baseUrl: remote + "/v1",
      model: "audit-model",
      contextWindow: 16000,
    },
    "audit-fixture-key",
  );
  assert.equal(
    (
      await request(
        "/resources/" + p.id,
        "DELETE",
        undefined,
        accountA,
        workspaceA,
      )
    ).status,
    200,
  );
  const after = await request("/audit", "GET", undefined, accountA, workspaceA);
  assert.equal(after.status, 200);
  const fresh = after.result.entries.slice(
    0,
    after.result.entries.length - before,
  );
  assert.ok(
    fresh.some((e: any) => e.action === "resource.create" && e.target === p.id),
    "应记录创建",
  );
  assert.ok(
    fresh.some((e: any) => e.action === "resource.delete" && e.target === p.id),
    "应记录删除",
  );
  assert.ok(
    fresh.every((e: any) => e.userId === accountA.id),
    "应记录操作人",
  );

  const add = await addMember({
      name: "Audit viewer",
      email: "audit-viewer@example.test",
      password: "test-viewer-password",
      role: "viewer",
    },
    accountA,
    workspaceA,
  );
  assert.equal(add.status, 200);
  const login = await request("/auth/login", "POST", {
    email: "audit-viewer@example.test",
    password: "test-viewer-password",
  });
  const viewer = { cookie: login.headers.get("set-cookie")!.split(";")[0] };
  assert.equal(
    (await request("/audit", "GET", undefined, viewer, workspaceA)).status,
    403,
  );
});
test("MCP OAuth：发起授权、回调换取 token，凭证加密落库", async () => {
  const mcp = await resource("mcp", "OAuth MCP", {
    url: remote + "/mcp",
    transport: "streamable-http",
    description: "走 OAuth 的 MCP 服务",
    headers: {},
    auth: "oauth",
  });

  const start = await request(
    "/mcp/" + mcp.id + "/authorize",
    "POST",
    { returnTo: "#/connections/mcp" },
    accountA,
    workspaceA,
  );
  assert.equal(start.status, 200, JSON.stringify(start.result));
  assert.ok(
    String(start.result.authorizationUrl).startsWith(
      remote + "/oauth/authorize",
    ),
    "应返回授权服务器的跳转地址",
  );
  const authUrl = new URL(start.result.authorizationUrl);
  assert.equal(authUrl.searchParams.get("code_challenge_method"), "S256");
  assert.ok(authUrl.searchParams.get("code_challenge"), "应带 PKCE challenge");
  const state = authUrl.searchParams.get("state")!;
  assert.ok(state, "应带 state");

  // 回调绑定发起授权的浏览器（安全审查 C3）：没有发起时下发的 Cookie（例如攻击者把授权链接发给别人点）一律拒绝，不换 token
  const bound = String(start.headers.get("set-cookie") || "");
  assert.match(bound, /kumi_oauth_[A-Za-z0-9_-]+=1/);
  assert.match(bound, /SameSite=Lax/);
  const before = oauthTokenCalls;
  const stranger = await fetch(base + "/api/mcp/oauth/callback?code=fixture-code&state=" + state, { redirect: "manual" });
  assert.equal(stranger.status, 403);
  // 回调页（server/oauth-page.ts）：换了浏览器 = 链接失效页，不暴露连接名
  const strangerBody = await stranger.text();
  assert.match(strangerBody, /data-state="expired"/);
  assert.ok(!strangerBody.includes("OAuth MCP"));
  assert.equal(oauthTokenCalls, before, "别的浏览器回调不能换 token");
  const callback = await fetch(
    base + "/api/mcp/oauth/callback?code=fixture-code&state=" + state,
    { redirect: "manual", headers: { cookie: bound.split(";")[0] } },
  );
  const callbackBody = await callback.text();
  assert.ok(
    [200, 302].includes(callback.status),
    "回调应成功，实际 " + callback.status + " " + callbackBody,
  );
  assert.equal(oauthTokenCalls, before + 1, "应调用一次 token 端点");
  // 成功页：MCP 的真实名字、全空间共用、页脚指向 MCP 页签、回到发起页；没有账号信息时不出「账号」行
  assert.match(callbackBody, /data-state="ok" data-kind="mcp"/);
  assert.match(callbackBody, /已连接 OAuth MCP/);
  assert.match(callbackBody, /工作空间里所有成员共用这个连接/);
  assert.match(callbackBody, /连接与能力 → MCP/);
  assert.match(callbackBody, /href="\/#\/connections\/mcp"/);
  assert.doesNotMatch(callbackBody, /<dt>账号/);
  assert.match(String(callback.headers.get("content-security-policy")), /script-src 'nonce-/);

  const row = (await assetSecretRow(mcp.id)) as any;
  assert.ok(row.secret, "凭证应落库");
  assert.ok(
    !String(row.secret).includes("fixture-access-token-abc"),
    "凭证必须加密存储",
  );
  const stored = JSON.parse(decrypt(row.secret));
  assert.equal(stored.tokens.access_token, "fixture-access-token-abc");
  assert.equal(stored.tokens.refresh_token, "fixture-refresh-token-xyz");
  assert.equal(stored.clientInformation.client_id, "fixture-client-id");

  const unknownState = await fetch(
    base + "/api/mcp/oauth/callback?code=x&state=not-a-real-state",
    { redirect: "manual", headers: { cookie: "kumi_oauth_not-a-real-state=1" } },
  );
  assert.equal(unknownState.status, 400, "未知 state 必须被拒");
  assert.match(await unknownState.text(), /data-state="expired"/);

  // 回调页的「重新连接」（同源表单 POST /api/oauth/restart）：MCP 走同一个发起入口；已有令牌时直接给成功页，否则 303 到授权服务器
  const again = await fetch(base + "/api/oauth/restart", {
    method: "POST",
    redirect: "manual",
    headers: { cookie: accountA.cookie, origin: base, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ kind: "mcp", id: mcp.id, ws: workspaceA, returnTo: "#/c/x" }).toString(),
  });
  if (again.status === 303) {
    assert.ok(String(again.headers.get("location")).startsWith(remote + "/oauth/authorize"));
    assert.match(String(again.headers.get("set-cookie")), /kumi_oauth_[A-Za-z0-9_-]+=1; Path=\/api\/mcp\/oauth/);
  } else {
    assert.equal(again.status, 200);
    assert.match(await again.text(), /data-state="ok"/);
  }
});
test("运行中可以插话：steer 进入本轮，followUp 排到收尾之后", async () => {
  const p = await resource(
    "provider",
    "Steer fixture model",
    {
      protocol: "openai",
      baseUrl: remote + "/v1",
      model: "fixture-model",
      contextWindow: 16000,
    },
    "fixture-only-key",
  );
  const tool = await resource("tool", "Steer HTTP", {
    description: "Fixture business call",
    type: "http",
    url: remote + "/business",
    method: "POST",
    schema: {
      type: "object",
      properties: { query: { type: "string" } },
      required: ["query"],
    },
    headers: {},
    approval: false,
  });
  const agent = await resource("agent", "插话 Agent", {
    prompt: "你负责多轮执行。",
    providerId: p.id,
    model: "fixture-model",
    toolIds: [tool.id],
    maxTurns: 6,
    status: "ready",
  });
  const s = await sessionFor(agent.id);
  const rid = await begin(s.id, "[slow-loop]");

  // 运行中插一句，应该被接受
  let accepted = false;
  for (let i = 0; i < 60 && !accepted; i++) {
    const r = await request(
      "/runs/" + rid + "/steer",
      "POST",
      { input: "只看华东区", mode: "steer" },
      accountA,
      workspaceA,
    );
    if (r.status === 200) {
      accepted = true;
      break;
    }
    await new Promise((x) => setTimeout(x, 20));
  }
  assert.ok(accepted, "运行期间应能接受插话");

  const done = await waitRun(rid);
  assert.equal(done.status, "completed", JSON.stringify(done));
  const history = (
    await request("/sessions/" + s.id, "GET", undefined, accountA, workspaceA)
  ).result.messages;
  assert.ok(
    JSON.stringify(history).includes("只看华东区"),
    "插话内容应进入会话记录",
  );

  // 运行结束后再插话必须被拒绝
  assert.equal(
    (
      await request(
        "/runs/" + rid + "/steer",
        "POST",
        { input: "太晚了", mode: "steer" },
        accountA,
        workspaceA,
      )
    ).status,
    409,
  );
});
test("手动创建的工作空间记忆能被任意 Agent 检索到，并注入提示词", async () => {
  await resource("memory", "季度预算上限", {
    content: "华东区 2026 Q3 投放预算上限为 80 万元，超出需要王总审批。",
    scope: "workspace",
    agentId: "",
    enabled: true,
    source: "manual",
  });
  const p = await resource(
    "provider",
    "Recall fixture model",
    {
      protocol: "openai",
      baseUrl: remote + "/v1",
      model: "fixture-model",
      contextWindow: 16000,
    },
    "fixture-only-key",
  );
  // 这个 Agent 从没写过任何记忆，只应该靠工作空间共享记忆拿到内容。
  const agent = await resource("agent", "只读记忆 Agent", {
    prompt: "你负责回答预算相关问题。",
    providerId: p.id,
    model: "fixture-model",
    memoryEnabled: true,
    memoryWrite: false,
    maxTurns: 3,
    status: "ready",
  });
  const s = await sessionFor(agent.id);
  const run = await waitRun(await begin(s.id, "[search-shared]"));
  assert.equal(run.status, "completed", JSON.stringify(run));

  const history = (
    await request("/sessions/" + s.id, "GET", undefined, accountA, workspaceA)
  ).result.messages;
  const toolResults = history
    .filter((m: any) => m.role === "toolResult")
    .map((m: any) => m.content)
    .join("\n");
  assert.ok(
    toolResults.includes("80 万元"),
    "search_memory 应返回工作空间记忆，实际：" + toolResults.slice(0, 400),
  );
});
test("记忆工具确实按开关挂到发给模型的请求上", async () => {
  const p = await resource(
    "provider",
    "Toolset fixture model",
    {
      protocol: "openai",
      baseUrl: remote + "/v1",
      model: "fixture-model",
      contextWindow: 16000,
    },
    "fixture-only-key",
  );
  const make = async (name: string, memoryEnabled: boolean, memoryWrite: boolean) =>
    (await resource("agent", name, {
      prompt: "你是测试助手。",
      providerId: p.id,
      model: "fixture-model",
      memoryEnabled,
      memoryWrite,
      maxTurns: 2,
      status: "ready",
    }));
  const namesFor = async (agent: any) => {
    lastToolNames = [];
    const s = await sessionFor(agent.id);
    await waitRun(await begin(s.id, "你好"));
    return lastToolNames;
  };

  const writer = await namesFor(await make("可写记忆", true, true));
  assert.ok(writer.includes("search_memory"), "应有检索工具：" + writer);
  assert.ok(writer.includes("remember"), "开了写入就该有 remember：" + writer);
  assert.ok(writer.includes("update_memory"), "应有更新工具：" + writer);
  assert.ok(writer.includes("forget_memory"), "应有停用工具：" + writer);

  const readonly = await namesFor(await make("只读记忆", true, false));
  assert.ok(readonly.includes("search_memory"), "只读也该能检索：" + readonly);
  assert.ok(!readonly.includes("remember"), "未开写入不应有 remember");
  assert.ok(
    !readonly.includes("update_memory"),
    "未开写入不应有 update_memory",
  );

  const off = await namesFor(await make("关闭记忆", false, false));
  assert.ok(!off.includes("search_memory"), "关闭记忆后不应有任何记忆工具");
  assert.ok(!off.includes("remember"), "关闭记忆后不应有 remember");
});
test("OAuth 凭证不会被资源更新覆盖，切换认证方式才清空", async () => {
  const mcp = await resource("mcp", "凭证保护 MCP", {
    url: remote + "/mcp",
    transport: "streamable-http",
    description: "验证凭证保护",
    headers: {},
    auth: "oauth",
  });
  // 模拟授权完成：OAuth 信封写进 secret。
  await setAssetSecret(mcp.id, encrypt(JSON.stringify({ tokens: { access_token: "live-token-123" } })));

  const save = async (data: any, secret?: string) =>
    await request(
      "/resources/" + mcp.id,
      "PUT",
      {
        kind: "mcp",
        name: "凭证保护 MCP",
        data,
        ...(secret !== undefined ? { secret } : {}),
      },
      accountA,
      workspaceA,
    );
  const envelope = async () => {
    const row = (await assetSecretRow(mcp.id)) as any;
    return row.secret ? JSON.parse(decrypt(row.secret)) : null;
  };

  const oauthData = {
    url: remote + "/mcp",
    transport: "streamable-http",
    description: "改了描述",
    headers: {},
    auth: "oauth",
  };
  assert.equal((await save(oauthData)).status, 200);
  assert.equal(
    (await envelope())?.tokens?.access_token,
    "live-token-123",
    "普通编辑不得动 OAuth 凭证",
  );

  assert.equal((await save(oauthData, "")).status, 200);
  assert.equal(
    (await envelope())?.tokens?.access_token,
    "live-token-123",
    "OAuth 模式下清空密钥的请求必须被忽略，否则会误删凭证",
  );

  assert.equal((await save(oauthData, "手滑填的东西")).status, 200);
  assert.equal(
    (await envelope())?.tokens?.access_token,
    "live-token-123",
    "OAuth 模式下写密钥的请求必须被忽略",
  );

  // 切到 bearer：语义变了，旧的 OAuth 凭证必须清掉
  assert.equal(
    (await save({ ...oauthData, auth: "bearer" }, "new-bearer-token")).status,
    200,
  );
  const row = (await assetSecretRow(mcp.id)) as any;
  assert.equal(decrypt(row.secret), "new-bearer-token");
});

/**
 * 删会话必须连带删掉会话正文（durable 存储：session_meta / session_commits）。
 *
 * 这条测试必须走真实的 HTTP DELETE 端点，不能只测删存储的函数本身——
 * 缺陷的形态正是"函数存在但端点没调用它"，单测那个函数永远抓不到。
 */
test("删除会话时会话正文一并删除", async () => {
  const s = (await request("/sessions", "POST", { agentId: demoAgent.id, name: "待删除会话" }, accountA, workspaceA)).result;
  const r = (await request("/sessions/" + s.id + "/runs", "POST", { input: "你好" }, accountA, workspaceA)).result;
  await waitRun(r.runId);
  assert.ok((await countRows("session_commits", { sessionId: s.id })) > 0, "前置：运行过的会话有正文");
  assert.equal((await countRows("session_meta", { sessionId: s.id })), 1);

  assert.equal((await request("/sessions/" + s.id + "?purge=1", "DELETE", undefined, accountA, workspaceA)).status, 200);

  assert.equal(await findRow("sessions", { id: s.id }), null, "会话行应已删除");
  assert.equal(await countRows("session_commits", { sessionId: s.id }), 0, "会话正文必须一并删除——留着等于用户以为删掉了、实际没删");
  assert.equal(await countRows("session_meta", { sessionId: s.id }), 0);
});

test("删除会话与归档会话都会关掉它在宿主里开着的会话（之后不再占内存与所有权）", async () => {
  const { kumiHost } = await import("../server/engine/durable/kumi-run");
  const mk = async (name: string) => (await request("/sessions", "POST", { agentId: demoAgent.id, name }, accountA, workspaceA)).result;

  const toDelete = await mk("待删除·宿主");
  const r1 = (await request("/sessions/" + toDelete.id + "/runs", "POST", { input: "你好" }, accountA, workspaceA)).result;
  await waitRun(r1.runId);
  assert.ok(kumiHost().get(toDelete.id), "前置：运行过的会话在宿主里开着");
  assert.equal((await request("/sessions/" + toDelete.id, "DELETE", undefined, accountA, workspaceA)).status, 200);
  assert.equal(kumiHost().get(toDelete.id), undefined, "删除后会话必须从宿主关掉");

  const toArchive = await mk("待归档·宿主");
  const r2 = (await request("/sessions/" + toArchive.id + "/runs", "POST", { input: "你好" }, accountA, workspaceA)).result;
  await waitRun(r2.runId);
  assert.ok(kumiHost().get(toArchive.id));
  assert.equal((await request("/sessions/" + toArchive.id, "PATCH", { archived: true }, accountA, workspaceA)).status, 200);
  assert.equal(kumiHost().get(toArchive.id), undefined, "归档后会话必须从宿主关掉");
});

test("POST /sessions/:id/runs 接受 skill / template 形态；未知模板 404 且不发起运行；input 与 template 同时给 400", async () => {
  const s = (await request("/sessions", "POST", { agentId: demoAgent.id, name: "运行请求形态" }, accountA, workspaceA)).result;
  const unknown = await request("/sessions/" + s.id + "/runs", "POST", { template: "nope" }, accountA, workspaceA);
  assert.equal(unknown.status, 404, JSON.stringify(unknown.result));
  assert.equal(await countRows("runs", { sessionId: s.id }), 0);
  const both = await request("/sessions/" + s.id + "/runs", "POST", { input: "x", template: "y" }, accountA, workspaceA);
  assert.equal(both.status, 400);
  const none = await request("/sessions/" + s.id + "/runs", "POST", {}, accountA, workspaceA);
  assert.equal(none.status, 400);
});

test("分支 API：会话详情附 siblings/label；GET tree；POST resend 形成兄弟并可 navigate 切回；PATCH entries 打标签；跨工作空间 404", async () => {
  const s = (await request("/sessions", "POST", { agentId: demoAgent.id, name: "分支 API" }, accountA, workspaceA)).result;
  const send = async (input: string) => {
    const r = (await request("/sessions/" + s.id + "/runs", "POST", { input }, accountA, workspaceA)).result;
    await waitRun(r.runId);
    return r.runId;
  };
  await send("第一问");
  await send("第二问");
  let detail = (await request("/sessions/" + s.id, "GET", undefined, accountA, workspaceA)).result;
  const users = detail.messages.filter((m: any) => m.role === "user");
  assert.equal(users.length, 2);
  assert.deepEqual(users.map((m: any) => m.siblings.total), [1, 1], "每条用户消息都带 siblings");
  const tree = (await request("/sessions/" + s.id + "/tree", "GET", undefined, accountA, workspaceA)).result;
  assert.ok(Array.isArray(tree.nodes) && tree.nodes.length >= 4);
  assert.equal(tree.tipId, detail.messages.at(-1).id);

  const resend = await request("/sessions/" + s.id + "/resend", "POST", { entryId: users[1].id, input: "第二问（改）" }, accountA, workspaceA);
  assert.equal(resend.status, 201, JSON.stringify(resend.result));
  await waitRun(resend.result.runId);
  detail = (await request("/sessions/" + s.id, "GET", undefined, accountA, workspaceA)).result;
  const users2 = detail.messages.filter((m: any) => m.role === "user");
  assert.equal(users2[1].content, "第二问（改）");
  assert.equal(users2[1].siblings.total, 2);
  assert.equal(users2[1].siblings.index, 1);
  assert.equal(detail.runs.length, 3, "重发是一次新运行");

  const nav = await request("/sessions/" + s.id + "/navigate", "POST", { targetId: users2[1].siblings.targets[0] }, accountA, workspaceA);
  assert.equal(nav.status, 200, JSON.stringify(nav.result));
  detail = (await request("/sessions/" + s.id, "GET", undefined, accountA, workspaceA)).result;
  assert.equal(detail.messages.filter((m: any) => m.role === "user")[1].content, "第二问");

  const label = await request("/sessions/" + s.id + "/entries/" + users[0].id, "PATCH", { label: "起点" }, accountA, workspaceA);
  assert.equal(label.status, 200, JSON.stringify(label.result));
  detail = (await request("/sessions/" + s.id, "GET", undefined, accountA, workspaceA)).result;
  assert.equal(detail.messages[0].label, "起点");

  // 跨工作空间：B 看不到 A 的会话
  const other = await request("/sessions/" + s.id + "/tree", "GET", undefined, accountB, workspaceB);
  assert.equal(other.status, 404);
  const otherNav = await request("/sessions/" + s.id + "/navigate", "POST", { targetId: null }, accountB, workspaceB);
  assert.equal(otherNav.status, 404);
});

test("GET /providers/catalog：返回 pi-ai 内置目录（所有者可见），模型带 contextWindow 与价格", async () => {
  const r = await request("/providers/catalog", "GET", undefined, accountA, workspaceA);
  assert.equal(r.status, 200, JSON.stringify(r.result));
  assert.ok(r.result.providers.length >= 30);
  const anthropic = r.result.providers.find((p: any) => p.id === "anthropic");
  assert.ok(anthropic?.models?.length);
  assert.ok(anthropic.models[0].contextWindow > 0);
  assert.ok("input" in anthropic.models[0].cost);
});

test("图片输入 API：POST /sessions/:id/runs 带 images（demo Agent 接受）；详情不含 base64；GET 图片端点返回原图", async () => {
  const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
  const s = (await request("/sessions", "POST", { agentId: demoAgent.id, name: "图片" }, accountA, workspaceA)).result;
  const r = await request("/sessions/" + s.id + "/runs", "POST", { input: "看图", images: [{ data: PNG, mimeType: "image/png" }] }, accountA, workspaceA);
  assert.equal(r.status, 201, JSON.stringify(r.result));
  await waitRun(r.result.runId);
  const detail = (await request("/sessions/" + s.id, "GET", undefined, accountA, workspaceA)).result;
  const user = detail.messages.find((m: any) => m.role === "user");
  assert.ok(!JSON.stringify(detail).includes(PNG));
  const block = user.data.content.find((b: any) => b.type === "image");
  assert.equal(block.mimeType, "image/png");
  const img = await fetch(base + "/api/sessions/" + s.id + "/entries/" + user.id + "/images/" + block.index, { headers: { cookie: accountA.cookie, "x-workspace-id": workspaceA } });
  assert.equal(img.status, 200);
  assert.equal(img.headers.get("content-type"), "image/png");
  assert.equal(Buffer.from(await img.arrayBuffer()).toString("base64"), PNG);
  const bad = await request("/sessions/" + s.id + "/runs", "POST", { input: "看图", images: [{ data: PNG, mimeType: "text/plain" }] }, accountA, workspaceA);
  assert.equal(bad.status, 400);
});

test("执行服务没有工作空间设置：PATCH /settings 不存在；bootstrap 只带「平台开通没有」与可信主机，没有模式、地址、模板、密钥字段", async () => {
  const patch = await request("/settings", "PATCH", { sandboxMode: "e2b", sandboxKey: "e2b_xxx" }, accountA, workspaceA);
  assert.equal(patch.status, 404);
  const s = (await request("/bootstrap", "GET", undefined, accountA, workspaceA)).result.settings;
  for (const k of ["sandboxMode", "sandboxUrl", "e2bTemplate", "hasSandboxKey", "cloudflare"]) assert.ok(!(k in s), `不该再有 ${k}`);
  assert.equal(typeof s.sandboxReady, "boolean");
  assert.ok(Array.isArray(s.platformHosts));
});

test("附件 API：POST runs 带 files（任意类型）→ 201；GET /sessions/:id/uploads/:uploadId 下载原文件；跨工作空间 404；删除会话清掉附件", async () => {
  const agents = (await request("/bootstrap", "GET", undefined, accountA, workspaceA)).result.resources.filter((r: any) => r.kind === "agent");
  const s = (await request("/sessions", "POST", { agentId: agents[0].id }, accountA, workspaceA)).result;
  const pdf = Buffer.from("%PDF-1.4 hello").toString("base64");
  const run = await request(`/sessions/${s.id}/runs`, "POST", { input: "读一下附件", files: [{ name: "说明.pdf", mimeType: "application/pdf", data: pdf }, { name: "a.txt", mimeType: "text/plain", data: Buffer.from("文本").toString("base64") }] }, accountA, workspaceA);
  assert.equal(run.status, 201, JSON.stringify(run.result));
  await waitRun(run.result.runId);
  const { listUploads } = await import("../server/engine/uploads");
  const uploads = await listUploads({ workspaceId: workspaceA, userId: accountA.id, role: "owner" }, s.id);
  assert.deepEqual(uploads.map((u: any) => u.name), ["说明.pdf", "a.txt"]);
  const r = await fetch(`${base}/api/sessions/${s.id}/uploads/${uploads[0].id}`, { headers: { cookie: accountA.cookie, "x-workspace-id": workspaceA } });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("content-type"), "application/pdf");
  assert.match(String(r.headers.get("content-disposition")), /attachment; filename\*=UTF-8''/);
  assert.equal(Buffer.from(await r.arrayBuffer()).toString(), "%PDF-1.4 hello");
  const bad = await request("/sessions/" + s.id + "/runs", "POST", { input: "x", files: [{ name: "x", mimeType: "text/plain", data: "" }] }, accountA, workspaceA);
  assert.equal(bad.status, 400);
  const del = await request("/sessions/" + s.id + "?purge=1", "DELETE", undefined, accountA, workspaceA);
  assert.equal(del.status, 200);
  assert.deepEqual(await listUploads({ workspaceId: workspaceA, userId: accountA.id, role: "owner" }, s.id), []);
});

test("附件预上传 API：POST /sessions/:id/uploads 上传原始字节 → 待发送附件；GET …/preview 只内联位图（CSP 沙箱）；DELETE 移除待发送的；POST runs 带 attachments 认领；跨工作空间 404", async () => {
  const agents = (await request("/bootstrap", "GET", undefined, accountA, workspaceA)).result.resources.filter((r: any) => r.kind === "agent");
  const s = (await request("/sessions", "POST", { agentId: agents[0].id }, accountA, workspaceA)).result;
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64");
  const up = (bytes: Buffer, name: string, type: string, acc = accountA, ws = workspaceA) =>
    fetch(`${base}/api/sessions/${s.id}/uploads?name=${encodeURIComponent(name)}`, { method: "POST", headers: { cookie: acc.cookie, "x-workspace-id": ws, "Content-Type": type }, body: new Uint8Array(bytes) });
  const r1 = await up(png, "截图.png", "image/png");
  assert.equal(r1.status, 201);
  const img = await r1.json();
  assert.match(img.id, /^up_[a-f0-9]{20}$/);
  assert.deepEqual({ name: img.name, mimeType: img.mimeType, size: img.size }, { name: "截图.png", mimeType: "image/png", size: png.length });
  const svg = await (await up(Buffer.from("<svg/>"), "x.svg", "image/svg+xml")).json();
  const prev = await fetch(`${base}/api/sessions/${s.id}/uploads/${img.id}/preview`, { headers: { cookie: accountA.cookie, "x-workspace-id": workspaceA } });
  assert.equal(prev.status, 200);
  assert.equal(prev.headers.get("content-type"), "image/png");
  assert.match(String(prev.headers.get("content-security-policy")), /sandbox/);
  assert.equal(Buffer.from(await prev.arrayBuffer()).length, png.length);
  const svgPrev = await fetch(`${base}/api/sessions/${s.id}/uploads/${svg.id}/preview`, { headers: { cookie: accountA.cookie, "x-workspace-id": workspaceA } });
  assert.equal(svgPrev.status, 404, "svg 等可执行内容不提供内联预览");
  const cross = await fetch(`${base}/api/sessions/${s.id}/uploads/${img.id}/preview`, { headers: { cookie: accountB.cookie, "x-workspace-id": workspaceB } });
  assert.equal(cross.status, 404);
  assert.equal((await up(png, "a.png", "image/png", accountB, workspaceB)).status, 404, "别的工作空间不能往这个会话传附件");
  assert.equal((await request(`/sessions/${s.id}/uploads/${svg.id}`, "DELETE", undefined, accountA, workspaceA)).status, 200);
  const run = await request(`/sessions/${s.id}/runs`, "POST", { input: "看看图", attachments: [img.id] }, accountA, workspaceA);
  assert.equal(run.status, 201, JSON.stringify(run.result));
  await waitRun(run.result.runId);
  const { listUploads } = await import("../server/engine/uploads");
  const listed = await listUploads({ workspaceId: workspaceA, userId: accountA.id, role: "owner" }, s.id);
  assert.deepEqual(listed.map((u: any) => [u.name, !!u.pending]), [["截图.png", false]]);
  assert.equal((await request(`/sessions/${s.id}/uploads/${img.id}`, "DELETE", undefined, accountA, workspaceA)).status, 400, "发出去的附件不能删");
  const again = await request(`/sessions/${s.id}/runs`, "POST", { input: "再看", attachments: [img.id] }, accountA, workspaceA);
  assert.equal(again.status, 400, "同一个附件不能认领两次");
});

test("资产文件 API：GET /assets/:id/file 下载 file 资产（attachment + nosniff）；?sha 取历史版本；跨工作空间 404；html 资产 404", async () => {
  const { storeAssetBytes } = await import("../server/engine/assets");
  const { addResource, updateResource } = await import("../server/store");
  const c = { workspaceId: workspaceA, userId: accountA.id, role: "owner" as const };
  const sha1 = await storeAssetBytes(c, Buffer.from("%PDF-1.4 v1"));
  const a = await addResource(c, "artifact", "report.pdf", { format: "file", content: "", fileName: "报告.pdf", mimeType: "application/pdf", size: 11, sha: sha1, description: "", agentId: "", sessionId: "" });
  const sha2 = await storeAssetBytes(c, Buffer.from("%PDF-1.4 v2!"));
  await updateResource(c, a.id, a.name, { ...a.data, sha: sha2, size: 12 });
  const get = (q = "", acc = accountA, ws = workspaceA) => fetch(`${base}/api/assets/${a.id}/file${q}`, { headers: { cookie: acc.cookie, "x-workspace-id": ws } });
  const r = await get();
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("content-type"), "application/pdf");
  assert.match(String(r.headers.get("content-disposition")), /^attachment; filename\*=UTF-8''%E6%8A%A5%E5%91%8A\.pdf/);
  assert.equal(r.headers.get("x-content-type-options"), "nosniff");
  assert.equal(Buffer.from(await r.arrayBuffer()).toString(), "%PDF-1.4 v2!");
  assert.equal(Buffer.from(await (await get(`?sha=${sha1}`)).arrayBuffer()).toString(), "%PDF-1.4 v1");
  assert.equal((await get(`?sha=${"0".repeat(64)}`)).status, 404);
  assert.equal((await get("", accountB, workspaceB)).status, 404);
  const html = (await request("/resources", "POST", { kind: "artifact", name: "页", data: { format: "html", content: "<p>x</p>" } }, accountA, workspaceA)).result;
  assert.equal((await fetch(`${base}/api/assets/${html.id}/file`, { headers: { cookie: accountA.cookie, "x-workspace-id": workspaceA } })).status, 404);
});

test("执行服务（平台托管）：服务端 env 配齐时所有工作空间都是已开通；没配时是未开通；bootstrap 只带可信主机，不带任何凭据", async () => {
  const keys = ["CF_SANDBOX_URL", "CF_SANDBOX_TOKEN", "CF_SANDBOX_PREVIEW_DOMAIN"];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  try {
    for (const k of keys) delete process.env[k];
    assert.equal((await request("/bootstrap", "GET", undefined, accountA, workspaceA)).result.settings.sandboxReady, false);
    Object.assign(process.env, { CF_SANDBOX_URL: "https://kumi-sandbox.acme.workers.dev", CF_SANDBOX_TOKEN: "cf-platform-secret", CF_SANDBOX_PREVIEW_DOMAIN: "preview.acme.com" });
    for (const [account, ws] of [[accountA, workspaceA], [accountB, workspaceB]] as const) {
      const boot = await request("/bootstrap", "GET", undefined, account, ws);
      assert.equal(boot.result.settings.sandboxReady, true, "所有工作空间默认继承");
      assert.deepEqual([...boot.result.settings.platformHosts].sort(), ["kumi-sandbox.acme.workers.dev", "preview.acme.com"]);
      assert.ok(!JSON.stringify(boot.result).includes("cf-platform-secret"));
    }
  } finally {
    for (const k of keys) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
  }
});

test("应用发布 API（平台内置）：平台没配时不能开启；PATCH /settings/publish {enabled} 开关；POST /assets/:id/publish 发布；关掉后不能发布；删除 app 资产时先下线（墓碑）", async () => {
  const { startFakeCloudflare } = await import("./helpers/fake-cloudflare");
  const fake = await startFakeCloudflare({ token: "cf-int-token", accountId: "0123456789abcdef0123456789abcdef", namespace: "ns-int" });
  const keys = ["CF_API_BASE", "CF_ACCOUNT_ID", "CF_API_TOKEN", "CF_PUBLISH_NAMESPACE", "CF_PUBLISH_URL_TEMPLATE"];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  try {
    for (const k of keys) delete process.env[k];
    const off = await request("/settings/publish", "PATCH", { enabled: true }, accountA, workspaceA);
    assert.equal(off.status, 400, "平台没配 Cloudflare 时不能开启");
    assert.deepEqual((await request("/bootstrap", "GET", undefined, accountA, workspaceA)).result.settings.publish, { available: false, enabled: false, urlTemplate: "" });
    Object.assign(process.env, {
      CF_API_BASE: fake.base,
      CF_ACCOUNT_ID: "0123456789abcdef0123456789abcdef",
      CF_API_TOKEN: "cf-int-token",
      CF_PUBLISH_NAMESPACE: "ns-int",
      CF_PUBLISH_URL_TEMPLATE: "https://{name}.apps.example.com/",
    });
    const html = (await request("/resources", "POST", { kind: "artifact", name: "嵌入页", data: { format: "html", content: "<h1>嵌入</h1>" } }, accountA, workspaceA)).result;
    assert.equal((await request(`/assets/${html.id}/publish`, "POST", { name: "embed-page" }, accountA, workspaceA)).status, 400, "没开启时不能发布");
    const on = await request("/settings/publish", "PATCH", { enabled: true }, accountA, workspaceA);
    assert.equal(on.status, 200, JSON.stringify(on.result));
    assert.deepEqual(on.result.publish, { available: true, enabled: true, urlTemplate: "https://{name}.apps.example.com/" });
    assert.ok(on.result.platformHosts.includes("apps.example.com"));
    assert.ok(!JSON.stringify(on.result).includes("cf-int-token"));
    const boot = await request("/bootstrap", "GET", undefined, accountA, workspaceA);
    assert.ok(!JSON.stringify(boot.result).includes("cf-int-token"));
    assert.equal(boot.result.settings.publish.enabled, true);
    const pub = await request(`/assets/${html.id}/publish`, "POST", { name: "embed-page" }, accountA, workspaceA);
    assert.equal(pub.status, 200, JSON.stringify(pub.result));
    assert.equal(pub.result.data.format, "app");
    const script = pub.result.data.scriptName;
    assert.equal(fake.fetchApp(script, "/")!.status, 200);
    assert.equal((await request("/bootstrap", "GET", undefined, accountA, workspaceA)).result.settings.publish.enabled, true);
    await request("/settings/publish", "PATCH", { enabled: false }, accountA, workspaceA);
    const del = await request(`/resources/${pub.result.id}`, "DELETE", undefined, accountA, workspaceA);
    assert.equal(del.status, 200);
    assert.equal(fake.fetchApp(script, "/")!.status, 410, "关掉发布后删除应用资产仍会先把线上应用下线");
  } finally {
    for (const k of keys) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
    await fake.close();
  }
});

test("应用 API（spec 2026-10-06 §6/§4）：安装、分享、目录、调用（含流式 agents.chat）、取消分享、删除清理；bootstrap 带固定的应用", async () => {
  const { startAppsPlatform, publishTestApp } = await import("./helpers/apps.ts");
  const platform = await startAppsPlatform();
  try {
    await addMember({ name: "Mate", email: "mate@example.test", password: "test-mate-password", role: "editor" }, accountA, workspaceA);
    const login = await request("/auth/login", "POST", { email: "mate@example.test", password: "test-mate-password" });
    const mate = { cookie: login.headers.get("set-cookie")!.split(";")[0] };
    const actx = { workspaceId: workspaceA, userId: accountA.id, role: "owner" as const };
    const app = await publishTestApp(actx, "team-board", {
      agents: { writer: { description: "写手" } },
      permissions: ["data.user", "data.shared", "agents.chat:writer"],
    });
    const ref = `res:${app.id}`;

    const mine = await request(`/apps/${ref}/install`, "POST", { agentBindings: { writer: demoAgent.id } }, accountA, workspaceA);
    assert.equal(mine.status, 200, JSON.stringify(mine.result));
    assert.equal(mine.result.pinned, true);
    const boot = await request("/bootstrap", "GET", undefined, accountA, workspaceA);
    assert.ok(boot.result.apps.pinned.some((p: any) => p.ref === ref));

    // 分享前：同空间成员看不到，也改不了分享
    assert.ok(!(await request("/apps", "GET", undefined, mate, workspaceA)).result.some((x: any) => x.ref === ref));
    assert.equal((await request(`/apps/${ref}`, "GET", undefined, mate, workspaceA)).status, 404);
    assert.equal((await request(`/assets/${ref.slice(4)}/sharing`, "PUT", { visibility: "view" }, mate, workspaceA)).status, 404);
    assert.equal((await request(`/assets/${ref.slice(4)}/sharing`, "PUT", { visibility: "view" }, accountA, workspaceA)).status, 200);

    const detail = await request(`/apps/${ref}`, "GET", undefined, mate, workspaceA);
    // 前端用 encodeURIComponent 拼路径（res: 的冒号会被编码），服务端要能解开
    const encoded = await request(`/apps/${encodeURIComponent(ref)}`, "GET", undefined, mate, workspaceA);
    assert.equal(encoded.status, 200, JSON.stringify(encoded.result));
    assert.equal(detail.status, 200, JSON.stringify(detail.result));
    assert.equal(detail.result.install.installed, false);
    // 插槽默认由 Kumi 回答（2026-10-14 走查），不再要求先选 Agent；Kumi 在可选列表最前
    assert.deepEqual(detail.result.install.unboundSlots, []);
    assert.equal(detail.result.install.agentBindings.writer, detail.result.agents[0].id);
    assert.ok(detail.result.permissions.some((p: any) => p.scope === "agents.chat:writer" && /写手/.test(p.label)));
    assert.ok(detail.result.agents.some((x: any) => x.id === demoAgent.id));
    assert.equal((await request(`/apps/${ref}/install`, "POST", { agentBindings: { writer: demoAgent.id } }, mate, workspaceA)).status, 200);

    const set = await request(`/apps/${ref}/invoke`, "POST", { capability: "data.set", args: { scope: "shared", key: "board", value: ["卡片"] } }, mate, workspaceA);
    assert.equal(set.status, 200, JSON.stringify(set.result));
    const got = await request(`/apps/${ref}/invoke`, "POST", { capability: "data.get", args: { scope: "shared", key: "board" } }, accountA, workspaceA);
    assert.deepEqual(got.result, { value: ["卡片"] });
    assert.equal((await request(`/apps/${ref}/invoke`, "POST", { capability: "nope" }, accountA, workspaceA)).status, 400);

    // 流式：SSE，片段 + 结束
    const sse = await fetch(base + `/api/apps/${ref}/invoke`, {
      method: "POST",
      headers: { "Content-Type": "application/json", cookie: accountA.cookie, "x-workspace-id": workspaceA },
      body: JSON.stringify({ capability: "agents.chat", args: { slot: "writer", input: "你好" } }),
    });
    assert.match(sse.headers.get("content-type") ?? "", /text\/event-stream/);
    const body = await sse.text();
    assert.match(body, /"chunk":\{"kind":"delta"/);
    const done = body.split("\n").filter((l) => l.startsWith("data: ")).map((l) => JSON.parse(l.slice(6))).find((m) => m.done);
    assert.equal(done.value.status, "completed");

    // 固定 / 取消固定
    assert.equal((await request(`/apps/${ref}/install`, "PATCH", { pinned: false }, mate, workspaceA)).result.pinned, false);

    // 取消分享：成员调用被拒，说明原因
    await request(`/assets/${ref.slice(4)}/sharing`, "PUT", { visibility: "private" }, accountA, workspaceA);
    const denied = await request(`/apps/${ref}/invoke`, "POST", { capability: "data.get", args: { scope: "user", key: "x" } }, mate, workspaceA);
    assert.equal(denied.status, 403);
    assert.match(denied.result.error, /不再分享/);

    // 通用 PUT：普通资产不能改成应用；应用只能改名称与描述，其余字段（地址、脚本名、作者……）保持发布结果（审查 C2）
    const page = (await request("/resources", "POST", { kind: "artifact", name: "页", data: { format: "html", content: "<p/>" } }, mate, workspaceA)).result;
    const forged = await request(`/resources/${page.id}`, "PUT", { kind: "artifact", name: "页", data: { ...app.data, ownerId: "x" } }, mate, workspaceA);
    assert.equal(forged.status, 400);
    const renamed = await request(`/resources/${app.id}`, "PUT", { kind: "artifact", name: "新名字", data: { ...app.data, url: "https://evil.example/", description: "新描述" } }, accountA, workspaceA);
    assert.equal(renamed.status, 200, JSON.stringify(renamed.result));
    assert.equal(renamed.result.name, "新名字");
    assert.equal(renamed.result.data.description, "新描述");
    assert.equal(renamed.result.data.url, app.data.url);
    assert.equal((await request(`/resources/${app.id}/rollback`, "POST", { version: 1 }, accountA, workspaceA)).status, 400);

    // 只有作者能删；删除后安装与数据清空
    await request(`/assets/${ref.slice(4)}/sharing`, "PUT", { visibility: "view" }, accountA, workspaceA);
    assert.equal((await request(`/resources/${app.id}`, "DELETE", undefined, mate, workspaceA)).status, 403);
    assert.equal((await request(`/resources/${app.id}`, "DELETE", undefined, accountA, workspaceA)).status, 200);
    assert.equal(await countRows("app_installs", { appRef: ref }), 0);
    assert.equal(await countRows("asset_tables", { appRef: ref }), 0);
  } finally {
    await platform.close();
  }
});

test("应用商店 API（spec 2026-10-06 §7）：只有平台管理员能上架 / 下架；其他空间从商店安装并调用；bootstrap 标出管理员", async () => {
  const { startAppsPlatform, publishTestApp } = await import("./helpers/apps.ts");
  const platform = await startAppsPlatform();
  try {
    // 管理员是空间 A 的成员；按用户 ID 指定
    await addMember({ name: "Store Admin", email: "store-admin@example.test", password: "test-admin-password", role: "editor" }, accountA, workspaceA);
    const login = await request("/auth/login", "POST", { email: "store-admin@example.test", password: "test-admin-password" });
    const admin = { cookie: login.headers.get("set-cookie")!.split(";")[0] };
    process.env.PLATFORM_ADMIN_USER_IDS = login.result.user.id;
    assert.equal((await request("/bootstrap", "GET", undefined, admin, workspaceA)).result.isPlatformAdmin, true);
    assert.equal((await request("/bootstrap", "GET", undefined, accountA, workspaceA)).result.isPlatformAdmin, false);

    const app = await publishTestApp({ workspaceId: workspaceA, userId: accountA.id, role: "owner" }, "store-board", { permissions: ["data.shared"] });
    await request(`/assets/${app.id}/sharing`, "PUT", { visibility: "view" }, accountA, workspaceA);
    assert.equal((await request("/store/listings", "POST", { ref: `res:${app.id}` }, accountA, workspaceA)).status, 403);
    const listed = await request("/store/listings", "POST", { ref: `res:${app.id}` }, admin, workspaceA);
    assert.equal(listed.status, 200, JSON.stringify(listed.result));
    const ref = `store:${listed.result.id}`;

    // 空间 B 的成员在目录里看到商店应用，安装并调用
    const inB = (await request("/apps", "GET", undefined, accountB, workspaceB)).result.find((x: any) => x.ref === ref);
    assert.equal(inB.source, "store");
    assert.equal((await request(`/apps/${encodeURIComponent(ref)}/install`, "POST", {}, accountB, workspaceB)).status, 200);
    assert.equal((await request(`/apps/${encodeURIComponent(ref)}/invoke`, "POST", { capability: "data.set", args: { scope: "shared", key: "k", value: 1 } }, accountB, workspaceB)).status, 200);
    const forB = (await request("/store/listings", "GET", undefined, accountB, workspaceB)).result.find((l: any) => l.id === listed.result.id);
    assert.ok(forB);
    for (const k of ["sourceWorkspaceId", "listedBy", "bundleSha", "sourceAppId"]) assert.equal(forB[k], undefined, `普通用户看不到 ${k}（审查 M7）`);
    // 审查 M4：动作名查到原型链上的不存在的接口
    for (const op of ["constructor", "valueOf", "toString"])
      assert.equal((await request(`/store/listings/${listed.result.id}/${op}`, "POST", {}, accountB, workspaceB)).status, 404, op);

    // 下架：普通用户的商店列表里没有了；管理员能看到并重新上架
    assert.equal((await request(`/store/listings/${listed.result.id}/delist`, "POST", {}, accountB, workspaceB)).status, 403);
    assert.equal((await request(`/store/listings/${listed.result.id}/delist`, "POST", {}, admin, workspaceA)).status, 200);
    assert.ok(!(await request("/store/listings", "GET", undefined, accountB, workspaceB)).result.some((l: any) => l.id === listed.result.id));
    assert.ok((await request("/store/listings", "GET", undefined, admin, workspaceA)).result.some((l: any) => l.id === listed.result.id && l.status === "delisted"));
    assert.equal((await request(`/apps/${encodeURIComponent(ref)}/invoke`, "POST", { capability: "data.get", args: { scope: "shared", key: "k" } }, accountB, workspaceB)).status, 403);
    assert.equal((await request(`/store/listings/${listed.result.id}/relist`, "POST", {}, admin, workspaceA)).status, 200);
    assert.equal((await request(`/store/listings/${listed.result.id}/update`, "POST", {}, admin, workspaceA)).status, 200);
  } finally {
    delete process.env.PLATFORM_ADMIN_USER_IDS;
    await platform.close();
  }
});
