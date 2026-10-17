// 场景本体候选的英文写法（意图判断 ontology_pick 用；设计 §3.4「候选用英文写说明，名称保留原文」）。
// 多语言实测：用户用西语 / 韩语提问时，候选写中文只有 67.5%，写成英文回到 77.5%；为每种语言各维护一份不划算（泰文 token 是英文的 2.5 倍）。
//
// 怎么来：第一次在意图判断里用到这套场景（且这个工作空间有分类器）时，后台用这次运行的模型连接把名称、一句话说明、叫法译成英文，
//   按「工作空间 + 本体 id + 版本 + 内容摘要」缓存在进程里（换版本、改了说明就重译）；这一次照用原文，之后的消息用英文。
//   计量记来源 intent（sourceRef ontology_pick.en），失败只记日志、不重试（这个进程里同一版本不再试）。
// 以后（WP16）改为本体保存时生成并存进条目；这里的形状（CandidateEn）不变。
import { createHash } from "node:crypto";
import type { Context } from "../store.ts";
import type { CatalogEntry } from "./summary.ts";
import { coversOf, type CandidateEn } from "../engine/decide/kinds/ontology-pick.ts";

const MAX_ENTRIES = 2000;
const cache = new Map<string, CandidateEn | "pending" | "failed">();

const keyOf = (workspaceId: string, e: Pick<CatalogEntry, "id" | "v" | "title" | "description" | "terms">) =>
  `${workspaceId}:${e.id}@${e.v}:` + createHash("sha256").update(JSON.stringify([e.title, e.description, coversOf(e)])).digest("hex").slice(0, 16);

/** 已经译好的英文写法（没有返回 undefined，照用原文） */
export function candidateEn(workspaceId: string, e: Pick<CatalogEntry, "id" | "v" | "title" | "description" | "terms">): CandidateEn | undefined {
  const hit = cache.get(keyOf(workspaceId, e));
  return hit && typeof hit === "object" ? hit : undefined;
}

export type Translate = (ctx: Context, providerId: string, model: string | undefined, items: { slug: string; title: string; description: string; covers: string[] }[]) => Promise<Record<string, CandidateEn>>;
let testTranslate: Translate | null = null;
/** 测试用：换成假的翻译；传 null 恢复 */
export function _setCandidateTranslatorForTests(t: Translate | null): void {
  testTranslate = t;
}
export function _clearCandidateEnCache(): void {
  cache.clear();
}

/** 后台补译还没有英文的候选（不阻塞、不抛错）；没有可用的模型连接时什么都不做 */
export function ensureCandidateEn(ctx: Context, providerId: string | undefined, model: string | undefined, entries: CatalogEntry[]): void {
  if (!providerId || providerId === "demo") return;
  const todo = entries.filter((e) => e.layer === "scenario" && !cache.has(keyOf(ctx.workspaceId, e)));
  if (!todo.length) return;
  if (cache.size > MAX_ENTRIES) cache.clear();
  for (const e of todo) cache.set(keyOf(ctx.workspaceId, e), "pending");
  const items = todo.map((e) => ({ slug: e.slug, title: e.title, description: e.description, covers: coversOf(e) }));
  void (testTranslate ?? translateWithModel)(ctx, providerId, model, items)
    .then((out) => {
      for (const e of todo) {
        const en = out[e.slug];
        cache.set(keyOf(ctx.workspaceId, e), en && (en.description || en.name) ? cleanEn(en) : "failed");
      }
    })
    .catch((err) => {
      for (const e of todo) cache.set(keyOf(ctx.workspaceId, e), "failed");
      console.warn("[ontology] 候选英文写法生成失败，照用原文：" + (err instanceof Error ? err.message : String(err)));
    });
}

const clip = (s: unknown, n: number) => (typeof s === "string" ? s.trim().slice(0, n) : undefined);
function cleanEn(en: CandidateEn): CandidateEn {
  const covers = Array.isArray(en.covers) ? en.covers.map((x) => clip(x, 60)).filter((x): x is string => !!x).slice(0, 12) : undefined;
  return { ...(clip(en.name, 80) ? { name: clip(en.name, 80) } : {}), ...(clip(en.description, 300) ? { description: clip(en.description, 300) } : {}), ...(covers?.length ? { covers } : {}) };
}

// i18n-ignore：发给模型的提示词
const SYSTEM =
  "You translate metadata of business-analytics scenarios into English for an intent classifier. For each item return an English name, a one-sentence English description and English versions of its terms (same order). Keep brand, product, platform and campaign names recognisable (e.g. 双 11 → Double 11 (Singles' Day), 618 → 618 mid-year sale), keep numbers and dates, add nothing that is not in the source. Output only JSON: {\"<slug>\": {\"name\": \"...\", \"description\": \"...\", \"covers\": [\"...\"]}}.";

const translateWithModel: Translate = async (ctx, providerId, model, items) => {
  const [{ resource, resourceSecret, now }, { modelFor, streamOptionsFor }, { meteredStream }, { canStartWithProvider }, { safeFetch }] = await Promise.all([
    import("../store.ts"),
    import("../runtime.ts"),
    import("../billing/meter.ts"),
    import("../billing/credits.ts"),
    import("../network.ts"),
  ]);
  const trusted = { ...ctx, trusted: true };
  const provider = await resource(trusted, providerId, "provider");
  const apiKey = await resourceSecret(trusted, provider.id);
  if (!apiKey && provider.data?.protocol !== "kumi") throw new Error("模型连接没有 API Key");
  await canStartWithProvider(ctx, provider, model);
  const m = modelFor(provider, model || "", 1500);
  const result = await meteredStream(provider, { workspaceId: ctx.workspaceId, userId: ctx.userId ?? "", source: "intent", sourceRef: "ontology_pick.en", agentId: null })(
    m as never,
    { systemPrompt: SYSTEM, messages: [{ role: "user", content: JSON.stringify(items), timestamp: now() }] },
    { apiKey, maxTokens: 1500, temperature: 0, signal: AbortSignal.timeout(30_000), fetch: safeFetch as typeof fetch, ...streamOptionsFor(provider, {}), maxRetries: 0 } as never,
  ).result();
  if (["error", "aborted"].includes(result.stopReason)) throw new Error(result.errorMessage || "模型调用失败");
  const text = result.content.filter((c: { type: string }) => c.type === "text").map((c: { text?: string }) => c.text ?? "").join("");
  const json = text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1);
  const parsed = JSON.parse(json) as Record<string, CandidateEn>;
  return parsed && typeof parsed === "object" ? parsed : {};
};
