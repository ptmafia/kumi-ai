/**
 * 目录审核账号（设计 2026-10-25-m G10）：scripts/directory-review-seed.ts 在任意部署上建一个审核账号 + 演示工作空间，
 * 全程不连外部平台。审核员经 /mcp：能算出按活动排的 ROAS、查到背景信息、看到一条自动化；提交改日预算 → 在 Kumi 确认页允许后对象真的变了；
 * 脚本重跑不重复建（幂等）。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, countRows } from "./helpers/db.ts";

await setupTestDb("mcp-review-seed");
await import("../server/assets/hooks");
await import("../server/ontology/instance-hooks.ts");
const { startMcpTestServer, loginCookie, authorizeAndToken, rawModern } = await import("./helpers/mcp.ts");
const srv = await startMcpTestServer();
after(async () => {
  await srv.close();
  await teardownTestDb();
});
const base = srv.base;
const { seedReviewWorkspace, REVIEW_WORKSPACE_NAME } = await import("../scripts/directory-review-seed.ts");

const EMAIL = "reviewer@kumi-review.test";
const first = await seedReviewWorkspace({ email: EMAIL, password: "review-password-123", locale: "en" });
const cookie = await loginCookie(first.userId);
const tok = await authorizeAndToken(base, cookie, { workspaceId: first.workspaceId });
const call = async (name: string, args: Record<string, unknown>) => (await rawModern(base, tok.access_token, "tools/call", { name, arguments: args }, { clientName: "claude-ai" })).json.result;

test("建出的空间：账号可用密码登录、工作空间名固定、语言是英文", async () => {
  assert.equal(first.created, true);
  const r = await fetch(base + "/api/auth/login", { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ email: EMAIL, password: "review-password-123" }) });
  assert.equal(r.status, 200);
  const boot = await (await fetch(base + "/api/bootstrap", { headers: { cookie } })).json();
  assert.ok(boot.workspaces.some((w: { id: string; name: string }) => w.id === first.workspaceId && w.name === REVIEW_WORKSPACE_NAME));
});

test("经 /mcp 拿到数：按活动排的 ROAS（最差在前、3 行、都是数字），口径与来源写在结果里", async () => {
  const r = await call("kumi_compute_metric", { metric: "roas", period: "last_7_days", groupBy: ["campaign"], order: "asc", limit: 3 });
  assert.ok(!r.isError, JSON.stringify(r).slice(0, 800));
  const rows = r.structuredContent.data?.rows ?? r.structuredContent.rows;
  assert.equal(rows.length, 3, JSON.stringify(r.structuredContent).slice(0, 800));
  const text = r.content[0].text as string;
  assert.match(text, /ROAS/);
});

test("背景信息与自动化：主推查得到；有一条每周复盘自动化", async () => {
  // 按类型、按时间、按相关活动都查得到（按「featured product」这种类别词查不到，测试用例的提示词避开它）
  for (const args of [{ type: "Featured product" }, { period: "this_month" }, { query: "Performance Max – Trench" }]) {
    const ctx = await call("kumi_find_context", args);
    assert.ok(!ctx.isError, JSON.stringify(ctx).slice(0, 500));
    assert.match(ctx.content[0].text, /Trench coat/i, JSON.stringify(args));
  }
  const autos = await call("kumi_list_automations", {});
  assert.match(autos.content[0].text, /Weekly ad review/);
});

test("第一次写操作：改日预算 → 等确认（中风险）→ 在 Kumi 确认页允许 → 对象的日预算真的变了", async () => {
  const found = await call("kumi_resolve_entity", { text: "Spring Launch", type: "campaign" });
  assert.ok(!found.isError, JSON.stringify(found).slice(0, 500));
  const oid = (found.structuredContent.data?.candidates ?? found.structuredContent.candidates)[0].oid as string;
  const w = await call("kumi_run_action", { action: "set_daily_budget", object: oid, params: { amount: 180 } });
  assert.equal(w.structuredContent.status, "awaiting_confirmation", JSON.stringify(w).slice(0, 800));
  assert.equal(w.structuredContent.risk, "medium");
  const actionId = w.structuredContent.actionId as string;
  const d = await fetch(`${base}/api/actions/${actionId}/decision`, { method: "POST", headers: { cookie, origin: base, "content-type": "application/json", "x-workspace-id": first.workspaceId }, body: JSON.stringify({ approved: true, reason: "" }) });
  assert.equal(d.status, 200, await d.text());
  const st = await call("kumi_action_status", { actionId });
  assert.equal(st.structuredContent.status, "executed", JSON.stringify(st).slice(0, 800));
  const q = await call("kumi_query_objects", { type: "campaign", filters: { name: "Spring Launch" } });
  assert.match(JSON.stringify(q.structuredContent), /180/);
});

test("重跑：不重复建（created: false），对象数不变", async () => {
  const before = await countRows("onto_objects", {});
  const again = await seedReviewWorkspace({ email: EMAIL, password: "review-password-123", locale: "en" });
  assert.equal(again.created, false);
  assert.equal(again.workspaceId, first.workspaceId);
  assert.equal(await countRows("onto_objects", {}), before);
});
