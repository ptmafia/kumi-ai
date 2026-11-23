/** 数据保留期清理（审查 D2）：过了保留期且已结束的运行，清掉它们的事件 / 追踪 / 命令 / 幂等记录（运行行本身保留作历史）；过期的登录会话、OAuth state、应用令牌、邀请清掉；在跑的运行与审计日志不动。 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow, findRows, countRows } from "./helpers/db.ts";

await setupTestDb("retention");
after(async () => {
  await teardownTestDb();
});
const { runRetention } = await import("../server/engine/retention");
const { now } = await import("../server/store");
const { ctx } = await seedWorkspace({ workspaceId: "ws_ret", userId: "u_ret", name: "R" });
const DAY = 86_400_000;
const old = now() - 100 * DAY;

async function seedRun(id: string, status: string, createdAt: number) {
  await insertRow("sessions", { id: "s_" + id, workspaceId: "ws_ret", agentId: "a", name: id, createdAt, updatedAt: createdAt });
  await insertRow("runs", { id, workspaceId: "ws_ret", sessionId: "s_" + id, status, mode: "live", snapshot: "{}", createdAt });
  await insertRow("events", { workspaceId: "ws_ret", runId: id, type: "x", data: "{}", createdAt });
  await insertRow("spans", { id: "sp_" + id, workspaceId: "ws_ret", runId: id, parentId: null, name: "n", attributes: "{}", startedAt: createdAt, endedAt: createdAt, status: "ok", error: null });
  await insertRow("run_commands", { id: "cmd_" + id, workspaceId: "ws_ret", runId: id, kind: "steer", payload: "{}", createdAt, handledAt: createdAt, result: null });
}

test("只清过了保留期、已结束的运行的明细；运行行、近期的、还在跑的都保留", async () => {
  await seedRun("run_old_done", "completed", old);
  await seedRun("run_old_running", "running", old + 1000);
  await seedRun("run_new_done", "completed", now());
  const r = await runRetention({ days: 90 });
  assert.equal(r.runs, 1);
  assert.equal(await countRows("events", { runId: "run_old_done" }), 0);
  assert.equal(await countRows("spans", { runId: "run_old_done" }), 0);
  assert.equal(await countRows("run_commands", { runId: "run_old_done" }), 0);
  assert.equal(await countRows("runs", { id: "run_old_done" }), 1, "运行行保留");
  assert.equal(await countRows("events", { runId: "run_old_running" }), 1);
  assert.equal(await countRows("events", { runId: "run_new_done" }), 1);
  assert.equal((await runRetention({ days: 90 })).runs, 0, "游标推进，不重复扫描");
  // 当时还在跑的运行结束后，下一次清理会处理它（游标停在它前面，没有跳过）
  const { repo } = await import("../server/db/data-source.ts");
  const { Runs } = await import("../server/db/entities.ts");
  await repo(Runs).update({ id: "run_old_running" }, { status: "interrupted" });
  assert.equal((await runRetention({ days: 90 })).runs, 1);
  assert.equal(await countRows("events", { runId: "run_old_running" }), 0);
});

test("过期的登录会话 / OAuth state / 应用令牌清掉，未过期的保留", async () => {
  await insertRow("auth_sessions", { token: "t_old", userId: "u_ret", expiresAt: now() - 1000 });
  await insertRow("auth_sessions", { token: "t_live", userId: "u_ret", expiresAt: now() + DAY });
  await insertRow("oauth_states", { state: "st_old", workspaceId: "ws_ret", resourceId: "r", userId: "u_ret", expiresAt: now() - 1000 });
  await insertRow("app_tokens", { tokenHash: "h".repeat(64), workspaceId: "ws_ret", userId: "u_ret", appRef: "res:x", scopes: "[]", readOnly: false, expiresAt: now() - 1000, createdAt: old });
  const r = await runRetention({ days: 90 });
  assert.ok(r.expired >= 3);
  assert.deepEqual((await findRows("auth_sessions", {})).map((x: any) => x.token), ["t_live"]);
  assert.equal(await countRows("oauth_states", { state: "st_old" }), 0);
  assert.equal(await countRows("app_tokens", {}), 0);
});

test("同一毫秒创建的多个运行跨批次也都会被清（游标是 (createdAt, id)，不会因为时间相同跳过）", async () => {
  const t = now() - 95 * DAY; // 游标之后、仍在保留期之外
  for (const id of ["run_tie_a", "run_tie_b", "run_tie_c"]) await seedRun(id, "completed", t);
  const r = await runRetention({ days: 90, batch: 1 });
  assert.ok(r.runs >= 3, JSON.stringify(r));
  for (const id of ["run_tie_a", "run_tie_b", "run_tie_c"]) assert.equal(await countRows("events", { runId: id }), 0, id);
});

test("回收站：超过 30 天的彻底删除（目录连同内容），近期的保留；在跑的会话跳过不报错", async () => {
  const { createAsset, trashAsset } = await import("../server/assets/repo");
  const { repo } = await import("../server/db/data-source.ts");
  const { Assets } = await import("../server/db/entities.ts");
  const folder = await createAsset(ctx, "folder", "旧目录", {});
  const inner = await createAsset(ctx, "page", "里面的页面", { content: "<p>x</p>" }, { parentId: folder.id });
  const recent = await createAsset(ctx, "page", "刚删的", { content: "<p>y</p>" });
  await trashAsset(ctx, folder.id);
  await trashAsset(ctx, recent.id);
  await repo(Assets).update({ id: folder.id }, { deletedAt: now() - 31 * DAY });
  await repo(Assets).update({ id: inner.id }, { deletedAt: now() - 31 * DAY });
  // 在跑的会话进了回收站且已过期：清理跳过它（下次再试），不影响其他资产
  await insertRow("sessions", { id: "s_busy", workspaceId: "ws_ret", agentId: "a", name: "busy", activeRun: "run_busy", createdAt: old, updatedAt: old });
  await repo(Assets).update({ id: "s_busy" }, { deletedAt: now() - 40 * DAY });
  const r = await runRetention({ days: 90 });
  assert.ok(r.trash >= 1, JSON.stringify(r));
  assert.equal(await countRows("assets", { id: folder.id }), 0);
  assert.equal(await countRows("assets", { id: inner.id }), 0);
  assert.equal(await countRows("asset_pages", { id: inner.locatorId }), 0, "明细一起删");
  assert.equal(await countRows("assets", { id: recent.id }), 1);
  assert.equal(await countRows("assets", { id: "s_busy" }), 1);
  assert.equal(await countRows("sessions", { id: "s_busy" }), 1);
});

test("文件正文回收：没有任何资产（含历史版本、回收站）引用、且超过 7 天的才删；商店快照目录不动", async () => {
  const { mkdir, writeFile, utimes } = await import("node:fs/promises");
  const { existsSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { dataDir, addResource, updateResource } = await import("../server/store");
  const dir = join(dataDir, "artifacts", "ws_ret");
  const storeDir = join(dataDir, "artifacts", "__store__");
  await mkdir(dir, { recursive: true });
  await mkdir(storeDir, { recursive: true });
  const h = (c: string) => c.repeat(64);
  const blob = async (d: string, name: string, ageDays: number) => {
    await writeFile(join(d, name), "x");
    const t = new Date(Date.now() - ageDays * DAY);
    await utimes(join(d, name), t, t);
  };
  for (const [name, age] of [[h("a"), 10], [h("b"), 10], [h("c"), 10], [h("d"), 1], [h("e"), 10]] as const) await blob(dir, name, age);
  await blob(dir, h("f") + ".tmp-1-abc", 3);
  await blob(storeDir, h("9"), 100);
  // 正文是直接写进目录的（模拟 storeAssetBytes）：登记持有人，文件资产才能引用它（产品稳定性审查 C1）
  const { recordBlobHolder } = await import("../server/assets/blobs");
  const { countRows } = await import("./helpers/db.ts");
  for (const c of ["a", "b", "c"]) await recordBlobHolder(ctx, h(c));
  const file = await addResource(ctx, "artifact", "报告.pdf", { format: "file", content: "", fileName: "报告.pdf", mimeType: "application/pdf", size: 1, sha: h("a"), description: "", agentId: "", sessionId: "" } as any);
  await updateResource(ctx, file.id, file.name, { ...file.data, sha: h("b") }); // h("a") 只在历史版本里
  const app = await addResource(ctx, "artifact", "应用", { format: "app", content: "", bundleSha: h("e"), description: "", agentId: "", sessionId: "" } as any);
  void app;
  const r = await runRetention({ days: 90 });
  assert.ok(existsSync(join(dir, h("a"))), "历史版本引用的保留");
  assert.ok(existsSync(join(dir, h("b"))), "当前版本引用的保留");
  assert.ok(!existsSync(join(dir, h("c"))), "无人引用且超过 7 天的删除");
  assert.ok(existsSync(join(dir, h("d"))), "新写入的（可能还没登记到资产）保留");
  assert.ok(existsSync(join(dir, h("e"))), "应用构建产物保留");
  assert.ok(!existsSync(join(dir, h("f") + ".tmp-1-abc")), "残留的临时文件删除");
  assert.ok(existsSync(join(storeDir, h("9"))), "商店快照不动");
  assert.ok(r.blobs >= 2, JSON.stringify(r));
  assert.equal(await countRows("blob_holders", { workspaceId: "ws_ret", sha: h("c") }), 0, "正文删了，持有记录一并删");
  assert.equal(await countRows("blob_holders", { workspaceId: "ws_ret", sha: h("a") }), 1, "还在的正文持有记录保留");
});

test("站内触达的创意（onsite_messages.creativeSha，计划 2026-11-22-ptengine-native Task 27）：还登记着就不回收，行删了才放掉", async () => {
  const { putBlob } = await import("../server/blobs/store.ts");
  const { releaseBlob } = await import("../server/engine/retention.ts");
  const blob = await putBlob("ws_ret", JSON.stringify({ kind: "popup-editor", v: 1, source: "<!-- t27 -->", envelope: {} }));
  const t = now();
  const { repo } = await import("../server/db/data-source.ts");
  const { OnsiteMessages } = await import("../server/db/entities.ts");
  await repo(OnsiteMessages).insert({
    id: "onsite_message_ret", workspaceId: "ws_ret", profileAssetId: "ptengine_profile_x", sid: "sid", form: "popup", status: "draft", start: "sentence",
    audience: '{"source":"all"}', pageRefs: "[]", rules: "{}", creativeSha: blob.sha, creativeRev: 1, createdBy: "u_ret", createdAt: t, updatedAt: t,
  } as never);
  assert.equal(await releaseBlob("ws_ret", blob.sha), false, "创意还在用");
  await repo(OnsiteMessages).delete({ id: "onsite_message_ret" });
  assert.equal(await releaseBlob("ws_ret", blob.sha), true, "行删了：放掉");
});
