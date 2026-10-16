/**
 * 自动化（设计 docs/superpowers/specs/2026-10-15-automations-design.md）：两种触发——
 *   - 按条件（condition）：就是本体的自动规则（onto_rules，server/ontology/rules.ts），这里只统一呈现；
 *   - 按时间（time）：每天 / 每周几 / 每月几号 + 时刻（工作空间时区），到点以创建者身份让 Kumi 做一件事（server/automations/）。
 * 本文件：按时间的计划（纯函数，前后端共用）与统一列表 / 详情的类型。
 */
import type { BuildNote } from "./ontology/build/profile.ts";
import { implementationLeaks } from "./implementation-leak.ts";

export type AutomationFreq = "daily" | "weekly" | "monthly";
/**
 * 计划：time 是工作空间时区的 HH:mm。
 * weekly.days：1 = 周一 … 7 = 周日；monthly.days：1–31，某月没有这一天（31 号、2 月 29 / 30 号）时在当月最后一天跑（同一天只跑一次）。
 */
export type AutomationSchedule = { freq: "daily"; time: string } | { freq: "weekly"; days: number[]; time: string } | { freq: "monthly"; days: number[]; time: string };

export const AUTOMATION_STATUSES = ["active", "paused", "expired"] as const;
export type AutomationStatus = (typeof AUTOMATION_STATUSES)[number];
/** 暂停原因：failed 连续失败；member_left 创建者离开；viewer 创建者只能查看；manual 有人手动暂停（不写原因） */
export type AutomationPausedReason = BuildNote & { code: "failed" | "member_left" | "viewer" | "expired" };

/** automation_runs.status */
export const AUTOMATION_RUN_STATUSES = ["queued", "running", "waiting", "done", "failed", "skipped", "missed"] as const;
export type AutomationRunStatus = (typeof AUTOMATION_RUN_STATUSES)[number];

/** 连续失败几次暂停（和自动规则一致） */
export const AUTOMATION_FAILURES_TO_PAUSE = 3;
/** 错过的一次（服务不在线、排队太久）：离应到时间不超过这么久就补跑最近的一次，更早的只记一条「错过了」 */
export const AUTOMATION_CATCHUP_MS = 6 * 3_600_000;
/** 环境变量：每个工作空间每天最多运行几次、最多几个按时间的自动化（.env.example 写明） */
export const AUTOMATION_ENV = { runsPerDay: "AUTOMATION_RUNS_PER_DAY", maxPerWorkspace: "AUTOMATIONS_PER_WORKSPACE" } as const;
export const AUTOMATION_ENV_DEFAULTS = { runsPerDay: 50, maxPerWorkspace: 100 } as const;
/** 每次运行的要求最长多少字 */
export const AUTOMATION_INSTRUCTION_MAX = 4000;

const DAY_MS = 86_400_000;
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** 规范化计划：时间补零（9:00 → 09:00）、天数去重排序；不合法返回 null */
export function normalizeSchedule(raw: unknown): AutomationSchedule | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const tm = /^(\d{1,2}):(\d{2})$/.exec(String(r.time ?? "").trim());
  if (!tm) return null;
  const time = `${tm[1].padStart(2, "0")}:${tm[2]}`;
  if (!TIME_RE.test(time)) return null;
  const days = (max: number) => {
    if (!Array.isArray(r.days)) return null;
    const list = [...new Set(r.days.map((d) => Number(d)))].filter((d) => Number.isInteger(d) && d >= 1 && d <= max).sort((a, b) => a - b);
    return list.length && r.days.every((d) => list.includes(Number(d))) ? list : null;
  };
  if (r.freq === "daily") return { freq: "daily", time };
  if (r.freq === "weekly") {
    const d = days(7);
    return d ? { freq: "weekly", days: d, time } : null;
  }
  if (r.freq === "monthly") {
    const d = days(31);
    return d ? { freq: "monthly", days: d, time } : null;
  }
  return null;
}

// ---------------------------------------------------------------- 时区

/** 某时刻在时区里的墙上时间相对 UTC 的偏移（毫秒） */
function zoneOffset(ms: number, tz: string): number {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })
      .formatToParts(new Date(ms))
      .map((x) => [x.type, x.value]),
  );
  return Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour) % 24, Number(p.minute), Number(p.second)) - Math.floor(ms / 1000) * 1000;
}
/** 时区里的「YYYY-MM-DD HH:mm」→ UTC 毫秒（夏令时跳过的那一小时按跳过后的时刻；重复的那一小时取第一次） */
export function zonedTime(ymd: string, hour: number, minute: number, tz: string): number {
  const [y, m, d] = ymd.split("-").map(Number);
  const guess = Date.UTC(y, m - 1, d, hour, minute);
  const a = guess - zoneOffset(guess - zoneOffset(guess, tz), tz);
  const b = guess - zoneOffset(guess, tz);
  const wallOk = (t: number) => t + zoneOffset(t, tz) === guess;
  const ok = [a, b].filter(wallOk).sort((x, y2) => x - y2);
  // 重复的一小时取较早的那次；跳过的一小时（两个都对不上）取较晚的（= 跳过之后的同一分钟数）
  return ok.length ? ok[0] : Math.max(a, b);
}
/** 时区里的 YYYY-MM-DD */
export function ymdInZone(ms: number, tz: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(ms));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}
/** 时区合法（Intl 认得） */
export function validTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}
const addDays = (ymd: string, n: number) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
const daysInMonth = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

/** 这一天（YYYY-MM-DD）跑不跑 */
export function scheduleMatchesDay(s: AutomationSchedule, ymd: string): boolean {
  const [y, m, d] = ymd.split("-").map(Number);
  if (s.freq === "daily") return true;
  if (s.freq === "weekly") {
    const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay() || 7;
    return s.days.includes(wd);
  }
  const last = daysInMonth(y, m);
  return s.days.some((x) => Math.min(x, last) === d);
}

const slotOn = (s: AutomationSchedule, ymd: string, tz: string) => {
  const [h, mi] = s.time.split(":").map(Number);
  return zonedTime(ymd, h, mi, tz);
};

/** 严格晚于 after 的下一次（最多往后找 400 天；没有返回 null） */
export function nextSlot(s: AutomationSchedule, tz: string, after: number): number | null {
  let day = addDays(ymdInZone(after, tz), -1);
  for (let i = 0; i < 400; i++, day = addDays(day, 1)) {
    if (!scheduleMatchesDay(s, day)) continue;
    const t = slotOn(s, day, tz);
    if (t > after) return t;
  }
  return null;
}

/** 不晚于 at 的最近一次（最多往前找 400 天） */
export function prevSlot(s: AutomationSchedule, tz: string, at: number): number | null {
  let day = addDays(ymdInZone(at, tz), 1);
  for (let i = 0; i < 400; i++, day = addDays(day, -1)) {
    if (!scheduleMatchesDay(s, day)) continue;
    const t = slotOn(s, day, tz);
    if (t <= at) return t;
  }
  return null;
}

/**
 * 到点时决定这一次怎么办（错过补偿规则）：
 *   - 最近一次应到时间 latest = prevSlot(now)；离 now 不超过 AUTOMATION_CATCHUP_MS → 跑 latest（只补最近一次）；
 *   - 更早 → 不补（记一条「错过了」）；
 *   - 期间还错过了几次（due 到 latest 之间）记在 missed 里，只写进运行记录。
 * due 是任务记下的应到时间（scheduled_jobs.nextRunAt）。
 */
export function slotDecision(s: AutomationSchedule, tz: string, due: number, now: number, catchupMs = AUTOMATION_CATCHUP_MS): { run: number | null; skipped: number | null; missed: number } {
  const latest = prevSlot(s, tz, now) ?? due;
  const target = Math.max(latest, Math.min(due, now));
  let missed = 0;
  for (let t = due; t < target && missed < 1000; ) {
    missed++;
    const n = nextSlot(s, tz, t);
    if (n === null) break;
    t = n;
  }
  if (now - target <= catchupMs) return { run: target, skipped: null, missed };
  return { run: null, skipped: target, missed };
}

// ---------------------------------------------------------------- 原因是不是人话

// i18n-ignore：按报错文字认
const TECH = /https?:\/\/|(?<![\w])\/[\w.-]+\/[\w./-]+|\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b|[{}[\]<>]|\b(error|exception|failed|errno|econn\w*|etimedout|enotfound|status|stack|undefined|null|code\s*\d+|http\s*\d{3})\b/i;
/** 原因里有实现细节（工具名、字段名、路径、端口、接口报错原文…）：界面与通知换成通用说法（复用 shared/implementation-leak.ts，再补接口报错的样子） */
export function technicalReason(text: string): boolean {
  return implementationLeaks(text, { process: true }).length > 0 || TECH.test(text);
}

// ---------------------------------------------------------------- 统一列表 / 详情（GET /api/automations）

export type AutomationTrigger = "time" | "condition";
/** 列表一行。文字由前端按语言拼（计划 / 句子 / 原因是结构） */
export type AutomationListItem = {
  id: string;
  trigger: AutomationTrigger;
  title: string;
  /** 按时间：每次做什么（要求的第一行）；按条件：规则的句子（按请求语言生成） */
  description: string;
  /** active / paused / expired / snoozed（按条件独有） */
  status: AutomationStatus | "snoozed";
  pausedReason: BuildNote | null;
  /** 按时间 */
  schedule?: AutomationSchedule;
  timezone?: string;
  /** 按条件：daily@HH:mm / hourly */
  check?: string;
  ontologyId?: string;
  ontologyName?: string;
  nextAt: number | null;
  last: AutomationRunBrief | null;
  createdBy: string;
  createdByName: string;
  mine: boolean;
  canManage: boolean;
  /**
   * 「立刻运行一次 / 立刻检查一次」：self = 运行身份本人；takeover = 工作空间所有者，要先确认「之后以你的身份运行，原创建者会收到通知」；
   * none = 不能（不能用别人的身份立刻跑一次）
   */
  runNow: "self" | "takeover" | "none";
  /** 发给谁（按时间：人数；按条件：null） */
  recipients?: number;
};
export type AutomationRunBrief = { at: number; status: AutomationRunStatus | "ok" | "paused" | "queued"; count?: number; summary?: string; note?: BuildNote | null };
export type AutomationCounts = { all: number; mine: number; active: number; paused: number };
/**
 * 「需要处理」（只给工作空间所有者）：创建者不能运行（降为查看者 / 离开）、资产也没交给能运行的人而暂停的私有自动化。
 * 只有元信息：名字、创建人、暂停原因与时间——看不到每次做什么；可以接管或删除（稳定性审查 I10）。
 */
export type AutomationAttention = { id: string; title: string; createdBy: string; createdByName: string; pausedReason: AutomationPausedReason | null; pausedAt: number };
export type AutomationList = { items: AutomationListItem[]; counts: AutomationCounts; attention?: AutomationAttention[] };
/** 详情：「需要处理」里的给工作空间所有者只有元信息 */
export type AutomationRestricted = AutomationAttention & { trigger: "time"; status: "paused"; restricted: true };
/** 立刻运行一次的返回：没跑成时带原因码与一句人话（按请求语言） */
export type AutomationRunNowResult = { id: string; runId: string; status: AutomationRunStatus; reason?: "quota" | "credits" | "member_left" | "viewer" | "start_failed" | "failed"; message?: string };

/** 按时间的一次运行（详情的「最近运行」） */
export type AutomationRunView = {
  id: string;
  slotAt: number;
  startedAt: number | null;
  finishedAt: number | null;
  status: AutomationRunStatus;
  manual: boolean;
  summary: string;
  recipients: { id: string; name: string }[];
  assetId: string | null;
  assetName: string | null;
  sessionId: string | null;
  /** 失败 / 跳过 / 错过的原因（人话） */
  note: BuildNote | null;
  /** 在等你确认（运行里出现了确认卡） */
  waiting: boolean;
};

/** 按时间的定义（详情、确认卡） */
export type AutomationDef = {
  title: string;
  instruction: string;
  schedule: AutomationSchedule;
  timezone: string;
  recipients: string[];
  saveToLibrary: boolean;
  /** 会不会改投放（起草时 Kumi 判断；只决定确认卡上怎么说，运行时写操作一律停下等确认） */
  writes: boolean;
  startsAt: number | null;
  endsAt: number | null;
};

export type AutomationDetail = AutomationListItem & {
  /** 按时间 */
  def?: AutomationDef & { recipientNames: { id: string; name: string }[] };
  runs?: AutomationRunView[];
  /** 按条件：运行记录沿用自动规则的（RuleRunView） */
  ruleRuns?: unknown[];
  visibility?: "private" | "view" | "edit";
  sharedWith?: number;
  canShare?: boolean;
};

/** 确认卡（PreviewView.component = "automation"）的数据 */
export type AutomationCardData = {
  op: "create" | "update";
  title: string;
  instruction: string;
  schedule: AutomationSchedule;
  timezone: string;
  next: number | null;
  recipients: { id: string; name: string; me: boolean }[];
  saveToLibrary: boolean;
  writes: boolean;
  endsAt: number | null;
  /** 改的时候：改了哪些 */
  changed?: string[];
  /**
   * 改别人的自动化（看卡的人不是运行身份）时才有：fromName = 现在的运行身份；switches = 按卡上的参数，确认后会改为以你的身份运行
   * （改了每次做什么或结果去哪；原运行身份会收到通知）。在卡上「修改」时界面按改动提醒。
   */
  runAs?: { fromName: string; switches: boolean };
};
