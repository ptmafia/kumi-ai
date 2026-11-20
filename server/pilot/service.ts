/**
 * 试点（2026-10-27 收窄定位后的真实试点）：平台管理员看每个工作空间的三个成功指标与卡点，和试点用户说的「这条回答不对」。
 * 只读现有记录，不加新表：
 *   - 第一次拿到算对的数：onboarding.firstAnswerAt（所有者在上手里第一个用自己数据算出的答案）− 这位所有者注册的时间（users.createdAt）；
 *   - 拍板：确认卡的「允许」（actions：kind = approval、由人点的、已放行）+「等你处理」里的处理（decision_receipts：不含「先不」；
 *     确认卡与自动规则的待办在决策台里也走同一张确认卡，已算在前一项里，不重复算）；
 *   - 在用：有人发起对话的日子（runs：会话类型是对话、顶层运行）或有拍板的日子；满两周以后最近 7 天还有一天在用就算还在用；
 *   - 卡点：运行失败、运行超时（到了运行时间上限）、被纠正的说法（onto_gaps kind = correction）、点踩（audit answer.feedback）。
 * 日期按 UTC。反馈：会话里回答下面的「这条回答不对」写一条审计 answer.feedback（对象是会话，带运行、用户写的话、回答的开头）。
 */
import { In, IsNull, MoreThanOrEqual, Not } from "typeorm";
import { repo } from "../db/data-source.ts";
import { Actions, Audit, DecisionReceipts, Memberships, Onboarding, OntoGaps, Runs, Sessions, Users, Workspaces } from "../db/entities.ts";
import { audit, fail, ownRun, type Context } from "../store.ts";
import { workspaceRedactor } from "../redact.ts";
import { checkRateLimit } from "../auth.ts";
import { TIME_LIMIT_REASON } from "../../shared/run-guard.ts";

const DAY = 86_400_000;
export const PILOT_FEEDBACK_ACTION = "answer.feedback";
/** 满多少天算「两周后」 */
export const RETAIN_AFTER_DAYS = 14;
/** 一页最多列多少个工作空间（按最近在用排）、多少条反馈 */
const MAX_WORKSPACES = 200;
const MAX_FEEDBACK = 100;
export const FEEDBACK_NOTE_MAX = 2000;
export const FEEDBACK_ANSWER_MAX = 1500;
/** 「等你处理」里不算拍板的：先不、现在不、不再提醒这类、只是打开看看 */
const NOT_A_DECISION = ["defer", "not_now", "mute", "open"];

export type PilotWorkspace = {
  id: string;
  name: string;
  createdAt: number;
  members: number;
  /** 管理员自己在不在这个工作空间（在才能直接打开对话） */
  joined: boolean;
  /** 第一次拿到算对的数：注册到答案的毫秒数；所有者还没拿到时 answeredAt 为 null；没有所有者上手记录（老空间、没进上手）为 null */
  firstAnswer: { signupAt: number; answeredAt: number | null; ms: number | null } | null;
  /** 拍板：最近 7 天、这段时间；approvals = 确认卡允许，desk = 等你处理里的处理 */
  decisions: { week: number; total: number; approvals: number; desk: number };
  /** 在用：这段时间里在用的天数、最近 7 天在用的天数、最后一次在用；retained = 满两周后最近 7 天还在用（没满两周为 null） */
  activity: { activeDays: number; activeDays7: number; lastActiveAt: number | null; ageDays: number; retained: boolean | null };
  /** 卡点（这段时间） */
  stuck: { runs: number; failed: number; timeouts: number; corrections: number; downvotes: number };
};
export type PilotFeedback = {
  id: string;
  workspaceId: string;
  workspaceName: string;
  sessionId: string;
  sessionName: string | null;
  runId: string | null;
  user: { name: string; email: string } | null;
  note: string;
  answer: string;
  createdAt: number;
  joined: boolean;
};
export type PilotStats = { days: number; from: number; workspaces: PilotWorkspace[]; feedback: PilotFeedback[] };

const n = (v: unknown) => Number(v ?? 0) || 0;
const dayOf = (at: number) => Math.floor(at / DAY);

/** GET /api/admin/pilot（平台管理员）：最近 days 天（7–31）里在用过或新建的工作空间 */
export async function pilotStats(adminUserId: string, days: number, now = Date.now()): Promise<PilotStats> {
  const span = Math.max(7, Math.min(31, Math.floor(days) || 14));
  const from = now - span * DAY;
  // 「最近 7 天」= 含今天在内的 7 个 UTC 自然日（在用的天数与拍板次数同一口径）
  const weekDay = dayOf(now) - 6;
  const week = weekDay * DAY;

  // 有人发起对话的日子：顶层运行、会话类型是对话；同时数失败与超时
  const runRows = await repo(Runs)
    .createQueryBuilder("r")
    .innerJoin("sessions", "s", "s.id = r.sessionId")
    .select("r.workspaceId", "ws")
    // 按天分组：除数是常量（不走参数——pg 里 SELECT 与 GROUP BY 各绑一个参数会被当成两个不同的表达式）
    .addSelect(`CAST(r.createdAt / ${DAY} AS INTEGER)`, "d")
    .addSelect("COUNT(*)", "runs")
    .addSelect("SUM(CASE WHEN r.status = 'failed' THEN 1 ELSE 0 END)", "failed")
    .addSelect("SUM(CASE WHEN r.error = :tl OR r.guard LIKE :tg THEN 1 ELSE 0 END)", "timeouts")
    .where("r.createdAt >= :from", { from })
    .andWhere("r.parentRunId IS NULL")
    .andWhere("s.kind = :kind", { kind: "conversation" })
    .setParameters({ tl: TIME_LIMIT_REASON, tg: '%"wrapUp":"timeout"%' })
    .groupBy("r.workspaceId")
    .addGroupBy(`CAST(r.createdAt / ${DAY} AS INTEGER)`)
    .getRawMany<{ ws: string; d: unknown; runs: unknown; failed: unknown; timeouts: unknown }>();

  // 确认卡的「允许」：由人点的（不是免确认 / Solo），已放行（执行中、已执行、执行失败都算）
  const approvalRows = await repo(Actions)
    .createQueryBuilder("a")
    .select("a.workspaceId", "ws")
    .addSelect("a.updatedAt", "at")
    .where("a.kind = :kind", { kind: "approval" })
    .andWhere("a.status IN (:...st)", { st: ["approved", "running", "completed", "failed"] })
    .andWhere("a.decidedBy IS NOT NULL AND a.decidedBy NOT IN (:...sys)", { sys: ["auto", "solo"] })
    .andWhere("a.updatedAt >= :from", { from })
    .getRawMany<{ ws: string; at: unknown }>();
  // 「等你处理」里的拍板：不含「先不」「现在不」「不再提醒这类」「打开看看」，撤回了的不算
  const deskRows = await repo(DecisionReceipts).find({
    where: { createdAt: MoreThanOrEqual(from), actionId: Not(In(NOT_A_DECISION)), kind: Not(In(["approval", "rule_action"])), revertedAt: IsNull() },
    select: { workspaceId: true, createdAt: true },
  });

  // 也列出这段时间里满两周的新空间（建于 span + 14 天内）：不再用了的正是「两周后还在不在用」要抓的，不能因为没动静就不列
  const created = await repo(Workspaces).find({ where: { createdAt: MoreThanOrEqual(from - RETAIN_AFTER_DAYS * DAY) }, select: { id: true } });
  type Acc = { days: Set<number>; last: number; runs: number; failed: number; timeouts: number; approvals: number; desk: number; week: number };
  const acc = new Map<string, Acc>();
  const of = (ws: string): Acc => {
    let a = acc.get(ws);
    if (!a) acc.set(ws, (a = { days: new Set(), last: 0, runs: 0, failed: 0, timeouts: 0, approvals: 0, desk: 0, week: 0 }));
    return a;
  };
  for (const r of runRows) {
    const a = of(String(r.ws));
    const d = n(r.d);
    a.days.add(d);
    a.last = Math.max(a.last, Math.min(now, (d + 1) * DAY - 1));
    a.runs += n(r.runs);
    a.failed += n(r.failed);
    a.timeouts += n(r.timeouts);
  }
  const decided = (ws: string, at: number, k: "approvals" | "desk") => {
    const a = of(ws);
    a[k]++;
    if (at >= week) a.week++;
    a.days.add(dayOf(at));
    a.last = Math.max(a.last, at);
  };
  for (const r of approvalRows) decided(String(r.ws), n(r.at), "approvals");
  for (const r of deskRows) decided(r.workspaceId, n(r.createdAt), "desk");
  for (const w of created) of(w.id);

  const ids = [...acc.entries()].sort(([, x], [, y]) => y.last - x.last).slice(0, MAX_WORKSPACES).map(([id]) => id);
  if (!ids.length) return { days: span, from, workspaces: [], feedback: [] };
  // 这段时间里没动静的：补上更早的最后一次对话，「没在用 · 上次 …」才写得出日期
  const quiet = ids.filter((id) => !acc.get(id)!.last);
  if (quiet.length)
    for (const r of await repo(Runs)
      .createQueryBuilder("r")
      .innerJoin("sessions", "s", "s.id = r.sessionId")
      .select("r.workspaceId", "ws")
      .addSelect("MAX(r.createdAt)", "at")
      .where("r.workspaceId IN (:...quiet)", { quiet })
      .andWhere("r.parentRunId IS NULL")
      .andWhere("s.kind = :kind", { kind: "conversation" })
      .groupBy("r.workspaceId")
      .getRawMany<{ ws: string; at: unknown }>())
      acc.get(String(r.ws))!.last = n(r.at);

  const [wsRows, memberRows, mine, onboarding, gaps, feedbackRows] = await Promise.all([
    repo(Workspaces).find({ where: { id: In(ids) }, select: { id: true, name: true, createdAt: true } }),
    repo(Memberships).createQueryBuilder("m").select("m.workspaceId", "ws").addSelect("COUNT(*)", "n").where("m.workspaceId IN (:...ids)", { ids }).groupBy("m.workspaceId").getRawMany<{ ws: string; n: unknown }>(),
    repo(Memberships).find({ where: { userId: adminUserId, workspaceId: In(ids) }, select: { workspaceId: true } }),
    repo(Onboarding).find({ where: { workspaceId: In(ids), track: "owner", sessionId: Not(IsNull()) }, select: { workspaceId: true, userId: true, createdAt: true, firstAnswerAt: true } }),
    repo(OntoGaps).find({ where: { workspaceId: In(ids), kind: "correction", lastSeenAt: MoreThanOrEqual(from) }, select: { workspaceId: true } }),
    repo(Audit).find({ where: { workspaceId: In(ids), action: PILOT_FEEDBACK_ACTION, createdAt: MoreThanOrEqual(from) }, order: { createdAt: "DESC" }, take: MAX_FEEDBACK }),
  ]);
  const downvoteRows = await repo(Audit)
    .createQueryBuilder("f")
    .select("f.workspaceId", "ws")
    .addSelect("COUNT(*)", "n")
    .where("f.workspaceId IN (:...ids)", { ids })
    .andWhere("f.action = :action", { action: PILOT_FEEDBACK_ACTION })
    .andWhere("f.createdAt >= :from", { from })
    .groupBy("f.workspaceId")
    .getRawMany<{ ws: string; n: unknown }>();
  const owners = onboarding.length ? await repo(Users).find({ where: { id: In([...new Set(onboarding.map((o) => o.userId))]) }, select: { id: true, createdAt: true } }) : [];
  const signup = new Map(owners.map((u) => [u.id, n(u.createdAt)]));
  const wsById = new Map(wsRows.map((w) => [w.id, w]));
  // 一个空间可能有几位所有者走过上手（转让后）：取最早拿到答案的那位；都没拿到时取最早进来的那位
  const firstOf = new Map<string, PilotWorkspace["firstAnswer"]>();
  for (const o of onboarding) {
    // 起点：注册时间；老账号新建试点空间时从建空间算（不然内部团队的老账号一上来就是几个月）
    const signupAt = Math.max(signup.get(o.userId) ?? n(o.createdAt), n(wsById.get(o.workspaceId)?.createdAt));
    const answeredAt = o.firstAnswerAt == null ? null : n(o.firstAnswerAt);
    const cand = { signupAt, answeredAt, ms: answeredAt == null ? null : Math.max(0, answeredAt - signupAt) };
    const cur = firstOf.get(o.workspaceId);
    if (!cur || (cand.answeredAt != null && (cur.answeredAt == null || cand.answeredAt < cur.answeredAt)) || (cur.answeredAt == null && cand.answeredAt == null && cand.signupAt < cur.signupAt)) firstOf.set(o.workspaceId, cand);
  }
  const members = new Map(memberRows.map((m) => [String(m.ws), n(m.n)]));
  const joined = new Set(mine.map((m) => m.workspaceId));
  const corrections = new Map<string, number>();
  for (const g of gaps) corrections.set(g.workspaceId, (corrections.get(g.workspaceId) ?? 0) + 1);
  const downvotes = new Map(downvoteRows.map((r) => [String(r.ws), n(r.n)]));

  const workspaces: PilotWorkspace[] = ids
    .filter((id) => wsById.has(id))
    .map((id) => {
      const w = wsById.get(id)!;
      const a = acc.get(id)!;
      const createdAt = n(w.createdAt);
      const ageDays = Math.max(0, Math.floor((now - createdAt) / DAY));
      const activeDays7 = [...a.days].filter((d) => d >= weekDay).length;
      return {
        id,
        name: w.name,
        createdAt,
        members: members.get(id) ?? 0,
        joined: joined.has(id),
        firstAnswer: firstOf.get(id) ?? null,
        decisions: { week: a.week, total: a.approvals + a.desk, approvals: a.approvals, desk: a.desk },
        activity: { activeDays: a.days.size, activeDays7, lastActiveAt: a.last || null, ageDays, retained: ageDays < RETAIN_AFTER_DAYS ? null : activeDays7 > 0 },
        stuck: { runs: a.runs, failed: a.failed, timeouts: a.timeouts, corrections: corrections.get(id) ?? 0, downvotes: downvotes.get(id) ?? 0 },
      };
    });

  const shown = feedbackRows;
  const userIds = [...new Set(shown.map((f) => f.userId))];
  const sessionIds = [...new Set(shown.map((f) => f.target))];
  const [users, sessions] = await Promise.all([
    userIds.length ? repo(Users).find({ where: { id: In(userIds) }, select: { id: true, name: true, email: true } }) : [],
    sessionIds.length ? repo(Sessions).find({ where: { id: In(sessionIds) }, select: { id: true, name: true } }) : [],
  ]);
  const userById = new Map(users.map((u) => [u.id, u]));
  const sessionName = new Map(sessions.map((s) => [s.id, s.name]));
  const feedback: PilotFeedback[] = shown.map((f) => {
    const d = (() => {
      try {
        return JSON.parse(f.detail) as { runId?: unknown; note?: unknown; answer?: unknown };
      } catch {
        return {};
      }
    })();
    const u = userById.get(f.userId);
    return {
      id: f.id,
      workspaceId: f.workspaceId,
      workspaceName: wsById.get(f.workspaceId)?.name ?? f.workspaceId,
      sessionId: f.target,
      sessionName: sessionName.get(f.target) ?? null,
      runId: typeof d.runId === "string" ? d.runId : null,
      user: u ? { name: u.name, email: u.email } : null,
      note: typeof d.note === "string" ? d.note : "",
      answer: typeof d.answer === "string" ? d.answer : "",
      createdAt: n(f.createdAt),
      joined: joined.has(f.workspaceId),
    };
  });
  return { days: span, from, workspaces, feedback };
}

/**
 * POST /api/feedback：会话里回答下面的「这条回答不对」。看得到这次运行的人都能发（查看者也能）；API Key 不行。
 * 写一条审计（平台管理 → 试点 能看到；所有者在「操作审计」里也看得到这一条）：用户写的话、这条回答的开头，都先按工作空间的密钥脱敏。
 */
export async function sendFeedback(ctx: Context, body: { runId?: unknown; note?: unknown; answer?: unknown }): Promise<{ ok: true }> {
  if (ctx.apiKeyId) fail(403, "界面调用需要登录使用，不接受 API Key");
  if (!(await checkRateLimit(`feedback:${ctx.userId}`))) fail(429, "请求太频繁，请稍后重试");
  const runId = typeof body.runId === "string" ? body.runId : "";
  if (!runId) fail(400, "缺少要反馈的回答");
  const run = await ownRun(ctx, runId, "view");
  const clip = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
  const redact = await workspaceRedactor(ctx.workspaceId);
  const note = String(redact(clip(body.note, FEEDBACK_NOTE_MAX)) ?? "");
  const answer = String(redact(clip(body.answer, FEEDBACK_ANSWER_MAX)) ?? "");
  await audit(ctx, PILOT_FEEDBACK_ACTION, run.sessionId, { sessionId: run.sessionId, runId, note, answer });
  return { ok: true };
}
