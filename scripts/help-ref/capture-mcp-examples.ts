// 帮助站第二版蓝图 §5.3「示例怎么来」：为 Kumi MCP 的每个对外工具采一对真实示例（tools/call 的 arguments 与结果），
// 写进 help/agent-examples/mcp/<tool>.request.json / .response.json。
// - 环境与 tests/mcp-server.test.ts、tests/mcp-write-tools.test.ts、tests/mcp-ask.test.ts 相同：临时库 + 假广告平台（双十一演示数据）
//   + 脚本化模型（ask_kumi 不连真实模型）；令牌拿全部 scope（kumi:read kumi:run kumi:write）。
// - 按 §5.4 配方的典型场景依次调用；写工具只生成确认（等用户确认的返回就是正确示例）。为了让后面的示例有东西可列 / 可改，
//   中间几步以用户身份在 Kumi 里点了「确认」（与用户在确认页点按钮同一个接口）。
// - 随机 id、时间、本机地址换成稳定占位，重跑结果一致；长文本截断处写「…」。
// - 自检：request 符合 inputSchema、structuredContent 符合 outputSchema（官方 SDK 的 AjvJsonSchemaValidator）。
// 运行（仓库根）：node --import tsx scripts/help-ref/capture-mcp-examples.ts
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
process.env.INTEGRATION_TIMEOUT_MS = "5000";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";
import { setupTestDb, teardownTestDb, seedWorkspace, stopInflightRuns } from "../../tests/helpers/db.ts";
import { startFakePlatforms, seedDouble11, FAKE_IDS } from "../../tests/helpers/fake-ad-platforms.ts";
import { addFakeIntegrations, publishDtcCore, publishPromo } from "../../tests/helpers/ontology-live.ts";
import { startScriptedModel, type ScriptInput } from "../../tests/helpers/scripted-model.ts";
import { STANDARD_WRITE_ACTIONS } from "../../shared/ontology/standard-actions.ts";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const OUT = join(ROOT, "help/agent-examples/mcp");
const PUBLIC_BASE = "https://kumi.example.com";
const FIXED_ISO = "2026-11-11T10:00:00.000Z";
const FIXED_MS = Date.parse(FIXED_ISO);
const TEXT_LIMIT = 1200;
const VERBOSE = process.argv.includes("--raw");

await setupTestDb("help-mcp-examples");
await import("../../server/assets/hooks");
await import("../../server/ontology/instance-hooks.ts");
const fake = await startFakePlatforms();
const model = await startScriptedModel();
const { startMcpTestServer, loginCookie, authorizeAndToken, rawModern } = await import("../../tests/helpers/mcp.ts");
const srv = await startMcpTestServer();
const base = srv.base;
const { addResource } = await import("../../server/store.ts");
const { adActions } = await import("../../server/ontology/packs/ads.ts");
const { txOf } = await import("../../server/ontology/packs/build.ts");
const { contextTypeFromTemplate, contextTemplateOf } = await import("../../server/ontology/context/templates.ts");
const { insertObject } = await import("../../server/ontology/objects.ts");
const { loadInstanceRuntime } = await import("../../server/ontology/catalog.ts");
const { ALL_TOOLS } = await import("../../server/mcp-server/server.ts");

// ---------------------------------------------------------------- 工作空间：集成（含写动作）、公共本体 + 背景信息类型、「大促复盘」场景

const ws = "ws_demo";
const { ctx } = await seedWorkspace({ workspaceId: ws, userId: "u_demo_owner", name: "Demo Store" });
const defs = fake.integrations();
const writes = (p: "meta" | "google_ads") => STANDARD_WRITE_ACTIONS.filter((a) => a.platform === p).map((a) => ({ name: a.name, title: a.name, description: "", method: a.method, path: a.path, input: a.input, effect: "write" }));
await addResource(ctx, "integration", defs.meta.name, { ...defs.meta.data, actions: [...(defs.meta.data.actions as unknown[]), ...writes("meta")] }, defs.meta.secret);
await addResource(ctx, "integration", defs.google_ads.name, { ...defs.google_ads.data, actions: [...(defs.google_ads.data.actions as unknown[]), ...writes("google_ads")] }, defs.google_ads.secret);
await addFakeIntegrations(ctx, fake, ["shopify", "ga4"]);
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
  const has = { has: (n: string) => def.types.some((t) => t.name === n) };
  // 第二个 ROAS 口径（与平台口径同一族）：needs_choice 示例用（与 tests/mcp-server.test.ts 相同）
  def.metrics.push({ name: "platform_roas_net", title: "ROAS（净值口径）", description: "去掉退款后的转化价值 ÷ 花费", type: "ratio", numerator: "conversion_value", denominator: "spend", dimensions: ["platform", "campaign", "marketing_initiative", "date"], grains: ["day"], timezone: "Asia/Shanghai", perspective: "ours", counterpart: "platform_roas", format: "ratio" } as never);
  for (const id of ["monthly_featured", "season_theme", "spokesperson"]) def.types.push(contextTypeFromTemplate(contextTemplateOf(id)!, has) as never);
});
await publishPromo(ctx);
seedDouble11(fake);
for (const c of fake.meta.campaigns) Object.assign(c, { account_id: FAKE_IDS.metaAccount.slice(4), daily_budget: "50000" });
// 团队已经记下的背景信息（kumi_find_context 能找到的东西）
{
  const irt = await loadInstanceRuntime(ws);
  await insertObject(ctx, irt, "season_theme", { theme: "双11 囤货季", season: "2026 秋冬", keywords: "保暖、通勤、囤货", categories: "跑鞋、羽绒", start_date: "2026-11-01", end_date: "2026-11-11", source: "对话录入" });
  await insertObject(ctx, irt, "spokesperson", { name: "林夏", products: "跑鞋", start_date: "2026-11-05", end_date: "2026-12-31", channels: "Meta、小红书", source: "对话录入" });
}
// 一份团队的复盘页面（search / fetch 用）
const review = await addResource(ctx, "artifact", "双11 第一周投放复盘", { format: "page", content: "# 双11 第一周投放复盘\n\nMeta 花费占七成，ROAS 2.97；Google ROAS 2.0。下周把预算向 m8、m7 倾斜，暂停 ROAS 最低的两个活动。" } as never);

// 脚本化模型（ask_kumi 用）
const prov = await fetch(`${base}/api/resources`, { method: "POST", headers: { cookie: await loginCookie("u_demo_owner"), origin: base, "content-type": "application/json", "x-workspace-id": ws }, body: JSON.stringify({ kind: "provider", name: "示例模型", data: { protocol: "openai", baseUrl: model.base, model: "help-m", contextWindow: 64000, maxRetries: 0 }, secret: "k" }) });
if (prov.status !== 201) throw new Error("建模型失败：" + (await prov.text()));
let reply: (i: ScriptInput) => any = () => ({ text: "" });
model.setScript("help-m", (i) => (/你是 Kumi/.test(i.system) ? reply(i) : { text: "双11 投放复盘" }));

const OWNER = await loginCookie("u_demo_owner");
const tok = await authorizeAndToken(base, OWNER, { workspaceId: ws, scopes: ["kumi:read", "kumi:run", "kumi:write"] });
/** 用户在 Kumi 的确认页点「确认」（与确认页同一个接口） */
const approve = async (actionId: string) => {
  const r = await fetch(`${base}/api/actions/${actionId}/decision`, { method: "POST", headers: { cookie: OWNER, origin: base, "content-type": "application/json", "x-workspace-id": ws }, body: JSON.stringify({ approved: true, reason: "" }) });
  if (r.status !== 200) throw new Error("确认失败：" + (await r.text()));
};

// ---------------------------------------------------------------- 采集

type Example = { file: string; tool: string; args: Record<string, unknown>; result: any };
const examples: Example[] = [];
const call = async (tool: string, args: Record<string, unknown>, file = tool): Promise<any> => {
  const r = await rawModern(base, tok.access_token, "tools/call", { name: tool, arguments: args });
  if (r.status !== 200 || !r.json?.result) throw new Error(`${tool} 调用失败（HTTP ${r.status}）：${r.text.slice(0, 500)}`);
  const result = r.json.result;
  if (VERBOSE) console.log(`\n=== ${file}\n` + JSON.stringify(result, null, 2).slice(0, 4000));
  examples.push({ file, tool, args, result });
  return result;
};
const sc = (r: any) => r.structuredContent ?? {};
const WEEK = { from: "2026-11-04", to: "2026-11-10" };

// 配方 8：先学会用 Kumi
await call("kumi_guide", { topic: "basics" });
// 配方 6：有哪些对象和指标
await call("kumi_describe_ontology", {});
// 配方 1：查上周 ROAS 最差的 3 个广告活动
const resolved = await call("kumi_resolve_entity", { text: "双11 Meta m1", type: "campaign" });
const m1 = sc(resolved).data?.candidates?.[0]?.oid as string;
if (!m1) throw new Error("没有解析出活动");
await call("kumi_compute_metric", { metric: "platform_roas", basis: "platform_roas", period: WEEK, groupBy: ["campaign"], order: "asc", limit: 3 });
// 配方 2：多口径没指明 → needs_choice
await call("kumi_compute_metric", { metric: "platform_roas", period: WEEK }, "kumi_compute_metric.needs_choice");
// 配方 5：列出活动明细
await call("kumi_query_objects", { type: "campaign", ontology: "core", fields: ["name", "status", "daily_budget"], order: "name", limit: 5 });
// 配方 3：解释为什么变了——同一时间段的背景
await call("kumi_find_context", { query: "双11", period: WEEK });
// search / fetch（ChatGPT 兼容）
const found = await call("search", { query: "双11 复盘" });
const assetHit = (sc(found).results as { id: string }[] | undefined)?.find((x) => x.id === `asset:${review.id}`)?.id ?? `asset:${review.id}`;
await call("fetch", { id: assetHit });

// 配方 15：记下本月主推
await call("kumi_record_context", { type: "monthly_featured", entries: [{ product: "银灰跑鞋", reason: "双11 主推新品，库存充足", start_date: "2026-11-01", end_date: "2026-11-30", campaign: "双11 Meta m8" }] });
// 配方 12：每周一 10 点把上周投放复盘发给我 → 用户确认 → 看结果
const created = await call("kumi_create_automation", { title: "周一投放复盘", instruction: "取上周（周一到周日）各平台、各广告活动的花费与 ROAS（平台口径），和前一周对比，列出 ROAS 最差的 3 个活动并给出调整建议。", schedule: { freq: "weekly", days: [1], time: "10:00" }, deliver: ["me"] });
const autoAction = sc(created).actionId as string;
await approve(autoAction);
await call("kumi_action_status", { actionId: autoAction });
// 配方 13：ROAS 连续 3 天低于 1.5 提醒我 → 用户确认（配方 14 再改它）
const rule = await call("kumi_create_rule", { title: "ROAS 连续 3 天低于 1.5", when: { metric: { name: "platform_roas", period: "last_3_days", op: "<", value: 1.5 } }, then: [{ notify: ["me"] }], check: "daily@09:00" });
await approve(sc(rule).actionId);
// 配方 14：列出，再改时间 / 暂停
const listed = sc(await call("kumi_list_automations", { status: "all" })).data.items as { id: string; kind: string }[];
const autoId = listed.find((x) => x.kind === "schedule")?.id;
const ruleId = listed.find((x) => x.kind !== "schedule")?.id;
if (!autoId || !ruleId) throw new Error("没列出自动化与规则：" + JSON.stringify(listed));
await call("kumi_update_automation", { automation: autoId, schedule: { freq: "weekly", days: [1], time: "09:00" } });
await call("kumi_update_rule", { id: ruleId, status: "paused" });
// 配方 16：准备暂停 ROAS 最差的活动，等用户确认
await call("kumi_list_actions", { type: "campaign" });
const paused = await call("kumi_run_action", { action: "pause_campaign", object: m1 });
await call("kumi_action_status", { actionId: sc(paused).actionId }, "kumi_action_status.awaiting_confirmation");

// 配方 9 / 11：整件交给 Kumi（脚本化模型）
reply = (i) =>
  i.toolResults.length
    ? { text: "上周（11/4–11/10）Meta 花费 2520、ROAS 3.0；Google 花费 735、ROAS 2.0。ROAS 最低的是「双11 Google g1」。建议把 g1 的预算挪给 m8。" }
    : { calls: [{ id: "c1", name: (tools: string[]) => tools.find((t) => t === "search_assets" || t === "search_memory") ?? tools[0], args: { query: "双11 复盘" } }] };
const asked = await call("ask_kumi", { input: "帮我复盘 2026-11-04 到 11-10 的投放：各平台花费与 ROAS，ROAS 最差的活动和调整建议。", waitSeconds: 60 });
reply = () => ({ text: "上周各平台复盘已写好：Meta ROAS 3.0、Google ROAS 2.0，建议见正文。", delayMs: 2500 });
const slow = await call("ask_kumi", { input: "把上周的复盘做成带图表的页面", sessionId: sc(asked).sessionId, waitSeconds: 1 }, "ask_kumi.running");
await call("kumi_run_status", { runId: sc(slow).runId, waitSeconds: 30 });
reply = () => ({ text: "很慢的任务", delayMs: 8000 });
const toCancel = (await rawModern(base, tok.access_token, "tools/call", { name: "ask_kumi", arguments: { input: "把过去一年的投放逐月复盘", waitSeconds: 1 } })).json.result;
await call("kumi_cancel_run", { runId: sc(toCancel).runId });

// ---------------------------------------------------------------- 去随机：id、时间、地址

// 随机 id（act_ / run_ / session_ / automation_ / ontology_ / artifact_ … + 32 位十六进制，以及对象 oid）按第一次出现的顺序换成稳定名字；
// 采集顺序固定，所以重跑得到同样的名字。请求与返回共用一张表（run_action 的 object 与 resolve 的 oid 对得上）。
const ids = new Map<string, string>();
const counters = new Map<string, number>();
const stable = (raw: string, kind: string) => {
  if (!ids.has(raw)) {
    const n = (counters.get(kind) ?? 0) + 1;
    counters.set(kind, n);
    ids.set(raw, kind === "o" ? `oexample${String(n).padStart(13, "0")}` : `${kind}_example${n}`);
  }
  return ids.get(raw)!;
};
const ISO_RE = /\b20\d\d-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z\b/g;
const now = Date.now();
const nearNow = (x: number) => Math.abs(x - now) < 30 * 86400_000;
const scrubString = (s: string): string =>
  s
    .split(base)
    .join(PUBLIC_BASE)
    .replace(/https?:\/\/(?:127\.0\.0\.1|localhost):\d+/g, "https://platform.example.com")
    .replace(/\b([a-z]+)_([0-9a-f]{32})\b/g, (_m, kind: string) => stable(_m, kind))
    .replace(/\bo[a-z0-9]{20}\b/g, (m) => stable(m, "o"))
    .replace(ISO_RE, FIXED_ISO)
    .replace(/\b1[78]\d{11}\b/g, (m) => (nearNow(Number(m)) ? String(FIXED_MS) : m))
    // 跟着采集当天走的日期写法：记录日期、下次运行时间
    .replace(/\d{1,2}\/\d{1,2} 录入/g, "11/11 录入")
    .replace(/\d{4}年\d{1,2}月\d{1,2}日周. GMT\+8 \d\d:\d\d/g, "2026年11月16日周一 GMT+8 10:00");
const truncate = (s: string) => (s.length > TEXT_LIMIT ? s.slice(0, TEXT_LIMIT) + "…" : s);
/** 长文本只截 content[].text 与 kumi_guide 的 markdown（结构化数据保持完整，好过 schema 校验） */
const scrub = (v: unknown, k = "", long = false): unknown => {
  if (typeof v === "string") return long ? truncate(scrubString(v)) : scrubString(v);
  if (typeof v === "number") return nearNow(v) && v > 1e12 ? FIXED_MS : v;
  if (Array.isArray(v)) return v.map((x) => scrub(x, k, long));
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([kk, x]) => [kk, scrub(x, kk, long || (k === "content" && kk === "text") || kk === "markdown")]));
  return v;
};

// ---------------------------------------------------------------- 自检 + 写文件

const validator = new AjvJsonSchemaValidator();
const toolByName = new Map(ALL_TOOLS.map((t) => [t.name, t]));
const problems: string[] = [];
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
const write = (name: string, data: unknown) => writeFileSync(join(OUT, name), JSON.stringify(data, null, 2) + "\n");
for (const e of examples) {
  const tool = toolByName.get(e.tool)!;
  const args = scrub(e.args) as Record<string, unknown>;
  const result = scrub(e.result) as Record<string, any>;
  const inCheck = validator.getValidator(tool.inputSchema as never)(args);
  if (!inCheck.valid) problems.push(`${e.file}.request.json 不符合 inputSchema：${inCheck.errorMessage}`);
  if (tool.outputSchema && !result.isError) {
    if (!result.structuredContent) problems.push(`${e.file}.response.json 缺 structuredContent`);
    else {
      const outCheck = validator.getValidator(tool.outputSchema as never)(result.structuredContent);
      if (!outCheck.valid) problems.push(`${e.file}.response.json 的 structuredContent 不符合 outputSchema：${outCheck.errorMessage}`);
    }
  }
  if (result.isError) problems.push(`${e.file}：返回 isError（${JSON.stringify(result.content).slice(0, 300)}）`);
  write(`${e.file}.request.json`, args);
  write(`${e.file}.response.json`, result);
}
// 每个对外工具都有示例
const external = ALL_TOOLS.filter((t) => !t.appOnly).map((t) => t.name);
for (const n of external) if (!examples.some((e) => e.file === n)) problems.push(`缺少 ${n} 的示例`);
// 不泄露本机信息
for (const f of readdirSync(OUT)) {
  const text = readFileSync(join(OUT, f), "utf8");
  if (/127\.0\.0\.1|localhost|access_token|Bearer /.test(text)) problems.push(`${f} 里有本机地址或令牌`);
}

await stopInflightRuns();
await srv.close();
await fake.close();
await model.close();
await teardownTestDb();

console.log(`写了 ${readdirSync(OUT).length} 个文件到 ${OUT}（${examples.length} 个示例，覆盖 ${external.length} 个对外工具）`);
if (problems.length) {
  console.error("自检没通过：\n- " + problems.join("\n- "));
  process.exit(1);
}
console.log("自检通过：request 全部符合 inputSchema，structuredContent 全部符合 outputSchema。");
process.exit(0);
