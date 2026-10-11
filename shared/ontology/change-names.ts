/**
 * 提交的变更里的名字 → 草稿里实际存的写法（走查 11 X2：读和写对名字用同一套规则）。
 *
 * describe_ontology / compute_metric 给出的是全名（member_points_11.order_amount_total_metric），场景草稿里有的条目存短名、
 * 有的存全名。写入时按 names.ts 的 resolveRef 统一换成草稿里存的写法，再交给 applyChanges 和结构校验：
 * - update / remove 的 name（以及 property / source / extension / owner 的 type、同义词 / AI 指令挂的对象）：解析不了就退回，
 *   列出能写的名字；有歧义也退回（不猜）；
 * - add 的 name 对上已有的条目时同样换成存的写法（不会因为全名 / 短名不同变成两条「重名」）；
 * - 表达式（度量 filter、分群 where、验证规则 check、分组 / 负责人规则的 where、负责人 from）里的 metric('…') / daysInRow('…')
 *   与 link.关系名 换成存的写法。
 * 退回文案是给模型看的中文。
 */
import { normalizeChange, parseOwner } from "./diff.ts";
import { parseName, refProblemText, resolveRef, scopedName, type NameKind, type NameScope } from "./names.ts";
import type { ChangeOp, OntologyDef } from "./types.ts";

const KIND_OF: Partial<Record<ChangeOp["kind"], NameKind>> = {
  type: "type",
  link: "link",
  measure: "measure",
  metric: "metric",
  action: "action",
  constraint: "constraint",
  segment: "segment",
  guidance: "guidance",
  groupingRule: "groupingRule",
};
// i18n-ignore：给模型看的工具错误
const KIND_LABEL: Record<NameKind, string> = { type: "对象类型", link: "关系", measure: "度量", metric: "指标", action: "动作", constraint: "验证规则", segment: "分群", guidance: "AI 指令", groupingRule: "分组规则" };

/** 字符串字面量之外的部分才改（'link.x' 写在引号里是普通文字） */
function outsideLiterals(src: string, f: (code: string) => string): string {
  return src
    .split(/('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")/)
    .map((part, i) => (i % 2 ? part : f(part)))
    .join("");
}

/** 表达式里的指标名、关系名换成草稿里存的写法（对不上的原样留着，交给结构校验报错） */
export function canonicalizeExpr(src: string, def: OntologyDef, scope: NameScope): string {
  if (typeof src !== "string" || !src) return src;
  const stored = (name: string, kind: NameKind) => {
    const r = resolveRef(def, scope, name, kind);
    return r.ok ? r.name : name;
  };
  // metric('x') / daysInRow('x')：第一个参数是带引号的指标名
  let out = src.replace(/\b(metric|daysInRow)(\s*\(\s*)(['"])([^'"]+)\3/g, (_m, fn: string, open: string, q: string, name: string) => `${fn}${open}${q}${stored(name, "metric")}${q}`);
  // link.关系名（可以带场景前缀）
  out = outsideLiterals(out, (code) =>
    code.replace(/\blink\.([a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)?)/g, (m, name: string) => {
      const r = resolveRef(def, scope, name, "link");
      if (r.ok) return `link.${r.name}`;
      // 「link.关系名.owner」（负责人 from）或「link.关系.属性」：只取第一段再试
      const first = name.split(".")[0];
      const r1 = name.includes(".") ? resolveRef(def, scope, first, "link") : null;
      return r1?.ok ? `link.${r1.name}${name.slice(first.length)}` : m;
    }),
  );
  return out;
}

type Problem = string;

/** 一条变更的 value 里的表达式字段换成存的写法 */
function canonicalizeValue(c: ChangeOp, def: OntologyDef, scope: NameScope): unknown {
  const v = c.value;
  if (!v || typeof v !== "object" || Array.isArray(v)) return v;
  const o = { ...(v as Record<string, unknown>) };
  const fix = (s: unknown) => (typeof s === "string" ? canonicalizeExpr(s, def, scope) : s);
  if (c.kind === "measure" && typeof o.filter === "string") o.filter = fix(o.filter);
  if (c.kind === "segment" && typeof o.where === "string") o.where = fix(o.where);
  if (c.kind === "constraint" && typeof o.check === "string") o.check = fix(o.check);
  if (c.kind === "groupingRule" && o.match && typeof o.match === "object") {
    const m = o.match as Record<string, unknown>;
    if (typeof m.where === "string") o.match = { ...m, where: fix(m.where) };
    if (typeof o.link === "string") {
      const r = resolveRef(def, scope, o.link, "link");
      if (r.ok) o.link = r.name;
    }
  }
  if (c.kind === "owner") {
    if (typeof o.from === "string") o.from = fix(o.from);
    if (Array.isArray(o.rules))
      o.rules = o.rules.map((r) => {
        const rr = r && typeof r === "object" ? (r as { match?: Record<string, unknown> }) : null;
        return rr?.match && typeof rr.match.where === "string" ? { ...rr, match: { ...rr.match, where: fix(rr.match.where) } } : r;
      });
  }
  return o;
}

/**
 * 把一批变更里的名字换成草稿里存的写法。problems 非空时整批退回（每条写清是哪个名字、可以写什么）。
 * def 是这批要套上去的草稿；scope.core 是公共本体（场景时）。
 */
export function canonicalizeChanges(changes: ChangeOp[], def: OntologyDef, scope: NameScope): { changes: ChangeOp[]; problems: Problem[] } {
  const problems: Problem[] = [];
  // 这批里新加的条目也算「已有」：同一批里先 add 再引用
  const out = changes.map((c0) => {
    let c: ChangeOp = { ...c0 };
    const kind = KIND_OF[c.kind];
    const resolveType = (name: string | undefined): string | undefined => {
      if (!name) return name;
      const r = resolveRef(def, scope, name, "type");
      if (r.ok) return r.name;
      // 同一批里新加的类型
      const added = changes.find((x) => x.kind === "type" && x.op === "add" && scopedName(scope.layer, scope.slug, x.name) === scopedName(scope.layer, scope.slug, name));
      if (added) return added.name;
      problems.push(refProblemText(r, KIND_LABEL.type));
      return name;
    };
    if (kind) {
      const r = resolveRef(def, scope, c.name, kind);
      if (r.ok) {
        // 场景里改公共本体的条目：名字写公共本体里的名字（splitCoreChanges 按它拆）；场景自己的：写草稿里存的写法
        c.name = r.name;
        const v = c.value as Record<string, unknown> | undefined;
        if (v && typeof v === "object" && !Array.isArray(v) && typeof v.name === "string" && v.name !== r.name) {
          const rv = resolveRef(def, scope, v.name, kind);
          if (rv.ok && rv.name === r.name) c.value = { ...v, name: r.name };
        }
      } else if (c.op !== "add" && !(c.kind === "type" && c.op === "update" && changes.some((x) => x.kind === "type" && x.op === "add" && x.name === c.name))) {
        // update / remove 要对上已有的条目
        problems.push(`${c.op === "remove" ? "删除" : "修改"}：${refProblemText(r, KIND_LABEL[kind])}`);
      } else if (r.reason === "ambiguous") problems.push(refProblemText(r, KIND_LABEL[kind]));
    }
    if (c.kind === "property" || c.kind === "source" || c.kind === "extension") c.type = resolveType(c.type);
    if (c.kind === "owner") {
      if (c.type) c.type = resolveType(c.type);
      else c.name = resolveType(c.name) ?? c.name;
      if (c.type && parseName(c.name).scope !== null) {
        const rn = resolveRef(def, scope, c.name, "type");
        if (rn.ok) c.name = rn.name;
      }
    }
    if ((c.kind === "synonym" || c.kind === "description") && c.name) {
      const o = parseOwner(c.name);
      if (o && (o.kind === "type" || o.kind === "property")) {
        const t = resolveType(o.type) ?? o.type;
        c.name = o.kind === "type" ? `type/${t}` : `property/${t}/${o.property}`;
      } else if (o?.kind === "metric") {
        const r = resolveRef(def, scope, o.metric, "metric");
        if (r.ok) c.name = `metric/${r.name}`;
      }
    }
    c = { ...c, value: canonicalizeValue(c, def, scope) };
    if (c.value === undefined) delete c.value;
    return c.name === c0.name && c.type === c0.type ? { ...c, id: c0.id, group: c0.group } : normalizeChange({ ...c, id: undefined, group: undefined } as never);
  });
  return { changes: out, problems: [...new Set(problems)] };
}
