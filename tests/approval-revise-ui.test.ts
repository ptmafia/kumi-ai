// 确认卡「不，改成…」的界面（T 可信与可控，设计 §4）：一张卡三个选择——允许执行 / 不，改成… / 拒绝（能改的卡另有「修改」）；
// 「附上理由」并进「不，改成…」；外部 AI 的确认页（换了按钮区）照旧有理由框；挂起的确认改成「拒绝 + 替用户说一句」，不能发消息时不给。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ApprovalCard, ReviseBox, reviseMode } from "../src/features/conversation/ApprovalCard.tsx";
import { decideApproval } from "../src/features/conversation/flows.ts";

const noop = async () => {};
const approval = { actionId: "a1", name: "改预算", tool: "update_budget", agentId: "ag", args: { budget: 500 } };
const card = (extra: Record<string, unknown> = {}) => renderToStaticMarkup(h(ApprovalCard, { approval, source: null, label: "改预算", timeoutSeconds: 300, canEdit: true, onDecide: noop, ...extra } as never));

test("三个选择：拒绝 / 不，改成… / 允许执行；没有「附上理由」", () => {
  const html = card();
  const buttons = [...html.matchAll(/<button[^>]*>(?:<[^>]+>)*([^<]+)</g)].map((m) => m[1]);
  const i = buttons.indexOf("拒绝");
  assert.ok(i >= 0, buttons.join("|"));
  assert.deepEqual(buttons.slice(i, i + 3), ["拒绝", "不，改成…", "允许执行"]);
  assert.match(html, /data-approval-revise/);
  assert.doesNotMatch(html, /附上理由/);
});

test("不能改成（canRevise=false：挂起的确认又不能发消息、外部 AI 的确认页）时只有拒绝 / 允许执行，照旧有「附上理由」", () => {
  const html = card({ canRevise: false });
  assert.doesNotMatch(html, /不，改成…/);
  assert.match(html, /附上理由/);
});

test("换了按钮区的确认页（外部 AI 的写操作）：照旧有「附上理由」，不出「不，改成…」", () => {
  const html = card({ renderDecision: () => h("span", null, "自定义") });
  assert.match(html, /附上理由/);
  assert.doesNotMatch(html, /不，改成…/);
});

test("ReviseBox：标签「要怎么改？」、占位举例、说明这张不执行；没写字时「让 Kumi 重改」禁用", () => {
  const html = renderToStaticMarkup(h(ReviseBox, { answerer: "Kumi", text: "", busy: false, onText: () => {}, onCancel: () => {}, onSubmit: () => {} }));
  assert.match(html, /要怎么改？/);
  assert.match(html, /placeholder="说说要改哪里，比如：数字改成 3000、只针对前两个、换到下周一"/);
  assert.match(html, /这张不会执行，Kumi 按你说的重新准备一张/);
  assert.match(html, /<button[^>]*disabled=""[^>]*>(?:<[^>]+>)*让 Kumi 重改/);
  const filled = renderToStaticMarkup(h(ReviseBox, { answerer: "Kumi", text: "改成 300", busy: false, onText: () => {}, onCancel: () => {}, onSubmit: () => {} }));
  assert.doesNotMatch(filled, /<button[^>]*disabled=""[^>]*>(?:<[^>]+>)*让 Kumi 重改/);
});

test("reviseMode：运行在等 → run；挂起的确认能发消息 → message，不能 → null", () => {
  assert.equal(reviseMode({ expiresAt: undefined }, true), "run");
  assert.equal(reviseMode({ expiresAt: undefined }, false), "run");
  assert.equal(reviseMode({ expiresAt: 123 }, true), "message");
  assert.equal(reviseMode({ expiresAt: 123 }, false), null);
});

test("flows.decideApproval：改成时带 revise；挂起的确认处理后替用户说「不，改成：…」", async () => {
  const posts: [string, any][] = [];
  const asked: string[] = [];
  const deps = { post: async (p: string, b: unknown) => void posts.push([p, b]), dismiss: () => {}, refreshQuietly: () => {}, toastError: () => {}, ask: (s: string) => void asked.push(s) };
  await decideApproval(deps, approval as never, { approved: false, reason: "改成 300", alwaysAllow: false, revise: true });
  assert.deepEqual(posts[0][1], { approved: false, reason: "改成 300", revise: true });
  assert.deepEqual(asked, []);
  await decideApproval(deps, { ...approval, expiresAt: 9 } as never, { approved: false, reason: "改成 300", alwaysAllow: false, revise: true });
  assert.deepEqual(asked, ["不，改成：改成 300"]);
});

test("工作卡片：「不，改成…」的那一步不算失败、也不算「你拒绝了」（isRevisedStep）", async () => {
  const { isRevisedStep, isDeclinedStep } = await import("../src/features/conversation/workLayout.ts");
  const { reviseReason } = await import("../server/engine/approval.ts");
  const revised = { status: "error", result: reviseReason("改成 3000") } as never;
  assert.equal(isRevisedStep(revised), true);
  assert.equal(isDeclinedStep(revised), true);
  assert.equal(isRevisedStep({ status: "error", result: "用户拒绝了本次工具调用（用户在确认卡上没有确认）" } as never), false);
});

test("复评：中文里名字两侧不夹空格（投放助手），拉丁名字照常留空格（Kumi）；英文模板不变", async () => {
  const { nameIn, tidyName } = await import("../src/features/conversation/nameInText.ts");
  const html = renderToStaticMarkup(h(ReviseBox, { answerer: "投放助手", text: "x", busy: false, onText: () => {}, onCancel: () => {}, onSubmit: () => {} }));
  assert.match(html, />让投放助手重改</);
  assert.match(html, /这张不会执行，投放助手按你说的重新准备一张/);
  assert.equal(tidyName(`让${nameIn("Kumi", "zh")}重改`), "让 Kumi 重改");
  assert.equal(nameIn("Kumi", "en"), "Kumi");
});
