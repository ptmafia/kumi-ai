/**
 * 长期记忆（memoryEnabled）与「允许保存记忆」（memoryWrite）的联动：新建页「调整」、编辑页「高级 · 权限」/「能力」、服务端保存共用 shared/agent-memory.ts。
 * - 打开允许保存记忆 → 一并打开长期记忆；关掉它不动长期记忆；关掉长期记忆 → 允许保存记忆跟着关
 * - 保存（含经 API 直接保存）时，没开长期记忆的允许保存记忆一律存成关
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { clampMemory, setMemoryEnabled, setMemoryWrite } from "../shared/agent-memory.ts";
import { AdvancedTab } from "../src/features/agents/editor/AdvancedTab.tsx";
import { draftFromConfig, toSavePayload } from "../src/features/agents/model.ts";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow } from "./helpers/db.ts";

test("共享规则：打开保存记忆一并打开长期记忆；关掉保存记忆不动长期记忆；关掉长期记忆保存记忆跟着关", () => {
  assert.deepEqual(setMemoryWrite({ memoryEnabled: false, memoryWrite: false }, true), { memoryEnabled: true, memoryWrite: true });
  assert.deepEqual(setMemoryWrite({ memoryEnabled: true, memoryWrite: true }, false), { memoryEnabled: true, memoryWrite: false });
  assert.deepEqual(setMemoryEnabled({ memoryEnabled: true, memoryWrite: true }, false), { memoryEnabled: false, memoryWrite: false });
  assert.deepEqual(setMemoryEnabled({ memoryEnabled: false, memoryWrite: false }, true), { memoryEnabled: true, memoryWrite: false });
  assert.deepEqual(clampMemory({ memoryEnabled: false, memoryWrite: true }), { memoryEnabled: false, memoryWrite: false });
  assert.deepEqual(clampMemory({ memoryEnabled: true, memoryWrite: true }), { memoryEnabled: true, memoryWrite: true });
  // 其余字段原样带着（编辑器草稿整份传进来）
  assert.equal(setMemoryWrite({ memoryEnabled: false, memoryWrite: false, name: "A" } as any, true).name, "A");
});

const form = (data: any, update: (p: any) => void = () => {}) => ({ draft: draftFromConfig("A", { prompt: "p", ...data }), shown: {}, set() {}, update, touch() {} }) as any;
const advanced = (f: any, readOnly = false) => renderToStaticMarkup(h(AdvancedTab, { form: f, readOnly, data: { resources: [], settings: {} } as any, agentId: "a", open: new Set(["permissions"] as const), onToggle() {} }));

test("编辑页「高级 · 权限」：长期记忆关着时「允许保存记忆」也能开（不灰掉），说明写着会一并打开长期记忆", () => {
  const html = advanced(form({ memoryEnabled: false, memoryWrite: false }));
  const sw = html.match(/<button[^>]*aria-label="允许保存记忆"[^>]*>/)?.[0] ?? "";
  assert.ok(sw, "找得到开关");
  assert.doesNotMatch(sw, /\sdisabled=""/);
  assert.doesNotMatch(html, /先在「能力」里开启/);
  assert.match(html, /打开时会一并打开「使用长期记忆」/);
  // 老数据（长期记忆关、保存记忆开）读进来就是关：开关与保存结果一致
  const legacy = draftFromConfig("A", { prompt: "p", memoryEnabled: false, memoryWrite: true });
  assert.equal(legacy.memoryWrite, false);
  assert.match(advanced(form({ memoryEnabled: false, memoryWrite: true })), /<button[^>]*aria-checked="false"[^>]*aria-label="允许保存记忆"/);
});

test("编辑页保存：草稿里允许保存记忆开、长期记忆关时存成关（与服务端同一条规则）", () => {
  const d = { ...draftFromConfig("A", { prompt: "p" }), memoryEnabled: false, memoryWrite: true };
  assert.equal(toSavePayload(d, []).data.memoryWrite, false);
  const on = { ...d, ...setMemoryWrite(d, true) };
  assert.deepEqual([toSavePayload(on, []).data.memoryEnabled, toSavePayload(on, []).data.memoryWrite], [true, true]);
});

// ---- 接口：经 API 保存同样的规则
await setupTestDb("agent-memory");
const { handleApi } = await import("../server/api.ts");
const app: Server = createServer((req, res) => void handleApi(req, res));
await new Promise<void>((r) => app.listen(0, "127.0.0.1", r));
const base = "http://127.0.0.1:" + (app.address() as any).port;
after(async () => {
  app.closeAllConnections();
  app.close();
  await teardownTestDb();
});
const { sha } = await import("../server/store");
const ws = "ws_agent_memory";
await seedWorkspace({ workspaceId: ws, userId: "u_mem_owner", name: "MEM" });
await insertRow("auth_sessions", { token: sha("tok_u_mem_owner"), userId: "u_mem_owner", expiresAt: Date.now() + 3600_000 });
const call = async (path: string, method = "GET", body?: unknown) => {
  const r = await fetch(base + "/api" + path, { method, headers: { cookie: "kumi_session=tok_u_mem_owner", "x-workspace-id": ws, "content-type": "application/json", origin: base }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  return { status: r.status, body: (await r.json().catch(() => null)) as any };
};
const agent = (o: Record<string, unknown>) => ({ kind: "agent", name: "记忆助手", data: { prompt: "记住我的偏好。", ...o } });

test("接口保存：没开长期记忆时允许保存记忆存成关；两个都开照存；只给保存记忆时长期记忆按默认开", async () => {
  const off = await call("/resources", "POST", agent({ memoryEnabled: false, memoryWrite: true }));
  assert.equal(off.status, 201, JSON.stringify(off.body));
  assert.deepEqual([off.body.data.memoryEnabled, off.body.data.memoryWrite], [false, false]);
  const both = await call("/resources", "POST", agent({ memoryEnabled: true, memoryWrite: true }));
  assert.deepEqual([both.body.data.memoryEnabled, both.body.data.memoryWrite], [true, true]);
  const only = await call("/resources", "POST", agent({ memoryWrite: true }));
  assert.deepEqual([only.body.data.memoryEnabled, only.body.data.memoryWrite], [true, true]);
  // 修改：关掉长期记忆，保存记忆跟着关；读回来一致
  const put = await call(`/resources/${both.body.id}`, "PUT", agent({ memoryEnabled: false, memoryWrite: true }));
  assert.equal(put.status, 200, JSON.stringify(put.body));
  const got = await call(`/resources/${both.body.id}`);
  assert.deepEqual([got.body.data.memoryEnabled, got.body.data.memoryWrite], [false, false]);
});
