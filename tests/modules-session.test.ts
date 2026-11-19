/**
 * 编辑器 AI 面板绑定的会话（GET /api/modules/:module/session，server/modules/session.ts；设计 §6.1）：
 * GET 只读——没有会话时返回 null（打开编辑器不建会话）；面板第一次发送时走 POST /sessions 带 build 新建，之后 GET 接着用它；
 * 每人各自一个；查看者 403；模块关掉 403 module_disabled；回收站里的会话不再接着用。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb } from "./helpers/db.ts";
import { startApp } from "./helpers/scripted-model.ts";

await setupTestDb("modules-session");
await import("../server/assets/hooks");
const app = await startApp();
after(async () => {
  await app.close();
  await teardownTestDb();
});

test("AI 面板的会话：GET 不建会话、发送时建、接着用、每人各自、权限与开关", async () => {
  const created = await app.request("/forms", "POST", { name: "满意度调查" });
  assert.ok(created.status < 300, JSON.stringify(created.body));
  const formId = created.body.id as string;
  const path = `/modules/form/session?assetId=${encodeURIComponent(formId)}`;
  const createFor = (as?: unknown) => app.request("/sessions", "POST", { name: "改「满意度调查」", build: { kind: "form", target: { id: formId } } }, as as never);
  const countSessions = async () => (await app.request("/sessions?limit=100")).body.items?.length ?? 0;

  const before = await countSessions();
  const first = await app.request(path);
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.session, null, "打开编辑器不建会话");
  assert.deepEqual(first.body.sessions, []);
  await app.request(path);
  assert.equal(await countSessions(), before, "GET 多少次都不建会话");

  // 面板第一次发送：POST /sessions 带 build
  const made = await createFor();
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const sid = made.body.id as string;
  const detail = await app.request(`/sessions/${sid}`);
  assert.equal(detail.body.session.build.kind, "form");
  assert.equal(detail.body.session.build.target.id, formId);
  assert.equal(detail.body.session.build.active, true);

  const again = await app.request(path);
  assert.equal(again.body.session.id, sid, "再打开接着用");
  assert.equal(again.body.session.name, "改「满意度调查」");

  const second = await createFor();
  const both = await app.request(path);
  assert.equal(both.body.session.id, second.body.id, "最近的在前");
  assert.deepEqual(both.body.sessions.map((s: any) => s.id).sort(), [sid, second.body.id].sort(), "历史里两段都在");

  // 另一个编辑者：看不到别人的会话
  const editor = await app.addMember("editor");
  const theirs = await app.request(path, "GET", undefined, editor);
  assert.equal(theirs.status, 200, JSON.stringify(theirs.body));
  assert.equal(theirs.body.session, null);

  // 查看者不能让 AI 改（GET 与建会话都拒）
  const viewer = await app.addMember("viewer");
  assert.equal((await app.request(path, "GET", undefined, viewer)).status, 403);
  assert.equal((await createFor(viewer)).status, 403);

  // 回收站里的会话不再接着用
  await app.request(`/sessions/${second.body.id}`, "DELETE");
  const afterTrash = await app.request(path);
  assert.equal(afterTrash.body.session.id, sid);

  // 模块关掉
  await app.request("/modules/form", "PUT", { enabled: false });
  const off = await app.request(path);
  assert.equal(off.status, 403);
  assert.equal(off.body.code, "module_disabled");
  assert.equal((await createFor()).status, 403);
  await app.request("/modules/form", "PUT", { enabled: true });

  // 不认识的模块、缺 assetId
  assert.equal((await app.request(`/modules/page/session?assetId=${formId}`)).status, 404);
  assert.equal((await app.request("/modules/form/session")).status, 400);
});
