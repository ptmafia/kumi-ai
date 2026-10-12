// 关系对象（设计 §1.3、§1.4、§1.7；计划 M1-5）：onto_links 不分外键还是人工，遍历只有一种写法。
// - P0 只能手动建 manual 关系（外键关系在 live 模式按键算出，见 M1-6）；端点：已存类型要是活着的对象，live 类型给确定性 _oid。
// - 基数（从 from 看）：many_to_one / one_to_one 的 from 一侧最多一条，one_to_many / one_to_one 的 to 一侧最多一条；手动关联违反就拒绝。
// - 同一对再关联：活着的直接返回（幂等）；软删过的撤销软删（唯一索引不允许再插一行）。
// - 写关系后对两端的已存对象重跑用到这条关系的验证规则（例如 count(link.x) <= 50）；error 拒绝（整个事务回滚），warn 记违反。
// - 关系上的 required：from 一侧不能解除最后一条。
import { In, IsNull } from "typeorm";
import { ApiError, audit, id as newId, now, type Context } from "../store";
import { msg } from "../../shared/i18n/index.ts";
import { repo, tx } from "../db/data-source.ts";
import { OntoLinks, OntoObjects, type OntoLinkRow } from "../db/entities.ts";
import { catalogOf, type Catalog, type CatLink, type InstanceRuntime } from "./catalog.ts";
import { checkObject, extensionProps, syncViolations, withRetry } from "./objects.ts";
import { checkLinkQuota } from "./quota.ts";
import { OntoExtensions } from "../db/entities.ts";

export type LinkRecord = { id: string; link: string; fromId: string; toId: string; basis: string; evidence: Record<string, unknown>; createdAt: number; createdBy: string };

const OID = /^o[a-z2-7]{20}$/;
const parse = (s: string | null | undefined): Record<string, unknown> => {
  try {
    const v = JSON.parse(s || "{}");
    return v && typeof v === "object" && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
};
export const linkRecordOf = (r: OntoLinkRow): LinkRecord => ({ id: r.id, link: r.link, fromId: r.fromId, toId: r.toId, basis: r.basis, evidence: parse(r.evidence), createdAt: Number(r.createdAt), createdBy: r.createdBy });

export function linkOrFail(cat: Catalog, name: string): CatLink {
  const l = cat.links.get(name);
  if (!l) throw new ApiError(400, msg("没有关系「{name}」"), { params: { name: String(name).slice(0, 120) }, code: "unknown_link" });
  return l;
}

const CARDINALITY_LABEL: Record<string, string> = {
  one_to_one: msg("一对一"),
  one_to_many: msg("一对多"),
  many_to_one: msg("多对一"),
  many_to_many: msg("多对多"),
};

/** 端点：已存（native）类型 → 活着的、类型对的对象；live 类型 → 确定性 _oid 的形状 */
async function checkEndpoint(cat: Catalog, workspaceId: string, type: string, oid: string): Promise<void> {
  const t = cat.types.get(type);
  const bad = (): never => {
    throw new ApiError(400, msg("「{id}」不是「{type}」的对象"), { params: { id: String(oid).slice(0, 40), type: t?.def.title || type }, code: "link_endpoint" });
  };
  if (typeof oid !== "string" || !OID.test(oid)) bad();
  if (t?.def.origin !== "native") return;
  const row = await repo(OntoObjects).findOne({ where: { workspaceId, id: oid }, select: { id: true, type: true, deletedAt: true } });
  if (!row || row.type !== type || (row.deletedAt !== null && row.deletedAt !== undefined)) bad();
}

/** 关系变了以后，对两端的已存对象重跑用到这条关系的验证规则 */
async function recheckEnds(ctx: Context, cat: Catalog, l: CatLink, ends: { oid: string; type: string; dir: "out" | "in" }[], t: number): Promise<void> {
  for (const e of ends) {
    const ct = cat.types.get(e.type);
    if (!ct || ct.def.origin !== "native") continue;
    // 只有引用了这条关系的规则才需要重跑
    const uses = cat.rules.some((r) => r.on === e.type && Object.values(r.links).some((x) => x.link === l.name && x.dir === e.dir));
    if (!uses) continue;
    const row = await repo(OntoObjects).findOne({ where: { workspaceId: ctx.workspaceId, id: e.oid } });
    if (!row || (row.deletedAt !== null && row.deletedAt !== undefined)) continue;
    // 场景里的关系：带上该场景的扩展值（场景规则可能用到）
    const scenario = cat.scenarios.get(l.ontologyId) ?? null;
    const ext = extensionProps(cat, scenario, ct.name);
    const extRow = scenario && ext.length ? await repo(OntoExtensions).findOne({ where: { workspaceId: ctx.workspaceId, ontologyId: scenario.id, objectId: e.oid } }) : null;
    const value = { ...parse(row.value), ...parse(extRow?.value), _oid: row.id, _key: row.key, _type: row.type, _origin: row.origin, _version: Number(row.version), _createdAt: Number(row.createdAt), _updatedAt: Number(row.updatedAt) };
    const check = await checkObject(cat, ctx.workspaceId, e.type, value, value, scenario?.id ?? null);
    const hit = check.errors[0];
    if (hit) throw new ApiError(400, hit.message, { ...(hit.params ? { params: hit.params } : {}), code: "constraint_violation", details: { constraint: hit.name, kind: hit.kind, objectId: e.oid } });
    await syncViolations(ctx.workspaceId, ct.ontologyId, e.oid, check.warnings, check.checked, t);
  }
}

/** 建一条关系（人工）；同一对已经有了就返回它 */
export async function link(
  ctx: Context,
  rt: InstanceRuntime,
  name: string,
  fromId: string,
  toId: string,
  o: { basis?: "manual"; evidence?: Record<string, unknown> } = {},
): Promise<LinkRecord> {
  const cat = catalogOf(rt);
  const l = linkOrFail(cat, name);
  if (l.def.basis !== "manual") throw new ApiError(400, msg("关系「{name}」由外键或 ID 映射得出，不能手动关联"), { params: { name: l.def.title || l.name }, code: "link_not_manual" });
  await checkEndpoint(cat, ctx.workspaceId, l.from, fromId);
  await checkEndpoint(cat, ctx.workspaceId, l.to, toId);
  const evidence = JSON.stringify(o.evidence ?? {});
  if (evidence.length > 4000) throw new ApiError(400, msg("关系的依据太长"), { code: "invalid_value" });
  const t = now();
  const userId = ctx.userId || "";
  let created = false;
  const rec = await withRetry(() =>
    tx(
      async () => {
        const ws = ctx.workspaceId;
        const existing = await repo(OntoLinks).findOne({ where: { workspaceId: ws, link: l.name, fromId, toId } });
        if (existing && (existing.deletedAt === null || existing.deletedAt === undefined)) return linkRecordOf(existing);
        const c = l.def.cardinality;
        const taken = async (side: "fromId" | "toId", v: string) => (await repo(OntoLinks).count({ where: { workspaceId: ws, link: l.name, [side]: v, deletedAt: IsNull() } })) > 0;
        if (((c === "many_to_one" || c === "one_to_one") && (await taken("fromId", fromId))) || ((c === "one_to_many" || c === "one_to_one") && (await taken("toId", toId))))
          throw new ApiError(409, msg("关系「{name}」是{cardinality}：这一端已经关联了别的对象，先解除再关联"), { params: { name: l.def.title || l.name, cardinality: CARDINALITY_LABEL[c] }, code: "cardinality", details: { link: l.name, cardinality: c } });
        let row: OntoLinkRow;
        if (existing) {
          await repo(OntoLinks).update({ id: existing.id }, { deletedAt: null, basis: "manual", evidence, createdAt: t, createdBy: userId });
          row = { ...existing, deletedAt: null, basis: "manual", evidence, createdAt: t, createdBy: userId };
        } else {
          await checkLinkQuota(ws);
          row = { id: newId("ol"), workspaceId: ws, ontologyId: l.ontologyId, link: l.name, fromId, toId, basis: "manual", evidence, createdAt: t, createdBy: userId, deletedAt: null };
          await repo(OntoLinks).insert(row);
        }
        await recheckEnds(ctx, cat, l, [{ oid: fromId, type: l.from, dir: "out" }, { oid: toId, type: l.to, dir: "in" }], t);
        created = true;
        return linkRecordOf(row);
      },
      { serializable: true },
    ),
  );
  if (created) await audit(ctx, "ontology.link.insert", rec.id, { link: l.name, fromId, toId });
  return rec;
}

/** 解除一条关系（软删）；不存在或已解除返回 false */
export async function unlink(ctx: Context, rt: InstanceRuntime, linkId: string): Promise<boolean> {
  const cat = catalogOf(rt);
  const t = now();
  let row: OntoLinkRow | null = null;
  const done = await withRetry(() =>
    tx(
      async () => {
        row = await repo(OntoLinks).findOne({ where: { workspaceId: ctx.workspaceId, id: linkId } });
        if (!row || (row.deletedAt !== null && row.deletedAt !== undefined)) return false;
        const l = cat.links.get(row.link);
        if (l?.def.required) {
          const n = await repo(OntoLinks).count({ where: { workspaceId: ctx.workspaceId, link: row.link, fromId: row.fromId, deletedAt: IsNull() } });
          if (n <= 1) throw new ApiError(400, msg("「{name}」是必填关系，至少要保留一条"), { params: { name: l.def.title || l.name }, code: "link_required" });
        }
        await repo(OntoLinks).update({ id: row.id }, { deletedAt: t });
        if (l) await recheckEnds(ctx, cat, l, [{ oid: row.fromId, type: l.from, dir: "out" }, { oid: row.toId, type: l.to, dir: "in" }], t);
        return true;
      },
      { serializable: true },
    ),
  );
  if (done) {
    const r = row as OntoLinkRow | null;
    await audit(ctx, "ontology.link.delete", linkId, { link: r?.link, fromId: r?.fromId, toId: r?.toId });
  }
  return done;
}

/** 一个对象的全部活着的关系（两个方向） */
export async function linksOf(ctx: Context, oid: string, o: { link?: string } = {}): Promise<LinkRecord[]> {
  const base = { workspaceId: ctx.workspaceId, deletedAt: IsNull(), ...(o.link ? { link: o.link } : {}) };
  const rows = await repo(OntoLinks).find({ where: [{ ...base, fromId: oid }, { ...base, toId: oid }], order: { createdAt: "ASC", id: "ASC" } });
  return rows.map(linkRecordOf);
}

/** 沿一条关系批量取对端 id：out = 从 from 找 to，in = 从 to 找 from（只看活着的关系） */
export async function linkedIds(ctx: Context, linkName: string, ids: string[], dir: "out" | "in" = "out"): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  const [near, far] = dir === "out" ? (["fromId", "toId"] as const) : (["toId", "fromId"] as const);
  const uniq = [...new Set(ids)];
  for (let i = 0; i < uniq.length; i += 500) {
    const rows = await repo(OntoLinks).find({ where: { workspaceId: ctx.workspaceId, link: linkName, [near]: In(uniq.slice(i, i + 500)), deletedAt: IsNull() }, order: { createdAt: "ASC", id: "ASC" } });
    for (const r of rows) out.set(r[near], [...(out.get(r[near]) ?? []), r[far]]);
  }
  return out;
}
