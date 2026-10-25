/**
 * 写工具（设计 §5.4、§7.5；计划 T4.3、T4.4）：自动规则、背景信息、本体动作（经集成改广告平台）。
 * - 只生成确认、不执行；计划失败直接人话报错、不生成确认；
 * - 风险服务端判定：集成动作（平台写）与批量 → 高（即使白名单宿主也不发凭据、只给 Kumi 页面）；规则 → 中；记背景信息 → 低；
 * - 执行：以点按钮的人重新计划 → 只调一次平台写（结果不明不重试）→ 审计 ontology.action（via mcp:<grant>）与 mcp.action.decide；
 * - 过期 409；拒绝不执行；成员（没有编辑权限）不能提交本体动作；外部不能建自动执行的规则；
 * - kumi_list_actions 列出参数与风险。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace, findRow, findRows, updateRows, countRows } from "./helpers/db.ts";
import { startFakePlatforms, seedDouble11, metaCampaignId, FAKE_IDS } from "./helpers/fake-ad-platforms.ts";
import { publishDtcCore } from "./helpers/ontology-live.ts";
import { STANDARD_WRITE_ACTIONS } from "../shared/ontology/standard-actions.ts";

await setupTestDb("mcp-write-tools");
await import("../server/assets/hooks");
await import("../server/ontology/instance-hooks.ts");
const fake = await startFakePlatforms();
const { startMcpTestServer, loginCookie, authorizeAndToken, rawModern } = await import("./helpers/mcp.ts");
const srv = await startMcpTestServer();
after(async () => {
  await srv.close();
  await fake.close();
  await teardownTestDb();
});
const base = srv.base;
const { addResource } = await import("../server/store.ts");
const { addMember } = await import("./helpers/apps.ts");
const { adActions } = await import("../server/ontology/packs/ads.ts");
const { txOf } = await import("../server/ontology/packs/build.ts");
const { objectId } = await import("../shared/ontology/ids.ts");
const { contextTypeFromTemplate, contextTemplateOf } = await import("../server/ontology/context/templates.ts");

const ws = "ws_mcpw";
const { ctx } = await seedWorkspace({ workspaceId: ws, userId: "u_w_owner", name: "Write WS" });
await addMember(ws, "u_w_mem", "member");
const defs = fake.integrations();
const writes = (p: "meta" | "google_ads") => STANDARD_WRITE_ACTIONS.filter((a) => a.platform === p).map((a) => ({ name: a.name, title: a.name, description: "", method: a.method, path: a.path, input: a.input, effect: "write" }));
await addResource(ctx, "integration", defs.meta.name, { ...defs.meta.data, actions: [...(defs.meta.data.actions as unknown[]), ...writes("meta")] }, defs.meta.secret);
for (const p of ["shopify", "ga4"] as const) await addResource(ctx, "integration", defs[p].name, defs[p].data, defs[p].secret);
await addResource(ctx, "integration", defs.google_ads.name, { ...defs.google_ads.data, actions: [...(defs.google_ads.data.actions as unknown[]), ...writes("google_ads")] }, defs.google_ads.secret);
await publishDtcCore(ctx, (def) => {
  const campaign = def.types.find((x) => x.name === "campaign")!;
  campaign.properties.push({ name: "account_id", title: "所属账户编号", type: "identifier" }, { name: "daily_budget", title: "日预算", type: "currency" }, { name: "budget_id", title: "预算编号", type: "identifier" });
  const [meta, google] = campaign.sources!;
  meta.input.fields = "id,account_id,name,status,daily_budget";
  Object.assign(meta.map, { account_id: "/account_id", daily_budget: { path: "/daily_budget", scale: 0.01 } });
  google.input.query = "SELECT customer.id, campaign.id, campaign.name, campaign.status, campaign_budget.id, campaign_budget.amount_micros FROM campaign";
  Object.assign(google.map, { account_id: "/customer/id", daily_budget: { path: "/campaignBudget/amountMicros", scale: 1e-6 }, budget_id: "/campaignBudget/id" });
  const tx = txOf("zh");
  const m = adActions(tx, "meta");
  const g = adActions(tx, "google_ads");
  def.actions = [...(def.actions ?? []), ...m.map((a, i) => ({ ...a, integration: [...a.integration!, ...g[i].integration!] }))];
  def.types.push(contextTypeFromTemplate(contextTemplateOf("competitor")!, { has: (n: string) => def.types.some((t) => t.name === n) }) as never);
});
seedDouble11(fake);
for (const c of fake.meta.campaigns) Object.assign(c, { account_id: FAKE_IDS.metaAccount.slice(4), daily_budget: "50000" });
const metaOid = (id: string) => objectId(ws, "campaign", `meta|${metaCampaignId(id)}`);
const OWNER = await loginCookie("u_w_owner");
const tok = await authorizeAndToken(base, OWNER, { workspaceId: ws });
const memTok = await authorizeAndToken(base, await loginCookie("u_w_mem"), { workspaceId: ws });
const UI = { clientName: "chatgpt", clientCaps: { extensions: { "io.modelcontextprotocol/ui": { mimeTypes: ["text/html;profile=mcp-app"] } } } };
const call = (t: string, name: string, args: Record<string, unknown>, o: Parameters<typeof rawModern>[4] = {}) => rawModern(base, t, "tools/call", { name, arguments: args }, o).then((r) => r.json);
const textOf = (r: any) => String(r?.content?.[0]?.text ?? "");
const decide = (id: string, approved = true) => fetch(`${base}/api/actions/${id}/decision`, { method: "POST", headers: { cookie: OWNER, origin: base, "content-type": "application/json", "x-workspace-id": ws }, body: JSON.stringify({ approved, reason: "" }) });
const posts = () => fake.callsOf("meta").filter((c) => c.method === "POST");

test("kumi_list_actions：动作名、参数、风险（集成动作 = 高）", async () => {
  const r = await call(tok.access_token, "kumi_list_actions", { type: "campaign" });
  const list = r.result.structuredContent.data.actions;
  const pause = list.find((a: { name: string }) => a.name === "pause_campaign");
  assert.ok(pause, JSON.stringify(list).slice(0, 300));
  assert.equal(pause.risk, "high");
});

test("kumi_list_actions 带 object：按对象的真实类型列动作（_oid 没有类型前缀）", async () => {
  const found = await call(tok.access_token, "kumi_resolve_entity", { text: "m1", type: "campaign" });
  const oid = found.result.structuredContent.data.candidates.find((c: { oid: string }) => c.oid === metaOid("m1"))?.oid;
  assert.ok(oid, JSON.stringify(found.result.structuredContent).slice(0, 400));
  const r = await call(tok.access_token, "kumi_list_actions", { object: oid });
  const names = r.result.structuredContent.data.actions.map((a: { name: string }) => a.name);
  assert.ok(names.includes("pause_campaign"), JSON.stringify(r.result).slice(0, 400));
  const byType = (await call(tok.access_token, "kumi_list_actions", { type: "campaign" })).result.structuredContent.data.actions.map((a: { name: string }) => a.name);
  assert.deepEqual(names.sort(), byType.sort());
  // 不认得的对象：说清楚，不假装「没有能提交的动作」
  const unknown = await call(tok.access_token, "kumi_list_actions", { object: "oAAAAAAAAAAAAAAAAAAAA" });
  assert.equal(unknown.result.isError, true, JSON.stringify(unknown.result).slice(0, 300));
  assert.match(textOf(unknown.result), /kumi_resolve_entity/);
});

test("kumi_run_action（平台写）：高风险——白名单宿主也不发凭据，只给 Kumi 页面；确认后只调一次平台写，审计 via mcp:<grant>", async () => {
  fake.reset();
  const r = await call(tok.access_token, "kumi_run_action", { action: "pause_campaign", object: metaOid("m1") }, UI);
  const sc = r.result.structuredContent;
  assert.equal(sc.status, "awaiting_confirmation", JSON.stringify(r).slice(0, 400));
  assert.equal(sc.risk, "high");
  assert.equal(r.result._meta["kumi/confirm"].confirmToken, undefined);
  assert.match(textOf(r.result), /高风险操作，只能在 Kumi 里由用户本人确认/);
  assert.equal(posts().length, 0, "没执行");
  const row = await findRow("actions", { id: sc.actionId });
  const preview = JSON.parse(row.preview);
  assert.deepEqual(preview.data.ontologyAction.integration?.platform, "meta");
  assert.equal((await decide(sc.actionId)).status, 200);
  assert.equal(posts().length, 1, "只调一次写动作");
  const done = await findRow("actions", { id: sc.actionId });
  assert.equal(done.status, "completed");
  const grantId = (await findRows("oauth_grants", { userId: "u_w_owner" }))[0].id;
  const oa = (await findRows("audit", { workspaceId: ws, action: "ontology.action" })).map((a: { detail: string }) => JSON.parse(a.detail));
  assert.ok(oa.some((d: { via?: string }) => d.via === `mcp:${grantId}`), JSON.stringify(oa).slice(0, 300));
  // 批量：高风险
  const many = await call(tok.access_token, "kumi_run_action", { action: "pause_campaign", objects: [metaOid("m2"), metaOid("m3")] });
  assert.equal(many.result.structuredContent.risk ?? JSON.parse((await findRow("actions", { id: many.result.structuredContent.actionId })).result).mcp.risk, "high");
});

test("计划失败直接人话报错、不生成确认；成员不能提交本体动作；拒绝不执行；过期 409", async () => {
  const before = await countRows("actions", { workspaceId: ws });
  const bad = await call(tok.access_token, "kumi_run_action", { action: "no_such_action", object: metaOid("m1") });
  assert.equal(bad.result.isError, true);
  assert.equal(await countRows("actions", { workspaceId: ws }), before);
  const mem = await call(memTok.access_token, "kumi_run_action", { action: "pause_campaign", object: metaOid("m1") });
  assert.equal(mem.result.isError, true);
  assert.match(textOf(mem.result), /编辑权限/);
  fake.reset();
  const r = await call(tok.access_token, "kumi_run_action", { action: "pause_campaign", object: metaOid("m4") });
  assert.equal((await decide(r.result.structuredContent.actionId, false)).status, 200);
  assert.equal(posts().length, 0);
  assert.equal((await findRow("actions", { id: r.result.structuredContent.actionId })).status, "rejected");
  const r2 = await call(tok.access_token, "kumi_run_action", { action: "pause_campaign", object: metaOid("m5") });
  await updateRows("actions", { id: r2.result.structuredContent.actionId }, { expiresAt: Date.now() - 1 });
  assert.equal((await decide(r2.result.structuredContent.actionId)).status, 409);
  assert.equal(posts().length, 0);
});

test("kumi_create_rule：中风险；确认后建好；外部不能建自动执行；kumi_update_rule 暂停", async () => {
  const r = await call(tok.access_token, "kumi_create_rule", { when: { metric: { name: "spend", period: "today", op: ">", value: 1000 } }, title: "花费超 1000 提醒我" });
  const sc = r.result.structuredContent;
  assert.equal(sc.status, "awaiting_confirmation", JSON.stringify(r).slice(0, 500));
  assert.equal(JSON.parse((await findRow("actions", { id: sc.actionId })).result).mcp.risk, "medium");
  const preview = JSON.parse((await findRow("actions", { id: sc.actionId })).preview);
  assert.equal(preview.component, "ontology_rule");
  assert.equal(await countRows("onto_rules", { workspaceId: ws }), 0);
  assert.equal((await decide(sc.actionId)).status, 200);
  const rules = await findRows("onto_rules", { workspaceId: ws });
  assert.equal(rules.length, 1);
  assert.equal(rules[0].createdBy, "u_w_owner");
  const auto = await call(tok.access_token, "kumi_create_rule", { when: { metric: { name: "spend", period: "today", op: ">", value: 1 } }, then: [{ action: "pause_campaign", mode: "auto" }] });
  assert.equal(auto.result.isError, true);
  const p = await call(tok.access_token, "kumi_update_rule", { id: rules[0].id, status: "paused" });
  assert.equal((await decide(p.result.structuredContent.actionId)).status, 200);
  assert.equal((await findRow("onto_rules", { id: rules[0].id })).status, "paused");
});

test("kumi_record_context：低风险；字段不合格直接报错；确认后记进背景信息（来源写外部 AI 客户端）", async () => {
  const bad = await call(tok.access_token, "kumi_record_context", { type: "competitor", entries: [{ 不存在的字段: "x" }] });
  assert.equal(bad.result.isError, true);
  const r = await call(tok.access_token, "kumi_record_context", { type: "competitor", entries: [{ event: "A 品牌风衣降到 599", event_date: "2026-10-15" }] });
  const sc = r.result.structuredContent;
  assert.equal(sc.status, "awaiting_confirmation", JSON.stringify(r).slice(0, 500));
  assert.equal(JSON.parse((await findRow("actions", { id: sc.actionId })).result).mcp.risk, "low");
  const before = await countRows("onto_objects", { workspaceId: ws });
  assert.equal((await decide(sc.actionId)).status, 200);
  assert.equal(await countRows("onto_objects", { workspaceId: ws }), before + 1);
  const st = await call(tok.access_token, "kumi_action_status", { actionId: sc.actionId });
  assert.equal(st.result.structuredContent.status, "executed");
});
