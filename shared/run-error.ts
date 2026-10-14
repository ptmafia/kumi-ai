// 运行级错误的人话（稳定性反馈 2026-10-14 I3）：runs.error、子 Agent 的失败、应用 SDK 的 error 里常是模型服务商的原文
// （「400: {"message":"DeepSeek is not a valid model ID"}」「AgentHarness was closed while the operation was active」）。
// 认出常见几类，换成一句人话（msg 原文，前端 t() / 服务端 translate() 按语言出）；原文进「详情」。
// 认不出、或本来就是 Kumi 自己写的中文句子（serverText 认的固定提示）时返回 null，照原样显示。纯函数，前后端共用。
import { msg, translate, type Locale, type Params } from "./i18n/index.ts";

export type ErrorView = { key: string; params?: Params };

/** 服务商错误里的状态码：「400: {…}」「400 {…}」「status 429」「HTTP 503」「"code":401」 */
function statusOf(raw: string): number | null {
  const m = /^\s*(\d{3})\b[:\s]/.exec(raw) ?? /\b(?:status(?:\s*code)?|HTTP)\s*[:=]?\s*(\d{3})\b/i.exec(raw) ?? /"(?:code|status)"\s*:\s*(\d{3})\b/.exec(raw);
  const n = m ? Number(m[1]) : NaN;
  return n >= 400 && n < 600 ? n : null;
}

const hasCjk = (s: string) => /[぀-ヿ㐀-鿿]/.test(s);

// i18n-ignore：按服务商原文认
const CONTEXT = /context[_ ]length|context window|maximum context|too many tokens|prompt is too long|input is too long|input length|exceeds? the (?:model's )?(?:maximum|max)|reduce the length|token limit|超出.{0,6}(?:长度|上下文)|上下文.{0,4}(?:过长|超)/i;
// i18n-ignore：按服务商原文认
const AUTH = /api[_ -]?key|unauthori[sz]ed|authentication|invalid[_ ]?(?:x-)?api|permission[_ ]denied|forbidden|incorrect api|invalid token|认证失败|鉴权/i;
// i18n-ignore：按服务商原文认
const QUOTA = /insufficient[_ ]quota|insufficient balance|quota exceeded|billing|credit balance|余额不足|欠费|额度不足/i;
// i18n-ignore：按服务商原文认
const RATE = /rate[_ ]?limit|too many requests|requests per|请求过于频繁|限流/i;
// i18n-ignore：按服务商原文认
const OVERLOAD = /overloaded|server is busy|service unavailable|temporarily unavailable|capacity|服务繁忙|服务器繁忙/i;
// i18n-ignore：按服务商原文认
const NETWORK = /ECONNREFUSED|ENOTFOUND|ETIMEDOUT|ECONNRESET|EAI_AGAIN|fetch failed|socket hang up|network error|timed? ?out|aborted due to timeout/i;
// i18n-ignore：按服务商原文认
const MODEL = /not a valid model|model[_ ]not[_ ]found|unknown model|no such model|model .{0,40}(?:does not exist|not found|is not available)|invalid model/i;
// i18n-ignore：按服务商原文认
const SETTING = /does not support|is mandatory|not supported|unsupported|invalid_request_error|invalid parameter|invalid value/i;
// i18n-ignore：按运行时原文认
const CLOSED = /AgentHarness was closed|harness (?:was )?closed|operation was aborted|AbortError/i;

/** 运行级错误 → 人话；认不出、或本来就是中文提示时 null */
export function runErrorView(raw: string | null | undefined): ErrorView | null {
  const text = (raw ?? "").trim();
  if (!text) return null;
  const status = statusOf(text);
  // 中文 / 日文写的、没有状态码的：是 Kumi 自己的提示（「用户停止了运行」「已达到最大轮数」），照原样
  if (hasCjk(text) && status === null && !CONTEXT.test(text) && !QUOTA.test(text) && !RATE.test(text) && !OVERLOAD.test(text)) return null;
  if (CONTEXT.test(text) || status === 413) return { key: msg("对话内容超出了模型一次能读的长度：请新开一个会话继续，或少带一些附件后重试") };
  if (QUOTA.test(text) || status === 402) return { key: msg("模型服务的账户额度不足：请工作空间管理员检查模型服务的账户") };
  if (status === 401 || status === 403 || AUTH.test(text)) return { key: msg("模型服务认证失败：请工作空间管理员检查模型设置里的密钥") };
  if (status === 429 || RATE.test(text)) return { key: msg("模型服务请求太频繁，请稍后再试") };
  if (status === 529 || status === 503 || OVERLOAD.test(text)) return { key: msg("模型服务繁忙，请稍后再试") };
  if (MODEL.test(text) || status === 404) return { key: msg("模型设置有误：模型服务不认这个模型，请工作空间管理员检查模型设置") };
  if (status !== null && status >= 500) return { key: msg("模型服务出错了，请稍后再试") };
  if (NETWORK.test(text)) return { key: msg("连不上模型服务，请稍后再试") };
  if (CLOSED.test(text)) return { key: msg("运行被中断了，可以重新发送") };
  if (SETTING.test(text) || status === 400 || status === 422) return { key: msg("模型服务不接受这次请求的设置：请工作空间管理员检查模型设置") };
  if (status !== null) return { key: msg("模型服务返回了错误（{status}），请稍后再试"), params: { status } };
  // 认不出的英文 / JSON 原文：不直接给人看
  if (!hasCjk(text) && /[A-Za-z{}]/.test(text)) return { key: msg("运行出错了，请稍后再试") };
  return null;
}

/** 服务端用：按语言出人话；认不出照原文 */
export function humanRunError(raw: string | null | undefined, locale: Locale = "zh"): string {
  const v = runErrorView(raw);
  return v ? translate(locale, v.key, v.params) : (raw ?? "").trim();
}
