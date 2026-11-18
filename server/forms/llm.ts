/**
 * 表单 AI 翻译 / AI 报告共用：一次性模型调用（server/engine/complete.ts）+ 从模型输出里取 JSON / 标签（照 survey-form backend/src/json.ts）。
 * 演示模型 / 没有模型（completeOnce 抛 { skip: true }）→ 400 model_unavailable；模型出错 → 502 model_failed。
 */
import { fail, type Context } from "../store";
import { completeOnce } from "../engine/complete.ts";
import type { UsageSource } from "../../shared/billing/types.ts";
import type { Locale as UiLocale } from "../../shared/i18n/index.ts";

/** 给模型写「用什么语言」：按 Kumi 界面语言 */
export const UI_LANGUAGE: Record<UiLocale, string> = { zh: "简体中文", en: "English", ja: "日本語" };

export async function ask(ctx: Context, system: string, user: string, o: { source: UsageSource; sourceRef: string; maxTokens?: number; timeoutMs?: number }): Promise<string> {
  try {
    return await completeOnce(ctx, { system, user }, { source: o.source, sourceRef: o.sourceRef, maxTokens: o.maxTokens ?? 4000, timeoutMs: o.timeoutMs ?? 90_000, temperature: 0 });
  } catch (e) {
    if ((e as { status?: number })?.status) throw e;
    if ((e as { skip?: boolean })?.skip) fail(400, "工作空间还没有可用的模型，先在设置里连上模型再用 AI 功能", undefined, { code: "model_unavailable" });
    console.warn("[forms] 模型调用失败：" + (e instanceof Error ? e.message : String(e)));
    fail(502, "AI 这次没有回应，请稍后再试", undefined, { code: "model_failed" });
  }
}

const MAX_SCAN_STEPS = 2_000_000;

export function pickTag(text: string, tag: string): string | null {
  const m = text.match(new RegExp(`<${tag}>\\s*([\\s\\S]*?)\\s*</${tag}>`));
  return m ? (m[1] ?? "") : null;
}

/** 从 start（`{` 或 `[`）起找配平的结束位置（识别字符串与转义）；不配平返回 -1 */
function balancedEnd(s: string, start: number, budget: { steps: number }): number {
  const stack: string[] = [];
  let inString = false;
  for (let i = start; i < s.length; i++) {
    if (--budget.steps < 0) return -1;
    const c = s[i]!;
    if (inString) {
      if (c === "\\") i++;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') inString = true;
    else if (c === "{") stack.push("}");
    else if (c === "[") stack.push("]");
    else if (c === "}" || c === "]") {
      if (stack.pop() !== c) return -1;
      if (!stack.length) return i;
    }
  }
  return -1;
}

function firstJsonIn(s: string, budget: { steps: number }): { value: unknown } | null {
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c !== "{" && c !== "[") continue;
    if (budget.steps <= 0) return null;
    const end = balancedEnd(s, i, budget);
    if (end < 0) continue;
    try {
      return { value: JSON.parse(s.slice(i, end + 1)) };
    } catch {
      /* 不是合法 JSON：往里继续找 */
    }
  }
  return null;
}

/** 模型输出里的 JSON：<json> 标签里的 → 代码围栏里的 → 全文，取第一个括号配平且能解析的对象 / 数组 */
export function pickJson(text: string): unknown {
  if (typeof text !== "string" || !text) return null;
  const candidates: string[] = [];
  const tagged = pickTag(text, "json");
  if (tagged !== null) candidates.push(tagged);
  // i18n-ignore：认 Markdown 代码围栏（结构：与语言无关的格式规则；没命中就按全文找 JSON）
  for (const src of tagged !== null ? [tagged, text] : [text]) for (const m of src.matchAll(/```(?:json|JSON)?[ \t]*\r?\n?([\s\S]*?)```/g)) if (m[1]) candidates.push(m[1]);
  candidates.push(text);
  const budget = { steps: MAX_SCAN_STEPS };
  const seen = new Set<string>();
  for (const c of candidates) {
    if (seen.has(c)) continue;
    seen.add(c);
    const hit = firstJsonIn(c, budget);
    if (hit) return hit.value;
    if (budget.steps <= 0) break;
  }
  return null;
}
