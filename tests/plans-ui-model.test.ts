// 企划界面的纯函数（src/features/plans/model.ts）：新建页的句子拼装、文案三区状态机、查证来源环形图、候选逐栏对照、改一个字段。
import test from "node:test";
import assert from "node:assert/strict";

(globalThis as any).localStorage ??= { getItem: () => null, setItem: () => {}, removeItem: () => {} };
const M = await import("../src/features/plans/model.ts");
const { normalizeMessaging } = await import("../shared/plans/schema.ts");

test("槽位句子拼装：没填的槽连引导词一起略去；带备注；广告起点没图整句不发；补充说明另起一段", () => {
  const ready = M.startDef("ready")!;
  const s = M.composeKickoff({ start: ready, hasFiles: false, picks: { lpType: [{ key: "long-form", title: "长页 LP" }], product: [{ key: "p", title: "CICA 精华", note: "只看成分" }], goal: [] } });
  assert.equal(s, "这次要做一个长页 LP，主推CICA 精华（只看成分），帮我把这份企划想清楚。");
  // 第一段没填：后面那段的引导标点不留在句首
  const s2 = M.composeKickoff({ start: ready, hasFiles: false, picks: { audience: [{ key: "a", title: "敏感肌" }, { key: "b", title: "上班族" }] } });
  assert.equal(s2, "面向敏感肌、上班族，帮我把这份企划想清楚。");
  const ad = M.startDef("ad")!;
  assert.equal(M.composeKickoff({ start: ad, hasFiles: false, picks: { product: [{ key: "p", title: "X" }] }, notes: "不要比价" }), "不要比价", "没附件时那句不发，只剩补充说明");
  assert.equal(M.composeKickoff({ start: ad, hasFiles: true, picks: { product: [{ key: "p", title: "X" }] } }), "我上传了在投广告的截图（见附件），主推X。请先看懂这张广告在承诺什么，再做一份能接住它的企划。");
  assert.equal(M.composeKickoff({ start: null, hasFiles: false, picks: {}, notes: "  想做个问卷页 " }), "想做个问卷页");
  assert.equal(M.composeKickoff({ start: null, hasFiles: false, picks: {} }), "");
  // 附件要求
  assert.equal(M.filesSatisfied(ad, [{ mimeType: "application/pdf" }]), false);
  assert.equal(M.filesSatisfied(ad, [{ mimeType: "image/png" }]), true);
  assert.equal(M.filesSatisfied(M.startDef("draft"), []), false);
  assert.equal(M.filesSatisfied(M.startDef("draft"), [{ mimeType: "application/pdf" }]), true);
  assert.equal(M.filesSatisfied(ready, []), true);
});

test("文案三区状态机：星 = 核心并采用；对勾 / 叉再点退回候选；核心不能直接改；三区编号跟生成顺序、核心排采用区第一", () => {
  const m = normalizeMessaging({ copies: [1, 2, 3, 4].map((i) => ({ id: `c${i}`, text: `文案${i}`, use: i % 2 ? "hook" : "trust" })), coreCopyId: "c1" });
  // 核心不能直接改成避免 / 候选
  assert.equal(M.reduceCopy(m, { id: "c1", to: "avoided" }), m);
  let x = M.reduceCopy(m, { id: "c2", to: "adopted" });
  assert.equal(x.copies[1]!.status, "adopted");
  // 已在采用区再按对勾 = 退回候选
  assert.equal(M.toggleTarget("adopted", "adopted"), "candidate");
  assert.equal(M.toggleTarget("candidate", "avoided"), "avoided");
  x = M.reduceCopy(x, { id: "c2", to: M.toggleTarget("adopted", "adopted") });
  assert.equal(x.copies[1]!.status, "candidate");
  x = M.reduceCopy(x, { id: "c3", to: "avoided" });
  x = M.reduceCopy(x, { id: "c4", to: "core" });
  assert.equal(x.coreCopyId, "c4");
  assert.equal(x.copies[3]!.status, "adopted");
  const z = M.copyZones(x, null);
  assert.deepEqual(z.adopted.map((i) => i.no), [4], "c1 原来是核心但状态是候选：星给了 c4 后回到候选");
  assert.deepEqual(z.candidate.map((i) => i.no), [1, 2]);
  assert.deepEqual(z.avoided.map((i) => i.no), [3]);
  // 按用途筛：只隐藏、不改号
  assert.deepEqual(M.copyZones(x, "trust").candidate.map((i) => i.no), [2]);
  assert.equal(M.copyUseCounts(x.copies).hook, 2);
  // 不认识的 id 原样返回
  assert.equal(M.reduceCopy(x, { id: "nope", to: "adopted" }), x);
});

test("来源构成环形图：按比例分段、接着上一段，比例为 0 的不画；读屏说明列出百分比", () => {
  const arcs = M.ringArcs({ "user-material": 0.5, research: 0, "earlier-step": 0.25, inference: 0.25 }, 100);
  assert.deepEqual(
    arcs.map((a) => [a.kind, a.dash, a.offset]),
    [
      ["user-material", 50, 0],
      ["earlier-step", 25, 50],
      ["inference", 25, 75],
    ],
  );
  assert.ok(arcs.every((a) => a.color.startsWith("var(--")), "只用 tokens");
  assert.equal(M.ringLabel({ "user-material": 0.6, research: 0, "earlier-step": 0, inference: 0.4 }), "来自你提供的资料 60%、AI 推断（没有出处） 40%");
});

test("候选逐栏对照：改了、加了、删了的栏都标出来；完全一样是空；同名要点按序号区分", () => {
  const before = { title: "上班族", rows: [{ key: "situation", bullet: "", details: "早上赶时间" }, { key: "worries", bullet: "", details: "怕刺激" }, { bullet: "其他", details: "a" }] };
  assert.deepEqual(M.fieldChanges(before, JSON.parse(JSON.stringify(before))), []);
  const after = { title: "上班族", rows: [{ key: "situation", bullet: "", details: "早上 10 分钟出门" }, { key: "habit", bullet: "", details: "只用凡士林" }, { bullet: "其他", details: "a" }, { bullet: "其他", details: "b" }] };
  assert.deepEqual(M.fieldChanges(before, after).sort(), ["#其他~1", "habit", "situation", "worries"].sort());
  assert.deepEqual(M.fieldChanges({ title: "A", summary: "x", rows: [] }, { title: "B", summary: "x", rows: [] }), ["title"]);
  assert.deepEqual(M.fieldChanges(null, after), [], "新增的卡整张就是新增，不逐栏标");
  // 画像栏按 JTBD 顺序排
  assert.deepEqual(M.orderedRows([{ key: "habit", bullet: "", details: "" }, { key: "situation", bullet: "", details: "" }], "persona").map((r) => r.key), ["situation", "habit"]);
});

test("改一个字段：按 JSON 指针不可变地写；路径不存在就原样返回；缺项按 code 出文案", () => {
  const m = { personas: [{ name: "A", analysis: [{ bullet: "x", details: "old" }] }] };
  const keys = M.pointerKeys("/messaging/personas/0/analysis/0/details").slice(1);
  const next = M.setAt(m, keys, "new");
  assert.equal(next.personas[0]!.analysis[0]!.details, "new");
  assert.equal(m.personas[0]!.analysis[0]!.details, "old", "原对象不变");
  assert.equal(M.setAt(m, ["personas", "5", "name"], "z"), m);
  assert.equal(M.setAt(m, ["nope", "x"], "z"), m);
  assert.equal(M.gapText({ code: "card_slots", target: "product" }), "「商品」还有栏没写");
  assert.equal(M.gapText({ code: "persona_slots", target: "上班族" }), "画像「上班族」还有栏没写");
});

test("撤回 / 重做沿修订链：连按撤回一笔一笔往回，不会撤了又恢复；重做把撤掉的拿回来；有新改动后不能重做", () => {
  // 1、2、3 是普通改动（新的在前）
  let revs: { rev: number; restoredFrom: number | null }[] = [3, 2, 1].map((rev) => ({ rev, restoredFrom: null }));
  const push = (restoredFrom: number | null) => (revs = [{ rev: revs[0]!.rev + 1, restoredFrom }, ...revs]);
  assert.deepEqual(M.undoTargets(revs), { undo: 3, redo: null });
  push(3); // 撤回 3 → 4
  assert.deepEqual(M.undoTargets(revs), { undo: 2, redo: 4 });
  push(2); // 再撤回 2 → 5（以前的实现会撤掉 4，把 3 又恢复回来）
  assert.deepEqual(M.undoTargets(revs), { undo: 1, redo: 5 });
  push(5); // 重做：回到 5 之前 → 2 回来（6）
  assert.deepEqual(M.undoTargets(revs), { undo: 2, redo: 4 }, "重做后撤回的是 2，还能再重做 3");
  push(4); // 再重做 → 3 回来（7）
  assert.deepEqual(M.undoTargets(revs), { undo: 3, redo: null });
  push(3); // 撤回 3（8）
  push(null); // 新的改动（9）：不能重做了
  assert.deepEqual(M.undoTargets(revs), { undo: 9, redo: null });
  assert.deepEqual(M.undoTargets([]), { undo: null, redo: null });
});

test("有画像却没有文案：完整性校验报 copies_missing（真实模型首轮漏写 03 价值主张）", async () => {
  const { messagingGaps } = await import("../shared/plans/completeness.ts");
  const m = normalizeMessaging({ personas: [{ name: "A", analysis: [{ key: "situation", bullet: "x", details: "y" }] }] });
  assert.ok(messagingGaps(m).some((g) => g.code === "copies_missing"));
  const withCopy = normalizeMessaging({ ...m, copies: [{ id: "c1", text: "文案", status: "candidate" }] });
  assert.ok(!messagingGaps(withCopy).some((g) => g.code === "copies_missing"));
  assert.ok(!messagingGaps(normalizeMessaging({})).some((g) => g.code === "copies_missing"), "还没有画像时只报没有画像");
  const allAvoided = normalizeMessaging({ ...m, copies: [{ id: "c1", text: "文案", status: "avoided" }] });
  assert.deepEqual(messagingGaps(allAvoided).filter((g) => g.code.startsWith("copies_")).map((g) => g.code), ["copies_all_avoided"], "全部避免时说清是没有可用的");
  assert.equal(M.gapText({ code: "copies_all_avoided" }), "没有可用的文案（全部标了避免）");
  assert.equal(M.gapText({ code: "copies_missing" }), "还没有价值主张文案");
  assert.equal(M.gapText({ code: "something_new" }), "还有内容没写全");
});
