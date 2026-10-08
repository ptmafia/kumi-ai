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
test("「回到最新」在输入框上方自己占一行，不浮在滚动区上盖住卡片底栏（设计走查 C-02）", async () => {
  const { JumpToLatest } = await import("../src/features/conversation/JumpToLatest.tsx");
  assert.equal(renderToStaticMarkup(h(JumpToLatest, { show: false, onClick() {} })), "");
  const html = renderToStaticMarkup(h(JumpToLatest, { show: true, onClick() {} }));
  assert.match(html, /data-slot="jump-to-latest"/);
  assert.match(html, /回到最新/);
  assert.doesNotMatch(html, /absolute|fixed|-top-/);
  for (const f of ["src/features/conversation/ConversationPage.tsx", "src/features/agents/editor/DebugConversation.tsx"]) {
    const s = readFileSync(new URL("../" + f, import.meta.url), "utf8");
    assert.match(s, /<JumpToLatest\b/, f);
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
});
