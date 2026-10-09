/**
 * 新建页（docs/superpowers/specs/2026-10-09-agent-create-design.md §2）的纯逻辑与摘要卡：
 * 起草结果 → 卡片、手动填写、能力增删与上限、卡片 → 新建请求体（默认值 + 卡片字段，状态是草稿）、
 * 「写一句话或选一个示例」、改过没有、能加的能力与起草目录同一套规则；摘要卡静态渲染；场景示例三语齐全。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { cardEdited, cardFromDraft, cardOptions, cardToPayload, capabilityName, manualCard, toggleCapability, validateCard } from "../src/features/agents/create/createModel.ts";
import { DraftCard } from "../src/features/agents/create/DraftCard.tsx";
import { EXAMPLES } from "../src/features/agents/create/examples.ts";
import { DICTS } from "../shared/i18n/locales/index.ts";

const resources = [
  { id: "provider_1", kind: "provider", name: "DeepSeek Flash", hasSecret: true, createdAt: 1, data: { model: "deepseek", protocol: "openai" } },
  { id: "tool_1", kind: "tool", name: "指标计算器", data: { enabled: true, description: "算转化率" } },
  { id: "tool_off", kind: "tool", name: "旧工具", data: { enabled: false } },
  { id: "integration_1", kind: "integration", name: "Google Sheets", data: { status: "ready", description: "读写表格" } },
  { id: "integration_draft", kind: "integration", name: "草稿集成", data: { status: "draft" } },
  { id: "agent_1", kind: "agent", name: "落地页诊断", data: { status: "ready", description: "诊断落地页" } },
  { id: "agent_builder", kind: "agent", name: "集成构建助手", data: { status: "ready" } },
  { id: "skill_kumi", kind: "skill", name: "kumi-cards", data: { frontmatter: { metadata: { builtin: "true" } } } },
] as any[];
const result = {
  draft: {
    name: "活动策划助手",
    description: "根据目标和预算产出活动方案",
    prompt: "你负责帮市场团队策划营销活动。",
    color: "violet",
    avatar: { type: "emoji", value: "📣" },
    starters: ["帮我策划双 11 大促", "预算 20 万怎么分"],
    capabilities: [
      { kind: "tool", id: "tool_1" },
      { kind: "integration", id: "integration_1" },
      { kind: "builtin", id: "interactiveUi" },
      { kind: "builtin", id: "artifactEnabled" },
      { kind: "builtin", id: "memoryEnabled" },
    ],
    reasons: { "tool:tool_1": "算预算" },
  },
  suggestions: [{ name: "小红书", reason: "发布笔记" }],
  dropped: 0,
  lang: "zh",
  provider: { id: "provider_1", name: "DeepSeek Flash" },
} as any;

test("能加的能力与起草目录同一套规则：停用的工具、草稿集成、构建助手、内置技能都不在；五个内置能力都在", () => {
  const ids = cardOptions(resources, ["agent_builder"]).map((o) => o.id);
  assert.deepEqual(ids, ["tool_1", "integration_1", "agent_1", "interactiveUi", "artifactEnabled", "memoryEnabled"], "创建技能 / 系统集成归「权限」行，不是能力芯片");
  const opts = cardOptions(resources, []);
  assert.equal(capabilityName({ kind: "builtin", id: "interactiveUi" }, opts), "交互卡片");
  assert.equal(capabilityName({ kind: "tool", id: "tool_gone" }, opts), null, "资源已不在就不显示");
});

test("起草结果 → 卡片 → 新建请求体：卡片字段覆盖默认值；内置能力变成开关；状态是草稿；指令之外的设置用默认值", () => {
  const card = cardFromDraft(result, "provider_1");
  assert.equal(card.source, "draft");
  const p = cardToPayload(card, resources);
  assert.equal(p.name, "活动策划助手");
  assert.equal(p.data.prompt, "你负责帮市场团队策划营销活动。");
  assert.deepEqual(p.data.avatar, { type: "emoji", value: "📣" });
  assert.equal(p.data.color, "violet");
  assert.deepEqual(p.data.toolIds, ["tool_1"]);
  assert.deepEqual(p.data.integrationIds, ["integration_1"]);
  assert.deepEqual(p.data.skillIds, []);
  assert.equal(p.data.interactiveUi, true);
  assert.equal(p.data.skillCreator, false);
  assert.equal(p.data.providerId, "provider_1");
  assert.equal(p.data.status, "draft");
  assert.equal(p.data.maxTurns, 200, "新默认值：最多 200 轮");
  assert.equal(p.data.timeoutSeconds, 21600, "新默认值：6 小时");
  assert.equal(p.data.soloMode, false);
  // 关掉交互卡片
  const off = toggleCapability(card, { kind: "builtin", id: "interactiveUi" });
  assert.equal(cardToPayload(off, resources).data.interactiveUi, false);
});

test("手动填写：空卡，指令先放描述里写过的文字，默认开着交互卡片、产出资产、长期记忆", () => {
  const c = manualCard("  每周汇总渠道数据  ", "demo");
  assert.equal(c.source, "manual");
  assert.equal(c.prompt, "每周汇总渠道数据");
  assert.equal(c.name, "");
  assert.deepEqual(c.capabilities.map((x) => x.id), ["interactiveUi", "artifactEnabled", "memoryEnabled"]);
});

test("创建前检查：指令为空 → 「写一句话或选一个示例」；名称为空 → 请输入名称；齐了没有错误", () => {
  assert.equal(validateCard(manualCard("", "demo"), resources).prompt, "写一句话或选一个示例");
  assert.equal(validateCard({ ...manualCard("  ", "demo") }, resources).prompt, "写一句话或选一个示例");
  assert.equal(validateCard(manualCard("写周报", "demo"), resources).name, "请输入 Agent 名称");
  assert.deepEqual(validateCard({ ...manualCard("写周报", "demo"), name: "周报助手" }, resources), {});
  assert.match(validateCard({ ...manualCard("写周报", "demo"), name: "周报助手", starters: ["字".repeat(121)] }, resources).starters ?? "", /120/);
});

test("能力增删：再点一次去掉；资源能力满了不加（子 Agent 最多 5 个）", () => {
  let c = manualCard("x", "demo");
  c = toggleCapability(c, { kind: "tool", id: "tool_1" });
  assert.ok(c.capabilities.some((x) => x.id === "tool_1"));
  c = toggleCapability(c, { kind: "tool", id: "tool_1" });
  assert.ok(!c.capabilities.some((x) => x.id === "tool_1"));
  for (let i = 0; i < 5; i++) c = toggleCapability(c, { kind: "agent", id: `agent_${i}` });
  const full = toggleCapability(c, { kind: "agent", id: "agent_9" });
  assert.equal(full, c);
});

test("cardEdited：改过名称 / 能力算改过；原样不算", () => {
  const card = cardFromDraft(result, "provider_1");
  assert.equal(cardEdited(card, card), false);
  assert.equal(cardEdited({ ...card, name: "新名字" }, card), true);
  assert.equal(cardEdited(toggleCapability(card, { kind: "tool", id: "tool_1" }), card), true);
  assert.equal(cardEdited(card, null), false);
});

test("摘要卡：头像按钮、名称与介绍可改、指令前 3 行 + 展开修改、能力芯片可移除 + 添加、建议连接带入口、开场问题芯片、模型选择", () => {
  const card = cardFromDraft(result, "provider_1");
  const html = renderToStaticMarkup(
    h(DraftCard, { card, onChange() {}, errors: {}, options: cardOptions(resources, []), data: { resources, settings: { defaultProviderId: "provider_1" } } as any, promptOpen: false, onPromptOpen() {} }),
  );
  assert.match(html, /aria-label="更换头像"/);
  assert.match(html, /value="活动策划助手"/);
  assert.match(html, /起草稿/);
  assert.match(html, /line-clamp-3[^>]*>你负责帮市场团队策划营销活动。/);
  assert.match(html, /展开修改/);
  for (const name of ["指标计算器", "Google Sheets", "交互卡片", "产出资产", "长期记忆"]) assert.match(html, new RegExp(`aria-label="移除「${name}」"`), name);
  assert.match(html, /title="工具 · 算预算"/, "推荐理由在悬停提示里");
  assert.match(html, /建议连接 小红书：发布笔记/);
  assert.match(html, /去连接/);
  assert.match(html, /帮我策划双 11 大促/);
  assert.match(html, /删除开场问题 1/);
  assert.match(html, /role="combobox"[^>]*aria-label="模型"|aria-label="模型"[^>]*role="combobox"/);
  const bad = renderToStaticMarkup(
    h(DraftCard, { card: manualCard("", "demo"), onChange() {}, errors: { prompt: "写一句话或选一个示例", name: "请输入 Agent 名称" }, options: [], data: { resources, settings: {} } as any, promptOpen: true, onPromptOpen() {} }),
  );
  assert.match(bad, /手动填写/);
  assert.match(bad, /写一句话或选一个示例/);
  assert.match(bad, /请输入 Agent 名称/);
  assert.match(bad, /<textarea[^>]*id="agent-create-prompt"/);
});

test("场景示例：6 个，标题、一句话与填进去的描述都有英文与日文", () => {
  assert.equal(EXAMPLES.length, 6);
  for (const ex of EXAMPLES) for (const s of [ex.title, ex.blurb, ex.text]) for (const lang of ["en", "ja"] as const) assert.ok(DICTS[lang][s], `${lang}: ${s}`);
});

test("「可以再加」（第四轮走查）：起草挪出来的会写能力显示成虚线芯片、默认不选；点一下加进能力、从「可以再加」里消失", async () => {
  const { optionalLeft } = await import("../src/features/agents/create/createModel.ts");
  const card = cardFromDraft({ ...result, draft: { ...result.draft, optional: [{ kind: "agent", id: "agent_1" }], reasons: { ...result.draft.reasons, "agent:agent_1": "诊断落地页" } } }, "provider_1");
  assert.deepEqual(optionalLeft(card), [{ kind: "agent", id: "agent_1" }]);
  assert.deepEqual(cardToPayload(card, resources).data.subAgentIds, [], "默认不选");
  const html = renderToStaticMarkup(
    h(DraftCard, { card, onChange() {}, errors: {}, options: cardOptions(resources, []), data: { resources, settings: { defaultProviderId: "provider_1" } } as any, promptOpen: false, onPromptOpen() {} }),
  );
  assert.match(html, /data-capability-more/);
  assert.match(html, /可以再加/);
  assert.match(html, /aria-label="添加「落地页诊断」"/);
  assert.match(html, /title="其他 Agent · 诊断落地页 · 适合这个 Agent，但描述里没提到/);
  const added = toggleCapability(card, { kind: "agent", id: "agent_1" });
  assert.deepEqual(optionalLeft(added), []);
  assert.deepEqual(cardToPayload(added, resources).data.subAgentIds, ["agent_1"]);
  // 旧结果没有 optional 字段也能用
  assert.deepEqual(cardFromDraft(result, "provider_1").optional, []);
});

test("取消新建（第四轮走查）：离开确认说的是「放弃这个新 Agent？」，不是「未保存的更改」；三语都有", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("../src/features/agents/create/AgentCreatePage.tsx", import.meta.url), "utf8");
  assert.match(src, /discard: \{\s*title: t\("放弃这个新 Agent？"\)/);
  for (const lang of ["en", "ja"] as const) {
    assert.ok(DICTS[lang]["放弃这个新 Agent？"], lang);
    assert.ok(DICTS[lang]["还没有创建，草稿里的内容离开后不会保留。"], lang);
  }
});

test("「权限」行（编辑页「高级 · 权限」那一组）：起草推荐的照显示；Solo 永远关、免确认永远空；保存记忆要有长期记忆；原地开关", async () => {
  const { permissionSummary, setPermission } = await import("../src/features/agents/create/createModel.ts");
  const draft = { ...result, draft: { ...result.draft, permissions: { soloMode: true, memoryWrite: true, sandboxTools: true, sandboxConfirm: false, skillCreator: false, integrationCreator: false, autoApprove: ["tool_x"] } } };
  const card = cardFromDraft(draft as any, "provider_1");
  assert.equal(card.permissions.soloMode, false, "前端也不认 Solo");
  assert.deepEqual(card.permissions.autoApprove, []);
  assert.equal(permissionSummary(card), "需要确认的操作都先问你 · 可保存记忆 · 能运行代码");
  const p = cardToPayload(card, resources).data;
  assert.deepEqual([p.soloMode, p.autoApprove, p.memoryWrite, p.sandboxTools, p.sandboxConfirm, p.skillCreator, p.integrationCreator], [false, [], true, true, false, false, false]);
  // 去掉长期记忆：保存记忆跟着不生效
  const noMem = toggleCapability(card, { kind: "builtin", id: "memoryEnabled" });
  assert.equal(cardToPayload(noMem, resources).data.memoryWrite, false);
  assert.equal(permissionSummary(noMem), "需要确认的操作都先问你 · 能运行代码");
  assert.equal(noMem.permissions.memoryWrite, false, "去掉长期记忆时允许保存记忆跟着关");
  // 第五轮走查：没开长期记忆时打开「允许保存记忆」，一并打开长期记忆（不再灰掉、让人去找长期记忆在哪）
  const memAgain = setPermission(noMem, "memoryWrite", true);
  assert.ok(memAgain.capabilities.some((c) => c.kind === "builtin" && c.id === "memoryEnabled"), "补上长期记忆");
  assert.equal(permissionSummary(memAgain), "需要确认的操作都先问你 · 可保存记忆 · 能运行代码");
  assert.equal(cardToPayload(memAgain, resources).data.memoryEnabled, true);
  assert.equal(setPermission(memAgain, "memoryWrite", false).capabilities.some((c) => c.id === "memoryEnabled"), true, "关掉保存记忆不动长期记忆");
  // 原地开关：沙箱操作也确认；关掉沙箱时确认跟着关
  const confirm = setPermission(card, "sandboxConfirm", true);
  assert.equal(permissionSummary(confirm), "需要确认的操作都先问你 · 可保存记忆 · 能运行代码（操作也确认）");
  assert.equal(setPermission(confirm, "sandboxTools", false).permissions.sandboxConfirm, false);
  assert.equal(cardEdited(confirm, card), true, "改了权限算改过");
  // 能做应用（shared/agent-sandbox.ts，与编辑页同一条规则）：打开时一并开沙箱，关掉沙箱时跟着关；摘要写「能做应用」
  const plain = setPermission(card, "sandboxTools", false);
  const app = setPermission(plain, "appCreator", true);
  assert.deepEqual([app.permissions.appCreator, app.permissions.sandboxTools], [true, true]);
  assert.equal(permissionSummary(app), "需要确认的操作都先问你 · 可保存记忆 · 能运行代码 · 能做应用");
  assert.equal(cardToPayload(app, resources).data.appCreator, true);
  const sandboxOff = setPermission(app, "sandboxTools", false);
  assert.deepEqual([sandboxOff.permissions.appCreator, sandboxOff.permissions.sandboxTools], [false, false]);
  assert.equal(cardToPayload(sandboxOff, resources).data.appCreator, false);
  // 手动填写：安全默认值
  assert.equal(permissionSummary(manualCard("", "demo")), "需要确认的操作都先问你");
  const html = renderToStaticMarkup(
    h(DraftCard, { card, onChange() {}, errors: {}, options: cardOptions(resources, []), data: { resources, settings: { defaultProviderId: "provider_1" } } as any, promptOpen: false, onPromptOpen() {} }),
  );
  assert.match(html, /data-permission-line/);
  assert.match(html, /需要确认的操作都先问你 · 可保存记忆 · 能运行代码/);
  assert.match(html, /aria-label="修改权限"/);
});
