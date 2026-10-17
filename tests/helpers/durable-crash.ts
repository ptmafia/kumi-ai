// 恢复批 V1 / V2 的测试夹具（tests/durable-recovery.test.ts 进程内、tests/durable-kill9.test.ts 子进程 kill -9 共用）：
//   - 按脚本应答的聊天服务（OpenAI 协议流式）：每次请求由测试给的函数决定回文字、调工具，还是挂住不回（模拟「运行中被杀」）；
//   - 计数的 HTTP 工具服务：POST 一次记一次，可以挂住不回（模拟「非幂等工具执行中被杀」）；
//   - 种子：工作空间、模型连接、HTTP 工具（POST = 非幂等）、Agent、会话。
// 服务都跑在测试进程里：子进程被 kill -9 之后，调用次数仍在这里数得清。
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { Context } from "../../server/store.ts";
// 等第 n 次请求 / 调用的上限只是兜底（条件满足立刻返回）：以前 15 秒，机器满载、子进程现编译时会误报
import { WAIT_CAP_MS } from "./load.ts";

export type ChatReply = { type: "text"; text: string } | { type: "tool"; args?: Record<string, unknown> } | { type: "hang" };
export type ChatRequest = { n: number; body: any; lastRole: string; lastText: string };

const textOf = (m: any): string =>
  typeof m?.content === "string" ? m.content : Array.isArray(m?.content) ? m.content.map((c: any) => c?.text ?? "").join("") : "";

/** 按脚本应答的聊天服务；reply 每次请求调用一次 */
export async function startScriptedChat(reply: (req: ChatRequest) => ChatReply) {
  const requests: ChatRequest[] = [];
  const hung = new Set<ServerResponse>();
  const waiters: (() => void)[] = [];
  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = JSON.parse(Buffer.concat(chunks).toString() || "{}");
    const messages = body.messages ?? [];
    const last = messages[messages.length - 1];
    const r: ChatRequest = { n: requests.length + 1, body, lastRole: last?.role ?? "", lastText: textOf(last) };
    requests.push(r);
    for (const w of waiters.splice(0)) w();
    const out = reply(r);
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const chunk = (delta: unknown, finish: string | null = null) =>
      res.write("data: " + JSON.stringify({ id: "chatcmpl-crash", object: "chat.completion.chunk", created: 1, model: body.model, choices: [{ index: 0, delta, finish_reason: finish }] }) + "\n\n");
    chunk({ role: "assistant" });
    if (out.type === "hang") {
      // 挂住：调用方（被杀的子进程 / 被关闭的会话）断开时结束
      hung.add(res);
      res.on("close", () => hung.delete(res));
      return;
    }
    if (out.type === "tool") {
      const name = (body.tools ?? []).map((t: any) => t.function?.name).find((n: string) => n?.startsWith("tool_"));
      chunk({ tool_calls: [{ index: 0, id: "call_crash_" + r.n, type: "function", function: { name, arguments: JSON.stringify(out.args ?? { item: "咖啡豆" }) } }] });
      chunk({}, "tool_calls");
    } else {
      chunk({ content: out.text });
      chunk({}, "stop");
    }
    res.write("data: " + JSON.stringify({ id: "chatcmpl-crash", object: "chat.completion.chunk", created: 1, model: body.model, choices: [], usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 } }) + "\n\n");
    res.end("data: [DONE]\n\n");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return {
    base: "http://127.0.0.1:" + (server.address() as any).port,
    requests,
    /** 等到收到第 n 次请求 */
    async waitFor(n: number, timeoutMs = WAIT_CAP_MS): Promise<ChatRequest> {
      const deadline = Date.now() + timeoutMs;
      while (requests.length < n) {
        if (Date.now() > deadline) throw new Error(`等第 ${n} 次模型请求超时（已收到 ${requests.length} 次）`);
        await new Promise<void>((r) => {
          waiters.push(r);
          setTimeout(r, 100);
        });
      }
      return requests[n - 1];
    },
    close: () =>
      new Promise<void>((r) => {
        for (const res of hung) res.destroy();
        server.closeAllConnections?.();
        server.close(() => r());
      }),
  };
}

/** 计数的 HTTP 工具服务（POST /tool）：hang 为真时挂住不回 */
export async function startCountingTool() {
  let calls = 0;
  let hang = false;
  const hung = new Set<ServerResponse>();
  const waiters: (() => void)[] = [];
  const server = createServer(async (req, res) => {
    for await (const _ of req) void _;
    calls++;
    for (const w of waiters.splice(0)) w();
    if (hang) {
      hung.add(res);
      res.on("close", () => hung.delete(res));
      return;
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true, orderNo: "o" + calls }));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return {
    url: "http://127.0.0.1:" + (server.address() as any).port + "/tool",
    calls: () => calls,
    setHang: (v: boolean) => void (hang = v),
    async waitFor(n: number, timeoutMs = WAIT_CAP_MS): Promise<void> {
      const deadline = Date.now() + timeoutMs;
      while (calls < n) {
        if (Date.now() > deadline) throw new Error(`等第 ${n} 次工具调用超时（已收到 ${calls} 次）`);
        await new Promise<void>((r) => {
          waiters.push(r);
          setTimeout(r, 100);
        });
      }
    },
    close: () =>
      new Promise<void>((r) => {
        for (const res of hung) res.destroy();
        server.closeAllConnections?.();
        server.close(() => r());
      }),
  };
}

/** 种子：模型连接（指向脚本聊天服务）、POST 工具（非幂等；approval 决定要不要确认）、Agent、会话 */
export async function seedCrashScenario(ctx: Context, o: { chatBase: string; toolUrl: string; approval: boolean; label: string; agent?: Record<string, unknown> | ((toolName: string) => Record<string, unknown>) }) {
  const { addResource, id, now } = await import("../../server/store.ts");
  const { insertRow } = await import("./db.ts");
  const provider = await addResource(ctx, "provider", "崩溃恢复模型 " + o.label, {
    protocol: "openai" as const,
    baseUrl: o.chatBase + "/v1",
    model: "crash-fixture-model",
    contextWindow: 16000,
    inputCost: 0,
    outputCost: 0,
    cacheRetention: "short" as const,
    supportsReasoning: false,
    supportsImages: false,
    maxRetries: 0,
  }, "fixture-only-key");
  const tool = await addResource(ctx, "tool", "记录订单 " + o.label, {
    description: "记录一笔订单（写操作）",
    type: "http",
    url: o.toolUrl,
    method: "POST",
    schema: { type: "object", properties: { item: { type: "string" } } },
    headers: {},
    approval: o.approval,
    enabled: true,
  }, "");
  const agent = await addResource(ctx, "agent", "崩溃恢复 Agent " + o.label, {
    description: "",
    prompt: "你是崩溃恢复测试助手",
    color: "blue",
    providerId: provider.id,
    model: "",
    skillIds: [],
    toolIds: [tool.id],
    mcpIds: [],
    integrationIds: [],
    memoryEnabled: false,
    memoryWrite: false,
    artifactEnabled: false,
    sandboxTools: false,
    interactiveUi: false,
    maxTurns: 12,
    maxTokens: 4096,
    timeoutSeconds: 180,
    approvalTimeoutSeconds: 600,
    autoApprove: [],
    subAgentIds: [],
    reasoningLevel: "off",
    temperature: 0.3,
    starters: [],
    promptTemplates: [],
    status: "ready",
    ...(typeof o.agent === "function" ? o.agent("tool_" + tool.id.slice(-12)) : (o.agent ?? {})),
  } as never);
  const sessionId = "session_crash_" + o.label + "_" + id("s");
  await insertRow("sessions", { id: sessionId, workspaceId: ctx.workspaceId, agentId: agent.id, name: o.label, createdAt: now(), updatedAt: now(), createdBy: ctx.userId });
  return { providerId: provider.id, toolId: tool.id, toolName: "tool_" + tool.id.slice(-12), agentId: agent.id, sessionId };
}
