/**
 * K-14 前端：应用栏菜单在能编辑的空间应用上多「重命名…」「访问地址…」；地址对话框的校验与确认说明（旧地址会失效）。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { appMenuActions } from "../src/features/apps/AppBarView.tsx";
import { addressError, AppAddressBody } from "../src/features/apps/AppAddressDialog.tsx";

const detail = (o: any = {}) =>
  ({ ref: "res:artifact_1", source: "workspace", name: "报名表", url: "https://a-1-x-event-signup.apps.example.com/", mine: true, canEdit: true, hasSource: false, address: "event-signup", available: true, ...o }) as any;

test("能编辑的空间应用：菜单有「访问地址…」（改名在应用设置里）；只能查看的、商店应用没有", () => {
  const labels = (d: any) => appMenuActions(d, false).map((x) => x.label);
  assert.ok(labels(detail()).includes("访问地址…"));
  assert.ok(!labels(detail()).includes("重命名…"), "改名搬到应用设置的「基本信息」");
  assert.ok(!labels(detail({ canEdit: false, address: undefined })).includes("访问地址…"));
  assert.ok(!labels(detail({ source: "store", ref: "store:x" })).includes("访问地址…"));
});

test("addressError：小写英文、数字和 -，2–40 个字符；不能和现在一样", () => {
  assert.equal(addressError("signup", "event-signup"), null);
  assert.equal(addressError("Sign Up", "event-signup"), "只能用小写英文字母、数字和 -，2–40 个字符，以字母或数字开头");
  assert.equal(addressError("活动", "x"), "只能用小写英文字母、数字和 -，2–40 个字符，以字母或数字开头");
  assert.equal(addressError("event-signup", "event-signup"), "和现在的地址一样");
  assert.equal(addressError("", "x"), "请输入地址标识");
});

test("AppAddressBody：显示当前地址与标识，说明改地址后旧地址会失效", () => {
  const html = renderToStaticMarkup(h(AppAddressBody, { detail: detail(), value: "signup", onChange() {}, error: null }));
  assert.match(html, /a-1-x-event-signup\.apps\.example\.com/);
  assert.match(html, /event-signup/);
  assert.match(html, /旧地址会失效/);
});
