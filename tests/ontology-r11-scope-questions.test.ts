// 真实模型走查 11 一般 8：构建助手第 1 步的选择题。
// - 搭场景时不问时区、币种（场景跟公共本体）：这个对话在搭场景、或表单在问场景名时自动去掉这两题；
// - 场景名的选项不要求「依据」（说明）；
// - 选项说明只重复选项名的去掉（时区「北京时间（Asia/Shanghai）」说明写「Asia/Shanghai」）；
// - 选项里的金额写成 ¥（「18.82 元/人」→「¥18.82/人」）。
import test from "node:test";
import assert from "node:assert/strict";
import { normalizeFormSchema } from "../shared/schema-form.ts";
import { decisionFormProblems, repairDecisionForm, repeatsTitle, yuanToSymbol } from "../shared/ontology/decisions.ts";

const problemsOf = (raw: unknown, o: { step?: number; scenario?: boolean } = {}) => {
  const r = normalizeFormSchema(repairDecisionForm(raw, o).form);
  if (!r.ok) return [`表单不对：${r.error.message}`];
  return decisionFormProblems(r.schema).map((p) => p.problem);
};

/** 走查 11 A 的第 1 步：场景名、要回答的问题、时区、币种 */
const scopeForm = () => ({
  type: "object",
  "x-kumi-step": 1,
  "x-kumi-accept-recommended": true,
  properties: {
    scenario_name: {
      type: "string",
      title: "这个场景叫什么",
      // 起名题看声明（WP10，审计 #122），不按「场景叫什么」字眼认
      "x-kumi-kind": "name",
      default: "member_points",
      "x-kumi-reason": "和你说的业务一致",
      oneOf: [
        { const: "member_points", title: "会员积分", "x-kumi-recommended": true },
        { const: "loyalty", title: "会员忠诚度" },
        { const: "custom", title: "自己填", "x-kumi-other": true },
      ],
    },
    timezone: {
      type: "string",
      title: "报表按哪个时区",
      default: "Asia/Shanghai",
      "x-kumi-reason": "门店都在国内",
      oneOf: [
        { const: "Asia/Shanghai", title: "北京时间（Asia/Shanghai）", description: "Asia/Shanghai", "x-kumi-recommended": true },
        { const: "UTC", title: "UTC", description: "UTC" },
      ],
    },
    currency: {
      type: "string",
      title: "币种",
      default: "CNY",
      "x-kumi-reason": "门店都在国内",
      oneOf: [
        { const: "CNY", title: "人民币（CNY）", "x-kumi-recommended": true },
        { const: "USD", title: "美元（USD）" },
      ],
    },
  },
});

test("表单在问场景名：时区、币种两题自动去掉；场景名选项不写说明也不退回", () => {
  const r = repairDecisionForm(scopeForm(), { step: 1 });
  const props = Object.keys((r.form as { properties: object }).properties);
  assert.deepEqual(props, ["scenario_name"]);
  assert.ok(r.changes.some((c) => /不问时区、币种/.test(c)), r.changes.join("\n"));
  assert.deepEqual(problemsOf(scopeForm(), { step: 1 }), []);
});

test("这个对话已经建了场景：时区、币种去掉；搭公共本体时照样问（选项只重复选项名的说明去掉）", () => {
  const coreForm = () => {
    const f = scopeForm() as any;
    delete f.properties.scenario_name;
    f.properties.questions = { type: "string", title: "你们最常问的问题", "x-kumi-widget": "textarea" };
    return f;
  };
  const inScenario = repairDecisionForm(coreForm(), { step: 1, scenario: true });
  assert.deepEqual(Object.keys((inScenario.form as any).properties), ["questions"]);
  const inCore = repairDecisionForm(coreForm(), { step: 1 }).form as any;
  assert.deepEqual(Object.keys(inCore.properties).sort(), ["currency", "questions", "timezone"]);
  assert.equal(inCore.properties.timezone.oneOf[0].description, undefined, "说明只重复了选项名");
  assert.deepEqual(problemsOf(coreForm(), { step: 1 }), []);
});

test("选项里的金额写成 ¥；说明有选项名以外的信息时保留", () => {
  assert.equal(yuanToSymbol("18.82 元/人"), "¥18.82/人");
  assert.equal(yuanToSymbol("上个月约 5 万元"), "上个月约 ¥5 万");
  assert.equal(yuanToSymbol("元旦活动"), "元旦活动");
  assert.equal(repeatsTitle("北京时间", "门店都在国内，按北京时间算"), false);
  const form = {
    type: "object",
    "x-kumi-step": 5,
    "x-kumi-accept-recommended": true,
    properties: {
      basis: {
        type: "string",
        title: "单客成本按哪个口径算",
        default: "visitors",
        "x-kumi-reason": "到店人数最全，18.82 元/人",
        oneOf: [
          { const: "visitors", title: "花费 ÷ 到店人数", description: "上个月 18.82 元/人", "x-kumi-recommended": true },
          { const: "orders", title: "花费 ÷ 下单人数", description: "上个月 41.3 元/人" },
        ],
      },
    },
  };
  const f = repairDecisionForm(form).form as any;
  assert.equal(f.properties.basis.oneOf[0].description, "上个月 ¥18.82/人");
  assert.equal(f.properties.basis["x-kumi-reason"], "到店人数最全，¥18.82/人");
});
