/**
 * 应用 SDK v2（kumi-sdk.js，交互卡片 §5.2）：界面端的 MCP Apps 实现。用一对假 window 把 SDK 接到真正的宿主（src/features/ui-host/host.ts），
 * 现有接口不变（ready / user / data / assets / agents.chat / integrations.call / invoke / KumiError），新增工具界面与会话用的接口。
 * 真实浏览器里的来源校验与官方 SDK 一致性见 tests/ui-host-browser.test.ts。
 */
import test from "node:test";
import assert from "node:assert/strict";
// @ts-ignore 零依赖 ESM，随模板打包进应用；类型见同目录 kumi-sdk.d.ts
import { createKumi, PROTOCOL, KumiError } from "../server/engine/builtin-skills/app-creator/templates/vite-ts/src/kumi-sdk.js";
import { createUiHost, type UiHostHandlers, type UiHostOptions } from "../src/features/ui-host/host.ts";

type Listener = (e: { data: any; origin: string; source: any }) => void;
const APP = "https://a-1-weekly.apps.example.com";
const HOST = "https://kumi.example.com";

/** 一对假 window：app.postMessage 送到 app 的监听器（来源是 host），host.postMessage 送到 host 的监听器（来源是 app）。 */
function windowPair() {
  const mk = () => {
    const listeners: Listener[] = [];
    return {
      listeners,
      addEventListener: (_: string, fn: Listener) => listeners.push(fn),
      removeEventListener: (_: string, fn: Listener) => listeners.splice(listeners.indexOf(fn), 1),
      postMessage: (_msg: any, _target: string) => {},
    };
  };
  const app = mk();
  const host = mk();
  const sent: { to: string; msg: any; targetOrigin: string }[] = [];
  app.postMessage = (msg, targetOrigin) => {
    sent.push({ to: "app", msg, targetOrigin });
    queueMicrotask(() => app.listeners.slice().forEach((l) => l({ data: msg, origin: HOST, source: host })));
  };
  host.postMessage = (msg, targetOrigin) => {
    sent.push({ to: "host", msg, targetOrigin });
    queueMicrotask(() => host.listeners.slice().forEach((l) => l({ data: msg, origin: APP, source: app })));
  };
  return { app, host, sent };
}

function connect(handlers: UiHostHandlers = {}, o: Partial<UiHostOptions> = {}) {
  const w = windowPair();
  const host = createUiHost({
    win: w.host,
    frameWindow: () => w.app,
    origin: APP,
    view: "inline",
    context: () => ({ theme: "light", locale: "zh-CN" }),
    app: { appRef: "res:artifact_1", appVersion: 3, scopes: ["data.user"] },
    handlers,
    ...o,
  });
  const kumi = createKumi({ self: w.app as any, target: w.host as any, timeoutMs: 500 });
  return { w, host, kumi };
}
const tick = () => new Promise((r) => setTimeout(r, 5));

test("握手：ready() 走 ui/initialize + initialized，返回协议、appRef、版本；之后的消息只发给握手时的 Kumi 源；host 有显示模式与主题", async () => {
  const { w, kumi } = connect();
  const info = await kumi.ready();
  assert.deepEqual(info, { protocol: PROTOCOL, appRef: "res:artifact_1", version: 3 });
  assert.equal(PROTOCOL, "2026-01-26");
  assert.equal(kumi.host.displayMode, "inline");
  assert.equal(kumi.host.view, "inline");
  assert.equal(kumi.host.theme, "light");
  assert.equal(kumi.host.locale, "zh-CN");
  const init = w.sent.find((s) => s.to === "host" && s.msg.method === "ui/initialize")!;
  assert.equal(init.targetOrigin, "*", "握手前不知道 Kumi 的源");
  assert.ok(w.sent.some((s) => s.to === "host" && s.msg.method === "ui/notifications/initialized"));
  await kumi.invoke("user.get", {}).catch(() => {});
  const later = w.sent.filter((s) => s.to === "host" && s.msg.method === "kumi/invoke");
  assert.equal(later[0].targetOrigin, HOST);
});

test("请求与响应按 id 配对；并发请求互不串；错误转成 KumiError（status、code）", async () => {
  const { kumi } = connect({
    invoke: async (cap, args: any) => {
      if (cap === "data.get") return { key: args.key };
      if (cap === "boom") throw Object.assign(new Error("应用没有获得权限"), { status: 403 });
      if (cap === "integrations.call") throw Object.assign(new Error("需要先连接「Sheets」"), { status: 409, code: "integration_not_connected" });
      return null;
    },
  });
  const [a, b] = await Promise.all([kumi.data.user.get("a"), kumi.data.shared.get("b")]);
  assert.deepEqual(a, { key: "a" });
  assert.deepEqual(b, { key: "b" });
  await assert.rejects(kumi.invoke("boom", {}), (e: any) => e instanceof KumiError && e.status === 403 && /权限/.test(e.message) && e.code === undefined);
  await assert.rejects(kumi.integrations.call("sheets", "read_range", {}), (e: any) => e instanceof KumiError && e.status === 409 && e.code === "integration_not_connected");
});

test("便捷方法映射到能力与参数（接口不变）", async () => {
  const calls: any[] = [];
  const { kumi } = connect({ invoke: async (cap, args) => (calls.push([cap, args]), null) });
  await kumi.user.get();
  await kumi.data.user.set("k", { v: 1 });
  await kumi.data.shared.list("p");
  await kumi.data.user.delete("k");
  await kumi.assets.list();
  await kumi.assets.read("artifact_9");
  await kumi.assets.save({ name: "x", html: "<p/>" });
  await kumi.integrations.call("google-sheets", "read_range", { range: "A1" });
  await kumi.integrations.call("google-sheets", "list_sheets");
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

test("kumi.ontology（P1 N8）：describe / query / metric / resolve / action 映射到能力；sourceLabel 取结果里的出处", async () => {
  const calls: any[] = [];
  const { kumi } = connect({ invoke: async (cap, args) => (calls.push([cap, args]), cap === "ontology.metric" ? { source: "ROAS · 平台口径 v1 · 实时 · 只含 Meta", total: { value: 2 } } : null) });
  await kumi.ontology.describe();
  await kumi.ontology.describe({ metric: "roas" });
  await kumi.ontology.query("campaign", { where: { status: "ACTIVE" }, segment: "high_potential", mine: true, limit: 20 });
  const m = await kumi.ontology.metric("platform_roas", { period: "last_7_days", groupBy: ["date"], grain: "week", mine: true });
  await kumi.ontology.resolve("双 11", { type: "marketing_initiative" });
  await kumi.ontology.action("pause_campaign", { object: "o_1", params: { reason: "x" } });
  assert.deepEqual(calls, [
    ["ontology.describe", {}],
    ["ontology.describe", { metric: "roas" }],
    ["ontology.query", { type: "campaign", where: { status: "ACTIVE" }, segment: "high_potential", mine: true, limit: 20 }],
    ["ontology.metric", { metric: "platform_roas", period: "last_7_days", groupBy: ["date"], grain: "week", mine: true }],
    ["ontology.resolve", { text: "双 11", type: "marketing_initiative" }],
    ["ontology.action", { name: "pause_campaign", object: "o_1", params: { reason: "x" } }],
  ]);
  assert.equal(kumi.ontology.sourceLabel(m), "ROAS · 平台口径 v1 · 实时 · 只含 Meta");
  assert.equal(kumi.ontology.sourceLabel(null), "");
});

test("agents.chat：流式片段交给 onDelta / onEvent，返回最终结果", async () => {
  const { kumi } = connect({
    invoke: async (cap, args, chunk) => {
      assert.equal(cap, "agents.chat");
      assert.deepEqual(args, { slot: "writer", input: "你好" });
      chunk({ kind: "delta", text: "你" });
      chunk({ kind: "tool", name: "搜索", status: "started" });
      chunk({ kind: "delta", text: "好" });
      return { sessionId: "s1", runId: "r1", status: "completed", text: "你好" };
    },
  });
  let text = "";
  const events: any[] = [];
  const out = await kumi.agents.chat("writer", "你好", { onDelta: (t: string) => (text += t), onEvent: (e: any) => events.push(e) });
  assert.equal(text, "你好");
  assert.equal(events.length, 3);
  assert.equal(out.text, "你好");
});

test("取消：signal 中止后发 notifications/cancelled，宿主中止对应请求，调用以 AbortError 结束", async () => {
  let aborted = false;
  const { w, kumi } = connect({ invoke: (_c, _a, _o, signal) => new Promise((_r, reject) => signal.addEventListener("abort", () => ((aborted = true), reject(new Error("x"))))) });
  await kumi.ready();
  const ac = new AbortController();
  const p = kumi.invoke("agents.chat", { slot: "writer", input: "x" }, { signal: ac.signal });
  await tick();
  ac.abort();
  await assert.rejects(p, (e: any) => e.name === "AbortError");
  await tick();
  assert.ok(w.sent.some((s) => s.msg.method === "notifications/cancelled"));
  assert.equal(aborted, true);
});

test("工具界面：toolInput()、onToolResult（之前到的结果也能拿到）、onToolCancelled、onHostContextChanged", async () => {
  const { host, kumi } = connect();
  host.sendToolInput({ total: 5 });
  host.sendToolResult({ content: [{ type: "text", text: "摘要" }], structuredContent: { rows: [1] } });
  await kumi.ready();
  assert.deepEqual(await kumi.toolInput(), { total: 5 });
  await tick();
  const results: any[] = [];
  kumi.onToolResult((r: any) => results.push(r));
  assert.deepEqual(results, [{ content: [{ type: "text", text: "摘要" }], structuredContent: { rows: [1] } }]);
  const changes: any[] = [];
  kumi.onHostContextChanged((c: any) => changes.push(c));
  host.setContext({ theme: "dark" });
  const cancelled: any[] = [];
  kumi.onToolCancelled((r: any) => cancelled.push(r));
  host.sendToolCancelled("停止了");
  await tick();
  assert.equal(kumi.host.theme, "dark");
  assert.deepEqual(changes, [{ theme: "dark" }]);
  assert.deepEqual(cancelled, ["停止了"]);
});

test("callTool / sendMessage / updateModelContext / openLink / requestDisplayMode 发对应请求；宿主不支持时报错", async () => {
  const seen: any[] = [];
  const { kumi } = connect({
    callTool: async (name, args) => (seen.push(["call", name, args]), { content: [{ type: "text", text: "ok" }], structuredContent: { n: 1 } }),
    message: async (p) => void seen.push(["message", p.content]),
    updateModelContext: async (p) => void seen.push(["context", p]),
    openLink: async (url) => void seen.push(["link", url]),
    requestDisplayMode: async (mode) => (seen.push(["mode", mode]), mode),
  });
  await kumi.ready();
  assert.deepEqual(await kumi.callTool("plan", { total: 5 }), { content: [{ type: "text", text: "ok" }], structuredContent: { n: 1 } });
  await kumi.sendMessage("用方案 B");
  await kumi.updateModelContext("选中了方案 B");
  await kumi.updateModelContext({ selected: "B" });
  await kumi.openLink("https://example.com/");
  assert.equal(await kumi.requestDisplayMode("side"), "side");
  assert.deepEqual(seen, [
    ["call", "plan", { total: 5 }],
    ["message", [{ type: "text", text: "用方案 B" }]],
    ["context", { content: [{ type: "text", text: "选中了方案 B" }] }],
    ["context", { structuredContent: { selected: "B" } }],
    ["link", "https://example.com/"],
    ["mode", "fullscreen"],
  ]);
  // 应用页没有会话：没有 ui/message
  const page = connect({}, { view: "page" });
  await page.kumi.ready();
  await assert.rejects(page.kumi.sendMessage("x"), (e: any) => e instanceof KumiError && e.status === 501);
});

test("onTeardown：宿主卸载前通知，等回调（存草稿）完成再应答", async () => {
  const { host, kumi } = connect();
  await kumi.ready();
  await tick();
  let saved = false;
  kumi.onTeardown(async () => {
    await tick();
    saved = true;
  });
  await host.teardown(500);
  assert.equal(saved, true);
});

test("只认目标窗口发来的消息：别的窗口冒充应答一律忽略；不在 Kumi 里超时报错；协议不符给出明确错误", async () => {
  const w = windowPair();
  const kumi = createKumi({ self: w.app as any, target: w.host as any, timeoutMs: 50 });
  const p = kumi.ready();
  const req = w.sent.find((s) => s.msg.method === "ui/initialize")!;
  w.app.listeners.forEach((l) => l({ data: { jsonrpc: "2.0", id: req.msg.id, result: { protocolVersion: PROTOCOL, hostInfo: { name: "x" }, hostCapabilities: {}, hostContext: {} } }, origin: "https://evil.example", source: { postMessage() {} } }));
  await assert.rejects(p, (e: any) => /Kumi/.test(e.message));

  const old = windowPair();
  old.host.addEventListener("message", (e: any) => {
    if (e.data?.method === "ui/initialize") old.app.postMessage({ jsonrpc: "2.0", id: e.data.id, result: { protocolVersion: "2025-01-01", hostInfo: { name: "Kumi" }, hostCapabilities: {}, hostContext: {} } }, e.origin);
  });
  await assert.rejects(createKumi({ self: old.app as any, target: old.host as any }).ready(), /协议是 2025-01-01，这个应用的 SDK 是 2026-01-26，请更新 kumi-sdk\.js/);
});

test("同一页面里有两个 SDK 实例（默认的 kumi 与自己建的）：只有握手过的那个应答宿主的请求", async () => {
  const w = windowPair();
  const host = createUiHost({ win: w.host, frameWindow: () => w.app, origin: APP, view: "inline", context: () => ({}), handlers: {} });
  createKumi({ self: w.app as any, target: w.host as any }); // 没握手的实例
  const kumi = createKumi({ self: w.app as any, target: w.host as any });
  await kumi.ready();
  await tick();
  let saved = false;
  kumi.onTeardown(async () => {
    await tick();
    saved = true;
  });
  await host.teardown(500);
  assert.equal(saved, true);
});


/** 最小的假 DOM：够 pageHeader 用（createElement / append / setAttribute / querySelectorAll） */
function fakeDoc() {
  const all: any[] = [];
  const el = (tag: string): any => {
    const node: any = {
      tagName: tag.toUpperCase(),
      className: "",
      textContent: "",
      hidden: false,
      attrs: {} as Record<string, string>,
      children: [] as any[],
      append: (...c: any[]) => node.children.push(...c),
      setAttribute: (k: string, v: string) => (node.attrs[k] = v),
    };
    all.push(node);
    return node;
  };
  return { createElement: el, querySelectorAll: (sel: string) => (sel === "[data-kumi-app-badge]" ? all.filter((n) => "data-kumi-app-badge" in n.attrs) : []), all };
}

test("标准页头：结构与 Kumi 内置页头同款（标题 + 「应用」标记 + 说明行 + 右侧按钮），标记三语；没有说明时说明行隐藏", async () => {
  const { pageHeader, appBadgeLabel, APP_BADGE } = await import("../server/engine/builtin-skills/app-creator/templates/vite-ts/src/kumi-sdk.js");
  assert.deepEqual(APP_BADGE, { zh: "应用", en: "App", ja: "アプリ" });
  assert.equal(appBadgeLabel("zh-CN"), "应用");
  assert.equal(appBadgeLabel("en-US"), "App");
  assert.equal(appBadgeLabel("ja"), "アプリ");
  assert.equal(appBadgeLabel(undefined), "应用");
  const doc = fakeDoc();
  const btn = doc.createElement("button");
  const h = pageHeader({ title: "Ontology Atlas", description: "公共本体 v11 · 10 个对象类型", actions: [btn], locale: "ja", doc: doc as any });
  assert.equal(h.el.tagName, "HEADER");
  assert.equal(h.el.className, "kumi-page-header");
  const [text, bar] = (h.el as any).children;
  assert.equal(bar.className, "kumi-page-header-actions");
  assert.deepEqual(bar.children, [btn]);
  const [h1, desc] = text.children;
  assert.equal(h1.tagName, "H1");
  const [name, badge] = h1.children;
  assert.equal(name.textContent, "Ontology Atlas");
  assert.equal(badge.className, "kumi-app-badge");
  assert.equal(badge.textContent, "アプリ");
  assert.equal(desc.textContent, "公共本体 v11 · 10 个对象类型");
  assert.equal(desc.hidden, false);
  h.setDescription("");
  assert.equal(desc.hidden, true);
  h.setTitle("图谱浏览器");
  assert.equal(name.textContent, "图谱浏览器");
});

test("「应用」标记跟着 Kumi 的语言：握手时按 hostContext.locale 换掉页面里所有 data-kumi-app-badge；语言变了再换", async () => {
  const doc = fakeDoc();
  const badge = doc.createElement("span");
  badge.setAttribute("data-kumi-app-badge", "");
  badge.textContent = "应用";
  const g = globalThis as any;
  const saved = g.document;
  g.document = doc;
  try {
    const { kumi, host } = connect({}, { context: () => ({ theme: "light", locale: "en" }) });
    await kumi.ready();
    assert.equal(badge.textContent, "App");
    // 宿主推送语言变化（host-context-changed）
    host.setContext({ locale: "ja" });
    await tick();
    assert.equal(badge.textContent, "アプリ");
  } finally {
    g.document = saved;
  }
});

test("超时（fix/stab-c1）：本体只读能力默认有上限，到点发 notifications/cancelled、宿主中止请求，以 KumiError 504 timeout 结束；其余能力默认一直等，可以自己给 timeoutMs", async () => {
  let aborted = 0;
  const w = windowPair();
  createUiHost({
    win: w.host,
    frameWindow: () => w.app,
    origin: APP,
    view: "inline",
    context: () => ({ theme: "light", locale: "zh-CN" }),
    app: { appRef: "res:artifact_1", appVersion: 3, scopes: ["data.user"] },
    handlers: { invoke: (_c, _a, _o, signal) => new Promise((_r, reject) => signal.addEventListener("abort", () => (aborted++, reject(new Error("x"))))) },
  });
  const kumi = createKumi({ self: w.app as any, target: w.host as any, timeoutMs: 500, invokeTimeoutMs: 60 });
  await kumi.ready();
  const t0 = Date.now();
  await assert.rejects(kumi.ontology.metric("spend", { period: "last_7_days" }), (e: any) => e instanceof KumiError && e.status === 504 && e.code === "timeout");
  assert.ok(Date.now() - t0 >= 55);
  await tick();
  assert.ok(w.sent.some((s) => s.msg.method === "notifications/cancelled" && s.msg.params.reason === "timeout"));
  assert.equal(aborted, 1, "宿主中止了请求");
  // ontology.action 可能要等确认卡：默认不限时
  let settled = false;
  const act = kumi.ontology.action("pause_campaign", {}).then(
    () => (settled = true),
    () => (settled = true),
  );
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(settled, false, "100ms 后还在等");
  // 自己给 timeoutMs
  await assert.rejects(kumi.invoke("data.get", { scope: "user", key: "x" }, { timeoutMs: 30 }), (e: any) => e.code === "timeout");
  void act;
});
