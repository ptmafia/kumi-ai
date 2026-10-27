/**
 * p2 打磨 3：恢复原样之后「又要暂停」——撤回成功的平台操作（拍板时 undo: delay、来源实现了 redo）回执上给「重新{动作}」，
 * 点了（界面先等 5 秒）调用 POST /decisions/receipts/:id/redo：来源按原来的做一次，回执回到「已执行」（又能恢复原样）。
 * 只有拍板的人、只有撤回过的、同一时间一次；来源出错时回执原样。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb } from "./helpers/db.ts";
import { startApp } from "./helpers/scripted-model.ts";
import { addMember } from "./helpers/apps.ts";
import { decisionText, dt, type DecisionItem } from "../shared/decisions.ts";

await setupTestDb("p2-decisions-redo");
const app = await startApp();
after(async () => {
  await app.close();
  await teardownTestDb();
});
const { repo } = await import("../server/db/data-source.ts");
const { Memberships } = await import("../server/db/entities.ts");
const { _setDecisionSourceForTests } = await import("../server/decisions/registry.ts");
const S = await import("../server/decisions/service.ts");
await import("../server/decisions/sources/index.ts");
type Ctx = import("../server/store.ts").Context;

const ws = app.workspace;
const owner: Ctx = { workspaceId: ws, userId: (await repo(Memberships).findOneByOrFail({ workspaceId: ws, role: "owner" })).userId, role: "owner" };
const other = await addMember(ws, "u_redo_other", "owner");
const zh = (x: unknown) => decisionText("zh", x as never);

let open = true;
const calls: string[] = [];
let redoFails = false;
const item: DecisionItem = {
  id: "rule_action:g1",
  kind: "rule_action",
  urgency: "blocking",
  title: dt("暂停 2 个"),
  blocker: dt("自动规则准备好的"),
  since: 1,
  score: 90,
  actions: [{ id: "approve", label: dt("暂停这 2 个"), undo: "delay" }],
};
_setDecisionSourceForTests("rule_action", null);
_setDecisionSourceForTests("rule_action", {
  kind: "rule_action",
  async list() {
    return open ? [item] : [];
  },
  async decide() {
    open = false;
    calls.push("decide");
    return { done: dt("已暂停「A」「B」"), revert: { label: dt("恢复广告活动"), data: { ids: ["a", "b"] } }, redo: { label: dt("重新暂停广告活动") } };
  },
  async revert(_ctx, { data }) {
    calls.push(`revert:${JSON.stringify(data)}`);
    return { done: dt("已恢复「A」「B」") };
  },
  async redo(_ctx, { data }) {
    if (redoFails) throw Object.assign(new Error("平台没响应"), { status: 502 });
    calls.push(`redo:${JSON.stringify(data)}`);
    return { done: dt("已重新暂停「A」「B」"), revert: { label: dt("恢复广告活动"), data: { ids: ["a", "b"], again: true } } };
  },
});

test("拍板 → 恢复原样 → 回执给「重新暂停」→ 重新做 → 回执回到已执行、又能恢复原样", async () => {
  const done = await S.decide(owner, item.id, "approve", undefined, { now: 10 });
  assert.equal(done.redoLabel, undefined, "还没撤回时不给重新做");
  const back = await S.revertDecision(owner, done.id, { now: 20 });
  assert.equal(zh(back.redoLabel), "重新暂停广告活动");
  assert.equal(back.redoDelay, true, "平台操作：重新做也先等 5 秒");
  const listed = (await S.listDecisions(owner, { now: 21 })).handled.find((r) => r.id === done.id)!;
  assert.equal(zh(listed.redoLabel), "重新暂停广告活动", "今天处理过的列表里也有");

  // 别人的回执：找不到
  await assert.rejects(S.redoDecision(other, done.id, { now: 22 }), /找不到这次处理记录/);
  const again = await S.redoDecision(owner, done.id, { now: 30 });
  assert.equal(zh(again.done), "已重新暂停「A」「B」");
  assert.equal(again.revertedAt, undefined);
  assert.equal(zh(again.revertLabel), "恢复广告活动");
  assert.equal(again.redoLabel, undefined);
  assert.deepEqual(calls, ["decide", 'revert:{"ids":["a","b"]}', 'redo:{"ids":["a","b"]}']);
  // 没撤回的不能重新做
  await assert.rejects(S.redoDecision(owner, done.id, { now: 31 }), (e: any) => e.status === 409);
  // 再恢复一次，用的是重新做之后的数据；之后还能再重新做
  const back2 = await S.revertDecision(owner, done.id, { now: 40 });
  assert.equal(calls.at(-1), 'revert:{"ids":["a","b"],"again":true}');
  assert.equal(zh(back2.redoLabel), "重新暂停广告活动");
});

test("重新做失败：回执原样（仍是撤回过的、还能再点）；两次同时点只做一次", async () => {
  open = true;
  const done = await S.decide(owner, item.id, "approve", undefined, { now: 100 });
  await S.revertDecision(owner, done.id, { now: 110 });
  redoFails = true;
  await assert.rejects(S.redoDecision(owner, done.id, { now: 120 }), /平台没响应/);
  const after1 = (await S.listDecisions(owner, { now: 121 })).handled.find((r) => r.id === done.id)!;
  assert.ok(after1.revertedAt, "仍是撤回过的");
  assert.equal(zh(after1.redoLabel), "重新暂停广告活动");
  redoFails = false;
  const n = calls.length;
  const both = await Promise.allSettled([S.redoDecision(owner, done.id, { now: 130 }), S.redoDecision(owner, done.id, { now: 130 })]);
  assert.equal(both.filter((x) => x.status === "fulfilled").length, 1);
  assert.equal(calls.length, n + 1, "只做了一次");
});

test("HTTP：POST /decisions/receipts/:id/redo", async () => {
  open = true;
  const r = await app.request("/decisions/decide", "POST", { itemId: item.id, actionId: "approve" });
  assert.equal(r.status, 200, r.text);
  assert.equal((await app.request(`/decisions/receipts/${r.body.id}/revert`, "POST", {})).status, 200);
  const x = await app.request(`/decisions/receipts/${r.body.id}/redo`, "POST", {});
  assert.equal(x.status, 200, x.text);
  assert.equal(zh(x.body.done), "已重新暂停「A」「B」");
});

test("复核 M4：重新做进行中，旧的「恢复原样」按钮（另一个标签页）点不进来", async () => {
  open = true;
  const done = await S.decide(owner, item.id, "approve", undefined, { now: 200 });
  await S.revertDecision(owner, done.id, { now: 210 });
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const src = (await import("../server/decisions/registry.ts")).decisionSource("rule_action")!;
  const orig = src.redo!;
  src.redo = async (c, req) => {
    await gate;
    return orig(c, req);
  };
  const redo = S.redoDecision(owner, done.id, { now: 220 });
  await new Promise((r) => setTimeout(r, 30));
  await assert.rejects(S.revertDecision(owner, done.id, { now: 221 }), (e: any) => e.status === 409, "重新做还没完，不能同时恢复");
  release();
  await redo;
  src.redo = orig;
});

test("复核二轮 M1：重新做进行中别处看到的仍是上一句（不是空行）；进程中途挂掉、标记过了 5 分钟，回执回到能重新做", async () => {
  open = true;
  const done = await S.decide(owner, item.id, "approve", undefined, { now: 300 });
  await S.revertDecision(owner, done.id, { now: 310 });
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const src = (await import("../server/decisions/registry.ts")).decisionSource("rule_action")!;
  const orig = src.redo!;
  src.redo = async (c, req) => {
    await gate;
    return orig(c, req);
  };
  const redo = S.redoDecision(owner, done.id, { now: 320 });
  await new Promise((r) => setTimeout(r, 30));
  const mid = (await S.listDecisions(owner, { now: 321 })).handled.find((r) => r.id === done.id)!;
  assert.equal(zh(mid.result?.text), "已恢复「A」「B」", "进行中显示上一句");
  assert.equal(mid.redoLabel, undefined, "进行中不给重新做");
  release();
  await redo;
  src.redo = orig;
  // 模拟挂掉：标记留在库里、早于 5 分钟
  await S.revertDecision(owner, done.id, { now: 330 });
  const { DecisionReceipts } = await import("../server/db/entities.ts");
  const row = await repo(DecisionReceipts).findOneByOrFail({ id: done.id });
  await repo(DecisionReceipts).update({ id: done.id }, { result: JSON.stringify({ state: "redoing", at: Date.now() - 6 * 60_000, prev: row.result }) });
  const stale = (await S.listDecisions(owner, { now: 340 })).handled.find((r) => r.id === done.id)!;
  assert.equal(zh(stale.result?.text), "已恢复「A」「B」");
  assert.equal(zh(stale.redoLabel), "重新暂停广告活动", "过了 5 分钟的标记当作没做完：能再点");
  const again = await S.redoDecision(owner, done.id, { now: 350 });
  assert.equal(zh(again.done), "已重新暂停「A」「B」");
});
