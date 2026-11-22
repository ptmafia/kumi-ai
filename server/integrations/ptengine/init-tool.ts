// Agent 工具 ptengine_init（整改 A17，docs/superpowers/specs/2026-11-22-native-p1-no-compromise.md；初始化本身见 ./init.ts）：
// 在对话里「接着完成初始化」——读导入 Ptengine 档案后的初始化清单，重试没完成的后台步骤（本体数据包 ontology / 自动归属域名 assign / 新版分析检查 v5）。
//
// - 什么时候有（按需挂载，不进系统提示词）：Kumi 自己的对话、登录使用（不收 API Key）、运行者看得到至少一个还有初始化记录的档案
//   （导入后 30 天内，scheduled_jobs 里 ptengine_init 的行）。过了保留期或没导入过就不挂。挂上时也不进首轮：与 ptengine_query 一起记成
//   load_integration 目录里的「Ptengine 档案」一组（server/engine/tools.ts），模型要用时先加载——首轮工具数与系统提示词都不变。
// - 权限与界面同一套：读 = 看得到档案（initView）；重试 = 编辑者以上且对档案有编辑权限（retryInitStep，界面的「重试」/「重新检查」按钮同一个函数）。
//   重试只是把步骤重新排给后台（幂等：归属是条件更新、探测只读、套包只增不删），与界面的按钮一样不出确认卡；
//   撤回自动归属、重新连接、确认本体草稿、添加域名都不在这里——结果里写明去界面哪里做。
// - 工具说明只有一句话；什么时候用、怎么说写在内置技能 ontology-builder（数据接入搭建）里，日常对话靠工具说明与结果里的 next。
import { Type } from "typebox";
import type { ChordContext, KumiTool } from "../../engine/agent-types.ts";
import type { ToolContext } from "../../engine/tools.ts";
import type { OntologyToolKit } from "../../ontology/tools.ts";
import { isKumiConfig } from "../../../shared/assistant.ts";
import { In, IsNull } from "typeorm";
import { repo } from "../../db/data-source.ts";
import { Assets, ScheduledJobs } from "../../db/entities.ts";
import { ApiError, fail, type Context } from "../../store";
import { translate } from "../../../shared/i18n/index.ts";
import { initBusy, type PtengineInitStep, type PtengineInitView } from "../../../shared/ptengine.ts";
import { INIT_JOB, initView, retryInitStep } from "./init.ts";
import { PROFILE_KIND, visibleProfiles, type LoadedProfile } from "./profiles.ts";

export const PTENGINE_INIT = "ptengine_init";
// i18n-ignore：服务端步骤名（界面的步骤名由 src/features/conversation/labels.ts 按语言出）
export const PTENGINE_INIT_LABEL = "Ptengine 档案初始化";
const STEPS: PtengineInitStep[] = ["ontology", "assign", "v5"];
/** 重试后最多等多久看结果（后台在跑就带着「进行中」返回，之后再查） */
const RETRY_WAIT_MS = Math.max(0, Number(process.env.PTENGINE_INIT_TOOL_WAIT_MS ?? 8000));

const params = Type.Object({
  profile: Type.Optional(Type.String({ maxLength: 200, description: "档案的资产 id、sid 或名字；不写 = 所有还有初始化记录的档案" })),
  retry: Type.Optional(
    Type.Array(Type.Union([Type.Literal("ontology"), Type.Literal("assign"), Type.Literal("v5")]), {
      maxItems: 3,
      description: "要重试的步骤：ontology 本体数据包 / assign 自动归属域名 / v5 重新检查新版分析；不写 = 只看清单",
    }),
  ),
});
type Params = { profile?: string; retry?: PtengineInitStep[] };

const asUser = (ctx: Context): Context => ({ ...ctx, trusted: false });

/** 运行者看得到、还有初始化记录的档案（按导入时间） */
async function withRecords(ctx: Context): Promise<LoadedProfile[]> {
  const list = await visibleProfiles(ctx);
  if (!list.length) return [];
  const keys = new Set(
    (await repo(ScheduledJobs).find({ where: { workspaceId: ctx.workspaceId, kind: INIT_JOB, key: In(list.map((p) => p.asset.id)) }, select: { key: true } })).map((j) => j.key),
  );
  return list.filter((p) => keys.has(p.asset.id));
}

const label = (p: LoadedProfile) => `${p.asset.name}（${p.row.sid}）`;

function pick(list: LoadedProfile[], ref: string): LoadedProfile {
  const r = ref.trim();
  const hit = list.find((x) => x.asset.id === r || x.row.sid === r) ?? list.find((x) => x.asset.name === r) ?? list.find((x) => x.asset.name.includes(r));
  if (!hit) fail(404, "没有这个档案；可用的：{list}", { list: list.map(label).join("、") || "（没有）" });
  return hit!;
}

/**
 * 清单 → 给模型看的样子：每一项的状态 + 能做什么（retry 列出这个工具能重试的步骤；别的写明去界面哪里做）。
 * 文字只给模型看，回答用户时按用户的语言转述。
 */
function forModel(v: PtengineInitView) {
  const items: { item: string; state: string; note?: string }[] = [];
  const retry = new Set<PtengineInitStep>();
  items.push(v.connection.status === "connected" ? { item: "连接", state: "已连接" } : { item: "连接", state: "需要重新连接", note: "请档案的管理者在档案详情里点「重新连接」（对话里做不了）" });
  const o = v.ontology;
  if (o.state === "running") items.push({ item: "本体数据包", state: "进行中" });
  else if (o.state === "ready") items.push({ item: "本体数据包", state: "已接上" });
  else if (o.state === "review") items.push({ item: "本体数据包", state: "待确认", note: `本体草稿里有 ${o.changes} 项待确认（大多是 Ptengine 的标准指标），请用户到本体页确认发布` });
  else if (o.state === "later") items.push({ item: "本体数据包", state: "之后生成本体时带上" });
  else if (o.state === "other") items.push({ item: "本体数据包", state: "本体用的是另一个档案", note: `本体目前接的是「${o.sourceName}」的数据（一个本体只接一个站点），要换在本体设置里改` });
  else {
    items.push({ item: "本体数据包", state: "没完成", ...(o.error ? { note: o.error } : {}) });
    retry.add("ontology");
  }
  if (v.assign.state === "off") {
    /* 这个 Kumi 没开通自定义域名：不列 */
  } else if (v.assign.state === "pending" || v.assign.state === "running") items.push({ item: "自动归属域名", state: "进行中" });
  else if (v.assign.state === "failed") {
    items.push({ item: "自动归属域名", state: "没完成", ...(v.assign.error ? { note: v.assign.error } : {}) });
    retry.add("assign");
  }
  for (const a of v.assigned) {
    const r = a.redeploy?.status;
    items.push({
      item: `域名 ${a.unicode}`,
      state: a.movedElsewhere ? "已改到别的档案" : a.undone ? "已改回（不归这个档案）" : r === "queued" || r === "running" ? "已归到这个档案，页面重新部署中" : r === "failed" || r === "partial" || r === "truncated" ? "已归到这个档案，有页面没重新部署成" : "已归到这个档案",
      note: a.undone ? undefined : r === "failed" || r === "partial" || r === "truncated" ? "到域名详情里重试重新部署" : `和采集域名同一个主域 ${a.matched}；要撤回请在档案详情的「初始化」卡片里点「撤回」`,
    });
  }
  const d = v.domain;
  if (d.state === "pending") items.push({ item: "域名", state: `${d.unicode} 还没连上`, note: "按域名详情里的接入指引在 DNS 服务商那里加记录" });
  else if (d.state === "suggest" && d.unicode) items.push({ item: "域名（可选）", state: `可以添加 ${d.unicode}`, note: "落地页发到自己的域名才会自动带上这个档案的追踪代码；在档案详情或资产库的域名里添加" });
  if (v.pages.onKumi > 0) items.push({ item: "落地页", state: `${v.pages.onKumi} 个还在 Kumi 地址上`, note: "要计入这个档案，把它们发到这个档案的域名" });
  const s = v.v5.state;
  if (s === "enabled") items.push({ item: "新版分析", state: "已开通" });
  else if (s === "checking") items.push({ item: "新版分析", state: "检查中" });
  else {
    items.push({
      item: "新版分析",
      state: s === "not_enabled" ? "还没开通" : s === "failed" ? "没能检查" : "还没检查",
      note: s === "not_enabled" ? `请用户到 Ptengine 开通（${v.v5.enableUrl}），开通后再重试 v5 重新检查` : (v.v5.error ?? undefined),
    });
    retry.add("v5");
  }
  return {
    profileId: v.profileId,
    name: v.name,
    sid: v.sid,
    busy: initBusy(v),
    canRetry: v.canEdit,
    items,
    retry: v.canEdit ? [...retry] : [],
    ...(v.canEdit ? {} : { note: "你对这个档案没有编辑权限（或是查看者），只能看清单；重试要请有编辑权限的人来" }),
  };
}

/** 读清单 / 重试（测试直接调）；signal 中止等待 */
export async function runPtengineInit(tc: Pick<ToolContext, "ctx">, p: Params, signal?: AbortSignal): Promise<unknown> {
  const ctx = asUser(tc.ctx);
  // 清单里的原因、后台步骤（本体数据包写成什么语言）都按这个人的界面语言；给模型的说明行仍是中文，由模型按用户语言转述
  const ui = await (await import("../../forms/service.ts")).userLocale(ctx.userId);
  const list = await withRecords(ctx);
  if (!list.length) fail(404, "没有还在初始化记录里的 Ptengine 档案（导入 30 天后记录就清掉了）：档案的情况在档案详情里看");
  const steps = [...new Set(p.retry ?? [])].filter((s) => STEPS.includes(s));
  const ref = String(p.profile ?? "").trim();
  if (steps.length && !ref && list.length > 1) fail(400, "有 {n} 个档案，重试时在 profile 里写明哪个：{list}", { n: list.length, list: list.map(label).join("、") });
  const targets = ref ? [pick(list, ref)] : list;
  if (steps.length) {
    const t = targets[0];
    // 只重试清单里此刻确实没完成的步骤（已完成 / 进行中的不重跑，结果里写 skipped）；没有编辑权限的照样交给 retryInitStep 拒绝
    const before = forModel(await initView(ctx, t.asset.id, ui));
    const todo = before.canRetry ? steps.filter((s) => before.retry.includes(s)) : steps;
    const skipped = steps.filter((s) => !todo.includes(s));
    if (!todo.length) return { retried: [], skipped, profiles: [before], next: "这些步骤已经完成或正在进行，不用重试；按 items 告诉用户现在的情况" };
    for (const s of todo) await retryInitStep(ctx, t.asset.id, s, ui);
    // 后台在跑：叫醒一下、等一小会儿看结果（等不到就带着「进行中」返回）
    const { kickScheduler } = await import("../../engine/scheduler.ts");
    kickScheduler();
    const until = Date.now() + RETRY_WAIT_MS;
    let v = await initView(ctx, t.asset.id, ui);
    while (initBusy(v) && Date.now() < until && !signal?.aborted) {
      await new Promise((r) => setTimeout(r, 500));
      v = await initView(ctx, t.asset.id, ui);
    }
    return {
      retried: todo,
      ...(skipped.length ? { skipped } : {}),
      profiles: [forModel(v)],
      next: initBusy(v) ? "后台还在跑：告诉用户在进行中，稍后再用这个工具看一次（或看档案详情的「初始化」卡片）" : "按 items 转述结果；还没完成、又不能在这里重试的，告诉用户去哪里做",
    };
  }
  const views: ReturnType<typeof forModel>[] = [];
  for (const t of targets) views.push(forModel(await initView(ctx, t.asset.id, ui)));
  return { profiles: views, next: "有 retry 的步骤可以直接用 retry 重试（用户要求接着完成时）；别的按 note 告诉用户去哪里做" };
}

/** Kumi 自己的对话里的 ptengine_init：运行者看得到至少一个还有初始化记录的档案才有（读清单免确认；重试同界面按钮，免确认） */
export async function compilePtengineInitTool(tc: ToolContext, kit: OntologyToolKit): Promise<KumiTool<ToolContext> | null> {
  if (tc.ontologyEval || !tc.effectiveCfg || !isKumiConfig(tc.effectiveCfg) || tc.ctx.apiKeyId) return null;
  // 先看工作空间有没有档案（一次索引查询）：大多数运行到这里就结束，不去列可见资产
  if (!(await repo(Assets).exists({ where: { workspaceId: tc.ctx.workspaceId, kind: PROFILE_KIND, deletedAt: IsNull() } }))) return null;
  const list = await withRecords(asUser(tc.ctx)).catch(() => [] as LoadedProfile[]);
  if (!list.length) return null;
  tc.labels.set(PTENGINE_INIT, PTENGINE_INIT_LABEL);
  tc.approvalPolicy.set(PTENGINE_INIT, () => false);
  kit.markIdempotent(tc, PTENGINE_INIT, true);
  return {
    name: PTENGINE_INIT,
    label: PTENGINE_INIT_LABEL,
    // i18n-ignore：给模型看的工具说明（≤ 300 字符）
    description: "导入 Ptengine 档案后的初始化清单：看哪些完成了、哪些没完成，并重试没完成的步骤（本体数据包 / 自动归属域名 / 新版分析检查）。用户说「接着完成初始化」、问档案导入后还差什么时用。撤回归属、重新连接只能在界面做。",
    parameters: params,
    executionMode: "sequential",
    async execute(_id: string, p: Params, _u: unknown, t: ToolContext, _inv: unknown, context: ChordContext) {
      await kit.check(t, context);
      try {
        return kit.textResult(await runPtengineInit(t, p ?? {}, context?.abortSignal));
      } catch (e) {
        if (e instanceof ApiError) return kit.textResult({ error: translate("zh", e.source, e.params as never), ...(e.code ? { code: e.code } : {}) });
        throw e;
      }
    },
  } as unknown as KumiTool<ToolContext>;
}
