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

test("I5 操作审计的对象列：评审单、自动化、运行（所在会话）、自动规则、本体对象都给名字，不露出内部 id；点开去对的地方", async () => {
  const { audit } = await import("../server/store");
  const core = (await call(OWNER, "/ontology")).body.core;
  const t0 = Date.now();
  // 资产：评审单、自动化
  const review = await insertAsset("review", "投放前检查清单");
  const auto = await insertAsset("automation", "每日花费播报");
  await insertRow("sessions", { id: "session_c3_run", workspaceId: ws, agentId: "agent_x", name: "双 11 复盘会话", createdAt: t0, updatedAt: t0 });
  await insertRow("onto_rules", { id: "rule_c3_roas", workspaceId: ws, ontologyId: core.id, createdBy: "u_c3_owner", title: "ROAS 连续 3 天低于 1.5", when: "{}", check: "daily@09:00", then: "[]", limits: "{}", status: "active", followers: "[]", muted: "[]", snoozes: "[]", nextCheckAt: t0, createdAt: t0, updatedAt: t0 });
  const def = (await call(OWNER, "/ontology/core")).body.data.published;
  const ty = def.types[0];
  await insertRow("onto_objects", { id: "oc3object0000000000001", workspaceId: ws, ontologyId: core.id, type: ty.name, key: "k1", value: JSON.stringify({ [ty.titleProperty]: "双11 Meta 01" }), valueHash: "h", origin: "native", sources: "[]", version: 1, createdAt: t0, updatedAt: t0, createdBy: "u_c3_owner", updatedBy: "u_c3_owner" });
  const o = { ...owner, role: "owner" as const };
  await audit(o, "review.create", review, { reviewId: review });
  await audit(o, "automation.create", auto, { title: "每日花费播报" });
  await audit(o, "run.guard", "run_c3_0000000000000000", { sessionId: "session_c3_run", status: "completed" });
  await audit(o, "ontology.rule.create", "rule_c3_roas", { ontologyId: core.id, title: "ROAS 连续 3 天低于 1.5" });
  await audit(o, "ontology.object.insert", "oc3object0000000000001", { type: ty.name, ontologyId: core.id });
  const r = await call(OWNER, "/audit?limit=20");
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const by = (action: string) => r.body.entries.find((e: any) => e.action === action);
  assert.deepEqual([by("review.create").targetName, by("review.create").targetKind, by("review.create").targetAvailable], ["投放前检查清单", "review", true]);
  assert.deepEqual([by("automation.create").targetName, by("automation.create").targetKind], ["每日花费播报", "automation"]);
  const run = by("run.guard");
  assert.deepEqual([run.targetName, run.targetKind, run.targetId, run.targetAvailable], ["双 11 复盘会话", "conversation", "session_c3_run", true], "运行记录的对象是所在会话");
  const rule = by("ontology.rule.create");
  assert.deepEqual([rule.targetName, rule.targetKind, rule.targetAvailable, rule.targetOntology], ["ROAS 连续 3 天低于 1.5", "ontology_rule", true, { id: core.id, layer: "core" }]);
  const obj = by("ontology.object.insert");
  assert.deepEqual([obj.targetName, obj.targetKind, obj.targetType, obj.targetOntology], ["双11 Meta 01", "ontology_object", { name: ty.name, title: ty.title }, { id: core.id, layer: "core" }]);
  // 界面：对象列写名字，点开去对的地方
  const { auditTarget, auditTargetRoute } = await import("../src/features/settings/audit/audit.ts");
  const lookups = { members: [], keys: [], resources: [] } as any;
  assert.equal(auditTarget(rule, lookups).text, "自动规则「ROAS 连续 3 天低于 1.5」");
  assert.equal(auditTarget(obj, lookups).text, `${ty.title}「双11 Meta 01」`);
  assert.equal(auditTarget(run, lookups).text, "会话「双 11 复盘会话」");
  for (const e of [rule, obj, run, by("review.create"), by("automation.create")]) assert.doesNotMatch(auditTarget(e, lookups).text, /(rule|run|review|automation|session)_[a-z0-9]|oc3object/, e.action);
  assert.deepEqual(auditTargetRoute(rule), { name: "automation", id: "rule_c3_roas" });
  assert.deepEqual(auditTargetRoute(obj), { name: "ontologyCore", tab: "objects", type: ty.name, oid: "oc3object0000000000001" });
  assert.deepEqual(auditTargetRoute(run), { name: "chat", sessionId: "session_c3_run" });
});

async function insertAsset(kind: string, name: string) {
  const id = `${kind}_${crypto.randomUUID().replace(/-/g, "")}`; // 与真实资产 id 同形：前缀 + 32 位十六进制
  const t = Date.now();
  await insertRow("assets", { id, workspaceId: ws, kind, locatorId: null, parentId: null, name, description: "", ownerId: "u_c3_owner", visibility: "workspace", summary: "{}", size: 0, hasSecret: false, version: 0, createdBy: "u_c3_owner", updatedBy: "u_c3_owner", createdAt: t, updatedAt: t, deletedAt: null });
  return id;
}

test("M3 模型连接的接口地址只给所有者：成员的 bootstrap、GET /resources、GET /resources/:id 里没有 baseUrl；所有者照旧有", async () => {
  const created = await addResource(owner, "provider", "内网网关", { protocol: "openai", baseUrl: "https://gw.example.com/v1", model: "gpt-x" }, "k");
  const id = created.id;
  const pick = (list: any[]) => list.find((r: any) => r.id === id);
  assert.equal(pick((await call(OWNER, "/resources")).body).data.baseUrl, "https://gw.example.com/v1");
  assert.equal((await call(OWNER, `/resources/${id}`)).body.data.baseUrl, "https://gw.example.com/v1");
  for (const who of [MEMBER, EDITOR]) {
    const list = pick((await call(who, "/resources")).body);
    assert.ok(list, "连接本身照样列出");
    assert.equal(list.data.model, "gpt-x");
    assert.equal("baseUrl" in list.data, false);
    const one = await call(who, `/resources/${id}`);
    assert.equal(one.status, 200);
    assert.equal("baseUrl" in one.body.data, false);
    const boot = await call(who, "/bootstrap");
    assert.equal("baseUrl" in pick(boot.body.resources).data, false);
    assert.doesNotMatch(JSON.stringify(boot.body), /gw\.example\.com/);
  }
  // 界面：只读打开时没有地址就不冒出默认地址
  const { providerDraftFrom } = await import("../src/features/settings/providers/providerForm.ts");
  assert.equal(providerDraftFrom({ id, kind: "provider", name: "内网网关", data: { protocol: "openai", model: "gpt-x" } } as any).baseUrl, "");
  assert.equal(providerDraftFrom(null).baseUrl, "https://api.openai.com/v1", "新建照旧给默认地址");
});

test("I5 所在本体已彻底删除的自动规则：工作空间所有者照样看得到当时记下的标题（非公开、打不开），其他人不给", async () => {
  const { audit } = await import("../server/store");
  // 别人（编辑者）删的：所有者按「非公开」看名字；操作者本人看得到
  await audit({ ...owner, userId: "u_c3_editor", role: "editor" }, "ontology.rule.delete", "rule_c3_gone00000000", { ontologyId: "ontology_c3_purged", title: "已删本体里的规则" });
  const r = await call(OWNER, "/audit?limit=50");
  const e = r.body.entries.find((x: any) => x.target === "rule_c3_gone00000000");
  assert.deepEqual([e.targetName, e.targetPrivate, e.targetAvailable], ["已删本体里的规则", true, false]);
  const { auditTarget, auditTargetRoute } = await import("../src/features/settings/audit/audit.ts");
  assert.equal(auditTarget(e, { members: [], keys: [], resources: [] } as any).text, "自动规则「已删本体里的规则」（非公开）");
  assert.equal(auditTargetRoute(e), null);
});

test("I5 其余对象是资产 id 的条目（Kumi 助手设置、搭建、点名 Agent…）也给名字；回答提问写提问的标题，不露 act_…", async () => {
  const { audit } = await import("../server/store");
  const agentId = await insertAsset("agent", "渠道周报助手");
  await insertRow("sessions", { id: "session_c3aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", workspaceId: ws, agentId, name: "搭本体的会话", createdAt: Date.now(), updatedAt: Date.now() });
  const o = { ...owner, role: "owner" as const };
  await audit(o, "assistant.settings.update", agentId, { changed: ["teamNote"] });
  await audit(o, "build.start", "session_c3aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", { kind: "ontology" });
  await audit(o, "question.answer", "act_c3000000000000000000000000000000000000", { title: "这次活动的目标是什么？", skipped: true });
  const r = await call(OWNER, "/audit?limit=20");
  const by = (action: string) => r.body.entries.find((e: any) => e.action === action);
  const { auditTarget } = await import("../src/features/settings/audit/audit.ts");
  const l = { members: [], keys: [], resources: [] } as any;
  assert.equal(auditTarget(by("assistant.settings.update"), l).text, "Agent「渠道周报助手」");
  assert.equal(auditTarget(by("build.start"), l).text, "会话「搭本体的会话」");
  assert.equal(auditTarget(by("question.answer"), l).text, "提问「这次活动的目标是什么？」");
});
