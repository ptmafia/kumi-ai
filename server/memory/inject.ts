// 新对话自动带上（设计 docs/superpowers/specs/2026-10-12-personal-memory-design.md §5）：Agent 不用调工具就能用上。
//   a) 「关于你」：每次模型请求的系统提示词里一节（server/engine/harness.ts 的 systemPrompt 追加），按类别与新近度裁剪到约 600 tokens；
//   b) 参考聊天记录：新会话第一条消息时，用这条消息在本人往期对话的摘要里检索，取最相关的 3 段，作为一条隐藏消息
//      （role: custom, display: false：会话里不显示，存进会话、重放与换模型后模型仍看得到）附在用户消息后面；
//      之后的轮次在话题明显变了时再取一次。检索在 ChatHistoryRetriever 接口后面（现在是关键词，以后换语义检索）。
// 只对「本人在自己的真实会话里」生效：API Key、应用发起、评估、调试会话、自动规则的会话都不带。
import { type AgentMessage, type HookHandler } from "../engine/agent-types.ts";
import { In, IsNull } from "typeorm";
import { repo } from "../db/data-source.ts";
import { Assets, Runs, SessionDigests, Sessions } from "../db/entities.ts";
import type { Context } from "../store";
import { runOf, type RunRecord } from "../engine/run-context";
import { branchMessages } from "../engine/session-read";
import { MEMORY_CATEGORY_LABEL, pickForPrompt, queryTokens, scoreText, topicShifted, normalizeCategory } from "../../shared/personal-memory.ts";
import { memoryActive, ownMemories } from "./store";
import { stripContext } from "../../shared/i18n/index.ts";
import { splitUserContent } from "../../shared/references.ts";

// ---------------------------------------------------------------- 资格

type Eligibility = { memory: boolean; chatHistory: boolean };
const eligibleCache = new Map<string, { at: number; value: Promise<Eligibility> }>();
const CACHE_MS = 10 * 60_000;

/** 这次运行带不带个人记忆（按运行缓存：一次运行里的多次模型请求只查一次库） */
export function runEligibility(rec: Pick<RunRecord, "runId" | "ctx" | "sessionId" | "tc">): Promise<Eligibility> {
  const hit = eligibleCache.get(rec.runId);
  const t = Date.now();
  if (hit && t - hit.at < CACHE_MS) return hit.value;
  if (eligibleCache.size > 2000) for (const [k, v] of eligibleCache) if (t - v.at >= CACHE_MS) eligibleCache.delete(k);
  const value = eligibility(rec.ctx, rec.sessionId, !!rec.tc?.ontologyEval).catch(() => ({ memory: false, chatHistory: false }));
  eligibleCache.set(rec.runId, { at: t, value });
  return value;
}

async function eligibility(ctx: Context, sessionId: string, ontologyEval: boolean): Promise<Eligibility> {
  const off = { memory: false, chatHistory: false };
  if (ctx.apiKeyId || ctx.system || !ctx.userId || ontologyEval) return off;
  const s = await repo(Sessions).findOne({ where: { id: sessionId, workspaceId: ctx.workspaceId }, select: { id: true, kind: true, createdBy: true, appRef: true } });
  // 只在本人的真实会话里：别人分享给我、我在里面继续聊的会话也不带我的记忆（会话的主人看得到正文，记忆不能借此露出去）
  if (!s || s.kind !== "conversation" || s.appRef || s.createdBy !== ctx.userId) return off;
  return memoryActive({ workspaceId: ctx.workspaceId, userId: ctx.userId });
}

// ---------------------------------------------------------------- a) 关于你

// i18n-ignore：给模型看的固定说明
const ABOUT_HEADER = "\n## 关于用户（个人记忆）\n以下是从这位用户以往的对话里整理出的了解，可能过时；与用户现在的说法不一致时，以用户现在说的为准。自然地用上，不要逐条复述，也不要说「根据记忆」。用户要你记住什么，用 remember 保存；要你忘掉某条，先用 search_memory 找到它（结果里有 id），再用 forget_memory 删除。\n";

/** 「关于你」一节（没有条目或没开时返回空串） */
export async function aboutYouSection(o: { workspaceId: string; userId: string }): Promise<string> {
  const rows = await ownMemories(o);
  if (!rows.length) return "";
  const { kept, omitted } = pickForPrompt(rows.map((r) => ({ id: r.id, category: normalizeCategory(r.category), content: r.content, confirmedAt: Number(r.confirmedAt) })));
  if (!kept.length) return "";
  return (
    ABOUT_HEADER +
    kept.map((m) => `- ${stripContext(MEMORY_CATEGORY_LABEL[m.category])}：${m.content}`).join("\n") +
    // i18n-ignore：给模型看
    (omitted ? `\n（另有 ${omitted} 条没有列出，需要时用 search_memory 检索。）` : "") +
    "\n"
  );
}

/** harness 的 systemPrompt 里调用：这次运行该带就返回那一节，否则空串；出错一律空串（不影响运行） */
export async function personalMemoryPrompt(runId: string | undefined): Promise<string> {
  try {
    const rec = runId ? runOf(runId) : undefined;
    if (!rec) return "";
    const e = await runEligibility(rec);
    if (!e.memory) return "";
    return await aboutYouSection({ workspaceId: rec.ctx.workspaceId, userId: rec.ctx.userId });
  } catch (err) {
    console.warn("[memory] 关于你读取失败，本轮不注入：" + (err instanceof Error ? err.message : String(err)));
    return "";
  }
}

// ---------------------------------------------------------------- b) 参考聊天记录

export type ChatHistoryHit = { sessionId: string; title: string; at: number; summary: string; score: number };
/** 往期对话的检索：现在是关键词匹配摘要（keywordRetriever），以后换语义检索只要换掉这个实现 */
export interface ChatHistoryRetriever {
  search(q: { workspaceId: string; userId: string; text: string; excludeSessionId: string; limit: number }): Promise<ChatHistoryHit[]>;
}

/** 关键词检索：本人最近 300 段有摘要的对话，标题 + 摘要 + 关键词里命中的关键词数打分，至少命中 2 个（关键词少于 2 个时 1 个） */
export const keywordRetriever: ChatHistoryRetriever = {
  async search({ workspaceId, userId, text, excludeSessionId, limit }) {
    const tokens = queryTokens(text);
    if (!tokens.length) return [];
    const digests = (await repo(SessionDigests).find({ where: { workspaceId, userId }, order: { updatedAt: "DESC" }, take: 300 })).filter((d) => d.summary && d.sessionId !== excludeSessionId);
    if (!digests.length) return [];
    const ids = digests.map((d) => d.sessionId);
    const sessions = new Map((await repo(Sessions).find({ where: { id: In(ids), workspaceId }, select: { id: true, name: true, createdBy: true } })).filter((s) => s.createdBy === userId).map((s) => [s.id, s.name]));
    // 回收站里的对话不再参考
    const live = new Set((await repo(Assets).find({ where: { id: In(ids), workspaceId, deletedAt: IsNull() }, select: { id: true } })).map((a) => a.id));
    const min = Math.min(2, tokens.length);
    return digests
      .filter((d) => sessions.has(d.sessionId) && live.has(d.sessionId))
      .map((d) => ({ sessionId: d.sessionId, title: sessions.get(d.sessionId)!, at: Number(d.updatedAt), summary: d.summary, score: scoreText(tokens, `${sessions.get(d.sessionId)} ${d.summary} ${d.keywords}`) }))
      .filter((h) => h.score >= min)
      .sort((a, b) => b.score - a.score || b.at - a.at)
      .slice(0, limit);
  },
};
let retriever: ChatHistoryRetriever = keywordRetriever;
/** 换检索实现（以后的语义检索；测试） */
export function setChatHistoryRetriever(r: ChatHistoryRetriever | undefined): void {
  retriever = r ?? keywordRetriever;
}

export const CHAT_HISTORY_MESSAGE_TYPE = "kumi.chat_history";
export const CHAT_HISTORY_LIMIT = 3;
/** 块标记：回复语言判断跳过它（server/engine/language-reminder.ts），每次请求挪到所属用户消息前面（server/engine/workspace-assets.ts 的 createAssetHintsTransform） */
export const CHAT_HISTORY_START = "<chat_history>";
export const CHAT_HISTORY_END = "</chat_history>";

const dateOf = (t: number) => new Date(t).toISOString().slice(0, 10);
/** 检索结果 → 给模型的一段说明（标会话标题与日期） */
export function chatHistoryText(hits: ChatHistoryHit[]): string {
  // i18n-ignore：给模型看的说明
  return [
    CHAT_HISTORY_START,
    "（系统附上的往期对话参考，不是用户说的话。这些是这位用户以前和 AI 聊过的、可能相关的内容摘要，可能过时，以用户现在说的为准；用得上就自然地用，用不上就忽略。）",
    ...hits.map((h, i) => `${i + 1}. 「${h.title}」（${dateOf(h.at)}）：${h.summary}`),
    CHAT_HISTORY_END,
  ].join("\n");
}

const promptText = (prompt: AgentMessage[]): string =>
  prompt
    .filter((m) => (m as { role?: string }).role === "user")
    .map((m) => {
      const c = (m as { content?: unknown }).content;
      return typeof c === "string" ? c : Array.isArray(c) ? c.map((b: any) => (b?.type === "text" ? b.text : "")).join("") : "";
    })
    // 附件、引用、点名这些结构化块不参与检索
    .map((t) => splitUserContent(t).text)
    .join("\n")
    .trim();

/** 这次是会话里的第一条消息吗（顶层运行只有这一个） */
async function isFirstTurn(ctx: Context, sessionId: string): Promise<boolean> {
  return (await repo(Runs).count({ where: { workspaceId: ctx.workspaceId, sessionId, lane: IsNull() } })) <= 1;
}

/** 决定这次要不要取参考聊天记录，要就返回那条隐藏消息的正文 */
export async function chatHistoryFor(rec: Pick<RunRecord, "runId" | "ctx" | "sessionId" | "tc" | "parentRunId">, text: string): Promise<string | null> {
  if (rec.parentRunId || !text) return null;
  const e = await runEligibility(rec);
  if (!e.chatHistory) return null;
  if (!(await isFirstTurn(rec.ctx, rec.sessionId))) {
    // 后续轮次：话题明显变了才再取（与之前几句用户消息几乎没有共同关键词）
    const runs = (await repo(Runs).find({ where: { workspaceId: rec.ctx.workspaceId, sessionId: rec.sessionId, lane: IsNull() }, select: { id: true, createdAt: true, finishedAt: true }, order: { createdAt: "ASC" } })) as { id: string; createdAt: number; finishedAt: number | null }[];
    const users = (await branchMessages(rec.ctx, rec.sessionId, "main", runs)).filter((m) => m.role === "user").map((m) => splitUserContent(String(m.content ?? "")).text);
    // 这次的消息在 before_run 之前已经写进会话：比较的是它之前的几句
    if (users.length && users.at(-1)!.includes(text.slice(0, 200))) users.pop();
    const earlier = users.slice(-6);
    if (!topicShifted(text, earlier)) return null;
  }
  const hits = await retriever.search({ workspaceId: rec.ctx.workspaceId, userId: rec.ctx.userId, text, excludeSessionId: rec.sessionId, limit: CHAT_HISTORY_LIMIT });
  return hits.length ? chatHistoryText(hits) : null;
}

/** before_run：需要时把参考聊天记录作为一条隐藏消息附在这次的用户消息后面；出错不影响运行 */
export function createChatHistoryBeforeRun(): HookHandler<"before_run"> {
  return async (event) => {
    try {
      const rec = runOf((event as { runId: string }).runId);
      if (!rec) return undefined;
      const text = await chatHistoryFor(rec, promptText(event.prompt).slice(0, 2000));
      if (!text) return undefined;
      return { messages: [{ role: "custom", customType: CHAT_HISTORY_MESSAGE_TYPE, content: text, display: false, timestamp: Date.now() } as AgentMessage] };
    } catch (err) {
      console.warn("[memory] 参考聊天记录失败，本轮不带：" + (err instanceof Error ? err.message : String(err)));
      return undefined;
    }
  };
}
