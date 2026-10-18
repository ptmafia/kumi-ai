// 场景本体候选的英文写法（意图判断 ontology_pick 与交给主模型的候选说明用；设计 §3.4「候选用英文写说明，名称保留原文」，计划 WP16）。
// 多语言实测：用户用西语 / 韩语提问时，候选写中文只有 67.5%，写成英文回到 77.5%；为每种语言各维护一份不划算（泰文 token 是英文的 2.5 倍）。
//
// 怎么来、存在哪：场景发布后（onPublished，事务提交后在后台跑）用 Kumi 助手的模型连接（没有时用工作空间默认模型连接）把名称、一句话说明、
//   叫法译成英文，存进那一版的 onto_versions.candidateEn（JSON { key, en, at }；key = 名称 + 说明 + 叫法的摘要）。
//   下一版内容没变（key 相同）时直接沿用上一版的，不再调模型。按版本存，重启后照样有，不再是「重启后第一条消息用原文」。
// 什么时候补：发布时没有可用的模型连接、生成失败、或改了场景名（名称不进版本，key 对不上）时，第一次在意图判断里用到这套场景时后台补
//   （有这次运行的模型连接就用它；同一进程里同一版本同一内容只试一次，失败 10 分钟后可再试）。还没有时照用原文。
// 计量记来源 intent（sourceRef ontology_pick.en）。读：运行时把每一版存着的写法挂在 RuntimeUnit.candidateEn 上，catalogEntries 带进目录条目（entry.en），
//   这里的 candidateEn() 核对 key 后取用。
import { createHash } from "node:crypto";
import type { Context } from "../store.ts";
import { catalogEntryOf, type CatalogEntry } from "./summary.ts";
import { coversOf, type CandidateEn } from "../engine/decide/kinds/ontology-pick.ts";

/** onto_versions.candidateEn 里存的一份 */
export type StoredCandidateEn = { key: string; en: CandidateEn; at: number };

type Source = Pick<CatalogEntry, "title" | "description" | "terms">;
/** 内容摘要：名称、说明、叫法（目录条目上能算出来的那几样）变了就要重译 */
export const candidateKey = (e: Source): string => createHash("sha256").update(JSON.stringify([e.title, e.description, coversOf(e)])).digest("hex").slice(0, 16);

/** 已经译好、内容对得上的英文写法（没有返回 undefined，照用原文）。workspaceId 不再用（存在条目上），保留参数免得调用方改动 */
export function candidateEn(_workspaceId: string, e: Source & Pick<CatalogEntry, "en">): CandidateEn | undefined {
  return e.en && e.en.key === candidateKey(e) ? e.en.en : undefined;
}

/** 给模型译的一条 */
export type CandidateItem = { slug: string; title: string; description: string; covers: string[] };
export const candidateItem = (e: Pick<CatalogEntry, "slug" | "title" | "description" | "terms">): CandidateItem => ({ slug: e.slug, title: e.title, description: e.description, covers: coversOf(e) });

export type Translate = (ctx: Context, providerId: string | undefined, model: string | undefined, items: CandidateItem[]) => Promise<Record<string, CandidateEn>>;
let testTranslate: Translate | null = null;
/** 测试用：换成假的翻译；传 null 恢复 */
export function _setCandidateTranslatorForTests(t: Translate | null): void {
  testTranslate = t;
}

// ---------------------------------------------------------------- 存取

/** 存下一版的英文写法（并更新已发布定义的缓存） */
async function store(ctx: Context, e: Pick<CatalogEntry, "id" | "v">, value: StoredCandidateEn): Promise<void> {
  const [{ repo }, { OntoVersions }, { setCachedCandidateEn }] = await Promise.all([import("../db/data-source.ts"), import("../db/entities.ts"), import("./runtime-cache.ts")]);
  await repo(OntoVersions).update({ workspaceId: ctx.workspaceId, ontologyId: e.id, v: e.v }, { candidateEn: JSON.stringify(value) });
  setCachedCandidateEn(ctx.workspaceId, e.id, e.v, value);
}

/** 存着的那一份（解析失败、形状不对返回 null） */
export function parseStoredCandidateEn(s: string | null | undefined): StoredCandidateEn | null {
  if (!s) return null;
  try {
    const v = JSON.parse(s) as StoredCandidateEn;
    return v && typeof v.key === "string" && v.en && typeof v.en === "object" ? v : null;
  } catch {
    return null;
  }
}

/**
 * 生成并存下这些场景（同一工作空间）的英文写法：上一版存着、内容没变的直接沿用，其余一次请模型译完。返回存下了几个。
 * 没有模型连接、模型失败时抛错（调用方只记日志）。
 */
export async function generateCandidateEn(ctx: Context, entries: CatalogEntry[], o: { providerId?: string; model?: string } = {}): Promise<number> {
  const todo: CatalogEntry[] = [];
  let stored = 0;
  for (const e of entries) {
    if (e.layer !== "scenario" || candidateEn(ctx.workspaceId, e)) continue;
    const key = candidateKey(e);
    const prev = e.v > 1 ? await storedFor(ctx, e.id, e.v - 1) : null;
    if (prev?.key === key) {
      await store(ctx, e, { ...prev, at: Date.now() });
      stored++;
    } else todo.push(e);
  }
  if (!todo.length) return stored;
  const out = await (testTranslate ?? translateWithModel)(ctx, o.providerId, o.model, todo.map(candidateItem));
  for (const e of todo) {
    const en = cleanEn(out[e.slug]);
    if (!en) continue;
    await store(ctx, e, { key: candidateKey(e), en, at: Date.now() });
    stored++;
  }
  return stored;
}

async function storedFor(ctx: Context, ontologyId: string, v: number): Promise<StoredCandidateEn | null> {
  const [{ repo }, { OntoVersions }] = await Promise.all([import("../db/data-source.ts"), import("../db/entities.ts")]);
  const row = await repo(OntoVersions).findOne({ where: { workspaceId: ctx.workspaceId, ontologyId, v }, select: { id: true, candidateEn: true } });
  return parseStoredCandidateEn(row?.candidateEn);
}

// ---------------------------------------------------------------- 后台补

const RETRY_AFTER_MS = 10 * 60_000;
const tried = new Map<string, number>();
/** 一次只跑一个生成（几个运行同时补也不并发打模型） */
let queue: Promise<unknown> = Promise.resolve();

/**
 * 后台补还没有英文写法的场景（不阻塞、不抛错）：同一进程里同一版本、同一内容只试一次，失败的 10 分钟后可以再试。
 * providerId / model：这次运行的模型连接（意图判断里补时）；不给时用 Kumi 助手 / 工作空间默认的模型连接（发布后补时）。
 * KUMI_CANDIDATE_EN=off 时不做（测试换了假翻译时照做）。
 */
export function ensureCandidateEn(ctx: Context, providerId: string | undefined, model: string | undefined, entries: CatalogEntry[]): Promise<void> {
  if (!testTranslate && process.env.KUMI_CANDIDATE_EN === "off") return Promise.resolve();
  if (providerId === "demo") return Promise.resolve();
  const todo = entries.filter((e) => {
    if (e.layer !== "scenario" || candidateEn(ctx.workspaceId, e)) return false;
    const k = `${ctx.workspaceId}:${e.id}@${e.v}:${candidateKey(e)}`;
    const at = tried.get(k);
    if (at !== undefined && (at === Infinity || Date.now() - at < RETRY_AFTER_MS)) return false;
    if (tried.size > 5000) tried.clear();
    tried.set(k, Infinity);
    return true;
  });
  if (!todo.length) return Promise.resolve();
  const keys = todo.map((e) => `${ctx.workspaceId}:${e.id}@${e.v}:${candidateKey(e)}`);
  const job = async () => {
    try {
      const { outsideTx } = await import("../db/data-source.ts");
      const n = await outsideTx(() => generateCandidateEn({ ...ctx, trusted: true }, todo, { providerId, model }));
      if (n < todo.length) for (const k of keys) tried.set(k, Date.now());
    } catch (err) {
      for (const k of keys) tried.set(k, Date.now());
      console.warn("[ontology] 候选英文写法生成失败，照用原文：" + (err instanceof Error ? err.message : String(err)));
    }
  };
  const p = queue.then(job, job);
  queue = p;
  return p;
}
/** 测试用 */
export function _resetCandidateEnSchedule(): void {
  tried.clear();
}

const clip = (s: unknown, n: number) => (typeof s === "string" && s.trim() ? s.trim().slice(0, n) : undefined);
/** 模型返回的一条清洗：名称 ≤ 80 字、说明 ≤ 300 字、叫法去重后最多 12 个各 ≤ 60 字；名称和说明都没有时返回 undefined */
export function cleanEn(en: CandidateEn | undefined): CandidateEn | undefined {
  if (!en || typeof en !== "object") return undefined;
  const covers = Array.isArray(en.covers) ? [...new Set(en.covers.map((x) => clip(x, 60)).filter((x): x is string => !!x))].slice(0, 12) : undefined;
  const name = clip(en.name, 80);
  const description = clip(en.description, 300);
  if (!name && !description) return undefined;
  return { ...(name ? { name } : {}), ...(description ? { description } : {}), ...(covers?.length ? { covers } : {}) };
}

/** 模型回复 → 每个标识的英文写法（只取第一个 { 到最后一个 } 之间的 JSON） */
export function parseCandidateEnReply(text: string): Record<string, CandidateEn> {
  const json = text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1);
  const parsed = JSON.parse(json) as Record<string, CandidateEn>;
  return parsed && typeof parsed === "object" ? parsed : {};
}

// i18n-ignore：发给模型的提示词
export const CANDIDATE_EN_SYSTEM =
  "You translate metadata of business-analytics scenarios into English for an intent classifier. For each item return an English name, a one-sentence English description and English versions of its terms (same order). Keep brand, product, platform and campaign names recognisable (e.g. 双 11 → Double 11 (Singles' Day), 618 → 618 mid-year sale), keep numbers and dates, add nothing that is not in the source. Output only JSON: {\"<slug>\": {\"name\": \"...\", \"description\": \"...\", \"covers\": [\"...\"]}}.";

/** 用哪条模型连接：给了就用它；否则 Kumi 助手里选的，再否则工作空间默认的；都没有（演示模型）返回 null */
async function providerFor(ctx: Context, providerId: string | undefined, model: string | undefined) {
  const [{ resource }, { workspaceDefaultProvider }, { assistantSettings }] = await Promise.all([import("../store.ts"), import("../default-model.ts"), import("../engine/kumi.ts")]);
  const sys = { ...ctx, trusted: true };
  if (providerId) return { provider: await resource(sys, providerId, "provider"), model };
  const chosen = await assistantSettings(ctx.workspaceId).catch(() => null);
  const own = chosen?.providerId ? await resource(sys, chosen.providerId, "provider").catch(() => null) : null;
  if (own) return { provider: own, model: chosen?.model ?? undefined };
  const def = await workspaceDefaultProvider(sys).catch(() => undefined);
  return def && def.id !== "demo" ? { provider: def, model: undefined } : null;
}

const translateWithModel: Translate = async (ctx, providerId, model, items) => {
  const picked = await providerFor(ctx, providerId, model);
  // 没有可用的模型连接（只有演示模型）：不译，照用原文（之后第一次用到时再试）
  if (!picked) return {};
  const { provider } = picked;
  const [{ resourceSecret, now }, { modelFor, streamOptionsFor }, { meteredStream }, { canStartWithProvider }, { safeFetch }] = await Promise.all([
    import("../store.ts"),
    import("../runtime.ts"),
    import("../billing/meter.ts"),
    import("../billing/credits.ts"),
    import("../network.ts"),
  ]);
  const apiKey = await resourceSecret({ ...ctx, trusted: true }, provider.id);
  if (!apiKey && provider.data?.protocol !== "kumi") throw new Error("模型连接没有 API Key");
  await canStartWithProvider(ctx, provider, picked.model);
  const maxTokens = Math.min(8000, 300 + 250 * items.length);
  const m = modelFor(provider, picked.model || "", maxTokens);
  const result = await meteredStream(provider, { workspaceId: ctx.workspaceId, userId: ctx.userId ?? "", source: "intent", sourceRef: "ontology_pick.en", agentId: null })(
    m as never,
    { systemPrompt: CANDIDATE_EN_SYSTEM, messages: [{ role: "user", content: JSON.stringify(items), timestamp: now() }] },
    { apiKey, maxTokens, temperature: 0, signal: AbortSignal.timeout(60_000), fetch: safeFetch as typeof fetch, ...streamOptionsFor(provider, {}), maxRetries: 0 } as never,
  ).result();
  if (["error", "aborted"].includes(result.stopReason)) throw new Error(result.errorMessage || "模型调用失败");
  return parseCandidateEnReply(result.content.filter((c: { type: string }) => c.type === "text").map((c: { text?: string }) => c.text ?? "").join(""));
};

// 发布后在后台生成这一版场景的英文写法：发布事务提交之后、在事务外跑（要写刚提交的版本行）；失败的由第一次用到时补
void import("./publish.ts").then(({ onPublished }) =>
  onPublished(async (input) => {
    if (input.ontology.layer !== "scenario") return;
    const { afterTx } = await import("../db/data-source.ts");
    const entry = catalogEntryOf({ id: input.ontology.id, layer: "scenario", slug: input.ontology.slug, title: input.ontology.name, v: input.v, def: input.next });
    afterTx(() => void ensureCandidateEn(input.ctx, undefined, undefined, [entry]));
  }),
);
