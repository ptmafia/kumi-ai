// 本体的多语言叫法：生成、按版本存取、运行时查（语言无关设计 3.1「本体」行；计划 WP17）。条目与匹配见 shared/ontology/name-labels.ts。
//
// 什么时候生成：本体发布后（onPublished，事务提交后在后台跑），用 Kumi 助手的模型连接（没有时用工作空间默认模型连接）把这一版的名字译成 LABEL_LANGS 里的语言，
//   存进 onto_versions.labels；原文没变的条目沿用上一版的叫法，只译新的、改过的。发布时没有可用的模型连接（或生成失败）时，
//   之后第一次装运行时再补（同一进程里同一版本只试一次）。没生成好之前照用原文——快路少认几种说法，模型照常声明。
//   计量记来源 intent（sourceRef ontology.labels）。和场景候选的英文说明（server/ontology/candidate-en.ts，WP16 收尾时改读这里）同一种做法。
// 运行时：loadRuntime 把每个单元那一版的叫法挂在 RuntimeUnit.labels 上；下面的 xxxLabels 按条目取。
import type { Context } from "../store.ts";
import { afterTx, outsideTx, repo } from "../db/data-source.ts";
import { OntoVersions } from "../db/entities.ts";
import { firstSentence } from "./summary.ts";
import { cleanLabels, parseModelJson, DESCRIBE_REF, LABEL_LANGS, labelSources, sourceKey, type LabelSource, type OntologyLabels } from "../../shared/ontology/name-labels.ts";
import type { OntologyDef } from "../../shared/ontology/types.ts";

export type { LabelSet, OntologyLabels } from "../../shared/ontology/name-labels.ts";

/** 场景说明的英文一句最多几个字（意图判断的候选说明，server/ontology/candidate-en.ts） */
export const DESCRIBE_MAX = 300;
/** 一次请模型译多少个条目 */
const CHUNK = 25;
export { DESCRIBE_REF };

export type LabelItem = LabelSource & { /** 只要英文（场景说明） */ enOnly?: boolean };
export type LabelTranslator = (ctx: Context, items: LabelItem[], langs: readonly string[]) => Promise<Record<string, unknown>>;

let testTranslator: LabelTranslator | null = null;
/** 测试用：换成假的翻译；传 null 恢复 */
export function _setLabelTranslatorForTests(t: LabelTranslator | null): void {
  testTranslator = t;
}

const parse = (s: string | null | undefined): OntologyLabels | null => {
  if (!s) return null;
  try {
    const v = JSON.parse(s) as OntologyLabels;
    return v && typeof v === "object" && v.items && typeof v.items === "object" ? v : null;
  } catch {
    return null;
  }
};

/** 这一版存着的叫法（没有返回 null） */
export async function storedLabels(workspaceId: string, ontologyId: string, v: number): Promise<OntologyLabels | null> {
  const row = await repo(OntoVersions).findOne({ where: { workspaceId, ontologyId, v }, select: { id: true, labels: true } });
  return parse(row?.labels);
}

/** 这一版要生成叫法的条目（含场景说明的英文） */
export function labelItems(def: OntologyDef, unit: { layer: "core" | "scenario"; title?: string }): LabelItem[] {
  const items: LabelItem[] = labelSources(def, unit);
  const desc = unit.layer === "scenario" ? firstSentence(def.description) : "";
  if (desc) items.push({ ref: DESCRIBE_REF, text: [desc], enOnly: true });
  return items;
}

/**
 * 生成并存下一版的叫法：原文没变的沿用 prev（上一版）的，其余分批请模型译。返回存下的叫法；没有可译的条目、没有模型连接时返回 null。
 * 单批失败只丢那一批（下一版或下次装运行时再补），不抛错。
 */
export async function generateLabels(ctx: Context, o: { ontologyId: string; v: number; def: OntologyDef; layer: "core" | "scenario"; title: string; translator?: LabelTranslator }): Promise<OntologyLabels | null> {
  const translate = o.translator ?? testTranslator ?? (await defaultTranslator(ctx));
  if (!translate) return null;
  const items = labelItems(o.def, { layer: o.layer, title: o.title });
  if (!items.length) return null;
  // 沿用：这一版之前没译全时存下的那部分，再看上一版
  const prevs = [await storedLabels(ctx.workspaceId, o.ontologyId, o.v), o.v > 1 ? await storedLabels(ctx.workspaceId, o.ontologyId, o.v - 1) : null].filter((x): x is OntologyLabels => !!x);
  const out: OntologyLabels = { langs: [...LABEL_LANGS], at: Date.now(), items: {}, src: {} };
  const todo: LabelItem[] = [];
  for (const it of items) {
    const key = sourceKey(it);
    out.src[it.ref] = key;
    // 原文没变：沿用上一版（上一版模型没给叫法的也不再问，例如名字本身就是通用写法）
    const prev = prevs.find((p) => p.src?.[it.ref] === key);
    if (prev) {
      if (prev.items[it.ref]) out.items[it.ref] = prev.items[it.ref]!;
    } else todo.push(it);
  }
  let failed = 0;
  for (let i = 0; i < todo.length; i += CHUNK) {
    const batch = todo.slice(i, i + CHUNK);
    try {
      const raw = await withRetry(() => translate(ctx, batch, LABEL_LANGS));
      const full = cleanLabels(raw, new Set(batch.filter((x) => !x.enOnly).map((x) => x.ref)), LABEL_LANGS);
      const en = cleanLabels(raw, new Set(batch.filter((x) => x.enOnly).map((x) => x.ref)), ["en"], { max: DESCRIBE_MAX });
      Object.assign(out.items, full, en);
    } catch (e) {
      // 这一批没译出来：不记原文摘要，下次再补
      for (const it of batch) delete out.src[it.ref];
      failed++;
      console.warn("[ontology] 本体叫法生成失败（这一批照用原文）：" + (e instanceof Error ? e.message : String(e)));
    }
  }
  // 一批都没译出来：不存（照用原文，之后装运行时再补）；有几批没译出来：存下译好的，标 incomplete，之后再补那几批
  if (failed && failed * CHUNK >= todo.length && !Object.keys(out.items).length) return null;
  if (failed) out.incomplete = true;
  await repo(OntoVersions).update({ workspaceId: ctx.workspaceId, ontologyId: o.ontologyId, v: o.v }, { labels: JSON.stringify(out) });
  const { setCachedLabels } = await import("./runtime-cache.ts");
  setCachedLabels(ctx.workspaceId, o.ontologyId, o.v, out);
  return out;
}

/** 上游限流 / 暂时不可用（429、5xx）时稍等再试，最多 3 次 */
async function withRetry<T>(fn: () => Promise<T>): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (e) {
      const m = e instanceof Error ? e.message : String(e);
      // i18n-ignore：认上游的错误文字（快路：没命中只是不重试，这一批照用原文、之后再补）
      if (i >= 2 || !/\b(429|5\d\d)\b|rate limit|temporarily unavailable/i.test(m)) throw e;
      await new Promise((r) => setTimeout(r, (i + 1) * 3000));
    }
  }
}

/** 同一进程里一次只生成一套（几套本体同时装运行时也不并发打模型，免得被限流） */
let queue: Promise<unknown> = Promise.resolve();
/** 没生成全的过多久可以再试 */
const RETRY_AFTER_MS = 10 * 60_000;

const tried = new Map<string, number>();
/** 后台补一版的叫法（不阻塞、不抛错）：同一进程里同一版本只试一次（没生成全的 10 分钟后可以再试）；KUMI_ONTOLOGY_LABELS=off 时不做（测试换了假翻译时照做） */
export function scheduleLabels(ctx: Context, o: { ontologyId: string; v: number; def: OntologyDef; layer: "core" | "scenario"; title: string }): void {
  if (!testTranslator && process.env.KUMI_ONTOLOGY_LABELS === "off") return;
  const key = `${ctx.workspaceId}:${o.ontologyId}@${o.v}`;
  const at = tried.get(key);
  if (at !== undefined && (at === Infinity || Date.now() - at < RETRY_AFTER_MS)) return;
  if (tried.size > 5000) tried.clear();
  tried.set(key, Infinity);
  const job = () =>
    outsideTx(() => generateLabels({ ...ctx, trusted: true }, o))
      .then((l) => {
        if (!l || l.incomplete) tried.set(key, Date.now());
      })
      .catch((e) => {
        tried.set(key, Date.now());
        console.warn("[ontology] 本体叫法生成失败：" + (e instanceof Error ? e.message : String(e)));
      });
  queue = queue.then(job, job);
}
/** 测试用 */
export function _resetLabelSchedule(): void {
  tried.clear();
}

// 运行时查（纯函数在 shared/ontology/name-labels.ts，前后端、快速通道共用）
export { metricLabels, variantLabels, typeLabels, optionLabels, triggerLabels, scenarioLabels, scenarioDescriptionEn, termDict, namesWith } from "../../shared/ontology/name-labels.ts";

// ---------------------------------------------------------------- 模型

// i18n-ignore：发给模型的提示词（评估 server/evals/multilingual/gen-pick-en.ts 用同一份）
export const SYSTEM =
  "You localise names from a marketing-analytics data model so the app can recognise what users call them in other languages. " +
  "For each item (id → source names; the first is the name, the rest are synonyms) give, for every language code listed, 1–3 names a marketer in that language would actually use, most common first. " +
  "Use the established local name of events and holidays (双11 → ko 광군제, es Día del Soltero, en Singles' Day / Double 11), keep brand, platform, product and campaign names and acronyms (Meta, ROAS, CPC) as they are, keep numbers. Add nothing that is not in the source. " +
  "For the id \"scenario\" (the name of a business scenario such as a sale recap) include the bare event or topic name without words like campaigns or recap as one of the names. " +
  "Items whose id starts with \"describe:\" are one sentence: return only {\"en\": [\"<the sentence in English>\"]}. " +
  'Output only JSON: {"<id>": {"<lang>": ["..."]}}.';

/** 默认翻译：Kumi 助手用的模型连接（「Kumi 助手」里选的），没有时用工作空间默认模型连接；都没有返回 null */
async function defaultTranslator(ctx: Context): Promise<LabelTranslator | null> {
  const [{ workspaceDefaultProvider }, { assistantSettings }, { resource }] = await Promise.all([import("../default-model.ts"), import("../engine/kumi.ts"), import("../store.ts")]);
  const sys = { ...ctx, trusted: true };
  const chosen = await assistantSettings(ctx.workspaceId).catch(() => null);
  const own = chosen?.providerId ? await resource(sys, chosen.providerId, "provider").catch(() => null) : null;
  const provider = own ?? (await workspaceDefaultProvider(sys).catch(() => undefined));
  const modelId = own ? (chosen?.model ?? "") : "";
  if (!provider || provider.id === "demo") return null;
  return async (c, items, langs) => {
    const [{ resourceSecret, now }, { modelFor, streamOptionsFor }, { meteredStream }, { canStartWithProvider }, { safeFetch }] = await Promise.all([
      import("../store.ts"),
      import("../runtime.ts"),
      import("../billing/meter.ts"),
      import("../billing/credits.ts"),
      import("../network.ts"),
    ]);
    const apiKey = await resourceSecret({ ...c, trusted: true }, provider.id);
    if (!apiKey && provider.data?.protocol !== "kumi") throw new Error("模型连接没有 API Key");
    await canStartWithProvider(c, provider, undefined);
    const maxTokens = 8000;
    const m = modelFor(provider, modelId, maxTokens);
    const payload = { languages: langs, items: Object.fromEntries(items.map((x) => [x.ref, x.text])) };
    const result = await meteredStream(provider, { workspaceId: c.workspaceId, userId: c.userId ?? "", source: "intent", sourceRef: "ontology.labels", agentId: null })(
      m as never,
      { systemPrompt: SYSTEM, messages: [{ role: "user", content: JSON.stringify(payload), timestamp: now() }] },
      { apiKey, maxTokens, temperature: 0, signal: AbortSignal.timeout(120_000), fetch: safeFetch as typeof fetch, ...streamOptionsFor(provider, {}), maxRetries: 0 } as never,
    ).result();
    if (["error", "aborted"].includes(result.stopReason)) throw new Error(result.errorMessage || "模型调用失败");
    const text = result.content.filter((x: { type: string }) => x.type === "text").map((x: { text?: string }) => x.text ?? "").join("");
    return parseModelJson(text);
  };
}

// 发布后在后台生成这一版的叫法：发布事务提交之后、在事务外跑（要读写刚提交的版本行）；失败的由下次装运行时补
void import("./publish.ts").then(({ onPublished }) =>
  onPublished(async (input) => {
    afterTx(() => outsideTx(() => scheduleLabels(input.ctx, { ontologyId: input.ontology.id, v: input.v, def: input.next, layer: input.ontology.layer, title: input.ontology.name })));
  }),
);
