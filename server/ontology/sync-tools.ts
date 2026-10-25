// 对话里的同步入口（S 按需同步，设计 §4「首次使用旅程」）：compute_metric 说「要先把数据同步到 Kumi 才能算」、或长期间实时取不全时，
// Kumi 调 sync_data 出确认卡（组件 ontology_sync：同步什么、回填多久、多少条 / 占多少容量、之后怎么更新、用谁的连接）；
// 用户说「同步下来」时也是它。一律要人确认（tc.forced：Solo 与免确认名单都不放行——同步会一直在后台跑、占容量、用确认人的连接）。
// 确认后开始同步，最多等 ONTOLOGY_SYNC_WAIT_MS（默认 45 秒）看回填进度（这一步显示「正在同步 订单：已回填 45 / 395 天，预计还要 5 分钟」），
// 然后交回：已同步完就接着算；没完先按已同步的部分回答，回填完 Kumi 在这个对话里自动接着回答（question）。
// 按需激活：首轮工具不含它（首轮 40 个已满），compute_metric 返回需要同步、或长期间截断时才加进这次运行（跨轮保留）。
// 只给 Kumi 自己回答的顶层对话；评估、自动化会话、API Key 都没有。
import { Type, type Static } from "typebox";
import type { ChordContext, KumiTool } from "../engine/agent-types.ts";
import type { PreviewView } from "../../shared/cards/types.ts";
import type { ToolContext } from "../engine/tools.ts";
import type { OntologyToolKit } from "./tools.ts";
import { CallRefused } from "../engine/approval";
import { activateDeferred } from "../engine/deferred-tools.ts";
import { repo } from "../db/data-source.ts";
import { OntoObjects, Sessions } from "../db/entities.ts";
import { ApiError, type Context } from "../store";
import { translate } from "../../shared/i18n/index.ts";
import { isKumiConfig } from "../../shared/assistant.ts";
import { dateInZone } from "../../shared/ontology/expr.ts";
import { addDays, rangeDays } from "../../shared/ontology/time.ts";
import { nextTrailer } from "../../shared/ontology/step-next.ts";
import { TOOL_PROGRESS_EVENT, type LiveProgressItem } from "../../shared/live-progress.ts";
import { windowFromOf, type SyncView } from "../../shared/ontology/sync.ts";
import type { SyncCardData } from "../../shared/ontology/sync-card.ts";
import { fetchLive } from "./live.ts";
import { findMetric, syncNeeds, metricSourceTypes } from "./metrics.ts";
import type { OntologyRuntime, RuntimeType } from "./runtime.ts";
import { coreRuntime, listSyncs, platformsOf, settleQuestion, startSync, syncable, syncKindOf } from "./sync.ts";
import { randomUUID } from "node:crypto";
import { maxObjects } from "./quota.ts";

export const SYNC_TOOL = "sync_data";
export const SYNC_TOOL_LABEL = "同步数据到 Kumi";
const ALWAYS_CONFIRM = "同步会在后台一直更新、占用本体对象容量，要人确认";
const asUser = (ctx: Context): Context => ({ ...ctx, trusted: false });
const zh = (e: unknown) => (e instanceof ApiError ? translate("zh", e.source, e.params as never) : e instanceof Error ? e.message : String(e));
/** 确认后最多等多久看回填进度（毫秒）：默认 45 秒，ONTOLOGY_SYNC_WAIT_MS 可调（测试用 0） */
export const syncWaitMs = () => {
  const v = Number(process.env.ONTOLOGY_SYNC_WAIT_MS);
  return Number.isFinite(v) && v >= 0 ? v : 45_000;
};
/** 估条数时取最近几天的样本 */
const SAMPLE_DAYS = 7;
const SAMPLE_TIMEOUT_MS = 15_000;

const params = Type.Object({
  metric: Type.Optional(Type.String({ maxLength: 120, description: "算不了的那个指标（compute_metric 返回要先同步时的指标名）。服务端按它找出要同步哪些数据" })),
  types: Type.Optional(Type.Array(Type.String({ maxLength: 120 }), { maxItems: 8, description: "要同步的对象类型（名字或标题），没有 metric 时写；例如用户直接说「把订单同步下来」" })),
  since: Type.Optional(Type.String({ description: "从哪天起回填（YYYY-MM-DD，按问题要的最早日期）；不写 = 最近 13 个月，最多 25 个月" })),
  question: Type.Optional(Type.String({ maxLength: 400, description: "用户原来要回答的那个问题，照抄用户的原话（不翻译不改写）。回填完 Kumi 会在这个对话里按完整数据接着回答它" })),
});
type Args = Static<typeof params>;

/** 这次要同步的类型：metric 给了按指标要同步的（没有就用它落到的来源类型——长期间的情况）；types 按名字、标题、同义词认 */
function typesOf(rt: OntologyRuntime, a: Args): RuntimeType[] {
  const out: RuntimeType[] = [];
  const add = (t: RuntimeType | undefined) => t && syncable(t) && !out.some((x) => x.name === t.name) && out.push(t);
  if (a.metric) {
    let m;
    try {
      m = findMetric(rt, a.metric);
    } catch {
      throw new CallRefused(`没有指标「${a.metric}」。metric 写 compute_metric 用过的指标名，或改用 types 写要同步的对象类型。`);
    }
    const need = syncNeeds(rt, m);
    for (const n of need.length ? need : metricSourceTypes(rt, m)) add(rt.types.get(n));
  }
  for (const raw of a.types ?? []) {
    const w = raw.trim().toLowerCase();
    const t = [...rt.types.values()].find((x) => x.name === raw || x.name.toLowerCase() === w || x.title.toLowerCase() === w || (x.synonyms ?? []).some((s) => s.toLowerCase() === w));
    if (!t) throw new CallRefused(`没有对象类型「${raw}」。可以同步的：${[...rt.types.values()].filter(syncable).map((x) => `${x.title}（${x.name}）`).join("、")}`);
    if (!syncable(t)) throw new CallRefused(`「${t.title}」是团队维护的数据，已经在 Kumi 里，不用同步。`);
    add(t);
  }
  if (!out.length) throw new CallRefused("这个指标用到的都是团队维护的数据，不用同步；按 compute_metric 返回的原因处理。");
  return out;
}

/** 回填大概多少条、多久：按最近 7 天的样本推算（实体没有时间属性时就是现在的条数）；取不到返回 null */
async function estimate(ctx: Context, rt: OntologyRuntime, t: RuntimeType, from: string, today: string): Promise<{ rows: number | null; ms: number | null; error?: ApiError }> {
  const kind = syncKindOf(t);
  const started = Date.now();
  try {
    const r = await fetchLive(ctx, rt, t.name, { ...(kind === "snapshot" ? {} : { range: { from: addDays(today, -(SAMPLE_DAYS - 1)), to: today } }), engine: true, timeoutMs: SAMPLE_TIMEOUT_MS });
    const ms = Date.now() - started;
    if (kind === "snapshot") return { rows: r.rows.length, ms };
    const days = rangeDays({ from, to: today });
    return { rows: Math.round((r.rows.length / SAMPLE_DAYS) * days), ms: Math.round((ms / SAMPLE_DAYS) * days) };
  } catch (e) {
    if (e instanceof ApiError && (e.code === "integration_not_connected" || e.code === "integration_missing")) return { rows: null, ms: null, error: e };
    return { rows: null, ms: null };
  }
}

export async function planSync(tc: Pick<ToolContext, "ctx">, a: Args, o: { estimate?: boolean } = {}): Promise<{ rt: OntologyRuntime; types: RuntimeType[]; since: string; data: SyncCardData }> {
  const ctx = asUser(tc.ctx);
  if (!(ctx.role === "owner" || ctx.role === "editor")) throw new CallRefused("同步要工作空间所有者或编辑者确认，你这次不能发起。告诉用户：可以请所有者或编辑者在对话里说「同步下来」。");
  const { rt } = await coreRuntime(ctx);
  const types = typesOf(rt, a);
  const tz = rt.settings.timezone || "UTC";
  const today = dateInZone(Date.now(), tz);
  const from = windowFromOf(today, a.since);
  const current = await listSyncs(ctx);
  const already = (t: RuntimeType) => {
    const v = current.find((x) => x.type === t.name);
    return !!v && (v.status === "ready" || v.status === "backfilling") && v.windowFrom <= from;
  };
  if (types.every(already))
    throw new CallRefused(`这些数据已经在同步（${types.map((t) => t.title).join("、")}），不用再确认：直接用 compute_metric 算；还在回填时结果会写明只含哪天以后。`);
  const todo = types.filter((t) => !already(t));
  // 确认之后执行时不再估一遍（卡上已经估过；不再多调一次平台）
  const ests: { rows: number | null; ms: number | null; error?: ApiError }[] = o.estimate === false ? todo.map(() => ({ rows: null, ms: null })) : await Promise.all(todo.map((t) => estimate(ctx, rt, t, from, today)));
  const blocked = ests.find((e) => e.error);
  if (blocked?.error) {
    const d = (blocked.error.details ?? {}) as { next?: unknown; sources?: { error?: { next?: unknown } }[] };
    throw new CallRefused(`${zh(blocked.error)}。先接通数据来源再同步：告诉用户去连接，连好后再说「同步下来」。${nextTrailer([d.next, ...(d.sources ?? []).map((s) => s.error?.next)])}`);
  }
  const rows = ests.every((e) => e.rows !== null) ? ests.reduce((s, e) => s + (e.rows ?? 0), 0) : null;
  const ms = ests.every((e) => e.ms !== null) ? Math.max(...ests.map((e) => e.ms ?? 0)) : null;
  const limit = await maxObjects(ctx.workspaceId);
  const used = await repo(OntoObjects).count({ where: { workspaceId: ctx.workspaceId } });
  const unlimited = limit >= 2_000_000_000;
  const data: SyncCardData = {
    ...(a.metric ? { metric: (() => { try { return findMetric(rt, a.metric!).def.title; } catch { return a.metric; } })() } : {}),
    items: types.map((t) => ({ type: t.name, title: t.title, platforms: platformsOf(t), kind: syncKindOf(t), already: already(t) })),
    from,
    months: Math.max(1, Math.round(rangeDays({ from, to: today }) / 30.4)),
    estimate: {
      rows,
      used,
      limit: unlimited ? null : limit,
      percent: unlimited || rows === null ? null : Math.min(1, (used + rows) / limit),
      over: !unlimited && rows !== null && used + rows > limit,
      minutes: ms === null ? null : Math.max(1, Math.round(ms / 60_000)),
    },
    platforms: [...new Set(types.flatMap((t) => platformsOf(t)))],
  };
  return { rt, types, since: from, data };
}

/** 回填进度推给界面（tool_progress，kind = sync） */
function progressItems(views: SyncView[]): LiveProgressItem[] {
  return views.filter((v) => v.status === "backfilling").map((v) => ({ platform: v.title, kind: "sync", done: v.progress.done, total: v.progress.total, ...(v.etaSeconds ? { seconds: v.etaSeconds } : {}) }));
}

export async function compileSyncTools(tc: ToolContext, kit: OntologyToolKit): Promise<KumiTool<ToolContext>[]> {
  if (tc.ontologyEval || tc.ctx.apiKeyId || !tc.effectiveCfg || !isKumiConfig(tc.effectiveCfg)) return [];
  const s = await repo(Sessions).findOne({ where: { id: tc.sessionId, workspaceId: tc.ctx.workspaceId }, select: { id: true, kind: true } });
  if (!s || s.kind === "eval" || s.kind === "automation") return [];
  tc.labels.set(SYNC_TOOL, SYNC_TOOL_LABEL);
  tc.approvalPolicy.set(SYNC_TOOL, () => true);
  kit.markIdempotent(tc, SYNC_TOOL, false);
  (tc.forced ??= new Map()).set(SYNC_TOOL, async () => ALWAYS_CONFIRM);
  (tc.previews ??= new Map()).set(SYNC_TOOL, async (raw: unknown): Promise<PreviewView> => {
    const p = await planSync(tc, (raw ?? {}) as Args);
    return { component: "ontology_sync", data: p.data as unknown as Record<string, unknown>, impact: [], editable: [], schema: params as unknown as Record<string, unknown>, fields: {}, warnings: [] };
  });
  const description =
    "把来自平台的数据（订单、每日广告花费、客户…）同步到 Kumi：回填历史、之后自动更新。compute_metric 说「要先把数据同步到 Kumi 才能算」、或长期间实时取不全、或用户说「同步下来 / 把 X 同步过来」时用。" +
    "要用户确认：确认卡写清同步什么、回填多久、大约多少条和占多少容量、之后怎么更新。metric 写算不了的指标名（或 types 写类型），question 照抄用户原来的问题。" +
    "确认后先等一会儿看回填：已同步完就接着用 compute_metric 回答；没完就按已同步的部分先答并说明不完整、预计多久完成，回填完 Kumi 会在这个对话里自动接着回答。用户只是问「同步是什么」时不要调用。";
  (tc.deferred ??= []).push({ family: "sync", key: "sync", name: SYNC_TOOL_LABEL, description: "", tools: [{ name: SYNC_TOOL, title: SYNC_TOOL_LABEL, description }] });
  return [
    {
      name: SYNC_TOOL,
      label: SYNC_TOOL_LABEL,
      description,
      parameters: params,
      executionMode: "sequential",
      async execute(callId: string, a: Args, _u: unknown, t: ToolContext, _inv: unknown, context: ChordContext) {
        await kit.check(t, context);
        const p = await planSync(t, a, { estimate: false });
        const ctx = asUser(t.ctx);
        // 这一步等回填的这段时间里回填完了，就由这一步自己接着答（不再另外在对话里接着回答一次）
        // 这一组用这一步的调用编号：对话里那一轮的回填状态条按它认这个问题还在不在等（SyncView.pending）
        const group = callId || randomUUID();
        const asked = !!a.question?.trim();
        let views = await startSync(ctx, { types: p.types.map((x) => x.name), since: p.since, question: asked ? { sessionId: t.sessionId, text: a.question!, group, waitingUntil: Date.now() + syncWaitMs() + 60_000 } : null });
        const { emit } = await import("../runtime.ts");
        const push = (vs: SyncView[]) => {
          const items = progressItems(vs);
          if (items.length && t.runId) emit(t.ctx, t.runId, TOOL_PROGRESS_EVENT, { callId, items });
        };
        push(views);
        const until = Date.now() + syncWaitMs();
        while (Date.now() < until && views.some((v) => v.status === "backfilling") && !context.abortSignal?.aborted) {
          await new Promise((r) => setTimeout(r, 1000));
          views = (await listSyncs(ctx)).filter((v) => p.types.some((x) => x.name === v.type));
          push(views);
        }
        // 等完了：都回填完 → 标成这一步已答；还没完 → 去掉等待标记，回填完时在对话里接着回答
        if (asked && (await settleQuestion(t.ctx.workspaceId, group))) views = (await listSyncs(ctx)).filter((v) => p.types.some((x) => x.name === v.type));
        const backfilling = views.filter((v) => v.status === "backfilling");
        const failed = views.filter((v) => v.status === "error" || v.status === "paused");
        const types = views.map((v) => ({ type: v.type, title: v.title, status: v.status, coveredFrom: v.coveredFrom, through: v.coveredTo, rows: v.rows, ...(v.etaSeconds ? { etaMinutes: Math.max(1, Math.round(v.etaSeconds / 60)) } : {}), ...(v.error ? { error: zh(new ApiError(400, v.error.message, { params: v.error.params })) } : {}) }));
        const eta = Math.max(0, ...backfilling.map((v) => v.etaSeconds ?? 0));
        const next = failed.length
          ? "同步出了问题（见 types[].error）：如实告诉用户原因和下一步；能用已同步的部分就先用 compute_metric 算并说明不完整。在本体页「同步到 Kumi 的数据」里能重试。"
          : backfilling.length
            ? `回填还没完（${backfilling.map((v) => `${v.title} 已同步到 ${v.coveredFrom ?? "—"}`).join("；")}${eta ? `，预计还要约 ${Math.max(1, Math.round(eta / 60))} 分钟` : ""}）。现在先用 compute_metric 按已同步的部分回答，说明数据不完整、只含哪天以后、预计多久完成${a.question?.trim() ? "；回填完 Kumi 会在这个对话里自动按完整数据接着回答，用户不用再问" : ""}。`
            : "同步好了。接着用 compute_metric 回答用户原来的问题。";
        return kit.textResult({ status: failed.length ? "error" : backfilling.length ? "backfilling" : "ready", types, next });
      },
    } as unknown as KumiTool<ToolContext>,
  ];
}

/** 把 sync_data 加进这次运行（compute_metric 返回需要同步、或长期间截断时）；没编译它、没有 lane 时什么都不做 */
export async function activateSyncTool(tc: ToolContext, context: ChordContext): Promise<void> {
  if (!tc.labels.has(SYNC_TOOL)) return;
  await activateDeferred(tc, context, [SYNC_TOOL]).catch((e) => console.warn("[ontology] 激活同步工具失败：" + (e instanceof Error ? e.message : String(e))));
}


/** 读本体时：公共本体里有要先同步才能算的指标就激活 sync_data（没编译它时什么都不做；出错不影响读本体） */
export async function activateSyncIfNeeded(tc: ToolContext, context: ChordContext): Promise<void> {
  if (!tc.labels.has(SYNC_TOOL)) return;
  try {
    const { rt } = await coreRuntime(asUser(tc.ctx));
    if ([...rt.metrics.values()].some((m) => syncNeeds(rt, m).length)) await activateSyncTool(tc, context);
  } catch {
    /* 没有公共本体、看不到：不激活 */
  }
}
