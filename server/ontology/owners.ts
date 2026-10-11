// 负责人（P1 设计 §2.2；计划 N2、§A.2）：每个对象都有负责人——「这个对象归谁管，提醒发给他」。
// 取值顺序（ownerOf）：单个对象的手动指定（onto_owners）→ 类型自己的成员属性（owner.property）→ 沿关系继承（owner.from，
//   只走一跳、只走多对一；对端的负责人只看它的手动指定、属性、规则，不再往下继承）→ 按规则（第一个命中的）→ 没有负责人。
// - 手动指定按 _oid 存：_oid 是确定性的，类型从实时改成落盘后照样对得上；团队维护的类型负责人看属性时，改负责人直接改那个属性
//   （只有一个事实源，编辑表单和抽屉看到的一样）。
// - 改负责人（setOwner）：能编辑本体的人随便改；成员只能改自己负责的，或者把没人负责的认领给自己。记审计 ontology.owner.set。
// - 负责人规则：「日本市场的活动都归 Yuki 管」→ 构建助手提一条 kind: owner 的变更（只追加规则 = 确认即生效），
//   确认卡用 previewOwnerChange 列出会变成谁负责的对象；规则里的成员可以写名字或邮箱，保存前换成成员 id（resolveOwnerUsers）。
// - 成员离开工作空间：手动指定与属性都保留原值，显示「（已离开）」（memberNames 的 left）；自动规则那一半由 N5 注册 onMemberRemoved 的钩子。
// - scopeFilter：见 scope.ts（P1 恒为 null）。
import { In, IsNull } from "typeorm";
import { repo } from "../db/data-source.ts";
import { Memberships, OntoObjects, OntoOwners, Users } from "../db/entities.ts";
import { ApiError, audit, fail, id as newId, now, type Context } from "../store";
import { msg } from "../../shared/i18n/index.ts";
import { keyOf, objectId } from "../../shared/ontology/ids.ts";
import { ruleMatches } from "../../shared/ontology/grouping.ts";
import { OWNER_FROM, type ChangeOp, type ObjectTypeDef, type OwnerDef } from "../../shared/ontology/types.ts";
import { scanRaw } from "../engine/tables/query.ts";
import { catalogOf, loadInstanceRuntime, type CatType, type InstanceRuntime } from "./catalog.ts";
import { getOntology } from "./defs.ts";
import { linkedIds } from "./links.ts";
import { fetchLive, LIVE_MAX_ROWS } from "./live.ts";
import { getObject, storedTarget, typeOrFail, updateObject } from "./objects.ts";
import { ownerCondMatch, ownerIsVirtual, type OwnerCond } from "./owner-sql.ts";
import { loadRuntime, type OntologyRuntime } from "./runtime.ts";
import { recordOf } from "./target.ts";

export { scopeFilter, scopedWhere } from "./scope.ts";

type AnyRuntime = InstanceRuntime | OntologyRuntime;
type Row = Record<string, unknown>;

/** 负责人从哪来：手动指定、属性、按姓名对应成员、跟着关系那一端、规则（rule 是规则序号） */
export type OwnerVia = "manual" | "property" | "name" | "from" | "rule";
export type OwnerInfo = { userId: string | null; via: OwnerVia | null; rule?: number };

const NONE: OwnerInfo = { userId: null, via: null };
const asUser = (ctx: Context): Context => ({ ...ctx, trusted: false });
const isOntologyRuntime = (rt: AnyRuntime): rt is OntologyRuntime => (rt as OntologyRuntime).types instanceof Map;

function catType(rt: AnyRuntime, type: string): CatType {
  return typeOrFail(catalogOf(rt), type);
}

/** 手动指定：oid → 成员 id（一次 IN 查询，500 个一批） */
async function manualOf(workspaceId: string, oids: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const uniq = [...new Set(oids)];
  for (let i = 0; i < uniq.length; i += 500) {
    const rows = await repo(OntoOwners).find({ where: { workspaceId, objectId: In(uniq.slice(i, i + 500)) }, select: { objectId: true, userId: true } });
    for (const r of rows) out.set(r.objectId, r.userId);
  }
  return out;
}

const userOf = (v: unknown): string | null => (typeof v === "string" && v ? v : null);

const normName = (s: string) => s.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();

/** 工作空间成员的姓名、邮箱 → 成员 id（重名的不收：对不上比对错强）。按姓名对应成员（owner.byName）用 */
export type MemberDirectory = { find: (value: unknown) => string | null };
export async function memberDirectory(workspaceId: string): Promise<MemberDirectory> {
  const ms = await repo(Memberships).find({ where: { workspaceId }, select: { userId: true } });
  const users = ms.length ? await repo(Users).find({ where: { id: In(ms.map((m) => m.userId)) }, select: { id: true, name: true, email: true } }) : [];
  const by = new Map<string, string | null>();
  const put = (k: string | null | undefined, id: string) => {
    if (!k?.trim()) return;
    const n = normName(k);
    by.set(n, by.has(n) && by.get(n) !== id ? null : id);
  };
  for (const u of users) {
    put(u.name, u.id);
    put(u.email, u.id);
  }
  return { find: (v) => (typeof v === "string" && v.trim() ? (by.get(normName(v)) ?? null) : null) };
}

/**
 * 一批对象的负责人与出处。rows 要带 _oid 和属性（规则、外键继承要用）。def 给了时按它算（确认卡预览改之前 / 改之后），
 * hop = false 时不沿关系继承（继承来的对端只算一跳）。类型没配负责人时全部是 null。
 */
export async function ownersWithSource(ctx: Context, rt: AnyRuntime, type: string, rows: Row[], o: { def?: ObjectTypeDef; hop?: boolean } = {}): Promise<Map<string, OwnerInfo>> {
  const ct = catType(rt, type);
  const def = o.def ?? ct.def;
  const out = new Map<string, OwnerInfo>();
  const owner = def.owner;
  const oids = rows.map((r) => String(r._oid));
  if (!owner) {
    for (const id of oids) out.set(id, NONE);
    return out;
  }
  const manual = await manualOf(ctx.workspaceId, oids);
  const dir = owner.byName ? await memberDirectory(ctx.workspaceId) : null;
  const pending: Row[] = [];
  for (const r of rows) {
    const id = String(r._oid);
    const m = manual.get(id);
    const p = owner.property ? userOf(r[owner.property]) : null;
    const n = dir ? dir.find(r[owner.byName!]) : null;
    if (m) out.set(id, { userId: m, via: "manual" });
    else if (p) out.set(id, { userId: p, via: "property" });
    else if (n) out.set(id, { userId: n, via: "name" });
    else pending.push(r);
  }
  const inherited = owner.from && o.hop !== false && pending.length ? await inheritFrom(ctx, rt, ct, owner.from, pending) : new Map<string, string>();
  for (const r of pending) {
    const id = String(r._oid);
    const f = inherited.get(id);
    if (f) {
      out.set(id, { userId: f, via: "from" });
      continue;
    }
    const i = (owner.rules ?? []).findIndex((rule) => ruleMatches(rule, r));
    out.set(id, i >= 0 ? { userId: owner.rules![i].user, via: "rule", rule: i } : NONE);
  }
  return out;
}

/** 一批对象的负责人（成员 id，没有为 null）。计划 §A.2 的 ownerOf */
export async function ownerOf(ctx: Context, rt: AnyRuntime, type: string, rows: Row[]): Promise<Map<string, string | null>> {
  const m = await ownersWithSource(ctx, rt, type, rows);
  return new Map([...m].map(([k, v]) => [k, v.userId]));
}

/** 实时取数要完整的运行时（只有对象目录时按对端所在的本体装一个；看不到就算了） */
async function liveRuntime(ctx: Context, rt: AnyRuntime, ontologyId: string): Promise<OntologyRuntime | null> {
  if (isOntologyRuntime(rt)) return rt;
  try {
    return await loadRuntime(asUser(ctx), { ids: [ontologyId] });
  } catch {
    return null;
  }
}

/** 沿关系继承：每个对象对过去的那一个对象 → 它的负责人（只算它自己的手动指定、属性、规则） */
async function inheritFrom(ctx: Context, rt: AnyRuntime, ct: CatType, from: string, rows: Row[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const name = OWNER_FROM.exec(from)?.[1];
  const cat = catalogOf(rt);
  const l = [...cat.links.values()].find((x) => (x.name === name || x.def.name === name) && (x.from === ct.name || x.to === ct.name));
  if (!l) return out;
  const card = l.def.cardinality;
  const dirOut = l.from === ct.name && (card === "many_to_one" || card === "one_to_one");
  const dirIn = l.to === ct.name && (card === "one_to_many" || card === "one_to_one");
  if (!dirOut && !dirIn) return out;
  const peer = cat.types.get(dirOut ? l.to : l.from);
  if (!peer?.def.owner) return out;
  const peerOf = new Map<string, string>();
  if (l.def.basis === "foreign_key" && l.def.foreignKey) {
    if (!dirOut) return out;
    const fk = l.def.foreignKey;
    for (const r of rows) {
      const key = keyOf(peer.def, Object.fromEntries(fk.to.map((p, i) => [p, r[fk.from[i]]])));
      if (key !== null) peerOf.set(String(r._oid), objectId(ctx.workspaceId, peer.name, key));
    }
  } else {
    const ids = await linkedIds(ctx, l.name, rows.map((r) => String(r._oid)), dirOut ? "out" : "in");
    for (const [k, v] of ids) if (v[0]) peerOf.set(k, v[0]);
  }
  const want = new Set(peerOf.values());
  if (!want.size) return out;
  const peerRows = new Map<string, Row>();
  if (peer.def.origin === "native") {
    const all = [...want];
    for (let i = 0; i < all.length; i += 500) {
      const found = await repo(OntoObjects).find({ where: { workspaceId: ctx.workspaceId, id: In(all.slice(i, i + 500)), deletedAt: IsNull() } });
      for (const r of found) peerRows.set(r.id, recordOf(peer.def, [], r as never));
    }
  } else {
    // 对端来自集成：实时取一页，按 id 对上（最多一次额外调用）；取不到时只看手动指定
    const ort = await liveRuntime(ctx, rt, peer.ontologyId);
    if (ort?.types.has(peer.name))
      try {
        const r = await fetchLive(asUser(ctx), ort, peer.name, { limit: LIVE_MAX_ROWS, signal: AbortSignal.timeout(30_000) });
        for (const x of r.rows) if (want.has(x._oid)) peerRows.set(x._oid, x);
      } catch (e) {
        if (!(e instanceof ApiError)) throw e;
      }
  }
  const peerList = [...want].map((id) => peerRows.get(id) ?? { _oid: id });
  const owners = await ownersWithSource(ctx, rt, peer.name, peerList, { hop: false });
  for (const [k, p] of peerOf) {
    const u = owners.get(p)?.userId;
    if (u) out.set(k, u);
  }
  return out;
}

/** 把负责人写进行里：owner（类型的 owner 是虚拟属性时）与 _ownerVia（出处，界面写「跟着所属营销活动」用） */
export async function attachOwners(ctx: Context, rt: AnyRuntime, type: string, rows: Row[]): Promise<Map<string, OwnerInfo>> {
  const ct = catType(rt, type);
  if (!ct.def.owner || !rows.length) return new Map();
  const info = await ownersWithSource(ctx, rt, type, rows);
  const virtual = ownerIsVirtual(ct.def);
  for (const r of rows) {
    const i = info.get(String(r._oid)) ?? NONE;
    if (virtual) r.owner = i.userId;
    r._ownerVia = i.via;
  }
  return info;
}

/** 界面用：attachOwners 之后再写上负责人的名字（_ownerName）与是否已离开（_ownerLeft） */
export async function attachOwnersForUi(ctx: Context, rt: AnyRuntime, type: string, rows: Row[]): Promise<void> {
  const info = await attachOwners(ctx, rt, type, rows);
  if (!info.size) return;
  const names = await memberNames(ctx, [...info.values()].map((i) => i.userId));
  for (const r of rows) {
    const id = info.get(String(r._oid))?.userId;
    if (!id) continue;
    const n = names.get(id);
    r._ownerName = n?.name ?? id;
    if (n?.left) r._ownerLeft = true;
  }
}

/** 按负责人条件筛（内存）：先算负责人再筛；行里写上 owner */
export async function filterByOwner<R extends Row>(ctx: Context, rt: AnyRuntime, type: string, rows: R[], conds: OwnerCond[]): Promise<R[]> {
  if (!conds.length) return rows;
  const info = await attachOwners(ctx, rt, type, rows);
  return rows.filter((r) => ownerCondMatch(info.get(String(r._oid))?.userId ?? null, conds));
}

/** 团队维护的类型里负责人符合条件的对象 id（负责人编不成 SQL 时用；最多看 50,000 个） */
export async function ownedOids(ctx: Context, rt: AnyRuntime, type: string, conds: OwnerCond[]): Promise<string[]> {
  const rows: Row[] = [];
  for await (const r of scanRaw(storedTarget(ctx, rt, type), {}, 50_000)) rows.push(r as Row);
  return (await filterByOwner(ctx, rt, type, rows, conds)).map((r) => String(r._oid));
}

// ---------------------------------------------------------------- 成员

export type MemberName = { name: string; left: boolean };

/** 成员 id → 名字；已经不在这个工作空间的标 left（界面写「（已离开）」） */
export async function memberNames(ctx: Context, ids: (string | null | undefined)[]): Promise<Map<string, MemberName>> {
  const uniq = [...new Set(ids.filter((x): x is string => !!x))].slice(0, 1000);
  if (!uniq.length) return new Map();
  const users = await repo(Users).find({ where: { id: In(uniq) }, select: { id: true, name: true, email: true } });
  const members = new Set((await repo(Memberships).find({ where: { workspaceId: ctx.workspaceId, userId: In(uniq) }, select: { userId: true } })).map((m) => m.userId));
  const byId = new Map(users.map((u) => [u.id, u.name || u.email]));
  return new Map(uniq.map((id) => [id, { name: byId.get(id) ?? id, left: !members.has(id) }]));
}

/** 名字的显示：离开的成员加「（已离开）」（给模型看的中文） */
export const ownerNameText = (n: MemberName | undefined, id: string | null): string | null => (id ? `${n?.name ?? id}${n?.left ? "（已离开）" : ""}` : null);

async function isMember(ctx: Context, userId: string): Promise<boolean> {
  return !!(await repo(Memberships).findOne({ where: { workspaceId: ctx.workspaceId, userId }, select: { userId: true } }));
}

/**
 * 规则里写的成员（名字、邮箱或 id）换成成员 id：变更集里 kind: owner 的变更、带负责人的新类型 / 类型修改。
 * 找不到或有重名时返回给模型的拒绝原因（列出成员），否则 null。直接改传进来的变更。
 */
export async function resolveOwnerUsers(ctx: Context, changes: Pick<ChangeOp, "kind" | "value">[]): Promise<string | null> {
  const owners: OwnerDef[] = [];
  for (const c of changes) {
    const v = c.value as (OwnerDef & { owner?: OwnerDef }) | undefined;
    if (!v || typeof v !== "object") continue;
    if (c.kind === "owner") owners.push(v);
    else if (c.kind === "type" && v.owner && typeof v.owner === "object") owners.push(v.owner);
  }
  const rules = owners.flatMap((o) => (Array.isArray(o.rules) ? o.rules : []));
  if (!rules.length) return null;
  const ms = await repo(Memberships).find({ where: { workspaceId: ctx.workspaceId }, select: { userId: true } });
  const users = ms.length ? await repo(Users).find({ where: { id: In(ms.map((m) => m.userId)) }, select: { id: true, name: true, email: true } }) : [];
  const norm = (s: string) => s.trim().toLowerCase();
  const missing: string[] = [];
  for (const r of rules) {
    const want = String(r?.user ?? "");
    // 「归我管」：me / me() / $me / 当前用户 → 提的这个人（真实模型走查 11 严重 8：写 me() 被当成名字退回）
    if (ctx.userId && isMeWord(want)) {
      r.user = ctx.userId;
      continue;
    }
    if (users.some((u) => u.id === want)) continue;
    const hits = users.filter((u) => norm(u.email) === norm(want) || norm(u.name) === norm(want));
    if (hits.length === 1) r.user = hits[0].id;
    else missing.push(want);
  }
  if (!missing.length) return null;
  const list = users.slice(0, 50).map((u) => `${u.name || u.email}（${u.email}）`).join("、");
  return `负责人规则里的「${[...new Set(missing)].join("」「")}」对不上工作空间里的成员（找不到或重名）。user 写成员的名字、邮箱或 id；归用户自己写 "me"。现在的成员：${list}。`;
}

/** 规则里指「我 / 当前用户」的写法 */
const ME_WORDS = new Set(["me", "me()", "$me", "self", "@me", "当前用户", "我", "我自己", "自己"]);
export const isMeWord = (v: string): boolean => ME_WORDS.has(v.trim().toLowerCase());

/**
 * Agent 写的负责人条件里可以用成员名字或邮箱（{ owner: "Yuki" }）：换成成员 id；"me" 与 null 原样。
 * 对不上的抛 400（列出成员，模型照着改）。
 */
export async function ownerWhereByName<W>(ctx: Context, where: W): Promise<W> {
  if (!where || typeof where !== "object" || Array.isArray(where) || !Object.hasOwn(where, "owner")) return where;
  const w = { ...(where as Record<string, unknown>) };
  const fix = async (v: unknown): Promise<unknown> => {
    if (typeof v !== "string" || v === "me" || v === "$me") return v;
    if (isMeWord(v)) return "me";
    // 成员 id（包括已经离开的人：他负责的对象还在）原样用
    if (await repo(Users).findOne({ where: { id: v }, select: { id: true } })) return v;
    const rule = { match: { property: "x" }, user: v };
    const refusal = await resolveOwnerUsers(ctx, [{ kind: "owner", value: { rules: [rule] } }]);
    // i18n-ignore：给模型看的工具错误
    if (refusal) throw new ApiError(400, refusal.replace("负责人规则里的", "负责人条件里的"), { code: "not_member" });
    return rule.user;
  };
  const o = w.owner;
  if (o && typeof o === "object" && !Array.isArray(o)) {
    const next: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(o as Record<string, unknown>)) next[k] = Array.isArray(v) ? await Promise.all(v.map(fix)) : await fix(v);
    w.owner = next;
  } else w.owner = await fix(o);
  return w as W;
}

// ---------------------------------------------------------------- 改负责人

export type SetOwnerInput = { type: string; objectId: string; userId: string | null; ontologyId?: string };

/** 一个对象（团队维护的读库；来自集成的实时取，取不到为 null） */
async function loadRow(ctx: Context, irt: InstanceRuntime, ct: CatType, oid: string): Promise<Row | null> {
  if (ct.def.origin === "native") {
    const r = await getObject(ctx, irt, oid);
    if (!r || r._type !== ct.name) fail(404, "找不到这个对象，可能已被删除", undefined, { code: "object_not_found" });
    return r;
  }
  const ort = await liveRuntime(ctx, irt, ct.ontologyId);
  if (!ort) return null;
  try {
    return (await fetchLive(asUser(ctx), ort, ct.name, { where: { _oid: oid }, limit: LIVE_MAX_ROWS, signal: AbortSignal.timeout(30_000) })).rows[0] ?? null;
  } catch (e) {
    if (e instanceof ApiError) return null;
    throw e;
  }
}

/**
 * 改一个对象的负责人（userId = null：去掉手动指定，回到按属性 / 继承 / 规则算）。
 * 权限：能编辑这个本体的人随便改；成员只能改自己负责的，或者把没人负责的认领给自己；只能查看的人不能改。
 * 团队维护的类型负责人看属性时改的是那个属性。返回改完的负责人。
 */
export async function setOwner(ctx: Context, input: SetOwnerInput): Promise<OwnerInfo & { name: string | null; left: boolean }> {
  const irt = await loadInstanceRuntime(ctx.workspaceId);
  const ct = catType(irt, input.type);
  if (input.ontologyId && input.ontologyId !== ct.ontologyId) fail(400, "「{type}」不在这个本体里", { type: ct.def.title || ct.name }, { code: "unknown_type" });
  await getOntology(ctx, ct.ontologyId, { need: "view" });
  if (!ct.def.owner) fail(400, "「{type}」还没有负责人：先在本体里给它配上", { type: ct.def.title || ct.name }, { code: "no_owner" });
  const oid = input.objectId;
  const me = ctx.userId ?? "";
  const target = input.userId;
  let canEdit = false;
  try {
    await getOntology(ctx, ct.ontologyId, { need: "edit" });
    canEdit = true;
  } catch (e) {
    if (!(e instanceof ApiError)) throw e;
  }
  const row = await loadRow(ctx, irt, ct, oid);
  const manual = (await manualOf(ctx.workspaceId, [oid])).get(oid) ?? null;
  const cur: OwnerInfo = row ? ((await ownersWithSource(ctx, irt, ct.name, [row])).get(oid) ?? NONE) : manual ? { userId: manual, via: "manual" } : NONE;
  if (!canEdit) {
    if (ctx.role === "viewer" || ctx.apiKeyId) fail(403, "只能查看的成员不能改负责人", undefined, { code: "forbidden" });
    if (!row && !manual) fail(409, "现在查不到这个对象的负责人，稍后再试", undefined, { code: "owner_unknown" });
    const mine = cur.userId === me;
    const claim = cur.userId === null && target === me;
    if (!mine && !claim) fail(403, "你只能改自己负责的，或者认领还没人负责的", undefined, { code: "forbidden" });
  }
  if (target !== null && !(await isMember(ctx, target))) fail(400, "这个人不是工作空间的成员", undefined, { code: "not_member" });
  const prop = ct.def.origin === "native" ? ct.def.owner.property : undefined;
  const t = now();
  if (prop) {
    // 团队维护的类型看属性：直接改属性（编辑表单看到的就是它）；手动指定不再用
    await updateObject({ ...ctx, trusted: false }, irt, oid, { [prop]: target });
    if (manual) await repo(OntoOwners).delete({ workspaceId: ctx.workspaceId, objectId: oid });
  } else if (target === null) {
    if (manual) await repo(OntoOwners).delete({ workspaceId: ctx.workspaceId, objectId: oid });
  } else if (manual) await repo(OntoOwners).update({ workspaceId: ctx.workspaceId, objectId: oid }, { userId: target, by: me, at: t });
  else await repo(OntoOwners).insert({ id: newId("oown"), workspaceId: ctx.workspaceId, ontologyId: ct.ontologyId, objectId: oid, userId: target, by: me, at: t });
  await audit(ctx, "ontology.owner.set", oid, { type: ct.name, ontologyId: ct.ontologyId, from: cur.userId, to: target, ...(prop ? { property: prop } : {}) });
  const after = row ? ((await ownersWithSource(ctx, irt, ct.name, [prop ? { ...row, [prop]: target } : row])).get(oid) ?? NONE) : target ? { userId: target, via: "manual" as const } : NONE;
  const n = after.userId ? (await memberNames(ctx, [after.userId])).get(after.userId) : undefined;
  return { ...after, name: n?.name ?? null, left: !!n?.left };
}

// ---------------------------------------------------------------- 负责人规则：预览与确认

export type OwnerChangePreview = {
  /** 看了多少个对象（来自集成的最多 1,000 个，团队维护的最多 1,000 个） */
  total: number;
  truncated: boolean;
  /** 负责人会变的对象（前 20 个）与总数 */
  changed: { oid: string; title: string; before: string | null; after: string | null }[];
  changedCount: number;
  /** 新加的规则：序号 → 会归给它的对象数与前几个标题 */
  rules: { index: number; count: number; sample: string[] }[];
  /** 规则命中、但已经有更靠前的负责人（手动指定、属性、跟着关系）的对象数 */
  kept: number;
  /** 改完以后会归给谁：每位成员负责几个（多的在前），没有负责人的几个与前几个标题（真实模型走查 11 严重 8） */
  assign: { userId: string; count: number }[];
  none: number;
  noneSample: string[];
  /** 按姓名对应成员（owner.byName）时对不上成员的值（重名也算）与各有几个对象 */
  unmatched?: { value: string; count: number }[];
};

const titleOf = (t: ObjectTypeDef, r: Row) => {
  const v = r[t.titleProperty];
  return v === null || v === undefined || v === "" ? String(r._key ?? r._oid ?? "") : String(v);
};

/**
 * 预览一个类型的负责人改成 after 后谁会变（确认卡、previewOwnerRule 用）。rt 是按草稿装的运行时（类型要在里面）。
 * 取不到对象（来源没连接等）照 ApiError 抛出，调用方写原因。
 */
export async function previewOwnerChange(ctx: Context, rt: OntologyRuntime, type: string, before: OwnerDef | undefined, after: OwnerDef | undefined, o: { signal?: AbortSignal } = {}): Promise<OwnerChangePreview> {
  const ct = catType(rt, type);
  let rows: Row[];
  let truncated = false;
  if (ct.def.origin === "source") {
    const r = await fetchLive(asUser(ctx), rt, ct.name, { limit: LIVE_MAX_ROWS, signal: o.signal });
    rows = r.rows;
    truncated = r.truncated;
  } else {
    rows = [];
    for await (const r of scanRaw(storedTarget(ctx, rt, ct.name), {}, 1001)) rows.push(r as Row);
    truncated = rows.length > 1000;
    rows = rows.slice(0, 1000);
  }
  const was = await ownersWithSource(ctx, rt, ct.name, rows, { def: { ...ct.def, owner: before } });
  const now_ = await ownersWithSource(ctx, rt, ct.name, rows, { def: { ...ct.def, owner: after } });
  const changed = rows.filter((r) => (was.get(String(r._oid))?.userId ?? null) !== (now_.get(String(r._oid))?.userId ?? null));
  const firstNew = before?.rules?.length ?? 0;
  const rules: OwnerChangePreview["rules"] = [];
  (after?.rules ?? []).forEach((rule, index) => {
    if (index < firstNew) return;
    const got = rows.filter((r) => {
      const i = now_.get(String(r._oid));
      return i?.via === "rule" && i.rule === index;
    });
    rules.push({ index, count: got.length, sample: got.slice(0, 5).map((r) => titleOf(ct.def, r)) });
  });
  const kept = (after?.rules ?? []).slice(firstNew).length ? rows.filter((r) => (after!.rules ?? []).slice(firstNew).some((rule) => ruleMatches(rule, r)) && now_.get(String(r._oid))?.via !== "rule").length : 0;
  const per = new Map<string, number>();
  const nobody: Row[] = [];
  for (const r of rows) {
    const u = now_.get(String(r._oid))?.userId ?? null;
    if (u) per.set(u, (per.get(u) ?? 0) + 1);
    else nobody.push(r);
  }
  let unmatched: OwnerChangePreview["unmatched"];
  if (after?.byName) {
    const dir = await memberDirectory(ctx.workspaceId);
    const miss = new Map<string, number>();
    for (const r of rows) {
      const v = r[after.byName];
      if (typeof v !== "string" || !v.trim() || dir.find(v)) continue;
      miss.set(v.trim(), (miss.get(v.trim()) ?? 0) + 1);
    }
    unmatched = [...miss].map(([value, count]) => ({ value, count })).sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));
  }
  return {
    total: rows.length,
    truncated,
    changed: changed.slice(0, 20).map((r) => ({ oid: String(r._oid), title: titleOf(ct.def, r), before: was.get(String(r._oid))?.userId ?? null, after: now_.get(String(r._oid))?.userId ?? null })),
    changedCount: changed.length,
    rules,
    kept,
    assign: [...per].map(([userId, count]) => ({ userId, count })).sort((a, b) => b.count - a.count),
    none: nobody.length,
    noneSample: nobody.slice(0, 5).map((r) => titleOf(ct.def, r)),
    ...(unmatched ? { unmatched } : {}),
  };
}

export type OwnerRuleInput = { type: string; match: { property: string; prefix?: string; regex?: string; where?: string }; user: string; ontology?: string };

/** 按已发布定义预览一条新的负责人规则（追加在已有规则后面）：会归给谁、多少个、哪些因为已有负责人不变 */
export async function previewOwnerRule(ctx: Context, input: OwnerRuleInput): Promise<OwnerChangePreview & { rule: { match: OwnerRuleInput["match"]; user: string } }> {
  const irt = await loadInstanceRuntime(ctx.workspaceId);
  const ct = catType(irt, input.type);
  const rt = await loadRuntime(asUser(ctx), { ids: [input.ontology ?? ct.ontologyId] });
  const rule = { match: input.match, user: input.user };
  const refusal = await resolveOwnerUsers(ctx, [{ kind: "owner", value: { rules: [rule] } }]);
  if (refusal) fail(400, "找不到成员「{user}」", { user: input.user.slice(0, 60) }, { code: "not_member" });
  const before = ct.def.owner;
  return { ...(await previewOwnerChange(ctx, rt, ct.name, before, { ...(before ?? {}), rules: [...(before?.rules ?? []), rule] })), rule };
}

/** 确认一条负责人规则：作为 kind: owner 的变更写进草稿（只追加 = 确认即生效，能发布的人直接自动应用） */
export async function confirmOwnerRule(ctx: Context, input: OwnerRuleInput, meta: { via: "assistant" | "agent"; sessionId?: string } = { via: "assistant" }) {
  const irt = await loadInstanceRuntime(ctx.workspaceId);
  const ct = catType(irt, input.type);
  const { getOntology: get, ontologyData } = await import("./defs.ts");
  const a = await get(ctx, input.ontology ?? ct.ontologyId, { need: "edit" });
  const draftType = ontologyData(a).draft.types.find((t) => t.name === ct.name || ct.name.endsWith(`.${t.name}`));
  const before = draftType?.owner ?? ct.def.owner;
  const value: OwnerDef = { ...(before ?? {}), rules: [...(before?.rules ?? []), { match: input.match, user: input.user }] };
  const { saveChangeSet } = await import("./change-set.ts");
  return saveChangeSet(ctx, { target: a.id, changes: [{ op: before ? "update" : "add", kind: "owner", type: draftType?.name ?? ct.name, name: draftType?.name ?? ct.name, value }] }, { by: ctx.userId ?? "", via: meta.via, ...(meta.sessionId ? { sessionId: meta.sessionId } : {}) });
}

// ---------------------------------------------------------------- 成员离开

type MemberRemovedHook = (ctx: Context, userId: string) => Promise<void>;
const removedHooks: MemberRemovedHook[] = [];

/** 成员离开时要做的事（N5：暂停他建的自动规则并通知本体所有者）在这里登记 */
export function registerMemberRemoved(fn: MemberRemovedHook): void {
  removedHooks.push(fn);
}

/**
 * 成员离开工作空间（server/assets/ownership.ts 的 removeMember 之后调用）。负责人这一半什么都不删：手动指定与属性保留原值，
 * 显示时标「（已离开）」；登记的钩子逐个跑，一个失败不影响别的。
 */
export async function onMemberRemoved(ctx: Context, userId: string): Promise<void> {
  for (const fn of removedHooks)
    try {
      await fn(ctx, userId);
    } catch (e) {
      console.error("[ontology] onMemberRemoved hook failed", e);
    }
}

export const OWNER_TEXT = {
  left: msg("（已离开）"),
} as const;
