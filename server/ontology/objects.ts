// 本体对象（native）的读写（设计 §1.7.3；计划 M1-5）：
// - 只有团队维护（origin: native）的类型能写；来源类型 400「这个类型来自 {source}，在来源系统里修改」。
// - 写入在事务里：规范化（normalize.ts）→ 主键 → 唯一（先查给友好错误，并发由唯一索引兜底 → 409 unique_violation）→ 验证规则（constraints.ts）→ 写行。
// - valueHash 没变就跳过（不加版本、不改 updatedAt）；每次真实变更 version + 1，写一条 onto_object_versions（native 全量记录）。
// - 软删：写 deletedAt / 原因，清掉唯一槽（不挡后来的同值），连带软删关系；同一主键再建 = 撤销软删、版本接着加。
// - 场景扩展：给了 scenario 时，扩展属性的值写 onto_extensions（每个场景一行），读与查询时左连。
import { randomUUID } from "node:crypto";
import { In, IsNull } from "typeorm";
import { ApiError, audit, id as newId, now, type Context } from "../store";
import { msg } from "../../shared/i18n/index.ts";
import { objectId, keyOf } from "../../shared/ontology/ids.ts";
import { AUTO_KEY, type ObjectTypeDef, type PropertyDef } from "../../shared/ontology/types.ts";
import { MASK, isPiiProperty, maskPii, piiQueryProblem, type PiiQuery } from "../../shared/ontology/pii.ts";
import { WHERE_MAX_IN, whereConditions } from "../../shared/ontology/where.ts";
import type { ExprRecord } from "../../shared/ontology/expr.ts";
import { isSerializationFailure, isUniqueViolation, repo, tx } from "../db/data-source.ts";
import { OntoExtensions, OntoLinks, OntoObjects, OntoObjectVersions, OntoViolations, type OntoExtensionRow, type OntoObjectRow } from "../db/entities.ts";
import { aggregateRaw, countRaw, dialect, MAX_IN, queryRaw, type AggregateInput, type QueryInput } from "../engine/tables/query.ts";
import { catalogOf, rulesFor, scenarioOf, type Catalog, type CatType, type InstanceRuntime } from "./catalog.ts";
import { checkWrite, linksUsed, type CheckResult, type RuleHit } from "./constraints.ts";
import { normalizeObject, objectSlots, valueHash, type SlotRow } from "./normalize.ts";
import { checkObjectQuota, valueText } from "./quota.ts";
import { objectTarget, recordOf, type ObjectRecord } from "./target.ts";
import { ownerPushable, takeOwnerWhere, withOidFilter, withOwnerFilter } from "./owner-sql.ts";
import { scopedWhere } from "./scope.ts";

export type { ObjectRecord };
export type WriteResult = { object: ObjectRecord; warnings: RuleHit[] };
type Scenario = { id: string; slug: string } | null;

// ---------------------------------------------------------------- 定义查找

export function typeOrFail(cat: Catalog, type: string): CatType {
  const t = cat.types.get(type);
  if (!t) throw new ApiError(400, msg("没有对象类型「{type}」"), { params: { type: String(type).slice(0, 80) }, code: "unknown_type" });
  return t;
}

/** 来源类型只读：400 source_readonly */
export function assertWritable(t: CatType): void {
  if (t.def.origin === "native") return;
  const source = [...new Set((t.def.sources ?? []).map((s) => s.integration))].join(", ") || t.def.title || t.name;
  throw new ApiError(400, msg("这个类型来自 {source}，在来源系统里修改"), { params: { source }, code: "source_readonly" });
}

export function scenarioOrFail(cat: Catalog, s: string | null | undefined): Scenario {
  if (!s) return null;
  const hit = scenarioOf(cat, s);
  if (!hit) throw new ApiError(400, msg("没有场景「{scenario}」"), { params: { scenario: String(s).slice(0, 60) }, code: "unknown_scenario" });
  return hit;
}

/** 场景对这个类型的扩展属性（没有扩展 = []） */
export const extensionProps = (cat: Catalog, scenario: Scenario, type: string): PropertyDef[] => (scenario ? (cat.extensions.get(scenario.id)?.get(type) ?? []).filter((p) => !p.retired) : []);

function split(input: unknown, ext: PropertyDef[]): { core: Record<string, unknown>; ext: Record<string, unknown> } {
  if (input === null || typeof input !== "object" || Array.isArray(input)) throw new ApiError(400, msg("value 要是对象"), { code: "invalid_value" });
  const names = new Set(ext.map((p) => p.name));
  const core: Record<string, unknown> = {};
  const e: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input as Record<string, unknown>)) (names.has(k) ? e : core)[k] = v;
  return { core, ext: e };
}

const parse = (s: string | null | undefined): Record<string, unknown> => {
  if (!s) return {};
  try {
    const v = JSON.parse(s);
    return v && typeof v === "object" && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
};

const EXT_SLOT_NAMES = ["t1", "t2", "t3", "n1", "n2"] as const;
function extSlots(ext: PropertyDef[], value: Record<string, unknown>): Pick<SlotRow, (typeof EXT_SLOT_NAMES)[number]> {
  const all = objectSlots({ properties: ext.filter((p) => p.slot && (EXT_SLOT_NAMES as readonly string[]).includes(p.slot)) }, value);
  return { t1: all.t1, t2: all.t2, t3: all.t3, n1: all.n1, n2: all.n2 };
}

// ---------------------------------------------------------------- 错误

/** 唯一槽 → 属性名（单属性唯一或组合唯一） */
function uniqueProps(t: ObjectTypeDef, slot: string | null): string[] {
  if (!slot) return t.primaryKey.length === 1 && t.primaryKey[0] === AUTO_KEY ? ["_key"] : t.primaryKey;
  const p = t.properties.find((x) => x.slot === slot);
  if (p) return [p.name];
  const i = (t.uniqueSlots ?? []).indexOf(slot as never);
  return i >= 0 ? (t.uniques?.[i] ?? []) : [];
}
function uniqueError(t: ObjectTypeDef, slot: string | null): never {
  const props = uniqueProps(t, slot);
  const titles = props.map((n) => t.properties.find((p) => p.name === n)?.title || n).join(", ");
  throw new ApiError(409, msg("「{properties}」和已有的对象重复了"), { params: { properties: titles }, code: "unique_violation", details: { properties: props } });
}
/** 数据库唯一索引的错误 → 哪个槽位（null = 主键） */
function slotOfDbError(e: unknown): string | null {
  const text = String((e as { message?: unknown })?.message ?? "") + " " + String((e as { driverError?: { constraint?: unknown } })?.driverError?.constraint ?? "");
  const m = /(?:uq_onto_objects_|onto_objects\.)(u[12])\b/.exec(text);
  return m ? m[1] : null;
}

function constraintError(hit: RuleHit): never {
  throw new ApiError(400, hit.message, { ...(hit.params ? { params: hit.params } : {}), code: "constraint_violation", details: { constraint: hit.name, kind: hit.kind, ...(hit.property ? { property: hit.property } : {}) } });
}

/** 并发冲突重试（pg 串行化失败 / mysql 死锁）；唯一冲突交给 onUnique 翻译 */
export async function withRetry<T>(fn: () => Promise<T>, onUnique?: (e: unknown) => never): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (isSerializationFailure(e) && i < 4) continue;
      if (onUnique && isUniqueViolation(e)) onUnique(e);
      throw e;
    }
  }
}

// ---------------------------------------------------------------- 验证规则用的记录与对端

const systemOf = (r: Pick<OntoObjectRow, "id" | "key" | "type" | "origin" | "version" | "createdAt" | "updatedAt">): ExprRecord => ({
  _oid: r.id,
  _key: r.key,
  _type: r.type,
  _origin: r.origin,
  _version: Number(r.version),
  _createdAt: Number(r.createdAt),
  _updatedAt: Number(r.updatedAt),
});

/** 一个对象的关系对端（验证规则的一跳聚合用）：活着的关系；对端有存储行的取值，没有存储行（live 对象）的只有 _oid；对端已软删的不算 */
export async function loadPeers(workspaceId: string, oid: string, links: { link: string; dir: "out" | "in" }[]): Promise<(link: string, dir: "out" | "in") => ExprRecord[]> {
  const map = new Map<string, ExprRecord[]>();
  if (!links.length) return () => [];
  const rows = await repo(OntoLinks).find({
    where: links.map((l) => ({ workspaceId, link: l.link, [l.dir === "out" ? "fromId" : "toId"]: oid, deletedAt: IsNull() })),
    select: { link: true, fromId: true, toId: true },
  });
  const peerIds = [...new Set(rows.map((r) => (r.fromId === oid ? r.toId : r.fromId)))];
  const objs = new Map<string, OntoObjectRow>();
  for (let i = 0; i < peerIds.length; i += 500) for (const o of await repo(OntoObjects).find({ where: { workspaceId, id: In(peerIds.slice(i, i + 500)) } })) objs.set(o.id, o);
  for (const l of links) {
    const list: ExprRecord[] = [];
    for (const r of rows) {
      if (r.link !== l.link) continue;
      const peer = l.dir === "out" ? (r.fromId === oid ? r.toId : null) : r.toId === oid ? r.fromId : null;
      if (!peer) continue;
      const o = objs.get(peer);
      if (!o) list.push({ _oid: peer });
      else if (o.deletedAt === null || o.deletedAt === undefined) list.push({ ...parse(o.value), ...systemOf(o) });
    }
    map.set(`${l.link}\n${l.dir}`, list);
  }
  return (link, dir) => map.get(`${link}\n${dir}`) ?? [];
}

/** 对一个对象跑验证规则：预取要用到的关系对端 */
export async function checkObject(cat: Catalog, workspaceId: string, type: string, next: ExprRecord, old: ExprRecord | null, scenarioId: string | null): Promise<CheckResult & { checked: string[] }> {
  const rules = rulesFor(cat, type, scenarioId);
  const oid = String(next._oid ?? "");
  const peers = old ? await loadPeers(workspaceId, oid, linksUsed(rules)) : () => [];
  const r = checkWrite(cat, type, next, old, { peers, scenarioId, timezone: cat.timezone });
  return { ...r, checked: rules.filter((x) => x.kind === "constraint").map((x) => x.name) };
}

/** 违反清单：warn 的开着，其余（这次检查过、没违反的）关掉 */
export async function syncViolations(workspaceId: string, ontologyId: string, oid: string, warnings: RuleHit[], checked: string[], t: number): Promise<void> {
  const open = await repo(OntoViolations).find({ where: { workspaceId, objectId: oid, resolvedAt: IsNull() } });
  const hit = new Set(warnings.map((w) => w.name));
  const close = open.filter((v) => checked.includes(v.constraintName) && !hit.has(v.constraintName)).map((v) => v.id);
  if (close.length) await repo(OntoViolations).update({ id: In(close) }, { resolvedAt: t });
  const have = new Set(open.map((v) => v.constraintName));
  const add = warnings.filter((w) => !have.has(w.name));
  if (add.length)
    await repo(OntoViolations).insert(
      add.map((w) => ({ id: newId("ov"), workspaceId, ontologyId, constraintName: w.name, objectId: oid, detail: JSON.stringify({ message: w.message, severity: w.severity }), firstSeenAt: t, resolvedAt: null })),
    );
}

// ---------------------------------------------------------------- 写

async function precheckUnique(workspaceId: string, t: ObjectTypeDef, slots: SlotRow, exceptId: string): Promise<void> {
  for (const s of ["u1", "u2"] as const) {
    const v = slots[s];
    if (v === null || v === undefined) continue;
    const hit = await repo(OntoObjects).find({ where: { workspaceId, type: t.name, [s]: v }, select: { id: true } });
    if (hit.some((x) => x.id !== exceptId)) uniqueError(t, s);
  }
}

/** 写入来自本体动作（Agent 的 onto_* 工具，server/ontology/actions.ts）：版本记录的 origin 记 action，diff 里带动作名与确认记录 id */
export type ActionVia = { action: string; actionId: string };
/** 写入来自上传导入（server/ontology/import.ts）：版本记录的 origin 记 import，diff 里带导入记录 id；不逐条审计（整次导入一条 ontology.data_import） */
export type ImportVia = { import: string };

async function writeVersion(workspaceId: string, oid: string, version: number, diff: Record<string, unknown>, by: string, t: number, via?: ActionVia | ImportVia) {
  const origin = !via ? "native" : "import" in via ? "import" : "action";
  await repo(OntoObjectVersions).insert({ workspaceId, objectId: oid, version, diff: JSON.stringify(via ? { ...diff, via } : diff), origin, by, at: t } as never);
}

/** 版本记录里不写个人信息原值（设计 §1.7.1「PII 只记已改」）：插入时的值、修改前后都换成 *** */
function redactValue(props: PropertyDef[], value: Record<string, unknown>): Record<string, unknown> {
  const pii = props.filter(isPiiProperty).map((p) => p.name);
  if (!pii.some((k) => k in value)) return value;
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, pii.includes(k) && v !== null && v !== undefined ? MASK : v]));
}
function redactChanges(props: PropertyDef[], c: Record<string, [unknown, unknown]>): Record<string, [unknown, unknown]> {
  const pii = new Set(props.filter(isPiiProperty).map((p) => p.name));
  return Object.fromEntries(Object.entries(c).map(([k, [a, b]]) => [k, pii.has(k) ? [a === null || a === undefined ? null : MASK, b === null || b === undefined ? null : MASK] : [a, b]]));
}
/** 界面 / Agent 拿到的是打码后的值：原样交回来的（等于打码后的现值）当作没改 */
function dropMaskedEcho(props: PropertyDef[], patch: Record<string, unknown>, existing: Record<string, unknown>): Record<string, unknown> {
  let out: Record<string, unknown> | null = null;
  for (const p of props) {
    if (!isPiiProperty(p) || !(p.name in patch)) continue;
    const v = patch[p.name];
    if (typeof v === "string" && v.includes(MASK) && v === maskPii(p, existing[p.name] ?? null)) {
      out ??= { ...patch };
      delete out[p.name];
    }
  }
  return out ?? patch;
}

async function upsertExtension(ctx: Context, scenario: { id: string }, oid: string, ext: PropertyDef[], value: Record<string, unknown>, before: OntoExtensionRow | null, t: number) {
  const text = valueText(value);
  const slots = extSlots(ext, value);
  if (before) await repo(OntoExtensions).update({ id: before.id }, { value: text, version: Number(before.version) + 1, updatedAt: t, updatedBy: ctx.userId || "", ...slots });
  else await repo(OntoExtensions).insert({ id: newId("oe"), workspaceId: ctx.workspaceId, ontologyId: scenario.id, objectId: oid, value: text, version: 1, updatedAt: t, updatedBy: ctx.userId || "", ...slots });
}

const changes = (before: Record<string, unknown>, after: Record<string, unknown>) => {
  const out: Record<string, [unknown, unknown]> = {};
  for (const k of new Set([...Object.keys(before), ...Object.keys(after)]))
    if (JSON.stringify(before[k] ?? null) !== JSON.stringify(after[k] ?? null)) out[k] = [before[k] ?? null, after[k] ?? null];
  return out;
};

/** 新建一个对象（主键对上一个软删的对象时复用那一行）。value 里可以带当前场景的扩展属性 */
export async function insertObject(ctx: Context, rt: InstanceRuntime, type: string, value: unknown, o: { scenario?: string | null; via?: ActionVia | ImportVia } = {}): Promise<WriteResult> {
  const cat = catalogOf(rt);
  const ct = typeOrFail(cat, type);
  assertWritable(ct);
  const scenario = scenarioOrFail(cat, o.scenario);
  const ext = extensionProps(cat, scenario, ct.name);
  const input = split(value, ext);
  const t = now();
  const userId = ctx.userId || "";
  // 负责人看属性（P1 N2）：没填时默认是建它的人
  const ownerProp = ct.def.owner?.property;
  if (ownerProp && userId && (input.core[ownerProp] === undefined || input.core[ownerProp] === null || input.core[ownerProp] === "")) input.core[ownerProp] = "$me";
  const core = normalizeObject(ct.def, input.core, { mode: "insert", now: t, userId });
  const extValue = ext.length ? normalizeObject({ properties: ext }, input.ext, { mode: "insert", now: t, userId }) : {};
  const isAuto = ct.def.primaryKey.length === 1 && ct.def.primaryKey[0] === AUTO_KEY;
  const key = keyOf(ct.def, isAuto ? { _key: randomUUID() } : core);
  if (key === null) throw new ApiError(400, msg("主键「{properties}」不能为空"), { params: { properties: ct.def.primaryKey.join(", ") }, code: "missing_key", details: { properties: ct.def.primaryKey } });
  const oid = objectId(ctx.workspaceId, ct.name, key);
  const text = valueText(core);
  const slots = objectSlots(ct.def, core);
  const hash = valueHash(core);
  let result: WriteResult | null = null;
  let revived = false;
  await withRetry(
    () =>
      tx(async () => {
        const existing = await repo(OntoObjects).findOne({ where: { workspaceId: ctx.workspaceId, id: oid } });
        if (existing && (existing.deletedAt === null || existing.deletedAt === undefined)) uniqueError(ct.def, null);
        if (!existing) await checkObjectQuota(ctx.workspaceId);
        await precheckUnique(ctx.workspaceId, ct.def, slots, oid);
        const version = existing ? Number(existing.version) + 1 : 1;
        const sys = { _oid: oid, _key: key, _type: ct.name, _origin: "native", _version: version, _createdAt: t, _updatedAt: t };
        const check = await checkObject(cat, ctx.workspaceId, ct.name, { ...core, ...extValue, ...sys }, null, scenario?.id ?? null);
        if (check.errors.length) constraintError(check.errors[0]);
        const row = {
          workspaceId: ctx.workspaceId,
          ontologyId: ct.ontologyId,
          type: ct.name,
          key,
          value: text,
          sealed: null,
          valueHash: hash,
          origin: "native",
          sources: "[]",
          version,
          createdAt: t,
          updatedAt: t,
          sourceUpdatedAt: null,
          syncedAt: null,
          createdBy: userId,
          updatedBy: userId,
          deletedAt: null,
          deletedReason: null,
          expiresAt: null,
          ...slots,
        };
        if (existing) {
          revived = true;
          await repo(OntoObjects).update({ id: oid }, row);
        } else await repo(OntoObjects).insert({ id: oid, ...row });
        await writeVersion(ctx.workspaceId, oid, version, { op: "insert", value: redactValue(ct.def.properties, core), ...(Object.keys(extValue).length ? { scenario: scenario!.slug, extension: redactValue(ext, extValue) } : {}) }, userId, t, o.via);
        if (scenario && Object.keys(extValue).length) {
          const before = await repo(OntoExtensions).findOne({ where: { workspaceId: ctx.workspaceId, ontologyId: scenario.id, objectId: oid } });
          await upsertExtension(ctx, scenario, oid, ext, extValue, before, t);
        }
        await syncViolations(ctx.workspaceId, ct.ontologyId, oid, check.warnings, check.checked, t);
        result = { object: recordOf(ct.def, ext, { id: oid, ...row, ext: scenario ? JSON.stringify(extValue) : undefined }), warnings: check.warnings };
      }),
    (e) => uniqueError(ct.def, slotOfDbError(e)),
  );
  if (!(o.via && "import" in o.via)) await audit(ctx, "ontology.object.insert", oid, { type: ct.name, ontologyId: ct.ontologyId, ...(revived ? { revived: true } : {}) });
  return result!;
}

async function lockRow(workspaceId: string, oid: string): Promise<OntoObjectRow | null> {
  const qb = repo(OntoObjects).createQueryBuilder("r").where("r.workspaceId = :w AND r.id = :id", { w: workspaceId, id: oid });
  if (dialect() !== "sqlite") qb.setLock("pessimistic_write");
  return qb.getOne();
}
const notFound = (): never => {
  throw new ApiError(404, msg("找不到这个对象，可能已被删除"), { code: "object_not_found" });
};

/** 改一个对象：patch 里的值为 null / 空串 = 清空；expectedVersion 不一致 → 409 conflict */
export async function updateObject(ctx: Context, rt: InstanceRuntime, oid: string, patch: unknown, o: { expectedVersion?: number; scenario?: string | null; via?: ActionVia | ImportVia } = {}): Promise<WriteResult> {
  const cat = catalogOf(rt);
  const scenario = scenarioOrFail(cat, o.scenario);
  const t = now();
  const userId = ctx.userId || "";
  let result: WriteResult | null = null;
  let changed = false;
  let ct: CatType | null = null;
  await withRetry(
    () =>
      tx(async () => {
        const row = await lockRow(ctx.workspaceId, oid);
        if (!row || (row.deletedAt !== null && row.deletedAt !== undefined)) notFound();
        ct = typeOrFail(cat, row!.type);
        assertWritable(ct);
        if (o.expectedVersion !== undefined && Number(row!.version) !== Number(o.expectedVersion))
          throw new ApiError(409, msg("这个对象刚被别人改过，请刷新后再改"), { code: "conflict", details: { version: Number(row!.version) } });
        const ext = extensionProps(cat, scenario, ct.name);
        const input = split(patch, ext);
        const oldCore = parse(row!.value);
        const core = normalizeObject(ct.def, dropMaskedEcho(ct.def.properties, input.core, oldCore), { mode: "patch", existing: oldCore, now: t, userId });
        const isAuto = ct.def.primaryKey.length === 1 && ct.def.primaryKey[0] === AUTO_KEY;
        if (!isAuto && keyOf(ct.def, core) !== row!.key)
          throw new ApiError(400, msg("主键「{properties}」不能修改"), { params: { properties: ct.def.primaryKey.join(", ") }, code: "primary_key_immutable", details: { properties: ct.def.primaryKey } });
        const extRow = scenario && ext.length ? await repo(OntoExtensions).findOne({ where: { workspaceId: ctx.workspaceId, ontologyId: scenario.id, objectId: oid } }) : null;
        const oldExt = parse(extRow?.value);
        const extValue = ext.length ? normalizeObject({ properties: ext }, input.ext, { mode: "patch", existing: oldExt, now: t, userId }) : {};
        const coreChanged = valueHash(core) !== row!.valueHash;
        const extChanged = ext.length > 0 && valueHash(extValue) !== valueHash(oldExt);
        if (!coreChanged && !extChanged) {
          result = { object: recordOf(ct.def, ext, { ...row!, ext: extRow?.value ?? (scenario ? "{}" : undefined) }), warnings: [] };
          return;
        }
        changed = true;
        const version = Number(row!.version) + 1;
        const text = valueText(core);
        const slots = objectSlots(ct.def, core);
        const sys = systemOf(row!);
        const check = await checkObject(cat, ctx.workspaceId, ct.name, { ...core, ...extValue, ...sys, _version: version, _updatedAt: t }, { ...oldCore, ...oldExt, ...sys }, scenario?.id ?? null);
        if (check.errors.length) constraintError(check.errors[0]);
        await precheckUnique(ctx.workspaceId, ct.def, slots, oid);
        const r = await repo(OntoObjects).update({ workspaceId: ctx.workspaceId, id: oid, version: row!.version }, { value: text, valueHash: valueHash(core), version, updatedAt: t, updatedBy: userId, ...slots });
        if (!r.affected) throw new ApiError(409, msg("这个对象刚被别人改过，请刷新后再改"), { code: "conflict", details: { version: Number(row!.version) + 1 } });
        const diff: Record<string, unknown> = { op: "update", changes: redactChanges(ct.def.properties, changes(oldCore, core)) };
        if (extChanged) Object.assign(diff, { scenario: scenario!.slug, extension: redactChanges(ext, changes(oldExt, extValue)) });
        await writeVersion(ctx.workspaceId, oid, version, diff, userId, t, o.via);
        if (extChanged) await upsertExtension(ctx, scenario!, oid, ext, extValue, extRow, t);
        await syncViolations(ctx.workspaceId, ct.ontologyId, oid, check.warnings, check.checked, t);
        result = { object: recordOf(ct.def, ext, { ...row!, value: text, version, updatedAt: t, updatedBy: userId, ext: scenario ? JSON.stringify(extValue) : undefined }), warnings: check.warnings };
      }),
    (e) => uniqueError(ct!.def, slotOfDbError(e)),
  );
  if (changed && !(o.via && "import" in o.via)) await audit(ctx, "ontology.object.update", oid, { type: ct!.name, ontologyId: ct!.ontologyId, ...(scenario ? { scenario: scenario.slug } : {}) });
  return result!;
}

/** 软删一个对象（连带软删它的关系）；已经删了或不存在返回 false */
export async function deleteObject(ctx: Context, rt: InstanceRuntime, oid: string, reason = "user", o: { via?: ActionVia } = {}): Promise<boolean> {
  const cat = catalogOf(rt);
  const t = now();
  const userId = ctx.userId || "";
  let ct: CatType | null = null;
  const done = await withRetry(() =>
    tx(async () => {
      const row = await lockRow(ctx.workspaceId, oid);
      if (!row || (row.deletedAt !== null && row.deletedAt !== undefined)) return false;
      ct = cat.types.get(row.type) ?? null;
      if (ct) assertWritable(ct);
      const version = Number(row.version) + 1;
      await repo(OntoObjects).update({ workspaceId: ctx.workspaceId, id: oid }, { deletedAt: t, deletedReason: reason.slice(0, 40), u1: null, u2: null, version, updatedAt: t, updatedBy: userId });
      await repo(OntoLinks).update({ workspaceId: ctx.workspaceId, fromId: oid, deletedAt: IsNull() }, { deletedAt: t });
      await repo(OntoLinks).update({ workspaceId: ctx.workspaceId, toId: oid, deletedAt: IsNull() }, { deletedAt: t });
      await repo(OntoViolations).update({ workspaceId: ctx.workspaceId, objectId: oid, resolvedAt: IsNull() }, { resolvedAt: t });
      await writeVersion(ctx.workspaceId, oid, version, { op: "delete", reason }, userId, t, o.via);
      return true;
    }),
  );
  if (done) await audit(ctx, "ontology.object.delete", oid, { type: (ct as CatType | null)?.name ?? null, reason });
  return done;
}

// ---------------------------------------------------------------- 读

/** 一个对象（软删的、类型已不在定义里的返回 null）；给了场景时带上扩展属性 */
export async function getObject(ctx: Context, rt: InstanceRuntime, oid: string, o: { scenario?: string | null } = {}): Promise<ObjectRecord | null> {
  const cat = catalogOf(rt);
  const scenario = scenarioOrFail(cat, o.scenario);
  const row = await repo(OntoObjects).findOne({ where: { workspaceId: ctx.workspaceId, id: oid } });
  if (!row || (row.deletedAt !== null && row.deletedAt !== undefined)) return null;
  const ct = cat.types.get(row.type);
  if (!ct) return null;
  const ext = extensionProps(cat, scenario, ct.name);
  const extRow = scenario ? await repo(OntoExtensions).findOne({ where: { workspaceId: ctx.workspaceId, ontologyId: scenario.id, objectId: oid } }) : null;
  return recordOf(ct.def, ext, { ...row, ext: extRow?.value ?? (scenario ? "{}" : undefined) });
}

/** 已存（native）类型的查询目标；来源类型 400（按实时查询，见 M1-6） */
export function storedTarget(ctx: Context, rt: InstanceRuntime, type: string, scenarioRef?: string | null) {
  const cat = catalogOf(rt);
  const ct = typeOrFail(cat, type);
  if (ct.def.origin !== "native") throw new ApiError(400, msg("「{type}」的对象来自集成，按实时查询"), { params: { type: ct.def.title || ct.name }, code: "live_type" });
  const scenario = scenarioOrFail(cat, scenarioRef);
  const ext = extensionProps(cat, scenario, ct.name);
  return objectTarget(ctx.workspaceId, ct.def, scenario && ext.length ? { id: scenario.id, properties: ext } : null);
}

/**
 * 个人信息属性的查询限制（与 M1-6 实时查询同一条规则，计划 M2-10）：只能按完整值筛选（eq / in / empty），
 * 不能按它排序、分组，只能计数。对象接口、导出、Agent 的 query_objects、聚合、指标的已存扫描都经这里；违反 400，原因是业务语言。
 */
export function assertPiiQuery(rt: InstanceRuntime, type: string, q: PiiQuery, scenarioRef?: string | null): void {
  const cat = catalogOf(rt);
  const ct = cat.types.get(type);
  if (!ct) return;
  const props = [...ct.def.properties, ...extensionProps(cat, scenarioOf(cat, scenarioRef ?? null), ct.name)].filter((p) => !p.retired);
  const problem = piiQueryProblem(props, q, whereConditions);
  if (problem) throw new ApiError(400, problem.message, { params: problem.params, code: problem.code });
}

/**
 * 已存对象的查询目标与条件（查询、计数、聚合、导出、指标的已存扫描都经这里）：
 * 合并可见范围（scope.ts 的 scopeFilter，P1 恒为空）；where 里的负责人（虚拟属性 owner，P1 N2）拆出来——
 * 负责人只看属性时编成 SQL（内连），要继承或按规则算时先在内存里算出对象 id 再筛。
 */
export async function storedQuery<W>(ctx: Context, rt: InstanceRuntime, type: string, where: W, o: { scenario?: string | null; via?: string } = {}) {
  const def = typeOrFail(catalogOf(rt), type).def;
  const scoped = scopedWhere(ctx, type, where, o.via ?? "stored");
  // _oid 的 in 列表超过查询引擎的上限（分群命中、外面按 id 筛）→ 改成内连 id 列表
  const { where: w1, oids } = takeLongOidIn(scoped);
  const base = storedTarget(ctx, rt, type, o.scenario);
  const target = oids ? withOidFilter(base, oids, "oi") : base;
  const { where: rest, conds } = takeOwnerWhere(def, w1, ctx.userId ?? "");
  if (!conds.length) return { target, where: rest as W };
  if (ownerPushable(def)) return { target: withOwnerFilter(target, def, conds), where: rest as W };
  const { ownedOids } = await import("./owners.ts");
  return { target: withOidFilter(target, await ownedOids(ctx, rt, type, conds)), where: rest as W };
}

/** where 顶层的 _oid: { in: [...] } 多于 MAX_IN 个时拆出来（分群最多 500 个），其余条件原样返回 */
function takeLongOidIn(where: unknown): { where: unknown; oids: string[] | null } {
  if (!where || typeof where !== "object" || Array.isArray(where)) return { where, oids: null };
  const w = where as Record<string, unknown>;
  const c = w._oid;
  if (!c || typeof c !== "object" || Array.isArray(c) || Object.keys(c).length !== 1) return { where, oids: null };
  const list = (c as Record<string, unknown>).in;
  if (!Array.isArray(list) || list.length <= MAX_IN || list.length > WHERE_MAX_IN || !list.every((x) => typeof x === "string")) return { where, oids: null };
  const { _oid: _x, ...rest } = w;
  return { where: Object.keys(rest).length ? rest : undefined, oids: list as string[] };
}

/** 查询已存对象（where / sort / 游标同数据表）；给了场景时左连该场景的扩展 */
export async function queryObjects(ctx: Context, rt: InstanceRuntime, type: string, q: QueryInput & { scenario?: string | null } = {}): Promise<{ rows: ObjectRecord[]; nextCursor: string | null }> {
  const { scenario, ...rest } = q;
  const { target, where } = await storedQuery(ctx, rt, type, rest.where, { scenario, via: "query" });
  assertPiiQuery(rt, type, { ...rest, where }, scenario);
  return queryRaw(target, { ...rest, where });
}

export async function countObjects(ctx: Context, rt: InstanceRuntime, type: string, where?: unknown, o: { scenario?: string | null } = {}): Promise<number> {
  const q = await storedQuery(ctx, rt, type, where, { scenario: o.scenario, via: "count" });
  assertPiiQuery(rt, type, { where: q.where }, o.scenario);
  return countRaw(q.target, q.where);
}

/** 聚合已存对象（M1-6 的 stored 度量用） */
export async function aggregateObjects(ctx: Context, rt: InstanceRuntime, type: string, a: AggregateInput, o: { scenario?: string | null } = {}) {
  const q = await storedQuery(ctx, rt, type, a.where, { scenario: o.scenario, via: "aggregate" });
  assertPiiQuery(rt, type, { ...a, where: q.where }, o.scenario);
  return aggregateRaw(q.target, { ...a, where: q.where });
}

