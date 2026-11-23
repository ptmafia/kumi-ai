/**
 * 前提信息卡「存回本体」（设计 2026-11-19 §5.4-7；概念 §5-7，Ptengine「ナレッジアセットとして保存」）：
 * 画像、竞品、渠道、转化目标、数据洞察记成本体里的背景记录「市场与受众洞察」（内置模板 market_insight），成为别的企划与 Agent 的上下文。
 * 构成的上线数据（页面上线后每段对应区块的曝光率与平均停留）同样记成「数据洞察」（aspect = data），后续企划的诉求设计、构成从素材里引用。
 * 复用已有的记录能力（与「学一下」同一条路，server/learn/service.ts writeContext）：公共本体里还没有这一类就按模板建（defineContextType），
 * 再逐条 insertObject；来源记「企划「名字」」。权限按本体：能改公共本体的人才能建这一类、能写对象的人才能记。
 */
import { fail, requireEdit, type Context } from "../store";
import { msg, translate, type Locale } from "../../shared/i18n/index.ts";
import { CONTEXT_SOURCE_PROP } from "../../shared/ontology/context.ts";
import type { FacetCard, Persona, PlanPoint, PlanSectionMetrics } from "../../shared/plans/schema.ts";
import { loadPlan } from "./service.ts";

const TEMPLATE = "market_insight";
const asUser = (ctx: Context): Context => ({ ...ctx, trusted: false });
/** section_metrics：构成的上线数据（planSectionMetrics，服务端现取，不收界面传来的数字）记成「数据洞察」，后续企划的诉求设计、构成能引用 */
export type SaveCard = { kind: "persona"; name: string } | { kind: "card"; facet: "competitor" | "channel" | "goal" | "data" } | { kind: "section_metrics" };

const lines = (ps: PlanPoint[]) => ps.map((p) => `- ${p.bullet}${p.point ? `：${p.point}` : ""}${p.details ? ` — ${p.details}` : ""}`).join("\n");
const cut = (s: string, n: number) => s.trim().slice(0, n);

/** 一张卡要记的行（按模板 market_insight 的字段） */
export function insightRows(card: SaveCard, persona?: Persona, facet?: FacetCard): Record<string, unknown>[] {
  if (card.kind === "persona" && persona) {
    const job = persona.analysis.find((a) => a.key === "situation");
    return [{ insight: cut(`${persona.name}：${job?.point || job?.details || ""}`, 200), aspect: "persona", subject: cut(persona.name, 120), detail: cut(lines(persona.analysis), 8000) }];
  }
  if (!facet) return [];
  if (facet.facet === "competitor" || facet.facet === "data")
    return facet.points.slice(0, 12).map((p) => ({ insight: cut(p.kind === "baseline" ? p.details || p.bullet : `${p.bullet}${p.point ? `：${p.point}` : ""}`, 200), aspect: facet.facet, subject: cut(p.kind === "baseline" ? facet.title : p.bullet, 120), detail: cut(p.details, 8000) }));
  return [{ insight: cut(`${facet.title}：${facet.summary}`, 200), aspect: facet.facet, subject: cut(facet.title, 120), detail: cut(`${facet.summary}\n${lines(facet.points)}`, 8000) }];
}

const pctText = (r: number) => `${Math.round(r * 1000) / 10}%`;
const secText = (ui: Locale, sec: number) => translate(ui, msg("{n} 秒"), { n: Math.round(sec * 10) / 10 });

/**
 * 构成的上线数据要记的行（一段一条，aspect = data）：「首屏」曝光率 100%，平均停留 3.4 秒；对象写「落地页「…」· 段落名」（同一页同一段再存是改写），
 * 详情写清哪一版、哪种设备、哪几天、样本不足的不下结论。没有数（还没人看到 / 这台设备上没有）的段落不记。
 */
export function sectionMetricRows(sm: PlanSectionMetrics, ui: Locale): Record<string, unknown>[] {
  const device = sm.device === "phone" ? translate(ui, msg("手机")) : "PC";
  const scope = translate(ui, msg("落地页「{page}」第 {v} 版 · {device} · {from} – {to}"), { page: sm.pageName, v: sm.version, device, from: sm.range.from, to: sm.range.to });
  return sm.sections
    .filter((x) => x.impressionRate !== null && x.avgStaySec !== null)
    .slice(0, 30)
    .map((x) => {
      const insight = translate(ui, msg("「{section}」曝光率 {rate}，平均停留 {stay}"), { section: x.section, rate: pctText(x.impressionRate!), stay: secText(ui, x.avgStaySec!) });
      const note = x.status === "low_sample" ? translate(ui, msg("曝光不到 100 次，样本不足，只作参考。")) : "";
      return {
        insight: cut(insight, 200),
        aspect: "data",
        subject: cut(translate(ui, msg("落地页「{page}」· {section}"), { page: sm.pageName, section: x.section }), 120),
        detail: cut([translate(ui, msg("第 {n} 块「{section}」的上线数据（来自 Ptengine 区块数据）：{insight}。"), { n: x.position, section: x.section, insight }), scope, note].filter(Boolean).join("\n"), 8000),
      };
    });
}

/**
 * 存回。同一份企划同一方面同一对象（aspect + subject + 来源企划）已经存过：改写那一条，不另记一条（updated 里是改写的条目）。
 */
export async function saveCardToOntology(ctx: Context, planId: string, card: SaveCard, ui: Locale): Promise<{ type: string; inserted: string[]; updated: string[] }> {
  requireEdit(ctx);
  const p = await loadPlan(ctx, planId, "view");
  const m = p.draft.messaging;
  const persona = card.kind === "persona" ? m.personas.find((x) => x.name === card.name) : undefined;
  const facet = card.kind === "card" ? m.overview.find((f) => f.facet === card.facet) : undefined;
  let rows = card.kind === "section_metrics" ? [] : insightRows(card, persona, facet);
  if (card.kind === "section_metrics") {
    const { planSectionMetrics } = await import("./handoff.ts");
    const sm = await planSectionMetrics(ctx, planId);
    rows = sm ? sectionMetricRows(sm, ui) : [];
    if (!rows.length) fail(404, "这份企划做成的页面还没有可以存的上线数据", undefined, { code: "plan_item_missing" });
  }
  if (!rows.length) fail(404, "这张卡还没有内容（或已经不在了）", undefined, { code: "plan_item_missing" });
  const { getOntology, ontologyData } = await import("../ontology/defs.ts");
  let core;
  let coreId = "";
  try {
    const o = await getOntology(asUser(ctx), "core");
    coreId = o.id;
    core = ontologyData(o);
  } catch {
    fail(409, "工作空间还没有公共本体：先搭好本体再存回", undefined, { code: "no_ontology" });
  }
  const { contextTemplateOf } = await import("../ontology/context/templates.ts");
  let typeName = (core!.published?.types ?? []).find((t) => t.context?.template === TEMPLATE)?.name ?? contextTemplateOf(TEMPLATE)!.name;
  let typeTitle = (core!.published?.types ?? []).find((t) => t.name === typeName)?.title;
  if (!(core!.published?.types ?? []).some((t) => t.name === typeName)) {
    // 按模板建这一类（只新增、不含个人信息：能改公共本体的人确认即生效，与「学一下」相同）
    const { defineContextType } = await import("../ontology/context/tools.ts");
    const r = await defineContextType({ ctx, sessionId: "", runId: "" } as never, { template: TEMPLATE } as never).catch((e) => {
      fail(403, "不能在公共本体里新加「市场与受众洞察」：{reason}", { reason: e instanceof Error ? e.message : String(e) }, { code: "ontology_forbidden" });
    });
    if (!r!.published) fail(409, "「{type}」这一类还没生效：{reason}", { type: r!.type.title, reason: r!.pendingNote || "—" }, { code: "ontology_pending" });
    typeName = r!.type.name;
    typeTitle = r!.type.title;
  }
  const { loadInstanceRuntime } = await import("../ontology/catalog.ts");
  const { insertObject, updateObject } = await import("../ontology/objects.ts");
  const irt = await loadInstanceRuntime(ctx.workspaceId);
  const source = translate(ui, msg("企划「{name}」"), { name: p.asset.name });
  // 已经存过的：公共本体这一类里，同一份企划（plan_ref = 企划资产 id，不靠翻译后的来源文字）、同一方面、同一对象
  const { repo } = await import("../db/data-source.ts");
  const { OntoObjects } = await import("../db/entities.ts");
  const existing = (await repo(OntoObjects).find({ where: { workspaceId: ctx.workspaceId, ontologyId: coreId, type: typeName }, select: { id: true, value: true, deletedAt: true } as never })).filter((o) => (o as { deletedAt?: unknown }).deletedAt == null);
  const valueOf = (o: { value: string }) => {
    try {
      return JSON.parse(o.value) as Record<string, unknown>;
    } catch {
      return {};
    }
  };
  const inserted: string[] = [];
  const updated: string[] = [];
  for (const r of rows) {
    const row = { ...r, plan_ref: p.row.id, [CONTEXT_SOURCE_PROP]: source };
    const same = existing.find((o) => {
      const v = valueOf(o);
      return v.plan_ref === p.row.id && v.aspect === r.aspect && v.subject === r.subject;
    });
    if (same) {
      await updateObject(asUser(ctx), irt, same.id, row);
      updated.push(same.id);
    } else inserted.push(String((await insertObject(asUser(ctx), irt, typeName, row)).object._oid));
  }
  return { type: typeTitle ?? typeName, inserted, updated };
}

// ── 画像 ↔ 人群（计划 2026-11-22-ptengine-native Task 28；设计 §9.7）──────────────

/**
 * 给画像关联 / 取消关联本体里的「人群」（站内触达采用推荐时、人在画像卡上改时）：一笔企划修订（可撤回：/plans/:id/revisions/:rev/restore 或编辑器 ⌘Z）。
 * 条件写（企划修订号）；画像要在企划里。segment 为 null = 取消关联。人群对象的核对（是人群、属于哪个档案）由调用方做（server/onsite/audience.ts）。
 * 返回新的修订号与原来的关联；已经是这个关联时不写（返回原修订号，changed false）。
 * 跟着画像关联走的站内触达草稿（server/onsite/audience.ts syncPersonaRows）由调用方同步；撤回企划修订时 restoreRevision 同样同步。
 */
export async function linkPersonaAudience(
  ctx: Context,
  planId: string,
  input: { persona: string; segment: { ontologyId: string; oid: string } | null; name: string },
  ui: Locale,
  source: "user" | "ai" = "user",
): Promise<{ rev: number; changed: boolean; before: { ontologyId: string; oid: string } | null }> {
  const { writeDraft } = await import("./service.ts");
  const { recordRevision } = await import("../modules/revisions.ts");
  const p = await loadPlan(ctx, planId, "edit");
  if (!p.draft.messaging.personas.some((x) => x.name === input.persona)) fail(404, "企划里没有画像「{name}」：可能已被改名或删除，刷新后再选", { name: input.persona }, { code: "onsite_persona_not_found" });
  const cur = p.draft.personaAudiences ?? [];
  const had = cur.find((x) => x.persona === input.persona) ?? null;
  const before = had?.segment ?? null;
  if (had?.segment.oid === input.segment?.oid && had?.segment.ontologyId === input.segment?.ontologyId) return { rev: p.row.draftRev, changed: false, before };
  if (!had && !input.segment) return { rev: p.row.draftRev, changed: false, before };
  const rest = cur.filter((x) => x.persona !== input.persona);
  const next = input.segment ? [...rest, { persona: input.persona, segment: input.segment, name: input.name.slice(0, 200) }] : rest;
  const draft = { ...p.draft, personaAudiences: next.length ? next : undefined };
  if (!next.length) delete draft.personaAudiences;
  const rev = await writeDraft(ctx, p.row.id, p.row.draftRev, draft);
  const label = input.segment
    ? translate(ui, msg("画像「{persona}」关联人群「{name}」"), { persona: input.persona, name: input.name })
    : translate(ui, msg("画像「{persona}」取消关联人群"), { persona: input.persona });
  await recordRevision(ctx, { assetId: p.row.id, rev, label, source, snapshot: p.text });
  return { rev, changed: true, before };
}
