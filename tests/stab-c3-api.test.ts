/**
 * 界面全量扫描（/tmp/stab-ui/report.md）第三批修复的接口部分：⌘K 的本体索引与资产检索（I3）等。三库都跑（TEST_DB=pg）。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow, countRows } from "./helpers/db.ts";
import { coreDef } from "./helpers/ontology-defs.ts";

await setupTestDb("stab-c3-api");
const { handleApi } = await import("../server/api.ts");
const app: Server = createServer((req, res) => void handleApi(req, res));
await new Promise<void>((r) => app.listen(0, "127.0.0.1", r));
const base = "http://127.0.0.1:" + (app.address() as any).port;
after(async () => {
  app.closeAllConnections();
  app.close();
  await teardownTestDb();
});
const { sha, addResource } = await import("../server/store");
const { addMember } = await import("./helpers/apps.ts");
const ws = "ws_stab_c3";
const { ctx: owner } = await seedWorkspace({ workspaceId: ws, userId: "u_c3_owner", name: "C3" });
await addMember(ws, "u_c3_editor", "editor");
await addMember(ws, "u_c3_member", "member");
let cookieSeq = 0;
const cookieOf = async (userId: string) => {
  const token = `tok_${userId}_${++cookieSeq}`;
  await insertRow("auth_sessions", { token: sha(token), userId, expiresAt: Date.now() + 3600_000 });
  return `kumi_session=${token}`;
};
const OWNER = await cookieOf("u_c3_owner");
const EDITOR = await cookieOf("u_c3_editor");
const MEMBER = await cookieOf("u_c3_member");
const call = async (cookie: string, path: string, method = "GET", body?: unknown) => {
  const r = await fetch(base + "/api" + path, { method, headers: { cookie, "x-workspace-id": ws, "content-type": "application/json", origin: base }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await r.text();
  let parsed: any = text;
  try {
    parsed = JSON.parse(text);
  } catch {
    /* 非 JSON */
  }
  return { status: r.status, body: parsed };
};
const nativeDef = () => {
  const d = coreDef();
  return { ...d, types: d.types.filter((t) => t.origin === "native"), links: [], measures: [], metrics: [], groupingRules: [], actions: d.actions };
};

test("I3 ⌘K 本体索引：只读——还没有公共本体时不补建；看得到的本体、对象类型与指标；没发布过的草稿只给能编辑的人", async () => {
  const empty = await call(MEMBER, "/ontology/search-index");
  assert.equal(empty.status, 200, JSON.stringify(empty.body));
  assert.deepEqual(empty.body, { ontologies: [], types: [], metrics: [] });
  assert.equal(await countRows("asset_ontologies", { workspaceId: ws }), 0, "索引不建公共本体");

  const core = await call(OWNER, "/ontology");
  const def = nativeDef();
  const saved = await call(EDITOR, "/ontology/core/import", "POST", { definition: def, expectedDraftHash: (await call(EDITOR, "/ontology/core")).body.data.draftHash });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const typeTitle = def.types[0].title;

  const draftForEditor = await call(EDITOR, "/ontology/search-index");
  assert.equal(draftForEditor.body.ontologies.length, 1);
  assert.equal(draftForEditor.body.ontologies[0].id, core.body.core.id);
  assert.equal(draftForEditor.body.ontologies[0].layer, "core");
  assert.ok(draftForEditor.body.types.some((x: any) => x.title === typeTitle && x.ontologyId === core.body.core.id && x.layer === "core"), "能编辑的人看得到草稿里的类型");
  const draftForMember = await call(MEMBER, "/ontology/search-index");
  assert.equal(draftForMember.body.ontologies.length, 1, "本体本身成员看得到");
  assert.deepEqual(draftForMember.body.types, [], "没发布过：成员看不到草稿里的类型");

  const pub = await call(OWNER, "/ontology/core/publish", "POST", { expectedDraftHash: saved.body.data.draftHash });
  assert.equal(pub.status, 200, JSON.stringify(pub.body));
  const published = await call(MEMBER, "/ontology/search-index");
  assert.ok(published.body.types.some((x: any) => x.title === typeTitle), "发布后成员看得到类型");
  for (const ty of published.body.types) assert.deepEqual(Object.keys(ty).sort(), ["description", "layer", "name", "ontologyId", "ontologyName", "synonyms", "title"], "只给名字级字段，不带属性、数据来源");
});

test("I3 资产检索按名称去空格再比一次：「双11」找得到「双 11 投放复盘」，「双 11」也找得到「双11复盘」；权限照旧", async () => {
  const a = await addResource({ ...owner, userId: "u_c3_editor", role: "editor" }, "artifact", "双11复盘", { format: "html", content: "<h1>x</h1>", description: "", agentId: "", sessionId: "" });
  const b = await addResource({ ...owner, userId: "u_c3_editor", role: "editor" }, "artifact", "双 11 投放复盘", { format: "html", content: "<h1>y</h1>", description: "", agentId: "", sessionId: "" });
  const ids = (r: any) => r.body.items.map((x: any) => x.id);
  for (const q of ["双11", "双 11", "双 1 1"]) {
    const r = await call(EDITOR, `/assets?q=${encodeURIComponent(q)}&limit=10`);
    assert.equal(r.status, 200);
    assert.ok(ids(r).includes(a.id) && ids(r).includes(b.id), `${q}：${JSON.stringify(ids(r))}`);
  }
  // 私有资产别人照样搜不到
  const other = await call(MEMBER, `/assets?q=${encodeURIComponent("双11")}&limit=10`);
  assert.deepEqual(ids(other).filter((x: string) => x === a.id || x === b.id), []);
  // LIKE 的通配符照样转义
  const pct = await call(EDITOR, `/assets?q=${encodeURIComponent("双%")}&limit=10`);
  assert.deepEqual(ids(pct), []);
});
