/**
 * 外观的前端核心（src/lib/theme.ts、index.html 首帧脚本，docs/superpowers/specs/2026-10-26-dk-design.md §五）。
 * node 里没有 document：注入假的 document / matchMedia / window / localStorage。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

function fakeStorage(o: { broken?: boolean } = {}) {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => {
      if (o.broken) throw new Error("SecurityError");
      return m.get(k) ?? null;
    },
    setItem: (k: string, v: string) => {
      if (o.broken) throw new Error("SecurityError");
      m.set(k, v);
    },
    removeItem: (k: string) => void m.delete(k),
  };
}
function fakeEnv(systemDark: boolean) {
  const attrs = new Map<string, string>();
  const metaAttrs = new Map<string, string>();
  const mediaFns = new Set<() => void>();
  const storageFns = new Set<(e: { key: string | null; newValue: string | null }) => void>();
  const media = {
    matches: systemDark,
    addEventListener: (_: "change", fn: () => void) => void mediaFns.add(fn),
    removeEventListener: (_: "change", fn: () => void) => void mediaFns.delete(fn),
  };
  const doc = {
    cookie: "",
    documentElement: {
      setAttribute: (n: string, v: string) => void attrs.set(n, v),
      removeAttribute: (n: string) => void attrs.delete(n),
      getAttribute: (n: string) => attrs.get(n) ?? null,
    },
    querySelector: (s: string) => (s === 'meta[name="theme-color"]' ? { setAttribute: (n: string, v: string) => void metaAttrs.set(n, v) } : null),
  };
  const win = { addEventListener: (_: "storage", fn: (e: { key: string | null; newValue: string | null }) => void) => void storageFns.add(fn), removeEventListener: () => {} };
  return {
    env: { doc, media, win },
    attrs,
    metaAttrs,
    doc,
    setSystem(dark: boolean) {
      media.matches = dark;
      mediaFns.forEach((f) => f());
    },
    otherTab(v: string) {
      storageFns.forEach((f) => f({ key: "kumi-theme", newValue: v }));
    },
  };
}

const theme = await import("../src/lib/theme.ts");

test("跟随系统（默认）：系统深 → data-theme=dark；系统切浅 → light，订阅者收到；首帧 theme-color 跟着", () => {
  (globalThis as any).localStorage = fakeStorage();
  const f = fakeEnv(true);
  theme._setThemeEnvForTests({ ...f.env, canvasColor: () => (f.attrs.get("data-theme") === "dark" ? " #1d1c1a" : "#faf8f4") });
  assert.equal(theme.themePref(), "system");
  assert.equal(f.attrs.get("data-theme"), "dark");
  assert.equal(f.metaAttrs.get("content"), "#1d1c1a");
  const seen: string[] = [];
  const off = theme.onThemeChange((t) => seen.push(t));
  f.setSystem(false);
  assert.equal(f.attrs.get("data-theme"), "light");
  assert.equal(theme.resolvedTheme(), "light");
  assert.deepEqual(seen, ["light"]);
  off();
});

test("选了深色：系统怎么变都不动；setThemePref 记在本机与 cookie", () => {
  const store = fakeStorage();
  (globalThis as any).localStorage = store;
  const f = fakeEnv(false);
  theme._setThemeEnvForTests(f.env);
  theme.setThemePref("dark");
  assert.equal(f.attrs.get("data-theme"), "dark");
  assert.equal(store.getItem("kumi-theme"), "dark");
  assert.match(f.doc.cookie, /^kumi-theme=dark; path=\/; max-age=\d+; samesite=lax$/);
  f.setSystem(true);
  f.setSystem(false);
  assert.equal(f.attrs.get("data-theme"), "dark");
  theme.setThemePref("light");
  f.setSystem(true);
  assert.equal(f.attrs.get("data-theme"), "light");
});

test("本机记住的选择在初始化时生效；别的标签页换了，这里跟着换", () => {
  const store = fakeStorage();
  store.setItem("kumi-theme", "dark");
  (globalThis as any).localStorage = store;
  const f = fakeEnv(false);
  theme._setThemeEnvForTests(f.env);
  assert.equal(theme.themePref(), "dark");
  assert.equal(f.attrs.get("data-theme"), "dark");
  f.otherTab("light");
  assert.equal(f.attrs.get("data-theme"), "light");
  f.otherTab("garbage");
  assert.equal(theme.themePref(), "light");
});

test("adoptAccountTheme：账号上的选择优先；空值与不认识的值不动本机的", () => {
  (globalThis as any).localStorage = fakeStorage();
  const f = fakeEnv(false);
  theme._setThemeEnvForTests(f.env);
  theme.adoptAccountTheme(null, "u1");
  assert.equal(theme.themePref(), "system");
  theme.adoptAccountTheme("purple", "u2");
  assert.equal(theme.themePref(), "system");
  theme.adoptAccountTheme("dark", "u3");
  assert.equal(theme.themePref(), "dark");
  assert.equal(f.attrs.get("data-theme"), "dark");
  // 同一账号之后的后台刷新带回旧值：不改回去（刚在菜单里选的外观还在保存中）
  theme.setThemePref("light");
  theme.adoptAccountTheme("dark", "u3");
  assert.equal(theme.themePref(), "light");
});

test("本机存储被禁用：不抛错，按系统", () => {
  (globalThis as any).localStorage = fakeStorage({ broken: true });
  const f = fakeEnv(true);
  assert.doesNotThrow(() => theme._setThemeEnvForTests(f.env));
  assert.equal(f.attrs.get("data-theme"), "dark");
  assert.doesNotThrow(() => theme.setThemePref("light"));
  assert.equal(f.attrs.get("data-theme"), "light");
});

test("chooseTheme：先应用再保存；保存失败退回原来的并提示一次", async () => {
  (globalThis as any).localStorage = fakeStorage();
  const f = fakeEnv(false);
  theme._setThemeEnvForTests(f.env);
  const saved: string[] = [];
  assert.equal(await theme.chooseTheme("dark", { save: async (p) => void saved.push(p), notify: () => assert.fail("不该提示") }), true);
  assert.deepEqual(saved, ["dark"]);
  assert.equal(f.attrs.get("data-theme"), "dark");
  const errs: string[] = [];
  const during: string[] = [];
  const ok = await theme.chooseTheme("light", {
    save: async () => {
      during.push(f.attrs.get("data-theme")!);
      throw new Error("网络断了");
    },
    notify: (e) => errs.push(e.message),
  });
  assert.equal(ok, false);
  assert.deepEqual(during, ["light"], "保存时已经是新外观（即时反馈）");
  assert.equal(f.attrs.get("data-theme"), "dark");
  assert.equal(theme.themePref(), "dark");
  assert.deepEqual(errs, ["网络断了"]);
});

/** index.html 的首帧脚本：在假的浏览器环境里真的跑一遍 */
function runBoot(stored: string | null, systemDark: boolean, broken = false) {
  const html = read("index.html");
  const m = /<script data-theme-boot>([\s\S]*?)<\/script>/.exec(html);
  assert.ok(m, "index.html 要有 <script data-theme-boot>");
  const f = fakeEnv(systemDark);
  const store = fakeStorage({ broken });
  if (stored && !broken) store.setItem("kumi-theme", stored);
  vm.runInNewContext(m![1], { localStorage: store, matchMedia: () => ({ matches: systemDark }), document: f.doc });
  return { theme: f.attrs.get("data-theme"), color: f.metaAttrs.get("content") };
}

const canvas = (css: string) => /--canvas:\s*(#[0-9a-f]{6})/i.exec(css)![1].toLowerCase();
const CANVAS = { light: canvas(read("src/styles/tokens.css")), dark: canvas(read("src/styles/tokens-dark.css")) };

test("首帧脚本：与 theme.ts 同一套规则，theme-color 是各自的 --canvas，存储坏了也不抛错", () => {
  assert.deepEqual(runBoot(null, true), { theme: "dark", color: CANVAS.dark });
  assert.deepEqual(runBoot(null, false), { theme: "light", color: CANVAS.light });
  assert.equal(runBoot("light", true).theme, "light");
  assert.equal(runBoot("dark", false).theme, "dark");
  assert.equal(runBoot("system", true).theme, "dark");
  assert.equal(runBoot("garbage", false).theme, "light");
  assert.equal(runBoot(null, true, true).theme, "dark");
  // 首帧脚本在样式表之前：放在 <head> 里、在模块脚本之前
  const html = read("index.html");
  assert.ok(html.indexOf("data-theme-boot") < html.indexOf("</head>"));
});

test("theme-color 与 tokens 的 --canvas 一致；样式接线：index.css 引入暗色取值，base.css 不再写死浅色", () => {
  assert.match(read("index.html"), new RegExp(`<meta name="theme-color" content="${CANVAS.light}"`));
  const index = read("src/styles/index.css");
  assert.ok(index.indexOf('@import "./tokens-dark.css"') > index.indexOf('@import "./tokens.css"'), "暗色取值在浅色之后引入");
  const base = read("src/styles/base.css");
  // base.css 的 color-scheme: light 在 @layer base 里；暗色的 color-scheme: dark 在不分层的 tokens-dark.css 里，优先级更高
  assert.match(read("src/styles/tokens-dark.css"), /:root\[data-theme="dark"\]\s*\{\s*color-scheme:\s*dark;/);
  assert.ok(base.indexOf("color-scheme: light") < base.indexOf("@layer base {", 10) || base.indexOf("@layer base {", 10) === -1);
  assert.ok(base.startsWith("@layer base {"), "color-scheme: light 在 @layer base 里");
  assert.match(base, /\[data-theme-switching\]/);
});

test("拿到 bootstrap 时采用账号上的外观", () => {
  assert.match(read("src/app/useBootstrap.ts"), /adoptAccountTheme\(st\.data\.user\.theme, st\.data\.user\.id\)/);
});

test("初始化时本机记着明确的浅 / 深色：顺手补写 cookie（cookie 被清掉后服务端页面仍和应用一致，代码复核 Minor 1）", () => {
  const store = fakeStorage();
  store.setItem("kumi-theme", "dark");
  (globalThis as any).localStorage = store;
  const f = fakeEnv(false);
  theme._setThemeEnvForTests(f.env);
  assert.match(f.doc.cookie, /^kumi-theme=dark;/);
  // 跟随系统 / 没记过：不写（服务端页面本来就按系统）
  (globalThis as any).localStorage = fakeStorage();
  const g = fakeEnv(false);
  theme._setThemeEnvForTests(g.env);
  assert.equal(g.doc.cookie, "");
});

test("chooseTheme 连着选两次、先发的那次后失败：不回滚到最初的值，界面与账号一致（代码复核 Minor 2）", async () => {
  (globalThis as any).localStorage = fakeStorage();
  const f = fakeEnv(false);
  theme._setThemeEnvForTests(f.env);
  let failFirst!: (e: Error) => void;
  const first = theme.chooseTheme("dark", { save: () => new Promise((_, reject) => (failFirst = reject)), notify: () => {} });
  const second = await theme.chooseTheme("light", { save: async () => {}, notify: () => assert.fail("第二次成功了，不该提示") });
  assert.equal(second, true);
  failFirst(new Error("超时"));
  assert.equal(await first, false);
  assert.equal(theme.themePref(), "light", "账号上存的是 light，界面也停在 light");
  // 最后一次失败：退回上一次保存成功的值
  const notes: string[] = [];
  assert.equal(await theme.chooseTheme("dark", { save: async () => Promise.reject(new Error("断网")), notify: (e) => notes.push(e.message) }), false);
  assert.equal(theme.themePref(), "light");
  assert.deepEqual(notes, ["断网"]);
});
