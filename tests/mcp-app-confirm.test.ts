// MCP Apps 确认卡（src/mcp-app/confirm/，MCP 服务端设计 §7.2）：没有凭据 / 高风险时没有「允许」「拒绝」，只有「在 Kumi 里确认」；
// 凭据只从 _meta 取、不出现在渲染出的 HTML 里；全状态；Enter 不提交；单文件产物不引用外部地址、是最新的。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";

(globalThis as any).localStorage ??= { getItem: () => null, setItem: () => {}, removeItem: () => {} };
const { McpConfirmCard, blockEnter } = await import("../src/mcp-app/confirm/ConfirmCard.tsx");
const { canDecideInline, confirmTokenOf, confirmViewOf, decideOutcome, toolResultInfo } = await import("../src/mcp-app/confirm/model.ts");

const TOKEN = "kct_secret_token_value_1234567890";
const toolResult = (o: Record<string, unknown> = {}) => ({
  content: [{ type: "text", text: "已生成确认请求：请在下方的卡片里确认。" }],
  structuredContent: { status: "awaiting_confirmation", actionId: "act_1", confirmUrl: "https://kumi.example.com/confirm/act_1", risk: "medium", data: { preview: { title: "建自动化", summary: "每周一 10:00 复盘上周投放", risk: "medium" } } },
  _meta: { ui: { resourceUri: "ui://kumi/confirm.html" }, "kumi/confirm": { actionId: "act_1", confirmToken: TOKEN } },
  ...o,
});
const view = (o: Record<string, unknown> = {}) => ({
  actionId: "act_1",
  status: "awaiting_confirmation" as const,
  name: "建自动化",
  risk: "medium" as const,
  args: { title: "每周投放复盘" },
  preview: null,
  expiresAt: Date.now() + 86400_000,
  outcome: null,
  confirmUrl: "https://kumi.example.com/confirm/act_1",
  inline: true,
  ...o,
});
const info = toolResultInfo(toolResult())!;
const noop = () => {};
const render = (p: Record<string, unknown>) => renderToStaticMarkup(h(McpConfirmCard, { hasToken: true, onDecide: async () => {}, onOpenKumi: noop, ...p } as any));

test("凭据只从 _meta 取；content、structuredContent 里的不认；结果信息里没有凭据", () => {
  assert.equal(confirmTokenOf(toolResult()), TOKEN);
  assert.equal(confirmTokenOf(toolResult({ _meta: { "kumi/confirm": { actionId: "act_1" } }, structuredContent: { actionId: "act_1", confirmToken: TOKEN } })), null);
  assert.deepEqual(info, { actionId: "act_1", status: "awaiting_confirmation", risk: "medium", confirmUrl: "https://kumi.example.com/confirm/act_1", title: "建自动化", summary: "每周一 10:00 复盘上周投放" });
  assert.doesNotMatch(JSON.stringify(info), new RegExp(TOKEN));
  // ask_kumi 的 needs_confirmation：actionId 在 _meta 或 pending 里
  assert.equal(toolResultInfo({ structuredContent: { status: "needs_confirmation", pending: { actionId: "act_9" } } })!.actionId, "act_9");
  assert.equal(toolResultInfo({ structuredContent: { status: "completed" } }), null);
});

test("能不能在卡片里直接决定：凭据 + 服务端说可以 + 不是高风险 + 还在等", () => {
  assert.equal(canDecideInline(view(), true), true);
  assert.equal(canDecideInline(view(), false), false);
  assert.equal(canDecideInline(view({ inline: false }), true), false);
  assert.equal(canDecideInline(view({ risk: "high" }), true), false);
  assert.equal(canDecideInline(view({ status: "executed" }), true), false);
});

test("有凭据、中风险、宿主可以：允许 / 拒绝 / 在 Kumi 里确认；凭据不在 HTML 里", () => {
  const html = render({ state: { kind: "ready", info, view: view() } });
  assert.match(html, /需要你确认：建自动化/);
  assert.match(html, /每周一 10:00 复盘上周投放/);
  assert.match(html, /data-card-allow="true"/);
  assert.match(html, /data-card-deny="true"/);
  assert.match(html, />在 Kumi 里确认</);
  assert.doesNotMatch(html, /以后自动执行/);
  assert.doesNotMatch(html, new RegExp(TOKEN));
});

test("没有凭据：没有「允许」和「拒绝」，只有「在 Kumi 里确认」", () => {
  const html = render({ state: { kind: "ready", info, view: view() }, hasToken: false });
  assert.doesNotMatch(html, /data-card-allow|data-card-deny|data-approval-allow/);
  assert.doesNotMatch(html, />拒绝</);
  assert.doesNotMatch(html, /允许执行/);
  assert.match(html, /data-open-kumi="true"/);
  assert.match(html, /这个客户端里不能直接确认，请在 Kumi 里确认/);
  // 服务端说这个宿主不行（白名单外 / 工作空间关了）：同样
  const notInline = render({ state: { kind: "ready", info, view: view({ inline: false }) } });
  assert.doesNotMatch(notInline, /data-card-allow|data-card-deny/);
});

test("高风险：即使有凭据也只有「在 Kumi 里确认」", () => {
  const html = render({ state: { kind: "ready", info, view: view({ risk: "high", inline: false }) } });
  assert.doesNotMatch(html, /data-card-allow|data-card-deny|data-approval-allow/);
  assert.match(html, /这是高风险操作，只能在 Kumi 里由你本人确认/);
  assert.match(html, /data-open-kumi="true"/);
  const evenIfInline = render({ state: { kind: "ready", info, view: view({ risk: "high", inline: true }) } });
  assert.doesNotMatch(evenIfInline, /data-card-allow/);
});

test("焦点从「允许」开始（卡片本来有焦点时）；Enter 不提交", () => {
  const html = render({ state: { kind: "ready", info, view: view() }, autoFocusAllow: true });
  assert.match(html.match(/<button[^>]*data-card-allow[^>]*>/)![0], /autofocus=""/);
  assert.doesNotMatch(render({ state: { kind: "ready", info, view: view() } }).match(/<button[^>]*data-card-allow[^>]*>/)![0], /autofocus/);
  let prevented = 0;
  blockEnter({ key: "Enter", preventDefault: () => prevented++ } as any);
  blockEnter({ key: " ", preventDefault: () => prevented++ } as any);
  assert.equal(prevented, 1, "只拦 Enter，空格照常");
});

test("全状态：加载中、已允许（结果一句话）、已拒绝、已过期、执行失败、没有确认权限", () => {
  assert.match(render({ state: { kind: "waiting" } }), /正在读取要确认的内容/);
  assert.match(render({ state: { kind: "loading", info } }), /建自动化/);
  const done = render({ state: { kind: "ready", info, view: view({ status: "executed" }) }, message: "已建好自动化「每周投放复盘」" });
  assert.match(done, /data-card-outcome="executed"/);
  assert.match(done, /已允许并执行/);
  assert.match(done, /已建好自动化「每周投放复盘」/);
  assert.match(done, /在 Kumi 里查看/);
  assert.match(render({ state: { kind: "ready", info, view: view({ status: "approved" }) } }), /已允许，正在执行…/);
  assert.match(render({ state: { kind: "ready", info, view: view({ status: "rejected" }) } }), /已拒绝，没有执行/);
  assert.match(render({ state: { kind: "ready", info, view: view({ status: "expired" }) } }), /已过期，没有执行/);
  const failed = render({ state: { kind: "ready", info, view: view({ status: "failed", outcome: { status: "skipped", message: "平台拒绝了这次修改" } }) } });
  assert.match(failed, /执行失败/);
  assert.match(failed, /平台拒绝了这次修改/);
  const noPerm = render({ state: { kind: "unavailable", info, message: "只有授权这个连接的人能确认这一步" } });
  assert.match(noPerm, /没有确认权限/);
  assert.match(noPerm, /只有授权这个连接的人能确认这一步/);
  assert.match(noPerm, /在 Kumi 里确认/);
  const used = render({ state: { kind: "noPermission", info, view: view(), message: "这个确认凭据已经用过了" } });
  assert.match(used, /这张卡片上不能再确认/);
  assert.doesNotMatch(used, /data-card-allow/);
});

test("服务端结果解析：view 出错给人话；decide 的状态与结果一句话", () => {
  const err = confirmViewOf({ isError: true, content: [{ type: "text", text: "找不到这个确认请求" }] });
  assert.deepEqual(err, { error: "找不到这个确认请求" });
  const ok = confirmViewOf({ structuredContent: { ...view(), confirmToken: "should-not-matter" } });
  assert.ok("view" in ok);
  assert.doesNotMatch(JSON.stringify(ok), /should-not-matter/, "视图只取已知字段");
  assert.deepEqual(decideOutcome({ structuredContent: { status: "executed", actionId: "act_1", data: { outcome: { status: "done", message: "已建好" } } } }), { status: "executed", message: "已建好", error: null });
  assert.deepEqual(decideOutcome({ isError: true, content: [{ type: "text", text: "凭据无效" }] }), { status: null, message: null, error: "凭据无效" });
});

test("凭据只在入口的内存变量里：不写 localStorage、不写 DOM、不发给模型", () => {
  // 去掉注释（注释里会提到 localStorage）
  const src = readFileSync(new URL("../src/mcp-app/confirm/main.tsx", import.meta.url), "utf8").replace(/\/\/.*$/gm, "");
  assert.doesNotMatch(src, /localStorage|sessionStorage|writeStorage|setAttribute|dataset\.token/);
  // 发给模型的只有状态与结果一句话
  const tell = src.slice(src.indexOf("async function tellModel"), src.indexOf("async function decide"));
  assert.doesNotMatch(tell, /token/i);
  // 卡片组件只拿到「有没有凭据」
  assert.match(src, /hasToken=\{!!token\}/);
});

test("单文件产物：不引用任何外部地址、内联了脚本与样式", () => {
  const gen = readFileSync(new URL("../server/mcp-server/confirm-app.generated.ts", import.meta.url), "utf8");
  const html: string = JSON.parse(gen.slice(gen.indexOf("= ") + 2, gen.lastIndexOf(";")));
  assert.match(html, /<script type="module">/);
  assert.match(html, /<style>/);
  const refs = [...html.matchAll(/<(?:script|link|img|iframe)[^>]*\s(?:src|href)="([^"]*)"/g)].map((m) => m[1]);
  assert.deepEqual(refs, []);
  assert.doesNotMatch(html, /@import url\(|<link[^>]+stylesheet/);
});

test("设计复核 I9：卡片上的理由写「会一并告诉 <宿主>」（不是 Kumi）；决定后告诉模型的话带上理由", async () => {
  const { hostDisplayName, modelContextText } = await import("../src/mcp-app/confirm/model.ts");
  assert.equal(hostDisplayName("chatgpt"), "ChatGPT");
  assert.equal(hostDisplayName("openai-mcp"), "ChatGPT");
  assert.equal(hostDisplayName("claude-ai"), "Claude");
  assert.equal(hostDisplayName(""), "对话里的 AI");
  const html = renderToStaticMarkup(h(McpConfirmCard, { state: { kind: "ready", info: { summary: "", title: "" }, view: view() }, hasToken: true, answerer: "ChatGPT", onDecide: async () => {}, onOpenKumi: () => {} } as any));
  assert.match(html, /附上理由（会一并告诉 ChatGPT）/);
  assert.doesNotMatch(html, /会一并告诉 Kumi/);
  const text = modelContextText(view() as any, "rejected", null, "预算先别动，等周五");
  assert.match(text, /拒绝了「建自动化」/);
  assert.match(text, /理由：预算先别动，等周五/);
});
