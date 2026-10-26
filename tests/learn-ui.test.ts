// 学一下的界面（src/features/learn/）：确认卡正文（每条四行、成员写交给谁、记不进去的不能勾、没读懂的）、主按钮随勾选变、
// 确认卡用「不用」不出「直接改」、结果卡各状态、选了「学一下」发出去的话。静态渲染。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";

(globalThis as any).localStorage ??= { getItem: () => null, setItem: () => {} };
const { LearnPreview, LearnedCard } = await import("../src/features/learn/LearnCard.tsx");
const { confirmOf, toggleItem, learnPrefix, rowStatus, resultTitle } = await import("../src/features/learn/model.ts");
const { learnSummary } = await import("../src/features/learn/summary.ts");
const { ApprovalCard } = await import("../src/features/conversation/ApprovalCard.tsx");
const { t } = await import("../src/lib/i18n.ts");
import type { LearnCardData, LearnBatchView } from "../shared/learn.ts";

const OWNER: LearnCardData = {
  source: "双 11 复盘会纪要",
  same: 3,
  unclear: ["「下周起按新口径看转化」是哪个口径？"],
  items: [
    { index: 0, kind: "strategy", title: "双 11 期间 Meta 不超过 70%", after: "11/1–11/11 不超过 70%", usage: "这 11 天按 70% 算", quote: "双 11 这十天 Meta 放到七成", paragraph: 3, before: "Meta 花费占比不超过 60%", beforeAt: Date.parse("2026-10-12T02:00:00Z"), conflict: true, route: "team" },
    { index: 1, kind: "definition", title: "大促 ROAS", after: "自有口径销售额（含定金）÷ 花费", usage: "问「大促 ROAS」按这个算", quote: "大促看 ROAS 一律按我们自己的订单", paragraph: 5, before: null, route: "team" },
    { index: 2, kind: "decision", title: "11/1 起暂停 TikTok 拉新", after: "预算给 Google 品牌词", usage: "解释花费为什么降了", quote: "11/1 起暂停 TikTok 拉新", paragraph: 7, before: null, route: "team", newType: true },
    { index: 3, kind: "featured", title: "双 11 主推 3 款大衣", after: "双 11 主推", usage: "首页盯库存", quote: "双 11 主推羊毛大衣", paragraph: 8, before: null, route: "team", disabled: { m: "learn::还没有公共本体，接上数据后才能记进背景信息" } },
  ],
};

test("确认卡正文：标题与「另有 3 条一致」；每条类别、写进哪、现在 → 学完、以后、第 N 段原话；记不进去的不能勾；没读懂的", () => {
  const html = renderToStaticMarkup(h(LearnPreview, { data: OWNER, args: {}, onArgs: () => {} }));
  assert.match(html, /从「双 11 复盘会纪要」学到 4 条/);
  assert.match(html, /另有 3 条和现在记下的一致，没列出来 · 勾掉的不记/);
  assert.match(html, /新策略/);
  assert.match(html, /写进：策略与原则/);
  assert.match(html, /会替换现在这条/);
  assert.match(html, /Meta 花费占比不超过 60%/);
  assert.match(html, /写进：本体口径 · 检查过再生效/);
  assert.match(html, /写进：决策记录（第一次用，会一起建好这一类）/);
  assert.match(html, /以后：这 11 天按 70% 算/);
  assert.match(html, /第 3 段 · 双 11 这十天 Meta 放到七成/);
  assert.match(html, /还没有公共本体，接上数据后才能记进背景信息/);
  assert.equal((html.match(/data-disabled=""/g) ?? []).length >= 1 || /disabled=""/.test(html), true, "记不进去的那条勾选框不可用");
  assert.match(html, /没读懂、先不记/);
});

test("成员：团队的写「交给 Nathan」+ 点头前怎么用；口径写定下来之前仍按现在的口径算；主按钮分开数", () => {
  const member: LearnCardData = { ...OWNER, owner: "Nathan", unclear: [], items: [{ ...OWNER.items[0], route: "owner" }, { ...OWNER.items[1], route: "owner" }, { ...OWNER.items[2], route: "personal", kind: "preference", newType: undefined }] };
  const html = renderToStaticMarkup(h(LearnPreview, { data: member, args: {}, onArgs: () => {} }));
  assert.match(html, /团队的 · 交给 Nathan/);
  assert.match(html, /对方点头前，你问到时先按新的算（有生效日期的从那天起），并说明还没定/);
  assert.match(html, /交给 Nathan · 定下来之前仍按现在的口径算/);
  assert.match(html, /记给你 · 马上生效/);
  assert.deepEqual(confirmOf(member, {}), { m: "learn::记下：{a} 条给我，{b} 条交给 {owner}", p: { a: 1, b: 2, owner: "Nathan" } });
  const off: LearnCardData = { ...member, items: [{ ...member.items[0], personalOff: true }] };
  assert.match(renderToStaticMarkup(h(LearnPreview, { data: off, args: {}, onArgs: () => {} })), /你的个人记忆关着，所以先不对你生效/);
});

test("勾选：勾掉一条主按钮变成「记下这 2 条」；全勾掉时不能确认；记不进去的不算", () => {
  assert.equal(t(confirmOf(OWNER, {})!.m, confirmOf(OWNER, {})!.p), "记下这 3 条");
  const a1 = toggleItem({ title: "x" }, 1, false);
  assert.deepEqual(a1, { title: "x", skip: [1] });
  assert.equal(t(confirmOf(OWNER, a1)!.m, confirmOf(OWNER, a1)!.p), "记下这 2 条");
  assert.deepEqual(toggleItem(a1, 1, true), { title: "x" });
  assert.equal(confirmOf(OWNER, { skip: [0, 1, 2] }), null);
  const s = learnSummary({ component: "learn", data: OWNER as never, impact: [], editable: ["/skip"], schema: {}, fields: {}, warnings: [] }, { title: "双 11 复盘会纪要" });
  assert.equal(s.deny, "不用");
  assert.equal(s.inlineEdit, true);
  assert.equal(s.confirmFor!({ skip: [0, 1, 2] }), null);
  assert.equal(s.blockedFor, "一条都没勾");
});

test("确认卡：主按钮「记下这 3 条」、拒绝写「不用」、有「不，改成…」、没有「直接改」和「以后自动执行」", () => {
  const preview = { component: "learn", data: OWNER, impact: [], editable: ["/skip"], schema: {}, fields: {}, warnings: [] };
  const approval = { actionId: "a1", name: "save_learnings", tool: "save_learnings", args: { title: "双 11 复盘会纪要" }, preview, alwaysAsk: true, createdAt: Date.now() } as any;
  const html = renderToStaticMarkup(h(ApprovalCard, { approval, source: null, label: "记下从「双 11 复盘会纪要」学到的内容", summary: learnSummary(preview as never, approval.args), timeoutSeconds: 1800, canEdit: true, onDecide: async () => {} }));
  assert.match(html, /记下这 3 条/);
  assert.match(html, /不用/);
  assert.match(html, /不，改成…/);
  assert.doesNotMatch(html, /直接改/);
  assert.doesNotMatch(html, /以后自动执行/);
});

const VIEW: LearnBatchView = {
  batchId: "lb_1",
  source: { name: "双 11 复盘会纪要", assetId: "artifact_1" },
  mine: true,
  at: Date.now(),
  items: [
    { id: "a", index: 0, kind: "strategy", title: "双 11 期间 Meta 不超过 70%", route: "team", status: "active", canRevert: true, open: "context" },
    { id: "b", index: 1, kind: "definition", title: "大促 ROAS", route: "team", status: "awaiting_check", canRevert: true, open: "ontology" },
    { id: "c", index: 2, kind: "note", title: "文案不写「最低价」", route: "team", status: "reverted", canRevert: false, open: "team_memory" },
    { id: "d", index: 3, kind: "featured", title: "双 11 主推", route: "team", status: "failed", error: { m: "learn::没记进去：{reason}", p: { reason: "对象数到上限" } }, canRevert: false, open: "context" },
  ],
};

test("结果卡：标题、原文入口、每行状态（已生效 / 等检查和发布 / 已撤回 / 没记进去）、撤回与全部撤回；别人只读", () => {
  const html = renderToStaticMarkup(h(LearnedCard, { batchId: "lb_1", initial: VIEW }));
  assert.match(html, /记下了 1 条，以后回答和执行都会用上；口径 1 条等检查和发布/, "撤回的、没记进去的不算，口径单说");
  assert.match(html, /原文存进了资产库「双 11 复盘会纪要」/);
  assert.match(html, /已生效/);
  assert.match(html, /等检查和发布/);
  assert.match(html, /已撤回/);
  assert.match(html, /没记进去：对象数到上限/);
  assert.equal((html.match(/data-learned-revert="/g) ?? []).length, 2);
  assert.match(html, /撤回这 2 条/);
  const ro = renderToStaticMarkup(h(LearnedCard, { batchId: "lb_1", initial: { ...VIEW, mine: false } }));
  assert.doesNotMatch(ro, /data-learned-revert/);
});

test("成员的结果卡：标题写几条已对你生效、几条在所有者那里；所有者定了 / 没采用", () => {
  const v: LearnBatchView = { ...VIEW, owner: "Nathan", items: [
    { id: "a", index: 0, kind: "strategy", title: "Meta 70%", route: "owner", status: "pending_owner", personal: true, canRevert: true },
    { id: "b", index: 1, kind: "definition", title: "大促 ROAS", route: "owner", status: "pending_owner", canRevert: true },
    { id: "c", index: 2, kind: "preference", title: "周报周日开始", route: "personal", status: "active", canRevert: true },
  ] };
  assert.equal(t(resultTitle(v).m, resultTitle(v).p), "交给 Nathan 2 条，等对方点头；2 条已对你生效");
  assert.equal(t(rowStatus(v.items[0], "Nathan").text.m, rowStatus(v.items[0], "Nathan").text.p), "交给 Nathan · 先对你生效");
  assert.equal(t(rowStatus(v.items[1], "Nathan").text.m, rowStatus(v.items[1], "Nathan").text.p), "交给 Nathan · 定下来之前仍按现在的口径算");
  const yes = rowStatus({ ...v.items[0], status: "active", decidedBy: "Nathan" }, "Nathan");
  assert.equal(t(yes.text.m, yes.text.p), "Nathan 定了，全队都按这个来");
  const no = rowStatus({ ...v.items[0], status: "declined", decidedBy: "Nathan" }, "Nathan");
  assert.equal(t(no.text.m, no.text.p), "Nathan 没采用，只对你生效");
});

test("选了「学一下」发出去的话：前面带「学一下：」；只传了文件时就是「学一下」", () => {
  assert.equal(learnPrefix("  这是昨天的纪要 ", t), "学一下：这是昨天的纪要");
  assert.equal(learnPrefix("", t), "学一下");
});

// ---------------- 设计复核的修复（每条先失败后通过） ----------------
test("窄（手机）：只展开冲突和记不进去的那几条，其余收成一行、能点开", () => {
  const html = renderToStaticMarkup(h(LearnPreview, { data: OWNER, args: {}, onArgs: () => {}, compact: true }));
  assert.equal((html.match(/data-learn-collapsed="true"/g) ?? []).length, 2, "新口径、决定收起；冲突那条与记不进去的展开");
  assert.match(html, /aria-expanded="false"/);
  assert.equal((html.match(/以后：/g) ?? []).length, 1, "收起的不显示以后");
});

test("全勾掉：主按钮写「记下」（不写「修改后执行」）", () => {
  const preview = { component: "learn", data: OWNER, impact: [], editable: ["/skip"], schema: {}, fields: {}, warnings: [] };
  const approval = { actionId: "a1", name: "save_learnings", tool: "save_learnings", args: { title: "x", skip: [0, 1, 2] }, preview, alwaysAsk: true, createdAt: Date.now() } as any;
  const html = renderToStaticMarkup(h(ApprovalCard, { approval, source: null, label: "记下学到的内容", summary: learnSummary(preview as never, { title: "x" }), timeoutSeconds: 1800, canEdit: true, onDecide: async () => {} }));
  assert.doesNotMatch(html, /修改后执行/);
});

test("冲突的说法：带期限的写临时取代；成员写和团队记录冲突；勾掉的条目变淡", () => {
  const over = renderToStaticMarkup(h(LearnPreview, { data: { ...OWNER, items: [{ ...OWNER.items[0], override: true }] }, args: {}, onArgs: () => {} }));
  assert.match(over, /这段时间临时取代现在这条，过了回到原来的/);
  assert.doesNotMatch(over, /会替换现在这条/);
  const mem = renderToStaticMarkup(h(LearnPreview, { data: { ...OWNER, owner: "Nathan", items: [{ ...OWNER.items[0], route: "owner" }] }, args: {}, onArgs: () => {} }));
  assert.match(mem, /Nathan 定了以后会替换现在这条/);
  const off = renderToStaticMarkup(h(LearnPreview, { data: OWNER, args: { skip: [0] }, onArgs: () => {} }));
  assert.match(off, /data-learn-unchecked="true"/);
});

test("成员：「点头前先按这个算」只在卡头说一次；口径那条不写「以后」", () => {
  const member: LearnCardData = { ...OWNER, owner: "Nathan", unclear: [], items: [{ ...OWNER.items[0], route: "owner", conflict: false }, { ...OWNER.items[1], route: "owner" }, { ...OWNER.items[2], route: "owner", newType: undefined }] };
  const html = renderToStaticMarkup(h(LearnPreview, { data: member, args: {}, onArgs: () => {} }));
  assert.equal((html.match(/点头前/g) ?? []).length, 1);
  assert.match(html, /团队的策略、记忆和主推由 Nathan 定：Kumi 先记给你，同时交给对方确认/);
  assert.equal((html.match(/以后：/g) ?? []).length, 2, "口径那条不写以后");
});

test("「以后：」不重复：模型写的 usage 自带「以后」时去掉", () => {
  const html = renderToStaticMarkup(h(LearnPreview, { data: { ...OWNER, items: [{ ...OWNER.items[2], usage: "以后问「11 月 TikTok 花费为什么降了」会引用这条" }] }, args: {}, onArgs: () => {} }));
  assert.match(html, /以后：问「11 月 TikTok/);
});

test("结果卡：全部撤回写清几条、有读屏播报区；等检查的口径不给「去看」；背景信息去看带对象", () => {
  const html = renderToStaticMarkup(h(LearnedCard, { batchId: "lb_1", initial: VIEW }));
  assert.match(html, /撤回这 2 条/);
  assert.match(html, /aria-live="polite"/);
  const awaiting = html.split("data-learned-row=").find((x) => x.startsWith('"awaiting_check"'))!;
  assert.doesNotMatch(awaiting, /去看/);
});

test("成员个人记忆关着：卡头不说「先记给你」，只说交给所有者", () => {
  const html = renderToStaticMarkup(h(LearnPreview, { data: { ...OWNER, owner: "Nathan", unclear: [], items: [{ ...OWNER.items[0], route: "owner", personalOff: true }] }, args: {}, onArgs: () => {} }));
  assert.doesNotMatch(html, /我先记给你/);
  assert.match(html, /你的个人记忆关着，所以先不对你生效/);
});

// ---------------- 设计第二轮复核 ----------------
const tt = (x: { m: string; p?: any }) => t(x.m, x.p);
test("结果卡状态说真话：所有者没采用又没对你生效时不说记下了；口径没生效不算进「都会用上」；未来才生效的写几号起", () => {
  const declined: LearnBatchView = { ...VIEW, owner: "Nathan", items: [{ id: "a", index: 0, kind: "strategy", title: "x", route: "owner", status: "declined", decidedBy: "Nathan", canRevert: false }] };
  assert.equal(tt(resultTitle(declined)), "Nathan 没采用，这次没有记下");
  const mixed: LearnBatchView = { ...VIEW, items: [VIEW.items[0], VIEW.items[1]] };
  assert.equal(tt(resultTitle(mixed)), "记下了 1 条，以后回答和执行都会用上；口径 1 条等检查和发布");
  const future = rowStatus({ ...VIEW.items[0], start: "2099-11-01" } as any);
  assert.equal(tt(future.text), `${future.text.p!.date} 起生效`);
  assert.equal(future.tone, "wait");
});

test("成员的结果卡标题：对你生效几条、交给所有者几条分开写", () => {
  const v: LearnBatchView = { ...VIEW, owner: "Nathan", items: [
    { id: "a", index: 0, kind: "strategy", title: "a", route: "owner", status: "pending_owner", personal: true, canRevert: true },
    { id: "b", index: 1, kind: "definition", title: "b", route: "owner", status: "pending_owner", canRevert: true },
    { id: "c", index: 2, kind: "preference", title: "c", route: "personal", status: "active", canRevert: true },
  ] };
  assert.equal(tt(resultTitle(v)), "交给 Nathan 2 条，等对方点头；2 条已对你生效");
});

test("成员卡：记不进去的那条不写「马上生效」；个人记忆关着只在卡头说；冲突写所有者定了以后怎样", () => {
  const data: LearnCardData = { ...OWNER, owner: "Nathan", unclear: [], items: [
    { ...OWNER.items[0], route: "owner", personalOff: true, override: true },
    { ...OWNER.items[2], route: "owner", personalOff: true, newType: undefined },
    { ...OWNER.items[3], kind: "preference", route: "personal", disabled: { m: "learn::你的个人记忆关着" } },
  ] };
  const html = renderToStaticMarkup(h(LearnPreview, { data, args: {}, onArgs: () => {} }));
  assert.doesNotMatch(html, /马上生效/);
  assert.equal((html.match(/你的个人记忆关着：Nathan 定了以后才生效/g) ?? []).length, 0);
  assert.match(html, /Nathan 定了以后，这段时间临时取代现在这条/);
  assert.match(html, /打开个性化/);
});

// ---------------- 设计第三轮复核 ----------------
test("成员：未来才开始的写几号起先对你生效、不算进对你已生效；成员的口径行不叫他去确认变更卡", () => {
  const fut = rowStatus({ id: "a", index: 0, kind: "strategy", title: "x", route: "owner", status: "pending_owner", personal: true, canRevert: true, start: "2099-11-01" } as any, "Nathan");
  assert.equal(tt(fut.text), "交给 Nathan · 2099-11-01 起先对你生效".replace("2099-11-01", fut.text.p!.date as string));
  const def = rowStatus({ id: "b", index: 1, kind: "definition", title: "y", route: "owner", status: "awaiting_check", decidedBy: "Nathan", canRevert: false } as any, "Nathan");
  assert.equal(tt(def.text), "Nathan 定了 · 等 Nathan 检查和发布");
  const v: LearnBatchView = { ...VIEW, owner: "Nathan", items: [{ id: "a", index: 0, kind: "strategy", title: "a", route: "owner", status: "pending_owner", personal: true, canRevert: true, start: "2099-11-01" }, { id: "c", index: 2, kind: "preference", title: "c", route: "personal", status: "active", canRevert: true }] };
  assert.equal(tt(resultTitle(v)), "交给 Nathan 1 条，等对方点头；1 条已对你生效");
});

test("所有者的口径行：给「让 Kumi 准备变更卡」；成员卡头写 Kumi 不写我", () => {
  const html = renderToStaticMarkup(h(LearnedCard, { batchId: "lb_1", initial: VIEW, onAsk: () => {} }));
  assert.match(html, /让 Kumi 准备变更卡/);
  const m = renderToStaticMarkup(h(LearnPreview, { data: { ...OWNER, owner: "Nathan", unclear: [], items: [{ ...OWNER.items[2], route: "owner", newType: undefined }] }, args: {}, onArgs: () => {} }));
  assert.match(m, /Kumi 先记给你/);
});
