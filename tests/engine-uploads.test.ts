/**
 * 任意文件附件（server/engine/uploads.ts）：校验、按会话存盘、读取、同步进沙箱、拼进提示的附件块。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "kumi-uploads-"));
await setupTestDb("uploads");
after(async () => {
  await teardownTestDb();
});
const { validateRunFiles, saveUploads, listUploads, readUpload, syncUploadsToEnv, attachmentsBlock, stripAttachmentsBlock, deleteSessionUploads, sanitizeFileName, FILE_MAX_COUNT } = await import("../server/engine/uploads");
const { E2bSandboxPool } = await import("../server/engine/e2b-env");
const { fakeE2bBackend } = await import("./helpers/fake-e2b");
const { BACKGROUND_CONTEXT } = await import("@earendil-works/pi-agent-core");
import type { Context } from "../server/store";

const workspaceId = "ws_uploads";
await seedWorkspace({ workspaceId, userId: "u_up", name: "Uploads" });
const ctx: Context = { workspaceId, userId: "u_up", role: "owner" };
const b64 = (s: string | Uint8Array) => Buffer.from(s as any).toString("base64");

test("sanitizeFileName：去掉路径与危险字符，保留中文与扩展名；空名给默认值", () => {
  assert.equal(sanitizeFileName("../../etc/passwd"), "passwd");
  assert.equal(sanitizeFileName("C:\\\\Users\\\\a\\\\报告 2026.pdf"), "报告 2026.pdf");
  assert.equal(sanitizeFileName("a/b\u0000c?.txt"), "b_c_.txt");
  assert.equal(sanitizeFileName(""), "file");
  assert.equal(sanitizeFileName(".env"), "_env");
  assert.ok(sanitizeFileName("x".repeat(300) + ".csv").length <= 120);
  assert.ok(sanitizeFileName("x".repeat(300) + ".csv").endsWith(".csv"));
});

test("validateRunFiles：数量、单个与合计大小、空内容都在发起前 400", () => {
  assert.doesNotThrow(() => validateRunFiles([{ name: "a.pdf", mimeType: "application/pdf", data: b64("x") }]));
  assert.throws(() => validateRunFiles(Array.from({ length: FILE_MAX_COUNT + 1 }, (_, i) => ({ name: `${i}.txt`, mimeType: "text/plain", data: b64("x") }))), /最多/);
  assert.throws(() => validateRunFiles([{ name: "a.bin", mimeType: "application/octet-stream", data: "" }]), /为空/);
  assert.throws(() => validateRunFiles([{ name: "big.bin", mimeType: "application/octet-stream", data: "A".repeat(28 * 1024 * 1024) }]), /单个文件/);
});

test("saveUploads / listUploads / readUpload：按会话存盘，同名文件在沙箱里换名不冲突；跨会话读不到", async () => {
  const saved = await saveUploads(ctx, "sess_a", [
    { name: "数据.csv", mimeType: "text/csv", data: b64("a,b\n1,2\n") },
    { name: "数据.csv", mimeType: "text/csv", data: b64("c,d\n") },
    { name: "report.pdf", mimeType: "application/pdf", data: b64("%PDF-1.4 fake") },
  ]);
  assert.equal(saved.length, 3);
  assert.equal(saved[0].sandboxName, "数据.csv");
  assert.notEqual(saved[1].sandboxName, "数据.csv");
  assert.ok(saved[1].sandboxName.endsWith(".csv"));
  assert.equal(saved[2].size, Buffer.byteLength("%PDF-1.4 fake"));
  const listed = await listUploads(ctx, "sess_a");
  assert.deepEqual(listed.map((u) => u.id), saved.map((u) => u.id));
  const r = await readUpload(ctx, "sess_a", saved[0].id);
  assert.equal(r.bytes.toString("utf8"), "a,b\n1,2\n");
  assert.equal(r.meta.mimeType, "text/csv");
  await assert.rejects(readUpload(ctx, "sess_b", saved[0].id), /不存在/);
  await assert.rejects(readUpload(ctx, "sess_a", "../../x"), /不存在|非法/);
  // 同一会话再上传：沙箱名继续避开已有的
  const more = await saveUploads(ctx, "sess_a", [{ name: "report.pdf", mimeType: "application/pdf", data: b64("2") }]);
  assert.notEqual(more[0].sandboxName, "report.pdf");
  await deleteSessionUploads(ctx, "sess_a");
  assert.deepEqual(await listUploads(ctx, "sess_a"), []);
});

test("attachmentsBlock：文本类内联内容；二进制有沙箱时给路径，没有沙箱时写明无法读取；stripAttachmentsBlock 还原用户原文", async () => {
  const saved = await saveUploads(ctx, "sess_c", [
    { name: "notes.md", mimeType: "text/markdown", data: b64("# 标题\n正文") },
    { name: "deck.pptx", mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation", data: b64("PK\u0003\u0004") },
    { name: "photo.png", mimeType: "image/png", data: b64("\u0089PNG") },
  ]);
  const withSandbox = await attachmentsBlock(ctx, "sess_c", saved, { sandboxDir: "/home/user/uploads" });
  assert.match(withSandbox, /<attachments>/);
  assert.match(withSandbox, /name="notes.md"/);
  assert.match(withSandbox, /# 标题\n正文/);
  assert.match(withSandbox, /path="\/home\/user\/uploads\/deck.pptx"/);
  assert.match(withSandbox, /path="\/home\/user\/uploads\/photo.png"/);
  const noSandbox = await attachmentsBlock(ctx, "sess_c", saved, {});
  assert.doesNotMatch(noSandbox, /path="/);
  assert.match(noSandbox, /deck\.pptx[\s\S]*无法读取/);
  const full = "帮我看看这些文件" + "\n\n" + withSandbox;
  assert.deepEqual(stripAttachmentsBlock(full), { text: "帮我看看这些文件", files: saved.map((u) => ({ id: u.id, name: u.name, mimeType: u.mimeType, size: u.size })) });
  assert.deepEqual(stripAttachmentsBlock("没有附件"), { text: "没有附件", files: [] });
});

test("syncUploadsToEnv：把会话的全部附件写进沙箱 uploads 目录，已存在且大小一致的跳过", async () => {
  const saved = await saveUploads(ctx, "sess_d", [
    { name: "a.txt", mimeType: "text/plain", data: b64("hello") },
    { name: "b.bin", mimeType: "application/octet-stream", data: b64(new Uint8Array([0, 1, 2, 255])) },
  ]);
  const backend = fakeE2bBackend();
  const pool = new E2bSandboxPool(backend, { template: "base", idleMs: 60_000 });
  const env = await pool.acquire("ws/sess_d");
  const r1 = await syncUploadsToEnv(env, ctx, "sess_d");
  assert.equal(r1.dir, "/home/user/uploads");
  assert.equal(r1.written, 2);
  const t = await env.readTextFile("/home/user/uploads/a.txt", BACKGROUND_CONTEXT);
  assert.ok(t.ok && t.value === "hello");
  const b = await env.readBinaryFile("/home/user/uploads/b.bin", BACKGROUND_CONTEXT);
  assert.ok(b.ok && [...b.value].join() === "0,1,2,255");
  const r2 = await syncUploadsToEnv(env, ctx, "sess_d");
  assert.equal(r2.written, 0, "第二次全部跳过");
  assert.equal(saved.length, 2);
  await pool.closeAll();
});
