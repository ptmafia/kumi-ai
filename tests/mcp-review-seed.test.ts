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

// 生产的默认套餐是试用：审核空间不能吃到 14 天试用（会过期），也不能占企业域名的试用名额
process.env.KUMI_BILLING_DEFAULT_PLAN = "trial";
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
  // 设计复核 C1：第一行组数前后一致（共 4 组、列 3 组）；比率不说「合计」、说整体；文字里的数取到两位；没有外部客户端里不存在的「卡片」
  const first = text.split("\n")[0];
  assert.match(first, /3 of 4 groups/, first);
  assert.match(first, /overall \d+\.\d{2}\b/, first);
  assert.doesNotMatch(first, /total/i, first);
  assert.doesNotMatch(text, /\d\.\d{5,}/, "文字里没有一长串小数");
  assert.doesNotMatch(text, /card subtitle|in the card/i);
  // 结构化结果里的数不动（给程序用，照服务端原值）
  assert.ok(rows.some((x: { value: number }) => String(x.value).length > 6));
});

test("背景信息与自动化：主推查得到；有一条每周复盘自动化", async () => {
  // 按类型、按时间、按相关活动都查得到（按「featured product」这种类别词查不到，测试用例的提示词避开它）
  // 设计复核后补：按「featured」这种类别词问（目录测试用例「What are we featuring this month」）也要查得到，不能因为它不是对象名就全被筛掉
  for (const args of [{ type: "Featured product" }, { period: "this_month" }, { query: "Performance Max – Trench" }, { query: "featured", period: "this_month" }, { query: "featured product" }]) {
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
  // 设计复核 I5：提交后的文字让 AI 能转告用户——要改什么、多久内有效、确认完回来说一声
  const wt = w.content[0].text as string;
  assert.match(wt, /Spring Launch/, wt);
  assert.match(wt, /24 hours/, wt);
  assert.match(wt, /come back/i, wt);
  const d = await fetch(`${base}/api/actions/${actionId}/decision`, { method: "POST", headers: { cookie, origin: base, "content-type": "application/json", "x-workspace-id": first.workspaceId }, body: JSON.stringify({ approved: true, reason: "" }) });
  assert.equal(d.status, 200, await d.text());
  const st = await call("kumi_action_status", { actionId });
  assert.equal(st.structuredContent.status, "executed", JSON.stringify(st).slice(0, 800));
  // 设计复核 C3：回到客户端查到的结果写清改了什么（AI 能说出「150 → 180」）
  assert.match(st.content[0].text, /Spring Launch/, st.content[0].text);
  assert.match(st.content[0].text, /150 → 180/, st.content[0].text);
  assert.match(st.structuredContent.summary, /150 → 180/);
  const { findRows } = await import("./helpers/db.ts");
  const rows = (await findRows("onto_objects", { workspaceId: first.workspaceId, type: "campaign" })) as { value: string }[];
  const spring = rows.map((r) => JSON.parse(r.value)).find((d) => d.name === "Spring Launch");
  assert.equal(spring.daily_budget, 180);
});

test("不过期：审核空间是不限期的套餐（不是 14 天试用），不占这个邮箱 / 域名的试用名额；每周复盘自动化有截止日期", async () => {
  const { findRow, findRows } = await import("./helpers/db.ts");
  const sub = (await findRow("billing_subscriptions", { workspaceId: first.workspaceId })) as { plan: string; trialEndsAt: number | null; status: string };
  assert.equal(sub.plan, "internal");
  assert.ok(!sub.trialEndsAt);
  assert.equal((await findRows("trial_claims", { workspaceId: first.workspaceId })).length, 0);
  const auto = (await findRow("automations", { workspaceId: first.workspaceId })) as { endsAt: number | null };
  assert.ok(auto.endsAt && auto.endsAt > Date.now() && auto.endsAt < Date.now() + 70 * 86_400_000, "约 60 天后结束");
});

test("已有账号（不是脚本建的）：拒绝，不往别人的账号里加空间；平台管理员邮箱拒绝", async () => {
  const { insertRow } = await import("./helpers/db.ts");
  await insertRow("users", { id: "usr_colleague", email: "colleague@kumi-review.test", name: "Colleague", password: "x", createdAt: Date.now() });
  await assert.rejects(seedReviewWorkspace({ email: "colleague@kumi-review.test", password: "review-password-123" }), /已经有账号/);
  process.env.PLATFORM_ADMIN_EMAILS = "ops@kumi-review.test";
  try {
    await assert.rejects(seedReviewWorkspace({ email: "ops@kumi-review.test", password: "review-password-123" }), /平台管理员/);
  } finally {
    delete process.env.PLATFORM_ADMIN_EMAILS;
  }
});

test("重跑补数据：最近的投放数据补到昨天，本月主推覆盖今天（审核拖得久也不会查不到数）", async () => {
  const { findRows, updateRows } = await import("./helpers/db.ts");
  // 模拟过了 10 天：删掉最近 10 天的数据
  const all = (await findRows("onto_objects", { workspaceId: first.workspaceId, type: "campaign_daily" })) as { id: string; value: string }[];
  const cutoff = new Date(Date.now() - 10 * 86_400_000).toISOString().slice(0, 10);
  const { deleteRows } = await import("./helpers/db.ts");
  for (const r of all) if (JSON.parse(r.value).date > cutoff) await deleteRows("onto_objects", { id: r.id });
  void updateRows;
  const again = await seedReviewWorkspace({ email: EMAIL, password: "review-password-123", locale: "en" });
  assert.equal(again.created, false);
  const after = (await findRows("onto_objects", { workspaceId: first.workspaceId, type: "campaign_daily" })) as { value: string }[];
  const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  assert.ok(after.some((r) => JSON.parse(r.value).date === yesterday), "补到昨天");
  assert.equal(after.length, all.length, "补的天数正好是删掉的");
  const r = await call("kumi_compute_metric", { metric: "roas", period: "last_7_days", groupBy: ["campaign"], order: "asc", limit: 3 });
  assert.equal((r.structuredContent.data?.rows ?? r.structuredContent.rows).length, 3);
});

test("重跑：不重复建（created: false），对象数不变", async () => {
  const before = await countRows("onto_objects", {});
  const again = await seedReviewWorkspace({ email: EMAIL, password: "review-password-123", locale: "en" });
  assert.equal(again.created, false);
  assert.equal(again.workspaceId, first.workspaceId);
  assert.equal(await countRows("onto_objects", {}), before);
});
