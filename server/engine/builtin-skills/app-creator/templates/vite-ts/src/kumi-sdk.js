// Kumi 应用 SDK v2（零依赖 ESM）。应用在 Kumi 里运行时（应用页、会话里的工具界面），用它以当前用户的身份调用 Kumi 的能力。
// 协议是 MCP Apps（规范 2026-01-26）：JSON-RPC 2.0 over postMessage；Kumi 自己的能力走扩展方法 kumi/invoke。
//
//   import { kumi } from "./kumi-sdk.js";
//   await kumi.ready();                                   // 握手；不在 Kumi 里打开时会报错
//   const me = await kumi.user.get();                      // 需要权限 user.read
//   await kumi.data.user.set("draft", { text: "…" });      // data.user：只属于当前用户的小数据（偏好、草稿）
//   const board = await kumi.data.shared.get("board");     // data.shared：工作空间里所有使用者共享
//   await kumi.tables.signups.insert({ email, name });     // 结构化数据表（kumi-app.json 的 tables）：记录类数据
//   const { rows, nextCursor } = await kumi.tables.signups.query({ where: { session: "上午" }, sort: "-signed_at" });
//   const r = await kumi.agents.chat("writer", "写一份周报", { onDelta: (t) => out.append(t) }); // agents.chat:writer
//   const { results } = await kumi.assets.search("周报", { kind: "page" }); // assets.read：使用者有权查看的资产
//   const doc = await kumi.assets.read(results[0].id);     // 页面转成文本（doc.content）、数据表给结构与第一页；保存用 kumi.assets.save（assets.write）
//   const res = await kumi.integrations.call("google-sheets", "read_range", { spreadsheetId, range }); // integrations.call:google-sheets
//   const m = await kumi.ontology.metric("platform_roas", { period: "last_7_days", mine: true }); // 本体（kumi-app.json 的 ontology.use）
//   caption.textContent = kumi.ontology.sourceLabel(m);   // 出处：与 Agent 卡片上的「来源：」逐字相同，必须显示
//
// 工具界面（kumi-app.json 里工具的 ui）：
//   const args = await kumi.toolInput();                   // 这次调用的参数
//   kumi.onToolResult((r) => render(r.structuredContent)); // 工具结果（数据给界面，摘要给模型）
//   await kumi.callTool("recalc", { total });              // 调本应用的工具（含只给界面用的 visibility: ["app"]）
//   await kumi.updateModelContext({ selected: "B" });      // 告诉 Agent 用户在界面上选了什么
//   await kumi.sendMessage("用方案 B");                     // 只在用户明确点了按钮时用
//   kumi.onTeardown(async () => kumi.data.user.set("draft", state)); // 界面被收起 / 卸载前存草稿
//
// 标准页头（和 Kumi 内置页面同款，标题旁带「应用」标记，按使用者的语言显示）：
//   import { pageHeader } from "./kumi-sdk.js";
//   const header = pageHeader({ title: "周报助手", description: "每周一键生成周报", actions: [newButton] });
//   document.body.prepend(header.el);                     // 或在 HTML 里直接写 .kumi-page-header 结构（见模板 index.html）
//
// 权限在项目根目录的 kumi-app.json 里声明，用户安装时确认。所有调用都经 Kumi 页面转发并在服务端检查，应用拿不到任何密钥。

export const PROTOCOL = "2026-01-26";
const EXTENSION = "ai.kumi/app";

/** 页头标题旁的「应用」标记：跟着 Kumi 的界面语言（中文 / English / 日本語） */
export const APP_BADGE = { zh: "应用", en: "App", ja: "アプリ" };
export function appBadgeLabel(locale) {
  const l = String(locale || "").toLowerCase();
  return l.startsWith("ja") ? APP_BADGE.ja : l.startsWith("en") ? APP_BADGE.en : APP_BADGE.zh;
}
const defaultLocale = () => globalThis.document?.documentElement?.lang || globalThis.navigator?.language || "zh";

/** 把页面里所有「应用」标记（data-kumi-app-badge）换成这个语言；握手后 SDK 会按 Kumi 的语言自动调用 */
export function localizeAppBadges(locale = defaultLocale(), root = globalThis.document) {
  if (!root?.querySelectorAll) return;
  for (const el of root.querySelectorAll("[data-kumi-app-badge]")) el.textContent = appBadgeLabel(locale);
}

/**
 * 标准页头：和 Kumi 内置页面（本体、资产库……）的页头同款——衬线标题、标题旁一个小「应用」标记、13px 说明行、右侧放应用自己的工具按钮、
 * 底部分隔线、宽屏吸顶。样式在 kumi-theme.css 的 .kumi-page-header。返回 { el, actions, setTitle, setDescription }：
 * el 放到 <body> 最前面（document.body.prepend(header.el)），按钮可以之后再 append 到 actions 里。
 */
export function pageHeader({ title = "", description = "", actions = [], locale, doc = globalThis.document } = {}) {
  const make = (tag, className) => {
    const el = doc.createElement(tag);
    if (className) el.className = className;
    return el;
  };
  const el = make("header", "kumi-page-header");
  const text = make("div", "kumi-page-header-text");
  const h1 = make("h1", "kumi-page-header-title");
  const name = make("span", "kumi-page-header-name");
  name.textContent = title;
  const badge = make("span", "kumi-app-badge");
  badge.setAttribute("data-kumi-app-badge", "");
  badge.textContent = appBadgeLabel(locale ?? defaultLocale());
  h1.append(name, badge);
  const desc = make("p", "kumi-page-header-desc");
  desc.textContent = description;
  desc.hidden = !description;
  text.append(h1, desc);
  const bar = make("div", "kumi-page-header-actions");
  for (const a of actions) bar.append(a);
  el.append(text, bar);
  return {
    el,
    actions: bar,
    setTitle: (v) => {
      name.textContent = v;
    },
    setDescription: (v) => {
      desc.textContent = v || "";
      desc.hidden = !v;
    },
  };
}

export class KumiError extends Error {
  constructor(status, message, code, details) {
    super(message);
    this.name = "KumiError";
    this.status = status;
    // 给程序判断的错误代码，例如 integration_not_connected（使用者还没连接这个系统集成）、invalid_row（数据表校验失败）
    if (code) this.code = code;
    // 细节，例如数据表校验失败的列 { column }；撞唯一约束（code unique_violation）时是约束的列 { columns }
    if (details) this.details = details;
  }
}

const abortError = () => {
  const e = new Error("已取消");
  e.name = "AbortError";
  return e;
};

/** JSON-RPC 错误 → KumiError：应用自己的失败带 data.status / data.code；协议错误按含义给 HTTP 状态 */
const toKumiError = (err) => {
  const data = err && typeof err.data === "object" && err.data ? err.data : {};
  const byCode = { "-32601": 501, "-32602": 400, "-32002": 409, "-32003": 429 };
  return new KumiError(typeof data.status === "number" ? data.status : (byCode[String(err?.code)] ?? 500), err?.message ?? "调用失败", data.code, data.details);
};

/**
 * postMessage 传输：只接受 target（Kumi 页面）发来的消息；握手前以 "*" 发出，
 * 收到握手应答后锁定 Kumi 的源，之后只发给它、也只收它的。
 */
export function postMessageTransport({ self = globalThis.window, target = globalThis.window?.parent } = {}) {
  let origin = "*";
  let listener = null;
  return {
    start(onMessage) {
      listener = (e) => {
        if (e.source !== target) return;
        if (origin !== "*" && e.origin !== origin) return;
        onMessage(e.data, e.origin);
      };
      self.addEventListener("message", listener);
    },
    lock(o) {
      if (origin === "*") origin = o;
    },
    send(msg) {
      target.postMessage(msg, origin);
    },
    stop() {
      if (listener) self.removeEventListener("message", listener);
    },
  };
}

/** 只读、不会弹确认卡的能力（本体的查询 / 指标 / 解析 / 概览）默认等这么久（毫秒）：Kumi 实时取数最长 60 秒，留出余量 */
const READ_TIMEOUT_MS = 90000;
const readCapability = (c) => typeof c === "string" && c.startsWith("ontology.") && c !== "ontology.action";

/** 跟着 Kumi 的外观：页面写了 <html data-kumi-theme="follow"> 才跟（模板默认写了），把 light / dark 写到 <html data-theme>，kumi-theme.css 的暗色块随之生效 */
function followTheme(theme) {
  const el = globalThis.document?.documentElement;
  if (!el || el.getAttribute("data-kumi-theme") !== "follow") return;
  if (theme === "light" || theme === "dark") el.setAttribute("data-theme", theme);
}

export function createKumi({ transport, self, target, timeoutMs = 10000, invokeTimeoutMs = READ_TIMEOUT_MS, appInfo = { name: "kumi-app", version: "1.0.0" }, autoResize = true } = {}) {
  const t = transport ?? postMessageTransport({ ...(self ? { self } : {}), ...(target ? { target } : {}) });
  const pending = new Map();
  let seq = 0;
  let readyPromise = null;
  let welcome = null;
  const host = { displayMode: "inline", view: "inline", availableDisplayModes: [], theme: undefined, locale: undefined, capabilities: {} };
  let toolInput;
  let resolveInput;
  const inputPromise = new Promise((r) => (resolveInput = r));
  const results = [];
  const listeners = { result: new Set(), cancelled: new Set(), context: new Set(), teardown: new Set() };

  const applyContext = (c) => {
    if (!c || typeof c !== "object") return;
    for (const k of ["theme", "locale", "timeZone", "displayMode", "availableDisplayModes", "containerDimensions", "platform"]) if (c[k] !== undefined) host[k] = c[k];
    followTheme(host.theme);
  };

  t.start(async (m, origin) => {
    if (!m || typeof m !== "object" || m.jsonrpc !== "2.0") return;
    // 宿主 → 界面的请求：只有握手过的实例应答（同一页面里还有没用到的默认实例 kumi，不能抢先应答）
    if (m.method && m.id !== undefined) {
      if (!welcome) return;
      if (m.method === "ui/resource-teardown") {
        for (const cb of listeners.teardown) await Promise.resolve(cb()).catch(() => {});
        return t.send({ jsonrpc: "2.0", id: m.id, result: {} });
      }
      if (m.method === "ping") return t.send({ jsonrpc: "2.0", id: m.id, result: {} });
      return t.send({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: `Method not found: ${m.method}` } });
    }
    // 宿主 → 界面的通知
    if (m.method) {
      const p = m.params ?? {};
      if (m.method === "kumi/notifications/chunk") return pending.get(String(p.requestId))?.onChunk?.(p.chunk);
      if (m.method === "ui/notifications/tool-input") {
        toolInput = p.arguments ?? {};
        return resolveInput(toolInput);
      }
      if (m.method === "ui/notifications/tool-result") {
        results.push(p);
        return listeners.result.forEach((cb) => cb(p));
      }
      if (m.method === "ui/notifications/tool-cancelled") return listeners.cancelled.forEach((cb) => cb(p.reason));
      if (m.method === "ui/notifications/host-context-changed") {
        applyContext(p);
        if (p.locale) localizeAppBadges(p.locale);
        if (p.displayMode) host.view = p.displayMode === "inline" ? "inline" : host.view === "page" ? "page" : "side";
        return listeners.context.forEach((cb) => cb(p));
      }
      return;
    }
    // 响应
    const req = pending.get(String(m.id));
    if (!req) return;
    pending.delete(String(m.id));
    req.cleanup?.();
    if (req.handshake && origin) t.lock?.(origin);
    if (m.error) req.reject(toKumiError(m.error));
    else req.resolve(m.result);
  });

  // limit：最多等多少毫秒（0 = 一直等）；到点发 notifications/cancelled（Kumi 停下这次调用），以 KumiError(504, code "timeout") 结束
  function request(method, params, { onChunk, signal, handshake, limit = 0 } = {}) {
    if (signal?.aborted) return Promise.reject(abortError());
    const id = `k${++seq}`;
    return new Promise((resolve, reject) => {
      let timer = null;
      const cleanup = () => {
        signal?.removeEventListener("abort", onAbort);
        if (timer) clearTimeout(timer);
      };
      const cancel = (reason, err) => {
        if (!pending.has(id)) return;
        pending.delete(id);
        cleanup();
        t.send({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: id, reason } });
        reject(err);
      };
      const onAbort = () => cancel("aborted", abortError());
      signal?.addEventListener("abort", onAbort, { once: true });
      if (limit > 0) timer = setTimeout(() => cancel("timeout", new KumiError(504, `Kumi 超过 ${Math.round(limit / 1000)} 秒没有返回，已取消这次调用；稍后再试`, "timeout")), limit);
      pending.set(id, { resolve, reject, onChunk, handshake, cleanup });
      t.send({ jsonrpc: "2.0", id, method, params });
    });
  }

  function ready() {
    if (readyPromise) return readyPromise;
    readyPromise = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        readyPromise = null;
        reject(new KumiError(0, "没有连上 Kumi：请在 Kumi 里打开这个应用"));
      }, timeoutMs);
      request("ui/initialize", { protocolVersion: PROTOCOL, appInfo, appCapabilities: { availableDisplayModes: ["inline", "fullscreen"] } }, { handshake: true }).then(
        (r) => {
          clearTimeout(timer);
          if (r?.protocolVersion !== PROTOCOL) {
            readyPromise = null;
            return reject(new KumiError(0, `Kumi 的应用协议是 ${r?.protocolVersion}，这个应用的 SDK 是 ${PROTOCOL}，请更新 kumi-sdk.js`));
          }
          const ext = r.hostCapabilities?.extensions?.[EXTENSION] ?? null;
          host.capabilities = r.hostCapabilities ?? {};
          applyContext(r.hostContext);
          // 页头的「应用」标记跟着 Kumi 的界面语言
          if (host.locale) localizeAppBadges(host.locale);
          host.view = ext?.view ?? (host.displayMode === "inline" ? "inline" : "side");
          welcome = { protocol: r.protocolVersion, appRef: ext?.appRef, version: ext?.appVersion };
          t.send({ jsonrpc: "2.0", method: "ui/notifications/initialized", params: {} });
          if (autoResize) watchSize();
          resolve(welcome);
        },
        (e) => {
          clearTimeout(timer);
          readyPromise = null;
          reject(e);
        },
      );
    });
    return readyPromise;
  }

  /** 内容高度变了就告诉宿主（会话里的卡片按它调高度，夹在 120–560）：只在有 ResizeObserver 的浏览器里 */
  let watching = false;
  function watchSize() {
    if (watching || typeof ResizeObserver === "undefined" || typeof document === "undefined") return;
    watching = true;
    let last = 0;
    let frame = 0;
    const report = () => {
      frame = 0;
      const h = Math.ceil(document.documentElement.scrollHeight);
      if (h && h !== last) {
        last = h;
        t.send({ jsonrpc: "2.0", method: "ui/notifications/size-changed", params: { height: h } });
      }
    };
    new ResizeObserver(() => {
      if (!frame) frame = requestAnimationFrame(report);
    }).observe(document.body ?? document.documentElement);
    report();
  }

  async function call(method, params, o) {
    if (!welcome) await ready();
    return request(method, params, o);
  }
  // timeoutMs：最多等多久（毫秒，0 = 一直等）。不写时本体的只读能力（ontology.query / metric / resolve / describe）默认 90 秒，其余一直等
  // （ontology.action、写数据可能要等使用者在确认卡上点允许）
  const invoke = (capability, args = {}, { onChunk, signal, timeoutMs: limit } = {}) =>
    call("kumi/invoke", { capability, args }, { onChunk, signal, limit: limit ?? (readCapability(capability) ? invokeTimeoutMs : 0) });

  const data = (scope) => ({
    get: (key) => invoke("data.get", { scope, key }),
    set: (key, value) => invoke("data.set", { scope, key, value }),
    list: (prefix) => invoke("data.list", prefix === undefined ? { scope } : { scope, prefix }),
    delete: (key) => invoke("data.delete", { scope, key }),
  });
  // 结构化数据表：kumi.tables.<表名>（或 kumi.tables.table("表名")）；kumi.tables.list() 列出声明的表
  const table = (name) => ({
    insert: (row) => invoke("tables.insert", { table: name, row }),
    insertMany: (rows) => invoke("tables.insertMany", { table: name, rows }),
    get: (id) => invoke("tables.get", { table: name, id }),
    update: (id, patch, { expectedUpdatedAt } = {}) =>
      invoke("tables.update", expectedUpdatedAt === undefined ? { table: name, id, patch } : { table: name, id, patch, expectedUpdatedAt }),
    delete: (id) => invoke("tables.delete", { table: name, id }),
    query: (q = {}) => invoke("tables.query", { table: name, ...q }),
    count: (q = {}) => invoke("tables.count", { table: name, ...q }),
    aggregate: (q = {}) => invoke("tables.aggregate", { table: name, ...q }),
  });
  const tables = new Proxy(
    { list: () => invoke("tables.list", {}), table },
    // then 返回 undefined：await kumi.tables 不会被当成 Promise
    { get: (t, k) => (typeof k !== "string" || k in t ? t[k] : k === "then" ? undefined : table(k)) },
  );
  const on = (set, cb) => {
    set.add(cb);
    return () => set.delete(cb);
  };

  return {
    ready,
    invoke,
    /** 宿主的状态：displayMode 是协议里的模式（inline / fullscreen），view 是在 Kumi 里的位置（inline 会话卡片 / side 右侧分栏 / page 应用页） */
    host,
    onHostContextChanged: (cb) => on(listeners.context, cb),
    /** 这次工具调用的参数（工具界面里用；应用页里一直等不到） */
    toolInput: () => (toolInput !== undefined ? Promise.resolve(toolInput) : inputPromise),
    /** 工具结果（MCP CallToolResult）；订阅前到的结果也会立即回调 */
    onToolResult(cb) {
      results.forEach((r) => cb(r));
      return on(listeners.result, cb);
    },
    onToolCancelled: (cb) => on(listeners.cancelled, cb),
    /** 调本应用的工具（manifest 里的，含只给界面用的）；写工具由用户在 Kumi 里确认后才执行 */
    callTool: (name, args = {}) => call("tools/call", { name, arguments: args }),
    /** 以用户身份往会话里发一条消息（只在会话里可用；只用于用户明确点了的动作） */
    sendMessage: (text) => call("ui/message", { role: "user", content: [{ type: "text", text: String(text) }] }).then(() => undefined),
    /** 告诉 Agent 界面当前的状态（下一次模型请求时带上）：文字或对象 */
    updateModelContext: (content) =>
      call("ui/update-model-context", typeof content === "string" ? { content: [{ type: "text", text: content }] } : { structuredContent: content }).then(() => undefined),
    /** inline ↔ side（fullscreen 按 side 处理）；返回生效的位置 */
    requestDisplayMode: (mode) =>
      call("ui/request-display-mode", { mode: mode === "inline" ? "inline" : "fullscreen" }).then((r) => {
        const v = r?.mode === "inline" ? "inline" : host.view === "page" ? "page" : "side";
        host.view = v;
        return v;
      }),
    /** 新窗口打开外部链接（经 Kumi 确认） */
    openLink: (url) => call("ui/open-link", { url: String(url) }).then(() => undefined),
    /** 界面被收起或卸载前调用（最多等 0.5 秒）：把草稿存进 kumi.data.user */
    onTeardown: (cb) => on(listeners.teardown, cb),
    user: { get: () => invoke("user.get", {}) },
    agents: {
      // onText(全文)：当前回答的全文——工具调用之间的过程话、被重写替换掉的旧回答会被撤回（reset），用它显示最稳；
      // onDelta(增量)：只是追加的文字，遇到撤回不会删掉已经追加的
      chat(slot, input, { sessionId, onDelta, onText, onEvent, signal } = {}) {
        let answer = "";
        return invoke("agents.chat", sessionId ? { slot, input, sessionId } : { slot, input }, {
          signal,
          onChunk: (c) => {
            onEvent?.(c);
            if (c?.kind === "delta" && typeof c.text === "string") {
              answer += c.text;
              onDelta?.(c.text);
              onText?.(answer);
            } else if (c?.kind === "reset" && typeof c.text === "string") {
              answer = c.text;
              onText?.(answer);
            }
          },
        });
      },
    },
    data: { user: data("user"), shared: data("shared") },
    tables,
    // 工作空间资产（assets.read）：以使用者的权限检索、读取（与 Agent 的 search_assets / read_reference / query_table 同一组函数）
    assets: {
      search: (query = "", { kind, cursor } = {}) => invoke("assets.search", { query, ...(kind ? { kind } : {}), ...(cursor ? { cursor } : {}) }),
      read: (id, { offset, sheet } = {}) => invoke("assets.read", { id, ...(offset !== undefined ? { offset } : {}), ...(sheet ? { sheet } : {}) }),
      query: (id, q = {}) => invoke("assets.query", { id, ...q }),
      file: (id) => invoke("assets.file", { id }),
      list: () => invoke("assets.list", {}),
      save: (asset) => invoke("assets.save", asset),
    },
    integrations: {
      call: (integration, action, input = {}) => invoke("integrations.call", { integration, action, input }),
    },
    // 本体（kumi-app.json 的 ontology）：与 Agent 同一套口径；action 每次都由使用者在 Kumi 的确认卡上允许后才执行
    ontology: {
      describe: (q = {}) => invoke("ontology.describe", q),
      query: (type, q = {}) => invoke("ontology.query", { type, ...q }),
      metric: (metric, q = {}) => invoke("ontology.metric", { metric, ...q }),
      resolve: (text, q = {}) => invoke("ontology.resolve", { text, ...q }),
      action: (name, args = {}) => invoke("ontology.action", { name, ...args }),
      sourceLabel: (result) => (result && typeof result.source === "string" ? result.source : ""),
    },
  };
}

/** 默认实例：在 Kumi 里（iframe）直接用。 */
export const kumi = typeof window !== "undefined" && window.parent && window.parent !== window ? createKumi() : undefined;
