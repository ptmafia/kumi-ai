/** 接口错误按请求语言返回（docs/superpowers/specs/2026-10-07-i18n-design.md §2–3）：x-locale 优先，其次 Accept-Language，都没有用中文。 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";

await setupTestDb("i18n-server");
const { handleApi } = await import("../server/api.ts");
const app: Server = createServer((req, res) => void handleApi(req, res));
await new Promise<void>((r) => app.listen(0, "127.0.0.1", r));
const base = "http://127.0.0.1:" + (app.address() as any).port;
after(async () => {
  app.closeAllConnections();
  app.close();
  await teardownTestDb();
});
const { createApiKey } = await import("../server/store");
const { addAgent } = await import("./helpers/apps.ts");
const ws = await seedWorkspace({ workspaceId: "ws_i18n", userId: "u_i18n", name: "I18n" });
const agent = await addAgent(ws.ctx, "A");
const key = (await createApiKey(ws.ctx, "k", "editor", [], null)).key;
const auth = { authorization: `Bearer ${key}`, "content-type": "application/json" };
// 先起一次普通运行拿到会话（会话上的 runs 接口接受 skill / template 形态）
const { whenRunSettles } = await import("../server/studio/wiring");
const first = (await (await fetch(`${base}/api/agents/${agent}/runs`, { method: "POST", headers: auth, body: JSON.stringify({ input: "你好" }) })).json()) as { runId: string; sessionId: string };
await whenRunSettles(first.runId);
const sessionRuns = `/api/sessions/${first.sessionId}/runs`;

const call = async (path: string, headers: Record<string, string>, init: RequestInit = {}) => {
  const r = await fetch(base + path, { ...init, headers: { ...headers, ...(init.headers as Record<string, string>) } });
  return { status: r.status, body: (await r.json()) as { error?: string } };
};

test("固定文案：默认中文；x-locale: en 英文；Accept-Language: ja 日文；x-locale 优先于 Accept-Language", async () => {
  assert.deepEqual(await call("/api/bootstrap", {}), { status: 401, body: { error: "请先登录" } });
  assert.equal((await call("/api/bootstrap", { "x-locale": "en" })).body.error, "Please sign in first");
  assert.equal((await call("/api/bootstrap", { "accept-language": "ja-JP,ja;q=0.9,en;q=0.5" })).body.error, "先にログインしてください");
  assert.equal((await call("/api/bootstrap", { "x-locale": "en", "accept-language": "ja" })).body.error, "Please sign in first");
});

test("带参数的文案：译文里插入参数", async () => {
  const run = (headers: Record<string, string>) =>
    call(sessionRuns, headers, {
      method: "POST",
      headers: auth,
      body: JSON.stringify({ skill: "no-such-skill" }),
    });
  assert.deepEqual(await run({}), { status: 404, body: { error: "该 Agent 没有绑定技能「no-such-skill」" } });
  assert.equal((await run({ "x-locale": "en" })).body.error, 'This agent doesn\'t have the skill "no-such-skill" bound');
  assert.equal((await run({ "accept-language": "ja" })).body.error, "このエージェントにはスキル「no-such-skill」がバインドされていません");
});

test("参数校验失败：通用前缀按语言翻译，zod 的字段说明原样带上", async () => {
  const bad = (headers: Record<string, string>) =>
    call(sessionRuns, headers, {
      method: "POST",
      headers: auth,
      body: JSON.stringify({ input: 42 }),
    });
  const zh = await bad({});
  assert.equal(zh.status, 400);
  assert.match(zh.body.error!, /^请求参数不合法：input: /);
  assert.match((await bad({ "x-locale": "en" })).body.error!, /^Invalid request parameters: input: /);
  // 自己写的中文校验文案（refine）整句翻译
  const none = await call(sessionRuns, { "x-locale": "en" }, { method: "POST", headers: auth, body: JSON.stringify({}) });
  assert.deepEqual(none, { status: 400, body: { error: "One of input, skill or template is required" } });
});
