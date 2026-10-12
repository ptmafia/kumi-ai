// 应用工具后端的包装器（spec 2026-10-06 §8.2）：作为用户 Worker 的 worker.js 与应用的 tools.js 一起上传。
//   /__kumi/tools/<name>（只认分发 Worker 验签后打上的 x-kumi-verified）→ 调 tools.js 的同名函数；
//   其余请求交给静态资源。工具函数拿到的 kumi 用应用令牌直连 Kumi 的 /api/apps/:ref/invoke（与前端 SDK 同一份能力清单）。
// 用户 Worker 只能经分发 Worker 访问到，分发 Worker 会剥掉外部请求伪造的 x-kumi-verified。
export const TOOL_WRAPPER_SOURCE = String.raw`import tools from "./tools.js";
const json = (v, status = 200) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
function makeKumi(s) {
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
        if (m.error) { const e = new Error(m.error.message); e.status = m.error.status; if (m.error.code) e.code = m.error.code; if (m.error.details) e.details = m.error.details; throw e; }
        if (m.done) last = m.value;
      }
      return last;
    }
    const b = await r.json().catch(() => ({}));
    if (!r.ok) { const e = new Error(b.error || "Kumi 返回 " + r.status); e.status = r.status; if (b.code) e.code = b.code; if (b.details) e.details = b.details; throw e; }
    return b.value;
  };
  const data = (scope) => ({
    get: (key) => invoke("data.get", { scope, key }),
    set: (key, value) => invoke("data.set", { scope, key, value }),
    list: (prefix) => invoke("data.list", prefix === undefined ? { scope } : { scope, prefix }),
    delete: (key) => invoke("data.delete", { scope, key }),
  });
  // 结构化数据表（docs/superpowers/specs/2026-10-09-app-tables-design.md §8）：kumi.tables.<表名>.insert / query …
  const table = (name) => ({
    insert: (row) => invoke("tables.insert", { table: name, row }),
    insertMany: (rows) => invoke("tables.insertMany", { table: name, rows }),
    get: (id) => invoke("tables.get", { table: name, id }),
    update: (id, patch, o = {}) => invoke("tables.update", o.expectedUpdatedAt === undefined ? { table: name, id, patch } : { table: name, id, patch, expectedUpdatedAt: o.expectedUpdatedAt }),
    delete: (id) => invoke("tables.delete", { table: name, id }),
    query: (q = {}) => invoke("tables.query", { table: name, ...q }),
    count: (q = {}) => invoke("tables.count", { table: name, ...q }),
    aggregate: (q = {}) => invoke("tables.aggregate", { table: name, ...q }),
  });
  const tables = new Proxy({ list: () => invoke("tables.list", {}), table }, { get: (t, k) => (typeof k !== "string" || k in t ? t[k] : k === "then" ? undefined : table(k)) });
  return {
    invoke,
    tables,
    user: { get: () => invoke("user.get", {}) },
    data: { user: data("user"), shared: data("shared") },
    assets: { search: (query = "", o = {}) => invoke("assets.search", { query, ...o }), read: (id, o = {}) => invoke("assets.read", { id, ...o }), query: (id, q = {}) => invoke("assets.query", { id, ...q }), file: (id) => invoke("assets.file", { id }), list: () => invoke("assets.list", {}), save: (a) => invoke("assets.save", a) },
    agents: { chat: (slot, input, o = {}) => invoke("agents.chat", o.sessionId ? { slot, input, sessionId: o.sessionId } : { slot, input }) },
    integrations: { call: (integration, action, input = {}) => invoke("integrations.call", { integration, action, input }) },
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
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/__kumi/")) {
      if (request.headers.get("x-kumi-verified") !== "1" || request.method !== "POST") return json({ ok: false, error: "forbidden" }, 403);
      const m = /^\/__kumi\/tools\/([a-z][a-z0-9_]{0,39})$/.exec(url.pathname);
      const fn = m && tools && Object.prototype.hasOwnProperty.call(tools, m[1]) ? tools[m[1]] : undefined;
      if (typeof fn !== "function") return json({ ok: false, error: "应用的 tools.js 没有实现工具 " + (m ? m[1] : "") }, 404);
      let body;
      try { body = await request.json(); } catch { return json({ ok: false, error: "请求体不是 JSON" }, 400); }
      try {
        const result = await fn.call(tools, body.args ?? {}, { kumi: makeKumi(body.kumi) });
        return json({ ok: true, result: result === undefined ? null : result });
      } catch (e) {
        return json({ ok: false, error: String((e && e.message) || e) });
      }
    }
    return env.ASSETS.fetch(request);
  },
};
`;
