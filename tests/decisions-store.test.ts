/**
 * 「等你处理」前端仓（src/features/decisions/store.ts）：复核 #5 / #6 的两个问题——
 *   - 刷新还在路上时又拍了一件：那次结果是拍板之前读的，拍过的那件不能「复活」，回来后再取一次；
 *   - 换了工作空间（不整页刷新）：上一个空间的清单与回执清掉，不画在新空间里。
 * 用假的 fetch，不起服务。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { dt, type DecisionDesk, type DecisionItem } from "../shared/decisions.ts";

type Res = { status: number; body: unknown };
const queue: { match: RegExp; res: () => Promise<Res> }[] = [];
const calls: string[] = [];
(globalThis as any).fetch = async (url: string, init?: { method?: string }) => {
  calls.push(`${init?.method ?? "GET"} ${url}`);
  const i = queue.findIndex((q) => q.match.test(`${init?.method ?? "GET"} ${url}`));
  if (i < 0) throw new Error("没有准备回应：" + url);
  const r = await queue.splice(i, 1)[0].res();
  return new Response(JSON.stringify(r.body), { status: r.status, headers: { "content-type": "application/json" } });
};
(globalThis as any).requestAnimationFrame ??= (f: () => void) => setTimeout(f, 0);
const api = await import("../src/api.ts");
const S = await import("../src/features/decisions/store.ts");

const item = (id: string): DecisionItem => ({ id, kind: "approval", urgency: "blocking", title: dt(id), blocker: dt("x"), since: 1, score: 50, actions: [{ id: "reject", label: dt("拒绝"), undo: "none" }] });
const desk = (ids: string[], at: number): DecisionDesk => ({ items: ids.map(item), gaps: [], handled: [], at });
let release: (() => void) | null = null;

test("刷新还在路上时拍了一件：结果是拍板之前读的，这件不复活，回来后再取一次", async () => {
  api.setWorkspace("ws_a");
  S._resetDecisionsForTests();
  queue.push({ match: /GET \/api\/decisions$/, res: async () => ({ status: 200, body: desk(["approval:b", "approval:c"], 100) }) });
  await S.refreshDecisions();
  // 一个慢的刷新（读于 t=150，拍板发生在 t=200 之后才回来）
  queue.push({ match: /GET \/api\/decisions$/, res: () => new Promise<Res>((r) => (release = () => r({ status: 200, body: desk(["approval:b", "approval:c"], 150) }))) });
  const slow = S.refreshDecisions();
  queue.push({ match: /POST \/api\/decisions\/decide$/, res: async () => ({ status: 200, body: { id: "dr1", itemId: "approval:c", kind: "approval", actionId: "reject", title: dt("c"), done: dt("已拒绝"), by: "u", at: 200 } }) });
  queue.push({ match: /GET \/api\/decisions$/, res: async () => ({ status: 200, body: desk(["approval:b"], 300) }) });
  await S.actOn(item("approval:c"), item("approval:c").actions[0]);
  release!();
  await slow;
  assert.ok(S.decisionsState().done["approval:c"], "拍过的 c 还留着回执（没被旧清单当成撤回）");
  assert.ok(S.hiddenIds(S.decisionsState()).has("approval:c"));
  // 回来之后又取了一次
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(calls.filter((c) => c === "GET /api/decisions").length, 3);
  assert.deepEqual(
    S.decisionsState().desk!.items.map((x) => x.id),
    ["approval:b"],
  );
});

test("换了工作空间：上一个空间的清单与回执清掉，取的是新空间的", async () => {
  assert.ok(S.decisionsState().desk);
  api.setWorkspace("ws_b");
  queue.push({ match: /GET \/api\/decisions$/, res: async () => ({ status: 200, body: desk(["approval:z"], 400) }) });
  const p = S.refreshDecisions();
  assert.equal(S.decisionsState().desk, null, "换过去马上清掉，不画上一个空间的");
  assert.deepEqual(S.decisionsState().done, {});
  await p;
  assert.deepEqual(
    S.decisionsState().desk!.items.map((x) => x.id),
    ["approval:z"],
  );
});

test("等 5 秒时换了工作空间：倒计时与每秒刷新都停掉，不在新空间里执行（复核 N1 / N2）", async () => {
  api.setWorkspace("ws_c");
  S._resetDecisionsForTests();
  queue.push({ match: /GET \/api\/decisions$/, res: async () => ({ status: 200, body: desk(["approval:p"], 500) }) });
  await S.refreshDecisions();
  const it = { ...item("approval:p"), actions: [{ id: "approve", label: dt("允许执行"), undo: "delay" as const }] };
  await S.actOn(it, it.actions[0]);
  assert.deepEqual(S._timersForTests(), { timers: 1, ticks: 1 });
  api.setWorkspace("ws_d");
  queue.push({ match: /GET \/api\/decisions$/, res: async () => ({ status: 200, body: desk([], 600) }) });
  await S.refreshDecisions();
  assert.deepEqual(S._timersForTests(), { timers: 0, ticks: 0 });
  const before = calls.length;
  await new Promise((r) => setTimeout(r, 5300));
  assert.ok(!calls.slice(before).some((c) => c.includes("/decisions/decide")), "没有在新空间里拍板");
});
