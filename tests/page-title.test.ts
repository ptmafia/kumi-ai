import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { translate } from "../shared/i18n/index.ts";

// src/api.ts 等在模块顶层读 localStorage；Node 里没有，先给一个空实现
(globalThis as any).localStorage ??= { getItem: () => null, setItem: () => {} };
const { documentTitle, routeTitleName, tagline } = await import("../src/app/pageTitle.ts");
const { titleWith } = await import("../src/app/unread.ts");
const { titleWithPending } = await import("../src/app/sessions.ts");

const TAGLINE = "Kumi · 让 AI 看懂你的业务";
const data = {
  recentSessions: [{ id: "s1", name: "双 11 各渠道 ROAS" }],
  activeSessions: [{ id: "s2", name: "**加粗**的旧名字" }],
  resources: [
    { id: "a1", kind: "agent", name: "投放助手" },
    { id: "i1", kind: "integration", name: "广告平台" },
  ],
} as any;
const titleOf = (route: any, published: string | null = null) => documentTitle(published ?? routeTitleName(route, data));

test("标语：首页、邀请、链接落地是「Kumi · 让 AI 看懂你的业务」，没有名字时也回落到标语", () => {
  assert.equal(tagline(), TAGLINE);
  assert.equal(titleOf({ name: "home" }), TAGLINE);
  assert.equal(titleOf({ name: "home", agentId: "a1" }), TAGLINE);
  assert.equal(titleOf({ name: "invite", token: "x" }), TAGLINE);
  assert.equal(titleOf({ name: "link", token: "x" }), TAGLINE);
  assert.equal(documentTitle("   "), TAGLINE);
});

test("标题随路由变化：页面用导航名，对象用页头的名字，写成「名字 · Kumi」", () => {
  assert.equal(titleOf({ name: "ontology" }), "本体 · Kumi");
  assert.equal(titleOf({ name: "ontologyCore", tab: "types" }), "公共本体 · Kumi");
  assert.equal(titleOf({ name: "ontologyScene", id: "o1" }), "本体 · Kumi", "场景名加载前用导航名");
  assert.equal(titleOf({ name: "ontologyScene", id: "o1" }, "双 11 大促"), "双 11 大促 · Kumi");
  assert.equal(titleOf({ name: "assets" }), "资产库 · Kumi");
  assert.equal(titleOf({ name: "asset", assetId: "x" }), "资产库 · Kumi", "资产名加载前用导航名");
  assert.equal(titleOf({ name: "asset", assetId: "x" }, "投放复盘页"), "投放复盘页 · Kumi");
  assert.equal(titleOf({ name: "chat", sessionId: "s1" }), "双 11 各渠道 ROAS · Kumi", "最近里的会话直接取名字");
  assert.equal(titleOf({ name: "chat", sessionId: "s2" }), "加粗的旧名字 · Kumi", "会话名去掉 Markdown 符号，与侧栏一致");
  assert.equal(titleOf({ name: "chat", sessionId: "zz" }), "会话 · Kumi", "不在最近里、还没加载：用「会话」");
  assert.equal(titleOf({ name: "chat", sessionId: "zz" }, "更早的会话"), "更早的会话 · Kumi");
  assert.equal(titleOf({ name: "apps", tab: "discover" }), "全部应用 · Kumi");
  assert.equal(titleOf({ name: "app", ref: "res:x" }, "周报看板"), "周报看板 · Kumi");
  assert.equal(titleOf({ name: "settings", tab: "models" }), "模型连接 · Kumi");
  assert.equal(titleOf({ name: "settings", tab: "billing" }), "套餐与账单 · Kumi");
  assert.equal(titleOf({ name: "settings", tab: "assistant", quality: { tab: "overview" } }), "Kumi 助手 · Kumi");
  assert.equal(titleOf({ name: "sessions" }), "全部会话 · Kumi");
  assert.equal(titleOf({ name: "connections", tab: "integrations" }), "连接与能力 · Kumi");
  assert.equal(titleOf({ name: "connections", tab: "integrations", id: "i1" }), "广告平台 · Kumi");
  assert.equal(titleOf({ name: "agent", agentId: "a1" }), "投放助手 · Kumi");
  assert.equal(titleOf({ name: "evalRun", runId: "r" }), "评估任务 · Kumi");
  assert.equal(titleOf({ name: "evalSet", setId: "r" }), "评估集 · Kumi");
  assert.equal(titleOf({ name: "review", reviewId: "r" }), "评审单 · Kumi");
  assert.equal(titleOf({ name: "store" }), "商店管理 · Kumi");
  assert.equal(titleOf({ name: "subscriptions" }), "订阅 · Kumi");
  assert.equal(titleOf({ name: "pilot" }), "试点 · Kumi");
});

test("计数前缀保留：等你处理 / 新结果加在页面标题前面", () => {
  const base = titleOf({ name: "ontology" });
  assert.equal(titleWithPending(base, 2), "（2 项等你处理）本体 · Kumi");
  assert.equal(titleWith(base, 2, 3), "（2 项等你处理 · 3 个新结果）本体 · Kumi");
  assert.equal(titleWith(titleOf({ name: "home" }), 0, 1), `（1 个新结果）${TAGLINE}`);
  assert.equal(titleWithPending(titleOf({ name: "assets" }), 0), "资产库 · Kumi");
});

test("三语：标语与标题里用到的页面名都有英文、日文", () => {
  assert.equal(translate("en", TAGLINE), "Kumi · AI that understands your business");
  assert.equal(translate("ja", TAGLINE), "Kumi · ビジネスを理解する AI");
  assert.equal(translate("zh", TAGLINE), TAGLINE);
  for (const name of ["会话", "全部会话", "连接与能力", "资产库", "全部应用", "评估任务", "评估集", "本体", "公共本体", "评审单", "nav::模型连接", "套餐与账单", "Kumi 助手", "商店管理", "订阅"]) {
    for (const l of ["en", "ja"] as const) assert.notEqual(translate(l, name), name.replace(/^nav::/, ""), `${l} 缺「${name}」`);
  }
  assert.equal(translate("en", "本体"), "Ontology");
  assert.equal(translate("en", "资产库"), "Library");
});

test("服务端写首屏标题、启动时换标题都用新标语；旧标语不再出现", () => {
  const files = ["src/boot.tsx", "src/app/Shell.tsx", "server/http-static.ts", "index.html", "README.md", "docs/copy-style.md"];
  for (const f of files) assert.doesNotMatch(readFileSync(f, "utf8"), /组建你的 Agent 团队|Build your agent team|エージェントのチームを、組もう/, f);
  assert.match(readFileSync("index.html", "utf8"), /<title>Kumi · AI that understands your business<\/title>/);
});

test("详情页把对象名报给标签页标题（usePageTitle），外壳按路由回落并在卸载时回到标语", () => {
  for (const f of [
    "src/features/conversation/ConversationPage.tsx",
    "src/features/assets/AssetDetailPage.tsx",
    "src/features/ontology/OntologyDetailPage.tsx",
    "src/features/apps/AppPage.tsx",
    "src/features/evals/EvalRunPage.tsx",
    "src/features/evals/EvalSetPage.tsx",
    "src/features/reviews/ReviewPage.tsx",
  ])
    assert.match(readFileSync(f, "utf8"), /usePageTitle\(/, f);
  const shell = readFileSync("src/app/Shell.tsx", "utf8");
  assert.match(shell, /documentTitle\(published \?\? routeTitleName\(route, data\)\)/);
  assert.match(shell, /document\.title = tagline\(\)/);
});
