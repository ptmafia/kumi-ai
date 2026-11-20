/**
 * 企划引用的素材（intake.refs：本体对象 / 背景记录 / Kumi 资产）：按调用人的权限现取内容，用来
 *   - 给 AI 看（module_read 的 materials、一次性能力的素材块）；
 *   - 算过时判定的摘要（所引用内容变了，下游过时，设计 §5.4-2）与候选的作废判定；
 *   - 判断素材里有没有实测数据（有就要数据卡，shared/plans/completeness.ts materialHasData）。
 * 找不到 / 没权限的引用如实标成 missing（不编内容）。实时对象（没有 oid）用挑选时的 fields 快照。
 */
import { createHash } from "node:crypto";
import type { Context } from "../store";
import { log } from "../log";
import { outlineDigestInput, wireframeDigestInput, messagingDigestInput } from "../../shared/plans/outdated.ts";
import type { PlanAct, PlanDraft, PlanRef } from "../../shared/plans/schema.ts";

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const asUser = (ctx: Context): Context => ({ ...ctx, trusted: false });

export type ResolvedRef = { ref: PlanRef; content: unknown; missing?: boolean };

/** 对象记录里不算内容的元字段（版本号、时间戳之类，改了不代表内容变了） */
const META = /^_(?!oid$)/;
const stripMeta = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).filter(([k]) => !META.test(k)));

export async function resolveRefs(ctx: Context, refs: PlanRef[]): Promise<ResolvedRef[]> {
  const out: ResolvedRef[] = [];
  let irt: unknown = null;
  for (const ref of refs) {
    try {
      if (ref.kind === "object") {
        if (!ref.id) {
          out.push({ ref, content: ref.fields ?? { title: ref.title } });
          continue;
        }
        const { loadInstanceRuntime } = await import("../ontology/catalog.ts");
        const { getObject } = await import("../ontology/objects.ts");
        irt ??= await loadInstanceRuntime(ctx.workspaceId);
        const rec = await getObject(asUser(ctx), irt as never, ref.id);
        out.push(rec ? { ref, content: stripMeta(rec as Record<string, unknown>) } : { ref, content: null, missing: true });
        continue;
      }
      if (!ref.id) {
        out.push({ ref, content: null, missing: true });
        continue;
      }
      const { getAsset } = await import("../assets/repo.ts");
      const a = await getAsset(asUser(ctx), ref.id, { need: "view" });
      // 官方模块等没有明细的资产：用更新时间代表内容（改了就算变）
      out.push({ ref, content: { kind: a.kind, name: a.name, ...(a.data != null ? { data: a.data } : { updatedAt: a.updatedAt }) } });
    } catch (e) {
      log.warn("[plans] 读不到企划引用的素材", { ref: ref.id ?? ref.title, err: e instanceof Error ? e.message : String(e) });
      out.push({ ref, content: null, missing: true });
    }
  }
  return out;
}

/**
 * 引用内容的摘要（顺序与内容都算）。用来判断过时与候选作废，**与看的人是谁无关**：内容用系统身份现取（refsKeyFor），
 * 协作者看不到某个引用的资产也不会因此被判过时、候选被删；给 AI 的素材另按调用人的权限取（resolveRefs(ctx, …)）。
 */
export function refsKeyOf(resolved: ResolvedRef[]): string {
  return sha256(JSON.stringify(resolved.map((r) => ({ kind: r.ref.kind, id: r.ref.id ?? null, note: r.ref.note ?? null, slot: r.ref.slot ?? null, content: r.missing ? null : r.content }))));
}

/** 与权限无关的引用摘要：系统身份取内容（删掉的照样算 missing） */
export async function refsKeyFor(ctx: Context, refs: PlanRef[]): Promise<string> {
  return refsKeyOf(await resolveRefs({ workspaceId: ctx.workspaceId, userId: ctx.userId, role: "owner", system: true }, refs));
}

export type PlanDigests = { refsKey: string; messaging: string; outline: string; wireframe: string };

export function digestsOf(d: PlanDraft, refsKey: string): PlanDigests {
  return { refsKey, messaging: sha256(messagingDigestInput(d, refsKey)), outline: sha256(outlineDigestInput(d, refsKey)), wireframe: sha256(wireframeDigestInput(d, refsKey)) };
}

export async function planDigests(ctx: Context, d: PlanDraft): Promise<PlanDigests> {
  return digestsOf(d, await refsKeyFor(ctx, d.intake.refs));
}

/** 诉求设计里一个单元在定稿里的样子（逐项审阅的单位，与 shared/plans/ops.ts diffItems 的 id 一致） */
export function messagingUnitValue(m: PlanDraft["messaging"], unit: string): unknown {
  if (unit.startsWith("persona:")) return m.personas.find((p) => p.name === unit.slice(8)) ?? null;
  if (unit.startsWith("card:")) return m.overview.find((f) => f.facet === unit.slice(5)) ?? null;
  if (unit === "axes") return m.axes;
  if (unit === "zeitgeist") return m.zeitgeist;
  if (unit === "copies") return { copies: m.copies, coreCopyId: m.coreCopyId ?? null };
  return null;
}

/**
 * 候选的作废判定基准：这一幕的输入摘要 + 定稿。
 * 诉求设计按条目判（units = 候选涉及的单元）：只看这些单元在审阅期间变没变——审阅画像候选时用户标文案、再来一批文案，候选照样能采用。
 * 构成与线框整幕判（差异审阅期间别处改了构成 / 线框就作废）。
 */
export function baseKeyOf(act: PlanAct, d: PlanDraft, g: PlanDigests, units?: string[] | null): string {
  if (act === "messaging" && units) return sha256(JSON.stringify({ act, units: units.map((u) => [u, messagingUnitValue(d.messaging, u)]), input: g.messaging }));
  return sha256(JSON.stringify({ act, def: d[act], input: g[act] }));
}

/** 下游过时（§5.4-2）：生成时记下的输入摘要和现在的对不上；没有记录（手写的、还没生成过）不算过时 */
export function outdatedOf(d: PlanDraft, g: PlanDigests): { outline: boolean; wireframe: boolean } {
  return {
    outline: !!d.outline.sections.length && !!d.outline.inputDigest && d.outline.inputDigest !== g.outline,
    wireframe: !!d.wireframe.sections.length && !!d.wireframe.inputDigest && d.wireframe.inputDigest !== g.wireframe,
  };
}

const SLOT_TITLE: Record<string, string> = { audience: "Audience", product: "Product", channel: "Channel", goal: "Goal", inspiration: "Inspiration", reference: "Reference materials" };

/** 给 AI 看的素材块（英文结构标签；内容原样）。每条最多 3000 字，整块最多 24000 字 */
export function materialText(d: PlanDraft, resolved: ResolvedRef[]): string {
  const parts: string[] = [];
  if (d.intake.lpType) parts.push(`## Landing page type\n${d.intake.lpType}`);
  for (const r of resolved) {
    const head = `### ${SLOT_TITLE[r.ref.slot ?? "reference"] ?? "Reference materials"} — ${r.ref.title}${r.ref.type ? ` (${r.ref.type})` : ""}`;
    const note = r.ref.note ? `\nUse it for: ${r.ref.note}` : "";
    const body = r.missing ? "\n(could not be loaded — deleted or no access; do not guess its content)" : `\n\`\`\`json\n${JSON.stringify(r.content).slice(0, 3000)}\n\`\`\``;
    parts.push(head + note + body);
  }
  if (d.intake.attachments.length) parts.push(`## Attachments\n${d.intake.attachments.map((a) => `- ${a.name} (asset ${a.assetId})`).join("\n")}`);
  if (d.intake.notes) parts.push(`## Additional notes\n${d.intake.notes}`);
  return parts.join("\n\n").slice(0, 24000);
}
