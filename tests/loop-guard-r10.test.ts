/**
 * 运行保护（真实模型走查 10 严重 5，R10-2）：
 *   - 提醒之后有了进展（一整轮没有重复、没有失败），回到正常：后面偶尔一次重复不再直接进收尾轮（C 门店：提醒过一次后，
 *     隔了好几轮的一次复用把改名重建场景也拦了，整轮停在「Agent 一直在重复同样的调用」）；
 *   - 人做了决定（拒绝确认、回答提问）也算进展：拒绝后改了参数再调是正常的重试；
 *   - 同一个工具反复得到同样的错误（参数每次都不一样，键对不上「重复」）：提醒换做法，提醒后仍失败进收尾轮（A 会员积分 147 次退回没拦住）。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { setupTestDb, teardownTestDb, eventsOfRun, stopInflightRuns, findRow } from "./helpers/db.ts";
import { startApp, startScriptedModel, stripReminder, type ScriptInput } from "./helpers/scripted-model.ts";

await setupTestDb("loop-guard-r10");
const model = await startScriptedModel();
const app = await startApp();
const written: string[] = [];
const sink = createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    if (req.method === "POST") written.push(JSON.parse(body || "{}").text);
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ ok: true }));
  });
});
await new Promise<void>((r) => sink.listen(0, "127.0.0.1", r));
const sinkUrl = `http://127.0.0.1:${(sink.address() as { port: number }).port}/w`;
after(async () => {
  await stopInflightRuns();
  await app.close();
  await model.close();
  sink.close();
  await teardownTestDb();
});

const { LOOP_REMINDERS, FAIL_REMINDERS, NOTICE_REMIND, NOTICE_REMIND_FAIL, NOTICE_FINAL_LOOP } = await import("../server/engine/loop-guard.ts");

const created = async (kind: string, name: string, data: unknown, secret?: string) => {
  const r = await app.request("/resources", "POST", { kind, name, data, ...(secret ? { secret } : {}) });
  assert.equal(r.status, 201, r.text);
  return r.body;
};
const provider = await created("provider", "Scripted", { protocol: "openai", baseUrl: model.base, model: "lg10", contextWindow: 32000, maxRetries: 0 }, "k");
const calc = await created("tool", "计算器", {
  description: "计算器：两数运算",
  type: "builtin",
  builtin: "calculator",
  url: "",
  method: "POST",
  schema: { type: "object", properties: { a: { type: "number" }, b: { type: "number" }, operation: { type: "string" } }, required: ["a", "b", "operation"] },
  headers: {},
  approval: false,
  enabled: true,
});
const writer = await created("tool", "建档", {
  description: "建档：新建一份档案（要确认）",
  type: "http",
  url: sinkUrl,
  method: "POST",
  schema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
  headers: {},
  approval: true,
  enabled: true,
});
const clock = await created("tool", "现在几点", { description: "现在几点：返回当前时间", type: "builtin", builtin: "current_time", url: "", method: "POST", schema: { type: "object", properties: { note: { type: "string" } } }, headers: {}, approval: false, enabled: true });
const agent = await created("agent", "建档助手", { prompt: "你是助手", providerId: provider.id, model: "lg10", toolIds: [calc.id, writer.id, clock.id], memoryEnabled: false, status: "draft" });
const toolNamed = (i: ScriptInput, word: string) => i.toolDefs.find((d: any) => String(d.function?.description ?? "").includes(word))?.function?.name as string;
const isFinal = (i: ScriptInput) => i.toolChoice === "none";
let seq = 0;
const c = (i: ScriptInput, a: number, b = 2, operation = "add") => ({ id: `c${++seq}`, name: toolNamed(i, "计算器"), args: { a, b, operation } });
const w = (i: ScriptInput, text: string) => ({ id: `w${++seq}`, name: toolNamed(i, "建档"), args: { text } });
const notices = async (runId: string) => (await eventsOfRun(runId, "run_notice")).map((e) => JSON.parse(e.data).text as string);
const guardOf = async (runId: string) => {
  const r = await findRow<any>("runs", { id: runId });
  return r.guard ? JSON.parse(r.guard) : null;
};
const start = async (input: string) => {
  const s = await app.request("/sessions", "POST", { agentId: agent.id });
  const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input });
  assert.equal(r.status, 201, r.text);
  return { sessionId: s.body.id as string, runId: r.body.runId as string };
};
/** 按顺序处理确认：decide(第几个确认) 返回 { approved, reason } */
async function drive(runId: string, decide: (n: number) => { approved: boolean; reason?: string }) {
  let n = 0;
  for (let k = 0; k < 20; k++) {
    const run = await app.waitRun(runId, (x: any) => x.status !== "running" || x.status === "awaiting_approval");
    if (run.status !== "awaiting_approval") return run;
    for (const a of run.actions ?? []) {
      if (a.status !== "awaiting_approval") continue;
      const d = decide(n++);
      const r = await app.request(`/actions/${a.id}/decision`, "POST", d);
      assert.equal(r.status, 200, r.text);
    }
  }
  throw new Error("运行没结束");
}
const lastUserText = (body: any) => {
  const m = [...(body.messages as any[])].reverse().find((x) => x.role === "tool" || x.role === "user");
  return typeof m?.content === "string" ? m.content : (m?.content ?? []).map((b: any) => b.text ?? "").join("");
};

test("提醒之后一整轮有进展：回到正常，后面偶尔一次重复不进收尾轮", async () => {
  written.length = 0;
  let turn = 0;
  model.setScript("lg10", (i) => {
    if (isFinal(i)) return { text: "（收尾）" };
    if (!i.tools.length) return { text: "会话标题" };
    turn++;
    if (turn === 1) return { calls: [c(i, 1)] };
    if (turn === 2) return { calls: [c(i, 1)] }; // 同一批连续两轮 → 提醒
    if (turn === 3) return { calls: [c(i, 2)] }; // 有进展
    if (turn === 4) return { calls: [c(i, 3)] };
    if (turn === 5) return { calls: [c(i, 1), c(i, 4)] }; // 偶尔一次复用
    if (turn === 6) return { calls: [w(i, "门店活动")] };
    return { text: "建好了" };
  });
  const { runId } = await start("建一份档案");
  const done = await drive(runId, () => ({ approved: true }));
  assert.equal(done.status, "completed", done.error);
  assert.deepEqual(written, ["门店活动"], "建档照常执行，没被收尾轮拦下");
  const g = await guardOf(runId);
  assert.equal(g.reminded, true);
  assert.equal(g.wrapUp, undefined, JSON.stringify(g));
  assert.deepEqual(await notices(runId), [NOTICE_REMIND]);
});

test("人拒绝之后改了参数再调：正常的重试，不算重复、不进收尾轮", async () => {
  written.length = 0;
  let turn = 0;
  model.setScript("lg10", (i) => {
    if (isFinal(i)) return { text: "（收尾）" };
    if (!i.tools.length) return { text: "会话标题" };
    turn++;
    if (turn === 1) return { calls: [c(i, 1)] };
    if (turn === 2) return { calls: [c(i, 1)] }; // 提醒
    if (turn === 3) return { calls: [w(i, "门店活动"), c(i, 1)] }; // 用户拒绝：改名
    if (turn === 4) return { calls: [c(i, 1), w(i, "走查 10 · 门店活动")] };
    return { text: "建好了" };
  });
  const { runId } = await start("建一份档案");
  const done = await drive(runId, (n) => (n === 0 ? { approved: false, reason: "名字改成「走查 10 · 门店活动」，其他没问题" } : { approved: true }));
  assert.equal(done.status, "completed", done.error);
  assert.deepEqual(written, ["走查 10 · 门店活动"]);
  const g = await guardOf(runId);
  assert.equal(g.wrapUp, undefined, JSON.stringify(g));
});

test("同一个工具反复得到同样的错误（参数每次不同）：提醒换做法 → 提醒后仍失败进收尾轮，给出总结", async () => {
  let n = 0;
  const before = model.bodies.length;
  model.setScript("lg10", (i) => {
    if (isFinal(i)) return { text: "卡住了：分母一直是 0，需要你确认到店人数。" };
    return { calls: [c(i, ++n, 0, "divide")] };
  });
  const { runId } = await start("算单客成本");
  const done = await app.waitRun(runId);
  assert.equal(done.status, "completed", done.error);
  const g = await guardOf(runId);
  assert.equal(g.wrapUp, "loop", JSON.stringify(g));
  assert.equal(g.summarized, true);
  assert.ok(n <= 5, `失败 ${n} 次就该停下（不是一直退回）`);
  assert.deepEqual(await notices(runId), [NOTICE_REMIND_FAIL, NOTICE_FINAL_LOOP]);
  const reqs = model.bodies.slice(before).filter((b) => b.tools?.length);
  assert.ok(reqs.some((b) => lastUserText(b).includes(FAIL_REMINDERS.remind.zh)), "提醒换做法");
  assert.ok(reqs.some((b) => b.tool_choice === "none" && lastUserText(b).includes(FAIL_REMINDERS.final.zh)));
  assert.equal(stripReminder(FAIL_REMINDERS.remind.zh).includes("提醒："), false, "走查脚本的 stripReminder 去得掉");
  assert.ok(!LOOP_REMINDERS.remind.zh.includes("错误"));
});

test("失败之间夹着成功的别的调用、错误文字略有不同：同一个工具连续失败照样拦得住", async () => {
  let n = 0;
  model.setScript("lg10", (i) => {
    if (isFinal(i)) return { text: "停下了" };
    n++;
    // 交替两种错误（分母为 0 / 不支持的运算），中间夹一个成功的别的工具
    return { calls: [c(i, n, n % 2 ? 0 : 1, n % 2 ? "divide" : "pow"), { id: `t${++seq}`, name: toolNamed(i, "现在几点"), args: { note: String(n) } }] };
  });
  const { runId } = await start("再算一次");
  const done = await app.waitRun(runId);
  assert.equal(done.status, "completed", done.error);
  const g = await guardOf(runId);
  assert.equal(g.wrapUp, "loop", JSON.stringify(g));
  assert.ok(n <= 8, `失败 ${n} 次`);
});
