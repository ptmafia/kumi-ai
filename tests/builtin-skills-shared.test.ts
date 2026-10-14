/**
 * 内置技能的一个来源（shared/builtin-skills.ts，2026-10-09 取代走查 K-21）与「应用构建」的依赖（shared/agent-sandbox.ts）：
 * - 开关是真相、勾选框是视图：勾 / 取消内置技能 = 改开关，改开关后勾选状态跟着变；保存再读回仍一致；
 * - 应用构建 ↔ 沙箱：打开应用构建一并打开沙箱，关掉沙箱时应用构建跟着关，保存时夹一遍；
 * - 首页与会话页的 `/` 用同一个 commandsFor（同一份条件），没开启的内置技能灰着列在最后、写明原因；
 * - 直接输入「/app-creator 做一个报名表」：可用时等于从菜单选，没开启时在输入框里说明、不发出去（回归：首页曾当普通消息发）；
 * - 用户可见处不出现「沙箱工具」「允许创建技能」「允许创建系统集成」这些旧说法。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  APP_CREATOR_NAME,
  BUILTIN_GROUPS,
  INTERACTIVE_SKILL_NAMES,
  SKILL_CREATOR_NAME,
  INTEGRATION_CREATOR_NAME,
  appWorkspaceGap,
  builtinEnvOf,
  builtinLockReason,
  builtinNamesFor,
  groupActive,
  setBuiltinGroup,
} from "../shared/builtin-skills.ts";
import { clampApp, setAppCreator, setSandboxTools } from "../shared/agent-sandbox.ts";
import { commandRequest, commandsFor, lockedCommandOf, selectedCommand, type SlashCommand } from "../src/features/conversation/slash.ts";
import { SlashPickerView, slashRows } from "../src/features/conversation/SlashPicker.tsx";
import { Composer } from "../src/features/conversation/Composer.tsx";
import { enableRouteFor } from "../src/features/conversation/enableBuiltin.ts";
import { draftFromConfig, draftToPayload, normalizeAgent } from "../src/features/agents/model.ts";
import { capabilityCount, activeBuiltinGroups } from "../src/features/agents/editor/CapabilitiesTab.tsx";
import { DICTS } from "../shared/i18n/locales/index.ts";

const READY = { sandbox: true, publish: true };
const NONE = { sandbox: false, publish: false };
const agentOf = (data: object, extra: object = {}) => ({ id: "ag1", kind: "agent", name: "A", data: { skillIds: [], promptTemplates: [], ...data }, ...extra }) as any;

test("builtinNamesFor：每个开关带哪些内置技能；应用构建要沙箱、执行环境与应用发布都在", () => {
  assert.deepEqual(builtinNamesFor({ interactiveUi: false }, READY), []);
  assert.deepEqual(builtinNamesFor({}, NONE), [...INTERACTIVE_SKILL_NAMES], "交互卡片缺省为开");
  assert.deepEqual(builtinNamesFor({ interactiveUi: false, skillCreator: true, integrationCreator: true }, NONE), [SKILL_CREATOR_NAME, INTEGRATION_CREATOR_NAME]);
  assert.deepEqual(builtinNamesFor({ interactiveUi: false, sandboxTools: true }, READY), [], "只开沙箱不带应用构建");
  assert.deepEqual(builtinNamesFor({ interactiveUi: false, sandboxTools: true, appCreator: true }, READY), [APP_CREATOR_NAME]);
  assert.deepEqual(builtinNamesFor({ interactiveUi: false, sandboxTools: false, appCreator: true }, READY), [], "没有沙箱的应用构建不算");
  assert.deepEqual(builtinNamesFor({ interactiveUi: false, sandboxTools: true, appCreator: true }, { sandbox: true, publish: false }), []);
  assert.deepEqual(builtinNamesFor({ interactiveUi: false, sandboxTools: true, appCreator: true }, { sandbox: false, publish: true }), []);
});

test("勾选框 ↔ 开关双向联动：勾内置技能 = 打开开关；改开关后勾选状态跟着变", () => {
  const base = { skillCreator: false, appCreator: false, sandboxTools: false, integrationCreator: false, interactiveUi: true };
  // 勾选 → 开关
  assert.equal(setBuiltinGroup(base, "skillCreator", true).skillCreator, true);
  assert.equal(setBuiltinGroup(base, "integrationCreator", true).integrationCreator, true);
  assert.equal(setBuiltinGroup(base, "interactiveUi", false).interactiveUi, false);
  const app = setBuiltinGroup(base, "appCreator", true);
  assert.deepEqual([app.appCreator, app.sandboxTools], [true, true], "勾应用构建 = 打开应用构建，一并打开沙箱");
  const appOff = setBuiltinGroup(app, "appCreator", false);
  assert.deepEqual([appOff.appCreator, appOff.sandboxTools], [false, true], "取消应用构建不动沙箱");
  // 开关 → 勾选
  for (const g of BUILTIN_GROUPS) {
    const on = setBuiltinGroup(base, g.id, true);
    const off = setBuiltinGroup(base, g.id, false);
    assert.equal(groupActive(on, g.id, READY), true, g.id);
    assert.equal(groupActive(off, g.id, READY), false, g.id);
  }
  // 高级里关掉沙箱：应用构建的勾跟着没了
  assert.equal(groupActive(setSandboxTools(app, false), "appCreator", READY), false);
  // 工作空间没准备好：开关开着也不勾（勾选显示的是「现在提供给 Agent 没有」）
  assert.equal(groupActive(app, "appCreator", NONE), false);
});

test("应用构建 ↔ 沙箱（shared/agent-sandbox.ts）：打开应用构建一并开沙箱；关沙箱时应用构建跟着关；保存时夹一遍", () => {
  const f = { sandboxTools: false, appCreator: false };
  assert.deepEqual(setAppCreator(f, true), { sandboxTools: true, appCreator: true });
  assert.deepEqual(setAppCreator({ sandboxTools: true, appCreator: true }, false), { sandboxTools: true, appCreator: false });
  assert.deepEqual(setSandboxTools({ sandboxTools: true, appCreator: true }, false), { sandboxTools: false, appCreator: false });
  assert.deepEqual(setSandboxTools(f, true), { sandboxTools: true, appCreator: false });
  assert.deepEqual(clampApp({ sandboxTools: false, appCreator: true }), { sandboxTools: false, appCreator: false });
  assert.deepEqual(clampApp({ sandboxTools: true, appCreator: true }), { sandboxTools: true, appCreator: true });
});

test("编辑器保存再读回：勾选状态与开关一致（含应用构建没有沙箱的老数据）", () => {
  const roundTrip = (data: object) => normalizeAgent(draftToPayload(draftFromConfig("A", data as any)).data);
  const saved = roundTrip({ ...setBuiltinGroup({ skillCreator: false, appCreator: false, sandboxTools: false, integrationCreator: false, interactiveUi: true }, "appCreator", true), skillCreator: true });
  assert.deepEqual(activeBuiltinGroups(saved, READY), ["skillCreator", "appCreator", "interactiveUi"]);
  const legacy = roundTrip({ appCreator: true, sandboxTools: false });
  assert.equal(legacy.appCreator, false, "没有沙箱的应用构建读进来、存出去都是关");
  // 「能力」页签的角标与「已添加」列表一致：内置技能按组算一项
  assert.equal(capabilityCount({ ...saved, skillIds: ["s1"] }, READY), 1 + 3);
});

test("首页与会话页的 `/` 是同一份：两边都用 commandsFor + builtinEnvOf(data.settings)，不再用会话详情里服务端给的列表", () => {
  const home = readFileSync(new URL("../src/features/home/HomePage.tsx", import.meta.url), "utf8");
  const conv = readFileSync(new URL("../src/features/conversation/useConversation.ts", import.meta.url), "utf8");
  for (const src of [home, conv]) {
    assert.match(src, /builtinEnvOf\(data\.settings\)/);
    assert.match(src, /commandsFor\(\w+, data\.resources, \w+\)/);
    assert.match(src, /lockedCommandOf\(/, "发送前兜住没开启的内置技能");
    assert.doesNotMatch(src, /builtinSkills/);
  }
  // 同一个 Agent、同一份 settings → 同一个列表
  const settings = { sandboxReady: true, publish: { available: true, enabled: true } };
  const agent = agentOf({ skillCreator: true, sandboxTools: true, appCreator: true });
  assert.deepEqual(commandsFor(agent, [], builtinEnvOf(settings)), commandsFor(agent, [], builtinEnvOf({ ...settings })));
});

test("没开启的内置技能：灰着列在最后、写明怎么开启；不能选、不能运行", () => {
  const agent = agentOf({ interactiveUi: false, skillCreator: true });
  const list = commandsFor(agent, [{ id: "s9", kind: "skill", name: "ad-copy", data: { description: "文案" } } as any], NONE);
  assert.deepEqual(
    list.map((c) => [c.group, c.name]),
    [["bound", "skill-creator"], ["other", "ad-copy"], ["locked", "app-creator"], ["locked", "integration-creator"], ["locked", "ontology-builder"], ...INTERACTIVE_SKILL_NAMES.map((n) => ["locked", n])],
  );
  const lock = (n: string) => list.find((c) => c.name === n)!.lock!;
  assert.equal(lock("integration-creator").reason, "在 Agent 设置里开启「集成构建」后可用");
  assert.equal(lock("integration-creator").need, "agent");
  assert.equal(lock("app-creator").reason, "平台还没有开通执行服务");
  assert.equal(lock("app-creator").need, "workspace");
  assert.equal(lock("kumi-cards").reason, "在 Agent 设置里开启「交互卡片」后可用");
  // 工作空间准备好了、只差 Agent 的开关
  const ready = commandsFor(agent, [], READY).find((c) => c.name === "app-creator")!;
  assert.equal(ready.lock!.reason, "在 Agent 设置里开启「应用构建」后可用");
  assert.equal(ready.lock!.cannot, "这个 Agent 还不能新建应用");
  // 选择列表：可选的 items 里没有它们，单独放在最后
  const rows = slashRows(list, "");
  assert.deepEqual(rows.items.map((c) => c.name), ["skill-creator", "ad-copy"]);
  assert.equal(rows.locked.length, 8);
  assert.deepEqual(slashRows(list, "integration").locked.map((c) => c.name), ["integration-creator"], "搜索时同样过滤");
  // 渲染：灰着、带原因；能改的人有「去开启」，其他人只看原因
  const view = (enable?: (c: SlashCommand) => (() => void) | undefined) =>
    renderToStaticMarkup(h(SlashPickerView, { inline: true, query: "", items: rows.items, groups: rows.groups, locked: rows.locked, enableCommand: enable, activeIndex: 0, none: false, title: "使用技能或模板", onPick: () => {}, onHover: () => {} }));
  const asEditor = view((c) => (c.lock!.need === "agent" ? () => {} : undefined));
  assert.match(asEditor, /未开启的内置技能/);
  assert.match(asEditor, /data-slash-locked="integration-creator"[^]*?aria-disabled="true"|aria-disabled="true"[^]*?data-slash-locked="integration-creator"/);
  assert.match(asEditor, /在 Agent 设置里开启「集成构建」后可用/);
  assert.match(asEditor, /去开启/);
  assert.ok(asEditor.indexOf("未开启的内置技能") > asEditor.indexOf("/ad-copy"), "列在最后");
  const asMember = view(() => undefined);
  assert.doesNotMatch(asMember, /去开启|去设置/);
  assert.match(asMember, /平台还没有开通执行服务/);
});

test("回归：直接输入「/app-creator 做一个报名表」与从菜单选一样——可用时运行技能；没开启时说明原因、不发出去，也不当普通消息", () => {
  const draft = "/app-creator 做一个报名表";
  const on = commandsFor(agentOf({ interactiveUi: false, sandboxTools: true, appCreator: true }), [], READY);
  assert.deepEqual(commandRequest(draft, on), { skill: "app-creator", input: "做一个报名表" });
  assert.equal(lockedCommandOf(draft, on), null);
  assert.equal(selectedCommand(draft, on)?.command.name, "app-creator");

  const off = commandsFor(agentOf({ interactiveUi: false, sandboxTools: true }), [], READY);
  assert.equal(commandRequest(draft, off), null, "没开启的不会变成技能请求");
  assert.equal(lockedCommandOf(draft, off)?.name, "app-creator");
  assert.equal(lockedCommandOf("/APP-CREATOR", off)?.name, "app-creator");
  assert.equal(selectedCommand(draft, off), null, "不显示成可运行的标签");
  // 输入框：写明「这个 Agent 还不能新建应用」，能改的人有「去开启」，发送键不可用
  const render = (commands: SlashCommand[], enable?: (c: SlashCommand) => (() => void) | undefined) =>
    renderToStaticMarkup(h(Composer, { value: draft, onChange: () => {}, placeholder: "p", onSend: () => {}, onSteer: () => {}, onStop: () => {}, mode: "idle", commands, enableCommand: enable }));
  const html = render(off, () => () => {});
  assert.match(html, /data-composer-locked/);
  assert.match(html, /这个 Agent 还不能新建应用/);
  assert.match(html, /去开启/);
  assert.match(html, /aria-label="发送"[^>]*disabled|disabled[^>]*aria-label="发送"/);
  const member = render(off);
  assert.match(member, /这个 Agent 还不能新建应用：在 Agent 设置里开启「应用构建」后可用/, "不能改的人看到原因");
  assert.doesNotMatch(member, /去开启/);
  const noWorkspace = render(commandsFor(agentOf({ interactiveUi: false, sandboxTools: true, appCreator: true }), [], { sandbox: true, publish: false }));
  assert.match(noWorkspace, /这个 Agent 还不能新建应用：工作空间还没开通应用发布/);
  assert.doesNotMatch(render(on), /data-composer-locked/);
});

test("「去开启 / 去设置」：改 Agent 开关要有这个 Agent 的编辑权限；开应用发布只有所有者；执行服务没开通时谁都不给按钮", () => {
  const off = commandsFor(agentOf({ interactiveUi: false }), [], { sandbox: true, publish: false });
  const skill = off.find((c) => c.name === "skill-creator")!;
  const app = off.find((c) => c.name === "app-creator")!;
  const agent = agentOf({});
  assert.deepEqual(enableRouteFor(skill, { agent, role: "editor", env: { sandbox: true, publish: false } }), { name: "agent", agentId: "ag1", tab: "capabilities" });
  assert.equal(enableRouteFor(skill, { agent, role: "member", env: NONE }), undefined);
  assert.equal(enableRouteFor(skill, { agent: agentOf({}, { permission: "use" }), role: "editor", env: NONE }), undefined, "只有使用权限的 Agent");
  assert.deepEqual(enableRouteFor(app, { agent, role: "owner", env: { sandbox: true, publish: false } }), { name: "settings", tab: "publish" });
  assert.equal(enableRouteFor(app, { agent, role: "owner", env: NONE }), undefined, "执行服务没开通：所有者也改不了（找平台管理员），不给按钮");
  assert.equal(enableRouteFor(app, { agent, role: "editor", env: NONE }), undefined);
});

test("工作空间差什么：先执行环境，再应用发布，用大白话写", () => {
  assert.deepEqual(appWorkspaceGap(NONE), { text: "平台还没有开通执行服务", settings: "data" });
  assert.deepEqual(appWorkspaceGap({ sandbox: true, publish: false }), { text: "工作空间还没开通应用发布", settings: "publish" });
  assert.equal(appWorkspaceGap(READY), null);
  assert.equal(builtinLockReason({ appCreator: true, sandboxTools: true }, "appCreator", READY), null);
  assert.deepEqual(builtinEnvOf({ sandboxReady: true, publish: { available: true, enabled: false } }), { sandbox: true, publish: false });
  assert.deepEqual(builtinEnvOf(undefined), NONE);
});

test("用户可见文案：开关按结果命名，不再出现「沙箱工具」「允许创建技能」「允许创建系统集成」", () => {
  const keys = Object.keys(DICTS.en);
  for (const old of ["沙箱工具", "允许创建技能", "允许创建系统集成", "需要沙箱"]) assert.deepEqual(keys.filter((k) => k.includes(old)), [], old);
  for (const k of ["应用构建", "技能构建", "集成构建", "代码执行", "平台还没有开通执行服务", "工作空间还没开通应用发布", "这个 Agent 还不能新建应用"]) {
    assert.ok(DICTS.en[k] && DICTS.ja[k], k);
  }
  for (const v of Object.values(DICTS.en)) assert.doesNotMatch(v, /Sandbox tools|Allow creating (skills|integrations)/);
});
