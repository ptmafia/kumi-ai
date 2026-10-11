// 负责人（P1 N2）在查询里的写法：where 里的 owner 是虚拟属性（值是成员 id，"me" = 查询的人）。
// - 人工维护的类型、负责人只看属性（或只有手动指定）时编成 SQL：内连自己一次，条件 = COALESCE(手动指定, 属性)；
// - 负责人还要沿关系继承、按规则算（或来源类型）时在内存里算（owners.ts 的 ownerOf），再按 id 筛。
// 这里只放同步的纯函数，objects.ts / live.ts 引用它不会和 owners.ts 互相依赖。
import { ApiError } from "../store";
import { msg } from "../../shared/i18n/index.ts";
import type { Expr } from "../../shared/ontology/expr.ts";
import type { ObjectTypeDef } from "../../shared/ontology/types.ts";
import type { QueryTarget, Sql } from "../engine/tables/query.ts";
import { compileExprSql, objectSqlTarget, type TargetProperty } from "./expr-sql.ts";

/** where 里的 owner 指的是负责人（虚拟属性）：类型配了负责人，且类型自己没有另一个叫 owner 的属性 */
export const ownerIsVirtual = (t: Pick<ObjectTypeDef, "owner" | "properties">) => !!t.owner && (!t.properties.some((p) => p.name === "owner" && !p.retired) || t.owner.property === "owner");
/** 负责人能直接编成 SQL：人工维护的类型、不按姓名对应成员、不沿关系继承、没有规则 */
export const ownerPushable = (t: Pick<ObjectTypeDef, "owner" | "origin">) => t.origin === "native" && !!t.owner && !t.owner.byName && !t.owner.from && !t.owner.rules?.length;

export type OwnerCond = { op: "eq" | "ne" | "in" | "empty"; value: unknown };
const USER_ID = /^[A-Za-z0-9_-]{1,64}$/;

const bad = (): never => {
  throw new ApiError(400, msg("负责人的条件写法不对：写 \"me\"、成员 id，或 { in: [...] } / { empty: true }"), { code: "bad_query" });
};
const one = (v: unknown, me: string): string => {
  if (v === "me" || v === "$me") return me;
  if (typeof v !== "string" || !USER_ID.test(v)) return bad();
  return v;
};

/**
 * 从 where 里拆出负责人条件（类型的 owner 是虚拟属性时）：{ owner: "me" } / { owner: "u_1" } / { owner: null } /
 * { owner: { eq | ne | in | empty } }。"me" 换成 me。其余条件原样返回。
 */
export function takeOwnerWhere(t: Pick<ObjectTypeDef, "owner" | "properties">, where: unknown, me: string): { where: unknown; conds: OwnerCond[] } {
  if (!ownerIsVirtual(t) || !where || typeof where !== "object" || Array.isArray(where) || !Object.hasOwn(where, "owner")) return { where, conds: [] };
  const { owner: raw, ...rest } = where as Record<string, unknown>;
  const conds: OwnerCond[] = [];
  if (raw === null) conds.push({ op: "empty", value: true });
  else if (typeof raw !== "object" || Array.isArray(raw)) conds.push({ op: "eq", value: one(raw, me) });
  else
    for (const [op, v] of Object.entries(raw as Record<string, unknown>)) {
      if (op === "eq") conds.push(v === null ? { op: "empty", value: true } : { op, value: one(v, me) });
      else if (op === "ne") conds.push({ op, value: one(v, me) });
      else if (op === "in") conds.push({ op, value: Array.isArray(v) && v.length <= 500 ? v.map((x) => one(x, me)) : bad() });
      else if (op === "empty") conds.push({ op, value: typeof v === "boolean" ? v : bad() });
      else bad();
    }
  if (!conds.length) bad();
  return { where: Object.keys(rest).length ? rest : undefined, conds };
}

/** 内存里判断一个负责人符不符合条件 */
export function ownerCondMatch(owner: string | null | undefined, conds: OwnerCond[]): boolean {
  const o = owner ?? null;
  return conds.every((c) => {
    if (c.op === "eq") return o === c.value;
    if (c.op === "ne") return o !== c.value;
    if (c.op === "in") return o !== null && (c.value as string[]).includes(o);
    return c.value ? o === null : o !== null;
  });
}

const prop = (pos = 0): Expr => ({ k: "prop", name: "owner", pos });
const lit = (v: string | null): Expr => ({ k: "lit", v, pos: 0 });

/** 负责人条件 → 表达式（owner == 'u1' && owner != null …） */
export function ownerCondExpr(conds: OwnerCond[]): Expr {
  const parts: Expr[] = conds.map((c) => {
    if (c.op === "eq") return { k: "bin", op: "==", l: prop(), r: lit(c.value as string), pos: 0 };
    if (c.op === "ne") return { k: "bin", op: "!=", l: prop(), r: lit(c.value as string), pos: 0 };
    if (c.op === "in") return { k: "in", x: prop(), list: (c.value as string[]).map(lit), pos: 0 };
    return { k: "bin", op: c.value ? "==" : "!=", l: prop(), r: lit(null), pos: 0 };
  });
  return parts.reduce((a, b) => ({ k: "bin", op: "&&", l: a, r: b, pos: 0 }));
}

const targetProps = (t: ObjectTypeDef): TargetProperty[] => t.properties.filter((p) => !p.retired).map((p) => ({ name: p.name, type: p.type === "phone" || p.type === "identifier" ? "text" : p.type, slot: p.slot }));

/** 在已存实例的查询目标上加负责人条件（内连自己一次，条件里 owner = COALESCE(手动指定, 属性)）。只用于 ownerPushable 的类型 */
export function withOwnerFilter<R>(target: QueryTarget<R>, t: ObjectTypeDef, conds: OwnerCond[]): QueryTarget<R> {
  const expr = ownerCondExpr(conds);
  return {
    ...target,
    joins: (s: Sql) => {
      const before = target.joins ? target.joins(s) + " " : "";
      const st = objectSqlTarget(s, { alias: "ow", properties: targetProps(t), owner: { property: t.owner?.property ?? null, pushable: true } });
      const cond = compileExprSql(expr, s, st);
      return `${before}INNER JOIN ${s.q("onto_objects")} ow ON ow.${s.q("id")} = r.${s.q("id")} AND ow.${s.q("workspaceId")} = r.${s.q("workspaceId")} AND (${cond})`;
    },
  };
}

/** 只留这些对象（负责人在内存里算出来的、分群命中的）；id 多于 MAX_IN 时也能用。同一查询叠两次时换 alias */
export function withOidFilter<R>(target: QueryTarget<R>, oids: string[], alias = "ok"): QueryTarget<R> {
  return {
    ...target,
    joins: (s: Sql) => {
      const before = target.joins ? target.joins(s) + " " : "";
      const list = oids.length ? oids.map((x) => s.p(x)).join(", ") : s.p("\u0000none");
      return `${before}INNER JOIN ${s.q("onto_objects")} ${alias} ON ${alias}.${s.q("id")} = r.${s.q("id")} AND ${alias}.${s.q("workspaceId")} = r.${s.q("workspaceId")} AND ${alias}.${s.q("id")} IN (${list})`;
    },
  };
}
