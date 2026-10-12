/**
 * 账号设置里的邮箱验证状态与平台管理员身份来源（server/email-verify.ts、server/platform-admin.ts platformAdminStatus）：
 * 未验证 → 邮箱旁「未验证 · 重新发送」；已验证 →「已验证」；平台管理员写明按用户 ID / 按邮箱指定；邮箱在名单里但没验证 →「验证邮箱后成为平台管理员」。
 * 改邮箱的表单默认收起（点「修改」才出现），不多占一块。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";

(globalThis as any).localStorage ??= { getItem: () => null, setItem: () => {} };
const { AccountBody } = await import("../src/app/AccountDialog.tsx");
const user = (emailVerified: boolean) => ({ id: "usr_1", name: "所有者", email: "o@example.com", emailVerified });
const render = (p: any) => renderToStaticMarkup(h(AccountBody, p));

test("未验证：邮箱旁显示「未验证 · 重新发送」；已验证：显示「已验证」，没有重新发送", () => {
  const un = render({ user: user(false) });
  assert.match(un, /o@example\.com<\/span>.*未验证.*·.*重新发送/s);
  assert.doesNotMatch(un, /新邮箱/, "改邮箱表单默认收起");
  assert.match(un, />修改</);
  const ok = render({ user: user(true) });
  assert.match(ok, /已验证/);
  assert.doesNotMatch(ok, /未验证|重新发送/);
});

test("平台管理员：写明身份来源；邮箱在名单里但没验证时提示验证后成为；不相干的人没有这一行", () => {
  assert.match(render({ user: user(true), platformAdmin: { via: "userId", pendingEmail: false } }), /平台管理员.*是 · 按用户 ID 指定/s);
  assert.match(render({ user: user(true), platformAdmin: { via: "email", pendingEmail: false } }), /是 · 按邮箱指定/);
  assert.match(render({ user: user(false), platformAdmin: { via: null, pendingEmail: true } }), /验证邮箱后成为平台管理员/);
  assert.doesNotMatch(render({ user: user(true) }), />平台管理员</);
});
