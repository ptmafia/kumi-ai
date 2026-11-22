/**
 * 企划「做成页面」与回流（设计 2026-11-19 §5.4-3、§5.4-6；概念 2026-11-20-kikaku-concept.md §2.8、§5 第 21–23 条；照 Ptengine useWireframeHandoff / enterEditor / planToPageHandoff）。
 *
 * 做成页面（handoffPlan，企划外壳的主操作、Agent / MCP 的 module_handoff 同一个函数）：
 *   - 线框画完了（≥3 块且每块都画好）：服务端把公共骨架 + 各块整页转成 v4 落地页（server/plans/wireframe.ts handoffSource：规范化补 id、展平存量线框里嵌得太深的容器），
 *     套用企划选的设计规范（Task 5 的主题映射，建页同一条 createPage），图位占位与提示词原样保留，一次建页——不让模型逐块搬。
 *     线框还有没采用的候选：409 candidate_pending（不悄悄拿旧定稿或建空白页），先采用再交接。
 *   - 没有线框：建空白页；开场指令带构成全文与确认过的文案。
 *   - 开场指令存在对象存储里（页面设置 plan.kickoffSha），做成页面的那个人第一次打开编辑器时 takeKickoff 读走即清（条件更新，多节点、多标签页只兑付一次）。
 *     新建的页 kickoffMode send：刚做成过来的那个标签页直接发出，自动跑首轮正式设计（用户 11-21 确认）；其余只预填。
 *   - 页面设置记 plan { planAssetId, planRev, act, at, digest, sourceSha, copySha }；企划的 plans.handoffs 一列记这一页（列表进度「完成」，不锁定，可做多页；不动企划的 draftRev）。
 *   - 企划之后变了再做一次（mode update）：与交接时的摘要比较，没变不写；变了时——
 *       页面草稿仍是上次写进去的那份（没人改过）且有线框：往同一页写一笔可撤回的修订（source ai）；
 *       页面已经被改过（首轮正式设计、手改、AI）或只有构成：不覆盖，把「企划改了这些块：旧 → 新」整理成一段指令预填进 AI 输入框（kind kickoff）。
 *     撤回那笔更新（页面里撤回 / module_undo / 回到某版）后页面回到更新前：按更新前的摘要算，又会提示「企划之后改过」、能再更新。
 * 回流：pagePlanView（落地页详情 / 编辑器的「来自企划」与「企划案信息」卡）、pagePlanBackground（落地页搭建会话的系统提示里带上来源企划的前提信息）、
 *   planSectionMetrics（页面上线、区块数据接上后，构成每一段旁的曝光率与平均停留）。
 */
import { createHash } from "node:crypto";
import { repo } from "../db/data-source.ts";
import { LandingPages, Plans } from "../db/entities.ts";
import { fail, now, requireEdit, type Context } from "../store";
import { getAsset } from "../assets/repo.ts";
import { getBlobText, putBlob } from "../blobs/store.ts";
import { recordRevision } from "../modules/revisions.ts";
import { log } from "../log";
import { msg, translate, type Locale } from "../../shared/i18n/index.ts";
import { leaveState, MIN_OUTLINE_SECTIONS, resolveCoreCopyId, type PlanAct, type PlanDraft, type PlanHandoff, type PlanSectionMetrics, type SectionCopy } from "../../shared/plans/schema.ts";
import type { LandingPagePlanLink, LandingPagePlanView } from "../../shared/landing-pages/api.ts";
import { asUser, candidateRow, candidateStale, loadCandidate, loadPlan, planContext, type LoadedPlan } from "./service.ts";
import { handoffSource } from "./wireframe.ts";

export type HandoffMode = "new" | "update";
export type HandoffInput = { mode?: HandoffMode; pageId?: string };
export type HandoffResult = {
  pageId: string;
  name: string;
  /**
   * created 新建了页面；updated 往那页写了一笔可撤回的修订；same 企划和上次一样，什么都没写；
   * kickoff 页面已被改过（或只有构成）：没覆盖，把企划的改动整理成指令预填进那页的 AI 输入框
   */
  kind: "created" | "updated" | "same" | "kickoff";
  /** 兼容旧字段：kind === "created" */
  created: boolean;
  /** kind 不是 same */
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
      ? // 线框整页加构成里确认的文案（只改了构成标题也算企划变了）
        d.wireframe.sections.map((s) => `${s.name}\n${s.html}`).join("\n\n") + "\n" + JSON.stringify(d.outline.sections.map((s) => [s.name, s.copy]))
      : JSON.stringify({ sections: d.outline.sections, storyline: d.outline.storyline, audience: d.outline.audience, core: resolveCoreCopyId(d.messaging), copies: d.messaging.copies.filter((c) => c.status === "adopted").map((c) => c.text) });
  return sha(`${act}\n${d.intake.designSpecId ?? ""}\n${body}`);
}

/** 页面现在的来源状态：撤回过那笔「从企划更新」、页面回到更新前时，按更新前的摘要与写入源算（又提示「企划之后改过」、能再更新） */
export function effectiveLink(link: LandingPagePlanLink, pageSha: string): { digest: string; sourceSha: string | null; copySha: string | null } {
  if (link.prevSourceSha && link.prevDigest && pageSha === link.prevSourceSha && pageSha !== link.sourceSha) return { digest: link.prevDigest, sourceSha: link.prevSourceSha, copySha: link.prevCopySha ?? null };
  return { digest: link.digest, sourceSha: link.sourceSha ?? null, copySha: link.copySha ?? null };
}

// ── 开场指令 ───────────────────────────────────────────────────────────

/** 一块的文案（交接时存一份，之后企划改了能说清「哪块从什么改成了什么」） */
type CopySnapshot = { sections: { name: string; copy: SectionCopy; wf: string }[] };
const copySnapshot = (d: PlanDraft): CopySnapshot => ({ sections: d.outline.sections.map((s) => ({ name: s.name, copy: s.copy, wf: sha(d.wireframe.sections.find((w) => w.name === s.name)?.html ?? "") })) });
const COPY_KEYS = ["eyebrow", "headline", "claim", "description", "cta", "ctaNote"] as const;
const COPY_LABEL: Record<(typeof COPY_KEYS)[number], string> = { eyebrow: msg("眉标"), headline: msg("标题"), claim: msg("主张"), description: msg("正文"), cta: msg("按钮"), ctaNote: msg("按钮旁说明") };

/**
 * 交给页面 AI 的开场指令（照 Ptengine planToPageHandoff：第一句先说画布里已经有什么、不要重做；文案规则单独一行，用户想重写时删掉这一行就行）。
 * 有线框时让这一轮做三件事：中性灰换成规范配色、按图位描述补配图、润色间距与层次；文案与区块不动。按界面语言写（用户读得懂、能改）。
 */
export function kickoffText(d: PlanDraft, name: string, act: PlanAct, ui: Locale, specName: string | null): string {
  const lines: string[] = [];
  if (act === "wireframe") {
    lines.push(translate(ui, msg("画布里已经是企划「{name}」的线框：区块、顺序和文案都确认过了。请在这个基础上把它做成正式的页面设计，做这三件事："), { name }));
    lines.push(translate(ui, specName ? msg("1. 配色：把灰色的线框换成设计规范「{name}」的颜色——按钮用强调色，主色块与标题用主色和品牌色。") : msg("1. 配色：把灰色的线框换成页面主题里的品牌色——按钮用强调色，主色块与标题用主色和品牌色。"), { name: specName ?? "" }));
    lines.push(translate(ui, msg("2. 配图：按每个图位写好的画面描述生成配图换上。")));
    lines.push(translate(ui, msg("3. 版式：润色间距、字号层次与留白，让页面读起来更清楚。")));
    lines.push(translate(ui, msg("文案照用画布上的原文、区块不增删不重排，只补图注这类小字。")));
  } else {
    lines.push(translate(ui, msg("画布是空的。请按企划「{name}」的构成从头做这一页：区块、顺序和每块的完稿文案都在下面。"), { name }));
    lines.push(translate(ui, msg("文案优先用构成里确认过的完稿，没写到的位置再补。")));
    if (specName) lines.push(translate(ui, msg("配色和字体按设计规范「{name}」。"), { name: specName }));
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
      for (const k of COPY_KEYS) if (s.copy[k]) lines.push(`${translate(ui, COPY_LABEL[k])}：${s.copy[k]}`);
      for (const p of s.bullets) lines.push(`- ${[p.bullet, [p.point, p.details].filter(Boolean).join(" — ")].filter(Boolean).join("：")}`);
    });
  }
  return lines.join("\n").slice(0, 60_000);
}

/** 企划改了什么（页面已被改过时不覆盖，给 AI 的一段改动说明）：新增 / 删掉的块、每块文案旧 → 新、线框版式有调整的块 */
export function changeText(before: CopySnapshot | null, d: PlanDraft, name: string, ui: Locale): string {
  const now_ = copySnapshot(d);
  const lines = [translate(ui, msg("企划「{name}」在做成这一页之后改过。页面上已经有别的改动，这次没有整页覆盖；请把下面这些改动带到页面上，其它地方保持现在的样子："), { name })];
  const old = new Map((before?.sections ?? []).map((s) => [s.name, s]));
  const cur = new Map(now_.sections.map((s) => [s.name, s]));
  for (const s of now_.sections) {
    const o = old.get(s.name);
    if (!o) {
      lines.push("", translate(ui, msg("新增一块「{block}」（放在构成里的这个位置）："), { block: s.name }), ...COPY_KEYS.filter((k) => s.copy[k]).map((k) => `- ${translate(ui, COPY_LABEL[k])}：${s.copy[k]}`));
      continue;
    }
    const diffs = COPY_KEYS.filter((k) => (o.copy[k] ?? "") !== (s.copy[k] ?? "")).map((k) => `- ${translate(ui, COPY_LABEL[k])}：${o.copy[k] || "—"} → ${s.copy[k] || "—"}`);
    if (diffs.length) lines.push("", translate(ui, msg("「{block}」的文案："), { block: s.name }), ...diffs);
    else if (o.wf !== s.wf) lines.push("", translate(ui, msg("「{block}」的线框版式调整过，按企划里的线框调整这一块的排版。"), { block: s.name }));
  }
  for (const o of before?.sections ?? []) if (!cur.has(o.name)) lines.push("", translate(ui, msg("企划里删掉了「{block}」这一块。"), { block: o.name }));
  if (lines.length === 1) lines.push("", translate(ui, msg("（企划的设计规范或细节调整过，按企划核对一遍这一页。）")));
  return lines.join("\n").slice(0, 60_000);
}

// ── 做成页面 ───────────────────────────────────────────────────────────

/** plans.handoffs 记这一页（加一条或更新同一页那条）：按整格条件更新（并发时重读再写），进度记成 done；不动企划的 draftRev。返回企划现在的修订号 */
export async function recordHandoff(ctx: Context, planId: string, h: PlanHandoff): Promise<number> {
  for (let attempt = 0; attempt < 6; attempt++) {
    const row = await repo(Plans).findOne({ where: { id: planId, workspaceId: ctx.workspaceId }, select: { id: true, handoffs: true, draftRev: true } });
    if (!row) fail(404, "找不到资产，或资产不属于当前工作空间");
    let list: PlanHandoff[] = [];
    try {
      list = JSON.parse(row!.handoffs || "[]");
    } catch {
      list = [];
    }
    const next = JSON.stringify([h, ...list.filter((x) => x?.pageId !== h.pageId)].slice(0, 100));
    const r = await repo(Plans)
      .createQueryBuilder()
      .update()
      .set({ handoffs: next, stage: "done" })
      .where(`id = :id AND "workspaceId" = :ws AND handoffs = :old`, { id: planId, ws: ctx.workspaceId, old: row!.handoffs ?? "[]" })
      .execute();
    if (r.affected) return row!.draftRev;
  }
  fail(409, "企划同时被别处改了，请重试", undefined, { code: "settings_conflict" });
}

async function planSpec(ctx: Context, d: PlanDraft) {
  const DS = await import("../design-spec/landing.ts");
  const choice = d.intake.designSpecId === null ? "none" : (d.intake.designSpecId ?? undefined);
  return { DS, choice, ...(await DS.specForNewPage(ctx, choice)) };
}

const pageSha = async (ctx: Context, id: string) => (await repo(LandingPages).findOne({ where: { id, workspaceId: ctx.workspaceId }, select: { id: true, draftSha: true } }))?.draftSha ?? null;

/** 线框还有没采用的候选：409 candidate_pending（先采用再交接，不悄悄拿旧定稿或建空白页） */
async function requireNoPendingWireframe(ctx: Context, p: LoadedPlan): Promise<void> {
  const row = await candidateRow(ctx, p.row.id, "wireframe");
  if (!row) return;
  const c = await loadCandidate(ctx, row);
  if (candidateStale(row, c.units, p.draft, (await planContext(ctx, p.draft)).digests)) return;
  fail(409, "线框还有没采用的提案：先在企划里对照采用（或丢弃），再做成页面", undefined, { code: "candidate_pending", details: { act: "wireframe", hash: row.hash, hint: "module_adopt { id, act: \"wireframe\", hash } 采用后再 module_handoff" } });
}

/**
 * 做成页面。mode new（默认）：建一份新页；mode update：往之前做的那页（pageId，不给 = 最近做的那页）更新。
 * by：发起方（人 = user，Agent / MCP = ai 带会话；页面修订都记 source ai，可在页面里撤回）。
 */
export async function handoffPlan(ctx: Context, planId: string, input: HandoffInput, ui: Locale, by: { sessionId?: string | null } = {}): Promise<HandoffResult> {
  const p = await loadPlan(ctx, planId, "edit");
  const d = p.draft;
  if (!leaveState(d).outline) fail(409, "构成还不到 {n} 块：先把构成写好、采用，再做成页面", { n: MIN_OUTLINE_SECTIONS }, { code: "plan_step_locked", details: { need: "outline" } });
  await requireNoPendingWireframe(ctx, p);
  const act = actOf(d);
  const digest = handoffDigest(d);
  const name = p.asset.name;
  const wf = act === "wireframe" ? handoffSource(d.wireframe.sections, { lang: d.intake.language, title: name }) : null;
  const { createPage, loadPage, writeDraft: writePage, checkedSource } = await import("../landing-pages/service.ts");
  const { casSettings, settingsOf } = await import("../landing-pages/seo.ts");
  const copyRef = await putBlob(ctx.workspaceId, JSON.stringify(copySnapshot(d)));
  const base = { planAssetId: p.row.id, planRev: p.row.draftRev, act, at: now(), digest, copySha: copyRef.sha, ...(wf?.sections.length ? { sections: wf.sections } : {}) };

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
    const row = page!.row;
    const link = settingsOf(row).plan;
    if (!link || link.planAssetId !== p.row.id) fail(409, "这页不是从这份企划做的，不能用它更新", undefined, { code: "handoff_page_mismatch" });
    const eff = effectiveLink(link!, row.draftSha);
    const out = { pageId: row.id, name: page!.asset.name, act, flattened: wf?.flattened ?? 0, planRev: p.row.draftRev };
    if (eff.digest === digest) return { ...out, kind: "same", created: false, changed: false, rev: row.draftRev, revision: null, specUnavailable: false };
    const untouched = !!eff.sourceSha && row.draftSha === eff.sourceSha;
    if (wf && untouched) {
      // 页面没人改过：整页换成新线框，写一笔可撤回的修订
      const { DS, spec, unavailable } = await planSpec(ctx, d);
      let source = wf.source;
      if (spec) source = (await DS.sourceWithSpec(source, spec.fields, { fontsFor: ctx })).source;
      source = checkedSource(source);
      const rev = await writePage(ctx, row.id, row.draftRev, source);
      await recordRevision(ctx, { assetId: row.id, rev, label: translate(ui, msg("从企划「{name}」更新"), { name }), source: "ai", snapshot: row.draft, sessionId: by.sessionId ?? null });
      const written = await pageSha(ctx, row.id);
      await casSettings(ctx, row.id, (cur) => ({ ...cur, plan: { ...base, sourceSha: written, updateRev: rev, prevDigest: eff.digest, prevSourceSha: row.draftSha, prevCopySha: eff.copySha, kickoffSha: cur.plan?.kickoffSha ?? null, kickoffFor: cur.plan?.kickoffFor ?? null, ...(cur.plan?.kickoffMode ? { kickoffMode: cur.plan.kickoffMode } : {}) } }), { touch: false });
      const planRev = await recordHandoff(ctx, p.row.id, { pageId: row.id, planRev: p.row.draftRev, at: now(), act });
      return { ...out, kind: "updated", created: false, changed: true, rev, revision: rev, specUnavailable: !!unavailable, planRev };
    }
    // 页面已经被改过（或只有构成）：不覆盖，把企划的改动整理成指令预填（不自动发送）
    const before = eff.copySha ? ((await getBlobText(ctx.workspaceId, eff.copySha).then((t) => JSON.parse(t) as CopySnapshot).catch(() => null)) ?? null) : null;
    const text = untouched ? kickoffText(d, name, act, ui, (await planSpec(ctx, d)).spec?.name ?? null) : changeText(before, d, name, ui);
    const k = await putBlob(ctx.workspaceId, text);
    // 摘要先不推进：改动还在输入框里没带到页面——开场指令被读走时才转正（takeKickoff），在那之前页面仍提示「企划之后改过」
    await casSettings(ctx, row.id, (cur) => ({ ...cur, plan: { ...cur.plan!, digest: eff.digest, copySha: eff.copySha, kickoffSha: k.sha, kickoffFor: ctx.userId, pendingDigest: digest, pendingCopySha: copyRef.sha, planRev: p.row.draftRev, at: now() } }), { touch: false });
    const planRev = await recordHandoff(ctx, p.row.id, { pageId: row.id, planRev: p.row.draftRev, at: now(), act });
    return { ...out, kind: "kickoff", created: false, changed: true, rev: row.draftRev, revision: null, specUnavailable: false, planRev };
  }

  const { spec, choice } = await planSpec(ctx, d);
  const created = await createPage(ctx, { name, ...(wf ? { source: wf.source } : {}), lang: d.intake.language === "zh" ? "zh-CN" : d.intake.language, ...(choice !== undefined ? { designSpecId: choice } : {}) }, ui);
  try {
    const specUnavailable = !!(created.designSpec as { unavailable?: boolean } | undefined)?.unavailable;
    const kickoff = kickoffText(d, name, act, ui, specUnavailable ? null : (spec?.name ?? null));
    const k = await putBlob(ctx.workspaceId, kickoff);
    const written = await pageSha(ctx, created.id);
    // 新建的页：开场指令在刚做成过来的编辑器里直接发出，自动跑首轮正式设计（用户 11-21 确认）；更新已做的那页只预填
    await casSettings(ctx, created.id, (cur) => ({ ...cur, plan: { ...base, sourceSha: written, kickoffSha: k.sha, kickoffFor: ctx.userId, kickoffMode: "send" } }), { touch: false });
    const planRev = await recordHandoff(ctx, p.row.id, { pageId: created.id, planRev: p.row.draftRev, at: now(), act });
    log.info("[plans] 做成页面", { planId: p.row.id, pageId: created.id, act, flattened: wf?.flattened ?? 0 });
    return { pageId: created.id, name, kind: "created", created: true, changed: true, act, rev: created.rev, revision: null, flattened: wf?.flattened ?? 0, specUnavailable, planRev };
  } catch (e) {
    // 记不上来源（并发、存储出错）：刚建的页连同引用一起彻底删掉再报错，重试不会留下一页「不知道从哪来」的页面
    const { purgeAsset } = await import("../assets/repo.ts");
    await purgeAsset(asUser(ctx), created.id).catch((err) => log.warn("[plans] 回滚做成页面失败", { id: created.id, err: err instanceof Error ? err.message : String(err) }));
    throw e;
  }
}

// ── 开场指令：读一次即清 ───────────────────────────────────────────────

export type AiBlock = { code: "no_model" | "no_credits"; message: string };

/** 现在能不能自动跑一轮 AI（Kumi 有没有接模型、积分闸放不放行）；不能时说明原因（编辑器给「去配模型」/「看积分」，开场指令留在输入框） */
export async function aiReadiness(ctx: Context, ui: Locale): Promise<AiBlock | null> {
  const { kumiAgentId, kumiModelFor } = await import("../engine/kumi.ts");
  const { resource } = await import("../store.ts");
  const sys: Context = { workspaceId: ctx.workspaceId, userId: ctx.userId, role: "owner", system: true };
  try {
    const row = await resource(sys, await kumiAgentId(sys), "agent");
    const choice = await kumiModelFor(ctx.workspaceId, row.data as { providerId: string; model: string });
    if (!choice.providerId || choice.providerId === "demo") return { code: "no_model", message: translate(ui, msg("还没有可用的模型：先在设置里接一个模型，AI 才能把这页做成正式设计。")) };
    const provider = await resource(sys, choice.providerId, "provider");
    const { canStartWithProvider } = await import("../billing/credits.ts");
    await canStartWithProvider(ctx, provider, choice.model);
    return null;
  } catch (e) {
    const err = e as { status?: number; source?: string; params?: Record<string, unknown> };
    if (err.status === 402 || err.status === 403) return { code: "no_credits", message: err.source ? translate(ui, err.source, err.params as never) : translate(ui, msg("积分不够，AI 这一轮没有开始。")) };
    return { code: "no_model", message: translate(ui, msg("还没有可用的模型：先在设置里接一个模型，AI 才能把这页做成正式设计。")) };
  }
}

/**
 * 编辑器第一次打开时读走开场指令（只给做成页面的那个人；条件更新清掉指针，并发 / 多标签页只有一个拿到）。
 * send：新建的页可以直接发出（编辑器还要确认是刚做成过来的）；blocked：现在跑不了 AI 的原因（照样把指令交给编辑器预填）。
 */
export async function takeKickoff(ctx: Context, pageId: string, ui: Locale = "zh"): Promise<{ text: string | null; send: boolean; blocked: AiBlock | null }> {
  const { loadPage } = await import("../landing-pages/service.ts");
  const { settingsOf, casSettings } = await import("../landing-pages/seo.ts");
  const { row } = await loadPage(ctx, pageId, "edit");
  const link = settingsOf(row).plan;
  if (!link?.kickoffSha || link.kickoffFor !== ctx.userId) {
    // 导入网页建的页：开场指令在 settings.import 上（server/landing-pages/import.ts），同一个接口兑付
    const imp = await (await import("../landing-pages/import.ts")).takeImportKickoff(ctx, pageId);
    return imp.text ? { text: imp.text, send: imp.send, blocked: imp.send ? await aiReadiness(ctx, ui) : null } : { text: null, send: false, blocked: null };
  }
  const want = link.kickoffSha;
  const text = await getBlobText(ctx.workspaceId, want).catch(() => null);
  let won = false;
  await casSettings(
    ctx,
    row.id,
    (cur) => {
      won = cur.plan?.kickoffSha === want;
      if (!won || !cur.plan) return cur;
      // 读走了「企划改动」指令：这时才算把企划的改动交给了页面，摘要转正
      const { pendingDigest, pendingCopySha, ...rest } = cur.plan;
      return { ...cur, plan: { ...rest, kickoffSha: null, kickoffFor: null, ...(pendingDigest ? { digest: pendingDigest, copySha: pendingCopySha ?? rest.copySha ?? null } : {}) } };
    },
    { touch: false },
  );
  if (!won || !text) return { text: null, send: false, blocked: null };
  const send = link.kickoffMode === "send";
  return { text, send, blocked: send ? await aiReadiness(ctx, ui) : null };
}

// ── 回流 ───────────────────────────────────────────────────────────────

const POINT_TEXT = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, 160);

/** 落地页上的「来自企划」：企划名、企划之后变了没有、前提信息摘要（给人看的卡片）；企划删了 / 看不到时 missing */
export async function pagePlanView(ctx: Context, link: LandingPagePlanLink | null, draftSha = ""): Promise<LandingPagePlanView | null> {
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
  return { ...base, name: p.asset.name, missing: false, changed: handoffDigest(p.draft) !== effectiveLink(link, draftSha).digest, summary };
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

// ── 构成的上线数据（Task 17）──────────────────────────────────────────

/** 构成旁的数字最多看多少天（这一版上线更久时取最近这么多天，含今天） */
export const SECTION_METRICS_DAYS = 14;
/** 最多看这份企划最近做的几页 */
const SECTION_METRICS_PAGES = 5;
const dayAdd = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/**
 * 构成的上线数据：这份企划做成的页面（plans.handoffs，最近做的在前）里，第一个在线、区块清单记着企划段落、区块数据已接上（分析状态到了区块级）的那页，
 * 每个企划段落对应区块的曝光率与平均停留。取数就是编辑器数据层那一份（landing-pages/block-metrics.ts blockMetrics：权限按调用者、5 分钟缓存跨节点失效）：
 * 先按这一版的上线日期（档案时区）定范围——上线不到 SECTION_METRICS_DAYS 天用「这一版上线以来」，否则近 SECTION_METRICS_DAYS 天——每种设备只取一次；设备取看到首屏的人多的那种。
 * 最多看最近做的 SECTION_METRICS_PAGES 页。
 * 都没有（没做成页面、没上线、没接上区块数据、看不到、Ptengine 暂时没回答）→ null：构成照原样显示，不放假数据。
 */
export async function planSectionMetrics(ctx: Context, planId: string): Promise<PlanSectionMetrics | null> {
  const p = await loadPlan(ctx, planId, "view");
  const { settingsOf } = await import("../landing-pages/seo.ts");
  const BM = await import("../landing-pages/block-metrics.ts");
  const { PtengineProfiles } = await import("../db/entities.ts");
  // 只看最近做的几页（一份企划通常一两页；每页最多两次取数）
  for (const h of p.draft.handoffs.slice(0, SECTION_METRICS_PAGES)) {
    const row = await repo(LandingPages).findOne({ where: { id: h.pageId, workspaceId: ctx.workspaceId }, select: { id: true, settings: true, publishedVersion: true } });
    if (!row?.publishedVersion || settingsOf(row).plan?.planAssetId !== p.row.id || !settingsOf(row).plan?.sections?.length) continue;
    let name = "";
    try {
      name = (await getAsset(asUser(ctx), row.id, { need: "view", kinds: ["landing_page"], withData: false })).name;
    } catch {
      continue;
    }
    const st = await BM.analysisState(ctx, row.id).catch(() => null);
    if (!st || st.level !== "blocks" || !st.profile || !st.publishedAt) continue;
    // 先按这一版的上线日期（档案时区）定范围，每种设备只取一次：上线不到 N 天用「这一版上线以来」，否则近 N 天
    const prof = await repo(PtengineProfiles).findOne({ where: { id: st.profile.id, workspaceId: ctx.workspaceId }, select: { id: true, timeZone: true } });
    const tz = prof?.timeZone || "UTC";
    const today = BM.dayIn(Date.now(), tz);
    const from = dayAdd(today, -(SECTION_METRICS_DAYS - 1));
    const custom = BM.dayIn(st.publishedAt, tz) < from;
    type R = Awaited<ReturnType<typeof BM.blockMetrics>>;
    const pick: { r: R; top: number }[] = [];
    for (const device of ["pc", "phone"] as const) {
      try {
        const r = await BM.blockMetrics(ctx, row.id, custom ? { device, range: "custom", from, to: today } : { device });
        if (r.level !== "blocks" || !r.range || !r.blocks.some((b) => b.section)) continue;
        pick.push({ r, top: Math.max(0, ...r.blocks.map((b) => b.metrics?.impressions ?? 0)) });
      } catch (e) {
        log.warn("[plans] 构成的上线数据没取到", { planId, pageId: row.id, device, err: e instanceof Error ? e.message : String(e) });
      }
    }
    if (!pick.length) continue;
    const best = pick.reduce((a, b) => (b.top > a.top ? b : a)).r;
    const pos = new Map(best.blocks.map((b, i) => [b.id, i + 1]));
    return {
      pageId: row.id,
      pageName: name,
      version: best.version!,
      device: best.device,
      range: { kind: best.range!.kind === "custom" ? "custom" : "since_version", from: best.range!.from, to: best.range!.to },
      sections: best.blocks
        .filter((b) => b.section)
        .map((b) => ({ section: b.section!, blockId: b.id, position: pos.get(b.id)!, status: b.status, impressionRate: b.metrics?.impressionRate ?? null, avgStaySec: b.metrics?.avgStaySec ?? null, impressions: b.metrics?.impressions ?? null })),
    };
  }
  return null;
}

/** 企划详情里的「做过的页面」：页面名、还在不在、企划之后变了没有（给「更新已做的那页」用） */
export type HandoffPage = { pageId: string; name: string; missing: boolean; changed: boolean; canEdit: boolean; at: number; act: PlanAct };
/** canEdit：你能编辑那一页（能「更新已做的那页」）；只能看时对话框只给「再做一页」 */
export async function handoffPagesOf(ctx: Context, d: PlanDraft): Promise<HandoffPage[]> {
  const digest = handoffDigest(d);
  const { settingsOf } = await import("../landing-pages/seo.ts");
  let editor = true;
  try {
    requireEdit(ctx);
  } catch {
    editor = false;
  }
  const out: HandoffPage[] = [];
  for (const h of d.handoffs.slice(0, 20)) {
    try {
      const a = await getAsset(asUser(ctx), h.pageId, { need: "view", kinds: ["landing_page"], withData: false });
      const row = await repo(LandingPages).findOne({ where: { id: a.id, workspaceId: ctx.workspaceId }, select: { id: true, settings: true, draftSha: true } });
      const link = row ? settingsOf(row).plan : null;
      out.push({ pageId: h.pageId, name: a.name, missing: !row, changed: !link || effectiveLink(link, row!.draftSha).digest !== digest, canEdit: editor && a.permission !== "view", at: h.at, act: h.act });
    } catch {
      out.push({ pageId: h.pageId, name: "", missing: true, changed: false, canEdit: false, at: h.at, act: h.act });
    }
  }
  return out;
}
