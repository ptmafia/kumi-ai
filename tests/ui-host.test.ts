/**
 * MCP Apps 宿主（交互卡片 §5.1，src/features/ui-host/host.ts）：JSON-RPC 2.0 over postMessage。用假 window + 假 iframe 测协议行为；
 * 真实浏览器里的跨源与官方 SDK 一致性见 tests/ui-host-browser.test.ts。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createUiHost, type UiHostOptions } from "../src/features/ui-host/host.ts";
import { PROTOCOL_VERSION } from "../src/features/ui-host/schema.ts";

const APP = "https://a-1-weekly.apps.example.com";

function setup(o: Partial<UiHostOptions> = {}) {
  const listeners: ((e: any) => void)[] = [];
  const win = { addEventListener: (_: string, f: any) => listeners.push(f), removeEventListener: (_: string, f: any) => listeners.splice(listeners.indexOf(f), 1) };
  const toApp: { msg: any; origin: string }[] = [];
  const frameWin = { postMessage: (msg: any, origin: string) => toApp.push({ msg, origin }) };
  let clock = 1_000_000;
  const host = createUiHost({
    win,
    frameWindow: () => frameWin,
    origin: APP,
    view: "inline",
    context: () => ({ theme: "light", locale: "zh-CN", containerDimensions: { maxHeight: 560, width: 720 } }),
    app: { appRef: "res:artifact_1", appVersion: 3, scopes: ["data.user"] },
    handlers: {},
    now: () => clock,
    ...o,
  });
  const fromApp = (data: any, origin = APP, source: any = frameWin) => listeners.forEach((l) => l({ data, origin, source }));
  const flush = () => new Promise((r) => setTimeout(r, 0));
  const responses = () => toApp.map((m) => m.msg).filter((m) => m.id !== undefined && !m.method);
  const response = (id: any) => responses().find((m) => m.id === id);
  const notes = (method: string) => toApp.map((m) => m.msg).filter((m) => m.method === method);
  const init = async (id: any = 0) => {
    fromApp({ jsonrpc: "2.0", id, method: "ui/initialize", params: { protocolVersion: PROTOCOL_VERSION, appInfo: { name: "t", version: "1" }, appCapabilities: {} } });
    await flush();
    fromApp({ jsonrpc: "2.0", method: "ui/notifications/initialized", params: {} });
    await flush();
  };
  return { host, toApp, fromApp, flush, response, responses, notes, init, listeners, tick: (ms: number) => (clock += ms) };
}

test("握手：ui/initialize 回协议版本、hostInfo、能力（按 handler）、hostContext；Kumi 应用带 ai.kumi/app 扩展；只发给应用的源", async () => {
  const s = setup({ handlers: { callTool: async () => ({ content: [] }), openLink: async () => {}, message: async () => {} } });
  s.fromApp({ jsonrpc: "2.0", id: 1, method: "ui/initialize", params: { protocolVersion: PROTOCOL_VERSION, appInfo: { name: "t", version: "1" }, appCapabilities: {} } });
  await s.flush();
  const r = s.response(1);
  assert.equal(r.jsonrpc, "2.0");
  assert.equal(r.result.protocolVersion, "2026-01-26");
  assert.equal(r.result.hostInfo.name, "Kumi");
  assert.deepEqual(r.result.hostCapabilities.serverTools, {});
  assert.deepEqual(r.result.hostCapabilities.openLinks, {});
  assert.deepEqual(r.result.hostCapabilities.message, { text: {} });
  assert.equal(r.result.hostCapabilities.updateModelContext, undefined, "没给 handler 就不声明");
  assert.deepEqual(r.result.hostCapabilities.extensions["ai.kumi/app"], { version: 2, appRef: "res:artifact_1", appVersion: 3, scopes: ["data.user"], view: "inline" });
  assert.equal(r.result.hostContext.displayMode, "inline");
  assert.equal(r.result.hostContext.platform, "web");
  assert.equal(r.result.hostContext.locale, "zh-CN");
  assert.ok(s.toApp.every((m) => m.origin === APP));
  // 外部 MCP 界面（没有 app）：没有 Kumi 扩展
  const ext = setup({ app: undefined });
  await ext.init(5);
  assert.equal(ext.response(5).result.hostCapabilities.extensions, undefined);
});

test("显示模式按协议取值：内联 inline、侧边与应用页 fullscreen（Kumi 自己的 view 在扩展里）", async () => {
  const side = setup({ view: "side", handlers: { requestDisplayMode: async (m) => m } });
  await side.init(1);
  assert.equal(side.response(1).result.hostContext.displayMode, "fullscreen");
  assert.deepEqual(side.response(1).result.hostContext.availableDisplayModes, ["inline", "fullscreen"]);
  const page = setup({ view: "page" });
  await page.init(1);
  assert.equal(page.response(1).result.hostContext.displayMode, "fullscreen");
  assert.deepEqual(page.response(1).result.hostContext.availableDisplayModes, ["fullscreen"]);
});

test("来源：别的源、别的 window 发来的消息一律忽略；握手前的请求 -32002；未知方法 -32601；参数不对 -32602", async () => {
  const s = setup({ handlers: { callTool: async () => ({ content: [] }) } });
  s.fromApp({ jsonrpc: "2.0", id: 1, method: "ui/initialize", params: { protocolVersion: PROTOCOL_VERSION, appInfo: { name: "x", version: "1" }, appCapabilities: {} } }, "https://evil.example");
  s.fromApp({ jsonrpc: "2.0", id: 2, method: "ui/initialize", params: { protocolVersion: PROTOCOL_VERSION, appInfo: { name: "x", version: "1" }, appCapabilities: {} } }, APP, { postMessage() {} });
  s.fromApp("not json-rpc");
  await s.flush();
  assert.equal(s.toApp.length, 0);
  s.fromApp({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "a", arguments: {} } });
  await s.flush();
  assert.equal(s.response(3).error.code, -32002);
  await s.init(4);
  s.fromApp({ jsonrpc: "2.0", id: 5, method: "nope/method", params: {} });
  s.fromApp({ jsonrpc: "2.0", id: 6, method: "tools/call", params: { arguments: {} } });
  s.fromApp({ jsonrpc: "2.0", id: 7, method: "ui/message", params: { role: "user", content: [{ type: "text", text: "hi" }] } });
  s.fromApp({ jsonrpc: "2.0", id: 8, method: "ping" });
  await s.flush();
  assert.equal(s.response(5).error.code, -32601);
  assert.equal(s.response(6).error.code, -32602);
  assert.equal(s.response(7).error.code, -32601, "没给 message handler（例如应用页）就是不支持");
  assert.deepEqual(s.response(8).result, {});
});

test("tools/call、ui/message、update-model-context、open-link、request-display-mode、size-changed 交给 handler；handler 抛错转成 JSON-RPC 错误", async () => {
  const seen: any[] = [];
  const s = setup({
    handlers: {
      callTool: async (name, args) => (seen.push(["call", name, args]), { content: [{ type: "text", text: "ok" }], structuredContent: { n: 1 } }),
      message: async (p) => void seen.push(["message", p.content[0].text]),
      updateModelContext: async (p) => void seen.push(["context", p]),
      openLink: async (url) => void seen.push(["link", url]),
      requestDisplayMode: async (mode) => (seen.push(["mode", mode]), "fullscreen"),
      sizeChanged: (d) => void seen.push(["size", d]),
      readResource: async () => {
        throw Object.assign(new Error("只能读本应用的界面"), { status: 403 });
      },
    },
  });
  await s.init();
  s.fromApp({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "plan", arguments: { total: 5 } } });
  s.fromApp({ jsonrpc: "2.0", id: 2, method: "ui/message", params: { role: "user", content: [{ type: "text", text: "用方案 B" }] } });
  s.fromApp({ jsonrpc: "2.0", id: 3, method: "ui/update-model-context", params: { structuredContent: { selected: "B" } } });
  s.fromApp({ jsonrpc: "2.0", id: 4, method: "ui/open-link", params: { url: "https://example.com/x" } });
  s.fromApp({ jsonrpc: "2.0", id: 5, method: "ui/request-display-mode", params: { mode: "fullscreen" } });
  s.fromApp({ jsonrpc: "2.0", method: "ui/notifications/size-changed", params: { height: 333 } });
  s.fromApp({ jsonrpc: "2.0", id: 6, method: "resources/read", params: { uri: "ui://other" } });
  await s.flush();
  await s.flush();
  assert.deepEqual(s.response(1).result, { content: [{ type: "text", text: "ok" }], structuredContent: { n: 1 } });
  assert.deepEqual(s.response(2).result, {});
  assert.deepEqual(s.response(5).result, { mode: "fullscreen" });
  assert.equal(s.response(6).error.code, -32000);
  assert.equal(s.response(6).error.message, "只能读本应用的界面");
  assert.equal(s.response(6).error.data.status, 403);
  assert.deepEqual(seen, [
    ["call", "plan", { total: 5 }],
    ["message", "用方案 B"],
    ["context", { structuredContent: { selected: "B" } }],
    ["link", "https://example.com/x"],
    ["mode", "fullscreen"],
    ["size", { height: 333 }],
  ]);
});

test("kumi/invoke：流式片段用 kumi/notifications/chunk 推，结束回响应；错误带 status / code；notifications/cancelled 中止；外部界面不可用", async () => {
  let aborted = false;
  const s = setup({
    handlers: {
      invoke: async (cap, args, onChunk, signal) => {
        if (cap === "agents.chat") {
          onChunk({ kind: "delta", text: "你" });
          onChunk({ kind: "delta", text: "好" });
          return { text: "你好" };
        }
        if (cap === "slow") return new Promise((_r, reject) => signal.addEventListener("abort", () => ((aborted = true), reject(new Error("aborted")))));
        throw Object.assign(new Error("需要先连接「Sheets」"), { status: 409, code: "integration_not_connected" });
      },
    },
  });
  await s.init();
  s.fromApp({ jsonrpc: "2.0", id: "c1", method: "kumi/invoke", params: { capability: "agents.chat", args: { slot: "w", input: "hi" } } });
  s.fromApp({ jsonrpc: "2.0", id: "c2", method: "kumi/invoke", params: { capability: "integrations.call", args: {} } });
  s.fromApp({ jsonrpc: "2.0", id: "c3", method: "kumi/invoke", params: { capability: "slow", args: {} } });
  await s.flush();
  s.fromApp({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: "c3", reason: "user" } });
  await s.flush();
  assert.deepEqual(s.notes("kumi/notifications/chunk").map((n) => n.params), [
    { requestId: "c1", chunk: { kind: "delta", text: "你" } },
    { requestId: "c1", chunk: { kind: "delta", text: "好" } },
  ]);
  assert.deepEqual(s.response("c1").result, { text: "你好" });
  assert.deepEqual(s.response("c2").error, { code: -32000, message: "需要先连接「Sheets」", data: { status: 409, code: "integration_not_connected" } });
  assert.equal(aborted, true);
  assert.equal(s.response("c3"), undefined, "取消的请求不再回响应");

  const mcp = setup({ app: undefined, handlers: { invoke: async () => "x" } });
  await mcp.init();
  mcp.fromApp({ jsonrpc: "2.0", id: 9, method: "kumi/invoke", params: { capability: "user.get", args: {} } });
  await mcp.flush();
  assert.equal(mcp.response(9).error.code, -32601, "外部 MCP 界面调不了 kumi/invoke");
});

test("工具输入 / 结果：握手完成前排队，initialized 之后按顺序推；host-context-changed；取消", async () => {
  const s = setup();
  s.host.sendToolInput({ total: 5 });
  s.host.sendToolResult({ content: [{ type: "text", text: "摘要" }], structuredContent: { rows: [1] } });
  await s.flush();
  assert.equal(s.notes("ui/notifications/tool-input").length, 0);
  await s.init();
  assert.deepEqual(s.notes("ui/notifications/tool-input")[0].params, { arguments: { total: 5 } });
  assert.deepEqual(s.notes("ui/notifications/tool-result")[0].params, { content: [{ type: "text", text: "摘要" }], structuredContent: { rows: [1] } });
  s.host.setContext({ theme: "dark" });
  s.host.sendToolCancelled("用户停止了运行");
  assert.deepEqual(s.notes("ui/notifications/host-context-changed")[0].params, { theme: "dark" });
  assert.deepEqual(s.notes("ui/notifications/tool-cancelled")[0].params, { reason: "用户停止了运行" });
});

test("每个视图每分钟最多 120 个请求，超出 -32003；过一分钟恢复", async () => {
  const s = setup();
  await s.init();
  // 握手的 ui/initialize 也算一个请求：再发 119 个都能处理，第 120 个超限
  for (let i = 0; i < 120; i++) s.fromApp({ jsonrpc: "2.0", id: `p${i}`, method: "ping" });
  await s.flush();
  assert.deepEqual(s.response("p118").result, {});
  assert.equal(s.response("p119").error.code, -32003);
  s.tick(61_000);
  s.fromApp({ jsonrpc: "2.0", id: "later", method: "ping" });
  await s.flush();
  assert.deepEqual(s.response("later").result, {});
});

test("卸载前 teardown：发 ui/resource-teardown 等应答，最多 500 ms；dispose 后不再处理消息", async () => {
  const s = setup();
  await s.init();
  const t0 = Date.now();
  const done = s.host.teardown(500);
  await s.flush();
  const req = s.toApp.map((m) => m.msg).find((m) => m.method === "ui/resource-teardown");
  assert.ok(req && req.id !== undefined);
  s.fromApp({ jsonrpc: "2.0", id: req.id, result: {} });
  await done;
  assert.ok(Date.now() - t0 < 400, "收到应答就结束");
  const silent = setup();
  await silent.init();
  const t1 = Date.now();
  await silent.host.teardown(150);
  assert.ok(Date.now() - t1 >= 140, "没有应答时等到超时");
  s.host.dispose();
  assert.equal(s.listeners.length, 0);
});

test("外部 MCP 界面：沙箱代理就绪（sandbox-proxy-ready，握手前也认）后宿主发 sandbox-resource-ready（HTML 与 CSP），只发一次；没有 Kumi 扩展", async () => {
  const s = setup({ app: undefined, sandbox: { html: "<p>hi</p>", csp: "default-src 'none'" } });
  s.fromApp({ jsonrpc: "2.0", method: "ui/notifications/sandbox-proxy-ready", params: {} });
  s.fromApp({ jsonrpc: "2.0", method: "ui/notifications/sandbox-proxy-ready", params: {} });
  await s.flush();
  assert.deepEqual(s.notes("ui/notifications/sandbox-resource-ready").map((n) => n.params), [{ html: "<p>hi</p>", csp: "default-src 'none'" }]);
});
