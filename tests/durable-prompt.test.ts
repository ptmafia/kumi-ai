/**
 * pi-durable 迁移运行批 R2：系统提示词 section 化（server/engine/durable/prompt.ts）。
 *   - 各 section 拼起来与旧 harness 回调拼出的整段（gatherPromptInputs + buildSystemPrompt + 关于你 + 没人回答）等价；
 *     buildSystemPrompt 仍等于 systemPromptParts 原样连接（逐字符）。
 *   - 本体基准问题评估只出评估规则 + 本体两节；没有当前运行 / 出错的 section 返回 undefined、不抛。
 *   - beforeRequest 与旧运行时同一布局：系统提示词最前面是回复语言规则 + 今天的日期（按发送人时区），技能目录框架按这条消息的语言，
 *     最后一条消息末尾是回复语言提醒；只影响这次请求、不入记录。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";
import { addFakeIntegrations, publishDtcCore } from "./helpers/ontology-live.ts";
import { startFakePlatforms } from "./helpers/fake-ad-platforms.ts";

await setupTestDb("durable-prompt");
await import("../server/assets/hooks");
await import("../server/ontology/instance-hooks.ts");
const fake = await startFakePlatforms();
after(async () => {
  await fake.close();
  await teardownTestDb();
});

const { addResource } = await import("../server/store");
const { loadRuntime } = await import("../server/ontology/runtime.ts");
const { buildSystemPrompt, systemPromptParts } = await import("../server/runtime.ts");
const { registerRun } = await import("../server/engine/run-context.ts");
const { setActiveRun } = await import("../server/engine/durable/run-state.ts");
const { personalMemoryPrompt } = await import("../server/memory/inject.ts");
const { NO_ONE_TO_ANSWER_PROMPT } = await import("../server/engine/interactive.ts");
const { LANGUAGE_REMINDERS, LANGUAGE_RULES } = await import("../server/engine/language-reminder.ts");
const P = await import("../server/engine/durable/prompt.ts");
const piAi = await import("@earendil-works/pi-ai");
const { getCurrentSystemPrompt } = await import("@earendil-works/pi-ai/utils/transcript");
const durable = await import("@earendil-works/pi-durable");
const { BACKGROUND_CONTEXT } = await import("@earendil-works/chord/context");
import type { AgentConfig, Resource } from "../shared/types";
import type { ToolContext } from "../server/engine/tools";
import type { RunRecord } from "../server/engine/run-context";
import type { Message } from "@earendil-works/pi-ai";
import type { PromptInput, PromptSection } from "@earendil-works/pi-durable";

const { fauxProvider, fauxAssistantMessage, fauxText, createModels } = piAi;
const { Harness, MemoryStorage, createRegistry } = durable;
const cc = BACKGROUND_CONTEXT;

const { ctx } = await seedWorkspace({ workspaceId: "ws_durable_prompt", userId: "u_durable_prompt", name: "Prompt" });
await addFakeIntegrations(ctx, fake);
const coreId = await publishDtcCore(ctx);
const rt = await loadRuntime(ctx, { ids: [coreId], actions: [] });

const skill = await addResource(ctx, "skill", "campaign-brief", { description: "写投放简报", body: "正文", frontmatter: {}, files: [], version: "1", digest: "x" });
const sub = await addResource(ctx, "agent", "数据助手", { ...baseCfg(), description: "查数据" });
await addResource(ctx, "memory", "品牌色", { content: "主色是蓝色", enabled: true, scope: "workspace" });

function baseCfg(): AgentConfig {
  return {
    description: "", prompt: "你是测试助手。", color: "blue", providerId: "p", model: "", skillIds: [], toolIds: [], mcpIds: [], integrationIds: [],
    memoryEnabled: false, memoryWrite: false, artifactEnabled: true, sandboxTools: false, maxTurns: 12, maxTokens: 4096, timeoutSeconds: 180,
    approvalTimeoutSeconds: 300, autoApprove: [], subAgentIds: [], reasoningLevel: "off", temperature: 0.3, starters: [], promptTemplates: [], status: "ready",
  } as AgentConfig;
}
const agent = (await addResource(ctx, "agent", "测试助手", {
  ...baseCfg(),
  skillIds: [skill.id],
  memoryEnabled: true,
  subAgentIds: [sub.id],
  sandboxTools: true,
})) as Resource<AgentConfig>;

let seq = 0;
/** 登记一次运行并设为会话当前运行；返回注销函数 */
function startRun(o: { sessionId: string; tc?: Partial<ToolContext>; rec?: Partial<RunRecord>; agent?: Resource<AgentConfig> }): () => void {
  const runId = `run_prompt_${++seq}`;
  const a = o.agent ?? agent;
  const tc = { ctx, agentId: a.id, runId, sessionId: o.sessionId, skills: [], activated: new Map(), labels: new Map(), depth: 0, chain: [a.id], mcpServers: [], approvalPolicy: new Map(), ...o.tc } as unknown as ToolContext;
  const unreg = registerRun({ runId, ctx, agent: a, tc, sessionId: o.sessionId, turns: 0, ...o.rec });
  const unset = setActiveRun(o.sessionId, runId);
  return () => {
    unset();
    unreg();
  };
}
// 根 conversation（子 Agent 的子 conversation 按子运行的登记取，见 run-state.ts）
const input = { conversationId: 1 as never, agent: {} as never, env: undefined, shown: {}, read: {} as never } as PromptInput;
async function render(sections: PromptSection[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const s of sections) {
    const t = await s.render(input, cc);
    if (t !== undefined) out.set(s.key, s.tag === false ? t : `<${s.key}>\n${t}\n</${s.key}>`);
  }
  return out;
}
/** 段落之间的空行数不同不算差别（section 之间由 pi-ai 用一个空行连接） */
const norm = (s: string) => s.replace(/\n+/g, "\n").trim();

test("buildSystemPrompt 就是 systemPromptParts 原样连接（逐字符）", () => {
  const cfg = { ...agent.data, soloMode: true };
  const args: Parameters<typeof buildSystemPrompt> = [cfg, [skill], [{ name: "m", content: "c" }], [{ name: "子", description: "d" }], undefined, { role: "main" }, "<ontology>x</ontology>"];
  assert.equal(buildSystemPrompt(...args), systemPromptParts(...args).map((p) => p.text).join(""));
});

test("各 section 拼起来与旧整段拼接等价；顺序按 KUMI_SECTION_KEYS；key 正确", async () => {
  const sessionId = "ses_prompt_full";
  const done = startRun({ sessionId, tc: { ontology: rt, noOneToAnswer: true }, rec: { mention: { role: "main" } } });
  try {
    const rec = (await import("../server/engine/durable/run-state.ts")).currentRun(sessionId)!;
    const inputs = await P.gatherPromptInputs(agent, ctx, rec);
    const old = buildSystemPrompt(inputs.cfg, inputs.skills, inputs.memories, inputs.subAgents, inputs.sandboxSkills, inputs.mention, inputs.ontologySection || undefined) + (await personalMemoryPrompt(rec.runId)) + NO_ONE_TO_ANSWER_PROMPT;
    const sections = P.kumiPromptSections(sessionId);
    assert.deepEqual(sections.map((s) => s.key), [...P.KUMI_SECTION_KEYS]);
    const got = await render(sections);
    assert.equal(norm([...got.values()].join("\n\n")), norm(old));
    // 每节都在、内容对得上
    assert.equal(got.get("agent-instructions"), "你是测试助手。");
    assert.match(got.get("constraints")!, /^## 运行约束/);
    assert.match(got.get("ontology")!, /^<ontology core=/);
    assert.match(got.get("skills")!, /<name>campaign-brief<\/name>/);
    assert.match(got.get("agent-memory")!, /主色是蓝色/);
    assert.match(got.get("sandbox")!, /^## 沙箱/);
    assert.match(got.get("sub-agents")!, /数据助手：查数据/);
    assert.match(got.get("mention")!, /^## 会话里的其他 Agent/);
    assert.match(got.get("workspace-assets")!, /^## 工作空间资产/);
    assert.match(got.get("no-one-to-answer")!, /^## 没有人能回答问题/);
    assert.equal(got.has("solo"), false);
    assert.equal(got.has("build-mode"), false);
    // 缓存友好：没有日期
    assert.doesNotMatch([...got.values()].join(""), /\d{4}-\d{2}-\d{2}/);
  } finally {
    done();
  }
});

test("section key 不与同会话装的其他扩展重名（pi-durable 按 key 合并，后装的同名 section 会吞掉前面的）", async () => {
  const { kumiPromptExtension } = await import("../server/engine/durable/extensions.ts");
  const mine = new Set(P.kumiSystemPromptExtension("ses_prompt_keys").sections!.map((s) => s.key));
  const others = (kumiPromptExtension({ uiTail: async () => null }).sections ?? []).map((s) => s.key);
  assert.deepEqual(others.filter((k) => mine.has(k)), []);
});

test("appendRequestTail：末尾是系统 section 更新时追加在它前面的工具结果上，不另起一条用户消息", () => {
  const tr = { role: "toolResult", toolCallId: "c1", toolName: "x", content: [{ type: "text", text: "ok" }], isError: false, timestamp: 1 } as unknown as Message;
  const sys = { role: "system", sections: { "personal-memory": null }, timestamp: 2 } as unknown as Message;
  const out = P.appendRequestTail([tr, sys], "TAIL");
  assert.equal(out.length, 2);
  assert.equal(out[1], sys);
  assert.deepEqual((out[0] as { content: { text: string }[] }).content.map((b) => b.text), ["ok", "TAIL"]);
  // 最后一条非系统消息是助手消息：追加一条用户消息
  const asst = { role: "assistant", content: [{ type: "text", text: "hi" }], timestamp: 3 } as unknown as Message;
  const out2 = P.appendRequestTail([asst, sys], "TAIL");
  assert.equal(out2.length, 3);
  assert.equal(out2[2].role, "user");
});

test("requestLanguage：onYield 续轮写进记录的提醒（中文固定文字）不算用户的话，英文用户仍是英文", async () => {
  const { TOOL_REMINDERS } = await import("../shared/run-guard.ts");
  const u = (text: string) => ({ role: "user", content: [{ type: "text", text }], timestamp: 1 }) as unknown as Message;
  const asst = { role: "assistant", content: [{ type: "text", text: "Let me build the KPI card now." }], timestamp: 2 } as unknown as Message;
  assert.equal(P.requestLanguage([u("Show me a KPI card of total spend."), asst, u(TOOL_REMINDERS.intent.zh)], "zh"), "en");
  assert.equal(P.requestLanguage([u(TOOL_REMINDERS.intent.zh)], "ja"), "ja", "只有提醒时用界面语言");
});

test("Solo：有 Solo 一节、没有「没有人能回答问题」；技能目录 section 恒为中文框架（按消息语言换在 beforeRequest）", async () => {
  const sessionId = "ses_prompt_solo";
  const soloAgent = (await addResource(ctx, "agent", "Solo", { ...baseCfg(), soloMode: true, skillIds: [skill.id] })) as Resource<AgentConfig>;
  const done = startRun({ sessionId, agent: soloAgent, tc: { noOneToAnswer: true }, rec: { locale: "en" } });
  try {
    const got = await render(P.kumiPromptSections(sessionId));
    assert.match(got.get("solo")!, /^## Solo 模式/);
    assert.equal(got.has("no-one-to-answer"), false);
    assert.equal(got.has("ontology"), false);
    assert.equal(got.has("agent-memory"), false);
    assert.match(got.get("skills")!, /^## 可用技能/);
  } finally {
    done();
  }
});

test("本体基准问题评估：只出评估规则与本体两节", async () => {
  const sessionId = "ses_prompt_eval";
  const done = startRun({ sessionId, tc: { ontology: rt, ontologyEval: { id: coreId, draft: false } } });
  try {
    const got = await render(P.kumiPromptSections(sessionId));
    assert.deepEqual([...got.keys()], ["agent-instructions", "ontology"]);
    assert.equal(got.get("agent-instructions"), P.ONTOLOGY_EVAL_PROMPT);
    const rec = (await import("../server/engine/durable/run-state.ts")).currentRun(sessionId)!;
    const inputs = await P.gatherPromptInputs(agent, ctx, rec);
    assert.equal([...got.values()].join("\n\n"), P.ONTOLOGY_EVAL_PROMPT + "\n\n" + inputs.ontologySection);
  } finally {
    done();
  }
});

test("没有当前运行时每节都是 undefined；出错不抛（只是这一节没有）", async () => {
  const got = await render(P.kumiPromptSections("ses_prompt_none"));
  assert.equal(got.size, 0);
  const sessionId = "ses_prompt_broken";
  // 坏掉的运行记录：tc.labels 缺失（本体摘要那步会抛）、ctx 指向不存在的工作空间
  const done = startRun({ sessionId, tc: { ontology: rt, labels: undefined as never } });
  try {
    const sections = P.kumiPromptSections(sessionId);
    const r = await render(sections);
    assert.equal(r.has("ontology"), false, "本体摘要失败：这一节不加");
    assert.equal(r.get("agent-instructions"), "你是测试助手。");
  } finally {
    done();
  }
  const done2 = startRun({ sessionId, rec: { agent: { id: "x", data: null } as never } });
  try {
    for (const s of P.kumiPromptSections(sessionId)) assert.equal(await s.render(input, cc), undefined, s.key);
  } finally {
    done2();
  }
});

test("withSystemPreamble：规则与日期接在第一条 system 消息最前面；每条 system 消息的技能目录框架换语言；没有 system 时插一条", () => {
  const skills = "## 可用技能\n下面这些技能是做特定任务的详细说明。任务和某个技能的描述对得上时，先读它的全文再做。技能文件里的相对路径按技能目录（SKILL.md 所在的目录）解析。\n\n<available_skills>\n</available_skills>\n读取技能全文请调用 load_skill(name)；技能包内引用文件请调用 read_skill_file(name, path)。";
  const head = { role: "system", content: "", sections: { "agent-instructions": "你是 A", skills }, timestamp: 0 } as unknown as Message;
  const user = { role: "user", content: "hi", timestamp: 1 } as unknown as Message;
  const patch = { role: "system", content: "", sections: { skills }, timestamp: 2 } as unknown as Message;
  const out = P.withSystemPreamble([head, user, patch], "PRE\n\n", "en");
  assert.equal(getCurrentSystemPrompt(out as never).split("\n\n")[0], "PRE");
  assert.match(getCurrentSystemPrompt(out as never), /^PRE\n\n你是 A\n\n## Available skills/);
  assert.match(((out[2] as unknown as { sections: { skills: string } }).sections.skills), /^## Available skills/);
  assert.equal(out[1], user);
  assert.equal(((head as unknown as { sections: { skills: string } }).sections.skills), skills, "原消息不改");
  const withContent = P.withSystemPreamble([{ ...head, content: "BASE" } as unknown as Message], "PRE\n\n", "zh");
  assert.match(getCurrentSystemPrompt(withContent as never), /^PRE\n\nBASE\n\n你是 A\n\n## 可用技能/);
  const none = P.withSystemPreamble([user], "PRE\n\n", "zh");
  assert.equal(none.length, 2);
  assert.equal(getCurrentSystemPrompt(none as never), "PRE");
});

test("真实 Harness（faux）：section 进系统提示词；beforeRequest 在系统提示词最前面加语言规则 / 今天、末尾加提醒，不入记录", async () => {
  const sessionId = "ses_prompt_harness";
  const done = startRun({ sessionId, rec: { locale: "en", timeZone: "Asia/Tokyo" } });
  try {
    const faux = fauxProvider();
    const models = createModels();
    models.setProvider(faux.provider);
    const registry = createRegistry();
    const now = () => new Date("2026-10-13T20:00:00Z");
    registry.install(P.kumiSystemPromptExtension(sessionId, now));
    const harness = await Harness.open(new MemoryStorage(), { models, registry, settings: {} }, cc);
    const root = await harness.root(cc, { agent: { model: { provider: "faux", modelId: "faux-1" } } });
    harness.resume();
    const seen: { system: string; messages: Message[] }[] = [];
    const reply = (text: string) => (context: { messages: Message[] }) => {
      seen.push({ system: getCurrentSystemPrompt(context.messages as never), messages: context.messages.filter((m) => m.role !== "system") });
      return fauxAssistantMessage([fauxText(text)]);
    };
    faux.setResponses([reply("好的") as never, reply("再见") as never]);
    for (const content of ["你好", "再问一句"]) {
      const sub = await root.submit({ type: "input", content }, cc);
      assert.equal((await sub.wait(cc)).status, "done");
    }
    assert.equal(seen.length, 2);
    const text = (m: Message) => (typeof m.content === "string" ? m.content : (m.content as { type: string; text?: string }[]).map((b) => (b.type === "text" ? b.text : "")).join(""));
    // 系统提示词：最前面是回复语言规则与今天（用户语言是中文，判断出来的优先于界面语言；日期按东京），之后是各 section
    assert.ok(seen[0].system.startsWith(LANGUAGE_RULES.zh));
    assert.match(seen[0].system, /^## 回复语言\n[\s\S]*\n## 今天\n[^\n]*2026-10-14[^\n]*\n\n你是测试助手。/);
    assert.match(seen[0].system, /## 运行约束/);
    assert.match(seen[0].system, /<name>campaign-brief<\/name>/);
    // 末尾：只有回复语言提醒
    const last = text(seen[0].messages.at(-1)!);
    assert.equal(last, "你好" + LANGUAGE_REMINDERS.zh);
    // 第二次请求：上一条用户消息里没有尾巴（不入记录），只有最后一条有
    const users = seen[1].messages.filter((m) => m.role === "user").map(text);
    assert.equal(users[0], "你好");
    assert.ok(users[1].startsWith("再问一句") && users[1].includes(LANGUAGE_REMINDERS.zh));
    // 记录里没有尾巴
    const entries = (await root.entries({}, 1000, undefined, cc)).items;
    assert.doesNotMatch(JSON.stringify(entries), /## 今天|回复语言/);
    await harness.close(cc);
  } finally {
    done();
  }
});
