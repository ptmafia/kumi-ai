/**
 * 「连接与能力 → 系统集成」的前端纯逻辑（src/features/connections/integrations/model.ts）：
 * 列表状态标签与搜索、连接状态与合并、凭据表单字段随认证方式 / 凭据范围变化、保存条件与信封、动作参数、试调用的预填与解析、权限。
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  actionParams,
  basicsDirty,
  basicsError,
  basicsOf,
  canSaveCredentials,
  connectionPill,
  connectionState,
  credentialEnvelope,
  credentialFields,
  filterIntegrations,
  inputTemplate,
  integrationAbilities,
  integrationPills,
  integrationUsageText,
  mergeConnections,
  needsApproval,
  parseTestInput,
  testConfirmKind,
  primaryIntegrationAction,
  refinePrompt,
  requiredFields,
  secretHeaderPatches,
  secretHeaderRows,
  oauthSteps,
} from "../src/features/connections/integrations/model.ts";
import { changedFieldLabels } from "../src/features/connections/model.ts";

const integration = (data: any = {}, extra: any = {}) =>
  ({
    id: "int_0123456789abcdef",
    kind: "integration",
    name: "Acme CRM",
    workspaceId: "w",
    hasSecret: false,
    createdAt: 1,
    updatedAt: 1,
    data: { slug: "acme-crm", description: "客户与订单", baseUrl: "https://api.acme.example/v1", auth: { type: "api_key", in: "header", name: "X-Key" }, credentialScope: "workspace", headers: {}, actions: [], status: "draft", ...data },
    ...extra,
  }) as any;

test("connectionState / connectionPill：未取到不显示；需要重新授权优先；每个人凭据写「我…」", () => {
  assert.equal(connectionState(undefined), "unknown");
  assert.equal(connectionPill(undefined), null);
  assert.equal(connectionState({ connected: true, scope: "workspace" }), "connected");
  assert.equal(connectionState({ connected: false, scope: "user", needsReauth: true }), "reauth");
  assert.deepEqual(connectionPill({ connected: true, scope: "workspace" }), { tone: "ok", icon: "check", label: "已连接" });
  assert.deepEqual(connectionPill({ connected: false, scope: "workspace" }), { tone: "neutral", icon: "slash", label: "未连接" });
  assert.equal(connectionPill({ connected: true, scope: "user" })!.label, "你已连接");
  assert.equal(connectionPill({ connected: false, scope: "user" })!.label, "你未连接");
  assert.equal(connectionPill({ connected: false, scope: "user", needsReauth: true })!.label, "需要重新授权");
});

test("integrationPills（卡片，乔布斯评审 P2-9）：只留人话状态——草稿时写「草稿」、连接状态（取到时）；已发布、认证方式、动作数收进详情", () => {
  const r = integration({ status: "ready", actions: [{ name: "a" }, { name: "b" }] });
  assert.deepEqual(integrationPills(r, undefined).map((p) => p.label), []);
  assert.deepEqual(integrationPills(r, { connected: true, scope: "workspace" }).map((p) => p.label), ["已连接"]);
  assert.deepEqual(
    integrationPills(integration({ auth: { type: "oauth2" }, credentialScope: "user" }), { connected: false, scope: "user" }).map((p) => p.label),
    ["草稿", "你未连接"],
  );
  const labels = integrationPills(integration({ auth: { type: "bearer" }, status: "ready" }), { connected: true, scope: "workspace" }).map((p) => p.label).join(" ");
  assert.doesNotMatch(labels, /Bearer|Token|API Key|动作|已发布/);
});

test("integrationUsageText：最近一次取数（今天只写时刻，更早写日期）；从没取过写「还没取过数」；连接状态还没取到时不写", () => {
  const now = new Date(2026, 9, 17, 15, 0).getTime();
  assert.equal(integrationUsageText(undefined, now), undefined);
  assert.equal(integrationUsageText({ connected: true, scope: "workspace" }, now), "还没取过数");
  const today = new Date(2026, 9, 17, 11, 29).getTime();
  assert.match(integrationUsageText({ connected: true, scope: "workspace", lastUsedAt: today }, now)!, /^最近一次取数 11:29$/);
  const earlier = new Date(2026, 9, 15, 9, 5).getTime();
  assert.match(integrationUsageText({ connected: true, scope: "workspace", lastUsedAt: earlier }, now)!, /^最近一次取数 10\/15 09:05$/);
});

test("filterIntegrations：名称、slug、说明，不分大小写", () => {
  const list = [integration(), integration({ slug: "google-sheets", description: "表格" }, { id: "int_2", name: "Sheets" })];
  assert.equal(filterIntegrations(list, "").length, 2);
  assert.deepEqual(filterIntegrations(list, "GOOGLE").map((r) => r.id), ["int_2"]);
  assert.deepEqual(filterIntegrations(list, "订单").map((r) => r.id), ["int_0123456789abcdef"]);
  assert.deepEqual(filterIntegrations(list, "acme").map((r) => r.id), ["int_0123456789abcdef"]);
});

test("primaryIntegrationAction：没连接时，每个人凭据人人「连接」，全空间只有所有者「连接」；其余「查看」", () => {
  assert.equal(primaryIntegrationAction(integration(), undefined, true), "open");
  assert.equal(primaryIntegrationAction(integration(), { connected: true, scope: "workspace" }, true), "open");
  assert.equal(primaryIntegrationAction(integration(), { connected: false, scope: "workspace" }, true), "connect");
  assert.equal(primaryIntegrationAction(integration(), { connected: false, scope: "workspace" }, false), "open");
  assert.equal(primaryIntegrationAction(integration(), { connected: false, scope: "user" }, false), "connect");
  assert.equal(primaryIntegrationAction(integration(), { connected: false, scope: "user", needsReauth: true }, false), "connect");
});

test("mergeConnections：批量结果覆盖同 id，没出现的保留；单个接口的结果覆盖批量的", () => {
  const prev = { a: { connected: false, scope: "workspace" as const }, b: { connected: true, scope: "user" as const } };
  const merged = mergeConnections(prev, { a: { connected: true, scope: "workspace" } });
  assert.deepEqual(merged, { a: { connected: true, scope: "workspace" }, b: { connected: true, scope: "user" } });
  assert.notEqual(merged, prev, "不改原对象");
  assert.deepEqual(mergeConnections(merged, { b: { connected: false, scope: "user", needsReauth: true } }).b, { connected: false, scope: "user", needsReauth: true });
});

test("credentialFields：全空间表单按认证方式；每个人凭据时全空间只放 OAuth 的 Client Secret；每个人表单 OAuth 不填（走授权）", () => {
  assert.deepEqual(credentialFields("api_key", "workspace", "workspace"), ["apiKey"]);
  assert.deepEqual(credentialFields("bearer", "workspace", "workspace"), ["token"]);
  assert.deepEqual(credentialFields("basic", "workspace", "workspace"), ["username", "password"]);
  assert.deepEqual(credentialFields("oauth2", "workspace", "workspace"), ["clientSecret"]);
  assert.deepEqual(credentialFields("none", "workspace", "workspace"), []);
  assert.deepEqual(credentialFields("api_key", "user", "workspace"), []);
  assert.deepEqual(credentialFields("oauth2", "user", "workspace"), ["clientSecret"]);
  assert.deepEqual(credentialFields("api_key", "user", "user"), ["apiKey"]);
  assert.deepEqual(credentialFields("basic", "user", "user"), ["username", "password"]);
  assert.deepEqual(credentialFields("oauth2", "user", "user"), []);
});

test("canSaveCredentials / credentialEnvelope：必填项要有值（密码、Client Secret 可空，但整张表不能全空）；信封只带本表单字段、去空白、去空值", () => {
  assert.equal(canSaveCredentials(["apiKey"], {}), false);
  assert.equal(canSaveCredentials(["apiKey"], { apiKey: "  " }), false);
  assert.equal(canSaveCredentials(["apiKey"], { apiKey: "k-1" }), true);
  assert.equal(canSaveCredentials(["username", "password"], { password: "p" }), false);
  assert.equal(canSaveCredentials(["username", "password"], { username: "u" }), true);
  assert.equal(canSaveCredentials(["clientSecret"], {}), false);
  assert.equal(canSaveCredentials(["clientSecret"], { clientSecret: "s" }), true);
  assert.equal(canSaveCredentials([], { apiKey: "x" }), false);
  assert.deepEqual(credentialEnvelope(["username", "password"], { username: " u \n", password: "", apiKey: "stray" }), { username: "u" });
  assert.deepEqual(credentialEnvelope(["apiKey"], { apiKey: "k-1\n" }), { apiKey: "k-1" });
});

const getItem = {
  name: "get_item",
  title: "读取",
  description: "",
  method: "GET" as const,
  path: "/items/{id}",
  effect: "read" as const,
  input: { type: "object", properties: { id: { type: "string", description: "编号" }, limit: { type: "integer" }, verbose: { type: "boolean" } }, required: ["limit"] },
};
const createRow = {
  name: "append_row",
  title: "追加行",
  description: "",
  method: "POST" as const,
  path: "/sheets/{sheet}/rows",
  effect: "write" as const,
  query: ["valueInputOption"],
  input: { type: "object", properties: { sheet: { type: "string" }, valueInputOption: { type: "string", enum: ["RAW", "USER_ENTERED"] }, values: { type: "array" }, meta: { type: "object" }, mode: { type: "string", default: "append" } }, required: ["values", "valueInputOption", "meta", "mode"] },
};

test("actionParams：位置按调用引擎的规则（路径参数、query 列出的、GET 其余进查询串、其他进请求体）；路径参数一律必填", () => {
  assert.deepEqual(actionParams(getItem), [
    { name: "id", type: "string", required: true, description: "编号", location: "path" },
    { name: "limit", type: "integer", required: true, description: "", location: "query" },
    { name: "verbose", type: "boolean", required: false, description: "", location: "query" },
  ]);
  assert.deepEqual(
    actionParams(createRow).map((p) => [p.name, p.location, p.required]),
    [
      ["sheet", "path", true],
      ["valueInputOption", "query", true],
      ["values", "body", true],
      ["meta", "body", true],
      ["mode", "body", true],
    ],
  );
  assert.deepEqual(actionParams({ ...getItem, input: { type: "object" } }), []);
});

test("inputTemplate：预填必填参数（含路径参数），按类型给空值，enum 取第一个、有 default 用 default", () => {
  assert.deepEqual(JSON.parse(inputTemplate(getItem)), { id: "", limit: 0 });
  assert.deepEqual(JSON.parse(inputTemplate(createRow)), { sheet: "", valueInputOption: "RAW", values: [], meta: {}, mode: "append" });
  assert.equal(inputTemplate({ ...getItem, path: "/items", input: { type: "object", properties: { q: { type: "string" } } } }), "{}");
});

test("parseTestInput：空 = {}；要是 JSON 对象", () => {
  assert.deepEqual(parseTestInput("  "), { ok: true, value: {} });
  assert.deepEqual(parseTestInput('{"id":"1"}'), { ok: true, value: { id: "1" } });
  const bad = parseTestInput("{id:1}");
  assert.equal(bad.ok, false);
  assert.match((bad as any).error, /^参数不是有效的 JSON/);
  assert.deepEqual(parseTestInput("[1]"), { ok: false, error: "参数要是一个 JSON 对象" });
  assert.deepEqual(parseTestInput("3"), { ok: false, error: "参数要是一个 JSON 对象" });
});

test("needsApproval：没写 approval 时写操作需要", () => {
  assert.equal(needsApproval({ effect: "write" }), true);
  assert.equal(needsApproval({ effect: "read" }), false);
  assert.equal(needsApproval({ effect: "write", approval: false }), false);
  assert.equal(needsApproval({ effect: "read", approval: true }), true);
});

test("试调用前的确认：动作需要确认（approval ?? 写操作）就先弹确认框——写操作、要确认的读操作；不需要确认的写操作直接调", () => {
  assert.equal(testConfirmKind({ effect: "write" }), "write");
  assert.equal(testConfirmKind({ effect: "read", approval: true }), "approval");
  assert.equal(testConfirmKind({ effect: "write", approval: false }), null);
  assert.equal(testConfirmKind({ effect: "read" }), null);
  assert.equal(testConfirmKind(undefined), null);
});

test("名称 / 说明 / 状态的编辑；权限；「让 AI 接着完善」的预填；历史的字段名", () => {
  const r = integration();
  const b = basicsOf(r);
  assert.deepEqual(b, { name: "Acme CRM", description: "客户与订单", status: "draft" });
  assert.equal(basicsDirty(b, { ...b }), false);
  assert.equal(basicsDirty(b, { ...b, status: "ready" }), true);
  assert.equal(basicsError({ ...b, name: "  " }), "请输入名称");
  assert.equal(basicsError({ ...b, name: "x".repeat(81) }), "名称最多 80 个字");
  assert.equal(basicsError(b), null);
  assert.deepEqual(integrationAbilities({ permission: "view" }, "editor"), { edit: false, remove: false });
  assert.deepEqual(integrationAbilities({ permission: "edit" }, "viewer"), { edit: true, remove: false });
  assert.deepEqual(integrationAbilities({ permission: "manage" }, "editor"), { edit: true, remove: true });
  assert.deepEqual(integrationAbilities({}, "editor"), { edit: true, remove: false });
  assert.equal(refinePrompt(r), "接着完善集成「Acme CRM」（int_0123456789abcdef）：");
  assert.deepEqual(changedFieldLabels("integration", { name: "A", data: r.data }, { name: "B", data: { ...r.data, status: "ready", actions: [{ name: "x" }] } }), ["名称", "状态", "动作"]);
});

test("AWS SigV4 表单：Access Key ID / Secret Access Key 必填、Session Token 可选；信封里放进 aws 对象", () => {
  const fields = credentialFields("aws_sigv4", "workspace", "workspace");
  assert.deepEqual(fields, ["accessKeyId", "secretAccessKey", "sessionToken"]);
  assert.deepEqual(credentialFields("aws_sigv4", "user", "user"), fields);
  assert.deepEqual(credentialFields("aws_sigv4", "user", "workspace"), []);
  assert.deepEqual(requiredFields(fields), ["accessKeyId", "secretAccessKey"]);
  assert.equal(canSaveCredentials(fields, { accessKeyId: "AK" }), false);
  assert.equal(canSaveCredentials(fields, { accessKeyId: "AK", secretAccessKey: "SK" }), true);
  assert.deepEqual(credentialEnvelope(fields, { accessKeyId: " AK ", secretAccessKey: "SK\n", sessionToken: "" }), { aws: { accessKeyId: "AK", secretAccessKey: "SK" } });
});

test("额外请求头：每行的范围、是否已配置、能不能填；保存时按范围分组、只带填了的", () => {
  const ws = integration({ credentialScope: "workspace", secretHeaders: [{ name: "developer-token", description: "d" }, { name: "x-opt", required: false }] });
  const conn = { connected: false, scope: "workspace" as const, headers: { "developer-token": true, "x-opt": false } };
  assert.deepEqual(secretHeaderRows(ws, conn, true), [
    { name: "developer-token", description: "d", required: true, scope: "workspace", configured: true, editable: true },
    { name: "x-opt", description: "", required: false, scope: "workspace", configured: false, editable: true },
  ]);
  assert.equal(secretHeaderRows(ws, conn, false)[0].editable, false, "工作空间凭据的头只有所有者能填");
  assert.equal(secretHeaderRows(ws, undefined, true)[0].configured, undefined, "还没取到连接状态时不显示");

  const user = integration({ credentialScope: "user", secretHeaders: [{ name: "developer-token", shared: true }, { name: "x-user-key" }] });
  const rows = secretHeaderRows(user, undefined, false);
  assert.deepEqual(rows.map((r) => [r.scope, r.editable]), [["workspace", false], ["user", true]]);
  assert.deepEqual(secretHeaderPatches(rows, { "developer-token": "x", "x-user-key": " v " }), { user: { "x-user-key": "v" } }, "不能填的不带");
  const ownerRows = secretHeaderRows(user, undefined, true);
  assert.deepEqual(secretHeaderPatches(ownerRows, { "developer-token": "x", "x-user-key": "" }), { workspace: { "developer-token": "x" } });
  assert.deepEqual(secretHeaderPatches(ownerRows, {}), {});
});

test("OAuth 第三步只看授权本身：授权了、额外请求头还没填齐时仍算完成", () => {
  const r = integration({ auth: { type: "oauth2", oauth: { clientId: "c" } }, secretHeaders: [{ name: "developer-token" }] });
  assert.equal(oauthSteps(r, { connected: false, scope: "workspace", authorized: true, headers: { "developer-token": false } }).connect, true);
  assert.equal(oauthSteps(r, { connected: false, scope: "workspace", authorized: false, headers: { "developer-token": true } }).connect, false);
  assert.equal(oauthSteps(r, { connected: true, scope: "workspace" }).connect, true, "没有额外请求头时照旧看 connected");
});
