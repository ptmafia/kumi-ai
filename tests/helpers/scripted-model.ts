// 脚本化的假模型（OpenAI 兼容的流式 /v1/chat/completions）：按模型名挂一段脚本，脚本看到这一轮的请求
// （最后一条用户消息、之后的工具结果、可用的工具名）决定回文字还是调工具。交互卡片、预览、提问的集成测试共用。
import { createServer, type Server } from "node:http";
import { WAIT_CAP_MS } from "./load.ts";
import { LANGUAGE_REMINDER } from "../../server/engine/language-reminder.ts";
import { APPROVED_RESULT_NOTE, ASK_REMINDERS, CREDITS_REMINDERS, FAIL_REMINDERS, LOOP_REMINDERS, TOOL_REMINDERS } from "../../shared/run-guard.ts";

/** argsChunks：参数分几段流出（每段之间等 argsDelayMs）——模拟模型一个 token 一个 token 地写参数（卡片流式骨架，feat/card-speed） */
/** pause：流到第 pause.after 段之后停下，等 pause.until 落定再接着流（测试按事件放行，不靠墙钟） */
export type ScriptedCall = { id: string; name: string | ((tools: string[]) => string | undefined); args: unknown; argsChunks?: number; argsDelayMs?: number; pause?: { after: number; until: Promise<unknown> } };
/** reasoning：OpenAI 兼容协议下先流一段 reasoning_content（推理块），用来验证跨服务商切换时的历史转换 */
/** calls 可以同时带 text：先流文字再发调用（同一条回复里先写一段话再调工具） */
export type ScriptedReply = ({ text: string } | { calls: ScriptedCall[]; text?: string; /** 先流文字、停这么久再发调用（毫秒）：模拟「写完一句过程话再动手」，工作卡片走查截进行中用 */ callsDelayMs?: number }) & {
  reasoning?: string;
  /** 报给 harness 的输入 tokens（默认 5）：测 compaction 阈值用 */ usage?: number;
  /** 报给 harness 的输出 tokens（默认 3）：重放「生成了工具调用、服务商却只送回文字」时用（第七轮真实模型走查） */ outputTokens?: number;
  /** 缓存命中 / 缓存写入的 tokens（计费计量测试）：OpenAI 兼容报在 prompt_tokens_details（prompt_tokens 另加上它们，pi-ai 的 input 仍是 usage），
   * Anthropic 报 cache_read_input_tokens / cache_creation_input_tokens。不给时请求体与以前完全一样 */ cacheRead?: number; cacheWrite?: number;
  /** 第一个分片之前等多久（毫秒）：模拟模型首字慢 */ delayMs?: number;
  /** 结束分片的 finish_reason（默认调工具 tool_calls、文字 stop）：重放 Gemini 等 OpenAI 兼容服务带着 tool_calls 却报 stop */ finishReason?: string;
  /** 不回内容，直接回这个 HTTP 状态（模拟服务商报错，例如 400 请求不合法） */ httpError?: number;
  /** httpError 的响应体（默认 invalid_request_error）：模拟网关的 429 并发上限、503 暂时不可用 */ httpErrorBody?: unknown;
  /** 推理块之后、正文 / 工具调用之前等多久（毫秒）：让推理时长可测 */ reasoningDelayMs?: number;
  /** 正文之后再分几段流出（每段先等 delayMs）：模拟逐段输出 */ chunks?: { text: string; delayMs: number }[];
  /** 发出响应头之后、第一个分片之前先等它：测试用来让几次请求互相等（证明它们同时在途），不依赖墙钟 */ waitFor?: Promise<unknown>;
  /** 这次响应写完（res.end）时调用：测试用来记真实的在途时间段 */ onEnd?: () => void;
};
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
  /** 请求体的 tool_choice（运行保护的收尾轮是 "none" / { type: "none" }） */
  toolChoice?: unknown;
};
export type Script = (input: ScriptInput) => ScriptedReply;

/**
 * 每次请求末尾的回复语言提醒（server/engine/language-reminder.ts，只在请求里）与运行保护的提醒（server/engine/loop-guard.ts）：
 * 脚本看到的文本里去掉，免得每个测试都要处理它
 */
const ALL_REMINDERS = [LANGUAGE_REMINDER, APPROVED_RESULT_NOTE, ...Object.values(LOOP_REMINDERS).flatMap((x) => Object.values(x)), ...Object.values(FAIL_REMINDERS).flatMap((x) => Object.values(x)), ...Object.values(ASK_REMINDERS), ...Object.values(TOOL_REMINDERS).flatMap((x) => Object.values(x)), ...Object.values(CREDITS_REMINDERS)];
export const stripReminder = (text: string): string => {
  // 续轮提醒后面附的用户原文（shared/run-guard.ts withLanguageAnchor）一并去掉
  text = text.replace(/\n\(The user's own latest message — write in its language: «[\s\S]*?»\)/g, "");
  for (const r of ALL_REMINDERS) text = text.split("\n" + r).join("").split(r).join("");
  return text;
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const textOf = (c: unknown): string =>
  stripReminder(typeof c === "string" ? c : Array.isArray(c) ? c.map((b: any) => (typeof b === "string" ? b : b?.text ?? "")).join("") : "");

/**
 * Anthropic Messages 协议（/v1/messages）的请求体校验：照真实服务的规则拒绝几类历史问题（400），
 * 用来验证切换服务商后 pi-ai 的历史转换（at-agent 设计 §4.1 的验证项）。返回错误文案，没问题返回 null。
 */
export function anthropicHistoryError(body: any): string | null {
  const msgs: any[] = body.messages || [];
  let hasToolBlocks = false;
  for (let i = 0; i < msgs.length; i++) {
    const blocks = Array.isArray(msgs[i].content) ? msgs[i].content : [];
    for (const b of blocks) {
      if (b.type === "tool_use" || b.type === "tool_result") hasToolBlocks = true;
      if (b.type === "tool_use" && !/^[a-zA-Z0-9_-]{1,64}$/.test(b.id)) return `tool_use.id 不合法：${b.id}`;
      if (b.type === "thinking" && !b.signature) return "thinking 块缺少 signature";
      if (b.type === "tool_use") {
        const next = msgs[i + 1];
        const ok = next?.role === "user" && Array.isArray(next.content) && next.content.some((x: any) => x.type === "tool_result" && x.tool_use_id === b.id);
        if (!ok) return `tool_use ${b.id} 后面没有对应的 tool_result`;
      }
    }
  }
  if (hasToolBlocks && !(body.tools?.length)) return "Requests which include `tool_use` or `tool_result` blocks must define tools.";
  return null;
}

export async function startScriptedModel() {
  const scripts = new Map<string, Script>();
  const bodies: any[] = [];
  /** Anthropic 协议的请求体（/v1/messages），与 OpenAI 兼容的分开记 */
  const anthropicBodies: any[] = [];
  const server: Server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    if (req.url?.includes("/v1/messages")) return anthropic(JSON.parse(Buffer.concat(chunks).toString() || "{}"), res);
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
      toolChoice: body.tool_choice,
    };
    const script = scripts.get(body.model);
    const reply: ScriptedReply = script ? script(input) : { text: "（没有脚本）" };
    if (reply.httpError) {
      if (reply.delayMs) await sleep(reply.delayMs);
      return void res.writeHead(reply.httpError, { "Content-Type": "application/json" }).end(JSON.stringify(reply.httpErrorBody ?? { error: { message: "scripted error", type: "invalid_request_error" } }));
    }
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    let gone = false;
    res.on("close", () => (gone = true));
    const chunk = (delta: unknown, finish: string | null = null) =>
      res.write(`data: ${JSON.stringify({ id: "chatcmpl-scripted", object: "chat.completion.chunk", created: 1, model: body.model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
    if (reply.waitFor) await reply.waitFor;
    if (reply.delayMs) await sleep(reply.delayMs);
    chunk({ role: "assistant" });
    if (reply.reasoning) chunk({ reasoning_content: reply.reasoning });
    if (reply.reasoningDelayMs) await sleep(reply.reasoningDelayMs);
    if ("calls" in reply) {
      if (reply.text) chunk({ content: reply.text });
      if (reply.callsDelayMs) await sleep(reply.callsDelayMs);
      for (const [index, c] of reply.calls.entries()) {
        const name = typeof c.name === "function" ? c.name(input.tools) : c.name;
        const args = typeof c.args === "string" ? c.args : JSON.stringify(c.args);
        if (!c.argsChunks || c.argsChunks < 2) {
          chunk({ tool_calls: [{ index, id: c.id, type: "function", function: { name, arguments: args } }] });
          continue;
        }
        const size = Math.ceil(args.length / c.argsChunks);
        for (let i = 0, n = 0; i < args.length && !gone; i += size, n++) {
          chunk({ tool_calls: [{ index, ...(i === 0 ? { id: c.id, type: "function" } : {}), function: { ...(i === 0 ? { name } : {}), arguments: args.slice(i, i + size) } }] });
          if (c.argsDelayMs) await sleep(c.argsDelayMs);
          if (c.pause && n + 1 === c.pause.after) await c.pause.until;
        }
      }
      chunk({}, reply.finishReason ?? "tool_calls");
    } else {
      chunk({ content: reply.text });
      for (const c of reply.chunks ?? []) {
        // 客户端已断开（例如调用方到时中止）：不再空等剩下的分片，免得计时器把测试进程拖住
        if (gone) break;
        await sleep(c.delayMs);
        chunk({ content: c.text });
      }
      chunk({}, reply.finishReason ?? "stop");
    }
    const cached = (reply.cacheRead ?? 0) + (reply.cacheWrite ?? 0);
    const promptTokens = (reply.usage ?? 5) + cached;
    const details = cached ? { prompt_tokens_details: { cached_tokens: reply.cacheRead ?? 0, cache_write_tokens: reply.cacheWrite ?? 0 } } : {};
    res.write(`data: ${JSON.stringify({ id: "chatcmpl-scripted", object: "chat.completion.chunk", created: 1, model: body.model, choices: [], usage: { prompt_tokens: promptTokens, completion_tokens: reply.outputTokens ?? 3, total_tokens: promptTokens + (reply.outputTokens ?? 3), ...details } })}\n\n`);
    res.end("data: [DONE]\n\n");
    reply.onEnd?.();
  });
  /** Anthropic 协议：同一份脚本，输入按 Anthropic 的消息形状换算；请求体先按真实服务的规则校验 */
  function anthropic(body: any, res: import("node:http").ServerResponse) {
    anthropicBodies.push(body);
    const err = anthropicHistoryError(body);
    if (err) {
      res.writeHead(400, { "Content-Type": "application/json" });
      return void res.end(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: err } }));
    }
    const messages: any[] = body.messages || [];
    const blocksOf = (m: any): any[] => (Array.isArray(m?.content) ? m.content : [{ type: "text", text: String(m?.content ?? "") }]);
    const lastUserIdx = (() => {
      for (let i = messages.length - 1; i >= 0; i--) if (messages[i].role === "user" && blocksOf(messages[i]).some((b) => b.type === "text")) return i;
      return -1;
    })();
    const toolDefs = body.tools || [];
    const input: ScriptInput = {
      lastUser: blocksOf(messages[lastUserIdx]).filter((b) => b.type === "text").map((b) => b.text).join(""),
      toolResults: messages
        .slice(lastUserIdx + 1)
        .flatMap((m) => blocksOf(m).filter((b) => b.type === "tool_result"))
        .map((b) => ({ id: b.tool_use_id, content: textOf(b.content) })),
      tools: toolDefs.map((t: any) => t.name),
      toolDefs,
      messages,
      system: Array.isArray(body.system) ? body.system.map((b: any) => b.text).join("") : String(body.system ?? ""),
      toolChoice: body.tool_choice,
    };
    const script = scripts.get(body.model);
    const reply: ScriptedReply = script ? script(input) : { text: "（没有脚本）" };
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const ev = (type: string, data: unknown) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...(data as object) })}\n\n`);
    ev("message_start", { message: { id: "msg_scripted", type: "message", role: "assistant", model: body.model, content: [], stop_reason: null, usage: { input_tokens: reply.usage ?? 5, output_tokens: 0, ...(reply.cacheRead || reply.cacheWrite ? { cache_read_input_tokens: reply.cacheRead ?? 0, cache_creation_input_tokens: reply.cacheWrite ?? 0 } : {}) } } });
    let index = 0;
    if ("calls" in reply) {
      for (const c of reply.calls) {
        const name = typeof c.name === "function" ? c.name(input.tools) : c.name;
        ev("content_block_start", { index, content_block: { type: "tool_use", id: c.id, name, input: {} } });
        ev("content_block_delta", { index, delta: { type: "input_json_delta", partial_json: typeof c.args === "string" ? c.args : JSON.stringify(c.args) } });
        ev("content_block_stop", { index });
        index++;
      }
      ev("message_delta", { delta: { stop_reason: "tool_use" }, usage: { output_tokens: 3 } });
    } else {
      ev("content_block_start", { index, content_block: { type: "text", text: "" } });
      ev("content_block_delta", { index, delta: { type: "text_delta", text: reply.text } });
      ev("content_block_stop", { index });
      ev("message_delta", { delta: { stop_reason: "end_turn" }, usage: { output_tokens: 3 } });
    }
    ev("message_stop", {});
    res.end();
  }
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const origin = `http://127.0.0.1:${(server.address() as any).port}`;
  const base = `${origin}/v1`;
  return {
    base,
    /** Anthropic 协议的连接地址（SDK 自己拼 /v1/messages） */
    anthropicBase: origin,
    bodies,
    anthropicBodies,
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
  // 与生产一致（server/index.ts 的 KEEP_ALIVE_TIMEOUT_MS 默认 65 秒）：服务端空闲连接比客户端（fetch 约 4 秒）活得久，
  // 由客户端先关；Node 默认 5 秒时，机器忙、两次请求之间隔了好几秒（例如中间跑子进程）会复用到刚被服务端关掉的连接，报 ECONNRESET
  app.keepAliveTimeout = 65_000;
  app.headersTimeout = 66_000;
  await new Promise<void>((r) => app.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(app.address() as any).port}`;
  let cookie = "";
  let workspace = "";
  /** as：换个登录态（addMember 的返回值），或多带几个请求头（例如 x-locale） */
  const request = async (path: string, method = "GET", body?: unknown, as?: { cookie?: string; headers?: Record<string, string> }) => {
    const r = await fetch(base + "/api" + path, {
      method,
      headers: { "content-type": "application/json", origin: base, cookie: as?.cookie ?? cookie, ...(workspace ? { "x-workspace-id": workspace } : {}), ...as?.headers },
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
  // 等条件，不数轮次：以前是 600 轮 × 20ms（约 12 秒加请求耗时），机器满载时运行本身慢几倍就会误报；
  // 现在条件一满足立刻返回，上限 WAIT_CAP_MS（tests/helpers/load.ts）只是兜底
  const waitRun = async (runId: string, done = (r: any) => !["running", "awaiting_approval"].includes(r.status), capMs = WAIT_CAP_MS) => {
    const deadline = Date.now() + capMs;
    let last: any;
    for (;;) {
      const r = await request("/runs/" + runId);
      if (r.status !== 200) throw new Error(r.text);
      if (done(r.body)) return r.body;
      last = r.body;
      if (Date.now() > deadline) throw new Error(`运行没有到达预期状态（${capMs}ms 内）：${last?.status}`);
      await new Promise((res) => setTimeout(res, 20));
    }
  };
  /** 加一个成员（邀请链接流程）：返回能传给 request(…, as) 的登录态 */
  const addMember = async (role: "member" | "editor" | "viewer" | "admin", label = role) => {
    const email = `${label}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@example.test`;
    const inv = await request("/members", "POST", { email, role });
    if (inv.status !== 200) throw new Error("邀请失败：" + inv.text);
    const token = String(inv.body.inviteUrl).split("/#/invite/")[1];
    const r = await fetch(base + `/api/invites/${token}/accept`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: base },
      body: JSON.stringify({ name: label, password: "test-only-password-928!" }),
    });
    if (r.status !== 200) throw new Error("接受邀请失败：" + (await r.text()));
    return { cookie: r.headers.get("set-cookie")!.split(";")[0] };
  };
  return {
    base,
    request,
    waitRun,
    addMember,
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
