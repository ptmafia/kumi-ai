/**
 * 大屏版式（docs/ARCHITECTURE.md「前端版式」、docs/design-system.md「页面内容列」）：页头和正文共用同一条居中的内容列——
 * 同样的最大宽度、同样的左右边距，页头的操作按钮和正文右边缘对齐。窄于内容列时内容列就是整个主区域，表现和以前一样。
 *
 * 守住的事：
 *   1. 每个路由都归了类（列表 wide / 标准 standard / 阅读 reading / 整窗工作区 full / 自带居中 centered / 整屏或中转 screen），
 *      新路由不归类这里就失败；full、centered、screen 写明为什么不用内容列。
 *   2. 每个页面文件里的页头（PageHeader、StickyPageBar、SettingsHeader、固定页头 data-slot="page-bar"）声明的内容列与表里一致；
 *      src 里任何一个页头都必须属于表里某个页面（不会有没归类的页头）。
 *   3. 内容列只在一处实现：PageHeader / StickyPageBar 输出 data-page-width，固定页头写 data-page-width，设置页的内容区写 data-page-column；
 *      base.css 的规则按它们把页头的父元素（页面根 / 设置内容区）左右补白、把固定页头左右留边，三档宽度是同一处的 --page-col-* 变量。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

(globalThis as any).localStorage ??= { getItem: () => null, setItem: () => {} };
const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

type Column = "wide" | "standard" | "reading";
type Layout = Column | "full" | "centered" | "screen";
/** 页面文件 → 这个文件里的页头用哪条内容列（"full"：页头和正文都铺满工作区；"inherit"：在设置内容区里，跟随设置的内容列） */
type Files = Record<string, Column | "full" | "inherit">;

const SETTINGS: Files = {
  "src/features/settings/SettingsPage.tsx": "standard",
  "src/features/settings/SettingsHeader.tsx": "inherit",
  "src/features/apps/StorePage.tsx": "inherit",
  "src/features/billing/admin/SubscriptionsPage.tsx": "inherit",
  "src/features/settings/quality/AnswerQualityPage.tsx": "inherit",
  "src/features/settings/pilot/PilotPage.tsx": "inherit",
  "src/features/settings/domain-health/DomainHealthPage.tsx": "inherit",
};
const ROUTES: Record<string, { layout: Layout; files?: Files; why?: string }> = {
  home: { layout: "centered", why: "首页没有页头：问候语、输入框与「今天」是一条 640px 的居中列（items-center + max-w-[640px]），本来就居中" },
  chat: {
    layout: "full",
    why: "会话页的顶栏是整个会话窗格的 48px 工具栏（右侧还会打开占 56% 的产物分栏），跟着窗格铺满；对话正文是 720px 的居中阅读列——和首页一起是居中的参照",
  },
  sessions: { layout: "wide", files: { "src/features/sessions/SessionsPage.tsx": "wide" } },
  agent: { layout: "full", files: { "src/features/agents/editor/EditorHeader.tsx": "full" }, why: "Agent 编辑页是左右分栏的工作区（左边配置、右边试用），页头管整个工作区" },
  connections: {
    layout: "wide",
    // 各页签（集成、技能、MCP、Agent）在同一个页头下面，搜索与「添加」是 StickyBar，跟着页面根的内容列
    files: { "src/features/connections/ConnectionsPage.tsx": "wide" },
  },
  assets: { layout: "wide", files: { "src/features/assets/AssetsPage.tsx": "wide" } },
  // 资产库「图片」视图（Task 3，#/assets/images）：网格铺开，与资产库同一条宽内容列
  images: { layout: "wide", files: { "src/features/images/ImageLibraryPage.tsx": "wide" } },
  asset: {
    layout: "reading",
    files: { "src/features/assets/OtherAssetPage.tsx": "reading", "src/features/assets/AssetHeader.tsx": "full" },
    why: "页面、文件、项目包的预览和数据表是铺满的工作区（AssetHeader、OtherAssetPage 的数据表）：内容本身就是一张画布，页头跟着铺满；存下来的消息、界面、模板是 720px 阅读列",
  },
  settings: { layout: "standard", files: SETTINGS },
  store: { layout: "standard", files: SETTINGS },
  subscriptions: { layout: "standard", files: SETTINGS },
  quality: { layout: "standard", files: SETTINGS },
  pilot: { layout: "standard", files: SETTINGS },
  domainHealth: { layout: "standard", files: SETTINGS },
  apps: { layout: "wide", files: { "src/features/apps/ExplorePage.tsx": "wide" } },
  app: { layout: "full", why: "应用在 iframe 里铺满主区域，版式由应用自己决定" },
  appSettings: { layout: "reading", files: { "src/features/apps/settings/AppSettingsPage.tsx": "reading" } },
  evalRun: { layout: "wide", files: { "src/features/evals/EvalRunPage.tsx": "wide" } },
  evalSet: { layout: "wide", files: { "src/features/evals/EvalSetPage.tsx": "wide" } },
  ontology: { layout: "wide", files: { "src/features/ontology/OntologyPage.tsx": "wide" } },
  ontologyCore: { layout: "wide", files: { "src/features/ontology/OntologyDetailPage.tsx": "wide" } },
  ontologyScene: { layout: "wide", files: { "src/features/ontology/OntologyDetailPage.tsx": "wide" } },
  review: { layout: "reading", files: { "src/features/reviews/ReviewPage.tsx": "reading" } },
  automations: { layout: "standard", files: { "src/features/automations/AutomationsPage.tsx": "standard" } },
  decisions: { layout: "standard", files: { "src/features/decisions/DecisionsPage.tsx": "standard" } },
  automation: { layout: "standard", files: { "src/features/automations/AutomationDetailPage.tsx": "standard" } },
  // Kumi 自带模块：列表页是 ModuleListPage；表单的发布 / 分析页在编辑器顶栏下面；落地页的发布 / 数据页在编辑器同一条顶栏下面
  forms: { layout: "wide", files: { "src/features/modules/ModuleListPage.tsx": "wide" } },
  formNew: { layout: "standard", files: { "src/features/forms/FormNewPage.tsx": "standard" } },
  formEdit: {
    layout: "full",
    files: { "src/features/forms/editor/EditorTopBar.tsx": "full" },
    why: "表单编辑器是三栏工作区（左题目与设置、中间填写端预览、右 AI 会话），顶栏管整个工作区；发布 / 分析页在同一个顶栏下面，正文自带居中列（max-w 1040 / 1200）",
  },
  landingPages: { layout: "wide", files: { "src/features/modules/ModuleListPage.tsx": "wide" } },
  landingPageNew: { layout: "standard", files: { "src/features/landing-pages/LandingPageNewPage.tsx": "standard" } },
  landingPageEdit: {
    layout: "full",
    files: { "src/features/landing-pages/editor/TopBar.tsx": "full", "src/features/landing-pages/LandingPageOutside.tsx": "full" },
    why: "落地页编辑器是工作区（左图层 / 组件 / 字体 / 代码、中间双帧画布、右 AI 会话），顶栏管整个工作区；发布 / 数据 / 优化页用同一条顶栏，正文自带居中列",
  },
  onsiteEdit: {
    layout: "full",
    why: "站内触达的编辑页用落地页编辑器同一套外壳（src/features/landing-pages/editor/TopBar.tsx 的站内触达顶栏，已归在 landingPageEdit）：创意是弹窗画布工作区，投放 / 数据页签盖在画布上、正文自带居中列",
  },
  // 企划：列表用模块列表骨架；新建是标准列；编辑器是工作区（中间一幕、右 AI 会话）
  plans: { layout: "wide", files: { "src/features/modules/ModuleListPage.tsx": "wide" } },
  planNew: { layout: "standard", files: { "src/features/plans/PlanNewPage.tsx": "standard" } },
  planEdit: {
    layout: "full",
    files: { "src/features/plans/editor/PlanEditorPage.tsx": "full" },
    why: "企划编辑器是工作区（中间当前一幕、右边这份企划的 AI 会话），顶栏管整个工作区；正文自带居中列（max-w 1040）",
  },
  link: { layout: "screen", why: "空间内分享链接的中转页：切到资产所在的空间后就地换成资产地址，不停留" },
  invite: { layout: "screen", why: "邀请页不在应用框架里，是整屏居中的卡片" },
  verifyEmail: { layout: "screen", why: "验证邮箱是整屏居中的卡片" },
  publicLink: { layout: "screen", why: "公开链接页不在应用框架里（没有侧栏），整屏显示资产" },
  oauthConsent: { layout: "screen", why: "外部应用授权确认是整屏居中的卡片" },
  mcpConfirm: { layout: "screen", why: "外部 AI 客户端的确认页是整屏居中的卡片" },
};

/** routes.ts 里 Route 联合类型的全部 name */
function routeNames(): string[] {
  const src = read("src/app/routes.ts");
  const union = src.slice(src.indexOf("export type Route ="), src.indexOf("const HOME"));
  return [...new Set([...union.matchAll(/name: "([A-Za-z]+)"/g)].map((m) => m[1]))];
}

/** 一个文件里的页头：组件名（或 page-bar）与它声明的内容列 */
function headersIn(path: string): { tag: string; width: string | null; line: number }[] {
  const src = read(path);
  const sf = ts.createSourceFile(path, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const out: { tag: string; width: string | null; line: number }[] = [];
  const attr = (attrs: ts.JsxAttributes, name: string) => {
    for (const p of attrs.properties) {
      if (!ts.isJsxAttribute(p) || p.name.getText(sf) !== name) continue;
      if (!p.initializer) return "true";
      if (ts.isStringLiteral(p.initializer)) return p.initializer.text;
      return p.initializer.getText(sf);
    }
    return null;
  };
  const visit = (n: ts.Node) => {
    if (ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) {
      const tag = n.tagName.getText(sf);
      const line = sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
      if (tag === "PageHeader" || tag === "StickyPageBar" || tag === "SettingsHeader") out.push({ tag, width: attr(n.attributes, "width"), line });
      else if (attr(n.attributes, "data-slot") === "page-bar") out.push({ tag: "page-bar", width: attr(n.attributes, "data-page-width"), line });
      else if (attr(n.attributes, "data-page-column")) out.push({ tag: "page-column", width: attr(n.attributes, "data-page-column"), line });
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

/** 页头声明的内容列 → 是否符合表里的期望 */
function headerMatches(h: { tag: string; width: string | null }, want: Column | "full" | "inherit"): boolean {
  if (h.tag === "SettingsHeader") return want === "inherit" && h.width === null;
  if (want === "inherit") return h.width === null; // 在设置内容区里：不自己声明，跟随设置的内容列
  if (h.tag === "page-bar") return want === "full" ? h.width === null : h.width === want || h.width?.includes(`"${want}"`) === true;
  if (h.tag === "page-column") return h.width === want;
  // PageHeader / StickyPageBar：不写 width 就是 wide
  return want === "full" ? false : (h.width ?? "wide") === want;
}

test("每个路由都归了版式类；不用内容列的写明原因", () => {
  const names = routeNames();
  assert.ok(names.length > 20, "读到了路由表");
  const missing = names.filter((n) => !ROUTES[n]);
  assert.deepEqual(missing, [], `这些路由没有归类（加进 tests/page-layout.test.ts 的 ROUTES）：${missing.join("、")}`);
  const stale = Object.keys(ROUTES).filter((n) => !names.includes(n));
  assert.deepEqual(stale, [], `ROUTES 里有已经不存在的路由：${stale.join("、")}`);
  for (const [name, r] of Object.entries(ROUTES)) {
    if (r.layout === "full" || r.layout === "centered" || r.layout === "screen") assert.ok((r.why ?? "").length > 10, `${name} 是 ${r.layout}，要写明为什么不用内容列`);
    if (r.layout === "wide" || r.layout === "standard" || r.layout === "reading") assert.ok(Object.keys(r.files ?? {}).length, `${name} 要列出页头所在的文件`);
  }
});

test("每个页面的页头声明的内容列与归类一致（PageHeader 不写 width 就是 wide）", () => {
  const bad: string[] = [];
  for (const [name, r] of Object.entries(ROUTES)) {
    for (const [file, want] of Object.entries(r.files ?? {})) {
      const hs = headersIn(file);
      if (!hs.length) bad.push(`${name}：${file} 里没有页头`);
      // OtherAssetPage：数据表铺满（不写列），其余阅读列——同一个页头按类型二选一，写成 data-page-width={… ? undefined : "reading"}
      for (const hd of hs) if (!headerMatches(hd, want)) bad.push(`${name}：${file}:${hd.line} 的 ${hd.tag} 声明的是 ${hd.width ?? "（默认）"}，应为 ${want}`);
    }
  }
  assert.deepEqual(bad, []);
});

test("src 里每个页头都属于某个已归类的页面", () => {
  const listed = new Set(Object.values(ROUTES).flatMap((r) => Object.keys(r.files ?? {})));
  const files = (ts.sys.readDirectory(new URL("../src", import.meta.url).pathname, [".tsx"]) as string[]).map((p) => p.slice(p.indexOf("/src/") + 1));
  const orphan = files.filter((f) => f !== "src/components/PageHeader.tsx" && !listed.has(f) && headersIn(f).some((x) => x.tag !== "page-column"));
  // 设置的各分区用 SettingsHeader（跟随设置内容区），不用逐个列出
  const settingsSections = orphan.filter((f) => headersIn(f).every((x) => x.tag === "SettingsHeader"));
  assert.deepEqual(
    orphan.filter((f) => !settingsSections.includes(f)),
    [],
    "这些文件里有页头但没归到任何路由（加进 ROUTES）",
  );
});

test("内容列只在一处实现：PageHeader / StickyPageBar 输出 data-page-width，base.css 按它给页头的父元素补白，三档宽度也在 base.css", async () => {
  const { PageHeader, StickyPageBar } = await import("../src/components/PageHeader.tsx");
  const wide = renderToStaticMarkup(h(PageHeader, { title: "资产库", actions: h("button", null, "新建") }));
  assert.match(wide, /<div data-slot="page-title" data-page-width="wide"/, "PageHeader 默认是列表页的宽列");
  const std = renderToStaticMarkup(h(PageHeader, { title: "自动化", width: "standard" } as never));
  assert.match(std, /data-slot="page-title" data-page-width="standard"/);
  const bar = renderToStaticMarkup(h(StickyPageBar, { width: "standard" } as never, h("h1", null, "周一投放复盘")));
  assert.match(bar, /<header[^>]*data-page-width="standard"/);
  assert.match(renderToStaticMarkup(h(StickyPageBar, null, "x")), /<header[^>]*data-page-width="wide"/, "StickyPageBar 默认 wide");

  const tokens = read("src/styles/base.css");
  for (const [k, v] of [["wide", 1440], ["standard", 1104], ["reading", 768]] as const) assert.match(tokens, new RegExp(`--page-col-${k}:\\s*${v}px`), `--page-col-${k}`);
  const css = read("src/styles/base.css");
  assert.match(css, /:not\(\[data-page-column\]\):has\(> \[data-page-width\]:not\(\[data-slot="page-bar"\]\)\)/, "页头的父元素是内容列的宿主");
  assert.match(css, /padding-inline:\s*max\(0px, calc\(\(100% - var\(--page-col\)\) \/ 2\)\)/, "宿主左右补白 = (宽 − 列宽) / 2，窄于列宽时是 0");
  assert.match(css, /\[data-slot="page-bar"\]\[data-page-width\][^{]*\{[^}]*margin-inline:\s*max\(0px, calc\(\(100% - var\(--page-col\)\) \/ 2\)\)/, "固定页头左右留边");
  assert.ok(/data-page-column="standard"/.test(read("src/features/settings/SettingsPage.tsx")), "设置的内容区是一条标准内容列");
});

test("用户截到的两页：自动化列表与详情的页头和正文同一条 1040 内容列（标准列），详情页的吸顶条边距与正文一致", () => {
  const list = read("src/features/automations/AutomationsPage.tsx");
  assert.ok(/<PageHeader\s+width="standard"/.test(list), "自动化列表的 PageHeader 用标准列");
  const detail = read("src/features/automations/AutomationDetailPage.tsx");
  const bars = [...detail.matchAll(/<StickyPageBar ([^>]*)>/g)].map((m) => m[1]);
  assert.ok(bars.length >= 2);
  for (const b of bars) {
    assert.ok(/width="standard"/.test(b), `自动化详情的吸顶条用标准列：${b}`);
    assert.ok(/md:px-8/.test(b), `吸顶条的左右边距和正文的 md:mx-8 一样：${b}`);
  }
});
