/**
 * 落地页 SEO 的 AI 部分（设计 docs/superpowers/specs/2026-11-19-plan-and-assets-design.md §2）：「AI 按页面内容写」、AI 体检（SEO / GEO）、一键优化。
 *
 * 一律是**后台任务**：发起（POST）只校验、在 settings.aiTasks 记一条 running、建一条定时任务（种类 lp_seo_ai，键 = 页面 + 操作），立即回 202；
 * worker 节点认领执行（单节点 all 时几秒内就跑完），心跳过期（节点挂了）由别的节点接手重跑；做完把结果、做成的改动（可撤回的修订号与标签）、
 * 补充说明写回 settings.aiTasks。发布页轮询 GET …/ai-check 看进度，离开页面再回来也能看到结果与「撤回」。
 *
 * 写入时不信任发起时的修订号：写设置时重读修订号（stale_rev 重读重试），只写发起后**没被人改过**的字段（AI 写）；
 * 插入常见问题前核对草稿内容（draftSha）没变，变了就不插并在说明里讲清楚。
 * AI 体检结果的正文存对象存储，settings.aiCheck 只记 sha、分数与草稿哈希。
 */
import { randomUUID } from "node:crypto";
import { repo } from "../db/data-source.ts";
import { LandingPages, ScheduledJobs } from "../db/entities.ts";
import { fail, now, type Context } from "../store";
import { log } from "../log";
import { msg, translate, type Locale } from "../../shared/i18n/index.ts";
import {
  AI_CHECK_KINDS, isStale, normalizeAiCheck, normalizeFixes, normalizeSeo, SEO_WRITE_MIN_TEXT,
  type AiCheckKind, type AiCheckRef, type AiCheckResults, type AiTask, type AiTaskOp, type SeoFixes,
} from "../../shared/landing-pages/seo.ts";
import type { LandingPageAiCheck, LandingPageSettings } from "../../shared/landing-pages/api.ts";
import { recordRevision } from "../modules/revisions.ts";
import { core } from "./core.ts";
import { casSettings, escText, settingsOf, writeSeoChange } from "./seo.ts";

export const SEO_AI_JOB = "lp_seo_ai";
/** 一次任务最长（模型最多 90 秒 × 体检两项并发，再留写入的余量） */
const JOB_TIMEOUT_MS = 4 * 60_000;
/** 标成 running 但定时任务已经不在了（不该发生：处理函数出错也会写失败）多久之后当作中断 */
const ORPHAN_AFTER_MS = 30_000;
/**
 * 标成 running 超过这么久一律当作中断：一次最长 JOB_TIMEOUT_MS，节点挂了要等心跳过期（定时任务的失联判定约 3 分钟）才换节点重跑，
 * 再留 1 分钟余量。过了还在「进行中」多半是反复失败被定时任务推迟了（会推迟一小时），不让界面一直转。
 */
const STUCK_AFTER_MS = JOB_TIMEOUT_MS + 4 * 60_000;

const LANG_NAME: Record<Locale, string> = { zh: "Simplified Chinese", en: "English", ja: "Japanese" };

/** 页面正文（去掉标签与样式脚本的可见文字） */
export function visibleText(source: string): string {
  const doc = core.parse(source);
  for (const el of Array.from(doc.querySelectorAll("script,style,noscript,template"))) el.remove();
  return (doc.body?.textContent ?? "").replace(/\s+/g, " ").trim();
}

/** 草稿里第一个标题的文字（页面标题没填时的建议） */
export function firstHeading(source: string): string {
  const doc = core.parse(source);
  const h = doc.querySelector("h1") ?? doc.querySelector("h2");
  return (h?.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 80);
}

/** 交给模型的页面：成品去掉样式块（体积大、和内容无关），截到 30000 字 */
function pageForModel(source: string): string {
  const html = source.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "").replace(/\s+/g, " ");
  return html.length > 30_000 ? html.slice(0, 30_000) + "\n... (truncated)" : html;
}

/** 模型回的 JSON：先找代码块，再取第一个 { 到最后一个 } */
export function parseModelJson(raw: string): Record<string, unknown> | null {
  let s = raw;
  // i18n-ignore：结构 · Markdown 代码块（与语言无关）
  const fence = /```(?:json)?\s*([\s\S]*?)\s*```/.exec(raw);
  if (fence) s = fence[1]!;
  else {
    const a = raw.indexOf("{");
    const b = raw.lastIndexOf("}");
    if (a >= 0 && b > a) s = raw.slice(a, b + 1);
  }
  try {
    const x = JSON.parse(s.trim());
    return x && typeof x === "object" && !Array.isArray(x) ? (x as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

async function askModel(ctx: Context, pageId: string, system: string, user: string, maxTokens = 2500, signal?: AbortSignal): Promise<Record<string, unknown>> {
  const { completeOnce } = await import("../engine/complete.ts");
  let text: string;
  try {
    // signal：定时任务超时或停机时中止，不让模型调用在任务结束后还挂着
    text = await completeOnce(ctx, { system, user }, { source: "lp_seo", sourceRef: pageId, maxTokens, timeoutMs: 90_000, temperature: 0, ...(signal ? { signal } : {}) });
  } catch (e) {
    if ((e as { skip?: boolean })?.skip) fail(400, "还没有可用的模型：先在设置里接一个模型，再用 AI 写或体检", undefined, { code: "no_model" });
    throw Object.assign(new Error(e instanceof Error ? e.message : String(e)), { status: 502 });
  }
  const json = parseModelJson(text);
  if (!json) fail(502, "AI 回的内容没法读，请重试", undefined, { code: "ai_bad_output" });
  return json!;
}

// i18n-ignore：提示词（给模型看，不是界面文案）
const TDK_PROMPT = `You are an expert SEO specialist for landing pages. Generate an optimal Title, Description, and Keywords (TDK) based on the HTML content (and the campaign brief when given).

Rules:
- title: 30-60 characters (max 80), include the primary keyword naturally, compelling for click-through
- description: 70-160 characters (max 160), include a clear value proposition and a call to action
- keywords: 5-10 highly relevant keywords as a JSON array
- Write in the page's content language (the lang of the page content, not the interface language)
- Ground everything in the page content. Never invent prices, claims or statistics.
- Output ONLY valid JSON: { "title": "string", "description": "string", "keywords": ["string"] }. No markdown fences. No explanation.`;

// i18n-ignore：提示词（给模型看，不是界面文案）
const seoPrompt = (lang: string) => `You are a technical SEO auditor for landing pages. Produce a concise audit focusing on the highest-impact issues only.

Focus on these areas (skip if no issues found):
1. Heading hierarchy: exactly one H1? logical nesting? Is the main headline real text (not inside an image)?
2. Image alt text: images missing meaningful alt
3. Title and meta description: present, specific, the right length
4. Schema.org / structured data opportunities
5. Mobile-friendliness (viewport meta)

The HTML is the editor source; the published <head> is generated at publish time: <title>, meta description and keywords are injected from SETTINGS, together with the viewport meta and Open Graph tags. Judge title and description by SETTINGS (empty, vague or the wrong length is an issue); never report them, or the viewport meta, as missing from the HTML.

Rules:
- score: integer 0-100 (healthy pages 80+)
- issues: MAXIMUM 5 items, only high/medium severity. Each: { "severity": "high"|"medium", "category": "string", "message": "string", "suggestion": "string" }
- Each message / suggestion is one short sentence
- Output all text in ${lang}
- Output ONLY valid JSON: { "score": number, "issues": [...] }.`;

// i18n-ignore：提示词（给模型看，不是界面文案）
const geoPrompt = (lang: string) => `You are a GEO (Generative Engine Optimization) engineer. GENERATE ready-to-inject artifacts that make this landing page visible and quotable for AI search engines. You are a producer, not a critic. Artifacts are injected into <head> at publish time and never change what visitors see.

You receive a STATIC AUDIT REPORT (ground truth about what the page already has) and an HTML EXCERPT.

GENERATE (grounded STRICTLY in content on the page; never invent prices, claims, statistics or availability):
1. pageSummary: 2-3 sentence answer-ready summary (who it is for, what it is, why it matters), in the page's content language.
2. faq: 3-6 Q&A pairs a real prospective customer would ask before converting; answers self-contained and factual from the page. If report.faq.found is true, mirror the existing FAQ first.
3. jsonLd: array of COMPLETE JSON-LD objects: a FAQPage built from faq (skip if report.schemaTypes has FAQPage) and ONE primary entity (Product / Service / Event / Organization...) with pageSummary as its description. NEVER repeat a @type listed in report.schemaTypes.
4. score: integer 0-100, the page's AI-visibility baseline BEFORE your artifacts (healthy pages with real text and headings score 70+).
5. recommendations: 0-2 items ONLY for improvements that require editing visible content (e.g. key selling points trapped inside images). Each { "priority": "high"|"medium", "title": "string", "description": "string" }.

OUTPUT: pageSummary / faq / jsonLd in the page's content language; recommendations in ${lang} (title <= 50 chars, description 1-2 sentences).
Output ONLY valid JSON: { "score": number, "pageSummary": "string", "faq": [{ "question": "string", "answer": "string" }], "jsonLd": [{}], "recommendations": [] }.`;

// i18n-ignore：提示词（给模型看，不是界面文案）
const FIX_PROMPT = `You are a technical SEO engineer. Generate concrete, machine-applicable fixes for this landing page. Fixes are applied at publish time and touch ONLY metadata, attributes and JSON-LD; they MUST NOT change anything a visitor sees.

Produce:
1. altFixes: for every <img> that has a data-pt-id attribute AND is missing alt (or has an empty / meaningless alt like "image" or "img_01"): { "ptId": "<its data-pt-id>", "alt": "<concise descriptive alt in the page's content language, <= 12 words>" }. Max 30; decorative images get "".
2. jsonLd: ONE complete JSON-LD object for the page's primary entity, every field grounded in the page. null when there is no clear primary entity or the page already has an equivalent ld+json.
3. htmlLang: BCP-47 code (e.g. "ja", "zh-CN") if the <html> tag has no lang attribute, else null.

Ground everything in the HTML. Never invent product data. Output ONLY valid JSON: { "altFixes": [], "jsonLd": {} | null, "htmlLang": "string" | null }.`;

/** GEO 的静态报告（先盘点再生成，免得建议页面已经有的东西） */
export function geoReport(source: string, fixes: SeoFixes | null) {
  const doc = core.parse(source);
  const text = visibleText(source);
  const imgs = Array.from(doc.querySelectorAll("img"));
  const withAlt = imgs.filter((i) => (i.getAttribute("alt") ?? "").trim()).length;
  const headings = Array.from(doc.querySelectorAll("h1,h2,h3")).map((h) => `${h.tagName.toLowerCase()}: ${(h.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 80)}`).slice(0, 20);
  const types = new Set<string>();
  for (const s of [...Array.from(doc.querySelectorAll('script[type="application/ld+json"]')).map((e) => e.textContent ?? ""), ...(fixes?.jsonLd ?? []).map((x) => JSON.stringify(x))]) {
    try {
      const x = JSON.parse(s) as { "@type"?: unknown };
      if (typeof x["@type"] === "string") types.add(x["@type"]);
    } catch {
      /* 坏的不算 */
    }
  }
  // 常见问题：details / summary，或 2 组以上「标题以问号结尾」
  const questions = Array.from(doc.querySelectorAll("h2,h3,h4,summary,dt")).filter((e) => /[?？]\s*$/.test((e.textContent ?? "").trim())).length;
  return { textCharCount: text.length, headings, images: { total: imgs.length, altCoveragePct: imgs.length ? Math.round((withAlt / imgs.length) * 100) : 100 }, faq: { found: doc.querySelectorAll("details").length > 0 || questions >= 2, questions }, schemaTypes: [...types] };
}


const T_FAQ: Record<Locale, string> = { zh: "常见问题", en: "FAQ", ja: "よくある質問" };

/** 常见问题区块（v4 源的一段：区块 › 容器 › 标题 + 每问一组） */
export function faqSectionHtml(heading: string, faq: { question: string; answer: string }[]): string {
  const items = faq
    .map(
      (f) =>
        `<div data-pt-type="container" class="flex flex-col gap-2 border-b border-gray-200 pb-4"><h3 data-pt-type="text" class="text-lg font-semibold">${escText(f.question)}</h3><p data-pt-type="text" class="text-base leading-relaxed">${escText(f.answer)}</p></div>`,
    )
    .join("");
  return `<section><div data-pt-type="container" class="mx-auto flex w-full max-w-3xl flex-col gap-6 px-6 py-12"><h2 data-pt-type="text" class="text-2xl font-bold">${escText(heading)}</h2>${items}</div></section>`;
}

// ── 结果正文（对象存储） ──────────────────────────────────────────────

async function putResult(workspaceId: string, kind: AiCheckKind, r: object): Promise<AiCheckRef> {
  const { putBlob } = await import("../blobs/store.ts");
  const full = normalizeAiCheck({ [kind]: r })[kind]!;
  const ref = await putBlob(workspaceId, JSON.stringify(full));
  return { sha: ref.sha, score: full.score, contentHash: full.contentHash, generatedAt: full.generatedAt };
}

/** settings.aiCheck 指向的完整结果（取不到的当没有） */
export async function loadResults(workspaceId: string, refs: { seo?: AiCheckRef; geo?: AiCheckRef }): Promise<AiCheckResults> {
  const { getBlobText } = await import("../blobs/store.ts");
  const out: AiCheckResults = {};
  for (const k of AI_CHECK_KINDS) {
    const ref = refs[k];
    if (!ref) continue;
    const text = await getBlobText(workspaceId, ref.sha).catch(() => null);
    if (!text) continue;
    try {
      const r = normalizeAiCheck({ [k]: JSON.parse(text) });
      if (k === "seo" && r.seo) out.seo = r.seo;
      if (k === "geo" && r.geo) out.geo = r.geo;
    } catch {
      /* 坏数据当没有 */
    }
  }
  return out;
}

/**
 * GET …/ai-check：结果、哪项过时、任务。running 却已没有定时任务（超过 30 秒）、或 running 已超过 STUCK_AFTER_MS 的当作中断（失败）。
 * 说明按请求的界面语言（ui）。
 */
export async function aiCheckState(row: { id: string; settings: string; draftSha: string; draftRev: number; workspaceId: string }, ui: Locale): Promise<LandingPageAiCheck> {
  const s = settingsOf(row);
  const tasks = { ...s.aiTasks };
  for (const op of Object.keys(tasks) as AiTaskOp[]) {
    const t = tasks[op]!;
    const age = now() - t.startedAt;
    if (t.status !== "running" || age < ORPHAN_AFTER_MS) continue;
    const stuck = age > STUCK_AFTER_MS;
    const job = stuck ? null : await repo(ScheduledJobs).findOne({ where: { workspaceId: row.workspaceId, kind: SEO_AI_JOB, key: `${row.id}:${op}` }, select: { id: true } });
    if (stuck || !job) tasks[op] = { ...t, status: "failed", error: translate(ui, msg("任务中断了，请重试")) };
  }
  return {
    draftHash: row.draftSha,
    draftRev: row.draftRev,
    results: await loadResults(row.workspaceId, s.aiCheck),
    stale: { seo: isStale(s.aiCheck.seo, row.draftSha), geo: isStale(s.aiCheck.geo, row.draftSha) },
    noIndex: s.seo.noIndex,
    tasks,
  };
}

// ── 发起 ──────────────────────────────────────────────────────────────

type JobPayload = { taskId: string; op: AiTaskOp; userId: string; ui: Locale; kinds?: AiCheckKind[]; faq?: boolean; base?: { title: string; description: string; keywords: string[] }; baseHash?: string };

/**
 * 发起一个 AI 后台任务：先做快的校验（权限、内容够不够、关闭收录），在 settings.aiTasks 记 running，建定时任务（同一页面同一操作再发起 = 覆盖成新的一次）。
 * 返回任务（202）。write 记下发起时的标题 / 描述 / 关键词（写入时只写没被人改过的字段）；optimize 记下发起时的草稿哈希（插入常见问题前核对）。
 */
export async function startAiTask(ctx: Context, id: string, op: AiTaskOp, o: { kinds?: AiCheckKind[]; faq?: boolean }, ui: Locale): Promise<{ op: AiTaskOp; task: AiTask }> {
  const { loadPage } = await import("./service.ts");
  const { row } = await loadPage(ctx, id, "edit");
  const s = settingsOf(row);
  if (op === "write" && visibleText(row.draft).length < SEO_WRITE_MIN_TEXT) fail(400, "页面里的文字还不够（不到 {n} 字），先把内容做出来再让 AI 写", { n: SEO_WRITE_MIN_TEXT }, { code: "lp_seo_thin" });
  if (op === "check" && s.seo.noIndex) fail(400, "关闭了搜索引擎收录，不做 SEO 体检", undefined, { code: "lp_noindex" });
  // 体检不给 kinds：只跑没跑过或过时的（都是新的就两项都重跑）
  const kinds = op === "check" ? (o.kinds?.length ? [...new Set(o.kinds)] : AI_CHECK_KINDS.filter((k) => !s.aiCheck[k] || isStale(s.aiCheck[k], row.draftSha))) : undefined;
  const task: AiTask = { id: randomUUID(), status: "running", startedAt: now(), ...(kinds ? { kinds: kinds.length ? kinds : [...AI_CHECK_KINDS] } : {}), ...(op === "optimize" ? { faq: !!o.faq } : {}) };
  const payload: JobPayload = {
    taskId: task.id,
    op,
    userId: ctx.userId,
    ui,
    ...(task.kinds ? { kinds: task.kinds } : {}),
    ...(op === "optimize" ? { faq: !!o.faq, baseHash: row.draftSha } : {}),
    ...(op === "write" ? { base: { title: s.seo.title, description: s.seo.description, keywords: s.seo.keywords } } : {}),
  };
  await casSettings(ctx, row.id, (cur) => ({ ...cur, aiTasks: { ...cur.aiTasks, [op]: task } }), { touch: false });
  const { ensureJob, schedulerNow } = await import("../engine/scheduler.ts");
  await ensureJob(ctx.workspaceId, SEO_AI_JOB, `${row.id}:${op}`, schedulerNow(), payload);
  return { op, task };
}

// ── 执行（worker） ───────────────────────────────────────────────────

/** 写任务状态：只在它还是这一次的任务时写（被新发起的覆盖了就不动）；已记下的改动（revisions）保留 */
async function finishTask(ctx: Context, id: string, op: AiTaskOp, taskId: string, patch: Partial<AiTask>): Promise<void> {
  await casSettings(
    ctx,
    id,
    (cur) => {
      const t = cur.aiTasks[op];
      if (!t || t.id !== taskId) return cur;
      return { ...cur, aiTasks: { ...cur.aiTasks, [op]: { ...t, ...patch, revisions: t.revisions ?? [], finishedAt: now() } } };
    },
    { touch: false },
  );
}

/** 这次任务做成了一笔改动：记进 aiTasks[op].revisions（重跑时据此知道已经写过、不再写第二遍） */
const withTaskRev = (s: LandingPageSettings, op: AiTaskOp, taskId: string, ref: { rev: number; label: string }): LandingPageSettings => {
  const t = s.aiTasks[op];
  if (!t || t.id !== taskId) return s;
  return { ...s, aiTasks: { ...s.aiTasks, [op]: { ...t, revisions: [...(t.revisions ?? []), ref] } } };
};

/** 本次运行的上下文：操作、任务 id（记修订号用）、中止信号（传给模型调用） */
type Run = { op: AiTaskOp; taskId: string; signal?: AbortSignal };

/** 写 SEO 与分享设置的一笔：修订号写时重读，被别处抢先（stale_rev）就重读再写，最多 5 次；同一次条件写里把修订号记进任务 */
async function writeWithRetry(ctx: Context, id: string, patch: Parameters<typeof writeSeoChange>[3], label: string, run: Run): Promise<number> {
  for (let attempt = 0; ; attempt++) {
    const cur = await repo(LandingPages).findOne({ where: { id, workspaceId: ctx.workspaceId }, select: { id: true, draftRev: true } });
    if (!cur) fail(404, "找不到资产，或资产不属于当前工作空间");
    try {
      return (await writeSeoChange(ctx, id, cur!.draftRev, patch, { label, source: "ai", also: (s, rev) => withTaskRev(s, run.op, run.taskId, { rev, label }) })).rev;
    } catch (e) {
      if (attempt < 4 && (e as { code?: string })?.code === "stale_rev") continue;
      throw e;
    }
  }
}

async function runWrite(ctx: Context, id: string, p: JobPayload, run: Run): Promise<Partial<AiTask>> {
  const { loadPage } = await import("./service.ts");
  const { row } = await loadPage(ctx, id, "edit");
  const r = await askModel(ctx, row.id, TDK_PROMPT, `## HTML\n${pageForModel(row.draft)}`, 1200, run.signal);
  const ai = normalizeSeo({ title: r.title, description: r.description, keywords: r.keywords });
  if (!ai.title) fail(502, "AI 没写出标题，请重试", undefined, { code: "ai_bad_output" });
  // 只写发起后没被人改过的字段（AI 跑的这半分钟里用户可能已经手改了）
  const cur = settingsOf((await repo(LandingPages).findOne({ where: { id: row.id, workspaceId: ctx.workspaceId }, select: { id: true, settings: true } }))!).seo;
  const base = p.base ?? { title: cur.title, description: cur.description, keywords: cur.keywords };
  const patch: Record<string, unknown> = {};
  const kept: string[] = [];
  if (cur.title === base.title) patch.title = ai.title;
  else kept.push(translate(p.ui, msg("页面标题")));
  if (cur.description === base.description) patch.description = ai.description;
  else kept.push(translate(p.ui, msg("描述")));
  if (cur.keywords.join("\n") === base.keywords.join("\n")) patch.keywords = ai.keywords;
  else kept.push(translate(p.ui, msg("关键词")));
  const notes = kept.length ? [translate(p.ui, msg("你在 AI 写的时候改过的{fields}保持你改的，没有覆盖"), { fields: kept.join(translate(p.ui, msg("list-sep::、"))) })] : [];
  if (!Object.keys(patch).length) return { status: "done", notes };
  await writeWithRetry(ctx, row.id, { seo: patch }, translate(p.ui, msg("AI 写了标题、描述和关键词")), run);
  return { status: "done", notes };
}

async function runCheck(ctx: Context, id: string, p: JobPayload, run: Run): Promise<Partial<AiTask>> {
  const { loadPage } = await import("./service.ts");
  const { row } = await loadPage(ctx, id, "edit");
  const s = settingsOf(row);
  if (s.seo.noIndex) fail(400, "关闭了搜索引擎收录，不做 SEO 体检", undefined, { code: "lp_noindex" });
  const hash = row.draftSha;
  const lang = LANG_NAME[p.ui];
  const head = `## SETTINGS\n${JSON.stringify({ title: s.seo.title, description: s.seo.description, keywords: s.seo.keywords })}\n\n`;
  const kinds = p.kinds?.length ? p.kinds : [...AI_CHECK_KINDS];
  // 两项分开跑、分开存：一项出错不丢另一项
  const settled = await Promise.allSettled(
    kinds.map(async (k): Promise<[AiCheckKind, AiCheckRef]> => {
      if (k === "seo") {
        const r = await askModel(ctx, row.id, seoPrompt(lang), head + `## HTML\n${pageForModel(row.draft)}`, 2500, run.signal);
        return ["seo", await putResult(ctx.workspaceId, "seo", { ...r, contentHash: hash, generatedAt: now() })];
      }
      const report = geoReport(row.draft, s.seoFixes);
      const r = await askModel(ctx, row.id, geoPrompt(lang), `## STATIC AUDIT REPORT\n${JSON.stringify(report)}\n\n` + head + `## HTML EXCERPT\n${pageForModel(row.draft).slice(0, 20_000)}`, 3500, run.signal);
      return ["geo", await putResult(ctx.workspaceId, "geo", { ...r, contentHash: hash, generatedAt: now() })];
    }),
  );
  const ok = settled.filter((x): x is PromiseFulfilledResult<[AiCheckKind, AiCheckRef]> => x.status === "fulfilled").map((x) => x.value);
  if (ok.length) await casSettings(ctx, row.id, (cur) => ({ ...cur, aiCheck: { ...cur.aiCheck, ...Object.fromEntries(ok) } }), { touch: false });
  const bad = settled.find((x): x is PromiseRejectedResult => x.status === "rejected");
  if (bad && !ok.length) throw bad.reason;
  return bad ? { status: "done", notes: [errorText(p.ui, bad.reason)] } : { status: "done" };
}

/**
 * 一键优化：生成发布时注入的修补（替代文字、主实体 JSON-LD、html lang；viewport 按成品有没有判断），并进 GEO 体检产出的 JSON-LD（同类型不重复），
 * 写成一笔可撤回的设置改动；faq = true 且 GEO 有常见问题时，再在页面末尾插入常见问题区块（一笔可撤回的页面改动，走 AI 编辑层的同一条路）。
 */
async function runOptimize(ctx: Context, id: string, p: JobPayload, run: Run): Promise<Partial<AiTask>> {
  const { loadPage } = await import("./service.ts");
  const { row } = await loadPage(ctx, id, "edit");
  const s = settingsOf(row);
  const geoRef = s.aiCheck.geo && !isStale(s.aiCheck.geo, row.draftSha) ? s.aiCheck.geo : null;
  const geo = geoRef ? (await loadResults(ctx.workspaceId, { geo: geoRef })).geo ?? null : null;
  const r = await askModel(ctx, row.id, FIX_PROMPT, `## HTML\n${pageForModel(row.draft)}`, 3000, run.signal);
  const doc = core.parse(row.draft);
  const primary = normalizeFixes({ altFixes: r.altFixes, jsonLd: r.jsonLd, htmlLang: doc.documentElement.getAttribute("lang") ? null : r.htmlLang })!;
  const seen = new Set<string>();
  const jsonLd = [...(geo?.jsonLd ?? []), ...primary.jsonLd].filter((x) => {
    const t = typeof x["@type"] === "string" ? x["@type"] : JSON.stringify(x);
    if (seen.has(t)) return false;
    seen.add(t);
    return true;
  });
  const fixes: SeoFixes = { ...primary, jsonLd: normalizeFixes({ jsonLd })!.jsonLd, addViewport: !doc.querySelector('meta[name="viewport"]'), generatedAt: now() };
  const label = translate(p.ui, msg("一键优化：发布时补上替代文字、结构化数据等"));
  await writeWithRetry(ctx, row.id, { seoFixes: fixes }, label, run);
  const notes: string[] = [];
  if (p.faq && geo?.faq.length) {
    // 插入常见问题会改页面内容：内容在 AI 跑的时候被改过（草稿哈希变了）就不插，说清楚
    const now2 = await repo(LandingPages).findOne({ where: { id: row.id, workspaceId: ctx.workspaceId }, select: { id: true, draftSha: true, draftRev: true } });
    if (!now2 || now2.draftSha !== (p.baseHash ?? row.draftSha)) notes.push(translate(p.ui, msg("页面在优化期间改过了，常见问题区块没有插入；可以重新体检后再优化")));
    else {
      const { landingPageAdapter } = await import("./adapter.ts");
      const lang = (doc.documentElement.getAttribute("lang") ?? "").toLowerCase();
      const heading = T_FAQ[lang.startsWith("ja") ? "ja" : lang.startsWith("en") ? "en" : lang.startsWith("zh") ? "zh" : p.ui];
      const faqLabel = translate(p.ui, msg("插入常见问题区块"));
      try {
        const before = await landingPageAdapter.snapshot(ctx, row.id);
        const e = await landingPageAdapter.applyChange(ctx, row.id, now2.draftRev, { ops: [{ op: "insert", parentId: "root", index: doc.body.children.length, html: faqSectionHtml(heading, geo.faq) }] }, faqLabel);
        await recordRevision(ctx, { assetId: row.id, rev: e.rev, label: faqLabel, source: "ai", snapshot: before.snapshot });
        await casSettings(ctx, row.id, (cur) => withTaskRev(cur, run.op, run.taskId, { rev: e.rev, label: faqLabel }), { touch: false });
      } catch (err) {
        if ((err as { code?: string })?.code !== "stale_rev") throw err;
        notes.push(translate(p.ui, msg("页面在优化期间改过了，常见问题区块没有插入；可以重新体检后再优化")));
      }
    }
  }
  return { status: "done", notes };
}

/** 出错给人看的一句（按发起人的界面语言） */
function errorText(ui: Locale, e: unknown): string {
  const a = e as { source?: string; params?: Record<string, string | number>; message?: string };
  if (a?.source) return translate(ui, a.source, a.params);
  return translate(ui, msg("AI 没做完：{error}"), { error: String(a?.message ?? e).slice(0, 200) });
}

/** 登记定时任务种类 lp_seo_ai（server/index.ts 启动时调用；只有 worker 节点认领） */
export async function registerSeoAiJob(): Promise<void> {
  const { registerJobKind } = await import("../engine/scheduler.ts");
  const { authorize } = await import("../store");
  registerJobKind(SEO_AI_JOB, {
    timeoutMs: JOB_TIMEOUT_MS,
    async handler(sys, job, o) {
      let p: JobPayload | null = null;
      try {
        p = JSON.parse(job.payload) as JobPayload;
      } catch {
        /* 坏数据：丢掉 */
      }
      const id = job.key.slice(0, job.key.lastIndexOf(":"));
      if (!p?.taskId || !p.op || !id) return { nextRunAt: null };
      // 以发起人的身份做（权限、计量与积分都按他）
      const ctx = await authorize(p.userId, sys.workspaceId).catch(() => null);
      if (!ctx) {
        await finishTask(sys, id, p.op, p.taskId, { status: "failed", error: translate(p.ui, msg("发起的人已经没有这个工作空间的权限")) }).catch(() => undefined);
        return { nextRunAt: null };
      }
      // 重跑（节点挂了、心跳过期换节点）：这次任务已经做成过改动就直接收尾，不再写第二遍
      const cur = await repo(LandingPages).findOne({ where: { id, workspaceId: sys.workspaceId }, select: { id: true, settings: true } });
      const task = cur ? settingsOf(cur).aiTasks[p.op] : undefined;
      if (!task || task.id !== p.taskId) return { nextRunAt: null };
      if (task.revisions?.length) {
        await finishTask(sys, id, p.op, p.taskId, { status: "done" });
        return { nextRunAt: null };
      }
      const run: Run = { op: p.op, taskId: p.taskId, signal: o.signal };
      try {
        const r = p.op === "write" ? await runWrite(ctx, id, p, run) : p.op === "check" ? await runCheck(ctx, id, p, run) : await runOptimize(ctx, id, p, run);
        await finishTask(ctx, id, p.op, p.taskId, r);
      } catch (e) {
        // 业务上的失败（没有模型、模型回的东西读不了、页面被删）写进任务状态，不重试；进程崩溃由定时任务的心跳过期接手重跑
        log.warn("[landing-pages] SEO 的 AI 任务失败", { op: p.op, err: e instanceof Error ? e.message : String(e) });
        await finishTask(sys, id, p.op, p.taskId, { status: "failed", error: errorText(p.ui, e) }).catch(() => undefined);
      }
      return { nextRunAt: null };
    },
  });
}
