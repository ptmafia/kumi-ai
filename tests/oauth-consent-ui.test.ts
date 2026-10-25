// 外部 AI 客户端连接 Kumi 的同意页（MCP 服务端设计 §4.6）：路由（按路径）、全状态、查看者灰掉、焦点在工作空间下拉、Enter 不提交。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";

(globalThis as any).localStorage ??= { getItem: () => null, setItem: () => {}, removeItem: () => {} };
const { ConsentView, consentWorkspaceOptions, defaultConsentScopes, defaultConsentWorkspace } = await import("../src/features/oauth/ConsentPage.tsx");
const { parseLocation, toHash } = await import("../src/app/routes.ts");
const { readFileSync } = await import("node:fs");

const data = (o: Record<string, unknown> = {}) =>
  ({
    id: "req_1",
    client: { name: "Claude Code", kind: "dcr", verified: false, provider: null, redirectHost: "localhost" },
    requested: ["kumi:read", "kumi:run", "kumi:write"],
    workspaces: [
      { id: "w1", name: "增长团队", role: "owner", enabled: true },
      { id: "w2", name: "品牌部", role: "viewer", enabled: true },
      { id: "w3", name: "已关闭的空间", role: "member", enabled: false },
    ],
    defaultWorkspace: "w1",
    expiresAt: Date.now() + 600_000,
    ...o,
  }) as any;

const noop = () => {};
/** 带某个标记的开始标签（属性顺序不固定） */
const tag = (html: string, marker: string) => html.match(new RegExp(`<[a-z]+[^>]*${marker}[^>]*>`))?.[0] ?? "";
const render = (p: Record<string, unknown>) =>
  renderToStaticMarkup(h(ConsentView, { workspaceId: "w1", scopes: ["kumi:read", "kumi:run", "kumi:write"], busy: null, error: null, onWorkspace: noop, onScope: noop, onDecide: noop, onRetry: noop, onSignIn: noop, ...p } as any));

test("路由：/oauth/consent?req= 与 /confirm/<id> 在 hash 为空时按路径解析，规范化不冲掉（toHash 为空）", () => {
  assert.deepEqual(parseLocation("/oauth/consent", "?req=req_abc", ""), { name: "oauthConsent", req: "req_abc" });
  assert.deepEqual(parseLocation("/confirm/act_1", "", ""), { name: "mcpConfirm", actionId: "act_1" });
  assert.deepEqual(parseLocation("/confirm/act_1/", "", "#/"), { name: "mcpConfirm", actionId: "act_1" });
  assert.equal(toHash({ name: "oauthConsent", req: "req_abc" }), "");
  assert.equal(toHash({ name: "mcpConfirm", actionId: "act_1" }), "");
  // hash 有内容时以 hash 为准（从这两页点进应用里的页面）
  assert.deepEqual(parseLocation("/oauth/consent", "?req=x", "#/c/s1"), { name: "chat", sessionId: "s1" });
  // 其他路径、没有 req：照常按 hash
  assert.deepEqual(parseLocation("/", "", ""), { name: "home" });
  assert.deepEqual(parseLocation("/oauth/consent", "", ""), { name: "home" });
  assert.deepEqual(parseLocation("/oauth/consent", "?req=<script>", ""), { name: "home" });
});

test("未登录：App 先显示登录页（同一分支），登录后地址不变回到同意页；同意页在外壳外面", () => {
  const app = readFileSync(new URL("../src/app/App.tsx", import.meta.url), "utf8");
  const auth = app.indexOf('state.status === "auth"');
  const consent = app.indexOf('route.name === "oauthConsent" || route.name === "mcpConfirm"');
  const shell = app.indexOf("<Shell");
  assert.ok(auth > 0 && consent > auth && shell > consent, "登录页判断在前，同意页 / 确认页在外壳之前");
  // 登录过期（接口 401）：页面上说明并给「登录」
  const html = render({ state: { status: "signedOut" } });
  assert.match(html, /请先登录/);
  assert.match(html, /登录后会回到这一页/);
});

test("加载中、过期、出错", () => {
  assert.match(render({ state: { status: "loading" } }), /正在读取连接请求/);
  const expired = render({ state: { status: "expired" } });
  assert.match(expired, /这个连接请求已失效/);
  assert.match(expired, /请回到发起连接的应用，重新连接 Kumi/);
  const err = render({ state: { status: "error", message: "服务暂时不可用" } });
  assert.match(err, /没能读取连接请求/);
  assert.match(err, /服务暂时不可用/);
  assert.match(err, />重试</);
});

test("选择：标题、自报名称、回跳域名（本机）、权限三项各带一句白话、数据会发给谁、断开路径；焦点在工作空间下拉；没有 form，Enter 不提交", () => {
  const html = render({ state: { status: "ready", data: data() } });
  assert.match(html, /Claude Code 想连接你的 Kumi/);
  assert.match(html, /（自报名称）/);
  assert.match(html, /data-consent-redirect="true">localhost</);
  assert.match(html, /这台电脑上的应用/);
  assert.match(html, /查数和看背景（只读）/);
  assert.match(html, /让 Kumi 助手替你做事/);
  assert.match(html, /会用你的积分；Kumi 运行里要改东西时仍会问你/);
  assert.match(html, /提交写操作/);
  assert.match(html, /每次都要你在对话里或 Kumi 里点「允许」才执行/);
  assert.match(html, /你允许的内容会发给 Claude Code/);
  assert.match(html, /随时可以在「工作空间设置 → 已连接的外部应用」里断开/);
  // 只读必选：勾着、不能去掉
  assert.match(html, /data-consent-scope="kumi:read"><button[^>]*aria-checked="true"[^>]*disabled=""/);
  // 焦点默认在工作空间下拉
  assert.match(tag(html, 'id="consent-workspace"'), /autofocus=""/);
  // Enter 不提交：没有 form、没有 submit 按钮
  assert.doesNotMatch(html, /<form/);
  assert.doesNotMatch(html, /type="submit"/);
  assert.match(html, /data-consent-allow="true">允许</);
});

test("已验证与 CIMD：写「已验证」「由 <域名> 提供」，不写自报名称", () => {
  const html = render({ state: { status: "ready", data: data({ client: { name: "Codex", kind: "cimd", verified: true, provider: "chatgpt.com", redirectHost: "localhost" } }) } });
  assert.match(html, /已验证/);
  assert.match(html, /由 chatgpt\.com 提供/);
  assert.doesNotMatch(html, /自报名称/);
  const web = render({ state: { status: "ready", data: data({ client: { name: "ChatGPT", kind: "cimd", verified: true, provider: "chatgpt.com", redirectHost: "chatgpt.com" } }) } });
  assert.match(web, /data-consent-redirect="true">chatgpt\.com</);
  assert.doesNotMatch(web, /这台电脑上的应用/);
});

test("查看者：后两项灰掉并写原因；默认勾选随角色与客户端申请", () => {
  const html = render({ state: { status: "ready", data: data() }, workspaceId: "w2", scopes: ["kumi:read"] });
  assert.match(html, /data-consent-scope="kumi:run"><button[^>]*aria-checked="false"[^>]*disabled=""/);
  assert.match(html, /data-consent-scope="kumi:write"><button[^>]*aria-checked="false"[^>]*disabled=""/);
  assert.equal((html.match(/你在这个工作空间是查看者，只能授予只读权限/g) ?? []).length, 2);
  assert.deepEqual(defaultConsentScopes(data(), "viewer"), ["kumi:read"]);
  assert.deepEqual(defaultConsentScopes(data(), "owner"), ["kumi:read", "kumi:run", "kumi:write"]);
  // 客户端只申请了只读：后两项默认不勾
  assert.deepEqual(defaultConsentScopes(data({ requested: ["kumi:read"] }), "owner"), ["kumi:read"]);
});

test("关了外部连接的工作空间：下拉里灰掉并写原因；默认跳过它；选中它时不能允许", () => {
  const opts = consentWorkspaceOptions(data());
  assert.deepEqual(opts.find((o) => o.value === "w3"), { value: "w3", label: "已关闭的空间", hint: "所有者关闭了外部连接", disabled: true });
  assert.equal(opts.find((o) => o.value === "w2")!.hint, "查看者");
  assert.equal(defaultConsentWorkspace(data({ defaultWorkspace: "w3" })), "w1");
  // 提交时才知道被关了（403 mcp_disabled）：同样灰掉，允许按钮不可点
  assert.equal(consentWorkspaceOptions(data(), ["w1"])[0].disabled, true);
  const html = render({ state: { status: "ready", data: data() }, closed: ["w1"], error: "这个工作空间的所有者关闭了外部 AI 客户端连接，请换一个工作空间。" });
  assert.match(html, /这个工作空间的所有者关闭了外部连接，请换一个工作空间/);
  assert.match(tag(html, "data-consent-allow"), /disabled=""/);
  assert.match(html, /data-consent-error/);
  const none = render({ state: { status: "ready", data: data({ workspaces: [{ id: "w3", name: "x", role: "owner", enabled: false }], defaultWorkspace: null }) }, workspaceId: "" });
  assert.match(none, /你所在的工作空间都关闭了外部连接/);
});

test("提交中：按钮转圈、都不可点；出错：就地说明", () => {
  const html = render({ state: { status: "ready", data: data() }, busy: "allow" });
  assert.match(html, /正在允许…/);
  assert.match(tag(html, "data-consent-cancel"), /disabled=""/);
  assert.match(tag(html, "data-consent-allow"), /disabled=""/);
  const err = render({ state: { status: "ready", data: data() }, error: "没能完成：网络连接失败" });
  assert.match(err, /没能完成：网络连接失败/);
});

test("提交后：允许 / 取消都说明接下来会怎样", () => {
  assert.match(render({ state: { status: "done", approved: true, clientName: "Cursor" } }), /正在回到 Cursor/);
  assert.match(render({ state: { status: "done", approved: false, clientName: "Cursor" } }), /Cursor 没有拿到任何权限/);
});

test("隐私政策与服务条款入口：部署配了地址就在页脚给两个链接（新标签页打开），没配不显示（设计 2026-10-25-m G9）", () => {
  const withLegal = render({ state: { status: "ready", data: data({ legal: { privacy: "https://kumi.example.com/privacy", terms: "https://kumi.example.com/terms" } }) } });
  assert.match(tag(withLegal, 'href="https://kumi.example.com/privacy"'), /target="_blank"/);
  assert.match(tag(withLegal, 'href="https://kumi.example.com/privacy"'), /rel="noopener noreferrer"/);
  assert.match(withLegal, />隐私政策</);
  assert.match(withLegal, />服务条款</);
  const none = render({ state: { status: "ready", data: data() } });
  assert.doesNotMatch(none, /data-consent-legal|>隐私政策<|>服务条款</);
});

test("设计复核 I1 / I2：写出当前登录的账号与「换个账号」；权限下面先一句总述「它不能自己改任何东西」；写操作的说明不承诺一定有卡片", () => {
  const html = render({ state: { status: "ready", data: data({ account: { email: "lin@brand.com", name: "林悦" } }) }, onSwitchAccount: noop });
  assert.match(html, /以 lin@brand\.com 登录/);
  assert.match(html, />换个账号</);
  assert.match(html, /data-consent-safety[^>]*>Claude Code 不能自己改任何东西：每一个改动都要你点「允许」才会执行，也都记进操作审计。</);
  assert.match(html, /每次都要你在对话里或 Kumi 里点「允许」才执行/);
  assert.match(html, /按它自己的隐私政策处理/);
});

test("设计复核 C4：从外部 AI 客户端过来、还没登录时，登录页写清是在连接什么，并说怎么获得账号", async () => {
  const { AuthPage } = await import("../src/features/auth/AuthPage.tsx");
  const html = renderToStaticMarkup(h(AuthPage, { setup: false, onDone: noop, context: "oauth" } as any));
  assert.match(html, /登录 Kumi，继续连接外部 AI 客户端/);
  assert.match(html, /还没有 Kumi 账号/);
  const plain = renderToStaticMarkup(h(AuthPage, { setup: false, onDone: noop } as any));
  assert.doesNotMatch(plain, /继续连接外部 AI 客户端/);
  const confirm = renderToStaticMarkup(h(AuthPage, { setup: false, onDone: noop, context: "confirm" } as any));
  assert.match(confirm, /登录 Kumi，确认外部 AI 客户端提交的操作/);
});
