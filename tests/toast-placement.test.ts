// 提示（toast）的位置：有对话框 / 抽屉时不挡里面的按钮（计划 M1-12 第 2 项；src/lib/toastPlacement.ts）
import test from "node:test";
import assert from "node:assert/strict";
import { TOAST_DEFAULT, placeToasts, toastBox, type Box } from "../src/lib/toastPlacement.ts";

const box = (left: number, top: number, right: number, bottom: number): Box => ({ left, top, right, bottom });
const hit = (a: Box, b: Box) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

test("没有对话框 / 抽屉：照旧右下角，抬高 72px（避开页面底栏）", () => {
  const p = placeToasts({ vw: 1280, vh: 800, height: 64, layers: [], controls: [] });
  assert.deepEqual(p, TOAST_DEFAULT);
});

test("居中的对话框（走查第 010 张：发布检查）：放到对话框右边的空白里，不压右下角「关闭」", () => {
  const dialog = box(320, 73, 960, 727);
  const close = box(883, 674, 940, 706);
  const p = placeToasts({ vw: 1280, vh: 800, height: 64, layers: [dialog], controls: [close, box(900, 90, 940, 114)] });
  const t = toastBox(p, { vw: 1280, vh: 800, height: 64 });
  assert.equal(hit(t, dialog), false, JSON.stringify(t));
  assert.ok(p.width >= 260, "宽度够放一行字");
});

test("对话框太宽、两边放不下：在左右两列里找按钮之间的空档（不压底栏按钮，也不压右上角关闭）", () => {
  const dialog = box(200, 40, 1080, 760);
  const controls = [box(900, 700, 960, 736), box(970, 700, 1060, 736), box(1040, 56, 1064, 80), box(220, 300, 400, 330)];
  const p = placeToasts({ vw: 1280, vh: 800, height: 64, layers: [dialog], controls });
  const t = toastBox(p, { vw: 1280, vh: 800, height: 64 });
  for (const c of controls) assert.equal(hit(t, c), false, `${JSON.stringify(t)} 压住了 ${JSON.stringify(c)}`);
});

test("右侧抽屉（720 宽）：放到抽屉左边的遮罩上", () => {
  const drawer = box(560, 0, 1280, 800);
  const p = placeToasts({ vw: 1280, vh: 800, height: 64, layers: [drawer], controls: [box(1100, 750, 1260, 790)] });
  assert.equal(p.position, "bottom-left");
  const t = toastBox(p, { vw: 1280, vh: 800, height: 64 });
  assert.equal(hit(t, drawer), false);
});

test("窄屏（420 宽，提示占满宽度）：抽屉底栏在最下面时，提示抬到底栏上面", () => {
  const drawer = box(0, 0, 420, 860);
  const footer = [box(250, 806, 330, 846), box(340, 806, 410, 846)];
  const p = placeToasts({ vw: 420, vh: 860, height: 64, layers: [drawer], controls: [...footer, box(380, 12, 408, 40)] });
  const t = toastBox(p, { vw: 420, vh: 860, height: 64 });
  for (const c of footer) assert.equal(hit(t, c), false, `${JSON.stringify(t)} 压住了 ${JSON.stringify(c)}`);
});

test("实在没有空档：退回默认位置（不乱跳）", () => {
  const controls = Array.from({ length: 40 }, (_, i) => box(0, i * 20, 1280, i * 20 + 18));
  const p = placeToasts({ vw: 1280, vh: 800, height: 64, layers: [box(0, 0, 1280, 800)], controls });
  assert.deepEqual(p, TOAST_DEFAULT);
});

test("窄屏：先连标签、标题一起避开；找不到这样的空档时只避开按钮", () => {
  const drawer = box(0, 0, 420, 860);
  const save = box(330, 812, 400, 844);
  const input = box(20, 200, 400, 236);
  const label = box(20, 120, 200, 140);
  const hint = box(20, 150, 400, 170);
  // 标签之上、表单之下都有空档：选不挡标签的
  const p = placeToasts({ vw: 420, vh: 860, height: 60, layers: [drawer], controls: [save, input], soft: [label, hint] });
  const t = toastBox(p, { vw: 420, vh: 860, height: 60 });
  for (const s of [label, hint, input, save]) assert.ok(t.bottom <= s.top || t.top >= s.bottom, `挡住了 ${JSON.stringify(s)}`);
  // 标签铺满、只剩按钮之间的空档：退回只避开按钮
  const dense = Array.from({ length: 40 }, (_, i) => box(20, 10 + i * 20, 400, 22 + i * 20));
  const q = placeToasts({ vw: 420, vh: 860, height: 60, layers: [drawer], controls: [save], soft: dense });
  const u = toastBox(q, { vw: 420, vh: 860, height: 60 });
  assert.ok(u.bottom <= save.top || u.top >= save.bottom, "仍然不挡按钮");
});

test("提示按出现时间到点就收（M1-14）：换位置会让 sonner 重新挂载、计时从头算，所以按第一次看到的时间兜底；指着提示时不收；一直显示的不收", async () => {
  const { overdueToasts } = await import("../src/lib/toastPlacement.ts");
  const seen = new Map<string | number, number>();
  const list = [{ id: "a" }, { id: "b", duration: 10000 }, { id: "c", duration: Infinity }, { id: "d", type: "loading" }];
  assert.deepEqual(overdueToasts(list, seen, 1000, false), [], "第一次看到：记下时间");
  assert.equal(seen.get("a"), 1000);
  assert.deepEqual(overdueToasts(list, seen, 5500, false), [], "默认 4 秒 + 1 秒余量内不收");
  assert.deepEqual(overdueToasts(list, seen, 6100, false), ["a"]);
  assert.deepEqual(overdueToasts(list, seen, 6100, true), [], "鼠标停在提示上不收");
  assert.deepEqual(overdueToasts(list, seen, 12100, false), ["a", "b"]);
  assert.deepEqual(overdueToasts(list, seen, 1e9, false), ["a", "b"], "无限时长和加载中的不收");
  overdueToasts([{ id: "b" }], seen, 1e9, false);
  assert.ok(!seen.has("a"), "不在了的忘掉");
});

test("窄屏没有对话框时避开输入框：提示放在输入框上面，不盖住「+」和发送", () => {
  const vw = 420, vh = 860;
  const composer = { left: 16, top: 720, right: 404, bottom: 840 };
  const p = placeToasts({ vw, vh, height: 56, layers: [composer], controls: [composer] });
  const box = toastBox(p, { vw, vh, height: 56 });
  assert.ok(box.bottom <= composer.top, JSON.stringify({ box, composer }));
});

test("吸底保存栏（界面扫描 I1）：420 宽保存后的提示放在保存栏上面，「保存」随时点得到；1280 宽也不压保存栏，几条叠起来也一样", () => {
  for (const [vw, vh] of [[420, 860], [768, 860], [1280, 860]] as const) {
    // 「Kumi 助手」页的吸底保存栏：主区全宽、高 57
    const bar = { left: vw <= 600 ? 0 : 260, top: vh - 57, right: vw, bottom: vh };
    for (const height of [56, 56 * 3 + 28]) {
      const p = placeToasts({ vw, vh, height, layers: [bar], controls: [bar] });
      const b = toastBox(p, { vw, vh, height });
      assert.ok(!hit(b, bar), JSON.stringify({ vw, height, b, bar }));
      assert.ok(b.top >= 0, "不出窗口顶部");
    }
  }
});

test("吸底保存栏的 data-sticky-actions：吸底（sticky / fixed + bottom-*）的元素都标了，提示的量法认它（design-lint 规则 17 的另一半）", async () => {
  const { readFileSync } = await import("node:fs");
  const sonner = readFileSync(new URL("../src/components/ui/sonner.tsx", import.meta.url), "utf8");
  assert.match(sonner, /const BARS = "\[data-composer-root\], \[data-sticky-actions\](?:, \[data-toast-avoid\])?"/);
  for (const p of ["src/features/settings/assistant/AssistantPage.tsx", "src/features/agents/editor/UnsavedBar.tsx", "src/features/cards/QuestionCard.tsx", "src/features/cards/CardView.tsx", "src/features/conversation/ApprovalCard.tsx"])
    assert.match(readFileSync(new URL("../" + p, import.meta.url), "utf8"), /data-sticky-actions/, p);
});
