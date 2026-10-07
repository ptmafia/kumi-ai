import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  actionLabel,
  changedFieldLabels,
  connectionDescription,
  connectionPills,
  filterConnections,
  menuConnectionActions,
  primaryConnectionAction,
  tabCounts,
} from "../src/features/connections/model.ts";
import {
  canSubmitConnection,
  DEFAULT_TOOL_SCHEMA,
  draftFromResource,
  isDraftDirty,
  parseHeaders,
  parseSchema,
  savedSecretAfterSave,
  toConnectionPayload,
  toggleTool,
  validateConnection,
  withAuth,
  withBuiltin,
  withClearSecret,
  withType,
} from "../src/features/connections/form.ts";
import { ConnectionFields } from "../src/features/connections/ConnectionFields.tsx";
import { ResourceRow } from "../src/components/ResourceRow.tsx";

const TOOLS = [{ name: "lookup_campaign", description: "查询广告活动" }, { name: "list_channels", description: "" }];
const mcp = (data: any = {}, extra: any = {}) =>
  ({
    id: "mcp_1",
    kind: "mcp",
    name: "ads-mcp",
    workspaceId: "w",
    hasSecret: false,
    createdAt: 1,
    updatedAt: 1,
    data: { url: "https://ads.example.com/mcp", auth: "bearer", transport: "streamable-http", description: "", headers: {}, tools: [], enabledTools: [], approval: true, status: "unverified", ...data },
    ...extra,
  }) as any;
const tool = (data: any = {}, extra: any = {}) =>
  ({
    id: "tool_1",
    kind: "tool",
    name: "查询广告指标",
    workspaceId: "w",
    hasSecret: false,
    createdAt: 1,
    updatedAt: 1,
    data: { description: "按渠道查询", type: "http", url: "https://93.184.215.14/x", method: "POST", schema: DEFAULT_TOOL_SCHEMA, headers: {}, approval: true, enabled: true, ...data },
    ...extra,
  }) as any;

test("primaryConnectionAction（工具）：所有者是「编辑」，编辑者和查看者是「查看」（spec §10.2、§10.5）", () => {
  assert.equal(primaryConnectionAction(tool(), "owner"), "edit");
  assert.equal(primaryConnectionAction(tool(), "editor"), "view");
  assert.equal(primaryConnectionAction(tool(), "viewer"), "view");
  assert.equal(actionLabel("view", tool(), "editor"), "查看");
});

test("menuConnectionActions（工具）：所有者是「历史」「删除」；其他人只有「历史」", () => {
  assert.deepEqual(menuConnectionActions(tool(), "owner"), ["history", "delete"]);
  assert.deepEqual(menuConnectionActions(tool(), "editor"), ["history"]);
});

test("connectionPills（工具）：类型、启用状态、调用前确认；已停用是中性色，不用红色（基线 §0）", () => {
  assert.deepEqual(
    connectionPills(tool()).map((p) => [p.tone, p.label]),
    [
      ["neutral", "POST API"],
      ["ok", "已启用"],
      ["warn", "调用前确认"],
    ],
  );
  const off = connectionPills(tool({ type: "builtin", enabled: false, approval: false }));
  assert.deepEqual(off.map((p) => [p.tone, p.icon, p.label]), [
    ["neutral", null, "内置工具"],
    ["neutral", "slash", "已停用"],
  ]);
});

test("connectionDescription（工具）：没写描述时是「暂无描述」", () => {
  assert.deepEqual(connectionDescription(tool({ description: "" })), { text: "暂无描述", tone: "muted", mono: false });
});

test("filterConnections：按名称、描述、URL 搜索，不分大小写；tabCounts 是未过滤的总数", () => {
  const list = [tool(), tool({ description: "别的" }, { id: "tool_2", name: "指标计算器" })];
  assert.deepEqual(filterConnections(list, "93.184").map((r) => r.id), ["tool_1", "tool_2"]);
  assert.deepEqual(filterConnections(list, "计算").map((r) => r.id), ["tool_2"]);
  assert.deepEqual(filterConnections(list, "  ").length, 2);
  assert.deepEqual(tabCounts([...list, { kind: "mcp" } as any, { kind: "skill" } as any, { kind: "integration" } as any]), { tools: 2, mcp: 1, skills: 1, memory: 0, integrations: 1 });
});

test("changedFieldLabels：只列有变化的字段名；没有变化时为空", () => {
  const now = tool();
  assert.deepEqual(changedFieldLabels("tool", { name: now.name, data: now.data }, now), []);
  assert.deepEqual(changedFieldLabels("tool", { name: "旧名字", data: { ...now.data, description: "旧描述", approval: false } }, now), ["名称", "描述", "调用前确认"]);
});

test("draftFromResource：新建工具用旧 toolDefaults；JSON 字段存成缩进后的原文", () => {
  const d = draftFromResource("tool", null);
  assert.equal(d.type, "http");
  assert.equal(d.method, "POST");
  assert.equal(d.approval, true);
  assert.equal(d.enabled, true);
  assert.deepEqual(JSON.parse(d.schemaText), DEFAULT_TOOL_SCHEMA);
  assert.equal(d.headersText, "{}");
});

test("withType / withBuiltin：切到内置时选中「当前时间」并重置 schema；切回 HTTP 时 schema 不恢复（基线 §4）", () => {
  const http = draftFromResource("tool", null);
  const builtin = withType(http, "builtin");
  assert.equal(builtin.builtin, "current_time");
  assert.deepEqual(JSON.parse(builtin.schemaText), { type: "object", properties: {}, additionalProperties: false });
  assert.deepEqual(JSON.parse(withType(builtin, "http").schemaText), { type: "object", properties: {}, additionalProperties: false });
  assert.deepEqual(JSON.parse(withBuiltin(builtin, "calculator").schemaText).required, ["operation", "a", "b"]);
});

test("parseHeaders：给出能看懂的错误，而不是原始的 JS 报错（spec §10.4）", () => {
  assert.deepEqual(parseHeaders(""), { value: {} });
  assert.deepEqual(parseHeaders('{"X-Team": "growth"}'), { value: { "X-Team": "growth" } });
  assert.deepEqual(parseHeaders("{bad"), { error: "不是有效的 JSON：检查引号、逗号和括号是否成对" });
  assert.deepEqual(parseHeaders("[]"), { error: '请求头要写成 JSON 对象，例如 {"X-Team": "growth"}' });
  assert.deepEqual(parseHeaders('{"X Team": "a"}'), { error: "请求头名「X Team」只能包含字母、数字和连字符" });
  assert.deepEqual(parseHeaders('{"Cookie": "a"}'), { error: "「Cookie」由系统设置，不能自定义" });
  assert.deepEqual(parseHeaders('{"X-Api-Key": "a"}'), { error: "「X-Api-Key」像是认证信息，请填到上面的密钥栏，不要放进请求头" });
  assert.deepEqual(parseHeaders('{"X-Count": 3}'), { error: "请求头「X-Count」的值要用引号写成字符串" });
});

test("parseSchema：根类型必须是 object", () => {
  assert.deepEqual(parseSchema('{"type":"object","properties":{}}'), { value: { type: "object", properties: {} } });
  assert.deepEqual(parseSchema('{"type":"string"}'), { error: '参数定义的根类型必须是 object（"type": "object"）' });
  assert.deepEqual(parseSchema(""), { error: "请填写参数定义" });
});

test("validateConnection：工具要名称、描述、URL；内置工具不要 URL", () => {
  const empty = draftFromResource("tool", null);
  assert.deepEqual(Object.keys(validateConnection("tool", empty)).sort(), ["description", "name", "url"]);
  const builtin = { ...withType(empty, "builtin"), name: "时间", description: "当前时间" };
  assert.deepEqual(validateConnection("tool", builtin), {});
  assert.equal(validateConnection("tool", { ...builtin, type: "http", url: "ftp://x" }).url, "URL 要以 http:// 或 https:// 开头");
  assert.equal(validateConnection("tool", { ...builtin, name: "x".repeat(81) }).name, "名称最多 80 个字");
});

test("toConnectionPayload（工具）：留空不改密钥；勾选移除时发空串；填了新值就替换", () => {
  const r = tool({}, { hasSecret: true });
  const d = draftFromResource("tool", r);
  assert.equal("secret" in toConnectionPayload("tool", d, r), false);
  assert.equal(toConnectionPayload("tool", withClearSecret(d, true), r).secret, "");
  assert.equal(toConnectionPayload("tool", { ...d, secret: " tok-2 " }, r).secret, "tok-2");
  const body = toConnectionPayload("tool", d, r);
  assert.deepEqual(body.data, { ...r.data });
  assert.equal(body.name, "查询广告指标");
});

test("toConnectionPayload（内置工具）：带 builtin；切换前填写的 url、headers 会保留，方便切回 HTTP 时不丢数据（裁定 F4）", () => {
  const httpDraft = { ...draftFromResource("tool", null), url: "https://x.example.com/api", headersText: '{"X-Team": "growth"}' };
  const d = { ...withBuiltin(withType(httpDraft, "builtin"), "metrics_demo"), name: "指标", description: "演示" };
  const body = toConnectionPayload("tool", d, null);
  assert.equal((body.data as any).type, "builtin");
  assert.equal((body.data as any).builtin, "metrics_demo");
  assert.equal(body.data.url, "https://x.example.com/api");
  assert.deepEqual(body.data.headers, { "X-Team": "growth" });
});

test("withType：先切到内置再切回 HTTP，url 和 headers 仍在（裁定 F4，与旧表单一致）", () => {
  const httpDraft = { ...draftFromResource("tool", null), url: "https://x.example.com/api", headersText: '{"X-Team": "growth"}' };
  const backToHttp = withType(withType(httpDraft, "builtin"), "http");
  assert.equal(backToHttp.url, "https://x.example.com/api");
  assert.equal(backToHttp.headersText, '{"X-Team": "growth"}');
});

test("withType：切到内置工具时清掉这次填的密钥与「移除」勾选（F4）", () => {
  const httpDraft = { ...draftFromResource("tool", null), secret: "tok-123", clearSecret: true };
  const builtin = withType(httpDraft, "builtin");
  assert.equal(builtin.secret, "");
  assert.equal(builtin.clearSecret, false);
});

test("toConnectionPayload：内置工具不提交密钥，即使草稿里还留着（F4，防御性校验）", () => {
  const r = tool({ type: "http" }, { hasSecret: true });
  const httpDraft = draftFromResource("tool", r);
  // 正常流程 withType 已经清空 secret；这里绕开它直接构造，验证 toConnectionPayload 自己也会挡住
  const builtinWithLeakedSecret = { ...withBuiltin(withType(httpDraft, "builtin"), "current_time"), secret: "leaked", name: "时间", description: "当前时间" };
  const body = toConnectionPayload("tool", builtinWithLeakedSecret, r);
  assert.equal("secret" in body, false);
});

test("isDraftDirty：打开后没改动就不算改动", () => {
  const d = draftFromResource("tool", tool());
  assert.equal(isDraftDirty(d, draftFromResource("tool", tool())), false);
  assert.equal(isDraftDirty({ ...d, name: "新名字" }, d), true);
});

test("canSubmitConnection：没打开、只读、正在保存、或已有资源但没有改动时不能提交（F1，评审 Important）", () => {
  assert.equal(canSubmitConnection({ deletedElsewhere: false, readOnly: true, busy: false, open: true, hasResource: false, dirty: true }), false);
  assert.equal(canSubmitConnection({ deletedElsewhere: false, readOnly: false, busy: true, open: true, hasResource: false, dirty: true }), false);
  assert.equal(canSubmitConnection({ deletedElsewhere: false, readOnly: false, busy: false, open: true, hasResource: true, dirty: false }), false);
  assert.equal(canSubmitConnection({ deletedElsewhere: false, readOnly: false, busy: false, open: true, hasResource: true, dirty: true }), true);
  assert.equal(
    canSubmitConnection({ deletedElsewhere: false, readOnly: false, busy: false, open: true, hasResource: false, dirty: false }),
    true,
    "新建时没有 resource，允许提交（哪怕字段还是空的，交给校验去挡）",
  );
  // F1 + F5 组合出的边界：新建资源保存成功后抽屉进入退场动画（open 变 false，组件还没卸载），
  // 这时不能再提交——不然会在动画的 180ms 窗口内发出第二次 POST（评审实测复现）
  assert.equal(
    canSubmitConnection({ deletedElsewhere: false, readOnly: false, busy: false, open: false, hasResource: false, dirty: false }),
    false,
    "抽屉已关闭（含退场动画期间）时，哪怕是新建也不能再提交",
  );
  // 终审 I1：这条连接在别处被删掉了，抽屉留着草稿，但不管有没有改动都不能再提交（照记忆抽屉的 canSubmitMemory）
  assert.equal(canSubmitConnection({ deletedElsewhere: true, readOnly: false, busy: false, open: true, hasResource: false, dirty: true }), false);
});

test("primaryConnectionAction（MCP）：待授权 → 授权；连接失败 → 重新测试；有工具 → 选择工具；其余 → 连接测试（基线顺序）", () => {
  const pending = mcp({ auth: "oauth", status: "error", tools: TOOLS });
  assert.equal(primaryConnectionAction(pending, "owner"), "authorize");
  assert.equal(actionLabel("authorize", pending, "owner"), "授权");
  const failed = mcp({ status: "error", tools: TOOLS });
  assert.equal(primaryConnectionAction(failed, "owner"), "discover");
  assert.equal(actionLabel("discover", failed, "owner"), "重新测试");
  assert.equal(primaryConnectionAction(mcp({ status: "connected", tools: TOOLS }), "owner"), "tools");
  assert.equal(primaryConnectionAction(mcp(), "owner"), "discover");
  assert.equal(actionLabel("discover", mcp(), "owner"), "连接测试");
  assert.equal(primaryConnectionAction(mcp(), "viewer"), "view");
});

test("menuConnectionActions（MCP）：排除主操作；非所有者只有查看工具与历史", () => {
  assert.deepEqual(menuConnectionActions(mcp({ status: "connected", tools: TOOLS }), "owner"), ["discover", "edit", "history", "delete"]);
  assert.deepEqual(menuConnectionActions(mcp({ status: "connected", tools: TOOLS }), "editor"), ["tools", "history"]);
  assert.equal(actionLabel("tools", mcp(), "editor"), "查看工具");
  assert.deepEqual(menuConnectionActions(mcp(), "viewer"), ["history"]);
});

test("connectionDescription（MCP）：没写描述显示 URL（等宽）；连接失败换成错误说明，本次测试的原因优先", () => {
  assert.deepEqual(connectionDescription(mcp()), { text: "https://ads.example.com/mcp", tone: "muted", mono: true });
  const failed = mcp({ status: "error", lastChecked: new Date(2026, 8, 27, 14, 2).getTime() });
  assert.equal(connectionDescription(failed).text, "上次连接测试未通过（9/27 14:02）。检查服务地址与认证信息后点「重新测试」。");
  assert.equal(connectionDescription(failed, "connect ECONNREFUSED 127.0.0.1:1").text, "连接测试失败：connect ECONNREFUSED 127.0.0.1:1。检查服务地址与认证信息后点「重新测试」。");
  assert.equal(connectionDescription(failed).tone, "err");
});

test("changedFieldLabels（MCP）：连接测试带来的 tools / status 变化也算；已选工具按集合比较", () => {
  const now = mcp({ status: "connected", tools: TOOLS, enabledTools: ["a", "b"] });
  assert.deepEqual(changedFieldLabels("mcp", { name: now.name, data: { ...now.data, enabledTools: ["b", "a"] } }, now), []);
  assert.deepEqual(changedFieldLabels("mcp", { name: now.name, data: { ...now.data, status: "unverified", tools: [] } }, now), ["发现的工具", "连接状态"]);
});

test("toConnectionPayload（MCP）：OAuth 与无认证都不发密钥；Bearer 照常；带上已选工具与 lastChecked，不带 tools", () => {
  const r = mcp({ status: "connected", tools: TOOLS, enabledTools: ["lookup_campaign"], lastChecked: 42 }, { hasSecret: true });
  const d = { ...draftFromResource("mcp", r), secret: "tok" };
  assert.equal(toConnectionPayload("mcp", d, r).secret, "tok");
  assert.equal("secret" in toConnectionPayload("mcp", { ...d, auth: "oauth" }, r), false);
  // 从 Bearer 切到无认证：这次填的密钥被清掉，也不提交（spec §10.4）；已保存的密钥保留（裁定 M3-11）
  const none = withAuth(d, "none");
  assert.equal(none.secret, "");
  assert.equal("secret" in toConnectionPayload("mcp", { ...none, secret: "漏网" }, r), false);
  const body = toConnectionPayload("mcp", d, r);
  assert.deepEqual((body.data as any).enabledTools, ["lookup_campaign"]);
  assert.equal((body.data as any).lastChecked, 42);
  assert.equal("tools" in body.data, false);
  assert.equal(validateConnection("mcp", { ...d, description: "" }).description, undefined, "MCP 的描述可以不填");
});

test("toggleTool：勾上与取消", () => {
  const d = draftFromResource("mcp", mcp());
  assert.deepEqual(toggleTool(d, "a").enabledTools, ["a"]);
  assert.deepEqual(toggleTool(toggleTool(d, "a"), "a").enabledTools, []);
});

test("ConnectionFields（MCP）：OAuth 下不显示密钥输入框，按授权状态给说明；无认证时整块隐藏", () => {
  const base = { kind: "mcp", errors: {}, onChange() {}, readOnly: false, hasSecret: true };
  const oauth = renderToStaticMarkup(h(ConnectionFields, { ...base, draft: { ...draftFromResource("mcp", mcp()), auth: "oauth" }, authState: "unconfirmed" } as any));
  assert.doesNotMatch(oauth, /Bearer Token（可选）/);
  assert.match(oauth, /已经发起过授权，但还没有用它连上过服务/);
  const none = renderToStaticMarkup(h(ConnectionFields, { ...base, draft: { ...draftFromResource("mcp", mcp()), auth: "none" }, authState: "none" } as any));
  assert.doesNotMatch(none, /Bearer Token/);
  assert.match(none, /不发送任何认证信息。/);
  assert.match(none, /服务 URL/);
});

test("savedSecretAfterSave：OAuth 与其他方式之间切换时，已存凭证保存后会被服务端清掉（server/api.ts:527-535）", () => {
  const oauthSaved = mcp({ auth: "oauth" }, { hasSecret: true });
  assert.deepEqual(savedSecretAfterSave("mcp", oauthSaved, "oauth"), { keepsSecret: true, note: null });
  assert.deepEqual(savedSecretAfterSave("mcp", oauthSaved, "bearer"), { keepsSecret: false, note: "从 OAuth 切换过来：原来的授权凭证会在保存时清除，请填写新的 Token。" });
  assert.equal(savedSecretAfterSave("mcp", oauthSaved, "none").keepsSecret, false);
  const bearerSaved = mcp({ auth: "bearer" }, { hasSecret: true });
  assert.deepEqual(savedSecretAfterSave("mcp", bearerSaved, "bearer"), { keepsSecret: true, note: null });
  assert.deepEqual(savedSecretAfterSave("mcp", bearerSaved, "oauth"), { keepsSecret: false, note: "切到 OAuth 后，已保存的 Bearer Token 会在保存时清除。" });
  assert.deepEqual(savedSecretAfterSave("mcp", mcp({ auth: "bearer" }), "oauth"), { keepsSecret: false, note: null }, "没有已存密钥时不提醒");
  // 裁定 M3-11：Bearer → 无认证，已存密钥服务端不清
  assert.deepEqual(savedSecretAfterSave("mcp", bearerSaved, "none"), { keepsSecret: true, note: null });
  assert.deepEqual(savedSecretAfterSave("tool", tool({}, { hasSecret: true }), "bearer"), { keepsSecret: true, note: null });
  assert.deepEqual(savedSecretAfterSave("mcp", null, "oauth"), { keepsSecret: false, note: null });
});

test("ConnectionFields（MCP，OAuth → Bearer）：不说「留空保持不变」、没有「移除已保存的密钥」，写明旧凭证会被清除", () => {
  const saved = mcp({ auth: "oauth" }, { hasSecret: true });
  const draft = withAuth(draftFromResource("mcp", saved), "bearer");
  const carry = savedSecretAfterSave("mcp", saved, draft.auth);
  const html = renderToStaticMarkup(
    h(ConnectionFields, { kind: "mcp", draft, errors: {}, onChange() {}, readOnly: false, hasSecret: carry.keepsSecret, authState: "none", authSwitchNote: carry.note } as any),
  );
  assert.match(html, /Bearer Token（可选）/);
  assert.doesNotMatch(html, /留空保持不变/);
  assert.doesNotMatch(html, /移除已保存的密钥/);
  assert.match(html, /从 OAuth 切换过来：原来的授权凭证会在保存时清除，请填写新的 Token。/);
});

test("ConnectionFields（MCP，Bearer → OAuth）：提醒已保存的 Bearer Token 会被清除；只读时不显示提醒", () => {
  const saved = mcp({ auth: "bearer" }, { hasSecret: true });
  const draft = withAuth(draftFromResource("mcp", saved), "oauth");
  const carry = savedSecretAfterSave("mcp", saved, draft.auth);
  const props = { kind: "mcp", draft, errors: {}, onChange() {}, hasSecret: carry.keepsSecret, authState: "pending", authSwitchNote: carry.note } as any;
  assert.match(renderToStaticMarkup(h(ConnectionFields, { ...props, readOnly: false })), /切到 OAuth 后，已保存的 Bearer Token 会在保存时清除。/);
  assert.doesNotMatch(renderToStaticMarkup(h(ConnectionFields, { ...props, readOnly: true })), /会在保存时清除/);
});

const fields = (over: any = {}) =>
  renderToStaticMarkup(
    h(ConnectionFields, { kind: "tool", draft: draftFromResource("tool", tool()), errors: {}, onChange() {}, readOnly: false, hasSecret: true, authState: "none", ...over }),
  );

test("ConnectionFields（工具，可编辑）：已有密钥时留空保持不变，并有「移除已保存的密钥」；显示字数计数", () => {
  const html = fields();
  assert.match(html, /<label[^>]*for="tool-name"/);
  assert.match(html, /Bearer Token（可选）/);
  assert.match(html, /已保存密钥，留空保持不变。/);
  assert.match(html, /移除已保存的密钥/);
  assert.match(html, /参数定义（JSON Schema）/);
  assert.match(html, /aria-label="启用工具"/);
  assert.match(html, /6 \/ 80/, "可编辑时显示名称字数计数");
});

test("ConnectionFields：JSON 错误标在控件上（aria-invalid + 错误文字）", () => {
  const html = fields({ errors: { headersText: "不是有效的 JSON：检查引号、逗号和括号是否成对" } });
  assert.match(html, /<textarea[^>]*id="tool-headers"[^>]*aria-invalid="true"[^>]*aria-describedby="tool-headers-error"/);
  assert.match(html, /id="tool-headers-error"[^>]*>不是有效的 JSON/);
});

test("ConnectionFields（只读）：输入框 readOnly 不禁用；开关带 aria-disabled 不带 disabled；不显示密钥输入框；不显示字数计数（F6）", () => {
  const html = fields({ readOnly: true });
  assert.match(html, /<input[^>]*id="tool-name"[^>]*readOnly=""/);
  assert.doesNotMatch(html, /Bearer Token（可选）/);
  assert.match(html, /密钥已加密保存。/);
  assert.doesNotMatch(html, /\/ 80/, "只读时不显示字数计数");
  const sw = html.match(/<button[^>]*role="switch"[^>]*>/g) ?? [];
  assert.equal(sw.length, 2);
  for (const s of sw) {
    assert.match(s, /aria-disabled="true"/);
    assert.doesNotMatch(s, /\sdisabled=""/);
  }
});

test("ConnectionFields（内置工具）：不显示 URL、请求方法和密钥", () => {
  const html = fields({ draft: withType(draftFromResource("tool", tool()), "builtin") });
  assert.match(html, /内置能力/);
  assert.doesNotMatch(html, /API URL/);
  assert.doesNotMatch(html, /请求方法/);
  assert.doesNotMatch(html, /Bearer Token/);
});

test("ResourceRow：名称、错误色描述、标签、用量、主操作、⋯；菜单为空时没有 ⋯", () => {
  const html = renderToStaticMarkup(
    h(ResourceRow, {
      icon: h("svg"),
      name: "crm-bridge",
      description: { text: "上次连接测试未通过。", tone: "err", mono: false },
      pills: [{ tone: "err", icon: "x", label: "连接失败" }],
      usage: "未使用",
      primary: { label: "重新测试", onClick() {} },
      menu: [{ key: "history", label: "历史", onSelect() {} }],
      menuLabel: "更多操作 · crm-bridge",
    }),
  );
  assert.match(html, />crm-bridge<\/p><p class="[^"]*text-err-fg[^"]*"[^>]*>上次连接测试未通过。<\/p>/);
  assert.match(html, /bg-err-bg[^"]*"><svg[^>]*lucide-x/);
  assert.match(html, />未使用<\/span>/);
  assert.match(html, />重新测试<\/button>/);
  assert.match(html, /aria-label="更多操作 · crm-bridge"/);
  const bare = renderToStaticMarkup(h(ResourceRow, { icon: null, name: "k", description: { text: "", tone: "muted", mono: false }, pills: [], primary: null, menu: [], menuLabel: "x" }));
  assert.doesNotMatch(bare, /aria-label="x"/);
  assert.doesNotMatch(bare, /w-32/); // 没有 usage 时不留用量列
});
