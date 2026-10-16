/**
 * 走查 K-06：设置的入口是账号菜单的「工作空间设置」（feat/account-menu 之前是侧边栏的「设置」），⌘K 搜得到页面与设置项，全站导航路径统一写「A → B」并和界面上的真实名字一致
 * （docs/copy-style.md 第 1 节第 6 条）。路径一致性是静态检查：所有界面文案（t / msg / fail 的源文案）里以
 * 侧边栏入口开头的路径，每一段都必须是界面上真实的名字；英文、日文译文里的路径也要用同一套译名。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { found } from "./helpers/i18n-scan.ts";
import { DICTS } from "../shared/i18n/locales/index.ts";
import { translate } from "../shared/i18n/index.ts";
import { SETTINGS_ENTRY, SETTINGS_LABEL } from "../src/features/settings/nav.ts";
import { readFileSync } from "node:fs";
import { TAB_LABEL } from "../src/features/connections/model.ts";
import { searchEverything } from "../src/app/search.ts";

// 源文案（中文）：侧边栏入口 → 它下面的二级导航
const SOURCE_SETTINGS = { assistant: "Kumi 助手", models: "nav::模型连接", members: "成员", billing: "套餐与账单", usage: "用量", "api-keys": "API Key", "connected-apps": "已连接的外部应用", publish: "应用发布", sharing: "nav::分享", audit: "操作审计", data: "数据与存储", personalization: "个性化" };
const SOURCE_CONNECTIONS = { integrations: "系统集成", skills: "技能", mcp: "MCP", agents: "nav::Agent" };
const ROOTS: Record<string, string[]> = { 工作空间设置: Object.values(SOURCE_SETTINGS), 连接与能力: Object.values(SOURCE_CONNECTIONS) };
const plain = (k: string) => k.replace(/^[a-z]+::/, "");

test("源文案表与界面一致：账号菜单的「工作空间设置」、设置的二级导航、连接与能力的页签", () => {
  assert.equal(SETTINGS_ENTRY, "工作空间设置");
  assert.deepEqual(Object.values(SETTINGS_LABEL), Object.values(SOURCE_SETTINGS).map(plain));
  assert.deepEqual(Object.values(TAB_LABEL), Object.values(SOURCE_CONNECTIONS).map(plain));
});

const PATH = /「([^」]*?→[^」]*?)」/g;
const pathsIn = (s: string) => [...s.matchAll(PATH)].map((m) => m[1].split("→").map((x) => x.trim()));

test("全站导航路径：从入口开始的路径，每一段都是界面上的真实名字；不再写旧的「设置 → …」", () => {
  const bad: string[] = [];
  for (const key of found.keys.keys()) {
    for (const segs of pathsIn(key)) {
      if (segs[0] === "设置") bad.push(`${key}（入口改名了，用「工作空间设置 → …」）`);
      const root = Object.keys(ROOTS).find((r) => plain(r) === segs[0]);
      if (root && !ROOTS[root].map(plain).includes(segs[1])) bad.push(`${key}（「${segs[1]}」不是「${segs[0]}」下的名字）`);
    }
  }
  assert.deepEqual(bad, []);
});

test("英文、日文译文里的路径用同一套译名", () => {
  const bad: string[] = [];
  for (const lang of ["en", "ja"] as const) {
    const tr = (k: string) => translate(lang, k);
    for (const key of found.keys.keys()) {
      const target = DICTS[lang][key];
      if (!target) continue;
      for (const segs of pathsIn(key)) {
        const root = Object.keys(ROOTS).find((r) => plain(r) === segs[0]);
        if (!root) continue;
        const child = ROOTS[root].find((c) => plain(c) === segs[1]);
        if (!child) continue;
        // 和中文一样加引号：英文用直引号，日文用「」
        const expected = lang === "en" ? `"${tr(root)} → ${tr(child)}"` : `「${tr(root)} → ${tr(child)}」`;
        if (!target.includes(expected)) bad.push(`[${lang}] ${key} → 应包含 ${expected}：${target}`);
      }
    }
  }
  assert.deepEqual(bad, []);
});

test("账号菜单的「工作空间设置」：所有角色都有入口（成员、查看者只看到能看的分区），不按角色隐藏", () => {
  const menu = readFileSync(new URL("../src/app/AccountMenu.tsx", import.meta.url), "utf8");
  assert.match(menu, /onSelect=\{\(\) => go\(\{ name: "settings", tab: "models" \}\)\}>\s*<Settings \/>\s*\{SETTINGS_ENTRY\}/);
  assert.doesNotMatch(menu, /settingsEntryVisible/);
});

const data = {
  resources: [
    { id: "agent_1", kind: "agent", name: "周报助手", data: { description: "" } },
    { id: "int_1", kind: "integration", name: "Google Sheets", data: { description: "读写表格" } },
  ],
} as any;

test("⌘K 搜索：能搜到页面与设置项（按名字和同义词），按角色只给看得到的设置", () => {
  const owner = searchEverything(data, "模型", { role: "owner" });
  assert.ok(owner.pages.some((p) => p.route.name === "settings" && p.route.tab === "models"), "搜「模型」要有「设置 → 模型连接」");
  assert.ok(searchEverything(data, "邀请", { role: "owner" }).pages.some((p) => p.route.name === "settings" && p.route.tab === "members"), "搜「邀请」要有成员页");
  assert.ok(!searchEverything(data, "成员", { role: "editor" }).pages.some((p) => p.route.name === "settings" && p.route.tab === "members"), "编辑者看不到成员页");
  assert.ok(searchEverything(data, "资产", { role: "viewer" }).pages.some((p) => p.route.name === "assets"));
  assert.ok(searchEverything(data, "设置", { role: "owner" }).pages.length >= 3);
});

test("⌘K 搜索：系统集成按名字搜得到，打开它的详情", () => {
  const r = searchEverything(data, "sheets", { role: "editor" });
  assert.deepEqual(r.pages.find((p) => p.key === "integration:int_1")?.route, { name: "connections", tab: "integrations", id: "int_1" });
});

test("⌘K 搜索：空查询不列页面（只给 Agent；最近会话来自 bootstrap，见 search-dialog.test.ts）", () => {
  assert.deepEqual(searchEverything(data, "", { role: "owner" }).pages, []);
});
