/**
 * 其余资产的大字段放对象存储（设计 §11、§12 ③，迁移 1758000080800-AssetContentBlobs）：
 * - HTML 资产正文、资产版本快照、技能正文、MCP 工具清单以 sha 存（页面另留可搜索文字），读写经资产层照旧；搜索页面正文照常命中；
 * - 评测结果单条超过 64 KB 才转存，库里是引用，读回一致；不超的完全不变；
 * - 迁移把现有内容搬进对象存储，可重复执行（先 down 回到旧表结构、写入旧格式的行，再 up 两次）；
 * - 保留期回收不删这些仍被引用的内容。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, findRow, findRows, seedWorkspace } from "./helpers/db.ts";

await setupTestDb("asset-content-blobs");
await import("../server/assets/hooks");
const { getDataSource } = await import("../server/db/data-source.ts");
const { getBlobText, hasBlob, putBlob } = await import("../server/blobs/store.ts");
const { isPayloadRef, payloadSha, PAYLOAD_LIMIT } = await import("../server/blobs/payload.ts");
const { AssetContentBlobs1758000080800, moveAssetContent } = await import("../server/db/migrations/1758000080800-AssetContentBlobs.ts");
const { addResource, updateResource, resource } = await import("../server/store.ts");
const { assetVersions, assetVersion, listAssets } = await import("../server/assets/repo.ts");

after(async () => {
  await teardownTestDb();
});

const { ctx } = await seedWorkspace({ workspaceId: "ws_acb", userId: "u_acb", name: "资产大字段" });
const ws = ctx.workspaceId;

async function columns(table: string): Promise<string[]> {
  const q = getDataSource().createQueryRunner();
  try {
    return q.connection.options.type === "postgres"
      ? ((await q.getTable(table))?.columns.map((c) => c.name) ?? [])
      : ((await q.query(`PRAGMA table_info("${table}")`)) as { name: string }[]).map((c) => c.name);
  } finally {
    await q.release();
  }
}
const locatorOf = async (id: string) => (await findRow<any>("assets", { id })).locatorId as string;

const PAGE_HTML = "<html><body><h1>双十一复盘</h1><p>转化率提升到 3.2%</p><script>var secretClass = 1</script></body></html>";
const SKILL = { description: "写周报", body: "# 周报\n\n按渠道写一段。".repeat(200), frontmatter: { name: "weekly" }, files: [], version: "1.0", digest: "d".repeat(64) };
const MCP = { url: "https://mcp.example.com/mcp", transport: "streamable-http", status: "ready", tools: Array.from({ length: 50 }, (_, i) => ({ name: `tool_${i}`, description: "查一个指标".repeat(20), inputSchema: { type: "object", properties: {} } })) };

test("html page, versions, skill body and mcp tools are blobs, not columns", async () => {
  // 列：页面正文、版本快照不再是列
  const pageCols = await columns("asset_pages");
  assert.ok(!pageCols.includes("content"));
  assert.ok(["contentSha", "contentSize", "searchText"].every((c) => pageCols.includes(c)));
  const verCols = await columns("asset_versions");
  assert.ok(!verCols.includes("snapshot") && ["snapshotSha", "snapshotSize", "refs"].every((c) => verCols.includes(c)));

  // HTML 资产：正文在对象存储，库里只有 sha 与可搜索文字；读回一致
  const page = await addResource(ctx, "artifact", "双十一复盘", { format: "html", content: PAGE_HTML, agentId: "a1", sessionId: "s1" });
  const pr = await findRow<any>("asset_pages", { id: await locatorOf(page.id) });
  assert.equal(await getBlobText(ws, pr.contentSha), PAGE_HTML);
  assert.equal(Number(pr.contentSize), Buffer.byteLength(PAGE_HTML));
  assert.match(pr.searchText, /转化率提升到 3\.2%/);
  assert.doesNotMatch(pr.searchText, /secretClass/, "脚本不进可搜索文字");
  assert.equal((await resource(ctx, page.id)).data.content, PAGE_HTML);
  // 搜索页面正文照常命中（库里按可搜索文字比对）
  assert.ok((await listAssets(ctx, { q: "转化率提升" })).some((a) => a.id === page.id), "按正文搜得到");
  assert.ok(!(await listAssets(ctx, { q: "secretClass" })).some((a) => a.id === page.id), "脚本里的字不算正文");

  // 改正文：旧的进版本历史（快照在对象存储），回滚读得到
  await updateResource(ctx, page.id, "双十一复盘", { format: "html", content: PAGE_HTML.replace("3.2%", "3.5%"), agentId: "a1", sessionId: "s1" });
  const ver = await findRow<any>("asset_versions", { assetId: page.id });
  assert.equal(JSON.parse(await getBlobText(ws, ver.snapshotSha)).data.content, PAGE_HTML);
  assert.equal((await assetVersions(ctx, page.id))[0].data.content, PAGE_HTML);
  assert.equal((await assetVersion(ctx, page.id, 1)).data.content, PAGE_HTML);
  assert.equal((await resource(ctx, page.id)).data.content, PAGE_HTML.replace("3.2%", "3.5%"));

  // 技能：正文转存，其余配置留库
  const skill = await addResource(ctx, "skill", "weekly", SKILL);
  const sr = await findRow<any>("asset_skills", { id: await locatorOf(skill.id) });
  const cfg = JSON.parse(sr.config);
  assert.equal(cfg.body, undefined, "正文不在 config 里");
  assert.equal(cfg.description, "写周报");
  assert.equal(await getBlobText(ws, cfg.bodySha), SKILL.body);
  assert.deepEqual((await resource(ctx, skill.id)).data, SKILL, "读回与写入一致（没有 bodySha 之类的内部字段）");

  // MCP：工具清单转存
  const mcp = await addResource(ctx, "mcp", "指标服务", MCP);
  const mr = await findRow<any>("asset_mcps", { id: await locatorOf(mcp.id) });
  const mcfg = JSON.parse(mr.config);
  assert.equal(mcfg.tools, undefined);
  assert.equal(mcfg.url, MCP.url);
  assert.deepEqual(JSON.parse(await getBlobText(ws, mcfg.toolsSha)), MCP.tools);
  assert.deepEqual((await resource(ctx, mcp.id)).data.tools, MCP.tools);
  // 列表读（批量明细）也还原
  const listed = await listAssets(ctx, { kinds: ["mcp", "skill"], withData: true });
  assert.deepEqual((listed.find((a) => a.id === mcp.id) as any).data.tools, MCP.tools);
  assert.equal((listed.find((a) => a.id === skill.id) as any).data.body, SKILL.body);
});

test("eval result data over 64 KB is offloaded and read back; small data unchanged", async () => {
  const { inflateRows } = await import("../server/blobs/payload.ts");
  const small = JSON.stringify({ actor: "u_acb", index: 1 });
  const bigCtx = Array.from({ length: 900 }, (_, i) => `检索到的第 ${i} 段资料：` + "内容".repeat(30));
  const big = JSON.stringify({ actor: "u_acb", index: 2, retrievalContext: bigCtx });
  assert.ok(Buffer.byteLength(big) > PAYLOAD_LIMIT);
  const { offloadPayload } = await import("../server/blobs/payload.ts");
  assert.equal(await offloadPayload(ws, small), small, "不超阈值的原样");
  const stored = await offloadPayload(ws, big);
  assert.ok(isPayloadRef(stored));
  assert.ok(stored.length < 1024);
  assert.equal(JSON.parse(stored).index, 2, "引用里留顶层短字段做摘要");
  assert.equal(await getBlobText(ws, payloadSha(stored)!), big);
  const rows = [{ workspaceId: ws, data: stored }, { workspaceId: ws, data: small }];
  await inflateRows(ws, rows, "data");
  assert.deepEqual(rows.map((r) => r.data), [big, small]);
});

test("migration moves existing asset content idempotently", async () => {
  const ds = getDataSource();
  const pg = ds.options.type === "postgres";
  const p = (i: number) => (pg ? `$${i}` : "?");
  const q = ds.createQueryRunner();
  const m = new AssetContentBlobs1758000080800();
  const page = (await findRows<any>("assets", { workspaceId: ws, kind: "page" }))[0];
  const skill = (await findRows<any>("assets", { workspaceId: ws, kind: "skill" }))[0];
  const bigData = JSON.stringify({ actor: "u_acb", retrievalContext: ["很长的资料".repeat(9000)] });
  try {
    await m.down(q);
    assert.ok((await columns("asset_pages")).includes("content"));
    assert.ok(!(await columns("asset_versions")).includes("snapshotSha"));
    const old = ((await q.query(`SELECT "content" FROM "asset_pages" WHERE "id" = ${p(1)}`, [page.locatorId])) as { content: string }[])[0]!;
    assert.equal(old.content, PAGE_HTML.replace("3.2%", "3.5%"), "回退时正文原样写回列");
    const oldSkill = JSON.parse(((await q.query(`SELECT "config" FROM "asset_skills" WHERE "id" = ${p(1)}`, [skill.locatorId])) as { config: string }[])[0]!.config);
    assert.equal(oldSkill.body, SKILL.body, "技能正文写回 config");
    // 旧格式写入新内容（还不在对象存储里）
    await q.query(`UPDATE "asset_pages" SET "content" = ${p(1)} WHERE "id" = ${p(2)}`, ["<p>迁移前写进列里的页面</p>", page.locatorId]);
    await q.query(
      `INSERT INTO "eval_results" ("id", "evalRunId", "workspaceId", "agentId", "input", "actualOutput", "expectedOutput", "data", "scores", "status", "attempts", "createdAt") VALUES (${[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map(p).join(", ")})`,
      ["evr_big", "er_acb", ws, "ag", "q", "a", "", bigData, "[]", "done", 0, Date.now()],
    );
    await moveAssetContent(q);
    assert.equal(await moveAssetContent(q), 0, "已经搬过的不再处理");
    await m.up(q);
    await m.up(q); // 旧列已删：什么都不做
  } finally {
    await q.release();
  }
  assert.ok(!(await columns("asset_pages")).includes("content"));
  assert.ok(!(await columns("asset_versions")).includes("snapshot"));
  const pr = await findRow<any>("asset_pages", { id: page.locatorId });
  assert.equal(await getBlobText(ws, pr.contentSha), "<p>迁移前写进列里的页面</p>");
  assert.equal(pr.searchText, "迁移前写进列里的页面");
  assert.equal((await resource(ctx, page.id)).data.content, "<p>迁移前写进列里的页面</p>");
  assert.deepEqual((await resource(ctx, skill.id)).data, SKILL);
  assert.equal((await assetVersions(ctx, page.id))[0].data.content, PAGE_HTML);
  const er = await findRow<any>("eval_results", { id: "evr_big" });
  assert.ok(isPayloadRef(er.data), "超阈值的评测结果转成引用");
  assert.equal(await getBlobText(ws, payloadSha(er.data)!), bigData);
});

test("retention keeps referenced asset content blobs", async () => {
  const { utimes } = await import("node:fs/promises");
  const { join } = await import("node:path");
  const { dataDir } = await import("../server/store.ts");
  const { runRetention } = await import("../server/engine/retention.ts");
  const page = (await findRows<any>("assets", { workspaceId: ws, kind: "page" }))[0];
  const skill = (await findRows<any>("assets", { workspaceId: ws, kind: "skill" }))[0];
  const mcp = (await findRows<any>("assets", { workspaceId: ws, kind: "mcp" }))[0];
  const shas = [
    (await findRow<any>("asset_pages", { id: page.locatorId })).contentSha,
    (await findRow<any>("asset_versions", { assetId: page.id })).snapshotSha,
    JSON.parse((await findRow<any>("asset_skills", { id: skill.locatorId })).config).bodySha,
    JSON.parse((await findRow<any>("asset_mcps", { id: mcp.locatorId })).config).toolsSha,
    payloadSha((await findRow<any>("eval_results", { id: "evr_big" })).data)!,
  ];
  const old = new Date(Date.now() - 30 * 86_400_000);
  for (const sha of shas) await utimes(join(dataDir, "artifacts", ws, sha), old, old);
  const orphan = await putBlob(ws, "没人引用的旧快照");
  await utimes(join(dataDir, "artifacts", ws, orphan.sha), old, old);
  await runRetention({ days: 90 });
  for (const sha of shas) assert.ok(await hasBlob(ws, sha), `仍被引用的 ${sha.slice(0, 8)} 保留`);
  assert.equal(await hasBlob(ws, orphan.sha), false, "无引用的删掉");
});
