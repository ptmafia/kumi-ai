/**
 * 发布检查的问题给营销人员看（真实模型走查 9 阻断 1）：参数里的英文名换成标题（「cost_per_engagement」→「单次互动成本」）。
 * 只看路径指向定义条目的问题（types.* / links.* / measures.* / metrics.* / constraints.* / actions.* / guidance.*）；
 * 路径和参数里的名字原样留在 path（给搭建模式按名字改），只换显示用的参数。纯函数。
 */
import type { Issue } from "./issues.ts";
import { isMetricReuse, type MetricDef, type OntologyDef } from "./types.ts";

type Named = { name?: string; title?: string; message?: string; text?: string };

/** 定义里所有名字 → 标题（类型、关系、度量、指标、动作；验证规则用提示语；属性按「类型.属性」） */
export function titleIndex(...defs: (OntologyDef | null | undefined)[]): Map<string, string> {
  const out = new Map<string, string>();
  const put = (name: unknown, title: unknown) => {
    if (typeof name === "string" && name && typeof title === "string" && title && title !== name && !out.has(name)) out.set(name, title);
  };
  for (const d of defs) {
    if (!d) continue;
    for (const t of d.types ?? []) {
      put(t.name, t.title);
      for (const p of t.properties ?? []) put(`${t.name}.${p.name}`, p.title);
    }
    for (const x of (d.links ?? []) as Named[]) put(x.name, x.title);
    for (const x of (d.metrics ?? []).filter((m) => !isMetricReuse(m)) as MetricDef[]) put(x.name, x.title);
    for (const x of (d.measures ?? []) as Named[]) put(x.name, x.title);
    for (const x of (d.actions ?? []) as Named[]) put(x.name, x.title);
    for (const x of (d.constraints ?? []) as Named[]) put(x.name, x.title || x.message);
  }
  return out;
}

const LISTS = new Set(["types", "links", "measures", "metrics", "constraints", "actions", "guidance", "groupingRules"]);
const KEYS = ["name", "type", "a", "b", "base", "dim", "measure", "metric", "from", "to"];

/**
 * 拆问题路径：「types.<类型>.properties.<属性>」。场景里的名字本身带点（member_points.member），不能按点切
 * （走查 10：个人信息同意按钮拿到「member_points」，同意接口 400、界面露标识名）。
 */
export function splitIssuePath(path: string): { head: string; entity: string; sub?: string; prop?: string } {
  const dot = path.indexOf(".");
  if (dot < 0) return { head: path, entity: "" };
  const head = path.slice(0, dot);
  const rest = path.slice(dot + 1);
  const m = /^(.+?)\.(properties|sources|dimensions|parameters|numerator|denominator|measure|check|on|from|to|expr|filter|keys)(?:\.([^.]+))?(?:\..*)?$/.exec(rest);
  if (m) return { head, entity: m[1], sub: m[2], ...(m[3] !== undefined ? { prop: m[3] } : {}) };
  return { head, entity: rest };
}

/** 一条问题的参数换成标题 */
export function titledIssue(i: Issue, idx: Map<string, string>): Issue {
  const { head, entity, sub, prop } = splitIssuePath(i.path);
  if (!LISTS.has(head) || !i.params) return i;
  const params = { ...i.params };
  let changed = false;
  for (const k of KEYS) {
    const v = params[k];
    if (typeof v !== "string" || !v) continue;
    // 类型下的属性：types.campaign.properties.status 里的 name = status
    const key = head === "types" && sub === "properties" && prop && k === "name" && v === prop ? `${entity}.${v}` : v;
    const parts = v.includes(".") ? v.split(".").map((part, n, all) => idx.get(n ? `${all.slice(0, n).join(".")}.${part}` : part)) : [];
    const title = idx.get(key) ?? (parts.some(Boolean) ? parts.map((x, n) => x ?? v.split(".")[n]).join(" · ") : undefined);
    if (title && title !== v) {
      params[k] = title;
      changed = true;
    }
  }
  return changed ? { ...i, params } : i;
}

export const titledIssues = (list: Issue[], ...defs: (OntologyDef | null | undefined)[]): Issue[] => {
  const idx = titleIndex(...defs);
  return list.map((i) => titledIssue(i, idx));
};
