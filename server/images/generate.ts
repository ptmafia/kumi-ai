/**
 * 出图的后台任务（设计 docs/superpowers/specs/2026-11-19-plan-and-assets-design.md §6、§13）：出图要几十秒，POST 立即返回任务，
 * 前端轮询 GET 逐张拿到。沿用通用定时任务表 scheduled_jobs（与 lp_seo_ai、design_spec_parse 同一做法），多节点安全：
 *   - 发起：校验（角色、拥有资产的编辑权、有没有能出图的连接、按人共享限流）→ 建一行定时任务（种类 image_gen，键 = 任务 id），
 *     payload 里是发起人、请求与任务状态（每格 pending / done / failed），立即回 202；
 *   - worker 认领执行（单节点 all 时马上跑），每存好一张就把这一格写进 payload（GET 立刻看得到这一张）；
 *   - 节点挂了心跳过期由别的节点接手重跑：已经 done 的格不再生成，只为还 pending 的格出图——不重复入库；
 *   - 做完把结果留在这一行一小时（nextRunAt = 一小时后），到点再被认领时删掉；
 *   - 任务只给发起人看（别人 404）。
 * 单格重试 = 用同样的参数再发起一个 count 1 的任务（前端只替换那一格）。
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { repo } from "../db/data-source.ts";
import { ScheduledJobs } from "../db/entities.ts";
import { fail, now, type Context } from "../store";
import { log } from "../log";
import { msg, translate, type Locale } from "../../shared/i18n/index.ts";
import { IMAGE_PROMPT_MAX, IMAGE_STYLES, MAX_IMAGE_COUNT, MAX_PRODUCT_IMAGES, type ImageAspectInput, type ImageGenCapability, type ImageGenTask } from "../../shared/images-gen.ts";
import type { GenerateImagesInput, ImageRef } from "../engine/images-gen.ts";

export const IMAGE_GEN_JOB = "image_gen";
/** 一次任务最长（出图 120 秒 + 读参考图 + 入库的余量） */
const JOB_TIMEOUT_MS = 4 * 60_000;
/**
 * 出图自己的总时限（读参考图、调服务、入库都算在内），比定时任务的超时短 30 秒：到点走处理函数里的失败分支写进任务、不重试；
 * 要是让定时任务的超时先到，它会当作出错 1 分钟后重跑，重新调服务、重复计量
 */
let generateBudgetMs = JOB_TIMEOUT_MS - 30_000;
/** 测试用：改出图的总时限（null 恢复） */
export function _setImageGenBudgetForTests(ms: number | null): void {
  generateBudgetMs = ms ?? JOB_TIMEOUT_MS - 30_000;
}
/** 做完的结果留多久（前端离开再回来、切到别的页签再切回来还能拿到） */
const RESULT_TTL_MS = 60 * 60_000;
/** 标成 running 超过这么久一律当作中断（节点挂了要等心跳过期约 3 分钟才换节点重跑，再留余量） */
const STUCK_AFTER_MS = JOB_TIMEOUT_MS + 4 * 60_000;
/** 按人限流：10 分钟最多 30 次（一次最多 3 张；跨节点共享计数） */
const RATE_LIMIT = { n: 30, windowMs: 10 * 60_000 };

const refSchema = z.union([z.object({ assetId: z.string().min(1).max(80) }).strict(), z.object({ url: z.string().max(2048).regex(/^https:\/\/\S+$/i) }).strict()]);
export const generateInput = z
  .object({
    prompt: z.string().trim().min(1).max(IMAGE_PROMPT_MAX),
    count: z.number().int().min(1).max(MAX_IMAGE_COUNT),
    aspect: z.enum(["1:1", "4:3", "3:4", "16:9", "9:16", "og"]),
    reference: refSchema.nullable().optional(),
    products: z.array(refSchema).max(MAX_PRODUCT_IMAGES).optional(),
    style: z.enum(IMAGE_STYLES).optional(),
    wireframeKind: z.enum(["ui", "draw"]).optional(),
    designSpecId: z.string().max(80).nullable().optional(),
    ownerAssetId: z.string().max(80).nullable().optional(),
  })
  .strict();
export type GenerateRequest = z.infer<typeof generateInput>;

type Payload = { userId: string; ui: Locale; input: GenerateImagesInput; task: ImageGenTask };

/** GET /images/generate：调用人能不能出图（入口据此显示说明还是出图界面） */
export async function imageGenCapability(ctx: Context): Promise<ImageGenCapability> {
  const { imageGenConnection } = await import("../engine/images-gen.ts");
  // canConfigure：能不能去「工作空间设置 → 模型连接」开通（只有所有者能管模型连接；别人看到的说明是「请管理员开通」）
  return { available: ctx.role !== "viewer" && !!(await imageGenConnection(ctx)), canConfigure: ctx.role === "owner" };
}

/** POST /images/generate：发起（202 + 任务） */
export async function startImageGen(ctx: Context, body: GenerateRequest, ui: Locale): Promise<ImageGenTask> {
  if (ctx.role === "viewer") fail(403, "查看者不能生成图片");
  if (body.ownerAssetId) {
    const { getAsset } = await import("../assets/repo.ts");
    await getAsset(ctx, body.ownerAssetId, { need: "edit" });
  }
  const { imageGenConnection } = await import("../engine/images-gen.ts");
  const conn = await imageGenConnection(ctx);
  if (!conn) fail(400, "还没有能出图的模型连接：在「工作空间设置 → 模型连接」里给一条连接打开「图像生成」并填出图模型", undefined, { code: "image_gen_unavailable" });
  // 积分闸先过一遍（平台托管时积分用完直接 402，不排一个注定失败的任务）；执行时还会再过
  const { canStart, canStartWithProvider } = await import("../billing/credits.ts");
  if (conn!.managed) await canStart(ctx, { managed: true });
  else await canStartWithProvider(ctx, conn!.provider, conn!.model);
  const { rateLimit } = await import("../cluster/ratelimit.ts");
  const rl = await rateLimit(`image_gen:${ctx.workspaceId}:${ctx.userId}`, RATE_LIMIT.n, RATE_LIMIT.windowMs);
  if (!rl.ok) fail(429, "出图太频繁了，{n} 秒后再试", { n: rl.retryAfter }, { code: "image_gen_rate_limited" });
  const task: ImageGenTask = { id: randomUUID(), status: "running", aspect: body.aspect as ImageAspectInput, items: Array.from({ length: body.count }, () => ({ status: "pending" as const })), startedAt: now() };
  const input: GenerateImagesInput = {
    prompt: body.prompt,
    count: body.count,
    aspect: body.aspect,
    ...(body.reference ? { reference: body.reference as ImageRef } : {}),
    ...(body.products?.length ? { products: body.products as ImageRef[] } : {}),
    ...(body.style ? { style: body.style } : {}),
    ...(body.wireframeKind ? { wireframeKind: body.wireframeKind } : {}),
    ...(body.designSpecId ? { designSpecId: body.designSpecId } : {}),
    ...(body.ownerAssetId ? { ownerAssetId: body.ownerAssetId } : {}),
  };
  const payload: Payload = { userId: ctx.userId, ui, input, task };
  const { ensureJob, schedulerNow } = await import("../engine/scheduler.ts");
  await ensureJob(ctx.workspaceId, IMAGE_GEN_JOB, task.id, schedulerNow(), payload);
  return task;
}

const parsePayload = (raw: string): Payload | null => {
  try {
    const p = JSON.parse(raw) as Payload;
    return p && typeof p === "object" && p.task?.id && Array.isArray(p.task.items) ? p : null;
  } catch {
    return null;
  }
};

/** GET /images/generate/:id：任务状态（只给发起人；running 太久当作中断） */
export async function imageGenState(ctx: Context, taskId: string, ui: Locale): Promise<ImageGenTask> {
  const { getJob } = await import("../engine/scheduler.ts");
  const job = await getJob(ctx.workspaceId, IMAGE_GEN_JOB, taskId);
  const p = job ? parsePayload(job.payload) : null;
  if (!p || p.userId !== ctx.userId) fail(404, "这次出图找不到了（可能已经过期），重新生成就好");
  const t = p!.task;
  if (t.status === "running" && now() - t.startedAt > STUCK_AFTER_MS) {
    const error = translate(ui, msg("出图中断了，请重试"));
    return { ...t, status: t.items.some((i) => i.status === "done") ? "done" : "failed", error, items: t.items.map((i) => (i.status === "pending" ? { status: "failed" as const, error } : i)) };
  }
  return t;
}

/** 出错给人看的一句（按发起人的界面语言） */
function errorText(ui: Locale, e: unknown): string {
  const a = e as { source?: string; params?: Record<string, string | number>; message?: string };
  if (a?.source) return translate(ui, a.source, a.params);
  return translate(ui, msg("出图没成功：{error}"), { error: String(a?.message ?? e).slice(0, 200) });
}

/** 登记定时任务种类 image_gen（server/index.ts 启动时调用；只有 worker 节点认领） */
export async function registerImageGenJob(): Promise<void> {
  const { registerJobKind } = await import("../engine/scheduler.ts");
  const { authorize } = await import("../store");
  registerJobKind(IMAGE_GEN_JOB, {
    timeoutMs: JOB_TIMEOUT_MS,
    async handler(sys, job, o) {
      const p = parsePayload(job.payload);
      // 坏数据、或做完的结果到了保留期：删掉这一行
      if (!p || p.task.status !== "running") return { nextRunAt: null };
      const task = p.task;
      const save = async () => {
        await repo(ScheduledJobs).update({ id: job.id }, { payload: JSON.stringify(p) });
      };
      const finish = () => {
        task.status = task.items.some((i) => i.status === "done") ? "done" : "failed";
        task.finishedAt = now();
        return { nextRunAt: o.now + RESULT_TTL_MS, payload: p };
      };
      // 以发起人的身份做（权限、计量与积分闸都按他）
      const ctx = await authorize(p.userId, sys.workspaceId).catch(() => null);
      if (!ctx) {
        const error = translate(p.ui, msg("发起的人已经没有这个工作空间的权限"));
        task.items = task.items.map((i) => (i.status === "pending" ? { status: "failed", error } : i));
        task.error = error;
        return finish();
      }
      // 重跑（节点挂了换节点）：只为还没出的格出图，已经存好的不再生成
      const pending = task.items.map((it, i) => (it.status === "pending" ? i : -1)).filter((i) => i >= 0);
      if (!pending.length) return finish();
      const budget = AbortSignal.timeout(generateBudgetMs);
      try {
        const { generateImages } = await import("../engine/images-gen.ts");
        await generateImages(
          ctx,
          { ...p.input, count: pending.length },
          {
            signal: AbortSignal.any([o.signal, budget]),
            sourceRef: p.input.ownerAssetId ?? task.id,
            meterKey: `image_gen:${task.id}:${job.attempts}`,
            onImage: async (i, image) => {
              const at = pending[i];
              if (at === undefined) return;
              task.items[at] = { status: "done", image };
              await save();
            },
          },
        );
        const short = task.items.filter((i) => i.status === "pending").length;
        if (short) {
          const error = translate(p.ui, msg("出图服务这次少给了 {n} 张"), { n: short });
          task.items = task.items.map((i) => (i.status === "pending" ? { status: "failed", error } : i));
        }
      } catch (e) {
        // 业务上的失败（没有连接、参考图读不了、服务出错）写进任务，不重试；进程崩溃由心跳过期接手重跑
        log.warn("[images] 出图失败", { err: e instanceof Error ? e.message : String(e), detail: (e as { detail?: string })?.detail });
        // 到了出图自己的总时限（不是停机）：说清楚是超时
        const timedOut = budget.aborted && !o.signal.aborted;
        const error = timedOut ? translate(p.ui, msg("出图超时了，请重试")) : errorText(p.ui, e);
        task.items = task.items.map((i) => (i.status === "pending" ? { status: "failed", error } : i));
        if (!task.items.some((i) => i.status === "done")) {
          task.error = error;
          const code = (e as { code?: string })?.code;
          if (code) task.code = code;
        }
      }
      return finish();
    },
  });
}
