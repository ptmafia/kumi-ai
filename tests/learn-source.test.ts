/**
 * 学一下读原文（server/engine/docx-text.ts、server/learn/source-text.ts）：
 *   - .docx 正文：段落、制表、实体；附件块里 .docx 内联正文（以前写「无法读取」）；资产库里的 .docx 读得到正文；
 *   - sourceTexts：对话里粘贴的、附件（文本 / docx；PDF 读不出时说清怎么补）、资产、已接集成的读动作（写动作拒绝）。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { strToU8, zipSync } from "fflate";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "kumi-learn-src-"));
await setupTestDb("learn-source");
const docs = createServer((req, res) => {
  res.setHeader("content-type", "application/json");
  if (req.url?.startsWith("/notion/blocks/p1/children"))
    return void res.end(JSON.stringify({ results: [{ type: "paragraph", paragraph: { rich_text: [{ plain_text: "双 11 这十天 Meta 放到七成" }] } }, { type: "paragraph", paragraph: { rich_text: [{ plain_text: "文案不写最低价" }] } }] }));
  res.statusCode = 404;
  res.end("{}");
});
await new Promise<void>((r) => docs.listen(0, "127.0.0.1", r));
const docsUrl = "http://127.0.0.1:" + (docs.address() as { port: number }).port;
after(async () => {
  docs.closeAllConnections();
  await new Promise<void>((r) => docs.close(() => r()));
  await teardownTestDb();
});

const { docxText, isDocx } = await import("../server/engine/docx-text.ts");
const { saveUploads, attachmentsBlock } = await import("../server/engine/uploads.ts");
const { sourceTexts } = await import("../server/learn/source-text.ts");
const { addResource } = await import("../server/store.ts");
const { createAsset } = await import("../server/assets/repo.ts");
import type { Context } from "../server/store";

const workspaceId = "ws_learn_src";
await seedWorkspace({ workspaceId, userId: "u_ls", name: "Learn src" });
const ctx: Context = { workspaceId, userId: "u_ls", role: "owner" };
const b64 = (s: string | Uint8Array) => Buffer.from(s as any).toString("base64");

const DOC_XML =
  '<?xml version="1.0"?><w:document xmlns:w="x"><w:body>' +
  '<w:p><w:r><w:t>双 11 复盘会纪要</w:t></w:r></w:p>' +
  '<w:p><w:r><w:t xml:space="preserve">王总：双 11 这十天 Meta 放到七成，</w:t></w:r><w:r><w:t>过了就收回来</w:t></w:r></w:p>' +
  "<w:p></w:p>" +
  "<w:p><w:r><w:t>文案不写&#8220;最低价&#8221;</w:t><w:tab/><w:t>A&amp;B</w:t></w:r></w:p>" +
  "</w:body></w:document>";
const docx = zipSync({ "[Content_Types].xml": strToU8("<Types/>"), "word/document.xml": strToU8(DOC_XML) });
const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

test("docxText：一段一行、空段去掉、实体与制表；不是 docx 返回 null", () => {
  assert.equal(docxText(docx), "双 11 复盘会纪要\n王总：双 11 这十天 Meta 放到七成，过了就收回来\n文案不写“最低价”\tA&B");
  assert.equal(docxText(strToU8("not a zip")), null);
  assert.ok(isDocx({ name: "纪要.DOCX", mimeType: "application/octet-stream" }));
  assert.ok(isDocx({ name: "x", mimeType: DOCX_MIME }));
});

test("附件块：.docx 内联正文（没有沙箱时也读得到），不再写「无法读取」", async () => {
  const saved = await saveUploads(ctx, "sess_ls", [{ name: "双11复盘会-纪要.docx", mimeType: DOCX_MIME, data: b64(docx) }]);
  const block = await attachmentsBlock(ctx, "sess_ls", saved, {});
  assert.match(block, /Meta 放到七成，过了就收回来/);
  assert.doesNotMatch(block, /无法读取/);
});

const tc = (o: Partial<{ userText: string; sessionId: string }> = {}) => ({ ctx, sessionId: o.sessionId ?? "sess_ls", runId: "run_none", userText: o.userText ?? "" });

test("sourceTexts：对话里粘贴的就是这次的用户消息", async () => {
  const s = await sourceTexts(tc({ userText: "学一下：\n第 3 段 双 11 这十天 Meta 放到七成" }), { kind: "conversation" });
  assert.ok(s.texts.some((t) => t.includes("Meta 放到七成")));
  assert.match(s.full, /Meta 放到七成/);
  assert.equal(s.assetId, undefined);
});

test("sourceTexts：附件（docx / 文本）读出正文；PDF 读不出时说清怎么补", async () => {
  const [d, md, pdf] = await saveUploads(ctx, "sess_ls2", [
    { name: "纪要.docx", mimeType: DOCX_MIME, data: b64(docx) },
    { name: "notes.md", mimeType: "text/markdown", data: b64("# 复盘\n大促看 ROAS 一律按我们自己的订单") },
    { name: "deck.pdf", mimeType: "application/pdf", data: b64("%PDF-1.4") },
  ]);
  assert.match((await sourceTexts(tc({ sessionId: "sess_ls2" }), { kind: "attachment", id: d.id })).full, /过了就收回来/);
  assert.match((await sourceTexts(tc({ sessionId: "sess_ls2" }), { kind: "attachment", id: md.id })).full, /按我们自己的订单/);
  await assert.rejects(sourceTexts(tc({ sessionId: "sess_ls2" }), { kind: "attachment", id: pdf.id }), /读不出文字[\s\S]*粘贴/);
  await assert.rejects(sourceTexts(tc({ sessionId: "sess_ls2" }), { kind: "attachment", id: "up_00000000000000000000" }), /不存在/);
});

test("sourceTexts：资产库里的页面直接引用（assetId），不复制", async () => {
  const a = await createAsset(ctx, "page", "品牌手册", { content: "<h1>品牌手册</h1><p>广告和落地页文案不写全网最低</p>", description: "", agentId: "", sessionId: "" });
  const s = await sourceTexts(tc(), { kind: "asset", id: a.id });
  assert.match(s.full, /不写全网最低/);
  assert.equal(s.assetId, a.id);
  assert.equal(s.name, "品牌手册");
});

test("sourceTexts：已接集成的读动作读一页（Notion 页面块）；写动作拒绝", async () => {
  const plain = { slug: "notion", description: "测试", baseUrl: docsUrl + "/notion", auth: { type: "none" }, credentialScope: "workspace", headers: {}, status: "ready" };
  await addResource(ctx, "integration", "Notion", {
    ...plain,
    actions: [
      { name: "get_page_blocks", title: "读页面内容", description: "", method: "GET", path: "/blocks/{page_id}/children", input: { type: "object", properties: { page_id: { type: "string" } }, required: ["page_id"] }, effect: "read" },
      { name: "append_blocks", title: "写页面", description: "", method: "PATCH", path: "/blocks/{page_id}/children", input: { type: "object", properties: { page_id: { type: "string" } }, required: ["page_id"] }, effect: "write" },
    ],
  });
  const s = await sourceTexts(tc(), { kind: "integration", integration: "notion", action: "get_page_blocks", input: { page_id: "p1" } });
  assert.match(s.full, /Meta 放到七成\n文案不写最低价/);
  await assert.rejects(sourceTexts(tc(), { kind: "integration", integration: "notion", action: "append_blocks", input: { page_id: "p1" } }), /写操作/);
  await assert.rejects(sourceTexts(tc(), { kind: "integration", integration: "notion", action: "get_page_blocks", input: { page_id: "nope" } }), /读「Notion」失败/);
});
