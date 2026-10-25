/**
 * 孵化：模板对不上时（docs/superpowers/specs/2026-10-25-h-design.md 第三节）。用户在角色页用一句话说自己做什么，
 * 这里请 Kumi 当前的模型声明孵化内容（JSON，白名单里选），服务端按 shared/hatch.ts planFromDeclared 校验。
 *
 * 不靠规则猜：这句是不是在描述工作、最接近哪个角色、数据来源是什么，都由模型声明；这里只做白名单与长度校验。
 * 调用：与会话同一条连接解析（Kumi 助手设置 / 工作空间默认），温度 0（不接受的模型由采样守卫去掉），最长 30 秒、不重试；计量记在这段上手会话名下（来源「对话」）。
 * 演示模型、没有模型、积分用完、超时、出错、回了读不了的东西 → failed（调用方退回通用模板）。
 */
import { now, resource, resourceSecret, type Context } from "../store";
import { log } from "../log";
import type { Locale } from "../../shared/i18n/index.ts";
import { planFromDeclared, type HatchPlan } from "../../shared/hatch.ts";
import type { AgentConfig } from "../../shared/types.ts";

/** 最长等多久（毫秒）：真实对照里思考型模型 10–20 秒（docs/superpowers/specs/2026-10-25-h-design.md 3.3） */
export const DECLARE_TIMEOUT_MS = 30_000;
/** 输出上限：新一代模型的思考关不掉、也算在输出里（真实对照：Sonnet 5.5 思考 300 tokens 就截断、回空），留足 */
export const DECLARE_MAX_TOKENS = 3000;

// i18n-ignore：发给模型的提示词（语言无关：用户用什么语言写都一样，概括用用户的语言）
const DECLARE_PROMPT = `You set up Kumi, an AI workspace for marketing and growth teams, for a new user. The user wrote one sentence about their work, in any language. This is a quick pick from fixed options: decide at once without deliberating, and reply with one JSON object only, no other text:
{"describes_work": true, "role": "ads", "summary": "...", "sidebar": ["automations"], "today": ["pending", "anomaly", "rule", "connection"], "source": "meta", "source_name": ""}
- describes_work: true if the sentence describes what they do or are responsible for (their job, channels, business or products); false if it is a question, a request, a greeting or anything else.
- role: the closest of "ads" (paid media, buying ads), "ecommerce" (running an online store: sales, orders, stock), "content" (content, social media, website traffic), "lead" (manages a team or wants the overall picture).
- summary: what they do, in the user's language, reusing their own words: at most 20 characters for Chinese or Japanese, at most 6 words otherwise. No quotes.
- sidebar: up to 3 entries they will open most, most important first, from "ontology" (business definitions: how metrics are calculated), "assets" (saved answers, reports and files), "automations" (scheduled reports and alert rules), "connections" (data connections).
- today: the order of their home feed sections, most important first, from "pending" (decisions waiting for them), "anomaly" (unusual changes in key metrics), "rule" (alerts from their rules), "connection" (data connections that need reauthorization). Always include "pending" and "connection".
- source: the main data source they mention: "meta" (Facebook or Instagram ads), "google_ads", "shopify", "ga4" (Google Analytics), "ptengine", "other" (any other platform or tool; put its name in source_name exactly as the user wrote it), or "none" (not mentioned).`;
export const declarePrompt = () => DECLARE_PROMPT;

export type Complete = (ctx: Context, system: string, user: string, signal: AbortSignal) => Promise<string>;
export type DeclareResult = { kind: "work"; plan: HatchPlan } | { kind: "other" } | { kind: "failed" };

/** 用 Kumi 当前的模型回答一次（同 server/engine/session-title.ts 的调用方式）；演示模型 / 没有模型时抛错 */
async function completeWithKumi(ctx: Context, system: string, user: string, signal: AbortSignal, sessionId?: string): Promise<string> {
  const { kumiAgentId, kumiModelFor } = await import("../engine/kumi.ts");
  const row = await resource({ ...ctx, trusted: true }, await kumiAgentId(ctx), "agent");
  const agent = { ...(row.data as AgentConfig), ...(await kumiModelFor(ctx.workspaceId, row.data as AgentConfig)) };
  if (!agent.providerId || agent.providerId === "demo") throw new Error("没有可用的模型");
  const provider = await resource({ ...ctx, trusted: true }, agent.providerId, "provider");
  const apiKey = await resourceSecret({ ...ctx, trusted: true }, provider.id);
  if (!apiKey && provider.data?.protocol !== "kumi") throw new Error("模型连接没有 API Key");
  const { canStartWithProvider } = await import("../billing/credits.ts");
  await canStartWithProvider(ctx, provider, agent.model);
  const { modelFor, streamOptionsFor } = await import("../runtime");
  const { meteredStream } = await import("../billing/meter.ts");
  const { safeFetch } = await import("../network");
  const model = modelFor(provider, agent.model || "", DECLARE_MAX_TOKENS);
  const result = await meteredStream(provider, { workspaceId: ctx.workspaceId, userId: ctx.userId, source: "conversation", sourceRef: sessionId ?? null, agentId: row.id })(
    model as never,
    { systemPrompt: system, messages: [{ role: "user", content: user, timestamp: now() }] },
    { apiKey, maxTokens: DECLARE_MAX_TOKENS, temperature: 0, signal, fetch: safeFetch as typeof fetch, ...streamOptionsFor(provider, {}), maxRetries: 0 },
  ).result();
  if (["error", "aborted"].includes(result.stopReason)) throw new Error(result.errorMessage || "模型调用失败");
  return result.content
    .filter((c: { type: string }) => c.type === "text")
    .map((c: { type: string; text?: string }) => c.text ?? "")
    .join("");
}

let testComplete: Complete | null = null;
/** 测试用：换掉模型调用（null 恢复） */
export function _setDeclareForTests(fn: Complete | null): void {
  testComplete = fn;
}

/** 声明孵化内容：text 是用户的一句话（调用方已经限长） */
export async function declareHatch(ctx: Context, text: string, _locale: Locale, deps: { complete?: Complete; timeoutMs?: number; sessionId?: string } = {}): Promise<DeclareResult> {
  const complete: Complete = deps.complete ?? testComplete ?? ((c, s, u, sig) => completeWithKumi(c, s, u, sig, deps.sessionId));
  const ac = new AbortController();
  const ms = deps.timeoutMs ?? DECLARE_TIMEOUT_MS;
  const timer = setTimeout(() => ac.abort(new Error("声明孵化内容超时")), ms);
  try {
    const raw = await Promise.race([
      complete(ctx, DECLARE_PROMPT, text.slice(0, 500), ac.signal),
      new Promise<never>((_r, rej) => ac.signal.addEventListener("abort", () => rej(ac.signal.reason), { once: true })),
    ]);
    const r = planFromDeclared(raw);
    if (!r) {
      log.info("[hatch] 模型回的孵化声明读不了，退回通用模板", { raw: String(raw).slice(0, 200) });
      return { kind: "failed" };
    }
    return r.work ? { kind: "work", plan: r.plan } : { kind: "other" };
  } catch (e) {
    log.info("[hatch] 没能声明孵化内容，退回通用模板", { err: e instanceof Error ? e.message : String(e) });
    return { kind: "failed" };
  } finally {
    clearTimeout(timer);
  }
}
