// UX 审查（2026-10-14）样式：回答表格不换行 + 首列可换行 + 横向渐隐（#8）；运行中呼吸环与状态文字只动伪元素的 transform / opacity（#26）。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/styles/base.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const rule = (sel: string) => {
  const i = css.indexOf(sel + " {");
  assert.ok(i >= 0, `没有 ${sel}`);
  return css.slice(i, css.indexOf("}", i));
};

test("回答表格：th / td 不换行，首列可换行且至少 8em，整表横向滚动时两端渐隐（#8）", () => {
  assert.match(css, /\.prose-chat th,\s*\.prose-chat td \{\s*white-space: nowrap;/);
  assert.match(css, /\.prose-chat th:first-child,\s*\.prose-chat td:first-child \{\s*white-space: normal;\s*min-width: 8em;/);
  assert.match(rule(".prose-chat table"), /mask-image: linear-gradient\(to right, transparent, black var\(--fade-start\)/);
  assert.match(css, /\.prose-chat table \{\s*animation: scroll-fade-x linear both;\s*animation-timeline: scroll\(self inline\)/);
});

test("运行中：呼吸环与状态文字的循环动效在伪元素上，关键帧只有 transform / opacity；减少动态时停住（#26）", () => {
  for (const name of ["run-breathe-ring", "run-shimmer"]) {
    const i = css.indexOf(`@keyframes ${name} {`);
    const body = css.slice(i, css.indexOf("\n}", i));
    const props = new Set([...body.matchAll(/([a-z-]+)\s*:/g)].map((m) => m[1]));
    assert.deepEqual([...props].filter((p) => p !== "transform" && p !== "opacity"), [], `${name} 只动 transform / opacity`);
  }
  assert.match(rule(".run-breathe::after"), /animation: run-breathe-ring/);
  assert.match(rule(".run-shimmer::after"), /content: attr\(data-shimmer\)/);
  assert.doesNotMatch(rule(".run-shimmer"), /animation/);
  assert.doesNotMatch(rule(".run-breathe"), /animation/);
  const reduced = css.slice(css.indexOf("@media (prefers-reduced-motion: reduce)"));
  assert.match(reduced, /\.run-breathe::after \{\s*animation: none;/);
  assert.match(reduced, /\.run-shimmer::after \{\s*animation: none;/);
});
