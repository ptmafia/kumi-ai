// 「在 Kumi 里确认」页（MCP 服务端设计 §7.4）：复用会话里的确认卡；来源说明；高风险两步（D7）；全状态。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";

(globalThis as any).localStorage ??= { getItem: () => null, setItem: () => {}, removeItem: () => {} };
const { ConfirmPageView, HighRiskDecision, confirmApproval, confirmSourceText } = await import("../src/features/mcp-confirm/ConfirmPage.tsx");
const { ApprovalCard } = await import("../src/features/conversation/ApprovalCard.tsx");

const view = (o: Record<string, unknown> = {}) =>
  ({
    actionId: "act_1",
    status: "awaiting_confirmation",
    name: "建自动化",
    tool: "kumi_create_automation",
    agentId: "agent_kumi",
    args: { title: "每周投放复盘", instruction: "复盘上周投放" },
    risk: "medium",
    summary: "建一个自动化「每周投放复盘」：每周一 10:00",
    expiresAt: Date.now() + 86400_000,
    outcome: null,
    source: { clientName: "Claude Code", grantedAt: new Date(2026, 9, 16).getTime() },
    sessionId: "s_ext",
    ...o,
  }) as any;
const noop = () => {};
const render = (p: Record<string, unknown>) => renderToStaticMarkup(h(ConfirmPageView, { checked: false, onCheck: noop, onDecide: async () => {}, onRetry: noop, onSignIn: noop, onOpenSession: noop, ...p } as any));
const tag = (html: string, marker: string) => html.match(new RegExp(`<[a-z]+[^>]*${marker}[^>]*>`))?.[0] ?? "";

test("确认卡数据：每次都要确认（不给「以后自动执行」），带过期时间；来源说明写授权日期", () => {
  const a = confirmApproval(view());
  assert.equal(a.alwaysAsk, true);
  assert.equal(a.actionId, "act_1");
  assert.equal(a.tool, "kumi_create_automation");
  assert.ok(a.expiresAt);
  assert.equal(confirmSourceText({ clientName: "Claude Code", grantedAt: new Date(2026, 9, 16).getTime() }), "来自 Claude Code · 你在 10/16 授权的连接");
  assert.equal(confirmSourceText({ clientName: "来自 Cursor · 10-16", grantedAt: null }), "来自 来自 Cursor · 10-16");
});

test("待确认（中风险）：会话里同一张确认卡、来源一行、允许 / 拒绝；没有「以后自动执行」", () => {
  const html = render({ state: { status: "ready", view: view() } });
  assert.match(html, /确认外部应用提交的操作/);
  assert.match(html, /data-confirm-source="true">来自 Claude Code · 你在 10\/16 授权的连接</);
  assert.match(html, /data-approval="act_1"/);
  assert.match(html, /需要你确认：建自动化/);
  assert.match(html, /建一个自动化「每周投放复盘」/);
  assert.match(html, />拒绝</);
  assert.match(html, /data-approval-allow="true"/);
  assert.doesNotMatch(html, /以后自动执行/);
  assert.doesNotMatch(html, /我已核对要改的内容/);
  assert.match(html, /前没处理会过期，不执行/);
});

test("高风险两步：先勾「我已核对要改的内容」才能点「允许」", () => {
  const html = render({ state: { status: "ready", view: view({ risk: "high" }) } });
  assert.match(html, /只能在 Kumi 里由你本人确认/);
  assert.match(html, /我已核对要改的内容/);
  assert.match(tag(html, "data-approval-allow"), /disabled=""/);
  const checked = render({ state: { status: "ready", view: view({ risk: "high" }) }, checked: true });
  assert.doesNotMatch(tag(checked, "data-approval-allow"), /disabled=""/);
});

test("提交中：按钮转圈、都不可点（高风险的按钮区）", () => {
  const html = renderToStaticMarkup(h(HighRiskDecision, { api: { decide: async () => {}, busy: "allow", allowLabel: "允许执行", blocked: false }, checked: true, onCheck: noop }));
  assert.match(html, /处理中…/);
  assert.match(tag(html, "data-approval-allow"), /disabled=""/);
  assert.match(tag(html, "data-confirm-checked"), /disabled=""/);
});

test("已允许并执行 / 已拒绝 / 已过期 / 失败 / 已允许正在执行：结果一句话", () => {
  const done = render({ state: { status: "ready", view: view({ status: "executed", outcome: { status: "done", message: "已建好自动化「每周投放复盘」，下次 10/19 10:00" } }) } });
  assert.match(done, /data-confirm-outcome="executed"/);
  assert.match(done, /已允许并执行/);
  assert.match(done, /已建好自动化「每周投放复盘」/);
  assert.doesNotMatch(done, /data-approval=/);
  assert.match(render({ state: { status: "ready", view: view({ status: "rejected" }) } }), /已拒绝，没有执行/);
  assert.match(render({ state: { status: "ready", view: view({ status: "expired" }) } }), /已过期，没有执行/);
  const failed = render({ state: { status: "ready", view: view({ status: "failed", outcome: { status: "skipped", message: "平台拒绝了这次修改" } }) } });
  assert.match(failed, /执行失败/);
  assert.match(failed, /平台拒绝了这次修改/);
  assert.match(render({ state: { status: "ready", view: view({ status: "approved" }) } }), /已允许，正在执行…/);
});

test("处理完之后告诉人下一步（设计复核 C2）：已允许并执行 → 醒目的一块「下一步：回到 X，说一句「好了」」；没有把人带进 Kumi 会话的主按钮，只有次要链接「在 Kumi 里查看」", () => {
  const next = (html: string) => (html.match(/<div[^>]*data-confirm-next[^>]*>([\s\S]*?)<\/div>/)?.[1] ?? "").replace(/<[^>]+>/g, "");
  const done = render({ state: { status: "ready", view: view({ status: "executed", outcome: { status: "done", message: "已建好自动化「每周投放复盘」" } }) } });
  assert.match(done, /已允许并执行/);
  assert.equal(next(done), "下一步：回到 Claude Code，说一句「好了」。它会查到这次的结果，这个页面可以关掉了。");
  assert.doesNotMatch(done, /结果已经告诉|>打开会话</);
  assert.match(done, /href="\/#\/c\/s_ext"[^>]*>在 Kumi 里查看</);
  assert.doesNotMatch(tag(done, 'href="/#/c/s_ext"'), /inline-flex/, "是文字链接，不是按钮");
  assert.equal(next(render({ state: { status: "ready", view: view({ status: "rejected" }) } })), "下一步：回到 Claude Code 继续就行。它下次查的时候会知道你拒绝了，没有任何改动。");
  for (const status of ["expired", "failed", "approved"]) assert.equal(next(render({ state: { status: "ready", view: view({ status }) } })), "", status);
});

test("来源一行带工作空间（设计复核 I8）；高风险的自动化写清是运行时才可能改平台", () => {
  const html = render({ state: { status: "ready", view: view() }, workspaceName: "增长团队" });
  assert.match(html, /data-confirm-source="true">来自 Claude Code · 工作空间「增长团队」 · 你在 10\/16 授权的连接</);
  const auto = render({ state: { status: "ready", view: view({ risk: "high" }) } });
  assert.match(auto, /这个自动化运行时可能改动广告平台，只能在 Kumi 里由你本人确认。/);
  const act = render({ state: { status: "ready", view: view({ risk: "high", tool: "kumi_run_action" }) } });
  assert.match(act, /这一步会改动外部平台上的设置/);
});

test("没有权限 / 找不到不是死胡同（设计复核 I10）：写当前登录的账号、给「换个账号登录」；找不到给「打开 Kumi」", () => {
  const forbidden = render({ state: { status: "forbidden", message: "" }, account: "zhang@example.com", onSwitchAccount: () => {} });
  assert.match(forbidden, /当前登录：zhang@example\.com/);
  assert.match(forbidden, />换个账号登录</);
  const nf = render({ state: { status: "notFound" } });
  assert.match(nf, /回到发起的 AI 客户端重新提交/);
  assert.match(nf, /href="\/#\/"[^>]*>打开 Kumi</);
});

test("加载中、无权限、不存在、未登录、出错", () => {
  assert.match(render({ state: { status: "loading" } }), /正在读取确认请求/);
  assert.match(render({ state: { status: "forbidden", message: "x" } }), /这一步只有授权这个连接的人能确认/);
  assert.match(render({ state: { status: "notFound" } }), /找不到这个确认请求/);
  assert.match(render({ state: { status: "signedOut" } }), /请先登录/);
  const err = render({ state: { status: "error", message: "服务暂时不可用" } });
  assert.match(err, /服务暂时不可用/);
  assert.match(err, />重试</);
});

test("ApprovalCard 的新参数是可选的：不传时外观不变；footer 换掉整块处理区", () => {
  const props = { approval: { actionId: "a1", name: "发邮件", tool: "send_email", agentId: "k", args: { to: "a@b.c" } }, source: null, label: "发邮件", timeoutSeconds: 120, canEdit: true, onDecide: async () => {} };
  const plain = renderToStaticMarkup(h(ApprovalCard, props as any));
  assert.match(plain, />拒绝</);
  assert.match(plain, /data-approval-allow="true"/);
  const withFooter = renderToStaticMarkup(h(ApprovalCard, { ...props, footer: h("p", { "data-custom": "1" }, "只能在 Kumi 里确认") } as any));
  assert.match(withFooter, /只能在 Kumi 里确认/);
  assert.doesNotMatch(withFooter, /data-approval-allow/);
  assert.doesNotMatch(withFooter, /附上理由/);
});
