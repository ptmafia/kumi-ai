// 会话里 @ 点名 Agent 的前端（docs/superpowers/specs/2026-10-08-at-agent-design.md §2、§10.1）：
// 方案 A（2026-10-09）：选择器 Agent 组的过滤与匹配、@ 选择器「交给 Agent 回答」「资产」两组、输入框开头的「↪ Y」标记与上方一行、
// 底栏没有 Agent、↑ 取回连同点名、转录的 ↪ 标记与「点名」、页头「与 X」、实时状态。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { agentGroup, mentionableAgents, readRecentMentions, recallLast, rememberMention, responderOf } from "../src/features/conversation/mentionAgents.ts";
import { ReferencePickerView } from "../src/features/conversation/ReferencePicker.tsx";
import { MentionNote, MentionPicker, MentionToken } from "../src/features/conversation/Responder.tsx";
import { ConversationHeader } from "../src/features/conversation/ConversationHeader.tsx";
import { runBody } from "../src/features/conversation/references.ts";
import { Composer } from "../src/features/conversation/Composer.tsx";
import { UserMessage, AgentByline } from "../src/features/conversation/Messages.tsx";
import { initialLive, liveReducer } from "../src/features/conversation/runState.ts";
import { buildTurns } from "../src/features/conversation/model.ts";
import { withMention } from "../shared/mention.ts";
import { loadPinyin } from "../shared/match.ts";

const noop = () => {};
const agent = (id: string, name: string, data: Record<string, unknown> = {}, permission = "view") =>
  ({ id, kind: "agent", name, data: { status: "ready", color: "blue", description: `${name}的说明`, ...data }, permission }) as any;
const X = agent("ag_x", "投放助手");
const Y = agent("ag_y", "品牌审核", { color: "teal" });
const Z = agent("ag_z", "数据分析");
const D = agent("ag_d", "草稿助手", { status: "draft" });
const DE = agent("ag_de", "我的草稿", { status: "draft" }, "edit");
const B = agent("ag_b", "应用构建助手");
const resources = [X, Y, Z, D, DE, B, { id: "sk", kind: "skill", name: "s", data: {} } as any];

test("能点名哪些：不含主 Agent、构建助手、看得到但不能用的草稿；能编辑的草稿可以", () => {
  const list = mentionableAgents(resources, { mainAgentId: X.id, builderIds: [B.id] });
  assert.deepEqual(list.map((a) => a.id), [Y.id, Z.id, DE.id]);
});

test("Agent 组：没查询词时最近 @ 过的 + 团队常用，按名字补齐，最多 5 个；有查询词时客户端匹配（拼音）", async () => {
  await loadPinyin();
  const many = [Y, Z, DE, agent("a1", "甲"), agent("a2", "乙"), agent("a3", "丙"), agent("a4", "丁")];
  const g = agentGroup(many, { query: "", recentIds: [Z.id], popularIds: [Y.id, Z.id] });
  assert.deepEqual(g.slice(0, 2).map((a) => a.id), [Z.id, Y.id]);
  assert.equal(g.length, 5);
  assert.deepEqual(agentGroup(many, { query: "pinpai", recentIds: [], popularIds: [] }).map((a) => a.id), [Y.id], "拼音匹配「品牌审核」");
  assert.deepEqual(agentGroup(many, { query: "说明", recentIds: [], popularIds: [] }).length, 5, "描述也能搜到，最多 5 个");
  const mem = new Map<string, string>();
  const io = { read: (k: string) => mem.get(k) ?? null, write: (k: string, v: string) => void mem.set(k, v) };
  rememberMention("ws", Y.id, io);
  rememberMention("ws", Z.id, io);
  rememberMention("ws", Y.id, io);
  assert.deepEqual(readRecentMentions("ws", io), [Y.id, Z.id]);
});

test("@ 选择器：分「交给 Agent 回答」「资产」两组（最近使用与资产库并进「资产」）；行尾「点名」/「引用」；序号跨组连续", () => {
  const html = renderToStaticMarkup(
    h(ReferencePickerView, {
      inline: true,
      query: "",
      filter: "all",
      trail: [],
      recent: [{ id: "pg_1", kind: "page", name: "落地页" }],
      items: [{ id: "f_1", kind: "file", name: "数据.csv", description: "", updatedAt: 1, size: 10 }],
      status: "ready",
      hasMore: false,
      activeIndex: 2,
      selectedIds: new Set<string>(),
      agents: [Y, Z],
      currentAgentId: Y.id,
      onPickAgent: noop,
      onQuery: noop,
      onFilter: noop,
      onPick: noop,
      onEnter: noop,
      onBack: noop,
      onMore: noop,
      onHover: noop,
    }),
  );
  const order = [...html.matchAll(/role="presentation"[^>]*>([^<]+)</g)].map((m) => m[1]);
  assert.deepEqual(order, ["交给 Agent 回答", "资产"]);
  assert.match(html, />提及或引用</, "标题");
  assert.match(html, /id="reference-picker-list-0"[\s\S]*?品牌审核[\s\S]*?>当前<[\s\S]*?data-picker-action="mention"[^>]*>[\s\S]*?提及</);
  assert.match(html, /id="reference-picker-list-2"[^>]*aria-selected="true"[\s\S]*?落地页[\s\S]*?data-picker-action="reference"[^>]*>引用</, "第 3 项是资产里的第一项，行尾「引用」");
  assert.match(html, /id="reference-picker-list-3"[\s\S]*?数据\.csv/);
  assert.match(html, /Enter 提及 \/ 引用/);
  // 没有可点名的 Agent（首页、调试）：只有资产，组名照旧
  const plain = renderToStaticMarkup(h(ReferencePickerView, { inline: true, query: "", filter: "all", trail: [], recent: [{ id: "pg_1", kind: "page", name: "落地页" }], items: [], status: "ready", hasMore: false, activeIndex: 0, selectedIds: new Set<string>(), agents: [], onQuery: noop, onFilter: noop, onPick: noop, onEnter: noop, onBack: noop, onMore: noop, onHover: noop }));
  assert.doesNotMatch(plain, /交给 Agent 回答|点名/);
  assert.match(plain, />引用资产</);
});

test("点名标记「↪ Y ×」：浅品牌底色 + ↪、没有 ⌄；× 读屏「改回由 X 回答」、命中区 24px；运行中 × 不可点", () => {
  const html = renderToStaticMarkup(h(MentionToken, { agent: Y, main: X, onClear: noop }));
  assert.match(html, /^<span data-mention-token="true" role="group" aria-label="提及：品牌审核"[^>]*class="[^"]*bg-accent-soft[^"]*text-accent-ink/);
  assert.match(html, /lucide-corner-down-right/);
  assert.doesNotMatch(html, /lucide-chevron-down/);
  assert.match(html, /title="这条由「品牌审核」回答"[^>]*>品牌审核</, "名字截断，全名在悬停里");
  assert.match(html, /<button[^>]*aria-label="改回由「投放助手」回答"[^>]*class="[^"]*size-6/);
  const locked = renderToStaticMarkup(h(MentionToken, { agent: Y, main: X, onClear: noop, locked: "当前运行结束后再请其他 Agent 回答" }));
  assert.match(locked, /<button[^>]*disabled=""/);
});

test("「+」菜单的「请其他 Agent 回答」：只列能点名的（不含主 Agent），行尾「点名」；选了同样放进输入框开头", () => {
  const html = renderToStaticMarkup(h(MentionPicker, { main: X, current: null, options: [Y, Z], recentIds: [], popularIds: [], onChange: noop, onClose: noop }));
  assert.match(html, /data-mention-picker/);
  assert.match(html, /aria-label="请其他 Agent 回答"/);
  assert.match(html, />交给 Agent 回答</);
  assert.doesNotMatch(html, /投放助手/, "不列主 Agent");
  assert.match(html, /mention-picker-list-0[\s\S]*?品牌审核[\s\S]*?提及[\s\S]*?mention-picker-list-1[\s\S]*?数据分析/);
});

test("输入框上方一行：「这条由 Y 回答」（发送后自动改回，不说「接下来」）+ 按 Y 的设置的说明（窄屏收起）+「× 改回 X」", () => {
  const html = renderToStaticMarkup(h(MentionNote, { agent: Y, main: X, onClear: noop }));
  assert.match(html, /data-mention-note/);
  assert.match(html, /这条由 <b[^>]*>品牌审核<\/b> 回答/);
  assert.match(html, /hidden[^"]*@min-\[560px\]\/note:inline[^>]*> · 思考等级与确认方式按它的设置/);
  assert.match(html, /<button[^>]*aria-label="改回由「投放助手」回答"[\s\S]*?改回投放助手/);
});

test("输入框：底栏没有 Agent；点名后输入框开头是「↪ Y」标记、上方一行说明；没点名时都没有", () => {
  const base = { value: "", onChange: noop, placeholder: "给 品牌审核 发消息", onSend: noop, onSteer: noop, onStop: noop, mode: "idle" as const };
  const mention = { main: X, current: Y, options: [Y, Z], recentIds: [], popularIds: [], onChange: noop };
  const html = renderToStaticMarkup(h(Composer, { ...base, mention }));
  assert.doesNotMatch(html, /data-agent-badge|data-responder/);
  assert.match(html, /data-mention-note[\s\S]*data-composer-root[\s\S]*data-mention-token[\s\S]*<textarea/, "说明在输入框上方，标记在文字前面");
  assert.match(html, /placeholder="给 品牌审核 发消息"/);
  assert.match(html, /aria-live="polite"[^>]*>这条由「品牌审核」回答</, "读屏播报");
  const none = renderToStaticMarkup(h(Composer, { ...base, mention: { ...mention, current: null } }));
  assert.doesNotMatch(none, /data-mention-token|data-mention-note|data-agent-badge/);
});

test("取回上一条（↑）：最后一条用户消息的原文与点名；点名的 Agent 不能用了就只取原文", () => {
  const turns = [
    { user: { id: "u1", text: "写一版", mention: undefined } },
    { user: { id: "u2", text: "看看语气", mention: { id: Y.id, name: "品牌审核" } } },
    { user: undefined },
  ] as any;
  assert.deepEqual(recallLast(turns, [Y, Z]), { text: "看看语气", mentionId: Y.id });
  assert.deepEqual(recallLast(turns, [Z]), { text: "看看语气", mentionId: null });
  assert.deepEqual(recallLast([turns[0]], [Y]), { text: "写一版", mentionId: null });
  assert.equal(recallLast([], [Y]), null);
});

test("发给运行接口的请求体仍带 agentId（服务端的点名逻辑不变）", () => {
  assert.deepEqual(runBody("看看", { agentId: Y.id }), { input: "看看", agentId: Y.id });
  assert.deepEqual(runBody("看看", {}), { input: "看看" });
});

test("转录：用户气泡里同样的「↪ Y」标记（看不到的灰色划线）；被点名的署名后「点名」", () => {
  const bubble = renderToStaticMarkup(h(UserMessage, { text: "看看", createdAt: 1, mention: { name: "品牌审核", color: "teal" } }));
  assert.match(bubble, /data-content[^>]*>[\s\S]*?data-user-mention[^>]*title="这条由「品牌审核」回答"[\s\S]*?lucide-corner-down-right[\s\S]*?品牌审核<\/span><\/span>看看/, "标记在气泡里、文字前");
  assert.match(bubble, /data-user-mention[^>]*class="[^"]*bg-accent-soft/);
  const gone = renderToStaticMarkup(h(UserMessage, { text: "看看", createdAt: 1, mention: { name: "旧审核", gone: true } }));
  assert.match(gone, /title="「旧审核」已删除或你看不到"[\s\S]*?line-through/);
  const by = renderToStaticMarkup(h(AgentByline, { name: "品牌审核", mentioned: true }));
  assert.match(by, /data-agent-byline="mentioned"[\s\S]*?品牌审核<\/span><span data-mention-tag="true" title="由你提及回答"[^>]*>提及</);
  assert.doesNotMatch(renderToStaticMarkup(h(AgentByline, { name: "投放助手" })), /点名/);
});

test("页头：「{头像} 与 {名字}」，没有边框、没有 ⌄；悬停写明建好后不能更换；点开是小卡片", () => {
  const html = renderToStaticMarkup(
    h(ConversationHeader, { title: "双 11", session: { id: "s", agentId: X.id } as any, agent: X, data: { resources: [X] } as any, runs: [], turns: [], canEdit: true, onRename: async () => {}, menu: null }),
  );
  const ident = /<button[^>]*data-session-agent[^>]*>[\s\S]*?<\/button>/.exec(html)?.[0] ?? "";
  assert.ok(ident, "没有页头的 Agent");
  assert.match(ident, /title="投放助手\n这个会话的 Agent · 建好后不能更换"/);
  assert.match(ident, /aria-haspopup="dialog"/);
  assert.doesNotMatch(ident, /lucide-chevron-down/);
  assert.doesNotMatch(/^<button[^>]*>/.exec(ident)![0], /\bborder\b|border-border-strong|rounded-full/, "按钮本身没有边框、不是胶囊");
  assert.match(ident, />与<\/span>[\s\S]*?>投放助手</);
});

test("署名的来源：运行行里的 agentId（名字取快照，删了也能显示）→ 点名块 → 主 Agent", () => {
  const find = (id: string) => [X, Y].find((a) => a.id === id);
  assert.deepEqual(responderOf({ runAgent: { agentId: Y.id }, main: X, find }), { id: Y.id, name: "品牌审核", color: "teal", mentioned: true });
  assert.deepEqual(responderOf({ runAgent: { agentId: "ag_gone", agentName: "旧审核" }, main: X, find }), { id: "ag_gone", name: "旧审核", mentioned: true });
  assert.deepEqual(responderOf({ mention: { id: Y.id, name: "品牌审核" }, main: X, find }), { id: Y.id, name: "品牌审核", color: "teal", mentioned: true });
  assert.deepEqual(responderOf({ main: X, find }), { id: X.id, name: "投放助手", color: "blue", mentioned: false });
});

test("实时状态：发送时乐观显示点名；run_started 带 agentId 记下这次运行由谁回答；用户消息落库后点名来自点名块", () => {
  let s = initialLive([], null);
  s = liveReducer(s, { type: "sending", input: "看看", mention: { id: Y.id, name: "品牌审核" } });
  assert.deepEqual(s.pendingMention, { id: Y.id, name: "品牌审核" });
  assert.deepEqual(s.lastMention, { id: Y.id, name: "品牌审核" });
  s = liveReducer(s, { type: "sent", runId: "run_1", input: "看看" });
  assert.equal(s.runAgent?.agentId, Y.id, "还没收到 run_started 时先按点名显示署名");
  s = liveReducer(s, { type: "event", epoch: s.epoch, event: { id: 1, type: "run_started", data: { agentId: Y.id, agentName: "品牌审核", mentioned: true }, createdAt: 1 } as any });
  assert.deepEqual(s.runAgent, { runId: "run_1", agentId: Y.id, agentName: "品牌审核", mentioned: true });
  const turns = buildTurns({
    messages: [{ id: "u1", role: "user", content: withMention("看看", { id: Y.id, name: "品牌审核" }), data: {}, createdAt: 1, runId: "run_1" } as any],
    running: true,
    partial: "",
    tools: {},
    approvals: [],
    notices: [],
    error: null,
    errorKind: null,
    label: (n: string) => n,
  } as any);
  assert.equal(turns[0].user?.text, "看看", "点名块不显示在正文里");
  assert.deepEqual(turns[0].user?.mention, { id: Y.id, name: "品牌审核" });
  assert.equal(turns[0].runId, "run_1");
  const pending = buildTurns({ messages: [], running: false, partial: "", tools: {}, approvals: [], notices: [], error: null, errorKind: null, label: (n: string) => n, pendingUser: "再看看", pendingMention: { id: Y.id, name: "品牌审核" } } as any);
  assert.deepEqual(pending.at(-1)?.user?.mention, { id: Y.id, name: "品牌审核" });
});

test("浏览器的字典分块带上了点名的译文（src/lib/locale-*.ts 与 shared/i18n/locales/index.ts 的模块一致）", async () => {
  const { DICTS } = await import("../shared/i18n/locales/index.ts");
  for (const lang of ["en", "ja"] as const) {
    const client = (await import(`../src/lib/locale-${lang}.ts`)).default as Record<string, string>;
    const missing = Object.keys(DICTS[lang]).filter((k) => !(k in client));
    assert.deepEqual(missing.slice(0, 5), [], `${lang} 前端分块缺 ${missing.length} 条`);
  }
});

test("被点名 Agent 运行里的确认卡：来源写它（不是会话的主 Agent）", async () => {
  const { approvalOrigin } = await import("../src/features/conversation/ApprovalCard.tsx");
  const names = (id: string) => [X, Y].find((a) => a.id === id)?.name;
  assert.deepEqual(approvalOrigin({ agentId: Y.id, name: "发布到渠道" }, X.id, names), { source: "品牌审核", label: "发布到渠道" });
  assert.deepEqual(approvalOrigin({ agentId: X.id, name: "发布到渠道" }, X.id, names), { source: null, label: "发布到渠道" });
});
