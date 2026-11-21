/**
 * 企划界面的纯函数与叫法（设计 docs/superpowers/specs/2026-11-19-plan-and-assets-design.md §5.3、§5.4；命名照概念 2026-11-20-kikaku-concept.md §4.1）：
 *   - 新建页的「一句话」：三种起点各自的句子、槽位，拼成交给 AI 的第一句（composeKickoff，照 Ptengine ai-create/composePrompt.ts）；
 *   - 文案三区（采用 / 候选 / 避免 + 核心）的状态机（copyState / reduceCopy，照 Ptengine requirementsModel.ts）；
 *   - 查证来源的环形图分段（ringArcs，比例由服务端按字算好，这里只排弧）；
 *   - 候选对照：每张卡与定稿逐栏比较（fieldChanges），交给卡片标出改了哪几栏。
 * 都不碰网络与 DOM，tests/plans-ui-model.test.ts 覆盖。
 */
import type { Tone } from "@/components/StatusPill";
import { t } from "@/lib/i18n";
import {
  COPY_USES,
  FACET_SLOTS,
  PERSONA_SLOTS,
  resolveCoreCopyId,
  type CopyUse,
  type FacetCard,
  type Messaging,
  type Persona,
  type PlanCopy,
  type PlanPoint,
  type PlanStage,
  type PlanStart,
  type RefSlot,
} from "../../../shared/plans/schema.ts";
import { SOURCE_KINDS, type SourceComposition, type SourceKind, type SourceLevel } from "../../../shared/plans/sources.ts";

// ── 叫法 ──────────────────────────────────────────────────────────────

/** 三幕（§4.1）：诉求设计 / 构成 / 线框 */
export const ACT_LABEL = {
  messaging: () => t("plan-act::诉求设计"),
  outline: () => t("plan-act::构成"),
  wireframe: () => t("plan-act::线框"),
} as const;

/** 列表的进度列（§5.4-9）：交接过即完成，不锁定 */
export const STAGE_VIEW: Record<PlanStage, { label: () => string; tone: Tone }> = {
  messaging: { label: () => t("诉求设计中"), tone: "neutral" },
  outline: { label: () => t("构成中"), tone: "info" },
  wireframe: { label: () => t("线框中"), tone: "info" },
  done: { label: () => t("plan-stage::已完成"), tone: "ok" },
};
export const stageView = (s: string) => STAGE_VIEW[(s in STAGE_VIEW ? s : "messaging") as PlanStage];

/** 画像（JTBD 五栏）与前提信息卡各栏的叫法（照 Ptengine requirementsStep.slots） */
export const SLOT_LABEL: Record<string, () => string> = {
  situation: () => t("要完成的任务"),
  problems: () => t("推力：现在哪里不满"),
  criteria: () => t("拉力：新做法吸引在哪"),
  worries: () => t("焦虑：换之前担心什么"),
  habit: () => t("惯性：现在怎么应付"),
  features: () => t("商品特点"),
  credibility: () => t("实绩与可信度"),
  purchase: () => t("购买考量因素"),
  functional: () => t("功能价值"),
  emotional: () => t("情感价值"),
  source: () => t("流量来源"),
  keywords: () => t("搜索词与广告文案"),
  device: () => t("访问设备"),
  promise: () => t("广告传达的承诺"),
  arrival: () => t("访问时的心理状态"),
  conversion: () => t("转化目标"),
  success: () => t("转化成功标准"),
  prior: () => t("转化前的行为"),
  barrier: () => t("转化障碍"),
};
/** 一条要点显示的小标题：固定栏位用界面叫法，别的用 AI 写的 bullet */
export const pointTitle = (p: PlanPoint): string => (p.key && SLOT_LABEL[p.key] ? SLOT_LABEL[p.key]() : p.bullet);

export const FACET_TITLE: Record<FacetCard["facet"], () => string> = {
  product: () => t("商品"),
  competitor: () => t("竞品"),
  channel: () => t("流量渠道"),
  data: () => t("数据洞察"),
  goal: () => t("转化目标"),
  benefit: () => t("选择我们的理由"),
};
export const FACET_DESC: Record<FacetCard["facet"], () => string> = {
  product: () => t("整理商品特点、实绩与可信度、价格等购买因素，以及功能价值和情感价值，供后续呈现商品与依据时参考。"),
  competitor: () => t("这类用户真正会拿来比较的选择：直接竞品是同类商品，间接竞品是他们现在用别的方式解决同一需求的做法。"),
  channel: () => t("访问者来自哪个广告或渠道、搜索了什么、广告承诺了什么、用什么设备。首屏要接住广告的承诺。"),
  data: () => t("从资料里的实测数据提炼洞察，并说明对页面的启示。只在资料带数据时出现。"),
  goal: () => t("希望访问者完成的那一个行动，后续构成会围绕它安排行动按钮。"),
  benefit: () => t("只保留同时胜过直接竞品、间接竞品和行业常规的优势，并说明它回应了哪条诉求。"),
};
export const COMPETITOR_KIND_LABEL = { direct: () => t("直接竞品"), indirect: () => t("间接竞品"), baseline: () => t("行业常规") } as const;

/** 文案的 8 种用途（照 Ptengine copyUse 的中文） */
export const COPY_USE_LABEL: Record<CopyUse, () => string> = {
  hook: () => t("好奇钩子"),
  explore: () => t("早期考察"),
  emotion: () => t("情感共鸣"),
  logic: () => t("逻辑说服"),
  trust: () => t("建立信任"),
  compare: () => t("对比替代"),
  reassure: () => t("消除顾虑"),
  convert: () => t("转化获客"),
};
export const COPY_ZONE_LABEL = { adopted: () => t("plan-copy::采用"), candidate: () => t("plan-copy::候选"), avoided: () => t("plan-copy::避免") } as const;

/** LP 类型（五类 + 其他；也可以自己写） */
export const LP_TYPE_OPTIONS: { id: string; label: () => string; desc: () => string }[] = [
  { id: "long-form", label: () => t("长页 LP"), desc: () => t("一页讲完、首屏就有行动按钮，投放常用") },
  { id: "site", label: () => t("站点型"), desc: () => t("多个入口、导航清楚，适合品牌或多商品") },
  { id: "article", label: () => t("文章型 LP"), desc: () => t("像一篇测评或故事，读到后面才推荐") },
  { id: "survey", label: () => t("问卷型 LP"), desc: () => t("先答几个问题，再给出推荐或留资") },
  { id: "catalog", label: () => t("目录型"), desc: () => t("商品多、按类别挑选") },
  { id: "other", label: () => t("plan-lp::其他"), desc: () => t("交给 AI 按资料判断") },
];
export function lpTypeLabel(id: string | undefined | null): string {
  if (!id) return "";
  const o = LP_TYPE_OPTIONS.find((x) => x.id === id);
  return o ? o.label() : id;
}

/** 查证来源的四类与确信度 */
export const SOURCE_KIND_LABEL: Record<SourceKind, () => string> = {
  "user-material": () => t("来自你提供的资料"),
  research: () => t("来自网络调研"),
  "earlier-step": () => t("来自上游内容"),
  inference: () => t("AI 推断（没有出处）"),
};
/** 四类来源在环形图、图例、分组上的颜色（只用 tokens） */
export const SOURCE_KIND_COLOR: Record<SourceKind, string> = {
  "user-material": "var(--ok-mark)",
  research: "var(--brand-600)",
  "earlier-step": "var(--brand-300)",
  inference: "var(--ink-4)",
};
export const LEVEL_LABEL: Record<SourceLevel, () => string> = { high: () => t("plan-level::优"), "medium-high": () => t("plan-level::良"), medium: () => t("plan-level::中"), low: () => t("plan-level::弱") };

// ── 新建：一句话 ───────────────────────────────────────────────────────

/** 句子里的槽：页面类型 + 人・货・场・目标・参考（slot 与 intake.refs 的 slot 同名） */
export type SentenceSlot = "lpType" | Exclude<RefSlot, "reference">;
export type SentencePart = { lead: () => string; slot?: SentenceSlot };
export type StartDef = { id: PlanStart; title: () => string; desc: () => string; parts: SentencePart[]; tail: () => string; /** 句子里写着「我传了文件」：没有附件时整句不发 */ needsFiles?: "image" | "file" };

/** 三种起点（照 Ptengine ai-create/templates.ts；默认一条都不选） */
export const STARTS: StartDef[] = [
  {
    id: "ready",
    title: () => t("想得差不多了"),
    desc: () => t("卖什么、给谁看、从哪来、要什么结果都清楚"),
    parts: [
      { lead: () => t("plan-sentence::这次要做一个"), slot: "lpType" },
      { lead: () => t("plan-sentence::，面向"), slot: "audience" },
      { lead: () => t("plan-sentence::，他们来自"), slot: "channel" },
      { lead: () => t("plan-sentence::，主推"), slot: "product" },
      { lead: () => t("plan-sentence::，希望他们"), slot: "goal" },
      { lead: () => t("plan-sentence::，可以参考"), slot: "inspiration" },
    ],
    tail: () => t("plan-sentence::，帮我把这份企划想清楚。"),
  },
  {
    id: "ad",
    title: () => t("从在投的广告开始"),
    desc: () => t("传一张在投广告的截图，页面接住广告的承诺"),
    parts: [
      { lead: () => t("plan-sentence::这次要做一个"), slot: "lpType" },
      { lead: () => t("plan-sentence::。我上传了在投广告的截图（见附件），主推"), slot: "product" },
      { lead: () => t("plan-sentence::，投给"), slot: "audience" },
    ],
    tail: () => t("plan-sentence::。请先看懂这张广告在承诺什么，再做一份能接住它的企划。"),
    needsFiles: "image",
  },
  {
    id: "draft",
    title: () => t("从已有的构思开始"),
    desc: () => t("传以前写的构思、草稿或竞品页截图，整理成一份企划"),
    parts: [{ lead: () => t("plan-sentence::这次要做一个"), slot: "lpType" }],
    tail: () => t("plan-sentence::。之前的构思文件我传上来了，帮我整理成一份完整的企划，缺的地方补上。"),
    needsFiles: "file",
  },
];
export const startDef = (id: PlanStart | null | undefined): StartDef | null => STARTS.find((s) => s.id === id) ?? null;

export const SLOT_NAME: Record<SentenceSlot, () => string> = {
  lpType: () => t("页面类型"),
  audience: () => t("目标用户"),
  product: () => t("商品"),
  channel: () => t("plan-slot::来源"),
  goal: () => t("plan-slot::转化目标"),
  inspiration: () => t("参考资料"),
};

/** 槽里挑中的一项（名字 + 备注） */
export type SlotPick = { key: string; title: string; note?: string };

/** 起点的附件要求有没有满足（广告要图、构思要文件） */
export function filesSatisfied(start: StartDef | null, files: { mimeType: string }[]): boolean {
  if (!start?.needsFiles) return true;
  if (start.needsFiles === "image") return files.some((f) => f.mimeType.startsWith("image/"));
  return files.length > 0;
}

/**
 * 把屏幕上那句话拼成交给 AI 的第一句（照 Ptengine composePrompt）：
 *   - 没填的槽连同它前面的引导词一起略去（不把「目标用户」当答案发出去）；
 *   - 句子写着「我传了文件」却没有附件：整句不发（槽位仍作为企划输入交给 AI，不丢信息）；
 *   - 首段被略去时去掉开头的标点；挑中的对象带备注时写成「名字（备注）」；补充说明另起一段。
 */
export function composeKickoff(o: { start: StartDef | null; picks: Partial<Record<SentenceSlot, SlotPick[]>>; hasFiles: boolean; notes?: string; join?: string }): string {
  const join = o.join ?? t("plan-sentence::、");
  const notes = (o.notes ?? "").trim();
  let sentence = "";
  if (o.start && !(o.start.needsFiles && !o.hasFiles)) {
    const out: string[] = [];
    for (const part of o.start.parts) {
      const picked = part.slot ? (o.picks[part.slot] ?? []) : [];
      if (part.slot && !picked.length) continue;
      out.push(part.lead() + picked.map((p) => (p.note?.trim() ? t("{name}（{note}）", { name: p.title, note: p.note.trim() }) : p.title)).join(join));
    }
    // 第一段（页面类型）没填时，后面那段的引导标点在句首
    const body = out
      .join("")
      .replace(/^[\s,，、.。]+/, "")
      .trim();
    sentence = body ? body + o.start.tail() : o.start.tail().replace(/^[\s,，、.。]+/, "");
  }
  return [sentence, notes].filter(Boolean).join("\n\n");
}

// ── 文案三区 ──────────────────────────────────────────────────────────

export type CopyZone = "adopted" | "candidate" | "avoided";
/** 一条文案在哪一区：核心一定在采用区 */
export function copyState(c: PlanCopy, coreId: string | undefined): CopyZone {
  if (c.id === coreId) return "adopted";
  return c.status;
}

export type CopyAction = { id: string; to: "core" | CopyZone };
/**
 * 点星 / 对勾 / 叉（照 Ptengine reduceCopyState）：星 = 设为核心（同时采用）；对勾、叉再点一次退回候选（调用方传 to: "candidate"）；
 * 核心那条不能直接改成候选或避免（要先把星给别的）。返回新的诉求设计（不认识的 id、没变化时原样返回）。
 */
export function reduceCopy(m: Pick<Messaging, "copies" | "coreCopyId">, a: CopyAction): Pick<Messaging, "copies" | "coreCopyId"> {
  if (!m.copies.some((c) => c.id === a.id)) return m;
  const core = resolveCoreCopyId(m);
  if (a.to !== "core" && a.id === core) return m;
  const status = a.to === "core" ? "adopted" : a.to;
  const copies = m.copies.map((c) => (c.id === a.id ? { ...c, status } : c));
  const out: Pick<Messaging, "copies" | "coreCopyId"> = { copies, ...(m.coreCopyId ? { coreCopyId: m.coreCopyId } : {}) };
  if (a.to === "core") out.coreCopyId = a.id;
  return out;
}
/** 对勾 / 叉按下时要去的区：已经在那一区就退回候选 */
export const toggleTarget = (current: CopyZone, pressed: "adopted" | "avoided"): CopyZone => (current === pressed ? "candidate" : pressed);

/** 三区的列表（编号跟着生成顺序，筛选只隐藏、不改号；核心排在采用区第一） */
export function copyZones(m: Pick<Messaging, "copies" | "coreCopyId">, use: CopyUse | null): Record<CopyZone, { copy: PlanCopy; no: number }[]> {
  const core = resolveCoreCopyId(m);
  const all = m.copies.map((copy, i) => ({ copy, no: i + 1 })).filter((x) => !use || x.copy.use === use);
  const zone = (z: CopyZone) => all.filter((x) => copyState(x.copy, core) === z);
  return { adopted: zone("adopted").sort((a, b) => Number(b.copy.id === core) - Number(a.copy.id === core)), candidate: zone("candidate"), avoided: zone("avoided") };
}
export const copyUseCounts = (copies: PlanCopy[]): Record<CopyUse, number> => Object.fromEntries(COPY_USES.map((u) => [u, copies.filter((c) => c.use === u).length])) as Record<CopyUse, number>;

// ── 查证来源的环形图 ─────────────────────────────────────────────────

export type RingArc = { kind: SourceKind; dash: number; offset: number; color: string };
/** 四类来源在一圈上的分段（长度按比例，起点接着上一段）；比例为 0 的不画 */
export function ringArcs(c: SourceComposition, circumference: number): RingArc[] {
  let offset = 0;
  const out: RingArc[] = [];
  for (const kind of SOURCE_KINDS) {
    const share = Math.max(0, Math.min(1, c[kind] ?? 0));
    const dash = circumference * share;
    if (dash > 0) out.push({ kind, dash, offset, color: SOURCE_KIND_COLOR[kind] });
    offset += dash;
  }
  return out;
}
/** 环形图的读屏说明：「来自你提供的资料 60%，AI 推断（没有出处）40%」 */
export function ringLabel(c: SourceComposition): string {
  return SOURCE_KINDS.filter((k) => (c[k] ?? 0) > 0)
    .map((k) => `${SOURCE_KIND_LABEL[k]()} ${Math.round((c[k] ?? 0) * 100)}%`)
    .join(t("plan-sentence::、"));
}

// ── 候选对照 ─────────────────────────────────────────────────────────

/** 一组要点按「栏」对齐的键：固定栏位用 key，别的用标签（同名第二条加序号） */
function pointKeys(rows: PlanPoint[]): string[] {
  const seen = new Map<string, number>();
  return rows.map((r) => {
    const base = r.key || `#${r.bullet}`;
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    return n ? `${base}~${n}` : base;
  });
}
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * 一张卡（画像 / 前提信息卡 / 诉求轴 / 选择理由）在候选里改了哪几栏：返回栏的键（与 pointKeys 一致）+ 卡头（"title"、"summary"）。
 * 新增的栏、删掉的栏、内容变了的栏都算；完全一样返回空数组。卡片据此给改过的栏加标记，人一眼看出 AI 动了哪里。
 */
export function fieldChanges(before: { title?: string; summary?: string; rows: PlanPoint[] } | null, after: { title?: string; summary?: string; rows: PlanPoint[] } | null): string[] {
  if (!before || !after) return [];
  const out: string[] = [];
  if ((before.title ?? "") !== (after.title ?? "")) out.push("title");
  if ((before.summary ?? "") !== (after.summary ?? "")) out.push("summary");
  const bk = pointKeys(before.rows);
  const ak = pointKeys(after.rows);
  const bm = new Map(bk.map((k, i) => [k, before.rows[i]]));
  const am = new Map(ak.map((k, i) => [k, after.rows[i]]));
  for (const k of ak) if (!same(bm.get(k), am.get(k))) out.push(k);
  for (const k of bk) if (!am.has(k)) out.push(k);
  return [...new Set(out)];
}
export const rowKeys = pointKeys;

export const personaRows = (p: Persona | null | undefined) => (p ? { title: p.name, rows: p.analysis } : null);
export const facetRows = (f: FacetCard | null | undefined) => (f ? { title: f.title, summary: f.summary, rows: f.points } : null);

/** 画像五栏 / 卡片固定栏按界面顺序排（AI 可能乱序给）；不在固定栏里的排在后面 */
export function orderedRows(rows: PlanPoint[], facet: "persona" | FacetCard["facet"]): PlanPoint[] {
  const order: readonly string[] = facet === "persona" ? PERSONA_SLOTS : facet in FACET_SLOTS ? FACET_SLOTS[facet as keyof typeof FACET_SLOTS] : [];
  if (!order.length) return rows;
  const rank = (p: PlanPoint) => {
    const i = p.key ? order.indexOf(p.key) : -1;
    return i < 0 ? order.length : i;
  };
  return rows.map((p, i) => ({ p, i })).sort((a, b) => rank(a.p) - rank(b.p) || a.i - b.i).map((x) => x.p);
}

/** 候选条目的说明（逐项采用的清单）：画像 / 卡片按名字，其余按单元的叫法 */
export function candidateItemLabel(item: { unit: string; key: string; label: string }): string {
  if (item.unit === "persona") return t("用户画像「{name}」", { name: item.label });
  if (item.unit === "card") return FACET_TITLE[item.key as FacetCard["facet"]]?.() ?? item.label;
  if (item.unit === "axes") return t("诉求轴");
  if (item.unit === "zeitgeist") return t("时代气氛（只给后续步骤用）");
  if (item.unit === "copies") return t("价值主张文案");
  if (item.unit === "storyline") return t("诉求假设");
  if (item.unit === "audience") return t("受众分析");
  if (item.unit === "order") return t("区块顺序");
  if (item.unit === "section" || item.unit === "wf") return t("区块「{name}」", { name: item.label });
  return item.label;
}
export const OP_LABEL = { add: () => t("plan-op::新增"), replace: () => t("plan-op::修改"), remove: () => t("plan-op::删除"), order: () => t("plan-op::调整顺序") } as const;

// ── 缺项 ─────────────────────────────────────────────────────────────

/** 服务端完整性校验的缺项（code）→ 界面上的一句话；target 是画像名 / 卡片 / 区块 */
export function gapText(g: { code: string; target?: string; n?: number }): string {
  const target = g.target ? (FACET_TITLE[g.target as FacetCard["facet"]]?.() ?? g.target) : "";
  switch (g.code) {
    case "no_persona":
      return t("还没有用户画像");
    case "too_many_personas":
      return t("用户画像最多 {n} 个", { n: g.n ?? 3 });
    case "persona_slots":
      return t("画像「{name}」还有栏没写", { name: target });
    case "card_missing":
      return t("还没有「{name}」", { name: target });
    case "card_slots":
      return t("「{name}」还有栏没写", { name: target });
    case "competitor_direct":
      return t("直接竞品不到 2 个");
    case "competitor_indirect":
      return t("间接竞品不到 2 个");
    case "competitor_baseline":
      return t("缺行业常规");
    case "data_card_missing":
      return t("资料里有数据，还缺数据洞察");
    case "zeitgeist_missing":
      return t("还缺时代气氛");
    case "axes":
      return t("诉求轴不到 3 条");
    case "benefits":
      return t("选择理由不到 2 条或栏没写全");
    case "copies_missing":
      return t("还没有价值主张文案");
    case "copies_all_avoided":
      return t("没有可用的文案（全部标了避免）");
    case "copies_count":
    case "copies_uses":
    case "copies_reference":
    case "copies_placeholder":
      return t("这批文案不够完整（条数、用途或参照）");
    case "storyline":
      return t("还缺诉求假设");
    case "sections_count":
      return t("构成不到 3 块");
    case "section_slots":
      return t("区块「{name}」还有内容没写", { name: target });
    case "wf_missing":
    case "wf_extra":
    case "wf_copy_missing":
      return t("线框和构成还没对上");
    default:
      return t("还有内容没写全");
  }
}

// ── 改一个字段 ───────────────────────────────────────────────────────

/** JSON 指针（/messaging/personas/0/analysis/2/details）的键 */
export const pointerKeys = (path: string): string[] => path.split("/").slice(1).map((k) => k.replace(/~1/g, "/").replace(/~0/g, "~"));
/** 不改原对象，按键路径写一个值（中间缺的不建：路径不存在就原样返回） */
export function setAt<T>(root: T, keys: string[], value: unknown): T {
  if (!keys.length) return value as T;
  const [k, ...rest] = keys;
  if (Array.isArray(root)) {
    const i = Number(k);
    if (!Number.isInteger(i) || i < 0 || i >= root.length) return root;
    const child = setAt(root[i], rest, value);
    if (child === root[i]) return root;
    const out = [...root];
    out[i] = child;
    return out as T;
  }
  if (root && typeof root === "object") {
    const o = root as Record<string, unknown>;
    if (rest.length && !(k! in o)) return root;
    const child = setAt(o[k!], rest, value);
    return child === o[k!] ? root : ({ ...o, [k!]: child } as T);
  }
  return root;
}

// ── 撤回 / 重做 ──────────────────────────────────────────────────────

export type RevisionLink = { rev: number; restoredFrom: number | null };
/**
 * 撤回与重做的目标（修订新的在前）。「回到第 N 笔之前」写出的修订带 restoredFrom = N：
 *   - 从新往旧看，已经被撤过的跳过；撤回 / 重做本身不是撤回的对象，只记下它撤掉了哪一笔；
 *   - 第一笔没被撤过的普通改动 = 撤回目标（⌘Z 连按一笔一笔往回撤，不会撤了又恢复）；
 *   - 在遇到普通改动之前、最新一笔没被撤掉的「撤回」（它撤的是普通改动）= 重做目标；之后又有新改动就不能重做了。
 * 撤回 = restore(undo)；重做 = restore(redo)（回到那笔撤回之前 = 被撤的改动又回来）。
 */
export function undoTargets(revs: RevisionLink[]): { undo: number | null; redo: number | null } {
  const byRev = new Map(revs.map((r) => [r.rev, r]));
  const undone = new Set<number>();
  let redo: number | null = null;
  for (const r of revs) {
    if (undone.has(r.rev)) continue;
    if (r.restoredFrom != null) {
      const target = byRev.get(r.restoredFrom);
      if (redo === null && (!target || target.restoredFrom == null)) redo = r.rev;
      undone.add(r.restoredFrom);
      continue;
    }
    return { undo: r.rev, redo };
  }
  return { undo: null, redo };
}
