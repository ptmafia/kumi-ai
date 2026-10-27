// 孵化闭环完成感（docs/superpowers/specs/2026-10-26-r-design.md）：环心的字、进度文字（示例 / 跳过）、每格的悬停卡一行、读屏、只播一次（纯函数）。
import test from "node:test";
import assert from "node:assert/strict";

(globalThis as any).localStorage ??= { getItem: () => null, setItem: () => {} };
const { hatchCells } = await import("../shared/hatch.ts");
const { ringGlyph, progressText, cellState, cardLine, rowAria, grownText, closingText, shouldPlay, markPlayed, birthSeen, markBirthSeen, cellsAria } = await import("../src/features/hatch/model.ts");

const cells = (o: Partial<Record<"ui" | "connected" | "ontology" | "rule" | "sample", boolean>> = {}) => hatchCells({ ui: false, connected: false, ontology: false, rule: false, sample: false, ...o });
const view = (o: any = {}) => ({ phase: "hatching", name: "增长小队", role: "ads", platform: "meta", cells: cells({ ui: true }), lit: 1, skipped: [], startedAt: 0, detail: { uiAssetId: "a1", uiVersion: 1 }, platforms: [], hatchedAt: null, sessionId: "s1", current: "connect", ...o });

test("环心的字：规整 → 按字素 → 第一个文字（跳过 emoji、空格、标点、符号、数字）→ 没有文字取数字 → 都没有放 Kumi 标志；拉丁大写；按文字类别给字号", () => {
  assert.deepEqual(ringGlyph("test"), { text: "T", size: 14 });
  assert.deepEqual(ringGlyph("增长小队"), { text: "增", size: 12.5 });
  assert.deepEqual(ringGlyph("テスト"), { text: "テ", size: 13.5 });
  assert.deepEqual(ringGlyph("ひかり化粧品"), { text: "ひ", size: 13.5 });
  assert.deepEqual(ringGlyph("渋谷店"), { text: "渋", size: 12.5 });
  assert.equal(ringGlyph("ﾃｽﾄ")?.text, "テ", "半角假名规整成全角");
  assert.equal(ringGlyph("Ａｃｍｅ")?.text, "A", "全角拉丁规整成半角");
  assert.equal(ringGlyph("🚀 增长")?.text, "增");
  assert.equal(ringGlyph("【品牌】部")?.text, "品");
  assert.equal(ringGlyph("2026 双11")?.text, "双", "数字跳过：环心的 2 会被读成数量");
  assert.equal(ringGlyph("Kumi 演示")?.text, "K");
  assert.equal(ringGlyph("👨‍👩‍👧 家")?.text, "家", "不切出半个 emoji");
  assert.deepEqual(ringGlyph("2026"), { text: "2", size: 13.5 }, "没有文字时取第一个数字");
  assert.equal(ringGlyph("🚀🔥"), null, "什么都没有：Kumi 标志");
  assert.equal(ringGlyph("   "), null);
  assert.equal(ringGlyph("élan")?.text, "É");
});

test("进度文字：示例不计数、写「还差真实数据」；有跳过写「还差 X」；其余「孵化中 · n / 4」；已孵化写日期", () => {
  const sample = view({ cells: cells({ ui: true, sample: true }), lit: 1 });
  assert.equal(progressText(sample as any), "还差真实数据 · 1 / 4");
  assert.equal(progressText(view({ cells: cells({ ui: true, connected: true, ontology: true }), lit: 3, skipped: ["rule"] }) as any), "还差自动规则 · 3 / 4");
  assert.equal(progressText(view({ skipped: ["connection"] }) as any), "还差连接 · 1 / 4");
  assert.equal(progressText(view({ lit: 2 }) as any), "孵化中 · 2 / 4");
  assert.match(progressText(view({ phase: "hatched", cells: cells({ ui: true, connected: true, ontology: true, rule: true }), lit: 4, hatchedAt: Date.UTC(2026, 9, 26, 4) }) as any), /^已孵化 · /);
  assert.equal(cellState(sample as any, "connection"), "sample");
  assert.equal(cellState(view({ skipped: ["connection"] }) as any, "connection"), "skipped");
  assert.equal(cellState(view() as any, "rule"), "waiting");
});

test("悬停卡每格一行：现在怎样 · 一句话 · 去做；去处复用首页格子的路由", () => {
  const v = view() as any;
  assert.deepEqual(cardLine("ui", v), { state: "lit", status: "已长出", text: "团队默认 v1", action: { label: "看界面", route: { name: "asset", assetId: "a1" } } });
  const c = cardLine("connection", v);
  assert.equal(c.status, "还没长出来");
  assert.equal(c.text, "接上 Meta 后亮起");
  assert.deepEqual(c.action, { label: "接上 Meta", route: { name: "chat", sessionId: "s1" } });
  assert.equal(cardLine("ontology", v).text, "接上数据后自己长出来");
  const r = cardLine("rule", view({ skipped: ["rule"] }) as any);
  assert.equal(r.status, "先跳过了");
  assert.equal(r.text, "建第一条自动规则");
  assert.equal(r.action?.label, "建一条");
  const s = cardLine("connection", view({ cells: cells({ ui: true, sample: true }) }) as any);
  assert.equal(s.status, "示例数据");
  assert.equal(s.text, "接上 Meta 换成真的");
  const lit = view({ cells: cells({ ui: true, connected: true, ontology: true, rule: true }), platforms: ["Meta 广告"], detail: { uiAssetId: "a1", uiVersion: 1, rule: "ROAS 跌破 1.5 时提醒" } }) as any;
  assert.deepEqual(cardLine("connection", lit), { state: "lit", status: "已长出", text: "Meta 广告", action: { label: "看连接", route: { name: "connections", tab: "integrations" } } });
  assert.deepEqual(cardLine("ontology", lit).action, { label: "看本体", route: { name: "ontologyCore" } });
  assert.equal(cardLine("rule", lit).text, "ROAS 跌破 1.5 时提醒");
  assert.deepEqual(cardLine("rule", lit).action?.route, { name: "automations" });
  assert.equal(cardLine("ui", view({ cells: cells(), detail: {} }) as any).action?.label, "回到对话");
});

test("读屏：孵化行的名字、一格刚长出来、合上时各播一句", () => {
  assert.equal(rowAria(view() as any), "增长小队，孵化中 · 1 / 4。界面：已长出、连接：还没长出来、本体：还没长出来、自动规则：还没长出来。按下方向键看每一格。");
  assert.match(rowAria(view({ phase: "hatched", lit: 4, hatchedAt: Date.UTC(2026, 9, 26, 4) }) as any), /^增长小队，已孵化 · .+。打开诞生记录。按下方向键看每一格。$/);
  assert.match(cellsAria(cells({ ui: true, sample: true }), []), /连接：示例数据/);
  assert.match(cellsAria(cells({ ui: true }), ["connection"]), /连接：先跳过了/);
  assert.equal(grownText("connection", view({ lit: 2 }) as any), "连接长出来了。孵化中 · 2 / 4");
  assert.equal(closingText(view({ phase: "hatched", startedAt: 0, hatchedAt: 372_000 }) as any), "增长小队 孵化好了：界面、连接、本体、自动规则都长出来了，用了 6 分 12 秒。诞生记录在「开始使用 Kumi」里。");
});

test("只播一次：本地记过就不再播；孵化中不播；看看它是怎么长出来的点过就收起", () => {
  const mem = new Map<string, string>();
  const store = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) };
  const done = view({ phase: "hatched", lit: 4 }) as any;
  assert.equal(shouldPlay(store, "w", view() as any), false);
  assert.equal(shouldPlay(store, "w", done), true);
  markPlayed(store, "w");
  assert.equal(shouldPlay(store, "w", done), false);
  assert.equal(shouldPlay(store, "w2", done), true, "按工作空间记");
  assert.equal(shouldPlay(null, "w", done), false, "记不下来就不播（免得每次都播）");
  assert.equal(birthSeen(store, "w"), false);
  markBirthSeen(store, "w");
  assert.equal(birthSeen(store, "w"), true);
});

test("复核：非 BMP 的数字（Adlam、Osmanya）不切出半个代理项", () => {
  assert.equal(ringGlyph("𞥑𞥒")?.text, "𞥑");
  assert.equal(ringGlyph("𐒠")?.text, "𐒠");
});

test("复核 I2：合环中途被打断（组件卸载 / 严格模式重挂）时直接收尾成定格，不卡在「孵化中」", async () => {
  const { ClosingRun } = await import("../src/features/hatch/live.ts");
  const timers: (() => void)[] = [];
  const states: any[] = [];
  const run = new ClosingRun((s) => states.push(s), (fn) => (timers.push(fn), timers.length), () => {});
  run.start("增长小队 孵化好了");
  assert.deepEqual(states.at(-1), { closing: true, swapped: false, announce: "" });
  run.cancel();
  assert.deepEqual(states.at(-1), { closing: false, swapped: true, announce: "增长小队 孵化好了" }, "收尾：定格、照常播报");
});

test("复核 I5：抽屉补播时会话标签和环同一刻（960ms）换字", async () => {
  const { hatchListTag } = await import("../src/features/hatch/model.ts");
  assert.deepEqual(hatchListTag(view({ phase: "hatched" }) as any, "s1", true), { text: "孵化中", closed: false }, "还没换字时标签也还是孵化中");
  assert.deepEqual(hatchListTag(view({ phase: "hatched" }) as any, "s1", false), { text: "已孵化", closed: true });
});
