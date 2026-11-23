import test from "node:test";
import assert from "node:assert/strict";
import { parseHash, toHash, fromLegacy, type Route } from "../src/app/routes.ts";

const cases: [string, Route][] = [
  ["", { name: "home" }],
  ["#", { name: "home" }],
  ["#/", { name: "home" }],
  ["#/?agent=agent_1", { name: "home", agentId: "agent_1" }],
  ["#/c/session_1", { name: "chat", sessionId: "session_1" }],
  ["#/c", { name: "home" }],
  ["#/sessions", { name: "sessions" }],
  // Agent 列表并进「连接与能力 → Agent」页签（单一主助手设计 §4.5）：旧地址解析到页签，带着搜索词
  ["#/agents", { name: "connections", tab: "agents" }],
  ["#/agents?q=%E5%AE%A2%E6%9C%8D", { name: "connections", tab: "agents", q: "客服" }],
  ["#/connections/agents", { name: "connections", tab: "agents" }],
  ["#/agents/new", { name: "agent", agentId: "new" }],
  ["#/agents/agent_1", { name: "agent", agentId: "agent_1" }],
  ["#/connections", { name: "connections", tab: "integrations" }],
  ["#/connections/mcp", { name: "connections", tab: "mcp" }],
  ["#/connections/bogus", { name: "connections", tab: "integrations" }],
  ["#/assets", { name: "assets" }],
  ["#/assets?folder=folder_1", { name: "assets", folderId: "folder_1" }],
  ["#/assets?kind=domain", { name: "assets", kind: "domain" }],
  ["#/assets/artifact_1", { name: "asset", assetId: "artifact_1" }],
  ["#/settings", { name: "settings", tab: "models" }],
  ["#/settings/api-keys", { name: "settings", tab: "api-keys" }],
  ["#/settings/nope", { name: "settings", tab: "models" }],
  ["#/whatever/deep", { name: "home" }],
  ["#/ontology", { name: "ontology" }],
  ["#/ontology/core", { name: "ontologyCore" }],
  ["#/ontology/core?tab=types", { name: "ontologyCore", tab: "types" }],
  ["#/ontology/core?tab=overview", { name: "ontologyCore" }],
  ["#/ontology/core?tab=bogus", { name: "ontologyCore" }],
  ["#/ontology/ontology_abc", { name: "ontologyScene", id: "ontology_abc" }],
  ["#/ontology/ontology_abc?tab=objects", { name: "ontologyScene", id: "ontology_abc", tab: "objects" }],
  ["#/ontology/core?tab=objects&type=marketing_initiative", { name: "ontologyCore", tab: "objects", type: "marketing_initiative" }],
  ["#/ontology/ontology_abc?tab=objects&type=promo.target&oid=o123", { name: "ontologyScene", id: "ontology_abc", tab: "objects", type: "promo.target", oid: "o123" }],
  // 分群（P1 N1）：实例页签只看一个分群
  ["#/ontology/core?tab=objects&type=campaign&segment=high_potential", { name: "ontologyCore", tab: "objects", type: "campaign", segment: "high_potential" }],
  // 数据视图：关系页签从一个对象出发
  ["#/ontology/core?tab=links&type=marketing_initiative&oid=o1", { name: "ontologyCore", tab: "links", type: "marketing_initiative", oid: "o1" }],
  // 本体设置（计划 M1-12）：settings= 打开设置表单，值是要定位的设置项（空 = 只打开）；只有公共本体有
  ["#/ontology/core?settings=meta_account_id", { name: "ontologyCore", settings: "meta_account_id" }],
  ["#/ontology/core?settings=", { name: "ontologyCore", settings: "" }],
  ["#/ontology/core?tab=objects&type=ad_spend_daily&settings=ga4_property_id", { name: "ontologyCore", tab: "objects", type: "ad_spend_daily", settings: "ga4_property_id" }],
  ["#/apps", { name: "apps", tab: "discover" }],
  ["#/apps/mine", { name: "apps", tab: "mine" }],
  ["#/apps/installed", { name: "apps", tab: "installed" }],
  ["#/apps/bogus", { name: "apps", tab: "discover" }],
  ["#/apps/res%3Aartifact_1", { name: "app", ref: "res:artifact_1" }],
  ["#/apps/res:artifact_1", { name: "app", ref: "res:artifact_1" }],
  ["#/apps/store%3Alisting_1", { name: "app", ref: "store:listing_1" }],
  ["#/store", { name: "store" }],
  ["#/settings/sharing", { name: "settings", tab: "sharing" }],
  ["#/l/tok_abc", { name: "link", token: "tok_abc" }],
  ["#/l", { name: "home" }],
  ["#/s/tok_xyz", { name: "publicLink", token: "tok_xyz" }],
  ["#/verify-email/ev_abc.secret-1", { name: "verifyEmail", token: "ev_abc.secret-1" }],
  ["#/verify-email", { name: "home" }],
  ["#/s", { name: "home" }],
];

test("parseHash 解析新格式路由", () => {
  for (const [hash, route] of cases) assert.deepEqual(parseHash(hash), route, hash);
});

test("旧链接全部映射到新路由（spec §5.5）", () => {
  const legacy: [string, Route][] = [
    ["#agents", { name: "connections", tab: "agents" }],
    ["#agent/new", { name: "agent", agentId: "new" }],
    ["#agent", { name: "agent", agentId: "new" }],
    ["#agent/agent_9", { name: "agent", agentId: "agent_9" }],
    ["#sessions", { name: "home" }],
    ["#sessions/session_9", { name: "chat", sessionId: "session_9" }],
    ["#tools", { name: "connections", tab: "skills" }],
    ["#mcp", { name: "connections", tab: "mcp" }],
    ["#skills", { name: "connections", tab: "skills" }],
    ["#memory", { name: "settings", tab: "assistant" }],
    ["#artifacts", { name: "assets" }],
    ["#settings", { name: "settings", tab: "models" }],
    ["#unknown", { name: "home" }],
  ];
  for (const [hash, route] of legacy) assert.deepEqual(parseHash(hash), route, hash);
});

test("fromLegacy 覆盖旧页面里 navigate(view, id) 的全部调用形式", () => {
  assert.deepEqual(fromLegacy("agent", "a1"), { name: "agent", agentId: "a1" });
  assert.deepEqual(fromLegacy("agent"), { name: "agent", agentId: "new" });
  assert.deepEqual(fromLegacy("agents"), { name: "connections", tab: "agents" });
  assert.deepEqual(fromLegacy("sessions", "s1"), { name: "chat", sessionId: "s1" });
  assert.deepEqual(fromLegacy("sessions"), { name: "home" });
  assert.deepEqual(fromLegacy("mcp"), { name: "connections", tab: "mcp" });
  assert.deepEqual(fromLegacy("skills"), { name: "connections", tab: "skills" });
  assert.deepEqual(fromLegacy("memory"), { name: "settings", tab: "assistant" });
  assert.deepEqual(fromLegacy("settings"), { name: "settings", tab: "models" });
});

test("toHash 与 parseHash 互逆", () => {
  for (const [, route] of cases) assert.deepEqual(parseHash(toHash(route)), route, JSON.stringify(route));
});

test("toHash 对 id 做 URL 编码，parseHash 能还原", () => {
  const r: Route = { name: "chat", sessionId: "a b/c" };
  assert.equal(toHash(r), "#/c/a%20b%2Fc");
  assert.deepEqual(parseHash(toHash(r)), r);
});

test("畸形的百分号编码不抛错，回落到首页", () => {
  assert.deepEqual(parseHash("#/c/%E0%A4%A"), { name: "home" });
  assert.deepEqual(parseHash("#sessions/%E0%A4%A"), { name: "home" });
});

test("全部会话 / Agent 列表带搜索词与类型（⌘K「查看全部」跳过去）：来回转换一致；不认识的类型忽略", () => {
  const withQuery: [string, Route][] = [
    ["#/sessions?q=%E5%91%A8%E6%8A%A5", { name: "sessions", q: "周报" }],
    ["#/sessions?kind=debug", { name: "sessions", kind: "debug" }],
    ["#/sessions?q=a%20b&kind=api", { name: "sessions", q: "a b", kind: "api" }],
    ["#/connections/agents?q=%E5%AE%A2%E6%9C%8D", { name: "connections", tab: "agents", q: "客服" }],
    ["#/connections/integrations?q=Sheets", { name: "connections", tab: "integrations", q: "Sheets" }],
  ];
  for (const [hash, route] of withQuery) {
    assert.deepEqual(parseHash(hash), route, hash);
    assert.equal(toHash(route), hash);
  }
  assert.deepEqual(parseHash("#/sessions?kind=eval"), { name: "sessions" }, "评估会话从评估页进入，不在全部会话里");
  assert.deepEqual(parseHash("#/sessions?q="), { name: "sessions" });
});

test("评估收进「Kumi 助手 → 质量」（一致性审查附录 A-6）：#/settings/assistant/quality 往返；旧地址 #/evals… 解析过去，详情页地址不变", () => {
  const q = (tab: "overview" | "runs" | "sets", agentId?: string): Route => ({ name: "settings", tab: "assistant", quality: { tab, ...(agentId ? { agentId } : {}) } });
  for (const [hash, route] of [
    ["#/settings/assistant/quality", q("overview")],
    ["#/settings/assistant/quality/runs", q("runs")],
    ["#/settings/assistant/quality/sets?agent=a%201", q("sets", "a 1")],
  ] as [string, Route][]) {
    assert.deepEqual(parseHash(hash), route, hash);
    assert.equal(toHash(route), hash);
  }
  assert.deepEqual(parseHash("#/evals"), q("overview"));
  assert.deepEqual(parseHash("#/evals/sets"), q("sets"));
  assert.deepEqual(parseHash("#/evals?agent=a1"), q("overview", "a1"));
  assert.deepEqual(parseHash("#/evals/runs/r1"), { name: "evalRun", runId: "r1" });
  assert.deepEqual(parseHash("#/evals/sets/s1"), { name: "evalSet", setId: "s1" });
  assert.deepEqual(parseHash("#/settings/assistant"), { name: "settings", tab: "assistant" });
});

test("工具并进技能、记忆回到所属的地方（一致性审查附录 A-7 / A-10）：旧地址 #/connections/tools 去技能页签，#/connections/memory 去「Kumi 助手」", () => {
  assert.deepEqual(parseHash("#/connections/tools"), { name: "connections", tab: "skills" });
  assert.deepEqual(parseHash("#/connections/memory"), { name: "settings", tab: "assistant" });
  assert.deepEqual(parseHash("#/connections/skills"), { name: "connections", tab: "skills" });
});
