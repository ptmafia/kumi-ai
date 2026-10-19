/**
 * 本体变更清单（计划 M2-5，设计 §3.8）：save_ontology / propose_ontology_changes 的确认卡与结果卡、本体页「待处理」清单、
 * 评审结论写回草稿、发布检查「必须评审的条目都通过了」共用的纯函数（前后端共用）。
 *
 * - 每条变更（diffDefs 的稳定 id）带：分类（auto / review / owner）、必须评审、前后对比（逐字段）、依据（画像 / 覆盖率 / 周报列 / 预览数字）、
 *   是不是 Agent 提出的（草稿 build.proposed）、评审结论（草稿 reviewed，按变更内容的哈希：改过之后旧结论作废）。
 * - 只有 Agent 提出的、必须评审的条目没通过时拦发布（设计 §1.9「搭建模式提出的、标了必须评审的条目没有通过」）；人自己改的照旧。
 * - 分组：口径、身份、划分、动作、结构、AI 指令、设置；评审单按组评（整组通过）。
 * 文案：标题、对象名是用户内容；字段名、分组名是源文案（msg），界面 t() 翻译。
 */
import { msg } from "../i18n/index.ts";
import { metricFormula, toMsg, type TextMsg } from "./readable.ts";
import { canonicalJson, sha256Hex } from "./hash.ts";
import { classifyChange, mustReview, touchesPii, type ClassifyOptions } from "./classify.ts";
import { diffDefs, parseOwner } from "./diff.ts";
import { undescribed, type Undescribed } from "./build/progress.ts";
import { pendingDriftItems, type DriftItem } from "./drift.ts";
import { gapEvidenceOf, type GapUsage } from "./gaps.ts";
import { isMetricReuse, metricKey, type LinkDef, type MeasureDef, type ObjectTypeDef, type ChangeClass, type ChangeGroup, type ChangeKind, type ChangeOp, type Layer, type OntologyDef, type OntologySettings } from "./types.ts";

// ── 哈希、提议记录、评审记录 ──

/** 变更内容的哈希：同一条（同 id）内容改了，旧的评审结论与提议记录作废 */
export const changeHash = (c: Pick<ChangeOp, "op" | "kind" | "type" | "name" | "value">): string =>
  sha256Hex(canonicalJson({ op: c.op, kind: c.kind, type: c.type ?? "", name: c.name, value: c.value ?? null })).slice(0, 16);

/** Agent 提出的变更（草稿 build.proposed，按变更 id） */
export type Proposal = { hash: string; at: number; by: string; via: "assistant" | "agent"; sessionId?: string };
/** 评审结论（草稿 reviewed，按变更 id）；hash 对不上当前内容就当没评审 */
export type ReviewRecord = NonNullable<OntologyDef["reviewed"]>[string];

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

export function proposalsOf(build: unknown): Record<string, Proposal> {
  const raw = isObj(build) && isObj(build.proposed) ? build.proposed : {};
  const out: Record<string, Proposal> = {};
  for (const [id, p] of Object.entries(raw)) if (isObj(p) && typeof p.hash === "string") out[id] = p as unknown as Proposal;
  return out;
}

/**
 * 记下这次 Agent 提出的变更（保存后的草稿相对保存前的差异），并去掉已经不在「草稿 vs 已发布」差异里的旧记录。
 * open：当前草稿相对已发布的变更 id。
 */
export function withProposals(build: unknown, changes: ChangeOp[], meta: Omit<Proposal, "hash">, open: Set<string>): Record<string, unknown> {
  const base = isObj(build) ? { ...build } : {};
  const prev = proposalsOf(build);
  const next: Record<string, Proposal> = {};
  for (const [id, p] of Object.entries(prev)) if (open.has(id)) next[id] = p;
  for (const c of changes) if (open.has(c.id)) next[c.id] = { ...meta, hash: changeHash(c) };
  return { ...base, proposed: next };
}

/**
 * 这次保存在「草稿 vs 已发布」差异里动到的条目（新出现的、内容哈希变了的），按差异条目本身算（不是提交的那条 update）：
 * 待处理与发布门槛按「草稿 vs 已发布」的差异算哈希，提议记录要和它对得上（真实模型走查 8：补时区提交的是 update，
 * 差异里还是 add，哈希对不上，条目从待处理消失、绕过评审发布）。
 */
export function touchedOpenChanges(published: OntologyDef | null, before: OntologyDef, after: OntologyDef): ChangeOp[] {
  const old = new Map(diffDefs(published, before).map((c) => [c.id, changeHash(c)]));
  return diffDefs(published, after).filter((c) => old.get(c.id) !== changeHash(c));
}

/** 草稿 reviewed 里去掉已经不在差异里的旧结论 */
export function pruneReviewed(reviewed: OntologyDef["reviewed"], open: Set<string>): OntologyDef["reviewed"] {
  if (!reviewed) return reviewed;
  const out = Object.fromEntries(Object.entries(reviewed).filter(([id]) => open.has(id)));
  return Object.keys(out).length ? out : undefined;
}

// ── 业务说明（本体也要给人看） ──

const undescribedKey = (u: Pick<Undescribed, "kind" | "name">) => `${u.kind}\n${u.name}`;

/** 这批变更碰到的条目（类型、属性、关系、指标、验证规则）的 undescribed 键 */
function touchedKeys(cs: ChangeOp[]): Set<string> {
  const out = new Set<string>();
  for (const c of cs) {
    if (c.op === "remove") continue;
    switch (c.kind) {
      case "type":
      case "link":
      case "metric":
      case "constraint":
        out.add(undescribedKey({ kind: c.kind, name: c.name }));
        break;
      case "property":
      case "extension":
        out.add(undescribedKey({ kind: "property", name: `${c.type}.${c.name}` }));
        break;
      case "description": {
        const o = parseOwner(c.name);
        if (o?.kind === "type") out.add(undescribedKey({ kind: "type", name: o.type }));
        if (o?.kind === "property") out.add(undescribedKey({ kind: "property", name: `${o.type}.${o.property}` }));
        if (o?.kind === "metric") out.add(undescribedKey({ kind: "metric", name: o.metric }));
        break;
      }
    }
  }
  return out;
}

/**
 * 保存后还缺业务说明、而且是这批变更带来的条目：新加进来的、这次改到的、说明被删掉的。
 * 草稿里原来就缺、这次没碰的不算（那是之前的欠账，get_ontology 的 needsDescription 会列出来）。
 */
export function missingDescriptions(before: OntologyDef, after: OntologyDef, changes: ChangeOp[]): Undescribed[] {
  const old = new Set(undescribed(before).map(undescribedKey));
  const touched = touchedKeys(changes);
  return undescribed(after).filter((u) => !old.has(undescribedKey(u)) || touched.has(undescribedKey(u)));
}

/** 缺说明时给模型的拒绝原因与改法（中文，给模型看） */
export function missingDescriptionsText(list: Undescribed[], max = 30): string {
  const KIND: Record<Undescribed["kind"], string> = { type: "对象类型", property: "属性", link: "关系", metric: "指标", constraint: "验证规则" };
  const names = list.slice(0, max).map((u) => `${KIND[u.kind]}「${u.title}」（${u.name}）`);
  const more = list.length > max ? `，还有 ${list.length - max} 条` : "";
  return (
    `这些条目还没有业务说明，本体也要给人看，不能保存：${names.join("、")}${more}。` +
    "改法：每条写一句营销人员看得懂的话，不写字段名和建模术语——对象类型写「它是什么、数据从哪来」，属性写「这个值是什么意思」，" +
    "关系写「谁和谁怎么对上」，指标写「怎么算、口径是什么」，验证规则写「什么情况不允许、违反了会怎样」。" +
    "写在 value.description 里（单改说明用 kind: description 的变更），补好后再调用一次。"
  );
}

// ── 分组与显示 ──

export type ChangeSection = ChangeGroup | "setting";
/** 清单里的分组顺序：先要人定的（口径、身份、划分、动作），再结构、AI 指令、设置 */
export const CHANGE_SECTIONS: ChangeSection[] = ["metric", "identity", "grouping", "action", "structure", "guidance", "setting"];
export const CHANGE_SECTION_TITLE: Record<ChangeSection, string> = {
  metric: msg("changes::口径"),
  identity: msg("changes::身份"),
  grouping: msg("changes::划分"),
  action: msg("changes::动作"),
  structure: msg("changes::结构"),
  guidance: msg("changes::AI 指令"),
  setting: msg("changes::设置"),
};
export const CHANGE_SECTION_HINT: Record<ChangeSection, string> = {
  metric: msg("指标怎么算、分群圈哪些对象：改了会影响所有用到它们的数字和名单"),
  identity: msg("不同来源的同一个人或同一个东西怎么认成一个"),
  grouping: msg("哪些广告活动归进哪个营销活动"),
  action: msg("Agent 能对本体做的修改"),
  structure: msg("有哪些对象、属性、关系和数据来源"),
  guidance: msg("写给 Agent 的提醒，问到相关的词时才用上"),
  setting: msg("时区、币种、账户等本体设置"),
};
/** 每种变更的名词（源文案） */
export const CHANGE_KIND_NOUN: Record<ChangeKind, string> = {
  type: msg("changes::对象类型"),
  property: msg("changes::属性"),
  link: msg("changes::关系"),
  constraint: msg("changes::验证规则"),
  guidance: msg("changes::AI 指令"),
  // 「度量」不作为一类东西给营销人员看：卡片、对话框里叫「计算方式」，归在用它的指标下面（走查 12；docs/copy-style.md 第 4 节）
  measure: msg("changes::计算方式"),
  metric: msg("changes::指标"),
  action: msg("changes::动作"),
  groupingRule: msg("changes::分组规则"),
  identityRule: msg("changes::ID 映射规则"),
  source: msg("changes::数据来源"),
  synonym: msg("changes::同义词"),
  description: msg("changes::业务说明"),
  setting: msg("changes::设置"),
  extension: msg("changes::扩展属性"),
  uses: msg("changes::引用的公共类型"),
  segment: msg("changes::分群"),
  owner: msg("changes::负责人"),
};

/** 前后对比的字段名（源文案）；没列的字段算技术细节，界面原样显示键名 */
export const CHANGE_FIELD_LABEL: Record<string, string> = {
  title: msg("field::名称"),
  description: msg("field::业务说明"),
  synonyms: msg("field::同义词"),
  type: msg("field::类型"),
  required: msg("field::必填"),
  unique: msg("field::不能重复"),
  options: msg("field::选项"),
  currency: msg("field::币种"),
  pii: msg("field::个人信息"),
  storage: msg("field::数据保存方式"),
  primaryKey: msg("field::主键"),
  titleProperty: msg("field::显示名用的属性"),
  timeProperty: msg("field::时间属性"),
  from: msg("field::从"),
  to: msg("field::到"),
  cardinality: msg("field::对应方式"),
  basis: msg("field::依据"),
  foreignKey: msg("field::按编号对应"),
  inverseTitle: msg("field::反向名称"),
  on: msg("field::作用于"),
  check: msg("field::条件"),
  severity: msg("field::违反时"),
  message: msg("field::提示"),
  text: msg("field::内容"),
  agg: msg("field::汇总方式"),
  property: msg("field::属性"),
  filter: msg("field::筛选"),
  measure: msg("field::计算方式"),
  numerator: msg("field::分子"),
  denominator: msg("field::分母"),
  expr: msg("field::公式"),
  dimensions: msg("field::可以按什么分组"),
  grains: msg("field::时间粒度"),
  timezone: msg("field::时区"),
  perspective: msg("field::口径"),
  format: msg("field::显示格式"),
  attribution: msg("field::归因"),
  link: msg("field::关系"),
  target: msg("field::归到"),
  match: msg("field::匹配规则"),
  value: msg("field::值"),
  op: msg("field::操作"),
  parameters: msg("field::参数"),
  effects: msg("field::效果"),
  approval: msg("field::确认要求"),
};

/** 一个值写成短文字（对象 / 数组用 JSON，截到 160 字） */
export function valueText(v: unknown, max = 160): string | null {
  if (v === undefined || v === null || v === "") return null;
  if (typeof v === "string") return v.length > max ? `${v.slice(0, max)}…` : v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  const s = JSON.stringify(v);
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

/**
 * words：值写成业务话（源文案或用户写的标题，界面逐个 t() 后用顿号连起来）；有 words 时界面不显示 before / after 原值
 * （走查 9：确认卡上直接出现 ["influencer","influencer.platform"]、currency、ours、number）
 */
export type ChangeRow = { field: string; tech?: true; before: string | null; after: string | null; words?: { before?: string[]; after?: string[] } };

/** 枚举值的业务话（源文案） */
const VALUE_WORDS: Record<string, Record<string, string>> = {
  grains: { day: msg("grain::按日"), week: msg("grain::按周"), month: msg("grain::按月") },
  perspective: { ours: msg("自有口径"), platform: msg("平台口径") },
  format: { number: msg("format::数字"), currency: msg("format::金额"), percent: msg("format::百分比"), ratio: msg("format::比值") },
  severity: { error: msg("保存时会被拦下"), warn: msg("会提醒，但允许保存") },
  cardinality: { one_to_one: msg("cardinality::一对一"), one_to_many: msg("cardinality::一对多"), many_to_one: msg("cardinality::多对一"), many_to_many: msg("cardinality::多对多") },
  type: { simple: msg("metric-type::简单"), ratio: msg("metric-type::比率"), derived: msg("metric-type::派生") },
  required: { true: msg("是"), false: msg("否") },
  unique: { true: msg("是"), false: msg("否") },
};

/** 名字 → 标题（类型、「类型.属性」、指标、度量）；维度写成「达人 · 平台」 */
export type TitleOf = (name: string) => string | undefined;

/** 一个字段的值写成业务话；认不出的返回 undefined（界面显示原值） */
export function valueWords(field: string, v: unknown, titleOf?: TitleOf): string[] | undefined {
  if (v === undefined || v === null || v === "") return undefined;
  if (field === "dimensions" && Array.isArray(v)) {
    if (!v.length) return [msg("不拆")];
    return v.map((d) => {
      const name = String(d);
      if (name === "date") return msg("field::日期");
      if (!name.includes(".")) return titleOf?.(name) ?? name;
      const [ty, ...rest] = name.split(".");
      return [titleOf?.(ty) ?? ty, titleOf?.(name) ?? rest.join(".")].join(" · ");
    });
  }
  // 分子、分母、简单指标的度量：写度量的显示名（走查 12 G6：卡上露 points_earned → points_earned_matched）
  if ((field === "numerator" || field === "denominator" || field === "measure") && typeof v === "string") {
    const title = titleOf?.(v);
    return title ? [title] : undefined;
  }
  const table = VALUE_WORDS[field];
  if (!table) return undefined;
  const list = Array.isArray(v) ? v : [v];
  const out = list.map((x) => table[String(x)]);
  return out.every(Boolean) ? (out as string[]) : undefined;
}

/** 前后对比：逐个顶层字段，只列变了的（类型 / 属性的新增、删除只给说明这一行） */
export function changeRows(c: Pick<ChangeOp, "op" | "kind" | "value" | "before">, titleOf?: TitleOf): ChangeRow[] {
  // 引用公共类型：标题就是类型的显示名，不再列「值 store」这一行（走查 12 G6）
  if (c.kind === "uses") return [];
  if (c.kind === "description" || c.kind === "synonym" || c.kind === "setting")
    return [{ field: c.kind === "synonym" ? "synonyms" : c.kind === "description" ? "description" : "value", before: valueText(c.before, 300), after: valueText(c.value, 300) }].map(label);
  const a = isObj(c.before) ? c.before : {};
  const b = isObj(c.value) ? c.value : {};
  if (c.op !== "update") {
    const src = c.op === "add" ? b : a;
    const desc = valueText(src.description ?? src.message ?? src.text, 300);
    return desc ? [label({ field: "description", before: c.op === "remove" ? desc : null, after: c.op === "add" ? desc : null })] : [];
  }
  const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => k !== "name" && canonicalJson(a[k] ?? null) !== canonicalJson(b[k] ?? null));
  // 业务字段在前，技术字段在后
  keys.sort((x, y) => Number(!(x in CHANGE_FIELD_LABEL)) - Number(!(y in CHANGE_FIELD_LABEL)));
  // 度量的算法（汇总方式、作用于、属性、筛选）写成一句业务话（ChangeItem.detail.measure），原始字段放进技术细节
  const MEASURE_TECH = new Set(["agg", "on", "property", "filter", "time"]);
  return keys.map((k) => {
    if (c.kind === "measure" && MEASURE_TECH.has(k)) return { field: k, tech: true as const, before: valueText(a[k]), after: valueText(b[k]) };
    const row = label({ field: k, before: valueText(a[k]), after: valueText(b[k]) });
    if (row.tech) return row;
    // 指标的 type 才是简单 / 比率 / 派生；别的条目的 type 原样
    const words = k === "type" && c.kind !== "metric" ? {} : { before: valueWords(k, a[k], titleOf), after: valueWords(k, b[k], titleOf) };
    return words.before || words.after ? { ...row, words: { ...(words.before ? { before: words.before } : {}), ...(words.after ? { after: words.after } : {}) } } : row;
  });
}
function label(r: ChangeRow): ChangeRow {
  const l = CHANGE_FIELD_LABEL[r.field];
  return l ? { ...r, field: l } : { ...r, tech: true };
}

export type ChangeEvidence = { profile?: string; coverage?: number; reportColumn?: string; preview?: string; /** 改进建议（P1 E1）：评审卡「依据」行写成 gapEvidenceText */ usage?: GapUsage };
const evidenceOf = (c: Pick<ChangeOp, "evidence">): ChangeEvidence | undefined => {
  const e = c.evidence;
  if (!e) return undefined;
  const out: ChangeEvidence = {};
  if (e.profile) out.profile = e.profile;
  if (typeof e.coverage === "number" && Number.isFinite(e.coverage)) out.coverage = e.coverage;
  if (e.reportColumn) out.reportColumn = e.reportColumn;
  const p = valueText(e.preview, 120);
  if (p) out.preview = p;
  const u = e.usage;
  if (u && typeof u.term === "string") out.usage = { gapId: u.gapId, kind: u.kind, term: u.term, count: u.count, users: u.users, lastSeenAt: u.lastSeenAt };
  return Object.keys(out).length ? out : undefined;
};

/** 提示语能直接当验证规则名的最长字数 */
export const CONSTRAINT_TITLE_MAX = 24;

/** 标题：对象类型、关系、指标……的业务名；属性等挂在类型下面的写 owner（类型的业务名） */
export function changeTitles(c: Pick<ChangeOp, "kind" | "type" | "name" | "value" | "before">, after: OntologyDef | null, before: OntologyDef | null): { title: string; owner?: string } {
  const defs = [after, before].filter(Boolean) as OntologyDef[];
  const typeTitle = (name?: string) => {
    if (!name) return "";
    for (const d of defs) {
      const t = d.types.find((x) => x.name === name);
      if (t) return t.title || name;
    }
    return name;
  };
  const v = (isObj(c.value) ? c.value : isObj(c.before) ? c.before : {}) as Record<string, unknown>;
  const own = typeof v.title === "string" && v.title ? v.title : "";
  const find = <T extends { name: string; title?: string }>(pick: (d: OntologyDef) => T[] | undefined) => {
    for (const d of defs) {
      const x = pick(d)?.find((y) => y.name === c.name);
      if (x?.title) return x.title;
    }
    return "";
  };
  switch (c.kind) {
    case "type":
      return { title: own || typeTitle(c.name) };
    case "property":
    case "extension": {
      let t = own;
      if (!t)
        for (const d of defs) {
          const p = (c.kind === "property" ? d.types.find((x) => x.name === c.type)?.properties : d.extends?.[c.type ?? ""]?.properties)?.find((x) => x.name === c.name);
          if (p?.title) {
            t = p.title;
            break;
          }
        }
      return { title: t || c.name, owner: typeTitle(c.type) };
    }
    case "source":
      return { title: c.name, owner: typeTitle(c.type) };
    case "link":
      return { title: own || find((d) => d.links) || c.name };
    case "measure":
      return { title: own || find((d) => d.measures) || c.name };
    case "metric": {
      if (own) return { title: own };
      for (const d of defs) {
        const m = d.metrics.find((x) => metricKey(x) === c.name);
        if (m && !isMetricReuse(m) && m.title) return { title: m.title };
      }
      return { title: c.name };
    }
    case "constraint": {
      // 验证规则的名字：写了标题用标题；提示语短（一句话）时用提示语；都没有时留空，界面显示「（未命名验证规则）」并给改名入口（走查 9：标题变成整段提示语）
      const msgText = typeof v.message === "string" ? v.message.trim() : "";
      return { title: own || (msgText && msgText.length <= CONSTRAINT_TITLE_MAX && !/[。；;\n]/.test(msgText) ? msgText : "") };
    }
    case "guidance":
      return { title: (typeof v.text === "string" && v.text.slice(0, 80)) || c.name };
    case "action":
      return { title: own || find((d) => d.actions) || c.name };
    case "groupingRule": {
      // 写了标题用标题；没写时用「目标类型「编号」」（营销活动「2611」），不露出规则标识（走查：确认卡写「分组规则 · double11_campaigns」）
      if (own) return { title: own };
      const found = find((d) => d.groupingRules);
      if (found) return { title: found };
      const target = isObj(v.target) ? (v.target as { type?: unknown; key?: unknown }) : null;
      return { title: target && typeof target.key === "string" ? `${typeTitle(typeof target.type === "string" ? target.type : undefined)}「${target.key}」` : c.name };
    }
    case "identityRule":
      return { title: c.name };
    case "synonym":
    case "description": {
      const o = parseOwner(c.name);
      if (!o || o.kind === "def") return { title: "" };
      if (o.kind === "type") return { title: typeTitle(o.type) };
      if (o.kind === "property") {
        for (const d of defs) {
          const p = d.types.find((x) => x.name === o.type)?.properties.find((x) => x.name === o.property);
          if (p?.title) return { title: p.title, owner: typeTitle(o.type) };
        }
        return { title: o.property, owner: typeTitle(o.type) };
      }
      for (const d of defs) {
        const m = d.metrics.find((x) => metricKey(x) === o.metric);
        if (m && !isMetricReuse(m) && m.title) return { title: m.title };
      }
      return { title: o.metric };
    }
    case "uses":
      return { title: typeTitle(c.name) };
    // P1：分群用自己的标题；负责人（类型上的 owner）挂在类型下面（name = 类型名，N2 定细节）
    case "segment":
      return { title: own || find((d) => d.segments) || c.name };
    case "owner":
      return { title: typeTitle(c.type ?? c.name) };
    case "setting":
      return { title: c.name.startsWith("values.") ? c.name.slice("values.".length) : c.name };
  }
}

// ── 条目 ──

export type ChangeItem = {
  id: string;
  hash: string;
  op: ChangeOp["op"];
  kind: ChangeKind;
  section: ChangeSection;
  type?: string;
  name: string;
  title: string;
  owner?: string;
  classification: ChangeClass;
  /** 需要所有者的哪种同意：consent = 保存个人信息（所有者可以在清单里同意，onto_consents）；storage = 同步并保存平台数据（P1 才开放）；access = 改能看个人信息的人 */
  ownerNeed?: "consent" | "storage" | "access";
  mustReview: boolean;
  /** 涉及个人信息 */
  pii?: true;
  /** 保存时会直接发布（自动应用：只新增、本体已发布、自动应用开着） */
  autoApply?: true;
  /** Agent 提出的（必须评审时拦发布） */
  proposed?: true;
  /** 当前有效的评审结论 */
  review?: { verdict: "approve" | "reject"; by: string; at: number; comment?: string };
  /** 拦发布：Agent 提出、必须评审、还没通过 */
  blocking?: true;
  rows: ChangeRow[];
  reason?: string;
  evidence?: ChangeEvidence;
  /** 给营销人员看的结构化说明（界面按语言写成句子，不用看原始 JSON） */
  detail?: ChangeDetail;
  /** 确认卡：这一条来自提交的第几条变更（取消勾选按它跳过，同一条提交拆出的几项一起跳过） */
  arg?: number;
  /** 确认卡：可以改的文字在参数里的位置（JSON Pointer） */
  edit?: { title?: string; description?: string };
  /** 计算方式（度量）：用到它的指标（改后的定义里），卡片上写「用于「积分兑换率」」 */
  usedBy?: { name: string; title: string }[];
  /** 计算方式（度量）：同一组里用它的指标那一条的 id（groupItems 排在那条下面，缩进显示） */
  under?: string;
  /** 指标：服务端自动加上的「按单个对象拆」维度（off = 用户在确认卡上取消了，参数 noAutoDimensions） */
  autoDimensions?: { name: string; title: string; off?: true }[];
  /** 确认卡：业务说明是服务端按定义自动写的（同一条缺说明第二次提交时，fix/save-ontology-robust），卡上标出、可以改 */
  autoDescribed?: true;
  /**
   * 数据包设置（values.*，服务端按数据包补上）：label / impact / words 是 msg 源文案，界面用业务名，技术名（key、原值）收进技术细节；
   * default = 原来没填、运行时按的默认值；unchanged = 写的就是默认值，数字不变
   */
  setting?: { key: string; label: string; impact?: string; default?: string; words?: Record<string, string>; unchanged?: true };
};

/** 度量写成业务话：「合作」的「费用」求和（类型、属性取业务名） */
export type MeasureText = { agg: string; on: string; property?: string; filtered?: true };
/**
 * 条目的结构化说明：新类型列属性（名称、类型、主键、个人信息）；关系写两端与对应方式（「每个合作属于一个达人」）；
 * 度量写汇总方式、作用于哪个类型的哪个属性（改前 / 改后）。
 */
export type ChangeDetail = {
  properties?: { title: string; type: string; key?: true; pii?: true }[];
  link?: { from: string; to: string; title: string; cardinality: string };
  measure?: { before?: MeasureText; after?: MeasureText };
  /** 指标的口径句（「积分兑换率 = 兑换积分 ÷ 获得积分」）：卡片上指标用一句口径说明，不把度量单列 */
  formula?: TextMsg;
};

function changeDetail(c: Pick<ChangeOp, "kind" | "op" | "name" | "value" | "before">, defs: OntologyDef[]): ChangeDetail | undefined {
  const typeOf = (name: string) => {
    for (const d of defs) {
      const t = d.types.find((x) => x.name === name);
      if (t) return t;
    }
    return undefined;
  };
  const typeTitle = (name: string) => typeOf(name)?.title || name;
  if (c.kind === "type" && c.op !== "update") {
    const t = (c.op === "add" ? c.value : c.before) as Partial<ObjectTypeDef> | undefined;
    const props = (t?.properties ?? []).filter((p) => !p.retired);
    if (!props.length) return undefined;
    const keys = new Set(t?.primaryKey ?? []);
    return { properties: props.map((p) => ({ title: p.title || p.name, type: p.type, ...(keys.has(p.name) ? { key: true as const } : {}), ...(p.pii && p.pii !== "none" ? { pii: true as const } : {}) })) };
  }
  if (c.kind === "link") {
    const l = (isObj(c.value) ? c.value : c.before) as Partial<LinkDef> | undefined;
    if (!l?.from || !l.to) return undefined;
    return { link: { from: typeTitle(l.from), to: typeTitle(l.to), title: l.title || "", cardinality: l.cardinality ?? "many_to_one" } };
  }
  if (c.kind === "metric" && c.op !== "remove" && defs[0]) {
    const m = defs[0].metrics.find((x) => !isMetricReuse(x) && x.name === c.name);
    if (m && !isMetricReuse(m)) return { formula: toMsg(metricFormula(m, defs[0], null)) };
    return undefined;
  }
  if (c.kind === "measure") {
    const text = (v: unknown): MeasureText | undefined => {
      if (!isObj(v)) return undefined;
      const m = v as Partial<MeasureDef>;
      // 属性可以写成「类型.属性」：作用于没写时按它补
      const [pt, pp] = typeof m.property === "string" && m.property.includes(".") ? (m.property.split(".", 2) as [string, string]) : [undefined, m.property];
      const on = m.on || pt || "";
      const ty = on ? typeOf(on) : undefined;
      const prop = pp ? ty?.properties.find((x) => x.name === pp)?.title || pp : undefined;
      return { agg: m.agg ?? "", on: on ? ty?.title || on : "", ...(prop ? { property: prop } : {}), ...(m.filter ? { filtered: true as const } : {}) };
    };
    const out = { before: text(c.before), after: text(c.value) };
    return out.before || out.after ? { measure: { ...(out.before ? { before: out.before } : {}), ...(out.after ? { after: out.after } : {}) } } : undefined;
  }
  return undefined;
}

/** 名字 → 标题（类型、「类型.属性」、指标、度量），按定义依次找 */
function titleResolver(defs: OntologyDef[]): TitleOf {
  return (name) => {
    for (const d of defs) {
      if (name.includes(".")) {
        const [ty, p] = [name.slice(0, name.indexOf(".")), name.slice(name.indexOf(".") + 1)];
        const hit = d.types.find((x) => x.name === ty)?.properties.find((x) => x.name === p)?.title;
        if (hit) return hit;
        // 场景里的度量、指标是全名（member_points.points_earned）：按全名或场景里的短名找
        const named = d.measures.find((x) => x.name === name || x.name === p)?.title ?? (d.metrics.find((x) => !isMetricReuse(x) && (x.name === name || x.name === p)) as { title?: string } | undefined)?.title;
        if (named) return named;
        continue;
      }
      const hit = d.types.find((x) => x.name === name)?.title ?? (d.metrics.find((x) => !isMetricReuse(x) && x.name === name) as { title?: string } | undefined)?.title ?? d.measures.find((x) => x.name === name)?.title;
      if (hit) return hit;
    }
    return undefined;
  };
}

export type ItemContext = {
  published: OntologyDef | null;
  /** 改前 / 改后的定义（取标题用） */
  before: OntologyDef | null;
  after: OntologyDef | null;
  layer: Layer;
  piiConsented?: ClassifyOptions["piiConsented"];
  /** 本体已发布且自动应用开着 */
  autoApplyOn?: boolean;
  proposals?: Record<string, Proposal>;
  reviewed?: OntologyDef["reviewed"];
};

export function changeItem(c: ChangeOp, o: ItemContext): ChangeItem {
  const hash = changeHash(c);
  const cls = classifyChange(c, o.published, o.layer, { piiConsented: o.piiConsented });
  const must = c.kind === "setting" ? cls !== "auto" && c.name === "piiAccess" : mustReview(c);
  const { title, owner } = changeTitles(c, o.after, o.before);
  const prop = o.proposals?.[c.id];
  const proposed = !!prop && prop.hash === hash;
  const r = o.reviewed?.[c.id] as ReviewRecord | undefined;
  const review = r && (!r.hash || r.hash === hash) ? { verdict: r.verdict, by: r.by, at: r.at, ...(r.comment ? { comment: r.comment } : {}) } : undefined;
  const ev = evidenceOf(c);
  let ownerNeed: ChangeItem["ownerNeed"];
  if (cls === "owner") {
    const v = (isObj(c.value) ? c.value : {}) as { storage?: string; origin?: string };
    const origin = v.origin ?? o.published?.types.find((t) => t.name === c.name)?.origin;
    ownerNeed = c.kind === "setting" ? "access" : c.kind === "type" && v.storage === "stored" && origin === "source" ? "storage" : "consent";
  }
  return {
    id: c.id,
    hash,
    op: c.op,
    kind: c.kind,
    section: c.kind === "setting" ? "setting" : c.group,
    ...(c.type ? { type: c.type } : {}),
    name: c.name,
    title,
    ...(owner ? { owner } : {}),
    classification: cls,
    ...(ownerNeed ? { ownerNeed } : {}),
    mustReview: must,
    ...(touchesPii(c) ? { pii: true as const } : {}),
    ...(cls === "auto" && o.autoApplyOn && c.kind !== "setting" ? { autoApply: true as const } : {}),
    ...(proposed ? { proposed: true as const } : {}),
    ...(review ? { review } : {}),
    ...(proposed && must && review?.verdict !== "approve" ? { blocking: true as const } : {}),
    rows: changeRows(c, titleResolver([o.after, o.before, o.published].filter(Boolean) as OntologyDef[])),
    ...((d) => (d ? { detail: d } : {}))(changeDetail(c, [o.after, o.before, o.published].filter(Boolean) as OntologyDef[])),
    ...(c.reason ? { reason: c.reason } : {}),
    ...(ev ? { evidence: ev } : {}),
    ...((u) => (u.length ? { usedBy: u } : {}))(c.kind === "measure" ? measureUsers(c.name, o.after ?? o.published) : []),
  };
}

/** 用到这个度量的指标（分子、分母或简单指标的度量；名字按全名或场景短名都认） */
function measureUsers(name: string, d: OntologyDef | null): { name: string; title: string }[] {
  if (!d) return [];
  const local = (n: string) => (n.includes(".") ? n.slice(n.indexOf(".") + 1) : n);
  const same = (n: string | undefined) => !!n && (n === name || local(n) === local(name));
  return d.metrics.flatMap((m) => (!isMetricReuse(m) && (same(m.numerator) || same(m.denominator) || same(m.measure)) ? [{ name: m.name, title: m.title || m.name }] : []));
}

export type ChangeGroupView = { section: ChangeSection; items: ChangeItem[] };

export function groupItems(items: ChangeItem[]): ChangeGroupView[] {
  return CHANGE_SECTIONS.map((section) => ({ section, items: nestMeasures(items.filter((i) => i.section === section)) })).filter((g) => g.items.length);
}

/**
 * 计算方式（度量）排在同一组里用它的第一个指标下面，标上 under（卡片缩进显示）；组里没有用它的指标就留在原处（走查 12「度量」）
 */
export function nestMeasures(items: ChangeItem[]): ChangeItem[] {
  const metricIds = new Map(items.filter((i) => i.kind === "metric").map((i) => [i.name, i.id]));
  const parentOf = (i: ChangeItem) => (i.kind === "measure" ? i.usedBy?.map((u) => metricIds.get(u.name)).find(Boolean) : undefined);
  const children = new Map<string, ChangeItem[]>();
  const rest: ChangeItem[] = [];
  for (const i of items) {
    const p = parentOf(i);
    if (p) children.set(p, [...(children.get(p) ?? []), { ...i, under: p }]);
    else rest.push(i);
  }
  if (!children.size) return items;
  return rest.flatMap((i) => [i, ...(children.get(i.id) ?? [])]);
}

export type ChangeCounts = { total: number; mustReview: number; autoApply: number; owner: number; blocking: number; reviewed: number; rejected: number };
export function changeCounts(items: ChangeItem[]): ChangeCounts {
  return {
    total: items.length,
    mustReview: items.filter((i) => i.mustReview).length,
    autoApply: items.filter((i) => i.autoApply).length,
    owner: items.filter((i) => i.classification === "owner").length,
    blocking: items.filter((i) => i.blocking).length,
    reviewed: items.filter((i) => i.review?.verdict === "approve").length,
    rejected: items.filter((i) => i.review?.verdict === "reject").length,
  };
}

/** 设置变更（kind setting）：before 取当前设置 */
export function settingChangeWithBefore(c: ChangeOp, s: OntologySettings): ChangeOp {
  const before = c.name.startsWith("values.") ? s.values?.[c.name.slice("values.".length)] : (s as unknown as Record<string, unknown>)[c.name];
  return before === undefined ? c : { ...c, before };
}

/**
 * 本体页「待处理」：草稿相对已发布的全部变更，带分类、评审结论；needsDecision 是要人处理的（必须评审还没通过、要所有者同意、被退回的）。
 */
export function draftChangeItems(o: { published: OntologyDef | null; draft: OntologyDef; layer: Layer; piiConsented?: ClassifyOptions["piiConsented"]; autoApplyOn?: boolean }): ChangeItem[] {
  const changes = diffDefs(o.published, o.draft);
  const proposals = proposalsOf(o.draft.build);
  // 来自改进建议的变更（P1 E1）：草稿里只有定义，依据记在 build.gaps.evidence，内容没改过才带上
  const usage = gapEvidenceOf(o.draft.build);
  return changes.map((c) => {
    const item = changeItem(c, { published: o.published, before: o.published, after: o.draft, layer: o.layer, piiConsented: o.piiConsented, autoApplyOn: false, proposals, reviewed: o.draft.reviewed });
    const u = usage[c.id];
    return u && u.hash === item.hash ? { ...item, evidence: { ...item.evidence, usage: u.usage } } : item;
  });
}

/**
 * 要人处理的条目：Agent 提出、必须评审还没通过的（和发布门槛同一条）、要所有者同意的、被退回的。
 * 人自己做的修改（套模板、导入定义、在界面里改）是他自己的决定，不再列成「待处理」（M2-9 走查：套完模板就冒出 15 条待处理，却又不拦发布）。
 */
export const needsDecision = (i: ChangeItem) => (i.mustReview && !!i.proposed && i.review?.verdict !== "approve") || i.classification === "owner" || i.review?.verdict === "reject";

// ── 卡片（本体变更清单） ──

export type OntologyChangesData = {
  ontologyId: string;
  ontologyName: string;
  layer: Layer;
  /** "core" 或场景标识 */
  target: string;
  summary?: string;
  groups: ChangeGroupView[];
  counts: ChangeCounts;
  /** 场景变更集里拆出去的公共本体变更（旧卡片；2026-10-15 起场景保存不再拆进公共本体，见 heldCore） */
  split?: { coreId: string; coreName: string; groups: ChangeGroupView[] };
  /** 场景保存时改到公共本体的条目：没放进这张卡、没保存（稳定性 S3），要改时单独出「改公共本体」的确认卡 */
  heldCore?: { coreId: string; coreName: string; titles: string[] };
  /** 改的是公共本体、工作空间里有几个场景（确认卡写「会影响所有场景」） */
  affectsScenarios?: number;
  /** 确认卡：被跳过的提交（参数 skip，提交里的序号） */
  skipped?: number[];
  /** 结果卡：已经写进草稿 / 已经自动应用（版本号） */
  saved?: { autoApplied?: { v: number; count: number } };
  /** 确认卡：变更里的分群（P1 N1）——新增的「现在命中谁」，改 / 删的「有几条自动规则、几个应用在用它」 */
  segments?: SegmentPreview[];
  /** 确认卡：变更里的负责人（P1 N2）——负责人怎么定、新规则会归给谁、哪些对象的负责人会变 */
  owners?: OwnerPreview[];
  /**
   * 确认卡：确认的人能发布这个本体（拆进公共本体的那部分要能发布公共本体）——确认就是评审，必须评审的条目确认后直接记为评审通过
   * （单一主助手设计 §3.3「同一张卡，不叠加」）。只在搭建模式的 save_ontology 上出现。
   */
  confirmApproves?: boolean;
};

/**
 * 确认卡上一个类型的负责人变更（P1 N2）。句子是结构（TextMsg，N9a-2），界面按界面语言翻；名字是用户内容。
 * rules：新加的规则，「名称以 JP_ 开头的 12 个广告活动 → 负责人 Yuki」与前几个对象；kept：规则命中、但已经有更靠前的负责人（不变）。
 */
export type OwnerPreview = {
  arg?: number;
  type: string;
  typeTitle: string;
  op: "add" | "update" | "remove";
  /** 改完以后负责人怎么定（按取值顺序的几句） */
  lines: TextMsg[];
  rules: { sentence: TextMsg; count: number; sample: string[] }[];
  kept: number;
  /** 负责人会变的对象数与前几个「标题：原来 → 之后」 */
  changed: number;
  changedSample: TextMsg[];
  /** 改完以后会归给谁（真实模型走查 11 严重 8）：每位成员负责几个（名字是用户内容）、没有负责人的几个与前几个标题 */
  assign?: { name: string; count: number }[];
  none?: number;
  noneSample?: string[];
  /** 按姓名对应成员时对不上成员的值（店长「张伟」2 个门店） */
  unmatched?: { value: string; count: number }[];
  truncated?: boolean;
  /** 现在算不了（来源没连接……）：原因 */
  error?: TextMsg;
};

/** 确认卡上一个分群：arg 是提交里的序号（阈值、期间改回参数用）；sample 是前几个对象的标题（用户内容） */
export type SegmentPreview = {
  arg?: number;
  name: string;
  title: string;
  op: "add" | "update" | "remove";
  /** 圈的是哪个类型（确认卡上改了门槛时按新条件试算用） */
  on?: string;
  sentence: TextMsg;
  count?: number;
  truncated?: boolean;
  sample?: string[];
  /** 现在算不了（指标暂不可算、来源没连接……）：原因（结构，界面按界面语言翻） */
  error?: TextMsg;
  usage?: { rules: number; apps: number };
  /** 新增：原条件、能改的阈值（标签是结构）、期间（条件里有不写期间的指标时才给） */
  where?: string;
  knobs?: { label: TextMsg; value: number; pos: number; len: number }[];
  window?: string;
};

/** 评审项：每个分组一项（可以整组通过）；标题是源文案，评审页翻译 */
export function changeReviewItems(d: Pick<OntologyChangesData, "groups" | "split">): { id: string; title: string }[] {
  const out: { id: string; title: string }[] = [];
  for (const g of d.groups) out.push({ id: g.section, title: CHANGE_SECTION_TITLE[g.section] });
  for (const g of d.split?.groups ?? []) if (!out.some((x) => x.id === `core:${g.section}`)) out.push({ id: `core:${g.section}`, title: CHANGE_SECTION_TITLE[g.section] });
  return out;
}

/** 评审汇总 → 每组的结论：有人退回就是退回；有人通过、没人退回就是通过；整体意见算进每一组 */
export function groupVerdicts(summary: { items: { id: string; approve: number; reject: number; comments: { comment?: string; verdict: string; reviewer: string }[] }[]; overall: { verdict: string; comment?: string; reviewer: string }[] }): Map<string, { verdict: "approve" | "reject"; comment?: string }> {
  const out = new Map<string, { verdict: "approve" | "reject"; comment?: string }>();
  const allApprove = summary.overall.filter((x) => x.verdict === "approve").length;
  const allReject = summary.overall.filter((x) => x.verdict === "reject");
  for (const it of summary.items) {
    const rejects = it.reject + allReject.length;
    const approves = it.approve + allApprove;
    const comments = [...it.comments.filter((c) => c.verdict === "reject" && c.comment), ...allReject.filter((c) => c.comment)].map((c) => `${c.reviewer}：${c.comment}`);
    if (rejects > 0) out.set(it.id, { verdict: "reject", ...(comments.length ? { comment: comments.join("\n").slice(0, 2000) } : {}) });
    else if (approves > 0) out.set(it.id, { verdict: "approve" });
  }
  return out;
}

/** 草稿里还没评审通过、拦发布的条目（发布检查用） */
export function blockingItems(o: { published: OntologyDef | null; draft: OntologyDef; layer: Layer; piiConsented?: ClassifyOptions["piiConsented"] }): ChangeItem[] {
  return draftChangeItems(o).filter((i) => i.blocking);
}

/**
 * 「待处理」（本体页清单与总览公共本体卡「待处理 N 项」同一个数据源）：草稿里要人处理的变更（必须评审没通过、要所有者同意、被退回的，
 * 以及检查变化放进草稿待处理的），加上检查变化里不带变更的待处理发现（来源报错、字段消失、对账突变……）。
 */
export function pendingOverview(o: { published: OntologyDef | null; draft: OntologyDef | null; layer: Layer; piiConsented?: ClassifyOptions["piiConsented"] }): { items: ChangeItem[]; drift: DriftItem[]; count: number } {
  const draft = o.draft ?? o.published;
  if (!draft) return { items: [], drift: [], count: 0 };
  const drift = pendingDriftItems({ draft, published: o.published });
  const driftIds = new Set(drift.flatMap((d) => d.changes ?? []));
  const items = draftChangeItems({ published: o.published, draft, layer: o.layer, piiConsented: o.piiConsented }).filter((i) => needsDecision(i) || driftIds.has(i.id));
  const driftOnly = drift.filter((d) => !d.changes?.length);
  return { items, drift: driftOnly, count: items.length + driftOnly.length };
}
