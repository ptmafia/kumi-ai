/**
 * 前提信息卡「存回本体」（设计 2026-11-19 §5.4-7；概念 §5-7，Ptengine「ナレッジアセットとして保存」）：
 * 画像、竞品、渠道、转化目标、数据洞察记成本体里的背景记录「市场与受众洞察」（内置模板 market_insight），成为别的企划与 Agent 的上下文。
 * 复用已有的记录能力（与「学一下」同一条路，server/learn/service.ts writeContext）：公共本体里还没有这一类就按模板建（defineContextType），
 * 再逐条 insertObject；来源记「企划「名字」」。权限按本体：能改公共本体的人才能建这一类、能写对象的人才能记。
 */
import { fail, requireEdit, type Context } from "../store";
import { msg, translate, type Locale } from "../../shared/i18n/index.ts";
import { CONTEXT_SOURCE_PROP } from "../../shared/ontology/context.ts";
import type { FacetCard, Persona, PlanPoint } from "../../shared/plans/schema.ts";
import { loadPlan } from "./service.ts";

const TEMPLATE = "market_insight";
const asUser = (ctx: Context): Context => ({ ...ctx, trusted: false });
export type SaveCard = { kind: "persona"; name: string } | { kind: "card"; facet: "competitor" | "channel" | "goal" | "data" };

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

/**
 * 存回。同一份企划同一方面同一对象（aspect + subject + 来源企划）已经存过：改写那一条，不另记一条（updated 里是改写的条目）。
 */
export async function saveCardToOntology(ctx: Context, planId: string, card: SaveCard, ui: Locale): Promise<{ type: string; inserted: string[]; updated: string[] }> {
  requireEdit(ctx);
  const p = await loadPlan(ctx, planId, "view");
  const m = p.draft.messaging;
  const persona = card.kind === "persona" ? m.personas.find((x) => x.name === card.name) : undefined;
  const facet = card.kind === "card" ? m.overview.find((f) => f.facet === card.facet) : undefined;
  const rows = insightRows(card, persona, facet);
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
