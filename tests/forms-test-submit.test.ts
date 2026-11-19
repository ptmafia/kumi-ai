/**
 * 发送测试答卷（POST /api/forms/:id/test-submit，发布面「提交接口」；照 survey-form testSubmission）：
 * 按线上版本用示例答案走一遍公开提交的检查（收集状态、答案校验），不入库——不计入分析、不进本体、不转发。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, countRows } from "./helpers/db.ts";
import { startApp } from "./helpers/scripted-model.ts";
import { createBlankForm, createQuestion, allQuestions } from "../shared/forms/form.ts";
import { sampleAnswers } from "../shared/forms/sampleAnswers.ts";

await setupTestDb("forms-test-submit");
await import("../server/assets/hooks");
const app = await startApp();

after(async () => {
  await app.close();
  await teardownTestDb();
});

test("sample answers cover every question with valid values", () => {
  const def = createBlankForm("zh-CN", "t");
  const multi = createQuestion("multiple", "m");
  if (multi.type === "multiple") multi.minSelect = 2;
  def.steps[0]!.items = [createQuestion("nps", "n"), multi, createQuestion("email", "e"), createQuestion("consent", "c"), createQuestion("matrix", "x")];
  const a = sampleAnswers(def);
  assert.deepEqual(Object.keys(a).sort(), allQuestions(def).map(({ q }) => q.key).sort());
  assert.equal(a.n, 9);
  assert.equal((a.m as string[]).length, 2);
  assert.equal(a.e, "test@example.com");
});

test("test submit: not published, accepted without storing, paused, viewer forbidden", async () => {
  const f = (await app.request("/forms", "POST", { name: "测试提交", template: "nps" })).body as { id: string };
  const before = await app.request(`/forms/${f.id}/test-submit`, "POST", {});
  assert.equal(before.status, 200, before.text);
  assert.equal(before.body.status, 409);
  assert.equal(before.body.code, "form_not_published");

  assert.equal((await app.request(`/forms/${f.id}/publish`, "POST", {})).status, 200);
  const ok = await app.request(`/forms/${f.id}/test-submit`, "POST", {});
  assert.equal(ok.body.status, 200, ok.text);
  assert.equal(ok.body.code, null);
  assert.equal(typeof ok.body.ms, "number");
  assert.equal(await countRows("form_responses", { formId: f.id }), 0, "测试答卷不入库");
  assert.equal((await app.request(`/forms/${f.id}/stats?status=all`)).body.total, 0);

  await app.request(`/forms/${f.id}/status`, "POST", { status: "paused" });
  const paused = await app.request(`/forms/${f.id}/test-submit`, "POST", {});
  assert.equal(paused.body.status, 409);
  assert.equal(paused.body.code, "form_paused");
  assert.ok(paused.body.message);

  const viewer = await app.addMember("viewer");
  assert.equal((await app.request(`/forms/${f.id}/test-submit`, "POST", {}, viewer)).status, 403);
});
