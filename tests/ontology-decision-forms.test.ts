// 选择题表单不再死循环（真实模型走查 8，阻断 1）：
// - "x-kumi-recommended": false 当作没写；选项的错误写清哪一题、哪个选项、哪个键、怎么改；
// - 构建助手的表单先机械修补（default 就是推荐项、补「全部按推荐」、没写步骤时用构建进度的步骤）；
// - 多选是勾选清单（基准问题整批勾选）：2–20 项，选项不要求数字；
// - 同一题第 2 次被退回起给一份按当前内容改好的完整表单，照抄就能通过；
// - 回放走查 8 第 1 轮模型实际提交的表单：每一种都能通过，或者拿到可以照做的改法。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { normalizeFormSchema, type FormSchema } from "../shared/schema-form.ts";
import { decisionFormProblems, decisionProblemsText, exampleDecisionForm, repairDecisionForm, DECISION_FALLBACK } from "../shared/ontology/decisions.ts";
import { translate } from "../shared/i18n/index.ts";

const recorded = JSON.parse(readFileSync(new URL("./fixtures/ontology/real-walk-8-ask-user.json", import.meta.url), "utf8")).calls as { title: string; form: unknown }[];

/** 表单定义的错误：源文案 + 给模型看的改法（hint），与 ask_user 退回时写的一样 */
const err = (raw: unknown) => {
  const r = normalizeFormSchema(raw);
  return r.ok ? null : `${translate("zh", r.error.message, r.error.params)}。${r.error.hint ?? ""}`;
};
/** 构建助手那条路：修补 → 规范化 → 选择题规则；返回 null = 能问出去 */
const builderCheck = (raw: unknown, step?: number): string | null => {
  const r = normalizeFormSchema(repairDecisionForm(raw, { step }).form);
  if (!r.ok) return translate("zh", r.error.message, r.error.params);
  const p = decisionFormProblems(r.schema);
  return p.length ? decisionProblemsText(p) : null;
};

const field = (opts: unknown[], extra: Record<string, unknown> = {}) => ({ type: "object", properties: { scope: { type: "string", title: "这套本体主要回答什么", oneOf: opts, ...extra } } });

test("x-kumi-recommended: false 当作没写，规范化后去掉", () => {
  const r = normalizeFormSchema(field([{ const: "a", title: "A", "x-kumi-recommended": false }, { const: "b", title: "B", "x-kumi-recommended": true }], { default: "b" }));
  assert.equal(r.ok, true, r.ok ? "" : r.error.message);
  if (!r.ok) return;
  const opts = (r.schema.properties.scope as { oneOf: Record<string, unknown>[] }).oneOf;
  assert.equal("x-kumi-recommended" in opts[0], false);
  assert.equal(opts[1]["x-kumi-recommended"], true);
  // 多选同理
  const m = normalizeFormSchema({ type: "object", properties: { p: { type: "array", default: ["a"], items: { oneOf: [{ const: "a", "x-kumi-recommended": true }, { const: "b", "x-kumi-recommended": false }] } } } });
  assert.equal(m.ok, true, m.ok ? "" : m.error.message);
});

test("选项的错误写清哪一题、哪个选项、哪个键、怎么改", () => {
  assert.match(err(field([{ const: "a", title: "合作花得值不值", "x-kumi-recommended": "yes" }]))!, /字段「scope」的 oneOf 第 1 个选项的「x-kumi-recommended」只能写 true/);
  assert.match(err(field([{ const: "a", title: "A", recommended: true }]))!, /字段「scope」的 oneOf 第 1 个选项有不认识的键「recommended」/);
  assert.match(err(field([{ title: "A" }]))!, /字段「scope」的 oneOf 第 1 个选项的「const」要是文字/);
  assert.match(err(field(["a", "b"]))!, /字段「scope」的 oneOf 第 1 个选项要是对象 \{ "const"/);
  assert.match(err(field([{ const: "a", title: "A", description: "说".repeat(301) }]))!, /第 1 个选项的「description」要是不超过 300 字的文字/);
  assert.match(err(field([]))!, /字段「scope」的 oneOf 是空数组/);
  assert.match(err(field([{ const: "a", title: "A", "x-kumi-recommended": true }, { const: "b", title: "B" }], { default: "b" }))!, /推荐项是 "a"，把 "default" 也写成 "a"/);
  assert.match(err(field([{ const: "a", title: "A", "x-kumi-recommended": true }, { const: "b", title: "B", "x-kumi-recommended": true }], { default: "a" }))!, /现在有 2 个（a、b）/);
});

test("构建助手的修补：default 就是推荐项、只有推荐标记时补 default、补「全部按推荐」、没写步骤时用构建进度的步骤", () => {
  const raw = {
    type: "object",
    properties: {
      tz: { type: "string", title: "报表时区", default: "Asia/Shanghai", "x-kumi-reason": "国内平台", oneOf: [{ const: "Asia/Shanghai", title: "北京时间", description: "12 位达人都在国内" }, { const: "UTC", title: "UTC", description: "差 8 小时" }] },
      cur: { type: "string", title: "币种", "x-kumi-reason": "报价是人民币", oneOf: [{ const: "CNY", title: "人民币", description: "合计 8.98 万元", "x-kumi-recommended": true }, { const: "USD", title: "美元", description: "约 1.26 万美元" }] },
      ps: { type: "array", title: "平台", "x-kumi-reason": "名单里都有", default: ["xhs", "dy"], items: { oneOf: [{ const: "xhs", title: "小红书", description: "5 位" }, { const: "dy", title: "抖音", description: "4 位" }, { const: "bili", title: "B 站", description: "3 位" }] } },
    },
  };
  const { form, changes } = repairDecisionForm(raw, { step: 1 });
  const f = form as any;
  assert.equal(f["x-kumi-accept-recommended"], true);
  assert.equal(f["x-kumi-step"], 1);
  assert.equal(f.properties.tz.oneOf[0]["x-kumi-recommended"], true);
  assert.equal(f.properties.cur.default, "CNY");
  assert.deepEqual(f.properties.ps.items.oneOf.filter((o: any) => o["x-kumi-recommended"]).map((o: any) => o.const), ["xhs", "dy"]);
  assert.ok(changes.length >= 4);
  assert.equal((raw as any).properties.tz.oneOf[0]["x-kumi-recommended"], undefined, "不改传入的对象");
  assert.equal(builderCheck(raw, 1), null);
  // 模型自己写了步骤时不覆盖
  assert.equal((repairDecisionForm({ ...raw, "x-kumi-step": 6 }, { step: 1 }).form as any)["x-kumi-step"], 6);
});

test("没有推荐项的改法照他们自己的选项写；default 不是选项时写清", () => {
  const p = decisionFormProblems({ type: "object", "x-kumi-accept-recommended": true, "x-kumi-step": 1, properties: { scope: { type: "string", title: "这套本体主要回答什么", "x-kumi-reason": "x", oneOf: [{ const: "cost", title: "花得值不值", description: "a" }, { const: "roster", title: "达人库", description: "b" }] } } } as FormSchema);
  const rec = p.find((x) => /没有推荐项/.test(x.problem))!;
  assert.match(rec.problem, /「这套本体主要回答什么」（scope）没有推荐项/);
  assert.match(rec.fix, /推荐「花得值不值」就写 "default": "cost"/);
  const bad = decisionFormProblems({ type: "object", "x-kumi-accept-recommended": true, "x-kumi-step": 1, properties: { scope: { type: "string", title: "范围", default: "both", "x-kumi-reason": "x", oneOf: [{ const: "cost", title: "A", description: "a" }, { const: "roster", title: "B", description: "b" }] } } } as FormSchema);
  assert.match(bad.find((x) => /没有推荐项/.test(x.problem))!.fix, /default "both" 不是这题的选项/);
});

test("没写步骤、口径题的选项没有数字：改法提示第 1 步加 x-kumi-step: 1、不是口径题就改种类", () => {
  // 走查 10：只有口径题要求数字（种类看声明，WP10）
  const p = decisionFormProblems({ type: "object", "x-kumi-accept-recommended": true, properties: { scope: { type: "string", title: "收入按哪种口径算", "x-kumi-kind": "metric", default: "a", "x-kumi-reason": "x", oneOf: [{ const: "a", title: "A", description: "只看名单", "x-kumi-recommended": true }, { const: "b", title: "B", description: "2 个" }] } } } as FormSchema);
  assert.match(p.map((x) => x.fix).join(), /加 "x-kumi-step": 1/);
  assert.match(p.map((x) => x.fix).join(), /"x-kumi-kind" 改成 "structure"/);
  // 没声明种类：退回要求声明，改法同样提示第 1 步
  const q = decisionFormProblems({ type: "object", "x-kumi-accept-recommended": true, properties: { scope: { type: "string", title: "收入按哪种口径算", default: "a", "x-kumi-reason": "x", oneOf: [{ const: "a", title: "A", description: "只看名单", "x-kumi-recommended": true }, { const: "b", title: "B", description: "2 个" }] } } } as FormSchema);
  assert.match(q.map((x) => x.problem).join(), /没写题目种类/);
  assert.match(q.map((x) => x.fix).join(), /加 "x-kumi-step": 1/);
});

/** 第 8 步：15 道基准问题整批勾选 */
const questions = ["上个月各平台达人的单次互动成本", "小红书上粉丝最多的达人是谁", "哪个达人最贵", "B 站达人的平均报价", "上个月合作费用合计", "各平台合作次数", "抖音达人的千次曝光成本", "哪个达人的互动最多", "上个月曝光合计", "报价最高的 3 位达人", "各平台平均粉丝数", "哪次合作最划算", "上个月互动合计", "达人名单一共多少人", "单次互动成本最高的达人"];
const checklist = (n = 15, extra: Record<string, unknown> = {}) => ({
  type: "object",
  "x-kumi-accept-recommended": true,
  "x-kumi-step": 8,
  properties: {
    keep: {
      type: "array",
      title: "这些基准问题保留哪些",
      "x-kumi-reason": "都能用现在的数据回答",
      default: questions.slice(0, n),
      items: { oneOf: questions.slice(0, n).map((q, i) => ({ const: `q${i + 1}`.replace(/^q/, "q"), title: q, description: i % 2 ? "能回答 · 用到达人、合作" : "能回答 · 用到单次互动成本" })) },
      ...extra,
    },
  },
});

test("勾选清单（多选）：15 道基准问题整批勾选能通过，选项不要求数字；超过 20 项退回", () => {
  const f = checklist();
  (f.properties.keep as any).default = (f.properties.keep as any).items.oneOf.map((o: any) => o.const);
  assert.equal(builderCheck(f), null);
  const big = { ...checklist(), properties: { keep: { ...(checklist().properties.keep as any), items: { oneOf: Array.from({ length: 21 }, (_, i) => ({ const: `q${i}`, title: `题 ${i}`, description: "能回答" })) }, default: ["q0"] } } };
  assert.match(builderCheck(big)!, /多选（勾选清单）2–20 项/);
  // 单选放 15 个选项：改法写清改成多选
  const single = { type: "object", "x-kumi-accept-recommended": true, "x-kumi-step": 8, properties: { keep: { type: "string", title: "保留哪些", "x-kumi-reason": "x", default: "q1", oneOf: questions.map((q, i) => ({ const: `q${i}`, title: q, description: `第 ${i} 道`, ...(i === 1 ? { "x-kumi-recommended": true } : {}) })) } } };
  assert.match(builderCheck(single)!, /改成多选：\{"type":"array"/);
});

test("同一题又被退回：改好的完整表单照抄就能通过；还要补内容时写清哪几处", () => {
  const raw = { type: "object", properties: { a: { type: "string", title: "收入按哪种算", enum: ["gross", "net"] }, b: { type: "string", title: "请定义 ROAS" } } };
  const ex = exampleDecisionForm(raw, { step: 1 })!;
  assert.deepEqual(ex.remaining, []);
  assert.equal(builderCheck(ex.form), null);
  assert.ok(ex.changes.some((c) => /去掉了不是选择题的「请定义 ROAS」/.test(c)));
  assert.ok(ex.changes.some((c) => /换成你真正推荐的那个/.test(c)));
  // 第 6 步：选项缺数字是要模型补的
  const six = exampleDecisionForm({ ...raw, "x-kumi-step": 6 })!;
  assert.ok(six.remaining.some((p) => /没有数字依据|没写依据/.test(p.problem)));
  const text = decisionProblemsText(decisionFormProblems(normalizeFormSchema(repairDecisionForm(raw).form).ok ? (normalizeFormSchema(repairDecisionForm(raw).form) as any).schema : null), { example: six });
  assert.match(text, /在它的基础上只改这几处/);
  assert.ok(text.includes(DECISION_FALLBACK));
});

test("回放走查 8 第 1 轮模型实际提交的表单：每一种都能问出去，或者拿到可以照做的改法", () => {
  assert.ok(recorded.length >= 3);
  for (const [i, call] of recorded.entries()) {
    // 第 1 步（update_build_progress 记的步骤）：修补后直接能问；题多于 3 道的（门槛 A07）只剩「超过 3 题」，按示例留前 3 题照抄能过
    const first = builderCheck(call.form, 1);
    if (first) {
      assert.match(first, /一次问了 \d+ 题，超过 3 题/, `第 ${i + 1} 份（第 1 步）：${first}`);
      assert.doesNotMatch(first, /\n2\. /, `第 ${i + 1} 份（第 1 步）只该有题数这一条：${first}`);
      assert.equal(builderCheck(exampleDecisionForm(call.form, { step: 1 })!.form, 1), null, `第 ${i + 1} 份（第 1 步）示例`);
    }
    // 没有构建进度时：要么能问，要么改法里写清怎么改，且改好的示例照抄能过
    const res = builderCheck(call.form);
    if (res) {
      assert.match(res, /改法：/);
      const ex = exampleDecisionForm(call.form)!;
      for (const p of ex.remaining) assert.ok(p.fix.length > 10, p.problem);
      // 按改法补上第 1 步的标记后，示例照抄能过
      assert.equal(builderCheck({ ...ex.form, "x-kumi-step": 1 }), null);
    }
  }
  // 第一份同时写了 true 和 false：以前「字段「scope」的选项不对」，现在不再退回
  assert.equal(err(repairDecisionForm(recorded[0].form).form), null);
});

test("复测 P1-3：口径卡选项里括号带的平台字段名（omni_purchase / purchase / fb_pixel_purchase）挪进说明，标题只留人话；直接写字段名的退回", async () => {
  const { stripTechIds } = await import("../shared/ontology/decisions.ts");
  const real = JSON.parse(readFileSync(new URL("./fixtures/ontology/retest-1014-metric-question.json", import.meta.url), "utf8")) as { title: string; form: unknown };
  const { form } = repairDecisionForm(real.form);
  const norm = normalizeFormSchema(form);
  assert.ok(norm.ok);
  const opts = (norm.schema.properties.meta_conversion_action as { oneOf: { const: string; title: string; description: string }[] }).oneOf;
  assert.deepEqual(opts.map((o) => o.title), ["全渠道购买", "网站购买", "像素购买"]);
  assert.match(opts[0].description, /ROAS 2\.49 · 平台字段：omni_purchase$/);
  assert.match(opts[2].description, /平台字段：fb_pixel_purchase$/);
  assert.equal(decisionFormProblems(norm.schema).filter((p) => /字段名/.test(p.problem)).length, 0);
  // 括号里不是标识的不动
  assert.equal(stripTechIds("最近 7 天（10/07–10/13）").text, "最近 7 天（10/07–10/13）");
  assert.equal(stripTechIds("统一按点击后 7 天（click_7d）").text, "统一按点击后 7 天");
  // 标题直接写字段名（不在括号里）：退回
  const bad = structuredClone(norm.schema) as any;
  bad.properties.meta_conversion_action.oneOf[0].title = "omni_purchase 全渠道购买";
  assert.ok(decisionFormProblems(bad).some((p) => /写了字段名/.test(p.problem)));
});
