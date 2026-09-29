import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { mcpAuthState, mcpConnState, mcpToolsText } from "../src/app/mcpStatus.ts";
import { actionLabel, connectionDescription, connectionPills, menuConnectionActions, oauthHint, primaryConnectionAction } from "../src/features/connections/model.ts";
import { MAX_ENABLED_TOOLS } from "../src/features/connections/form.ts";
import { McpToolsPanel } from "../src/features/connections/McpToolsPanel.tsx";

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

test("connectionPills（MCP）：状态、OAuth 三态、已选工具数、调用前确认、连接方式", () => {
  assert.deepEqual(
    connectionPills(mcp({ status: "connected", tools: TOOLS, enabledTools: ["lookup_campaign"] })).map((p) => p.label),
    ["已连接", "1 / 2 个工具已选", "调用前确认", "Streamable HTTP"],
  );
  const oauth = connectionPills(mcp({ auth: "oauth", status: "error", transport: "sse", approval: false }, { hasSecret: true }));
  assert.deepEqual(oauth.map((p) => [p.tone, p.label]), [
    ["err", "连接失败"],
    ["warn", "OAuth 待确认"],
    ["neutral", "0 / 0 个工具已选"],
    ["neutral", "SSE"],
  ]);
  assert.equal(connectionPills(mcp({ auth: "oauth" }))[1].label, "OAuth 待授权");
  assert.equal(connectionPills(mcp({ auth: "oauth", status: "connected" }, { hasSecret: true }))[1].label, "OAuth 已授权");
});

test("connectionDescription（OAuth 连接失败）：提示可以重新授权", () => {
  assert.match(connectionDescription(mcp({ auth: "oauth", status: "error" }, { hasSecret: true }), "Unauthorized").text, /^连接测试失败：Unauthorized。检查服务地址后点「重新测试」；授权没有完成的话，在 ⋯ 里点「重新授权」。$/);
});

test("oauthHint：刚点过授权时提示回来点连接测试；授权待确认时提示可以重新授权；已授权或非 OAuth 没有提示", () => {
  const unconfirmed = mcp({ auth: "oauth" }, { hasSecret: true });
  assert.equal(oauthHint(unconfirmed, true), "授权页已在新标签页打开。完成授权后回到这里点「连接测试」。");
  assert.match(oauthHint(unconfirmed, false)!, /在 ⋯ 里点「重新授权」/);
  assert.equal(oauthHint(mcp({ auth: "oauth", status: "error" }, { hasSecret: true }), false), null);
  assert.equal(oauthHint(mcp({ auth: "oauth", status: "connected" }, { hasSecret: true }), true), null);
  assert.equal(oauthHint(mcp(), true), null);
});

test("McpToolsPanel：新发现的工具不勾选；满 60 个后没勾的禁用并写明原因", () => {
  const html = renderToStaticMarkup(h(McpToolsPanel, { tools: TOOLS, enabled: [], onToggle() {}, readOnly: false }));
  assert.match(html, /0 \/ 2<\/span> 已选/);
  assert.equal((html.match(/aria-checked="false"/g) ?? []).length, 2);
  const many = Array.from({ length: MAX_ENABLED_TOOLS + 1 }, (_, i) => ({ name: `t${i}` }));
  const full = renderToStaticMarkup(h(McpToolsPanel, { tools: many, enabled: many.slice(0, MAX_ENABLED_TOOLS).map((t) => t.name), onToggle() {}, readOnly: false }));
  assert.match(full, /已选满 60 个，先取消几个再选/);
  assert.match(full, /aria-checked="false"[^>]*disabled=""[^>]*aria-label="t60"/);
  const empty = renderToStaticMarkup(h(McpToolsPanel, { tools: [], enabled: [], onToggle() {}, readOnly: false }));
  assert.match(empty, /还没有发现工具/);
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
