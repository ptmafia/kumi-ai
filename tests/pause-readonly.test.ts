/**
 * fix/pause-readonly（r15 修复后复测第 3、4 项，~/Downloads/kumi-research/2026-10-19-r15-修复后复测.md）：
 * 集成只有读动作时「准备暂停」被服务端以「能读不能改」拦下——以前只在折叠的步骤详情里有「让 Kumi 补上」按钮（批量调用连这个都没有），
 * 回答下面是模型自己写的「帮我在 Meta 接入里补上…」下一步。现在：
 *   - 这一轮的本体动作因为缺写动作被拦（结构化的下一步 add_actions + write，不看句子）：回答下面固定一行
 *     「「Meta 广告」现在只能读，还不能暂停广告活动」+「开启写权限」按钮；
 *   - 按钮在这个对话里替用户说一句「帮我给「Meta 广告」开启写权限，好能暂停广告活动」（改集成在对话里做，保存写动作照旧要人确认）。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const { writeGapsOf, writeGapPrompt, WriteGapBar } = await import("../src/features/conversation/WriteGapBar.tsx");

const NEXT = { kind: "add_actions", integrationId: "integration_1", integration: "meta-ads", name: "Meta 广告", platform: "meta", actions: ["update_campaign_status"], write: true, actionTitle: "暂停广告活动" };
const refused = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  kind: "ontology",
  kindLabel: "本体",
  name: "暂停广告活动",
  toolName: "onto_pause_campaign",
  args: {},
  argsSummary: "",
  status: "error",
  children: [],
  result: `Tool call blocked: 动作「暂停广告活动」这 3 个都不能执行：\n1. ……\n[next] ${JSON.stringify([NEXT])}`,
  ...extra,
});
const turn = (steps: unknown[]) => ({ id: "t", user: null, items: [{ type: "steps", id: "s", steps }] }) as never;

test("这一轮的本体动作因为缺写动作被拦：取出集成与动作名；读动作缺失、别的下一步不算", () => {
  assert.deepEqual(writeGapsOf(turn([refused("a")])), [{ integrationId: "integration_1", name: "Meta 广告", actionTitle: "暂停广告活动" }]);
  // 同一个集成拦了两次：只一条
  assert.equal(writeGapsOf(turn([refused("a"), refused("b")])).length, 1);
  // 缺的是读动作（不是写）、或下一步是去连接：不是「只能读」
  const read = refused("c", { result: `x\n[next] ${JSON.stringify([{ ...NEXT, write: undefined }])}` });
  const conn = refused("d", { result: `x\n[next] ${JSON.stringify([{ kind: "connect", integrationId: "i", connectUrl: "/x" }])}` });
  assert.deepEqual(writeGapsOf(turn([read, conn])), []);
  // 成功的步骤、不是本体的步骤：不算
  assert.deepEqual(writeGapsOf(turn([refused("e", { status: "done" }), refused("f", { kind: "integration" })])), []);
  // 没有动作名（旧结果）：照样给，句子里写「改」
  const old = refused("g", { result: `x\n[next] ${JSON.stringify([{ ...NEXT, actionTitle: undefined }])}` });
  assert.deepEqual(writeGapsOf(turn([old])), [{ integrationId: "integration_1", name: "Meta 广告", actionTitle: "" }]);
});

test("回答下面一行：现在只能读、还不能暂停 + 开启写权限；按钮替用户说的那句话", () => {
  const gaps = writeGapsOf(turn([refused("a")]));
  const html = renderToStaticMarkup(h(WriteGapBar, { gaps, onAsk: () => {} }));
  assert.match(html, /data-write-gap/);
  assert.match(html, /「Meta 广告」现在只能读，还不能暂停广告活动/);
  assert.match(html, /开启写权限/);
  assert.equal(writeGapPrompt(gaps[0]), "帮我给「Meta 广告」开启写权限，好能暂停广告活动");
  assert.equal(writeGapPrompt({ ...gaps[0], actionTitle: "" }), "帮我给「Meta 广告」开启写权限");
  // 不能发消息（查看者、分享页）：只说明，没有按钮
  const ro = renderToStaticMarkup(h(WriteGapBar, { gaps }));
  assert.match(ro, /现在只能读/);
  assert.doesNotMatch(ro, /开启写权限/);
  assert.equal(renderToStaticMarkup(h(WriteGapBar, { gaps: [], onAsk: () => {} })), "");
});
