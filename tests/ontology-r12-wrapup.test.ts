// 单一主助手 S1-4（设计 §4.4）：本体建好就能问——收尾不再引导绑定 Agent，而是「已发布，现在就可以问」+ 3 个建议问题（ask_user 选项）。
import test from "node:test";
import assert from "node:assert/strict";
import { ontologyLinks, suggestedQuestions, wrapUpText } from "../server/ontology/build/links.ts";

const o = { id: "ontology_x", layer: "scenario" as const };
const qs = ["双 11 各渠道 ROAS（平台口径）", "这批新客的复购怎么样？", "上周各渠道花了多少钱？"];

test("收尾链接不再有绑定到 Agent", () => {
  const l = ontologyLinks(o) as Record<string, string>;
  assert.equal(l.bind, undefined);
  assert.doesNotMatch(l.markdown, /绑定|open=bind/);
  assert.match(l.markdown, /\?open=publish/);
});

test("已发布、没有要发布的改动：「已发布，现在就可以问」+ 3 个建议问题，用 ask_user 给出", () => {
  const s = wrapUpText(o, { upToDate: true, questions: qs });
  assert.match(s, /已发布，现在就可以问/);
  for (const q of qs) assert.ok(s.includes(q), q);
  assert.match(s, /ask_user/);
  assert.match(s, /不要叫用户去发布/);
  assert.doesNotMatch(s, /绑定|open=bind|新建.*Agent/);
});

test("还没发布：在会话里调 publish_ontology 请用户确认发布（效果图 05）；结果卡带建议问题，不再 ask_user；不能发布时才给发布链接", () => {
  const s = wrapUpText(o, { questions: qs });
  assert.match(s, /publish_ontology/);
  assert.match(s, /已发布，现在就可以问/);
  assert.match(s, /不要再用 ask_user/);
  assert.match(s, /\?open=publish/, "用户不能发布时的退路");
  assert.match(s, /Kumi/);
  assert.doesNotMatch(s, /绑定|open=bind/);
});

test("没有能回答的基准问题：不编问题，请用户直接问", () => {
  const s = wrapUpText(o, { upToDate: true, questions: [] });
  assert.match(s, /已发布，现在就可以问/);
  assert.doesNotMatch(s, /ask_user/);
});

test("建议问题：只取能回答的，最多 3 道，去重保序", () => {
  const cases = [
    { input: "A", status: "answerable" },
    { input: "B", status: "unanswerable" },
    { input: "C", status: "needs_platform" },
    { input: "A", status: "answerable" },
    { input: "D", status: "answerable" },
    { input: "E", status: "answerable" },
    { input: "F", status: "answerable" },
  ] as const;
  assert.deepEqual(suggestedQuestions(cases as never), ["A", "D", "E"]);
});
