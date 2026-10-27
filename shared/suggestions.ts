/**
 * 缺什么自己提（流 g，docs/superpowers/specs/2026-10-26-g-design.md）：Kumi 补得上的缺口——缺平台数据、能看不能改、想固定看的一组数、
 * 想定期收到的报告、反复做的一串步骤。这里放种类、门槛、排序的纯函数与标题文案（前后端共用）；记、开工、核对在 server/suggestions/。
 *
 * 门槛（拍板事项 6）：最近 7 天第 2 次，或最近 30 天 2 个人，或有人明说想要；同时最多 3 条；「先不」30 天；「不再提」永久（个性化里能恢复）。
 */
import { msg } from "./i18n/index.ts";
import { dt, type DecisionText } from "./decisions.ts";
import { platformLabel } from "./ontology/labels.ts";
import { GAP_UNDO_COOLDOWN_DAYS, GAP_WINDOW_DAYS } from "./ontology/gaps.ts";

export const SUGGESTION_KINDS = ["connection", "action", "dashboard", "report", "skill"] as const;
export type SuggestionKind = (typeof SUGGESTION_KINDS)[number];
export const isSuggestionKind = (x: unknown): x is SuggestionKind => typeof x === "string" && (SUGGESTION_KINDS as readonly string[]).includes(x);

/** open 攒次数 / 过了门槛等拍板；building 正在补；done 补上了；failed 没建成（回到清单能再试）；dismissed 先不（until 之前）；muted 不再提 */
export type SuggestionStatus = "open" | "building" | "done" | "failed" | "dismissed" | "muted";

/** 「这周」= 最近几天 */
export const SUGGEST_WEEK_DAYS = 7;
/** 这周第几次就提 */
export const SUGGEST_MIN_WEEK = 2;
/** 几个人碰到就提（最近 GAP_WINDOW_DAYS 天） */
export const SUGGEST_MIN_USERS = 2;
/** 同时最多几条 */
export const SUGGEST_MAX_OPEN = 3;
/** 「先不」之后几天不再提（沿用本体改进建议的冷却） */
export const SUGGEST_COOLDOWN_DAYS = GAP_UNDO_COOLDOWN_DAYS;
/** 没有同类记录时的积分估计（一次性；report 是每次发送） */
export const SUGGEST_COST_DEFAULT: Record<SuggestionKind, number> = { connection: 5, action: 15, dashboard: 40, report: 10, skill: 15 };

const DAY = 86_400_000;

/** 一条建议的内容（suggestions.detail，JSON）：叫法、平台、集成、操作、要做成什么样、「学一下」的出处 */
export type SuggestionDetail = {
  term: string;
  /** connection / action：标准平台（shared/ontology/standard-actions.ts） */
  platform?: string;
  /** action：哪个集成、哪个操作 */
  integrationId?: string;
  integrationName?: string;
  actionTitle?: string;
  /** dashboard / report / skill：要做成什么样（一句话，模型或学一下写） */
  need?: string;
  /** 「学一下」读到材料依赖它（流 l 调 proposeSuggestion） */
  via?: { kind: "learn"; title: string; sessionId?: string };
};

export type SuggestionHitFacts = { userId: string; at: number };
export type SuggestionFacts = { week: number; users: number; total: number };

/** 这一轮（since 之后）的次数：最近 7 天几次、最近 30 天几个人、一共几次 */
export function suggestionFacts(hits: SuggestionHitFacts[], now: number, since: number): SuggestionFacts {
  const xs = hits.filter((h) => h.at >= since);
  const week = xs.filter((h) => h.at > now - SUGGEST_WEEK_DAYS * DAY).length;
  const users = new Set(xs.filter((h) => h.at > now - GAP_WINDOW_DAYS * DAY).map((h) => h.userId)).size;
  return { week, users, total: xs.length };
}

/** 过没过门槛（能不能进「等你处理」）；没建成的回到清单 */
export function isEligible(s: { status: string; wishedBy: string | null; until: number | null }, f: SuggestionFacts, now: number): boolean {
  // 先不过了冷却也不直接回来：再碰到时从头算（server/suggestions/service.ts recordSuggestion 重置成 open）
  if (s.status !== "open" && s.status !== "failed") return false;
  void now;
  return !!s.wishedBy || f.week >= SUGGEST_MIN_WEEK || f.users >= SUGGEST_MIN_USERS;
}

/** 同组里的急迫程度：40 + 次数 × 人数 × 2，最多 60 */
export const suggestionScore = (f: SuggestionFacts): number => 40 + Math.min(20, Math.max(1, f.week) * Math.max(1, f.users) * 2);

/** 要补什么（标题） */
export function suggestionTitle(kind: SuggestionKind, d: SuggestionDetail): DecisionText {
  switch (kind) {
    case "connection":
      return dt(msg("补上 {platform} 数据"), { platform: platformLabel(d.platform, d.term) });
    case "action":
      return d.integrationName && d.actionTitle ? dt(msg("让 Kumi 能在「{name}」上{action}"), { name: d.integrationName, action: d.actionTitle }) : dt(msg("让 Kumi 能做「{term}」"), { term: d.term });
    case "dashboard":
      return dt(msg("做一个「{term}」看板"), { term: d.term });
    case "report":
      return dt(msg("每周一把「{term}」发给你"), { term: d.term });
    case "skill":
      return dt(msg("新建技能「{term}」"), { term: d.term });
  }
}

/** 对话里那一行的主语（名词，不是指令：「Google Ads 数据已补上」） */
export function suggestionSubject(kind: SuggestionKind, d: SuggestionDetail): DecisionText {
  switch (kind) {
    case "connection":
      return dt(msg("{platform} 数据"), { platform: platformLabel(d.platform, d.term) });
    case "action":
      return d.integrationName && d.actionTitle ? dt(msg("「{name}」的{action}"), { name: d.integrationName, action: d.actionTitle }) : dt(msg("「{term}」"), { term: d.term });
    case "dashboard":
      return dt(msg("「{term}」看板"), { term: d.term });
    case "report":
      return dt(msg("「{term}」周报"), { term: d.term });
    case "skill":
      return dt(msg("技能「{term}」"), { term: d.term });
  }
}

/** 对话里那一行（会话详情 runs[].suggestions，server/suggestions/service.ts suggestionLinesFor） */
/** 「补上」开的会话的来源（会话页顶部横幅「来自「等你处理」的建议补上：…」，GET /sessions/:id 的 fillOrigin） */
export type FillOrigin = { kind: SuggestionKind; title: DecisionText; by: string; at: number };

export type SuggestionLineView = {
  id: string;
  /** 决策台里的 id（「现在补上」用） */
  itemId: string;
  kind: SuggestionKind;
  /** 连接类：哪个平台（补上后回答下面不再写「X 的数据还没接入」） */
  platform?: string;
  /** proposed：已提（在「等你处理」里）；building：正在补；done：补上了；failed：没建成（只给所有者）；declined：所有者先不补（只给别人） */
  state: "proposed" | "building" | "done" | "failed" | "declined";
  /** 主语（名词）：「Google Ads 数据」「「各渠道周对比」周报」 */
  subject: DecisionText;
  /** 提给了谁（所有者的名字） */
  owners: string[];
  /** 最近 7 天几次 */
  week: number;
  /** 明说想要的人（名字；空串 = 看的人自己） */
  wishedBy?: string;
  /** 拍板 / 补上的人（空串 = 看的人自己）与时间 */
  by?: string;
  at?: number;
  /** 搭建会话（只给拍板的那个所有者） */
  fillSessionId?: string;
  /** 拍板的回执（只给拍板的人：行内「停下」用） */
  receiptId?: string;
  /** 补上了的东西在哪看（看板、定时报告） */
  target?: { name: "automation"; id: string } | { name: "app"; id: string };
  /** 没建成的原因 */
  reason?: DecisionText;
  /** 看的人能不能当场「现在补上」/「再试」（所有者，且这条在清单里、条件够） */
  canFill: boolean;
  /** 当场补上之前展开的三行（与「等你处理」里同一份）：补上之后 / 你要做的 / 花多少 */
  offer?: { after: DecisionText; todo: DecisionText; cost: DecisionText };
};
