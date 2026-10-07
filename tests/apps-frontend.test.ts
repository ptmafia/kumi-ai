/** 应用的前端纯逻辑：目录分组、授权判断、宿主桥（spec 2026-10-06 §3 / §4.1 / §6）。 */
import test from "node:test";
import assert from "node:assert/strict";
import { appsForTab, needsConsent, APP_TAB_LABEL } from "../src/features/apps/model.ts";
import { createHostBridge } from "../src/features/apps/bridge.ts";

const summary = (o: any) => ({ ref: "res:a", source: "workspace", name: "A", description: "", url: "https://a.example/", ownerId: "u1", ownerName: "u1", version: 1, visibility: "private", installs: 0, installed: false, pinned: false, mine: false, available: true, ...o });

test("目录分组：推荐 = 别人分享的；我的 = 我创建的；已安装", () => {
  const list = [
    summary({ ref: "res:mine", mine: true, visibility: "workspace", installed: true }),
    summary({ ref: "res:shared", visibility: "workspace" }),
    summary({ ref: "res:gone", visibility: "private", installed: true, available: false }),
  ];
  assert.deepEqual(appsForTab(list as any, "discover").map((x) => x.ref), ["res:shared"]);
  assert.deepEqual(appsForTab(list as any, "mine").map((x) => x.ref), ["res:mine"]);
  assert.deepEqual(appsForTab(list as any, "installed").map((x) => x.ref), ["res:mine", "res:gone"]);
  assert.equal(APP_TAB_LABEL.discover, "推荐");
});

test("needsConsent：没装、有待确认权限、或插槽没绑定时要先过授权页", () => {
  const install = { installed: true, pinned: true, position: 0, grantedScopes: [], pendingScopes: [], agentBindings: {}, unboundSlots: [] };
  assert.equal(needsConsent({ install } as any), false);
  assert.equal(needsConsent({ install: { ...install, installed: false } } as any), true);
  assert.equal(needsConsent({ install: { ...install, pendingScopes: ["data.user"] } } as any), true);
  assert.equal(needsConsent({ install: { ...install, unboundSlots: ["writer"] } } as any), true);
});

// ---- 宿主桥：假 window + 假 iframe ----
function setup(o: { invoke?: (cap: string, args: any, onChunk: (c: any) => void, signal: AbortSignal) => Promise<any> } = {}) {
  const listeners: ((e: any) => void)[] = [];
  const win = { addEventListener: (_: string, f: any) => listeners.push(f), removeEventListener: (_: string, f: any) => listeners.splice(listeners.indexOf(f), 1) };
  const toApp: { msg: any; origin: string }[] = [];
  const frameWin = { postMessage: (msg: any, origin: string) => toApp.push({ msg, origin }) };
  const approvals: any[] = [];
  const calls: any[] = [];
  const dispose = createHostBridge({
    win,
    frameWindow: () => frameWin,
    appOrigin: "https://a-1-weekly.apps.example.com",
    welcome: { appRef: "res:artifact_1", version: 2 },
    invoke: o.invoke ?? (async (cap, args) => (calls.push([cap, args]), { ok: cap })),
    onApproval: (c) => approvals.push(c),
  });
  const fromApp = (data: any, origin = "https://a-1-weekly.apps.example.com", source: any = frameWin) => listeners.forEach((l) => l({ data, origin, source }));
  const flush = () => new Promise((r) => setTimeout(r, 0));
  return { toApp, fromApp, flush, approvals, calls, dispose, listeners };
}

test("握手：hello → welcome（协议、appRef、版本），只发给应用的源", async () => {
  const b = setup();
  b.fromApp({ type: "studio:hello", protocol: 1 });
  await b.flush();
  assert.deepEqual(b.toApp, [{ msg: { type: "studio:welcome", protocol: 1, appRef: "res:artifact_1", version: 2 }, origin: "https://a-1-weekly.apps.example.com" }]);
});

test("伪造来源一律忽略：别的窗口、别的源", async () => {
  const b = setup();
  b.fromApp({ type: "studio:hello", protocol: 1 }, "https://evil.example");
  b.fromApp({ type: "studio:hello", protocol: 1 }, "https://a-1-weekly.apps.example.com", { postMessage() {} });
  b.fromApp({ type: "studio:hello", protocol: 1 });
  b.fromApp({ type: "studio:request", id: "r1", capability: "user.get", args: {} }, "https://evil.example");
  await b.flush();
  assert.equal(b.toApp.length, 1, "只有真应用的 hello 得到回应");
  assert.equal(b.calls.length, 0);
});

test("握手前的请求被拒；握手后请求转发给 invoke，响应按 id 回", async () => {
  const b = setup();
  b.fromApp({ type: "studio:request", id: "r0", capability: "user.get", args: {} });
  await b.flush();
  assert.equal(b.toApp[0].msg.ok, false);
  b.fromApp({ type: "studio:hello", protocol: 1 });
  b.fromApp({ type: "studio:request", id: "r1", capability: "data.get", args: { scope: "user", key: "k" } });
  await b.flush();
  await b.flush();
  assert.deepEqual(b.calls, [["data.get", { scope: "user", key: "k" }]]);
  assert.deepEqual(b.toApp.at(-1)!.msg, { type: "studio:response", id: "r1", ok: true, value: { ok: "data.get" } });
});

test("流式片段转发；approval_pending 交给宿主弹确认且仍转发给应用；错误带 status（有错误代码时带上 code）", async () => {
  const b = setup({
    invoke: async (cap, _args, onChunk) => {
      if (cap === "boom") throw Object.assign(new Error("应用没有获得权限"), { status: 403 });
      if (cap === "integrations.call") throw Object.assign(new Error("需要先连接「Sheets」"), { status: 409, code: "integration_not_connected" });
      onChunk({ kind: "delta", text: "你" });
      onChunk({ kind: "approval_pending", actionId: "act1", name: "发送邮件" });
      return { status: "completed" };
    },
  });
  b.fromApp({ type: "studio:hello", protocol: 1 });
  b.fromApp({ type: "studio:request", id: "r1", capability: "agents.chat", args: {} });
  b.fromApp({ type: "studio:request", id: "r2", capability: "boom", args: {} });
  b.fromApp({ type: "studio:request", id: "r3", capability: "integrations.call", args: {} });
  await new Promise((r) => setTimeout(r, 5));
  const msgs = b.toApp.map((x) => x.msg);
  assert.ok(msgs.some((m) => m.type === "studio:chunk" && m.id === "r1" && m.chunk.kind === "delta"));
  assert.ok(msgs.some((m) => m.type === "studio:chunk" && m.chunk?.kind === "approval_pending"));
  assert.deepEqual(b.approvals, [{ kind: "approval_pending", actionId: "act1", name: "发送邮件" }]);
  assert.deepEqual(msgs.find((m) => m.id === "r2"), { type: "studio:response", id: "r2", ok: false, error: { status: 403, message: "应用没有获得权限" } });
  assert.deepEqual(msgs.find((m) => m.id === "r3"), { type: "studio:response", id: "r3", ok: false, error: { status: 409, message: "需要先连接「Sheets」", code: "integration_not_connected" } });
});

test("cancel 中止对应请求；dispose 后不再处理消息", async () => {
  let aborted = false;
  const b = setup({ invoke: (_c, _a, _o, signal) => new Promise((_r, reject) => signal.addEventListener("abort", () => ((aborted = true), reject(new Error("aborted"))))) });
  b.fromApp({ type: "studio:hello", protocol: 1 });
  b.fromApp({ type: "studio:request", id: "r1", capability: "agents.chat", args: {} });
  b.fromApp({ type: "studio:cancel", id: "r1" });
  await b.flush();
  assert.equal(aborted, true);
  b.dispose();
  assert.equal(b.listeners.length, 0);
});
