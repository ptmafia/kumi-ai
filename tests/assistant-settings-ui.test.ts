// 「工作空间设置 → Kumi 助手」的界面（静态渲染，计划 S1-5；效果图 10-settings-kumi）：
// 默认模型的选项只写连接名、不写厂商与协议；技能 / 工具一组一行的摘要；草稿改没改；保存内容；四节都在；
// 「权限与执行」（2026-10-13 更正）：与 Agent 编辑器「高级」同一套控件，只有所有者能改，运行上限校验；
// 会话页头 Kumi 小卡片里的团队说明（成员只读，能改的人多一个按钮）。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { assistantModelFromValue, assistantModelOptions, assistantModelValue, draftChanged, draftOf, groupSummary, limitError, permissionsValid, savePayload, toggleOff } from "../src/features/settings/assistant/model.ts";
import { AssistantPage, AssistantSettingsForm } from "../src/features/settings/assistant/AssistantPage.tsx";
import { TeamNoteCard, teamNoteOf } from "../src/features/settings/assistant/TeamNoteCard.tsx";
import { DEFAULT_KUMI_PERMISSIONS, defaultAssistantSettings } from "../shared/assistant.ts";

const own = { id: "p_own", kind: "provider", name: "团队 GPT", hasSecret: true, createdAt: 1, data: { protocol: "openai", model: "gpt-5", supportsReasoning: true } } as any;
const kumi = {
  id: "p_kumi",
  kind: "provider",
  name: "Kumi 模型",
  hasSecret: true,
  createdAt: 0,
  data: { protocol: "kumi", model: "standard", models: [{ id: "standard", label: "标准模型", tier: "standard", estimate: 3, allowed: true, images: true }, { id: "pro", label: "高级模型", tier: "pro", estimate: 12, allowed: false, images: true, requires: "pro" }] },
} as any;
const settings = (over: Record<string, unknown> = {}) => ({ ...defaultAssistantSettings("agent_kumi"), ...over }) as any;
const item = (id: string, name: string, description = "") => ({ id, name, description });

test("默认模型：第一项跟工作空间默认（写出是哪条连接），其余只写连接名，不写协议 / 厂商", () => {
  const opts = assistantModelOptions([own, kumi], null, settings());
  assert.equal(opts[0].value, "");
  assert.equal(opts[0].label, "Kumi 模型 · 标准模型 · 工作空间默认");
  assert.deepEqual(
    opts.slice(1).map((o) => [o.value, o.label, !!o.disabled]),
    [
      ["p_own", "团队 GPT", false],
      ["p_kumi::standard", "Kumi 模型 · 标准模型", false],
      ["p_kumi::pro", "Kumi 模型 · 高级模型", true],
    ],
  );
  for (const o of opts) assert.doesNotMatch(o.label, /OpenAI|Anthropic|兼容|gpt-5/);
  assert.equal(assistantModelOptions([], null, settings())[0].label, "跟随工作空间默认模型");
  // 选的连接被删了：留一个占位
  assert.equal(assistantModelOptions([own], null, settings({ providerId: "p_gone" })).at(-1)!.label, "已删除的模型连接");
  // 值与设置互换
  assert.equal(assistantModelValue([kumi], { providerId: "p_kumi" }), "p_kumi::standard");
  assert.equal(assistantModelValue([own], { providerId: "p_own" }), "p_own");
  assert.deepEqual(assistantModelFromValue("p_kumi::pro"), { providerId: "p_kumi", model: "pro" });
  assert.deepEqual(assistantModelFromValue(""), {});
});

test("一组一行的摘要：全部开启 / 开启几个 / 全部关闭 / 还没有", () => {
  const skills = [item("s1", "指标计算"), item("s2", "落地页诊断"), item("s3", "周报")];
  assert.equal(groupSummary(skills, []), "3 个全部开启 · 指标计算、落地页诊断…");
  assert.equal(groupSummary(skills, ["s1"]), "3 个里开启 2 个 · 落地页诊断、周报");
  assert.equal(groupSummary(skills, ["s1", "s2", "s3"]), "3 个全部关闭");
  assert.equal(groupSummary([item("t1", "查天气")], []), "1 个全部开启 · 查天气");
  assert.equal(groupSummary([], []), "还没有");
});

test("草稿：改没改、保存内容带版本号；开关一项", () => {
  const s = settings({ teamNote: "先给结论", providerId: "p_own", disabled: { skills: ["s1"], tools: [], mcps: [], integrations: [] } });
  const d = draftOf([own], s, true);
  assert.equal(draftChanged(d, draftOf([own], s, true)), false);
  assert.equal(draftChanged({ ...d, teamNote: "改了" }, d), true);
  assert.equal(draftChanged({ ...d, memory: false }, d), true);
  assert.equal(draftChanged({ ...d, disabled: { ...d.disabled, tools: ["t1"] } }, d), true);
  assert.deepEqual(savePayload({ ...d, model: "" }, 7), { teamNote: "先给结论", providerId: null, model: null, disabled: d.disabled, baseVersion: 7 });
  // 权限：所有者保存时才带；数字换回数；改了算改动
  assert.deepEqual(savePayload(d, 7, true).permissions, DEFAULT_KUMI_PERMISSIONS);
  assert.equal(draftChanged({ ...d, permissions: { ...d.permissions, approval: "solo" } }, d), true);
  assert.equal(draftChanged({ ...d, permissions: { ...d.permissions, tableWrite: !d.permissions.tableWrite } }, d), true);
  assert.equal(limitError("maxTurns", "0"), "请填写 1–200 之间的整数");
  assert.equal(limitError("approvalTimeoutSeconds", "1800"), undefined);
  assert.match(limitError("timeoutSeconds", "")!, /分钟数/);
  assert.equal(permissionsValid({ ...d.permissions, limits: { ...d.permissions.limits, maxTurns: "" } }), false);
  assert.deepEqual(savePayload({ ...d, model: "p_kumi::pro" }, 7).providerId, "p_kumi");
  assert.deepEqual(toggleOff(["a"], "a", true), []);
  assert.deepEqual(toggleOff([], "a", false), ["a"]);
  assert.deepEqual(toggleOff(["a"], "a", false), ["a"]);
});

const boot = (role: string, over: Record<string, unknown> = {}) => ({ workspace: { id: "w", name: "林夏的工作空间", role }, resources: [own], settings: { defaultProviderId: null, ...over }, assistant: { agentId: "agent_kumi", canEdit: role === "owner", version: 3 } }) as any;
const view = {
  settings: settings({ teamNote: "我们是 DTC 护肤品牌的增长团队。", version: 3, disabled: { skills: [], tools: ["t2"], mcps: [], integrations: [] } }),
  catalog: {
    integrations: [item("i1", "Meta 广告", "读取广告账户与花费"), item("i2", "Shopify", "读取订单与客户")],
    mcps: [item("m1", "团队文档")],
    skills: [item("s1", "指标计算"), item("s2", "落地页诊断")],
    tools: [item("t1", "查汇率"), item("t2", "发通知")],
  },
  agents: [item("a1", "周报助手", "每周一汇总上周数据"), item("a2", "投放助手")],
  // 编辑者看到的（UX 审查 #19：整页只读）
  canEdit: false,
  canEditPermissions: false,
} as any;

test("设置页：四节（团队说明、默认模型、可用的连接与技能、权限与执行）；集成 / MCP 逐个开关，技能与工具各一行带「逐个设置」；编辑者整页只读（UX 审查 #14、#19）", () => {
  const data = boot("editor");
  const html = renderToStaticMarkup(h(AssistantSettingsForm, { data, view, draft: draftOf(data.resources, view.settings, true), onChange() {}, saving: false, dirty: false, onSave() {} }));
  for (const s of ["团队说明", "默认模型", "可用的连接与技能", "权限与执行"]) assert.match(html, new RegExp(`<h2[^>]*>${s}</h2>`));
  assert.match(html, /我们是 DTC 护肤品牌的增长团队。/);
  assert.match(html, new RegExp(`${"我们是 DTC 护肤品牌的增长团队。".length} / 4000`));
  assert.match(html, /Meta 广告/);
  assert.match(html, /系统集成 · 读取广告账户与花费/);
  assert.match(html, /团队文档/);
  assert.match(html, /MCP 服务/);
  // 技能与工具分两行摘要（UX 审查 #14）：不再把「落地页诊断、指标计算器」混在一行
  assert.match(html, /2 个全部开启 · 指标计算、落地页诊断/);
  assert.match(html, /2 个里开启 1 个 · 查汇率/);
  assert.equal(html.match(/逐个设置/g)?.length, 2);
  // 工具已并进技能（设计 2026-10-13 C6）：这一行与 Agent 编辑页、技能页签同一叫法「内置工具」，不再单列一类「工具」（走查 6a）
  assert.match(html, />内置工具</);
  assert.doesNotMatch(html, />工具</);
  // 整页只读（UX 审查 #19）：顶上一行说明，文本框只读，开关只读，没有保存栏
  assert.match(html, /role="note"[\s\S]*?只有所有者能修改。/);
  assert.match(html, /<textarea[^>]*readOnly=""|<textarea[^>]*readonly=""/);
  assert.doesNotMatch(html, /data-assistant-savebar/);
  // 记忆收拢（附录 A-7）：个人记忆的总开关不在这里；团队说明下面是团队记忆
  assert.doesNotMatch(html, /记下每个人的偏好/);
  assert.match(html, /<h3[^>]*>团队记忆<\/h3>/);
  assert.doesNotMatch(html, /这一项不能关|每次都要你确认<\/p>/, "不再有「写操作每次确认（不能改）」的说明块");
  const perm = html.slice(html.indexOf("data-assistant-permissions"));
  for (const s of ["确认方式", "数据表写入", "保存到资产库", "交互卡片", "读取工作空间资产", "保存记忆", "允许成员设置自动执行", "委派", "运行上限", "最大轮数", "运行超时（分钟）", "确认超时（分钟）", "思考等级"]) assert.ok(perm.includes(s), `权限与执行里有「${s}」`);
  for (const s of ["创建能力", "代码执行"]) assert.ok(!perm.includes(s), `权限与执行里没有「${s}」（搭建在输入框「+」里选；运行代码是内置能力）`);
  assert.doesNotMatch(perm, /只有工作空间所有者可以改这一节/, "整页只读时页顶已经说了，这一节不重复");
  // 执行能力首行：运行代码已开启（只读说明，UX 审查 #20）——测试数据没开执行服务时不显示
  assert.doesNotMatch(perm, /data-run-code/);
  assert.match(perm, /role="switch"[^>]*aria-disabled="true"|aria-disabled="true"[^>]*role="switch"/, "编辑者：开关只读");
  // 指定 Agent：列出看得到的已发布 Agent
  const some = { ...draftOf(data.resources, view.settings, true) };
  some.permissions = { ...some.permissions, delegate: { mode: "some", agentIds: ["a1"] } };
  const withSome = renderToStaticMarkup(h(AssistantSettingsForm, { data, view, draft: some, onChange() {}, saving: false, dirty: false, onSave() {} }));
  assert.match(withSome, /周报助手/);
  assert.match(withSome, /投放助手/);
  // 记忆总开关不在这里了（附录 A-7：只在「个性化」，只有所有者能改）
  assert.doesNotMatch(html, /只有所有者可以改/);

  // 不出现厂商与协议
  assert.doesNotMatch(html, /OpenAI|Anthropic|兼容/);
  const owner = renderToStaticMarkup(h(AssistantSettingsForm, { data: boot("owner"), view: { ...view, canEdit: true, canEditPermissions: true }, draft: draftOf([own], view.settings, true), onChange() {}, saving: false, dirty: true, onSave() {} }));
  assert.doesNotMatch(owner, /只有所有者能修改/);
  // 没改东西时保存按钮不可用
  assert.match(renderToStaticMarkup(h(AssistantSettingsForm, { data: boot("owner"), view: { ...view, canEdit: true, canEditPermissions: true }, draft: draftOf([own], view.settings, true), onChange() {}, saving: false, dirty: false, onSave() {} })), /<button[^>]*disabled=""[^>]*>保存<\/button>/);
  // 执行服务开通时：执行能力首行写「运行代码 · 已开启」
  const sbx = renderToStaticMarkup(h(AssistantSettingsForm, { data: boot("owner", { sandboxReady: true }), view: { ...view, canEdit: true, canEditPermissions: true }, draft: draftOf([own], view.settings, true), onChange() {}, saving: false, dirty: false, onSave() {} }));
  assert.match(sbx, /运行代码<\/p><p[^>]*>执行前是否询问跟着上面的确认方式。<\/p><\/div><span data-run-code[^>]*>已开启<\/span>/);
  assert.doesNotMatch(owner, /只有所有者可以改/);
  assert.doesNotMatch(owner, /只有工作空间所有者可以改这一节/);
  assert.doesNotMatch(owner, /<button[^>]*disabled=""[^>]*>保存<\/button>/);
});

test("团队说明超长：计数变红、写超出多少，保存不可用", () => {
  const data = boot("owner");
  const d = { ...draftOf(data.resources, view.settings, true), teamNote: "字".repeat(4005) };
  const html = renderToStaticMarkup(h(AssistantSettingsForm, { data, view: { ...view, canEdit: true, canEditPermissions: true }, draft: d, onChange() {}, saving: false, dirty: true, onSave() {} }));
  assert.match(html, /超出 5 字，请删减/);
  assert.match(html, /aria-invalid="true"/);
  assert.match(html, /<button[^>]*disabled=""[^>]*>保存<\/button>/);
});

test("会话页头 Kumi 小卡片的团队说明：成员只读；能改的人多一个按钮；没写时说明谁能写、在哪写", () => {
  const withNote = { assistant: { agentId: "agent_kumi", teamNote: "先给结论，再给数据。", disabled: {}, version: 2 } };
  assert.equal(teamNoteOf({ settings: withNote } as any), "先给结论，再给数据。");
  const member = renderToStaticMarkup(h(TeamNoteCard, { data: boot("member", withNote) }));
  assert.match(member, /团队说明/);
  assert.match(member, /先给结论，再给数据。/);
  assert.match(member, /由所有者维护/);
  assert.doesNotMatch(member, /<button/);
  const editor = renderToStaticMarkup(h(TeamNoteCard, { data: boot("editor", withNote) }));
  assert.doesNotMatch(editor, /修改团队说明/, "编辑者只读（UX 审查 #19）");
  assert.match(renderToStaticMarkup(h(TeamNoteCard, { data: boot("owner", withNote) })), /修改团队说明/);
  const empty = renderToStaticMarkup(h(TeamNoteCard, { data: boot("member", { assistant: { agentId: "agent_kumi" } }) }));
  assert.match(empty, /还没有团队说明。所有者可以在「工作空间设置 → Kumi 助手」里写。/);
  assert.match(renderToStaticMarkup(h(TeamNoteCard, { data: boot("owner", { assistant: { agentId: "agent_kumi" } }) })), /写团队说明/);
});

/** 从 at 处的 <div 开始，按 div 的嵌套找到它的结束位置，返回这个元素的整段 HTML */
function elementAt(html: string, at: number): string {
  const re = /<(\/?)div\b[^>]*?(\/?)>/g;
  re.lastIndex = at;
  let depth = 0;
  for (let m = re.exec(html); m; m = re.exec(html)) {
    if (m[2]) continue;
    depth += m[1] ? -1 : 1;
    if (depth === 0) return html.slice(at, re.lastIndex);
  }
  return html.slice(at);
}

test("页签栏能吸顶：吸顶的工具条（页签在里面）和正文在同一个父元素（Tabs）里——只包住页头时工具条的 sticky 没有可滑的余地（设置、质量两个页签都是）", () => {
  (globalThis as any).localStorage ??= { getItem: () => null, setItem: () => {} };
  for (const quality of [undefined, { tab: "overview" as const }]) {
    const html = renderToStaticMarkup(h(AssistantPage, { data: boot("owner"), refresh: async () => {}, quality }));
    const at = html.search(/<div[^>]*data-slot="tabs"/);
    assert.ok(at >= 0, "有 Tabs");
    const tabs = elementAt(html, at);
    assert.match(tabs, /<header data-slot="page-toolbar"[^>]*class="[^"]*\bsticky\b[\s\S]*role="tablist"/, "页签在吸顶工具条里");
    const body = tabs.slice(tabs.indexOf("</header>"));
    assert.match(body, /role="tabpanel"/, "工具条后面接着正文（同一个父元素里）");
    assert.match(body, quality ? /data-quality/ : /加载中…/, quality ? "质量页签的正文在 Tabs 里" : "设置页签的正文在 Tabs 里");
    assert.equal(html.slice(at + tabs.length).replace(/<\/div>/g, "").trim(), "", "Tabs 后面没有游离在外的正文");
  }
});
