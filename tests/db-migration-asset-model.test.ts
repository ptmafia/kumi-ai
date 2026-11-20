/**
 * 资产模型迁移（1758000019000）：旧的 resources / resource_versions / sessions / app_data 搬进 assets + 明细表，旧表删除。
 * 在已迁移的库上重建旧表、灌入旧数据，再执行一次迁移来验证搬迁（三方言）。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace, findRow, findRows } from "./helpers/db.ts";

await setupTestDb("asset-model-migration");
after(async () => {
  await teardownTestDb();
});
const { getDataSource } = await import("../server/db/data-source.ts");
const { encrypt, decrypt } = await import("../server/store");
const { AssetModel1758000019000 } = await import("../server/db/migrations/1758000019000-AssetModel.ts");
// 页面正文、版本快照后来搬进了对象存储（1758000080800）：重跑这个旧迁移前先回到当时的表结构，跑完再搬回去
const { AssetContentBlobs1758000080800 } = await import("../server/db/migrations/1758000080800-AssetContentBlobs.ts");
const { getBlobText } = await import("../server/blobs/store.ts");
await seedWorkspace({ workspaceId: "ws_mig", userId: "u_owner", name: "M" });

test("旧数据搬进资产模型：类型拆分、密钥、作者与分享、版本、会话、应用数据；旧表删除", async () => {
  const ds = getDataSource();
  const d = ds.options.type;
  const Q = (n: string) => `"${n}"`;
  const T = "TEXT";
  const BIG = "TEXT";
  const MS = d === "better-sqlite3" ? "INTEGER" : "BIGINT";
  const q = ds.createQueryRunner();
  try {
    await q.query(`CREATE TABLE ${Q("resources")}(${Q("id")} ${T} PRIMARY KEY, ${Q("workspaceId")} ${T}, ${Q("kind")} ${T}, ${Q("name")} TEXT, ${Q("data")} ${BIG}, ${Q("secret")} TEXT, ${Q("createdAt")} ${MS}, ${Q("updatedAt")} ${MS})`);
    await q.query(`CREATE TABLE ${Q("resource_versions")}(${Q("id")} ${T} PRIMARY KEY, ${Q("resourceId")} ${T}, ${Q("workspaceId")} ${T}, ${Q("version")} INTEGER, ${Q("name")} TEXT, ${Q("data")} ${BIG}, ${Q("createdAt")} ${MS}, ${Q("createdBy")} ${T})`);
    await q.query(`CREATE TABLE ${Q("app_data")}(${Q("appRef")} ${T}, ${Q("workspaceId")} ${T}, ${Q("userId")} ${T}, ${Q("key")} ${T}, ${Q("value")} ${BIG}, ${Q("size")} INTEGER, ${Q("updatedAt")} ${MS})`);
    const ins = (t: string, v: Record<string, unknown>) => q.manager.createQueryBuilder().insert().into(t).values(v).execute();
    const t0 = 1_700_000_000_000;
    await ins("resources", { id: "agent_old1", workspaceId: "ws_mig", kind: "agent", name: "老 Agent", data: JSON.stringify({ description: "写周报", prompt: "p", skillIds: [] }), secret: null, createdAt: t0, updatedAt: t0 });
    await ins("resources", { id: "provider_old1", workspaceId: "ws_mig", kind: "provider", name: "模型", data: JSON.stringify({ protocol: "openai", baseUrl: "https://x", model: "m" }), secret: encrypt("sk-old-key"), createdAt: t0, updatedAt: t0 });
    await ins("resources", { id: "artifact_page1", workspaceId: "ws_mig", kind: "artifact", name: "页面", data: JSON.stringify({ format: "html", content: "<h1>hi</h1>", description: "说明", agentId: "agent_old1", sessionId: "" }), secret: null, createdAt: t0, updatedAt: t0 });
    await ins("resources", { id: "artifact_app1", workspaceId: "ws_mig", kind: "artifact", name: "应用", data: JSON.stringify({ format: "app", content: "", url: "https://a/", scriptName: "a-1", nameKey: "app", ownerId: "u_author", visibility: "workspace", version: 3, manifest: { name: "周报应用", tools: [] }, description: "", agentId: "", sessionId: "" }), secret: null, createdAt: t0, updatedAt: t0 });
    await ins("resource_versions", { id: "ver_old1", resourceId: "agent_old1", workspaceId: "ws_mig", version: 1, name: "老 Agent", data: JSON.stringify({ description: "旧描述" }), createdAt: t0, createdBy: "u_owner" });
    await ins("sessions", { id: "session_old1", workspaceId: "ws_mig", agentId: "agent_old1", name: "老会话", archived: false, activeRun: null, createdAt: t0, updatedAt: t0, needsResume: false });
    await ins("app_data", { appRef: "res:artifact_app1", workspaceId: "ws_mig", userId: "u_author", key: "k1", value: '"v1"', size: 4, updatedAt: t0 });
    await ins("app_data", { appRef: "res:artifact_app1", workspaceId: "ws_mig", userId: "", key: "k2", value: '"v2"', size: 4, updatedAt: t0 });

    await new AssetContentBlobs1758000080800().down(q);
    await new AssetModel1758000019000().up(q);
    await new AssetContentBlobs1758000080800().up(q);
  } finally {
    await q.release();
  }

  const agent = await findRow("assets", { id: "agent_old1" });
  assert.equal(agent.kind, "agent");
  assert.equal(agent.ownerId, "u_owner", "所有者取工作空间所有者");
  assert.equal(agent.visibility, "edit");
  assert.equal(agent.description, "写周报");
  assert.equal(Number(agent.version), 1, "版本号接上旧的版本历史");
  assert.equal(JSON.parse((await findRow("asset_agents", { id: agent.locatorId })).config).prompt, "p");
  const versions = await findRows("asset_versions", { assetId: "agent_old1" });
  assert.equal(JSON.parse(await getBlobText("ws_mig", versions[0].snapshotSha)).data.description, "旧描述");

  const provider = await findRow("assets", { id: "provider_old1" });
  assert.ok(provider.hasSecret);
  assert.equal(provider.visibility, "view");
  assert.equal(decrypt((await findRow("asset_providers", { id: provider.locatorId })).secret), "sk-old-key", "密钥原样搬过来");

  const page = await findRow("assets", { id: "artifact_page1" });
  assert.equal(page.kind, "page");
  assert.equal(page.visibility, "view", "以前空间里人人可见的产物保持可见");
  assert.equal(await getBlobText("ws_mig", (await findRow("asset_pages", { id: page.locatorId })).contentSha), "<h1>hi</h1>");

  const app = await findRow("assets", { id: "artifact_app1" });
  assert.equal(app.kind, "app");
  assert.equal(app.ownerId, "u_author");
  assert.equal(app.visibility, "view", "已分享的应用");
  const appDetail = await findRow("asset_apps", { id: app.locatorId });
  assert.equal(appDetail.scriptName, "a-1");
  assert.equal(JSON.parse(appDetail.data).version, 3);

  const conv = await findRow("assets", { id: "session_old1" });
  assert.equal(conv.kind, "conversation");
  assert.equal(conv.locatorId, "session_old1");
  assert.equal(conv.name, "老会话");

  const tables = await findRows("asset_tables", { appRef: "res:artifact_app1" });
  assert.equal(tables.length, 2);
  const mineT = tables.find((t: any) => t.userId === "u_author");
  assert.equal((await findRow("table_rows", { tableId: mineT.id, key: "k1" })).value, '"v1"');
  const tableAssets = await findRows("assets", { kind: "table", workspaceId: "ws_mig" });
  assert.ok(tableAssets.some((a: any) => a.ownerId === "u_author" && a.visibility === "private" && /周报应用/.test(a.name)));
  assert.ok(tableAssets.some((a: any) => a.visibility === "edit" && /共享数据/.test(a.name)));

  const names = new Set(
    d === "better-sqlite3"
      ? ((await getDataSource().query("SELECT name FROM sqlite_master WHERE type='table'")) as any[]).map((r) => r.name)
      : await Promise.all(["resources", "resource_versions", "app_data"].map(async (t) => ((await getDataSource().createQueryRunner().hasTable(t)) ? t : ""))),
  );
  for (const t of ["resources", "resource_versions", "app_data"]) assert.ok(!names.has(t), `旧表 ${t} 已删除`);
});
