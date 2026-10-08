/**
 * 应用 SDK（studio-sdk.js，spec 2026-10-06 §4.1）的协议行为：用一对假 window 模拟「应用 iframe ↔ Studio 页面」。
 * 真实浏览器里的来源校验见 tests/apps-bridge-browser.test.ts。
 */
import test from "node:test";
import assert from "node:assert/strict";
// @ts-ignore 零依赖 ESM，随模板打包进应用；类型见同目录 studio-sdk.d.ts
import { createStudio, PROTOCOL, StudioError } from "../server/engine/builtin-skills/app-creator/templates/vite-ts/src/studio-sdk.js";

type Listener = (e: { data: any; origin: string; source: any }) => void;
/** 一对假 window：app.postMessage 送到 host 的监听器，反之亦然；origin 由发送方决定。 */
function windowPair(appOrigin = "https://a-1-weekly.apps.example.com", hostOrigin = "https://studio.example.com") {
  const mk = (origin: string) => {
    const listeners: Listener[] = [];
    return {
      origin,
      listeners,
      addEventListener: (_: string, fn: Listener) => listeners.push(fn),
      removeEventListener: (_: string, fn: Listener) => listeners.splice(listeners.indexOf(fn), 1),
      postMessage: (_msg: any, _target: string) => {},
    };
  };
  const app = mk(appOrigin);
  const host = mk(hostOrigin);
  const sent: { to: string; msg: any; targetOrigin: string }[] = [];
  app.postMessage = (msg, targetOrigin) => {
    sent.push({ to: "app", msg, targetOrigin });
    queueMicrotask(() => app.listeners.slice().forEach((l) => l({ data: msg, origin: hostOrigin, source: host })));
  };
  host.postMessage = (msg, targetOrigin) => {
    sent.push({ to: "host", msg, targetOrigin });
    queueMicrotask(() => host.listeners.slice().forEach((l) => l({ data: msg, origin: appOrigin, source: app })));
  };
  return { app, host, sent };
}

/** 一个最小的「宿主」：回 welcome，按能力名应答。 */
function fakeHost(w: ReturnType<typeof windowPair>, answer: (cap: string, args: any, chunk: (c: any) => void) => any) {
  w.host.addEventListener("message", async (e) => {
    const m = e.data;
    if (m?.type === "studio:hello") w.app.postMessage({ type: "studio:welcome", protocol: PROTOCOL, appRef: "res:artifact_1", version: 3 }, e.origin);
    if (m?.type === "studio:request") {
      try {
        const value = await answer(m.capability, m.args, (chunk) => w.app.postMessage({ type: "studio:chunk", id: m.id, chunk }, e.origin));
        w.app.postMessage({ type: "studio:response", id: m.id, ok: true, value }, e.origin);
      } catch (err: any) {
        w.app.postMessage({ type: "studio:response", id: m.id, ok: false, error: { status: err.status ?? 500, message: err.message, ...(err.code ? { code: err.code } : {}) } }, e.origin);
      }
    }
  });
}

test("握手：ready() 拿到协议、appRef、版本；之后的消息只发给握手时的 Studio 源", async () => {
  const w = windowPair();
  fakeHost(w, () => null);
  const studio = createStudio({ self: w.app as any, target: w.host as any });
  const info = await studio.ready();
  assert.deepEqual(info, { protocol: PROTOCOL, appRef: "res:artifact_1", version: 3 });
  await studio.invoke("user.get", {});
  const req = w.sent.find((s) => s.to === "host" && s.msg.type === "studio:request")!;
  assert.equal(req.targetOrigin, "https://studio.example.com");
});

test("请求与响应按 id 配对；并发请求互不串；错误转成 StudioError", async () => {
  const w = windowPair();
  fakeHost(w, async (cap, args) => {
    if (cap === "data.get") return { key: args.key };
    if (cap === "boom") throw Object.assign(new Error("应用没有获得权限"), { status: 403 });
    if (cap === "integrations.call") throw Object.assign(new Error("需要先连接「Sheets」"), { status: 409, code: "integration_not_connected" });
    return null;
  });
  const studio = createStudio({ self: w.app as any, target: w.host as any });
  const [a, b] = await Promise.all([studio.data.user.get("a"), studio.data.shared.get("b")]);
  assert.deepEqual(a, { key: "a" });
  assert.deepEqual(b, { key: "b" });
  await assert.rejects(studio.invoke("boom", {}), (e: any) => e instanceof StudioError && e.status === 403 && /权限/.test(e.message) && e.code === undefined);
  // 错误代码（例如还没连接系统集成）原样带到 StudioError.code
  await assert.rejects(studio.integrations.call("sheets", "read_range", {}), (e: any) => e instanceof StudioError && e.status === 409 && e.code === "integration_not_connected");
});

test("便捷方法映射到能力与参数", async () => {
  const w = windowPair();
  const calls: any[] = [];
  fakeHost(w, (cap, args) => (calls.push([cap, args]), null));
  const studio = createStudio({ self: w.app as any, target: w.host as any });
  await studio.user.get();
  await studio.data.user.set("k", { v: 1 });
  await studio.data.shared.list("p");
  await studio.data.user.delete("k");
  await studio.assets.list();
  await studio.assets.read("artifact_9");
  await studio.assets.save({ name: "x", html: "<p/>" });
  await studio.integrations.call("google-sheets", "read_range", { range: "A1" });
  await studio.integrations.call("google-sheets", "list_sheets");
  assert.deepEqual(calls, [
    ["user.get", {}],
    ["data.set", { scope: "user", key: "k", value: { v: 1 } }],
    ["data.list", { scope: "shared", prefix: "p" }],
    ["data.delete", { scope: "user", key: "k" }],
    ["assets.list", {}],
    ["assets.read", { id: "artifact_9" }],
    ["assets.save", { name: "x", html: "<p/>" }],
    ["integrations.call", { integration: "google-sheets", action: "read_range", input: { range: "A1" } }],
    ["integrations.call", { integration: "google-sheets", action: "list_sheets", input: {} }],
  ]);
});

test("agents.chat：流式片段交给 onDelta / onEvent，返回最终结果", async () => {
  const w = windowPair();
  fakeHost(w, async (cap, args, chunk) => {
    assert.equal(cap, "agents.chat");
    assert.deepEqual(args, { slot: "writer", input: "你好" });
    chunk({ kind: "delta", text: "你" });
    chunk({ kind: "tool", name: "搜索", status: "started" });
    chunk({ kind: "delta", text: "好" });
    return { sessionId: "s1", runId: "r1", status: "completed", text: "你好" };
  });
  const studio = createStudio({ self: w.app as any, target: w.host as any });
  let text = "";
  const events: any[] = [];
  const out = await studio.agents.chat("writer", "你好", { onDelta: (t: string) => (text += t), onEvent: (e: any) => events.push(e) });
  assert.equal(text, "你好");
  assert.equal(events.length, 3);
  assert.equal(out.text, "你好");
});

test("取消：signal 中止后发 studio:cancel，调用以 AbortError 结束", async () => {
  const w = windowPair();
  fakeHost(w, () => new Promise(() => {}));
  const studio = createStudio({ self: w.app as any, target: w.host as any });
  await studio.ready();
  const ac = new AbortController();
  const p = studio.invoke("agents.chat", { slot: "writer", input: "x" }, { signal: ac.signal });
  await new Promise((r) => setTimeout(r, 5));
  ac.abort();
  await assert.rejects(p, (e: any) => e.name === "AbortError");
  assert.ok(w.sent.some((s) => s.msg.type === "studio:cancel"));
});

test("只认目标窗口发来的消息：别的窗口冒充 welcome / response 一律忽略", async () => {
  const w = windowPair();
  const evil = { postMessage() {} };
  const studio = createStudio({ self: w.app as any, target: w.host as any, timeoutMs: 50 });
  const p = studio.ready();
  w.app.listeners.forEach((l) => l({ data: { type: "studio:welcome", protocol: PROTOCOL, appRef: "res:x", version: 1 }, origin: "https://evil.example", source: evil }));
  await assert.rejects(p, (e: any) => /Studio/.test(e.message));
});

test("协议版本不符给出明确错误；不在 Studio 里（没有宿主应答）超时报错", async () => {
  const w = windowPair();
  w.host.addEventListener("message", (e) => {
    if (e.data?.type === "studio:hello") w.app.postMessage({ type: "studio:welcome", protocol: 99, appRef: "res:x", version: 1 }, e.origin);
  });
  await assert.rejects(createStudio({ self: w.app as any, target: w.host as any }).ready(), /协议/);
  const lonely = windowPair();
  await assert.rejects(createStudio({ self: lonely.app as any, target: lonely.host as any, timeoutMs: 30 }).ready(), /Studio/);
});
