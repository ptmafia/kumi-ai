/**
 * 走查 K-27：打开一个存在、但自己没有权限看的会话（例如消息资产的「来自会话」），不再说「会话不存在，可能已被删除」，
 * 而是说明没有权限、告诉对方可以请谁分享，并给出路（回到会话列表）。真的不存在（或被删了）仍是 404。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow } from "./helpers/db.ts";
import { openConversation } from "../src/features/conversation/flows.ts";

const httpError = (status: number, message: string) => Object.assign(new Error(message), { status });

test("openConversation：403 → 没有权限（带服务端的说明），不当成「不存在」", async () => {
  const log: string[] = [];
  await openConversation({
    load: async () => Promise.reject(httpError(403, "你没有权限查看这个会话，可以请 佐藤 健 分享给你")),
    takeOutbox: () => null,
    send: async () => {},
    onLoaded: () => log.push("loaded"),
    onNotFound: () => log.push("notFound"),
    onForbidden: (m) => log.push(`forbidden:${m}`),
    onError: (m) => log.push(`error:${m}`),
    isStale: () => false,
  });
  assert.deepEqual(log, ["forbidden:你没有权限查看这个会话，可以请 佐藤 健 分享给你"]);
});

await setupTestDb("session-no-access");
const { handleApi } = await import("../server/api.ts");
const app: Server = createServer((req, res) => void handleApi(req, res));
await new Promise<void>((r) => app.listen(0, "127.0.0.1", r));
const base = "http://127.0.0.1:" + (app.address() as any).port;
after(async () => {
  app.closeAllConnections();
  app.close();
  await teardownTestDb();
});
const { sha } = await import("../server/store");
const { addMember, addAgent } = await import("./helpers/apps.ts");
const { createSession } = await import("../server/engine/sessions.ts");
const ws = "ws_session_no_access";
const { ctx: owner } = await seedWorkspace({ workspaceId: ws, userId: "u_sna_owner", name: "SNA" });
const sato = await addMember(ws, "u_sna_sato", "editor");
await addMember(ws, "u_sna_viewer", "viewer");
await insertRow("auth_sessions", { token: sha("tok_sna_viewer"), userId: "u_sna_viewer", expiresAt: Date.now() + 3600_000 });
const get = async (path: string, locale = "zh") => {
  const r = await fetch(base + "/api" + path, { headers: { cookie: "kumi_session=tok_sna_viewer", "x-workspace-id": ws, "x-locale": locale, origin: base } });
  return { status: r.status, body: (await r.json().catch(() => null)) as any };
};

test("GET /sessions/:id：存在但看不到 → 403，说明没有权限并写出所有者的名字；不存在 → 404", async () => {
  const agent = await addAgent(owner, "周报助手");
  const s = await createSession(sato, agent, "本周投放复盘");
  const denied = await get(`/sessions/${s.id}`);
  assert.equal(denied.status, 403, JSON.stringify(denied.body));
  assert.match(denied.body.error, /没有权限查看这个会话/);
  assert.match(denied.body.error, /u_sna_sato|佐藤|sato/i, "要写出可以请谁分享");
  assert.equal(denied.body.code, "session_forbidden");
  const en = await get(`/sessions/${s.id}`, "en");
  assert.doesNotMatch(en.body.error, /[一-鿿]{3}/, "英文界面里是英文说明");
  assert.equal((await get("/sessions/session_missing")).status, 404);
});
