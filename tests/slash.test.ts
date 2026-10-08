import test from "node:test";
import assert from "node:assert/strict";
import { parseSlash, matchCommands, commandsFor, type SlashCommand } from "../src/features/conversation/slash.ts";

const commands: SlashCommand[] = [
  { kind: "template", name: "weekly", description: "周报" },
  { kind: "template", name: "welcome", description: "" },
  { kind: "skill", name: "campaign-analysis", description: "分析营销活动表现" },
];

test("parseSlash：/name 参数… 拆成名字、余下文本与 shell 风格参数；不是斜杠命令返回 null", () => {
  assert.deepEqual(parseSlash("/weekly 市场部 \"转化率 下降\""), { name: "weekly", rest: "市场部 \"转化率 下降\"", args: ["市场部", "转化率 下降"] });
  assert.deepEqual(parseSlash("/weekly"), { name: "weekly", rest: "", args: [] });
  assert.equal(parseSlash("weekly"), null);
  assert.equal(parseSlash("/"), null);
  assert.equal(parseSlash(" /x"), null, "只认开头的斜杠");
});

test("matchCommands：按名字前缀匹配（大小写不敏感），完整输入时只剩精确项；不是斜杠命令返回空", () => {
  assert.deepEqual(matchCommands("/we", commands).map((c) => c.name), ["weekly", "welcome"]);
  assert.deepEqual(matchCommands("/WEEK", commands).map((c) => c.name), ["weekly"]);
  assert.deepEqual(matchCommands("/weekly 市场部", commands), [], "选定命令（名字后有空格）后菜单收起");
  assert.deepEqual(matchCommands("/weekly ", commands), [], "从菜单选中后草稿是「/名字 」，菜单要收起");
  assert.deepEqual(matchCommands("/nope", commands), []);
  assert.deepEqual(matchCommands("普通消息", commands), []);
  assert.equal(matchCommands("/", commands).length, 3, "只有斜杠时列出全部");
});

test("commandsFor：模板来自 Agent 配置，技能来自已绑定的技能资源", () => {
  const agent = { id: "a", data: { skillIds: ["s1", "s_gone"], promptTemplates: [{ name: "weekly", description: "周报", content: "x" }] } } as any;
  const resources = [{ id: "s1", kind: "skill", name: "campaign-analysis", data: { description: "分析营销活动表现" } }] as any;
  assert.deepEqual(commandsFor(agent, resources), [
    { kind: "template", name: "weekly", description: "周报" },
    { kind: "skill", name: "campaign-analysis", description: "分析营销活动表现" },
  ]);
  assert.deepEqual(commandsFor(undefined, resources), []);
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

test("M1：matchCommands 精确匹配的命令排在最前面（/foo 不会选中 foobar）", () => {
  const cmds: SlashCommand[] = [
    { kind: "template", name: "foobar", description: "" },
    { kind: "skill", name: "foo", description: "" },
  ];
  assert.deepEqual(matchCommands("/foo", cmds).map((c) => c.name), ["foo", "foobar"]);
});

test("commandsFor：可用的内置技能（app-creator 等）也列出来，与已绑定的同名技能去重；内置技能的说明用界面文案（走查 K-21）", async () => {
  const { BUILTIN_SKILL_TEXT } = await import("../src/features/connections/skills/builtin.ts");
  const agent = { id: "a", data: { skillIds: ["s1"], promptTemplates: [] } } as any;
  const resources = [{ id: "s1", kind: "skill", name: "app-creator", data: { description: "工作空间里的副本" } }] as any;
  const builtin = [
    { name: "app-creator", description: "创建应用" },
    { name: "skill-creator", description: "创建技能" },
  ];
  assert.deepEqual(commandsFor(agent, resources, builtin), [
    { kind: "skill", name: "app-creator", description: "工作空间里的副本" },
    { kind: "skill", name: "skill-creator", description: BUILTIN_SKILL_TEXT["skill-creator"].description },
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
