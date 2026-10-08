/**
 * 按钮位置与状态的统一规范（docs/ui-patterns.md「按钮位置」）：
 *   对话框 / 抽屉主要操作在右下角（次要 → 主要），辅助操作在左下角（start 插槽）；
 *   一个对话框里的多块独立表单，每块的按钮右对齐放在该块末尾（FormActions）；保存中显示「保存中…」；没改动、必填为空时不可点。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";

(globalThis as any).localStorage ??= { getItem: () => null, setItem: () => {} };
const { DialogFooter } = await import("../src/components/ui/dialog.tsx");
const { SheetFooter } = await import("../src/components/ui/sheet.tsx");
const { FormActions } = await import("../src/components/FormActions.tsx");
const { AccountBody } = await import("../src/app/AccountDialog.tsx");
const { ConfirmDialogBody } = await import("../src/components/ConfirmDialog.tsx");
const { AlertDialog } = await import("../src/components/ui/alert-dialog.tsx");

const startFirst = (html: string, slot: string) => {
  assert.match(html, new RegExp(`data-slot="${slot}"[^>]*class="[^"]*justify-end`));
  assert.match(html, new RegExp(`data-slot="${slot}-start" class="[^"]*mr-auto[^"]*">\\s*<a[^>]*>了解更多</a></div><button>取消</button><button>保存</button>`));
};

test("DialogFooter / SheetFooter：主要操作右对齐（次要 → 主要），start 插槽是左下角的辅助区", () => {
  const footer = (C: any, slot: string) => renderToStaticMarkup(h(C, { start: h("a", { href: "#" }, "了解更多") }, h("button", null, "取消"), h("button", null, "保存")));
  startFirst(footer(DialogFooter, "dialog-footer"), "dialog-footer");
  startFirst(footer(SheetFooter, "sheet-footer"), "sheet-footer");
  // 没有辅助操作时不渲染左侧容器
  assert.doesNotMatch(renderToStaticMarkup(h(SheetFooter, null, h("button", null, "关闭"))), /sheet-footer-start/);
});

test("FormActions：分块表单的按钮右对齐放在该块末尾；说明文字紧挨按钮左边", () => {
  const html = renderToStaticMarkup(h(FormActions, { hint: "没有需要保存的更改", children: h("button", null, "保存") }));
  assert.match(html, /^<div data-slot="form-actions" class="[^"]*justify-end[^"]*"><span[^>]*>没有需要保存的更改<\/span><button>保存<\/button><\/div>$/);
});

test("账号设置：显示名与改密码两块各自的按钮右对齐放在块末尾，不在输入框右边、不在左下角；没改动 / 必填为空时不可点", () => {
  const html = renderToStaticMarkup(h(AccountBody, { user: { id: "usr_1", name: "所有者", email: "o@example.com" } as any }));
  const actions = [...html.matchAll(/data-slot="form-actions"[^>]*>([\s\S]*?)<\/div>/g)];
  assert.equal(actions.length, 2, "两块表单各有一行操作");
  assert.match(actions[0][1], /<button[^>]*type="submit"[^>]*disabled=""[^>]*>保存<\/button>/, "显示名没改时「保存」不可点");
  assert.match(actions[1][1], /<button[^>]*type="submit"[^>]*disabled=""[^>]*>修改密码<\/button>/, "密码没填时「修改密码」不可点");
  // 输入框所在的那一行里没有按钮；不再有 self-start 的左下角按钮
  assert.doesNotMatch(html, /<input[^>]*autoComplete="name"[^>]*\/?>\s*<button/i);
  assert.doesNotMatch(html, /self-start/);
  // 两块的按钮都在各自内容之后
  assert.ok(html.indexOf("工作空间成员看到的名字") < html.indexOf(actions[0][0]));
  assert.ok(html.indexOf("再次输入新密码") < html.indexOf(actions[1][0]));
});

test("确认框：取消在左、确认在右；删除类确认按钮直接写动作（删除），不写「确认删除」", async () => {
  const { readFileSync, readdirSync } = await import("node:fs");
  const { join } = await import("node:path");
  assert.match(readFileSync(new URL("../src/components/ConfirmDialog.tsx", import.meta.url), "utf8"), /confirmLabel = t\("删除"\)/);
  const walk = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : /\.tsx?$/.test(e.name) ? [join(d, e.name)] : []));
  const bad = walk(new URL("../src", import.meta.url).pathname).filter((f) => /t\("确认(删除|移除|吊销)"\)/.test(readFileSync(f, "utf8")));
  assert.deepEqual(bad, [], "确认按钮直接写动作");
  const html = renderToStaticMarkup(
    h(AlertDialog, { open: true }, h(ConfirmDialogBody, { title: "删除？", description: "删除后无法恢复。", cancelLabel: "取消", confirmLabel: "删除", tone: "danger", busy: false, onConfirmClick() {} })),
  );
  assert.ok(html.indexOf(">取消<") < html.indexOf(">删除<"));
});
