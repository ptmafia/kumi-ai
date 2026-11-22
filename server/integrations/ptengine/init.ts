// 导入 Ptengine 档案后一键初始化（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 10；设计 2026-11-22-ptengine-native-design.md §2.6）。
//
// 导入流程的步数不变（登录 → 选档案 → 完成），「导入完成」扩成一份初始化结果清单（契约 shared/ptengine.ts PtengineInitView）：
//   档案与凭证、本体数据源（已有的套包逻辑）、追踪代码（无需安装）、域名（推荐 lp.<主域>）、自动归到这个档案的已有域名（可撤回）、
//   已发布的落地页、新版分析（只读探测，CP-5）。
//
// 清单从库里推导，不存在进程内：档案行（连接状态、v5Status / v5CheckedAt）、domains、本体草稿、scheduled_jobs——
//   初始化记录是一行定时任务（种类 ptengine_init，键 = 档案 id）：payload 记三个可恢复步骤（本体数据包 / 自动归属 / 新版分析探测）的状态与原因、
//   自动归属过的域名（撤回时记 undoneAt）。步骤由定时任务执行：认领、心跳、崩溃接手由 scheduled_jobs 负责，另一个节点接着跑；
//   每一步幂等（归属是条件更新、探测只读、套包只增不删），进度按 payload 条件写（被「重试」改过就收手、马上按新的再跑）。
//   重新部署复用 lp_code_redeploy（setDomainProfileIf → applyToDomain），进度按域名读 redeployState。
// 部分失败：哪一步失败只影响哪一步，各自「重试」。全部结束后记录保留 30 天（这期间可撤回自动归属），之后清单照样按库推导、只是不再列自动归属。
import { In, IsNull } from "typeorm";
import { repo } from "../../db/data-source.ts";
import { Assets, Domains, LandingPages, Memberships, PtengineProfiles, ScheduledJobs } from "../../db/entities.ts";
import { ApiError, audit, fail, now, requireEdit, type Context } from "../../store";
import { atLeast, permissionsOf } from "../../assets/acl.ts";
import { log } from "../../log";
import { msg, translate, type Locale, type Params } from "../../../shared/i18n/index.ts";
import { hostToUnicode } from "../../../shared/domains/host.ts";
import type { PtengineInitRedeploy, PtengineInitStep, PtengineInitStepState, PtengineInitView } from "../../../shared/ptengine.ts";
import { errorCodeOf } from "./client.ts";
import { domainsOf, loadProfile, ptengineAppUrl } from "./profiles.ts";

export const INIT_JOB = "ptengine_init";
/** 全部步骤结束后初始化记录留多久（这期间可撤回自动归属） */
const RETENTION_MS = 30 * 86_400_000;
const JOB_TIMEOUT_MS = 120_000;
const STEPS: PtengineInitStep[] = ["ontology", "assign", "v5"];

type StepError = { source: string; params?: Params };
type StepRec = { state: PtengineInitStepState; error: StepError | null; at: number };
type Assigned = { domainId: string; host: string; at: number; /** 改成了的时间（之后被人解绑的不再归回） */ doneAt?: number | null; undoneAt?: number | null };
type Payload = { v: 1; by: string; ui: Locale; startedAt: number; finishedAt: number | null; steps: Record<PtengineInitStep, StepRec>; assigned: Assigned[]; seq: number };

const parsePayload = (raw: string | null | undefined): Payload | null => {
  try {
    const p = JSON.parse(String(raw ?? "")) as Payload;
    return p && p.v === 1 && p.steps && Array.isArray(p.assigned) ? p : null;
  } catch {
    return null;
  }
};

const sysCtx = (workspaceId: string): Context => ({ workspaceId, userId: "system", role: "owner", system: true });
const stepError = (e: unknown): StepError => {
  if (e instanceof ApiError && e.source) return { source: e.source, ...(e.params ? { params: e.params } : {}) };
  return { source: msg("这一步没有完成，稍后重试") };
};

/** 以导入的人的身份做事（自动归属、本体）：按他此刻在工作空间里的角色；已经不在工作空间了返回 null */
async function actorOf(workspaceId: string, userId: string): Promise<Context | null> {
  const m = await repo(Memberships).findOne({ where: { workspaceId, userId }, select: { userId: true, role: true } });
  return m ? { workspaceId, userId, role: m.role as Context["role"] } : null;
}

// ---------------------------------------------------------------- 开始（导入时）

/**
 * 导入后给每个新档案建初始化记录并排后台步骤（auth.ts importProfiles 调用）：本体数据包在导入请求里已经套过（已有逻辑），
 * 这里只记结果（ontologyFailed 时可重试）；自动归属与新版分析探测排给定时任务。
 */
export async function startInit(ctx: Context, profileIds: string[], o: { ontologyFailed: boolean; ui: Locale }): Promise<void> {
  const { ensureJob, schedulerNow, kickScheduler } = await import("../../engine/scheduler.ts");
  const t = now();
  for (const id of profileIds) {
    const payload: Payload = {
      v: 1,
      by: ctx.userId,
      ui: o.ui,
      startedAt: t,
      finishedAt: null,
      steps: {
        ontology: o.ontologyFailed ? { state: "failed", error: { source: msg("没能把 Ptengine 数据包放进本体") }, at: t } : { state: "done", error: null, at: t },
        assign: { state: "pending", error: null, at: t },
        v5: { state: "pending", error: null, at: t },
      },
      assigned: [],
      seq: 1,
    };
    await ensureJob(ctx.workspaceId, INIT_JOB, id, schedulerNow(), payload);
  }
  kickScheduler();
}

// ---------------------------------------------------------------- 三个步骤

/** 本体：公共本体还没选 Ptengine 站点就选上这个档案，再补套数据包（与导入时同一套逻辑；只增不删、不替人发布） */
async function runOntology(actor: Context | null, profileId: string, ui: Locale): Promise<void> {
  if (!actor) fail(409, "导入这个档案的人已经不在工作空间里：请有编辑权限的人在档案详情里重试", undefined, { code: "ptengine_init_actor" });
  const p = await loadProfile(actor!, profileId, "view");
  const { connectOntologySource } = await import("./auth.ts");
  const domains = domainsOf(p.row);
  const src = await connectOntologySource(actor!, p.row.sid, { primaryDomain: domains[0] ?? "", domains });
  if (src.status === "failed") fail(409, "没能把档案设成本体的 Ptengine 数据源", undefined, { code: "ptengine_init_ontology" });
  if (src.status === "none") return;
  const { ensurePlatformPack } = await import("../../ontology/default-core.ts");
  const pack = await ensurePlatformPack(actor!, "ptengine", ui);
  if (pack.status === "failed") fail(409, "没能把 Ptengine 数据包放进本体", undefined, { code: "ptengine_init_ontology" });
}

/** 和这个档案采集域名同一个主域的域名（主域按公共后缀表）：lp.brand.co.uk ↔ brand.co.uk */
async function matcher(profileDomains: string[]): Promise<(host: string) => boolean> {
  const { registrableDomain } = await import("../../domains/host.ts");
  const regs = new Set(profileDomains.map((d) => registrableDomain(d)).filter((d) => d.includes(".")));
  return (host: string) => regs.has(registrableDomain(host));
}

/**
 * 自动归属：工作空间里已有、还没归属档案、主域匹配的域名归到这个档案并重新部署它的页面（Q1）。以导入的人的身份做，对域名没有编辑权限的跳过。
 * 先在记录里写下要归属的域名、再条件改域名（崩溃后重跑：记下了但没改成的接着改；被别的档案抢先的去掉）；用户撤回过的（undoneAt）不再归属。
 */
async function runAssign(actor: Context | null, workspaceId: string, profileId: string, p: Payload, save: () => Promise<boolean>): Promise<"ok" | "stale"> {
  const { platformDomainsConfig } = await import("../../engine/cloudflare-platform.ts");
  if (!platformDomainsConfig()) return "ok";
  if (!actor) fail(409, "导入这个档案的人已经不在工作空间里：请有编辑权限的人在档案详情里重试", undefined, { code: "ptengine_init_actor" });
  const row = await repo(PtengineProfiles).findOne({ where: { id: profileId, workspaceId } });
  if (!row) return "ok";
  const match = await matcher(domainsOf(row));
  const alive = new Set((await repo(Assets).find({ where: { workspaceId, kind: "domain", deletedAt: IsNull() }, select: { id: true } })).map((a) => a.id));
  const free = (await repo(Domains).find({ where: { workspaceId, profileAssetId: IsNull() }, select: { id: true, host: true } })).filter((d) => alive.has(d.id) && match(d.host));
  // 撤回过的、归属过又被人在别处解绑的：不再归回
  const undone = new Set(p.assigned.filter((a) => a.undoneAt || a.doneAt).map((a) => a.domainId));
  const { setDomainProfileIf } = await import("../../domains/service.ts");
  let lastError: unknown = null;
  for (const d of free.sort((a, b) => a.host.localeCompare(b.host))) {
    if (undone.has(d.id)) continue;
    if (!p.assigned.some((a) => a.domainId === d.id)) {
      p.assigned.push({ domainId: d.id, host: d.host, at: now(), doneAt: null, undoneAt: null });
      if (!(await save())) return "stale";
    }
    let ok = false;
    try {
      ok = await setDomainProfileIf(actor!, d.id, null, profileId, p.ui, "ptengine_init");
    } catch (e) {
      // 没有权限 / 域名刚被删：跳过这一个（不算失败）；其他错误记下、接着做别的，最后整步算失败可重试
      if (!(e instanceof ApiError && (e.status === 403 || e.status === 404))) lastError = e;
      ok = false;
    }
    if (ok) {
      const rec = p.assigned.find((a) => a.domainId === d.id);
      if (rec) rec.doneAt = now();
      if (!(await save())) return "stale";
    } else {
      const cur = await repo(Domains).findOne({ where: { id: d.id, workspaceId }, select: { id: true, profileAssetId: true } });
      if (cur?.profileAssetId === profileId) {
        const rec = p.assigned.find((a) => a.domainId === d.id);
        if (rec && !rec.doneAt) rec.doneAt = now();
        if (!(await save())) return "stale";
      } else if (!lastError) {
        p.assigned = p.assigned.filter((a) => a.domainId !== d.id);
        if (!(await save())) return "stale";
      }
    }
  }
  // 崩溃前改成了、还没来得及记 doneAt 的补上
  const mine = new Set((await repo(Domains).find({ where: { workspaceId, profileAssetId: profileId }, select: { id: true } })).map((d) => d.id));
  const late = p.assigned.filter((a) => !a.doneAt && !a.undoneAt && mine.has(a.domainId));
  if (late.length) {
    for (const a of late) a.doneAt = now();
    if (!(await save())) return "stale";
  }
  if (lastError) throw lastError;
  return "ok";
}


/**
 * 新版分析（ptengineV5）开通情况，只读探测（CP-5）：用档案凭证问一次 data-query（昨天的访问概况）——回 PROFILE_NOT_AUTHORIZED 即未开通，
 * 2xx 正常回答即已开通；其他一律判不出（这一步失败、清单写「没能检查」可重试），凭证失效由代理标「需要重新连接」。结果写回档案行。
 */
export async function probeV5(workspaceId: string, profileId: string, o: { signal?: AbortSignal } = {}): Promise<"enabled" | "not_enabled"> {
  const sys = sysCtx(workspaceId);
  const p = await loadProfile(sys, profileId, "view");
  const { callProfileJson } = await import("./proxy.ts");
  const r = await callProfileJson(sys, p, { kind: "rest", method: "POST", path: "/api/v1/data-query", body: { profile_id: p.row.sid, scenario: "traffic_insight", params: { timeRange: { key: "yesterday" } } } }, o);
  const code = errorCodeOf(r.json);
  const envelopeError = (r.json as { status?: unknown } | null)?.status === "error";
  let status: "enabled" | "not_enabled";
  if (code === "PROFILE_NOT_AUTHORIZED") status = "not_enabled";
  else if (r.status < 300 && !envelopeError) status = "enabled";
  else {
    log.warn("[ptengine] 新版分析探测的回答没认出", { workspaceId, profileId, status: r.status, code });
    throw new ApiError(502, msg("Ptengine 暂时没有回答新版分析的开通情况，稍后重试"), { code: "ptengine_v5_unknown", details: { status: r.status, upstream: code } });
  }
  await repo(PtengineProfiles).update({ id: profileId, workspaceId }, { v5Status: status, v5CheckedAt: now() });
  return status;
}

// ---------------------------------------------------------------- 定时任务

/** 登记定时任务种类 ptengine_init（server/index.ts 启动时调用；只有 worker 节点认领） */
export async function registerInitJob(): Promise<void> {
  const { registerJobKind } = await import("../../engine/scheduler.ts");
  registerJobKind(INIT_JOB, {
    timeoutMs: JOB_TIMEOUT_MS,
    async handler(sys, job, o) {
      const p = parsePayload(job.payload);
      if (!p) return { nextRunAt: null };
      const todo = STEPS.filter((s) => p.steps[s]?.state === "pending" || p.steps[s]?.state === "running");
      if (!todo.length) {
        const until = (p.finishedAt ?? o.now) + RETENTION_MS;
        return until <= o.now ? { nextRunAt: null } : { nextRunAt: until, expectPayload: job.payload };
      }
      const exists = await repo(PtengineProfiles).findOne({ where: { id: job.key, workspaceId: sys.workspaceId }, select: { id: true } });
      if (!exists) return { nextRunAt: null };
      let text = job.payload;
      /** 条件写进度：payload 还是上次写的那份才写（期间有人点了「重试」/ 撤回 → 返回 false，这一趟收手，马上按新的再跑） */
      const save = async (): Promise<boolean> => {
        const next = JSON.stringify(p);
        const r = await repo(ScheduledJobs).createQueryBuilder().update().set({ payload: next }).where("id = :id AND payload = :old", { id: job.id, old: text }).execute();
        if (!r.affected) return false;
        text = next;
        return true;
      };
      const actor = await actorOf(sys.workspaceId, p.by);
      for (const step of todo) {
        if (o.signal.aborted) throw o.signal.reason ?? new Error("aborted");
        p.steps[step] = { state: "running", error: null, at: now() };
        if (!(await save())) return { nextRunAt: o.now };
        try {
          if (step === "ontology") await runOntology(actor, job.key, p.ui);
          else if (step === "assign") {
            if ((await runAssign(actor, sys.workspaceId, job.key, p, save)) === "stale") return { nextRunAt: o.now };
          } else await probeV5(sys.workspaceId, job.key, { signal: o.signal });
          p.steps[step] = { state: "done", error: null, at: now() };
        } catch (e) {
          if (o.signal.aborted) throw e;
          log.warn("[ptengine] 初始化的一步没有完成", { workspaceId: sys.workspaceId, profileId: job.key, step, err: e instanceof ApiError ? (e.code ?? e.message) : e instanceof Error ? e.message : String(e) });
          p.steps[step] = { state: "failed", error: stepError(e), at: now() };
        }
        if (!(await save())) return { nextRunAt: o.now };
      }
      p.finishedAt = now();
      if (!(await save())) return { nextRunAt: o.now };
      return { nextRunAt: o.now + RETENTION_MS, expectPayload: text };
    },
  });
}

/** 改初始化记录（重试、撤回）：按读到的 payload 条件写，被后台进度抢先就重读再改；没有记录时 fresh 给一份新的 */
async function mutatePayload(workspaceId: string, profileId: string, change: (p: Payload) => void, fresh: () => Payload, o: { run?: boolean } = {}): Promise<void> {
  const { ensureJob, schedulerNow, kickScheduler } = await import("../../engine/scheduler.ts");
  for (let i = 0; i < 5; i++) {
    const job = await repo(ScheduledJobs).findOne({ where: { workspaceId, kind: INIT_JOB, key: profileId } });
    const cur = job ? parsePayload(job.payload) : null;
    if (!job || !cur) {
      const p = fresh();
      change(p);
      if (job) await repo(ScheduledJobs).delete({ id: job.id });
      await ensureJob(workspaceId, INIT_JOB, profileId, o.run ? schedulerNow() : schedulerNow() + RETENTION_MS, p);
      return;
    }
    change(cur);
    cur.seq++;
    const r = await repo(ScheduledJobs).createQueryBuilder().update().set({ payload: JSON.stringify(cur) }).where("id = :id AND payload = :old", { id: job.id, old: job.payload }).execute();
    if (!r.affected) continue;
    if (o.run) {
      // 空闲的提前到现在跑；正在跑的那一趟写进度时会发现 payload 变了，收手后马上再跑
      await ensureJob(workspaceId, INIT_JOB, profileId, schedulerNow());
      kickScheduler();
    }
    return;
  }
  fail(409, "初始化刚被别人更新过，请再试一次", undefined, { code: "stale" });
}

const freshPayload = (ctx: Context, ui: Locale): Payload => {
  const t = now();
  const done: StepRec = { state: "done", error: null, at: t };
  return { v: 1, by: ctx.userId, ui, startedAt: t, finishedAt: t, steps: { ontology: { ...done }, assign: { ...done }, v5: { ...done } }, assigned: [], seq: 1 };
};

/** 「重试」/「重新检查」一步（编辑者以上、对档案有编辑权限）：标成待做、马上排给定时任务 */
export async function retryInitStep(ctx: Context, profileId: string, step: PtengineInitStep, ui: Locale): Promise<PtengineInitView> {
  requireEdit(ctx);
  if (ctx.apiKeyId) fail(403, "导入 Ptengine 档案需要登录使用，不接受 API Key");
  await loadProfile(ctx, profileId, "edit");
  await mutatePayload(
    ctx.workspaceId,
    profileId,
    (p) => {
      p.steps[step] = { state: "pending", error: null, at: now() };
      p.finishedAt = null;
      // 重试时换成点重试的人的身份（导入的人可能已经不在了）
      p.by = ctx.userId;
      p.ui = ui;
    },
    () => ({ ...freshPayload(ctx, ui), finishedAt: null }),
    { run: true },
  );
  await audit(ctx, "ptengine.profile.init_retry", profileId, { step });
  return initView(ctx, profileId, ui);
}

/**
 * 撤回自动归属（redo = 撤销撤回）：档案的管理者（对档案 manage、编辑者以上、对域名 edit）。只在域名此刻还在这个档案（撤回）/ 仍未归属（撤销）时改，
 * 域名上的页面重新部署、追踪代码跟着去掉 / 加上；记录里记下 undoneAt（重试归属时不再把它归回来）。
 */
export async function undoAssign(ctx: Context, profileId: string, domainId: string, redo: boolean, ui: Locale): Promise<PtengineInitView> {
  requireEdit(ctx);
  if (ctx.apiKeyId) fail(403, "导入 Ptengine 档案需要登录使用，不接受 API Key");
  await loadProfile(ctx, profileId, "manage");
  const job = await repo(ScheduledJobs).findOne({ where: { workspaceId: ctx.workspaceId, kind: INIT_JOB, key: profileId } });
  const p = job ? parsePayload(job.payload) : null;
  const rec = p?.assigned.find((a) => a.domainId === domainId);
  if (!rec) fail(404, "这个域名不是初始化时自动归到档案的，到域名详情里改所属档案", undefined, { code: "ptengine_init_not_assigned" });
  // 先记下撤回（重试归属这时撞上也不会把它归回来），再改域名；没改成就把记录退回去
  const mark = (v: number | null) =>
    mutatePayload(
      ctx.workspaceId,
      profileId,
      (x) => {
        const a = x.assigned.find((y) => y.domainId === domainId);
        if (a) a.undoneAt = v;
      },
      () => freshPayload(ctx, ui),
    );
  const before = rec!.undoneAt ?? null;
  await mark(redo ? null : now());
  try {
    const { setDomainProfileIf } = await import("../../domains/service.ts");
    const changed = redo ? await setDomainProfileIf(ctx, domainId, null, profileId, ui, "ptengine_init_redo") : await setDomainProfileIf(ctx, domainId, profileId, null, ui, "ptengine_init_undo");
    if (!changed) {
      const cur = await repo(Domains).findOne({ where: { id: domainId, workspaceId: ctx.workspaceId }, select: { id: true, profileAssetId: true } });
      const already = redo ? cur?.profileAssetId === profileId : cur?.profileAssetId == null;
      if (!already) fail(409, "这个域名的所属档案已经被改过了，到域名详情里查看", undefined, { code: "ptengine_init_changed" });
    }
  } catch (e) {
    await mark(before).catch(() => undefined);
    throw e;
  }
  return initView(ctx, profileId, ui);
}

/** 彻底删除档案时一起删初始化记录（profiles.ts purgeProfileRows） */
export async function removeInit(workspaceId: string, profileId: string): Promise<void> {
  const { removeJob } = await import("../../engine/scheduler.ts");
  await removeJob(workspaceId, INIT_JOB, profileId);
}

// ---------------------------------------------------------------- 清单（从库里推导）

const redeployOf = (s: { status: string; total: number; ok: number; failed: unknown[] } | null): PtengineInitRedeploy | null =>
  s ? { status: s.status as PtengineInitRedeploy["status"], total: s.total, ok: s.ok, failed: s.failed.length } : null;

/** 推荐的落地页子域名：lp.<第一个采集域名的主域> */
async function suggestHost(domains: string[]): Promise<string | null> {
  const { registrableDomain } = await import("../../domains/host.ts");
  for (const d of domains) {
    const reg = registrableDomain(String(d).trim().toLowerCase().replace(/^\*\./, ""));
    if (reg.includes(".") && !/^\d+(\.\d+){3}$/.test(reg)) return `lp.${reg}`;
  }
  return null;
}

/** 一次取几个档案的清单（完成页轮询一个请求）：每个各自成败，看不到的给错误 */
export async function initViews(ctx: Context, ids: string[], ui: Locale): Promise<{ items: (PtengineInitView | { profileId: string; error: string })[] }> {
  const items: (PtengineInitView | { profileId: string; error: string })[] = [];
  for (const id of [...new Set(ids)].slice(0, 50)) {
    try {
      items.push(await initView(ctx, id, ui));
    } catch (e) {
      items.push({ profileId: id, error: e instanceof ApiError ? translate(ui, e.source, e.params) : translate(ui, msg("这一步没有完成，稍后重试")) });
    }
  }
  return { items };
}

/** 档案的初始化清单（看得到档案的人都能看；完成页与档案详情的「初始化」卡片同一份） */
export async function initView(ctx: Context, profileId: string, ui: Locale): Promise<PtengineInitView> {
  const p = await loadProfile(ctx, profileId, "view");
  const ws = ctx.workspaceId;
  const job = await repo(ScheduledJobs).findOne({ where: { workspaceId: ws, kind: INIT_JOB, key: profileId } });
  const pl = job ? parsePayload(job.payload) : null;
  const editorRole = ctx.role === "owner" || ctx.role === "editor";
  const canEdit = editorRole && !ctx.apiKeyId && atLeast(p.asset.permission as never, "edit");
  const canUndo = editorRole && !ctx.apiKeyId && p.asset.permission === "manage";
  const say = (e: StepError | null | undefined) => (e ? translate(ui, e.source, e.params) : null);
  const stepOf = (s: PtengineInitStep): StepRec | null => pl?.steps[s] ?? null;
  const busy = (s: PtengineInitStep) => stepOf(s)?.state === "pending" || stepOf(s)?.state === "running";
  const domains = domainsOf(p.row);

  // 本体
  let ontology: PtengineInitView["ontology"];
  if (busy("ontology")) ontology = { state: "running" };
  else {
    const { getOntology } = await import("../../ontology/defs.ts");
    let source: string | null | undefined;
    try {
      const core = await getOntology(ctx, "core", { need: "view" });
      source = ((core.data as { settings?: { values?: Record<string, string> } }).settings?.values?.ptengine_profile_id ?? "").trim() || null;
    } catch {
      source = undefined;
    }
    if (source === undefined) ontology = { state: "later" };
    else if (source && source !== p.row.sid) {
      const other = await repo(PtengineProfiles).findOne({ where: { workspaceId: ws, sid: source }, select: { id: true } });
      const a = other ? await repo(Assets).findOne({ where: { id: other.id, workspaceId: ws }, select: { id: true, name: true } }) : null;
      ontology = { state: "other", sourceName: a?.name ?? source };
    } else {
      const { platformPackState } = await import("../../ontology/default-core.ts");
      const s = await platformPackState(ctx, "ptengine").catch(() => ({ state: "none" as const }));
      if (s.state === "ready") ontology = { state: "ready" };
      else if (s.state === "review") ontology = { state: "review", changes: s.changes };
      else if (s.state === "empty" || s.state === "none") ontology = source ? { state: "later" } : stepOf("ontology")?.state === "failed" ? { state: "failed", error: say(stepOf("ontology")!.error) } : { state: "later" };
      else ontology = { state: "failed", error: say(stepOf("ontology")?.error) };
    }
  }

  // 域名
  const { platformDomainsConfig } = await import("../../engine/cloudflare-platform.ts");
  const domainsOn = !!platformDomainsConfig();
  const liveDomainIds = new Set((await repo(Assets).find({ where: { workspaceId: ws, kind: "domain", deletedAt: IsNull() }, select: { id: true } })).map((a) => a.id));
  const allDomains = (await repo(Domains).find({ where: { workspaceId: ws }, select: { id: true, host: true, profileAssetId: true, status: true } })).filter((d) => liveDomainIds.has(d.id));
  const bound = allDomains.filter((d) => d.profileAssetId === profileId).sort((a, b) => Number(b.status === "active") - Number(a.status === "active") || a.host.localeCompare(b.host));
  let domain: PtengineInitView["domain"];
  if (!domainsOn) domain = { state: "off" };
  else if (bound.length) {
    const d = bound[0];
    domain = { state: d.status === "active" ? "connected" : "pending", domainId: d.id, host: d.host, unicode: hostToUnicode(d.host), status: d.status };
  } else if (!domains.length) domain = { state: "none" };
  else {
    const want = await suggestHost(domains);
    const taken = want ? allDomains.some((d) => d.host === want) : true;
    if (want && !taken) {
      const { calcForProfile } = await import("../../domains/ptengine-reg.ts");
      const calc = await calcForProfile(ws, want, profileId);
      domain = { state: "suggest", host: want, unicode: hostToUnicode(want), covered: calc.reg === "covered", regDomain: calc.regDomain };
    } else domain = { state: "suggest", host: null, unicode: null, covered: false, regDomain: null };
  }

  // 已发布的落地页（调用者看得到的）
  const live = (await repo(LandingPages).find({ where: { workspaceId: ws }, select: { id: true, domainId: true, publishedVersion: true } })).filter((r) => r.publishedVersion);
  const pageAssets = live.length ? await repo(Assets).find({ where: { workspaceId: ws, id: In(live.map((r) => r.id)), deletedAt: IsNull() } }) : [];
  const perms = ctx.system ? null : await permissionsOf(ctx, pageAssets);
  const seen = new Set(pageAssets.filter((a) => !perms || atLeast(perms.get(a.id) ?? "none", "view")).map((a) => a.id));
  const boundIds = new Set(bound.map((d) => d.id));
  const visibleLive = live.filter((r) => seen.has(r.id));
  const pages = { onProfile: visibleLive.filter((r) => r.domainId && boundIds.has(r.domainId)).length, onKumi: visibleLive.filter((r) => !r.domainId).length };

  // 自动归属过的域名
  const { redeployState } = await import("../../landing-pages/code.ts");
  const domainPerms = ctx.system ? null : await permissionsOf(ctx, await repo(Assets).find({ where: { workspaceId: ws, id: In((pl?.assigned ?? []).map((a) => a.domainId).concat("-")) } }));
  const assigned: PtengineInitView["assigned"] = [];
  for (const a of pl?.assigned ?? []) {
    const d = allDomains.find((x) => x.id === a.domainId);
    if (!d) continue;
    if (domainPerms && !atLeast(domainPerms.get(d.id) ?? "none", "view")) continue;
    // 还没改成（崩溃前只记下了意图、后台正在接着做）的不列；改成过、之后撤回或被人在别处解绑的照实写「已改回」
    if (!a.doneAt && !a.undoneAt && d.profileAssetId !== profileId) continue;
    const undone = !!a.undoneAt || d.profileAssetId !== profileId;
    assigned.push({
      domainId: d.id,
      host: d.host,
      unicode: hostToUnicode(d.host),
      matched: (await import("../../domains/host.ts")).registrableDomain(d.host),
      at: a.at,
      undone,
      pages: visibleLive.filter((r) => r.domainId === d.id).length,
      redeploy: undone ? null : redeployOf(await redeployState(ws, d.id, ctx)),
    });
  }
  const assignRec = stepOf("assign");
  const assign: PtengineInitView["assign"] = !domainsOn ? { state: "off", error: null } : { state: assignRec?.state ?? "done", error: assignRec?.state === "failed" ? say(assignRec.error) : null };

  // 新版分析
  const v5Rec = stepOf("v5");
  const v5State: PtengineInitView["v5"]["state"] = busy("v5")
    ? "checking"
    : v5Rec?.state === "failed"
      ? "failed"
      : p.row.v5Status === "enabled"
        ? "enabled"
        : p.row.v5Status === "not_enabled"
          ? "not_enabled"
          : "unchecked";
  const v5 = { state: v5State, checkedAt: p.row.v5CheckedAt == null ? null : Number(p.row.v5CheckedAt), error: v5State === "failed" ? say(v5Rec?.error) : null, enableUrl: ptengineAppUrl(p.row.sid) };

  return {
    profileId,
    name: p.asset.name,
    sid: p.row.sid,
    domains,
    startedAt: pl ? pl.startedAt : null,
    finishedAt: pl ? pl.finishedAt : null,
    canEdit,
    canUndo,
    connection: { status: p.row.status === "reconnect" ? "reconnect" : "connected", canReconnect: p.asset.permission === "manage" && !ctx.apiKeyId },
    ontology,
    domain,
    assigned,
    assign,
    pages,
    v5,
  };
}
