/**
 * 走查 K-50：示例 Agent、示例工具、示例技能按创建者的语言写入；团队里用别的语言的人看到的却是创建者的语言（中日混排）。
 * 前端按看的人的界面语言显示这些示例内容——只换没被改过的字段（值仍等于某种语言的示例原文），改过的照存的显示。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { translate } from "../shared/i18n/index.ts";
import { localizeExamples } from "../shared/example-content.ts";

const zh = (s: string) => s;
const agent = { id: "a", kind: "agent", name: zh("落地页诊断助手"), data: { description: zh("分析转化漏斗与流量质量，给出有依据、可验证的优化建议。"), starters: [zh("诊断本周落地页的转化漏斗"), "我自己加的"], providerId: "demo" } } as any;
const tool = { id: "t", kind: "tool", name: zh("示例营销指标"), data: { builtin: "metrics_demo", description: zh("返回明确标注为示例的落地页与渠道数据，用来验证工具调用流程。") } } as any;
const renamed = { id: "t2", kind: "tool", name: "我的指标", data: { builtin: "calculator", description: zh("计算加减乘除、转化率和变化率。") } } as any;

test("中文创建的示例内容，日文界面显示日文", () => {
  const [a, t1, t2] = localizeExamples([agent, tool, renamed], "ja");
  assert.equal(a.name, translate("ja", "落地页诊断助手"));
  assert.notEqual(a.name, "落地页诊断助手");
  assert.equal(a.data.description, translate("ja", "分析转化漏斗与流量质量，给出有依据、可验证的优化建议。"));
  assert.deepEqual(a.data.starters, [translate("ja", "诊断本周落地页的转化漏斗"), "我自己加的"]);
  assert.equal(t1.name, translate("ja", "示例营销指标"));
  assert.equal(t2.name, "我的指标", "改过名字的不动");
  assert.equal(t2.data.description, translate("ja", "计算加减乘除、转化率和变化率。"), "没改过的说明照样换");
});

test("日文创建的示例内容，中文界面显示中文；不是示例的资源原样返回", () => {
  const jaAgent = { ...agent, name: translate("ja", "落地页诊断助手") };
  assert.equal(localizeExamples([jaAgent], "zh")[0].name, "落地页诊断助手");
  const other = { id: "x", kind: "agent", name: "周报助手", data: { description: "d" } } as any;
  assert.equal(localizeExamples([other], "ja")[0], other);
});
