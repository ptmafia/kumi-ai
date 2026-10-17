// 第三轮真实模型走查（/tmp/kumi-real-model-walk/r3-*）的前端修正：
//   1. 点名的名字窄屏也显示开头（截断、悬停看全名、有最小宽度；方案 A 后在输入框开头的「↪ Y」标记里）；
//   2. 点名选择器里当前点名的 Agent 标「当前」（不是「回答中」，空闲时读起来像正在运行）；
//   4. 表格里每行都空的列不显示；
//   5. 字段标题已经以「（可选）」「(optional)」「（任意）」结尾时不再加一个；
//   7. @ 选择器的类型筛选有「Agent」；
//   8. 回复下面的操作行不换行：窄屏横向滚动、边缘淡出（scroll-fade-x）。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MentionPicker, MentionToken } from "../src/features/conversation/Responder.tsx";
import { AgentOption, ReferencePickerView } from "../src/features/conversation/ReferencePicker.tsx";
import { AssistantText } from "../src/features/conversation/Messages.tsx";
import { SchemaForm } from "../src/components/SchemaForm.tsx";
import { shownColumns } from "../src/features/cards/bodies/Table.tsx";
import { translate } from "../shared/i18n/index.ts";

const noop = () => {};
const agent = (id: string, name: string) => ({ id, kind: "agent", name, data: { status: "ready", color: "blue", description: `${name}的说明` }, permission: "view" }) as any;
const X = agent("ag_x", "走查 3 · 交互卡片");
const Y = agent("ag_y", "走查 3 · 计算器助手");

test("1. 点名标记（2026-10-09 方案 A 取代底栏「谁来回答」）：任何宽度都显示名字（截断），名字长时有最小宽度，悬停看全名", () => {
  const html = renderToStaticMarkup(h(MentionToken, { agent: Y, main: X, onClear: noop }));
  const name = /<span data-mention-name="true"[^>]*>([^<]*)<\/span>/.exec(html);
  assert.ok(name, html);
  assert.doesNotMatch(name[0], /\bhidden\b/, "窄屏不藏名字");
  assert.match(name[0], /truncate/);
  assert.match(name[0], /min-width:3em/, "长名字至少留出开头几个字");
  assert.match(name[0], /title="这条由「走查 3 · 计算器助手」回答"/, "悬停看全名");
  // 短名字不加最小宽度（不留空白）
  assert.doesNotMatch(renderToStaticMarkup(h(MentionToken, { agent: agent("ag_s", "小A"), main: X, onClear: noop })), /min-width/);
});

test("2. 当前点名的 Agent 标「当前」（三种语言），不再是「回答中」", () => {
  const picker = renderToStaticMarkup(h(MentionPicker, { main: X, current: Y, options: [Y], recentIds: [], popularIds: [], onChange: noop, onClose: noop }));
  assert.match(picker, /mention-picker-list-0[\s\S]*?走查 3 · 计算器助手[\s\S]*?>当前</);
  assert.doesNotMatch(picker, /回答中/);
  const opt = renderToStaticMarkup(h(AgentOption, { id: "o", agent: Y, active: false, current: true, onPick: noop, onHover: noop }));
  assert.match(opt, />当前</);
  assert.equal(translate("en", "当前"), "Current");
  assert.equal(translate("ja", "当前"), "現在");
});

test("4. 表格：每行都空的列不显示；没有行时照常显示表头", () => {
  const cols = [
    { key: "channel", label: "渠道", type: "text" },
    { key: "spend", label: "花费", type: "number" },
    { key: "cpa", label: "CPA", type: "currency" },
  ] as any;
  assert.deepEqual(shownColumns(cols, [{ channel: "Meta", spend: 52000, cpa: null }, { channel: "Google", spend: 0 }]).map((c) => c.key), ["channel", "spend"]);
  assert.deepEqual(shownColumns(cols, []).map((c) => c.key), ["channel", "spend", "cpa"]);
  // 所有列都空：不藏（避免整张表没有列）
  assert.deepEqual(shownColumns(cols, [{}]).map((c) => c.key), ["channel", "spend", "cpa"]);
});

test("5. 「可选」只看 required（审计 #110，语言无关设计 WP20）：非必填字段各标一个，必填的标 *；不按标题文字认（工具说明让模型别在 title 里写）", async () => {
  const schema = { type: "object", required: ["target"], properties: { words: { type: "string", title: "禁用词 / 品牌要求" }, target: { type: "string", title: "目标人群" }, brand: { type: "string", title: "Marca" } } } as any;
  const html = renderToStaticMarkup(h(SchemaForm, { schema, value: {}, onChange: noop, idPrefix: "f" }));
  assert.equal(html.split("（可选）").length - 1, 2, "两个非必填字段各一个");
  assert.match(html, /禁用词 \/ 品牌要求<\/span><span[^>]*>（可选）/);
  assert.match(html, /目标人群<\/span><span[^>]*>\*/);
  const { readFileSync } = await import("node:fs");
  const askUser = readFileSync(new URL("../server/engine/cards/ask-user.ts", import.meta.url), "utf8");
  assert.match(askUser, /title 里不要写「可选」/, "ask_user 的工具说明让模型不在 title 里写「可选」");
});

test("7. @ 选择器：有能点名的 Agent 时类型筛选有「Agent」；选了它只列 Agent，不列资产", () => {
  const props = { inline: true, query: "", trail: [], recent: [{ id: "pg_1", kind: "page", name: "落地页" }], items: [{ id: "f_1", kind: "file", name: "数据.csv", description: "很长的说明", updatedAt: 1, size: 10 }], status: "ready", hasMore: false, activeIndex: 0, selectedIds: new Set<string>(), agents: [Y], currentAgentId: null, onPickAgent: noop, onQuery: noop, onFilter: noop, onPick: noop, onEnter: noop, onBack: noop, onMore: noop, onHover: noop } as any;
  const all = renderToStaticMarkup(h(ReferencePickerView, { ...props, filter: "all" }));
  const tabs = [...all.matchAll(/aria-pressed="(?:true|false)"[^>]*>([^<]+)</g)].map((m) => m[1]);
  assert.deepEqual(tabs, ["全部", "Agent", "页面", "文件", "消息", "数据表", "目录"]);
  const only = renderToStaticMarkup(h(ReferencePickerView, { ...props, filter: "agent" }));
  assert.match(only, /走查 3 · 计算器助手/);
  assert.doesNotMatch(only, /数据\.csv|落地页|资产库/);
  // 没有能点名的 Agent：不出「Agent」筛选
  const plain = renderToStaticMarkup(h(ReferencePickerView, { ...props, agents: [], filter: "all" }));
  assert.doesNotMatch(plain, /aria-pressed="false"[^>]*>Agent</);
  // 资产行：说明被截断时悬停看全文（行上有完整的名字 + 说明）
  assert.match(all, /title="数据\.csv\n[^"]*很长的说明"/);
});

test("8. 回复下面的操作行：不换行、横向滚动、边缘淡出", () => {
  const html = renderToStaticMarkup(h(AssistantText, { markdown: "好", streaming: false, tokens: 4700, createdAt: 1, showTokens: true, onSave: noop, onRegenerate: noop, onAddToEvalSet: noop }));
  const row = /<div data-message-actions="true" class="([^"]*)"/.exec(html);
  assert.ok(row, html);
  for (const c of ["flex-nowrap", "overflow-x-auto", "scroll-fade-x"]) assert.ok(row[1].split(" ").includes(c), c);
  assert.doesNotMatch(row[1], /flex-wrap(?!-)/);
});
