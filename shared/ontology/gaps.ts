/**
 * 改进建议与别名（P1 E1，设计 §12.1；计划 §A.6）：Agent 用本体时「没找到 / 只找到一部分 / 缺指标 / 被纠正 / 问过」的记录，
 * 攒够次数后由评判模型提议补同义词、别名、说明或指标。P1-0 放类型、常量与 gapKey；E1 补依据句子、处理结果的记录与评判模型回答的解析。
 */
import { msg, type Locale } from "../i18n/index.ts";
import { noteText, type BuildNote } from "./build/profile.ts";
import type { DriftItem } from "./drift.ts";
import { TRIGGER_LEN_MAX, TRIGGERS_MAX } from "./types.ts";
import { benchmarkKey } from "./answerability.ts";
import { sha256Hex } from "./hash.ts";
import { normalizeText } from "./normalize-text.ts";

export const GAP_KINDS = ["resolve_none", "resolve_partial", "metric_missing", "correction", "asked"] as const;
export type GapKind = (typeof GAP_KINDS)[number];
export type GapEvent = {
  ontologyId: string;
  kind: GapKind;
  term: string;
  userId: string;
  runId: string;
  detail?: { expected?: string; metric?: string; candidates?: string[] };
};
export const GAP_STATUSES = ["open", "proposed", "applied", "dismissed"] as const;
export type GapStatus = (typeof GAP_STATUSES)[number];
export type GapProposal =
  | { kind: "synonym"; target: { ref: "type" | "property" | "metric" | "segment"; name: string; type?: string }; reason: string }
  | { kind: "alias"; objectId: string; type: string; reason: string }
  | { kind: "guidance"; on?: string; metric?: string; text: string; triggers: string[]; reason: string }
  | { kind: "metric"; need: string; reason: string }
  | { kind: "none"; reason: string };

/** 只看最近几天的缺口 */
export const GAP_WINDOW_DAYS = 30;
/** 同一个缺口至少出现几次才处理 */
export const GAP_MIN_COUNT = 3;
/** 被纠正（correction）至少几次才处理 */
export const GAP_CORRECTION_MIN = 2;
/** 自动加同义词 / 别名至少要几个人用过这个说法（Semantica 建议 3：防止一个人的口头习惯被反复问进本体）；不够的进待处理 */
export const GAP_AUTO_USERS_MIN = 2;
/** 一次运行最多记几个缺口 */
export const GAP_PER_RUN_MAX = 10;
/** users 列最多记几个人 */
export const GAP_USERS_MAX = 20;
export const GAP_TERM_MAX = 80;
export const GAP_EXPECTED_MAX = 200;
/** open 的缺口多少天没再出现就删 */
export const GAP_OPEN_TTL_DAYS = 90;
/** 撤销自动加的别名后，同一个缺口多少天内不再提议 */
export const GAP_UNDO_COOLDOWN_DAYS = 30;
/** asked 行的 detail.runIds 保留最近几个 */
export const ASKED_RUN_IDS_MAX = 3;
/** 每周最多从真实提问里挑几道基准题 */
export const HISTORY_PER_WEEK_MAX = 3;
/** 从真实提问补题（P1 E5，设计 §12.5）：最近 30 天至少几个人问过；或能编辑本体的人自己问过至少几次 */
export const HISTORY_MIN_USERS = 2;
export const HISTORY_EDITOR_MIN_COUNT = 3;
/**
 * asked 行（E1 的 recordAsked 写，E5 的 supplementBenchmark 读）：key = gapKey("asked", 用户原话)，term 不存原话；
 * users = 问过的人（JSON 数组），count = 次数，detail = AskedDetail（JSON）。
 * 补成基准题后 status = applied、processedAt = 补题时间（每周上限按它数）。
 */
export type AskedDetail = {
  /** 最近几次问到它的顶层运行（最多 ASKED_RUN_IDS_MAX 个，新的在后）；补题时用 recordOfRun 取回原话 */
  runIds: string[];
  /** 这次运行里 compute_metric 算过的指标（本体里的名字，去重）；补成的题以它为 ontologyRefs.metrics */
  metrics?: string[];
};

/** onto_gaps.key：asked 用 sha256(benchmarkKey(term))（整句提问，长度不定）；其余用 normalizeText(term) */
export function gapKey(kind: GapKind, term: string): string {
  return kind === "asked" ? sha256Hex(benchmarkKey(term)) : normalizeText(term);
}

/** 缺口依据的一句话（按种类）：评审卡「依据」行、待处理条目都用它 */
export const GAP_EVIDENCE_TEXT: Record<GapKind, string> = {
  resolve_none: msg("最近 {days} 天有 {count} 次问到「{term}」没找到 · {users} 个人"),
  resolve_partial: msg("最近 {days} 天有 {count} 次问到「{term}」分不清是哪个 · {users} 个人"),
  metric_missing: msg("最近 {days} 天有 {count} 次要算「{term}」但没有这个指标 · {users} 个人"),
  correction: msg("最近 {days} 天有 {count} 次纠正了「{term}」的意思 · {users} 个人"),
  asked: msg("最近 {days} 天有 {count} 次问过这个问题 · {users} 个人"),
};

export type GapFacts = { kind: GapKind; term: string; count: number; users: number };

/** 依据句子的 BuildNote（界面、服务端按语言翻） */
export function gapEvidenceNote(g: GapFacts): BuildNote {
  return { message: GAP_EVIDENCE_TEXT[g.kind] ?? GAP_EVIDENCE_TEXT.resolve_none, params: { days: GAP_WINDOW_DAYS, count: g.count, term: g.term, users: g.users } };
}

/** 缺口依据的一句话：「最近 30 天有 4 次问到「复购」没找到 · 3 个人」 */
export function gapEvidenceText(g: GapFacts, locale: Locale): string {
  return noteText(gapEvidenceNote(g), locale);
}

/**
 * 处理结果条目的句子（DriftItem.text，参数里的叫法、标题、说明是用户内容）。
 * 结尾的「（最近 30 天问到 4 次 · 3 个人）」是依据；评审卡里另有按种类写的整句依据（gapEvidenceText）。
 */
export const GAP_TEXT = {
  synonymApplied: msg("已把「{term}」加成「{target}」的另一个叫法（最近 {days} 天问到 {count} 次 · {users} 个人）"),
  synonymPending: msg("建议把「{term}」加成「{target}」的另一个叫法（最近 {days} 天问到 {count} 次 · {users} 个人）"),
  aliasApplied: msg("现在说「{term}」也能找到{type}「{title}」（最近 {days} 天问到 {count} 次 · {users} 个人）"),
  guidancePending: msg("建议加一条 AI 指令：{text}（最近 {days} 天问到 {count} 次 · {users} 个人）"),
  metricPending: msg("还没有「{term}」这个指标：{need}（最近 {days} 天问到 {count} 次 · {users} 个人）"),
  unmatchedPending: msg("「{term}」在本体里对不上（最近 {days} 天问到 {count} 次 · {users} 个人），让助手看看要补什么"),
  correctionPending: msg("「{term}」被纠正了 {count} 次（{users} 个人）：{expected}。让助手看看本体要不要改"),
  none: msg("「{term}」不用在本体里补：{reason}（最近 {days} 天问到 {count} 次）"),
  benchmarkAdded: msg("从最近的对话补了 {n} 道基准题：{questions}"),
  /** 「让助手处理」的预填（缺指标） */
  metricPrefill: msg("补指标「{term}」：{need}。最近 {days} 天问到 {count} 次 · {users} 个人；口径写好后提交评审"),
} as const;

/** 处理结果（草稿 build.gaps.report；构建元数据，不进定义哈希）：条目复用检查变化的 DriftItem */
export type GapReport = { at: number; items: DriftItem[] };
/** 来自缺口的变更的依据（草稿 build.gaps.evidence，按变更 id；hash 对不上当前内容就不显示） */
export type GapUsage = { gapId: string; kind: GapKind; term: string; count: number; users: number; lastSeenAt: number };
export type GapEvidenceMap = Record<string, { hash: string; usage: GapUsage }>;

const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

export function gapReportOf(build: unknown): GapReport | null {
  const r = obj(obj(obj(build)?.gaps)?.report);
  return r && typeof r.at === "number" && Array.isArray(r.items) ? (r as unknown as GapReport) : null;
}

export function gapEvidenceOf(build: unknown): GapEvidenceMap {
  const e = obj(obj(obj(build)?.gaps)?.evidence);
  const out: GapEvidenceMap = {};
  for (const [id, v] of Object.entries(e ?? {})) {
    const x = obj(v);
    const u = obj(x?.usage);
    if (x && typeof x.hash === "string" && u && typeof u.gapId === "string" && typeof u.term === "string") out[id] = x as unknown as GapEvidenceMap[string];
  }
  return out;
}

/** 评判模型的回答（扁平 JSON，见 GAP_PROPOSAL_SCHEMA）→ 提议；形状不对返回 null（降级为待处理） */
export function parseGapProposal(raw: unknown): GapProposal | null {
  const r = obj(raw);
  if (!r) return null;
  const str = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined);
  const reason = str(r.reason, 300) ?? "";
  switch (r.kind) {
    case "synonym": {
      const ref = r.targetRef;
      const name = str(r.targetName, 120);
      if ((ref !== "type" && ref !== "property" && ref !== "metric" && ref !== "segment") || !name) return null;
      const type = str(r.targetType, 120);
      if (ref === "property" && !type) return null;
      return { kind: "synonym", target: { ref, name, ...(type && ref === "property" ? { type } : {}) }, reason };
    }
    case "alias": {
      const objectId = str(r.objectId, 64);
      const type = str(r.objectType, 120);
      return objectId && type ? { kind: "alias", objectId, type, reason } : null;
    }
    case "guidance": {
      const text = str(r.text, 1000);
      if (!text) return null;
      const triggers = Array.isArray(r.triggers) ? [...new Set(r.triggers.map((t) => str(t, TRIGGER_LEN_MAX)).filter((t): t is string => !!t))].slice(0, TRIGGERS_MAX) : [];
      const on = str(r.on, 120);
      const metric = str(r.metric, 120);
      return { kind: "guidance", ...(on ? { on } : {}), ...(metric ? { metric } : {}), text, triggers, reason };
    }
    case "metric": {
      const need = str(r.need, 300);
      return need ? { kind: "metric", need, reason } : null;
    }
    case "none":
      return { kind: "none", reason };
    default:
      return null;
  }
}

/** 给评判模型的 JSON schema（扁平：只选一种，其余字段按种类填） */
export const GAP_PROPOSAL_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["kind", "reason"],
  properties: {
    kind: { type: "string", enum: ["synonym", "alias", "guidance", "metric", "none"] },
    reason: { type: "string", description: "one sentence, in the same language as the term" },
    targetRef: { type: "string", enum: ["type", "property", "metric", "segment"] },
    targetName: { type: "string" },
    targetType: { type: "string" },
    objectId: { type: "string" },
    objectType: { type: "string" },
    on: { type: "string" },
    metric: { type: "string" },
    text: { type: "string" },
    triggers: { type: "array", items: { type: "string" } },
    need: { type: "string" },
  },
} as const;
