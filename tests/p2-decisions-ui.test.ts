/**
 * p2 打磨：「等你处理」的三处界面细节。
 *   4 手机上收起的行：没有推荐（评审）时第二行写「卡在哪 · 等了多久 · 截止」，不再空着；
 *   5 侧栏数字：卡着的某一类取不到时，那一类沿用上次取到的件数，写「N+」；从来没取到过的出项不出数，名字里写「有一部分暂时取不到」；
 *   1 评审的参考：画成「参考」框（不是推荐、不出主按钮），收起时第二行写参考那一句。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { badgeLabel, badgeView, collapsedLine } from "../src/features/decisions/model.ts";
import { DecisionRow } from "../src/features/decisions/DecisionRow.tsx";
import { dt, normalizeDecisionItem, type DecisionItem } from "../shared/decisions.ts";

const NOW = Date.now();
const review = (o: Partial<DecisionItem> = {}): DecisionItem => ({
  id: "review:r1",
  kind: "review",
  urgency: "blocking",
  title: dt("{who}请你评审：{name}", { who: "Nathan", name: "下周 Meta 预算分配" }),
  blocker: dt("评审 · {who}在等你的意见", { who: "Nathan" }),
  since: NOW - 2 * 3_600_000 - 1000,
  expiresAt: NOW + 26 * 3_600_000,
  score: 65,
  actions: [
    { id: "open", label: dt("打开评审"), undo: "none", primary: true, open: { name: "review", reviewId: "r1" } },
    { id: "approve", label: dt("通过"), undo: "revert" },
  ],
  ...o,
});

test("4 收起的行：没有推荐时第二行写卡在哪 · 等了多久 · 截止；有推荐写推荐；有参考写参考", () => {
  // 设计复核 I1：截止放在最前（手机上两行截断时不会被挤掉）
  assert.match(collapsedLine(review(), NOW), /^.+截止 · 评审 · Nathan在等你的意见 · 等了 2 小时$/);
  const rec = review({ recommendation: { text: dt("暂停 2 个"), reason: dt("跳出率 78%"), actionId: "approve" } });
  assert.equal(collapsedLine(rec, NOW), "推荐暂停 2 个：跳出率 78%");
  // 设计复核 I2：收起时写出对照的是哪条（不然「这条」指不到）
  const ref = review({ reference: { text: dt("方案把 70% 放在再营销，和这条不一致"), source: dt("对照策略与原则「{name}」", { name: "新客获取优先" }), about: "新客获取优先" } });
  assert.equal(collapsedLine(ref, NOW), "参考 · 「新客获取优先」：方案把 70% 放在再营销，和这条不一致");
  const small = renderToStaticMarkup(h(DecisionRow, { item: review(), collapsed: true }));
  assert.match(small, /截止 · 评审 · Nathan在等你的意见 · 等了 2 小时/, "收起的评审行第二行不空");
});

test("5 侧栏数字：取不到的那一类沿用上次的件数写 N+；从来没取到过的不写数、名字里说明", () => {
  const gap = { items: [], gaps: [{ kind: "review" as const }] };
  assert.deepEqual(badgeView(gap, new Set(), 0, { review: ["review:x", "review:y"] }), { show: true, count: 2, plus: true, text: "2+" });
  assert.deepEqual(badgeView(gap, new Set(), 0, {}), { show: true, count: 0, plus: true, text: "" });
  // 只沿用取不到的那几类；取到了的按这次的
  assert.equal(badgeView({ items: [review()], gaps: [] }, new Set(), 0, { review: ["a", "b", "c", "d", "e"] }).text, "1");
  assert.equal(badgeView({ items: [review()], gaps: [{ kind: "approval" }] }, new Set(), 0, { approval: ["approval:1"], review: ["a", "b", "c", "d", "e"] }).text, "2+");
  assert.equal(badgeLabel(badgeView(gap, new Set(), 0, {})), "等你处理（有一部分暂时取不到）");
  assert.equal(badgeLabel(badgeView(gap, new Set(), 0, { review: ["review:x", "review:y"] })), "2+ 项等你处理");
  assert.equal(badgeLabel(badgeView({ items: [], gaps: [] })), "等你处理");
});

test("1 参考框：写「参考 · 对照…」和「只是参考，Kumi 不替你下结论」；不改主按钮；契约里参考不当推荐", () => {
  const item = review({ reference: { text: dt("方案把 70% 放在再营销，可以确认一下比例"), source: dt("对照策略与原则「{name}」", { name: "新客获取优先" }) } });
  const html = renderToStaticMarkup(h(DecisionRow, { item }));
  assert.match(html, /data-decision-reference/);
  assert.match(html, /参考 · 对照策略与原则「新客获取优先」/);
  assert.match(html, /方案把 70% 放在再营销/);
  assert.match(html, /只是参考，Kumi 不替你下结论/);
  assert.doesNotMatch(html, /Kumi 推荐/);
  const n = normalizeDecisionItem(item)!;
  assert.equal(n.actions.find((a) => a.primary)?.id, "open", "主按钮仍是「打开评审」");
  assert.ok(n.reference, "合格的参考保留");
  assert.equal(normalizeDecisionItem({ ...item, reference: { text: dt("") } })!.reference, undefined, "空的参考丢掉，不丢整件事");
});

test("5 store 记每一类上次的件数：取到的按这次，取不到的留上次", async () => {
  const { carryOf } = await import("../src/features/decisions/store.ts");
  const a = carryOf({}, { items: [review(), review({ id: "review:r2" })], gaps: [] });
  assert.deepEqual(a, { review: ["review:r1", "review:r2"] });
  assert.deepEqual(carryOf(a, { items: [], gaps: [{ kind: "review" }] }), { review: ["review:r1", "review:r2"] }, "取不到时留着");
  assert.deepEqual(carryOf(a, { items: [], gaps: [] }), {}, "取到了、没有了就清掉");
});

test("3 撤回过的平台操作：回执行给「重新{动作}」；倒计时中行内写几秒后与撤销；失败写原因", async () => {
  const { DoneLine } = await import("../src/features/decisions/DecisionRow.tsx");
  const r = { id: "dr1", itemId: "rule_action:x", kind: "rule_action" as const, actionId: "approve", title: dt("t"), done: dt("已暂停 2 个"), by: "u", at: NOW, revertedAt: NOW + 1000, result: { state: "done" as const, text: dt("已恢复广告活动：「A」「B」"), at: NOW + 1000 }, redoLabel: dt("重新暂停广告活动"), redoDelay: true };
  const html = renderToStaticMarkup(h(DoneLine, { r, itemId: r.itemId, busy: false }));
  assert.match(html, /已恢复广告活动：「A」「B」/);
  assert.match(html, /data-decision-redo/);
  assert.match(html, /重新暂停广告活动/);
  const counting = renderToStaticMarkup(h(DoneLine, { r, itemId: r.itemId, busy: false, pending: { key: "x:dr1", itemId: "__redo:rule_action:x", receiptId: "dr1", label: "重新暂停广告活动", until: Date.now() + 5000 } }));
  assert.match(counting, /5 秒后重新暂停广告活动/);
  assert.match(counting, /data-decision-undo/);
  assert.doesNotMatch(counting, /data-decision-redo/);
  const failed = renderToStaticMarkup(h(DoneLine, { r, itemId: r.itemId, busy: false, failed: "平台没响应" }));
  assert.match(failed, /role="alert"[^>]*>平台没响应/);
  const { readFileSync } = await import("node:fs");
  const store = readFileSync(new URL("../src/features/decisions/store.ts", import.meta.url), "utf8");
  assert.match(store, /\/redo`/, "调用重新做的接口");
  assert.match(store, /__redo:/, "重新做也先等 5 秒");
});

test("5 首页一行和侧栏同一个数：取不到的那一类同样沿用上次的件数", async () => {
  const { homeLine } = await import("../src/features/decisions/model.ts");
  const desk = { items: [review({ id: "review:a", kind: "approval" as never })].map((x) => ({ ...x, id: "approval:a", kind: "approval" as const })), gaps: [{ kind: "review" as const }] };
  const l = homeLine(desk, new Set(), { review: ["review:x", "review:y"] });
  assert.equal(l.state === "blocking" && l.count, "3+");
  assert.equal(badgeView(desk, new Set(), 0, { review: ["review:x", "review:y"] }).text, "3+");
  const { readFileSync } = await import("node:fs");
  assert.match(readFileSync(new URL("../src/features/decisions/Lists.tsx", import.meta.url), "utf8"), /homeLine\(s\.desk, hidden, s\.carry\)/);
});

test("复核 M8：沿用上次的件数时，减掉本地刚拍过 / 正在等 5 秒的那几件", () => {
  const gap = { items: [], gaps: [{ kind: "rule_action" as const }] };
  assert.equal(badgeView(gap, new Set(["rule_action:a", "rule_action:b"]), 0, { rule_action: ["rule_action:a", "rule_action:b"] }).text, "", "上次的 2 件都已在本地拍过");
  assert.equal(badgeView(gap, new Set(["rule_action:a"]), 0, { rule_action: ["rule_action:a", "rule_action:b"] }).text, "1+");
  // 复核二轮 M2：上次取到之前就拍过的（还留在本地 done 里）不再重复减
  assert.equal(badgeView(gap, new Set(["rule_action:old"]), 0, { rule_action: ["rule_action:a", "rule_action:b"] }).text, "2+");
});


test("设计复核 I3：手机上回执行的按钮另起一行，文字不被挤成窄条；恢复之后也给「在会话里看」", async () => {
  const { DoneLine } = await import("../src/features/decisions/DecisionRow.tsx");
  const r = { id: "dr1", itemId: "rule_action:x", kind: "rule_action" as const, actionId: "approve", title: dt("t"), done: dt("已暂停 2 个"), by: "u", at: NOW, revertedAt: NOW + 1000, result: { state: "done" as const, text: dt("已恢复广告活动：「A」「B」"), at: NOW + 1000 }, redoLabel: dt("重新暂停广告活动"), redoDelay: true, link: { name: "chat" as const, sessionId: "s1" } };
  const html = renderToStaticMarkup(h(DoneLine, { r, itemId: r.itemId, busy: false }));
  assert.match(html, /max-md:basis-full/);
  assert.match(html, /在会话里看/);
});

test("设计复核 I4：卡着的类取不到、一件都不知道时，首页一行写明有一部分取不到，不说成「只剩不急的」", async () => {
  const { homeLine } = await import("../src/features/decisions/model.ts");
  const later = review({ id: "paused:p", kind: "paused" as never, urgency: "later", recommendation: { text: dt("恢复"), reason: dt("r"), actionId: "open" } });
  const l = homeLine({ items: [{ ...later, kind: "paused" as const }], gaps: [{ kind: "review" }] });
  assert.deepEqual(l, { state: "later", later: 1, partial: true });
  assert.deepEqual(homeLine({ items: [], gaps: [{ kind: "review" }] }), { state: "partial" });
  const { readFileSync } = await import("node:fs");
  assert.match(readFileSync(new URL("../src/features/decisions/Lists.tsx", import.meta.url), "utf8"), /有一部分暂时取不到/);
});

test("设计复核 M6：首页一行「N+」写成「至少 N 件」（中日）", async () => {
  const { translate } = await import("../shared/i18n/index.ts");
  assert.equal(translate("zh", "decisions::至少 {n} 件事等你决定", { n: 3 }), "至少 3 件事等你决定");
  assert.match(translate("ja", "decisions::至少 {n} 件事等你决定", { n: 3 }), /3 件以上/);
});

test("走查自查：手机上回执行的勾和文字在同一行（勾不单独占一行）", async () => {
  const { DoneLine } = await import("../src/features/decisions/DecisionRow.tsx");
  const r = { id: "dr1", itemId: "x:1", kind: "rule_action" as const, actionId: "a", title: dt("t"), done: dt("已暂停 2 个"), by: "u", at: NOW };
  const html = renderToStaticMarkup(h(DoneLine, { r, itemId: r.itemId, busy: false }));
  assert.match(html, /<span class="[^"]*max-md:basis-full[^"]*"><svg/, "勾在占满一行的那一块里");
});
