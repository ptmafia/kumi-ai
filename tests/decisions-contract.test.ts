/**
 * 「等你处理」共用契约（shared/decisions.ts、server/decisions/registry.ts + service.ts；docs/superpowers/specs/2026-10-26-decision-contract.md）：
 *   - 纯函数：合格校验（有空再看必须有推荐和理由、推荐指向的按钮要在、只留一个主按钮）、排序（卡着在前、在花钱的在前）、侧栏数字与首页一行；
 *   - 服务：用假来源走一遍注册 → 列出 → 拍板（要写一句的、已经不在清单里的、两人各自的回执）→ 撤回（只能撤一次、只能撤自己的）→ 先不（明天才回来，撤销马上回来）
 *     → 来源补写结果 → 一类出错只记 gap；HTTP 三个接口通。
 * sqlite / pg 都跑。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb } from "./helpers/db.ts";
import { startApp } from "./helpers/scripted-model.ts";
import { addMember } from "./helpers/apps.ts";
import { decisionBadge, decisionSummary, decisionText, dt, normalizeDecisionItem, rankDecisions, type DecisionItem } from "../shared/decisions.ts";

await setupTestDb("decisions-contract");
const app = await startApp();
after(async () => {
  await app.close();
  await teardownTestDb();
});
const { repo } = await import("../server/db/data-source.ts");
const { Memberships } = await import("../server/db/entities.ts");
const { _setDecisionSourceForTests, registerDecisionSource } = await import("../server/decisions/registry.ts");
const S = await import("../server/decisions/service.ts");
// 先加载真实来源，再用假来源替换要测的两类（不然真实来源晚加载时会和假来源撞「注册两次」）
await import("../server/decisions/sources/index.ts");
type Ctx = import("../server/store.ts").Context;

const ws = app.workspace;
const owner: Ctx = { workspaceId: ws, userId: (await repo(Memberships).findOneByOrFail({ workspaceId: ws, role: "owner" })).userId, role: "owner" };
const member = await addMember(ws, "u_dc_member", "member");

const item = (o: Partial<DecisionItem> & Pick<DecisionItem, "id" | "kind">): DecisionItem => ({
  urgency: "blocking",
  title: dt("「{name}」要你定", { name: o.id }),
  blocker: dt("卡在这里"),
  since: 1000,
  score: 50,
  actions: [{ id: "go", label: dt("去做"), undo: "revert" }],
  ...o,
});

test("合格校验：有空再看没有推荐不收；推荐指向不存在的按钮不收；主按钮就是推荐的那个", () => {
  assert.equal(normalizeDecisionItem(item({ id: "learned:1", kind: "learned", urgency: "later" })), null);
  assert.equal(normalizeDecisionItem(item({ id: "learned:1", kind: "learned", urgency: "later", recommendation: { text: dt("记下"), reason: dt("理由"), actionId: "nope" } })), null);
  assert.equal(normalizeDecisionItem(item({ id: "approval:1", kind: "learned" })), null, "id 前缀要和类一致");
  const ok = normalizeDecisionItem(
    item({
      id: "approval:1",
      kind: "approval",
      actions: [
        { id: "a", label: dt("A"), undo: "delay", primary: true },
        { id: "b", label: dt("B"), undo: "none" },
      ],
      recommendation: { text: dt("推荐 B"), reason: dt("因为"), actionId: "b" },
    }),
  )!;
  assert.deepEqual(
    ok.actions.map((a) => [a.id, !!a.primary]),
    [
      ["a", false],
      ["b", true],
    ],
  );
  assert.equal(normalizeDecisionItem(item({ id: "approval:2", kind: "approval", actions: [] })), null);
});

test("排序：卡着在前；同组在花钱的在前，再按分数、等得久；侧栏只数卡着的，有卡着的类取不到时加「+」；首页一行", () => {
  const xs = rankDecisions([
    item({ id: "learned:l", kind: "learned", urgency: "later", score: 99, recommendation: { text: dt("x"), reason: dt("y"), actionId: "go" } }),
    item({ id: "review:r", kind: "review", score: 90 }),
    item({ id: "approval:old", kind: "approval", score: 60, since: 1 }),
    item({ id: "approval:new", kind: "approval", score: 60, since: 5 }),
    item({ id: "rule_action:hot", kind: "rule_action", score: 10, hot: dt("还在花钱") }),
  ]);
  assert.deepEqual(
    xs.map((x) => x.id),
    ["rule_action:hot", "review:r", "approval:old", "approval:new", "learned:l"],
  );
  assert.deepEqual(decisionBadge({ items: xs, gaps: [] }), { count: 4, plus: false });
  assert.deepEqual(decisionBadge({ items: xs, gaps: [{ kind: "learned" }] }), { count: 4, plus: false }, "不急的类取不到不影响侧栏数字");
  assert.deepEqual(decisionBadge({ items: xs, gaps: [{ kind: "review" }] }), { count: 4, plus: true });
  const s = decisionSummary({ items: xs });
  assert.equal(s.state, "blocking");
  assert.equal(s.state === "blocking" && s.top.id, "rule_action:hot");
  assert.equal(s.state === "blocking" && s.later, 1);
  assert.deepEqual(decisionSummary({ items: xs.filter((x) => x.urgency === "later") }), { state: "later", later: 1 });
  assert.deepEqual(decisionSummary({ items: [] }), { state: "empty" });
  assert.equal(decisionText("zh", dt("「{name}」要你定", { name: "A" })), "「A」要你定");
});

// ---------------------------------------------------------------- 假来源：两类（卡着的 approval、有空再看的 learned）

const state = { approvals: new Map<string, string>([["p1", "暂停活动 A"]]), learned: new Set(["k1"]), reverted: [] as unknown[], decided: [] as { id: string; action: string; input?: string; by: string }[] };
const prevA = _setDecisionSourceForTests("approval", null);
const prevL = _setDecisionSourceForTests("learned", null);
after(() => {
  _setDecisionSourceForTests("approval", prevA ?? null);
  _setDecisionSourceForTests("learned", prevL ?? null);
});
registerDecisionSource({
  kind: "approval",
  async list(ctx) {
    if (ctx.userId !== owner.userId) return [];
    return [...state.approvals].map(([k, name]) =>
      item({
        id: `approval:${k}`,
        kind: "approval",
        title: dt("{name}", { name }),
        actions: [
          { id: "approve", label: dt("暂停这 1 个"), undo: "delay" },
          { id: "change", label: dt("不，改成…"), undo: "none", input: { placeholder: dt("写下要怎么改"), required: true } },
          { id: "defer", label: dt("先不"), undo: "none" },
        ],
        recommendation: { text: dt("暂停"), reason: dt("昨天花了 {n}", { n: 5300 }), actionId: "approve" },
      }),
    );
  },
  async decide(ctx, req) {
    state.decided.push({ id: req.item.id, action: req.action.id, input: req.input, by: ctx.userId });
    state.approvals.delete(req.item.id.split(":")[1]);
    if (req.action.id === "change") return { done: dt("已交回对话：{text}", { text: req.input ?? "" }) };
    return { done: dt("已暂停 1 个活动"), revert: { label: dt("恢复投放"), data: { restore: req.item.id } } };
  },
  async revert(_ctx, req) {
    state.reverted.push(req.data);
    return { done: dt("已恢复投放") };
  },
});
registerDecisionSource({
  kind: "learned",
  async list() {
    return [...state.learned].map((k) => item({ id: `learned:${k}`, kind: "learned", urgency: "later", recommendation: { text: dt("记下 2 条"), reason: dt("出自纪要第 3 页"), actionId: "go" } }));
  },
  async decide() {
    throw new Error("unused");
  },
});

const NOW = Date.parse("2026-10-26T02:00:00Z");

test("列出：按人列；排序；不合格的不进", async () => {
  const d = await S.listDecisions(owner, { now: NOW });
  assert.deepEqual(
    d.items.map((x) => x.id),
    ["approval:p1", "learned:k1"],
  );
  assert.deepEqual(d.gaps, []);
  assert.deepEqual(
    (await S.listDecisions(member, { now: NOW })).items.map((x) => x.id),
    ["learned:k1"],
  );
});

test("拍板：要写一句的不写不行；拍完写回执、清单里没了；再拍同一件 409；撤回调来源、只能一次、只能撤自己的", async () => {
  await assert.rejects(S.decide(owner, "approval:p1", "change", "  ", { now: NOW }), /先写一句再提交/);
  await assert.rejects(S.decide(owner, "approval:p1", "nope", undefined, { now: NOW }), /没有这个选项/);
  await assert.rejects(S.decide(member, "approval:p1", "approve", undefined, { now: NOW }), /已经不需要你定了/, "不在他清单里的不能拍");
  const r = await S.decide(owner, "approval:p1", "approve", undefined, { now: NOW });
  assert.equal(decisionText("zh", r.done), "已暂停 1 个活动");
  assert.equal(decisionText("zh", r.revertLabel), "恢复投放");
  assert.equal(r.revertDelay, true, "平台操作：撤回同样先等 5 秒");
  assert.deepEqual(
    (await S.listDecisions(owner, { now: NOW + 1 })).items.map((x) => x.id),
    ["learned:k1"],
  );
  assert.equal((await S.listDecisions(owner, { now: NOW + 1 })).handled[0].id, r.id, "今天处理过");
  await assert.rejects(S.decide(owner, "approval:p1", "approve", undefined, { now: NOW + 2 }), /已经处理过了/);
  await assert.rejects(S.revertDecision(member, r.id), /找不到这次处理记录/);
  const back = await S.revertDecision(owner, r.id, { now: NOW + 3 });
  assert.deepEqual(state.reverted, [{ restore: "approval:p1" }]);
  assert.equal(back.revertedAt, NOW + 3);
  assert.equal(back.revertLabel, undefined);
  assert.equal(decisionText("zh", back.result?.text), "已恢复投放");
  await assert.rejects(S.revertDecision(owner, r.id), /已经撤回过了/);
});

test("「不，改成…」把写的话交给来源；不能撤回的拍板没有撤回按钮", async () => {
  state.approvals.set("p2", "降预算");
  const r = await S.decide(owner, "approval:p2", "change", "改成降到 800", { now: NOW });
  assert.equal(state.decided.at(-1)?.input, "改成降到 800");
  assert.equal(r.revertLabel, undefined);
  await assert.rejects(S.revertDecision(owner, r.id), /不能撤回/);
});

test("先不：到明天 0 点（工作空间时区）前不出现；撤销马上回来；不算「处理过」", async () => {
  state.approvals.set("p3", "暂停活动 C");
  const r = await S.decide(owner, "approval:p3", "defer", undefined, { now: NOW });
  assert.ok(r.until && r.until > NOW && r.until - NOW <= 86_400_000);
  assert.ok(!(await S.listDecisions(owner, { now: NOW + 1 })).items.some((x) => x.id === "approval:p3"));
  assert.ok(!(await S.listDecisions(owner, { now: NOW + 1 })).handled.some((x) => x.id === r.id));
  assert.ok((await S.listDecisions(owner, { now: r.until! + 1 })).items.some((x) => x.id === "approval:p3"), "第二天回来");
  await S.revertDecision(owner, r.id, { now: NOW + 2 });
  assert.ok((await S.listDecisions(owner, { now: NOW + 3 })).items.some((x) => x.id === "approval:p3"), "撤销马上回来");
});

test("来源补写结果；一类出错只记 gap，别的照常", async () => {
  state.approvals.set("p4", "暂停活动 D");
  const r = await S.decide(owner, "approval:p4", "approve", undefined, { now: NOW });
  await S.noteDecisionResult(ws, r.id, "failed", dt("没建成：平台拒绝授权"), NOW + 5);
  const h = (await S.listDecisions(owner, { now: NOW + 6 })).handled.find((x) => x.id === r.id)!;
  assert.equal(h.result?.state, "failed");
  const prev = _setDecisionSourceForTests("learned", {
    kind: "learned",
    list: async () => {
      throw new Error("boom");
    },
    decide: async () => ({ done: dt("x") }),
  });
  try {
    const d = await S.listDecisions(owner, { now: NOW + 7 });
    assert.deepEqual(d.gaps, [{ kind: "learned" }]);
    assert.ok(d.items.some((x) => x.kind === "approval"));
  } finally {
    _setDecisionSourceForTests("learned", prev ?? null);
  }
});

test("HTTP：GET /decisions、POST /decisions/decide、POST /decisions/receipts/:id/revert", async () => {
  state.approvals.set("p5", "暂停活动 E");
  const l = await app.request("/decisions");
  assert.equal(l.status, 200);
  assert.ok(l.body.items.some((x: DecisionItem) => x.id === "approval:p5"));
  const d = await app.request("/decisions/decide", "POST", { itemId: "approval:p5", actionId: "approve" });
  assert.equal(d.status, 200, d.text);
  const v = await app.request(`/decisions/receipts/${d.body.id}/revert`, "POST", {});
  assert.equal(v.status, 200, v.text);
  assert.ok(v.body.revertedAt);
});

test("导航按钮（open）合格，但不能拿来拍板", async () => {
  const x = normalizeDecisionItem(item({ id: "approval:nav", kind: "approval", actions: [{ id: "go", label: dt("去开通"), undo: "none", open: { name: "connections" } }] }));
  assert.ok(x);
  state.approvals.set("p6", "去开通");
  const prev = _setDecisionSourceForTests("approval", null)!;
  registerDecisionSource({ ...prev, list: async () => [item({ id: "approval:nav", kind: "approval", actions: [{ id: "go", label: dt("去开通"), undo: "none", open: { name: "connections" } }] })] });
  try {
    await assert.rejects(S.decide(owner, "approval:nav", "go", undefined, { now: NOW }), /没有这个选项/);
  } finally {
    _setDecisionSourceForTests("approval", prev);
  }
});
