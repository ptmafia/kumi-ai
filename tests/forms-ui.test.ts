// 表单编辑器的纯函数（docs/superpowers/specs/2026-11-18-official-modules-design.md §7「编辑器」、静态稿 03）：
//   - 左栏题目树：按步骤分组，步骤上写跳转规则数，题目带题号与题型；开始页 / 结束页单列；
//   - 加题：字段名（key）不和已有的撞；插在选中题后面；
//   - 语言页：列出每种已启用语言还缺几段译文（默认语言不算）；
//   - 结构操作（移动、复制、删除、换题型）与编辑器的撤销栈。
import test from "node:test";
import assert from "node:assert/strict";
import { createBlankForm, createEnding, createQuestion, createStep, createWelcome, type FormDef } from "../shared/forms/form.ts";
import { addQuestion, missingTranslations, questionTree } from "../src/features/forms/model.ts";
import { duplicateItem, moveItem, removeItem, convertQuestion, removeStep } from "../src/features/forms/editor/ops.ts";
import { historyPush, historyRedo, historyUndo, initialHistory } from "../src/features/forms/editor/history.ts";

function sample(): FormDef {
  const f = createBlankForm("zh-CN", "满意度");
  const s1 = f.steps[0]!;
  s1.items = [createQuestion("nps", "nps"), createQuestion("single", "q1")];
  const s2 = createStep(2);
  s2.items = [createQuestion("textarea", "q2")];
  f.steps.push(s2);
  const sorry = createEnding();
  f.endings.push(sorry);
  s1.logic = [
    { id: "l1", match: "all", conditions: [{ questionId: s1.items[0]!.id, op: "lt", value: 7 }], goTo: sorry.id },
    { id: "l2", match: "all", conditions: [{ questionId: s1.items[0]!.id, op: "gt", value: 8 }], goTo: s2.id },
  ];
  return f;
}

test("question tree groups by step with logic counts", () => {
  const f = sample();
  f.welcome = createWelcome();
  const tree = questionTree(f, "zh-CN");
  assert.equal(tree.welcome?.enabled, true);
  assert.equal(tree.steps.length, 2);
  assert.equal(tree.steps[0]!.logicCount, 2);
  assert.equal(tree.steps[1]!.logicCount, 0);
  assert.deepEqual(
    tree.steps.map((s) => s.items.map((i) => [i.number, i.type])),
    [
      [
        [1, "nps"],
        [2, "single"],
      ],
      [[3, "textarea"]],
    ],
  );
  assert.equal(tree.steps[0]!.title, "第 1 步");
  assert.equal(tree.questionCount, 3);
  assert.equal(tree.endings.length, 2);
  // 结束页写有几条规则跳到它（「NPS ≤ 6 · 致歉」那种由规则到达的结束页）
  assert.equal(tree.endings[1]!.incoming, 1);
  // 说明块不占题号
  f.steps[1]!.items.unshift({ kind: "note", id: "n1", content: { "zh-CN": "说明" } });
  const t2 = questionTree(f, "zh-CN");
  assert.deepEqual(
    t2.steps[1]!.items.map((i) => [i.kind, i.number]),
    [
      ["note", null],
      ["question", 3],
    ],
  );
  // 编辑语言缺译文时回退默认语言
  const first = f.steps[0]!.items[0]!;
  if (first.kind === "question") first.title = { "zh-CN": "推荐意愿" };
  assert.equal(questionTree(f, "ja-JP").steps[0]!.items[0]!.title, "推荐意愿");
});

test("add question picks unique key", () => {
  const f = sample();
  // 已有 nps、q1、q2：新题是 q3，再加一个是 q4
  const a = addQuestion(f, "single", { stepIndex: 0, afterId: f.steps[0]!.items[0]!.id });
  const qa = a.form.steps[0]!.items[1]!;
  assert.equal(qa.kind === "question" && qa.key, "q3");
  assert.equal(qa.id, a.id);
  const b = addQuestion(a.form, "email", { stepIndex: 1 });
  const qb = b.form.steps[1]!.items.at(-1)!;
  assert.equal(qb.kind === "question" && qb.key, "q4");
  // 原表单不变（不可变更新）
  assert.equal(f.steps[0]!.items.length, 2);
  // 复制一题：新 id、新 key，不撞
  const c = duplicateItem(b.form, qa.id);
  const keys = c.form.steps.flatMap((s) => s.items.flatMap((i) => (i.kind === "question" ? [i.key] : [])));
  assert.equal(new Set(keys).size, keys.length, keys.join(","));
  assert.notEqual(c.id, qa.id);
});

test("languages panel lists missing translations", () => {
  const f = sample();
  f.locales = ["zh-CN", "en-US", "ja-JP"];
  // 只把标题译成英文
  f.title = { ...f.title, "en-US": "Satisfaction" };
  const rows = missingTranslations(f);
  assert.deepEqual(
    rows.map((r) => r.locale),
    ["en-US", "ja-JP"],
    "默认语言不列",
  );
  const en = rows.find((r) => r.locale === "en-US")!;
  const ja = rows.find((r) => r.locale === "ja-JP")!;
  assert.ok(en.total > 0);
  assert.equal(en.missing, ja.missing - 1, "英文多译了一段");
  assert.equal(en.total - en.missing, en.done);
  // 新建题目自带六种语言的默认文字：只有用户写的那几段缺
  assert.ok(ja.missing > 0);
});

test("ops: move across steps, remove clears logic, convert keeps title, remove step drops jumps to it", () => {
  const f = sample();
  const nps = f.steps[0]!.items[0]!.id;
  const q1 = f.steps[0]!.items[1]!.id;
  // 第 1 步最后一题下移：进第 2 步开头
  const moved = moveItem(f, q1, 1);
  assert.equal(moved.steps[1]!.items[0]!.id, q1);
  assert.equal(f.steps[0]!.items[1]!.id, q1, "不改原表单");
  // 删掉 NPS：引用它的规则一起删掉
  const removed = removeItem(f, nps);
  assert.equal(removed.steps[0]!.logic.length, 0);
  // 换题型：标题与必答保留，key 不变
  const conv = convertQuestion(f, q1, "dropdown");
  const it = conv.steps[0]!.items[1]!;
  assert.ok(it.kind === "question" && it.type === "dropdown" && it.key === "q1");
  // 删第 2 步：跳到它的规则不留
  const noStep = removeStep(f, 1);
  assert.equal(noStep.steps.length, 1);
  assert.ok(noStep.steps[0]!.logic.every((r) => r.goTo !== f.steps[1]!.id));
});

test("editor history: push coalesces typing on the same field, undo / redo walk the stack", () => {
  const a = { n: 1 };
  const b = { n: 2 };
  const c = { n: 3 };
  let h = initialHistory<{ n: number }>();
  h = historyPush(h, a, { key: "title", at: 1000 });
  h = historyPush(h, b, { key: "title", at: 1500 }); // 同一处连续输入：并成一步
  assert.equal(h.past.length, 1);
  h = historyPush(h, b, { key: "desc", at: 1600 });
  assert.equal(h.past.length, 2);
  const u = historyUndo(h, c)!;
  assert.deepEqual(u.value, b);
  assert.equal(u.history.future.length, 1);
  const r = historyRedo(u.history, u.value)!;
  assert.deepEqual(r.value, c);
  assert.equal(historyUndo(initialHistory(), a), null, "没有可撤销的");
  // 新的改动清空重做
  assert.equal(historyPush(u.history, b, { at: 9000 }).future.length, 0);
});
