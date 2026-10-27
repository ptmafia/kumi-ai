/**
 * 对话式上手（docs/superpowers/specs/2026-10-24-conversational-onboarding-design.md；状态机与话术在 shared/onboarding.ts、./copy.ts）。
 *
 * - 第一次进入工作空间（还没有自己发起过会话）：建一个普通会话「开始使用 Kumi」（界面语言），写入第一步；已经用过 Kumi 的人只记一行、不出现。
 *   每人每个工作空间一次（onboarding 表一行）。
 * - Kumi 每一步是会话里的一条 kumi.onboarding 说明（server/engine/durable/write.ts appendDurableNote）：话由这里按模板写，快捷回复、卡片、
 *   连接按钮由界面按 details 画；模型下一轮也看得到这段上下文（正文写明是上手引导、不是用户的提问）。
 * - 用户点选 → POST /api/onboarding/act：只认当前这一步（重复点、两个标签页都不跳步）；状态用比较后写（CAS），并发的第二次原样返回。
 * - 要靠一次普通运行完成的步骤（建「今天」规则、试一个问题、上传表格）先记 await，运行结束钩子（onRunFinished）再往下走；
 *   接平台在平台接好时（OAuth 回调、填好凭据，server/api.ts platformConnected）往下走，界面集成卡片看到接好了也会来查一次（幂等）。
 * - 用户中途直接打字：照常回答，步骤留着；界面在输入框上方给一行「接着做」（POST /api/onboarding/resume 把当前一步再问一次）。
 * - 「负责什么」存成个人记忆（类别「角色」，结构字段 role）；个人记忆关着时只记在这里，不写记忆。
 * - 埋点：firstAnswerAt（所有者第一个用自己数据算出的答案）、firstQuestionAt（第一次提问）、finishedAt；计数器 kumi_onboarding_*（server/metrics.ts）。
 */
import { In, IsNull, MoreThanOrEqual } from "typeorm";
import { repo } from "../db/data-source.ts";
import { Memberships, Onboarding, OntoRules, Sessions, Users, Workspaces, type OnboardingRow } from "../db/entities.ts";
import { fail, type Context } from "../store";
import { log } from "../log";
import { inc } from "../metrics.ts";
import { msg, translate, normalizeLocale, type Locale } from "../../shared/i18n/index.ts";
import {
  advance,
  initialState,
  isWorkRole,
  ONBOARDING_NOTE_TYPE,
  rolesFor,
  todayRulePlan,
  trackOf,
  validTime,
  WORK_ROLE_LABEL,
  WORK_ROLE_MEMORY,
  SKIP_LABEL,
  type OnboardingAct,
  type OnboardingActResult,
  type OnboardingNoteDetails,
  type OnboardingState,
  type OnboardingStep,
  type OnboardingView,
  type WorkRole,
} from "../../shared/onboarding.ts";
import { platformLabel } from "../../shared/ontology/labels.ts";
import type { StandardPlatform } from "../../shared/ontology/standard-actions.ts";
import { NARRATIVE_FIRST } from "../../shared/narrative.ts";
import { COPY, platformList, roleQuestionsText, ruleCondition, trOf } from "./copy.ts";
import { roleAnswer, sampleAnswer } from "./first-answer.ts";
import { birthRecord, connectedPlatforms, renameWorkspace } from "./hatch.ts";
import { allReal, genericPlan, memberTune, ONBOARDING_PLATFORMS as HATCH_ONE_CLICK, planOf, planSource, tightCjk, type HatchPlan } from "../../shared/hatch.ts";
import type { HatchThen } from "../../shared/onboarding.ts";

/** 「开始使用 Kumi」：会话名（源文案） */
export const ONBOARDING_SESSION_NAME = msg("开始使用 Kumi");
/** 接平台时替用户说的那句（与「连接 X」同一句源文案，先接后答认得：server/engine/connect-first.ts） */
const CONNECT_PROMPT = msg("帮我接入 {platform} 的数据");
/** 上手里能点的平台：有数据包、能一键接的三个（Meta 有内置只读模板，Shopify、Ptengine 由 Kumi 在对话里接）；shared/hatch.ts 同一份 */
export const ONBOARDING_PLATFORMS: StandardPlatform[] = HATCH_ONE_CLICK;

const parseState = (row: Pick<OnboardingRow, "state">): OnboardingState => JSON.parse(row.state) as OnboardingState;
const localeOf = (row: Pick<OnboardingRow, "locale">): Locale => normalizeLocale(row.locale) ?? "zh";

function requireUser(ctx: Context) {
  if (ctx.apiKeyId || !ctx.userId) fail(403, "这个接口只对登录用户开放");
}

const rowOf = (ctx: Pick<Context, "workspaceId" | "userId">) => repo(Onboarding).findOneBy({ workspaceId: ctx.workspaceId, userId: ctx.userId });

/** GET /api/onboarding：自己的上手会话与走到哪一步（没有就都是 null） */
export async function onboardingView(ctx: Context): Promise<OnboardingView> {
  requireUser(ctx);
  const row = await rowOf(ctx);
  if (!row?.sessionId) return { sessionId: null, state: null };
  return { sessionId: row.sessionId, state: parseState(row) };
}

/**
 * POST /api/onboarding/start（首页打开时调用）：第一次进这个工作空间、还没有自己发起过会话 → 建「开始使用 Kumi」并写入第一步，created = true（界面跳过去）；
 * 已经有这一行的（走过 / 用过）原样返回 created = false。并发的两次只有一次建会话（先抢这一行）。
 */
export async function startOnboarding(ctx: Context, locale: Locale): Promise<{ sessionId: string | null; created: boolean }> {
  requireUser(ctx);
  const existing = await rowOf(ctx);
  if (existing) return { sessionId: existing.sessionId, created: false };
  const now = Date.now();
  const track = trackOf(ctx.role);
  const used = await repo(Sessions).count({ where: { workspaceId: ctx.workspaceId, createdBy: ctx.userId, kind: "conversation" } });
  const base = { workspaceId: ctx.workspaceId, userId: ctx.userId, track, locale, createdAt: now, updatedAt: now, firstAnswerAt: null, firstQuestionAt: null };
  // 先抢这一行：用过 Kumi 的直接记成走完（不出现上手）；没用过的先占住，再建会话
  const claim = used ? { ...base, sessionId: null, state: JSON.stringify({ ...initialState(track), current: null }), finishedAt: now } : { ...base, sessionId: null, state: JSON.stringify(initialState(track)), finishedAt: null };
  try {
    await repo(Onboarding).insert(claim);
  } catch {
    const r = await rowOf(ctx);
    return { sessionId: r?.sessionId ?? null, created: false };
  }
  if (used) return { sessionId: null, created: false };
  try {
    const { kumiAgentId } = await import("../engine/kumi.ts");
    const { createSession } = await import("../engine/sessions.ts");
    const s = await createSession(ctx, await kumiAgentId(ctx, locale), translate(locale, ONBOARDING_SESSION_NAME));
    await repo(Onboarding).update({ workspaceId: ctx.workspaceId, userId: ctx.userId }, { sessionId: s.id });
    const row = (await rowOf(ctx))!;
    const first = await buildNote(ctx, row, parseState(row), "role");
    if (first.details) await appendNotes(row, [first.details]);
    inc("onboarding_started_total", { track });
    return { sessionId: s.id, created: true };
  } catch (e) {
    // 建不出会话：放掉这一行，下次打开首页再试
    await repo(Onboarding).delete({ workspaceId: ctx.workspaceId, userId: ctx.userId }).catch(() => {});
    throw e;
  }
}

// ---------------------------------------------------------------- 每一步的话

/** patch：这一步要顺带记进状态的（孵化开始的时间）；pre：写在这一条前面的说明（邀请前的诞生记录） */
type Built = { details: OnboardingNoteDetails | null; complete?: "done" | "skipped"; patch?: Partial<OnboardingState>; pre?: OnboardingNoteDetails[] };

async function nameOf(userId: string): Promise<string> {
  const u = await repo(Users).findOne({ where: { id: userId }, select: { id: true, name: true, email: true } });
  return u?.name || u?.email?.split("@")[0] || "";
}

/** 平台接好了没有：有能用的平台（或已经要选账户 / 公共本体是人搭的）就算接好了 */
async function isConnected(ctx: Context, locale: Locale): Promise<boolean> {
  const c = await connectedPlatforms(ctx, locale);
  return c.platforms.length > 0 || c.state === "choose" || c.state === "custom";
}

/** 公共本体里的指标名（建「今天」规则看有没有 ROAS、库存） */
async function metricNames(ctx: Context): Promise<Set<string>> {
  try {
    const { loadRuntime } = await import("../ontology/runtime.ts");
    const rt = await loadRuntime(ctx, { ids: ["core"] });
    return new Set(rt.core ? rt.metrics.keys() : []);
  } catch {
    return new Set();
  }
}

/** 团队口径（成员那条线第 2 步）：公共本体的口径里最要紧的最多 3 条 */
async function teamRules(ctx: Context, locale: Locale): Promise<{ items: string[]; ontologyId?: string }> {
  try {
    const { getOntology, ontologyData } = await import("../ontology/defs.ts");
    const a = await getOntology(ctx, "core", { need: "view" });
    const d = ontologyData(a);
    if (!d.v) return { items: [] };
    const basis = d.settings?.defaultBasis;
    if (basis) {
      const { basisDecisions } = await import("../ontology/default-core.ts");
      const ds = basisDecisions(basis.platforms as StandardPlatform[], { ...(d.settings?.values ?? {}) }, { timezone: d.settings?.timezone || "UTC", currency: d.settings?.currency || "USD", weekStart: d.settings?.weekStart }, locale);
      const order = ["roas", "sales", "visits", "week", "timezone", "currency"];
      const rank = (id: string) => (order.includes(id) ? order.indexOf(id) : order.length);
      return { items: [...ds].sort((x, y) => rank(x.id) - rank(y.id)).slice(0, 3).map((x) => x.text), ontologyId: a.id };
    }
    // 人搭的公共本体：前几个有说明的指标（「指标：说明」）
    const { displayName } = await import("../../shared/ontology/term-dictionary.ts");
    const published = (d.published ?? d.draft) as { metrics?: { title?: string; name: string; description?: string }[] } | undefined;
    const items = (published?.metrics ?? [])
      .filter((m) => m.description?.trim())
      .slice(0, 3)
      .map((m) => translate(locale, msg("{title}：{description}"), { title: displayName(m.title || m.name, locale), description: m.description!.trim().slice(0, 120) }));
    return { items, ontologyId: a.id };
  } catch {
    return { items: [] };
  }
}

async function buildNote(ctx: Context, row: OnboardingRow, s: OnboardingState, step: OnboardingStep): Promise<Built> {
  const locale = localeOf(row);
  const tr = trOf(locale);
  const para = (...xs: string[]) => xs.filter(Boolean).join("\n\n");
  switch (step) {
    case "role": {
      const name = await nameOf(ctx.userId);
      if (s.track === "owner") {
        // 还能孵化（新工作空间、没有团队默认）：预告一句选了以后会长出什么
        const { teamUiInfo } = await import("../ui-config/service.ts");
        const hint = (await teamUiInfo(ctx)) ? "" : tr(COPY.ownerHatchHint);
        return { details: { v: 1, step, text: para(tr(COPY.ownerHello, { name, narrative: tr(NARRATIVE_FIRST) }), tr(COPY.ownerAsk), hint), roles: rolesFor("owner") } };
      }
      const ws = (await repo(Workspaces).findOne({ where: { id: ctx.workspaceId }, select: { id: true, name: true } }))?.name ?? "";
      const { platforms } = await connectedPlatforms(ctx, locale);
      const ownerRow = await repo(Memberships).findOne({ where: { workspaceId: ctx.workspaceId, role: "owner" }, select: { workspaceId: true, userId: true } });
      const owner = ownerRow && ownerRow.userId !== ctx.userId ? await nameOf(ownerRow.userId) : "";
      const hello =
        s.track === "viewer"
          ? tr(COPY.viewerHello, { workspace: ws, name })
          : platforms.length
            ? tr(owner ? COPY.memberHello : COPY.memberHelloTeam, { workspace: ws, name, owner, platforms: platformList(platforms.map((p) => p.label), tr) })
            : tr(COPY.memberHelloNoData, { workspace: ws, name });
      // 团队的 Kumi 是所有者孵化的：成员第一句说清楚（这是团队的界面，不用再孵化）
      const { teamUiInfo } = await import("../ui-config/service.ts");
      const hatched = s.track === "member" && (await teamUiInfo(ctx))?.action === "hatch" ? tr(owner ? COPY.memberHatched : COPY.memberHatchedTeam, { workspace: ws, owner }) : "";
      return { details: { v: 1, step, text: para(hatched, hello, tr(s.track === "viewer" ? COPY.viewerAsk : COPY.memberAsk)), roles: rolesFor(s.track) } };
    }
    case "connect": {
      const { platforms } = await connectedPlatforms(ctx, locale);
      // 一句话声明的：用那句话的概括说（「好，护肤品牌的小红书和抖音投放」），不套角色的话术；直接开始的不说空话
      const lead = s.hatch?.plan?.via === "describe" && s.hatch.plan.summary ? tr(COPY.connectLeadDescribed, { summary: s.hatch.plan.summary }) : s.role ? tr(COPY.connectLead[s.role]) : "";
      // 进上手之前就接好了：直接用，下一步出答案
      if (platforms.length && !s.skipped.includes("connect")) return { details: { v: 1, step, text: para(lead, tr(COPY.connectAlready, { platforms: platformList(platforms.map((p) => p.label), tr) })) }, complete: "done" };
      const again = s.done.includes("answer") || s.via === "sample";
      // 孵化声明里不在内置平台的来源（小红书、Google Ads……）：多一块「在对话里接上 X」
      const src = s.track === "owner" && s.hatch?.plan ? planSource(s.hatch.plan) : null;
      // 声明里说的是有内置模板、但不在方块里的核心平台（Google Ads、GA4，C 成熟连接）：排第一块，一点就按模板接
      const extra = src?.oneClick && !ONBOARDING_PLATFORMS.includes(src.oneClick) ? [src.oneClick] : [];
      return { details: { v: 1, step, text: again ? tr(COPY.connectAgain) : para(lead, tr(COPY.connectAsk)), platforms: [...extra, ...ONBOARDING_PLATFORMS], ...(src?.chat && src.label ? { source: src.label } : {}) } };
    }
    case "answer": {
      if (s.via === "sample") return { details: { v: 1, step, text: "", answer: sampleAnswer(s.role, locale) }, complete: "skipped" };
      if (s.skipped.includes("connect")) return { details: null, complete: "skipped" };
      // 上传表格：这一轮由 Kumi 按表回答（普通运行），不再另算
      if (s.via === "upload") return { details: null, complete: "done" };
      const r = await roleAnswer(ctx, s.role, locale);
      return answerBuilt(r.answer, r.real, tr);
    }
    case "today": {
      const plan = s.track === "owner" && s.via !== "sample" && !s.skipped.includes("connect") ? todayRulePlan(s.role, await metricNames(ctx)) : null;
      if (!plan) return { details: { v: 1, step, text: tr(COPY.todayExplain) }, complete: "done" };
      return { details: { v: 1, step, text: tr(COPY.todayRule, { condition: ruleCondition(plan, tr) }), rule: { sentence: ruleCondition(plan, tr), time: "09:00" } } };
    }
    case "invite": {
      // 孵化过的所有者：邀请前先写诞生记录（回到接数据后再走到这里会重写一份）
      if (s.hatch?.confirmedAt && !s.hatch.birthAt) {
        const birth = await birthRecord(ctx, row, s, locale);
        // 这份是合上的（四格都是真的）：对话以外不再重写；这段对话是上手，留下的搭建标记清掉（7 天后标签收走，不回到「搭建」）
        await clearEndedBuild(row);
        return { details: { v: 1, step, text: tr(COPY.invite) }, pre: [{ v: 1, step: "birth", text: tr(COPY.birthClosing), birth }], patch: { hatch: { ...s.hatch, birthAt: Date.now(), ...(allReal(birth.cells) ? { birthClosed: true as const } : {}) } } };
      }
      return { details: { v: 1, step, text: tr(COPY.invite) } };
    }
    case "rules": {
      const r = await teamRules(ctx, locale);
      return { details: { v: 1, step, text: r.items.length ? tr(COPY.rules) : tr(COPY.rulesNone), rules: r.items, ...(r.ontologyId ? { ontologyId: r.ontologyId } : {}) }, complete: "done" };
    }
    case "try": {
      const { platforms } = await connectedPlatforms(ctx, locale);
      const questions = roleQuestionsText(s.role, platforms.map((p) => p.platform), locale);
      return { details: { v: 1, step, text: s.role ? tr(COPY.tryAsk, { role: tr(WORK_ROLE_LABEL[s.role]) }) : tr(COPY.tryAskNoRole), questions } };
    }
    case "needs":
      return { details: { v: 1, step, text: tr(s.track === "viewer" ? COPY.needsViewer : COPY.needsMember) }, complete: "done" };
    case "hatch": {
      // 只给新工作空间的所有者：已有团队默认的不孵化（这一步不出现）。方案：一句话声明的 / 按角色 / 直接开始的通用模板（h 流第三节）
      const { teamUiInfo } = await import("../ui-config/service.ts");
      if (s.track !== "owner" || (await teamUiInfo(ctx))) return { details: null, complete: "done" };
      const ws = (await repo(Workspaces).findOne({ where: { id: ctx.workspaceId }, select: { id: true, name: true } }))?.name ?? "";
      const plan = planOf(s);
      const src = planSource(plan);
      const next = src.label ? tr(COPY.hatchNextConnect, { platform: src.label }) : tr(COPY.hatchNextChoose);
      const text =
        plan.via === "role" && plan.role && src.label
          ? tr(COPY.hatchGrown, { role: tr(WORK_ROLE_LABEL[plan.role]), platform: src.label })
          : plan.via === "describe" && (plan.summary || plan.role)
            ? tr(COPY.hatchDescribed, { summary: plan.summary ?? tr(WORK_ROLE_LABEL[plan.role!]), next })
            : plan.via === "fallback"
              ? tr(COPY.hatchMisread)
              : tr(COPY.hatchGeneric);
      return {
        details: { v: 1, step, text: tightCjk(text), hatch: { role: plan.role, name: ws, platform: plan.platform, ...(plan.source ? { source: plan.source } : {}), ...(plan.summary ? { summary: plan.summary } : {}), via: plan.via, config: plan.config } },
        patch: { hatch: { ...(s.hatch ?? { startedAt: Number(row.createdAt) }), plan } },
      };
    }
    case "tune": {
      // 被邀请的成员：角色模板里有、团队默认没有的侧栏入口，出一张现有的界面对比卡（只改个人补丁）；一样、没有团队默认时不出现
      const { teamUiInfo, currentFor } = await import("../ui-config/service.ts");
      const team = s.track === "member" && s.role ? await teamUiInfo(ctx) : null;
      const after = team ? memberTune(team.config, s.role!) : null;
      if (!team || !after) return { details: null, complete: "done" };
      const labels = Object.fromEntries((await currentFor(ctx, "team")).sidebar.flatMap((e) => (e.kind === "app" ? [[e.id, e.name]] : [])));
      return { details: { v: 1, step, text: tr(COPY.tune, { role: tr(WORK_ROLE_LABEL[s.role!]) }), tune: { before: team.config, after, labels } } };
    }
  }
}

function answerBuilt(answer: import("../../shared/onboarding.ts").OnboardingAnswer, real: boolean, tr: (s: string, p?: Record<string, string>) => string): Built & { real?: boolean } {
  if (answer.kind === "result") return { details: { v: 1, step: "answer", text: answer.sentence, answer }, complete: "done", real };
  const text = answer.kind === "choose" ? tr(COPY.answerChoose, { title: answer.choice.title }) : answer.kind === "blocked" ? tr(COPY.answerBlocked, { message: answer.message }) : answer.message;
  return { details: { v: 1, step: "answer", text, answer } };
}

// ---------------------------------------------------------------- 推进与写入

/** 模型看到的正文：写明是上手引导（noteEntry 把它当 user 消息放进上下文） */
function modelText(d: OnboardingNoteDetails, locale: Locale): string {
  const tr = trOf(locale);
  const lines = [tr(COPY.modelPrefix)];
  if (d.reply) lines.push(tr(COPY.modelReply, { reply: d.reply }));
  const said = [d.text, ...(d.rules ?? []).map((x) => `- ${x}`)].filter(Boolean).join("\n");
  if (said) lines.push(tr(COPY.modelSaid, { text: said }));
  return lines.join("\n");
}

async function appendNotes(row: Pick<OnboardingRow, "workspaceId" | "sessionId" | "locale">, notes: OnboardingNoteDetails[]): Promise<void> {
  if (!row.sessionId) return;
  const { appendDurableNote } = await import("../engine/durable/write.ts");
  for (const d of notes) await appendDurableNote(row.workspaceId, row.sessionId, { role: "custom", customType: ONBOARDING_NOTE_TYPE, content: modelText(d, localeOf(row)), display: true, details: d, timestamp: Date.now() });
}

/** 一步写出来的东西收进来：前置的说明、这一条、状态补丁；这一步没出现（没有说明就过去了）记进 na，编号跳过它 */
function absorb(s: OnboardingState, step: OnboardingStep, b: Built, notes: OnboardingNoteDetails[]): OnboardingState {
  if (b.pre) notes.push(...b.pre);
  if (b.details) notes.push(b.details);
  let next = b.patch ? { ...s, ...b.patch } : s;
  next = withAnswerTopic(next, b.details);
  if (!b.details && b.complete && !(next.na ?? []).includes(step)) next = { ...next, na: [...(next.na ?? []), step] };
  return next;
}

/** 孵化中：第一个答案出来时记下它的主题（算了哪几个指标），诞生记录里写「上周花费和 ROAS」 */
function withAnswerTopic(s: OnboardingState, d: OnboardingNoteDetails | null | undefined): OnboardingState {
  if (!s.hatch?.confirmedAt || d?.answer?.kind !== "result") return s;
  const metrics = d.answer.kpis.filter((k) => k.text === undefined).map((k) => k.label);
  return metrics.length ? { ...s, hatch: { ...s.hatch, answerMetrics: metrics } } : s;
}

/** 孵化中：记下各格长出的时刻（接上数据、第一个答案、第一条规则；诞生记录按它排序） */
function hatchTimes(s: OnboardingState, step: OnboardingStep, outcome: "done" | "skipped"): Partial<OnboardingState> {
  if (!s.hatch?.confirmedAt || outcome !== "done") return {};
  const now = Date.now();
  if (step === "connect") return { hatch: { ...s.hatch, connectedAt: now, ...(s.await?.kind === "connect" && s.await.integrationId ? { integrationId: s.await.integrationId } : {}) } };
  if (step === "answer") return { hatch: { ...s.hatch, answeredAt: now } };
  if (step === "today") return { hatch: { ...s.hatch, ruleAt: now } };
  return {};
}

/** 比较后写：别人（另一个标签页、钩子）先改了就返回 false */
async function saveState(row: OnboardingRow, next: OnboardingState, extra: Partial<Pick<OnboardingRow, "firstAnswerAt" | "finishedAt">> = {}): Promise<boolean> {
  const r = await repo(Onboarding).update({ workspaceId: row.workspaceId, userId: row.userId, state: row.state }, { state: JSON.stringify(next), updatedAt: Date.now(), ...extra });
  return Number(r.affected ?? 0) > 0;
}

/**
 * 把 step 记成 done / skipped，往下写：自动完成的步骤（团队口径、算出来的答案、只讲清楚的「今天」、需要你的时候）连着写，停在下一个要人点的步骤。
 * reply：这一步用户点的那个（显示在下一条 Kumi 的话上方）。返回新状态（被并发改过时返回库里的）
 */
async function proceed(ctx: Context, row: OnboardingRow, s: OnboardingState, step: OnboardingStep, outcome: "done" | "skipped", o: { reply?: string; connected?: string; patch?: Partial<OnboardingState>; closing?: "invited" } = {}): Promise<OnboardingState> {
  const locale = localeOf(row);
  const tr = trOf(locale);
  const moved = advance(s, step, outcome);
  if (moved === s) return s;
  let next = { ...moved, ...(o.patch ?? {}) };
  const notes: OnboardingNoteDetails[] = [];
  let real = false;
  next = { ...next, ...hatchTimes({ ...next, await: s.await }, step, outcome) };
  while (next.current) {
    const at = next.current;
    const b = (await buildNote(ctx, row, next, at)) as Built & { real?: boolean };
    next = absorb(next, at, b, notes);
    if (b.real) real = true;
    if (!b.complete) break;
    next = advance(next, at, b.complete);
  }
  // 所有者那条线走完：收一句（成员那条线的「需要你的时候」就是最后一句）
  if (!next.current && next.track === "owner") notes.push({ v: 1, step: "closing", text: tr(o.closing === "invited" ? COPY.closingInvited : COPY.closing) });
  if (notes[0]) notes[0] = { ...notes[0], ...(o.reply ? { reply: o.reply } : {}), ...(o.connected ? { connected: o.connected } : {}) };
  const now = Date.now();
  const extra = { ...(real && !row.firstAnswerAt ? { firstAnswerAt: now } : {}), ...(!next.current && !row.finishedAt ? { finishedAt: now } : {}) };
  if (!(await saveState(row, next, extra))) {
    const fresh = await rowOf(row);
    return fresh ? parseState(fresh) : s;
  }
  if (extra.firstAnswerAt) inc("onboarding_first_answer_total", { track: next.track });
  if (extra.finishedAt) inc("onboarding_finished_total", { track: next.track, skipped: String(next.skipped.length > 0) });
  await appendNotes(row, notes);
  if (step === "connect" && outcome === "done") await clearEndedBuild(row);
  return next;
}

/**
 * 在上手里接平台会进接入模式（startStandardConnect / 先接后答）；接好后接入模式已经退出（server/integrations/finish-builds.ts），
 * 这里把留下的「搭建过」标记也清掉：这段对话是上手，不是一次搭建（侧栏不挂「搭建」）。还在接（仍是进行中）的不动
 */
async function clearEndedBuild(row: Pick<OnboardingRow, "workspaceId" | "sessionId">): Promise<void> {
  if (!row.sessionId) return;
  try {
    const { readSessionBuild, writeSessionBuild } = await import("../engine/build-modes.ts");
    const b = await readSessionBuild(row.workspaceId, row.sessionId);
    if (b && !b.active) await writeSessionBuild(row.workspaceId, row.sessionId, null);
  } catch (e) {
    log.warn("对话式上手：清接入标记失败", { err: e instanceof Error ? e.message : String(e) });
  }
}

/** 只改状态、不写说明（记 await 之类）；被并发改过时返回库里的 */
async function patchState(row: OnboardingRow, s: OnboardingState, patch: Partial<OnboardingState>): Promise<OnboardingState> {
  const next = { ...s, ...patch, rev: s.rev + 1 };
  if (await saveState(row, next)) return next;
  const fresh = await rowOf(row);
  return fresh ? parseState(fresh) : s;
}

// ---------------------------------------------------------------- 「负责什么」→ 个人记忆

/** 存成「关于你」里的一条（类别角色、结构 role）：先删掉以前上手记的角色，个人记忆关着时不写 */
async function rememberRole(ctx: Context, role: WorkRole, locale: Locale, sessionId: string | null): Promise<void> {
  try {
    const { memoryActive, ownMemories, structureOf, deleteMemory, writeMemory } = await import("../memory/store.ts");
    if (!(await memoryActive(ctx)).memory) return;
    for (const m of await ownMemories(ctx)) if (structureOf(m)?.role) await deleteMemory(ctx, m.id);
    await writeMemory(ctx, { content: translate(locale, WORK_ROLE_MEMORY[role]), category: "role", origin: "user", confidence: 100, sourceSessionId: sessionId, structure: { kind: "fact", role } }, Date.now());
  } catch (e) {
    log.warn("对话式上手：角色没记进个人记忆", { err: e instanceof Error ? e.message : String(e) });
  }
}

/** 这个人的角色（个人记忆里结构字段 role；记忆关着、删了就没有）：推荐问题与「今天」的默认板块用 */
export async function roleOf(o: { workspaceId: string; userId: string }): Promise<WorkRole | null> {
  try {
    const { memoryActive, ownMemories, structureOf } = await import("../memory/store.ts");
    if (!o.userId || !(await memoryActive(o)).memory) return null;
    for (const m of await ownMemories(o)) {
      const r = structureOf(m)?.role;
      if (r) return r;
    }
  } catch {
    /* 读不到按没有 */
  }
  return null;
}

// ---------------------------------------------------------------- 点选

/** 正在接的平台（接好后那一条上方写「X 已连接 · 只读」） */
const connectedLabel = (s: OnboardingState): { connected?: string } => (s.await?.kind === "connect" ? { connected: s.await.source ?? platformLabel(s.await.platform, s.await.platform) } : {});

const skipReply = (step: OnboardingStep, tr: (s: string) => string) => tr(SKIP_LABEL[step]);

/** POST /api/onboarding/act */
export async function actOnboarding(ctx: Context, b: OnboardingAct): Promise<OnboardingActResult> {
  requireUser(ctx);
  const row = await rowOf(ctx);
  if (!row?.sessionId) fail(404, "还没有上手会话");
  const locale = localeOf(row!);
  const tr = trOf(locale);
  let s = parseState(row!);
  // 接上我的数据（看过示例数据、跳过了接数据之后）：回到接数据这一步
  if (b.step === "connect" && b.choice === "resume") {
    if (s.track !== "owner" || s.current === "connect" || !s.skipped.includes("connect")) return { state: s };
    // 孵化过的：「叫上同事」重新打开，走到那里时重写一份诞生记录（上手已经走完、邀请点过「以后再说」时也一样）
    const hatch = s.hatch ? { ...s.hatch, birthAt: undefined, birthClosed: undefined } : undefined;
    // 「今天」当初只讲清楚（接数据跳过了，没建规则）：一起撤回，接通、出第一个答案后接着提议建规则；已经建过规则的（上手里建的 ruleAt，或工作空间里已有规则，孵化环的「规则」格已亮）不撤回
    const todayAgain = s.done.includes("today") && !s.hatch?.ruleAt && !(await repo(OntoRules).count({ where: { workspaceId: ctx.workspaceId } }));
    const again = (x: OnboardingStep) => x !== "connect" && x !== "answer" && !(hatch?.confirmedAt && x === "invite") && !(todayAgain && x === "today");
    const reopened: OnboardingState = { ...s, current: "connect", done: s.done.filter(again), skipped: s.skipped.filter(again), via: undefined, await: null, rev: s.rev + 1, ...(hatch ? { hatch } : {}) };
    const built = await buildNote(ctx, row!, reopened, "connect");
    if (!(await saveState(row!, reopened, { finishedAt: null }))) return { state: parseState((await rowOf(ctx))!) };
    if (built.details) await appendNotes(row!, [{ ...built.details, reply: tr(msg("接上我的数据")) }]);
    return { state: reopened };
  }
  // 角色那一步在输入框里说的话：已经不在这一步（另一个标签页先选了）时照常发给 Kumi，不丢
  if (b.step === "role" && b.choice === "describe" && s.current !== "role") return describeRole(ctx, row!, s, String((b as { text?: unknown }).text ?? ""), locale);
  if (s.current !== b.step) return { state: s };
  if (b.choice === "skip") return { state: await proceed(ctx, row!, s, b.step, "skipped", { reply: skipReply(b.step, tr) }) };
  switch (b.step) {
    case "hatch": {
      if (b.choice !== "accept") fail(400, "没有这个选项");
      const h = b as { name: string; then: HatchThen };
      return acceptHatch(ctx, row!, s, String(h.name ?? ""), h.then, locale);
    }
    case "tune": {
      if (b.choice !== "accept" || s.track !== "member" || !s.role) fail(400, "没有这个选项");
      const { teamUiInfo, saveUi } = await import("../ui-config/service.ts");
      const team = await teamUiInfo(ctx);
      const after = team ? memberTune(team.config, s.role!) : null;
      if (after) await saveUi(ctx, "me", after, { action: "change", ...(row!.sessionId ? { sessionId: row!.sessionId } : {}) });
      return { state: await proceed(ctx, row!, s, "tune", "done", { reply: tr(msg("只改我的")) }) };
    }
    case "role": {
      if (b.choice === "describe") return describeRole(ctx, row!, s, String((b as { text?: unknown }).text ?? ""), locale);
      if (b.choice !== "pick" || !isWorkRole(b.role) || !rolesFor(s.track).includes(b.role)) fail(400, "没有这个选项");
      const role = (b as { role: WorkRole }).role;
      await rememberRole(ctx, role, locale, row!.sessionId);
      return { state: await proceed(ctx, row!, s, "role", "done", { reply: tr(WORK_ROLE_LABEL[role]), patch: { role } }) };
    }
    case "connect": {
      if (s.track !== "owner") fail(403, "接入数据要编辑者或所有者来做");
      if (b.choice === "check") {
        if (!(await isConnected(ctx, locale))) return { state: s };
        return { state: await proceed(ctx, row!, s, "connect", "done", { patch: { via: "platform" }, ...connectedLabel(s) }) };
      }
      if (b.choice === "sample") return { state: await proceed(ctx, row!, s, "connect", "skipped", { reply: tr(msg("先用示例数据看看")), patch: { via: "sample" } }) };
      if (b.choice === "upload") return startUpload(row!, s, locale);
      if (b.choice === "source") {
        // 孵化声明里不在内置平台的来源：替用户说一句，由 Kumi 在这个对话里接（先接后答）
        const src = s.hatch?.plan ? planSource(s.hatch.plan) : null;
        if (!src?.chat || !src.label) fail(400, "没有这个选项");
        s = await patchState(row!, s, { await: { kind: "connect", at: Date.now(), ...(s.hatch!.plan!.source ? { source: src!.label! } : { platform: s.hatch!.plan!.platform! }) } });
        return { state: s, send: tightCjk(tr(CONNECT_PROMPT, { platform: src!.label! })) };
      }
      if (b.choice === "platform") {
        const platform = (b as { platform: StandardPlatform }).platform;
        // 方块里的平台，或孵化声明里说到的、有内置模板的核心平台（Google Ads、GA4）
        const declared = s.hatch?.plan ? planSource(s.hatch.plan).oneClick : null;
        if (!ONBOARDING_PLATFORMS.includes(platform) && platform !== declared) fail(400, "没有这个选项");
        return connectPlatform(ctx, row!, s, platform, locale);
      }
      fail(400, "没有这个选项");
      break;
    }
    case "answer": {
      if (b.choice !== "pick" && b.choice !== "retry") fail(400, "没有这个选项");
      const picks = b.choice === "pick" ? { [b.key]: b.value } : undefined;
      const r = await roleAnswer(ctx, s.role, locale, picks ? { picks } : {});
      const built = answerBuilt(r.answer, r.real, tr);
      const reply = b.choice === "pick" ? b.label || b.value : tr(msg("再试一次"));
      if (built.complete) {
        // 算出来了：写答案，接着下一步
        const after = advance(s, "answer", "done");
        const rest = await proceedFrom(ctx, row!, after, [{ ...built.details!, reply }], r.real);
        return { state: rest };
      }
      await appendNotes(row!, [{ ...built.details!, reply }]);
      return { state: await patchState(row!, s, {}) };
    }
    case "today": {
      if (b.choice !== "accept" || !validTime((b as { time: string }).time)) fail(400, "检查时间要写成 HH:mm");
      const plan = todayRulePlan(s.role, await metricNames(ctx));
      if (!plan) return { state: await proceed(ctx, row!, s, "today", "skipped") };
      const time = (b as { time: string }).time;
      const text = tr(COPY.todayAsk, { time, condition: ruleCondition(plan, tr) });
      s = await patchState(row!, s, { await: { kind: "today", text, at: Date.now(), check: `daily@${time}` } });
      return { state: s, send: text };
    }
    case "try": {
      const text = String((b as { text?: string }).text ?? "").trim();
      const { platforms } = await connectedPlatforms(ctx, locale);
      if (!roleQuestionsText(s.role, platforms.map((p) => p.platform), locale).includes(text)) fail(400, "没有这个选项");
      s = await patchState(row!, s, { await: { kind: "try", text, at: Date.now() } });
      return { state: s, send: text };
    }
    case "invite": {
      if (b.choice !== "done") fail(400, "没有这个选项");
      return { state: await proceed(ctx, row!, s, "invite", "done", { reply: tr(msg("邀请同事")), closing: "invited" }) };
    }
  }
  return { state: s };
}

/**
 * 上传表格（接数据那一步、孵化确认卡的「上传表格」）：记下在等上传，界面打开选文件并把一句话放进输入框。
 * 这时还不知道是什么表，先不带问题（以前按角色带一个平台问题，内容团队看到的是「上周网站的访问从哪些来源来？」，2026-10-27 实测）；
 * 文件传上来后按这份表格的结构补上问题（uploadPrefill）。
 */
async function startUpload(row: OnboardingRow, s: OnboardingState, locale: Locale): Promise<OnboardingActResult> {
  const tr = trOf(locale);
  s = await patchState(row, s, { await: { kind: "upload", at: Date.now() } });
  return { state: s, prefill: tr(UPLOAD_PREFILL) };
}

const UPLOAD_PREFILL = msg("我上传了一份表格，帮我看看");
/** 上传请求里现场看结构的文件上限（更大的给通用的一问，不卡住服务） */
const UPLOAD_PREFILL_MAX_BYTES = 2 * 1024 * 1024;

/**
 * 上手会话里正等着上传表格时，传上来的这份表格配一句和它相关的问题（整句，开头就是 startUpload 放进输入框的那句，界面认得出用户没改过）。
 * 只按结构挑，不按列名猜意思（shared/ontology/build/profile.ts 的数据画像）：第一个分类列（取值少、会重复、不是个人信息）且有数字列 →
 * 「按「X」看，哪一类表现最好？」；只有分类列 →「按「X」看，各有多少条？」；都没有 →「这份表格里最值得注意的是什么？」。
 * 不在等上传、不是表格、读不了返回 null。
 */
export async function uploadPrefill(ctx: Context, sessionId: string, file: { name: string; mimeType: string; bytes: Uint8Array }, locale: Locale): Promise<string | null> {
  const row = await rowOf(ctx);
  if (!row || row.sessionId !== sessionId || parseState(row).await?.kind !== "upload") return null;
  const { tableFormatOf, parseTableFile, totalRowsOf } = await import("../engine/tabular.ts");
  if (!tableFormatOf(file)) return null;
  const tr = trOf(locale);
  const generic = () => tr(msg("{prefill}：{question}"), { prefill: tr(UPLOAD_PREFILL), question: tr(msg("这份表格里最值得注意的是什么？")) });
  // 大文件不在上传请求里现场解析（会卡住服务）：给通用的一问
  if (file.bytes.length > UPLOAD_PREFILL_MAX_BYTES) return generic();
  let parsed: ReturnType<typeof parseTableFile>;
  try {
    parsed = parseTableFile(file, { timeoutMs: 2000 });
  } catch {
    return generic();
  }
  if (parsed.type !== "table") return generic();
  const { profileTable } = await import("../../shared/ontology/build/profile.ts");
  const { attachmentColumnType } = await import("../engine/attachment-query.ts");
  // 只看前几百行就够认出分类列、数字列；合计行只在末尾或开头，去掉首尾各一行里像合计的
  const head = parsed.table.rows.slice(0, 500);
  const totals = totalRowsOf({ ...parsed.table, rows: head });
  const profile = profileTable({ columns: parsed.table.columns, rows: head.filter((_, i) => !totals.has(i)) });
  const dim = profile.columns.find((c) => c.propertyType === "single_select" && !c.pii);
  const measured = profile.columns.some((c) => attachmentColumnType(c).type === "number");
  const question = dim ? tr(measured ? msg("按「{column}」看，哪一类表现最好？") : msg("按「{column}」看，各有多少条？"), { column: dim.column }) : tr(msg("这份表格里最值得注意的是什么？"));
  return tr(msg("{prefill}：{question}"), { prefill: tr(UPLOAD_PREFILL), question });
}

/** 一句话最长多少字 */
export const DESCRIBE_MAX = 500;

/**
 * 角色页用一句话说你做什么（h 流第三节）：模型声明孵化内容（server/onboarding/describe.ts）。
 *   - 读懂了：记下最接近的角色（个人记忆）与孵化方案，往下走（所有者出孵化确认卡；成员 / 查看者只取角色）；
 *   - 不是在说自己做什么：原话当普通消息发给 Kumi（send），这一步留着；
 *   - 读不了 / 超时 / 没有模型：通用模板（确认卡上一句「没读准」）。
 */
async function describeRole(ctx: Context, row: OnboardingRow, s: OnboardingState, raw: string, locale: Locale): Promise<OnboardingActResult> {
  const text = raw.trim();
  if (!text || text.length > DESCRIBE_MAX) fail(400, "一句话要 1 到 500 个字");
  // 查看者不能发起会话、也不孵化：不白花一次模型调用
  if (s.track === "viewer") fail(403, "查看者不能在这里说一句话");
  // 已经不在这一步（另一个标签页先选了）：这句话照常发给 Kumi，不丢
  if (s.current !== "role") return { state: s, send: text };
  const { declareHatch } = await import("./describe.ts");
  const d = await declareHatch(ctx, text, locale, { sessionId: row.sessionId ?? undefined });
  inc("onboarding_describe_total", { result: d.kind });
  if (d.kind === "other") return { state: s, send: text };
  const plan: HatchPlan = d.kind === "work" ? d.plan : genericPlan("fallback");
  const fresh = await rowOf(ctx);
  if (!fresh) return { state: s, send: text };
  const cur = parseState(fresh);
  if (cur.current !== "role") return { state: cur, send: text };
  // 成员 / 查看者那条线没有的角色（「管团队」）不记
  const role = plan.role && rolesFor(cur.track).includes(plan.role) ? plan.role : null;
  if (role) await rememberRole(ctx, role, locale, fresh.sessionId);
  const patch: Partial<OnboardingState> = { role, ...(cur.track === "owner" ? { hatch: { ...(cur.hatch ?? { startedAt: Number(fresh.createdAt) }), plan } } : {}) };
  return { state: await proceed(ctx, fresh, cur, "role", "done", { reply: text, patch }) };
}

/** 接一个平台（接数据那一步点了平台方块；孵化确认卡的「就用这个，接上 X」） */
async function connectPlatform(ctx: Context, row: OnboardingRow, s: OnboardingState, platform: StandardPlatform, locale: Locale): Promise<OnboardingActResult> {
  const tr = trOf(locale);
  const { startStandardConnect } = await import("../engine/connect-first.ts");
  const started = await startStandardConnect(ctx, row.sessionId!, platform);
  if (started) {
    // 早就接好了（复用的集成已经连上、发布了）：直接往下
    if (started.integration.connected && started.integration.status === "ready" && (await isConnected(ctx, locale))) return { state: await proceed(ctx, row, s, "connect", "done", { connected: platformLabel(platform, platform), patch: { via: "platform" } }) };
    s = await patchState(row, s, { await: { kind: "connect", at: Date.now(), platform, integrationId: started.integration.id } });
    return { state: s, connect: { integrationId: started.integration.id, name: started.integration.name } };
  }
  // 没有内置模板（Ptengine 走 MCP 授权）：替用户说一句，由 Kumi 在这个对话里接（先接后答）
  s = await patchState(row, s, { await: { kind: "connect", at: Date.now(), platform } });
  return { state: s, send: tr(CONNECT_PROMPT, { platform: platformLabel(platform, platform) }) };
}

/** 确认卡上点的那一个（显示成用户说的一句） */
const HATCH_REPLY: Record<HatchThen, string> = {
  upload: msg("上传表格"),
  platform: msg("就用这个，接上 {platform}"),
  choose: msg("换个平台"),
  sample: msg("先用示例数据看看"),
  later: msg("以后再接"),
  edit: msg("改一改"),
};

/**
 * 孵化确认卡（所有者）：名字改了就改工作空间名 → 按角色模板写成团队默认 v1（版本说明：按某角色孵化）→ 记下确认时间 → 按 then 接着：
 * platform 当场开始接首选平台；choose 停在接数据（选别的平台）；sample / later 跳过接数据（示例 / 以后再接）；edit 停在接数据、把一句话放进输入框。
 */
async function acceptHatch(ctx: Context, row: OnboardingRow, s: OnboardingState, name: string, then: HatchThen, locale: Locale): Promise<OnboardingActResult> {
  if (s.track !== "owner" || ctx.role !== "owner") fail(403, "只有所有者能孵化团队的界面");
  const clean = name.trim();
  if (!clean || clean.length > 60) fail(400, "名字要 1 到 60 个字");
  if (s.hatch?.confirmedAt) return { state: s };
  const tr = trOf(locale);
  const plan = planOf(s);
  const src = planSource(plan);
  // 先抢下这一次确认（比较后写）：两个标签页同时点、慢网络重试时只有一次往下写界面、改名、接平台。
  // 输赢只看这次条件更新写没写进去（影响行数）；不能拿确认时间比——两个请求落在同一毫秒时时间一样，输的一方会以为自己赢了
  const claimed: OnboardingState = { ...s, hatch: { ...(s.hatch ?? { startedAt: Number(row.createdAt) }), confirmedAt: Date.now(), name: clean }, rev: s.rev + 1 };
  if (!(await saveState(row, claimed))) return { state: parseState((await rowOf(ctx))!) };
  await renameWorkspace(ctx, clean);
  const { saveUi, teamUiInfo } = await import("../ui-config/service.ts");
  // 确认卡开着时团队默认已经被改过（说一句话改了界面）：不覆盖
  if (!(await teamUiInfo(ctx))) await saveUi(ctx, "team", plan.config, { action: "hatch", ...(row.sessionId ? { sessionId: row.sessionId } : {}), extra: plan.role ? { role: plan.role } : {} });
  // 主按钮：能一键接的「就用这个，接上 X」；要在对话里接的「就用这个，在对话里接上 X」；没有首选来源的「就用这个，选数据来源」
  const reply = tightCjk(
    then === "platform" && src.chat && src.label
      ? tr(msg("就用这个，在对话里接上 {platform}"), { platform: src.label })
      : then === "platform" && !src.label
        ? tr(msg("就用这个，选数据来源"))
        : tr(HATCH_REPLY[then], { platform: src.label ?? "" }),
  );
  inc("onboarding_hatched_total", { role: plan.role ?? plan.via, then });
  const fresh = (await rowOf(ctx))!;
  const cs = parseState(fresh);
  if (then === "sample" || then === "later") {
    // 界面照样写；接数据这一步一起跳过（示例：格子用示例点亮）
    return { state: await proceed(ctx, fresh, advance(cs, "hatch", "done"), "connect", "skipped", { reply, patch: then === "sample" ? { via: "sample" } : {} }) };
  }
  const next = await proceed(ctx, fresh, cs, "hatch", "done", { reply });
  if (then === "edit") return { state: next, draft: tr(msg("帮我改一下团队的界面：")) };
  if (next.current !== "connect") return { state: next };
  const after = (await rowOf(ctx))!;
  if (then === "upload") return startUpload(after, parseState(after), locale);
  if (then !== "platform") return { state: next };
  if (src.oneClick) return connectPlatform(ctx, after, parseState(after), src.oneClick, locale);
  if (src.chat && src.label) {
    // 不在内置平台里：替用户说一句，由 Kumi 在这个对话里接（先接后答）
    const st = await patchState(after, parseState(after), { await: { kind: "connect", at: Date.now(), ...(plan.source ? { source: src.label } : { platform: plan.platform! }) } });
    return { state: st, send: tightCjk(tr(CONNECT_PROMPT, { platform: src.label })) };
  }
  return { state: next };
}

/** 已经推进过、手上有要先写的说明（算出来的答案）：接着把后面自动完成的步骤写完 */
async function proceedFrom(ctx: Context, row: OnboardingRow, next: OnboardingState, head: OnboardingNoteDetails[], real: boolean): Promise<OnboardingState> {
  const tr = trOf(localeOf(row));
  const notes = [...head];
  next = { ...next, ...hatchTimes(next, "answer", "done") };
  for (const h of head) next = withAnswerTopic(next, h);
  while (next.current) {
    const at = next.current;
    const b = (await buildNote(ctx, row, next, at)) as Built & { real?: boolean };
    next = absorb(next, at, b, notes);
    if (!b.complete) break;
    next = advance(next, at, b.complete);
  }
  if (!next.current && next.track === "owner") notes.push({ v: 1, step: "closing", text: tr(COPY.closing) });
  const now = Date.now();
  const extra = { ...(real && !row.firstAnswerAt ? { firstAnswerAt: now } : {}), ...(!next.current && !row.finishedAt ? { finishedAt: now } : {}) };
  if (!(await saveState(row, next, extra))) {
    const fresh = await rowOf(row);
    return fresh ? parseState(fresh) : next;
  }
  if (extra.firstAnswerAt) inc("onboarding_first_answer_total", { track: next.track });
  await appendNotes(row, notes);
  return next;
}

/**
 * POST /api/onboarding/resume（输入框上方「接着做」）：把当前一步再问一次（写在会话最后）。走完了、在等运行结束的原样返回
 */
export async function resumeOnboarding(ctx: Context): Promise<OnboardingState | null> {
  requireUser(ctx);
  const row = await rowOf(ctx);
  if (!row?.sessionId) return null;
  const s = parseState(row);
  if (!s.current || (s.await && s.await.kind !== "connect" && s.await.kind !== "upload")) return s;
  const b = await buildNote(ctx, row, { ...s, await: null }, s.current);
  const next = { ...s, await: null, rev: s.rev + 1 };
  if (!(await saveState(row, next))) return parseState((await rowOf(ctx))!);
  if (b.details) await appendNotes(row, [b.details]);
  return next;
}

/**
 * 环在对话以外合上（2026-10-26 孵化闭环）：四格都是真的、最近那份诞生记录还没合上时，按当时的资产重写一份（同「回到接数据后重写一份」：
 * birthRecord + 诞生记录说明，写进「开始使用 Kumi」）。没有在等的运行时写（不和运行结束钩子抢比较后写；在对话里建规则时由运行结束后、
 * 叫上同事前那份负责）；上手还停在中途（「今天」的建规则卡没点）也当场写，记下 birthAt，之后走到叫上同事不再重写、上手停在原来那一步。
 * 只写诞生记录，不再问叫上同事。比较后写：并发读 bootstrap 只有一个写成。
 */
export async function closeBirth(ctx: Context, row: OnboardingRow, s: OnboardingState): Promise<boolean> {
  const h = s.hatch;
  if (!row.sessionId || s.track !== "owner" || !h?.confirmedAt || h.birthClosed || s.await) return false;
  const locale = localeOf(row);
  const birth = { ...(await birthRecord(ctx, row, s, locale)), later: true as const };
  if (!allReal(birth.cells)) return false;
  const next: OnboardingState = { ...s, rev: s.rev + 1, hatch: { ...h, birthAt: Date.now(), birthClosed: true } };
  if (!(await saveState(row, next))) return false;
  await appendNotes(row, [{ v: 1, step: "birth", text: trOf(locale)(COPY.birthClosing), birth }]);
  await clearEndedBuild(row);
  return true;
}

// ---------------------------------------------------------------- 钩子

async function ctxOf(workspaceId: string, userId: string): Promise<Context | null> {
  const m = await repo(Memberships).findOne({ where: { workspaceId, userId }, select: { workspaceId: true, userId: true, role: true } });
  return m ? { workspaceId, userId, role: m.role as Context["role"] } : null;
}

/** 接好一个平台之后（server/api.ts platformConnected，在先答后建生成默认本体之后）：上手停在接数据这一步就往下走（出第一个答案） */
export async function onPlatformConnected(ctx: Context): Promise<void> {
  try {
    const row = await rowOf(ctx);
    if (!row?.sessionId) return;
    const s = parseState(row);
    if (s.current !== "connect") return;
    const c = (await ctxOf(ctx.workspaceId, ctx.userId)) ?? ctx;
    if (!(await isConnected(c, localeOf(row)))) return;
    await proceed(c, row, s, "connect", "done", { patch: { via: "platform" }, ...connectedLabel(s) });
  } catch (e) {
    log.warn("对话式上手：接好平台后没能往下走", { err: e instanceof Error ? e.message : String(e) });
  }
}

/** 一次运行结束（server/onboarding/index.ts 登记）：记第一次提问；上手会话里等着的那次运行（建规则、试一个、上传表格）结束就往下走 */
export async function onRunDone(e: { workspaceId: string; userId: string; runId: string; sessionId: string; status: string; demo: boolean }): Promise<void> {
  if (!e.userId) return;
  const row = await repo(Onboarding).findOneBy({ workspaceId: e.workspaceId, userId: e.userId });
  if (!row) return;
  if (!row.firstQuestionAt) {
    const sess = await repo(Sessions).findOne({ where: { id: e.sessionId, workspaceId: e.workspaceId }, select: { id: true, kind: true, createdBy: true } });
    if (sess?.kind === "conversation" && sess.createdBy === e.userId) {
      const r = await repo(Onboarding).update({ workspaceId: e.workspaceId, userId: e.userId, firstQuestionAt: IsNull() }, { firstQuestionAt: Date.now() });
      if (Number(r.affected ?? 0) > 0) inc("onboarding_first_question_total", { track: row.track });
    }
  }
  if (row.sessionId !== e.sessionId) return;
  const s = parseState(row);
  const w = s.await;
  if (!w || !s.current) return;
  const ctx = await ctxOf(e.workspaceId, e.userId);
  if (!ctx) return;
  const fresh = (await rowOf(ctx))!;
  if (w.kind === "try" && s.current === "try") await proceed(ctx, fresh, s, "try", "done");
  else if (w.kind === "today" && s.current === "today") {
    const made = await repo(OntoRules).count({ where: { workspaceId: e.workspaceId, createdBy: e.userId, createdAt: MoreThanOrEqual(w.at) } });
    await proceed(ctx, fresh, s, "today", made ? "done" : "skipped");
  } else if (w.kind === "upload" && s.current === "connect" && e.status === "completed") {
    const { listUploads } = await import("../engine/uploads.ts");
    const ups = await listUploads(ctx, e.sessionId).catch(() => []);
    if (!ups.some((u) => !u.pending && u.createdAt >= w.at - 60_000)) return;
    // 按上传的表回答了：这就是第一个用自己数据算出的答案
    await proceed(ctx, fresh, s, "connect", "done", { patch: { via: "upload" } });
    await repo(Onboarding).update({ workspaceId: e.workspaceId, userId: e.userId, firstAnswerAt: IsNull() }, { firstAnswerAt: Date.now() });
  }
}

/** 成员离开：删掉他的这一行（会话随资产规则处理） */
export async function forgetOnboarding(workspaceId: string, userId: string): Promise<void> {
  await repo(Onboarding).delete({ workspaceId, userId });
}

// ---------------------------------------------------------------- 平台管理 · 上手埋点

export type OnboardingStats = {
  /** 新建工作空间的所有者：进了上手的人数、拿到第一个真实答案的人数与比例、注册到第一个答案的中位数（毫秒）、走完的比例 */
  owners: { started: number; firstAnswer: number; firstAnswerRate: number; medianMsToFirstAnswer: number | null; finishedRate: number };
  /** 被邀请的人（编辑者 / 成员 / 查看者）：进了上手的人数、第一天（进来 24 小时内）问出第一个问题的比例 */
  members: { started: number; askedFirstDay: number; askedFirstDayRate: number };
};

/** GET /api/admin/onboarding（平台管理员）：since 之后进上手的人 */
export async function onboardingStats(since = 0): Promise<OnboardingStats> {
  const rows = await repo(Onboarding).find({ where: { createdAt: MoreThanOrEqual(since) }, select: { workspaceId: true, userId: true, sessionId: true, track: true, createdAt: true, firstAnswerAt: true, firstQuestionAt: true, finishedAt: true } });
  const started = rows.filter((r) => r.sessionId);
  const owners = started.filter((r) => r.track === "owner");
  const users = owners.length ? await repo(Users).find({ where: { id: In(owners.map((r) => r.userId)) }, select: { id: true, createdAt: true } }) : [];
  const signup = new Map(users.map((u) => [u.id, Number(u.createdAt)]));
  const times = owners
    .filter((r) => r.firstAnswerAt)
    .map((r) => Number(r.firstAnswerAt) - (signup.get(r.userId) ?? Number(r.createdAt)))
    .sort((a, b) => a - b);
  const median = times.length ? (times.length % 2 ? times[(times.length - 1) / 2] : (times[times.length / 2 - 1] + times[times.length / 2]) / 2) : null;
  const members = started.filter((r) => r.track !== "owner");
  const asked = members.filter((r) => r.firstQuestionAt && Number(r.firstQuestionAt) - Number(r.createdAt) <= 24 * 3_600_000).length;
  const rate = (a: number, b: number) => (b ? Math.round((a / b) * 1000) / 1000 : 0);
  const firstAnswer = owners.filter((r) => r.firstAnswerAt).length;
  return {
    owners: { started: owners.length, firstAnswer, firstAnswerRate: rate(firstAnswer, owners.length), medianMsToFirstAnswer: median, finishedRate: rate(owners.filter((r) => r.finishedAt).length, owners.length) },
    members: { started: members.length, askedFirstDay: asked, askedFirstDayRate: rate(asked, members.length) },
  };
}

export const _ONBOARDING_INTERNALS = { buildNote, parseState };
