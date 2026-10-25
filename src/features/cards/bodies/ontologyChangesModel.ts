/**
 * 本体变更清单卡片（ontology_changes，计划 M2-5）的纯函数：每条的标记（必须评审 / 会自动应用 / 需要所有者同意 / 评审结论）、
 * 依据一行、计数一行、取消勾选（参数 skip）。确认卡、结果卡、评审页、本体页「待处理」共用。
 */
import { CHANGE_FIELD_LABEL, CHANGE_KIND_NOUN, CHANGE_SECTION_TITLE, type ChangeCounts, type ChangeDetail, type ChangeEvidence, type ChangeItem, type ChangeRow, type ChangeSection, type MeasureText, type OntologyChangesData, type OwnerPreview, type SegmentPreview } from "../../../../shared/ontology/changes";
import type { Tone } from "@/components/StatusPill";
import { formatNumber } from "../format";
import { locale, t } from "@/lib/i18n";
import { msg } from "../../../../shared/i18n";
import { gapEvidenceText } from "../../../../shared/ontology/gaps";
import { msgSay } from "@/features/ontology/readable";

export type Mark = "added" | "changed" | "removed";
export const markOf = (op: ChangeItem["op"]): Mark => (op === "add" ? "added" : op === "remove" ? "removed" : "changed");

export type ItemPill = { key: string; tone: Tone; text: string; hint?: string };

/** 一条变更的标记；saved：结果卡（已经写进草稿，「会自动应用」换成「已自动应用」） */
export function itemPills(i: ChangeItem, o: { saved?: boolean; autoApplied?: boolean } = {}): ItemPill[] {
  const out: ItemPill[] = [];
  if (i.review?.verdict === "approve") out.push({ key: "approved", tone: "ok", text: t("评审通过") });
  else if (i.review?.verdict === "reject") out.push({ key: "rejected", tone: "err", text: t("评审退回"), ...(i.review.comment ? { hint: i.review.comment } : {}) });
  else if (i.mustReview) out.push({ key: "review", tone: "warn", text: t("change-pill::必须评审"), hint: t("口径、身份、划分、动作和个人信息的改动要评审通过后才能发布") });
  if (i.classification === "owner")
    out.push(
      i.ownerNeed === "storage"
        ? { key: "owner", tone: "err", text: t("需要所有者同意存储"), hint: t("来源类型保持实时查询；要存进 Kumi 时在对话里确认同步就行，不用改定义") }
        : i.ownerNeed === "access"
          ? { key: "owner", tone: "err", text: t("需要所有者修改"), hint: t("能查看个人信息的人只有工作空间所有者能改") }
          : { key: "owner", tone: "err", text: t("需要所有者同意存储"), hint: t("含个人信息：工作空间所有者同意保存后才能发布") },
    );
  if (i.autoApply) out.push(o.saved ? (o.autoApplied ? { key: "auto", tone: "ok", text: t("已自动应用") } : { key: "auto", tone: "neutral", text: t("没能自动应用，留在草稿里") }) : { key: "auto", tone: "ok", text: t("确认后直接生效"), hint: t("只新增、不改口径：保存后直接生效，可以在概览里撤销") });
  return out;
}

/** 依据：使用情况（P1 E1：「最近 30 天有 4 次问到「复购」没找到 · 3 个人」）· 画像 · 覆盖率 · 周报列 · 预览数字（label 是界面文字，value 是用户内容） */
export function evidenceParts(e: ChangeEvidence | undefined): { label: string; value: string }[] {
  if (!e) return [];
  return [
    e.usage ? { label: t("依据"), value: gapEvidenceText(e.usage, locale()) } : null,
    // 画像来自上传的文件时写成「来自你上传的「xxx.csv」」（走查 8：「画像 xxx.csv」看不懂）
    e.profile ? (/\.(csv|tsv|xlsx?|json)$/i.test(e.profile.trim()) ? { label: "", value: t("来自你上传的「{file}」", { file: e.profile.trim() }) } : { label: t("画像"), value: e.profile }) : null,
    typeof e.coverage === "number" ? { label: t("覆盖率"), value: formatNumber(e.coverage, "percent") } : null,
    e.reportColumn ? { label: t("周报列"), value: e.reportColumn } : null,
    e.preview ? { label: t("预览"), value: e.preview } : null,
  ].filter((x): x is { label: string; value: string } => !!x);
}

/** 依据一行（纯文字，例如评审摘要） */
export const evidenceText = (e: ChangeEvidence | undefined): string | null => {
  const parts = evidenceParts(e);
  return parts.length ? parts.map((p) => (p.label ? `${p.label} ${p.value}` : p.value)).join(" · ") : null;
};

const AGG_TEXT: Record<string, string> = { sum: msg("agg::求和"), count: msg("agg::计数"), count_distinct: msg("agg::去重计数"), min: msg("agg::最小值"), max: msg("agg::最大值"), avg: msg("agg::平均值") };

/** 度量写成一句业务话：「合作」的「费用」求和、「合作」计数（带筛选） */
export function measureText(m: MeasureText | undefined): string {
  if (!m) return t("（空）");
  const agg = AGG_TEXT[m.agg] ? t(AGG_TEXT[m.agg]) : m.agg;
  const s = m.property ? t("「{on}」的「{property}」{agg}", { on: m.on || t("（没写类型）"), property: m.property, agg }) : t("「{on}」{agg}", { on: m.on || t("（没写类型）"), agg });
  return m.filtered ? t("{text}（带筛选）", { text: s }) : s;
}

/** 关系写成完整的句子：「每个合作属于一个达人」 */
export function linkSentence(l: NonNullable<ChangeDetail["link"]>): string {
  if (!l.title) return t("{from} 和 {to} 对应起来", { from: l.from, to: l.to });
  if (l.cardinality === "one_to_many") return t("每个{from}{title}多个{to}", l);
  if (l.cardinality === "many_to_many") return t("{from}和{to}多对多：{title}", l);
  return t("每个{from}{title}一个{to}", l);
}

/** 计数一行：「4 条变更 · 1 条必须评审 · 1 条会自动应用 · 1 条需要所有者同意」 */
export function countsLine(c: ChangeCounts, o: { saved?: boolean } = {}): string {
  const parts = [c.total === 1 ? t("1 条变更") : t("{n} 条变更", { n: c.total })];
  if (c.mustReview) parts.push(c.mustReview === 1 ? t("1 条必须评审") : t("{n} 条必须评审", { n: c.mustReview }));
  if (c.reviewed) parts.push(c.reviewed === 1 ? t("1 条评审通过") : t("{n} 条评审通过", { n: c.reviewed }));
  if (c.rejected) parts.push(c.rejected === 1 ? t("1 条评审退回") : t("{n} 条评审退回", { n: c.rejected }));
  if (c.autoApply) parts.push(o.saved ? (c.autoApply === 1 ? t("1 条已自动应用") : t("{n} 条已自动应用", { n: c.autoApply })) : c.autoApply === 1 ? t("1 条确认后直接生效") : t("{n} 条确认后直接生效", { n: c.autoApply }));
  if (c.owner) parts.push(c.owner === 1 ? t("1 条需要所有者同意") : t("{n} 条需要所有者同意", { n: c.owner }));
  return parts.join(" · ");
}

/** 设置项的名字（来源参数 values.* 是本体作者起的键，原样显示） */
const SETTING_LABEL: Record<string, string> = { timezone: CHANGE_FIELD_LABEL.timezone, currency: CHANGE_FIELD_LABEL.currency, autoApply: msg("自动应用"), piiAccess: msg("能查看个人信息的人") };

/** 一条的标题：「指标 · 预算合计」「属性 · 营销活动 · 主推渠道」「设置 · 时区」 */
export function itemTitle(i: Pick<ChangeItem, "kind" | "owner" | "title" | "name" | "detail" | "setting">, title?: string): string {
  // 关系写成完整的句子（「关系 · 每个合作属于一个达人」），不只写「属于」
  const link = i.kind === "link" && i.detail?.link ? linkSentence({ ...i.detail.link, title: title ?? i.detail.link.title }) : null;
  // 验证规则没写名字：显示「（未命名验证规则）」（确认卡上有改名入口），不拿英文名或整段提示语当标题（走查 9）
  const own = link ?? (i.kind === "setting" && i.setting ? t(i.setting.label) : i.kind === "setting" && SETTING_LABEL[i.name] ? t(SETTING_LABEL[i.name]) : i.kind === "constraint" ? (title?.trim() || i.title || t("（未命名验证规则）")) : (title ?? (i.title || i.name)));
  return [t(CHANGE_KIND_NOUN[i.kind]), i.owner, own].filter(Boolean).join(" · ");
}

export const sectionTitle = (s: ChangeSection) => t(CHANGE_SECTION_TITLE[s]);

/** 评审项（分组）的标题：拆出去的公共本体变更写「公共本体 · 口径」 */
export function reviewItemTitle(id: string, title: string): string {
  return id.startsWith("core:") ? t("公共本体 · {group}", { group: t(title) }) : t(title);
}

/** 取消 / 恢复勾选一条提交（参数 skip） */
/** 确认卡上取消 / 恢复自动加上的「按单个对象拆」维度（参数 noAutoDimensions，按提交的序号） */
export function toggleAutoDimensions(args: Record<string, unknown>, arg: number): Record<string, unknown> {
  const cur = Array.isArray(args.noAutoDimensions) ? (args.noAutoDimensions as number[]) : [];
  const next = cur.includes(arg) ? cur.filter((x) => x !== arg) : [...cur, arg].sort((a, b) => a - b);
  const out = { ...args };
  if (next.length) out.noAutoDimensions = next;
  else delete out.noAutoDimensions;
  return out;
}

export function toggleSkip(args: Record<string, unknown>, arg: number): Record<string, unknown> {
  const cur = Array.isArray(args.skip) ? (args.skip as number[]) : [];
  const next = cur.includes(arg) ? cur.filter((x) => x !== arg) : [...cur, arg].sort((a, b) => a - b);
  const out = { ...args };
  if (next.length) out.skip = next;
  else delete out.skip;
  return out;
}

export const skippedOf = (args: Record<string, unknown> | undefined): Set<number> => new Set(Array.isArray(args?.skip) ? (args!.skip as number[]) : []);

/** 前后对比的值：空写「（空）」 */
export const rowValue = (v: string | null) => v ?? t("（空）");

/** 前后对比的值：有业务话（维度标题、按日 / 按周、金额、自有口径……）用业务话，否则原值 */
export function rowSide(r: Pick<ChangeRow, "before" | "after" | "words">, side: "before" | "after"): string {
  const w = r.words?.[side];
  return w?.length ? w.map((x) => t(x)).join(t("、")) : rowValue(r[side]);
}

/**
 * 数据包设置的取值（演示走查：卡上露出 omni_purchase）：有业务话用业务话；原来没填、按默认值算的写「默认（全渠道购买）」
 */
export function settingSide(i: Pick<ChangeItem, "rows" | "setting">, side: "before" | "after"): string {
  const r = i.rows.find((x) => !x.tech);
  const v = r?.[side] ?? null;
  const word = (x: string) => (i.setting?.words?.[x] ? t(i.setting.words[x]) : x);
  if (v === null && side === "before" && i.setting?.default !== undefined) return t("默认（{value}）", { value: word(i.setting.default) });
  return v === null ? rowValue(null) : word(v);
}

/** 验证规则还没有名字（确认卡上提示改名） */
export const untitledConstraint = (i: Pick<ChangeItem, "kind" | "title">, title?: string) => i.kind === "constraint" && !(title?.trim() || i.title);


// ── 分群（P1 N1）：确认卡上的「现在命中谁」与「谁在用它」 ──

/** 结果卡上自动应用的一行：全部直接生效时只说生效了；还有要评审的才说「其余写进了草稿」 */
export const autoAppliedLine = (v: number, c: ChangeCounts): string =>
  c.autoApply >= c.total ? t("已生效，发布成了 v{v}，Agent 马上能用", { v }) : t("只新增的已自动应用为 v{v}，Agent 马上能用；其余写进了草稿", { v });

type Sentence = { message: string; params?: Record<string, string | number | Sentence> };
/**
 * 分群确认卡改了阈值以后，句子里的旧数字换成新数字（P1 营销人员通读：改成 650 了标题还写 600）。句子是服务端拼好的
 * 结构化文案，数字在参数里（可能带千分位）；只换和旧值相同的参数，没改时原样返回。
 */
export function sentenceWithKnobs<T extends Sentence>(m: T, before: number[], after: number[]): T {
  const swaps = new Map<string, string>();
  before.forEach((b, i) => {
    if (after[i] === undefined || after[i] === b || !Number.isFinite(after[i])) return;
    for (const f of [(n: number) => String(n), (n: number) => n.toLocaleString("en-US")]) swaps.set(f(b), f(after[i]));
  });
  if (!swaps.size) return m;
  const walk = (x: Sentence): Sentence =>
    x.params ? { ...x, params: Object.fromEntries(Object.entries(x.params).map(([k, v]) => [k, typeof v === "object" ? walk(v) : swaps.has(String(v)) ? swaps.get(String(v))! : v])) } : x;
  return walk(m) as T;
}

/** 「现在有 4 个：春季拉新 A、春季拉新 B……」；没有命中、算不了、只看了前 500 个各一句 */
export function segmentHitLine(p: Pick<SegmentPreview, "count" | "truncated" | "sample" | "error">): string {
  if (p.error) return t("现在算不了：{reason}", { reason: msgSay(p.error) });
  if (p.count === undefined) return "";
  if (!p.count) return t("现在没有符合的");
  const names = (p.sample ?? []).join(t("、"));
  const more = p.count > (p.sample?.length ?? 0);
  if (p.truncated) return t("现在至少有 {n} 个（只看了花费最高的 500 个）：{names}", { n: p.count, names: more ? t("{names}……", { names }) : names });
  return p.count === 1 ? t("现在有 1 个：{names}", { names }) : t("现在有 {n} 个：{names}", { n: p.count, names: more ? t("{names}……", { names }) : names });
}

/** 负责人改完以后会归给谁（真实模型走查 11 严重 8）：「改完以后：王丽 3 个、陈强 2 个；没有负责人的 1 个：徐汇店」；没算出来时为空 */
export function ownerAssignLine(p: Pick<OwnerPreview, "assign" | "none" | "noneSample">): string {
  if (!p.assign) return "";
  const who = p.assign.map((a) => t("{name} {n} 个", { name: a.name, n: formatNumber(a.count) })).join(t("、"));
  const sample = (p.noneSample ?? []).join(t("、"));
  const none = p.none ? (sample ? t("没有负责人的 {n} 个：{names}", { n: formatNumber(p.none), names: p.none > (p.noneSample?.length ?? 0) ? t("{names}……", { names: sample }) : sample }) : t("没有负责人的 {n} 个", { n: formatNumber(p.none) })) : "";
  if (!who) return none ? t("改完以后：{none}", { none }) : "";
  return none ? t("改完以后：{who}；{none}", { who, none }) : t("改完以后：{who}", { who });
}

/** 按姓名对应成员时对不上的值：「这些对不上工作空间成员（没有这个人或重名）：张伟（2 个）、李娜」 */
export function ownerUnmatchedLine(p: Pick<OwnerPreview, "unmatched">): string {
  if (!p.unmatched?.length) return "";
  const list = p.unmatched.map((u) => (u.count > 1 ? t("{value}（{n} 个）", { value: u.value, n: formatNumber(u.count) }) : u.value)).join(t("、"));
  return t("这些对不上工作空间里的成员（没有这个人或重名），确认后先没有负责人，可以逐个手动指定：{list}", { list });
}

/** 改 / 删已有分群：「有 2 条自动规则、1 个应用在用它，改了会影响它们」；没人用时不写 */
export function segmentUsageLine(p: Pick<SegmentPreview, "usage" | "op">): string {
  const u = p.usage;
  if (!u || (!u.rules && !u.apps)) return "";
  const parts = [u.rules ? t("{n} 条自动规则", { n: u.rules }) : "", u.apps ? t("{n} 个应用", { n: u.apps }) : ""].filter(Boolean).join(t("、"));
  return p.op === "remove" ? t("有 {who}在用它，删了以后它们会停下", { who: parts }) : t("有 {who}在用它，改了会影响它们", { who: parts });
}

/** 这次确认后全部直接生效（每一条没取消勾选的都会自动应用）：主按钮写「保存并生效」 */
export function appliesOnConfirm(d: Pick<OntologyChangesData, "groups" | "split">, args?: Record<string, unknown>): boolean {
  if (d.split?.groups.some((g) => g.items.length)) return false;
  const skipped = skippedOf(args);
  const items = d.groups.flatMap((g) => g.items).filter((i) => i.arg === undefined || !skipped.has(i.arg));
  return items.length > 0 && items.every((i) => i.autoApply);
}
