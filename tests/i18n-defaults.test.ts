/** 国际化终审（I3 / I4）：默认提示词与新会话的名字跟着语言。 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow } from "./helpers/db.ts";

await setupTestDb("i18n-defaults");
const { handleApi } = await import("../server/api.ts");
const app: Server = createServer((req, res) => void handleApi(req, res));
await new Promise<void>((r) => app.listen(0, "127.0.0.1", r));
const base = "http://127.0.0.1:" + (app.address() as any).port;
after(async () => {
  app.closeAllConnections();
  app.close();
  await teardownTestDb();
});
const { sha, addResource } = await import("../server/store");
const { defaultAgent } = await import("../shared/types");
const { translate, NEW_SESSION_NAMES, detectTextLocale } = await import("../shared/i18n/index.ts");
const ws = "ws_i18n_def";
const { ctx } = await seedWorkspace({ workspaceId: ws, userId: "u_i18n", name: "I" });
await insertRow("auth_sessions", { token: sha("tok_i18n"), userId: "u_i18n", expiresAt: Date.now() + 3600_000 });
const agent = await addResource(ctx, "agent", "A", { ...defaultAgent, providerId: "demo" });

test("默认系统提示词有英文、日文版本", () => {
  assert.notEqual(translate("en", defaultAgent.prompt), defaultAgent.prompt);
  assert.match(translate("ja", defaultAgent.prompt), /です|ます/);
});

test("新会话按请求语言命名；三种语言的「新会话」都认", async () => {
  const r = await fetch(base + "/api/sessions", { method: "POST", headers: { cookie: "kumi_session=tok_i18n", "x-workspace-id": ws, "content-type": "application/json", origin: base, "x-locale": "en" }, body: JSON.stringify({ agentId: agent.id }) });
  const s = await r.json();
  assert.equal(s.name, "New conversation");
  assert.ok(NEW_SESSION_NAMES.includes(s.name));
  assert.equal(detectTextLocale("こんにちは"), "ja");
  assert.equal(detectTextLocale("你好"), "zh");
  assert.equal(detectTextLocale("hello"), "en");
});
