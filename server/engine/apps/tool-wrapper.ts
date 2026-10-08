// 应用工具后端的包装器（spec 2026-10-06 §8.2）：作为用户 Worker 的 worker.js 与应用的 tools.js 一起上传。
//   /__studio/tools/<name>（只认分发 Worker 验签后打上的 x-studio-verified）→ 调 tools.js 的同名函数；
//   其余请求交给静态资源。工具函数拿到的 studio 用应用令牌直连 Studio 的 /api/apps/:ref/invoke（与前端 SDK 同一份能力清单）。
// 用户 Worker 只能经分发 Worker 访问到，分发 Worker 会剥掉外部请求伪造的 x-studio-verified。
export const TOOL_WRAPPER_SOURCE = String.raw`import tools from "./tools.js";
const json = (v, status = 200) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
function makeStudio(s) {
  if (!s || !s.url || !s.token || !s.ref) return null;
  const invoke = async (capability, args = {}) => {
    const r = await fetch(new URL("/api/apps/" + encodeURIComponent(s.ref) + "/invoke", s.url), {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer " + s.token },
      body: JSON.stringify({ capability, args }),
    });
    if ((r.headers.get("content-type") || "").includes("text/event-stream")) {
      let last;
      for (const line of (await r.text()).split("\n")) {
        if (!line.startsWith("data: ")) continue;
        const m = JSON.parse(line.slice(6));
        if (m.error) { const e = new Error(m.error.message); e.status = m.error.status; if (m.error.code) e.code = m.error.code; throw e; }
        if (m.done) last = m.value;
      }
      return last;
    }
    const b = await r.json().catch(() => ({}));
    if (!r.ok) { const e = new Error(b.error || "Studio 返回 " + r.status); e.status = r.status; if (b.code) e.code = b.code; throw e; }
    return b.value;
  };
  const data = (scope) => ({
    get: (key) => invoke("data.get", { scope, key }),
    set: (key, value) => invoke("data.set", { scope, key, value }),
    list: (prefix) => invoke("data.list", prefix === undefined ? { scope } : { scope, prefix }),
    delete: (key) => invoke("data.delete", { scope, key }),
  });
  return {
    invoke,
    user: { get: () => invoke("user.get", {}) },
    data: { user: data("user"), shared: data("shared") },
    assets: { list: () => invoke("assets.list", {}), read: (id) => invoke("assets.read", { id }), save: (a) => invoke("assets.save", a) },
    agents: { chat: (slot, input, o = {}) => invoke("agents.chat", o.sessionId ? { slot, input, sessionId: o.sessionId } : { slot, input }) },
    integrations: { call: (integration, action, input = {}) => invoke("integrations.call", { integration, action, input }) },
  };
}
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/__studio/")) {
      if (request.headers.get("x-studio-verified") !== "1" || request.method !== "POST") return json({ ok: false, error: "forbidden" }, 403);
      const m = /^\/__studio\/tools\/([a-z][a-z0-9_]{0,39})$/.exec(url.pathname);
      const fn = m && tools && Object.prototype.hasOwnProperty.call(tools, m[1]) ? tools[m[1]] : undefined;
      if (typeof fn !== "function") return json({ ok: false, error: "应用的 tools.js 没有实现工具 " + (m ? m[1] : "") }, 404);
      let body;
      try { body = await request.json(); } catch { return json({ ok: false, error: "请求体不是 JSON" }, 400); }
      try {
        const result = await fn.call(tools, body.args ?? {}, { studio: makeStudio(body.studio) });
        return json({ ok: true, result: result === undefined ? null : result });
      } catch (e) {
        return json({ ok: false, error: String((e && e.message) || e) });
      }
    }
    return env.ASSETS.fetch(request);
  },
};
`;
