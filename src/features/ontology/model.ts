/**
 * 本体界面的纯逻辑（node 测试直接加载）：状态文案、场景筛选、草稿差异的分组与标记、发布摘要、导入解析、场景标识建议。
 * 文案用 t()：node 里 t() 原样返回中文源文案。
 */
import { joinList, locale, t } from "@/lib/i18n";
import { msg } from "../../../shared/i18n/index.ts";
import { searchItems } from "../../../shared/match.ts";
import { diffDefs, parseOwner } from "../../../shared/ontology/diff.ts";
import { triggersPhrase } from "../../../shared/ontology/guidance-sentence.ts";
import { metricFormula, say } from "../../../shared/ontology/readable.ts";
import type { Issue } from "../../../shared/ontology/issues.ts";
import { parseDef } from "../../../shared/ontology/schema.ts";
import { SCENARIO_SLUG, isMetricReuse, metricKey, type ChangeKind, type ChangeOp, type MetricDef, type ObjectTypeDef, type OntologyDef } from "../../../shared/ontology/types.ts";
import type { Tone } from "@/components/StatusPill";
import { TYPE_LABEL } from "@/features/assets/tableModel";
import type { OntologyDetail, OntologySummary, PublishCheck } from "./types";

// ── 数量 ──

/**
 * 带数量的短语：英文单复数不同，1 用单独的源文案（与资产库「1 行 / {n} 行」同一做法）；中文、日文两条写法相同。
 * 源文案都用 msg() 写成字面量，i18n 扫描能收到。
 */
export const countOf = (n: number, one: string, many: string) => (n === 1 ? t(one) : t(many, { n }));

export const COUNT = {
  types: (n: number) => countOf(n, msg("1 个对象类型"), msg("{n} 个对象类型")),
  metrics: (n: number) => countOf(n, msg("1 个指标"), msg("{n} 个指标")),
  actions: (n: number) => countOf(n, msg("1 个动作"), msg("{n} 个动作")),
  properties: (n: number) => countOf(n, msg("1 个属性"), msg("{n} 个属性")),
  /** 范围里有这套本体的专用 Agent（单一主助手 S1-4：Kumi 不受限制，不算在内） */
  agentsScoped: (n: number) => countOf(n, msg("1 个 Agent 限定使用"), msg("{n} 个 Agent 限定使用")),
  usesCore: (n: number) => countOf(n, msg("引用 1 个公共类型"), msg("引用 {n} 个公共类型")),
  changes: (n: number) => countOf(n, msg("1 处变更"), msg("{n} 处变更")),
  moreIssues: (n: number) => countOf(n, msg("还有 1 个问题"), msg("还有 {n} 个问题")),
  extensionsAdded: (n: number) => countOf(n, msg("本场景加了 1 个扩展属性"), msg("本场景加了 {n} 个扩展属性")),
};

// ── 状态 ──

export const isEmptyDef = (d: OntologyDef | null | undefined): boolean =>
  !d ||
  (!d.types.length && !d.links.length && !d.constraints.length && !d.guidance.length && !d.measures.length && !d.metrics.length && !d.actions.length && !(d.uses ?? []).length && !Object.keys(d.extends ?? {}).length);

export type StatusKey = "empty" | "draft" | "dirty" | "published";

/**
 * 发布状态（设计 §5.0 / §5.1）：从没发布过、草稿是空的 → 还是空的；从没发布过但有草稿 → 草稿；
 * 发布过、草稿和已发布不一样 → 有未发布的修改；否则已发布。版本号单独显示（v3）。
 */
export function statusOf(o: { v: number; dirty: boolean; empty: boolean }): { key: StatusKey; label: string; tone: Tone } {
  if (o.v === 0 && o.empty) return { key: "empty", label: t("还是空的"), tone: "neutral" };
  if (o.v === 0) return { key: "draft", label: t("草稿"), tone: "neutral" };
  if (o.dirty) return { key: "dirty", label: t("有未发布的修改"), tone: "warn" };
  return { key: "published", label: t("已发布"), tone: "ok" };
}

/** 详情的状态：草稿哈希与已发布哈希不同 = 有未发布的修改 */
export function detailStatus(d: Pick<OntologyDetail, "data">) {
  const empty = isEmptyDef(d.data.draft);
  const dirty = d.data.v > 0 && d.data.draftHash !== d.data.publishedHash;
  return { empty, dirty, ...statusOf({ v: d.data.v, dirty, empty }) };
}

/** 列表摘要的状态（摘要里只有 types / metrics / actions 计数与 dirty） */
export function summaryStatus(s: Pick<OntologySummary, "v" | "dirty" | "types" | "metrics" | "actions" | "uses">) {
  return statusOf({ v: s.v, dirty: s.dirty, empty: !s.types && !s.metrics && !s.actions && !s.uses });
}

/** 版本号：从没发布过不写 */
export const versionLabel = (v: number) => (v > 0 ? `v${v}` : "");


// ── 总览 ──

/** 场景列表：搜索（名称、标识、说明）+「只看我负责的」 */
export function filterScenarios(list: OntologySummary[], o: { q: string; mine: boolean; userId: string }): OntologySummary[] {
  const own = o.mine ? list.filter((s) => s.ownerId === o.userId) : list;
  return searchItems(own, o.q, (s) => ({ name: s.name, description: s.description, keywords: [s.slug] }));
}

/** 场景一行的计数：引用公共本体 N 个类型 · 类型 / 指标 / 动作 ·（有的话）N 个 Agent 限定使用 */
/** 场景卡上的计数。「引用 N 个公共类型」对营销人太重（乔布斯评审 P2-10），只在展开「版本与发布状态」时写（details） */
export function scenarioCounts(s: Pick<OntologySummary, "uses" | "types" | "metrics" | "actions" | "agents">, o: { details?: boolean } = {}): string[] {
  return [...(o.details ? [COUNT.usesCore(s.uses)] : []), COUNT.types(s.types), COUNT.metrics(s.metrics), COUNT.actions(s.actions), ...(s.agents ? [COUNT.agentsScoped(s.agents)] : [])];
}

/**
 * 本体列表的「版本与发布状态」开关（乔布斯评审 P2-10）：版本号、未发布的修改、待处理、引用公共类型对营销人默认收起，展开才显示。
 * 收起时、能编辑的人有待处理的事：把数写在开关上，不至于错过。
 */
export function listDetailsToggleLabel(o: { expanded: boolean; pending: number; editable: boolean }): string {
  if (o.expanded) return t("收起版本与发布状态");
  return o.editable && o.pending > 0 ? t("显示版本与发布状态（{n} 项待处理）", { n: o.pending }) : t("显示版本与发布状态");
}

// ── 场景标识 ──

/** 从名称建议一个场景标识（只取英文字母和数字；中文名给空，让人自己填） */
export function suggestSlug(name: string): string {
  const s = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^[^a-z]+/, "")
    .replace(/_+$/, "")
    .slice(0, 24)
    .replace(/_+$/, "");
  return SCENARIO_SLUG.test(s) ? s : "";
}

export const slugProblem = (slug: string): string | null =>
  !slug ? t("请填写标识") : slug === "core" ? t("「core」留给公共本体，请换一个") : SCENARIO_SLUG.test(slug) ? null : t("用小写字母开头，只含小写字母、数字和下划线，2–24 个字");

// ── 草稿差异 ──

export type Mark = "added" | "changed" | "removed";

/** 一组变更里每个条目的标记：类型（含属性、来源、同义词、说明的改动）、关系、验证规则、说明、指标、动作 */
export type DiffMarks = {
  types: Map<string, Mark>;
  links: Map<string, Mark>;
  constraints: Map<string, Mark>;
  guidance: Map<string, Mark>;
  metrics: Map<string, Mark>;
  measures: Map<string, Mark>;
  actions: Map<string, Mark>;
  /** 类型下的属性：「类型/属性」→ 标记 */
  properties: Map<string, Mark>;
};

const opMark = (op: ChangeOp["op"]): Mark => (op === "add" ? "added" : op === "remove" ? "removed" : "changed");

export function diffMarks(changes: ChangeOp[]): DiffMarks {
  const m: DiffMarks = { types: new Map(), links: new Map(), constraints: new Map(), guidance: new Map(), metrics: new Map(), measures: new Map(), actions: new Map(), properties: new Map() };
  /** 类型自己被增删时以它为准；子项的改动只把类型标成「修改」 */
  const touchType = (name: string | undefined) => {
    if (name && !m.types.has(name)) m.types.set(name, "changed");
  };
  const metaOwner = (c: ChangeOp) => {
    const o = parseOwner(c.name);
    if (!o || o.kind === "def") return;
    if (o.kind === "type") touchType(o.type);
    else if (o.kind === "property") {
      touchType(o.type);
      if (!m.properties.has(`${o.type}/${o.property}`)) m.properties.set(`${o.type}/${o.property}`, "changed");
    } else if (!m.metrics.has(o.metric)) m.metrics.set(o.metric, "changed");
  };
  // 类型的增删先登记，子项后登记（不覆盖「新增」）
  for (const c of changes) if (c.kind === "type") m.types.set(c.name, opMark(c.op));
  for (const c of changes) {
    switch (c.kind) {
      case "property":
        m.properties.set(`${c.type}/${c.name}`, opMark(c.op));
        touchType(c.type);
        break;
      case "source":
      case "extension":
        touchType(c.type);
        break;
      case "synonym":
      case "description":
        metaOwner(c);
        break;
      case "link":
        m.links.set(c.name, opMark(c.op));
        break;
      case "constraint":
        m.constraints.set(c.name, opMark(c.op));
        break;
      case "guidance":
        m.guidance.set(c.name, opMark(c.op));
        break;
      case "metric":
        m.metrics.set(c.name, opMark(c.op));
        break;
      case "measure":
        m.measures.set(c.name, opMark(c.op));
        break;
      case "action":
        m.actions.set(c.name, opMark(c.op));
        break;
      default:
        break;
    }
  }
  return m;
}

/** 草稿相对已发布的差异（从没发布过 = 全部是新增） */
export const draftChanges = (d: Pick<OntologyDetail, "data">): ChangeOp[] => diffDefs(d.data.published, d.data.draft);

export const MARK_LABEL: Record<Mark, string> = { added: t("diff::新增"), changed: t("diff::修改"), removed: t("diff::删除") };
export const MARK_TONE: Record<Mark, Tone> = { added: "ok", changed: "info", removed: "err" };

/** 变更计数用的名词（带数量） */
const KIND_NOUN: Record<ChangeKind, (n: number) => string> = {
  type: (n) => countOf(n, msg("1 个对象类型"), msg("{n} 个对象类型")),
  property: (n) => countOf(n, msg("1 个属性"), msg("{n} 个属性")),
  link: (n) => countOf(n, msg("1 条关系"), msg("{n} 条关系")),
  constraint: (n) => countOf(n, msg("1 条验证规则"), msg("{n} 条验证规则")),
  guidance: (n) => countOf(n, msg("1 条 AI 指令"), msg("{n} 条 AI 指令")),
  // 「度量」不作为一类东西给营销人员看（走查 12）：叫「计算方式」；和指标一起改时并进指标，不另计
  measure: (n) => countOf(n, msg("1 处计算方式"), msg("{n} 处计算方式")),
  metric: (n) => countOf(n, msg("1 个指标"), msg("{n} 个指标")),
  action: (n) => countOf(n, msg("1 个动作"), msg("{n} 个动作")),
  groupingRule: (n) => countOf(n, msg("1 条分组规则"), msg("{n} 条分组规则")),
  identityRule: (n) => countOf(n, msg("1 条 ID 映射规则"), msg("{n} 条 ID 映射规则")),
  source: (n) => countOf(n, msg("1 个来源"), msg("{n} 个来源")),
  synonym: (n) => countOf(n, msg("1 处同义词"), msg("{n} 处同义词")),
  description: (n) => countOf(n, msg("1 处描述"), msg("{n} 处描述")),
  setting: (n) => countOf(n, msg("1 项设置"), msg("{n} 项设置")),
  extension: (n) => countOf(n, msg("1 个扩展属性"), msg("{n} 个扩展属性")),
  uses: (n) => countOf(n, msg("1 个引用的公共类型"), msg("{n} 个引用的公共类型")),
  segment: (n) => countOf(n, msg("1 个分群"), msg("{n} 个分群")),
  owner: (n) => countOf(n, msg("1 处负责人设置"), msg("{n} 处负责人设置")),
};
/** 摘要里的顺序：先结构、再口径、再其余 */
const KIND_ORDER: ChangeKind[] = ["type", "property", "owner", "source", "link", "measure", "metric", "segment", "constraint", "guidance", "action", "groupingRule", "identityRule", "uses", "extension", "synonym", "description", "setting"];

/**
 * 一句话的变更摘要：「新增 7 个对象类型、9 个指标；修改 1 个属性；删除 1 条关系」。
 * 新类型里的属性不另算（diff 里本来就不单出）。没有变更时返回空串。
 */
export function changeSummary(changes: Pick<ChangeOp, "op" | "kind">[]): string {
  const parts: string[] = [];
  // 同一批里有指标的改动：计算方式（度量）是给这些指标用的，并进指标，不单独计数
  const withMetrics = changes.some((c) => c.kind === "metric");
  const verbs: [ChangeOp["op"], (items: string) => string][] = [
    ["add", (items) => t("新增 {items}", { items })],
    ["update", (items) => t("修改 {items}", { items })],
    ["remove", (items) => t("删除 {items}", { items })],
  ];
  for (const [op, verb] of verbs) {
    const counts = new Map<ChangeKind, number>();
    for (const c of changes) if (c.op === op && !(c.kind === "measure" && withMetrics)) counts.set(c.kind, (counts.get(c.kind) ?? 0) + 1);
    const items = KIND_ORDER.filter((k) => counts.get(k)).map((k) => KIND_NOUN[k](counts.get(k)!));
    if (items.length) parts.push(verb(joinList(items)));
  }
  return parts.join(locale() === "en" ? "; " : "；"); // i18n-ignore
}

/** 草稿差异按页签分组（差异面板与发布确认框都用） */
export type DiffSection = "types" | "links" | "metrics" | "segments" | "constraints" | "actions" | "other";
export const DIFF_SECTION_LABEL: Record<DiffSection, string> = {
  types: t("tab::对象类型"),
  links: t("tab::关系"),
  metrics: t("tab::指标"),
  // 分群单独一组（复测 P2：发布确认卡把 4 个分群列在「指标 4」下面）
  segments: t("分群"),
  constraints: t("验证规则与 AI 指令"),
  actions: t("tab::动作"),
  other: t("其他"),
};
const SECTION_OF: Record<ChangeKind, DiffSection> = {
  type: "types",
  property: "types",
  source: "types",
  extension: "types",
  uses: "types",
  owner: "types",
  link: "links",
  segment: "segments",
  measure: "metrics",
  metric: "metrics",
  constraint: "constraints",
  guidance: "constraints",
  action: "actions",
  groupingRule: "other",
  identityRule: "other",
  synonym: "other",
  description: "other",
  setting: "other",
};

/** 一条变更在列表里怎么写：对象用标题（定义里找得到时），属性写「类型 · 属性」 */
export function changeLabel(c: ChangeOp, def: OntologyDef | null, before: OntologyDef | null, core: OntologyDef | null = null): string {
  const typeTitle = (name: string | undefined) => {
    if (!name) return "";
    // 场景里改的是引用的公共类型时从公共本体里找标题（走查 11 G6：「新增 store」）
    const ty = def?.types.find((x) => x.name === name) ?? before?.types.find((x) => x.name === name) ?? core?.types.find((x) => x.name === name);
    return ty?.title || name;
  };
  const titled = (list: { name: string; title?: string }[] | undefined, name: string) => list?.find((x) => x.name === name)?.title || name;
  const metricTitle = (name: string) => {
    const find = (d: OntologyDef | null) => d?.metrics.find((m) => metricKey(m) === name);
    const m = find(def) ?? find(before);
    return m && !isMetricReuse(m) ? m.title || name : name;
  };
  switch (c.kind) {
    case "type":
      return typeTitle(c.name);
    case "property": {
      const ty = def?.types.find((x) => x.name === c.type) ?? before?.types.find((x) => x.name === c.type);
      const p = ty?.properties.find((x) => x.name === c.name);
      return `${typeTitle(c.type)} · ${p?.title || c.name}`;
    }
    case "source":
      return t("{type} 的来源 {id}", { type: typeTitle(c.type), id: c.name });
    case "extension":
      return t("{type} 的扩展属性 {name}", { type: typeTitle(c.type), name: c.name });
    case "uses":
      // 写公共类型的标题，不露标识名（走查 10：发布对话框写「引用公共类型 store / store_event」）
      return t("引用公共类型 {name}", { name: core?.types.find((x) => x.name === c.name)?.title || typeTitle(c.name) });
    case "link": {
      const l = def?.links.find((x) => x.name === c.name) ?? before?.links.find((x) => x.name === c.name);
      return l ? `${typeTitle(l.from)} ${l.title} → ${typeTitle(l.to)}` : c.name;
    }
    case "metric": {
      // 指标写一句口径（「积分兑换率 = 兑换积分 ÷ 获得积分」），不把度量单列（走查 12）
      const m = c.op !== "remove" ? def?.metrics.find((x) => metricKey(x) === c.name) : undefined;
      return m && !isMetricReuse(m) && def ? say(metricFormula(m, def, core)) : metricTitle(c.name);
    }
    case "measure":
      return t("计算方式：{title}", { title: titled([...(def?.measures ?? []), ...(before?.measures ?? [])], c.name) });
    case "constraint":
      return (def?.constraints.find((x) => x.name === c.name) ?? before?.constraints.find((x) => x.name === c.name))?.message || c.name;
    case "guidance": {
      // 评审卡的说明行：正文 + 有触发词时半句「问到『退款』『净额』时提醒 Agent」（P1 E3）
      const g = def?.guidance.find((x) => x.name === c.name) ?? before?.guidance.find((x) => x.name === c.name);
      const tp = triggersPhrase(g?.triggers, locale());
      return (g?.text || c.name) + (tp ? " · " + t(tp.source, tp.params) : "");
    }
    case "action":
      return titled([...(def?.actions ?? []), ...(before?.actions ?? [])], c.name);
    // 负责人（name = 类型名）、分群：写业务名，不露标识（走查 11 G6）
    case "owner":
      return t("{type}的负责人", { type: typeTitle(c.type ?? c.name) });
    case "segment":
      return titled([...(def?.segments ?? []), ...(before?.segments ?? [])], c.name);
    case "synonym":
    case "description": {
      const o = parseOwner(c.name);
      const what = c.kind === "synonym" ? t("同义词") : t("描述");
      if (!o || o.kind === "def") return c.kind === "synonym" ? what : t("本体的说明");
      if (o.kind === "type") return `${typeTitle(o.type)} · ${what}`;
      if (o.kind === "property") return `${typeTitle(o.type)} · ${o.property} · ${what}`;
      return `${metricTitle(o.metric)} · ${what}`;
    }
    default:
      return c.name;
  }
}

export type DiffItem = { id: string; mark: Mark; label: string; /** 计算方式（度量）排在用它的指标下面，缩进显示 */ under?: true };
export function groupChanges(changes: ChangeOp[], def: OntologyDef | null, before: OntologyDef | null, core: OntologyDef | null = null): { section: DiffSection; label: string; items: DiffItem[] }[] {
  const order: DiffSection[] = ["types", "links", "metrics", "segments", "constraints", "actions", "other"];
  const by = new Map<DiffSection, DiffItem[]>();
  // 计算方式（度量）归到同一批里用它的指标下面（走查 12：发布对话框「指标 9：度量：获得积分…」）
  const local = (n: string) => (n.includes(".") ? n.slice(n.indexOf(".") + 1) : n);
  const uses = (m: MetricDef, name: string) => [m.numerator, m.denominator, m.measure].some((x) => !!x && (x === name || local(x) === local(name)));
  const changedMetrics = changes.filter((c) => c.kind === "metric").map((c) => c.name);
  const parentOf = (c: ChangeOp): string | undefined => {
    if (c.kind !== "measure") return undefined;
    const m = (def?.metrics ?? []).find((x) => !isMetricReuse(x) && changedMetrics.includes(metricKey(x)) && uses(x as MetricDef, c.name));
    return m ? metricKey(m) : undefined;
  };
  const children = new Map<string, DiffItem[]>();
  for (const c of changes) {
    const item: DiffItem = { id: c.id, mark: opMark(c.op), label: changeLabel(c, def, before, core) };
    const p = parentOf(c);
    if (p) {
      children.set(p, [...(children.get(p) ?? []), { ...item, under: true }]);
      continue;
    }
    const s = SECTION_OF[c.kind] ?? "other";
    by.set(s, [...(by.get(s) ?? []), item]);
  }
  const metricItem = new Map(changes.filter((c) => c.kind === "metric").map((c) => [c.id, c.name]));
  for (const [s, list] of by) by.set(s, list.flatMap((i) => [i, ...(metricItem.has(i.id) ? (children.get(metricItem.get(i.id)!) ?? []) : [])]));
  return order.filter((s) => by.get(s)?.length).map((s) => ({ section: s, label: DIFF_SECTION_LABEL[s], items: by.get(s)! }));
}

// ── 发布 ──

/** 问题条目的文案（message 是中文源文案） */
export const issueText = (i: Pick<Issue, "message" | "params">) => t(i.message, i.params);

/** 口径变了的指标：「ROAS（平台口径）2 → 3」 */
export function metricBumps(check: Pick<PublishCheck, "plan">, def: OntologyDef | null): { name: string; title: string; from: number; to: number }[] {
  return Object.entries(check.plan.metricVersions)
    .filter(([, x]) => x.from !== null && x.from !== x.to)
    .map(([name, x]) => {
      const m = def?.metrics.find((y) => metricKey(y) === name);
      return { name, title: m && !isMetricReuse(m) ? m.title || name : name, from: x.from!, to: x.to };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** 暂不可算的指标与原因（原因是源文案） */
export function unavailableMetrics(check: Pick<PublishCheck, "plan">, def: OntologyDef | null): { name: string; title: string; reason: string }[] {
  return Object.entries(check.plan.availability)
    .filter(([, a]) => !a.live)
    .map(([name, a]) => {
      const m = def?.metrics.find((y) => metricKey(y) === name) as MetricDef | undefined;
      return { name, title: m?.title || name, reason: a.reason ? t(a.reason) : "" };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * 发布确认框的主句（按实际数据）：「将发布 v1：新增 7 个对象类型、9 个指标」；
 * 回滚时「将把 v3 的定义发布为 v5」。
 */
export function publishHeadline(check: Pick<PublishCheck, "v" | "plan">, rollbackFrom?: number): string {
  const summary = changeSummary(check.plan.changes);
  if (rollbackFrom !== undefined) return summary ? t("将把 v{from} 的定义发布为 v{v}：{summary}", { from: rollbackFrom, v: check.v, summary }) : t("将把 v{from} 的定义发布为 v{v}", { from: rollbackFrom, v: check.v });
  return summary ? t("将发布 v{v}：{summary}", { v: check.v, summary }) : t("将发布 v{v}", { v: check.v });
}

/** 发布按钮能不能点、为什么不能（写成看得见的小字） */
export function publishBlockedReason(d: Pick<OntologyDetail, "data" | "canPublish" | "canEdit">): string | null {
  const s = detailStatus(d);
  if (s.key === "empty") return t("草稿还是空的");
  if (s.key === "published") return t("没有未发布的修改");
  if (!d.canPublish) return d.data.layer === "core" ? t("公共本体由工作空间所有者发布") : t("需要编辑权限");
  return null;
}

/** 回滚确认：回滚会替换掉未发布的草稿，要写清后果 */
/** 一个版本里有什么（版本历史「查看」，稳定性 M22）：「8 个对象类型 · 14 条关系 · 9 个指标 · 3 条验证规则」；什么都没有时「还没有内容」 */
export function defCountsLine(def: Pick<OntologyDef, "types" | "links" | "metrics" | "constraints">): string {
  const parts = [
    [def.types.filter((x) => !x.retired).length, KIND_NOUN.type],
    [def.links.length, KIND_NOUN.link],
    [def.metrics.length, KIND_NOUN.metric],
    [def.constraints.length, KIND_NOUN.constraint],
  ] as const;
  const shown = parts.filter(([n]) => n > 0).map(([n, noun]) => noun(n));
  return shown.length ? shown.join(" · ") : t("还没有内容");
}

/**
 * 旧版本与当前版本对比（稳定性 M22）：从旧版本到当前版本改了什么（复用草稿差异 diffDefs / changeSummary / DraftDiff 的分组），
 * 「新增」= 当前版本有、旧版本没有。same = 两个版本内容一样（例如回滚出来的版本）。
 */
export function versionCompare(old: OntologyDef, current: OntologyDef): { changes: ChangeOp[]; summary: string; same: boolean } {
  const changes = diffDefs(old, current);
  return { changes, summary: changeSummary(changes), same: !changes.length };
}

export function rollbackCopy(o: { from: number; next: number; dirty: boolean }): { title: string; description: string; confirmLabel: string } {
  return {
    title: t("回滚到 v{v}？", { v: o.from }),
    description: o.dirty
      ? t("会把 v{from} 的定义复制成草稿并发布为 v{next}。当前未发布的修改会被替换，无法找回；需要的话先导出定义。", { from: o.from, next: o.next })
      : t("会把 v{from} 的定义复制成草稿并发布为 v{next}。版本号继续递增，之前的版本都还在。", { from: o.from, next: o.next }),
    confirmLabel: t("回滚"),
  };
}

// ── 导入 ──

/** 导入文件的两种形状：导出的文件（format + definition）或者直接是定义 */
export function parseImport(text: string): { ok: true; def: OntologyDef; name?: string } | { ok: false; error: string; issues?: Issue[] } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, error: t("不是合法的 JSON") };
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, error: t("要是一个对象：导出的定义文件，或者包含 types 的定义") };
  const r = raw as Record<string, unknown>;
  const body = typeof r.format === "string" && r.definition && typeof r.definition === "object" ? r.definition : r;
  const parsed = parseDef(body);
  if (!parsed.ok) return { ok: false, error: t("定义的格式不对"), issues: parsed.issues };
  return { ok: true, def: parsed.value, ...(typeof r.name === "string" ? { name: r.name } : {}) };
}

// ── 对象类型 ──

/** 类型的来源：团队维护 / 来自哪些集成（集成标识） */
export function typeOrigin(ty: Pick<ObjectTypeDef, "origin" | "sources">): string {
  if (ty.origin === "native") return t("团队维护");
  const ints = [...new Set((ty.sources ?? []).map((s) => s.integration))];
  return ints.length ? t("实时 · 来自 {sources}", { sources: joinList(ints) }) : t("实时 · 还没有来源");
}

export const KIND_LABEL: Record<ObjectTypeDef["kind"], string> = { entity: t("实体"), event: t("事件") };

/** 场景页的两组：本场景的类型、引用的公共类型（core：公共本体已发布定义，取标题与属性） */
export function scenarioTypeGroups(draft: OntologyDef, core: OntologyDef | null): { own: ObjectTypeDef[]; referenced: { name: string; type: ObjectTypeDef | null; extension: number }[] } {
  return {
    own: draft.types,
    referenced: (draft.uses ?? []).map((name) => ({ name, type: core?.types.find((x) => x.name === name) ?? null, extension: draft.extends?.[name]?.properties.length ?? 0 })),
  };
}

/** 相关指标与动作：度量作用在这个类型上的指标、作用于这个类型的动作 */
export function relatedOf(def: OntologyDef, typeName: string): { metrics: MetricDef[]; actions: OntologyDef["actions"]; constraints: OntologyDef["constraints"]; links: OntologyDef["links"] } {
  const measures = new Set(def.measures.filter((m) => m.on === typeName).map((m) => m.name));
  const metrics = (def.metrics.filter((m) => !isMetricReuse(m)) as MetricDef[]).filter((m) => [m.measure, m.numerator, m.denominator].some((x) => x && measures.has(x)));
  return {
    metrics,
    actions: def.actions.filter((a) => a.on === typeName),
    constraints: def.constraints.filter((c) => c.on === typeName),
    links: def.links.filter((l) => l.from === typeName || l.to === typeName),
  };
}

export const PII_LABEL: Record<string, string> = { none: "", contact: t("联系方式"), personal: t("个人信息"), sensitive: t("敏感信息") };

export const SEVERITY_LABEL: Record<"error" | "warn", string> = { error: t("severity::会拦下"), warn: t("severity::只提醒") };

/** 属性类型的叫法：与数据表的列类型同一套，加电话、外部 ID */
export const PROPERTY_TYPE_LABEL: Record<string, string> = { ...TYPE_LABEL, phone: t("column-type::电话"), identifier: t("column-type::编号") };

export const ACTION_OP_LABEL: Record<string, string> = { create: t("action-op::新建"), update: t("action-op::修改"), delete: t("action-op::删除"), link: t("action-op::关联"), unlink: t("action-op::解除关联") };

/** 版本是怎么来的 */
export const VERSION_KIND_LABEL: Record<"publish" | "auto_apply" | "rollback" | "default", string> = { publish: t("version-kind::发布"), auto_apply: t("version-kind::自动应用"), rollback: t("version-kind::回滚"), default: t("version-kind::默认口径") };

export const CARDINALITY_LABEL: Record<string, string> = { one_to_one: t("cardinality::一对一"), one_to_many: t("cardinality::一对多"), many_to_one: t("cardinality::多对一"), many_to_many: t("cardinality::多对多") };
export const BASIS_LABEL: Record<string, string> = { foreign_key: t("按外键"), id_rule: t("按 ID 映射"), manual: t("人工关联") };
export const PERSPECTIVE_LABEL: Record<string, string> = { platform: t("平台口径"), ours: t("自有口径") };

/** 属性的来源字段：每个来源绑定里映射到它的取值（JSON Pointer 或常量） */
export function sourceFieldsOf(ty: Pick<ObjectTypeDef, "sources">, prop: string): string[] {
  const out: string[] = [];
  for (const s of ty.sources ?? []) {
    const m = s.map[prop];
    if (m === undefined) continue;
    out.push(typeof m === "string" ? m : "const" in m ? JSON.stringify(m.const) : m.path);
  }
  return out;
}

/**
 * 发布检查里和集成有关的问题（设计 D.3）：还没建的集成 → 交给 Kumi 接入（预填平台标识与要建的标准读动作）；
 * 建了但没发布、少动作的 → 去「连接与能力 → 系统集成」处理。
 */
export function integrationIssues(problems: Pick<Issue, "code" | "params">[], def: OntologyDef): { missing: { slug: string; actions: string[] }[]; unready: string[] } {
  const slugOf = (i: Pick<Issue, "params">) => String(i.params?.slug ?? "");
  const missingSlugs = [...new Set(problems.filter((i) => i.code === "integration_missing").map(slugOf).filter(Boolean))];
  const unready = [...new Set(problems.filter((i) => i.code === "integration_draft" || i.code === "integration_action").map(slugOf).filter(Boolean))];
  const actionsOf = (slug: string) => [...new Set(def.types.flatMap((ty) => (ty.sources ?? []).filter((s) => s.integration === slug).map((s) => s.action)))].sort();
  return { missing: missingSlugs.map((slug) => ({ slug, actions: actionsOf(slug) })), unready };
}

/** 发布检查缺集成时，问题清单前的一句话：缺哪几个、下一步点哪里 */
export function missingIntegrationsLine(missing: { slug: string }[]): string | null {
  if (!missing.length) return null;
  return missing.length === 1
    ? t("还没有接入系统集成 {slug}。点左下角「接入数据」建好后再发布。", { slug: missing[0].slug })
    : t("还没有接入 {n} 个系统集成：{slugs}。点左下角「接入数据」建好后再发布。", { n: missing.length, slugs: joinList(missing.map((m) => m.slug)) });
}

/** 交给 Kumi 接入集成的预填：「接入 meta-ads，给本体用：按标准读动作 get_insights、list_campaigns 建」 */
export const integrationPrefill = (missing: { slug: string; actions: string[] }[]) =>
  missing.map((m) => t("接入 {slug}，给本体用：按标准读动作 {actions} 建", { slug: m.slug, actions: joinList(m.actions) })).join("\n");

/**
 * 集成已有、只是少了标准读动作时交给 Kumi 的预填（M2-2）：在这个集成上补，不另建。
 * 开头和「让 AI 接着完善」一样（集成名 + id），助手据此找到要改的集成。
 */
export const addActionsPrefill = (n: { integrationId: string; integration: string; name?: string; actions: string[]; write?: boolean }) =>
  n.write
    ? t("接着完善集成「{name}」（{id}）：补上本体动作要用的标准写动作 {actions}，按标准写动作的约定建（标成写操作），不另建集成", { name: n.name || n.integration, id: n.integrationId, actions: joinList(n.actions) })
    : t("接着完善集成「{name}」（{id}）：补上本体要用的标准读动作 {actions}，按标准读动作的约定建，不另建集成", { name: n.name || n.integration, id: n.integrationId, actions: joinList(n.actions) });
