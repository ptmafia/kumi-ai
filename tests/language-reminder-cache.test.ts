/**
 * 性能修复（报告 2026-10-13 §2 提示缓存）：Anthropic 请求体里回复语言提醒挪出工具结果、单独成块放到请求末尾，缓存断点留在它前面
 * （server/engine/language-reminder.ts moveReminderToTail，kumi-run.ts 的 onPayload 用）。不用数据库。
 */
import { test } from "node:test";
import assert from "node:assert/strict";

const { moveReminderToTail, appendToLastMessage, LANGUAGE_REMINDERS } = await import("../server/engine/language-reminder.ts");
const { streamSimple: anthropicStreamSimple } = await import("@earendil-works/pi-ai/api/anthropic-messages");

const R = LANGUAGE_REMINDERS.zh;
const cc = { type: "ephemeral" };

test("工具结果（文字拼成字符串）末尾的提醒：挪成与 tool_result 平级的末尾 text 块，断点留在 tool_result 上", () => {
  const payload: any = {
    model: "m",
    messages: [
      { role: "user", content: [{ type: "text", text: "查一下" }] },
      { role: "assistant", content: [{ type: "tool_use", id: "t1", name: "x", input: {} }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "结果\n" + R, cache_control: cc }] },
    ],
  };
  const out = moveReminderToTail(payload);
  assert.deepEqual(out.messages[2].content, [
    { type: "tool_result", tool_use_id: "t1", content: "结果", cache_control: cc },
    { type: "text", text: R },
  ]);
  assert.deepEqual(out.messages.slice(0, 2), payload.messages.slice(0, 2), "前面的消息不动");
  assert.equal(payload.messages[2].content[0].content, "结果\n" + R, "不改原对象");
});

test("inline-tools：最后是加载工具的系统消息时，提醒放到它的末尾（tool_addition 之后），tool_result 不带提醒", () => {
  const payload: any = {
    messages: [
      { role: "user", content: [{ type: "text", text: "加载" }] },
      { role: "assistant", content: [{ type: "tool_use", id: "t1", name: "load_mcp_tools", input: {} }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "已加载\n" + R }] },
      { role: "system", content: [{ type: "tool_addition", tool: { type: "tool_definition", definition: { name: "a" } }, cache_control: cc }] },
    ],
  };
  const out = moveReminderToTail(payload);
  assert.deepEqual(out.messages[2].content, [{ type: "tool_result", tool_use_id: "t1", content: "已加载" }]);
  assert.deepEqual(out.messages[3].content.at(-1), { type: "text", text: R });
  assert.deepEqual(out.messages[3].content[0].cache_control, cc, "断点留在 tool_addition 上");
});

test("用户消息末尾单独成块的提醒：留在末尾，断点挪到用户的话上；没有提醒时原样返回", () => {
  const payload = { messages: [{ role: "user", content: [{ type: "text", text: "你好" }, { type: "text", text: R, cache_control: cc }] }] };
  const out = moveReminderToTail(payload);
  assert.deepEqual(out.messages[0].content, [{ type: "text", text: "你好", cache_control: cc }, { type: "text", text: R }]);
  const plain = { messages: [{ role: "user", content: [{ type: "text", text: "你好", cache_control: cc }] }] };
  assert.equal(moveReminderToTail(plain), plain);
  const other = { foo: 1 };
  assert.equal(moveReminderToTail(other), other, "不是 Anthropic 形状：原样");
});

test("经 pi-ai 的 Anthropic 转换：下一次请求里提醒之前的部分逐块相同（缓存前缀保住）", async () => {
  const bodies: any[] = [];
  const fakeFetch = async (_url: unknown, init?: { body?: unknown }) => {
    bodies.push(JSON.parse(String(init?.body)));
    const ev = (t: string, d: object) => `event: ${t}\ndata: ${JSON.stringify({ type: t, ...d })}\n\n`;
    const sse =
      ev("message_start", { message: { id: "m", type: "message", role: "assistant", model: "claude-x", content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } } }) +
      ev("content_block_start", { index: 0, content_block: { type: "text", text: "" } }) +
      ev("content_block_delta", { index: 0, delta: { type: "text_delta", text: "好" } }) +
      ev("content_block_stop", { index: 0 }) +
      ev("message_delta", { delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1 } }) +
      ev("message_stop", {});
    return new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } });
  };
  const model = { id: "claude-x", name: "c", api: "anthropic-messages", provider: "anthropic", baseUrl: "https://api.example.test", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 100000, maxTokens: 1000 };
  const call = async (messages: any[]) => {
    const s = anthropicStreamSimple(model as never, { systemPrompt: "你是助手", messages } as never, { apiKey: "k", fetch: fakeFetch as never, onPayload: (p: unknown) => moveReminderToTail(p) } as never);
    await s.result();
  };
  const u = { role: "user", content: [{ type: "text", text: "查一下" }], timestamp: 1 };
  const a = { role: "assistant", content: [{ type: "toolCall", id: "t1", name: "x", arguments: {} }], api: "anthropic-messages", provider: "anthropic", model: "claude-x", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: "toolUse", timestamp: 2 };
  const r = { role: "toolResult", toolCallId: "t1", toolName: "x", content: [{ type: "text", text: "结果" }], isError: false, timestamp: 3 };
  const a2 = { ...a, content: [{ type: "text", text: "查好了" }], stopReason: "stop", timestamp: 4 };
  const u2 = { role: "user", content: [{ type: "text", text: "再查" }], timestamp: 5 };
  await call(appendToLastMessage([u, a, r] as any[], R));
  await call(appendToLastMessage([u, a, r, a2, u2] as any[], R));
  const strip = (o: unknown) => JSON.stringify(o, (k, v) => (k === "cache_control" ? undefined : v));
  const [b1, b2] = bodies;
  const last1 = b1.messages.at(-1);
  assert.equal(last1.content.at(-1).text, R, "提醒在请求最末尾");
  assert.ok(!strip(last1.content[0]).includes(R), "tool_result 里没有提醒");
  assert.ok(last1.content[0].cache_control, "断点在 tool_result 上");
  // 第二次请求：第一次请求里提醒之前的每个块都原样出现在同一位置
  const blocks = (b: any) => b.messages.flatMap((m: any) => (Array.isArray(m.content) ? m.content : [{ type: "text", text: m.content }]).map((x: any) => m.role + strip(x)));
  const p1 = blocks(b1).slice(0, -1);
  assert.deepEqual(blocks(b2).slice(0, p1.length), p1);
});
