// 界面全量扫描（/tmp/stab-ui/report.md）第三批修复：键盘（I4）、点击目标（I7）、页头（I2）、⌘K（I3）等的组件与纯函数测试。
// 几何（量出来的命中区、toast 与保存栏、768 宽页头）在 scripts/stab-c3-walkthrough.mjs 里用真浏览器量。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";

(globalThis as any).localStorage ??= { getItem: () => null, setItem: () => {} };
const { rovingStop, rovingTarget } = await import("../src/lib/useRovingFocus.ts");
const { SessionList } = await import("../src/app/SessionList.tsx");
const { buttonVariants } = await import("../src/components/ui/button.tsx");
const { cn } = await import("../src/lib/utils.ts");

const boot = (recentSessions: any[]) => ({ recentSessions, activeSessions: [], agentRuns7d: {}, resources: [], workspace: { id: "w", name: "工作空间", role: "owner" } }) as any;
// 同一个时间戳：列表按 updatedAt 排序，以前每条各取一次 Date.now()，满载时几条跨过毫秒边界就换了顺序（s2 排到最前），
// Tab 位断言跟着错位。现在三条同一时刻，顺序就是传入顺序；「正在看的那条是 Tab 位」这一性质不变
const NOW = Date.now();
const session = (id: string) => ({ id, agentId: "a", name: "会话 " + id, archived: 0, createdAt: 1, updatedAt: NOW, activeRun: null }) as any;
const noop = async () => {};
/** 按开标签顺序列出 tabindex（没写的记 null） */
const tabStops = (html: string, attr: string) => [...html.matchAll(new RegExp(`<[^>]*${attr}[^>]*>`, "g"))].map((m) => m[0].match(/tabindex="(-?\d+)"/)?.[1] ?? null);

test("I4 roving：↑↓ 在项之间移动、到头不循环，Home / End 到头尾；别的键不处理", () => {
  const ids = ["a", "b", "c"];
  assert.equal(rovingTarget(ids, "a", "ArrowDown"), "b");
  assert.equal(rovingTarget(ids, "c", "ArrowDown"), "c");
  assert.equal(rovingTarget(ids, "a", "ArrowUp"), "a");
  assert.equal(rovingTarget(ids, "b", "Home"), "a");
  assert.equal(rovingTarget(ids, "a", "End"), "c");
  assert.equal(rovingTarget(ids, "a", "Enter"), null);
  assert.equal(rovingTarget([], null, "ArrowDown"), null);
});

test("I4 roving：Tab 位落在最近获得焦点的项 > 正在看的那项 > 第一项；项被删掉后退回", () => {
  assert.equal(rovingStop(["a", "b"], null, null), "a");
  assert.equal(rovingStop(["a", "b"], null, "b"), "b");
  assert.equal(rovingStop(["a", "b"], "a", "b"), "a");
  assert.equal(rovingStop(["a", "b"], "gone", "b"), "b");
  assert.equal(rovingStop([], null, null), null);
});

test("I4 侧栏会话列表只占一个 Tab 位：正在看的会话 tabindex=0，其余 -1；「会话操作」不进 Tab 顺序，从行上用 Shift+F10 打开", () => {
  const html = renderToStaticMarkup(h(SessionList, { data: boot([session("s1"), session("s2"), session("s3")]), route: { name: "chat", sessionId: "s2" }, refresh: noop }));
  assert.deepEqual(tabStops(html, "data-roving-id"), ["-1", "0", "-1"]);
  assert.deepEqual(tabStops(html, 'aria-label="会话操作'), ["-1", "-1", "-1"]);
  assert.equal(html.match(/aria-keyshortcuts="Shift\+F10 ContextMenu"/g)?.length, 3);
  // 没在看任何会话：第一条是 Tab 位
  const home = renderToStaticMarkup(h(SessionList, { data: boot([session("s1"), session("s2")]), route: { name: "home" }, refresh: noop }));
  assert.deepEqual(tabStops(home, "data-roving-id"), ["0", "-1"]);
});

test("I7 基础按钮每个尺寸都带命中区（relative hit-area），调用方写 absolute 时以 absolute 为准", () => {
  for (const size of ["default", "sm", "lg", "icon", "icon-sm", "icon-lg"] as const) assert.match(buttonVariants({ size }), /(^| )relative hit-area /, size);
  const merged = cn(buttonVariants({ size: "icon-sm" }), "absolute right-0.5");
  assert.match(merged, /hit-area/);
  assert.doesNotMatch(merged, /(^| )relative( |$)/, "absolute 盖掉 relative");
});

test("I4 外壳：第一个可聚焦的是「跳到主内容」，平时视觉隐藏、获得键盘焦点时出现；主区可以接焦点（tabIndex=-1）", async () => {
  const { readFileSync } = await import("node:fs");
  const shell = readFileSync(new URL("../src/app/Shell.tsx", import.meta.url), "utf8");
  const body = shell.slice(shell.indexOf("return (\n    <div className={cn(\"flex h-dvh"));
  assert.ok(body.indexOf("data-skip-link") > 0 && body.indexOf("data-skip-link") < body.indexOf("<header"), "跳过链接在最前面");
  assert.match(body, /data-skip-link[\s\S]*?className="fixed top-2 left-2 z-50 -translate-y-20 [^"]*focus-visible:translate-y-0/, "平时在窗口外、获得焦点时滑进来，不在布局里占位");
  assert.match(body, /<main ref=\{mainRef\} id="kumi-main" tabIndex=\{-1\}/);
});

test("I3 ⌘K 本体结果：本体、对象类型、指标一起按共用匹配排序（去空格、同义词、标识），各自打开对的页签；没有搜索词不列", async () => {
  const { ontologyItems, searchItems, searchEverything, SEARCH_LIMITS } = await import("../src/app/search.ts");
  const index = {
    ontologies: [
      { id: "ontology_core", name: "公共本体", layer: "core" as const, description: "" },
      { id: "ontology_d11", name: "双 11 投放", layer: "scenario" as const, description: "大促" },
      { id: "ontology_pts", name: "会员积分", layer: "scenario" as const, description: "" },
    ],
    types: [
      { ontologyId: "ontology_core", ontologyName: "公共本体", layer: "core" as const, name: "campaign", title: "广告活动", synonyms: ["投放计划"], description: "" },
      { ontologyId: "ontology_pts", ontologyName: "会员积分", layer: "scenario" as const, name: "points.member", title: "会员", synonyms: [], description: "" },
    ],
    metrics: [{ ontologyId: "ontology_core", ontologyName: "公共本体", layer: "core" as const, name: "roas", title: "ROAS", synonyms: ["广告支出回报率"], description: "" }],
  };
  const d11 = ontologyItems("双11", index);
  assert.equal(d11[0]?.label, "双 11 投放", "去空格：「双11」找得到「双 11 投放」");
  assert.deepEqual(d11[0]?.route, { name: "ontologyScene", id: "ontology_d11" });
  assert.equal(d11[0]?.meta, "场景本体");
  const plan = ontologyItems("投放计划", index).find((x) => x.kind === "ontology_type");
  assert.deepEqual(plan?.route, { name: "ontologyCore", tab: "objects", type: "campaign" }, "按同义词找到对象类型，打开对象页签并选中");
  assert.equal(plan?.meta, "公共本体 · 对象类型");
  const roas = ontologyItems("roas", index)[0];
  assert.deepEqual([roas.kind, roas.route], ["ontology_metric", { name: "ontologyCore", tab: "metrics" }]);
  const member = ontologyItems("会员积分", index);
  assert.equal(member[0].label, "会员积分", "名称完全相同的本体排最前");
  assert.deepEqual(ontologyItems("", index), []);
  assert.deepEqual(ontologyItems("双11", null), [], "索引还没回来：不列");
  const many = { ...index, types: Array.from({ length: 40 }, (_, i) => ({ ontologyId: "ontology_core", ontologyName: "公共本体", layer: "core" as const, name: `t${i}`, title: `会员类型 ${i}`, synonyms: [], description: "" })) };
  assert.equal(ontologyItems("会员", many).length, SEARCH_LIMITS.ontology, "40+ 类型时只列前几个");
  // 在结果列表里的位置：页面与设置之后、会话之前
  const local = searchEverything({ resources: [] } as any, "会员积分", { role: "owner" });
  const all = searchItems("会员积分", local, { items: [{ id: "s1", name: "会员积分怎么算", agentId: "a", archived: 0 } as any], total: 1 }, [], null, { ontology: member });
  assert.deepEqual([...new Set(all.map((x) => x.group))], ["ontology", "sessions"]);
});

test("I3 ⌘K 资产结果：类型写在右侧；被截断时「查看全部 n 个资产」带上搜索词去资产库；资产库路由认 q", async () => {
  const { assetItems, assetSearchPath, SEARCH_LIMITS } = await import("../src/app/search.ts");
  const { parseHash, toHash } = await import("../src/app/routes.ts");
  const page = { items: [{ id: "artifact_1", kind: "page", name: "双11复盘" }, { id: "folder_1", kind: "folder", name: "大促" }], total: 9 };
  const items = assetItems("双11", page, (k) => (k === "page" ? "页面" : "目录"));
  assert.deepEqual(
    items.map((x) => [x.kind, x.label, x.meta ?? null]),
    [
      ["asset", "双11复盘", "页面"],
      ["asset", "大促", "目录"],
      ["more", "查看全部 9 个资产", null],
    ],
  );
  assert.deepEqual(items[0].route, { name: "asset", assetId: "artifact_1" });
  assert.deepEqual(items[1].route, { name: "assets", folderId: "folder_1" });
  assert.deepEqual(items[2].route, { name: "assets", q: "双11" });
  assert.equal(toHash({ name: "assets", q: "双11" }), "#/assets?q=%E5%8F%8C11");
  assert.deepEqual(parseHash("#/assets?q=%E5%8F%8C11"), { name: "assets", q: "双11" });
  assert.deepEqual(parseHash("#/assets?folder=f1"), { name: "assets", folderId: "f1" });
  assert.equal(toHash({ name: "assets", folderId: "f1" }), "#/assets?folder=f1");
  assert.deepEqual(assetItems("", page, String), []);
  assert.match(assetSearchPath(" 双11 "), new RegExp(`^/assets\\?q=%E5%8F%8C11&limit=${SEARCH_LIMITS.assets}&kind=folder%2Cpage%2Cfile%2Cmessage%2Ctable%2Cform%2Clanding_page%2Cplan%2Cdesign_spec%2Cptengine_profile$`));
  // 企划、设计规范和落地页、表单一样搜得到：企划进企划编辑页，设计规范进资产详情
  const specs = assetItems("春季", { items: [{ id: "plan_1", kind: "plan", name: "春季企划" }, { id: "design_spec_1", kind: "design_spec", name: "春季品牌规范" }] }, (k) => (k === "plan" ? "企划" : "设计规范"));
  assert.deepEqual(specs.map((x) => [x.label, x.meta, x.route]), [
    ["春季企划", "企划", { name: "planEdit", id: "plan_1" }],
    ["春季品牌规范", "设计规范", { name: "asset", assetId: "design_spec_1" }],
  ]);
});

test("M6 ⌘K 不叠在模态框上：开着「放弃未保存的更改?」这类确认框 / 对话框时不打开；弹出框、窄屏导航抽屉不拦", async () => {
  const { searchBlocked } = await import("../src/app/Shell.tsx");
  const seen: string[] = [];
  const doc = (pe: string, els: string[][]) => ({ body: { style: { pointerEvents: pe } }, querySelectorAll: (q: string) => (seen.push(q), els.map((attrs) => ({ hasAttribute: (n: string) => attrs.includes(n) }))) });
  assert.equal(searchBlocked(doc("none", [["role"]])), true, "确认框开着");
  assert.equal(searchBlocked(doc("", [["role"]])), false, "非模态（弹出框）");
  assert.equal(searchBlocked(doc("none", [["data-nav-drawer"]])), false, "只有导航抽屉");
  assert.equal(searchBlocked(doc("none", [])), false);
  // 查的是开着的对话框与确认框（不是所有 role=dialog：弹出框也是 dialog，但不是模态）
  assert.ok(seen.every((q) => q === '[role="dialog"][data-state="open"], [role="alertdialog"]'), seen.join(" | "));
});

test("I5 本体「动作」页签的评审线写成员名，不写 usr_… 内部 id；成员列表没取到时写「一位成员」，取到了对不上写「已不在工作空间的成员」", async () => {
  const { ActionsTab } = await import("../src/features/ontology/tabs/ActionsTab.tsx");
  const def = { types: [], links: [], constraints: [], guidance: [], measures: [], metrics: [], actions: [{ name: "adjust", title: "调整日预算", op: "update", on: "campaign", kind: "internal", review: { when: "params.daily_budget > 10000", note: "日预算超过 1 万要主管评审", reviewers: ["usr_d01553e7102d4b80b8892313fb58aabe", "role:owner", "ops@kumi.test"] } }] } as any;
  const marks = { types: new Map(), links: new Map(), constraints: new Map(), metrics: new Map(), actions: new Map() } as any;
  const people = [
    { id: "usr_d01553e7102d4b80b8892313fb58aabe", name: "王主管", email: "wang@kumi.test", role: "viewer" },
    { id: "usr_2", name: "运营小李", email: "ops@kumi.test", role: "editor" },
  ];
  const html = renderToStaticMarkup(h(ActionsTab, { def, marks, typeTitle: (x: string) => x, people }));
  assert.match(html, /日预算超过 1 万要主管评审（评审人：王主管、工作空间所有者、运营小李）/);
  assert.doesNotMatch(html.replace(/data-ontology-action="[^"]*"/g, ""), /usr_[0-9a-f]{8}/);
  assert.match(renderToStaticMarkup(h(ActionsTab, { def, marks, typeTitle: (x: string) => x, people: [] })), /评审人：一位成员、工作空间所有者、ops@kumi\.test/);
  assert.match(renderToStaticMarkup(h(ActionsTab, { def, marks, typeTitle: (x: string) => x, people: [people[1]] })), /评审人：已不在工作空间的成员、/);
});

test("M7 通知中心与确认卡不露 MCP 工具原名：「服务名 / ask_wiki_question」写成「服务名 · ask wiki question」；内置工具照旧按界面语言", async () => {
  const { notificationText } = await import("../src/app/notifications.ts");
  const n = (outcome: string) => ({ kind: "approval_pending", actorName: null, data: { name: "[走查] DeepWiki 3 / ask_wiki_question", tool: "mcp_1a2b3c4d_9f8e7d6c", outcome } }) as any;
  assert.equal(notificationText(n("expired")), "超时没有确认，已自动拒绝：[走查] DeepWiki 3 · ask wiki question");
  assert.equal(notificationText(n("approved")), "已同意：[走查] DeepWiki 3 · ask wiki question");
  const { localApprovalLabel, createLabeler } = await import("../src/features/conversation/labels.ts");
  assert.equal(localApprovalLabel({ source: null, label: "服务 / read-file" }, "mcp_x_y", {}, createLabeler([])).label, "服务 · read file");
  assert.equal(localApprovalLabel({ source: null, label: "没有分隔" }, "mcp_x_y", {}, createLabeler([])).label, "没有分隔");
});

test("M14 即时反馈：「新建应用」的前置检查在首页空闲时先取好（60 秒内直接用）；会话页分块在首页空闲时先取，发第一条消息后立即上屏", async () => {
  const { freshReadiness, READINESS_TTL_MS } = await import("../src/features/home/useBuildGate.tsx");
  const ready = { canCreate: true } as any;
  assert.equal(freshReadiness(null, 1000), null);
  assert.equal(freshReadiness({ at: 1000, value: ready }, 1000 + READINESS_TTL_MS - 1), ready);
  assert.equal(freshReadiness({ at: 1000, value: ready }, 1000 + READINESS_TTL_MS), null, "过期了重新取");
  const { readFileSync } = await import("node:fs");
  const home = readFileSync(new URL("../src/features/home/HomePage.tsx", import.meta.url), "utf8");
  assert.match(home, /useEffect\(\(\) => whenIdle\(preloadConversationPage\), \[\]\)/);
  assert.match(home, /useBuildGate\(buildOptionsFor\(data\.workspace\.role\)\.some\(\(o\) => o\.id === "app"\)\)/, "只有能做应用的人才预取");
  const preload = readFileSync(new URL("../src/app/preload.ts", import.meta.url), "utf8");
  const route = readFileSync(new URL("../src/app/RouteView.tsx", import.meta.url), "utf8");
  // 预取与路由用同一个模块（同一个 import 路径），只执行一次
  assert.match(preload, /import\("@\/features\/conversation\/ConversationPage"\)/);
  assert.match(route, /import\("@\/features\/conversation\/ConversationPage"\)/);
});

test("M5 加载态与错误态：首页「试试」取的时候有占位（aria-busy）；评审单、评估任务加载失败时有「重试」", async () => {
  const { readFileSync } = await import("node:fs");
  const src = (p: string) => readFileSync(new URL(`../src/${p}`, import.meta.url), "utf8");
  assert.match(src("features/home/HomePage.tsx"), /canEdit && !home && !homeError && \(\s*<div data-home-loading aria-busy="true"/);
  for (const p of ["features/reviews/ReviewPage.tsx", "features/evals/EvalRunPage.tsx"]) {
    const s = src(p);
    assert.match(s, /onClick=\{\(\) => void retry\(\)\} disabled=\{retrying\}/, p);
    assert.match(s, /error\.status === 404 \?/, `${p}：不存在时不给重试，只给返回`);
  }
});

test("M4 截断判断：line-clamp 与宽屏 truncate 同时写着时横向被裁也算；下拉选中的值、truncate、line-clamp 都在扫的范围里", async () => {
  const { truncatedText, TRUNCATING } = await import("../src/lib/autoTitle.ts");
  const box = (sw: number, cw: number, sh = 20, ch = 20) => ({ scrollWidth: sw, clientWidth: cw, scrollHeight: sh, clientHeight: ch });
  assert.equal(truncatedText(box(394, 388), { textOverflow: "ellipsis", overflowX: "hidden", webkitLineClamp: "2" }), true, "自动化列表的描述：宽屏是单行省略");
  assert.equal(truncatedText(box(100, 100, 20, 20), { textOverflow: "ellipsis", overflowX: "hidden", webkitLineClamp: "2" }), false);
  for (const sel of [".truncate", '[class*="line-clamp-"]', '[data-slot="select-value"]']) assert.ok(TRUNCATING.includes(sel), sel);
});

test("贴底跟随的滚动容器关掉滚动锚定：编辑器 AI 面板与会话页同一条（内容变高时锚定发出的 scroll 会让跟随停下，新出的确认卡停在可视区下面）", async () => {
  const { readFileSync } = await import("node:fs");
  for (const file of ["src/features/conversation/ConversationPage.tsx", "src/features/modules/AiPanel.tsx"]) {
    const src = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
    assert.match(src, /useStickToBottom\(scrollEl\)/, file);
    const el = /<div ref=\{setScrollEl\}[^>]*>/.exec(src)?.[0] ?? "";
    assert.match(el, /\[overflow-anchor:none\]/, `${file}：${el}`);
  }
});
