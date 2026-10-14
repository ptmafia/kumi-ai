// 正文里露出的实现细节（2026-10-14 走查 P1-1、复测 14–16）：shared/implementation-leak.ts
import test from "node:test";
import assert from "node:assert/strict";
import { implementationLeaks } from "../shared/implementation-leak.ts";

test("走查里出现过的实现细节都能认出来", () => {
  const cases: [string, string][] = [
    ["我刚用 compute_metric 算了一下：ROAS 2.3", "compute_metric"],
    ["按 store.city 拆开看，上海最好", "store.city"],
    ["按 marketing_initiative 归组", "marketing_initiative"],
    ["（公共本体 core v11，平台口径 v1）", "core v11"],
    ["我刚用 core 本体试算", "core"],
    ["返回 `truncated: true`、0 行", "truncated: true"],
    ["之前取数超 256KB 报错", "256KB"],
    ["预览跑在端口 4173 上", "端口 4173"],
    ["文件在 /home/user/projects/app 里", "/home/user"],
    ["按技能文件 references/definitions.md 的写法", "references/definitions.md"],
    ["应用里调 kumi.user.get() 拿到当前用户", "kumi.user.get("],
    ["per the shared ontology `core` v11", "`core`"],
  ];
  for (const [text, want] of cases) assert.ok(implementationLeaks(text).some((x) => x.includes(want) || want.includes(x)), `${text} → ${implementationLeaks(text)}`);
});

test("本体英文名紧贴汉字（按community）才算；业务话、品牌名、链接、文件名、代码块不算", () => {
  assert.deepEqual(implementationLeaks("按community 拆开，新品尝鲜群最好", { names: ["community", "store"] }), ["community"]);
  assert.deepEqual(implementationLeaks("Meta 昨天花了 $8,612.92，ROAS（平台口径）2.34。", { names: ["campaign"] }), []);
  assert.deepEqual(implementationLeaks("详见 [报表](https://example.com/a_b.c) 或 report_2025.csv，邮件 a_b@x.com"), []);
  assert.deepEqual(implementationLeaks("示例：\n```js\nkumi.user.get()\nconst a_b = 1\n```\n就这样"), []);
  assert.deepEqual(implementationLeaks("The core message is simple: spend fell 12%."), []);
  assert.deepEqual(implementationLeaks("utm_source 写 newsletter 就行"), []);
});

test("用户问题里写了的词可以照写", () => {
  assert.deepEqual(implementationLeaks("compute_metric 是按本体口径算数的工具。", { question: "compute_metric 是干嘛的？" }), []);
});

test("日文回答里写中文的「本体」「公共本体」算；「本体価格」不算", () => {
  assert.deepEqual(implementationLeaks("公共本体（共通）の下単転換率は 25.2% です。"), ["公共本体"]);
  assert.deepEqual(implementationLeaks("本体の定義によると、新品グループが最も高いです。"), ["本体"]);
  assert.deepEqual(implementationLeaks("本体価格は 3,000 円です。"), []);
});

test("接入数据 / 建应用时，在建的动作名、字段名不算外露（工具名、core、路径照样算）", () => {
  assert.deepEqual(implementationLeaks("小红书的集成建好了（读动作 list_notes）。", { technical: true }), []);
  assert.deepEqual(implementationLeaks("小红书的集成建好了（读动作 list_notes）。"), ["list_notes"]);
  assert.ok(implementationLeaks("我用 compute_metric 试了一下", { technical: true }).includes("compute_metric"));
});
