/**
 * 会话里 @ 资产的前端：输入框里的 @ 识别、引用标签与提示、资产选择（类型筛选、最近使用、目录浏览、键盘）、发送载荷、
 * 历史消息里的引用标签（刷新后也在；删除 / 无权的显示为灰色）、页头「本会话引用」、步骤的人话名。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { addReference, mentionAt, pickerPath, readRecentRefs, referenceStepName, rememberRefs, removeMention, runBody } from "../src/features/conversation/references.ts";
import { pickerKeyAction, ReferencePickerView } from "../src/features/conversation/ReferencePicker.tsx";
import { Composer } from "../src/features/conversation/Composer.tsx";
import { UserMessage } from "../src/features/conversation/Messages.tsx";
import { ReferenceScopeButton } from "../src/features/conversation/ReferenceScope.tsx";
import { buildTurns } from "../src/features/conversation/model.ts";
import { createLabeler } from "../src/features/conversation/labels.ts";
import { liveReducer, initialLive } from "../src/features/conversation/runState.ts";
import type { ChatMessage } from "../shared/types";

test("mentionAt：@ 在开头或空白后、到光标为止没有空白时是提及；邮箱、已经打完空格的不算", () => {
  assert.deepEqual(mentionAt("@", 1), { start: 0, query: "" });
  assert.deepEqual(mentionAt("帮我看看 @Q3投放", 10), { start: 5, query: "Q3投放" });
  assert.equal(mentionAt("me@example.com", 14), null);
  assert.equal(mentionAt("@Q3 后面", 7), null);
  assert.deepEqual(mentionAt("第一行\n@报", 6), { start: 4, query: "报" });
});

test("removeMention：选中后去掉「@查询词」，光标回到 @ 的位置", () => {
  assert.deepEqual(removeMention("帮我看看 @Q3 的结论", { start: 5, query: "Q3" }), { value: "帮我看看  的结论", caret: 5 });
});

test("addReference：不重复，最多 10 项并给出原因", () => {
  const a = { id: "artifact_a", kind: "page" as const, name: "A" };
  assert.deepEqual(addReference([a], a).list, [a]);
  const ten = Array.from({ length: 10 }, (_, i) => ({ id: "artifact_" + i, kind: "page" as const, name: String(i) }));
  const r = addReference(ten, { id: "artifact_x", kind: "file", name: "x" });
  assert.equal(r.list.length, 10);
  assert.match(r.error!, /最多引用 10 项/);
});

test("pickerPath：复用资产库的分页接口——没有搜索词时浏览目录（只列能引用的类型），有搜索词时在全部内容里搜，按类型筛选", () => {
  assert.equal(pickerPath({ q: "", filter: "all" }), "/assets?kind=page%2Cfile%2Cmessage%2Ctable%2Cfolder&limit=30");
  assert.equal(pickerPath({ q: "", filter: "all", folderId: "folder_1" }), "/assets?kind=page%2Cfile%2Cmessage%2Ctable%2Cfolder&parentId=folder_1&limit=30");
  assert.equal(pickerPath({ q: "", filter: "page", folderId: "folder_1", cursor: "c1" }), "/assets?kind=folder%2Cpage&parentId=folder_1&limit=30&cursor=c1");
  assert.equal(pickerPath({ q: " 复盘 ", filter: "all" }), "/assets?kind=page%2Cfile%2Cmessage%2Ctable%2Cfolder&q=%E5%A4%8D%E7%9B%98&limit=30");
  assert.equal(pickerPath({ q: "复盘", filter: "file", folderId: "folder_1" }), "/assets?kind=file&q=%E5%A4%8D%E7%9B%98&limit=30");
});

test("最近使用：发送后记下（最新的在前、去重、最多 6 项），按工作空间分开", () => {
  const mem = new Map<string, string>();
  const io = { read: (k: string) => mem.get(k) ?? null, write: (k: string, v: string) => void mem.set(k, v) };
  rememberRefs("ws1", [{ id: "a", kind: "page", name: "A" }], io);
  rememberRefs("ws1", [{ id: "b", kind: "folder", name: "B" }, { id: "a", kind: "page", name: "A" }], io);
  assert.deepEqual(readRecentRefs("ws1", io).map((r) => r.id), ["b", "a"]);
  assert.deepEqual(readRecentRefs("ws2", io), []);
});

test("发送载荷：消息带上引用的资产 id（与附件的 upload id 并列）", () => {
  assert.deepEqual(runBody("总结一下", { references: [{ id: "artifact_a" }, { id: "folder_b" }] }), { input: "总结一下", references: ["artifact_a", "folder_b"] });
  assert.deepEqual(runBody("hi", { attachments: [{ id: "up_1" }], references: [] }), { input: "hi", attachments: ["up_1"] });
  assert.deepEqual(runBody("hi"), { input: "hi" });
  // / 与 @ 同用：技能或模板命令也能带引用、附件；推理深度只在改过时带上
  assert.deepEqual(runBody({ skill: "ad-copy", input: "写三条" }, { references: [{ id: "artifact_a" }], reasoningLevel: "high" }), { skill: "ad-copy", input: "写三条", references: ["artifact_a"], reasoningLevel: "high" });
  assert.deepEqual(runBody({ template: "weekly", args: ["销售部"] }, { attachments: [{ id: "up_1" }], reasoningLevel: null }), { template: "weekly", args: ["销售部"], attachments: ["up_1"] });
});

test("键盘：↑↓ 换项、Enter / Tab 选中、→ 进目录、← 回上一级、Esc 关闭", () => {
  assert.equal(pickerKeyAction("ArrowDown"), "down");
  assert.equal(pickerKeyAction("ArrowUp"), "up");
  assert.equal(pickerKeyAction("Enter"), "pick");
  assert.equal(pickerKeyAction("Tab"), "pick");
  assert.equal(pickerKeyAction("ArrowRight", { activeIsFolder: true }), "enter");
  assert.equal(pickerKeyAction("ArrowRight", { activeIsFolder: false }), null);
  assert.equal(pickerKeyAction("ArrowLeft", { inFolder: true }), "back");
  assert.equal(pickerKeyAction("ArrowLeft", { inFolder: false }), null);
  assert.equal(pickerKeyAction("Escape"), "close");
  assert.equal(pickerKeyAction("a"), null);
});

const noop = () => {};
const view = (over: any = {}) =>
  renderToStaticMarkup(
    h(ReferencePickerView, {
      inline: false,
      query: "",
      filter: "all",
      trail: [],
      recent: [],
      items: [],
      status: "ready",
      hasMore: false,
      activeIndex: 0,
      selectedIds: new Set<string>(),
      onQuery: noop,
      onFilter: noop,
      onPick: noop,
      onEnter: noop,
      onBack: noop,
      onMore: noop,
      onHover: noop,
      ...over,
    }),
  );

test("资产选择：搜索框、类型筛选、最近使用、目录可以选也可以进去浏览；当前项 aria-selected；已经引用的标出", () => {
  const html = view({
    recent: [{ id: "artifact_r", kind: "page", name: "上周的复盘" }],
    items: [
      { id: "folder_1", kind: "folder", name: "市场资料", description: "", updatedAt: 0, size: 0 },
      { id: "artifact_p", kind: "page", name: "Q3 投放复盘", description: "第三季度", updatedAt: 0, size: 1200 },
    ],
    activeIndex: 1,
    selectedIds: new Set(["artifact_p"]),
  });
  assert.match(html, /role="combobox"|placeholder="搜索资产/);
  for (const label of ["全部", "页面", "文件", "消息", "目录"]) assert.match(html, new RegExp(`>${label}<`));
  assert.match(html, /最近使用/);
  assert.match(html, /上周的复盘/);
  assert.match(html, /aria-label="进入目录 市场资料"/);
  assert.match(html, /role="option"[^>]*aria-selected="true"[^>]*>[\s\S]*?Q3 投放复盘/);
  assert.match(html, /已引用/);
});

test("资产选择：@ 唤起时不显示搜索框（查询词就是 @ 后面的字）；目录里显示面包屑与返回；没有结果时说明", () => {
  const inline = view({ inline: true, query: "复盘", trail: [{ id: "folder_1", name: "市场资料" }], items: [], status: "ready" });
  assert.doesNotMatch(inline, /placeholder="搜索资产/);
  assert.match(inline, /市场资料/);
  assert.match(inline, /aria-label="返回上一级"/);
  assert.match(inline, /没有找到能引用的内容/);
});

const render = (props: any) => renderToStaticMarkup(h(Composer, { value: "", onChange: noop, placeholder: "回复…", onSend: noop, onSteer: noop, onStop: noop, mode: "idle", ...props }));

test("Composer：「+」菜单里有「引用资产」（也可以输入 @）；引用标签（类型图标 + 名字、可移除）显示在输入框上方，并提示引用的内容会写进会话", () => {
  const html = render({
    value: "总结一下",
    onAddReference: noop,
    onRemoveReference: noop,
    references: [
      { id: "artifact_p", kind: "page", name: "Q3 投放复盘" },
      { id: "folder_1", kind: "folder", name: "市场资料" },
    ],
  });
  assert.match(html, /aria-label="添加附件、引用资产、使用技能或模板"/);
  assert.match(html, /aria-label="引用的资产"/);
  assert.match(html, /Q3 投放复盘/);
  assert.match(html, /aria-label="移除引用 市场资料"/);
  assert.match(html, /引用的内容会写进这次会话，能看到会话的人也能看到/);
  assert.ok(html.indexOf("引用的资产") < html.indexOf("<textarea"), "标签在输入框上方");
  // 没有引用时不显示提示
  assert.doesNotMatch(render({ onAddReference: noop }), /引用的内容会写进这次会话/);
});

test("Composer：发送失败后看不到的引用标红并说明", () => {
  const html = render({ onAddReference: noop, onRemoveReference: noop, references: [{ id: "artifact_x", kind: "page", name: "已删除的页面" }], unavailableReferences: new Set(["artifact_x"]) });
  assert.match(html, /data-reference-unavailable="true"/);
  assert.match(html, /已删除或你没有查看权限/);
});

let seq = 0;
const msg = (role: string, content: string): ChatMessage => ({ id: `m${++seq}`, role, content, data: { role, content: [{ type: "text", text: content }], timestamp: 0 }, runId: "", createdAt: 0 });
const label = createLabeler([]);
const empty = { running: false, partial: "", tools: {}, approvals: [], notices: [], error: null, label };

test("历史消息：引用块解析成用户消息上的引用标签，正文里不显示引用块（刷新后也在）；发送中乐观显示", () => {
  const content = `总结一下\n\n<references>\n（说明）\n<ref id="artifact_p" kind="page" name="Q3 投放复盘" updated="2026-10-08" size="10">\n# Q3\n</ref>\n<ref id="folder_1" kind="folder" name="市场资料" updated="2026-10-08">\n目录…\n</ref>\n</references>`;
  const turns = buildTurns({ ...empty, messages: [msg("user", content)] });
  assert.equal(turns[0].user!.text, "总结一下");
  assert.deepEqual(turns[0].user!.references, [
    { id: "artifact_p", kind: "page", name: "Q3 投放复盘" },
    { id: "folder_1", kind: "folder", name: "市场资料" },
  ]);
  const pending = buildTurns({ ...empty, messages: [], pendingUser: "看看", pendingReferences: [{ id: "artifact_p", kind: "page", name: "Q3 投放复盘" }] } as any);
  assert.deepEqual(pending[0].user!.references, [{ id: "artifact_p", kind: "page", name: "Q3 投放复盘" }]);
  // 发送 → 落库后不再重复显示
  let s = liveReducer(initialLive([], null), { type: "sending", input: "总结一下", references: [{ id: "artifact_p", kind: "page", name: "Q3 投放复盘" }] } as any);
  assert.equal(s.pendingReferences?.length, 1);
  s = liveReducer(s, { type: "messages", messages: [msg("user", content)] });
  assert.equal(s.pendingUser, null);
  assert.equal(s.pendingReferences, null);
});

test("UserMessage：引用标签可以点开；已删除 / 无权的显示为不可打开的灰色标签", () => {
  const html = renderToStaticMarkup(
    h(UserMessage, {
      text: "总结一下",
      createdAt: 0,
      references: [
        { id: "artifact_p", kind: "page", name: "Q3 投放复盘" },
        { id: "artifact_gone", kind: "page", name: "旧页面" },
      ],
      referenceAvailable: (id: string) => id !== "artifact_gone",
      onOpenReference: noop,
    }),
  );
  assert.match(html, /aria-label="打开 Q3 投放复盘"/);
  assert.match(html, /<button[^>]*disabled=""[^>]*title="已删除或你没有查看权限"[^>]*>[\s\S]*?旧页面|title="已删除或你没有查看权限"[^>]*disabled=""/);
});

test("页头「本会话引用」：显示数量；列表里能打开、能从范围里移除（之后的轮次不再能读）", () => {
  const html = renderToStaticMarkup(
    h(ReferenceScopeButton, {
      items: [
        { id: "artifact_p", kind: "page", name: "Q3 投放复盘", available: true, addedAt: 0 },
        { id: "artifact_gone", kind: "page", name: "旧页面", available: false, addedAt: 0 },
      ],
      onOpen: noop,
      onRemove: noop,
      defaultOpen: true,
    }),
  );
  assert.match(html, /aria-label="本会话引用（2）"/);
  assert.match(html, /Q3 投放复盘/);
  assert.match(html, /aria-label="从引用范围移除 Q3 投放复盘"/);
  assert.match(html, /移除后之后的轮次不再能读取，已经写进会话的内容不变/);
  assert.equal(renderToStaticMarkup(h(ReferenceScopeButton, { items: [], onOpen: noop })), "");
});

test("步骤的人话名：读取「名字」；在引用范围里搜索「词」：n 个结果；参数摘要不显示内部 id", () => {
  assert.equal(referenceStepName("read_reference", { id: "artifact_p" }, JSON.stringify({ id: "artifact_p", name: "Q3 投放复盘", content: "x" })), "读取「Q3 投放复盘」");
  assert.equal(referenceStepName("read_reference", { id: "artifact_p", offset: 32768 }, JSON.stringify({ name: "Q3 投放复盘" })), "读取「Q3 投放复盘」（续）");
  assert.equal(referenceStepName("read_reference", { id: "artifact_p" }, undefined, new Map([["artifact_p", "Q3 投放复盘"]])), "读取「Q3 投放复盘」");
  assert.equal(referenceStepName("read_reference", { id: "x" }, undefined), "读取资产");
  assert.equal(referenceStepName("search_references", { query: "转化率" }, JSON.stringify({ query: "转化率", total: 3, results: [] })), "在引用范围里搜索「转化率」：3 个结果");
  assert.equal(referenceStepName("search_references", { query: "转化率" }, undefined), "在引用范围里搜索「转化率」");
  const turns = buildTurns({
    ...empty,
    messages: [
      msg("user", "看看"),
      { id: "a1", role: "assistant", content: "", data: { role: "assistant", content: [{ type: "toolCall", id: "c1", name: "search_references", arguments: { query: "转化率" } }], stopReason: "toolUse", usage: { totalTokens: 0 }, timestamp: 1 }, runId: "", createdAt: 1 },
      { id: "r1", role: "toolResult", content: "", data: { role: "toolResult", toolCallId: "c1", toolName: "search_references", content: [{ type: "text", text: JSON.stringify({ query: "转化率", total: 3, results: [] }) }], isError: false, timestamp: 2 }, runId: "", createdAt: 2 },
    ],
  });
  const step = (turns[0].items.find((i) => i.type === "steps") as any).steps[0];
  assert.equal(step.name, "在引用范围里搜索「转化率」：3 个结果");
  assert.equal(step.kindLabel, "引用");
  assert.equal(step.argsSummary, "");
});

test("搜索资产 / 读取资产的步骤：名字写搜了什么、读了哪一项；展开后有能点开的资产链接（对话打开会话，其余打开资产详情）", async () => {
  const { StepRow } = await import("../src/features/conversation/Steps.tsx");
  const { stepAssets, stepAssetHref } = await import("../src/features/conversation/references.ts");
  const { stepSummary } = await import("../src/features/conversation/stepSummary.ts");
  const result = JSON.stringify({ query: "双 11 复盘", total: 2, results: [{ id: "artifact_p", kind: "page", name: "双 11 复盘" }, { id: "sess_1", kind: "conversation", name: "预算讨论" }], nextCursor: null });
  assert.equal(referenceStepName("search_assets", { query: "双 11 复盘" }, result), "搜索资产「双 11 复盘」：2 个结果");
  assert.equal(referenceStepName("search_assets", { query: "双 11 复盘" }, undefined), "搜索资产「双 11 复盘」");
  assert.equal(referenceStepName("search_assets", { query: "" }, undefined), "列出最近的资产");
  assert.equal(stepSummary({ name: "x", status: "done", toolName: "search_assets", result: JSON.stringify({ query: "预算", total: 0, results: [] }) }), "没有找到「预算」");
  assert.deepEqual(stepAssets("search_assets", result).map((a) => stepAssetHref(a)), ["#/assets/artifact_p", "#/c/sess_1"]);
  assert.deepEqual(stepAssets("read_reference", JSON.stringify({ id: "artifact_p", kind: "page", name: "双 11 复盘", content: "x" })), [{ id: "artifact_p", kind: "page", name: "双 11 复盘" }]);
  assert.deepEqual(stepAssets("read_reference", "不是 JSON"), []);
  const labeler = createLabeler([]);
  const info = labeler("search_assets", { query: "双 11 复盘" });
  assert.equal(info.kindLabel, "资产");
  assert.equal(labeler("read_reference", { id: "x" }).name, "读取资产");
  const html = renderToStaticMarkup(
    h(StepRow, { step: { id: "s1", kind: "reference", kindLabel: "资产", name: "读取「双 11 复盘」", toolName: "read_reference", args: { id: "artifact_p" }, argsSummary: "", result: JSON.stringify({ id: "artifact_p", kind: "page", name: "双 11 复盘", offset: 0, length: 10, content: "预算 120 万" }), status: "done", children: [] }, defaultOpen: true }),
  );
  assert.match(html, /data-step-assets/);
  // 链接文字放在里面的 span 上截断，链接本身不裁内容（命中区的伪元素不被裁掉，界面扫描 I7）
  assert.match(html, /href="#\/assets\/artifact_p"[^>]*><span class="min-w-0 truncate">双 11 复盘<\/span><\/a>/);
});

test("首页也能 @：引用随第一条输入放进 outbox，会话页取出后一起发送（取一次就没了）", async () => {
  const { setOutbox, takeOutbox, takeOutboxReferences } = await import("../src/features/conversation/outbox.ts");
  setOutbox("s_home", "总结一下", [{ id: "artifact_p", kind: "page", name: "Q3 投放复盘" }]);
  assert.deepEqual(takeOutboxReferences("s_home"), [{ id: "artifact_p", kind: "page", name: "Q3 投放复盘" }]);
  assert.equal(takeOutbox("s_home"), "总结一下");
  assert.equal(takeOutboxReferences("s_home"), null);
  setOutbox("s_home2", "hi");
  assert.equal(takeOutboxReferences("s_home2"), null);
});

test("步骤摘要（stepSummary）：引用工具写读到了什么、搜到了什么，不写「成功」", async () => {
  const { stepSummary } = await import("../src/features/conversation/stepSummary.ts");
  const read = (result: object) => stepSummary({ name: "读取「Q3 投放复盘」", status: "done", toolName: "read_reference", result: JSON.stringify(result) });
  assert.equal(read({ name: "Q3 投放复盘", offset: 0, length: 40000, content: "x".repeat(32768), nextOffset: 32768 }), "读取「Q3 投放复盘」：第 1–32768 字，共 40000 字，还有后续");
  assert.equal(read({ name: "Q3 投放复盘", offset: 32768, length: 40000, content: "x".repeat(7232) }), "读取「Q3 投放复盘」：第 32769–40000 字，共 40000 字");
  assert.equal(read({ name: "市场资料", listing: "目录…" }), "读取「市场资料」：目录清单");
  assert.equal(read({ name: "报告.pdf", path: "/home/user/references/abc-报告.pdf" }), "「报告.pdf」已放进执行环境：/home/user/references/abc-报告.pdf");
  const search = (result: object) => stepSummary({ name: "x", status: "done", toolName: "search_references", result: JSON.stringify(result) });
  assert.equal(search({ query: "转化率", total: 3, results: [{ name: "A" }, { name: "B" }, { name: "C" }] }), "找到 3 个结果：A、B、C");
  assert.equal(search({ query: "转化率", total: 0, results: [] }), "在引用范围里没有找到「转化率」");
  // 失败仍按通用规则
  assert.equal(stepSummary({ name: "读取引用的内容", status: "error", toolName: "read_reference", result: "这项内容不在本会话的引用范围里：只能读取……" }), "读取引用的内容失败：这项内容不在本会话的引用范围里：只能读取……");
});

test("重试：发送失败后重试时带上原来的引用（刷新后从最后一条用户消息里取）", async () => {
  const { retryReferencesFor } = await import("../src/features/conversation/flows.ts");
  const ref = { id: "artifact_p", kind: "page" as const, name: "Q3 投放复盘" };
  let s = liveReducer(initialLive([], null), { type: "sending", input: "总结一下", references: [ref] } as any);
  s = liveReducer(s, { type: "sendFailed", input: "总结一下", message: "x" });
  assert.deepEqual((s as any).lastReferences, [ref]);
  assert.deepEqual(retryReferencesFor("总结一下", [ref], undefined, []), [ref]);
  const content = `总结一下\n\n<references>\n<ref id="artifact_p" kind="page" name="Q3 投放复盘" updated="2026-10-08" size="1">\nx\n</ref>\n</references>`;
  const m = { ...msg("user", content), createdAt: 10 };
  assert.deepEqual(retryReferencesFor(null, null, { status: "failed", error: "boom", createdAt: 5 }, [m]), [ref]);
  assert.equal(retryReferencesFor(null, null, { status: "done" }, [m]), undefined);
});

test("资产选择：「最近使用」里已有的项不在下面的列表里重复", async () => {
  const { withoutRecent } = await import("../src/features/conversation/ReferencePicker.tsx");
  const items = [
    { id: "a", kind: "page" as const, name: "A", description: "", updatedAt: 0, size: 0 },
    { id: "b", kind: "page" as const, name: "B", description: "", updatedAt: 0, size: 0 },
  ];
  assert.deepEqual(withoutRecent(items, [{ id: "a", kind: "page", name: "A" }]).map((i) => i.id), ["b"]);
  assert.deepEqual(withoutRecent(items, []).map((i) => i.id), ["a", "b"]);
});
