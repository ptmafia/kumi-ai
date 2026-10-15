/**
 * 本体表达式语言（设计 §1.4；计划 §A.6、M1-2）：验证规则、度量过滤、动作前置条件、状态守卫共用的白名单子集。
 * 自写词法 / 语法分析，不用 eval / Function。同一份 AST 在 JS 里求值（evalExpr），也能编成两种数据库的 SQL
 * （server/ontology/expr-sql.ts）。
 *
 * 语法：字面量（数字、'字符串' / "字符串"、true、false、null）| 属性名 | this.x | old.x | params.x | object.x
 *       == != < <= > >= | && || ! | + - * / | x in [..] | 括号
 * 函数：len lower contains startsWith now today daysBetween coalesce abs
 * 分群专用（P1 §A.1，作用域给了才能用）：metric('指标'[, '期间']) daysInRow('指标', '<', 1.5) me()，以及虚拟属性 owner；
 *   广告活动的分群与自动规则还能用 stock()：这个活动主推商品现在的可售库存（按落地页或「活动主推商品」对照表对上，server/ontology/context/stock.ts）。
 *   metric / daysInRow 不在表达式里算：segments.ts 先按对象预取，求值时从环境取（ExprEnv.metric / daysInRow）；SQL 不能下推。
 * 一跳聚合：count(link.r[, 条件]) | exists(link.r[, 条件]) | sum / min / max(link.r, 属性[, 条件])
 *   聚合的属性与条件里，裸属性名指关系对端的对象；this.x 仍指当前对象。
 * 限制：长度 ≤ 1000、节点 ≤ 200；没有循环，不能跨两跳。
 *
 * 取值规则（JS 与 SQL 一致）：
 * - null 参与 + - * / 结果是 null；除数为 0 结果是 null。
 * - == / != 对 null 安全（null == null 为真）；< <= > >= 有一边是 null 时为假。
 * - 真假判断只认 true；null 当假。
 * - 日期、时间按 ISO 字符串比较；today() 是指定时区的 YYYY-MM-DD，now() 是 UTC 的 ISO 时间。
 * - daysBetween(a, b) = b 的日期 − a 的日期（天，取各自前 10 位）。
 */
import { msg, type Params } from "../i18n/index.ts";
import { SYSTEM_PROPS } from "./types.ts";
import { isPeriodName } from "./time.ts";

// ---------------------------------------------------------------- AST

export type BinOp = "==" | "!=" | "<" | "<=" | ">" | ">=" | "&&" | "||" | "+" | "-" | "*" | "/";
export type RefRoot = "this" | "old" | "params" | "object";
export type AggFn = "count" | "sum" | "min" | "max" | "exists";
export type FnName = "len" | "lower" | "contains" | "startsWith" | "now" | "today" | "daysBetween" | "coalesce" | "abs" | "metric" | "daysInRow" | "me" | "stock";

export type Expr =
  | { k: "lit"; v: string | number | boolean | null; pos: number }
  | { k: "prop"; name: string; pos: number }
  | { k: "ref"; root: RefRoot; name: string; pos: number }
  | { k: "un"; op: "!" | "-"; x: Expr; pos: number }
  | { k: "bin"; op: BinOp; l: Expr; r: Expr; pos: number }
  | { k: "in"; x: Expr; list: Expr[]; pos: number }
  | { k: "call"; fn: FnName; args: Expr[]; pos: number }
  | { k: "agg"; fn: AggFn; link: string; prop?: string; cond?: Expr; pos: number };

export const EXPR_MAX_LENGTH = 1000;
export const EXPR_MAX_NODES = 200;
export const REGEX_MAX_LENGTH = 200;

/** 表达式错误：message 是中文源文案（msg 标过），params 里 pos 是从 1 起的字符位置 */
export class ExprError extends Error {
  constructor(
    message: string,
    readonly params: Params = {},
    readonly pos?: number,
  ) {
    super(message);
    this.name = "ExprError";
  }
}

export type ExprIssue = { message: string; params?: Params; pos?: number };

const FNS: Record<FnName, [number, number]> = {
  len: [1, 1],
  lower: [1, 1],
  contains: [2, 2],
  startsWith: [2, 2],
  now: [0, 0],
  today: [0, 0],
  daysBetween: [2, 2],
  coalesce: [2, 10],
  abs: [1, 1],
  metric: [1, 2],
  daysInRow: [3, 3],
  me: [0, 0],
  stock: [0, 0],
};
/** 分群专用的函数：作用域没给就不能用 */
const SEGMENT_FNS = new Set<FnName>(["metric", "daysInRow", "me", "stock"]);
/** daysInRow 的比较符 */
export const DAYS_IN_ROW_OPS = ["<", "<=", ">", ">="] as const;
export type DaysInRowOp = (typeof DAYS_IN_ROW_OPS)[number];
const AGGS: AggFn[] = ["count", "sum", "min", "max", "exists"];
const ROOTS: RefRoot[] = ["this", "old", "params", "object"];
const RESERVED = new Set(["true", "false", "null", "in", "link", ...ROOTS]);

// ---------------------------------------------------------------- 词法

type Tok = { t: "num" | "str" | "id" | "op" | "eof"; v: string; n?: number; pos: number };
const OPS2 = ["==", "!=", "<=", ">=", "&&", "||"];
const OPS1 = "<>!+-*/()[],.";

function lex(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    const pos = i;
    if (/[0-9]/.test(c) || (c === "." && /[0-9]/.test(src[i + 1] ?? ""))) {
      const m = /^(?:[0-9]+(?:\.[0-9]+)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?/.exec(src.slice(i))!;
      const n = Number(m[0]);
      if (!Number.isFinite(n)) throw new ExprError(msg("第 {pos} 个字符：数字太大"), { pos: pos + 1 }, pos);
      out.push({ t: "num", v: m[0], n, pos });
      i += m[0].length;
      continue;
    }
    if (c === "'" || c === '"') {
      let s = "";
      let j = i + 1;
      for (;;) {
        if (j >= src.length) throw new ExprError(msg("第 {pos} 个字符：字符串没有结束引号"), { pos: pos + 1 }, pos);
        const ch = src[j];
        if (ch === c) break;
        if (ch === "\\") {
          const e = src[j + 1];
          if (e === undefined) throw new ExprError(msg("第 {pos} 个字符：字符串没有结束引号"), { pos: pos + 1 }, pos);
          s += e === "n" ? "\n" : e === "t" ? "\t" : e;
          j += 2;
          continue;
        }
        s += ch;
        j++;
      }
      out.push({ t: "str", v: s, pos });
      i = j + 1;
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i))!;
      out.push({ t: "id", v: m[0], pos });
      i += m[0].length;
      continue;
    }
    const two = src.slice(i, i + 2);
    if (OPS2.includes(two)) {
      out.push({ t: "op", v: two, pos });
      i += 2;
      continue;
    }
    if (OPS1.includes(c)) {
      out.push({ t: "op", v: c, pos });
      i++;
      continue;
    }
    if (c === "=") throw new ExprError(msg("第 {pos} 个字符：比较相等要写 =="), { pos: pos + 1 }, pos);
    if (c === "&" || c === "|") throw new ExprError(msg("第 {pos} 个字符：「且」写 &&，「或」写 ||"), { pos: pos + 1 }, pos);
    throw new ExprError(msg("第 {pos} 个字符：不认识的符号「{text}」"), { pos: pos + 1, text: c }, pos);
  }
  out.push({ t: "eof", v: "", pos: src.length });
  return out;
}

// ---------------------------------------------------------------- 语法

/** 解析表达式；不合法时抛 ExprError（带位置） */
export function parseExpr(src: string): Expr {
  if (typeof src !== "string" || !src.trim()) throw new ExprError(msg("表达式是空的"));
  if (src.length > EXPR_MAX_LENGTH) throw new ExprError(msg("表达式太长：最多 {max} 个字符"), { max: EXPR_MAX_LENGTH });
  const toks = lex(src);
  let i = 0;
  let nodes = 0;
  let inAgg = false;
  const peek = () => toks[i];
  const next = () => toks[i++];
  const isOp = (v: string) => peek().t === "op" && peek().v === v;
  const fail = (tok: Tok, message: string, params: Params = {}): never => {
    throw new ExprError(message, { pos: tok.pos + 1, ...params }, tok.pos);
  };
  const node = <T extends Expr>(e: T): T => {
    if (++nodes > EXPR_MAX_NODES) throw new ExprError(msg("表达式太复杂：最多 {max} 个节点"), { max: EXPR_MAX_NODES });
    return e;
  };
  const expect = (v: string) => {
    const t = next();
    if (t.t !== "op" || t.v !== v) fail(t, msg("第 {pos} 个字符：这里应该是「{want}」"), { want: v });
  };
  const ident = (): Tok => {
    const t = next();
    if (t.t !== "id") fail(t, msg("第 {pos} 个字符：这里应该是名字"));
    return t;
  };

  const binLevel = (ops: string[], sub: () => Expr) => (): Expr => {
    let l = sub();
    while (peek().t === "op" && ops.includes(peek().v)) {
      const t = next();
      const r = sub();
      l = node({ k: "bin", op: t.v as BinOp, l, r, pos: t.pos });
    }
    return l;
  };

  const primary = (): Expr => {
    const t = next();
    if (t.t === "num") return node({ k: "lit", v: t.n!, pos: t.pos });
    if (t.t === "str") return node({ k: "lit", v: t.v, pos: t.pos });
    if (t.t === "op" && t.v === "(") {
      const e = expr();
      expect(")");
      return e;
    }
    if (t.t === "op" && t.v === "[") fail(t, msg("第 {pos} 个字符：列表只能写在 in 后面"));
    if (t.t === "eof") fail(t, msg("第 {pos} 个字符：表达式没写完"));
    if (t.t !== "id") fail(t, msg("第 {pos} 个字符：这里不能是「{text}」"), { text: t.v });
    if (t.v === "true" || t.v === "false") return node({ k: "lit", v: t.v === "true", pos: t.pos });
    if (t.v === "null") return node({ k: "lit", v: null, pos: t.pos });
    if (isOp("(")) return call(t);
    if (t.v === "link") fail(t, msg("第 {pos} 个字符：link.关系名 只能写在 count / sum / min / max / exists 里"));
    if (t.v === "in") fail(t, msg("第 {pos} 个字符：in 前面要有值"));
    let e: Expr;
    if ((ROOTS as string[]).includes(t.v)) {
      if (!isOp(".")) fail(t, msg("第 {pos} 个字符：{root} 后面要写 .属性名"), { root: t.v });
      next();
      const p = ident();
      e = node({ k: "ref", root: t.v as RefRoot, name: p.v, pos: t.pos });
    } else e = node({ k: "prop", name: t.v, pos: t.pos });
    if (isOp(".")) fail(peek(), msg("第 {pos} 个字符：不能跨两跳取值；跨关系要用 count / sum / min / max / exists(link.关系名)"));
    return e;
  };

  const call = (t: Tok): Expr => {
    next(); // (
    if ((AGGS as string[]).includes(t.v) && peek().t === "id" && peek().v === "link") return agg(t);
    if (t.v === "count" || t.v === "sum" || t.v === "exists") fail(t, msg("第 {pos} 个字符：{fn} 的第一个参数要是 link.关系名"), { fn: t.v });
    if (!Object.hasOwn(FNS, t.v)) fail(t, msg("第 {pos} 个字符：不认识的函数「{fn}」"), { fn: t.v });
    const fn = t.v as FnName;
    const args: Expr[] = [];
    if (!isOp(")")) {
      for (;;) {
        args.push(expr());
        if (isOp(",")) {
          next();
          continue;
        }
        break;
      }
    }
    expect(")");
    const [min, max] = FNS[fn];
    if (args.length < min || args.length > max) fail(t, msg("第 {pos} 个字符：{fn} 的参数个数不对"), { fn });
    return node({ k: "call", fn, args, pos: t.pos });
  };

  const agg = (t: Tok): Expr => {
    if (inAgg) fail(t, msg("第 {pos} 个字符：不能跨两跳：聚合里不能再聚合"));
    next(); // link
    if (!isOp(".")) fail(peek(), msg("第 {pos} 个字符：link 后面要写 .关系名"));
    next();
    let link = ident().v;
    // 场景里的关系可以写全名「slug.name」
    if (isOp(".")) {
      next();
      link += "." + ident().v;
    }
    if (isOp(".")) fail(peek(), msg("第 {pos} 个字符：不能跨两跳取值；跨关系要用 count / sum / min / max / exists(link.关系名)"));
    const fn = t.v as AggFn;
    let prop: string | undefined;
    let cond: Expr | undefined;
    inAgg = true;
    if (fn === "sum" || fn === "min" || fn === "max") {
      if (!isOp(",")) fail(peek(), msg("第 {pos} 个字符：{fn} 要写成 {fn}(link.关系名, 属性)"), { fn });
      next();
      prop = ident().v;
      if (RESERVED.has(prop)) fail(toks[i - 1], msg("第 {pos} 个字符：{fn} 的第二个参数要是关系对端的属性名"), { fn });
    }
    if (isOp(",")) {
      next();
      cond = expr();
    }
    inAgg = false;
    expect(")");
    return node({ k: "agg", fn, link, ...(prop ? { prop } : {}), ...(cond ? { cond } : {}), pos: t.pos });
  };

  const unary = (): Expr => {
    if (isOp("!") || isOp("-")) {
      const t = next();
      const x = unary();
      if (t.v === "-" && x.k === "lit" && typeof x.v === "number") return { ...x, v: -x.v, pos: t.pos };
      return node({ k: "un", op: t.v as "!" | "-", x, pos: t.pos });
    }
    return primary();
  };
  const mul = binLevel(["*", "/"], unary);
  const add = binLevel(["+", "-"], mul);
  const rel = (): Expr => {
    let l = add();
    for (;;) {
      if (peek().t === "op" && ["<", "<=", ">", ">="].includes(peek().v)) {
        const t = next();
        l = node({ k: "bin", op: t.v as BinOp, l, r: add(), pos: t.pos });
      } else if (peek().t === "id" && peek().v === "in") {
        const t = next();
        expect("[");
        const list: Expr[] = [];
        if (!isOp("]")) {
          for (;;) {
            list.push(expr());
            if (isOp(",")) {
              next();
              continue;
            }
            break;
          }
        }
        expect("]");
        l = node({ k: "in", x: l, list, pos: t.pos });
      } else return l;
    }
  };
  const eq = binLevel(["==", "!="], rel);
  const and = binLevel(["&&"], eq);
  const or = binLevel(["||"], and);
  const expr = (): Expr => or();

  const e = expr();
  if (peek().t !== "eof") fail(peek(), msg("第 {pos} 个字符：多出来「{text}」"), { text: peek().v });
  return e;
}

/** 解析，失败时返回 issue 而不是抛错 */
export function tryParseExpr(src: string): { expr: Expr } | { issue: ExprIssue } {
  try {
    return { expr: parseExpr(src) };
  } catch (e) {
    if (e instanceof ExprError) return { issue: { message: e.message, params: e.params, pos: e.pos } };
    throw e;
  }
}

/** 遍历所有节点（含聚合条件） */
export function walkExpr(e: Expr, fn: (n: Expr, inAgg: boolean) => void, inAgg = false): void {
  fn(e, inAgg);
  switch (e.k) {
    case "un":
      return walkExpr(e.x, fn, inAgg);
    case "bin":
      walkExpr(e.l, fn, inAgg);
      return walkExpr(e.r, fn, inAgg);
    case "in":
      walkExpr(e.x, fn, inAgg);
      return e.list.forEach((x) => walkExpr(x, fn, inAgg));
    case "call":
      return e.args.forEach((x) => walkExpr(x, fn, inAgg));
    case "agg":
      if (e.cond) walkExpr(e.cond, fn, true);
  }
}

/** 表达式引用了什么：当前对象的属性、old / params / object 的键、关系；改名、依赖分析、lint 用 */
export function exprRefs(e: Expr): { props: string[]; old: string[]; params: string[]; object: string[]; links: string[] } {
  const props = new Set<string>();
  const old = new Set<string>();
  const params = new Set<string>();
  const object = new Set<string>();
  const links = new Set<string>();
  walkExpr(e, (n, inAgg) => {
    if (n.k === "prop" && !inAgg) props.add(n.name);
    if (n.k === "ref") (n.root === "this" ? props : n.root === "old" ? old : n.root === "params" ? params : object).add(n.name);
    if (n.k === "agg") links.add(n.link);
  });
  return { props: [...props], old: [...old], params: [...params], object: [...object], links: [...links] };
}

/** 分群预取用：表达式里的 metric() / daysInRow() 调用（去重、按出现顺序）、有没有用 me() 和 owner */
export type ExprCalls = { metrics: { name: string; period: string | null }[]; daysInRow: { name: string; op: string; value: number }[]; me: boolean; owner: boolean; stock: boolean };
export function exprCalls(e: Expr): ExprCalls {
  const out: ExprCalls = { metrics: [], daysInRow: [], me: false, owner: false, stock: false };
  const seen = new Set<string>();
  walkExpr(e, (n, inAgg) => {
    if (n.k === "prop" && n.name === "owner" && !inAgg) out.owner = true;
    if (n.k !== "call" || inAgg) return;
    if (n.fn === "me") out.me = true;
    if (n.fn === "stock") out.stock = true;
    const lit = (i: number) => (n.args[i]?.k === "lit" ? (n.args[i] as { v: unknown }).v : undefined);
    if (n.fn === "metric" && typeof lit(0) === "string") {
      const period = typeof lit(1) === "string" ? (lit(1) as string) : null;
      const key = `m\n${lit(0)}\n${period}`;
      if (!seen.has(key)) (seen.add(key), out.metrics.push({ name: lit(0) as string, period }));
    }
    if (n.fn === "daysInRow" && typeof lit(0) === "string" && typeof lit(1) === "string" && typeof lit(2) === "number") {
      const key = `d\n${lit(0)}\n${lit(1)}\n${lit(2)}`;
      if (!seen.has(key)) (seen.add(key), out.daysInRow.push({ name: lit(0) as string, op: lit(1) as string, value: lit(2) as number }));
    }
  });
  return out;
}

// ---------------------------------------------------------------- 类型检查

export type ExprType = "string" | "number" | "boolean" | "date" | "datetime" | "list" | "json" | "null" | "any";

/**
 * 检查用的作用域。属性类型写属性的 type（text / number / date / multi_select…）或直接写 ExprType。
 * 系统属性（_oid、_createdAt…）自动可用。
 */
export type ExprScope = {
  /** 当前对象（裸属性名、this.x、old.x） */
  props: Record<string, string>;
  /** 允许 old.x（更新时的验证规则、动作） */
  old?: boolean;
  /** params.x：键 → 类型；"any" 不检查键；不给 = 不能用 */
  params?: Record<string, string> | "any";
  /** object.x（动作作用的对象）；不给 = 不能用 */
  object?: Record<string, string>;
  /** 关系名 → 对端对象的属性；不给 = 不能用一跳聚合 */
  links?: Record<string, Record<string, string>>;
  /** 分群：metric() / daysInRow() 能用的指标名；不给 = 不能用 */
  metrics?: string[];
  /** 分群、自动规则：能用 me() */
  me?: boolean;
  /** 分群：能用虚拟属性 owner（对象的负责人；类型自己有 owner 属性时仍指那个属性） */
  owner?: boolean;
  /** 广告活动的分群与自动规则：能用 stock()（主推商品现在的可售库存） */
  stock?: boolean;
};

const TYPE_OF: Record<string, ExprType> = {
  text: "string",
  long_text: "string",
  email: "string",
  user: "string",
  link: "string",
  phone: "string",
  identifier: "string",
  single_select: "string",
  number: "number",
  currency: "number",
  percentage: "number",
  date: "date",
  datetime: "datetime",
  boolean: "boolean",
  multi_select: "list",
  json: "json",
};
const SYSTEM_TYPES: Record<string, ExprType> = Object.fromEntries(
  SYSTEM_PROPS.map((p) => [p, p === "_oid" || p === "_key" || p === "_type" || p === "_origin" ? "string" : "number"]),
);

/** 属性类型 → 表达式类型 */
export function exprTypeOf(t: string): ExprType {
  return (Object.hasOwn(TYPE_OF, t) ? TYPE_OF[t] : undefined) ?? ((["string", "number", "boolean", "date", "datetime", "list", "json", "null", "any"] as string[]).includes(t) ? (t as ExprType) : "any");
}

/** 类型的中文名（错误文案里的 {want} / {type} / {left} / {right} 参数；界面显示前先 t() 这些参数） */
const TYPE_LABEL: Record<ExprType, string> = {
  string: msg("文本"),
  number: msg("数字"),
  boolean: msg("真假"),
  date: msg("日期"),
  datetime: msg("时间"),
  list: msg("多选"),
  json: "JSON",
  null: "null",
  any: msg("任意"),
};
export const exprTypeLabel = (t: ExprType) => TYPE_LABEL[t];
/** 错误参数里哪些是需要翻译的类型名 */
export const EXPR_LABEL_PARAMS = ["want", "type", "left", "right"] as const;

const isText = (t: ExprType) => t === "string" || t === "date" || t === "datetime";
const comparable = (a: ExprType, b: ExprType) => a === "any" || b === "any" || a === "null" || b === "null" || a === b || (isText(a) && isText(b));

/**
 * 类型与引用检查。expect = "boolean" 时要求结果是真假（验证规则、过滤、条件）。
 * 返回全部问题（不在第一个就停）。
 */
export function checkExpr(e: Expr, scope: ExprScope, expect?: ExprType): ExprIssue[] {
  const issues: ExprIssue[] = [];
  const add = (n: Expr, message: string, params: Params = {}) => issues.push({ message, params: { pos: n.pos + 1, ...params }, pos: n.pos });
  const propType = (props: Record<string, string>, name: string): ExprType | null => (Object.hasOwn(SYSTEM_TYPES, name) ? SYSTEM_TYPES[name] : Object.hasOwn(props, name) ? exprTypeOf(props[name]) : null);

  const want = (n: Expr, t: ExprType, ok: (t: ExprType) => boolean, label: string) => {
    if (t !== "any" && t !== "null" && !ok(t)) add(n, msg("第 {pos} 个字符：这里要是{want}，实际是{type}"), { want: label, type: TYPE_LABEL[t] });
  };

  const infer = (n: Expr, cur: Record<string, string>, inAgg: boolean): ExprType => {
    switch (n.k) {
      case "lit":
        return n.v === null ? "null" : typeof n.v === "number" ? "number" : typeof n.v === "boolean" ? "boolean" : "string";
      case "prop": {
        const t = propType(cur, n.name);
        if (t === null && n.name === "owner" && !inAgg && scope.owner) return "string";
        if (t === null) {
          add(n, inAgg ? msg("第 {pos} 个字符：关系对端没有属性「{name}」") : msg("第 {pos} 个字符：没有属性「{name}」"), { name: n.name });
          return "any";
        }
        return t;
      }
      case "ref": {
        if (n.root === "this" || n.root === "old") {
          if (n.root === "old" && !scope.old) {
            add(n, msg("第 {pos} 个字符：这里不能用 old（只有更新时的检查能用）"));
            return "any";
          }
          const t = propType(scope.props, n.name);
          if (t === null) add(n, msg("第 {pos} 个字符：没有属性「{name}」"), { name: n.name });
          return t ?? "any";
        }
        const src = n.root === "params" ? scope.params : scope.object;
        if (src === undefined) {
          add(n, msg("第 {pos} 个字符：这里不能用 {root}"), { root: n.root });
          return "any";
        }
        if (src === "any") return "any";
        if (!Object.hasOwn(src, n.name) && !(n.root === "object" && Object.hasOwn(SYSTEM_TYPES, n.name))) {
          add(n, msg("第 {pos} 个字符：{root} 里没有「{name}」"), { root: n.root, name: n.name });
          return "any";
        }
        return Object.hasOwn(src, n.name) ? exprTypeOf(src[n.name]) : SYSTEM_TYPES[n.name];
      }
      case "un": {
        const t = infer(n.x, cur, inAgg);
        if (n.op === "!") {
          want(n.x, t, (x) => x === "boolean", TYPE_LABEL.boolean);
          return "boolean";
        }
        want(n.x, t, (x) => x === "number", TYPE_LABEL.number);
        return "number";
      }
      case "bin": {
        const l = infer(n.l, cur, inAgg);
        const r = infer(n.r, cur, inAgg);
        if (n.op === "&&" || n.op === "||") {
          want(n.l, l, (x) => x === "boolean", TYPE_LABEL.boolean);
          want(n.r, r, (x) => x === "boolean", TYPE_LABEL.boolean);
          return "boolean";
        }
        if (n.op === "==" || n.op === "!=") {
          if (l === "list" || l === "json" || r === "list" || r === "json") {
            if (!(n.l.k === "lit" && n.l.v === null) && !(n.r.k === "lit" && n.r.v === null)) add(n, msg("第 {pos} 个字符：多选和 JSON 只能和 null 比较；判断是否包含用 contains"));
          } else if (!comparable(l, r)) add(n, msg("第 {pos} 个字符：{left}和{right}不能比较"), { left: TYPE_LABEL[l], right: TYPE_LABEL[r] });
          return "boolean";
        }
        if (n.op === "<" || n.op === "<=" || n.op === ">" || n.op === ">=") {
          const ordered = (x: ExprType) => x === "number" || isText(x);
          want(n.l, l, ordered, msg("数字、文本或日期"));
          want(n.r, r, ordered, msg("数字、文本或日期"));
          if (ordered(l) && ordered(r) && !comparable(l, r)) add(n, msg("第 {pos} 个字符：{left}和{right}不能比较"), { left: TYPE_LABEL[l], right: TYPE_LABEL[r] });
          return "boolean";
        }
        want(n.l, l, (x) => x === "number", TYPE_LABEL.number);
        want(n.r, r, (x) => x === "number", TYPE_LABEL.number);
        return "number";
      }
      case "in": {
        const x = infer(n.x, cur, inAgg);
        if (x === "list" || x === "json") add(n, msg("第 {pos} 个字符：多选和 JSON 不能用 in；判断是否包含用 contains"));
        for (const it of n.list) {
          const t = infer(it, cur, inAgg);
          if (!comparable(x, t)) add(it, msg("第 {pos} 个字符：{left}和{right}不能比较"), { left: TYPE_LABEL[x], right: TYPE_LABEL[t] });
        }
        return "boolean";
      }
      case "call": {
        if (SEGMENT_FNS.has(n.fn)) return segmentCall(n, inAgg);
        const a = n.args.map((x) => infer(x, cur, inAgg));
        switch (n.fn) {
          case "len":
            want(n.args[0], a[0], (x) => x === "string" || x === "list", msg("文本或多选"));
            return "number";
          case "lower":
            want(n.args[0], a[0], (x) => x === "string", TYPE_LABEL.string);
            return "string";
          case "contains":
            want(n.args[0], a[0], (x) => x === "string" || x === "list", msg("文本或多选"));
            want(n.args[1], a[1], (x) => x === "string", TYPE_LABEL.string);
            return "boolean";
          case "startsWith":
            want(n.args[0], a[0], (x) => x === "string", TYPE_LABEL.string);
            want(n.args[1], a[1], (x) => x === "string", TYPE_LABEL.string);
            return "boolean";
          case "now":
            return "datetime";
          case "today":
            return "date";
          case "daysBetween":
            want(n.args[0], a[0], isText, TYPE_LABEL.date);
            want(n.args[1], a[1], isText, TYPE_LABEL.date);
            return "number";
          case "abs":
            want(n.args[0], a[0], (x) => x === "number", TYPE_LABEL.number);
            return "number";
          case "coalesce": {
            let t: ExprType = "null";
            for (let i = 0; i < a.length; i++) {
              if (a[i] === "list" || a[i] === "json") add(n.args[i], msg("第 {pos} 个字符：coalesce 不能用于多选和 JSON"));
              else if (!comparable(t, a[i])) add(n.args[i], msg("第 {pos} 个字符：{left}和{right}不能比较"), { left: TYPE_LABEL[t], right: TYPE_LABEL[a[i]] });
              if (t === "null" || t === "any") t = a[i];
            }
            return t;
          }
        }
        return "any";
      }
      case "agg": {
        const lp = scope.links && Object.hasOwn(scope.links, n.link) ? scope.links[n.link] : undefined;
        if (!scope.links) {
          add(n, msg("第 {pos} 个字符：这里不能用 {fn}(link.…)"), { fn: n.fn });
          return n.fn === "exists" ? "boolean" : "number";
        }
        if (!lp) {
          add(n, msg("第 {pos} 个字符：当前对象类型没有关系「{name}」"), { name: n.link });
          return n.fn === "exists" ? "boolean" : "number";
        }
        let pt: ExprType = "number";
        if (n.prop) {
          const t = propType(lp, n.prop);
          if (t === null) add(n, msg("第 {pos} 个字符：关系对端没有属性「{name}」"), { name: n.prop });
          else if (n.fn === "sum") want(n, t, (x) => x === "number", TYPE_LABEL.number);
          else want(n, t, (x) => x === "number" || isText(x), msg("数字、文本或日期"));
          pt = t ?? "any";
        }
        if (n.cond) {
          const ct = infer(n.cond, lp, true);
          want(n.cond, ct, (x) => x === "boolean", TYPE_LABEL.boolean);
        }
        return n.fn === "exists" ? "boolean" : n.fn === "count" || n.fn === "sum" ? "number" : pt;
      }
    }
  };
  /** metric() / daysInRow() / me()：参数只能是字面量（要在求值前预取） */
  const segmentCall = (n: Extract<Expr, { k: "call" }>, inAgg: boolean): ExprType => {
    const out: ExprType = n.fn === "me" ? "string" : "number";
    if (inAgg) {
      add(n, msg("第 {pos} 个字符：关系对端不能用 {fn}()"), { fn: n.fn });
      return out;
    }
    if (n.fn === "me" ? !scope.me : n.fn === "stock" ? !scope.stock : !scope.metrics) {
      add(n, msg("第 {pos} 个字符：这里不能用 {fn}()"), { fn: n.fn });
      return out;
    }
    if (n.fn === "me" || n.fn === "stock") return out;
    const name = n.args[0];
    if (name.k !== "lit" || typeof name.v !== "string") add(name, msg("第 {pos} 个字符：{fn} 的第 {n} 个参数要写成带引号的名字"), { fn: n.fn, n: 1 });
    else if (!scope.metrics!.includes(name.v)) add(name, msg("第 {pos} 个字符：没有指标「{name}」"), { name: name.v });
    if (n.fn === "metric") {
      const p = n.args[1];
      if (p && (p.k !== "lit" || typeof p.v !== "string")) add(p, msg("第 {pos} 个字符：{fn} 的第 {n} 个参数要写成带引号的名字"), { fn: n.fn, n: 2 });
      else if (p && !isPeriodName(p.v)) add(p, msg("第 {pos} 个字符：期间「{period}」不认识"), { period: String((p as { v: unknown }).v) });
      return out;
    }
    const op = n.args[1];
    if (op.k !== "lit" || !(DAYS_IN_ROW_OPS as readonly unknown[]).includes(op.v)) add(op, msg("第 {pos} 个字符：daysInRow 的比较要写 <、<=、> 或 >="));
    const v = n.args[2];
    if (v.k !== "lit" || typeof v.v !== "number") add(v, msg("第 {pos} 个字符：{fn} 的第 {n} 个参数要写数字"), { fn: n.fn, n: 3 });
    return out;
  };
  const t = infer(e, scope.props, false);
  if (expect && t !== expect && t !== "any" && !(expect === "boolean" && t === "null")) issues.push({ message: msg("结果要是{want}，实际是{type}"), params: { want: TYPE_LABEL[expect], type: TYPE_LABEL[t] } });
  return issues;
}

/** 解析 + 检查，一步给出全部问题（定义校验用） */
export function lintExpr(src: string, scope: ExprScope, expect?: ExprType): ExprIssue[] {
  const r = tryParseExpr(src);
  return "issue" in r ? [r.issue] : checkExpr(r.expr, scope, expect);
}

// ---------------------------------------------------------------- 求值

export type ExprRecord = Record<string, unknown>;
export type ExprEnv = {
  /** 当前对象 */
  this: ExprRecord;
  /** 更新前的值；没有时 old.x 都是 null */
  old?: ExprRecord | null;
  params?: ExprRecord;
  object?: ExprRecord;
  /** 一跳聚合：关系名 → 对端对象（已排除删除的） */
  link?: (name: string) => ExprRecord[];
  /** now() / today() 用的时刻（毫秒）；默认 Date.now() */
  now?: number;
  /** today() 用的时区（IANA）；默认 UTC */
  timezone?: string;
  /** me()：当前查看的人 / 运行者 */
  userId?: string;
  /** metric(name, period)：当前对象预取好的指标值（period 没写时是 null，用分群的 window） */
  metric?: (name: string, period: string | null) => number | null;
  /** daysInRow(name, op, value)：当前对象到昨天为止连续满足条件的天数 */
  daysInRow?: (name: string, op: string, value: number) => number;
  /** stock()：当前广告活动主推商品现在的可售库存（几件商品取最少的；对不上商品时是 null，比较为假） */
  stock?: () => number | null;
};

const norm = (v: unknown) => (v === undefined ? null : v);
/** 只取自有属性（属性名叫 constructor 之类时不碰原型） */
const own = (r: ExprRecord | null | undefined, k: string): unknown => (r && Object.hasOwn(r, k) ? r[k] : null);
const asNum = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

function eqVal(a: unknown, b: unknown): boolean {
  a = norm(a);
  b = norm(b);
  if (a === null || b === null) return a === b;
  if (typeof a === "boolean" && typeof b === "number") return Number(a) === b;
  if (typeof b === "boolean" && typeof a === "number") return Number(b) === a;
  return a === b;
}

function ord(a: unknown, b: unknown): number | null {
  if (typeof a === "number" && typeof b === "number") return a < b ? -1 : a > b ? 1 : 0;
  if (typeof a === "string" && typeof b === "string") return a < b ? -1 : a > b ? 1 : 0;
  return null;
}

/** 指定时区的 YYYY-MM-DD */
export function dateInZone(ms: number, timezone = "UTC"): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(ms));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

function dayNumber(v: unknown): number | null {
  if (typeof v !== "string") return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(v);
  if (!m) return null;
  return Math.round(Date.UTC(+m[1], +m[2] - 1, +m[3]) / 86_400_000);
}

const codeLen = (s: string) => [...s].length;

/** 在 JS 里对一个对象求值。结果：数字、字符串、布尔或 null */
export function evalExpr(e: Expr, env: ExprEnv): unknown {
  return ev(e, env, env.this);
}

/** 求值并按「只有 true 算真」转成布尔（验证规则、条件用） */
export const evalBool = (e: Expr, env: ExprEnv): boolean => evalExpr(e, env) === true;

function ev(e: Expr, env: ExprEnv, cur: ExprRecord): unknown {
  switch (e.k) {
    case "lit":
      return e.v;
    case "prop":
      return norm(own(cur, e.name));
    case "ref": {
      const src = e.root === "this" ? env.this : e.root === "old" ? env.old : e.root === "params" ? env.params : env.object;
      return norm(own(src, e.name));
    }
    case "un": {
      const x = ev(e.x, env, cur);
      if (e.op === "!") return x !== true;
      const n = asNum(x);
      return n === null ? null : -n;
    }
    case "bin": {
      if (e.op === "&&") return ev(e.l, env, cur) === true && ev(e.r, env, cur) === true;
      if (e.op === "||") return ev(e.l, env, cur) === true || ev(e.r, env, cur) === true;
      const l = ev(e.l, env, cur);
      const r = ev(e.r, env, cur);
      switch (e.op) {
        case "==":
          return eqVal(l, r);
        case "!=":
          return !eqVal(l, r);
        case "<":
        case "<=":
        case ">":
        case ">=": {
          const c = ord(norm(l), norm(r));
          if (c === null) return false;
          return e.op === "<" ? c < 0 : e.op === "<=" ? c <= 0 : e.op === ">" ? c > 0 : c >= 0;
        }
      }
      const a = asNum(l);
      const b = asNum(r);
      if (a === null || b === null) return null;
      if (e.op === "+") return a + b;
      if (e.op === "-") return a - b;
      if (e.op === "*") return a * b;
      return b === 0 ? null : a / b;
    }
    case "in": {
      const x = norm(ev(e.x, env, cur));
      if (x === null) return false;
      return e.list.some((it) => eqVal(x, ev(it, env, cur)));
    }
    case "call": {
      const a = e.args.map((x) => norm(ev(x, env, cur)));
      switch (e.fn) {
        case "len":
          return typeof a[0] === "string" ? codeLen(a[0]) : Array.isArray(a[0]) ? a[0].length : null;
        case "lower":
          return typeof a[0] === "string" ? a[0].toLowerCase() : null;
        case "contains":
          if (typeof a[0] === "string" && typeof a[1] === "string") return a[0].includes(a[1]);
          if (Array.isArray(a[0]) && a[1] !== null) return a[0].some((x) => eqVal(x, a[1]));
          return false;
        case "startsWith":
          return typeof a[0] === "string" && typeof a[1] === "string" ? a[0].startsWith(a[1]) : false;
        case "now":
          return new Date(env.now ?? Date.now()).toISOString();
        case "today":
          return dateInZone(env.now ?? Date.now(), env.timezone);
        case "daysBetween": {
          const x = dayNumber(a[0]);
          const y = dayNumber(a[1]);
          return x === null || y === null ? null : y - x;
        }
        case "coalesce":
          return a.find((x) => x !== null) ?? null;
        case "abs": {
          const n = asNum(a[0]);
          return n === null ? null : Math.abs(n);
        }
        case "me":
          return env.userId ?? null;
        case "metric": {
          if (typeof a[0] !== "string" || !env.metric) return null;
          const v = env.metric(a[0], typeof a[1] === "string" ? a[1] : null);
          return asNum(v);
        }
        case "daysInRow": {
          if (typeof a[0] !== "string" || typeof a[1] !== "string" || typeof a[2] !== "number" || !env.daysInRow) return 0;
          return env.daysInRow(a[0], a[1], a[2]);
        }
        case "stock":
          return env.stock ? asNum(env.stock()) : null;
      }
      return null;
    }
    case "agg": {
      const rows = env.link ? env.link(e.link) : [];
      const hit = e.cond ? rows.filter((r) => ev(e.cond!, env, r) === true) : rows;
      if (e.fn === "count") return hit.length;
      if (e.fn === "exists") return hit.length > 0;
      const vals = hit.map((r) => norm(own(r, e.prop!))).filter((v) => v !== null);
      if (e.fn === "sum") return vals.reduce<number>((s, v) => s + (asNum(v) ?? 0), 0);
      let best: unknown = null;
      for (const v of vals) {
        const c = best === null ? null : ord(v, best);
        if (best === null || (c !== null && (e.fn === "min" ? c < 0 : c > 0))) best = v;
      }
      return best;
    }
  }
}

// ---------------------------------------------------------------- 正则（RE2 子集）

/**
 * 正则只允许 RE2 子集：不能有反向引用、回看 / 前瞻、嵌套量词（JS 引擎会回溯，嵌套量词可能卡死）；≤ 200 字符。
 * 合法返回 null，否则返回问题。属性的 pattern、映射的 regex、分组规则的 regex 都用它。
 */
export function checkRegex(src: string): ExprIssue | null {
  if (typeof src !== "string" || !src) return { message: msg("正则是空的") };
  if (src.length > REGEX_MAX_LENGTH) return { message: msg("正则太长：最多 {max} 个字符"), params: { max: REGEX_MAX_LENGTH } };
  if (/\\[1-9]|\\k</.test(src)) return { message: msg("正则不能用反向引用") };
  if (/\(\?<?[=!]/.test(src)) return { message: msg("正则不能用前瞻或回看") };
  // 带量词的分组后面又跟量词：(a+)+、(a*)*、(\d{2,})+ 这类
  if (/\((?:[^()\\]|\\.)*[+*}](?:[^()\\]|\\.)*\)(?:[+*]|\{\d*,)/.test(src))
    return { message: msg("正则不能嵌套量词") };
  try {
    new RegExp(src, "u");
  } catch {
    return { message: msg("正则写得不对：{pattern}"), params: { pattern: src.slice(0, 60) } };
  }
  return null;
}
