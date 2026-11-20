/**
 * 设计规范资产（类型 design_spec，设计 docs/superpowers/specs/2026-11-19-plan-and-assets-design.md §4）：
 * 读、新建（官网解析 / 品牌手册解析 / 空白手填）、保存（乐观锁：资产版本号）、回到某一版（= 用旧内容再存一版，通用版本机制）、
 * 重新解析（后台任务，server/design-spec/parse.ts）、工作空间最近的一套（新建落地页不选时用它）、用在哪。
 *
 * 状态（明细表 asset_design_specs.status）：draft（手填还没存过内容）/ generating（解析中：这一条锁住不能改，别的照常）/
 * generated（有内容）/ failed（解析失败：原因在 error；之前有内容的照常能看能改）。状态变化只改明细行与资产摘要，不存版本；
 * 内容变化（保存、解析完成、回到某一版）一律走 updateAsset：先存修改前的快照（版本号 +1），乐观锁按版本号比对。
 */
import { randomUUID } from "node:crypto";
import { repo } from "../db/data-source.ts";
import { Assets, LandingPages, ScheduledJobs } from "../db/entities.ts";
import { fail, now, requireEdit, type Context } from "../store";
import { log } from "../log";
import { msg, translate, type Locale } from "../../shared/i18n/index.ts";
import { createAsset, getAsset, listAssets, updateAsset, assetVersion, type LoadedAsset } from "../assets/repo.ts";
import { DESIGN_SPEC_STATUS, hasContent, normalizeSpec, specErrors, emptySpec, type DesignSpecFields, type DesignSpecOption, type DesignSpecRecord, type DesignSpecSource, type DesignSpecStatus } from "../../shared/design-spec/schema.ts";
import { detailOf, PARSE_JOB, PARSE_TIMEOUT_MS, parseErrorText, runParse, writeStatus } from "./parse.ts";

/** 按调用人本人的权限（去掉运行内部的 trusted / system） */
const asUser = (ctx: Context): Context => ({ ...ctx, trusted: false, system: false });
/** 标成解析中但任务已经不在了（不该发生：处理函数出错也会写失败）多久之后当作中断 */
const ORPHAN_AFTER_MS = 30_000;
/** 解析中超过这么久一律当作中断（一次最长 PARSE_TIMEOUT_MS，节点挂了等心跳过期约 3 分钟换节点重跑，再留 1 分钟余量） */
const STUCK_AFTER_MS = PARSE_TIMEOUT_MS + 4 * 60_000;

const statusOf = (v: unknown): DesignSpecStatus => (DESIGN_SPEC_STATUS.includes(v as DesignSpecStatus) ? (v as DesignSpecStatus) : "draft");

/** 读一条规范（要的权限不够 403，不存在 / 不是设计规范 404） */
export async function loadSpec(ctx: Context, id: string, need: "view" | "edit" = "view"): Promise<LoadedAsset> {
  return getAsset(asUser(ctx), id, { need, kinds: ["design_spec"] });
}

/** 资产的明细（data）→ 规范字段（去掉状态、出错原因、说明这些不是规范的键） */
export function fieldsOf(a: Pick<LoadedAsset, "data">): DesignSpecFields {
  const { status: _s, error: _e, description: _d, ...rest } = (a.data ?? {}) as Record<string, unknown>;
  return normalizeSpec(rest);
}

/**
 * 现在的状态：标成解析中、但任务已经不在（超过 30 秒）或超过最长时限的，当作中断（失败）——读的时候顺手写回失败，
 * 让界面给「重新解析 / 删除」，不一直转。
 */
async function liveStatus(a: LoadedAsset, ui: Locale): Promise<{ status: DesignSpecStatus; error: string | null }> {
  const d = a.locatorId ? await detailOf(a.locatorId) : null;
  const status = statusOf(d?.status ?? a.data?.status);
  const error = (d?.error ?? a.data?.error ?? null) as string | null;
  if (status !== "generating" || !d) return { status, error };
  const age = now() - Number(d.updatedAt);
  if (age < ORPHAN_AFTER_MS) return { status, error };
  const stuck = age > STUCK_AFTER_MS;
  const job = stuck ? null : await repo(ScheduledJobs).findOne({ where: { workspaceId: a.workspaceId, kind: PARSE_JOB, key: a.id }, select: { id: true } });
  if (job) return { status, error };
  const why = translate(ui, msg("解析中断了，请重新解析"));
  await writeStatus(a.workspaceId, a.id, "failed", why, { onlyIf: "generating" }).catch(() => undefined);
  return { status: "failed", error: why };
}

/** 图片资产现在的地址（Logo）；不是图片或已删除 null */
async function logoUrlOf(workspaceId: string, imageId: string | undefined): Promise<string | null> {
  if (!imageId) return null;
  const { imageAssetUrl } = await import("../landing-pages/seo.ts");
  return imageAssetUrl(workspaceId, imageId).catch(() => null);
}

/** 记着这套规范的落地页（只列调用人看得到的，另报看不到的数目） */
async function usageOf(ctx: Context, specId: string): Promise<{ usedBy: DesignSpecRecord["usedBy"]; usedByHidden: number }> {
  const rows = await repo(LandingPages)
    .createQueryBuilder("p")
    .select(["p.id"])
    .where(`p."workspaceId" = :ws AND p.settings LIKE :q`, { ws: ctx.workspaceId, q: `%"designSpecId":"${specId}"%` })
    .getMany();
  if (!rows.length) return { usedBy: [], usedByHidden: 0 };
  const visible = await listAssets(asUser(ctx), { kinds: ["landing_page"], ids: rows.map((r) => r.id) }).catch(() => []);
  const usedBy = visible.map((a) => ({ id: a.id, name: a.name, kind: "landing_page" as const }));
  return { usedBy, usedByHidden: rows.length - usedBy.length };
}

/** 一条规范的完整读法（GET /api/design-specs/:id） */
export async function getSpec(ctx: Context, id: string, ui: Locale = "zh"): Promise<DesignSpecRecord> {
  const a = await loadSpec(ctx, id);
  const fields = fieldsOf(a);
  const live = await liveStatus(a, ui);
  return {
    ...fields,
    id: a.id,
    name: a.name,
    status: live.status,
    error: live.error,
    version: Number(a.version) || 0,
    logoUrl: await logoUrlOf(a.workspaceId, fields.logoImageAssetId),
    permission: a.permission === "manage" ? "manage" : a.permission === "edit" ? "edit" : "view",
    updatedAt: Number(a.updatedAt),
    ...(await usageOf(ctx, a.id)),
  };
}

/** 选择器 / 列表用：调用人看得到的规范（最近改过的在前） */
export async function listSpecs(ctx: Context): Promise<DesignSpecOption[]> {
  const rows = await listAssets(asUser(ctx), { kinds: ["design_spec"] });
  return rows.map((r) => {
    const s = (r.summary ?? {}) as Record<string, unknown>;
    return {
      id: r.id,
      name: r.name,
      brandName: typeof s.brandName === "string" ? s.brandName : "",
      status: statusOf(s.status),
      colors: Array.isArray(s.colors) ? (s.colors as unknown[]).filter((c): c is string => typeof c === "string") : [],
      version: Number(r.version) || 0,
      updatedAt: Number(r.updatedAt),
    };
  });
}

/** 能套用的（有内容、不在解析中、没失败到没有内容）：选择器里只列这些 */
export const usableOption = (o: DesignSpecOption): boolean => (o.status === "generated" || o.status === "failed") && (!!o.brandName || o.colors.length > 0);

/** 工作空间里调用人看得到、最近改过的一套能用的规范（新建落地页不选时用它）；没有 null */
export async function latestSpecId(ctx: Context): Promise<string | null> {
  return (await listSpecs(ctx)).find(usableOption)?.id ?? null;
}

/** 规范的内容（套用、给 AI 读）：要能看；没有内容 / 解析中报错 */
export async function specForUse(ctx: Context, id: string): Promise<{ id: string; name: string; version: number; fields: DesignSpecFields }> {
  const a = await loadSpec(ctx, id);
  const fields = fieldsOf(a);
  const st = statusOf(a.data?.status);
  if (st === "generating") fail(409, "这套设计规范正在解析，解析完再用", undefined, { code: "spec_parsing" });
  if (!hasContent(fields)) fail(400, "这套设计规范还没有内容", undefined, { code: "spec_empty" });
  return { id: a.id, name: a.name, version: Number(a.version) || 0, fields };
}

// ── 新建 ──────────────────────────────────────────────────────────────

export type CreateInput = { name?: string; parentId?: string | null } & ({ mode: "blank" } | { mode: "url"; url: string } | { mode: "file"; fileName: string; text?: string; imageAssetIds: string[] });

const hostOf = (u: string) => {
  try {
    return new URL(u).hostname.replace(/^www\./, "");
  } catch {
    return u;
  }
};

/** 网址补协议、校验（只收 http / https、不带用户名密码） */
export function normalizeSiteUrl(raw: string): string {
  const t = raw.trim();
  const withScheme = /^https?:\/\//i.test(t) ? t : `https://${t}`;
  let u: URL;
  try {
    u = new URL(withScheme);
  } catch {
    fail(400, "请输入有效的网址", undefined, { code: "spec_bad_url" });
  }
  if (!/^https?:$/.test(u!.protocol) || u!.username || u!.password || !u!.hostname.includes(".")) fail(400, "请输入有效的网址", undefined, { code: "spec_bad_url" });
  return u!.toString();
}

/** 新建时自动起的名字（没给名字时）：网址的主机名、文件名去扩展名、「未命名设计规范」 */
function autoNames(source: DesignSpecSource, ui: Locale): string[] {
  return [source.kind === "url" ? hostOf(source.url) : source.name.replace(/\.[a-z0-9]+$/i, ""), translate(ui, msg("未命名设计规范"))];
}

/** 新建：空白（草稿，进编辑）、官网解析、品牌手册解析（后两种立即进解析中、建后台任务） */
export async function createSpec(ctx: Context, input: CreateInput, ui: Locale): Promise<DesignSpecRecord> {
  requireEdit(ctx);
  let source: DesignSpecSource | null = null;
  if (input.mode === "url") source = { kind: "url", url: normalizeSiteUrl(input.url) };
  if (input.mode === "file") {
    // 手册的图片要是调用人自己看得到的图片资产
    for (const imgId of input.imageAssetIds) {
      const img = await getAsset(asUser(ctx), imgId, { kinds: ["file"], withData: true });
      if (!String(img.data?.mimeType ?? "").startsWith("image/")) fail(400, "品牌手册的页面图要是图片", undefined, { code: "spec_bad_file" });
    }
    const text = (input.text ?? "").trim().slice(0, 60_000);
    if (!text && !input.imageAssetIds.length) fail(400, "这份文件里没有能读的文字或图片", undefined, { code: "spec_empty_file" });
    // 抽出的文字存对象存储（重新解析还要用），规范里只记 sha
    const { putBlob } = await import("../blobs/store.ts");
    const textSha = text ? (await putBlob(ctx.workspaceId, text)).sha : undefined;
    source = { kind: "file", name: input.fileName.slice(0, 200), ...(textSha ? { textSha } : {}), imageAssetIds: input.imageAssetIds.slice(0, 6) };
  }
  const name = (input.name ?? "").trim().slice(0, 120) || (source?.kind === "url" ? hostOf(source.url) : source?.kind === "file" ? source.name.replace(/\.[a-z0-9]+$/i, "") : "") || translate(ui, msg("未命名设计规范"));
  const data = { ...emptySpec(), ...(source ? { source, ...(source.kind === "url" ? { sourceUrl: source.url } : {}) } : {}), status: source ? "generating" : "draft", error: null };
  const a = await createAsset(asUser(ctx), "design_spec", name, data, { parentId: input.parentId ?? null });
  if (source) await enqueueParse(ctx, a.id, source, ui);
  return getSpec(ctx, a.id, ui);
}

// ── 保存 / 回到某一版 ───────────────────────────────────────────────────

/** 校验不过时的说明（按界面语言） */
function errorsText(ui: Locale, errs: string[]): string {
  const map: Record<string, string> = {
    name_required: translate(ui, msg("名称不能为空")),
    brand_required: translate(ui, msg("品牌名不能为空")),
    allocation: translate(ui, msg("色彩占比合计要正好是 100%")),
  };
  return errs.map((e) => map[e] ?? e).join(translate(ui, msg("list-sep::、")));
}

/**
 * 保存（编辑态「保存」、回到某一版）：归一 → 校验（名称 / 品牌名必填、占比合计 100）→ 解析中不让存 → 乐观锁（版本号）→ updateAsset（存一版）。
 * 解析来源与时间保留；手动保存后解析说明清掉、状态是 generated。Logo 换了的话核对调用人看得到这张图，并登记引用（看得到规范的人就看得到 Logo）。
 */
export async function saveSpec(ctx: Context, id: string, input: { name: string; data: unknown; expectedVersion: number }, ui: Locale): Promise<DesignSpecRecord> {
  requireEdit(ctx);
  const cur = await loadSpec(ctx, id, "edit");
  const live = await liveStatus(cur, ui);
  if (live.status === "generating") fail(409, "这套设计规范正在解析，解析完再改", undefined, { code: "spec_parsing" });
  const next = normalizeSpec(input.data);
  const name = input.name.trim().slice(0, 120);
  const errs = specErrors(next, name);
  if (errs.length) fail(400, "没有保存：{reasons}", { reasons: errorsText(ui, errs) }, { code: "invalid_spec", details: { errors: errs } });
  const before = fieldsOf(cur);
  if (next.logoImageAssetId && next.logoImageAssetId !== before.logoImageAssetId) {
    const img = await getAsset(asUser(ctx), next.logoImageAssetId, { kinds: ["file"], withData: true }).catch(() => null);
    if (!img || !String(img.data?.mimeType ?? "").startsWith("image/")) fail(400, "Logo 要选一张你看得到的图片", undefined, { code: "spec_bad_logo" });
  }
  const data: DesignSpecFields = { ...next, ...(before.source ? { source: before.source } : {}), ...(before.sourceUrl && !next.sourceUrl ? { sourceUrl: before.sourceUrl } : {}), ...(before.parsedAt ? { parsedAt: before.parsedAt } : {}) };
  delete data.parseNote;
  await updateAsset(asUser(ctx), id, { name, data: { ...data, status: "generated", error: null } }, { expectVersion: input.expectedVersion });
  await syncLogoRef(ctx, id, data.logoImageAssetId);
  return getSpec(ctx, id, ui);
}

/** Logo 的引用登记（看得到规范的人就看得到 Logo；server/images/service.ts 的引用规则） */
async function syncLogoRef(ctx: Context, specId: string, logoId: string | undefined): Promise<void> {
  try {
    const { syncReferences } = await import("../images/service.ts");
    const url = await logoUrlOf(ctx.workspaceId, logoId);
    await syncReferences(asUser(ctx), specId, url ?? "");
  } catch (e) {
    log.warn("[design-spec] Logo 引用登记失败", { err: e instanceof Error ? e.message : String(e) });
  }
}

/** 回到第 N 版：用那一版的内容再存一版（现在的内容也留成一版）；名称不变 */
export async function restoreSpec(ctx: Context, id: string, version: number, expectedVersion: number, ui: Locale): Promise<DesignSpecRecord> {
  requireEdit(ctx);
  const cur = await loadSpec(ctx, id, "edit");
  const target = await assetVersion(asUser(ctx), id, version);
  const { status: _s, error: _e, description: _d, ...fields } = (target.data ?? {}) as Record<string, unknown>;
  return saveSpec(ctx, id, { name: cur.name, data: fields, expectedVersion }, ui);
}

// ── 解析（后台任务） ───────────────────────────────────────────────────

type JobPayload = { taskId: string; userId: string; ui: Locale; source: DesignSpecSource };

async function enqueueParse(ctx: Context, id: string, source: DesignSpecSource, ui: Locale): Promise<void> {
  const { ensureJob } = await import("../engine/scheduler.ts");
  const payload: JobPayload = { taskId: randomUUID(), userId: ctx.userId, ui, source };
  await ensureJob(ctx.workspaceId, PARSE_JOB, id, now(), payload);
}

/**
 * 重新解析（「重新解析」「用官网更新」）：不给来源就用上次的（官网地址或手册）。解析中只锁这一条：已经在解析的报 409；
 * 状态改成 generating 是条件更新（并发点两下只有一个成功）。
 */
export async function startParse(ctx: Context, id: string, input: { url?: string }, ui: Locale): Promise<DesignSpecRecord> {
  requireEdit(ctx);
  const a = await loadSpec(ctx, id, "edit");
  const live = await liveStatus(a, ui);
  if (live.status === "generating") fail(409, "这套设计规范正在解析", undefined, { code: "spec_parsing" });
  const f = fieldsOf(a);
  const source: DesignSpecSource | null = input.url ? { kind: "url", url: normalizeSiteUrl(input.url) } : (f.source ?? (f.sourceUrl ? { kind: "url", url: f.sourceUrl } : null));
  if (!source) fail(400, "这套设计规范没有可以重新解析的来源：输入官网地址再解析", undefined, { code: "spec_no_source" });
  const ok = await writeStatus(a.workspaceId, a.id, "generating", null, { onlyIf: live.status });
  if (!ok) fail(409, "这套设计规范正在解析", undefined, { code: "spec_parsing" });
  await enqueueParse(ctx, a.id, source!, ui);
  return getSpec(ctx, id, ui);
}

/** 登记定时任务种类 design_spec_parse（server/index.ts 启动时调用；只有 worker 节点认领） */
export async function registerDesignSpecParseJob(): Promise<void> {
  const { registerJobKind } = await import("../engine/scheduler.ts");
  const { authorize } = await import("../store");
  registerJobKind(PARSE_JOB, {
    timeoutMs: PARSE_TIMEOUT_MS,
    async handler(sys, job, o) {
      let p: JobPayload | null = null;
      try {
        p = JSON.parse(job.payload) as JobPayload;
      } catch {
        /* 坏数据：丢掉 */
      }
      const id = job.key;
      if (!p?.source || !p.userId) return { nextRunAt: null };
      const ui: Locale = p.ui === "en" || p.ui === "ja" ? p.ui : "zh";
      // 规范不在了（删了 / 进了回收站）或已经不在解析中（被别处改了状态）：什么也不做
      const row = await repo(Assets).findOne({ where: { id, workspaceId: sys.workspaceId }, select: { id: true, locatorId: true, deletedAt: true } });
      const d = row?.locatorId && !row.deletedAt ? await detailOf(row.locatorId) : null;
      if (!d || d.status !== "generating") return { nextRunAt: null };
      // 以发起人的身份做（权限、计量与积分都按他）
      const ctx = await authorize(p.userId, sys.workspaceId).catch(() => null);
      if (!ctx) {
        await writeStatus(sys.workspaceId, id, "failed", translate(ui, msg("发起的人已经没有这个工作空间的权限")), { onlyIf: "generating" });
        return { nextRunAt: null };
      }
      try {
        const out = await runParse(ctx, id, p.source, ui, o.signal);
        // 解析期间被删了或状态被改了：不写
        const still = await detailOf(row!.locatorId!);
        if (still?.status !== "generating") return { nextRunAt: null };
        // 名称还是新建时自动起的（网址的主机名 / 文件名）：解析出品牌名后改成品牌名，资产库与选择器里一眼认得出
        const cur = await repo(Assets).findOne({ where: { id, workspaceId: sys.workspaceId }, select: { id: true, name: true } });
        const rename = cur && out.fields.brandName && autoNames(p.source, ui).includes(cur.name) ? { name: out.fields.brandName.slice(0, 120) } : {};
        await updateAsset(asUser(ctx), id, { ...rename, data: { ...out.fields, status: "generated", error: null } });
        await syncLogoRef(ctx, id, out.fields.logoImageAssetId);
      } catch (e) {
        // 业务上的失败（打不开网址、没解析到样式、没有模型、模型回的东西不对）写进状态，不重试；进程崩溃由定时任务的心跳过期接手重跑
        log.warn("[design-spec] 解析失败", { id, err: e instanceof Error ? e.message : String(e) });
        await writeStatus(sys.workspaceId, id, "failed", parseErrorText(ui, e), { onlyIf: "generating" }).catch(() => undefined);
      }
      return { nextRunAt: null };
    },
  });
}

/** 一批规范的现状（落地页记着的那套：名字、版本、状态），看不到的不返回 */
export async function specSummaries(ctx: Context, ids: string[]): Promise<Map<string, DesignSpecOption>> {
  if (!ids.length) return new Map();
  const all = await listSpecs(ctx);
  const want = new Set(ids);
  return new Map(all.filter((o) => want.has(o.id)).map((o) => [o.id, o]));
}

