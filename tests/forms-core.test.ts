/**
 * 表单核心（docs/superpowers/specs/2026-11-18-official-modules-design.md §7、§6.3）：
 * 草稿 / 修订号（乐观锁）/ 版本 / 发布 / 回滚 / 状态 / 预览链接 / 提交密钥的 REST，以及 AI 编辑层的表单适配器（repairForm 保住老题 key 与选项 value）。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace, countRows } from "./helpers/db.ts";
import { startApp } from "./helpers/scripted-model.ts";

await setupTestDb("forms-core");
await import("../server/assets/hooks");
const app = await startApp();
const { formAdapter } = await import("../server/forms/adapter.ts");
const { adapterFor } = await import("../server/modules/adapter.ts");
import type { FormDef } from "../shared/forms/form.ts";
import type { EditableForm } from "../shared/forms/aiEdit.ts";

after(async () => {
  await app.close();
  await teardownTestDb();
});

async function create(body: Record<string, unknown> = { name: "满意度调查", template: "nps" }) {
  const r = await app.request("/forms", "POST", body);
  assert.equal(r.status, 200, r.text);
  return r.body as { id: string; draftRev: number; draft: FormDef; status: string; code: string | null };
}

test("create from template and publish v1", async () => {
  const f = await create();
  assert.equal(f.status, "draft");
  assert.equal(f.code, null);
  assert.ok(f.draft.steps.length > 0);
  const p = await app.request(`/forms/${f.id}/publish`, "POST", { note: "首发" });
  assert.equal(p.status, 200, p.text);
  assert.equal(p.body.version, 1);
  const g = await app.request(`/forms/${f.id}`);
  assert.equal(g.status, 200);
  assert.equal(g.body.publishedVersion, 1);
  assert.equal(g.body.status, "collecting");
  assert.match(g.body.code, /^[a-z0-9]{10}$/);
  assert.equal("submitKeyHash" in g.body, false);
  // 再发布一次：code 不变、版本 +1
  const p2 = await app.request(`/forms/${f.id}/publish`, "POST", {});
  assert.equal(p2.body.version, 2);
  assert.equal((await app.request(`/forms/${f.id}`)).body.code, g.body.code);
  const list = await app.request("/forms");
  assert.ok(list.body.forms.some((x: any) => x.id === f.id && x.publishedVersion === 2));
  // 暂停 / 恢复
  assert.equal((await app.request(`/forms/${f.id}/status`, "POST", { status: "paused" })).body.status, "paused");
  assert.equal((await app.request(`/forms/${f.id}/status`, "POST", { status: "collecting" })).body.status, "collecting");
});

test("draft save conflict", async () => {
  const f = await create({ name: "冲突" });
  const def = { ...f.draft, title: { "zh-CN": "改一下" } };
  const ok = await app.request(`/forms/${f.id}/draft`, "PUT", { baseRev: f.draftRev, def });
  assert.equal(ok.status, 200, ok.text);
  assert.equal(ok.body.rev, f.draftRev + 1);
  // 修订记录：source user，快照是改之前的草稿
  assert.equal(await countRows("module_revisions", { assetId: f.id, source: "user" }), 1);
  const stale = await app.request(`/forms/${f.id}/draft`, "PUT", { baseRev: f.draftRev, def });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.code, "stale_rev");
});

test("ai edit keeps existing keys and option values", async () => {
  assert.equal(adapterFor("form"), formAdapter, "表单适配器已注册");
  const { ctx } = await seedWorkspace({ workspaceId: "ws_forms_ai", userId: "u_forms_ai" });
  const c = await formAdapter.create(ctx, { name: "AI 改", initial: "nps" });
  const r0 = await formAdapter.read(ctx, c.id);
  const content = r0.content as EditableForm;
  const q1 = content.steps.flatMap((s) => s.items).find((it) => it.kind === "question" && "options" in it) as any;
  assert.ok(q1, "模板里有一道选择题");
  const oldKey = q1.key;
  const oldValue = q1.options[0].value;
  const changed: EditableForm = JSON.parse(JSON.stringify(content));
  const cq = changed.steps.flatMap((s) => s.items).find((it) => it.id === q1.id) as any;
  cq.key = "renamed_by_ai";
  cq.options[0].value = "changed_value";
  cq.title = { ...cq.title, "zh-CN": "AI 改过的题目" };
  const r = await formAdapter.applyChange(ctx, c.id, r0.rev, changed, "改题目");
  assert.equal(r.rev, r0.rev + 1);
  const after = (await formAdapter.read(ctx, c.id)).content as EditableForm;
  const aq = after.steps.flatMap((s) => s.items).find((it) => it.id === q1.id) as any;
  assert.equal(aq.key, oldKey);
  assert.equal(aq.options[0].value, oldValue);
  assert.ok(r.summary.some((s) => s.includes("修改题目「AI 改过的题目」")), r.summary.join("\n"));
  assert.ok((r.event.form as FormDef).steps.length > 0);
  // baseRev 过期 → stale_rev
  await assert.rejects(formAdapter.applyChange(ctx, c.id, r0.rev, changed, "再改"), (e: any) => e.code === "stale_rev");
  // 快照与撤回
  const snap = await formAdapter.snapshot(ctx, c.id);
  const back = await formAdapter.restore(ctx, c.id, JSON.stringify({ ...JSON.parse(snap.snapshot), title: { "zh-CN": "撤回后" } }), snap.rev);
  assert.equal(back.rev, snap.rev + 1);
  // 发布预览：首次发布、无阻止项、地址是 /f/<code>
  const pv = await formAdapter.publishPreview(ctx, c.id, "publish");
  assert.deepEqual(pv.blocking, []);
  assert.match(pv.summary[0], /^首次发布，共 \d+ 题$/);
  // 确认卡按用户的界面语言写
  const { repo } = await import("../server/db/data-source.ts");
  const { Users } = await import("../server/db/entities.ts");
  await repo(Users).update({ id: "u_forms_ai" }, { locale: "en" });
  assert.match((await formAdapter.publishPreview(ctx, c.id, "publish")).summary[0], /^First publish, \d+ question/);
  await repo(Users).update({ id: "u_forms_ai" }, { locale: "zh" });
  const pub = await formAdapter.publish(ctx, c.id, "publish");
  assert.equal(pub.version, 1);
  assert.match(pub.url!, /\/f\/[a-z0-9]{10}$/);
  const st: any = await formAdapter.stats(ctx, c.id);
  assert.equal(st.total, 0);
  assert.equal(st.complete, 0);
});

test("viewer cannot edit", async () => {
  const f = await create({ name: "只读" });
  const viewer = await app.addMember("viewer");
  const r = await app.request(`/forms/${f.id}/draft`, "PUT", { baseRev: f.draftRev, def: f.draft }, viewer);
  assert.equal(r.status, 403);
  const p = await app.request(`/forms/${f.id}/publish`, "POST", {}, viewer);
  assert.equal(p.status, 403);
  // 查看者能读
  assert.equal((await app.request(`/forms/${f.id}`, "GET", undefined, viewer)).status, 200);
});

test("rollback republishes old version", async () => {
  const f = await create({ name: "回滚", template: "csat" });
  const v1Title = f.draft.title;
  assert.equal((await app.request(`/forms/${f.id}/publish`, "POST", {})).body.version, 1);
  const g = await app.request(`/forms/${f.id}`);
  const saved = await app.request(`/forms/${f.id}/draft`, "PUT", { baseRev: g.body.draftRev, def: { ...g.body.draft, title: { "zh-CN": "第二版" } } });
  assert.equal(saved.status, 200, saved.text);
  assert.equal((await app.request(`/forms/${f.id}/publish`, "POST", {})).body.version, 2);
  const diff = await app.request(`/forms/${f.id}/versions/2/diff`);
  assert.equal(diff.status, 200, diff.text);
  assert.ok(diff.body.summary.some((s: string) => s.includes("第二版")));
  const diffEn = await app.request(`/forms/${f.id}/versions/2/diff`, "GET", undefined, { headers: { "x-locale": "en" } });
  assert.ok(diffEn.body.summary.includes("Form title changed to “第二版”"), diffEn.text);
  const rb = await app.request(`/forms/${f.id}/rollback`, "POST", { version: 1 });
  assert.equal(rb.status, 200, rb.text);
  assert.equal(rb.body.version, 3);
  const now = await app.request(`/forms/${f.id}`);
  assert.deepEqual(now.body.draft.title, v1Title);
  assert.equal(now.body.publishedVersion, 3);
  const vs = await app.request(`/forms/${f.id}/versions`);
  assert.deepEqual(vs.body.versions.map((v: any) => v.version), [3, 2, 1]);
});

test("preview link, submit key, settings", async () => {
  const f = await create({ name: "链接" });
  const a = await app.request(`/forms/${f.id}/preview-link`, "POST");
  assert.equal(a.status, 200, a.text);
  assert.match(a.body.url, /\/f\/p\/[A-Za-z0-9]{24}$/);
  assert.equal((await app.request(`/forms/${f.id}/preview-link`, "POST")).body.url, a.body.url, "再取还是同一个");
  const reset = await app.request(`/forms/${f.id}/preview-link`, "DELETE");
  assert.notEqual(reset.body.url, a.body.url);
  const k = await app.request(`/forms/${f.id}/submit-key`, "POST");
  assert.match(k.body.key, /^sk_[A-Za-z0-9]{24}$/);
  const g = await app.request(`/forms/${f.id}`);
  assert.equal(g.body.hasSubmitKey, true);
  assert.equal(JSON.stringify(g.body).includes(k.body.key), false);
  const s = await app.request(`/forms/${f.id}/settings`, "PUT", { settings: { collect: { maxResponses: 100 }, ontology: { leads: false } } });
  assert.equal(s.status, 200, s.text);
  assert.equal(s.body.settings.collect.maxResponses, 100);
  assert.equal(s.body.settings.ontology.leads, false);
  assert.equal(s.body.settings.ontology.responses, true);
  assert.equal(s.body.draft.settings.maxResponses, 100, "草稿里的收集规则跟着设置");
  const bad = await app.request(`/forms/${f.id}/settings`, "PUT", { settings: { collect: { forward: { enabled: true, url: "http://x.test" } } } });
  assert.equal(bad.status, 400);
});

test("concurrent publish: no 500, versions match successes", async () => {
  const f = await create({ name: "并发", template: "nps" });
  const rs = await Promise.all([1, 2, 3].map(() => app.request(`/forms/${f.id}/publish`, "POST", {})));
  for (const r of rs) assert.ok(r.status === 200 || (r.status === 409 && r.body.code === "stale_rev"), r.text);
  const ok = rs.filter((r) => r.status === 200).length;
  assert.ok(ok >= 1);
  assert.equal((await app.request(`/forms/${f.id}/versions`)).body.versions.length, ok);
});

test("forward header values are masked for non-editors", async () => {
  const f = await create({ name: "转发" });
  const s = await app.request(`/forms/${f.id}/settings`, "PUT", { settings: { collect: { forward: { enabled: true, url: "https://hook.example.test/x", headers: [{ name: "Authorization", value: "Bearer secret-123" }] } } } });
  assert.equal(s.status, 200, s.text);
  assert.equal(s.body.settings.collect.forward.headers[0].value, "Bearer secret-123", "编辑者看得到");
  const viewer = await app.addMember("viewer");
  const g = await app.request(`/forms/${f.id}`, "GET", undefined, viewer);
  assert.equal(g.status, 200);
  assert.equal(g.text.includes("secret-123"), false);
  assert.equal(g.body.settings.collect.forward.headers[0].name, "Authorization");
});
