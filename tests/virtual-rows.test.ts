/**
 * 资产库无限滚动的 DOM 回收（规模化审查 S-40）：行数多了（> VIRTUAL_MIN 行）只渲染可视区上下各一段，
 * 屏外的行换成等高的占位；有焦点（键盘操作、菜单打开）的那一行一直保留，焦点与菜单不会因为滚动丢掉。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { visibleRange, rowSegments, VIRTUAL_MIN } from "../src/lib/virtualRows.ts";

test("visibleRange：按滚动位置、视口高度、列表在容器里的偏移、行高算出要渲染的区间（上下各多渲染 overscan 行）", () => {
  // 列表从容器 200px 处开始，行高 50，视口 500，滚到 1200：可见的是第 20–30 行
  assert.deepEqual(visibleRange({ scrollTop: 1200, viewport: 500, listTop: 200, rowHeight: 50, count: 1000, overscan: 10 }), [10, 40]);
  // 还没滚到列表：从第 0 行开始
  assert.deepEqual(visibleRange({ scrollTop: 0, viewport: 500, listTop: 200, rowHeight: 50, count: 1000, overscan: 10 }), [0, 16]);
  // 到底：不越界
  assert.deepEqual(visibleRange({ scrollTop: 100_000, viewport: 500, listTop: 200, rowHeight: 50, count: 100, overscan: 10 }), [90, 100]);
});

test("rowSegments：区间外的换成占位；有焦点的行在区间外时单独保留，前后占位照算", () => {
  assert.deepEqual(rowSegments(100, [10, 20], null), [{ gap: 10 }, { from: 10, to: 20 }, { gap: 80 }]);
  assert.deepEqual(rowSegments(100, [10, 20], 50), [{ gap: 10 }, { from: 10, to: 20 }, { gap: 30 }, { from: 50, to: 51 }, { gap: 49 }]);
  assert.deepEqual(rowSegments(100, [10, 20], 15), [{ gap: 10 }, { from: 10, to: 20 }, { gap: 80 }]);
  assert.deepEqual(rowSegments(30, [0, 30], null), [{ from: 0, to: 30 }]);
  assert.deepEqual(rowSegments(100, [10, 20], 3), [{ gap: 3 }, { from: 3, to: 4 }, { gap: 6 }, { from: 10, to: 20 }, { gap: 80 }]);
});

test("行数不多时不回收", () => {
  assert.equal(VIRTUAL_MIN, 200);
});
