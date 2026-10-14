/**
 * provider 层计量（server/engine/durable/generation-params.ts）的幂等键与归属（计费审查 I-1 / I-2 / M-1 / M-2 / M-3）：
 *   I-1 幂等键取「记录里已定的上下文」的稳定哈希：同一运行两次压缩都计；压缩后条数回落到早先值的请求照常计；
 *       崩溃重放同一请求（只差时间戳、系统提示词里的日期、末尾逐次加的提醒 / 界面状态）只算一个键；
 *   I-2 / M-3 meter 在请求开始时取快照：运行收尾（登记删掉）后才返回的后台压缩照样记、记在原发起人和原 runId 名下；
 *       跨运行返回的不记到新运行头上；
 *   M-1 收尾轮（wrapUp）只放行一次积分闸，之后的请求照常过闸；
 *   M-2 只给 stop / toolUse / length 的响应发幂等键（aborted / error 不发）。
 * 纯 provider 层：假模型 + 假计量 / 积分闸，不连库（sqlite / pg 结果相同）。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { AssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { GenerationParamsRegistry, withGenerationParams, meterKeyFor, type MeterSink, type SessionMeter } from "../server/engine/durable/generation-params.ts";

const MODEL = { api: "openai-completions", provider: "kumi", id: "deepseek-flash" };
const SUMMARIZE_SYSTEM = "You are a context summarization assistant. Your task is to read a conversation between a user and an AI assistant, then produce a structured summary following the exact format specified.";

type Row = Parameters<MeterSink>[0];
function harness(o: { gate?: () => Promise<string | undefined> } = {}) {
  const rows: Row[] = [];
  const keys = new Set<string>();
  const sink: MeterSink = async (m) => {
    rows.push(m);
    if (m.meterKey) {
      if (keys.has(m.meterKey)) return { credits: 0, out: false };
      keys.add(m.meterKey);
    }
    return { credits: 1, out: false };
  };
  const reg = new GenerationParamsRegistry({ meter: sink, ...(o.gate ? { gate: async () => o.gate!() } : {}) });
  const held: (() => void)[] = [];
  let stopReason: AssistantMessage["stopReason"] = "stop";
  const requests: unknown[] = [];
  const fn = (_model: unknown, context: unknown) => {
    requests.push(context);
    const s = new AssistantMessageEventStream();
    const reason = stopReason;
    const finish = () => {
      const msg: AssistantMessage = {
        role: "assistant",
        content: [{ type: "text", text: "ok" }],
        api: "openai-completions" as never,
        provider: "kumi",
        model: "deepseek-flash",
        usage: { input: 100, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 110, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
        stopReason: reason,
        timestamp: Date.now(),
      };
      if (reason === "error" || reason === "aborted") s.push({ type: "error", reason, error: msg });
      else s.push({ type: "done", reason: reason as "stop" | "length" | "toolUse", message: msg });
      s.end();
    };
    if (hold) held.push(finish);
    else queueMicrotask(finish);
    return s;
  };
  let hold = false;
  const wrapped = (managed = false) => withGenerationParams(fn as never, reg, { managed }) as (m: unknown, c: unknown, o?: unknown) => AssistantMessageEventStream;
  return {
    rows,
    reg,
    requests,
    call: (sid: string, context: unknown, managed = false) => wrapped(managed)(MODEL, context, { sessionId: sid }).result(),
    start: (sid: string, context: unknown) => {
      hold = true;
      const r = wrapped(false)(MODEL, context, { sessionId: sid }).result();
      hold = false;
      return r;
    },
    flush: () => {
      for (const f of held.splice(0)) f();
    },
    setStop: (r: AssistantMessage["stopReason"]) => void (stopReason = r),
  };
}

const meterOf = (runId: string, userId = "u1"): SessionMeter => ({ workspaceId: "ws", userId, source: "conversation", runId });
const user = (text: string, ts = 1) => ({ role: "user", content: [{ type: "text", text }], timestamp: ts });
const asst = (text: string, ts = 1) => ({ role: "assistant", content: [{ type: "text", text }], timestamp: ts, usage: {}, stopReason: "stop" });
const tool = (id: string, text: string) => ({ role: "toolResult", toolCallId: id, toolName: "t", content: [{ type: "text", text }], isError: false, timestamp: 1 });
const sys = (text: string) => ({ role: "system", content: text, timestamp: 1 });
const compaction = (transcript: string) => ({ messages: [sys(SUMMARIZE_SYSTEM), user(`<conversation>\n${transcript}\n</conversation>\n\nThe messages above ...`, Date.now())] });

test("I-1：同一运行两次压缩都计量（压缩请求恒为 [system, user] 也不撞键），键带 cmp: 前缀", async () => {
  const h = harness();
  h.reg.set("sid", { meter: meterOf("run_c") });
  await h.call("sid", compaction("[User]: 第一段"));
  await h.call("sid", compaction("[User]: 第一段\n[Assistant]: 第二段"));
  await h.reg.idle();
  const keys = h.rows.map((r) => r.meterKey);
  assert.equal(keys.length, 2);
  assert.equal(new Set(keys).size, 2, JSON.stringify(keys));
  for (const k of keys) assert.match(String(k), /^run_c:sid:cmp:[0-9a-f]+$/);
});

test("I-1：压缩后条数回落到早先值的请求照常计量（与早先那次的键不同）", async () => {
  const h = harness();
  h.reg.set("sid", { meter: meterOf("run_n") });
  const early = { messages: [sys("s"), user("问题"), asst("调工具"), tool("c1", "结果 1")] };
  const afterCompaction = { messages: [sys("s"), user("<summary>前情</summary>"), asst("调工具 9"), tool("c9", "结果 9")] };
  assert.equal(early.messages.length, afterCompaction.messages.length);
  await h.call("sid", early);
  await h.call("sid", afterCompaction);
  await h.reg.idle();
  const keys = h.rows.map((r) => r.meterKey);
  assert.equal(new Set(keys).size, 2, JSON.stringify(keys));
});

test("I-1：崩溃重放同一请求——时间戳、系统提示词（日期）、末尾逐次加的提醒 / 界面状态不同，仍是同一个键", () => {
  const recorded = [user("问题"), asst("调工具"), tool("c1", "结果 1")];
  const first = { messages: [sys("今天是 2026-10-14"), ...recorded.slice(0, 2), { ...recorded[2], content: [{ type: "text", text: "结果 1" }, { type: "text", text: "请用中文回答" }] }, user("界面：订单页", 111)] };
  const replay = { messages: [sys("今天是 2026-10-15"), ...recorded.slice(0, 2).map((m) => ({ ...m, timestamp: 999 })), recorded[2], user("界面：首页", 222)] };
  assert.equal(meterKeyFor("run_r", "sid", first), meterKeyFor("run_r", "sid", replay));
  // 下一轮（多了一条回答）是另一个键
  const next = { messages: [...replay.messages.slice(0, -1), asst("答完了")] };
  assert.notEqual(meterKeyFor("run_r", "sid", next), meterKeyFor("run_r", "sid", replay));
  // 压缩请求重放（同一摘要范围，时间戳不同）同一个键
  assert.equal(meterKeyFor("run_r", "sid", compaction("[User]: a")), meterKeyFor("run_r", "sid", compaction("[User]: a")));
});

test("I-1：同一请求经 provider 层重放两次只得同一个键（计量层只记一次）", async () => {
  const h = harness();
  h.reg.set("sid", { meter: meterOf("run_rp") });
  const ctx = { messages: [sys("s"), user("q"), asst("a"), tool("c1", "r")] };
  await h.call("sid", ctx);
  await h.call("sid", { messages: [sys("s2"), ...ctx.messages.slice(1), user("界面", 5)] });
  await h.reg.idle();
  assert.equal(h.rows.length, 2);
  assert.equal(h.rows[0].meterKey, h.rows[1].meterKey);
});

test("I-2：运行收尾（登记删掉）后才返回的后台压缩照样记一行，记在原发起人与原 runId 名下", async () => {
  const h = harness();
  h.reg.set("sid", { meter: meterOf("run_a", "u_a") });
  const pending = h.start("sid", compaction("[User]: 很长"));
  h.reg.delete("sid"); // 运行收尾 cleanup
  h.flush();
  await pending;
  await h.reg.settled("sid");
  await h.reg.idle();
  assert.equal(h.rows.length, 1, "收尾后返回的压缩照样计量");
  assert.equal(h.rows[0].meter.runId, "run_a");
  assert.equal(h.rows[0].meter.userId, "u_a");
});

test("M-3：上一运行发起、下一运行期间返回的请求记在发起它的运行名下（不记到新运行头上）", async () => {
  const h = harness();
  const metered: string[] = [];
  h.reg.set("sid", { meter: { ...meterOf("run_a", "u_a"), onMetered: () => void metered.push("run_a") } });
  const pending = h.start("sid", compaction("[User]: 背景压缩"));
  h.reg.set("sid", { meter: { ...meterOf("run_b", "u_b"), onMetered: () => void metered.push("run_b") } });
  h.flush();
  await pending;
  await h.reg.idle();
  assert.equal(h.rows.length, 1);
  assert.equal(h.rows[0].meter.runId, "run_a");
  assert.equal(h.rows[0].meter.userId, "u_a");
  assert.match(String(h.rows[0].meterKey), /^run_a:/);
  assert.deepEqual(metered, ["run_a"], "积分累计到发起它的运行");
});

test("M-1：收尾轮只放行一次积分闸，之后的请求照常过闸", async () => {
  let asked = 0;
  const h = harness({ gate: async () => (asked++, "积分不足") });
  h.reg.set("sid", { meter: meterOf("run_w"), wrapUp: true });
  const a = await h.call("sid", { messages: [user("q")] }, true);
  assert.equal(a.stopReason, "stop", "收尾轮不过闸，照常发");
  assert.equal(asked, 0);
  const b = await h.call("sid", { messages: [user("q"), asst("a"), user("再来")] }, true);
  assert.equal(b.stopReason, "error", "收尾轮之后的请求照常过闸、被拦下");
  assert.equal(asked, 1);
  assert.equal(b.errorMessage, "积分不足");
  // 新的一次运行重新登记：收尾轮额度重新给一次
  h.reg.set("sid", { meter: meterOf("run_w2"), wrapUp: true });
  const c = await h.call("sid", { messages: [user("q2")] }, true);
  assert.equal(c.stopReason, "stop");
});

test("M-2：只给 stop / toolUse / length 的响应发幂等键，aborted 与 error 不发", async () => {
  const h = harness();
  h.reg.set("sid", { meter: meterOf("run_s") });
  const reasons = ["stop", "toolUse", "length", "aborted", "error"] as const;
  for (const [i, r] of reasons.entries()) {
    h.setStop(r);
    await h.call("sid", { messages: [user("q"), asst(`a${i}`)] });
    await h.reg.idle();
  }
  const byReason = Object.fromEntries(h.rows.map((row, i) => [reasons[i], row.meterKey]));
  assert.equal(h.rows.length, 5, "带用量的都记");
  for (const r of ["stop", "toolUse", "length"]) assert.ok(byReason[r], `${r} 有键`);
  for (const r of ["aborted", "error"]) assert.equal(byReason[r], undefined, `${r} 不发键`);
});
