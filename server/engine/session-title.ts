/**
 * 会话自动命名（spec §15.2）。
 *
 * 第一次运行时，api.ts 先用 provisionalTitle() 把输入按词组边界截到 32 字（加「…」）作为临时名；
 * 如果 Agent 用的是真实模型，这里再异步调用它的模型生成一个不超过 16 字的标题。
 * 写回用"比较并交换"：只有会话名仍等于那个临时名时才改——用户在此期间手动改过名就不覆盖。
 * 失败只记日志；演示模式不调用模型。调用方不 await（fire-and-forget）。
 */
import { repo } from "../db/data-source.ts";
import { Assets, Sessions } from "../db/entities.ts";
import { now, resource, resourceSecret, type Context } from "../store";
import { modelFor, streamOptionsFor } from "../runtime";
import { meteredStream } from "../billing/meter.ts";
import { canStartWithProvider } from "../billing/credits.ts";
import { safeFetch } from "../network";
import type { AgentConfig } from "../../shared/types";
import { detectTextLocale, type Locale } from "../../shared/i18n/index.ts";
import { clipTitle, plainTitle } from "../../shared/session-title.ts";

export { provisionalTitle } from "../../shared/session-title.ts";

export const TITLE_MAX = 16;

// i18n-ignore：发给模型的提示词，按用户输入的语言各写一份
const TITLE_PROMPT: Record<Locale, string> = {
  zh: "你负责给营销与增长团队的工作空间里的对话起标题。用不超过 16 个字概括用户这次的任务，尽量沿用原文里的词，不要删掉词开头或结尾的字（「从零搭建」不能写成「零搭建」），也不要加原文里没有的意思。这里 Meta、Google、TikTok、Shopify 等指广告或电商平台，「花了多少」是广告花费（不是股价、市值）。只输出标题本身，不要标点、引号或解释。",
  en: "You write titles for conversations in a marketing and growth team's workspace. Summarize the user's task in at most 6 words, keeping the original wording where possible, never cutting words short and never adding meaning that isn't there. Here Meta, Google, TikTok, Shopify and the like are ad or e-commerce platforms, and \"how much did we spend\" means ad spend (not stock price or market value). Output only the title itself, with no punctuation, quotes or explanation.",
  ja: "あなたはマーケティング・グロースチームのワークスペースの会話にタイトルを付けます。ユーザーの依頼を 16 文字以内で要約し、できるだけ原文の語をそのまま使い、語の先頭や末尾を削らず、原文にない意味を足さないでください。ここでは Meta・Google・TikTok・Shopify などは広告や EC のプラットフォームで、「いくら使った」は広告費です（株価や時価総額ではありません）。タイトルだけを出力してください。句読点、引用符、説明は不要です。",
};
export const titlePromptFor = (lang: Locale) => TITLE_PROMPT[lang];
/** 起标题的调用参数：不要随机性（走查 8：默认温度下模型把「从零搭建」缩成「零搭建」） */
export const TITLE_STREAM_OPTIONS = { maxTokens: 32, temperature: 0 } as const;
/** 标题长度上限：中文、日文按字，英文按字符（不在单词中间断开） */
const TITLE_LIMIT: Record<Locale, number> = { zh: TITLE_MAX, ja: TITLE_MAX, en: 40 };

/**
 * 标题里冒出原文没有的金融说法（真实复测 r13：「昨天 Meta 花了多少」被起成「Meta昨日股价表现」——起标题的调用只看到一句话，
 * 把 Meta 当成了上市公司）：股价、股票、市值……原文里没有就不用这个标题，保留临时标题（按原文截的，至少不会错）
 */
const DRIFT = /股价|股票|股市|市值|股份|stock|share price|market cap|株価|株式|時価総額/i;
export const driftsFrom = (title: string, input: string): boolean => {
  const m = DRIFT.exec(title);
  return !!m && !new RegExp(m[0], "i").test(input);
};

/** 清洗模型返回：取第一个非空行，去掉"标题："前缀、首尾引号括号、句末标点，超长按词组边界截断加「…」；清洗后为空返回 null。 */
export function sanitizeTitle(raw: string, lang: Locale = "zh"): string | null {
  let t =
    (raw || "")
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find(Boolean) ?? "";
  // Markdown 符号（「## 结论」「**周报**」）先去掉（走查 K-41）
  t = plainTitle(t);
  t = t.replace(/^(标题|题目|title|タイトル)\s*[:：]\s*/i, "");
  t = t.replace(/^["'“”‘’「」『』《》【】\s]+|["'“”‘’「」『』《》【】\s]+$/g, "");
  t = t.replace(/[。．.！!？?；;，,、]+$/u, "").trim();
  if (!t) return null;
  // 超长时在词组边界截断并加「…」（英文不把单词截成半个）
  return clipTitle(t, TITLE_LIMIT[lang]);
}

export type TitleDeps = {
  /** ref：这是哪个会话、哪个 Agent 的标题（计量记 sourceRef = 会话 id） */
  complete: (ctx: Context, agent: AgentConfig, input: string, ref?: { sessionId: string; agentId: string }) => Promise<string>;
};

async function completeWithAgentModel(ctx: Context, agent: AgentConfig, input: string, ref?: { sessionId: string; agentId: string }): Promise<string> {
  const provider = await resource(ctx, agent.providerId, "provider");
  const apiKey = await resourceSecret(ctx, provider.id);
  // Kumi 模型（计费 B1）的 Key 在平台：streamFor 自己现取
  if (!apiKey && provider.data?.protocol !== "kumi") throw new Error("模型连接没有 API Key");
  // 积分（计费 B3）：Kumi 模型积分用完时不起标题（调用方静默保留临时标题）
  await canStartWithProvider(ctx, provider, agent.model);
  const model = modelFor(provider, agent.model || "", 32);
  // 计量（计费 B2）：标题这一次模型请求记在触发的人名下，source = title
  const result = await meteredStream(provider, { workspaceId: ctx.workspaceId, userId: ctx.userId, source: "title", sourceRef: ref?.sessionId ?? null, agentId: ref?.agentId ?? null })(
    model as any,
    {
      systemPrompt: TITLE_PROMPT[detectTextLocale(input)],
      messages: [{ role: "user", content: input.slice(0, 2000), timestamp: now() }],
    },
    {
      apiKey,
      ...TITLE_STREAM_OPTIONS,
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
    const row = await resource(ctx, agentId, "agent");
    // Kumi 行上不写死连接（稳定性反馈 I8）：按「Kumi 助手」设置与工作空间默认现算，与运行同一条路径
    const { isKumi, kumiModelFor } = await import("./kumi");
    const agent = isKumi(row) ? { ...(row.data as AgentConfig), ...(await kumiModelFor(ctx.workspaceId, row.data as AgentConfig)) } : (row.data as AgentConfig);
    if (!agent.providerId || agent.providerId === "demo") return;
    const raw = await deps.complete(ctx, agent, input, { sessionId, agentId });
    const title = sanitizeTitle(raw, detectTextLocale(input));
    // 留一条原文，标题不对劲时能看到模型到底返回了什么
    if (process.env.KUMI_DEBUG_TITLE) console.info("[session-title]", JSON.stringify({ raw: raw.slice(0, 80), title }));
    if (title && driftsFrom(title, input)) {
      console.warn("[session-title] 标题加了原文没有的意思，保留临时标题：", title);
      return;
    }
    if (title && title !== provisional) await applyTitle(ctx, sessionId, provisional, title);
  } catch (e) {
    // 计费的 402（积分用完、套餐不含这个档位……）：静默保留临时标题
    if ((e as { status?: number }).status === 402) return;
    console.warn("[session-title] 自动命名失败：", (e as Error).message);
  }
}
