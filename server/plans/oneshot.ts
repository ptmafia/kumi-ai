/**
 * 企划的一次性能力（设计 §5.2「一次性能力」、§13；概念 §5-4/5/6/15/20）：不进会话，REST 发起、completeOnce 调一次模型。
 * 都是后台任务（沿用 scheduled_jobs，与 image_gen / lp_seo_ai 同一做法）：POST 立即 202 + 任务，worker 认领执行，前端轮询 GET；可以离开再回来，多节点安全：
 *   copies   文案再来一批（带方向，可留空）：追加进文案池（新的都是「候选」状态；第一批的第一条成为默认核心）——直接写定稿、一笔修订
 *   classify 给没有用途的历史文案补用途——直接写定稿
 *   refine   单卡 / 单栏 / 单块 AI 修改（1 或 3 个版本）：只出结果；用户对照后选一个「应用」才写（apply，一笔修订）
 *   explain  查证来源：逐句四类来源、出处、确信度；构成比例由程序按字符算（shared/plans/sources.ts）
 *   rewrite  改写一段文字（可读用户指定的网页）：只出结果；用户「应用」才写
 *   sim      模拟用户（默认 / 严格两档）：只出回答，不存（照 Ptengine：每次带完整上下文，无记忆）
 * 计量与积分闸按发起人（completeOnce：canStartWithProvider 先过积分闸、记用量，来源 plan_ai）；按人共享限流。
 * 生成的内容在写定稿之前先存进任务（payload.stash）：节点挂了换节点重跑时不重复调用模型、不重复追加。任务只给发起人看，做完留一小时。
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { JSDOM } from "jsdom";
import { repo } from "../db/data-source.ts";
import { ScheduledJobs } from "../db/entities.ts";
import { ApiError, fail, now, requireEdit, type Context } from "../store";
import { log } from "../log";
import { msg, translate, type Locale } from "../../shared/i18n/index.ts";
import { addCopies } from "../../shared/plans/ops.ts";
import { renderBrief } from "../../shared/plans/brief.ts";
import { copyBatchGaps, type PlanGap } from "../../shared/plans/completeness.ts";
import { renderPreferences } from "../../shared/plans/preferences.ts";
import { levelOf, measureComposition, pickSourceExplanation, type SourceComposition, type SourceExplanation, type SourceLevel } from "../../shared/plans/sources.ts";
import { FACETS, isPlanAct, normalizeFacet, normalizeMessaging, normalizeOutline, normalizePersona, normalizePoint, normalizeSection, PLAN_ACTS, type PlanAct, type PlanDraft, type PlanLang } from "../../shared/plans/schema.ts";
import { recordRevision } from "../modules/revisions.ts";
import { sha256 } from "./refs.ts";
import { loadPlan, planContext, writeDraft } from "./service.ts";
import * as P from "./prompts.ts";

export const PLAN_AI_JOB = "plan_ai";
const JOB_TIMEOUT_MS = 5 * 60_000;
const RESULT_TTL_MS = 60 * 60_000;
const STUCK_AFTER_MS = JOB_TIMEOUT_MS + 4 * 60_000;
/** 按人限流：10 分钟最多 40 次（跨节点共享计数） */
const RATE_LIMIT = { n: 40, windowMs: 10 * 60_000 };
export const PLAN_AI_OPS = ["copies", "classify", "refine", "explain", "rewrite", "sim"] as const;
export type PlanAiOp = (typeof PLAN_AI_OPS)[number];

const refineTarget = z.union([
  z.object({ kind: z.literal("persona"), name: z.string().min(1).max(120) }).strict(),
  z.object({ kind: z.literal("card"), facet: z.enum(FACETS) }).strict(),
  z.object({ kind: z.literal("axes") }).strict(),
  z.object({ kind: z.literal("zeitgeist") }).strict(),
  z.object({ kind: z.literal("section"), name: z.string().min(1).max(120) }).strict(),
]);
const textTarget = { text: z.string().trim().min(1).max(4000), label: z.string().max(200).optional(), scopeTitle: z.string().max(200).optional(), scopeText: z.string().max(8000).optional() };
export const PLAN_AI_INPUT = {
  copies: z.object({ direction: z.string().trim().max(500).optional() }).strict(),
  classify: z.object({}).strict(),
  refine: z.object({ target: refineTarget, instruction: z.string().trim().max(2000).default(""), versions: z.union([z.literal(1), z.literal(3)]).default(1) }).strict(),
  explain: z.object({ act: z.enum(PLAN_ACTS), ...textTarget }).strict(),
  rewrite: z.object({ act: z.enum(["messaging", "outline"]), path: z.string().min(2).max(300), instruction: z.string().trim().min(1).max(2000), url: z.string().max(2048).regex(/^https?:\/\/\S+$/i).optional(), ...textTarget }).strict(),
  sim: z.object({ act: z.enum(PLAN_ACTS), persona: z.string().max(120).optional(), stance: z.enum(["default", "strict"]).default("default"), question: z.string().trim().min(1).max(2000) }).strict(),
} as const;

export type PlanAiResult =
  | { op: "copies"; added: string[]; gaps: PlanGap[] }
  | { op: "classify"; tagged: number }
  | { op: "refine"; target: z.infer<typeof refineTarget>; original: unknown; variants: unknown[] }
  | { op: "explain"; reason: string; claims: SourceExplanation["claims"]; composition: SourceComposition; level: SourceLevel; refs: Record<string, { kind: string; id?: string; title: string }> }
  | { op: "rewrite"; path: string; original: string; text: string; pageRead?: boolean }
  | { op: "sim"; persona: string | null; stance: "default" | "strict"; answer: string };

export type PlanAiTask = { id: string; op: PlanAiOp; status: "running" | "done" | "failed"; startedAt: number; finishedAt?: number; result?: PlanAiResult; error?: string; code?: string; applied?: boolean };
type Payload = { userId: string; ui: Locale; planId: string; input: Record<string, unknown>; task: PlanAiTask; /** 生成好、还没写进定稿的内容（重跑时直接用） */ stash?: { items?: { id: string; headline: string; subhead?: string; reference?: string; use?: string }[]; uses?: Record<string, string>; /** 模型的原始回复（按用途），重跑时直接用 */ raw?: Record<string, string> }; /** refine / rewrite：发起时那一项的哈希（应用时核对没被别处改过） */ origin?: string };

const parsePayload = (raw: string): Payload | null => {
  try {
    const p = JSON.parse(raw) as Payload;
    return p && typeof p === "object" && p.task?.id && p.planId ? p : null;
  } catch {
    return null;
  }
};

// ── 定稿里的一项 ───────────────────────────────────────────────────

type RefineTarget = z.infer<typeof refineTarget>;
function refineItem(d: PlanDraft, t: RefineTarget): unknown {
  if (t.kind === "persona") return d.messaging.personas.find((p) => p.name === t.name);
  if (t.kind === "card") return d.messaging.overview.find((f) => f.facet === t.facet);
  if (t.kind === "axes") return d.messaging.axes.length ? d.messaging.axes : undefined;
  if (t.kind === "zeitgeist") return d.messaging.zeitgeist.length ? d.messaging.zeitgeist : undefined;
  return d.outline.sections.find((s) => s.name === t.name);
}
function replaceItem(d: PlanDraft, t: RefineTarget, v: unknown): PlanDraft {
  const m = d.messaging;
  if (t.kind === "persona") return { ...d, messaging: { ...m, personas: m.personas.map((p) => (p.name === t.name ? (v as typeof p) : p)) } };
  if (t.kind === "card") return { ...d, messaging: { ...m, overview: m.overview.map((f) => (f.facet === t.facet ? (v as typeof f) : f)) } };
  if (t.kind === "axes") return { ...d, messaging: { ...m, axes: v as typeof m.axes } };
  if (t.kind === "zeitgeist") return { ...d, messaging: { ...m, zeitgeist: v as typeof m.zeitgeist } };
  return { ...d, outline: { ...d.outline, sections: d.outline.sections.map((s) => (s.name === t.name ? (v as typeof s) : s)) } };
}
const targetLabel = (t: RefineTarget) => (t.kind === "persona" || t.kind === "section" ? t.name : t.kind === "card" ? t.facet : t.kind);

/**
 * 改写能指向的字段（JSON 指针，从草稿根起）：只有诉求设计与构成里的**文案字段**——要点的标签 / 结论 / 详情、卡片标题与概要、
 * 选择理由的依据与胜出点、文案的标题 / 副标 / 参照、诉求假设、区块的完稿文案。名字、id、状态、栏位 key、类别、角色、摘要等结构字段一律不行；
 * 线框的整块 HTML 不走改写（改线框在会话里交候选，过 lp-editor-core 校验）。
 */
const REWRITE_LEAVES = new Set(["point", "details", "bullet", "summary", "title", "proof", "edge", "text", "subhead", "reference"]);
const COPY_LEAVES = new Set(["eyebrow", "headline", "claim", "description", "cta", "ctaNote"]);
const REWRITE_CONTAINERS = new Set(["personas", "analysis", "overview", "points", "axes", "zeitgeist", "copies", "sections", "bullets"]);
const keysOf = (path: string) => path.split("/").slice(1).map((k) => k.replace(/~1/g, "/").replace(/~0/g, "~"));
export function rewritablePath(path: string): boolean {
  const keys = keysOf(path);
  if (keys.length < 2 || (keys[0] !== "messaging" && keys[0] !== "outline")) return false;
  if (keys.length === 2) return keys[0] === "outline" && keys[1] === "storyline";
  const leaf = keys[keys.length - 1]!;
  const mid = keys.slice(1, -1);
  if (mid[mid.length - 1] === "copy") return COPY_LEAVES.has(leaf) && mid.slice(0, -1).every((k) => /^\d+$/.test(k) || REWRITE_CONTAINERS.has(k));
  return REWRITE_LEAVES.has(leaf) && mid.every((k) => /^\d+$/.test(k) || REWRITE_CONTAINERS.has(k));
}

/** 定稿里某个文字字段（只认 rewritablePath） */
function pointerGet(d: PlanDraft, path: string): unknown {
  if (!rewritablePath(path)) return undefined;
  const keys = keysOf(path);
  let cur: unknown = d;
  for (const k of keys) cur = cur && typeof cur === "object" ? (cur as Record<string, unknown>)[k] : undefined;
  return cur;
}
/** 写一个文案字段，再把那一幕整份归一（长度、结构都回到合法形状） */
function pointerSet(d: PlanDraft, path: string, value: string): PlanDraft {
  const out = JSON.parse(JSON.stringify(d)) as PlanDraft;
  const keys = keysOf(path);
  let cur = out as unknown as Record<string, unknown>;
  for (const k of keys.slice(0, -1)) cur = cur[k] as Record<string, unknown>;
  cur[keys[keys.length - 1]!] = value;
  return keys[0] === "messaging" ? { ...out, messaging: normalizeMessaging(out.messaging) } : { ...out, outline: normalizeOutline(out.outline) };
}

// ── 发起、查状态、应用 ─────────────────────────────────────────────

/** POST /plans/:id/ai/:op → 202 任务 */
export async function startPlanAi(ctx: Context, planId: string, op: string, body: unknown, ui: Locale): Promise<PlanAiTask> {
  if (!(PLAN_AI_OPS as readonly string[]).includes(op)) fail(404, "没有这种 AI 能力", undefined, { code: "plan_ai_unknown" });
  requireEdit(ctx);
  const schema = PLAN_AI_INPUT[op as PlanAiOp];
  const parsed = schema.safeParse(body ?? {});
  if (!parsed.success) fail(400, "参数不对：{issues}", { issues: parsed.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("；") }, { code: "invalid_input" });
  const input = parsed.data as Record<string, unknown>;
  const p = await loadPlan(ctx, planId, "edit");
  let origin: string | undefined;
  if (op === "refine") {
    const item = refineItem(p.draft, input.target as RefineTarget);
    if (!item) fail(404, "要修改的这一项不在了（可能被删了或改了名字）", undefined, { code: "plan_item_missing" });
    origin = sha256(JSON.stringify(item));
  }
  if (op === "rewrite") {
    if (!rewritablePath(String(input.path))) fail(400, "这个位置不能改写（只能改诉求设计与构成里的文案）", undefined, { code: "plan_path_not_editable" });
    const cur = pointerGet(p.draft, String(input.path));
    if (typeof cur !== "string" || cur !== input.text) fail(409, "这段文字在别处改过了，请重新选中再改写", undefined, { code: "plan_item_changed" });
    origin = sha256(cur as string);
  }
  if (op === "copies" && !p.draft.messaging.personas.length) fail(409, "先有画像与诉求轴（采用诉求设计的候选）再写文案", undefined, { code: "plan_step_locked", details: { need: "messaging" } });
  const { rateLimit } = await import("../cluster/ratelimit.ts");
  const rl = await rateLimit(`plan_ai:${ctx.workspaceId}:${ctx.userId}`, RATE_LIMIT.n, RATE_LIMIT.windowMs);
  if (!rl.ok) fail(429, "AI 请求太频繁了，{n} 秒后再试", { n: rl.retryAfter }, { code: "plan_ai_rate_limited" });
  const task: PlanAiTask = { id: randomUUID(), op: op as PlanAiOp, status: "running", startedAt: now() };
  const payload: Payload = { userId: ctx.userId, ui, planId: p.row.id, input, task, ...(origin ? { origin } : {}) };
  const { ensureJob, schedulerNow } = await import("../engine/scheduler.ts");
  await ensureJob(ctx.workspaceId, PLAN_AI_JOB, task.id, schedulerNow(), payload);
  return task;
}

async function jobOf(ctx: Context, planId: string, taskId: string): Promise<{ id: string; p: Payload }> {
  const { getJob } = await import("../engine/scheduler.ts");
  const job = await getJob(ctx.workspaceId, PLAN_AI_JOB, taskId);
  const p = job ? parsePayload(job.payload) : null;
  if (!job || !p || p.userId !== ctx.userId || p.planId !== planId) fail(404, "这次 AI 任务找不到了（可能已经过期），重新发起就好", undefined, { code: "plan_ai_missing" });
  return { id: job!.id, p: p! };
}

/** GET /plans/:id/ai/:taskId：只给发起人；running 太久当作中断 */
export async function planAiState(ctx: Context, planId: string, taskId: string, ui: Locale): Promise<PlanAiTask> {
  const { p } = await jobOf(ctx, planId, taskId);
  const t = p.task;
  if (t.status === "running" && now() - t.startedAt > STUCK_AFTER_MS) return { ...t, status: "failed", error: translate(ui, msg("AI 任务中断了，请重试")), code: "plan_ai_interrupted" };
  return t;
}

/**
 * GET /plans/:id/ai：这个人在这份企划上最近的 AI 任务（进行中的、结果还在的，新的在前，最多 20 个）。
 * 离开编辑器再回来（换了标签页、刷新、换了节点）时界面靠它接上：还在跑的继续等，做完的结果可以接着看、应用。
 */
export async function listPlanAi(ctx: Context, planId: string, ui: Locale): Promise<{ task: PlanAiTask; input: Record<string, unknown> }[]> {
  const p = await loadPlan(ctx, planId, "view");
  // 在库里按发起人与企划筛（载荷是 JSON.stringify 的 Payload，两个字段的写法固定），不把整个工作空间的任务拉回来
  const like = (k: string, v: string) => `%${JSON.stringify({ [k]: v }).slice(1, -1).replace(/[%_\\]/g, "\\$&")}%`;
  const rows = await repo(ScheduledJobs)
    .createQueryBuilder("j")
    .select(["j.id", "j.payload"])
    .where(`j."workspaceId" = :ws AND j.kind = :kind`, { ws: ctx.workspaceId, kind: PLAN_AI_JOB })
    .andWhere(`j.payload LIKE :u ESCAPE '\\'`, { u: like("userId", ctx.userId) })
    .andWhere(`j.payload LIKE :p ESCAPE '\\'`, { p: like("planId", p.row.id) })
    .getMany();
  const out: { task: PlanAiTask; input: Record<string, unknown> }[] = [];
  for (const r of rows) {
    const x = parsePayload(r.payload);
    if (!x || x.userId !== ctx.userId || x.planId !== p.row.id) continue;
    const t = x.task;
    const stuck = t.status === "running" && now() - t.startedAt > STUCK_AFTER_MS;
    out.push({ task: stuck ? { ...t, status: "failed", error: translate(ui, msg("AI 任务中断了，请重试")), code: "plan_ai_interrupted" } : t, input: x.input });
  }
  return out.sort((a, b) => b.task.startedAt - a.task.startedAt).slice(0, 20);
}

/**
 * POST /plans/:id/ai/:taskId/apply { variant }：把单卡修改 / 改写的结果写进定稿（一笔修订，可撤回）。
 * 发起之后那一项被别处改过 → 409 plan_item_changed（不覆盖别人的改动）。同一个结果只能应用一次。
 */
export async function applyPlanAi(ctx: Context, planId: string, taskId: string, variant: number, ui: Locale): Promise<{ rev: number; draft: PlanDraft }> {
  requireEdit(ctx);
  const { id: jobId, p } = await jobOf(ctx, planId, taskId);
  const r = p.task.result;
  if (p.task.status !== "done" || !r || (r.op !== "refine" && r.op !== "rewrite")) fail(409, "这个结果不能应用", undefined, { code: "plan_ai_not_applicable" });
  if (p.task.applied) fail(409, "这个结果已经应用过了", undefined, { code: "plan_ai_applied" });
  const plan = await loadPlan(ctx, planId, "edit");
  let next: PlanDraft;
  let label: string;
  if (r!.op === "refine") {
    const v = r!.variants[variant];
    if (v === undefined) fail(400, "没有这个版本", undefined, { code: "invalid_variant" });
    const cur = refineItem(plan.draft, r!.target);
    if (!cur || sha256(JSON.stringify(cur)) !== p.origin) fail(409, "这一项在别处改过了，AI 的修改没有应用；请重新发起", undefined, { code: "plan_item_changed" });
    next = replaceItem(plan.draft, r!.target, v);
    const instr = String(p.input.instruction ?? "").slice(0, 80);
    label = `${translate(ui, msg("AI 修改：{target}"), { target: targetLabel(r!.target) })}${instr ? `（「${instr}」）` : ""}`;
  } else {
    const cur = pointerGet(plan.draft, r!.path);
    if (typeof cur !== "string" || sha256(cur) !== p.origin) fail(409, "这段文字在别处改过了，改写没有应用；请重新发起", undefined, { code: "plan_item_changed" });
    next = pointerSet(plan.draft, r!.path, r!.text);
    label = `${translate(ui, msg("AI 改写"))}（「${String(p.input.instruction ?? "").slice(0, 80)}」）`;
  }
  const rev = await writeDraft(ctx, plan.row.id, plan.row.draftRev, next!);
  await recordRevision(ctx, { assetId: plan.row.id, rev, label: label!, source: "ai", snapshot: plan.text });
  p.task.applied = true;
  await repo(ScheduledJobs).update({ id: jobId }, { payload: JSON.stringify(p) });
  return { rev, draft: next! };
}

// ── 执行 ──────────────────────────────────────────────────────────

class JobError extends Error {
  constructor(
    readonly source: string,
    readonly code: string,
    readonly params?: Record<string, string | number>,
  ) {
    super(source);
  }
}

async function ask(ctx: Context, planId: string, system: string, user: string, o: { maxTokens: number; timeoutMs?: number; signal: AbortSignal }): Promise<string> {
  const { completeOnce } = await import("../engine/complete.ts");
  try {
    return await completeOnce(ctx, { system, user }, { source: "plan_ai", sourceRef: planId, maxTokens: o.maxTokens, timeoutMs: o.timeoutMs ?? 120_000, temperature: 0.7, signal: o.signal });
  } catch (e) {
    if ((e as { skip?: boolean })?.skip) throw new JobError(msg("还没有能用的模型：在「工作空间设置 → 模型连接」里给 Kumi 选一个模型"), "no_model");
    if (e instanceof ApiError) throw e;
    throw new JobError(msg("AI 没有完成：{error}"), "plan_ai_failed", { error: (e instanceof Error ? e.message : String(e)).slice(0, 200) });
  }
}

/** 写定稿：别处同时改过（stale_rev）就重读再做一次，最多三次 */
async function writeWithRetry(ctx: Context, planId: string, mutate: (d: PlanDraft) => PlanDraft | null, label: string): Promise<number | null> {
  for (let i = 0; ; i++) {
    const plan = await loadPlan(ctx, planId, "edit");
    const next = mutate(plan.draft);
    if (!next) return null;
    try {
      const rev = await writeDraft(ctx, plan.row.id, plan.row.draftRev, next);
      await recordRevision(ctx, { assetId: plan.row.id, rev, label, source: "ai", snapshot: plan.text });
      return rev;
    } catch (e) {
      if (i < 2 && e instanceof ApiError && e.code === "stale_rev") continue;
      throw e;
    }
  }
}

/** 用户指定的网页：safeFetch 取 HTML，取可见正文（≤10000 字）。读不到返回 null（如实告诉模型，不引用） */
async function readPage(url: string, signal: AbortSignal): Promise<{ title: string; text: string } | null> {
  try {
    const { safeFetch } = await import("../network.ts");
    const res = await safeFetch(url, { signal, headers: { accept: "text/html,application/xhtml+xml" } } as never);
    if (!res.ok || !/html/i.test(res.headers.get("content-type") ?? "")) return null;
    const html = (await res.text()).slice(0, 2_000_000);
    const doc = new JSDOM(html).window.document;
    for (const el of Array.from(doc.querySelectorAll("script, style, noscript, svg, template"))) el.remove();
    const text = (doc.body?.textContent ?? "").replace(/[ \t ]+/g, " ").replace(/\n\s*\n+/g, "\n").trim().slice(0, 10_000);
    return text ? { title: (doc.title ?? "").trim().slice(0, 200), text } : null;
  } catch {
    return null;
  }
}

/** 一幕给模型看的样子（模拟用户的 artifact、查证来源的上游） */
function actText(d: PlanDraft, act: PlanAct): string {
  if (act === "messaging") return renderBrief(d.messaging, "outline");
  if (act === "outline")
    return [`Storyline: ${d.outline.storyline}`, ...d.outline.sections.map((s, i) => `${i + 1}. [${s.purpose}] ${s.name}\n${[s.copy.eyebrow, s.copy.headline, s.copy.claim, s.copy.description, s.copy.cta, s.copy.ctaNote].filter(Boolean).join("\n")}`)].join("\n\n");
  return d.wireframe.sections
    .map((s) => {
      const doc = new JSDOM(`<body>${s.html}</body>`).window.document;
      const imgs = Array.from(doc.querySelectorAll("img")).map((i) => `[image: ${i.getAttribute("alt") ?? ""}]`);
      return `## ${s.name}\n${(doc.body.textContent ?? "").replace(/\s+/g, " ").trim()}${imgs.length ? `\n${imgs.join(" ")}` : ""}`;
    })
    .join("\n\n");
}

async function runOp(ctx: Context, p: Payload, signal: AbortSignal, save: () => Promise<void>): Promise<PlanAiResult> {
  const plan = await loadPlan(ctx, p.planId, "view");
  const d = plan.draft;
  const lang: PlanLang = d.intake.language;
  const input = p.input;
  const op = p.task.op;
  /** 模型回复先存进任务再处理：节点挂了换节点重跑时不再调模型 */
  const cached = async (key: string, fn: () => Promise<string>): Promise<string> => {
    const hit = p.stash?.raw?.[key];
    if (hit !== undefined) return hit;
    const v = await fn();
    p.stash = { ...(p.stash ?? {}), raw: { ...(p.stash?.raw ?? {}), [key]: v } };
    await save();
    return v;
  };
  if (op === "copies") {
    if (!p.stash?.items) {
      const existing = d.messaging.copies.map((c) => c.text);
      const brief = renderBrief(d.messaging, "outline");
      const pr = P.copiesPrompt(lang, brief, existing, typeof input.direction === "string" ? input.direction : undefined);
      const raw = await ask(ctx, p.planId, pr.system, pr.user, { maxTokens: 6000, signal });
      const items = P.parseCopies(raw, existing);
      if (!items.length) throw new JobError(msg("AI 这次没写出文案，换个方向再试"), "plan_ai_empty");
      // 两段式（逗号断开）太多：读起来像机器写的，多出来的改写成一行（失败就留着这批）
      const excess = P.excessCommaSplits(items.map((c) => c.headline));
      if (excess.length) {
        try {
          const fixRaw = await ask(ctx, p.planId, pr.system, P.commaFixPrompt(lang, excess.map((i) => items[i]!.headline)), { maxTokens: 2000, signal });
          const fixes = P.parseCopies(fixRaw, [...existing, ...items.map((c) => c.headline)]);
          excess.forEach((idx, k) => {
            if (fixes[k]) items[idx] = { ...fixes[k], use: fixes[k].use ?? items[idx]!.use };
          });
        } catch (e) {
          log.warn("[plans] 文案两段式改写失败，保留这批", { err: e instanceof Error ? e.message : String(e) });
        }
      }
      p.stash = { items: items.map((c) => ({ id: randomUUID(), ...c })) };
      await save();
    }
    const stash = p.stash.items!;
    const direction = typeof input.direction === "string" && input.direction ? input.direction.slice(0, 80) : "";
    const label = direction ? translate(p.ui, msg("AI 再写了一批文案（方向：{direction}）"), { direction }) : translate(p.ui, msg("AI 再写了一批文案"));
    let added: string[] = [];
    await writeWithRetry(
      ctx,
      p.planId,
      (draft) => {
        if (stash.every((s) => draft.messaging.copies.some((c) => c.id === s.id))) return null; // 重跑：已经写过了
        const ids = stash.map((s) => s.id);
        let k = 0;
        const r = addCopies(draft.messaging, stash as never, "append", () => ids[k++] ?? randomUUID());
        // 去重 / 超长都丢掉了：不写空修订
        if (!r.added.length) return null;
        added = r.added.map((c) => c.id);
        return { ...draft, messaging: r.next };
      },
      label,
    );
    // 重跑时已写过：按存的 id 认哪些进了文案池
    if (!added.length) added = stash.map((s) => s.id).filter((id) => d.messaging.copies.some((c) => c.id === id));
    return { op: "copies", added, gaps: copyBatchGaps(stash.map((s) => ({ text: s.headline, use: s.use as never, reference: s.reference }))) };
  }
  if (op === "classify") {
    const untagged = d.messaging.copies.filter((c) => !c.use).slice(0, 100);
    if (!untagged.length) return { op: "classify", tagged: 0 };
    if (!p.stash?.uses) {
      const pr = P.classifyPrompt(untagged);
      const uses = P.parseUses(await ask(ctx, p.planId, pr.system, pr.user, { maxTokens: 1500, signal }), untagged.length);
      p.stash = { uses: Object.fromEntries(untagged.flatMap((c, i) => (uses[i] ? [[c.id, uses[i]!]] : []))) };
      await save();
    }
    const uses = p.stash.uses!;
    await writeWithRetry(
      ctx,
      p.planId,
      (draft) => {
        const todo = draft.messaging.copies.filter((c) => !c.use && uses[c.id]);
        if (!todo.length) return null;
        return { ...draft, messaging: { ...draft.messaging, copies: draft.messaging.copies.map((c) => (!c.use && uses[c.id] ? { ...c, use: uses[c.id] as never } : c)) } };
      },
      translate(p.ui, msg("AI 给文案补了用途")),
    );
    return { op: "classify", tagged: Object.keys(uses).length };
  }
  if (op === "refine") {
    const target = input.target as RefineTarget;
    const item = refineItem(d, target);
    if (!item) throw new JobError(msg("要修改的这一项不在了（可能被删了或改了名字）"), "plan_item_missing");
    const versions = Number(input.versions) === 3 ? 3 : 1;
    const isSection = target.kind === "section";
    const context = isSection
      ? `${renderBrief(d.messaging, "outline")}\n\n${renderPreferences(d.outline.preferences)}\n\n## Current outline\n${actText(d, "outline")}`
      : [...d.messaging.personas.map((x) => JSON.stringify({ type: "persona", ...x })), ...d.messaging.overview.map((f) => JSON.stringify({ type: "overview", ...f })), JSON.stringify({ type: "axes", items: d.messaging.axes })].join("\n");
    const shown = target.kind === "persona" ? { type: "persona", ...(item as object) } : target.kind === "card" ? { type: "overview", ...(item as object) } : target.kind === "axes" ? { type: "axes", items: item } : target.kind === "zeitgeist" ? { type: "zeitgeist", points: item } : { type: "section", ...(item as object) };
    const pr = P.refinePrompt({ kind: target.kind, lang, instruction: String(input.instruction ?? ""), item: shown, context, versions, rules: P.copywritingRules(lang, isSection ? "sectionCopy" : "brief") });
    const raw = await cached("refine", () => ask(ctx, p.planId, pr.system, pr.user, { maxTokens: 3500 * versions, signal }));
    const variants = P.fencedObjects(raw)
      .map((o): unknown => {
        if (target.kind === "persona") return normalizePersona({ ...o, name: o.name ?? target.name });
        if (target.kind === "card") return normalizeFacet({ ...o, facet: target.facet });
        if (target.kind === "axes") return (Array.isArray(o.items) ? o.items : Array.isArray(o.analysis) ? o.analysis : []).map(normalizePoint).filter((x: { bullet: string }) => x.bullet);
        if (target.kind === "zeitgeist") return (Array.isArray(o.points) ? o.points : []).map(normalizePoint).filter((x: { details: string }) => x.details);
        const s = normalizeSection({ ...o, purpose: o.purpose ?? (item as { purpose: string }).purpose });
        // 改名不能撞上别的区块
        return s && (s.name === target.name || !d.outline.sections.some((x) => x.name === s.name)) ? s : s ? { ...s, name: target.name } : null;
      })
      .filter((v) => v && (!Array.isArray(v) || v.length))
      .slice(0, versions);
    if (!variants.length) throw new JobError(msg("AI 这次没给出可用的修改，换个说法再试"), "plan_ai_empty");
    return { op: "refine", target, original: item, variants };
  }
  if (op === "explain") {
    const pc = await planContext(ctx, d);
    const refs: Record<string, { kind: string; id?: string; title: string }> = {};
    const material = pc.resolved
      .map((r, i) => {
        const ref = `r${i + 1}`;
        refs[ref] = { kind: r.ref.kind, ...(r.ref.id ? { id: r.ref.id } : {}), title: r.ref.title };
        return `### ${r.ref.title} (ref: ${ref}${r.ref.slot ? `, ${r.ref.slot}` : ""})\n${r.missing ? "(could not be loaded)" : JSON.stringify(r.content).slice(0, 3000)}`;
      })
      .join("\n\n");
    refs.notes = { kind: "notes", title: "notes" };
    const act = input.act as PlanAct;
    const upstream = act === "messaging" ? "" : `\n\n## Storyline and section outline\n${actText(d, "outline")}`;
    const user = `Output language: ${p.ui}\nPlan step: ${act}\n\n## The user's material\n${material || "(none)"}\n\n### Additional notes (ref: notes)\n${d.intake.notes || "(none)"}\n\n## The plan's brief\n${renderBrief(d.messaging, "outline")}${upstream}\n\n${P.targetBlock(input as never)}\n\nExplain where this text came from.`;
    const raw = await cached("explain", () => ask(ctx, p.planId, P.EXPLAIN_SYSTEM, user, { maxTokens: 3000, signal }));
    const ex = pickSourceExplanation(raw, new Set(Object.keys(refs)));
    if (!ex) throw new JobError(msg("AI 这次没给出来源说明，再试一次"), "plan_ai_empty");
    const composition = measureComposition(String(input.text), ex.claims);
    return { op: "explain", reason: ex.reason, claims: ex.claims, composition, level: levelOf(composition), refs };
  }
  if (op === "rewrite") {
    let pageRead: boolean | undefined = p.stash?.raw?.pageRead === undefined ? undefined : p.stash.raw.pageRead === "1";
    const raw = await cached("rewrite", async () => {
      const pc = await planContext(ctx, d);
      let pageBlock = "";
      if (typeof input.url === "string") {
        const page = await readPage(input.url, signal);
        pageRead = !!page;
        p.stash = { ...(p.stash ?? {}), raw: { ...(p.stash?.raw ?? {}), pageRead: page ? "1" : "0" } };
        pageBlock = page ? `\n\n## Page the user named\nURL: ${input.url}\nTitle: ${page.title}\n\`\`\`text\n${page.text}\n\`\`\`` : `\n\n## Page the user named\nURL: ${input.url}\n(could not be read — do not cite it)`;
      }
      const user = `Output language: ${lang}\n\n## The user's material\n${pc.material || "(none)"}\n\n## The plan's brief\n${renderBrief(d.messaging, "outline")}${pageBlock}\n\n${P.targetBlock(input as never)}\n\nInstruction: ${String(input.instruction)}`;
      return ask(ctx, p.planId, P.REWRITE_SYSTEM, user, { maxTokens: 2000, signal });
    });
    const text = P.pickRewrittenText(raw);
    if (!text) throw new JobError(msg("AI 这次没写出改写，再试一次"), "plan_ai_empty");
    return { op: "rewrite", path: String(input.path), original: String(input.text), text, ...(pageRead !== undefined ? { pageRead } : {}) };
  }
  // sim
  const act = input.act as PlanAct;
  const personas = d.messaging.personas;
  const who = (typeof input.persona === "string" && personas.find((x) => x.name === input.persona)) || personas[0] || null;
  const strict = input.stance === "strict";
  const personaBlock = `<persona-context>\n${who ? `<you-are>${who.name}</you-are>\n` : ""}<audience-analysis>\n${personas.map((x) => JSON.stringify(x)).join("\n") || "(none — be a plausible everyday member of the page's apparent target audience)"}\n</audience-analysis>\n</persona-context>`;
  const artifact = `<artifact act="${act}">\n${actText(d, act).slice(0, 12_000)}\n</artifact>`;
  const user = `Output language: ${p.ui}\n\n${personaBlock}\n\n${artifact}\n\n${String(input.question)}`;
  const answer = (await cached("sim", () => ask(ctx, p.planId, P.SIM_SYSTEM + (strict ? `\n\n${P.SIM_STRICT}` : ""), user, { maxTokens: 1200, timeoutMs: 90_000, signal }))).trim();
  if (!answer) throw new JobError(msg("模拟用户这次没有回答，再问一次"), "plan_ai_empty");
  return { op: "sim", persona: who?.name ?? null, stance: strict ? "strict" : "default", answer };
}

/** 登记定时任务种类 plan_ai（server/index.ts 启动时调用；只有 worker 节点认领） */
export async function registerPlanAiJob(): Promise<void> {
  const { registerJobKind } = await import("../engine/scheduler.ts");
  const { authorize } = await import("../store");
  registerJobKind(PLAN_AI_JOB, {
    timeoutMs: JOB_TIMEOUT_MS,
    async handler(sys, job, o) {
      const p = parsePayload(job.payload);
      if (!p || p.task.status !== "running") return { nextRunAt: null };
      const save = async () => {
        await repo(ScheduledJobs).update({ id: job.id }, { payload: JSON.stringify(p) });
      };
      const finish = () => {
        p.task.finishedAt = now();
        return { nextRunAt: o.now + RESULT_TTL_MS, payload: p };
      };
      const ctx = await authorize(p.userId, sys.workspaceId).catch(() => null);
      if (!ctx) {
        p.task.status = "failed";
        p.task.error = translate(p.ui, msg("发起的人已经没有这个工作空间的权限"));
        return finish();
      }
      try {
        p.task.result = await runOp(ctx, p, o.signal, save);
        p.task.status = "done";
      } catch (e) {
        log.warn("[plans] 企划 AI 任务失败", { op: p.task.op, err: e instanceof Error ? e.message : String(e) });
        p.task.status = "failed";
        if (e instanceof JobError) {
          p.task.error = translate(p.ui, e.source, e.params);
          p.task.code = e.code;
        } else if (e instanceof ApiError) {
          p.task.error = translate(p.ui, e.source, e.params as never);
          if (e.code) p.task.code = e.code;
        } else p.task.error = translate(p.ui, msg("AI 没有完成：{error}"), { error: (e instanceof Error ? e.message : String(e)).slice(0, 200) });
      }
      return finish();
    },
  });
}

export const isPlanAiOp = (v: unknown): v is PlanAiOp => typeof v === "string" && (PLAN_AI_OPS as readonly string[]).includes(v);
export { isPlanAct };
