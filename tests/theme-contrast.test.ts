/**
 * 两种外观的对比度（WCAG 2.x 相对亮度，docs/superpowers/specs/2026-10-26-dk-design.md §四）：
 * 要读的文字 ≥ 4.5:1；非文字（焦点环、完成标记、图表系列色）≥ 3:1。暗色不允许例外；
 * 浅色有两对原本就差一点（不在暗色主题这一流修），列在 LIGHT_KNOWN 里，数值变了（变好或变坏）都会提醒更新。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
/** 取出某个选择器块里的 --name: value */
function block(css: string, selector: string): Record<string, string> {
  const i = css.indexOf(selector + " {");
  assert.ok(i >= 0, `找不到 ${selector}`);
  const body = css.slice(css.indexOf("{", i) + 1, css.indexOf("\n}", i));
  return Object.fromEntries([...body.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map(([, n, v]) => [n, v.trim()]));
}
const LIGHT = block(read("src/styles/tokens.css"), ":root");
const DARK = { ...LIGHT, ...block(read("src/styles/tokens-dark.css"), ':root[data-theme="dark"]') };

function hex(t: Record<string, string>, name: string): string {
  let v = t[name];
  for (let n = 0; v?.startsWith("var(") && n < 5; n++) v = t[v.slice(4, -1).trim()];
  assert.match(v ?? "", /^#[0-9a-f]{6}$/i, `${name} 不是 6 位十六进制：${v}`);
  return v;
}
const lum = (h: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
export const contrast = (a: string, b: string) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};

/** 要读的文字：[前景, 背景] */
const TEXT: [string, string][] = [
  ...["canvas", "surface", "surface-2", "hover", "selected", "user-bubble"].flatMap((bg) => ["ink", "ink-2", "ink-3"].map((fg) => [fg, bg] as [string, string])),
  ["ink-inverse", "ink"],
  ...["canvas", "surface", "surface-2", "accent-soft"].map((bg) => ["accent-ink", bg] as [string, string]),
  ["ok-fg", "ok-bg"],
  ["ok-fg", "surface"],
  ["warn-fg", "warn-bg"],
  ["warn-fg", "warn-surface"],
  ["warn-fg", "surface"],
  ["err-fg", "err-bg"],
  ["err-fg", "err-surface"],
  ["err-fg", "surface"],
  ["neutral-fg", "neutral-bg"],
  ["info-fg", "info-bg"],
  ["agent-blue-fg", "agent-blue-bg"],
  ["agent-violet-fg", "agent-violet-bg"],
  ["agent-teal-fg", "agent-teal-bg"],
];
/** 非文字：[图形, 背景] */
const GRAPHIC: [string, string][] = [
  ["accent-ink", "canvas"],
  ["accent-ink", "surface"],
  ["accent-ink", "selected"],
  ["ok-mark", "canvas"],
  ["ok-mark", "surface"],
  ...[1, 2, 3, 4, 5, 6, 7, 8].map((i) => [`data-${i}`, "surface"] as [string, string]),
];
/** 浅色原有的差距（不在本流修）：数值写死，变了就提醒更新这张表 */
const LIGHT_KNOWN: Record<string, number> = {
  "ink-3 on hover": 4.46,
  "ink-3 on selected": 4.07,
  "ink-3 on user-bubble": 4.26,
  "data-3 on surface": 2.82,
  "data-4 on surface": 2.17,
  "data-5 on surface": 2.69,
};

function failures(t: Record<string, string>) {
  const bad: string[] = [];
  for (const [fg, bg] of TEXT) {
    const r = contrast(hex(t, `--${fg}`), hex(t, `--${bg}`));
    if (r < 4.5) bad.push(`${fg} on ${bg}=${r.toFixed(2)}`);
  }
  for (const [fg, bg] of GRAPHIC) {
    const r = contrast(hex(t, `--${fg}`), hex(t, `--${bg}`));
    if (r < 3) bad.push(`${fg} on ${bg}=${r.toFixed(2)}`);
  }
  return bad;
}

test("暗色：文字 ≥ 4.5:1、焦点环 / 完成标记 / 图表系列色 ≥ 3:1，没有例外", () => {
  assert.deepEqual(failures(DARK), []);
});

test("浅色：除了已知的几对（不在本流修），全部达标；已知的数值没变", () => {
  const bad = failures(LIGHT);
  const known = Object.entries(LIGHT_KNOWN).map(([k, v]) => `${k}=${v.toFixed(2)}`);
  assert.deepEqual(bad.sort(), known.sort());
});

test("暗色的品牌强调色比浅色提亮，焦点环在暗底上清楚（≥ 4.5:1，不只是够 3:1）", () => {
  assert.ok(lum(hex(DARK, "--accent-ink")) > lum(hex(LIGHT, "--accent-ink")));
  assert.ok(contrast(hex(DARK, "--accent-ink"), hex(DARK, "--canvas")) >= 4.5);
});

test("暗色的 ink-4 也够正文对比度（有些地方拿它写要读的说明：工作空间行的「本体 · 应用 · 自动化」、自动化的下次时间）", () => {
  for (const bg of ["canvas", "surface", "surface-2"]) assert.ok(contrast(hex(DARK, "--ink-4"), hex(DARK, `--${bg}`)) >= 4.5, `ink-4 on ${bg}`);
  // 仍比 ink-3 弱一档
  assert.ok(lum(hex(DARK, "--ink-4")) < lum(hex(DARK, "--ink-3")));
});

// ---------- 设计复核（I-1 浮层层级、I-2 焦点环、I-3 关着的开关）：按实际画出来的颜色算 ----------
/** 半透明的颜色（rgb(r g b / a)）叠在底色上 */
function over(t: Record<string, string>, name: string, bg: string): string {
  const m = /rgb\((\d+) (\d+) (\d+) \/ ([\d.]+)\)/.exec(t[name] ?? "");
  assert.ok(m, `${name} 应是 rgb(r g b / a)：${t[name]}`);
  const [r, g, b, a] = [Number(m![1]), Number(m![2]), Number(m![3]), Number(m![4])];
  const base = [1, 3, 5].map((i) => parseInt(bg.slice(i, i + 2), 16));
  return "#" + [r, g, b].map((c, i) => Math.round(c * a + base[i] * (1 - a)).toString(16).padStart(2, "0")).join("");
}

test("暗色焦点环（实际画出来的 3px 环）在各级表面与确认卡底上 ≥ 3:1；出错的焦点环同样", () => {
  for (const bg of ["canvas", "surface", "surface-2", "warn-surface", "raised"]) {
    const b = hex(DARK, `--${bg}`);
    assert.ok(contrast(over(DARK, "--focus-ring", b), b) >= 3, `focus-ring on ${bg}`);
    assert.ok(contrast(over(DARK, "--focus-ring-err", b), b) >= 3, `focus-ring-err on ${bg}`);
  }
  // 浅色不变：焦点环仍是原来的 accent-ring / err-bg
  assert.equal(LIGHT["--focus-ring"], "var(--accent-ring)");
  assert.equal(LIGHT["--focus-ring-err"], "var(--err-bg)");
});

test("暗色浮层（菜单、下拉、弹出层、提示）比它压着的侧栏更亮；上面的文字、高亮行都够对比度", () => {
  assert.ok(lum(hex(DARK, "--raised")) > lum(hex(DARK, "--surface-2")), "越上层越亮");
  for (const fg of ["ink", "ink-2", "ink-3", "accent-ink", "err-fg"]) assert.ok(contrast(hex(DARK, `--${fg}`), hex(DARK, "--raised")) >= 4.5, `${fg} on raised`);
  for (const fg of ["ink", "ink-3"]) assert.ok(contrast(hex(DARK, `--${fg}`), hex(DARK, "--raised-hover")) >= 4.5, `${fg} on raised-hover`);
  assert.ok(lum(hex(DARK, "--raised-hover")) > lum(hex(DARK, "--raised")), "高亮行比浮层亮");
  // 浅色不变
  for (const n of ["--raised", "--raised-hover", "--raised-divider"]) assert.match(LIGHT[n], /^var\(--(surface|hover|divider)\)$/);
});

test("关着的开关：轨道对各级表面 ≥ 3:1，滑块对轨道 ≥ 3:1（暗色）", () => {
  for (const bg of ["canvas", "surface", "surface-2"]) assert.ok(contrast(hex(DARK, "--switch-off"), hex(DARK, `--${bg}`)) >= 3, `switch-off on ${bg}`);
  assert.ok(contrast(hex(DARK, "--surface"), hex(DARK, "--switch-off")) >= 3, "滑块");
  assert.equal(LIGHT["--switch-off"], "var(--border-strong)");
});
