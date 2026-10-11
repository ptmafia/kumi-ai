/** 应用工具后端的包装器（spec 2026-10-06 §8.2）：在 Node 里按 Workers 的方式加载 worker.js + tools.js 执行。 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { TOOL_WRAPPER_SOURCE } from "../server/engine/apps/tool-wrapper.ts";

const dir = mkdtempSync(join(tmpdir(), "tool-wrapper-"));
writeFileSync(join(dir, "worker.js"), TOOL_WRAPPER_SOURCE);
writeFileSync(
  join(dir, "tools.js"),
  `export default {
    async echo(args) { return { got: args }; },
    async boom() { throw new Error("工具出错了"); },
    async remember(args, { kumi }) { await kumi.data.user.set("last", args.text); return { saved: await kumi.data.user.get("last"), me: (await kumi.user.get()).user.name }; },
    async no_kumi(_a, { kumi }) { return { hasKumi: kumi !== null }; },
    async sheet(_a, { kumi }) { try { return await kumi.integrations.call("sheets", "read_range", { range: "A1" }); } catch (e) { return { status: e.status, code: e.code }; } },
    async roas(_a, { kumi }) { const r = await kumi.ontology.metric("platform_roas", { period: "last_7_days", mine: true }); return { value: r.total.value, source: kumi.ontology.sourceLabel(r) }; },
    notAFunction: 1,
    helper(x) { return x * 2; },
    async uses_this(args) { return this.helper(args.n); },
  };`,
);
const wrapper = (await import(pathToFileURL(join(dir, "worker.js")).href)).default;
const env = { ASSETS: { fetch: async (r: Request) => new Response("asset:" + new URL(r.url).pathname) } };

// 假 Kumi：记下收到的请求，按能力名应答
const seen: any[] = [];
const store = new Map<string, unknown>();
const kumi = http.createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const body = JSON.parse(Buffer.concat(chunks).toString() || "{}");
  seen.push({ path: req.url, auth: req.headers.authorization, body });
  res.setHeader("content-type", "application/json");
  if (body.capability === "data.set") store.set(body.args.key, body.args.value), res.end(JSON.stringify({ value: null }));
  else if (body.capability === "data.get") res.end(JSON.stringify({ value: store.get(body.args.key) ?? null }));
  else if (body.capability === "user.get") res.end(JSON.stringify({ value: { user: { id: "u", name: "小王" } } }));
  else if (body.capability === "ontology.metric") res.end(JSON.stringify({ value: { total: { value: 2.5 }, source: "ROAS · 平台口径 v1 · 实时 · 只含 Meta" } }));
  else if (body.capability === "integrations.call") res.writeHead(409).end(JSON.stringify({ error: "需要先连接「Sheets」", code: "integration_not_connected" }));
  else res.writeHead(403).end(JSON.stringify({ error: "应用没有获得权限" }));
});
await new Promise<void>((r) => kumi.listen(0, "127.0.0.1", r));
const kumiUrl = `http://127.0.0.1:${(kumi.address() as any).port}`;
after(() => kumi.close());

const call = (name: string, body: unknown, verified = true) =>
  wrapper.fetch(new Request(`https://a.internal/__kumi/tools/${name}`, { method: "POST", headers: { "content-type": "application/json", ...(verified ? { "x-kumi-verified": "1" } : {}) }, body: JSON.stringify(body) }), env);

test("已验签的调用执行同名工具，返回 {ok, result}；工具抛错返回 {ok:false, error}", async () => {
  assert.deepEqual(await (await call("echo", { args: { a: 1 } })).json(), { ok: true, result: { got: { a: 1 } } });
  assert.deepEqual(await (await call("boom", { args: {} })).json(), { ok: false, error: "工具出错了" });
});

test("没有 x-kumi-verified → 403；未实现 / 不是函数 → 404；其余路径走静态资源", async () => {
  assert.equal((await call("echo", { args: {} }, false)).status, 403);
  assert.equal((await call("missing", { args: {} })).status, 404);
  assert.equal((await call("notAFunction", { args: {} })).status, 404);
  assert.equal(await (await wrapper.fetch(new Request("https://a.internal/index.html"), env)).text(), "asset:/index.html");
});

test("工具里的 kumi 用应用令牌回调 Kumi 的 invoke；没给 kumi 时为 null", async () => {
  const r = await (await call("remember", { args: { text: "记住我" }, kumi: { url: kumiUrl, token: "app_tok", ref: "res:artifact_1" } })).json();
  assert.deepEqual(r, { ok: true, result: { saved: "记住我", me: "小王" } });
  assert.equal(seen[0].path, "/api/apps/res%3Aartifact_1/invoke");
  assert.equal(seen[0].auth, "Bearer app_tok");
  assert.deepEqual(await (await call("no_kumi", { args: {} })).json(), { ok: true, result: { hasKumi: false } });
});

test("工具里的 kumi.integrations.call：映射到 integrations.call，错误带上 code（还没连接）", async () => {
  const r = await (await call("sheet", { args: {}, kumi: { url: kumiUrl, token: "app_tok", ref: "res:artifact_1" } })).json();
  assert.deepEqual(r, { ok: true, result: { status: 409, code: "integration_not_connected" } });
  assert.deepEqual(seen.at(-1).body, { capability: "integrations.call", args: { integration: "sheets", action: "read_range", input: { range: "A1" } } });
});

test("工具里的 kumi.ontology（P1 N8）：metric 映射到 ontology.metric，sourceLabel 取出处", async () => {
  const r = await (await call("roas", { args: {}, kumi: { url: kumiUrl, token: "app_tok", ref: "res:artifact_1" } })).json();
  assert.deepEqual(r, { ok: true, result: { value: 2.5, source: "ROAS · 平台口径 v1 · 实时 · 只含 Meta" } });
  assert.deepEqual(seen.at(-1).body, { capability: "ontology.metric", args: { metric: "platform_roas", period: "last_7_days", mine: true } });
});

test("审查 M15：工具函数以 tools 对象为 this 调用（对象方法里可以用 this.helper）", async () => {
  assert.deepEqual(await (await call("uses_this", { args: { n: 21 } })).json(), { ok: true, result: 42 });
});
