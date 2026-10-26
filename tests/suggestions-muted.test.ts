// 缺什么自己提（流 g，设计 §3）：「不再提」的建议在「设置 → 个性化」里能恢复——只给所有者；恢复后从头算。sqlite / pg 都跑。
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb } from "./helpers/db.ts";
import { startApp } from "./helpers/scripted-model.ts";
import { addMember } from "./helpers/apps.ts";

await setupTestDb("suggestions-muted");
const app = await startApp();
after(async () => {
  await app.close();
  await teardownTestDb();
});
const { repo } = await import("../server/db/data-source.ts");
const { Suggestions } = await import("../server/db/entities.ts");
const S = await import("../server/suggestions/service.ts");
const ws = app.workspace;

test("所有者列出不再提的、恢复后从头算；成员 403", async () => {
  const r = (await S.recordSuggestion({ workspaceId: ws, userId: "u1", sessionId: "s1", runId: "r1" }, { kind: "skill", term: "周报整理", wished: true }))!;
  await repo(Suggestions).update({ id: r.id }, { status: "muted", decidedAt: Date.now() });
  const list = await app.request("/suggestions/muted");
  assert.equal(list.status, 200, list.text);
  assert.deepEqual(
    list.body.items.map((x: { id: string; title: { m: string } }) => [x.id, x.title.m]),
    [[r.id, "把「{term}」存成技能"]],
  );
  const member = await addMember(ws, "u_mute_member", "member");
  const { mutedSuggestions, unmuteSuggestion } = S;
  await assert.rejects(mutedSuggestions(member as never), /只有所有者/);
  await assert.rejects(unmuteSuggestion(member as never, r.id), /只有所有者/);
  const u = await app.request(`/suggestions/${r.id}/unmute`, "POST", {});
  assert.equal(u.status, 200, u.text);
  const row = await repo(Suggestions).findOneByOrFail({ id: r.id });
  assert.equal(row.status, "open");
  assert.equal(row.wishedBy, null, "从头算");
  assert.equal((await app.request("/suggestions/muted")).body.items.length, 0);
  assert.equal((await app.request(`/suggestions/${r.id}/unmute`, "POST", {})).status, 404);
});
