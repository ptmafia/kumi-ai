/** 走查 K-30：个人菜单只显示名字与邮箱，不显示用户 ID（ID 在「账号设置」里，平台管理员配置时去那里复制）。 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

test("UserMenu 不渲染用户 ID；账号设置里仍能看到并复制", () => {
  const menu = read("src/app/UserMenu.tsx");
  assert.doesNotMatch(menu, /user\.id/);
  assert.doesNotMatch(menu, /用户 ID/);
  const account = read("src/app/AccountDialog.tsx");
  assert.match(account, /<CopyButton text=\{user\.id\} \/>/);
});
