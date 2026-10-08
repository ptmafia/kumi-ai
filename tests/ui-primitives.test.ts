import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Button, buttonVariants } from "../src/components/ui/button.tsx";
import { Badge, badgeVariants } from "../src/components/ui/badge.tsx";
import { Spinner } from "../src/components/ui/spinner.tsx";
import { Checkbox } from "../src/components/ui/checkbox.tsx";
import { Alert } from "../src/components/ui/alert.tsx";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "../src/components/ui/tabs.tsx";

test("Button 默认就是墨色主按钮（primary）；旧词汇在 M3 删除后不再存在", () => {
  assert.equal(buttonVariants(), buttonVariants({ variant: "primary" }));
  assert.match(buttonVariants({ variant: "primary" }), /\bbg-ink\b/);
  // 旧词汇不再是 variant：cva 对不认识的取值不加任何样式，结果与不给 variant 一样（不会悄悄回落成主按钮或错误色）
  const bare = buttonVariants({ variant: null });
  for (const v of ["default", "tertiary", "brand", "destructive", "ghost-destructive", "secondary-destructive"])
    assert.equal(buttonVariants({ variant: v as never }), bare, v);
  assert.doesNotMatch(buttonVariants({ variant: "destructive" as never }), /err-fg/);
});

test("Button 的 danger 与 danger-soft 用错误色", () => {
  for (const v of ["danger", "danger-soft"] as const) assert.match(buttonVariants({ variant: v }), /err-fg/, v);
});

test("Button ghost 没有底色；主按钮（含发送）是墨色，没有墨靛一档（用户决定 2026-10-09）", () => {
  assert.doesNotMatch(buttonVariants({ variant: "ghost" }), /\bbg-(ink|surface)\b/);
  assert.match(buttonVariants({ variant: "primary" }), /\bbg-ink\b/);
  assert.doesNotMatch(buttonVariants({ variant: "primary" }), /accent/);
});

test("Button 的 link variant 配任何尺寸都是纯文字链接：高度随文字、左右不留内边距（M3 验收：尺寸类曾盖掉 h-auto px-0）", () => {
  for (const size of ["sm", "default", "lg"] as const) {
    const html = renderToStaticMarkup(h(Button, { variant: "link", size }, "管理 ↗"));
    const cls = (html.match(/class="([^"]*)"/)?.[1] ?? "").split(/\s+/);
    assert.ok(cls.includes("h-auto") && cls.includes("px-0"), `${size}：${cls.join(" ")}`);
    assert.ok(!cls.some((c) => /^(h-\d|px-[1-9])/.test(c)), `${size}：${cls.join(" ")}`);
  }
});

test("Button asChild 把样式交给子元素", () => {
  const html = renderToStaticMarkup(
    h(Button, { asChild: true }, h("a", { href: "#/" }, "去首页")),
  );
  assert.match(html, /^<a[^>]*href="#\/"/);
  assert.match(html, /bg-ink/);
});

test("Badge 只有 tokens 里的五种状态色调和 outline", () => {
  for (const tone of ["neutral", "ok", "warn", "err", "info"] as const) assert.match(badgeVariants({ variant: tone }), new RegExp(`\\bbg-${tone}-bg\\b`), tone);
  assert.equal(badgeVariants(), badgeVariants({ variant: "neutral" }));
  // 旧词汇不再映射到任何色调
  const bare = badgeVariants({ variant: null });
  for (const v of ["default", "secondary", "muted", "success", "warning", "destructive", "information"])
    assert.equal(badgeVariants({ variant: v as never }), bare, v);
  assert.doesNotMatch(badgeVariants({ variant: "destructive" as never }), /err-/);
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

// DialogContent 关闭按钮的可访问名称：SSR 下 Radix 不渲染 portal，单测断言不到；
// 改由 scripts/ui-walkthrough.mjs 在真实浏览器里断言 aria-label 为「关闭」（M3 删掉了 ui-audit-legacy.mjs）。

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
