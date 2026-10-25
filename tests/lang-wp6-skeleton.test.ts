// WP6（收缩后的范围）：系统搭行、下一步按钮由结构声明、互斥选项声明为单选。
//   - 表格 / 图表的行来自一个结果时由系统按整行引用 + map 搭（show_card 的说明写明；多包一层数组也认）；
//   - 回答里提到的下一步都是按钮：模型在最后单独一行写 {{next:…}}，界面收成回答下面的按钮，给人看的文字（流式、MCP、自动化结果）里不留记号；
//   - 提问卡里只能选一个的选项按字段类型声明为单选（string + enum / oneOf）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { nextLabels } from "../shared/next-steps.ts";
import { createToolMarkupStream, stripToolMarkup } from "../shared/tool-markup.ts";
import { humanText } from "../shared/human-text.ts";
import { finalAnswerText } from "../shared/final-answer.ts";

const ANSWER = "上周花了 US$10,968，比前一周多。\n\n{{next:看每天的花费}}\n{{ Next : 按活动拆开 }}";

test("下一步记号：按出现顺序去重、最多 3 个、空的不算；不跨行", () => {
  assert.deepEqual(nextLabels(ANSWER), ["看每天的花费", "按活动拆开"]);
  assert.deepEqual(nextLabels("{{next:A}}\n{{next:B}}\n{{next:A}}\n{{next:C}}\n{{next:D}}\n{{next:  }}"), ["A", "B", "C"]);
  assert.deepEqual(nextLabels("{{next:跨\n行}}"), []);
});

test("给人看的文字里不留下一步记号（整段与流式，流式时半截记号先压着）；别的花括号不动", () => {
  assert.equal(stripToolMarkup(ANSWER), "上周花了 US$10,968，比前一周多。");
  assert.equal(humanText(ANSWER), "上周花了 US$10,968，比前一周多。");
  assert.equal(stripToolMarkup("ROAS {x} 和 {{别的}} 不动"), "ROAS {x} 和 {{别的}} 不动");
  for (const size of [1, 2, 3, 7, 50]) {
    let out = "";
    const s = createToolMarkupStream((d) => (out += d));
    for (let i = 0; i < ANSWER.length; i += size) {
      s.push(ANSWER.slice(i, i + size));
      assert.doesNotMatch(out, /\{\{|\{$/, `分块 ${size}：半截记号不推出去`);
    }
    s.flush();
    assert.equal(out.trim(), "上周花了 US$10,968，比前一周多。", `分块 ${size}`);
  }
});

test("别处读最终回答（MCP、自动化、子 Agent、评估）看不到记号", () => {
  const msgs = [{ id: "a", role: "assistant", data: { role: "assistant", content: [{ type: "text", text: ANSWER }] } }];
  assert.equal(finalAnswerText(msgs as never), "上周花了 US$10,968，比前一周多。");
});

test("界面：回答里的下一步收成按钮（最多 3 个），正文不显示记号", async () => {
  const { buildTurns } = await import("../src/features/conversation/model.ts");
  const { createLabeler } = await import("../src/features/conversation/labels.ts");
  const { workLayout } = await import("../src/features/conversation/workLayout.ts");
  const m = (id: string, role: string, data: Record<string, unknown>) => ({ id, role, content: "", data: { role, ...data }, runId: "r1", createdAt: 1 });
  const turns = buildTurns({
    messages: [m("u", "user", { content: [{ type: "text", text: "上周花了多少？" }] }), m("a", "assistant", { content: [{ type: "text", text: ANSWER }], stopReason: "stop" })],
    running: false, partial: "", tools: {}, approvals: [], notices: [], error: null, label: createLabeler([] as never),
  } as never);
  const text = turns.flatMap((t: any) => t.items).find((i: any) => i.type === "text");
  assert.equal(text.markdown, "上周花了 US$10,968，比前一周多。");
  assert.deepEqual(text.next, ["看每天的花费", "按活动拆开"]);
  assert.deepEqual(workLayout(turns.at(-1)!).answerNext, ["看每天的花费", "按活动拆开"]);
});

test("给模型的规则：下一步都做成按钮、正文不问「要不要」；互斥选项是单选；行来自一个结果时整行引用", async () => {
  const { KUMI_PROMPT } = await import("../server/engine/kumi.ts");
  assert.match(KUMI_PROMPT, /下一步都做成按钮：写在回答最后，每个单独一行 \{\{next:/);
  assert.match(KUMI_PROMPT, /正文里不问「要不要…」/);
  assert.doesNotMatch(KUMI_PROMPT, /结尾最多一句问一个下一步/);
  const { askUserTool } = await import("../server/engine/cards/ask-user.ts");
  assert.match(askUserTool().description, /options that exclude each other .* are a single choice — type string with enum \/ oneOf/);
  const { showCardTool } = await import("../server/engine/cards/show-card.ts");
  assert.match(showCardTool().description, /let the system build them — rows: \{ "\$ref": "s3#\/rows", "map"/);
});

test("卡片：整行引用多包了一层数组（rows: [{ $ref, map }]）照样当整行引用", async () => {
  const { prepareCardArgs, parseCardSpec } = await import("../shared/cards/schema.ts");
  const raw = { type: "table", title: "t", data: { columns: [{ key: "d", label: "日期", type: "date" }, { key: "v", label: "花费", type: "currency" }], rows: [{ $ref: "s1#/rows", map: { d: "/date", v: "/value" } }] } };
  const p = parseCardSpec(prepareCardArgs(raw));
  assert.ok(p.ok, p.ok ? "" : p.error);
  assert.deepEqual((prepareCardArgs(raw) as any).data.rows, { $ref: "s1#/rows", map: { d: "/date", v: "/value" } });
});

// 3008 2026-10-25（session_40b90fc4… seq 315）：DeepSeek Flash 重写回答时在末尾单独一行写了「{{on the Deleting conditionless code comments}}」，
// 不是下一步记号，原样显示在回答末尾。单独占一行的 {{…}} 不是已知指令就不显示（整段与流式都一样）；合并标签 {{unsubscribe}}、行内、代码里的不动
const STRAY_BODY = "结论先说：昨天（10/24）花费是 US$13,050。\n\n如果你说的 7 天是另一个区间，告诉我，我按新的区间重新算。";
const STRAY = `${STRAY_BODY}\n\n{{on the Deleting conditionless code comments}}`;

test("单独一行、不认识的 {{…}} 不显示（整段、humanText、和下一步记号混在一起）", () => {
  assert.equal(stripToolMarkup(STRAY), STRAY_BODY);
  assert.equal(humanText(STRAY), STRAY_BODY);
  const mixed = `${STRAY_BODY}\n\n{{next:按 10/20 重算}}\n  {{下一步：看 ROAS}}  \n{{next:看 ROAS}}`;
  assert.equal(stripToolMarkup(mixed), STRAY_BODY);
  assert.deepEqual(nextLabels(mixed), ["按 10/20 重算", "看 ROAS"]);
});

test("合并标签、行内的、代码里的 {{…}} 照留", () => {
  const mail = "邮件正文：\n\n你好 {{first_name}}，新品上架了。\n{{unsubscribe}}\n{{ customer.name }}";
  assert.equal(stripToolMarkup(mail), mail);
  const code = "模板这样写：\n\n```\n{{on the left side}}\n```";
  assert.equal(stripToolMarkup(code), code);
  assert.equal(stripToolMarkup("按 {{on the left}} 写"), "按 {{on the left}} 写");
});

test("流式：单独一行的 {{…}} 写完前先压着，不闪现；合并标签写完后照常放出去", () => {
  for (const size of [1, 2, 3, 7, 50]) {
    for (const text of [STRAY, STRAY.replace("\n\n{{", "\n{{")]) {
      let out = "";
      const s = createToolMarkupStream((d) => (out += d));
      for (let i = 0; i < text.length; i += size) {
        s.push(text.slice(i, i + size));
        assert.doesNotMatch(out, /\{/, `分块 ${size}：不推出去`);
      }
      s.flush();
      assert.equal(out.trim(), STRAY_BODY, `分块 ${size}`);
    }
    let mail = "";
    const m = createToolMarkupStream((d) => (mail += d));
    for (let i = 0; i < "你好\n{{unsubscribe}}\n谢谢".length; i += size) m.push("你好\n{{unsubscribe}}\n谢谢".slice(i, i + size));
    m.flush();
    assert.equal(mail, "你好\n{{unsubscribe}}\n谢谢", `分块 ${size}`);
  }
});
