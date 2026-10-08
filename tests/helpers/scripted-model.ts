// 脚本化的假模型（OpenAI 兼容的流式 /v1/chat/completions）：按模型名挂一段脚本，脚本看到这一轮的请求
// （最后一条用户消息、之后的工具结果、可用的工具名）决定回文字还是调工具。交互卡片、预览、提问的集成测试共用。
import { createServer, type Server } from "node:http";
import { LANGUAGE_REMINDERS } from "../../server/engine/language-reminder.ts";

export type ScriptedCall = { id: string; name: string | ((tools: string[]) => string | undefined); args: unknown };
export type ScriptedReply = { text: string } | { calls: ScriptedCall[] };
export type ScriptInput = {
  /** 最后一条用户消息的文本 */
  lastUser: string;
  /** 最后一条用户消息之后的工具结果（按顺序） */
  toolResults: { id: string; content: string }[];
  /** 这一轮请求里可用的工具名 */
  tools: string[];
  /** 请求里的工具定义（function.parameters 等） */
  toolDefs: any[];
  messages: any[];
  system: string;
};
export type Script = (input: ScriptInput) => ScriptedReply;

/** 每次请求末尾的回复语言提醒（server/engine/language-reminder.ts，只在请求里）：脚本看到的文本里去掉，免得每个测试都要处理它 */
export const stripReminder = (text: string): string => {
  for (const r of Object.values(LANGUAGE_REMINDERS)) text = text.split("\n" + r).join("").split(r).join("");
  return text;
};
const textOf = (c: unknown): string =>
  stripReminder(typeof c === "string" ? c : Array.isArray(c) ? c.map((b: any) => (typeof b === "string" ? b : b?.text ?? "")).join("") : "");

export async function startScriptedModel() {
  const scripts = new Map<string, Script>();
  const bodies: any[] = [];
  const server: Server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    if (!req.url?.endsWith("/chat/completions")) return void res.writeHead(404).end();
    const body = JSON.parse(Buffer.concat(chunks).toString() || "{}");
    bodies.push(body);
    const messages: any[] = body.messages || [];
    const lastUserIdx = messages.map((m) => m.role).lastIndexOf("user");
    const toolDefs = body.tools || [];
    const input: ScriptInput = {
      lastUser: textOf(messages[lastUserIdx]?.content),
      toolResults: messages
        .slice(lastUserIdx + 1)
        .filter((m) => m.role === "tool")
        .map((m) => ({ id: m.tool_call_id, content: textOf(m.content) })),
      tools: toolDefs.map((t: any) => t.function?.name),
      toolDefs,
      messages,
      system: textOf(messages.find((m) => m.role === "system")?.content),
    };
    const script = scripts.get(body.model);
    const reply: ScriptedReply = script ? script(input) : { text: "（没有脚本）" };
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const chunk = (delta: unknown, finish: string | null = null) =>
      res.write(`data: ${JSON.stringify({ id: "chatcmpl-scripted", object: "chat.completion.chunk", created: 1, model: body.model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
    chunk({ role: "assistant" });
    if ("calls" in reply) {
      reply.calls.forEach((c, index) => {
        const name = typeof c.name === "function" ? c.name(input.tools) : c.name;
        chunk({ tool_calls: [{ index, id: c.id, type: "function", function: { name, arguments: typeof c.args === "string" ? c.args : JSON.stringify(c.args) } }] });
      });
      chunk({}, "tool_calls");
    } else {
      chunk({ content: reply.text });
      chunk({}, "stop");
    }
    res.write(`data: ${JSON.stringify({ id: "chatcmpl-scripted", object: "chat.completion.chunk", created: 1, model: body.model, choices: [], usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 } })}\n\n`);
    res.end("data: [DONE]\n\n");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as any).port}/v1`;
  return {
    base,
    bodies,
    setScript: (model: string, s: Script) => void scripts.set(model, s),
    close: () =>
      new Promise<void>((r) => {
        server.closeAllConnections();
        server.close(() => r());
      }),
  };
}

/** 应用接口的测试客户端：起一个 handleApi 服务，所有者账号登录，带 cookie 与工作空间头 */
export async function startApp() {
  const { createServer: create } = await import("node:http");
  const { handleApi } = await import("../../server/api.ts");
  const app = create((req, res) => void handleApi(req, res));
  await new Promise<void>((r) => app.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(app.address() as any).port}`;
  let cookie = "";
  let workspace = "";
  const request = async (path: string, method = "GET", body?: unknown, as?: { cookie: string }) => {
    const r = await fetch(base + "/api" + path, {
      method,
      headers: { "content-type": "application/json", origin: base, cookie: as?.cookie ?? cookie, ...(workspace ? { "x-workspace-id": workspace } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await r.text();
    let json: any = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      /* 不是 JSON */
    }
    return { status: r.status, body: json, text };
  };
  const setup = await fetch(base + "/api/auth/setup", {
    method: "POST",
    headers: { "content-type": "application/json", origin: base },
    body: JSON.stringify({ email: `owner-${Date.now()}@example.test`, name: "owner", password: "test-only-password-928!" }),
  });
  if (setup.status !== 200) throw new Error("setup 失败：" + (await setup.text()));
  cookie = setup.headers.get("set-cookie")!.split(";")[0];
  workspace = (await request("/bootstrap")).body.workspace.id;
  const waitRun = async (runId: string, done = (r: any) => !["running", "awaiting_approval"].includes(r.status)) => {
    for (let n = 0; n < 600; n++) {
      const r = await request("/runs/" + runId);
      if (r.status !== 200) throw new Error(r.text);
      if (done(r.body)) return r.body;
      await new Promise((res) => setTimeout(res, 20));
    }
    throw new Error("运行没有到达预期状态");
  };
  return {
    base,
    request,
    waitRun,
    get cookie() {
      return cookie;
    },
    get workspace() {
      return workspace;
    },
    close: () =>
      new Promise<void>((r) => {
        app.closeAllConnections();
        app.close(() => r());
      }),
  };
}
