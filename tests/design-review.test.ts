/**
 * 设计走查（docs/product-review/2026-10-08-design-review.md）修复的单元测试。
 */
import test from "node:test";
import assert from "node:assert/strict";

const { returnFocusHandlers } = await import("../src/components/ui/returnFocus.ts");

type El = { isConnected: boolean; focused: number; focus: () => void };
const el = (connected = true): El => {
  const e: El = { isConnected: connected, focused: 0, focus: () => void e.focused++ };
  return e;
};
const ev = () => {
  const e = { defaultPrevented: false, preventDefault: () => void (e.defaultPrevented = true) };
  return e;
};

test("对话框关闭后焦点回到打开前的元素（没有 DialogTrigger 时 Radix 不会还焦点，D-01）", () => {
  const trigger = el();
  const body = el();
  let active: unknown = trigger;
  const h = returnFocusHandlers(() => ({ activeElement: active, body }));
  h.onOpenAutoFocus()(ev() as unknown as Event);
  active = body;
  const close = ev();
  h.onCloseAutoFocus()(close as unknown as Event);
  assert.equal(trigger.focused, 1);
  assert.equal(close.defaultPrevented, true, "自己还了焦点，就不让 Radix 再把焦点放到（不存在的）trigger 上");
});

test("打开前焦点在 body 或元素已经卸载：不处理，交给 Radix 的默认行为", () => {
  const body = el();
  const gone = el(false);
  for (const before of [body, gone]) {
    const h = returnFocusHandlers(() => ({ activeElement: before, body }));
    h.onOpenAutoFocus()(ev() as unknown as Event);
    const close = ev();
    h.onCloseAutoFocus()(close as unknown as Event);
    assert.equal(close.defaultPrevented, false);
    assert.equal(before.focused, 0);
  }
});

test("调用方自己处理了关闭焦点（preventDefault）时不再抢焦点", () => {
  const trigger = el();
  const h = returnFocusHandlers(() => ({ activeElement: trigger, body: el() }));
  h.onOpenAutoFocus()(ev() as unknown as Event);
  h.onCloseAutoFocus((e) => e.preventDefault())(ev() as unknown as Event);
  assert.equal(trigger.focused, 0);
});

const { dialogCloseAction } = await import("../src/components/dialogGuardState.ts");
test("对话框关闭（Esc / 遮罩 / ✕ / 取消）：提交中忽略；有未保存的输入先确认；否则直接关（D-03）", () => {
  assert.equal(dialogCloseAction({ busy: true, dirty: true }), "ignore");
  assert.equal(dialogCloseAction({ busy: true, dirty: false }), "ignore");
  assert.equal(dialogCloseAction({ busy: false, dirty: true }), "ask");
  assert.equal(dialogCloseAction({ busy: false, dirty: false }), "close");
});

import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
test("「回到最新」放在输入框底栏（Composer 的 trailing），不浮在滚动区上盖住卡片底栏，也不改变滚动区高度（设计走查 C-02）", async () => {
  const { JumpToLatest } = await import("../src/features/conversation/JumpToLatest.tsx");
  assert.equal(renderToStaticMarkup(h(JumpToLatest, { show: false, onClick() {} })), "");
  const html = renderToStaticMarkup(h(JumpToLatest, { show: true, onClick() {} }));
  assert.match(html, /data-slot="jump-to-latest"/);
  assert.match(html, /回到最新/);
  assert.doesNotMatch(html, /absolute|fixed|-top-/);
  for (const f of ["src/features/conversation/ConversationPage.tsx", "src/features/agents/editor/DebugConversation.tsx"]) {
    const s = readFileSync(new URL("../" + f, import.meta.url), "utf8");
    assert.match(s, /trailing=\{<JumpToLatest\b/, f);
    assert.doesNotMatch(s, /absolute -top-10/, f);
  }
});

const { truncatedText, refreshAutoTitle } = await import("../src/lib/autoTitle.ts");
test("截断判断：单行省略号放不下、多行 line-clamp 放不下才算截断（D-04）", () => {
  const box = (sw: number, cw: number, sh = 20, ch = 20) => ({ scrollWidth: sw, clientWidth: cw, scrollHeight: sh, clientHeight: ch });
  assert.equal(truncatedText(box(200, 100), { textOverflow: "ellipsis", overflowX: "hidden", webkitLineClamp: "none" }), true);
  assert.equal(truncatedText(box(100, 100), { textOverflow: "ellipsis", overflowX: "hidden", webkitLineClamp: "none" }), false);
  assert.equal(truncatedText(box(100, 100, 60, 40), { textOverflow: "clip", overflowX: "hidden", webkitLineClamp: "2" }), true);
  assert.equal(truncatedText(box(300, 100), { textOverflow: "clip", overflowX: "auto", webkitLineClamp: "none" }), false, "横向滚动的不算截断");
});

test("悬停补全文：截断且没有 title 时补上；文字变了或不再截断时更新 / 去掉自动补的 title，不碰调用方自己写的 title（D-04）", () => {
  const attrs = new Map<string, string>();
  const el = {
    innerText: "很长的名称",
    getAttribute: (k: string) => attrs.get(k) ?? null,
    setAttribute: (k: string, v: string) => void attrs.set(k, v),
    removeAttribute: (k: string) => void attrs.delete(k),
  };
  refreshAutoTitle(el, true);
  assert.equal(attrs.get("title"), "很长的名称");
  el.innerText = "改过的名称";
  refreshAutoTitle(el, true);
  assert.equal(attrs.get("title"), "改过的名称");
  refreshAutoTitle(el, false);
  assert.equal(attrs.has("title"), false);
  attrs.set("title", "调用方写的");
  refreshAutoTitle(el, true);
  assert.equal(attrs.get("title"), "调用方写的");
  // 自动补过之后调用方又写了自己的 title：交还给调用方，之后不再改它（界面扫描 M4 改成页面一变就扫之后）
  attrs.clear();
  refreshAutoTitle(el, true);
  attrs.set("title", "调用方后来写的完整说明");
  refreshAutoTitle(el, true);
  refreshAutoTitle(el, false);
  assert.equal(attrs.get("title"), "调用方后来写的完整说明");
  assert.equal(attrs.has("data-auto-title"), false);
});

test("日文界面的词组断行只管界面文案：模型 / 用户写的内容（data-content、.prose-chat）恢复普通断行（设计走查 C-06）", () => {
  const css = readFileSync(new URL("../src/styles/base.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const rule = css.match(/:lang\(ja\)\s*:is\(\.prose-chat,\s*\[data-content\]\)\s*\{([^}]*)\}/);
  assert.ok(rule, "base.css 里要有 :lang(ja) :is(.prose-chat, [data-content]) 的重置规则");
  assert.match(rule![1], /word-break:\s*normal/);
  assert.match(rule![1], /line-break:\s*auto/);
  const card = readFileSync(new URL("../src/features/cards/CardView.tsx", import.meta.url), "utf8");
  assert.ok((card.match(/data-content/g) ?? []).length >= 3, "卡片的标题区、正文、备注标成 data-content");
  const msg = readFileSync(new URL("../src/features/conversation/Messages.tsx", import.meta.url), "utf8");
  assert.match(msg, /data-content[^>]*bg-user-bubble|bg-user-bubble[^>]*data-content/, "用户消息气泡标成 data-content");
});

test("对话框里的输入框 autoFocus 抢在打开事件之前拿到焦点时，还给打开前最后一个在对话框外的元素（D-01）", async () => {
  const { pickReturnTarget } = await import("../src/components/ui/returnFocus.ts");
  const body = { isConnected: true, focus() {} };
  const trigger = { isConnected: true, focus() {} };
  const input = { isConnected: true, focus() {} };
  const content = { contains: (x: unknown) => x === input };
  assert.equal(pickReturnTarget(input, content, [trigger, input], body), trigger);
  assert.equal(pickReturnTarget(trigger, content, [trigger], body), trigger);
  assert.equal(pickReturnTarget(body, content, [body], body), null);
  assert.equal(pickReturnTarget(input, content, [input], body), null);
});

test("对话框打开时焦点已经在里面（autoFocus，Radix 不触发打开事件）：关闭时按焦点记录找回打开前的元素（D-01）", async () => {
  const { returnFocusHandlers, rememberFocus } = await import("../src/components/ui/returnFocus.ts");
  let focused = 0;
  const trigger = { isConnected: true, focus: () => void focused++ };
  const input = { isConnected: false, focus() {} };
  rememberFocus(trigger);
  rememberFocus(input);
  const h = returnFocusHandlers(() => ({ activeElement: null, body: {} }));
  const e = { defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, currentTarget: { contains: (x: unknown) => x === input } };
  h.onCloseAutoFocus()(e as unknown as Event);
  assert.equal(focused, 1);
  assert.equal(e.defaultPrevented, true);
});

test("从菜单项打开的对话框：记下的菜单项已经卸载时，按焦点记录还给菜单的触发按钮（D-01）", async () => {
  const { returnFocusHandlers, rememberFocus } = await import("../src/components/ui/returnFocus.ts");
  let focused = 0;
  const menuTrigger = { isConnected: true, focus: () => void focused++ };
  const menuItem = { isConnected: true, focus() {} };
  rememberFocus(menuTrigger);
  rememberFocus(menuItem);
  const h = returnFocusHandlers(() => ({ activeElement: menuItem, body: {} }));
  h.onOpenAutoFocus()({ currentTarget: { contains: () => false } } as unknown as Event);
  menuItem.isConnected = false;
  const e = { defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, currentTarget: { contains: () => false } };
  h.onCloseAutoFocus()(e as unknown as Event);
  assert.equal(focused, 1);
});

test("窗口宽度跨过 768px 时页面不重新挂载：外壳只有一棵树、一个 <main>（设计走查 C-09：以前窄屏与宽屏是两棵树，缩放窗口会丢掉输入框焦点、草稿与滚动位置）", () => {
  const s = readFileSync(new URL("../src/app/Shell.tsx", import.meta.url), "utf8");
  assert.equal(s.split("<main").length - 1, 1);
  assert.doesNotMatch(s, /if \(viewport === "narrow"\)\s*return/);
});

test("评估用例的新建 / 编辑用抽屉（多个大文本框，用户决定 2026-10-09）：Drawer + 放弃更改确认，不再是对话框", () => {
  const s = readFileSync(new URL("../src/features/evals/EvalSetPage.tsx", import.meta.url), "utf8");
  const body = s.slice(s.indexOf("function CaseDrawer"), s.indexOf("function ImportDialog"));
  assert.ok(body.length > 0, "有 CaseDrawer");
  assert.match(body, /<Drawer\b/);
  assert.match(body, /useDiscardGuard\(/);
  assert.doesNotMatch(body, /<DialogContent/);
  assert.doesNotMatch(s, /CaseDialog/);
});
