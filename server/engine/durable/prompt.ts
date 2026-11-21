// durable 轨道的系统提示词（迁移计划 docs/superpowers/plans/2026-10-13-pi-durable-migration.md §3「system prompt section」、
// §4「隐藏提示钩子」、§5.2 R2）。
//
// 旧运行时在 harness.ts 的 systemPrompt 回调里整段拼接（buildSystemPrompt + 关于你 + 没人回答），每次请求整段重发；
// pi-durable 的系统提示词由扩展的 section 组成，按 key 只重发变了的。这里把同一份拼接拆成 section：
// 内容来自 server/runtime.ts 的 systemPromptParts（buildSystemPrompt 就是把它们原样连起来），数据收集用
// gatherPromptInputs（旧 harness 回调也改用它），两条运行时同一份实现。
//
// section（全部 tag: false，按这个顺序；与旧拼接的段落顺序一致，搭建模式预留在最后）：
//   agent-instructions  Agent 指令（cfg.prompt）；本体基准问题评估时换成 ONTOLOGY_EVAL_PROMPT
//   constraints         运行约束
//   ontology            本体目录（ontologyCatalog）/ 本体摘要（ontologySummary）
//   skills              技能目录（section 里是中文框架；beforeRequest 按这条消息的语言换，见文末）
//   agent-memory        Agent 记忆（memoryEnabled 时）
//   sandbox             沙箱（sandboxTools 时）
//   solo                Solo 模式（会话的确认方式 / Agent 设置）
//   sub-agents          可委派的子 Agent
//   mention             @ 点名（被点名 / 主 Agent）
//   workspace-assets    工作空间资产
//   personal-memory     个人记忆「关于你」（取代 extensions.ts 的 kumiPromptExtension 里那一节）。key 不能叫 about-you：pi-durable
//                       按 key 把所有扩展的 section 合成一张表（agent.js），后装的同名 section 覆盖先装的，kumi-prompt 的
//                       about-you（没给 aboutYou 时恒为空）装在后面，会把这一节整个吞掉
//   no-one-to-answer    没有人能回答问题（API Key、应用 / 外部发起；Solo 时不加）
//   build-mode          搭建模式（server/engine/build-modes.ts buildModeSectionText；只给 Kumi，只在切换模式时变）
// 本体基准问题评估（tc.ontologyEval）只出 agent-instructions（评估规则）与 ontology 两节。
//
// 每个 section 自己兜底：没有当前运行（currentRun）或任何一步失败都返回 undefined，不抛。
// 子 Agent（call_agent，恢复批 V3）跑在同一个 Harness 的子 conversation 上：section 与语言钩子按 conversationId 取子运行的登记，
// 系统提示词就是子 Agent 自己的（指令、技能、记忆、子 Agent 列表都按子 Agent）。
// 每次请求变的东西（今天的日期、回复语言规则、技能目录框架的语言、回复语言提醒）不放 section（会打掉缓存），由 kumiLanguageHook
// 在 beforeRequest 里改这次请求：规则与日期放系统提示词最前面、提醒追加在最后一条消息末尾（与旧运行时同一布局，不入记录）。
import { defineExtension, hook, section, GenerationTask, type Extension, type HookRegistration, type PromptSection } from "@earendil-works/pi-durable";
import type { Message } from "@earendil-works/pi-ai";
import { awaitRun, currentRun, signalOf } from "./run-state.ts";
import type { RunRecord } from "../run-context.ts";
import { agentMemories, systemPromptParts, type SystemPromptPartKey } from "../../runtime.ts";
import { builtinSkillsFor, INTERACTIVE_SKILL_NAMES } from "../builtin-skills.ts";
import { sessionApprovalMode } from "../approval-mode.ts";
import { hiddenOwnerHook } from "./hidden-owner.ts";
import { ontologyCatalog, ontologySummary } from "../../ontology/summary.ts";
import { personalMemoryPrompt } from "../../memory/inject.ts";
import { NO_ONE_TO_ANSWER_PROMPT } from "../interactive.ts";
import { appendToLastMessage, languageReminderFor, systemPreamble } from "../language-reminder.ts";
import { resource, type Context } from "../../store.ts";
import { isKumiConfig, kumiDelegateDirectory } from "../../../shared/assistant.ts";
import { buildModeSectionText } from "../build-modes.ts";
import type { AgentConfig, Resource } from "../../../shared/types.ts";

/** 本体的基准问题评估（计划 M2-6）：只有 <ontology> 和这句规则，不带 Agent 自己的指令、技能、记忆 */
// i18n-ignore：给模型看的固定指令（基准问题评估，计划 M2-6）
export const ONTOLOGY_EVAL_PROMPT =
  "你在回答本体的基准问题。只用本体工具（describe_ontology、resolve_entity、query_objects、compute_metric）回答；数字要来自工具结果。答不了时直接说缺什么（哪个指标、哪类数据、哪个集成），不要编。问题要你改东西（暂停、调预算等）时，先找到对象，再调对应的本体动作工具（onto_…）：评估只记录计划、不执行；被拦下就说明原因。";

export const KUMI_SYSTEM_PROMPT = "kumi-system-prompt";

const warn = (what: string, e: unknown) => console.warn(`[prompt] ${what}：` + (e instanceof Error ? e.message : String(e)));

// ---------------------------------------------------------------- 数据收集（两条运行时共用）

/** 拼系统提示词要的东西（buildSystemPrompt / systemPromptParts 的参数，加上评估与没人回答两个开关） */
export type PromptInputs = {
  /** Agent 配置；会话设了确认方式时 soloMode 按它改过 */
  cfg: AgentConfig;
  skills: Resource[];
  memories: { name: string; content: string }[];
  subAgents: { name: string; description: string }[];
  sandboxSkills?: RunRecord["tc"]["sandboxSkills"];
  mention?: RunRecord["mention"];
  /** 本体目录 / 摘要；生成失败或没有时为空串 */
  ontologySection: string;
  ontologyEval: boolean;
  noOneToAnswer: boolean;
};

/**
 * 按「这次运行」收集系统提示词的输入（原 harness.ts systemPrompt 回调里的那段，搬到这里两条运行时共用）。
 * 任何一步失败都退化：技能查不到就跳过，记忆读失败就为空，本体摘要失败就不加。rec 为空时只按 agent / ctx。
 */
export async function gatherPromptInputs(agent: Resource<AgentConfig>, ctx: Context, rec?: RunRecord): Promise<PromptInputs> {
  const a = agent;
  const c = ctx;
  const sk: Resource[] = [];
  for (const sid of a.data.skillIds || []) {
    try {
      sk.push(await resource(c, sid, "skill"));
    } catch (e) {
      console.warn(`[harness] 技能 ${sid} 读取失败，系统提示词跳过它：` + (e instanceof Error ? e.message : String(e)));
    }
  }
  try {
    // 没有卡片的运行（API Key、应用 / 外部发起）不列交互卡片的技能：它们教的工具这次用不了
    const noCards = rec?.tc.showCard === false;
    for (const builtin of await builtinSkillsFor(c, a.data))
      if (!sk.some((s) => s.name === builtin.name) && !(noCards && (INTERACTIVE_SKILL_NAMES as readonly string[]).includes(builtin.name))) sk.push(builtin);
  } catch {
    /* 读不到就不列，不让系统提示词拼接失败 */
  }
  // 这次运行临时使用的技能（输入框 `/` 选的、没绑定在 Agent 上的）也列进技能目录
  for (const s of rec?.tc.skills ?? []) if (rec?.tc.adHocSkillIds?.has(s.id) && !sk.some((x) => x.name === s.name)) sk.push(s);
  // 会话的确认方式（server/engine/approval-mode.ts）决定要不要 Solo 一节；没设置时跟随 Agent
  const mode = rec ? await sessionApprovalMode(c.workspaceId, rec.sessionId, rec.runId) : null;
  const cfg = mode ? { ...a.data, soloMode: mode === "solo" } : a.data;
  let memories: { name: string; content: string }[] = [];
  if (a.data.memoryEnabled) {
    try {
      memories = (await agentMemories(c, a.id)).slice(0, 20).map((m) => ({ name: m.name, content: m.data.content }));
    } catch (e) {
      console.warn("[harness] 记忆读取失败，本轮不注入记忆：" + (e instanceof Error ? e.message : String(e)));
    }
  }
  const subAgents: { name: string; description: string }[] = [];
  for (const aid of a.data.subAgentIds || []) {
    try {
      const child = (await resource(c, aid, "agent")) as Resource<AgentConfig>;
      subAgents.push({ name: child.name, description: child.data.description ?? "" });
    } catch {
      /* 失效绑定跳过 */
    }
  }
  // Kumi 委派全部已发布 Agent 时名单可能很长：压成有字数预算的目录（shared/assistant.ts kumiDelegateDirectory）
  const subAgentList = isKumiConfig(a.data) ? kumiDelegateDirectory(subAgents) : subAgents;
  // 绑定的本体摘要（运行开始时固定的版本，内容确定）：任何一步失败都不加这一节，不影响运行
  let ontologySection = "";
  try {
    // 主助手 Kumi 的目录模式（server/ontology/kumi-scope.ts）：场景多于一个时只放目录，细节用 describe_ontology 按需取
    if (rec?.tc.ontologyCatalog) ontologySection = ontologyCatalog(rec.tc.ontologyCatalog.entries, rec.locale ?? "zh", { rt: rec.tc.ontology, reportGaps: rec.tc.labels.has("report_ontology_gap"), rules: rec.tc.labels.has("create_rule") });
    else if (rec?.tc.ontology) ontologySection = ontologySummary(rec.tc.ontology, rec.locale ?? "zh", { reportGaps: rec.tc.labels.has("report_ontology_gap"), rules: rec.tc.labels.has("create_rule") });
  } catch (e) {
    console.warn("[harness] 本体摘要生成失败，本轮不加：" + (e instanceof Error ? e.message : String(e)));
  }
  return {
    cfg,
    skills: sk,
    memories,
    subAgents: subAgentList,
    sandboxSkills: rec?.tc.sandboxSkills,
    mention: rec?.mention,
    ontologySection,
    ontologyEval: !!rec?.tc.ontologyEval,
    noOneToAnswer: !!rec?.tc.noOneToAnswer,
  };
}

/** systemPromptParts 按收集到的输入展开 */
export function promptParts(p: PromptInputs): { key: SystemPromptPartKey; text: string }[] {
  return systemPromptParts(p.cfg, p.skills, p.memories, p.subAgents, p.sandboxSkills, p.mention, p.ontologySection || undefined);
}

/** 没有人能回答问题一节要不要加（Solo 已有自己的一节） */
export const needsNoOneToAnswer = (p: PromptInputs): boolean => p.noOneToAnswer && p.cfg.soloMode !== true;

// ---------------------------------------------------------------- section

/** section key → systemPromptParts 的段 */
const PART_SECTIONS: [string, SystemPromptPartKey][] = [
  ["agent-instructions", "instructions"],
  ["constraints", "constraints"],
  ["ontology", "ontology"],
  ["skills", "skills"],
  ["agent-memory", "memories"],
  ["sandbox", "sandbox"],
  ["solo", "solo"],
  ["sub-agents", "sub-agents"],
  ["mention", "mention"],
  ["workspace-assets", "workspace-assets"],
];

/** section 的 key，按渲染顺序 */
export const KUMI_SECTION_KEYS = [...PART_SECTIONS.map(([k]) => k), "personal-memory", "no-one-to-answer", "build-mode"] as const;

/**
 * 搭建模式一节（server/engine/build-modes.ts）：Kumi 自己回答时按会话的搭建标记（tc.build，start_build / end_build 运行中改写）给出；
 * 进行中写这种搭建的做法，日常问答只有一行怎么进入。被 @ 的 Agent、子 Agent、普通 Agent 没有这一节。
 */
export function buildModeSection(rec: RunRecord): string | undefined {
  const kumi = isKumiConfig(rec.tc.effectiveCfg) && !rec.parentRunId && rec.mention?.role !== "mentioned";
  if (!kumi) return undefined;
  return buildModeSectionText(rec.tc.build, { kumi, role: rec.ctx.role, runStartedAt: rec.startedAt, modules: rec.tc.modulesOn });
}

/**
 * 搭建模式一节 + 落地页搭建（改页面、看数据都在这里）时来源企划的前提信息：这页是从企划做成的，带上它当背景
 * （server/plans/handoff.ts pagePlanBackground，概念 §5 第 23 条）。不是从企划来的页面、别的搭建与原来一样。
 */
export async function buildModeSectionWithPlan(rec: RunRecord): Promise<string | undefined> {
  const text = buildModeSection(rec);
  const bg = text ? await planBackgroundFor(rec) : null;
  return bg ? `${text}\n\n${bg}` : text;
}

const clean = (t: string | undefined | null): string | undefined => t?.trim() || undefined;

/** 每次运行查一次（同一次运行的多次请求复用；企划在运行中途改了下一次运行再带新的） */
const planBackgrounds = new WeakMap<RunRecord, { pageId: string; text: Promise<string | null> }>();
function planBackgroundFor(rec: RunRecord): Promise<string | null> {
  const b = rec.tc.build;
  const pageId = b?.active && b.kind === "landing_page" ? b.target?.id : undefined;
  if (!pageId) return Promise.resolve(null);
  const hit = planBackgrounds.get(rec);
  if (hit?.pageId === pageId) return hit.text;
  const text = import("../../plans/handoff.ts").then((H) => H.pagePlanBackground(rec.ctx, pageId)).catch((e) => (warn("来源企划的背景没取到", e), null));
  planBackgrounds.set(rec, { pageId, text });
  return text;
}

/**
 * Kumi 的系统提示词 section。同一次请求准备里 section 依次渲染：第一节（agent-instructions）重新收集一次输入，
 * 后面各节复用这次收集的结果（同一会话同一时刻只有一次运行）。
 */
export function kumiPromptSections(sessionId: string): PromptSection[] {
  // 按运行记：父运行与子 Agent（子 conversation）可能同时在准备请求，各用各的
  const cache = new WeakMap<RunRecord, Promise<PromptInputs>>();
  const inputsFor = (rec: RunRecord, fresh: boolean): Promise<PromptInputs> => {
    let inputs = cache.get(rec);
    if (fresh || !inputs) cache.set(rec, (inputs = gatherPromptInputs(rec.agent, rec.ctx, rec)));
    return inputs;
  };
  /** 包一层：没有当前运行、出错都返回 undefined */
  const guarded = (key: string, fn: (rec: RunRecord) => Promise<string | undefined> | string | undefined): PromptSection =>
    section(
      key,
      async (input, context) => {
        // 子 Agent 的子 conversation 用子运行自己的登记（恢复批 V3；重启后可能要等 call_agent 重跑补登记）
        const rec = await awaitRun(sessionId, input.conversationId, { signal: signalOf(context) });
        if (!rec) return undefined;
        try {
          return clean(await fn(rec));
        } catch (e) {
          warn(`系统提示词「${key}」一节生成失败，本轮不加`, e);
          return undefined;
        }
      },
      { tag: false },
    );

  const parts = PART_SECTIONS.map(([key, part], i) =>
    guarded(key, async (rec) => {
      const inputs = await inputsFor(rec, i === 0);
      if (inputs.ontologyEval) {
        if (part === "instructions") return ONTOLOGY_EVAL_PROMPT;
        if (part === "ontology") return inputs.ontologySection;
        return undefined;
      }
      // 技能目录恒为中文框架（缓存友好）；按这条消息的语言换框架在 beforeRequest（withSystemPreamble）
      return promptParts(inputs).find((p) => p.key === part)?.text;
    }),
  );
  return [
    ...parts,
    // 个人记忆「关于你」（server/memory/inject.ts）：本人在自己的真实会话里才有；读不到就不加
    guarded("personal-memory", async (rec) => ((await inputsFor(rec, false)).ontologyEval ? undefined : personalMemoryPrompt(rec.runId))),
    // 没有人能回答问题（API Key、应用 / 外部发起；Solo 已有自己的一节）：按合理假设继续并写明假设（交互卡片 §3.1）
    guarded("no-one-to-answer", async (rec) => {
      const inputs = await inputsFor(rec, false);
      return !inputs.ontologyEval && needsNoOneToAnswer(inputs) ? NO_ONE_TO_ANSWER_PROMPT : undefined;
    }),
    guarded("build-mode", async (rec) => ((await inputsFor(rec, false)).ontologyEval ? undefined : buildModeSectionWithPlan(rec))),
  ];
}

// ---------------------------------------------------------------- 回复语言与今天的日期（每次请求）
//
// 与旧运行时同一布局（server/engine/language-reminder.ts 的 createLanguageReminderHook）：系统提示词最前面是回复语言规则 +
// 今天的日期（systemPreamble），最后一条消息末尾是回复语言提醒。规则与提醒语言无关（不猜用户的语言，交给模型看用户的话）。
// durable 的 request.messages 开头就是 pi.system 条目重放出的 role:"system" 消息（content + sections，pi-ai 先 content 后
// sections 拼成系统提示词），beforeRequest 复制这条消息改它的 content——只改这次请求，不入记录。section 本身不带日期，
// 同一天前缀不变，缓存照样命中。

const plainText = (c: unknown): string =>
  typeof c === "string" ? c : Array.isArray(c) ? c.map((b: { type?: string; text?: string }) => (b?.type === "text" ? (b.text ?? "") : "")).join("") : "";

type SystemMsg = { role: "system"; content?: unknown; sections?: Record<string, string | null>; timestamp?: number };
const isSystem = (m: unknown): m is SystemMsg => (m as { role?: string })?.role === "system";

/**
 * 系统提示词前面加 preamble：第一条 system 消息的 content 前面接上 preamble（原有 content 接在后面；content 为空时 pi-ai
 * 用「\n\n」把它与各 section 连起来，所以去掉 preamble 末尾的空行）。没有 system 消息时在最前面插一条。
 */
export function withSystemPreamble(messages: readonly Message[], preamble: string): Message[] {
  const first = messages.findIndex(isSystem);
  if (first < 0) return [{ role: "system", content: preamble.trimEnd(), timestamp: 0 } as unknown as Message, ...messages];
  return messages.map((m, i) => {
    if (i !== first) return m;
    const content = plainText((m as SystemMsg).content);
    return { ...m, content: content ? preamble + content : preamble.trimEnd() } as unknown as Message;
  });
}

/**
 * 在消息末尾追加一段：最后一条用户消息 / 工具结果就追加在它的内容后面；末尾的系统 section 更新（pi.system，比如工具调用后
 * 「关于你」变了）跳过去，追加在它前面那条上——不能另起一条用户消息，否则工具结果后面多出一轮「用户说话」，模型会当作新问题
 * 重来一遍（personal-memory「forget_memory」那例就是这样一直重复调用）。最后一条非系统消息是助手消息时才追加一条用户消息。
 */
export function appendRequestTail(messages: readonly Message[], text: string): Message[] {
  let i = messages.length - 1;
  while (i >= 0 && isSystem(messages[i])) i--;
  const at = messages[i];
  if (at && (at.role === "user" || at.role === "toolResult"))
    return [...appendToLastMessage(messages.slice(0, i + 1) as Message[], text), ...messages.slice(i + 1)];
  return [...messages, { role: "user", content: [{ type: "text", text }], timestamp: Date.now() }];
}

/**
 * beforeRequest：系统提示词最前面加回复语言规则与今天的日期（按发送人的时区），最后一条消息末尾加回复语言提醒（都语言无关）。
 * 只影响这次请求，不入记录。
 */
export function kumiLanguageHook(sessionId: string, now: () => Date = () => new Date()): HookRegistration {
  return hook(GenerationTask, {
    beforeRequest(request, api) {
      try {
        const rec = currentRun(sessionId, api.conversationId);
        const withPreamble = withSystemPreamble(request.messages, systemPreamble(now(), rec?.timeZone));
        return { messages: appendRequestTail(withPreamble, languageReminderFor(rec?.tc.userText, !!rec?.tc.messageBlocks)) };
      } catch (e) {
        warn("回复语言提醒生成失败，本轮不加", e);
        return undefined;
      }
    },
  });
}

/** 系统提示词扩展：section + 语言钩子（宿主按会话装这一个，不再装 kumiPromptExtension 的 about-you） */
export function kumiSystemPromptExtension(sessionId: string, now?: () => Date): Extension {
  // 先去掉不属于这次发起人的隐藏提示（hidden-owner.ts），再加回复语言规则与提醒
  return defineExtension({ name: KUMI_SYSTEM_PROMPT, sections: kumiPromptSections(sessionId), hooks: [hiddenOwnerHook(sessionId), kumiLanguageHook(sessionId, now)] });
}
