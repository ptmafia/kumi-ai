import test from "node:test";
import assert from "node:assert/strict";
import { cn } from "../src/lib/utils.ts";
import { buttonVariants } from "../src/components/ui/button.tsx";

test("自定义字阶是字号，不会吞掉文字颜色", () => {
  assert.equal(cn("bg-ink text-ink-inverse h-8 text-ui"), "bg-ink text-ink-inverse h-8 text-ui");
});

test("两个自定义字阶互相覆盖，后者生效", () => {
  assert.equal(cn("text-caption text-ui"), "text-ui");
  assert.equal(cn("text-title-sm text-title"), "text-title");
});

test("文字颜色之间仍然互相覆盖", () => {
  assert.equal(cn("text-ink-2 text-ink"), "text-ink");
});

test("自定义阴影与内置阴影属于同一组", () => {
  assert.equal(cn("shadow-sm shadow-pop"), "shadow-pop");
  assert.equal(cn("focus-visible:shadow-focus shadow-pop"), "focus-visible:shadow-focus shadow-pop");
});

test("主按钮的类名同时保留墨色底、反白文字和字号", () => {
  const cls = cn(buttonVariants({ variant: "primary" }));
  for (const c of ["bg-ink", "text-ink-inverse", "text-ui"])
    assert.ok(cls.split(" ").includes(c), `${c} 丢失：${cls}`);
});
