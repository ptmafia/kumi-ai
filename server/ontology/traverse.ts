// 关系遍历（设计 §1.8「关系遍历」；计划 M1-6）：live 一跳、stored（P0 只有团队维护的类型）SQL。
// - 外键关系（foreign_key）出方向：目标主键 = foreignKey.to，值取自本条记录的 foreignKey.from → 直接算出目标 _oid，不用取目标对象；
//   需要目标的属性时再按键批量取（live：主键下推 + 内存按 _oid 匹配；每步 ≤ 50 个）。
// - 手动关联（manual）：先查 onto_links（两个方向都行，端点可以是 live 对象的确定性 _oid），再按 id 取对端。
// - 外键的反方向（从活动找每日花费）live 不支持：要按目标键反查来源，P0 不做。
import { ApiError, type Context } from "../store";
import { msg } from "../../shared/i18n/index.ts";
import { keyOf, objectId } from "../../shared/ontology/ids.ts";
import { linkedIds } from "./links.ts";
import { fetchLive, PUSHDOWN_VALUES_MAX, type LiveSourceError } from "./live.ts";
import { queryObjects } from "./objects.ts";
import type { OntologyRuntime, RuntimeLink, RuntimeType } from "./runtime.ts";

/** live 每步最多取这么多个对端 */
export const LIVE_STEP_MAX = 50;
/** 只为取标题 / 属性值的一批（指标按对象分组，分组上限 500）：一次带 in 键取回，最多这么多个 */
export const LIVE_LOOKUP_MAX = 500;

export function linkOrFail(rt: OntologyRuntime, name: string): RuntimeLink {
  const l = rt.links.get(name);
  if (!l) throw new ApiError(400, msg("没有关系「{name}」"), { params: { name: String(name).slice(0, 80) }, code: "unknown_link" });
  return l;
}

/** 外键关系：从 from 一侧的一条记录算出目标 _oid（键缺值返回 null） */
export function foreignKeyTarget(workspaceId: string, rt: OntologyRuntime, l: RuntimeLink, row: Record<string, unknown>): string | null {
  const fk = l.foreignKey;
  const target = rt.types.get(l.toType);
  if (!fk || !target) return null;
  const value: Record<string, unknown> = {};
  fk.to.forEach((k, i) => (value[k] = row[fk.from[i]]));
  const key = keyOf(target, value);
  return key === null ? null : objectId(workspaceId, target.name, key);
}

/** 外键目标的主键值（按 foreignKey 的顺序从记录里取） */
export function foreignKeyValues(l: RuntimeLink, row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  l.foreignKey?.to.forEach((k, i) => (out[k] = row[l.foreignKey!.from[i]]));
  return out;
}

export type FetchedObjects = { objects: Map<string, Record<string, unknown>>; truncated: boolean; mode: "live" | "stored"; fetchedAt?: number; errors?: LiveSourceError[]; platforms?: string[] };

/**
 * 按 _oid 取一批对象。stored（团队维护）：SQL；live：有主键值（keys）时按主键下推，没有就取一页在内存里按 _oid 匹配。
 * live 默认每次最多 LIVE_STEP_MAX 个；max 放宽上限（指标分组取标题用 LIVE_LOOKUP_MAX，一次带 in 键取回）。取不到的 id 不出现在结果里。
 */
export async function objectsByIds(
  ctx: Context,
  rt: OntologyRuntime,
  type: string,
  ids: string[],
  o: { keys?: Record<string, unknown>[]; signal?: AbortSignal; limit?: number; max?: number } = {},
): Promise<FetchedObjects> {
  const t = rt.types.get(type);
  if (!t) throw new ApiError(400, msg("没有对象类型「{type}」"), { params: { type }, code: "unknown_type" });
  const want = [...new Set(ids)];
  const objects = new Map<string, Record<string, unknown>>();
  if (!want.length) return { objects, truncated: false, mode: t.origin === "native" ? "stored" : "live" };
  if (t.origin === "native") {
    for (let i = 0; i < want.length; i += 100) {
      const { rows } = await queryObjects(ctx, rt, type, { where: { _oid: { in: want.slice(i, i + 100) } }, limit: 200 });
      for (const r of rows) objects.set(r._oid, r);
    }
    return { objects, truncated: false, mode: "stored" };
  }
  const cap = Math.min(o.max ?? LIVE_STEP_MAX, LIVE_LOOKUP_MAX);
  const limit = Math.min(o.limit ?? cap, cap);
  const truncatedIds = want.length > limit;
  const slice = new Set(want.slice(0, limit));
  // 主键下推：每个主键属性取 in（组合主键各自 in，再按 _oid 精确匹配）；调用方没给键时用最近取到过的（resolve_entity 刚取过的商品）
  if (!o.keys?.length) {
    const { keysOfOids } = await import("./live.ts");
    const known = keysOfOids(ctx.workspaceId, type, [...slice]);
    if (known) o = { ...o, keys: known };
  }
  const whereOf = (keys: Record<string, unknown>[] | undefined) => {
    const where: Record<string, unknown> = {};
    if (keys?.length)
      for (const k of t.primaryKey) {
        const vals = [...new Set(keys.map((x) => x[k]).filter((v) => v !== undefined && v !== null && v !== ""))];
        if (vals.length) where[k] = { in: vals.slice(0, 500) };
      }
    return where;
  };
  // 一次下推最多 PUSHDOWN_VALUES_MAX 个值，多了不下推、整个来源翻一遍（实时上限 1,000 条）：账户活动多时排在后面的老活动取不到名字
  // （3008 真实例：仍在花钱的 2023 年活动显示成「未命名广告活动（尾号 260009）」）。主键都能下推的来源按键分批取，其余来源照旧一次取
  const keys = o.keys?.length ? [...new Map(o.keys.map((k) => [JSON.stringify(t.primaryKey.map((p) => k[p] ?? null)), k])).values()] : [];
  const pushable = (t.sources ?? []).filter((s) => t.primaryKey.every((p) => { const m = s.map[p]; return (!!m && typeof m === "object" && "const" in m) || (s.filters ?? []).some((f) => f.property === p && !f.lookup && f.ops.includes("in")); }));
  const batched = keys.length > PUSHDOWN_VALUES_MAX && pushable.length ? pushable.map((s) => s.id) : [];
  const rest = (t.sources ?? []).filter((s) => !batched.includes(s.id)).map((s) => s.id);
  const calls: { where: Record<string, unknown>; sources?: string[] }[] = batched.length
    ? [
        ...Array.from({ length: Math.ceil(keys.length / PUSHDOWN_VALUES_MAX) }, (_, i) => ({ where: whereOf(keys.slice(i * PUSHDOWN_VALUES_MAX, (i + 1) * PUSHDOWN_VALUES_MAX)), sources: batched })),
        ...(rest.length ? [{ where: whereOf(o.keys), sources: rest }] : []),
      ]
    : [{ where: whereOf(o.keys) }];
  const errors: LiveSourceError[] = [];
  const platforms = new Set<string>();
  let truncated = false;
  let fetchedAt: number | undefined;
  for (const c of calls) {
    try {
      const r = await fetchLive(ctx, rt, type, { where: c.where, signal: o.signal, ...(c.sources ? { sources: c.sources } : {}) });
      for (const row of r.rows) if (slice.has(row._oid)) objects.set(row._oid, row);
      truncated ||= r.truncated;
      fetchedAt = Math.min(fetchedAt ?? r.fetchedAt, r.fetchedAt);
      for (const s of r.sources) if (s.error) errors.push(s.error);
      for (const p of r.platforms) platforms.add(p);
    } catch (e) {
      if (!(e instanceof ApiError)) throw e;
      return { objects, truncated: true, mode: "live", errors: [...errors, { code: "platform_error", message: e.source, params: e.params, status: e.status }] };
    }
  }
  return { objects, truncated: truncatedIds || (truncated && objects.size < slice.size), mode: "live", fetchedAt, errors, platforms: [...platforms] };
}

/** 沿一条关系走一跳：from 一侧的对象（_oid + 值）→ 对端 _oid 列表。dir = out：从 from 走到 to；in：反过来 */
export async function followIds(ctx: Context, rt: OntologyRuntime, l: RuntimeLink, rows: Record<string, unknown>[], dir: "out" | "in"): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (l.basis === "foreign_key") {
    if (dir === "in") throw new ApiError(400, msg("实时查询不能沿外键「{name}」反向查（从{title}找回来）"), { params: { name: l.title || l.name, title: l.inverseTitle || l.name }, code: "fk_reverse" });
    for (const r of rows) {
      const t = foreignKeyTarget(ctx.workspaceId, rt, l, r);
      if (t) out.set(String(r._oid), [t]);
    }
    return out;
  }
  if (l.basis !== "manual") return out; // id_rule：P0 只起草，不执行
  const ids = rows.map((r) => String(r._oid));
  return linkedIds(ctx, l.name, ids, dir);
}

/** 一跳遍历（query_objects 的 include 用）：对端对象按 from 对象分组 */
export async function traverse(
  ctx: Context,
  rt: OntologyRuntime,
  linkName: string,
  rows: Record<string, unknown>[],
  o: { from: string; signal?: AbortSignal; limit?: number },
): Promise<{ peers: Map<string, Record<string, unknown>[]>; peerType: RuntimeType; truncated: boolean; mode: "live" | "stored"; errors?: LiveSourceError[] }> {
  const l = linkOrFail(rt, linkName);
  const dir = l.fromType === o.from ? "out" : l.toType === o.from ? "in" : null;
  if (!dir) throw new ApiError(400, msg("关系「{name}」连不到「{type}」"), { params: { name: l.title || l.name, type: o.from }, code: "link_type" });
  const peerTypeName = dir === "out" ? l.toType : l.fromType;
  const peerType = rt.types.get(peerTypeName)!;
  const ids = await followIds(ctx, rt, l, rows, dir);
  const all = [...new Set([...ids.values()].flat())];
  const keys = l.basis === "foreign_key" ? rows.map((r) => foreignKeyValues(l, r)) : undefined;
  const got = await objectsByIds(ctx, rt, peerTypeName, all, { keys, signal: o.signal, limit: o.limit });
  const peers = new Map<string, Record<string, unknown>[]>();
  for (const [from, list] of ids) peers.set(from, list.map((id) => got.objects.get(id)).filter((x): x is Record<string, unknown> => !!x));
  return { peers, peerType, truncated: got.truncated, mode: got.mode, ...(got.errors?.length ? { errors: got.errors } : {}) };
}

/** 一跳关系两头都是团队维护类型时，最多扫这么多条（与指标的已存扫描同一上限） */
const PEER_SCAN_MAX = 50_000;

/**
 * 一跳关系的「对端对象」（只算真的存在的：外键指向的对象不在对端类型里 = 没关联上）。度量的筛选（exists(link.r)）、分群的一跳聚合共用。
 * - 外键出方向：按键算出对端 _oid，再取对象确认存在；
 * - 外键反方向：对端（外键所在的类型）要是团队维护的，扫它的已存对象按键分组（最多 50,000 条）；来源类型不支持，报错；
 * - 手动关联：查 onto_links，再取对象（软删的不算）。
 */
export async function peerRecords(
  ctx: Context,
  rt: OntologyRuntime,
  l: RuntimeLink,
  rows: Record<string, unknown>[],
  dir: "out" | "in",
  o: { signal?: AbortSignal } = {},
): Promise<{ peers: Map<string, Record<string, unknown>[]>; truncated: boolean }> {
  const peers = new Map<string, Record<string, unknown>[]>();
  if (!rows.length) return { peers, truncated: false };
  if (l.basis === "foreign_key" && dir === "in") {
    const from = rt.types.get(l.fromType);
    if (!from || from.origin !== "native")
      throw new ApiError(400, msg("实时查询不能沿外键「{name}」反向查（从{title}找回来）"), { params: { name: l.title || l.name, title: l.inverseTitle || l.name }, code: "fk_reverse" });
    const want = new Set(rows.map((r) => String(r._oid)));
    const { scanRaw } = await import("../engine/tables/query.ts");
    const { storedTarget } = await import("./objects.ts");
    let n = 0;
    let truncated = false;
    for await (const r of scanRaw(storedTarget(ctx, rt, from.name), {}, PEER_SCAN_MAX + 1)) {
      if (++n > PEER_SCAN_MAX) {
        truncated = true;
        break;
      }
      const target = foreignKeyTarget(ctx.workspaceId, rt, l, r as Record<string, unknown>);
      if (!target || !want.has(target)) continue;
      const list = peers.get(target) ?? [];
      list.push(r as Record<string, unknown>);
      peers.set(target, list);
    }
    return { peers, truncated };
  }
  const ids = await followIds(ctx, rt, l, rows, dir);
  const peerType = dir === "out" ? l.toType : l.fromType;
  const all = [...new Set([...ids.values()].flat())];
  const keys = l.basis === "foreign_key" ? rows.map((r) => foreignKeyValues(l, r)) : undefined;
  const got = await objectsByIds(ctx, rt, peerType, all, { keys, signal: o.signal, limit: rt.types.get(peerType)?.origin === "native" ? all.length : LIVE_STEP_MAX });
  for (const [from, list] of ids) peers.set(from, list.map((id) => got.objects.get(id)).filter((x): x is Record<string, unknown> => !!x));
  return { peers, truncated: got.truncated };
}
