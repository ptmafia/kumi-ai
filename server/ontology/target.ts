// onto_objects 的查询目标（计划 M1-5）：把一个对象类型（含当前场景的扩展）交给数据表的查询引擎（server/engine/tables/query.ts）。
// 范围 = (workspaceId, type)，软删的看不到；有槽位的属性走槽位列（时间槽是毫秒），其余走 value JSON；
// 给了场景时左连 onto_extensions（该场景、该对象），扩展属性与核心属性一起出现（validateDef 保证不重名）。
import type { QueryColumn, QueryTarget, SystemField } from "../engine/tables/query.ts";
import type { ColumnType } from "../../shared/tables.ts";
import type { ObjectTypeDef, PropertyDef } from "../../shared/ontology/types.ts";
import { MASK, isPiiProperty, maskPii } from "../../shared/ontology/pii.ts";

/** 返回给调用方的实例：属性 + 系统字段 */
export type ObjectRecord = Record<string, unknown> & {
  _oid: string;
  _key: string;
  _type: string;
  _origin: string;
  _version: number;
  _createdAt: number;
  _updatedAt: number;
  _createdBy: string;
  _updatedBy: string;
};

export const OBJECT_SYSTEM: Record<string, SystemField> = {
  _oid: { column: "id", type: "system_text" },
  _key: { column: "key", type: "system_text" },
  _type: { column: "type", type: "system_text" },
  _origin: { column: "origin", type: "system_text" },
  _createdAt: { column: "createdAt", type: "system_number" },
  _updatedAt: { column: "updatedAt", type: "system_number" },
  _sourceUpdatedAt: { column: "sourceUpdatedAt", type: "system_number" },
  _syncedAt: { column: "syncedAt", type: "system_number" },
  _version: { column: "version", type: "system_number" },
  _createdBy: { column: "createdBy", type: "system_text" },
  _updatedBy: { column: "updatedBy", type: "system_text" },
};

/** 本体属性类型 → 查询引擎的列类型（phone / identifier 当文本） */
export const columnTypeOf = (t: PropertyDef["type"]): ColumnType => (t === "phone" || t === "identifier" ? "text" : t);

const EXT_SLOTS = new Set(["t1", "t2", "t3", "n1", "n2"]);
const parse = (s: unknown): Record<string, unknown> => {
  if (typeof s !== "string" || !s) return {};
  try {
    const v = JSON.parse(s);
    return v && typeof v === "object" && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
};

/**
 * 一行 onto_objects（+ 扩展值）→ 实例。个人信息属性（contact / personal，所有者同意后上传导入的）一律打码：
 * 界面、导出、Agent 工具都经这里，原值不出服务端（计划 M2-10，设计 §6.2）；主键里有个人信息时 _key 也打码。
 */
export function recordOf(t: Pick<ObjectTypeDef, "properties"> & Partial<Pick<ObjectTypeDef, "primaryKey">>, ext: PropertyDef[], x: Record<string, unknown>): ObjectRecord {
  const value = parse(x.value);
  const extValue = parse(x.ext);
  const out: Record<string, unknown> = {};
  for (const p of t.properties) if (!p.retired) out[p.name] = isPiiProperty(p) ? maskPii(p, value[p.name] ?? null) : (value[p.name] ?? null);
  for (const p of ext) if (!p.retired) out[p.name] = isPiiProperty(p) ? maskPii(p, extValue[p.name] ?? null) : (extValue[p.name] ?? null);
  const piiKey = (t.primaryKey ?? []).some((k) => t.properties.some((p) => p.name === k && isPiiProperty(p)));
  return {
    ...out,
    _oid: String(x.id),
    _key: piiKey ? MASK : String(x.key),
    _type: String(x.type),
    _origin: String(x.origin),
    _version: Number(x.version),
    _createdAt: Number(x.createdAt),
    _updatedAt: Number(x.updatedAt),
    _createdBy: String(x.createdBy ?? ""),
    _updatedBy: String(x.updatedBy ?? ""),
  } as ObjectRecord;
}

/** 一个对象类型的查询目标；scenario 给了时左连该场景的扩展 */
export function objectTarget(workspaceId: string, t: ObjectTypeDef, scenario?: { id: string; properties: PropertyDef[] } | null): QueryTarget<ObjectRecord> {
  const ext = scenario?.properties.filter((p) => !p.retired) ?? [];
  const columns: QueryColumn[] = t.properties
    .filter((p) => !p.retired)
    .map((p) => ({ name: p.name, title: p.title, type: columnTypeOf(p.type), slot: p.slot && (p.slot[0] !== "d" || p.type === "date" || p.type === "datetime") ? p.slot : undefined }));
  for (const p of ext) columns.push({ name: p.name, title: p.title, type: columnTypeOf(p.type), alias: "x", slot: p.slot && EXT_SLOTS.has(p.slot) ? p.slot : undefined });
  const select: { as: string; column: string; alias?: string }[] = ["id", "key", "type", "origin", "version", "value", "createdAt", "updatedAt", "createdBy", "updatedBy"].map((c) => ({ as: c, column: c }));
  if (scenario) select.push({ as: "ext", column: "value", alias: "x" });
  return {
    table: "onto_objects",
    joins: scenario
      ? (s) => `LEFT JOIN ${s.q("onto_extensions")} x ON x.${s.q("workspaceId")} = r.${s.q("workspaceId")} AND x.${s.q("objectId")} = r.${s.q("id")} AND x.${s.q("ontologyId")} = ${s.p(scenario.id)}`
      : undefined,
    scope: [
      { column: "workspaceId", value: workspaceId },
      { column: "type", value: t.name },
    ],
    alive: "deletedAt",
    system: OBJECT_SYSTEM,
    columns,
    valueColumn: "value",
    keyColumn: "id",
    select,
    rowOf: (x) => recordOf(t, ext, x),
  };
}
