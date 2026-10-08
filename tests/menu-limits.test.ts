// 下拉菜单与下拉选择的兜底限高（审查 S-02：207 个 Agent 的菜单高 9929px、不能滚动）：
// 弹层一律不超过 min(固定上限, 可用高度)，超出在内部滚动。
import test from "node:test";
import assert from "node:assert/strict";

const { MENU_CONTENT_CLASS } = await import("../src/components/ui/dropdown-menu.tsx");
const { SELECT_CONTENT_CLASS } = await import("../src/components/ui/select.tsx");

test("DropdownMenu：内容限高（不超过可用高度）且可以纵向滚动，不再 overflow-hidden", () => {
  assert.match(MENU_CONTENT_CLASS, /max-h-\[min\(\d+px,var\(--radix-dropdown-menu-content-available-height\)\)\]/);
  assert.match(MENU_CONTENT_CLASS, /overflow-y-auto/);
  assert.doesNotMatch(MENU_CONTENT_CLASS, /(^|\s)overflow-hidden(\s|$)/);
});

test("Select：内容限高为 min(420px, 可用高度)，内部滚动", () => {
  assert.match(SELECT_CONTENT_CLASS, /max-h-\[min\(420px,var\(--radix-select-content-available-height\)\)\]/);
  assert.match(SELECT_CONTENT_CLASS, /overflow-y-auto/);
});
