/**
 * 企划「做成页面」与回流（设计 2026-11-19 §5.4-3、§5.4-6；概念 2026-11-20-kikaku-concept.md §2.8、§5 第 21–23 条；照 Ptengine useWireframeHandoff / enterEditor / planToPageHandoff）。
 *
 * 做成页面（handoffPlan，企划外壳的主操作、Agent / MCP 的 module_handoff 同一个函数）：
 *   - 线框画完了（≥3 块且每块都画好）：服务端把公共骨架 + 各块整页转成 v4 落地页（server/plans/wireframe.ts handoffSource：规范化补 id、展平存量线框里嵌得太深的容器），
 *     套用企划选的设计规范（Task 5 的主题映射，建页同一条 createPage），图位占位与提示词原样保留，一次建页——不让模型逐块搬。
 *   - 没有线框：建空白页；开场指令带构成全文与确认过的文案。
 *   - 两种都生成一段开场指令：只预填进这一页 AI 面板的输入框一次、不自动发送（存在页面设置 plan.kickoffSha 指向的对象存储里，
 *     做成页面的那个人第一次打开编辑器时 takeKickoff 读走即清——条件更新，多节点、多标签页只兑付一次）。
 *   - 页面设置记 plan { planAssetId, planRev, act, at, digest }；企划草稿的 handoffs 记这一页（列表进度「完成」，不锁定，一份企划可做多页）。
 *   - 企划之后变了再做一次（mode update）：与交接时的摘要比较，没变不写；变了往同一页写一笔新修订（source ai，可在页面里撤回——
 *     /landing-pages/:id/revisions/:rev/undo）。之前做的那页删了 / 看不到了：如实报错，界面给「再做一页」。
 * 回流：pagePlanView（落地页详情 / 编辑器的「来自企划」与「企划案信息」卡）、pagePlanBackground（落地页搭建会话的系统提示里带上来源企划的前提信息）。
 */
import { createHash } from "node:crypto";
import { repo } from "../db/data-source.ts";
import { LandingPages } from "../db/entities.ts";
import { fail, now, type Context } from "../store";
import { getAsset } from "../assets/repo.ts";
import { getBlobText, putBlob } from "../blobs/store.ts";
import { recordRevision } from "../modules/revisions.ts";
import { log } from "../log";
import { msg, translate, type Locale } from "../../shared/i18n/index.ts";
import { leaveState, MIN_OUTLINE_SECTIONS, resolveCoreCopyId, type PlanAct, type PlanDraft, type PlanHandoff } from "../../shared/plans/schema.ts";
import type { LandingPagePlanLink, LandingPagePlanView } from "../../shared/landing-pages/api.ts";
import { asUser, loadPlan, writeDraft, type LoadedPlan } from "./service.ts";
import { handoffSource } from "./wireframe.ts";

export type HandoffMode = "new" | "update";
export type HandoffInput = { mode?: HandoffMode; pageId?: string };
export type HandoffResult = {
  pageId: string;
  name: string;
  /** 这次新建了页面（mode new，或要更新的那页已不在时由调用方改走新建） */
  created: boolean;
  /** 更新已做的那页：企划和上次做成页面时一样，什么都没写 */
  changed: boolean;
  /** 首版内容来自哪一幕（wireframe = 线框整页；outline = 空白页 + 开场指令） */
  act: PlanAct;
  /** 页面现在的修订号；写了新修订时是那一笔（可撤回） */
  rev: number;
  revision: number | null;
  /** 展平了几处嵌得太深的容器（存量线框） */
  flattened: number;
  /** 企划选的设计规范读不到了（删了 / 没权限）：这页没套用 */
  specUnavailable: boolean;
  planRev: number;
};

/** 区块角色的叫法（与构成看板同一套译文，src/features/plans/outlineModel.ts PURPOSE_LABEL） */
const PURPOSE_NAME: Record<string, string> = {
  "first-view": msg("plan-role::首屏"),
  empathy: msg("plan-role::共鸣"),
  education: msg("plan-role::科普"),
  solution: msg("plan-role::解决方案"),
  product: msg("plan-role::商品"),
  scenario: msg("plan-role::使用场景"),
  comparison: msg("plan-role::比较"),
  authority: msg("plan-role::权威背书"),
  testimonial: msg("plan-role::用户之声"),
  offer: msg("plan-role::优惠"),
  guarantee: msg("plan-role::保障"),
  flow: msg("plan-role::流程"),
  faq: msg("plan-role::常见问题"),
  cta: msg("plan-role::行动号召"),
};

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

/** 交接用哪一幕：线框画完了用线框，否则只用构成（空白页 + 开场指令） */
const actOf = (d: PlanDraft): PlanAct => (leaveState(d).wireframe ? "wireframe" : "outline");

/** 这份企划现在交给页面的内容摘要（与交接时记在页面上的比，判断「企划之后变了没有」）：线框整页 / 构成与确认文案，加设计规范 */
export function handoffDigest(d: PlanDraft): string {
  const act = actOf(d);
  const body =
    act === "wireframe"
      ? d.wireframe.sections.map((s) => `${s.name}\n${s.html}`).join("\n\n")
      : JSON.stringify({ sections: d.outline.sections, storyline: d.outline.storyline, audience: d.outline.audience, core: resolveCoreCopyId(d.messaging), copies: d.messaging.copies.filter((c) => c.status === "adopted").map((c) => c.text) });
  return sha(`${act}\n${d.intake.designSpecId ?? ""}\n${body}`);
}

// ── 开场指令 ───────────────────────────────────────────────────────────

/**
 * 交给页面 AI 的开场指令（照 Ptengine planToPageHandoff：第一句先说画布里已经有什么、不要重做；文案规则单独一行，用户想重写时删掉这一行就行）。
 * 按界面语言写（是用户要读、能改、自己按发送的一段话）；构成与文案原文照企划的产物语言。
 */
export function kickoffText(d: PlanDraft, name: string, act: PlanAct, ui: Locale, specName: string | null): string {
  const lines: string[] = [];
  if (act === "wireframe") {
    lines.push(translate(ui, msg("画布里已经是企划「{name}」的线框（低保真骨架，文案是确认过的完稿）。请在这个基础上把它做成正式的页面设计，不要从头重做、不要增删或重排区块。"), { name }));
    lines.push(translate(ui, msg("文案照用画布上的原文，只补图注这类小字。")));
    lines.push(translate(ui, msg("图位保留了画面提示词（data-pt-image-prompt），可以按它生成配图。")));
  } else {
    lines.push(translate(ui, msg("画布是空的。请按企划「{name}」的构成从头做这一页：区块、顺序和每块的完稿文案都在下面。"), { name }));
    lines.push(translate(ui, msg("文案优先用构成里确认过的完稿，没写到的位置再补。")));
  }
  if (specName) lines.push(translate(ui, msg("配色和字体按设计规范「{name}」。"), { name: specName }));
  if (act === "outline") {
    const core = d.messaging.copies.find((c) => c.id === resolveCoreCopyId(d.messaging));
    if (core) lines.push("", translate(ui, msg("核心价值主张：{text}"), { text: core.subhead ? `${core.text} — ${core.subhead}` : core.text }));
    const adopted = d.messaging.copies.filter((c) => c.status === "adopted" && c.id !== core?.id);
    if (adopted.length) lines.push("", translate(ui, msg("确认过的文案：")), ...adopted.map((c) => `- ${c.text}${c.subhead ? ` — ${c.subhead}` : ""}`));
    if (d.outline.storyline) lines.push("", translate(ui, msg("诉求假设：{text}"), { text: d.outline.storyline }));
    if (d.outline.audience.length) {
      lines.push("", translate(ui, msg("受众分析：")));
      for (const a of d.outline.audience) lines.push(`### ${a.name}`, ...a.analysis.map((p) => `- ${[p.bullet, [p.point, p.details].filter(Boolean).join(" — ")].filter(Boolean).join("：")}`));
    }
    lines.push("", translate(ui, msg("构成（{n} 块）："), { n: d.outline.sections.length }));
    d.outline.sections.forEach((s, i) => {
      lines.push("", `### ${i + 1}. ${s.name}`, translate(ui, msg("角色：{purpose}"), { purpose: PURPOSE_NAME[s.purpose] ? translate(ui, PURPOSE_NAME[s.purpose]!) : s.purpose }));
      const c = s.copy;
      for (const [k, v] of [
        [msg("眉标"), c.eyebrow],
        [msg("标题"), c.headline],
        [msg("主张"), c.claim],
        [msg("正文"), c.description],
        [msg("按钮"), c.cta],
        [msg("按钮旁说明"), c.ctaNote],
      ] as const)
        if (v) lines.push(`${translate(ui, k)}：${v}`);
      for (const p of s.bullets) lines.push(`- ${[p.bullet, [p.point, p.details].filter(Boolean).join(" — ")].filter(Boolean).join("：")}`);
    });
  }
  return lines.join("\n").slice(0, 60_000);
}

// ── 做成页面 ───────────────────────────────────────────────────────────

/** 企划草稿的 handoffs 记这一页（加一条或更新同一页那条）：草稿条件写，被别处抢先时重读再写（最多 4 次）；不记修订（不是内容的改动，撤回企划也不会把它撤掉） */
async function recordHandoff(ctx: Context, planId: string, h: PlanHandoff): Promise<number> {
  for (let attempt = 0; ; attempt++) {
    const p = await loadPlan(ctx, planId, "edit");
    const handoffs = [h, ...p.draft.handoffs.filter((x) => x.pageId !== h.pageId)].slice(0, 100);
    try {
      return await writeDraft(ctx, p.row.id, p.row.draftRev, { ...p.draft, handoffs });
    } catch (e) {
      if (attempt < 3 && (e as { code?: string })?.code === "stale_rev") continue;
      throw e;
    }
  }
}

async function planSpec(ctx: Context, d: PlanDraft) {
  const DS = await import("../design-spec/landing.ts");
  const choice = d.intake.designSpecId === null ? "none" : (d.intake.designSpecId ?? undefined);
  return { DS, choice, ...(await DS.specForNewPage(ctx, choice)) };
}

async function linkFor(ctx: Context, p: LoadedPlan, act: PlanAct, digest: string, kickoff: string | null): Promise<LandingPagePlanLink> {
  const ref = kickoff ? await putBlob(ctx.workspaceId, kickoff) : null;
  return { planAssetId: p.row.id, planRev: p.row.draftRev, act, at: now(), digest, kickoffSha: ref?.sha ?? null, kickoffFor: ref ? ctx.userId : null };
}

/**
 * 做成页面。mode new（默认）：建一份新页；mode update：往之前做的那页（pageId，不给 = 最近做的那页）写一笔新修订，企划没变时不写。
 * by：发起方（人 = user，Agent / MCP = ai 带会话；页面修订都记 source ai，可在页面里撤回）。
 */
export async function handoffPlan(ctx: Context, planId: string, input: HandoffInput, ui: Locale, by: { sessionId?: string | null } = {}): Promise<HandoffResult> {
  const p = await loadPlan(ctx, planId, "edit");
  const d = p.draft;
  if (!leaveState(d).outline) fail(409, "构成还不到 {n} 块：先把构成写好、采用，再做成页面", { n: MIN_OUTLINE_SECTIONS }, { code: "plan_step_locked", details: { need: "outline" } });
  const act = actOf(d);
  const digest = handoffDigest(d);
  const name = p.asset.name;
  const wf = act === "wireframe" ? handoffSource(d.wireframe.sections, { lang: d.intake.language, title: name }) : null;
  const { createPage, loadPage, writeDraft: writePage, checkedSource } = await import("../landing-pages/service.ts");
  const { casSettings } = await import("../landing-pages/seo.ts");

  if (input.mode === "update") {
    const target = input.pageId || d.handoffs[0]?.pageId;
    if (!target) fail(404, "这份企划还没做成过页面", undefined, { code: "handoff_page_missing" });
    let page;
    try {
      page = await loadPage(ctx, target!, "edit");
    } catch (e) {
      if ((e as { status?: number }).status === 404) fail(404, "之前做的那页已删除或你看不到了，可以再做一页", undefined, { code: "handoff_page_missing", details: { pageId: target } });
      throw e;
    }
    const { settingsOf } = await import("../landing-pages/seo.ts");
    const link = settingsOf(page!.row).plan;
    if (!link || link.planAssetId !== p.row.id) fail(409, "这页不是从这份企划做的，不能用它更新", undefined, { code: "handoff_page_mismatch" });
    if (link!.digest === digest) return { pageId: page!.row.id, name: page!.asset.name, created: false, changed: false, act, rev: page!.row.draftRev, revision: null, flattened: 0, specUnavailable: false, planRev: p.row.draftRev };
    const { DS, spec, unavailable } = await planSpec(ctx, d);
    let rev = page!.row.draftRev;
    let revision: number | null = null;
    let kickoff: string | null = null;
    if (wf) {
      let source = wf.source;
      if (spec) source = (await DS.sourceWithSpec(source, spec.fields)).source;
      source = checkedSource(source);
      rev = await writePage(ctx, page!.row.id, page!.row.draftRev, source);
      revision = rev;
      await recordRevision(ctx, { assetId: page!.row.id, rev, label: translate(ui, msg("从企划「{name}」更新"), { name }), source: "ai", snapshot: page!.row.draft, sessionId: by.sessionId ?? null });
    } else kickoff = kickoffText(d, name, act, ui, spec?.name ?? null);
    const next = await linkFor(ctx, p, act, digest, kickoff);
    // 记下这笔修订与更新前的摘要：在页面里撤回它时摘要换回去（server/landing-pages/seo.ts markUndone）
    const undoInfo = revision ? { updateRev: revision, prevDigest: link!.digest } : {};
    await casSettings(ctx, page!.row.id, (cur) => ({ ...cur, plan: { ...(kickoff ? next : { ...next, kickoffSha: cur.plan?.kickoffSha ?? null, kickoffFor: cur.plan?.kickoffFor ?? null }), ...undoInfo } }), { touch: false });
    const planRev = await recordHandoff(ctx, p.row.id, { pageId: page!.row.id, planRev: p.row.draftRev, at: now(), act });
    return { pageId: page!.row.id, name: page!.asset.name, created: false, changed: true, act, rev, revision, flattened: wf?.flattened ?? 0, specUnavailable: !!unavailable, planRev };
  }

  const { spec, choice } = await planSpec(ctx, d);
  const created = await createPage(ctx, { name, ...(wf ? { source: wf.source } : {}), lang: d.intake.language === "zh" ? "zh-CN" : d.intake.language, ...(choice !== undefined ? { designSpecId: choice } : {}) }, ui);
  const specUnavailable = !!(created.designSpec as { unavailable?: boolean } | undefined)?.unavailable;
  const kickoff = kickoffText(d, name, act, ui, specUnavailable ? null : (spec?.name ?? null));
  const link = await linkFor(ctx, p, act, digest, kickoff);
  await casSettings(ctx, created.id, (cur) => ({ ...cur, plan: link }), { touch: false });
  const planRev = await recordHandoff(ctx, p.row.id, { pageId: created.id, planRev: p.row.draftRev, at: now(), act });
  log.info("[plans] 做成页面", { planId: p.row.id, pageId: created.id, act, flattened: wf?.flattened ?? 0 });
  return { pageId: created.id, name, created: true, changed: true, act, rev: created.rev, revision: null, flattened: wf?.flattened ?? 0, specUnavailable, planRev };
}

// ── 开场指令：读一次即清 ───────────────────────────────────────────────

/** 编辑器第一次打开时读走开场指令（只给做成页面的那个人；条件更新清掉指针，并发 / 多标签页只有一个拿到） */
export async function takeKickoff(ctx: Context, pageId: string): Promise<{ text: string | null }> {
  const { loadPage } = await import("../landing-pages/service.ts");
  const { settingsOf, casSettings } = await import("../landing-pages/seo.ts");
  const { row } = await loadPage(ctx, pageId, "edit");
  const link = settingsOf(row).plan;
  if (!link?.kickoffSha || link.kickoffFor !== ctx.userId) return { text: null };
  const want = link.kickoffSha;
  const text = await getBlobText(ctx.workspaceId, want).catch(() => null);
  let won = false;
  await casSettings(
    ctx,
    row.id,
    (cur) => {
      won = cur.plan?.kickoffSha === want;
      return won && cur.plan ? { ...cur, plan: { ...cur.plan, kickoffSha: null, kickoffFor: null } } : cur;
    },
    { touch: false },
  );
  return { text: won ? text : null };
}

// ── 回流 ───────────────────────────────────────────────────────────────

const POINT_TEXT = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, 160);

/** 落地页上的「来自企划」：企划名、企划之后变了没有、前提信息摘要（给人看的卡片）；企划删了 / 看不到时 missing */
export async function pagePlanView(ctx: Context, link: LandingPagePlanLink | null): Promise<LandingPagePlanView | null> {
  if (!link) return null;
  const base = { planAssetId: link.planAssetId, act: link.act, at: link.at, kickoffPending: !!link.kickoffSha && link.kickoffFor === ctx.userId };
  let p: LoadedPlan;
  try {
    p = await loadPlan(ctx, link.planAssetId, "view");
  } catch {
    return { ...base, name: "", missing: true, changed: false, summary: null };
  }
  const m = p.draft.messaging;
  const card = (f: string) => m.overview.find((c) => c.facet === f);
  const summary = {
    personas: m.personas.map((x) => ({ name: x.name, text: POINT_TEXT(x.analysis.find((a) => a.key === "situation")?.point || x.analysis[0]?.point || x.analysis[0]?.details || "") })).slice(0, 3),
    product: card("product") ? POINT_TEXT(card("product")!.summary || card("product")!.title) : "",
    channel: card("channel") ? POINT_TEXT(card("channel")!.summary || card("channel")!.title) : "",
    goal: card("goal") ? POINT_TEXT(card("goal")!.summary || card("goal")!.title) : "",
    core: POINT_TEXT(m.copies.find((c) => c.id === resolveCoreCopyId(m))?.text ?? ""),
  };
  return { ...base, name: p.asset.name, missing: false, changed: handoffDigest(p.draft) !== link.digest, summary };
}

/**
 * 落地页搭建会话（编辑与看数据都在这里）带上的背景：这页来自企划时，来源企划的 01 前提信息（planBasicsBlock）。
 * 按会话用户的权限读企划；看不到 / 没有前提信息时不带。只做背景，不覆盖用户指令（措辞见 planBasicsBlock）。
 */
export async function pagePlanBackground(ctx: Context, pageId: string): Promise<string | null> {
  const row = await repo(LandingPages).findOne({ where: { id: pageId, workspaceId: ctx.workspaceId }, select: { id: true, settings: true } });
  if (!row) return null;
  const { settingsOf } = await import("../landing-pages/seo.ts");
  const link = settingsOf(row).plan;
  if (!link) return null;
  // 页面本身也要看得到（会话用户的权限）
  const visible = await getAsset(asUser(ctx), row.id, { need: "view", kinds: ["landing_page"], withData: false }).then(
    () => true,
    () => false,
  );
  if (!visible) return null;
  const S = await import("./service.ts");
  const b = await S.planBasics(ctx, link.planAssetId);
  return b ? S.planBasicsBlock(b) : null;
}

/** 企划详情里的「做过的页面」：页面名、还在不在、企划之后变了没有（给「更新已做的那页」用） */
export async function handoffPagesOf(ctx: Context, d: PlanDraft): Promise<{ pageId: string; name: string; missing: boolean; changed: boolean; at: number; act: PlanAct }[]> {
  const digest = handoffDigest(d);
  const { settingsOf } = await import("../landing-pages/seo.ts");
  const out = [];
  for (const h of d.handoffs.slice(0, 20)) {
    try {
      const a = await getAsset(asUser(ctx), h.pageId, { need: "view", kinds: ["landing_page"], withData: false });
      const row = await repo(LandingPages).findOne({ where: { id: a.id, workspaceId: ctx.workspaceId }, select: { id: true, settings: true } });
      const link = row ? settingsOf(row).plan : null;
      out.push({ pageId: h.pageId, name: a.name, missing: !row, changed: !link || link.digest !== digest, at: h.at, act: h.act });
    } catch {
      out.push({ pageId: h.pageId, name: "", missing: true, changed: false, at: h.at, act: h.act });
    }
  }
  return out;
}
