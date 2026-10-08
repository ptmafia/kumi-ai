// Pi Studio 应用 SDK（零依赖 ESM，协议版本 1）。应用在 Studio 的应用页里运行时，用它以当前用户的身份调用 Studio 的能力。
//
//   import { studio } from "./studio-sdk.js";
//   await studio.ready();                                   // 握手；不在 Studio 里打开时会报错
//   const me = await studio.user.get();                      // 需要权限 user.read
//   await studio.data.user.set("draft", { text: "…" });      // data.user：只属于当前用户的数据
//   const board = await studio.data.shared.get("board");     // data.shared：工作空间里所有使用者共享
//   const r = await studio.agents.chat("writer", "写一份周报", { onDelta: (t) => out.append(t) }); // agents.chat:writer
//   const list = await studio.assets.list();                 // assets.read；保存用 studio.assets.save（assets.write）
//   const res = await studio.integrations.call("google-sheets", "read_range", { spreadsheetId, range }); // integrations.call:google-sheets
//
// 权限在项目根目录的 studio-app.json 里声明，用户安装时确认。所有调用都经 Studio 页面转发并在服务端检查，应用拿不到任何密钥。
// 传输层可替换（transport）：现在是 postMessage，以后在 Studio 之外运行时换成令牌直连，应用代码不用改。

export const PROTOCOL = 1;

export class StudioError extends Error {
  constructor(status, message, code) {
    super(message);
    this.name = "StudioError";
    this.status = status;
    // 给程序判断的错误代码，例如 integration_not_connected（使用者还没连接这个系统集成）
    if (code) this.code = code;
  }
}

const abortError = () => {
  const e = new Error("已取消");
  e.name = "AbortError";
  return e;
};

/**
 * postMessage 传输：只接受 target（Studio 页面）发来的消息；握手前 hello 以 "*" 发出，
 * 握手后锁定 Studio 的源，之后的请求只发给它。
 */
export function postMessageTransport({ self = globalThis.window, target = globalThis.window?.parent } = {}) {
  let origin = "*";
  let listener = null;
  return {
    start(onMessage) {
      listener = (e) => {
        if (e.source !== target) return;
        if (origin !== "*" && e.origin !== origin) return;
        if (e.data?.type === "studio:welcome" && origin === "*") origin = e.origin;
        onMessage(e.data);
      };
      self.addEventListener("message", listener);
    },
    send(msg) {
      target.postMessage(msg, origin);
    },
    stop() {
      if (listener) self.removeEventListener("message", listener);
    },
  };
}

export function createStudio({ transport, self, target, timeoutMs = 10000 } = {}) {
  const t = transport ?? postMessageTransport({ ...(self ? { self } : {}), ...(target ? { target } : {}) });
  const pending = new Map();
  let seq = 0;
  let readyPromise = null;
  let welcome = null;
  let onWelcome = null;

  t.start((m) => {
    if (!m || typeof m !== "object") return;
    if (m.type === "studio:welcome") return onWelcome?.(m);
    const p = pending.get(m.id);
    if (!p) return;
    if (m.type === "studio:chunk") p.onChunk?.(m.chunk);
    else if (m.type === "studio:response") {
      pending.delete(m.id);
      p.cleanup?.();
      if (m.ok) p.resolve(m.value);
      else p.reject(new StudioError(m.error?.status ?? 500, m.error?.message ?? "调用失败", m.error?.code));
    }
  });

  function ready() {
    if (readyPromise) return readyPromise;
    readyPromise = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        readyPromise = null;
        reject(new StudioError(0, "没有连上 Studio：请在 Pi Studio 的应用页里打开这个应用"));
      }, timeoutMs);
      onWelcome = (m) => {
        clearTimeout(timer);
        onWelcome = null;
        if (m.protocol !== PROTOCOL) return reject(new StudioError(0, `Studio 的应用协议版本是 ${m.protocol}，这个应用的 SDK 是 ${PROTOCOL}，请更新 studio-sdk.js`));
        welcome = { protocol: m.protocol, appRef: m.appRef, version: m.version };
        resolve(welcome);
      };
      t.send({ type: "studio:hello", protocol: PROTOCOL });
    });
    return readyPromise;
  }

  async function invoke(capability, args = {}, { onChunk, signal } = {}) {
    if (!welcome) await ready();
    if (signal?.aborted) throw abortError();
    const id = `r${++seq}`;
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        pending.delete(id);
        t.send({ type: "studio:cancel", id });
        reject(abortError());
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      pending.set(id, { resolve, reject, onChunk, cleanup: () => signal?.removeEventListener("abort", onAbort) });
      t.send({ type: "studio:request", id, capability, args });
    });
  }

  const data = (scope) => ({
    get: (key) => invoke("data.get", { scope, key }),
    set: (key, value) => invoke("data.set", { scope, key, value }),
    list: (prefix) => invoke("data.list", prefix === undefined ? { scope } : { scope, prefix }),
    delete: (key) => invoke("data.delete", { scope, key }),
  });

  return {
    ready,
    invoke,
    user: { get: () => invoke("user.get", {}) },
    agents: {
      chat(slot, input, { sessionId, onDelta, onEvent, signal } = {}) {
        return invoke("agents.chat", sessionId ? { slot, input, sessionId } : { slot, input }, {
          signal,
          onChunk: (c) => {
            onEvent?.(c);
            if (c?.kind === "delta" && typeof c.text === "string") onDelta?.(c.text);
          },
        });
      },
    },
    data: { user: data("user"), shared: data("shared") },
    assets: {
      list: () => invoke("assets.list", {}),
      read: (id) => invoke("assets.read", { id }),
      save: (asset) => invoke("assets.save", asset),
    },
    integrations: {
      call: (integration, action, input = {}) => invoke("integrations.call", { integration, action, input }),
    },
  };
}

/** 默认实例：在 Studio 的应用页（iframe）里直接用。 */
export const studio = typeof window !== "undefined" && window.parent && window.parent !== window ? createStudio() : undefined;
