import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { mcpAuthState, mcpConnState, mcpToolsText } from "../src/app/mcpStatus.ts";
import {
  actionLabel,
  connectionDescription,
  connectionPills,
  draftAfterDiscover,
  drawerAuthState,
  drawerCanTest,
  drawerTestFailure,
  endBusy,
  menuConnectionActions,
  oauthHint,
  primaryConnectionAction,
  startBusy,
} from "../src/features/connections/model.ts";
import { MAX_ENABLED_TOOLS, draftFromResource, setToolsEnabled } from "../src/features/connections/form.ts";
import { MAX_ENABLED_MCP_TOOLS } from "../shared/mcp-tools.ts";
import { ChoiceList, bulkTargets, visibleChoices } from "../src/components/ChoiceList.tsx";
import { McpToolsPanel } from "../src/features/connections/McpToolsPanel.tsx";
import { ConnectionFields } from "../src/features/connections/ConnectionFields.tsx";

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

test("mcpAuthState：没发起过 → pending；发起过但没连上过 → unconfirmed；连接测试成功过 → authorized（裁定 M3-2）", () => {
  assert.equal(mcpAuthState(mcp()), "none");
  assert.equal(mcpAuthState(mcp({ auth: "oauth" })), "pending");
  // 服务端在「授权」一开始就把 client 信息写进 secret：hasSecret 为真，但授权页可能已经被关掉（m3-facts §3.2）
  assert.equal(mcpAuthState(mcp({ auth: "oauth", status: "unverified" }, { hasSecret: true })), "unconfirmed");
  assert.equal(mcpAuthState(mcp({ auth: "oauth", status: "error" }, { hasSecret: true })), "unconfirmed");
  assert.equal(mcpAuthState(mcp({ auth: "oauth", status: "connected" }, { hasSecret: true })), "authorized");
});

test("mcpConnState（编辑器与连接页共用，裁定 M3-2）：待授权 > 连接失败 > 待确认 > 已连接 > 未验证", () => {
  assert.deepEqual(mcpConnState(mcp({ auth: "oauth", status: "error" })), { tone: "warn", label: "待授权", unavailable: true });
  assert.deepEqual(mcpConnState(mcp({ auth: "oauth", status: "error" }, { hasSecret: true })), { tone: "err", label: "连接失败", unavailable: true });
  assert.deepEqual(mcpConnState(mcp({ auth: "oauth", status: "unverified" }, { hasSecret: true })), { tone: "warn", label: "待确认", unavailable: false });
  assert.deepEqual(mcpConnState(mcp({ auth: "oauth", status: "connected" }, { hasSecret: true })), { tone: "ok", label: "已连接", unavailable: false });
  assert.deepEqual(mcpConnState(mcp({ status: "unverified" })), { tone: "neutral", label: "未验证", unavailable: false });
});

test("mcpToolsText：「N / M 个工具已选」，连接页的标签也用它", () => {
  assert.equal(mcpToolsText(mcp({ tools: TOOLS, enabledTools: ["lookup_campaign"] })), "1 / 2 个工具已选");
  assert.equal(mcpToolsText(mcp({ tools: undefined, enabledTools: undefined })), "0 / 0 个工具已选");
  assert.ok(connectionPills(mcp({ tools: TOOLS, enabledTools: ["lookup_campaign"] })).some((p) => p.label === "1 / 2 个工具已选"));
});

test("发起过授权、还没确认：主操作是连接测试（拿这次授权去连一次），菜单里是「重新授权」", () => {
  const unconfirmed = mcp({ auth: "oauth" }, { hasSecret: true });
  assert.equal(primaryConnectionAction(unconfirmed, "owner"), "discover");
  assert.deepEqual(menuConnectionActions(unconfirmed, "owner"), ["authorize", "edit", "history", "delete"]);
  assert.equal(actionLabel("authorize", unconfirmed, "owner"), "重新授权");
});

test("connectionPills（MCP）：状态、OAuth 三态、已选工具数、调用前确认（传输只有 Streamable HTTP，不再单列）", () => {
  assert.deepEqual(
    connectionPills(mcp({ status: "connected", tools: TOOLS, enabledTools: ["lookup_campaign"] })).map((p) => p.label),
    ["已连接", "1 / 2 个工具已选", "调用前确认"],
  );
  // 库里存着旧的 sse 也不显示 SSE
  const oauth = connectionPills(mcp({ auth: "oauth", status: "error", transport: "sse", approval: false }, { hasSecret: true }));
  assert.deepEqual(oauth.map((p) => [p.tone, p.label]), [
    ["err", "连接失败"],
    ["warn", "OAuth 待验证"],
    ["neutral", "0 / 0 个工具已选"],
  ]);
  assert.equal(connectionPills(mcp({ auth: "oauth" }))[1].label, "OAuth 待授权");
  assert.equal(connectionPills(mcp({ auth: "oauth", status: "connected" }, { hasSecret: true }))[1].label, "OAuth 已授权");
});

test("connectionDescription（OAuth 连接失败）：提示可以重新授权", () => {
  assert.match(connectionDescription(mcp({ auth: "oauth", status: "error" }, { hasSecret: true }), "Unauthorized").text, /^连接测试失败：Unauthorized。检查服务地址后点「重新测试」；授权没有完成的话，在 ⋯ 里点「重新授权」。$/);
});

test("oauthHint：刚点过授权时提示回来点连接测试；授权待确认时提示可以重新授权；已授权或非 OAuth 没有提示", () => {
  const unconfirmed = mcp({ auth: "oauth" }, { hasSecret: true });
  assert.equal(oauthHint(unconfirmed, true, "owner"), "授权页已在新标签页打开。完成授权后回到这里点「连接测试」。");
  assert.match(oauthHint(unconfirmed, false, "owner")!, /在 ⋯ 里点「重新授权」/);
  assert.equal(oauthHint(mcp({ auth: "oauth", status: "error" }, { hasSecret: true }), false, "owner"), null);
  assert.equal(oauthHint(mcp({ auth: "oauth", status: "connected" }, { hasSecret: true }), true, "owner"), null);
  assert.equal(oauthHint(mcp(), true, "owner"), null);
});

test("McpToolsPanel：用共用的多选列表——「已选 n / 共 m」、超过 8 个有搜索、限高滚动、已启用的排前面；新发现的工具不勾选；满 200 个后没勾的禁用并写明原因", () => {
  const html = renderToStaticMarkup(h(McpToolsPanel, { tools: TOOLS, enabled: [], onToggle() {}, readOnly: false }));
  assert.match(html, /已选 0 \/ 共 2/);
  assert.match(html, /勾选允许 Agent 使用的工具，点「保存」后生效。新发现的工具默认不勾选。/);
  assert.doesNotMatch(html, /type="search"/);
  const nine = Array.from({ length: 9 }, (_, i) => ({ name: `tool_${i}`, description: "说明 " + i }));
  const searchable = renderToStaticMarkup(h(McpToolsPanel, { tools: nine, enabled: ["tool_8"], onToggle() {}, readOnly: false }));
  assert.match(searchable, /type="search"/);
  assert.match(searchable, /max-h-/);
  assert.ok(searchable.indexOf("tool_8") < searchable.indexOf("tool_0"), "已启用的排前面");
  assert.equal((html.match(/aria-checked="false"/g) ?? []).length, 2);
  const many = Array.from({ length: MAX_ENABLED_TOOLS + 1 }, (_, i) => ({ name: `t${i}` }));
  const full = renderToStaticMarkup(h(McpToolsPanel, { tools: many, enabled: many.slice(0, MAX_ENABLED_TOOLS).map((t) => t.name), onToggle() {}, readOnly: false }));
  assert.match(full, /已选满 200 个，先取消几个再选/);
  assert.match(full, /aria-checked="false"[^>]*disabled=""[^>]*aria-label="t200"/);
  const empty = renderToStaticMarkup(h(McpToolsPanel, { tools: [], enabled: [], onToggle() {}, readOnly: false }));
  assert.match(empty, /还没有发现工具/);
});

test("上限 200 个，前端与服务端共用 shared/mcp-tools.ts；66 个工具（Mixpanel）能全部勾上", () => {
  assert.equal(MAX_ENABLED_TOOLS, 200);
  assert.equal(MAX_ENABLED_TOOLS, MAX_ENABLED_MCP_TOOLS);
  const tools = Array.from({ length: 66 }, (_, i) => ({ name: `mp_${i}` }));
  const html = renderToStaticMarkup(h(McpToolsPanel, { tools, enabled: tools.map((t) => t.name), onToggle() {}, onSetMany() {}, readOnly: false }));
  assert.match(html, /已选 66 \/ 共 66/);
  assert.doesNotMatch(html, /已选满/);
});

test("全选 / 全不选：只作用于当前搜索结果；全选补到上限为止；新发现的工具仍默认不勾；只读时没有这两个按钮", () => {
  const items = ["report_funnel", "report_retention", "query_events", "list_cohorts"].map((id) => ({ id, label: id, checked: id === "query_events" }));
  const shown = visibleChoices(items, "report", new Set());
  assert.deepEqual(shown.map((x) => x.id), ["report_funnel", "report_retention"]);
  assert.deepEqual(bulkTargets(shown, true), ["report_funnel", "report_retention"], "全选只取搜索结果里没勾的");
  assert.deepEqual(bulkTargets(visibleChoices(items, "query", new Set()), false), ["query_events"], "全不选只取搜索结果里勾着的");
  assert.deepEqual(bulkTargets([{ id: "x", label: "x", checked: false, disabled: true }], true), [], "不可选的跳过");

  const d = draftFromResource("mcp", mcp({ tools: [{ name: "query_events" }], enabledTools: ["query_events"] }));
  assert.deepEqual(setToolsEnabled(d, bulkTargets(shown, true), true).enabledTools, ["query_events", "report_funnel", "report_retention"], "搜索结果以外的不动");
  assert.deepEqual(setToolsEnabled(d, ["query_events"], false).enabledTools, []);
  const nearFull = { ...d, enabledTools: Array.from({ length: MAX_ENABLED_TOOLS - 1 }, (_, i) => `k${i}`) };
  assert.equal(setToolsEnabled(nearFull, ["a", "b", "c"], true).enabledTools.length, MAX_ENABLED_TOOLS, "全选补到上限为止");

  const list = renderToStaticMarkup(h(ChoiceList, { items, label: "MCP 工具", onToggle() {}, onSetMany() {}, defaultQuery: "report" }));
  assert.match(list, /data-bulk-select/);
  assert.match(list, />全选</);
  assert.match(list, />全不选</);
  assert.match(list, /title="勾选搜索结果里的全部项"/);
  const tools = Array.from({ length: 9 }, (_, i) => ({ name: `tool_${i}` }));
  assert.match(renderToStaticMarkup(h(McpToolsPanel, { tools, enabled: [], onToggle() {}, onSetMany() {}, readOnly: false })), /data-bulk-select/);
  assert.doesNotMatch(renderToStaticMarkup(h(McpToolsPanel, { tools, enabled: [], onToggle() {}, onSetMany() {}, readOnly: true })), /data-bulk-select/, "只读没有全选");
  assert.equal((renderToStaticMarkup(h(McpToolsPanel, { tools, enabled: [], onToggle() {}, onSetMany() {}, readOnly: false })).match(/aria-checked="true"/g) ?? []).length, 0, "新发现的工具默认不勾");
});

test("McpToolsPanel（只读）：勾选框带 aria-disabled，不置灰", () => {
  const html = renderToStaticMarkup(h(McpToolsPanel, { tools: TOOLS, enabled: ["lookup_campaign"], onToggle() {}, readOnly: true }));
  const boxes = html.match(/<button[^>]*role="checkbox"[^>]*>/g) ?? [];
  assert.equal(boxes.length, 2, "两个工具各一个勾选框");
  for (const box of boxes) {
    assert.match(box, /aria-disabled="true"/);
    assert.doesNotMatch(box, /\sdisabled=""/);
  }
});

// ---- 修复第 1 轮 ----

test("待授权又连接失败（F2）：说明写先授权；⋯ 里不给「连接测试」（必然 Unauthorized，同裁定 M3-25）", () => {
  const pendingFailed = mcp({ auth: "oauth", status: "error" });
  assert.equal(connectionDescription(pendingFailed).text, "上次连接测试未通过。先点「授权」完成授权，再做连接测试。");
  assert.equal(connectionDescription(pendingFailed, "Unauthorized").text, "连接测试失败：Unauthorized。先点「授权」完成授权，再做连接测试。");
  assert.deepEqual(menuConnectionActions(pendingFailed, "owner"), ["edit", "history", "delete"]);
  assert.deepEqual(menuConnectionActions(mcp({ auth: "oauth", status: "error", tools: TOOLS }), "owner"), ["tools", "edit", "history", "delete"]);
  assert.deepEqual(menuConnectionActions(mcp({ auth: "oauth" }), "owner"), ["edit", "history", "delete"]);
  // 发起过授权以后照常给连接测试
  assert.ok(menuConnectionActions(mcp({ auth: "oauth", status: "error" }, { hasSecret: true }), "owner").includes("authorize"));
  assert.equal(primaryConnectionAction(mcp({ auth: "oauth", status: "error" }, { hasSecret: true }), "owner"), "discover");
});

test("非所有者看不到写操作的指引（F3）：oauthHint 只给所有者；只读时行描述用中性说法", () => {
  const unconfirmed = mcp({ auth: "oauth" }, { hasSecret: true });
  assert.equal(oauthHint(unconfirmed, false, "editor"), null);
  assert.equal(oauthHint(unconfirmed, true, "viewer"), null);
  assert.ok(oauthHint(unconfirmed, false, "owner"));
  const cases = [mcp({ auth: "oauth", status: "error" }, { hasSecret: true }), mcp({ auth: "oauth", status: "error" }), mcp({ status: "error" })];
  for (const r of cases) {
    const text = connectionDescription(r, undefined, true).text;
    assert.doesNotMatch(text, /点「/, text);
    assert.match(text, /^上次连接测试未通过。所有者/);
  }
  assert.equal(connectionDescription(mcp({ auth: "oauth", status: "error" }), undefined, true).text, "上次连接测试未通过。所有者完成授权后，Agent 才能调用这个服务。");
  assert.equal(connectionDescription(mcp({ status: "error" }), undefined, true).text, "上次连接测试未通过。所有者检查并重新测试通过后，Agent 才能调用这个服务。");
});

const oauthFields = (authState: string, readOnly: boolean) =>
  renderToStaticMarkup(
    h(ConnectionFields, { kind: "mcp", draft: { ...draftFromResource("mcp", mcp()), auth: "oauth" }, errors: {}, onChange() {}, readOnly, hasSecret: false, authState } as any),
  );

test("ConnectionFields（只读，OAuth）：认证说明与授权状态说明都不出现「点「…」」这类写操作指引（F3）", () => {
  for (const state of ["pending", "unconfirmed", "authorized"]) assert.doesNotMatch(oauthFields(state, true), /点「/, state);
  assert.match(oauthFields("pending", true), /所有者完成授权后，Agent 才能调用这个服务。/);
  assert.match(oauthFields("unconfirmed", true), /所有者做过连接测试后才能确认。/);
  // 所有者照旧看到操作指引
  assert.match(oauthFields("pending", false), /保存后回到列表点「授权」/);
});

test("OAuth 已授权的说明不再说重新授权能换账号（F4：服务端有 refresh_token 时直接刷新，不开授权页）", () => {
  for (const readOnly of [false, true]) {
    const html = oauthFields("authorized", readOnly);
    assert.match(html, /已完成 OAuth 授权，凭据已加密保存，会自动续期。/);
    assert.doesNotMatch(html, /换账号/);
  }
});

test("drawerTestFailure（F5）：抽屉里连接测试失败的说明；OAuth 连接提示可以重新授权", () => {
  assert.equal(
    drawerTestFailure(mcp({ auth: "oauth" }, { hasSecret: true }), "Unauthorized"),
    "连接测试失败：Unauthorized。检查服务地址后重新测试；授权没有完成的话，关闭面板后在列表的 ⋯ 里点「重新授权」。",
  );
  assert.equal(drawerTestFailure(mcp(), "connect ECONNREFUSED 127.0.0.1:1"), "连接测试失败：connect ECONNREFUSED 127.0.0.1:1。检查服务地址与认证信息后重新测试。");
});

test("draftAfterDiscover（F6）：没有改动时整份换成新结果；有改动时保留改动，只去掉已经不存在的已选工具", () => {
  const before = mcp({ status: "connected", tools: [...TOOLS, { name: "gone" }], enabledTools: ["lookup_campaign", "gone"] });
  // 服务端连接测试只保留原来勾过、且仍然存在的（m3-facts §3.1）
  const updated = mcp({ status: "connected", tools: TOOLS, enabledTools: ["lookup_campaign"] });
  const base = draftFromResource("mcp", before);
  const clean = draftAfterDiscover("mcp", { draft: base, base }, updated);
  assert.deepEqual(clean.draft, draftFromResource("mcp", updated));
  assert.deepEqual(clean.base, clean.draft);
  const edited = { ...base, description: "改了一半", enabledTools: ["gone", "list_channels", "lookup_campaign"] };
  const kept = draftAfterDiscover("mcp", { draft: edited, base }, updated);
  assert.equal(kept.draft.description, "改了一半");
  assert.deepEqual(kept.draft.enabledTools, ["list_channels", "lookup_campaign"]);
  assert.deepEqual(kept.base.enabledTools, ["lookup_campaign"]);
  assert.equal(kept.base.description, "");
});

test("行上的忙碌状态按动作记（F7）：同一行一个请求先结束，不会把另一个仍在进行的清掉", () => {
  let m = startBusy({}, "mcp_1", "authorize");
  m = startBusy(m, "mcp_1", "discover");
  m = startBusy(m, "mcp_1", "discover");
  m = endBusy(m, "mcp_1", "discover");
  assert.deepEqual(m.mcp_1, ["authorize", "discover"]);
  m = endBusy(m, "mcp_1", "authorize");
  assert.deepEqual(m.mcp_1, ["discover"]);
  m = endBusy(m, "mcp_1", "discover");
  assert.equal("mcp_1" in m, false);
  assert.equal(endBusy(m, "mcp_1", "discover"), m, "没有这一项时原样返回");
});

test("drawerAuthState（F8）：按保存之后的认证方式算；已保存的 Bearer 切到 OAuth → 待授权 → 不给连接测试", () => {
  const bearerSaved = mcp({ auth: "bearer", status: "connected" }, { hasSecret: true });
  const oauthUnconfirmed = mcp({ auth: "oauth" }, { hasSecret: true });
  assert.equal(drawerAuthState("mcp", bearerSaved, "oauth"), "pending");
  assert.equal(drawerCanTest("mcp", drawerAuthState("mcp", bearerSaved, "oauth"), false), false);
  assert.equal(drawerAuthState("mcp", null, "oauth"), "pending", "新建的 OAuth 还没授权过");
  assert.equal(drawerAuthState("mcp", oauthUnconfirmed, "oauth"), "unconfirmed", "已存的 OAuth 沿用它的状态");
  assert.equal(drawerCanTest("mcp", "unconfirmed", false), true);
  assert.equal(drawerAuthState("mcp", mcp({ auth: "oauth", status: "connected" }, { hasSecret: true }), "oauth"), "authorized");
  assert.equal(drawerAuthState("mcp", oauthUnconfirmed, "bearer"), "none", "从 OAuth 切走：不再是 OAuth");
  assert.equal(drawerAuthState("tool", null, "oauth"), "none");
  assert.equal(drawerCanTest("mcp", "none", true), false, "只读不给测试");
  assert.equal(drawerCanTest("tool", "none", false), false);
});
