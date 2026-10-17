/**
 * MCP「用到时才提醒」的前端（src/features/conversation/McpNoticeLine.tsx、runState、src/features/connections/model.ts）：
 *   - 同一运行里几个服务连不上：合成一行；同一服务（含回放同一事件）只记一次；
 *   - 一行文字：单个 OAuth 过期 / 单个连不上 / 多个；非所有者提示找所有者；按钮：重新授权（所有者、OAuth 过期）/ 去检查连接；
 *   - 连接页：运行里用到时连不上的记录（比上次连接测试新）显示成一行人话 + 处理按钮；之后测过的不再显示。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { initialLive, liveReducer, type RunEvent } from "../src/features/conversation/runState.ts";
import { buildTurns } from "../src/features/conversation/model.ts";
import { McpNoticeLine, mcpNoticeText } from "../src/features/conversation/McpNoticeLine.tsx";
import { actionLabel, connectionDescription, connectionPills, currentMcpHealth, primaryConnectionAction } from "../src/features/connections/model.ts";

let id = 0;
const ev = (type: string, data: any = {}): { type: "event"; event: RunEvent; epoch: number } => ({ type: "event", event: { id: ++id, type, data, createdAt: Date.now() }, epoch: 0 });
const run = (events: ReturnType<typeof ev>[], s = initialLive([], "r1")) => events.reduce(liveReducer, s);
const A = { id: "mcp_a", name: "Ptengine", reauth: true, reason: "凭据无效或已过期，请重新授权" };
const B = { id: "mcp_b", name: "Shopify", reauth: false, reason: "连接超时，请稍后重试" };
const notice = (m: typeof A) => ev("run_notice", { text: `MCP 服务「${m.name}」连接失败，本次运行无法使用它的工具：${m.reason}`, mcp: m });

test("多个服务连不上合成一行；同一服务只记一次；普通提示照旧各一条", () => {
  const a = notice(A);
  const s = run([a, notice(B), notice(A), ev("run_notice", { text: "已切到备用模型", tone: "info" })]);
  const mcp = s.notices.filter((n) => n.mcp);
  assert.equal(mcp.length, 1);
  assert.deepEqual(mcp[0].mcp!.map((x) => x.id), ["mcp_a", "mcp_b"]);
  assert.equal(s.notices.length, 2);
  // 回放同一事件不重复
  assert.deepEqual(run([a], s).notices, s.notices);
  // 进到这一轮的条目里
  const turns = buildTurns({ messages: [{ id: "u1", role: "user", content: "看看数据", data: {}, runId: "r1", createdAt: 1 } as any], running: true, partial: "", tools: {}, approvals: [], notices: s.notices, error: null } as any);
  const item = turns.at(-1)!.items.find((i) => i.type === "notice" && "mcp" in i && i.mcp) as any;
  assert.deepEqual(item.mcp.map((x: any) => x.name), ["Ptengine", "Shopify"]);
  // 下一次运行开始：清空
  assert.deepEqual(liveReducer(s, { type: "sent", runId: "r2", input: "再问一次" }).notices, []);
});

test("一行文字：OAuth 过期 / 连不上带原因 / 多个合并；非所有者提示找所有者", () => {
  assert.equal(mcpNoticeText([A], true), "「Ptengine」的授权已过期，这次没能用上它。");
  assert.equal(mcpNoticeText([B], true), "「Shopify」连不上，这次没能用上它（连接超时，请稍后重试）。");
  assert.equal(mcpNoticeText([A, B], true), "「Ptengine」、「Shopify」连不上，这次没能用上它们。");
  assert.match(mcpNoticeText([A], false), /请工作空间所有者重新授权。$/);
  assert.doesNotMatch(mcpNoticeText([B], false), /所有者/);
});

test("按钮：所有者对 OAuth 过期的给「重新授权「X」」，其余给「去检查连接」；非所有者只有「去检查连接」", () => {
  const owner = renderToStaticMarkup(h(McpNoticeLine, { servers: [A, B], canAuthorize: true }));
  assert.match(owner, /重新授权「Ptengine」/);
  assert.match(owner, /去检查连接/);
  assert.doesNotMatch(owner, /重新授权「Shopify」/);
  const onlyA = renderToStaticMarkup(h(McpNoticeLine, { servers: [A], canAuthorize: true }));
  assert.doesNotMatch(onlyA, /去检查连接/, "能就地处理时不再给第二个按钮");
  const member = renderToStaticMarkup(h(McpNoticeLine, { servers: [A], canAuthorize: false }));
  assert.doesNotMatch(member, /重新授权「/);
  assert.match(member, /去检查连接/);
  assert.match(member, /data-mcp-notice="pending"/);
});

const mcp = (data: any = {}) =>
  ({ id: "mcp_a", kind: "mcp", name: "Ptengine", workspaceId: "w", hasSecret: true, createdAt: 1, updatedAt: 1, data: { url: "https://x.example.com/mcp", auth: "oauth", headers: {}, tools: [{ name: "t" }], enabledTools: ["t"], status: "connected", lastChecked: 1000, ...data } }) as any;

test("连接页：用到时凭据过期（比上次连接测试新）→ 标签「授权已过期」、一行人话、主按钮「重新授权」", () => {
  const r = mcp();
  const h0 = currentMcpHealth(r, { problem: "auth", reason: "凭据无效或已过期，请重新授权", failedAt: 5000 });
  assert.ok(h0);
  assert.equal(connectionPills(r, h0)[0].label, "授权已过期");
  const d = connectionDescription(r, undefined, false, h0);
  assert.equal(d.tone, "err");
  assert.match(d.text, /^最近一次使用时授权已过期（.+）。点「重新授权」后就能接着用。$/);
  // 从没授权完成过（待授权）：按钮是「授权」，说明跟着写「授权」
  assert.match(connectionDescription(mcp({}), undefined, false, h0).text, /点「重新授权」/);
  assert.match(connectionDescription({ ...mcp(), hasSecret: false }, undefined, false, h0).text, /点「授权」后就能接着用。$/);
  const p = primaryConnectionAction(r, "owner", h0);
  assert.equal(p, "authorize");
  assert.equal(actionLabel(p, r, "owner", h0), "重新授权");
  // 非所有者：只读说明
  assert.match(connectionDescription(r, undefined, true, h0).text, /所有者重新授权后/);
  // 之后连接测试通过过（lastChecked 更新）：不再显示
  assert.equal(currentMcpHealth(mcp({ lastChecked: 9000 }), { problem: "auth", reason: "x", failedAt: 5000 }), undefined);
  // 没有记录：照旧
  assert.equal(connectionPills(r)[0].label, "已连接");
});

test("连接页：非 OAuth 连不上 → 「连接失败」、主按钮「重新测试」", () => {
  const r = mcp({ auth: "bearer" });
  const h0 = currentMcpHealth(r, { problem: "unreachable", reason: "连接超时，请稍后重试", failedAt: 5000 })!;
  assert.equal(connectionPills(r, h0)[0].label, "连接失败");
  const p = primaryConnectionAction(r, "owner", h0);
  assert.equal(p, "discover");
  assert.equal(actionLabel(p, r, "owner", h0), "重新测试");
  assert.match(connectionDescription(r, undefined, false, h0).text, /^最近一次使用时连不上（.+）：连接超时，请稍后重试。处理好后点「重新测试」。$/);
});
