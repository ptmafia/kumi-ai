// 个人信息的保存同意（计划 §F.2「客户确认后可存」，M2-10；设计 §1.8 / §2.1 / §6.4）：
// - 只有工作空间所有者能同意、撤回（登录用户，不是 API Key）。同意写 onto_consents：version 在工作空间内递增，
//   scope 是 ConsentScope（哪个本体、哪个类型、哪些属性；上传导入还有文件、列、行数），text 是当时给所有者看的同意书快照。
// - 覆盖：没撤回的同意里，(本体, 类型, 属性) 出现过就算覆盖。覆盖的个人信息属性：发布不再拒绝（classify / validate 的 piiConsented），
//   导入时不用再问（新的导入仍会写一条同意，带上这次的文件与行数）。
// - 撤回（设计 §6.4「撤回同意 → 删除同意范围内的数据」）：这些属性不再被任何同意覆盖时，立即从这个类型的全部对象里清掉
//   （值、槽位、版本记录里只写「已清除」）；属性是主键的一部分时，对象整条彻底删除（连带关系与版本记录）。其余业务数据保留。
//   清掉之后 Agent 与界面都拿不到原值；再导入要重新同意。
import { hydrateDetailRow } from "../assets/repo";
import { In, IsNull } from "typeorm";
import { ApiError, audit, fail, id as newId, now, type Context } from "../store";
import { isUniqueViolation, repo, tx } from "../db/data-source.ts";
import { AssetOntologies, Assets, OntoConsents, OntoLinks, OntoObjects, OntoObjectVersions, OntoViolations, type OntoConsentRow } from "../db/entities.ts";
import { MASK } from "../../shared/ontology/pii.ts";
import type { ConsentScope, ConsentText } from "../../shared/ontology/import.ts";
import type { ObjectTypeDef, OntologyDef } from "../../shared/ontology/types.ts";
import { objectSlots, valueHash } from "./normalize.ts";
import { valueText } from "./quota.ts";

export type ConsentRecord = { id: string; version: number; scope: ConsentScope; text: ConsentText; signedBy: string; signedAt: number; revokedAt: number | null };

const parse = <T>(s: string | null | undefined, fallback: T): T => {
  try {
    return s ? (JSON.parse(s) as T) : fallback;
  } catch {
    return fallback;
  }
};
const recordOf = (r: OntoConsentRow): ConsentRecord => ({
  id: r.id,
  version: Number(r.version),
  scope: parse<ConsentScope>(r.scope, { kind: "type", ontologyId: "", type: "", typeTitle: "", properties: [] }),
  text: parse<ConsentText>(r.text, []),
  signedBy: r.signedBy,
  signedAt: Number(r.signedAt),
  revokedAt: r.revokedAt === null || r.revokedAt === undefined ? null : Number(r.revokedAt),
});

/** 只有工作空间所有者（登录用户）能同意、撤回 */
export function assertConsentOwner(ctx: Context): void {
  if (ctx.role !== "owner" || ctx.apiKeyId || ctx.system) throw new ApiError(403, "只有工作空间所有者可以同意保存个人信息", { code: "owner_consent_required" });
}
export const isConsentOwner = (ctx: Context) => ctx.role === "owner" && !ctx.apiKeyId && !ctx.system;

export type Coverage = { covers(ontologyId: string, type: string, property: string): boolean; active: ConsentRecord[] };

/** 没撤回的同意覆盖了哪些 (本体, 类型, 属性) */
export async function consentCoverage(workspaceId: string): Promise<Coverage> {
  const rows = await repo(OntoConsents).find({ where: { workspaceId, revokedAt: IsNull() } });
  const active = rows.map(recordOf);
  const set = new Set<string>();
  for (const c of active) for (const p of c.scope.properties ?? []) set.add(`${c.scope.ontologyId}\n${c.scope.type}\n${p}`);
  return { active, covers: (o, t, p) => set.has(`${o}\n${t}\n${p}`) };
}

/** 工作空间的同意记录（新的在前） */
export async function listConsents(ctx: Context): Promise<ConsentRecord[]> {
  const rows = await repo(OntoConsents).find({ where: { workspaceId: ctx.workspaceId }, order: { version: "DESC" }, take: 200 });
  return rows.map(recordOf);
}

/** 写一条同意（所有者）；version 在工作空间内递增，并发撞了重试 */
export async function grantConsent(ctx: Context, scope: ConsentScope, text: ConsentText): Promise<ConsentRecord> {
  assertConsentOwner(ctx);
  if (!scope.properties.length) fail(400, "没有要同意保存的个人信息属性");
  for (let i = 0; ; i++) {
    try {
      const last = await repo(OntoConsents).findOne({ where: { workspaceId: ctx.workspaceId }, order: { version: "DESC" }, select: { id: true, version: true } });
      const row: OntoConsentRow = { id: newId("oc"), workspaceId: ctx.workspaceId, version: Number(last?.version ?? 0) + 1, scope: JSON.stringify(scope), text: JSON.stringify(text), signedBy: ctx.userId, signedAt: now(), revokedAt: null };
      await repo(OntoConsents).insert(row);
      await audit(ctx, "ontology.consent.grant", scope.ontologyId, { version: row.version, kind: scope.kind, type: scope.type, properties: scope.properties, ...(scope.rows !== undefined ? { rows: scope.rows } : {}), ...(scope.importId ? { importId: scope.importId } : {}) });
      return recordOf(row);
    } catch (e) {
      if (isUniqueViolation(e) && i < 4) continue;
      throw e;
    }
  }
}

async function publishedDef(ontologyId: string): Promise<OntologyDef | null> {
  const a = await repo(Assets).findOne({ where: { id: ontologyId }, select: { id: true, locatorId: true, workspaceId: true } });
  if (!a?.locatorId) return null;
  const d = await hydrateDetailRow("ontology", a.workspaceId, await repo(AssetOntologies).findOne({ where: { id: a.locatorId }, select: { id: true, publishedSha: true } }));
  return parse<OntologyDef | null>(d?.published ?? null, null);
}

export type RevokeResult = { consent: ConsentRecord; cleared: { type: string; properties: string[]; objects: number; deleted: number } | null };

/**
 * 撤回同意（所有者）：标记 revokedAt；这条同意里的属性不再被别的同意覆盖时，从这个类型的全部对象里清掉它们的值
 * （属性是主键的一部分 → 整条彻底删除）。返回清了多少个对象。
 */
export async function revokeConsent(ctx: Context, consentId: string): Promise<RevokeResult> {
  assertConsentOwner(ctx);
  const row = await repo(OntoConsents).findOne({ where: { workspaceId: ctx.workspaceId, id: consentId } });
  if (!row) fail(404, "找不到这条同意记录");
  if (row!.revokedAt !== null && row!.revokedAt !== undefined) return { consent: recordOf(row!), cleared: null };
  const t = now();
  await repo(OntoConsents).update({ id: row!.id }, { revokedAt: t });
  const consent = { ...recordOf(row!), revokedAt: t };
  const { ontologyId, type } = consent.scope;
  const still = await consentCoverage(ctx.workspaceId);
  const props = (consent.scope.properties ?? []).filter((p) => !still.covers(ontologyId, type, p));
  let cleared: RevokeResult["cleared"] = null;
  if (props.length) {
    const def = await publishedDef(ontologyId);
    const ty = def?.types.find((x) => x.name === type) ?? null;
    cleared = { type, properties: props, ...(await clearProperties(ctx, ty, type, props)) };
  }
  await audit(ctx, "ontology.consent.revoke", ontologyId, { version: consent.version, type, properties: props, objects: cleared?.objects ?? 0, deleted: cleared?.deleted ?? 0 });
  return { consent, cleared };
}

/** 从一个类型的全部对象里清掉这些属性（主键里有它 → 整条彻底删除）；按 500 条一批 */
async function clearProperties(ctx: Context, ty: ObjectTypeDef | null, type: string, props: string[]): Promise<{ objects: number; deleted: number }> {
  const ws = ctx.workspaceId;
  const inKey = !!ty && ty.primaryKey.some((k) => props.includes(k));
  let objects = 0;
  let deleted = 0;
  let after = "";
  for (;;) {
    const qb = repo(OntoObjects).createQueryBuilder("r").where("r.workspaceId = :ws AND r.type = :type", { ws, type });
    if (after) qb.andWhere("r.id > :after", { after });
    const batch = await qb.orderBy("r.id", "ASC").take(500).getMany();
    if (!batch.length) break;
    after = batch[batch.length - 1].id;
    await tx(async () => {
      if (inKey) {
        const ids = batch.map((b) => b.id);
        await repo(OntoLinks).delete({ workspaceId: ws, fromId: In(ids) });
        await repo(OntoLinks).delete({ workspaceId: ws, toId: In(ids) });
        await repo(OntoViolations).delete({ workspaceId: ws, objectId: In(ids) });
        await repo(OntoObjectVersions).delete({ workspaceId: ws, objectId: In(ids) });
        await repo(OntoObjects).delete({ workspaceId: ws, id: In(ids) });
        deleted += ids.length;
        return;
      }
      const at = now();
      for (const o of batch) {
        const value = parse<Record<string, unknown>>(o.value, {});
        const hit = props.filter((p) => p in value);
        if (!hit.length) continue;
        for (const p of hit) delete value[p];
        const version = Number(o.version) + 1;
        const slots = ty ? objectSlots(ty, value) : {};
        await repo(OntoObjects).update({ workspaceId: ws, id: o.id }, { value: valueText(value), valueHash: valueHash(value), version, updatedAt: at, updatedBy: ctx.userId || "", ...slots });
        await repo(OntoObjectVersions).insert({ workspaceId: ws, objectId: o.id, version, diff: JSON.stringify({ op: "update", reason: "consent_revoked", changes: Object.fromEntries(hit.map((p) => [p, [MASK, null]])) }), origin: "native", by: ctx.userId || "", at } as never);
        objects++;
      }
    });
  }
  return { objects, deleted };
}

/** 这个类型里有哪些个人信息属性还没被同意覆盖（发布前要所有者同意的） */
export function uncoveredPii(cov: Coverage, ontologyId: string, t: ObjectTypeDef): string[] {
  return t.properties.filter((p) => !p.retired && (p.pii === "contact" || p.pii === "personal") && !cov.covers(ontologyId, t.name, p.name)).map((p) => p.name);
}
