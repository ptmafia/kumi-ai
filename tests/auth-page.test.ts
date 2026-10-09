import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";

// src/api.ts 在模块顶层读 localStorage；Node 里没有，先给一个空实现再加载登录页（与 tests/app-shell.test.ts 同一写法）
(globalThis as any).localStorage ??= { getItem: () => null, setItem: () => {} };
const { AuthPage, authErrorText, authRequest } = await import("../src/features/auth/AuthPage.tsx");
const { BootScreen } = await import("../src/app/StatusScreens.tsx");

test("登录页：居中单卡片，衬线品牌与标题，没有深色营销区（spec §13）", () => {
  const html = renderToStaticMarkup(h(AuthPage, { setup: false, onDone() {} }));
  assert.match(html, /<main class="[^"]*bg-canvas/);
  assert.match(html, /<svg[^>]*role="img"[^>]*aria-label="Kumi"/, "品牌是 KumiLogo（标志 + 字标轮廓）");
  assert.match(html, /<h1[^>]*font-serif[^>]*>欢迎回来<\/h1>/);
  assert.match(html, /type="email"/);
  assert.match(html, /type="password"[^>]*minLength="1"/);
  assert.doesNotMatch(html, /怎么称呼你/);
  assert.match(html, /<button[^>]*type="submit"[^>]*>登录<\/button>/);
  assert.doesNotMatch(html, /BUILD\. CONNECT\. RUN\.|bg-primary/);
});

test("初始化：多一个「怎么称呼你」，密码至少 10 个字符", () => {
  const html = renderToStaticMarkup(h(AuthPage, { setup: true, onDone() {} }));
  assert.match(html, />创建你的账号<\/h1>/);
  assert.match(html, /怎么称呼你/);
  assert.match(html, /maxLength="60"/);
  assert.match(html, /minLength="10"/);
  assert.match(html, /至少 10 个字符/);
  assert.match(html, />创建账号并进入<\/button>/);
});

test("AuthForm：登录表单可以单独渲染（登录过期时叠在页面上的重新登录对话框用它），只有邮箱、密码与「登录」", async () => {
  const { AuthForm } = await import("../src/features/auth/AuthPage.tsx");
  const { REAUTH_TEXT } = await import("../src/app/ReauthDialog.tsx");
  const html = renderToStaticMarkup(h(AuthForm, { setup: false, onDone() {} }));
  assert.match(html, /^<form/);
  assert.match(html, /type="email"/);
  assert.match(html, /type="password"/);
  assert.match(html, />登录<\/button>/);
  assert.doesNotMatch(html, /<main|欢迎回来/);
  assert.match(REAUTH_TEXT.title, /登录已过期/);
});

test("authErrorText：表单内错误文案与基线 §7 一致", () => {
  assert.equal(authErrorText(false, "邮箱或密码不正确"), "登录失败：邮箱或密码不正确，请确认邮箱与密码后重试。");
  assert.equal(authErrorText(true, "初始账号已经创建"), "创建账号失败：初始账号已经创建，请检查填写内容后重试。");
});

test("authRequest：初始化时姓名去掉首尾空格，只有空格就在表单内报错、不发请求；邮箱 trim，密码原样（M3 验收，预检 M12）", () => {
  // 服务端 accountSchema 的 name 不 trim（server/auth.ts），全是空格也能建号，所以前端要先整理
  assert.deepEqual(authRequest(true, { name: "  小王 ", email: " a@b.co ", password: " pass word 1 " }), {
    body: { name: "小王", email: "a@b.co", password: " pass word 1 " },
  });
  assert.deepEqual(authRequest(true, { name: " \u3000 ", email: "a@b.co", password: "x".repeat(10) }), { error: "请填写怎么称呼你，不能只有空格。" });
  // 生产环境初始化要带运维设置的口令（安全审查 C6）：填了就发，去掉首尾空格
  assert.deepEqual(authRequest(true, { name: "小王", email: "a@b.co", password: "x".repeat(10), setupToken: " tok " }), {
    body: { name: "小王", email: "a@b.co", password: "x".repeat(10), setupToken: "tok" },
  });
  // 登录不需要姓名，也不发
  assert.deepEqual(authRequest(false, { name: "", email: " a@b.co", password: "p" }), { body: { email: "a@b.co", password: "p" } });
});

test("启动页：品牌标记 +「正在打开 Kumi…」，读屏只念一遍（M0 遗留：Spinner 的 label 与可见文字重复）", () => {
  const html = renderToStaticMarkup(h(BootScreen));
  assert.match(html, /role="status"[^>]*>.*正在打开 Kumi…/);
  assert.doesNotMatch(html, /aria-label="正在打开"/);
});
