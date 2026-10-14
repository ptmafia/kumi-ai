/**
 * 「已发布，现在就可以问」卡的数据（shared/ontology/build/published.ts；效果图 05）：发布成功后按已发布的定义算——
 * 几个对象类型、几个指标、数据来自哪些系统集成，以及基准问题里现在能回答的前 3 道（建议问题）。
 * 也负责从本体页发布后往在搭这套本体的会话里写那条说明（appendPublishedNote）。
 */
import { IsNull } from "typeorm";
import { repo } from "../../db/data-source.ts";
import { Assets } from "../../db/entities.ts";
import type { Context } from "../../store";
import { getOntology, ontologyData } from "../defs.ts";
import { suggestedQuestions } from "./links.ts";
import { ONTOLOGY_PUBLISHED_TYPE, publishedNoteText, type OntologyPublishedData } from "../../../shared/ontology/build/published.ts";
import { isDefaultCoreName } from "../../../shared/ontology/core-titles.ts";

/** 系统集成 slug → 名字（工作空间里的集成；看不到的、删掉的跳过） */
async function integrationNames(workspaceId: string, slugs: string[]): Promise<string[]> {
  if (!slugs.length) return [];
  const rows = await repo(Assets).find({ where: { workspaceId, kind: "integration", deletedAt: IsNull() }, select: { id: true, name: true, summary: true } });
  const bySlug = new Map<string, string>();
  for (const r of rows) {
    try {
      const s = JSON.parse(r.summary || "{}");
      if (typeof s.slug === "string") bySlug.set(s.slug, r.name);
    } catch {
      /* 坏数据跳过 */
    }
  }
  return [...new Set(slugs.map((s) => bySlug.get(s)).filter((x): x is string => !!x))];
}

/**
 * 发布后的卡片数据。name：搭建对象的业务名（会话标记里的）；没有时用本体名（公共本体的默认名照样显示「公共本体」）。
 * 建议问题按已发布的定义算可答性，算不出来时是空的（卡片只写已发布）。
 */
export async function publishedCardData(ctx: Context, ref: string, o: { name?: string } = {}): Promise<OntologyPublishedData> {
  const a = await getOntology(ctx, ref, { need: "view" });
  const d = ontologyData(a);
  const def = d.published ?? d.draft;
  const types = (def?.types ?? []).filter((t) => !t.retired).length + (d.layer === "scenario" ? (def?.uses?.length ?? 0) : 0);
  const metrics = (def?.metrics ?? []).length;
  const slugs = [...new Set((def?.types ?? []).flatMap((t) => (t.sources ?? []).map((s) => s.integration)))];
  let questions: string[] = [];
  try {
    const { benchmarkStatus } = await import("../benchmark.ts");
    questions = suggestedQuestions((await benchmarkStatus(ctx, a.id, { draft: false })).answerability.cases);
  } catch {
    questions = [];
  }
  const given = o.name?.trim();
  return {
    kind: ONTOLOGY_PUBLISHED_TYPE,
    ontologyId: a.id,
    layer: d.layer,
    name: given && !(d.layer === "core" && isDefaultCoreName(given)) ? given : a.name,
    v: d.v,
    types,
    metrics,
    sources: await integrationNames(ctx.workspaceId, slugs),
    questions,
  };
}

/**
 * 从本体页发布后，在搭这套本体的会话里接上同一张卡（可见的说明，模型也看得到）：空闲时立即落进记录，运行中排到下一个边界。失败只记日志。
 */
export async function appendPublishedNote(ctx: Context, sessionId: string, data: OntologyPublishedData): Promise<void> {
  try {
    const { appendDurableNote } = await import("../../engine/durable/write.ts");
    await appendDurableNote(ctx.workspaceId, sessionId, { role: "custom", customType: ONTOLOGY_PUBLISHED_TYPE, content: publishedNoteText(data), display: true, details: data, timestamp: Date.now() });
  } catch (e) {
    console.warn("[ontology] 发布说明写进会话失败：" + (e instanceof Error ? e.message : String(e)));
  }
}
