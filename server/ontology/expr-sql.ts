// 本体表达式 → 三种数据库的 SQL 条件（设计 §1.4「同一份 AST……也能编成三种数据库的 SQL 做全量检查」；计划 M1-2）。
// 结果是一个永远不为 NULL 的条件（WHERE 里直接用），与 shared/ontology/expr.ts 的 evalExpr 取值规则一致：
//   == / != 对 null 安全；< <= > >= 遇 null 为假；null 参与运算为 null；除数为 0 为 null；只有真算真。
// 一跳聚合编成相关子查询：onto_links 左连 onto_objects（都排除软删；对端没有存储行的 live 对象只有 _oid，照样计数）。
// 值一律走参数；列名、属性名由 SqlTarget 提供（只拼合法名字）。参数按最终 SQL 里出现的顺序登记，
// 所以 mysql / sqlite 的「?」占位也不会错位；SqlTarget 返回的片段里不能自带参数。
import { msg } from "../../shared/i18n/index.ts";
import { dateInZone, ExprError, type Expr } from "../../shared/ontology/expr.ts";
import type { Dialect } from "../engine/tables/query.ts";

export type { Dialect };

/** 与 server/engine/tables/query.ts 的 Sql 同形：p() 登记参数并返回占位符，q() 给列名加引号 */
export interface SqlBuilder {
  readonly d: Dialect;
  p(v: unknown): string;
  q(name: string): string;
}

/** 属性在 SQL 里的取值：num = 数字；bool = 1 / 0 / NULL；text = 文本（日期、时间也是 ISO 文本）；list / json = JSON 值 */
export type SqlProp = { sql: string; kind: "num" | "bool" | "text" | "list" | "json" };

export type SqlLink = {
  /** onto_links.link 里存的关系名（全名） */
  link: string;
  /** out：当前对象在 fromId 一侧；in：在 toId 一侧 */
  dir: "out" | "in";
  /** 对端对象（别名由编译器给） */
  target(alias: string): SqlTarget;
};

export type SqlTarget = {
  /** 当前行的别名；一跳聚合用它的 id / workspaceId 关联 */
  alias: string;
  /** 属性名（含系统属性）→ 列表达式；没有这个属性返回 null */
  prop(name: string): SqlProp | null;
  /** 关系名 → 关系；不给 = 不能用一跳聚合 */
  link?(name: string): SqlLink | null;
  /** now() / today() 的时刻（毫秒），默认 Date.now() */
  now?: number;
  /** today() 的时区，默认 UTC */
  timezone?: string;
  /** me() 编成这个参数（分群：当前查看的人）；不给时 me() 不能编 */
  userId?: string;
  /** 默认 onto_objects / onto_links */
  tables?: { objects: string; links: string };
};

const DEFAULT_TABLES = { objects: "onto_objects", links: "onto_links" };

type Kind = "pred" | SqlProp["kind"] | "null";
type C = { sql: string; t: Kind };

const MARK = "\u0001";

/** 编译成条件。表达式结果不是真假时抛 ExprError */
export function compileExprSql(e: Expr, s: SqlBuilder, target: SqlTarget): string {
  const vals: { v: unknown; text: boolean }[] = [];
  let aliasN = 0;
  const d = s.d;
  const q = (n: string) => s.q(n);
  const param = (v: unknown, text = typeof v === "string"): string => {
    vals.push({ v, text });
    return `${MARK}${vals.length - 1}${MARK}`;
  };
  const bad = (n: Expr, message: string, params: Record<string, string | number> = {}): never => {
    throw new ExprError(message, { pos: n.pos + 1, ...params }, n.pos);
  };
  const now = target.now ?? Date.now();

  const pred = (c: C, n: Expr): string => {
    if (c.t === "pred") return c.sql;
    if (c.t === "bool") return `COALESCE(${c.sql} = 1, FALSE)`;
    if (c.t === "null") return "(1 = 0)";
    return bad(n, msg("第 {pos} 个字符：这里要是真假"));
  };
  const val = (c: C): C => (c.t === "pred" ? { sql: `(CASE WHEN ${c.sql} THEN 1 ELSE 0 END)`, t: "bool" } : c);
  const num = (c: C, n: Expr): string => {
    if (c.t === "num" || c.t === "null") return c.sql;
    return bad(n, msg("第 {pos} 个字符：这里要是数字"));
  };
  const text = (c: C, n: Expr): string => {
    if (c.t === "text" || c.t === "null") return c.sql;
    return bad(n, msg("第 {pos} 个字符：这里要是文本"));
  };
  const scalar = (c: C, n: Expr): C => {
    if (c.t === "list" || c.t === "json") bad(n, msg("第 {pos} 个字符：多选和 JSON 只能和 null 比较；判断是否包含用 contains"));
    return val(c);
  };
  const nullSafeEq = (a: string, b: string) => (d === "sqlite" ? `(${a} IS ${b})` : d === "postgres" ? `(${a} IS NOT DISTINCT FROM ${b})` : `(${a} <=> ${b})`);
  const numLit = (n: number) => (n < 0 ? `(${n})` : String(n));

  const comp = (n: Expr, cur: SqlTarget, inAgg: boolean): C => {
    switch (n.k) {
      case "lit":
        if (n.v === null) return { sql: "NULL", t: "null" };
        if (typeof n.v === "number") return { sql: numLit(n.v), t: "num" };
        if (typeof n.v === "boolean") return { sql: n.v ? "1" : "0", t: "bool" };
        return { sql: param(n.v), t: "text" };
      case "prop": {
        const p = cur.prop(n.name);
        if (!p) bad(n, inAgg ? msg("第 {pos} 个字符：关系对端没有属性「{name}」") : msg("第 {pos} 个字符：没有属性「{name}」"), { name: n.name });
        return { sql: p!.sql, t: p!.kind };
      }
      case "ref": {
        if (n.root !== "this") return bad(n, msg("第 {pos} 个字符：在数据库里检查时不能用 {root}"), { root: n.root });
        const p = target.prop(n.name);
        if (!p) bad(n, msg("第 {pos} 个字符：没有属性「{name}」"), { name: n.name });
        return { sql: p!.sql, t: p!.kind };
      }
      case "un": {
        const x = comp(n.x, cur, inAgg);
        if (n.op === "!") return { sql: `(NOT ${pred(x, n.x)})`, t: "pred" };
        return { sql: `(-${num(x, n.x)})`, t: "num" };
      }
      case "bin": {
        if (n.op === "&&" || n.op === "||") {
          const l = pred(comp(n.l, cur, inAgg), n.l);
          const r = pred(comp(n.r, cur, inAgg), n.r);
          return { sql: `(${l} ${n.op === "&&" ? "AND" : "OR"} ${r})`, t: "pred" };
        }
        const l = comp(n.l, cur, inAgg);
        const r = comp(n.r, cur, inAgg);
        if (n.op === "==" || n.op === "!=") {
          const not = n.op === "!=" ? "NOT " : "";
          if (l.t === "null" && r.t === "null") return { sql: n.op === "==" ? "(1 = 1)" : "(1 = 0)", t: "pred" };
          if (r.t === "null") return { sql: `(${val(l).sql} IS ${not}NULL)`, t: "pred" };
          if (l.t === "null") return { sql: `(${val(r).sql} IS ${not}NULL)`, t: "pred" };
          const eq = nullSafeEq(scalar(l, n.l).sql, scalar(r, n.r).sql);
          return { sql: n.op === "==" ? eq : `(NOT ${eq})`, t: "pred" };
        }
        if (n.op === "<" || n.op === "<=" || n.op === ">" || n.op === ">=") {
          if (l.t === "null" || r.t === "null") return { sql: "(1 = 0)", t: "pred" };
          return { sql: `COALESCE(${scalar(l, n.l).sql} ${n.op} ${scalar(r, n.r).sql}, FALSE)`, t: "pred" };
        }
        const a = num(l, n.l);
        const b = num(r, n.r);
        if (n.op === "/") return { sql: `(${a} * 1.0 / NULLIF(${b}, 0))`, t: "num" };
        return { sql: `(${a} ${n.op} ${b})`, t: "num" };
      }
      case "in": {
        const x = comp(n.x, cur, inAgg);
        if (x.t === "null" || !n.list.length) return { sql: "(1 = 0)", t: "pred" };
        const xs = scalar(x, n.x).sql;
        const items = n.list.map((it) => {
          const c = comp(it, cur, inAgg);
          return c.t === "null" ? null : scalar(c, it).sql;
        });
        const vs = items.filter((x): x is string => x !== null);
        if (!vs.length) return { sql: "(1 = 0)", t: "pred" };
        return { sql: `COALESCE(${xs} IN (${vs.join(", ")}), FALSE)`, t: "pred" };
      }
      case "call":
        return call(n, cur, inAgg);
      case "agg":
        return agg(n, cur);
    }
  };

  const call = (n: Extract<Expr, { k: "call" }>, cur: SqlTarget, inAgg: boolean): C => {
    // metric() / daysInRow() 的参数是名字字面量，不编（否则会登记用不上的参数）
    const args = n.fn === "metric" || n.fn === "daysInRow" ? [] : n.args.map((x) => comp(x, cur, inAgg));
    const a0 = args[0];
    switch (n.fn) {
      case "len":
        if (a0.t === "list") return { sql: d === "sqlite" ? `json_array_length(${a0.sql})` : d === "postgres" ? `jsonb_array_length(${a0.sql})` : `JSON_LENGTH(${a0.sql})`, t: "num" };
        return { sql: `${d === "sqlite" ? "LENGTH" : "CHAR_LENGTH"}(${text(a0, n.args[0])})`, t: "num" };
      case "lower":
        return { sql: `LOWER(${text(a0, n.args[0])})`, t: "text" };
      case "contains": {
        const b = text(args[1], n.args[1]);
        if (a0.t === "list") {
          if (d === "sqlite") {
            const je = `je${++aliasN}`;
            return { sql: `EXISTS (SELECT 1 FROM json_each(${a0.sql}) ${je} WHERE ${je}.value = ${b})`, t: "pred" };
          }
          if (d === "postgres") return { sql: `COALESCE(${a0.sql} @> jsonb_build_array(${b}), FALSE)`, t: "pred" };
          return { sql: `COALESCE(JSON_CONTAINS(${a0.sql}, JSON_QUOTE(${b})), FALSE)`, t: "pred" };
        }
        const a = text(a0, n.args[0]);
        if (d === "sqlite") return { sql: `COALESCE(INSTR(${a}, ${b}) > 0, FALSE)`, t: "pred" };
        if (d === "postgres") return { sql: `COALESCE(STRPOS(${a}, ${b}) > 0, FALSE)`, t: "pred" };
        return { sql: `COALESCE(LOCATE(${b}, ${a}) > 0, FALSE)`, t: "pred" };
      }
      case "startsWith": {
        const a = text(a0, n.args[0]);
        const b = text(args[1], n.args[1]);
        if (d === "sqlite") return { sql: `COALESCE(SUBSTR(${a}, 1, LENGTH(${b})) = ${b}, FALSE)`, t: "pred" };
        return { sql: `COALESCE(LEFT(${a}, CHAR_LENGTH(${b})) = ${b}, FALSE)`, t: "pred" };
      }
      case "now":
        return { sql: param(new Date(now).toISOString()), t: "text" };
      case "today":
        return { sql: param(dateInZone(now, target.timezone)), t: "text" };
      case "daysBetween": {
        const a = `SUBSTR(${text(a0, n.args[0])}, 1, 10)`;
        const b = `SUBSTR(${text(args[1], n.args[1])}, 1, 10)`;
        if (d === "sqlite") return { sql: `CAST(julianday(${b}) - julianday(${a}) AS INTEGER)`, t: "num" };
        if (d === "postgres") return { sql: `(CAST(${b} AS DATE) - CAST(${a} AS DATE))`, t: "num" };
        return { sql: `DATEDIFF(${b}, ${a})`, t: "num" };
      }
      case "abs":
        return { sql: `ABS(${num(a0, n.args[0])})`, t: "num" };
      case "coalesce": {
        const vs = args.map((c, i) => scalar(c, n.args[i]));
        const t = vs.find((c) => c.t !== "null")?.t ?? "null";
        return { sql: `COALESCE(${vs.map((c) => c.sql).join(", ")})`, t };
      }
      case "me":
        if (target.userId === undefined) return bad(n, msg("第 {pos} 个字符：不知道当前用户，me() 不能在这里用"));
        return { sql: param(target.userId), t: "text" };
      case "metric":
      case "daysInRow":
        return bad(n, msg("第 {pos} 个字符：{fn}() 要先算指标，不能下推到数据库"), { fn: n.fn });
    }
  };

  const agg = (n: Extract<Expr, { k: "agg" }>, cur: SqlTarget): C => {
    const L = cur.link?.(n.link);
    if (!L) return bad(n, msg("第 {pos} 个字符：当前对象类型没有关系「{name}」"), { name: n.link });
    const tables = cur.tables ?? DEFAULT_TABLES;
    const k = ++aliasN;
    const la = `ol${k}`;
    const lo = `oo${k}`;
    const inner = L.target(lo);
    const [near, far] = L.dir === "out" ? ["fromId", "toId"] : ["toId", "fromId"];
    const parts = [
      `${la}.${q("workspaceId")} = ${cur.alias}.${q("workspaceId")}`,
      `${la}.${q("link")} = ${param(L.link)}`,
      `${la}.${q(near)} = ${cur.alias}.${q("id")}`,
      `${la}.${q("deletedAt")} IS NULL`,
      // 对端没有存储行（live 对象，按确定性 _oid 关联）照样算一条，属性为 NULL；对端软删了不算（与 server/ontology/objects.ts 的 loadPeers 一致）
      `(${lo}.${q("id")} IS NULL OR ${lo}.${q("deletedAt")} IS NULL)`,
    ];
    if (n.cond) parts.push(pred(comp(n.cond, inner, true), n.cond));
    const body = `FROM ${q(tables.links)} ${la} LEFT JOIN ${q(tables.objects)} ${lo} ON ${lo}.${q("id")} = ${la}.${q(far)} WHERE ${parts.join(" AND ")}`;
    if (n.fn === "exists") return { sql: `EXISTS (SELECT 1 ${body})`, t: "pred" };
    if (n.fn === "count") return { sql: `(SELECT COUNT(*) ${body})`, t: "num" };
    const p = inner.prop(n.prop!);
    if (!p) return bad(n, msg("第 {pos} 个字符：关系对端没有属性「{name}」"), { name: n.prop! });
    if (n.fn === "sum") {
      if (p.kind !== "num") bad(n, msg("第 {pos} 个字符：这里要是数字"));
      return { sql: `(SELECT COALESCE(SUM(${p.sql}), 0) ${body})`, t: "num" };
    }
    if (p.kind === "list" || p.kind === "json") bad(n, msg("第 {pos} 个字符：这里要是数字"));
    return { sql: `(SELECT ${n.fn.toUpperCase()}(${p.sql}) ${body})`, t: p.kind };
  };

  const root = comp(e, target, false);
  const sql = pred(root, e);
  // 按出现顺序登记参数
  return sql.replace(new RegExp(`${MARK}(\\d+)${MARK}`, "g"), (_, i: string) => {
    const { v, text } = vals[Number(i)];
    const ph = s.p(v);
    return text && d === "postgres" ? `CAST(${ph} AS TEXT)` : ph;
  });
}

// ---------------------------------------------------------------- onto_objects 上的默认 SqlTarget

export type TargetProperty = { name: string; type: string; slot?: string };

const SAFE_NAME = /^[a-z_][a-z0-9_]{0,79}$/;
const NUM_TYPES = new Set(["number", "currency", "percentage"]);
const SYSTEM_COLUMNS: Record<string, { column: string; kind: "num" | "text" }> = {
  _oid: { column: "id", kind: "text" },
  _key: { column: "key", kind: "text" },
  _type: { column: "type", kind: "text" },
  _origin: { column: "origin", kind: "text" },
  _createdAt: { column: "createdAt", kind: "num" },
  _updatedAt: { column: "updatedAt", kind: "num" },
  _sourceUpdatedAt: { column: "sourceUpdatedAt", kind: "num" },
  _syncedAt: { column: "syncedAt", kind: "num" },
  _version: { column: "version", kind: "num" },
  _deletedAt: { column: "deletedAt", kind: "num" },
};

/** value JSON 里取一个属性（JSON null 一律当 SQL NULL） */
export function jsonProp(s: Pick<SqlBuilder, "d" | "q">, alias: string, name: string, kind: SqlProp["kind"], valueColumn = "value"): string {
  if (!SAFE_NAME.test(name)) throw new ExprError(msg("没有属性「{name}」"), { name: name.slice(0, 60) });
  const v = `${alias}.${s.q(valueColumn)}`;
  const path = `'$."${name}"'`;
  if (s.d === "sqlite") return `json_extract(${v}, ${path})`;
  if (s.d === "postgres") {
    if (kind === "num") return `((${v}::jsonb ->> '${name}')::double precision)`;
    if (kind === "bool") return `(CASE (${v}::jsonb ->> '${name}') WHEN 'true' THEN 1 WHEN 'false' THEN 0 END)`;
    if (kind === "text") return `((${v}::jsonb ->> '${name}') COLLATE "C")`;
    return `NULLIF(${v}::jsonb -> '${name}', 'null'::jsonb)`;
  }
  if (kind === "num") return `JSON_VALUE(${v}, ${path} RETURNING DOUBLE)`;
  if (kind === "bool") return `(CASE JSON_VALUE(${v}, ${path}) WHEN 'true' THEN 1 WHEN 'false' THEN 0 END)`;
  const raw = `NULLIF(JSON_EXTRACT(${v}, ${path}), CAST('null' AS JSON))`;
  if (kind === "text") return `(JSON_UNQUOTE(${raw}) COLLATE utf8mb4_bin)`;
  return raw;
}

/**
 * onto_objects 一行的 SqlTarget：有 t / u / n 槽位的属性走槽位列，其余（含 d 槽位：那里存毫秒，表达式要 ISO 文本）走 value JSON。
 * links：关系名 → { link: 存储名, dir, properties: 对端属性 }。
 */
export function objectSqlTarget(
  s: Pick<SqlBuilder, "d" | "q">,
  o: {
    alias: string;
    properties: TargetProperty[];
    links?: Record<string, { link: string; dir: "out" | "in"; properties: TargetProperty[] }>;
    now?: number;
    timezone?: string;
    tables?: { objects: string; links: string };
    /** me() 的取值（分群） */
    userId?: string;
    /**
     * 虚拟属性 owner（P1 N2，类型配了负责人时给）：手动指定（onto_owners）优先，其次 property。
     * pushable = false（负责人还要沿关系继承或按规则算）时 owner 编不了，抛 ExprError，调用方改在内存里求值。
     */
    owner?: { property: string | null; pushable: boolean };
  },
): SqlTarget {
  const byName = new Map(o.properties.map((p) => [p.name, p]));
  const virtualOwner = !!o.owner && (!byName.has("owner") || o.owner.property === "owner");
  return {
    alias: o.alias,
    now: o.now,
    timezone: o.timezone,
    tables: o.tables,
    ...(o.userId !== undefined ? { userId: o.userId } : {}),
    prop(name) {
      if (name === "owner" && virtualOwner) {
        if (!o.owner!.pushable) return null;
        const p = o.owner!.property ? byName.get(o.owner!.property) : undefined;
        const fallback = p ? ownerPropSql(s, o.alias, p) : "NULL";
        const manual = `(SELECT oo.${s.q("userId")} FROM ${s.q("onto_owners")} oo WHERE oo.${s.q("workspaceId")} = ${o.alias}.${s.q("workspaceId")} AND oo.${s.q("objectId")} = ${o.alias}.${s.q("id")})`;
        return { sql: s.d === "mysql" ? `(COALESCE(${manual}, ${fallback}) COLLATE utf8mb4_bin)` : s.d === "postgres" ? `(COALESCE(${manual}, ${fallback}) COLLATE "C")` : `COALESCE(${manual}, ${fallback})`, kind: "text" };
      }
      const sys = Object.hasOwn(SYSTEM_COLUMNS, name) ? SYSTEM_COLUMNS[name] : undefined;
      if (sys) return { sql: `${o.alias}.${s.q(sys.column)}`, kind: sys.kind };
      const p = byName.get(name);
      if (!p) return null;
      const kind: SqlProp["kind"] = NUM_TYPES.has(p.type) ? "num" : p.type === "boolean" ? "bool" : p.type === "multi_select" ? "list" : p.type === "json" ? "json" : "text";
      if (p.slot && ((kind === "text" && /^[tu]\d$/.test(p.slot)) || ((kind === "num" || kind === "bool") && /^n\d$/.test(p.slot)))) return { sql: `${o.alias}.${s.q(p.slot)}`, kind };
      return { sql: jsonProp(s, o.alias, name, kind), kind };
    },
    link(name) {
      const l = o.links && Object.hasOwn(o.links, name) ? o.links[name] : undefined;
      if (!l) return null;
      return { link: l.link, dir: l.dir, target: (alias) => objectSqlTarget(s, { alias, properties: l.properties, now: o.now, timezone: o.timezone, tables: o.tables }) };
    },
  };
}

/** 负责人属性（成员 id）的文本取值：有 t / u 槽位走槽位列，否则读 value JSON */
function ownerPropSql(s: Pick<SqlBuilder, "d" | "q">, alias: string, p: TargetProperty): string {
  if (p.slot && /^[tu]\d$/.test(p.slot)) return `${alias}.${s.q(p.slot)}`;
  return jsonProp(s, alias, p.name, "text");
}
