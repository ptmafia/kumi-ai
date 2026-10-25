/**
 * 帮助站对外 REST 参考的契约测试（help/PLAN-v2.md §5.2）：help/api/openapi.yaml 是手写的，靠这里防过期——
 *   - 用 API Key 起测试服务（sqlite 临时库 + 脚本化的假模型，不连真实模型），对每个操作发一次 happy path 请求，
 *     断言状态码在 yaml 里有、返回体符合那个状态码的 schema（SSE 的每一帧按 x-kumi-event-schema 校验）；
 *   - 有必填请求体的操作再发一次空请求体，断言 400 且错误体符合 components.schemas.Error；
 *   - help/agent-examples/rest/<operationId>.request.json / .response.json 每个操作一对，返回示例符合 2xx schema。
 * 路由改名、字段改了、新加了必填字段，这里就失败：改接口时同步改 openapi.yaml 与示例。
 * HELP_OPENAPI_DUMP=<目录> 时把每个操作的真实返回写进那个目录（更新示例时用，再人工截断）。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createServer } from "node:http";
import { parse as parseYaml } from "yaml";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";

const ROOT = join(import.meta.dirname, "..");
const doc = parseYaml(readFileSync(join(ROOT, "help/api/openapi.yaml"), "utf8"));
const EXAMPLES = join(ROOT, "help/agent-examples/rest");
const DUMP = process.env.HELP_OPENAPI_DUMP;
if (DUMP) mkdirSync(DUMP, { recursive: true });

type Op = { operationId: string; method: string; path: string; spec: any };
const ops: Op[] = [];
for (const [path, item] of Object.entries<any>(doc.paths))
  for (const method of ["get", "post", "put", "patch", "delete"])
    if (item[method]) ops.push({ operationId: item[method].operationId, method: method.toUpperCase(), path, spec: item[method] });
const opById = new Map(ops.map((o) => [o.operationId, o]));

const ajv = new AjvJsonSchemaValidator();
/** 按 openapi 里的 schema 校验（$ref 指向 #/components/…，所以把 components 挂在根上） */
function conforms(schema: unknown, data: unknown): string | undefined {
  const r = ajv.getValidator({ allOf: [schema], components: doc.components } as any)(data);
  return r.valid ? undefined : r.errorMessage;
}
const resolveResponse = (r: any) => (r?.$ref ? doc.components.responses[r.$ref.split("/").pop()] : r);
const errorSchema = { $ref: "#/components/schemas/Error" };

await setupTestDb("help-openapi");
const model = await startScriptedModel();
const app = await startApp();
const evals = await import("../server/evals/service");
const { fakeCompleter } = await import("../server/evals/deepeval");
evals._setCompleterForTests(async () => async (p, s) => fakeCompleter(p, s));
let stopEvals: (() => void) | null = evals.startEvalRunner();
const { resetRateLimits } = await import("../server/auth.ts");
after(async () => {
  stopEvals?.();
  evals._setCompleterForTests(undefined);
  await stopInflightRuns();
  await app.close();
  await model.close();
  await teardownTestDb();
});

// 双十一演示设定：DTC 跑鞋品牌，主推款「银灰跑鞋」。模型连接、工具、Agent 由所有者（登录）建，API Key 也由所有者发
const created = async (kind: string, name: string, data: unknown, secret?: string) => {
  const r = await app.request("/resources", "POST", { kind, name, data, ...(secret ? { secret } : {}) });
  assert.equal(r.status, 201, r.text);
  return r.body;
};
const provider = await created("provider", "投放分析模型", { protocol: "openai", baseUrl: model.base, model: "m", contextWindow: 16000, maxRetries: 0 }, "k");
const calc = await created("tool", "计算器", {
  description: "计算器：两数运算",
  type: "builtin",
  builtin: "calculator",
  url: "",
  method: "POST",
  schema: { type: "object", properties: { a: { type: "number" }, b: { type: "number" }, operation: { type: "string" } }, required: ["a", "b", "operation"] },
  headers: {},
  approval: true,
  enabled: true,
});
const agent = await created("agent", "双十一投放复盘", { prompt: "你是 DTC 跑鞋品牌的投放分析助手", providerId: provider.id, model: "m", toolIds: [calc.id], memoryEnabled: false, status: "draft" });
const issued = await app.request("/api-keys", "POST", { name: "CI", role: "editor", agentIds: [], expiresInDays: null });
assert.equal(issued.status, 201, issued.text);
const KEY = issued.body.key as string;
const toolNamed = (i: ScriptInput, word: string) => i.toolDefs.find((d: any) => String(d.function?.description ?? "").includes(word))?.function?.name as string;
model.setScript("m", (i) => {
  if (i.system.includes("标题") || i.system.includes("title")) return { text: "银灰跑鞋复盘" };
  if (i.toolResults.length) return { text: "算好了：" + i.toolResults.at(-1)!.content };
  if (i.lastUser.includes("计算")) return { calls: [{ id: "c1", name: toolNamed(i, "计算器"), args: { a: 18000, b: 5600, operation: "divide" } }] };
  return { text: "银灰跑鞋上周 ROAS 3.2，预热期花费 ¥5,600。" };
});

type Res = { status: number; body: any; contentType: string; text: string };
/** 用 API Key 调接口；每次先清限流窗口（每个 Key 每分钟 60 次，这个文件一次跑下来超过 60 次） */
async function call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Res> {
  resetRateLimits();
  const r = await fetch(app.base + path, {
    method,
    headers: { authorization: `Bearer ${KEY}`, "content-type": "application/json", ...headers },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await r.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    /* SSE 或空 */
  }
  return { status: r.status, body: json, contentType: r.headers.get("content-type") ?? "", text };
}
const sseEvents = (text: string) =>
  text
    .split("\n\n")
    .map((f) => f.split("\n").find((l) => l.startsWith("data: ")))
    .filter((l): l is string => !!l)
    .map((l) => JSON.parse(l.slice(6)));

/** 每个操作 happy path 用过的地址（缺字段的请求复用） */
const urls = new Map<string, string>();
const seen = new Set<string>();
/** 断言：状态码在 yaml 里有，返回体符合那个状态码 + 内容类型的 schema */
function check(operationId: string, url: string, res: Res, expected: number) {
  const op = opById.get(operationId);
  assert.ok(op, `openapi.yaml 里没有 ${operationId}`);
  assert.equal(res.status, expected, `${operationId}: ${res.text.slice(0, 500)}`);
  const response = resolveResponse(op!.spec.responses[String(res.status)]);
  assert.ok(response, `${operationId}: openapi.yaml 没写 ${res.status} 响应`);
  if (res.contentType.startsWith("text/event-stream")) {
    const media = response.content?.["text/event-stream"];
    assert.ok(media?.["x-kumi-event-schema"], `${operationId}: ${res.status} 没写 text/event-stream 的 x-kumi-event-schema`);
    const events = sseEvents(res.text);
    assert.ok(events.length && events.at(-1).type === "run_finished", `${operationId}: 事件流应以 run_finished 结束`);
    for (const e of events) assert.equal(conforms(media["x-kumi-event-schema"], e), undefined, `${operationId} 事件 ${JSON.stringify(e).slice(0, 200)}`);
    if (DUMP) writeFileSync(join(DUMP, `${operationId}.${res.status}.sse.json`), JSON.stringify(events, null, 2));
  } else {
    const schema = response.content?.["application/json"]?.schema;
    assert.ok(schema, `${operationId}: ${res.status} 没写 application/json schema`);
    assert.equal(conforms(schema, res.body), undefined, `${operationId} ${res.status}: ${res.text.slice(0, 300)}`);
    if (DUMP) writeFileSync(join(DUMP, `${operationId}.${res.status}.json`), JSON.stringify(res.body, null, 2));
  }
  if (res.status < 300) {
    seen.add(operationId);
    urls.set(operationId, url);
  }
}
async function hit(operationId: string, url: string, body?: unknown, expected = 200, headers: Record<string, string> = {}) {
  const op = opById.get(operationId)!;
  assert.ok(op, `openapi.yaml 里没有 ${operationId}`);
  const res = await call(op.method, url, body, headers);
  check(operationId, url, res, expected);
  return res.body;
}
const waitRun = async (runId: string, done = (r: any) => !["running", "awaiting_approval", "queued"].includes(r.status)) => {
  const deadline = Date.now() + 60_000;
  for (;;) {
    const r = await call("GET", `/api/runs/${runId}`);
    assert.equal(r.status, 200, r.text);
    if (done(r.body)) return r.body;
    if (Date.now() > deadline) throw new Error(`运行 ${runId} 一直是 ${r.body.status}`);
    await new Promise((res) => setTimeout(res, 20));
  }
};

let finishedRunId = "";
test("运行：一步式发起（幂等、流式）、查状态、事件流、插话、确认、停止", async () => {
  const url = `/api/agents/${agent.id}/runs`;
  const first = await hit("createAgentRun", url, { input: "银灰跑鞋上周 ROAS 怎么样？", sessionName: "双十一预热复盘" }, 201, { "idempotency-key": "d11-preheat-001" });
  // 同一个 Idempotency-Key：200 + reused，同一个运行
  const again = await hit("createAgentRun", url, { input: "银灰跑鞋上周 ROAS 怎么样？" }, 200, { "idempotency-key": "d11-preheat-001" });
  assert.equal(again.runId, first.runId);
  assert.equal(again.reused, true);
  // ?stream=1：同一个响应上就是事件流
  await hit("createAgentRun", url + "?stream=1", { input: "再按渠道拆一下" }, 200);
  urls.set("createAgentRun", url);
  await waitRun(first.runId);
  finishedRunId = first.runId;
  await hit("getRun", `/api/runs/${first.runId}`);
  await hit("streamRunEvents", `/api/runs/${first.runId}/events`);
  // Last-Event-ID 续传：只给之后的事件
  const resumed = await call("GET", `/api/runs/${first.runId}/events`, undefined, { "last-event-id": "2" });
  assert.ok(sseEvents(resumed.text).every((e) => e.id > 2));

  // 需要确认的工具：运行停在 awaiting_approval；Key 的创建者就是发起人，可以确认
  const b = await hit("createAgentRun", url, { input: "帮我计算一下 ROAS" }, 201);
  const waiting = await waitRun(b.runId, (r) => r.status === "awaiting_approval");
  await hit("steerRun", `/api/runs/${b.runId}/steer`, { input: "顺便看看银灰跑鞋的加购率", mode: "followUp" });
  const act = waiting.actions.find((a: any) => a.status === "awaiting_approval");
  assert.ok(act, JSON.stringify(waiting.actions));
  const decided = await hit("decideAction", `/api/actions/${act.id}/decision`, { approved: true });
  assert.equal(decided.resumed, true);
  await waitRun(b.runId);

  const c = await hit("createAgentRun", url, { input: "帮我计算一下花费占比" }, 201);
  await waitRun(c.runId, (r) => r.status === "awaiting_approval");
  await hit("cancelRun", `/api/runs/${c.runId}/cancel`);
  await waitRun(c.runId);
});

test("会话：建、列、发消息、读、改", async () => {
  const s = await hit("createSession", "/api/sessions", { agentId: agent.id, name: "双十一预热复盘" }, 201);
  await hit("listSessions", "/api/sessions?kind=all&limit=10");
  const r = await hit("createSessionRun", `/api/sessions/${s.id}/runs`, { input: "银灰跑鞋上周 ROAS？" }, 201);
  await waitRun(r.runId);
  await hit("getSession", `/api/sessions/${s.id}`);
  await hit("updateSession", `/api/sessions/${s.id}`, { name: "双十一预热复盘（已看）" });
});

test("资源：列、读、建、改、版本、回滚", async () => {
  await hit("listResources", "/api/resources");
  await hit("getResource", `/api/resources/${agent.id}`);
  const nr = await hit("createResource", "/api/resources", { kind: "agent", name: "大促预算助手", data: { prompt: "你帮团队分配大促预算", providerId: provider.id, model: "m", memoryEnabled: false } }, 201);
  await hit("updateResource", `/api/resources/${nr.id}`, { kind: "agent", name: "大促预算助手", data: { ...nr.data, prompt: "你帮团队分配双十一预算" } });
  const versions = await hit("listResourceVersions", `/api/resources/${nr.id}/versions`);
  assert.ok(versions.length >= 1);
  await hit("rollbackResource", `/api/resources/${nr.id}/rollback`, { version: versions[0].version });
});

test("技能：上传、看环境变量", async () => {
  const md = "---\nname: d11-review\ndescription: 双十一投放复盘：按平台口径列 ROAS 最低的活动。用户说「复盘双十一」时用。\nmetadata:\n  env: MARKET_API_KEY\n---\n\n# 双十一复盘\n\n先写结论，再列 ROAS 最低的 3 个活动。\n";
  const sk = await hit("uploadSkill", "/api/skills", { filename: "SKILL.md", base64: Buffer.from(md).toString("base64") }, 201);
  const env = await hit("getSkillEnv", `/api/skills/${sk.id}/env`);
  assert.deepEqual(env.vars.map((v: any) => v.name), ["MARKET_API_KEY"]);
});

test("本体：读、导出、导入、发布前检查、发布（场景本体）", async () => {
  await hit("getOntology", "/api/ontology/core");
  const sc = await call("POST", "/api/ontology/scenarios", { name: "双十一大促", slug: "d11" });
  assert.equal(sc.status, 201, sc.text);
  const ref = sc.body.id as string;
  const cur = await hit("getOntology", `/api/ontology/${ref}`);
  const ex = await hit("exportOntology", `/api/ontology/${ref}/export`);
  const definition = {
    ...ex.definition,
    types: [{ name: "d11.target", title: "大促目标", kind: "entity", origin: "native", primaryKey: ["_auto"], titleProperty: "label", storage: "stored", properties: [{ name: "label", title: "目标", type: "text", required: true }, { name: "amount", title: "金额", type: "currency", currency: "CNY" }] }],
  };
  const imp = await hit("importOntology", `/api/ontology/${ref}/import`, { definition, expectedDraftHash: cur.data.draftHash });
  const chk = await hit("checkOntologyPublish", `/api/ontology/${ref}/publish-check`);
  assert.equal(chk.ok, true, JSON.stringify(chk.problems));
  const pub = await hit("publishOntology", `/api/ontology/${ref}/publish`, { expectedDraftHash: imp.data.draftHash });
  assert.equal(pub.v, 1);
});

test("系统集成：试调用、发布前检查、发布", async () => {
  const crm = createServer((req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ id: "L1", name: "双十一老客", member_count: 1280 }));
  });
  await new Promise<void>((r) => crm.listen(0, "127.0.0.1", r));
  try {
    const nr = await created("integration", "Acme CRM", {
      slug: "acme-crm",
      description: "团队自建的客户管理系统",
      baseUrl: `http://127.0.0.1:${(crm.address() as any).port}/api`,
      auth: { type: "none" },
      actions: [{ name: "get_list", title: "查看客户分组", method: "GET", path: "/lists/{list_id}", input: { type: "object", properties: { list_id: { type: "string" } }, required: ["list_id"] }, effect: "read" }],
    });
    const r = await hit("testIntegration", `/api/integrations/${nr.id}/test`, { action: "get_list", input: { list_id: "L1" } });
    assert.equal(r.ok, true, JSON.stringify(r));
    await hit("checkIntegrationPublish", `/api/integrations/${nr.id}/publish-check`);
    await hit("publishIntegration", `/api/integrations/${nr.id}/publish`);
  } finally {
    crm.closeAllConnections();
    crm.close();
  }
});

test("评估：状态、评估集、追加用例、评估运行记录、列表、详情、取消", async () => {
  await hit("getEvalStatus", "/api/evals/status");
  const set = await hit("createEvalSet", "/api/evals/sets", { name: "双十一问答", cases: [{ input: "银灰跑鞋上周 ROAS？", expectedOutput: "3.2" }] }, 201);
  await hit("getEvalSet", `/api/evals/sets/${set.id}`);
  await hit("appendEvalSetCases", `/api/evals/sets/${set.id}/cases`, { cases: [{ input: "预热期花费多少？", expectedOutput: "¥5,600" }] });
  assert.ok(finishedRunId, "第一条用例跑完的运行");
  const er = await hit("createEvalRun", "/api/evals/runs", { kind: "records", agentId: agent.id, runIds: [finishedRunId] }, 201);
  const deadline = Date.now() + 60_000;
  while ((await call("GET", `/api/evals/runs/${er.id}`)).body.status === "running") {
    if (Date.now() > deadline) throw new Error("评估一直没完成");
    await new Promise((r) => setTimeout(r, 30));
  }
  await hit("listEvalRuns", `/api/evals/runs?agentId=${agent.id}`);
  await hit("getEvalRun", `/api/evals/runs/${er.id}`);
  // 取消：先停掉评估执行器，评估集任务停在排队（不留在途的用例运行），再取消
  stopEvals!();
  stopEvals = null;
  const dr = await hit("createEvalRun", "/api/evals/runs", { kind: "dataset", agentId: agent.id, setId: set.id }, 201);
  const cancelled = await hit("cancelEvalRun", `/api/evals/runs/${dr.id}/cancel`);
  assert.equal(cancelled.status, "cancelled");
});

test("每个操作都跑过 happy path；有必填请求体的，空请求体 400 且错误体符合 Error", async () => {
  assert.deepEqual(ops.filter((o) => !seen.has(o.operationId)).map((o) => o.operationId), [], "这些操作没有 happy path 请求");
  const withBody = ops.filter((o) => o.spec.requestBody?.required);
  assert.ok(withBody.length >= 8);
  for (const o of withBody) {
    const res = await call(o.method, urls.get(o.operationId)!, {});
    assert.equal(res.status, 400, `${o.operationId} 空请求体：${res.text}`);
    assert.ok(resolveResponse(o.spec.responses["400"]), `${o.operationId}: openapi.yaml 没写 400`);
    assert.equal(conforms(errorSchema, res.body), undefined, `${o.operationId}: ${res.text}`);
  }
});

test("openapi.yaml 自身：operationId 唯一、camelCase；每个操作有 summary、description、错误响应引用 Error；安全方案是 Bearer", () => {
  assert.equal(doc.openapi, "3.1.0");
  assert.equal(new Set(ops.map((o) => o.operationId)).size, ops.length);
  assert.equal(doc.components.securitySchemes.apiKey.scheme, "bearer");
  for (const o of ops) {
    assert.match(o.operationId, /^[a-z][A-Za-z0-9]*$/);
    assert.ok(o.spec.summary && o.spec.description, o.operationId);
    for (const [status, r] of Object.entries<any>(o.spec.responses))
      if (Number(status) >= 400) assert.deepEqual(resolveResponse(r).content["application/json"].schema, errorSchema, `${o.operationId} ${status}`);
  }
});

test("示例：每个 operationId 一对 request / response 示例，返回示例符合 2xx schema，没有多余的示例文件", () => {
  for (const o of ops) {
    for (const kind of ["request", "response"]) assert.ok(existsSync(join(EXAMPLES, `${o.operationId}.${kind}.json`)), `缺 help/agent-examples/rest/${o.operationId}.${kind}.json`);
    JSON.parse(readFileSync(join(EXAMPLES, `${o.operationId}.request.json`), "utf8"));
    const example = JSON.parse(readFileSync(join(EXAMPLES, `${o.operationId}.response.json`), "utf8"));
    const ok = Object.entries<any>(o.spec.responses)
      .filter(([s]) => s.startsWith("2"))
      .map(([, r]) => resolveResponse(r).content ?? {})
      .some((c) => {
        if (c["application/json"]) return !conforms(c["application/json"].schema, example);
        // 只有事件流的操作（streamRunEvents）：示例是事件数组
        if (c["text/event-stream"]) return Array.isArray(example) && !conforms({ type: "array", minItems: 1, items: c["text/event-stream"]["x-kumi-event-schema"] }, example);
        return false;
      });
    assert.ok(ok, `${o.operationId}.response.json 不符合 openapi.yaml 里 2xx 的 schema`);
  }
  const ids = new Set(ops.map((o) => o.operationId));
  const stray = readdirSync(EXAMPLES).filter((f) => !ids.has(f.replace(/\.(request|response)\.json$/, "")));
  assert.deepEqual(stray, [], "示例对应的操作不在 openapi.yaml 里");
});
