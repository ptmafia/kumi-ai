/**
 * ⌘K（规模化审查 S-03）：会话走服务端搜索（默认只搜真实会话，名称与最后一次提问），Agent / 页面 / 设置 / 系统集成在本地匹配；
 * 结果是一个扁平列表：方向键移动、回车打开；每类被截断时末尾有「查看全部」，跳到对应列表页并带上搜索词。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { searchEverything, searchItems, moveActive, sessionSearchPath, SEARCH_LIMITS } from "../src/app/search.ts";

const s = (id: string, extra: any = {}) => ({ id, agentId: "a", name: id, archived: 0, createdAt: 1, updatedAt: 1, activeRun: null, kind: "conversation", ...extra }) as any;
const agent = (i: number, name = "销售助手 " + i) => ({ id: "a" + i, kind: "agent", name, data: { status: "ready" } });
const integ = (i: number) => ({ id: "int" + i, kind: "integration", name: "销售系统 " + i, data: { description: "" } });
const data = { resources: [...Array.from({ length: 9 }, (_, i) => agent(i)), ...Array.from({ length: 7 }, (_, i) => integ(i))], recentSessions: [] } as any;

test("sessionSearchPath：只搜真实会话（含已归档），每次最多 8 个", () => {
  assert.equal(sessionSearchPath(" 周报 "), "/sessions?kind=conversation&archived=all&limit=8&q=%E5%91%A8%E6%8A%A5");
  assert.equal(SEARCH_LIMITS.sessions, 8);
});

test("本地匹配：不再搜会话；Agent 最多 6 个并给出总数；系统集成最多 5 个并给出总数", () => {
  const r = searchEverything(data, "销售", { role: "owner" });
  assert.equal("sessions" in r, false);
  assert.equal(r.agents.length, 6);
  assert.equal(r.agentsTotal, 9);
  assert.equal(r.pages.filter((p) => p.kind === "integration").length, 5);
  assert.equal(r.integrationsTotal, 7);
});

test("有查询：页面 → 会话（服务端结果）→ Agent；被截断的类末尾有「查看全部」，带上搜索词跳到列表页", () => {
  const local = searchEverything(data, "销售", { role: "owner" });
  const items = searchItems("销售", local, { items: [s("会话1"), s("会话2", { archived: 1 })], total: 23 }, []);
  const groups = items.map((i) => i.group);
  assert.deepEqual([...new Set(groups)], ["pages", "sessions", "agents"]);
  const more = items.filter((i) => i.kind === "more");
  assert.deepEqual(more.map((i) => i.route), [
    { name: "connections", tab: "integrations", q: "销售" },
    { name: "sessions", q: "销售" },
    { name: "connections", tab: "agents", q: "销售" },
  ]);
  assert.match(more[1].label, /23/);
  assert.equal(items.find((i) => i.id === "session:会话2")?.archived, true);
  // 没被截断的类不给「查看全部」
  const few = searchItems("销售", searchEverything({ resources: [agent(1)] } as any, "销售", { role: "owner" }), { items: [s("x")], total: 1 }, []);
  assert.equal(few.filter((i) => i.kind === "more").length, 0);
});

test("会话结果还没回来：先不列会话（不显示旧结果），其余照常", () => {
  const items = searchItems("销售", searchEverything(data, "销售", { role: "owner" }), null, [s("最近的")]);
  assert.equal(items.some((i) => i.group === "sessions"), false);
});

test("空查询：只给最近 5 个未归档会话与 Agent（最多 6 个），不列页面、没有「查看全部」", () => {
  const recent = Array.from({ length: 8 }, (_, i) => s("r" + i)).concat([s("arch", { archived: 1 })]);
  const items = searchItems("", searchEverything(data, "", { role: "owner" }), null, recent);
  assert.equal(items.filter((i) => i.group === "sessions").length, 5);
  assert.equal(items.filter((i) => i.group === "agents").length, 6);
  assert.equal(items.some((i) => i.group === "pages" || i.kind === "more"), false);
});

test("方向键：上下移动、首尾循环；没有结果时是 -1", () => {
  assert.equal(moveActive(0, 1, 3), 1);
  assert.equal(moveActive(2, 1, 3), 0);
  assert.equal(moveActive(0, -1, 3), 2);
  assert.equal(moveActive(-1, 1, 3), 0);
  assert.equal(moveActive(0, 1, 0), -1);
});

test("本地匹配用共用匹配函数：拼音首字母、假名互通、名字命中排在只命中描述的前面", async () => {
  const { __setPinyinForTest } = await import("../shared/match.ts");
  __setPinyinForTest((s: string) => (s === "客服助手" ? { full: "kefuzhushou", initials: "kfzs", starts: new Set([0, 2, 4, 7]) } : { full: "", initials: "", starts: new Set() }) as any);
  try {
    const d = {
      resources: [
        { id: "a1", kind: "agent", name: "周报生成器", data: { status: "ready", description: "给客服团队用" } },
        { id: "a2", kind: "agent", name: "客服助手", data: { status: "ready" } },
        { id: "a3", kind: "agent", name: "アシスタント", data: { status: "ready" } },
      ],
    } as any;
    assert.deepEqual(searchEverything(d, "kfzs", { role: "owner" }).agents.map((a) => a.id), ["a2"]);
    assert.deepEqual(searchEverything(d, "客服", { role: "owner" }).agents.map((a) => a.id), ["a2", "a1"]);
    assert.deepEqual(searchEverything(d, "あしすたんと", { role: "owner" }).agents.map((a) => a.id), ["a3"]);
  } finally {
    __setPinyinForTest(null);
  }
});
