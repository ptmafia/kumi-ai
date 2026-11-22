/**
 * 落地页的区块（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 12；设计 2026-11-22-ptengine-native-design.md §3.1；检查点 CP-4）。
 *
 * - 区块标记：编译时（compile.ts compileSource，导出之前）给顶层区块——<body> 下直接带 data-pt-id 的元素——加 data-pt-block="<块 id>"，块 id 就是它的 data-pt-id，
 *   改版时保持稳定（编辑器只在新建元素时分配 id）。只在成品里，源与编辑器画布不带；成品比原来只多这一个属性。
 * - 区块清单：存版本时（service.ts createVersion）算好，JSON 进对象存储，版本行只记 blocksSha（没有区块为 null）：
 *   { v: 1, blocks: [{ id, name, selector, section }] }。name：元素自己的 data-pt-name > 对应企划段落 > 块里第一个 h1–h3 的文字 > "#序号"；
 *   selector = [data-pt-block="<id>"]（Ptengine 区块配置用的选择器，格式以 PQ-6 答复为准）；section = 对应的企划段落名（做成页面时记在页面设置 plan.sections，
 *   server/plans/handoff.ts；没有为 null）。
 * - 区块配置（后台任务 lp_block_config，键 = 页面 id）：发布、改地址、重新部署（换档案）之后排。页面在绑了档案的客户域名上时，按线上那一版的区块清单
 *   算出要写进档案的区块配置（Ptengine LPO 配置：页面地址 × PC / 手机，每块 { name, selectors }），快照进对象存储，状态记在 landing_page_block_configs。
 *   - 开关 PTENGINE_BLOCK_CONFIG_WRITE 关着（默认）：只计算、存快照（status computed），任何路径都不调 Ptengine。
 *   - 打开：服务端内部写（server/integrations/ptengine/blocks.ts → proxy.ts callInternalGraphql）。以发布的人的身份写——编辑者以上、对档案有 edit（与 Task 6 同一套），
 *     不够 → denied、不写；凭证失效 → reconnect；写成 → written + 审计（Kumi 用户 + 档案 + 地址 + 版本 + 结果）。
 *   - 幂等：版本、档案、地址与配置快照都没变且已写过（或开关关着已算过）就什么都不做；改版再发布整份覆盖（saveLpoConfig 按配置 id 先删后插），不留旧区块。
 *   - 可恢复：状态在库里，任务在 scheduled_jobs（认领 + 心跳），节点崩了别的节点接着跑；Ptengine 暂时不通抛出，按定时任务退避重试。
 *   - 页面不在客户域名上 / 域名没绑档案：删掉状态行（没有要写的区块配置）。
 */
import { randomUUID } from "node:crypto";
import { repo } from "../db/data-source.ts";
import { Assets, Domains, LandingPageBlockConfigs, LandingPages, LandingPageVersions, PtengineProfiles, type LandingPageBlockConfigRow, type LandingPageVersionRow } from "../db/entities.ts";
import { getBlobText, putBlob } from "../blobs/store.ts";
import { ApiError, audit, authorize, now, ROLE_RANK, type Context } from "../store";
import { log } from "../log";

// ── 区块标记与清单（纯函数） ──────────────────────────────────────────────

/** 编译时给一个顶层区块记下的东西：id（= data-pt-id）、元素自己的名字（data-pt-name，导出时会被去掉，所以在导出前取）、第一个标题的文字 */
export type BlockMark = { id: string; label: string | null; heading: string | null };

/** 版本里的一个区块 */
export type PageBlock = { id: string; name: string; selector: string; section: string | null };
export type PageBlockList = { v: 1; blocks: PageBlock[] };

const SKIP_TAGS = new Set(["script", "style", "template", "noscript", "link", "meta"]);
const clip = (s: string | null | undefined, n: number): string | null => {
  const v = (s ?? "").replace(/\s+/g, " ").trim();
  return v ? v.slice(0, n) : null;
};

/** 区块的选择器（Ptengine 区块配置用；块 id 只会是 [a-z][a-z0-9_-]{1,31}，照样转义引号与反斜杠） */
export const blockSelector = (id: string): string => `[data-pt-block="${id.replace(/["\\]/g, "\\$&")}"]`;

/** 顶层区块：<body> 下直接带 data-pt-id 的元素（脚本、样式之类不算） */
export function topBlocks(doc: Document): Element[] {
  const body = doc.body;
  if (!body) return [];
  return Array.from(body.children).filter((el) => !SKIP_TAGS.has(el.localName) && !!el.getAttribute("data-pt-id"));
}

/** 给顶层区块加 data-pt-block（改的是传进来的 doc：compileSource 自己解析的那一份，不是源） */
export function markTopBlocks(doc: Document): BlockMark[] {
  return topBlocks(doc).map((el) => {
    const id = el.getAttribute("data-pt-id")!;
    el.setAttribute("data-pt-block", id);
    return { id, label: clip(el.getAttribute("data-pt-name"), 80), heading: clip(el.querySelector("h1,h2,h3")?.textContent, 60) };
  });
}

/** 企划段落 ↔ 顶层区块（做成页面时按线框各块的顺序对上：线框第 i 块就是页面的第 i 个顶层区块）；数量对不上时不记 */
export function planSectionsOf(doc: Document, names: readonly string[]): { block: string; name: string }[] {
  const ids = topBlocks(doc).map((el) => el.getAttribute("data-pt-id")!);
  if (!ids.length || ids.length !== names.length) return [];
  return ids.map((block, i) => ({ block, name: names[i]! }));
}

/** 编译结果的区块 + 企划段落 → 版本里的区块清单 */
export function blockListOf(marks: readonly BlockMark[], sections: readonly { block: string; name: string }[] = []): PageBlockList {
  const byBlock = new Map(sections.map((s) => [s.block, s.name]));
  return {
    v: 1,
    blocks: marks.map((m, i) => {
      const section = byBlock.get(m.id) ?? null;
      return { id: m.id, name: m.label ?? section ?? m.heading ?? `#${i + 1}`, selector: blockSelector(m.id), section };
    }),
  };
}

/** 存版本时：区块清单进对象存储（没有区块不存） */
export async function storeBlockList(workspaceId: string, list: PageBlockList): Promise<string | null> {
  if (!list.blocks.length) return null;
  return (await putBlob(workspaceId, JSON.stringify(list))).sha;
}

/** 一个版本的区块清单（没有 / 读不到为 null） */
export async function versionBlocks(v: Pick<LandingPageVersionRow, "workspaceId" | "blocksSha">): Promise<PageBlockList | null> {
  if (!v.blocksSha) return null;
  try {
    const raw = JSON.parse(await getBlobText(v.workspaceId, v.blocksSha)) as PageBlockList;
    return raw && raw.v === 1 && Array.isArray(raw.blocks) ? raw : null;
  } catch {
    return null;
  }
}

// ── 区块配置（后台任务 lp_block_config） ─────────────────────────────────

export const BLOCK_CONFIG_JOB = "lp_block_config";

/** 区块配置的状态（landing_page_block_configs.status） */
export type BlockConfigStatus = "computed" | "written" | "denied" | "reconnect" | "failed";

/** 写进 Ptengine 的区块配置（快照存对象存储；与 server/integrations/ptengine/blocks.ts BlockConfigInput 同形，外加档案与版本） */
export type BlockConfigSnapshot = { sid: string; url: string; version: number; name: string; blocks: { name: string; selectors: string[] }[] };

type JobPayload = { by?: string | null; seq?: string };

/**
 * 排一次区块配置（发布 / 改地址 / 重新部署之后；失败只记日志，不影响调用方）。by：以谁的身份写——登录用户（API Key / 系统身份不算，沿用上一次记下的发布人）。
 * payload 每次带一个新序号：任务正在跑时再排，跑完会再跑一次（scheduler rerunDelayMs）。
 */
export async function queueBlockConfig(ctx: Context, pageId: string): Promise<void> {
  try {
    const { ensureJob, getJob, schedulerNow } = await import("../engine/scheduler.ts");
    // 不在客户域名上、也没有要清的状态：没事可做（不在客户域名上的发布不多排一个任务）
    const page = await repo(LandingPages).findOne({ where: { id: pageId, workspaceId: ctx.workspaceId }, select: { id: true, domainId: true } });
    if (!page?.domainId && !(await repo(LandingPageBlockConfigs).exists({ where: { pageId, workspaceId: ctx.workspaceId } }))) return;
    let by: string | null = !ctx.system && !ctx.apiKeyId && ctx.userId ? ctx.userId : null;
    if (!by) {
      const prev = await getJob(ctx.workspaceId, BLOCK_CONFIG_JOB, pageId);
      by = (prev ? parsePayload(prev.payload).by : null) ?? (await repo(LandingPageBlockConfigs).findOne({ where: { pageId, workspaceId: ctx.workspaceId }, select: { pageId: true, requestedBy: true } }))?.requestedBy ?? null;
    }
    await ensureJob(ctx.workspaceId, BLOCK_CONFIG_JOB, pageId, schedulerNow(), { by, seq: randomUUID() } satisfies JobPayload);
  } catch (e) {
    log.warn("[landing-pages] 排区块配置失败", { pageId, err: e instanceof Error ? e.message : String(e) });
  }
}

const parsePayload = (s: string | null | undefined): JobPayload => {
  try {
    const v = JSON.parse(s || "{}") as JobPayload;
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
};

/** 状态行：有就改、没有就插（任务按页面串行；节点崩了被回收重跑时两次写的是同一份结论） */
async function saveState(row: LandingPageBlockConfigRow): Promise<void> {
  await repo(LandingPageBlockConfigs).createQueryBuilder().insert().values(row).orIgnore().execute();
  const { pageId, workspaceId, ...rest } = row;
  await repo(LandingPageBlockConfigs).update({ pageId, workspaceId }, rest);
}

/** Ptengine 那边暂时不通（限流、网关、网络）：抛出让定时任务退避重试 */
const transient = (e: unknown): boolean => (e instanceof ApiError ? e.status === 429 || e.status >= 500 : !(e instanceof Error && e.name === "BlockConfigError"));

/**
 * 跑一次：按页面现在的样子算区块配置，开关开着且需要时写进 Ptengine。返回这次的结论（测试与日志用）。
 */
export async function runBlockConfig(workspaceId: string, pageId: string, payload: string | null | undefined): Promise<{ status: BlockConfigStatus | "none"; wrote: boolean }> {
  const page = await repo(LandingPages).findOne({ where: { id: pageId, workspaceId }, select: { id: true, publishedVersion: true, publishedUrl: true, domainId: true } });
  const dom = page?.publishedVersion && page.domainId && page.publishedUrl ? await repo(Domains).findOne({ where: { id: page.domainId, workspaceId }, select: { id: true, profileAssetId: true } }) : null;
  const prof = dom?.profileAssetId ? await repo(PtengineProfiles).findOne({ where: { id: dom.profileAssetId, workspaceId }, select: { id: true, sid: true, status: true } }) : null;
  if (!page || !prof) {
    await repo(LandingPageBlockConfigs).delete({ pageId, workspaceId });
    return { status: "none", wrote: false };
  }
  const v = await repo(LandingPageVersions).findOne({ where: { pageId, version: page.publishedVersion! }, select: { pageId: true, version: true, workspaceId: true, blocksSha: true } });
  const list = (v ? await versionBlocks(v) : null) ?? { v: 1 as const, blocks: [] };
  const asset = await repo(Assets).findOne({ where: { id: pageId, workspaceId }, select: { id: true, name: true } });
  const snap: BlockConfigSnapshot = { sid: prof.sid, url: page.publishedUrl!, version: page.publishedVersion!, name: (asset?.name ?? "").slice(0, 120), blocks: list.blocks.map((b) => ({ name: b.name, selectors: [b.selector] })) };
  const configSha = (await putBlob(workspaceId, JSON.stringify(snap))).sha;
  const prev = await repo(LandingPageBlockConfigs).findOne({ where: { pageId, workspaceId } });
  const requestedBy = parsePayload(payload).by ?? prev?.requestedBy ?? null;
  const same = !!prev && prev.configSha === configSha && prev.profileAssetId === prof.id;
  const base: LandingPageBlockConfigRow = { pageId, workspaceId, version: snap.version, profileAssetId: prof.id, sid: snap.sid, url: snap.url, configSha, blocks: snap.blocks.length, status: "computed", reason: null, requestedBy, writtenAt: prev?.writtenAt ?? null, updatedAt: now() };
  const { blockConfigWriteEnabled, writeBlockConfig } = await import("../integrations/ptengine/blocks.ts");
  // 开关关着：只计算、存快照，绝不调 Ptengine（CP-4）
  if (!blockConfigWriteEnabled()) {
    if (!(same && prev!.status === "computed")) await saveState(base);
    return { status: "computed", wrote: false };
  }
  if (same && prev!.status === "written") return { status: "written", wrote: false };
  // 以发布的人的身份：编辑者以上、对档案有 edit；不收 API Key / 系统身份（与 Task 6 的登记同一套）
  const denied = async (reason: string) => {
    await saveState({ ...base, status: "denied", reason });
    return { status: "denied" as const, wrote: false };
  };
  if (!requestedBy) return denied("no_user");
  const user = await authorize(requestedBy, workspaceId).catch(() => null);
  if (!user || ROLE_RANK[user.role] < ROLE_RANK.editor) return denied("role");
  const { loadProfile } = await import("../integrations/ptengine/profiles.ts");
  const p = await loadProfile(user, prof.id, "edit").catch(() => null);
  if (!p) return denied("profile_edit");
  if (p.row.status !== "connected" || !p.row.secret) {
    await saveState({ ...base, status: "reconnect", reason: null });
    return { status: "reconnect", wrote: false };
  }
  const detail = { profileAssetId: prof.id, sid: snap.sid, url: snap.url, version: snap.version, blocks: snap.blocks.length };
  try {
    const r = await writeBlockConfig(user, p, { url: snap.url, name: snap.name, blocks: snap.blocks });
    await saveState({ ...base, status: "written", reason: null, writtenAt: now() });
    await audit(user, "landing_page.block_config", pageId, { ...detail, result: "written", configs: r.configs });
    return { status: "written", wrote: true };
  } catch (e) {
    const reconnect = e instanceof ApiError && e.code === "ptengine_reconnect";
    const reason = (e instanceof ApiError ? String(e.code ?? e.status) : e instanceof Error ? ((e as { code?: string }).code ?? e.message) : String(e)).slice(0, 64);
    await saveState({ ...base, status: reconnect ? "reconnect" : "failed", reason: reconnect ? null : reason });
    await audit(user, "landing_page.block_config", pageId, { ...detail, result: reconnect ? "reconnect" : "failed", code: reason });
    if (!reconnect && transient(e)) throw e;
    return { status: reconnect ? "reconnect" : "failed", wrote: false };
  }
}

/** 页面彻底删除时：状态行与任务一起删（server/assets/hooks.ts） */
export async function dropBlockConfig(workspaceId: string, pageId: string): Promise<void> {
  await repo(LandingPageBlockConfigs).delete({ pageId, workspaceId });
  const { removeJob } = await import("../engine/scheduler.ts");
  await removeJob(workspaceId, BLOCK_CONFIG_JOB, pageId);
}

/** 登记任务种类（server/index.ts 启动时调用；worker 节点认领） */
export async function registerBlockConfigJob(): Promise<void> {
  const { registerJobKind } = await import("../engine/scheduler.ts");
  registerJobKind(BLOCK_CONFIG_JOB, {
    timeoutMs: 120_000,
    async handler(ctx, job) {
      await runBlockConfig(ctx.workspaceId, job.key, job.payload);
      return { nextRunAt: null };
    },
  });
}
