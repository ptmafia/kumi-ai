/**
 * 本体对象接口（计划 M1-5）：/api/ontology/objects、/api/ontology/links 端到端，经真实发布（M1-4）：
 * 增改删与乐观锁、权限（成员只读）、来源类型只读、关系与 required、场景扩展、导出 CSV 与审计、发布时的数据检查与去类型软删。三库都跑。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow, findRows } from "./helpers/db.ts";
import { BUDGET_LINE, INITIATIVE } from "./helpers/ontology-instances.ts";
import type { OntologyDef } from "../shared/ontology/types.ts";

await setupTestDb("ontology-instances-api");
const { handleApi } = await import("../server/api.ts");
const app: Server = createServer((req, res) => void handleApi(req, res));
await new Promise<void>((r) => app.listen(0, "127.0.0.1", r));
const base = "http://127.0.0.1:" + (app.address() as any).port;
after(async () => {
  app.closeAllConnections();
  app.close();
  await teardownTestDb();
});
const { sha } = await import("../server/store");
const { addMember } = await import("./helpers/apps.ts");
const ws = "ws_onto_inst_api";
await seedWorkspace({ workspaceId: ws, userId: "u_ia_owner", name: "IA" });
await addMember(ws, "u_ia_ed", "editor");
await addMember(ws, "u_ia_mem", "member");
const cookieOf = async (userId: string) => {
  const token = `tok_${userId}`;
  await insertRow("auth_sessions", { token: sha(token), userId, expiresAt: Date.now() + 3600_000 });
  return `kumi_session=${token}`;
};
const OWNER = await cookieOf("u_ia_owner");
const ED = await cookieOf("u_ia_ed");
const MEM = await cookieOf("u_ia_mem");
const call = async (cookie: string, path: string, method = "GET", body?: unknown) => {
  const r = await fetch(base + "/api" + path, { method, headers: { cookie, "x-workspace-id": ws, "content-type": "application/json", origin: base }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await r.text();
  let parsed: any = text;
  try {
    parsed = JSON.parse(text);
  } catch {
    /* CSV */
  }
  return { status: r.status, body: parsed, headers: r.headers };
};
const ok = (r: { status: number; body: any }, status = 200) => {
  assert.equal(r.status, status, JSON.stringify(r.body));
  return r.body;
};

/** 公共本体：营销活动（去掉 guard：它引用的广告活动关系要集成）+ 预算行 */
const strip = (t: typeof INITIATIVE) => {
  const { slot: _s, ...rest } = { ...t } as any;
  void _s;
  return {
    ...rest,
    uniqueSlots: undefined,
    properties: t.properties.map(({ slot: _x, ...p }) => (p.transitions ? { ...p, transitions: { allowed: p.transitions.allowed } } : p)),
  };
};
const coreDef = (extra: Partial<OntologyDef> = {}): OntologyDef => ({
  types: [strip(INITIATIVE), strip(BUDGET_LINE)],
  links: [{ name: "budget_owner", from: "budget_line", to: "marketing_initiative", title: "归属", inverseTitle: "预算", cardinality: "many_to_one", basis: "manual", required: true }],
  constraints: [
    { name: "dates_ordered", on: "marketing_initiative", check: "end_date == null || end_date >= start_date", severity: "error", message: "结束日期不能早于开始日期" },
    { name: "budget_cap", on: "marketing_initiative", check: "budget == null || budget <= 1000", severity: "warn", message: "预算超过 1000" },
  ],
  guidance: [],
  measures: [],
  metrics: [],
  actions: [],
  ...extra,
});

async function publishDraft(cookie: string, ref: string, def: OntologyDef) {
  const cur = ok(await call(cookie, `/ontology/${ref}`));
  const saved = ok(await call(cookie, `/ontology/${ref}/draft`, "PUT", { definition: def, expectedDraftHash: cur.data.draftHash }));
  return call(cookie, `/ontology/${ref}/publish`, "POST", { expectedDraftHash: saved.data.draftHash });
}

const T = "/ontology/objects/marketing_initiative";
let a: any;

test("发布公共本体后：编辑者能增改删，成员只读；乐观锁 409；错误验证规则拒绝、warn 返回警告", async () => {
  ok(await publishDraft(OWNER, "core", coreDef()));
  a = ok(await call(ED, T, "POST", { value: { code: "11", name: "双11", status: "draft", start_date: "2026-11-01" } }), 201).object;
  assert.equal(a._version, 1);
  assert.equal((await call(MEM, T, "POST", { value: { code: "12", name: "x" } })).status, 403);
  const list = ok(await call(MEM, `${T}?where=${encodeURIComponent(JSON.stringify({ start_date: { gte: "2026-10-01" } }))}&sort=-start_date`));
  assert.deepEqual(list.rows.map((r: any) => r._oid), [a._oid]);
  assert.equal(ok(await call(MEM, `${T}/${a._oid}`)).name, "双11");
  const upd = ok(await call(ED, `${T}/${a._oid}`, "PATCH", { value: { budget: 5000 }, expectedVersion: 1 }));
  assert.equal(upd.object._version, 2);
  assert.deepEqual(upd.warnings.map((w: any) => w.name), ["budget_cap"]);
  const stale = await call(ED, `${T}/${a._oid}`, "PATCH", { value: { budget: 1 }, expectedVersion: 1 });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.code, "conflict");
  const bad = await call(ED, `${T}/${a._oid}`, "PATCH", { value: { end_date: "2026-10-01" } });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.code, "constraint_violation");
  assert.equal(bad.body.error, "结束日期不能早于开始日期");
  assert.equal((await call(MEM, `${T}/${a._oid}`, "DELETE")).status, 403);
  const hist = ok(await call(MEM, `${T}/${a._oid}/versions`));
  assert.deepEqual(hist.versions.map((v: any) => v.version), [2, 1]);
  // 路径里的类型对不上 → 404
  assert.equal((await call(ED, `/ontology/objects/budget_line/${a._oid}`, "PATCH", { value: { amount: 1 } })).status, 404);
  assert.equal((await call(ED, "/ontology/objects/nope", "GET")).body.code, "unknown_type");
});

test("关系：建、required 不能解除最后一条、基数；成员不能建", async () => {
  const line = ok(await call(ED, "/ontology/objects/budget_line", "POST", { value: { amount: 10 } }), 201).object;
  assert.equal((await call(MEM, "/ontology/links", "POST", { link: "budget_owner", fromId: line._oid, toId: a._oid })).status, 403);
  const l = ok(await call(ED, "/ontology/links", "POST", { link: "budget_owner", fromId: line._oid, toId: a._oid }), 201);
  const b = ok(await call(ED, T, "POST", { value: { code: "618", name: "618" } }), 201).object;
  assert.equal((await call(ED, "/ontology/links", "POST", { link: "budget_owner", fromId: line._oid, toId: b._oid })).body.code, "cardinality");
  assert.equal((await call(ED, `/ontology/links/${l.id}`, "DELETE")).body.code, "link_required");
  const links = ok(await call(MEM, `/ontology/objects/budget_line/${line._oid}/links`));
  assert.deepEqual(links.links.map((x: any) => x.toId), [a._oid]);
});

test("场景扩展：经场景发布后按场景读写；导出 CSV 带扩展列并审计", async () => {
  const sc = ok(await call(OWNER, "/ontology/scenarios", "POST", { name: "大促复盘", slug: "promo", uses: ["marketing_initiative"] }), 201);
  const scenarioDef: OntologyDef = {
    types: [],
    links: [],
    constraints: [],
    guidance: [],
    measures: [],
    metrics: [],
    actions: [],
    uses: ["marketing_initiative"],
    extends: { marketing_initiative: { properties: [{ name: "tier", title: "等级", type: "text" }] } },
  };
  ok(await publishDraft(OWNER, sc.id, scenarioDef));
  const r = ok(await call(ED, `${T}/${a._oid}`, "PATCH", { value: { tier: "gold" }, scenario: "promo" }));
  assert.equal(r.object.tier, "gold");
  assert.equal(ok(await call(MEM, `${T}/${a._oid}?scenario=promo`)).tier, "gold");
  assert.equal(ok(await call(MEM, `${T}/${a._oid}`)).tier, undefined);
  assert.deepEqual(ok(await call(MEM, `${T}?scenario=promo&where=${encodeURIComponent(JSON.stringify({ tier: "gold" }))}`)).rows.map((x: any) => x._oid), [a._oid]);
  const csv = await call(MEM, `/ontology/objects/marketing_initiative/export.csv?scenario=promo&sort=code`);
  assert.equal(csv.status, 200);
  assert.match(csv.headers.get("content-type") || "", /text\/csv/);
  const lines = String(csv.body).replace(/^﻿/, "").trim().split("\r\n");
  assert.ok(lines[0].startsWith("编号,名称,状态"));
  assert.ok(lines[0].includes("等级"));
  assert.equal(lines.length, 3);
  const audits = await findRows("audit", { workspaceId: ws });
  const actions = audits.map((x: any) => x.action);
  for (const act of ["ontology.object.insert", "ontology.object.update", "ontology.link.insert", "ontology.export"]) assert.ok(actions.includes(act), `缺审计 ${act}`);
});

test("发布时的数据检查：加必填且已有空值拒绝；新 error 验证规则有违反只警告；去掉类型后对象软删", async () => {
  const required = coreDef({ types: [{ ...strip(INITIATIVE), properties: strip(INITIATIVE).properties.map((p: any) => (p.name === "end_date" ? { ...p, required: true } : p)) }, strip(BUDGET_LINE)] });
  const blocked = await publishDraft(OWNER, "core", required);
  assert.equal(blocked.status, 409, JSON.stringify(blocked.body));
  assert.equal(blocked.body.code, "publish_blocked");
  assert.ok(blocked.body.details.problems.some((p: any) => p.code === "data_invalid" && p.params.n === 2));
  const stricter = coreDef({ constraints: [...coreDef().constraints, { name: "budget_small", on: "marketing_initiative", check: "budget == null || budget <= 100", severity: "error", message: "预算不超过 100" }] });
  const pub = await publishDraft(OWNER, "core", stricter);
  assert.equal(pub.status, 200, JSON.stringify(pub.body));
  assert.ok(pub.body.warnings.some((w: any) => w.code === "constraint_violations" && w.params.n === 1));
  const v = await findRows("onto_violations", { workspaceId: ws, constraintName: "budget_small" });
  assert.equal(v.length, 1);
  // 去掉预算行类型：对象软删
  const noLines = coreDef({ types: [strip(INITIATIVE)], links: [], constraints: stricter.constraints });
  const pub2 = await publishDraft(OWNER, "core", noLines);
  assert.equal(pub2.status, 200, JSON.stringify(pub2.body));
  assert.ok(pub2.body.warnings.some((w: any) => w.code === "type_removed_data"));
  const lines = await findRows("onto_objects", { workspaceId: ws, type: "budget_line" });
  assert.ok(lines.length > 0 && lines.every((x: any) => x.deletedAt > 0 && x.deletedReason === "type_removed"));
});
