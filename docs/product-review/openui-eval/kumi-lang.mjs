// 「OpenUI Lang 风格的紧凑卡片语法」原型（可丢弃，不接产品路径）。
// 语法就是 OpenUI Lang 1.0（spec/language.md）的子集：一行一条 `name = Component(位置参数…)`，root 在第一行，
// 解析直接用 @openuidev/lang-core 的 createParser / createStreamingParser（装在 /tmp/openui-proto，PROTO_DIR 指过去），
// 再把解析树转回和 show_card 一样的卡片 JSON（$ref / $calc 原样），交给同一套 parseCardSpec + resolveCard 核对。
//
// 组件（位置参数顺序 = 下面 props 的键顺序）：
//   Kpi(title, items, subtitle, note, sources, compare)          Item(label, value, unit, compare, goodWhen, period, field)   Cmp(value, label, period)
//   Table(title, columns, rows, subtitle, note, sources, compare, limit, limitQuote)   Col(key, label, type, unit, priority, period, field)
//   Row(cells, date, role)  —— cells 按列顺序
//   Chart(title, kind, x, series, rows, subtitle, unit, note, sources)   X(key, label, type)   Series(key, label, unit, period, field)
//   Diff(title, rows, subtitle, note, sources)   DiffRow(label, before, after, unit)
//   S("call_…") 一个步骤；R(step, "rows/0/value") 引用；Calc("ratio", [a, b]) 计算；RowsRef(R(step, "rows"), { 列: "/指针" }) 整行引用；P(from, to) 期间
import { createRequire } from "node:module";
import { join } from "node:path";

const PROTO = process.env.PROTO_DIR || "/tmp/openui-proto";
const req = createRequire(join(PROTO, "package.json"));
const core = req("@openuidev/lang-core");

const any = {};
const str = { type: "string" };
const num = { type: "number" };
const list = (ref) => ({ type: "array", items: ref ? { $ref: `#/$defs/${ref}` } : any });
const comp = (description, props, required) => ({ type: "object", description, properties: props, required });

const DEFS = {
  Kpi: comp("指标卡", { title: str, items: list("Item"), subtitle: str, note: str, sources: list("S"), compare: any }, ["title", "items"]),
  Item: comp("一个指标", { label: str, value: any, unit: str, compare: any, goodWhen: str, period: any, field: str }, ["label", "value"]),
  Cmp: comp("对比值", { value: any, label: str, period: any }, ["value"]),
  Table: comp("表格", { title: str, columns: list("Col"), rows: any, subtitle: str, note: str, sources: list("S"), compare: any, limit: num, limitQuote: str }, ["title", "columns", "rows"]),
  Col: comp("表格列", { key: str, label: str, type: str, unit: str, priority: num, period: any, field: str }, ["key", "label", "type"]),
  Row: comp("表格 / 图表的一行", { cells: list(), date: str, role: str }, ["cells"]),
  Chart: comp("图表", { title: str, kind: str, x: any, series: list("Series"), rows: any, subtitle: str, unit: str, note: str, sources: list("S") }, ["title", "kind", "x", "series", "rows"]),
  X: comp("横轴", { key: str, label: str, type: str }, ["key", "label"]),
  Series: comp("系列", { key: str, label: str, unit: str, period: any, field: str }, ["key", "label"]),
  Diff: comp("变更前后", { title: str, rows: list("DiffRow"), subtitle: str, note: str, sources: list("S") }, ["title", "rows"]),
  DiffRow: comp("一行变更", { label: str, before: any, after: any, unit: str }, ["label", "before", "after"]),
  S: comp("一个工具步骤", { id: str }, ["id"]),
  R: comp("引用步骤结果里的值", { step: any, path: str }, ["step", "path"]),
  Calc: comp("计算", { op: str, args: list() }, ["op", "args"]),
  RowsRef: comp("整行引用", { ref: any, map: any }, ["ref", "map"]),
  P: comp("期间", { from: str, to: str }, ["from", "to"]),
};
export const SCHEMA = { properties: Object.fromEntries(Object.keys(DEFS).map((k) => [k, { $ref: `#/$defs/${k}` }])), $defs: DEFS };
const ORDER = Object.fromEntries(Object.entries(DEFS).map(([k, v]) => [k, Object.keys(v.properties)]));

export const parser = () => core.createParser(SCHEMA);
export const streamingParser = () => core.createStreamingParser(SCHEMA);

// ---------------------------------------------------------------- JSON 卡片 → 紧凑语法（确定性，不手工挑写法）
const q = (s) => JSON.stringify(s);
function lit(v, ctx) {
  if (v === null || v === undefined) return "null";
  if (typeof v === "string") return q(v);
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  if (Array.isArray(v)) return `[${v.map((x) => lit(x, ctx)).join(", ")}]`;
  if (v.$ref !== undefined && v.map) return `RowsRef(${refExpr(v.$ref, ctx)}, ${lit(v.map, ctx)})`;
  if (v.$ref !== undefined) return refExpr(v.$ref, ctx);
  if (v.$calc) return `Calc(${q(v.$calc.op)}, [${v.$calc.args.map((a) => lit(a, ctx)).join(", ")}])`;
  if (typeof v.from === "string" && typeof v.to === "string" && Object.keys(v).length === 2) return `P(${q(v.from)}, ${q(v.to)})`;
  return `{${Object.entries(v).map(([k, x]) => `${/^[a-zA-Z_]\w*$/.test(k) ? k : q(k)}: ${lit(x, ctx)}`).join(", ")}}`;
}
function stepAlias(id, ctx) {
  if (!ctx.steps.has(id)) ctx.steps.set(id, `s${ctx.steps.size + 1}`);
  return ctx.steps.get(id);
}
function refExpr(ref, ctx) {
  const [id, ptr] = ref.split("#");
  return `R(${stepAlias(id, ctx)}, ${q((ptr ?? "").replace(/^\//, ""))})`;
}
function call(name, obj, ctx) {
  const keys = ORDER[name];
  const args = keys.map((k) => obj[k]);
  while (args.length && (args.at(-1) === undefined || args.at(-1) === null)) args.pop();
  return `${name}(${args.map((a) => (typeof a === "string" && a.startsWith("\u0000") ? a.slice(1) : lit(a, ctx))).join(", ")})`;
}
const raw = (s) => `\u0000${s}`;

export function toKumiLang(card) {
  const ctx = { steps: new Map() };
  const lines = [];
  const d = card.data;
  const sources = card.sources?.length ? raw(`[${card.sources.map((s) => stepAlias(s.stepId, ctx)).join(", ")}]`) : undefined;
  const top = { title: card.title, subtitle: card.subtitle, note: card.note, sources, compare: card.compare, limit: card.limit, limitQuote: card.limitQuote };
  const body = [];
  if (card.type === "kpi") {
    const names = d.items.map((_, i) => `i${i + 1}`);
    d.items.forEach((it, i) => body.push(`${names[i]} = ${call("Item", { ...it, compare: it.compare ? raw(call("Cmp", it.compare, ctx)) : undefined }, ctx)}`));
    lines.push(`root = ${call("Kpi", { ...top, items: raw(`[${names.join(", ")}]`) }, ctx)}`);
  } else if (card.type === "table") {
    const cols = d.columns.map((_, i) => `c${i + 1}`);
    d.columns.forEach((c, i) => body.push(`${cols[i]} = ${call("Col", c, ctx)}`));
    let rows;
    if (Array.isArray(d.rows)) {
      const names = d.rows.map((_, i) => `r${i + 1}`);
      d.rows.forEach((r, i) => body.push(`${names[i]} = ${call("Row", { cells: raw(`[${d.columns.map((c) => lit(r[c.key], ctx)).join(", ")}]`), date: r._date, role: r._role }, ctx)}`));
      rows = raw(`[${names.join(", ")}]`);
    } else rows = raw(lit(d.rows, ctx));
    lines.push(`root = ${call("Table", { ...top, columns: raw(`[${cols.join(", ")}]`), rows }, ctx)}`);
  } else if (card.type === "chart") {
    const keys = [d.x.key, ...d.series.map((s) => s.key)];
    let rows;
    if (Array.isArray(d.rows)) {
      const names = d.rows.map((_, i) => `r${i + 1}`);
      d.rows.forEach((r, i) => body.push(`${names[i]} = ${call("Row", { cells: raw(`[${keys.map((k) => lit(r[k], ctx)).join(", ")}]`), date: r._date, role: r._role }, ctx)}`));
      rows = raw(`[${names.join(", ")}]`);
    } else rows = raw(lit(d.rows, ctx));
    lines.push(`root = ${call("Chart", { ...top, kind: d.kind, x: raw(call("X", d.x, ctx)), series: raw(`[${d.series.map((s) => call("Series", s, ctx)).join(", ")}]`), rows, unit: d.unit }, ctx)}`);
  } else if (card.type === "diff") {
    const names = d.rows.map((_, i) => `r${i + 1}`);
    d.rows.forEach((r, i) => body.push(`${names[i]} = ${call("DiffRow", r, ctx)}`));
    lines.push(`root = ${call("Diff", { ...top, rows: raw(`[${names.join(", ")}]`) }, ctx)}`);
  } else throw new Error(`原型没覆盖 ${card.type}`);
  // 步骤别名在第二行起（引用先于定义也行，OpenUI 允许前向引用；放前面是为了流式时行里的 R(s1, …) 一到就能解析）
  for (const [id, alias] of ctx.steps) lines.push(`${alias} = S(${q(id)})`);
  return [...lines, ...body].join("\n");
}

// ---------------------------------------------------------------- 解析树 → 卡片 JSON
const isEl = (v) => v && typeof v === "object" && v.type === "element";
function value(v) {
  if (isEl(v)) {
    const p = v.props;
    switch (v.typeName) {
      case "R":
        return { $ref: `${isEl(p.step) ? p.step.props.id : p.step}#/${p.path}` };
      case "Calc":
        return { $calc: { op: p.op, args: (p.args ?? []).map(value) } };
      case "RowsRef":
        return { ...value(p.ref), map: p.map };
      case "P":
        return { from: p.from, to: p.to };
      case "Cmp":
        return clean({ value: value(p.value), label: p.label, period: value(p.period) });
      case "S":
        return { stepId: p.id };
      default:
        return clean(Object.fromEntries(Object.entries(p).map(([k, x]) => [k, value(x)])));
    }
  }
  if (Array.isArray(v)) return v.filter((x) => x !== null && x !== undefined).map(value);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, value(x)]));
  return v;
}
function clean(o) {
  return Object.fromEntries(Object.entries(o).filter(([, x]) => x !== undefined && x !== null));
}
function rowsOf(rows, keys) {
  if (!Array.isArray(rows)) return value(rows);
  return rows.filter(isEl).map((r) => clean({ ...Object.fromEntries(keys.map((k, i) => [k, value(r.props.cells?.[i])])), _date: r.props.date, _role: r.props.role }));
}

/** 解析结果的根 → show_card 参数（形状同 samples.mjs 的 CARDS）；根还没出来时 null */
export function toCard(root) {
  if (!isEl(root)) return null;
  const p = root.props;
  const top = clean({ title: p.title, subtitle: p.subtitle, note: p.note, compare: value(p.compare), limit: p.limit, limitQuote: p.limitQuote });
  const sources = Array.isArray(p.sources) ? p.sources.filter(isEl).map(value) : undefined;
  let card;
  if (root.typeName === "Kpi") card = { type: "kpi", ...top, data: { items: (p.items ?? []).filter(isEl).map(value) } };
  else if (root.typeName === "Table") {
    const columns = (p.columns ?? []).filter(isEl).map(value);
    card = { type: "table", ...top, data: { columns, rows: rowsOf(p.rows, columns.map((c) => c.key)) } };
  } else if (root.typeName === "Chart") {
    const x = value(p.x);
    const series = (p.series ?? []).filter(isEl).map(value);
    card = { type: "chart", ...top, data: clean({ kind: p.kind, x, series, rows: rowsOf(p.rows, [x?.key, ...series.map((s) => s.key)]), unit: p.unit }) };
  } else if (root.typeName === "Diff") card = { type: "diff", ...top, data: { rows: (p.rows ?? []).filter(isEl).map(value) } };
  else return null;
  if (sources?.length) card.sources = sources;
  return card;
}

export function parseKumiLang(text) {
  const r = parser().parse(text);
  return { card: toCard(r.root), errors: r.meta.errors, unresolved: r.meta.unresolved, incomplete: r.meta.incomplete };
}
