/**
 * 嵌入应用跟着 Kumi 的外观（docs/superpowers/specs/2026-10-26-dk-design.md §五）：
 * 宿主在 MCP Apps 的 hostContext 里传真实的 theme、变了推 host-context-changed；模板的 kumi-theme.css 带暗色块，
 * kumi-sdk.js 在 <html data-kumi-theme="follow"> 时把它写到 <html data-theme>（应用想保持浅色，删掉这个属性即可）。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
// @ts-ignore 零依赖 ESM
import { createKumi } from "../server/engine/builtin-skills/app-creator/templates/vite-ts/src/kumi-sdk.js";
// @ts-ignore 生成脚本
import { renderTheme } from "../scripts/gen-builtin-skills.mjs";
import { createUiHost } from "../src/features/ui-host/host.ts";
import { BUILTIN_SKILL_FILES } from "../server/engine/builtin-skills.generated.ts";

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const TPL = BUILTIN_SKILL_FILES["app-creator"];

test("模板主题带暗色块：值逐个来自 tokens-dark.css（--logo-* 除外），暗色下 color-scheme: dark", () => {
  const dark = read("src/styles/tokens-dark.css");
  const theme = TPL["templates/vite-ts/src/kumi-theme.css"];
  const i = theme.indexOf(':root[data-theme="dark"] {');
  assert.ok(i > 0, "有暗色块");
  const block = theme.slice(i, theme.indexOf("\n}", i));
  const decls = [...dark.matchAll(/^\s*(--(?!logo-)[\w-]+):\s*([^;]+);/gm)];
  assert.ok(decls.length > 50);
  for (const [, n, v] of decls) assert.ok(block.includes(`${n}: ${v.trim()};`), n);
  assert.doesNotMatch(block, /--logo-/);
  assert.match(block, /color-scheme: dark;/);
  // 生成函数本身：传了暗色才有暗色块
  assert.doesNotMatch(renderTheme(":root {\n  --ink: #000;\n}", ""), /data-theme/);
});

test("模板默认不跟随（代码复核 I1）：模型写应用时常带写死的颜色，跟随会出现深底深字；SKILL.md 补上暗色说明并做过真实模型对照前，跟随只给明确写了 data-kumi-theme=\"follow\" 的应用", () => {
  assert.doesNotMatch(TPL["templates/vite-ts/index.html"], /data-kumi-theme/);
  assert.doesNotMatch(TPL["templates/vite-ts/ui/tool-view.html"], /data-kumi-theme/);
});

test("跟随的应用首帧按系统猜（代码复核 Minor 4）：握手前还没有 data-theme 时，系统深色就先用暗色，不闪白", () => {
  const theme = TPL["templates/vite-ts/src/kumi-theme.css"];
  assert.match(theme, /@media \(prefers-color-scheme: dark\) \{\n  :root\[data-kumi-theme="follow"\]:not\(\[data-theme\]\) \{\n    color-scheme: dark;\n    --canvas: #1d1c1a;/);
});

type Listener = (e: { data: any; origin: string; source: any }) => void;
const APP = "https://a.apps.example.com";
const HOST = "https://kumi.example.com";
function pair() {
  const mk = () => {
    const listeners: Listener[] = [];
    return { listeners, addEventListener: (_: string, fn: Listener) => listeners.push(fn), removeEventListener: () => {}, postMessage: (_m: any, _t: string) => {} };
  };
  const app = mk();
  const host = mk();
  app.postMessage = (msg) => queueMicrotask(() => app.listeners.slice().forEach((l) => l({ data: msg, origin: HOST, source: host })));
  host.postMessage = (msg) => queueMicrotask(() => host.listeners.slice().forEach((l) => l({ data: msg, origin: APP, source: app })));
  return { app, host };
}
function fakeHtml(follow: boolean) {
  const attrs = new Map<string, string>(follow ? [["data-kumi-theme", "follow"]] : []);
  return { attrs, documentElement: { getAttribute: (n: string) => attrs.get(n) ?? null, setAttribute: (n: string, v: string) => void attrs.set(n, v) } };
}
const tick = () => new Promise((r) => setTimeout(r, 5));

for (const follow of [true, false])
  test(`SDK：${follow ? "跟随时握手拿到 dark 就写 data-theme=dark，宿主推 light 就换成 light" : "没写 data-kumi-theme=follow 时不动 <html>（应用保持自己的外观）"}`, async () => {
    const doc = fakeHtml(follow);
    (globalThis as any).document = doc;
    try {
      const w = pair();
      let theme: "light" | "dark" = "dark";
      const host = createUiHost({ win: w.host, frameWindow: () => w.app, origin: APP, view: "inline", context: () => ({ theme }), app: { appRef: "res:a", appVersion: 1, scopes: [] }, handlers: {} });
      const kumi = createKumi({ self: w.app as any, target: w.host as any, timeoutMs: 500, autoResize: false });
      await kumi.ready();
      await tick();
      assert.equal(kumi.host.theme, "dark");
      assert.equal(doc.attrs.get("data-theme"), follow ? "dark" : undefined);
      theme = "light";
      host.setContext({ theme: "light" });
      await tick();
      assert.equal(kumi.host.theme, "light");
      assert.equal(doc.attrs.get("data-theme"), follow ? "light" : undefined);
      host.dispose();
    } finally {
      delete (globalThis as any).document;
    }
  });

test("宿主传真实外观：凡是给界面 hostContext 的地方（应用页、会话里的应用、发布前预览…）都不写死 light，外观变了推给界面", async () => {
  const { readdirSync } = await import("node:fs");
  const walk = (d: string): string[] => readdirSync(new URL(`../${d}`, import.meta.url), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(`${d}/${e.name}`) : /\.tsx?$/.test(e.name) ? [`${d}/${e.name}`] : []));
  const hosts = walk("src").filter((p) => /context: \(\) => \(\{ theme:/.test(read(p)));
  assert.ok(hosts.length >= 3, `找到的宿主：${hosts.join("、")}`);
  for (const p of hosts) {
    const s = read(p);
    assert.doesNotMatch(s, /theme: "light"/, p);
    assert.match(s, /theme: resolvedTheme\(\)/, p);
    assert.match(s, /onThemeChange\(\(t\) => [\w.?]*setContext\(\{ theme: t \}\)\)/, p);
  }
});
