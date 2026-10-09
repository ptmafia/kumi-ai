// 会话里 @ 点名 Agent 的前端（docs/superpowers/specs/2026-10-08-at-agent-design.md §2、§10.1）：
// 选择器 Agent 组的过滤与匹配、底栏「谁来回答」、@ 选择器两组与跨组键盘、转录的「@ Y」与署名、实时状态。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { agentGroup, mentionableAgents, readRecentMentions, rememberMention, responderOf } from "../src/features/conversation/mentionAgents.ts";
import { ReferencePickerView } from "../src/features/conversation/ReferencePicker.tsx";
import { ResponderControl, ResponderPicker } from "../src/features/conversation/Responder.tsx";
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

test("@ 选择器：上面「Agent」组、下面资产；序号跨组连续（键盘 ↑↓ 跨组移动）", () => {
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
  assert.deepEqual(order, ["Agent", "最近使用", "资产库"]);
  assert.match(html, /id="reference-picker-list-0"[\s\S]*?品牌审核[\s\S]*?>当前</);
  assert.match(html, /id="reference-picker-list-2"[^>]*aria-selected="true"[\s\S]*?落地页/, "第 3 项是资产里的第一项");
  assert.match(html, /id="reference-picker-list-3"[\s\S]*?数据\.csv/);
  // 没有可点名的 Agent：Agent 组不出现
  const plain = renderToStaticMarkup(h(ReferencePickerView, { inline: true, query: "", filter: "all", trail: [], recent: [], items: [], status: "ready", hasMore: false, activeIndex: 0, selectedIds: new Set<string>(), agents: [], onQuery: noop, onFilter: noop, onPick: noop, onEnter: noop, onBack: noop, onMore: noop, onHover: noop }));
  assert.doesNotMatch(plain, />Agent</);
});

test("底栏「谁来回答」：主 Agent 是可点开的按钮；点名后强调底色 + ×（读屏「改回由 X 回答」）；运行中不可点", () => {
  const base = { main: X, options: [Y, Z], recentIds: [], popularIds: [], onChange: noop, onOpen: noop, onClear: noop };
  const idle = renderToStaticMarkup(h(ResponderControl, { ...base, current: null }));
  assert.match(idle, /data-responder="main"/);
  assert.match(idle, /aria-label="谁来回答：投放助手（点击请其他 Agent 回答）"/);
  assert.match(idle, /title="这条消息由「投放助手」回答"/);
  const picked = renderToStaticMarkup(h(ResponderControl, { ...base, current: Y }));
  assert.match(picked, /data-responder="mentioned"[^>]*class="[^"]*bg-accent-soft/);
  assert.match(picked, /title="这条消息由「品牌审核」回答"/);
  assert.match(picked, /aria-label="改回由「投放助手」回答"[^>]*class="[^"]*size-6/, "× 命中区 24px");
  assert.match(picked, /data-responder-name="true" class="max-w-36 min-w-0 truncate"[^>]*>品牌审核/, "名字任何宽度都显示（截断），全名在悬停与读屏里");
  const locked = renderToStaticMarkup(h(ResponderControl, { ...base, current: Y, locked: "当前运行结束后再请其他 Agent 回答" }));
  assert.equal((locked.match(/disabled=""/g) ?? []).length, 2);
  assert.match(locked, /title="当前运行结束后再请其他 Agent 回答"/);
  // 没有可点名的其他 Agent：只读显示
  assert.match(renderToStaticMarkup(h(ResponderControl, { ...base, options: [], current: null })), /^<span data-agent-badge="true" title="这条消息由「投放助手」回答"/);
});

test("只列 Agent 的选择器：标题「谁来回答」，主 Agent 在最上面并标「当前」", () => {
  const html = renderToStaticMarkup(h(ResponderPicker, { main: X, current: null, options: [Y, Z], recentIds: [], popularIds: [], onChange: noop, onClose: noop }));
  assert.match(html, /data-responder-picker/);
  assert.match(html, /aria-label="谁来回答"/);
  assert.match(html, /responder-picker-list-0[\s\S]*?投放助手[\s\S]*?>当前<[\s\S]*?这个会话的 Agent/);
  assert.match(html, /品牌审核[\s\S]*?数据分析/);
});

test("输入框：给了 responder 就替代底栏的 agent；「+」菜单有「请其他 Agent 回答」", () => {
  const html = renderToStaticMarkup(
    h(Composer, { value: "", onChange: noop, placeholder: "给 品牌审核 发消息，@ 引用资产，/ 使用技能或模板", onSend: noop, onSteer: noop, onStop: noop, mode: "idle", agent: h("span", { "data-old": "" }), responder: { main: X, current: Y, options: [Y, Z], recentIds: [], popularIds: [], onChange: noop } }),
  );
  assert.match(html, /data-responder="mentioned"/);
  assert.doesNotMatch(html, /data-old/);
  assert.match(html, /placeholder="给 品牌审核 发消息/);
});

test("转录：用户气泡上方「@ Y」（看不到的灰色划线）；署名按运行的 Agent，被点名的悬停「由你点名回答」", () => {
  const bubble = renderToStaticMarkup(h(UserMessage, { text: "看看", createdAt: 1, mention: { name: "品牌审核", color: "teal" } }));
  assert.match(bubble, /data-user-mention[^>]*title="这条消息由「品牌审核」回答"[\s\S]*?@ 品牌审核/);
  const gone = renderToStaticMarkup(h(UserMessage, { text: "看看", createdAt: 1, mention: { name: "旧审核", gone: true } }));
  assert.match(gone, /title="「旧审核」已删除或你看不到"[\s\S]*?line-through/);
  assert.match(renderToStaticMarkup(h(AgentByline, { name: "品牌审核", mentioned: true })), /data-agent-byline="mentioned" title="由你点名回答"/);
  assert.doesNotMatch(renderToStaticMarkup(h(AgentByline, { name: "投放助手" })), /title=/);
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
