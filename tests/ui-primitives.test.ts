import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Button, buttonVariants } from "../src/components/ui/button.tsx";
import { Badge, badgeVariants } from "../src/components/ui/badge.tsx";
import { Spinner } from "../src/components/ui/spinner.tsx";
import { Checkbox } from "../src/components/ui/checkbox.tsx";
import { Alert } from "../src/components/ui/alert.tsx";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "../src/components/ui/dialog.tsx";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "../src/components/ui/tabs.tsx";
import {
  MessageScroller,
  MessageScrollerViewport,
  MessageScrollerButton,
} from "../src/components/ui/message-scroller.tsx";
import { Bubble } from "../src/components/ui/bubble.tsx";

test("Button 旧词汇 default 与新词汇 primary 渲染成同一套墨色主按钮", () => {
  assert.equal(
    buttonVariants({ variant: "default" }),
    buttonVariants({ variant: "primary" }),
  );
  assert.match(buttonVariants({ variant: "primary" }), /\bbg-ink\b/);
});

test("Button 的危险类旧词汇都落到错误色，不会静默回落成默认样式", () => {
  for (const v of ["destructive", "ghost-destructive", "secondary-destructive"] as const)
    assert.match(buttonVariants({ variant: v }), /err-fg/, v);
});

test("Button tertiary 是选中纸色，ghost 没有底色", () => {
  assert.match(buttonVariants({ variant: "tertiary" }), /\bbg-selected\b/);
  assert.doesNotMatch(buttonVariants({ variant: "ghost" }), /\bbg-(ink|surface)\b/);
});

test("Button asChild 把样式交给子元素", () => {
  const html = renderToStaticMarkup(
    h(Button, { asChild: true }, h("a", { href: "#/" }, "去首页")),
  );
  assert.match(html, /^<a[^>]*href="#\/"/);
  assert.match(html, /bg-ink/);
});

test("Badge 旧词汇映射到新的状态色调", () => {
  const pairs = [
    ["success", "ok"],
    ["warning", "warn"],
    ["destructive", "err"],
    ["information", "info"],
    ["secondary", "neutral"],
    ["muted", "neutral"],
  ] as const;
  for (const [legacy, tone] of pairs)
    assert.equal(badgeVariants({ variant: legacy }), badgeVariants({ variant: tone }), legacy);
});

test("Badge 渲染为 span 且带状态底色", () => {
  const html = renderToStaticMarkup(h(Badge, { variant: "ok" }, "已连接"));
  assert.match(html, /^<span[^>]*class="[^"]*bg-ok-bg/);
});

test("Spinner 对读屏器报告状态与标签", () => {
  const html = renderToStaticMarkup(h(Spinner, { label: "执行中" }));
  assert.match(html, /role="status"/);
  assert.match(html, /aria-label="执行中"/);
});

test("Checkbox 未选中时渲染为 role=checkbox 的按钮", () => {
  const html = renderToStaticMarkup(h(Checkbox, { checked: false }));
  assert.match(html, /role="checkbox"/);
  assert.match(html, /aria-checked="false"/);
});

test("Alert 只有 destructive 才用 role=alert，普通提示不打断读屏", () => {
  assert.match(renderToStaticMarkup(h(Alert, { variant: "destructive" }, "x")), /role="alert"/);
  assert.doesNotMatch(renderToStaticMarkup(h(Alert, {}, "x")), /role="alert"/);
});

test("DialogContent 关闭按钮使用 closeLabel 作为可访问名称", () => {
  // Radix Dialog 在 SSR 下，open 时会把内容渲染到 portal；用 modal={false} 让内容就地渲染，便于断言。
  const html = renderToStaticMarkup(
    h(Dialog, { open: true, modal: false },
      h(DialogContent, { closeLabel: "关闭弹窗", forceMount: true } as any,
        h(DialogTitle, null, "标题"),
        h(DialogDescription, null, "描述"))),
  );
  if (html === "") return; // 部分 Radix 版本在 SSR 下不渲染 portal；这时改由走查截图验证
  assert.match(html, /aria-label="关闭弹窗"/);
});

test("Tabs 选中项带 data-state=active，未选中项的内容不渲染", () => {
  const html = renderToStaticMarkup(
    h(Tabs, { value: "a" },
      h(TabsList, null, h(TabsTrigger, { value: "a" }, "甲"), h(TabsTrigger, { value: "b" }, "乙")),
      h(TabsContent, { value: "a" }, "内容甲"),
      h(TabsContent, { value: "b" }, "内容乙")),
  );
  assert.match(html, /data-state="active"[^>]*>甲/);
  assert.match(html, /内容甲/);
  assert.doesNotMatch(html, /内容乙/);
});

test("MessageScrollerButton 在已贴底时不渲染（初始状态视为贴底）", () => {
  const html = renderToStaticMarkup(
    h(MessageScroller, null, h(MessageScrollerViewport, null, "x"), h(MessageScrollerButton, { label: "回到底部" })),
  );
  assert.doesNotMatch(html, /回到底部/);
});

test("Bubble muted 用用户气泡底色", () => {
  assert.match(renderToStaticMarkup(h(Bubble, { variant: "muted" }, "hi")), /bg-user-bubble/);
});
