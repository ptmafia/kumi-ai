import test from "node:test";
import assert from "node:assert/strict";
import { parseSlash, filterCommands, slashAt, commandsFor, type SlashCommand } from "../src/features/conversation/slash.ts";

/** 工作空间什么都没配；Agent 关掉交互卡片（只看模板与技能的用例，内置技能另有用例） */
const NO_ENV = { sandbox: false, publish: false };
const usable = (list: SlashCommand[]) => list.filter((c) => !c.lock);
const commands: SlashCommand[] = [
  { kind: "template", group: "template", name: "weekly", description: "周报" },
  { kind: "template", group: "template", name: "welcome", description: "" },
  { kind: "skill", group: "bound", name: "campaign-analysis", description: "分析营销活动表现" },
];

test("parseSlash：/name 参数… 拆成名字、余下文本与 shell 风格参数；不是斜杠命令返回 null", () => {
  assert.deepEqual(parseSlash("/weekly 市场部 \"转化率 下降\""), { name: "weekly", rest: "市场部 \"转化率 下降\"", args: ["市场部", "转化率 下降"] });
  assert.deepEqual(parseSlash("/weekly"), { name: "weekly", rest: "", args: [] });
  assert.equal(parseSlash("weekly"), null);
  assert.equal(parseSlash("/"), null);
  assert.equal(parseSlash(" /x"), null, "只认开头的斜杠");
});

test("filterCommands：用共用匹配函数（名称 > 描述，完全相同 > 前缀 > 包含）；没有关键词时原样返回", () => {
  assert.deepEqual(filterCommands("we", commands).map((c) => c.name), ["weekly", "welcome"]);
  assert.deepEqual(filterCommands("WEEK", commands).map((c) => c.name), ["weekly"]);
  assert.deepEqual(filterCommands("营销", commands).map((c) => c.name), ["campaign-analysis"], "描述也能搜到");
  assert.deepEqual(filterCommands("nope", commands), []);
  assert.equal(filterCommands("", commands).length, 3);
});

test("slashAt：/ 在开头或空白后、到光标为止没有空白时唤起选择；路径（a/b）、已经打完空格的不算", () => {
  assert.deepEqual(slashAt("/", 1), { start: 0, query: "" });
  assert.deepEqual(slashAt("帮我 /we", 6), { start: 3, query: "we" });
  assert.equal(slashAt("A/B 测试", 2), null);
  assert.equal(slashAt("/weekly 市场部", 11), null);
  assert.equal(slashAt("/usr/bin", 8), null, "第二个斜杠之后不再算");
  assert.deepEqual(slashAt("第一行\n/re", 7), { start: 4, query: "re" });
});

test("commandsFor：模板来自 Agent 配置，技能来自已绑定的技能资源", () => {
  const agent = { id: "a", data: { skillIds: ["s1", "s_gone"], interactiveUi: false, promptTemplates: [{ name: "weekly", description: "周报", content: "x" }] } } as any;
  const resources = [{ id: "s1", kind: "skill", name: "campaign-analysis", data: { description: "分析营销活动表现" } }] as any;
  assert.deepEqual(usable(commandsFor(agent, resources, NO_ENV)), [
    { kind: "template", group: "template", name: "weekly", description: "周报", template: { name: "weekly", description: "周报", content: "x" } },
    { kind: "skill", group: "bound", name: "campaign-analysis", description: "分析营销活动表现" },
  ]);
  assert.deepEqual(commandsFor(undefined, resources, NO_ENV), []);
});

test("I7：looksLikeCommand 只认「/名字」形态——路径、带斜杠的词不算命令，可以当普通消息发", async () => {
  const { looksLikeCommand } = await import("../src/features/conversation/slash.ts");
  assert.equal(looksLikeCommand("/weekly 市场部"), true);
  assert.equal(looksLikeCommand("/weekly"), true);
  assert.equal(looksLikeCommand("/usr/bin 缺失"), false);
  assert.equal(looksLikeCommand("/etc/hosts 怎么改"), false);
  assert.equal(looksLikeCommand("//literal"), false);
  assert.equal(looksLikeCommand("普通消息"), false);
});

test("M1：精确匹配的命令排在最前面（/foo 不会选中 foobar）", () => {
  const cmds: SlashCommand[] = [
    { kind: "template", group: "template", name: "foobar", description: "" },
    { kind: "skill", group: "bound", name: "foo", description: "" },
  ];
  assert.deepEqual(filterCommands("foo", cmds).map((c) => c.name), ["foo", "foobar"]);
});

test("commandsFor：没绑定、但我看得到的技能也列出来（排在已绑定之后、按名称），标为临时使用；内置技能的资源不在其中", () => {
  const agent = { id: "a", data: { skillIds: ["s1"], interactiveUi: false, promptTemplates: [] } } as any;
  const resources = [
    { id: "s1", kind: "skill", name: "campaign-analysis", data: { description: "分析" } },
    { id: "s3", kind: "skill", name: "weekly-report", data: { description: "周报" } },
    { id: "s2", kind: "skill", name: "ad-copy", data: { description: "写文案" } },
    { id: "s4", kind: "skill", name: "skill-creator", data: { description: "内置", frontmatter: { metadata: { builtin: "true" } } } },
    { id: "a2", kind: "agent", name: "别的 Agent", data: {} },
  ] as any;
  const list = usable(commandsFor(agent, resources, NO_ENV));
  assert.deepEqual(list.map((c) => [c.group, c.name]), [["bound", "campaign-analysis"], ["other", "ad-copy"], ["other", "weekly-report"]]);
});

test("commandsFor：可用的内置技能（app-creator 等）也列出来，与已绑定的同名技能去重；内置技能的说明用界面文案（走查 K-21）", async () => {
  const { BUILTIN_SKILL_TEXT } = await import("../src/features/connections/skills/builtin.ts");
  // 能做应用 + 能创建技能，工作空间准备好了：两个内置技能都可用；app-creator 恰好有同名的已绑定技能时只列一次
  const agent = { id: "a", data: { skillIds: ["s1"], promptTemplates: [], skillCreator: true, appCreator: true, sandboxTools: true, interactiveUi: false } } as any;
  const resources = [{ id: "s1", kind: "skill", name: "app-creator", data: { description: "工作空间里的副本" } }] as any;
  assert.deepEqual(usable(commandsFor(agent, resources, { sandbox: true, publish: true })), [
    { kind: "skill", group: "bound", name: "app-creator", description: "工作空间里的副本" },
    { kind: "skill", group: "bound", name: "skill-creator", description: BUILTIN_SKILL_TEXT["skill-creator"].description },
  ]);
});

test("selectedCommand：草稿是「/名字 补充」且名字精确命中时拆成命令 + 补充文本（输入框显示成标签）；否则 null", async () => {
  const { selectedCommand } = await import("../src/features/conversation/slash.ts");
  assert.deepEqual(selectedCommand("/campaign-analysis ", commands), { command: commands[2], rest: "" });
  assert.deepEqual(selectedCommand("/weekly 市场部 本周", commands), { command: commands[0], rest: "市场部 本周" });
  assert.deepEqual(selectedCommand("/WEEKLY\n第二行", commands), { command: commands[0], rest: "第二行" });
  assert.equal(selectedCommand("/weekly", commands), null, "还在输入名字时不算选定");
  assert.equal(selectedCommand("/nope 文本", commands), null);
  assert.equal(selectedCommand("普通消息", commands), null);
});
