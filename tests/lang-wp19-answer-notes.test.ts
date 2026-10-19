// WP19（fix/reply-language 汇报里的 ML-pause@de、ML-rank@fr）：工具结果里写给模型、要求「在回答里说明 X」的说明句用中性英文，
// 不用中文——上下文里除了用户一句外语全是中文、其中还有中文写的「在回答里说明…」时，deepseek 偶尔跟着写中文回答。
// 数据本身（对象名、类型名、指标标题、平台报的提醒原文）不动。
// 另：后台记忆整理的提示要求记忆内容用对话所用的语言写（不在服务端猜语言）。
import test from "node:test";
import assert from "node:assert/strict";
import { metricAnswerNotes, resolveNote } from "../server/ontology/tools.ts";
import { UNTRUSTED_NOTE } from "../server/ontology/signals/find.ts";
import { CONSOLIDATE_PROMPT } from "../server/memory/consolidate.ts";

const CJK = /[㐀-鿿　-〿＀-￯]/;
/** 去掉插进去的数据之后不剩中文 */
const noCjkBesides = (s: string, ...data: string[]) => {
  let rest = s;
  for (const d of data) rest = rest.split(d).join("");
  assert.doesNotMatch(rest, CJK, s);
};

test("resolve_entity 认准了（coverage full）：说明句是英文，对象名、类型名原样", () => {
  const one = resolveNote({ coverage: "full", candidates: [{ title: "春季拉新 A", typeTitle: "广告活动" }] } as never);
  assert.match(one, /春季拉新 A/);
  assert.match(one, /广告活动/);
  assert.match(one, /_oid/);
  assert.match(one, /in your answer/i);
  noCjkBesides(one, "春季拉新 A", "广告活动");
  const many = resolveNote({ coverage: "full", candidates: [{ title: "春季拉新 A", typeTitle: "广告活动" }, { title: "春季拉新 A", typeTitle: "活动落地页" }, { title: "x", typeTitle: "y" }] } as never);
  assert.match(many, /\b2\b/);
  noCjkBesides(many, "春季拉新 A", "广告活动");
});

test("compute_metric 没取全：要求回答里说明的那句是英文；比率不说「偏小」，合计类说", () => {
  const r = (type: string) =>
    ({ metric: { name: "x", type, title: "x", version: 1, perspective: "platform", scope: "core" }, provenance: { title: "x", perspective: "platform", version: 1, scope: "core", mode: "live", platforms: ["Meta"] }, truncated: true, coverage: { rows: 3300, ratio: 0.4, reason: "deadline" }, rows: [], total: { value: 1 } }) as never;
  const simple = metricAnswerNotes(r("simple")).join("\n");
  assert.match(simple, /in your answer/i);
  assert.match(simple, /understated/);
  noCjkBesides(simple);
  const ratio = metricAnswerNotes(r("ratio")).join("\n");
  assert.match(ratio, /may differ from the full data/);
  assert.doesNotMatch(ratio.replace(/don't call it understated/g, ""), /understated|偏小/);
  noCjkBesides(ratio);
});

test("外部事件的提醒：英文", () => {
  assert.match(UNTRUSTED_NOTE, /source\.url/);
  noCjkBesides(UNTRUSTED_NOTE);
});

test("后台记忆整理：记忆内容用对话所用的语言写（英文写明，示例不再只给「用户……」）", () => {
  assert.match(CONSOLIDATE_PROMPT, /Write each memory's content in the language the user writes in/);
  assert.doesNotMatch(CONSOLIDATE_PROMPT, /用第三人称（「用户……」）/);
});
