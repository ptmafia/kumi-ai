/**
 * 官方模块地基（docs/superpowers/specs/2026-11-18-official-modules-design.md §4、§5、§10）：
 * 注册表、两种资产类型 form / landing_page 的彻底删除清业务表、工作空间级模块开关（所有者可改）、一次性模型调用的测试替身。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { countRows, insertRow, setupTestDb, teardownTestDb } from "./helpers/db.ts";
import { startApp } from "./helpers/scripted-model.ts";

await setupTestDb("official-modules-foundation");
await import("../server/assets/hooks");
const app = await startApp();
after(async () => {
  await app.close();
  await teardownTestDb();
});

test("registry lists landing_page, form and plan", async () => {
  const { OFFICIAL_MODULES, moduleOf } = await import("../shared/modules/registry.ts");
  assert.deepEqual(
    OFFICIAL_MODULES.map((m) => m.id),
    ["landing_page", "form", "plan"],
  );
  assert.equal(moduleOf("form"), "form");
  assert.equal(moduleOf("landing_page"), "landing_page");
  assert.equal(moduleOf("page"), null);
});

test("asset kinds create, trash and purge clean business rows", async () => {
  const { createAsset, purgeAsset, trashAsset, getAsset } = await import("../server/assets/repo.ts");
  const ws = (await app.request("/bootstrap")).body;
  const ctx = { workspaceId: ws.workspace.id, userId: ws.user.id, role: "owner" as const };
  const form = await createAsset(ctx, "form", "满意度调查", {});
  assert.equal(form.visibility, "edit", "表单默认分享到工作空间（编辑者可改、查看者只读）");
  const page = await createAsset(ctx, "landing_page", "春季上新", {});
  assert.equal(page.visibility, "private", "落地页默认私有");
  const now = Date.now();
  await insertRow("forms", { id: form.id, workspaceId: ctx.workspaceId, draftSha: "", draftSize: 0, draftRev: 1, code: "abc123", status: "draft", publishedVersion: null, settings: "{}", submitKeyHash: null, previewToken: null, updatedAt: now });
  await insertRow("form_responses", { id: "fr_1", formId: form.id, workspaceId: ctx.workspaceId, version: 1, answers: "{}", locale: "zh", status: "complete", endingId: null, durationMs: 1000, source: "link", clientId: "c1", meta: "{}", objectId: null, createdAt: now, updatedAt: now });
  await insertRow("module_media", { id: "mm_1", workspaceId: ctx.workspaceId, ownerAssetId: form.id, sha256: "a".repeat(64), mime: "image/png", bytes: 10, createdAt: now });
  await insertRow("module_revisions", { assetId: form.id, rev: 1, workspaceId: ctx.workspaceId, label: "init", source: "user", snapshotSha: "", snapshotSize: 0, sessionId: null, createdAt: now });
  // 可进回收站
  await trashAsset(ctx, form.id);
  assert.ok((await getAsset(ctx, form.id, { includeDeleted: true, withData: false })).deletedAt);
  assert.equal(await countRows("forms", { id: form.id }), 1, "进回收站不删业务数据");
  await purgeAsset(ctx, form.id);
  assert.equal(await countRows("forms", { id: form.id }), 0);
  assert.equal(await countRows("form_responses", { formId: form.id }), 0);
  assert.equal(await countRows("module_media", { ownerAssetId: form.id }), 0);
  assert.equal(await countRows("module_revisions", { assetId: form.id }), 0);

  await insertRow("landing_pages", { id: page.id, workspaceId: ctx.workspaceId, draftSha: "", draftSize: 0, draftRev: 1, slug: "spring", publishedVersion: null, publishedUrl: null, host: "kumi", settings: "{}", updatedAt: now });
  await insertRow("landing_page_stats", { pageId: page.id, day: "2026-11-18", kind: "view", key: "", workspaceId: ctx.workspaceId, count: 3 });
  await insertRow("landing_page_versions", { pageId: page.id, version: 1, workspaceId: ctx.workspaceId, sourceSha: "", sourceSize: 0, compiledSha: null, compiledSize: null, compilerVersion: "1.0.1", issues: "[]", note: null, createdBy: ctx.userId, createdAt: now, published: 0 });
  await purgeAsset(ctx, page.id);
  assert.equal(await countRows("landing_pages", { id: page.id }), 0);
  assert.equal(await countRows("landing_page_stats", { pageId: page.id }), 0);
  assert.equal(await countRows("landing_page_versions", { pageId: page.id }), 0);
});

test("module settings default on and owner-only", async () => {
  const before = await app.request("/modules");
  assert.equal(before.status, 200, before.text);
  assert.deepEqual(
    before.body.modules.map((m: any) => [m.id, m.enabled]),
    [
      ["landing_page", true],
      ["form", true],
      ["plan", true],
    ],
  );
  assert.equal(typeof before.body.modules[0].count, "number");
  const editor = await app.addMember("editor");
  const denied = await app.request("/modules/form", "PUT", { enabled: false }, editor);
  assert.equal(denied.status, 403, denied.text);
  const off = await app.request("/modules/form", "PUT", { enabled: false });
  assert.equal(off.status, 200, off.text);
  const list = await app.request("/modules", "GET", undefined, editor);
  assert.equal(list.body.modules.find((m: any) => m.id === "form").enabled, false);
  assert.equal(list.body.modules.find((m: any) => m.id === "landing_page").enabled, true);
  const bad = await app.request("/modules/page", "PUT", { enabled: false });
  assert.equal(bad.status, 404, bad.text);
});

test("completeOnce uses test double", async () => {
  const { completeOnce, _setCompleteOnceForTests } = await import("../server/engine/complete.ts");
  _setCompleteOnceForTests(async () => "ok");
  try {
    const out = await completeOnce({ workspaceId: "w", userId: "u", role: "owner" }, { system: "s", user: "u" }, { source: "conversation", sourceRef: "x" });
    assert.equal(out, "ok");
  } finally {
    _setCompleteOnceForTests(null);
  }
});

test("module routes round-trip through hash", async () => {
  const { parseHash, toHash } = await import("../src/app/routes.ts");
  const { assetRoute } = await import("../src/app/assetRoute.ts");
  const cases: [string, unknown][] = [
    ["#/forms", { name: "forms" }],
    ["#/forms/new", { name: "formNew" }],
    ["#/forms/form_1", { name: "formEdit", id: "form_1" }],
    ["#/forms/form_1/publish/embed", { name: "formEdit", id: "form_1", tab: "publish", section: "embed" }],
    ["#/forms/form_1/analytics", { name: "formEdit", id: "form_1", tab: "analytics" }],
    ["#/landing-pages", { name: "landingPages" }],
    ["#/landing-pages/new", { name: "landingPageNew" }],
    ["#/landing-pages/lp_1/data", { name: "landingPageEdit", id: "lp_1", tab: "data" }],
    // 「优化」页签（A/B 测试与站内触达）
    ["#/landing-pages/lp_1/optimize", { name: "landingPageEdit", id: "lp_1", tab: "optimize" }],
    // 发布页的分区（SEO 与分享、页面体检）
    ["#/landing-pages/lp_1/publish/seo", { name: "landingPageEdit", id: "lp_1", tab: "publish", section: "seo" }],
    // 编辑器打开时开着区块数据层（发布页「在编辑器里看区块数据」）
    ["#/landing-pages/lp_1/edit/data", { name: "landingPageEdit", id: "lp_1", section: "data" }],
  ];
  for (const [hash, route] of cases) {
    assert.deepEqual(parseHash(hash), route, hash);
    assert.equal(toHash(route as never), hash);
  }
  assert.deepEqual(parseHash("#/forms/form_1/bogus"), { name: "formEdit", id: "form_1" });
  assert.deepEqual(assetRoute("form", "form_1"), { name: "formEdit", id: "form_1" });
  assert.deepEqual(assetRoute("landing_page", "lp_1"), { name: "landingPageEdit", id: "lp_1" });
});
