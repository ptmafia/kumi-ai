/**
 * K-13：用户没连接个人账号时，会话里集成动作失败要挂「需要连接」卡片（去连接；连接后重试这一步）；
 * K-12：集成卡片 / 集成详情的「绑定到 Agent…」（只有有编辑权限的 Agent 可选，已绑定的标出来）。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createLabeler } from "../src/features/conversation/labels.ts";
import { buildTurns, connectionNeeds, notConnectedKind } from "../src/features/conversation/model.ts";
import { NeedsConnectionCard } from "../src/features/conversation/IntegrationCard.tsx";
import { bindOptions, bindPayload, boundToast } from "../src/features/connections/integrations/bind.ts";
import type { ChatMessage } from "../shared/types";

const integ = {
  id: "integration_0000000000000000000000000089abcdef",
  kind: "integration",
  name: "Google Sheets",
  data: { slug: "gsheets", status: "ready", actions: [{ name: "read_values", title: "读取单元格" }] },
} as any;
const label = createLabeler([integ]);
const tool = "int_89abcdef_read_values";

let seq = 0;
const msg = (role: string, data: any, content = ""): ChatMessage => ({ id: `m${++seq}`, role, content, data: { role, ...data }, runId: "", createdAt: data.timestamp ?? 0 }) as any;
const user = (text: string, ts: number) => msg("user", { content: [{ type: "text", text }], timestamp: ts }, text);
const call = (id: string, name: string, args: any, ts: number) => msg("assistant", { content: [{ type: "toolCall", id, name, arguments: args }], stopReason: "toolUse", usage: { totalTokens: 0 }, timestamp: ts });
const result = (id: string, name: string, text: string, ts: number, isError = false) => msg("toolResult", { toolCallId: id, toolName: name, content: [{ type: "text", text }], isError, timestamp: ts });
const empty = { running: false, partial: "", tools: {}, approvals: [], notices: [], error: null, label };

// 与 server/engine/tools.ts 里集成动作工具的报错一字不差（服务端写给模型的是中文源文案）
const NOT_CONNECTED = "还没有连接「Google Sheets」：请让用户到「连接与能力 → 系统集成」里连接「Google Sheets」，然后再试";
const REAUTH = "「Google Sheets」的授权已失效：请让用户到「连接与能力 → 系统集成」里重新连接「Google Sheets」，然后再试";

test("notConnectedKind：认出「还没有连接」与「授权已失效」，其余错误不算", () => {
  assert.equal(notConnectedKind(NOT_CONNECTED), "connect");
  assert.equal(notConnectedKind(REAUTH), "reauth");
  assert.equal(notConnectedKind("「Google Sheets」返回了 HTTP 500：boom"), null);
  assert.equal(notConnectedKind(undefined), null);
});

test("labels：系统集成动作带上集成 id 与名称", () => {
  assert.deepEqual(label(tool, {}).integration, { id: integ.id, name: "Google Sheets" });
  assert.equal(label("bash", {}).integration, undefined);
});

test("buildTurns + connectionNeeds：集成动作因为没连接失败——每轮按集成去重给一张「需要连接」卡片", () => {
  const messages = [
    user("读一下表格", 1),
    call("c1", tool, { range: "A1:B2" }, 2),
    result("c1", tool, NOT_CONNECTED, 3, true),
    call("c2", tool, { range: "A1:B3" }, 4),
    result("c2", tool, NOT_CONNECTED, 5, true),
    call("c3", "bash", { command: "ls" }, 6),
    result("c3", "bash", "还没有连接「X」", 7, true),
  ];
  const turn = buildTurns({ ...empty, messages })[0];
  const steps = (turn.items[0] as any).steps;
  assert.equal(steps[0].needsConnection, "connect");
  assert.equal(steps[2].needsConnection, undefined, "不是集成动作的步骤不挂");
  assert.deepEqual(connectionNeeds(turn), [{ stepId: "c1", integration: { id: integ.id, name: "Google Sheets" }, kind: "connect" }]);
});

test("connectionNeeds：后面同一集成又调用成功了，就不再提示", () => {
  const messages = [user("读", 1), call("c1", tool, {}, 2), result("c1", tool, REAUTH, 3, true), call("c2", tool, {}, 4), result("c2", tool, "{}", 5)];
  assert.deepEqual(connectionNeeds(buildTurns({ ...empty, messages })[0]), []);
});

test("NeedsConnectionCard：没连接时「去连接」是主按钮；连接后可以「重试这一步」，不能重试时提示重新发送", () => {
  const props = { integration: { id: integ.id, name: "Google Sheets" }, kind: "connect" as const };
  const before = renderToStaticMarkup(h(NeedsConnectionCard, { ...props, initialConnected: false, onRetry: () => {} }));
  assert.match(before, /需要连接「Google Sheets」/);
  assert.match(before, /去连接/);
  assert.doesNotMatch(before, /重试这一步/);
  const after = renderToStaticMarkup(h(NeedsConnectionCard, { ...props, initialConnected: true, onRetry: () => {} }));
  assert.match(after, /已连接/);
  assert.match(after, /重试这一步/);
  const noRetry = renderToStaticMarkup(h(NeedsConnectionCard, { ...props, initialConnected: true }));
  assert.match(noRetry, /已连接，重新发送消息就能继续/);
  const reauth = renderToStaticMarkup(h(NeedsConnectionCard, { ...props, kind: "reauth", initialConnected: false }));
  assert.match(reauth, /「Google Sheets」的授权已失效/);
  assert.match(reauth, /重新连接/);
});

const agent = (id: string, name: string, permission: string, integrationIds: string[] = []) => ({ id, kind: "agent", name, permission, data: { integrationIds } }) as any;

test("bindOptions：只列 Agent；有编辑权限的才能选；已绑定的标出来；绑满 10 个的不能再选", () => {
  const full = Array.from({ length: 10 }, (_, i) => `integration_x${i}`);
  const opts = bindOptions(
    [agent("a1", "周报助手", "edit"), agent("a2", "投放助手", "view"), agent("a3", "客服助手", "manage", [integ.id]), agent("a4", "满的", "manage", full), integ],
    integ.id,
  );
  assert.deepEqual(
    opts.map((o) => [o.id, o.selectable, o.bound, o.reason ?? null]),
    [
      ["a1", true, false, null],
      ["a2", false, false, "没有编辑权限"],
      ["a3", false, true, "已绑定"],
      ["a4", false, false, "已绑定 10 个系统集成，达到上限"],
    ],
  );
});

test("bindPayload：在最新的配置上追加集成，其余不动；已绑定时返回 null", () => {
  const latest = { id: "a1", kind: "agent", name: "周报助手", data: { prompt: "p", integrationIds: ["integration_other"] } } as any;
  assert.deepEqual(bindPayload(latest, integ.id), { kind: "agent", name: "周报助手", data: { prompt: "p", integrationIds: ["integration_other", integ.id] } });
  assert.equal(bindPayload({ ...latest, data: { integrationIds: [integ.id] } }, integ.id), null);
  assert.equal(boundToast(["周报助手"]), "已绑定到「周报助手」");
  assert.equal(boundToast(["周报助手", "客服助手"]), "已绑定到 2 个 Agent：周报助手、客服助手");
});
