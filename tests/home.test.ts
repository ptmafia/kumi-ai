import test from "node:test";
import assert from "node:assert/strict";
import { greeting } from "../src/features/home/greeting.ts";
import { pickAgent, readLastAgent, writeLastAgent } from "../src/features/home/lastAgent.ts";

const at = (h: number) => new Date(2026, 8, 29, h, 0, 0);

test("greeting：上午 / 下午 / 晚上", () => {
  assert.equal(greeting(at(5)), "上午好");
  assert.equal(greeting(at(11)), "上午好");
  assert.equal(greeting(at(12)), "下午好");
  assert.equal(greeting(at(17)), "下午好");
  assert.equal(greeting(at(18)), "晚上好");
  assert.equal(greeting(at(2)), "晚上好");
});

const a = (id: string, status = "draft") => ({ id, kind: "agent", name: id, data: { status } }) as any;
const agents = [a("draft1"), a("ready1", "ready"), a("ready2", "ready")];

test("pickAgent：优先用路由参数，其次上次用的，再其次第一个就绪的，最后第一个", () => {
  assert.equal(pickAgent(agents, { routeAgentId: "ready2", lastAgentId: "draft1" })?.id, "ready2");
  assert.equal(pickAgent(agents, { routeAgentId: "missing", lastAgentId: "draft1" })?.id, "draft1");
  assert.equal(pickAgent(agents, { lastAgentId: "gone" })?.id, "ready1");
  assert.equal(pickAgent([a("x"), a("y")], {})?.id, "x");
  assert.equal(pickAgent([], {}), undefined);
});

// readLastAgent/writeLastAgent 的 try/catch 是为无痕模式这类场景准备的（Task 10 补充说明 C）。

test("readLastAgent / writeLastAgent：没有 localStorage 时不抛异常，读取返回 null", (t) => {
  const original = (globalThis as any).localStorage;
  assert.equal(original, undefined, "本测试假定运行环境本来就没有全局 localStorage");
  t.after(() => {
    (globalThis as any).localStorage = original;
  });
  assert.equal(readLastAgent("w1"), null);
  assert.doesNotThrow(() => writeLastAgent("w1", "a"));
});

test("readLastAgent / writeLastAgent：按工作空间区分，key 是 kumi-last-agent:<workspaceId>", (t) => {
  const original = (globalThis as any).localStorage;
  const store = new Map<string, string>();
  (globalThis as any).localStorage = {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => void store.set(k, v),
  };
  t.after(() => {
    (globalThis as any).localStorage = original;
  });
  writeLastAgent("w1", "a1");
  assert.equal(readLastAgent("w1"), "a1");
  assert.equal(readLastAgent("w2"), null);
  assert.equal(store.get("kumi-last-agent:w1"), "a1");
});

test("demoNotice：没有模型连接时只有所有者有「去添加模型」；已有连接时能编辑的人去 Agent 里选模型，查看者不给链接", async () => {
  const { demoNotice } = await import("../src/features/home/demoNotice.ts");
  assert.deepEqual(demoNotice({ role: "owner", hasProvider: false, agentId: "a1" }), { text: "现在是演示模式：回答来自固定流程，没有调用真实模型。添加模型后就能处理真实任务。", link: { label: "添加模型", href: "#/settings/models?add=1" }, primary: true });
  for (const role of ["editor", "viewer"] as const) assert.equal(demoNotice({ role, hasProvider: false, agentId: "a1" }).link, undefined);
  assert.match(demoNotice({ role: "editor", hasProvider: false, agentId: "a1" }).text, /联系工作空间所有者/);
  for (const role of ["owner", "editor"] as const) assert.deepEqual(demoNotice({ role, hasProvider: true, agentId: "a 1" }).link, { label: "去选择模型", href: "#/agents/a%201?tab=basic&focus=model" });
  for (const role of ["member", "viewer"] as const) assert.deepEqual(demoNotice({ role, hasProvider: true, agentId: "a1" }), { text: "演示模式 · 这个 Agent 还没选模型。" }, `${role} 不能改 Agent 配置，不给「去选择模型」`);
});
