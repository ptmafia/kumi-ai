/**
 * 编辑器 AI 面板绑定的会话（GET /api/modules/:module/session，server/modules/session.ts；设计 §6.1）：
 * 没有就新开（标题「改「名称」」、在搭建模式里、target 是这份资产），再打开接着用同一个；new=1 新开；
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

test("AI 面板的会话：新开、接着用、new=1、每人各自、权限与开关", async () => {
  const created = await app.request("/forms", "POST", { name: "满意度调查" });
  assert.ok(created.status < 300, JSON.stringify(created.body));
  const formId = created.body.id as string;
  const path = (extra = "") => `/modules/form/session?assetId=${encodeURIComponent(formId)}${extra}`;

  const first = await app.request(path());
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.created, true);
  const sid = first.body.sessionId as string;
  const detail = await app.request(`/sessions/${sid}`);
  assert.equal(detail.body.session.name, "改「满意度调查」");
  assert.equal(detail.body.session.build.kind, "form");
  assert.equal(detail.body.session.build.target.id, formId);
  assert.equal(detail.body.session.build.active, true);

  const again = await app.request(path());
  assert.equal(again.body.sessionId, sid, "再打开接着用");
  assert.equal(again.body.created, false);

  const fresh = await app.request(path("&new=1"));
  assert.notEqual(fresh.body.sessionId, sid);
  assert.deepEqual(
    fresh.body.sessions.map((s: any) => s.id).sort(),
    [sid, fresh.body.sessionId].sort(),
    "历史里两段都在",
  );

  // 另一个编辑者：自己的会话，不打开别人的
  const editor = await app.addMember("editor");
  const theirs = await app.request(path(), "GET", undefined, editor);
  assert.equal(theirs.status, 200, JSON.stringify(theirs.body));
  assert.ok(![sid, fresh.body.sessionId].includes(theirs.body.sessionId));
  assert.equal(theirs.body.sessions.length, 1);

  // 查看者不能让 AI 改
  const viewer = await app.addMember("viewer");
  assert.equal((await app.request(path(), "GET", undefined, viewer)).status, 403);

  // 回收站里的会话不再接着用
  await app.request(`/sessions/${fresh.body.sessionId}`, "DELETE");
  const afterTrash = await app.request(path());
  assert.notEqual(afterTrash.body.sessionId, fresh.body.sessionId);

  // 模块关掉
  await app.request("/modules/form", "PUT", { enabled: false });
  const off = await app.request(path());
  assert.equal(off.status, 403);
  assert.equal(off.body.code, "module_disabled");
  await app.request("/modules/form", "PUT", { enabled: true });

  // 不认识的模块、缺 assetId
  assert.equal((await app.request(`/modules/page/session?assetId=${formId}`)).status, 404);
  assert.equal((await app.request("/modules/form/session")).status, 400);
});
