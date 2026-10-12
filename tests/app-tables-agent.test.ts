/**
 * Agent 用数据表（docs/superpowers/specs/2026-10-09-app-tables-design.md §7）：@ 数据表、引用块里的结构、read_reference 读表、
 * query_table（筛选、统计、结果能被卡片 $ref 核对）、table_insert / table_update（开关、确认、编辑权限、审计）、资产库接口。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow, findRows, updateRows } from "./helpers/db.ts";

process.env.APP_INVOKE_PER_MINUTE = "100000";
await setupTestDb("app-tables-agent");
await import("../server/assets/hooks");
const { startAppsPlatform, addMember, addAgent, publishTestApp } = await import("./helpers/apps.ts");
const platform = await startAppsPlatform();
const { handleApi } = await import("../server/api.ts");
const server: Server = createServer((req, res) => void handleApi(req, res));
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const base = "http://127.0.0.1:" + (server.address() as any).port;
after(async () => {
  server.closeAllConnections();
  server.close();
  await platform.close();
  await teardownTestDb();
});

const { now, sha } = await import("../server/store");
const apps = await import("../server/engine/apps/installs");
const { invokeCapability } = await import("../server/engine/apps/capabilities");
const { resolveReferences, referencesBlock, addToScope, readReference } = await import("../server/engine/references");
const { compileTools, toolNeedsApproval } = await import("../server/engine/tools");
const { resolveCard } = await import("../shared/cards/resolve.ts");
const { parseCardSpec } = await import("../shared/cards/schema.ts");
const { BACKGROUND_CONTEXT: cc } = await import("@earendil-works/pi-agent-core");
import type { ToolContext } from "../server/engine/tools";
import type { AgentHarnessToolInvocation } from "@earendil-works/pi-agent-core";

const ws = "ws_tables_agent";
const { ctx: owner } = await seedWorkspace({ workspaceId: ws, userId: "u_ta_owner", name: "TA" });
const bob = await addMember(ws, "u_ta_bob");
const carol = await addMember(ws, "u_ta_carol");
const agentId = await addAgent(owner, "分析助手");
// 这个文件测的是 @ 数据表：关掉「可以读取工作空间资产」（打开时 query_table 放宽到有权限的表，见 tests/workspace-assets.test.ts）
{
  const row = (await findRows("assets", { id: agentId }))[0];
  const detail = (await findRows("asset_agents", { id: row.locatorId }))[0];
  await updateRows("asset_agents", { id: detail.id }, { config: JSON.stringify({ ...JSON.parse(detail.config), workspaceAssets: false }) });
}

const app = await publishTestApp(owner, "campaign", {
  permissions: ["data.shared", "data.user"],
  tables: [
    {
      name: "signups",
      title: "报名",
      scope: "shared",
      columns: [
        { name: "name", type: "text", required: true, title: "姓名" },
        { name: "channel", type: "single_select", options: ["meta", "google", "line"], index: true, title: "渠道" },
        { name: "spend", type: "currency", title: "花费" },
        { name: "day", type: "date", title: "日期" },
      ],
    },
    { name: "private_notes", scope: "user", columns: [{ name: "text", type: "text" }] },
  ],
} as any);
const ref = apps.refOf(app.id);
await apps.setVisibility(owner, ref, "workspace");
await apps.install(owner, ref, {});
await apps.install(bob, ref, {});
const rows = [
  { name: "A", channel: "meta", spend: 100, day: "2026-10-01" },
  { name: "B", channel: "meta", spend: 250, day: "2026-10-02" },
  { name: "C", channel: "google", spend: 80, day: "2026-10-02" },
  { name: "D", channel: "line", spend: 40, day: "2026-11-01" },
];
await invokeCapability(owner, ref as any, "tables.insertMany", { table: "signups", rows }, () => {});
const tableAsset = async (name: string, userId = "") => {
  const t = (await findRows("asset_tables", { appRef: ref, name, userId }))[0];
  return (await findRows("assets", { locatorId: t.id, kind: "table" }))[0];
};
const signups = await tableAsset("signups");
const bobNotes = await tableAsset("private_notes", "u_ta_bob");

await insertRow("sessions", { id: "s_ta", workspaceId: ws, agentId, name: "s", createdAt: now(), updatedAt: now() });
await insertRow("runs", { id: "run_ta", workspaceId: ws, sessionId: "s_ta", status: "running", mode: "live", snapshot: "{}", createdAt: now() });
const tcFor = (c = owner): ToolContext => ({ ctx: c, agentId, runId: "run_ta", sessionId: "s_ta", skills: [], activated: new Map(), labels: new Map(), approvalPolicy: new Map(), idempotent: new Map(), depth: 0, chain: [agentId], mcpServers: [], mcpConnections: [] });
const inv: AgentHarnessToolInvocation = { invocationId: "i", operationId: "run_ta", turnId: "t", getMemo: async () => undefined, setMemo: async () => {} };
const exec = async (tc: ToolContext, name: string, args: unknown) => {
  const t = (await compileTools(tc)).find((x) => x.name === name);
  if (!t) throw new Error(`没有工具 ${name}`);
  const r = await t.execute("c", args, () => {}, tc, inv, cc);
  const text = (r.content as any[])[0].text as string;
  if ((r as any).isError) throw new Error(text);
  return JSON.parse(text);
};

test("@ 数据表：能引用；引用块写表结构、行数，提示用 query_table；别人的个人表引用不了", async () => {
  const [a] = await resolveReferences(owner, [signups.id]);
  assert.equal(a.kind, "table");
  const block = await referencesBlock(owner, [a]);
  assert.match(block, /kind="table"/);
  assert.match(block, /数据表「报名」（全空间共享），共 4 行/);
  assert.match(block, /- channel（渠道）：single_select，选项：meta \/ google \/ line/);
  assert.match(block, /query_table/);
  await assert.rejects(resolveReferences(owner, [bobNotes.id]), (e: any) => e.status === 404 && e.code === "reference_unavailable");
});

test("引用范围里有数据表时才有 query_table（只读、免确认）；没开「允许写数据表」时没有写工具", async () => {
  const names = async () => (await compileTools(tcFor())).map((t) => t.name);
  assert.ok(!(await names()).includes("query_table"));
  await addToScope(owner, "s_ta", [{ id: signups.id, kind: "table", name: signups.name }]);
  const n = await names();
  assert.ok(n.includes("query_table"));
  assert.ok(!n.includes("table_insert") && !n.includes("table_update"));
  const tc = tcFor();
  await compileTools(tc);
  assert.equal(await toolNeedsApproval(tc, "query_table"), false);
  // 只读（local）：成功后 loop-guard 不清空已缓存的读结果（tests/loop-guard-readonly.test.ts）
  assert.equal(tc.readOnly?.get("query_table"), "local");
});

test("read_reference 读数据表 = 结构 + 第一页", async () => {
  const r: any = await readReference(owner, "s_ta", signups.id, undefined);
  assert.equal(r.kind, "table");
  assert.equal(r.total, 4);
  assert.deepEqual(r.table.columns.map((c: any) => c.name), ["name", "channel", "spend", "day"]);
  assert.deepEqual(r.rows.map((x: any) => x.name), ["A", "B", "C", "D"]);
});

test("query_table：筛选排序、统计；结果能被卡片 $ref 引用并核对通过", async () => {
  const q = await exec(tcFor(), "query_table", { id: signups.id, where: { channel: { in: ["meta", "google"] } }, sort: "-spend", limit: 2 });
  assert.equal(q.total, 3);
  assert.deepEqual(q.rows.map((x: any) => x.name), ["B", "A"]);
  assert.ok(q.nextCursor);
  assert.equal(q.columns[1].type, "single_select");
  const agg = await exec(tcFor(), "query_table", { id: signups.id, aggregate: { groupBy: "channel", metrics: [{ op: "count" }, { op: "sum", column: "spend" }], sort: "-sum_spend" } });
  assert.deepEqual(agg.groups, [{ group: "meta", count: 2, sum_spend: 350 }, { group: "google", count: 1, sum_spend: 80 }, { group: "line", count: 1, sum_spend: 40 }]);
  const byMonth = await exec(tcFor(), "query_table", { id: signups.id, aggregate: { groupBy: { column: "day", bucket: "month" }, metrics: [{ op: "sum", column: "spend", as: "spend" }] } });
  assert.deepEqual(byMonth.groups, [{ group: "2026-10", spend: 430 }, { group: "2026-11", spend: 40 }]);
  // 卡片：kpi 的值 $ref 到统计结果；表格的行整体引用 groups
  const lookup = (id: string) => (id === "call_agg" ? { stepId: id, label: "查询数据表", ok: true, text: JSON.stringify(agg), value: agg } : undefined);
  const parsed = parseCardSpec({
    type: "kpi",
    title: "渠道花费",
    data: { items: [{ label: "Meta 花费", value: { $ref: "call_agg#/groups/0/sum_spend" } }, { label: "合计", value: { $calc: { op: "sum", args: [{ $ref: "call_agg#/groups/0/sum_spend" }, { $ref: "call_agg#/groups/1/sum_spend" }, { $ref: "call_agg#/groups/2/sum_spend" }] } } }] },
  });
  assert.ok(parsed.ok, (parsed as any).error);
  const r = resolveCard((parsed as any).spec, lookup);
  assert.equal(r.verification.status, "verified");
  assert.equal((r.card.data as any).items[1].value, 470);
  const table = parseCardSpec({
    type: "table",
    title: "按渠道",
    data: { columns: [{ key: "channel", label: "渠道", type: "text" }, { key: "spend", label: "花费", type: "currency" }], rows: { $ref: "call_agg#/groups", map: { channel: "/group", spend: "/sum_spend" } } },
  });
  assert.ok(table.ok, (table as any).error);
  assert.equal(resolveCard((table as any).spec, lookup).verification.status, "verified");
  await assert.rejects(exec(tcFor(), "query_table", { id: signups.id, where: { nope: 1 } }), /没有列「nope」/);
});

test("query_table 只能查引用范围里的表；不是表的内容拒绝", async () => {
  const other = await publishTestApp(owner, "other", { permissions: ["data.shared"], tables: [{ name: "t", scope: "shared", columns: [{ name: "x", type: "text" }] }] } as any);
  await apps.install(owner, apps.refOf(other.id), {});
  const t = (await findRows("asset_tables", { appRef: apps.refOf(other.id) }))[0];
  const asset = (await findRows("assets", { locatorId: t.id, kind: "table" }))[0];
  await assert.rejects(exec(tcFor(), "query_table", { id: asset.id }), /不在本会话的引用范围/);
});

test("table_insert / table_update：开了「允许写数据表」才有，要确认；按当前用户的编辑权限；记审计", async () => {
  const cfg = (await findRows("asset_agents", {}))[0];
  const agentRow = (await findRows("assets", { id: agentId }))[0];
  const detail = (await findRows("asset_agents", { id: agentRow.locatorId }))[0] ?? cfg;
  await updateRows("asset_agents", { id: detail.id }, { config: JSON.stringify({ ...JSON.parse(detail.config), tableWrite: true }) });
  const names = (await compileTools(tcFor())).map((t) => t.name);
  assert.ok(names.includes("table_insert") && names.includes("table_update"));
  const tc = tcFor();
  await compileTools(tc);
  assert.equal(await toolNeedsApproval(tc, "table_insert"), true);
  assert.equal(tc.readOnly?.get("table_insert"), undefined, "写操作不登记只读");
  assert.equal(await toolNeedsApproval(tc, "table_update"), true);
  const ins = await exec(tcFor(), "table_insert", { id: signups.id, row: { name: "E", channel: "line", spend: 5 } });
  assert.equal(ins.row.name, "E");
  assert.equal(ins.row._createdBy, "u_ta_owner");
  const up = await exec(tcFor(), "table_update", { id: signups.id, rowId: ins.row._id, patch: { spend: 6 } });
  assert.equal(up.row.spend, 6);
  await assert.rejects(exec(tcFor(), "table_insert", { id: signups.id, row: { spend: 1 } }), /「姓名」不能为空/);
  const audits = await findRows("audit", { action: "table.row.insert" });
  assert.ok(audits.some((x: any) => /"via":"agent"/.test(x.detail ?? "")));
  // 查看者角色的运行用户：只读
  await assert.rejects(exec(tcFor({ ...carol, role: "viewer" }), "table_insert", { id: signups.id, row: { name: "v" } }), /查看者|只有查看权限/);
});

// ---------------------------------------------------------------- 资产库接口

const cookieOf = async (userId: string) => {
  await insertRow("auth_sessions", { token: sha("tok_" + userId), userId, expiresAt: Date.now() + 3600_000 });
  return `kumi_session=tok_${userId}`;
};
const OWNER = await cookieOf("u_ta_owner");
const BOB = await cookieOf("u_ta_bob");
const CAROL = await cookieOf("u_ta_carol");
const call = async (cookie: string, path: string, method = "GET", body?: unknown) => {
  const r = await fetch(base + "/api" + path, { method, headers: { cookie, "x-workspace-id": ws, "content-type": "application/json", origin: base }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await r.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = text;
  }
  return { status: r.status, body: json, headers: r.headers };
};

test("资产库：GET /table 结构与权限；query 带 total；增改删走校验与审计；查看者与别人的个人表", async () => {
  const meta = await call(BOB, `/assets/${signups.id}/table`);
  assert.equal(meta.status, 200);
  assert.equal(meta.body.kind, "table");
  assert.equal(meta.body.canEdit, true);
  assert.equal(meta.body.retired, false);
  assert.deepEqual(meta.body.columns.map((c: any) => c.type), ["text", "single_select", "currency", "date"]);
  const q = await call(BOB, `/assets/${signups.id}/table/query`, "POST", { where: { channel: "meta" }, sort: "-spend" });
  assert.equal(q.body.total, 2);
  assert.deepEqual(q.body.rows.map((r: any) => r.name), ["B", "A"]);
  const bad = await call(BOB, `/assets/${signups.id}/table/rows`, "POST", { row: { channel: "tv" } });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.code, "invalid_row");
  assert.equal(bad.body.details.column, "channel");
  const added = await call(BOB, `/assets/${signups.id}/table/rows`, "POST", { row: { name: "F", channel: "google" } });
  assert.equal(added.status, 200);
  const id = added.body.row._id;
  const patched = await call(BOB, `/assets/${signups.id}/table/rows/${id}`, "PATCH", { patch: { spend: 9 }, expectedUpdatedAt: added.body.row._updatedAt });
  assert.equal(patched.body.row.spend, 9);
  const stale = await call(BOB, `/assets/${signups.id}/table/rows/${id}`, "PATCH", { patch: { spend: 10 }, expectedUpdatedAt: 1 });
  assert.equal(stale.status, 409);
  assert.equal((await call(BOB, `/assets/${signups.id}/table/rows/${id}`, "DELETE")).status, 200);
  assert.equal((await call(BOB, `/assets/${signups.id}/table/rows/${id}`, "DELETE")).status, 404);
  for (const a of ["table.row.insert", "table.row.update", "table.row.delete"]) assert.ok((await findRows("audit", { action: a })).length > 0, a);
  // 别人的个人表：看不到
  assert.equal((await call(OWNER, `/assets/${bobNotes.id}/table`)).status, 404);
  // 查看者角色：能看不能改
  await updateRows("memberships", { workspaceId: ws, userId: "u_ta_carol" }, { role: "viewer" });
  const cm = await call(CAROL, `/assets/${signups.id}/table`);
  assert.equal(cm.body.canEdit, false);
  assert.equal((await call(CAROL, `/assets/${signups.id}/table/rows`, "POST", { row: { name: "x" } })).status, 403);
});

test("资产库：导出 CSV（当前筛选与排序、列头用标题、UTF-8 BOM、防公式注入），记审计", async () => {
  await invokeCapability(owner, ref as any, "tables.insert", { table: "signups", row: { name: "=HYPERLINK(1)", channel: "line", spend: 1 } }, () => {});
  const q = encodeURIComponent(JSON.stringify({ where: { channel: "line" }, sort: "spend" }));
  const r = await fetch(base + `/api/assets/${signups.id}/table/export.csv?q=${q}`, { headers: { cookie: OWNER, "x-workspace-id": ws, origin: base } });
  assert.equal(r.status, 200);
  assert.match(r.headers.get("content-type") ?? "", /text\/csv/);
  // fetch 的 text() 会吃掉 BOM：按字节解码
  const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(await r.arrayBuffer());
  assert.ok(text.startsWith("﻿姓名,渠道,花费,日期,"));
  const lines = text.trim().split("\r\n");
  assert.equal(lines.length, 4, text);
  assert.ok(lines.some((l) => l.startsWith("'=HYPERLINK(1)")));
  assert.ok((await findRows("audit", { action: "table.export" })).length > 0);
});
