/** 应用的默认图标（首字 + 底色）与模板的中性占位图标（docs/brand.md「应用图标」） */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { APP_ICON_TONES, appIconTone, isPlaceholderIcon } from "../shared/app-icon.ts";

const TEMPLATE_ICON = new URL("../server/engine/builtin-skills/app-creator/templates/vite-ts/public/icon.svg", import.meta.url);

test("appIconTone：按名字确定、同名同色，三种底色都用得到", () => {
  assert.deepEqual(APP_ICON_TONES, ["blue", "violet", "teal"], "与 Agent 默认头像同一套色板");
  assert.equal(appIconTone("周报助手"), appIconTone("周报助手"));
  assert.equal(appIconTone("  周报助手 "), appIconTone("周报助手"), "首尾空白不影响");
  const seen = new Set(["周报助手", "Weekly", "数据看板", "客户回访", "竞品雷达", "Launch plan", "活动日历", "素材库", "A", "B", "C"].map(appIconTone));
  assert.deepEqual([...seen].sort(), ["blue", "teal", "violet"]);
  assert.ok(APP_ICON_TONES.includes(appIconTone("")));
});

test("模板的 icon.svg 是中性占位：带 data-kumi-placeholder，没有 Kumi 标志，也不用品牌色", () => {
  const svg = readFileSync(TEMPLATE_ICON, "utf8");
  assert.ok(isPlaceholderIcon(svg));
  assert.ok(isPlaceholderIcon(readFileSync(TEMPLATE_ICON)), "按字节也认得出（发布时拿到的是文件字节）");
  assert.doesNotMatch(svg, /<circle/, "不是三个圆点的 Kumi 标志");
  assert.doesNotMatch(svg, /#3b5bdb|#3852b8|#11296c/i);
  assert.ok(!isPlaceholderIcon('<svg xmlns="http://www.w3.org/2000/svg"/>'));
  assert.ok(!isPlaceholderIcon(new Uint8Array([0x89, 0x50, 0x4e, 0x47])));
});
