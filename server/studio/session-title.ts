/**
 * 会话自动命名（spec §15.2）。
 *
 * 第一次运行时，api.ts 仍然先把"新会话"截断成输入的前 32 个字作为临时名；
 * 如果 Agent 用的是真实模型，这里再异步调用它的模型生成一个不超过 16 字的标题。
 * 写回用"比较并交换"：只有会话名仍等于那个临时名时才改——用户在此期间手动改过名就不覆盖。
 * 失败只记日志；演示模式不调用模型。调用方不 await（fire-and-forget）。
 */
import { repo } from "../db/data-source.ts";
import { Assets, Sessions } from "../db/entities.ts";
import { now, resource, resourceSecret, type Context } from "../store";
import { modelFor, streamFor, streamOptionsFor } from "../runtime";
import { safeFetch } from "../network";
import type { AgentConfig } from "../../shared/types";
import { detectTextLocale, type Locale } from "../../shared/i18n/index.ts";

export const TITLE_MAX = 16;

// i18n-ignore：发给模型的提示词，按用户输入的语言各写一份
const TITLE_PROMPT: Record<Locale, string> = {
  zh: "你负责给对话起标题。用不超过 16 个字概括用户这次的任务，只输出标题本身，不要标点、引号或解释。",
  en: "You write titles for conversations. Summarize the user's task in at most 6 words. Output only the title itself, with no punctuation, quotes or explanation.",
  ja: "あなたは会話にタイトルを付けます。ユーザーの依頼を 16 文字以内で要約し、タイトルだけを出力してください。句読点、引用符、説明は不要です。",
};
export const titlePromptFor = (lang: Locale) => TITLE_PROMPT[lang];
/** 标题长度上限：中文、日文按字，英文按字符（不在单词中间断开） */
const TITLE_LIMIT: Record<Locale, number> = { zh: TITLE_MAX, ja: TITLE_MAX, en: 40 };

/** 清洗模型返回：取第一个非空行，去掉"标题："前缀、首尾引号括号、句末标点，截到 16 字；清洗后为空返回 null。 */
export function sanitizeTitle(raw: string, lang: Locale = "zh"): string | null {
  let t =
    (raw || "")
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find(Boolean) ?? "";
  t = t.replace(/^(标题|题目|title|タイトル)\s*[:：]\s*/i, "");
  t = t.replace(/^["'“”‘’「」『』《》【】\s]+|["'“”‘’「」『』《》【】\s]+$/g, "");
  t = t.replace(/[。．.！!？?；;，,、]+$/u, "").trim();
  if (!t) return null;
  const chars = Array.from(t);
  if (chars.length <= TITLE_LIMIT[lang]) return t;
  const cut = chars.slice(0, TITLE_LIMIT[lang]).join("");
  // 英文：退到最后一个空格，不把单词截成半个
  if (lang === "en") return cut.slice(0, cut.lastIndexOf(" ") > 0 ? cut.lastIndexOf(" ") : cut.length).trim();
  return cut;
}

export type TitleDeps = {
  complete: (ctx: Context, agent: AgentConfig, input: string) => Promise<string>;
};

async function completeWithAgentModel(ctx: Context, agent: AgentConfig, input: string): Promise<string> {
  const provider = await resource(ctx, agent.providerId, "provider");
  const apiKey = await resourceSecret(ctx, provider.id);
  if (!apiKey) throw new Error("模型连接没有 API Key");
  const model = modelFor(provider, agent.model || "", 32);
  const result = await streamFor(provider)(
    model as any,
    {
      systemPrompt: TITLE_PROMPT[detectTextLocale(input)],
      messages: [{ role: "user", content: input.slice(0, 2000), timestamp: now() }],
    },
    {
      apiKey,
      maxTokens: 32,
      signal: AbortSignal.timeout(15000),
      fetch: safeFetch as typeof fetch,
      ...streamOptionsFor(provider, {}),
      maxRetries: 0,
    },
  ).result();
  if (["error", "aborted"].includes(result.stopReason)) throw new Error(result.errorMessage || "模型调用失败");
  return result.content
    .filter((c: { type: string }) => c.type === "text")
    .map((c: { type: string; text?: string }) => c.text ?? "")
    .join("");
}

/** 比较并交换：只有名字仍是 provisional 时才改成 title。返回是否写入。不改 updatedAt，避免会话列表重新排序。 */
export async function applyTitle(ctx: Context, sessionId: string, provisional: string, title: string): Promise<boolean> {
  const r = await repo(Sessions).update(
    { id: sessionId, workspaceId: ctx.workspaceId, name: provisional },
    { name: title },
  );
  if (!Number(r.affected ?? 0)) return false;
  // 资产库里的会话名跟着改（列表、搜索用）；不改 updatedAt
  await repo(Assets).update({ id: sessionId, workspaceId: ctx.workspaceId }, { name: title });
  return true;
}

export async function maybeGenerateTitle(
  ctx: Context,
  sessionId: string,
  agentId: string,
  input: string,
  provisional: string,
  deps: TitleDeps = { complete: completeWithAgentModel },
): Promise<void> {
  try {
    const agent = (await resource(ctx, agentId, "agent")).data as AgentConfig;
    if (!agent.providerId || agent.providerId === "demo") return;
    const title = sanitizeTitle(await deps.complete(ctx, agent, input), detectTextLocale(input));
    if (title && title !== provisional) await applyTitle(ctx, sessionId, provisional, title);
  } catch (e) {
    console.warn("[session-title] 自动命名失败：", (e as Error).message);
  }
}
