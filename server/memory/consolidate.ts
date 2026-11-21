// 后台整理（设计 docs/superpowers/specs/2026-10-12-personal-memory-design.md §4）：用户说的「默默梳理的 agent」。
//
// 触发：顶层运行结束（server/memory/index.ts 订阅 onRunFinished）→ ensureJob(工作空间, "memory", 会话 id, 运行结束 + 30 分钟)。
// 处理（scheduler 认领后调 consolidateSession）：
//   1. 会话还在、是发起人自己的真实会话（kind = conversation）、发起人还在工作空间、工作空间与他本人的开关至少开一个；
//   2. 距最后一条消息不到 30 分钟（期间又聊了）→ 改到「最后一条 + 30 分钟」再来；正在运行 → 30 分钟后再来；
//   3. 读「上次整理之后」的新消息（只读用户与助手的文字：工具结果——包括本体里标了个人信息的数据——一律不读）；没有新的用户消息就结束；
//   4. 选模型（平台托管的经济档 → 工作空间默认模型；都没有就跳过）、查积分（用完了跳过，不报错）；
//   5. 让模型产出 {summary, keywords, memories: [add / update / retire]}，计量记 source = memory；
//      add / update 带结构声明（kind、term / aliases / rule、flags，语言无关设计 3.1）；
//      还有没声明结构的旧记忆（用户在设置页写的、改过内容的、上线前的）时，另用一次短调用给最多 20 条补声明（DECLARE_PROMPT，不改内容）；
//   6. 条件更新 session_digests.version（多实例下只有一个能提交）+ 同一事务里写记忆变更；声明缺了 / 标了不该记的 / 格式规则不过的丢掉；
//   7. 改了记忆就在摘要行上记「已更新记忆」的提示（用户下次打开这段对话时看到）。
// 失败（模型报错、超时）抛出：调度器 1 分钟后重试，连续 3 次推迟 1 小时（scheduler.ts 的退避）。
import { inflateRows } from "../blobs/payload.ts";
import { finalAnswerByMessage } from "../../shared/final-answer.ts";
import { humanText } from "../../shared/human-text.ts";
import { In, IsNull } from "typeorm";
import { z } from "zod";
import { getDataSource, repo } from "../db/data-source.ts";
import { Events, Memberships, Runs, SessionDigests, Sessions, UserMemories, type SessionDigestRow } from "../db/entities.ts";
import { now, resource, resourceSecret, resources, transaction, type Context } from "../store";
import { durableMessages } from "../engine/session-read";
import { ensureJob, type JobResult } from "../engine/scheduler";
import { modelFor, streamOptionsFor } from "../runtime";
import { meteredStream } from "../billing/meter.ts";
import { canStartWithProvider } from "../billing/credits.ts";
import { availableManagedModels, defaultManagedModel } from "../billing/kumi-catalog.ts";
import { workspaceDefaultProvider } from "../default-model.ts";
import { safeFetch } from "../network";
import { log } from "../log";
import { MEMORY_CATEGORIES, NO_MEMORY_FLAGS, memoryRejectReason, memoryStructure, normalizeCategory, parseMemoryDeclaration, type MemoryCategory, type MemoryStructure } from "../../shared/personal-memory.ts";
import { lockMemoryOwner, memoryActive, ownMemories, setMemoryStructure, structureColumns, structureOf, writeMemory, type MemoryOwner } from "./store";
import type { Resource } from "../../shared/types";
import { splitUserContent } from "../../shared/references.ts";

export const MEMORY_JOB = "memory";
/** 会话最后一条消息过去多久才整理 */
export const MEMORY_IDLE_MS = 30 * 60_000;
/** 一次整理最多读多少字的新消息（只保留最近的）；每条消息最多多少字 */
const TRANSCRIPT_MAX_CHARS = 12_000;
const MESSAGE_MAX_CHARS = 1_500;
/** 一次整理最多改几条记忆；最多给几条没有结构的旧记忆补声明 */
const MAX_CHANGES = 8;
const MAX_DECLARES = 20;
/** 整理一次最多输出多少 tokens（每条记忆带结构声明，比只写内容长） */
const MAX_OUTPUT_TOKENS = 2000;
const SUMMARY_MAX = 400;
/** 一次模型调用最长等多久（定时任务本身 120 秒超时） */
const MODEL_TIMEOUT_MS = 60_000;

/** 运行结束后排一次整理（已经排着的：空闲时取较早的时间；处理函数自己会把时间推到「最后一条 + 30 分钟」） */
export async function scheduleConsolidation(workspaceId: string, sessionId: string, lastActivity: number): Promise<void> {
  await ensureJob(workspaceId, MEMORY_JOB, sessionId, lastActivity + MEMORY_IDLE_MS);
}

// ---------------------------------------------------------------- 模型

export type MemoryCompletion = { text: string };
/** 整理用的补全：system + user 两段，返回模型的文字。测试与走查可以替换（_setMemoryCompleterForTests） */
export type MemoryCompleter = (req: { system: string; user: string; signal: AbortSignal }) => Promise<MemoryCompletion>;

let completerOverride: ((ctx: Context, owner: MemoryOwner, sessionId: string, agentId: string) => Promise<MemoryCompleter | null>) | undefined;
/** 测试用：替换整理用的模型（返回 null = 没有可用的模型） */
export function _setMemoryCompleterForTests(f: typeof completerOverride): void {
  completerOverride = f;
}

/**
 * 整理用哪个模型：工作空间有平台托管的连接、且有可用的经济档模型 → 用它（便宜）；否则工作空间默认模型；都没有（只有演示模型）→ null。
 * 积分用完 / 套餐不含这一档 → 抛 402（调用方跳过这次整理）。
 */
async function pickModel(ctx: Context, owner: MemoryOwner): Promise<{ provider: Resource; model: string } | null> {
  const providers = await resources(ctx, "provider").catch(() => [] as Resource[]);
  const kumi = providers.find((p) => p.data?.protocol === "kumi");
  if (kumi) {
    const def = defaultManagedModel();
    const economy = def?.tier === "economy" ? def : availableManagedModels().find((m) => m.tier === "economy");
    if (economy) {
      await canStartWithProvider({ ...ctx, userId: owner.userId }, kumi, economy.id);
      return { provider: kumi, model: economy.id };
    }
  }
  const p = await workspaceDefaultProvider(ctx);
  if (!p) return null;
  const model = String(p.data?.model || "");
  await canStartWithProvider({ ...ctx, userId: owner.userId }, p, model);
  return { provider: p, model };
}

async function completerFor(ctx: Context, owner: MemoryOwner, sessionId: string, agentId: string): Promise<MemoryCompleter | null> {
  if (completerOverride) return completerOverride(ctx, owner, sessionId, agentId);
  const picked = await pickModel(ctx, owner);
  if (!picked) return null;
  const { provider, model: modelId } = picked;
  const apiKey = await resourceSecret(ctx, provider.id).catch(() => "");
  if (!apiKey && provider.data?.protocol !== "kumi") return null;
  return async ({ system, user, signal }) => {
    const model = modelFor(provider, modelId, MAX_OUTPUT_TOKENS);
    // 计量（计费 B2）：source = memory，记在对话的主人名下，sourceRef = 会话
    const result = await meteredStream(provider, { workspaceId: owner.workspaceId, userId: owner.userId, source: "memory", sourceRef: sessionId, agentId })(
      model as any,
      { systemPrompt: system, messages: [{ role: "user", content: user, timestamp: now() }] },
      { apiKey, maxTokens: MAX_OUTPUT_TOKENS, temperature: 0, signal: AbortSignal.any([signal, AbortSignal.timeout(MODEL_TIMEOUT_MS)]), fetch: safeFetch as typeof fetch, ...streamOptionsFor(provider, {}), maxRetries: 1 },
    ).result();
    if (["error", "aborted"].includes(result.stopReason)) throw new Error(result.errorMessage || "模型调用失败");
    return { text: result.content.filter((c: { type: string }) => c.type === "text").map((c: { type: string; text?: string }) => c.text ?? "").join("") };
  };
}

// ---------------------------------------------------------------- 提示词与解析

// i18n-ignore：发给模型的固定指令
export const CONSOLIDATE_PROMPT = `你在后台默默整理一位用户和 AI 助手的对话，目的是让助手以后更了解这位用户。你不和用户说话，只输出 JSON。

做两件事：
1. 更新「关于用户」的记忆：从这段新对话里找出关于用户本人的、长期有用的信息——
   - role（角色）：他的职位、负责什么、团队；
   - project（项目）：他在做的、会持续一段时间的项目或业务；
   - preference（偏好）：他喜欢的回答方式、格式、语气、工具；
   - routine（常做的事）：他经常让助手做的事、固定的工作节奏；
   - other（其他）：其他长期有用的背景。
   和已有记忆对照：说的是同一件事就用 update 改写那一条（以新的说法为准）；已有记忆被这段对话明确否定了、或用户说要忘掉它，就 retire；真正新的才 add。没有值得记的就给空数组。
   不要记：密钥、Token、密码；邮箱、手机号、证件号这类个人信息；别人的个人信息；具体的业务数字（花费、金额、转化率、ROAS 等，会变，以本体为准）；一次性的请求（「帮我写本周周报」本身不记，但「周报喜欢用表格」要记；只限今天 / 这次的要求不是偏好——「这次的复盘先按周汇总」不记，也不要去掉「这次」改写成「用户希望复盘按周汇总」）；对用户的猜测。
   每条一句话，不超过 60 字；一条只说一件事，一个说法的定义单独一条。
   Write each memory's content in the language the user writes in in this conversation, in the third person: Spanish → "El usuario …", English → "The user …", Korean → "사용자는 …"; Chinese only when the user writes Chinese. Keep the user's own terms as written. The Chinese examples in this prompt only show the format.
   每条 add / update 都声明结构（服务端只按声明判断，不读内容猜）：
   - kind (pick one): definition = the memory narrows or changes what one of the user's words / metrics counts, with a condition, time window, scope or exclusion ("new customer = first order within 90 days", "stock only counts active, tracked variants", "conversions = all-channel purchases, 7-day click"); test: would the number come out different from the default? If not, it is not a definition. format_rule = how numbers must be written (units, decimals). preference = how they like answers or work done. fact = anything else: role, project, rules for alerts / budgets, and statements that only confirm the default ("spend has only the platform-reported basis", "ROAS is platform-reported only").
   - definition only: term = the word or phrase being defined, exactly as the user says it; aliases = the shorter words the user would actually type for it (「转化」 for 「Meta购买转化」), the same term in English and the user's other languages, and any other term this same memory redefines (e.g. 「停投线」); never a metric the memory merely mentions (the ROAS in "stop line = ROAS below 1 for 2 days" is not redefined); rule = the definition in one short clause. format_rule: rule.
   - flags (all six booleans): secret = password / token / API key / credential; others_pii = another person's contact details or private information; business_number = a specific business figure or target that changes; one_off = the user limited it to now / today / this time / this one report — that is not a preference, even if you reword it without the time limit; reply_language = it is about which language the user writes in or wants answers in (the reply language follows each message, so it is never saved); accepted_choice = it only records that the user accepted, went along with or did not object to a basis, scope, exclusion or explanation the assistant chose — a basis preference is saved only when the user stated it as their own lasting rule. Mark them honestly: any true = not saved.
2. 写这段对话的摘要：用户想做什么、得出了什么结论、有什么后续，不超过 150 字；再给 3–8 个检索关键词。若给了这段对话之前的摘要，把它和新内容合并成一份。

只输出一个 JSON 对象，不要解释，格式（memories 的 content 用用户在对话里用的语言写，见上）：
{"summary":"…","keywords":["…"],"memories":[{"action":"add","category":"preference","content":"用户……","confidence":0.8,"kind":"preference","flags":{"secret":false,"others_pii":false,"business_number":false,"one_off":false,"reply_language":false,"accepted_choice":false}},{"action":"add","category":"other","content":"用户说的新客指 90 天内首单的客户","kind":"definition","term":"新客","aliases":["新客户","new customer"],"rule":"90 天内首次下单","flags":{"secret":false,"others_pii":false,"business_number":false,"one_off":false,"reply_language":false,"accepted_choice":false}},{"action":"update","ref":"m1","content":"用户……","kind":"fact","flags":{"secret":false,"others_pii":false,"business_number":false,"one_off":false,"reply_language":false,"accepted_choice":false}},{"action":"retire","ref":"m2"}]}`;

const opSchema = z.object({
  action: z.enum(["add", "update", "retire"]),
  ref: z.string().max(20).optional(),
  category: z.string().max(40).optional(),
  content: z.string().max(2000).optional(),
  confidence: z.number().optional(),
  // 结构声明：原样留给 parseMemoryDeclaration 核对（类型不对按没声明）
  kind: z.unknown().optional(),
  term: z.unknown().optional(),
  aliases: z.unknown().optional(),
  rule: z.unknown().optional(),
  flags: z.unknown().optional(),
});
const outSchema = z.object({
  summary: z.string().max(4000).optional().default(""),
  keywords: z.array(z.string().max(60)).max(30).optional().default([]),
  memories: z.array(opSchema).max(40).optional().default([]),
});
export type ConsolidateOutput = z.infer<typeof outSchema>;

/** 模型的回复 → 结构化结果（容忍 ```json 围栏、前后多余的话）；解析不了返回 null */
export function parseConsolidation(text: string): ConsolidateOutput | null {
  const s = String(text ?? "");
  const start = s.indexOf("{");
  const end = s.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const r = outSchema.safeParse(JSON.parse(s.slice(start, end + 1)));
    return r.success ? r.data : null;
  } catch {
    return null;
  }
}

// 给没有结构的旧记忆补声明（只标结构，不改内容）。单独一次短调用：和整理放在一起时模型顾不上、判得也粗（评估 WP4：
// 82 条演示记忆一起整理时把「花费指标只有一个口径」标成定义）。给模型看的说明用英文（设计 3.1 原则 5）
export const DECLARE_PROMPT = `You label a user's saved memories for an AI analytics assistant, so the assistant can match them later. Output one JSON object only.
For each memory give kind:
- definition: it narrows or changes what one of the user's words or metrics counts, with a condition, time window, scope or exclusion ("new customer = first order within 90 days", "stock only counts active, tracked variants", "conversions = all-channel purchases, 7-day click"). Test: would the number come out different from the default? If not, it is not a definition.
- format_rule: how numbers must be written (units, decimals).
- preference: how they like answers or work done.
- fact: anything else: role, project, alert / budget / automation rules, and statements that only confirm a default ("spend has only the platform-reported basis", "ROAS is platform-reported only").
For a definition also give term (the word being defined, as written in the memory), aliases (the shorter words a user would actually type for it, e.g. 「转化」 for 「Meta购买转化」; the same term in English and in other languages; every other term this same memory redefines, e.g. a stock memory that also says how out-of-stock / low-stock is counted redefines those too) and rule (one short clause). Every alias must name the thing being redefined: a metric that only appears inside the rule (ROAS in "stop line = ROAS below 1 for 2 days", or "ROAS is platform-only") is not an alias. For a format_rule give rule.
Format: {"declarations":[{"ref":"m1","kind":"fact"},{"ref":"m2","kind":"definition","term":"…","aliases":["…"],"rule":"…"}]}`;

const declareSchema = z.object({ declarations: z.array(z.object({ ref: z.string().max(20), kind: z.unknown().optional(), term: z.unknown().optional(), aliases: z.unknown().optional(), rule: z.unknown().optional() })).max(60).default([]) });

/** 补声明的输入：一行一条（ref + 原文） */
export function buildDeclareInput(memories: { ref: string; content: string }[]): string {
  return memories.map((m) => `${m.ref} ${m.content}`).join("\n");
}

/** 补声明的回复 → ref → 结构（核对不过的丢掉；不看 flags——这些记忆已经在了，标结构不决定留不留） */
export function parseDeclarations(text: string): Map<string, MemoryStructure> {
  const out = new Map<string, MemoryStructure>();
  const s = String(text ?? "");
  const start = s.indexOf("{");
  const end = s.lastIndexOf("}");
  if (start < 0 || end <= start) return out;
  try {
    const r = declareSchema.safeParse(JSON.parse(s.slice(start, end + 1)));
    if (!r.success) return out;
    for (const d of r.data.declarations) {
      const p = parseMemoryDeclaration({ ...d, flags: NO_MEMORY_FLAGS });
      if (p.ok && !out.has(d.ref)) out.set(d.ref, memoryStructure(p.decl));
    }
  } catch {
    return out;
  }
  return out;
}

type Line = { role: string; text: string; at: number };
/** 已有记忆在输入里的标签：类别，有结构时加上 kind（定义写出说法），update 时照着保留或改正 */
function memoryLabel(m: { category: string; structure?: MemoryStructure | null }): string {
  const st = m.structure;
  if (!st) return `[${m.category}]`;
  return `[${m.category} · ${st.kind}${st.kind === "definition" && st.term ? ` ${st.term}` : ""}]`;
}

export function buildConsolidationInput(o: { memories: { ref: string; category: string; content: string; structure?: MemoryStructure | null }[]; previousSummary: string; lines: Line[] }): string {
  // 只留最近的部分：从后往前装，装满为止
  const kept: string[] = [];
  let used = 0;
  for (const l of [...o.lines].reverse()) {
    // i18n-ignore：给模型看的对话标签
    const row = `${l.role === "user" ? "用户" : "助手"}：${l.text.slice(0, MESSAGE_MAX_CHARS)}`;
    if (used + row.length > TRANSCRIPT_MAX_CHARS && kept.length) break;
    kept.unshift(row);
    used += row.length;
  }
  // i18n-ignore：给模型看的输入框架
  return [
    "已有记忆（ref、类别与结构、内容）：",
    o.memories.length ? o.memories.map((m) => `${m.ref} ${memoryLabel(m)} ${m.content}`).join("\n") : "（无）",
    "",
    "这段对话之前的摘要：",
    o.previousSummary || "（无）",
    "",
    "新对话：",
    kept.join("\n"),
  ].join("\n");
}

// ---------------------------------------------------------------- 处理一段会话

/** 一条消息给整理看的文字：用户消息去掉附件、引用、卡片动作、点名这些结构化块，只留用户自己说的话 */
export function memoryLineText(role: string, content: string): string {
  const raw = String(content ?? "");
  return (role === "user" ? splitUserContent(raw).text : raw).trim();
}

export type ConsolidateOutcome =
  | { status: "done"; added: number; updated: number; retired: number; rejected: number; declared: number }
  | { status: "later"; at: number }
  | { status: "skipped"; reason: string }
  | { status: "conflict" };

/**
 * 整理一段会话（定时任务的处理函数调它）。ctx 是工作空间的系统身份；now 是调度器的时钟（测试时钟可注入）。
 * 返回值给调度器：later → 到那个时间再来；其余 → 做完了（删掉任务），除非期间又有了新消息。
 */
/** 这些顶层运行里由 owner 发起的（run_started.startedBy；老运行没记发起人的按会话主人算——会话主人就是 owner） */
async function runsStartedBy(owner: MemoryOwner, runIds: string[]): Promise<Set<string>> {
  const out = new Set<string>();
  if (!runIds.length) return out;
  const evs = (await inflateRows(owner.workspaceId, await repo(Events).find({ where: { workspaceId: owner.workspaceId, runId: In(runIds), type: "run_started" }, select: { id: true, runId: true, data: true } }), "data")) as { runId: string; data: string }[];
  const by = new Map<string, string | undefined>();
  for (const e of evs) {
    try {
      by.set(e.runId, (JSON.parse(e.data) as { startedBy?: string }).startedBy);
    } catch {
      by.set(e.runId, undefined);
    }
  }
  for (const id of runIds) {
    const who = by.get(id);
    if (who === owner.userId || (by.has(id) && who === undefined)) out.add(id);
  }
  return out;
}

export async function consolidateSession(ctx: Context, sessionId: string, at: number, signal: AbortSignal): Promise<ConsolidateOutcome> {
  const s = await repo(Sessions).findOne({ where: { id: sessionId, workspaceId: ctx.workspaceId }, select: { id: true, workspaceId: true, agentId: true, kind: true, createdBy: true, activeRun: true, lastFinishedAt: true, updatedAt: true, appRef: true } });
  if (!s) return { status: "skipped", reason: "session_gone" };
  if (s.kind !== "conversation" || s.appRef || !s.createdBy) return { status: "skipped", reason: "not_personal" };
  const owner: MemoryOwner = { workspaceId: ctx.workspaceId, userId: s.createdBy };
  if (!(await repo(Memberships).existsBy({ workspaceId: owner.workspaceId, userId: owner.userId }))) return { status: "skipped", reason: "not_member" };
  const active = await memoryActive(owner);
  if (!active.memory && !active.chatHistory) return { status: "skipped", reason: "off" };
  if (s.activeRun) return { status: "later", at: at + MEMORY_IDLE_MS };
  const last = Number(s.lastFinishedAt ?? s.updatedAt ?? 0);
  if (last + MEMORY_IDLE_MS > at) return { status: "later", at: last + MEMORY_IDLE_MS };

  // 整理进度：没有就建一行（version 0）。之后的提交以这次读到的 version 为条件
  await repo(SessionDigests).createQueryBuilder().insert().values({ sessionId, workspaceId: owner.workspaceId, userId: owner.userId, agentId: s.agentId, summary: "", keywords: "", upTo: 0, version: 0, noticeCount: 0, noticeAt: null, updatedAt: at }).orIgnore().execute();
  const digest = (await repo(SessionDigests).findOne({ where: { sessionId, workspaceId: owner.workspaceId } })) as SessionDigestRow | null;
  if (!digest || digest.userId !== owner.userId) return { status: "skipped", reason: "digest_owner" };
  const upTo = Number(digest.upTo ?? 0);

  const runs = (await repo(Runs).find({ where: { workspaceId: owner.workspaceId, sessionId, lane: IsNull() }, select: { id: true, createdAt: true, finishedAt: true }, order: { createdAt: "ASC" } })) as { id: string; createdAt: number; finishedAt: number | null }[];
  const all = await durableMessages(ctx, sessionId, runs);
  // 只读会话主人自己发起的那几轮（安全复审 J）：会话分享给别人编辑后，别人发的消息与给他的回答不进主人的记忆
  const mine = await runsStartedBy(owner, runs.map((r) => r.id));
  // 只读用户与助手的文字：工具结果（含本体里标了个人信息的数据）、隐藏的系统说明一律不读。
  // 助手只读每次运行的最终回答：工具调用之间的过程话（「我先看一眼文档」）不是要记住的内容（shared/final-answer.ts）
  const answers = finalAnswerByMessage(all);
  const lines: Line[] = all
    .filter((m) => (m.role === "user" || m.role === "assistant") && Number(m.createdAt) > upTo && mine.has(m.runId))
    .map((m) => ({ role: m.role, text: memoryLineText(m.role, m.role === "assistant" ? (answers.get(m.id) ?? m.content) : m.content), at: Number(m.createdAt) }))
    .filter((l) => l.text);
  if (!lines.some((l) => l.role === "user")) return { status: "skipped", reason: "nothing_new" };
  // 用户自己说过的话：里面的词写进记忆不算实现细节（「记住我的账号叫 john_doe」）
  const userSaid = lines.filter((l) => l.role === "user").map((l) => l.text).join("\n");
  const newUpTo = Math.max(upTo, ...lines.map((l) => l.at));

  let complete: MemoryCompleter | null;
  try {
    complete = await completerFor(ctx, owner, sessionId, s.agentId);
  } catch (e) {
    // 积分用完、套餐不含这一档：跳过这次整理，不报错（新消息留着，下次运行结束后再排）
    if ((e as { status?: number }).status === 402) return { status: "skipped", reason: "credits" };
    throw e;
  }
  if (!complete) return { status: "skipped", reason: "no_model" };

  const existing = active.memory ? await ownMemories(owner) : [];
  const refs = new Map(existing.map((m, i) => [`m${i + 1}`, m]));
  const input = buildConsolidationInput({
    memories: [...refs].map(([ref, m]) => ({ ref, category: m.category, content: m.content, structure: structureOf(m) })),
    previousSummary: digest.summary,
    lines,
  });
  const reply = await complete({ system: CONSOLIDATE_PROMPT, user: input, signal });
  const out = parseConsolidation(reply.text);
  if (!out) throw new Error("整理结果不是有效的 JSON");
  // 没有结构的旧记忆：这次改写 / 停用的不补（内容要变），其余最近确认的先补，最多 20 条；补声明失败不影响整理
  const touched = new Set(out.memories.map((o) => o.ref).filter(Boolean));
  const undeclared = [...refs].filter(([ref, m]) => !structureOf(m) && !touched.has(ref)).slice(0, MAX_DECLARES);
  let declarations = new Map<string, MemoryStructure>();
  if (undeclared.length)
    try {
      const d = await complete({ system: DECLARE_PROMPT, user: buildDeclareInput(undeclared.map(([ref, m]) => ({ ref, content: m.content }))), signal });
      declarations = parseDeclarations(d.text);
    } catch (e) {
      log.warn("记忆补声明失败，下次整理再补", { workspaceId: owner.workspaceId, sessionId, error: e instanceof Error ? e.message : String(e) });
    }

  const summary = active.chatHistory ? humanText(out.summary).trim().slice(0, SUMMARY_MAX) : "";
  const keywords = active.chatHistory ? [...new Set(out.keywords.map((k) => k.trim()).filter(Boolean))].slice(0, 12).join(" ") : "";
  let added = 0;
  let updated = 0;
  let retired = 0;
  let rejected = 0;
  let declared = 0;
  const committed = await transaction(async () => {
    // 同一个人的记忆写入串行化：两段会话同时整理时，后一段等前一段提交后再判相似、算上限（store.ts writeMemory）
    await lockMemoryOwner(owner);
    // 条件更新：version 还是读到的那个才提交（别的实例已经处理过这一段就放弃，记忆一条不写）
    const r = await repo(SessionDigests)
      .createQueryBuilder()
      .update()
      .set({ version: () => `${q("version")} + 1`, upTo: newUpTo, summary: summary || digest.summary, keywords: keywords || digest.keywords, updatedAt: at, agentId: s.agentId })
      .where(`${q("sessionId")} = :sid AND ${q("workspaceId")} = :ws AND ${q("version")} = :v`, { sid: sessionId, ws: owner.workspaceId, v: digest.version })
      .execute();
    if (!Number(r.affected ?? 0)) return false;
    if (!active.memory) return true;
    // 给没有结构的旧记忆补声明：只补结构，不改内容、不算「已更新记忆」
    for (const [ref, st] of declarations) {
      const m = refs.get(ref);
      if (m && !structureOf(m) && (await setMemoryStructure(owner, m.id, st, at))) declared++;
    }
    for (const op of out.memories.slice(0, MAX_CHANGES)) {
      if (op.action === "retire") {
        const m = op.ref ? refs.get(op.ref) : undefined;
        if (!m) continue;
        const d = await repo(UserMemories).delete({ id: m.id, workspaceId: owner.workspaceId, userId: owner.userId });
        if (Number(d.affected ?? 0)) retired++;
        continue;
      }
      const content = String(op.content ?? "").trim();
      // 没声明 ≠ 没问题：缺了 kind / flags 的不写（fail-closed）；标了不该记的、格式规则不过的也不写
      const d = parseMemoryDeclaration(op);
      if (!d.ok || memoryRejectReason(content, { agentWritten: true, question: userSaid, flags: d.decl.flags })) {
        rejected++;
        continue;
      }
      const structure = memoryStructure(d.decl);
      const target = op.action === "update" && op.ref ? refs.get(op.ref) : undefined;
      if (target) {
        // 冲突时以新的为准：改写那一条，来源换成这次的对话
        const category: MemoryCategory = op.category && (MEMORY_CATEGORIES as readonly string[]).includes(normalizeCategory(op.category)) ? normalizeCategory(op.category) : normalizeCategory(target.category);
        await repo(UserMemories).update({ id: target.id, workspaceId: owner.workspaceId, userId: owner.userId }, { content, category, sourceSessionId: sessionId, confirmedAt: at, updatedAt: at, origin: "auto", ...structureColumns(structure) });
        updated++;
        continue;
      }
      const w = await writeMemory(owner, { content, category: op.category ?? "other", sourceSessionId: sessionId, origin: "auto", confidence: op.confidence, userText: userSaid, structure, flags: d.decl.flags }, at);
      if (!w.ok) rejected++;
      else if (w.action === "created") added++;
      else updated++;
    }
    const changed = added + updated + retired;
    if (changed) await repo(SessionDigests).update({ sessionId, workspaceId: owner.workspaceId }, { noticeCount: changed, noticeAt: at });
    return true;
  });
  if (!committed) return { status: "conflict" };
  log.info("记忆整理完成", { workspaceId: owner.workspaceId, sessionId, added, updated, retired, rejected, declared });
  return { status: "done", added, updated, retired, rejected, declared };
}

const q = (c: string) => getDataSource().driver.escape(c);

/**
 * 定时任务的处理函数：做完（或不用做）删掉任务；要晚点再来就返回时间；做完之后发现期间又有新消息（运行在整理途中结束），按新的最后一条再排。
 */
export async function memoryJobHandler(ctx: Context, sessionId: string, o: { now: number; signal: AbortSignal }): Promise<JobResult> {
  const before = await repo(Sessions).findOne({ where: { id: sessionId, workspaceId: ctx.workspaceId }, select: { id: true, lastFinishedAt: true } });
  const r = await consolidateSession(ctx, sessionId, o.now, o.signal);
  if (r.status === "later") return { nextRunAt: r.at };
  const after = await repo(Sessions).findOne({ where: { id: sessionId, workspaceId: ctx.workspaceId }, select: { id: true, lastFinishedAt: true } });
  if (r.status !== "skipped" && after?.lastFinishedAt && Number(after.lastFinishedAt) > Number(before?.lastFinishedAt ?? 0)) return { nextRunAt: Number(after.lastFinishedAt) + MEMORY_IDLE_MS };
  return { nextRunAt: null };
}
