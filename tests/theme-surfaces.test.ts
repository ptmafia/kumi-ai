/**
 * 暗色下仍要保持白色的地方（代码复核 I2、I3，docs/superpowers/specs/2026-10-26-dk-design.md §三）：
 *   - HTML 资产与邮件预览是「文档」，作者没写底色时靠浏览器默认的白底黑字：iframe 元素本身用两种外观一样的纸色，不依赖浏览器给 iframe 铺不透明底；
 *   - 叠在广告图上的文字与轮播点（Meta Story 预览）：在图片上，和外观无关，固定白色；
 *   - 白色版字标（KumiLogo variant="white"，放在深色底上）不能跟着 ink-inverse 在暗色下变黑。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const val = (css: string, name: string) => new RegExp(`\\n\\s*${name}:\\s*([^;]+);`).exec(css)?.[1].trim();

test("纸色与图片上的白：两种外观都是白色（暗色里不覆盖）", () => {
  const light = read("src/styles/tokens.css");
  const dark = read("src/styles/tokens-dark.css");
  assert.equal(val(light, "--paper"), "#ffffff");
  assert.equal(val(light, "--on-media"), "#ffffff");
  assert.equal(val(dark, "--paper"), undefined);
  assert.equal(val(dark, "--on-media"), undefined);
});

test("资产 / 邮件预览的 iframe 用纸色；Story 文案与轮播点用图片上的白；白色字标不用 ink-inverse", () => {
  const frame = read("src/components/AssetFrame.tsx");
  assert.doesNotMatch(frame, /bg-surface/);
  assert.equal((frame.match(/bg-paper/g) ?? []).length, 2);
  const meta = read("src/features/cards/bodies/MetaAd.tsx");
  assert.doesNotMatch(meta, /text-ink-inverse|"bg-surface"|bg-surface\/50/);
  assert.match(meta, /text-on-media/);
  assert.match(meta, /bg-on-media\/50/);
  assert.doesNotMatch(read("src/components/brand/KumiLogo.tsx"), /var\(--ink-inverse\)/);
});

test("浮层用 raised、高亮行用 raised-hover；焦点阴影用 focus-ring；开关关着用 switch-off；暗色下应用页的 iframe 留边加框（设计复核 I-1～I-4）", () => {
  for (const p of ["src/components/ui/dropdown-menu.tsx", "src/components/ui/select.tsx", "src/components/ui/popover.tsx"]) {
    const s = read(p);
    assert.doesNotMatch(s, /\bbg-surface\b/, p);
    assert.match(s, /\bbg-raised\b/, p);
    assert.doesNotMatch(s, /data-\[highlighted\]:bg-hover/, p);
  }
  assert.match(read("src/components/ui/dropdown-menu.tsx"), /data-\[highlighted\]:bg-raised-hover/);
  assert.match(read("src/components/ui/sonner.tsx"), /"--normal-bg": "var\(--raised\)"/);
  const tokens = read("src/styles/tokens.css");
  assert.match(tokens, /--shadow-focus: 0 0 0 3px var\(--focus-ring\);/);
  assert.match(tokens, /--shadow-focus-err: 0 0 0 3px var\(--focus-ring-err\);/);
  const sw = read("src/components/ui/switch.tsx");
  assert.match(sw, /\bbg-switch-off\b/);
  assert.doesNotMatch(sw, /\bbg-border-strong\b/);
  assert.match(read("src/features/apps/AppPage.tsx"), /data-app-page-frame/);
  assert.match(read("src/styles/base.css"), /:root\[data-theme="dark"\] \[data-app-page-frame\]/);
});

test("账号菜单：选「跟随系统」时右侧写出现在实际是哪种（跟随系统 · 深色）", () => {
  const s = read("src/app/AccountMenu.tsx");
  assert.match(s, /useResolvedTheme\(\)/);
  assert.match(s, /themeChoice === "system"/);
});
