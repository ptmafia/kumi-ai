/**
 * 代码继承（设计 docs/superpowers/specs/2026-11-19-plan-and-assets-design.md §7「代码继承」、§10-4；模型与渲染在 shared/landing-pages/code.ts）。
 *
 * 存在哪（设计 §1「文件夹代码」一行，不新增表）：
 * - 文件夹：标签列表整份是一个 JSON，按内容哈希存进对象存储（server/blobs），文件夹资产的 summary.code 只记 { sha, size, n }
 *   （summary 会随资产列表下发给所有能看到目录的人，不能把整段代码塞进去）；回收按 server/engine/retention.ts 里的引用算。
 * - 页面：settings.code = { snippets, disabledInherited }（落地页 settings 本来就是明细格，小于 64KB 的上限）。
 *
 * 权限与确认（§10-4）：改文件夹代码要对文件夹有编辑权且工作空间角色 ≥ 编辑者；会影响到别人已发布的页面时，没带 confirmed 就 409 folder_code_confirm
 * 并列出受影响的页面（看不到的只给个数，不露名字）；每次保存写审计。整份覆盖、按 baseSha 乐观锁（别处改过 409 folder_code_stale，带回现在的列表）。
 *
 * 即时生效（不用重新发布、不出新版本）：
 * - Kumi 托管页在出页时注入（hosting.ts 调 effectiveCodeFor），改完经跨节点失效通道清掉这些页面的缓存；
 * - 发布在边缘的页面用已发布版本重新部署（publish.ts redeployLive）：文件夹按后台任务（scheduled_jobs，种类 lp_code_redeploy，键 = 子树根），
 *   每次最多 REDEPLOY_BATCH 页，结果按 全部 / 部分 / 截断（给「继续」）/ 失败 存在任务行里，可以离开再回来看；页面自己的代码只动一页，当场重新部署。
 * - 页面或目录挪了位置（继承链变了）：同样清托管缓存、排一次子树的重新部署（onSubtreeMoved）。
 */
import { createHash } from "node:crypto";
import { In, IsNull } from "typeorm";
import { JSDOM } from "jsdom";
import { repo } from "../db/data-source.ts";
import { AssetPaths, Assets, LandingPages, PtengineProfiles, ScheduledJobs, Users, type LandingPageRow } from "../db/entities.ts";
import { audit, fail, now, requireEdit, type Context } from "../store";
import { log } from "../log";
import { getBlobText, putBlob } from "../blobs/store.ts";
import { getAsset } from "../assets/repo.ts";
import { atLeast, permissionsOf } from "../assets/acl.ts";
import { subtree } from "../assets/paths.ts";
import { msg, translate, type Locale } from "../../shared/i18n/index.ts";
import {
  HEAD_PROBE_TOKEN,
  REDEPLOY_BATCH,
  checkSnippets,
  headProbeHtml,
  mergeCode,
  readPageCode,
  readSnippets,
  renderCode,
  sameSnippet,
  type CodeParts,
  type CodeSnippet,
  type InheritedSnippet,
  type PageCode,
  type RedeployState,
  type SnippetProblem,
} from "../../shared/landing-pages/code.ts";
import type { FolderCodeView, PageCodeView, AffectedPages } from "../../shared/landing-pages/api.ts";

const asUser = (ctx: Context): Context => ({ ...ctx, trusted: false });
export const REDEPLOY_JOB = "lp_code_redeploy";
/** 做完的结果在任务行里留多久（离开再回来能看到） */
const RESULT_TTL_MS = 7 * 86_400_000;
const JOB_TIMEOUT_MS = 20 * 60_000;
/** 每次最多处理多少页（REDEPLOY_BATCH = 200；测试换小的，不用建 200 个页面） */
let batchSize = REDEPLOY_BATCH;
/** 一趟最多跑多久（留出余量给任务超时 JOB_TIMEOUT_MS）：到了就收手、马上接着跑，批次进度记在 payload 里 */
let timeBudgetMs = JOB_TIMEOUT_MS * 0.75;
export function _setRedeployBatchForTests(n: number | null, budgetMs?: number): void {
  batchSize = n ?? REDEPLOY_BATCH;
  timeBudgetMs = budgetMs ?? JOB_TIMEOUT_MS * 0.75;
}

// ── head 合法性（服务端判定：jsdom / parse5，与发布管线同一套 HTML 解析规范） ──

/** head 位置的代码会不会把 head 提前闭合：哨兵注释还在不在 head 的直接子节点里（只看一层，不序列化，深嵌套也不递归） */
export function headCloses(code: string): boolean {
  if (!code || !code.trim()) return false;
  try {
    const doc = new JSDOM(headProbeHtml(code)).window.document;
    for (const n of Array.from(doc.head?.childNodes ?? [])) if (n.nodeType === 8 && (n as Comment).data === HEAD_PROBE_TOKEN) return false;
    return true;
  } catch {
    return false;
  }
}

// ── 文件夹上的代码 ─────────────────────────────────────────────────────

type FolderRef = { sha: string; size: number; n: number };
const refOf = (summary: string | null | undefined): FolderRef | null => {
  try {
    const c = (JSON.parse(summary || "{}") as { code?: Partial<FolderRef> }).code;
    return c && typeof c.sha === "string" && /^[a-f0-9]{64}$/.test(c.sha) ? { sha: c.sha, size: Number(c.size) || 0, n: Number(c.n) || 0 } : null;
  } catch {
    return null;
  }
};

/** 文件夹 summary 里指向对象存储的代码 sha（回收用） */
export const folderCodeSha = (summary: string | null | undefined): string | null => refOf(summary)?.sha ?? null;

async function snippetsAt(workspaceId: string, ref: FolderRef | null): Promise<CodeSnippet[]> {
  if (!ref) return [];
  try {
    return readSnippets(JSON.parse(await getBlobText(workspaceId, ref.sha)));
  } catch (e) {
    // 存储里丢了（不该发生）：当作没有代码，记日志（不让托管页 500）
    log.warn("[landing-pages] 文件夹代码读不出来", { sha: ref.sha, err: e instanceof Error ? e.message : String(e) });
    return [];
  }
}

const problemFail = (p: SnippetProblem): never => {
  const name = p.name.trim();
  const which = { name: name || "—" };
  switch (p.rule) {
    case "too_many":
      return fail(400, "代码标签最多 {n} 条", { n: 30 }, { code: "code_invalid", details: p });
    case "too_large":
      return fail(400, "代码合计不能超过 64KB", undefined, { code: "code_invalid", details: p });
    case "gtm_invalid":
      return fail(400, "「{name}」的 GTM 容器 ID 格式不对（应为 GTM- 开头，后面是大写字母和数字）", which, { code: "code_invalid", details: p });
    case "code_required":
      return fail(400, "「{name}」还没有填代码", which, { code: "code_invalid", details: p });
    case "head_unsafe":
      return fail(400, "「{name}」放在 head 里会把 head 提前结束（head 里只能放 script、style、meta、link 这类标签），换到 body 开头或结尾", which, { code: "code_invalid", details: p });
    case "managed":
      return fail(400, "由系统管理的代码标签不能手动添加或修改", undefined, { code: "code_invalid", details: p });
    default:
      return fail(400, "代码标签的格式不对", undefined, { code: "code_invalid", details: p });
  }
};

async function loadFolder(ctx: Context, folderId: string, need: "view" | "edit") {
  const a = await getAsset(asUser(ctx), String(folderId ?? ""), { need, kinds: ["folder"], withData: false });
  if (need === "edit") requireEdit(ctx);
  const row = await repo(Assets).findOne({ where: { id: a.id, workspaceId: ctx.workspaceId }, select: { id: true, name: true, summary: true } });
  if (!row) fail(404, "找不到资产，或资产不属于当前工作空间");
  return { asset: a, row: row! };
}

/** 子树里已发布的落地页（资产没进回收站）：受影响的页面、要清托管缓存 / 重新部署的页面都从这里来 */
/** 重新部署的范围：子树（目录 / 挪动的资产，按目录结构）或客户域名（按 landing_pages.domainId，server/domains 改所属档案后） */
type RedeployScope = "subtree" | "domain";

async function publishedIn(workspaceId: string, rootId: string, scope: RedeployScope): Promise<{ id: string; name: string; ownerId: string; host: string; slug: string }[]> {
  // 范围由调用方显式给（不按 id 前缀猜：域名资产被拖进 / 出目录时走子树语义，子树里没有页面）
  const ids = scope === "domain"
    ? (await repo(LandingPages).find({ where: { workspaceId, domainId: rootId }, select: { id: true } })).map((r) => r.id)
    : (await subtree(rootId)).map((n) => n.assetId);
  const out: { id: string; name: string; ownerId: string; host: string; slug: string }[] = [];
  for (let i = 0; i < ids.length; i += 500) {
    const chunk = ids.slice(i, i + 500);
    const rows = await repo(LandingPages).find({ where: { workspaceId, id: In(chunk) }, select: { id: true, publishedVersion: true, host: true, slug: true } });
    const live = rows.filter((r) => r.publishedVersion);
    if (!live.length) continue;
    const assets = new Map((await repo(Assets).find({ where: { workspaceId, id: In(live.map((r) => r.id)), deletedAt: IsNull() }, select: { id: true, name: true, ownerId: true } })).map((a) => [a.id, a]));
    for (const r of live) {
      const a = assets.get(r.id);
      if (a) out.push({ id: r.id, name: a.name, ownerId: a.ownerId, host: r.host, slug: r.slug });
    }
  }
  return out.sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
}

/** 受影响的已发布页面：总数、托管 / 边缘各多少、别人的（看得到的给名字，看不到的只给个数） */
async function affectedOf(ctx: Context, folderId: string): Promise<AffectedPages> {
  const pages = await publishedIn(ctx.workspaceId, folderId, "subtree");
  const others = pages.filter((p) => p.ownerId !== ctx.userId);
  const rows = others.length ? await repo(Assets).find({ where: { workspaceId: ctx.workspaceId, id: In(others.map((p) => p.id)) } }) : [];
  const perms = await permissionsOf(asUser(ctx), rows);
  const owners = new Map(others.length ? (await repo(Users).find({ where: { id: In([...new Set(others.map((p) => p.ownerId))]) }, select: { id: true, name: true } })).map((u) => [u.id, u.name]) : []);
  const visible = others.filter((p) => (perms.get(p.id) ?? "none") !== "none");
  return {
    total: pages.length,
    hosted: pages.filter((p) => p.host !== "edge").length,
    edge: pages.filter((p) => p.host === "edge").length,
    others: visible.slice(0, 50).map((p) => ({ id: p.id, name: p.name, ownerName: owners.get(p.ownerId) ?? "" })),
    othersMore: Math.max(0, visible.length - 50),
    othersHidden: others.length - visible.length,
  };
}

export async function folderCodeView(ctx: Context, folderId: string): Promise<FolderCodeView> {
  const { asset, row } = await loadFolder(ctx, folderId, "view");
  const ref = refOf(row.summary);
  const canEdit = atLeast(asset.permission, "edit") && (ctx.role === "owner" || ctx.role === "editor");
  return {
    folder: { id: row.id, name: row.name },
    snippets: await snippetsAt(ctx.workspaceId, ref),
    sha: ref?.sha ?? "",
    canEdit,
    affected: await affectedOf(ctx, row.id),
    redeploy: await redeployState(ctx.workspaceId, row.id, ctx),
  };
}

/**
 * 保存文件夹上的代码（整份覆盖）。baseSha：读到的那份（没有代码时 ""）；confirmed：用户已在确认框里看过受影响的别人的页面。
 * 返回保存后的视图（含刚排上的重新部署状态）与托管页数。
 */
export async function saveFolderCode(ctx: Context, folderId: string, body: { snippets: unknown; baseSha: string; confirmed?: boolean }, ui: Locale): Promise<FolderCodeView & { changed: boolean }> {
  const { row } = await loadFolder(ctx, folderId, "edit");
  const ref = refOf(row.summary);
  const stored = await snippetsAt(ctx.workspaceId, ref);
  if ((ref?.sha ?? "") !== body.baseSha) fail(409, "这个文件夹的代码在别处改过了，已经换成最新的，请再操作一次", undefined, { code: "folder_code_stale", details: { sha: ref?.sha ?? "", snippets: stored } });
  const r = checkSnippets(body.snippets, stored, headCloses);
  if (!r.ok) problemFail(r.problem);
  const next = (r as { snippets: CodeSnippet[] }).snippets;
  const changed = next.length !== stored.length || next.some((s, i) => !sameSnippet(s, stored[i]!));
  if (!changed) return { ...(await folderCodeView(ctx, row.id)), changed: false };
  const affected = await affectedOf(ctx, row.id);
  // §10-4：会影响别人已发布的页面时先确认（看不到的别人的页面也算，只是不露名字）
  if (!body.confirmed && (affected.others.length || affected.othersMore || affected.othersHidden))
    fail(409, "这次保存会立即改动别人已发布的页面，请先确认", undefined, { code: "folder_code_confirm", details: { affected } });
  let summary: Record<string, unknown> = {};
  try {
    summary = JSON.parse(row.summary || "{}") as Record<string, unknown>;
  } catch {
    /* 坏的 summary：重写 */
  }
  if (next.length) {
    const blob = await putBlob(ctx.workspaceId, JSON.stringify(next));
    summary = { ...summary, code: { sha: blob.sha, size: blob.size, n: next.length } };
  } else delete summary.code;
  // 条件更新：按读到的那一格整串比对（并发的另一笔先到了 → 409，前端换成最新的再来）
  const w = await repo(Assets)
    .createQueryBuilder()
    .update()
    .set({ summary: JSON.stringify(summary), updatedAt: now(), updatedBy: ctx.userId || "system" })
    .where(`id = :id AND "workspaceId" = :ws AND summary = :old`, { id: row.id, ws: ctx.workspaceId, old: row.summary })
    .execute();
  if (!w.affected) {
    const fresh = await repo(Assets).findOne({ where: { id: row.id }, select: { id: true, summary: true } });
    const fr = refOf(fresh?.summary);
    fail(409, "这个文件夹的代码在别处改过了，已经换成最新的，请再操作一次", undefined, { code: "folder_code_stale", details: { sha: fr?.sha ?? "", snippets: await snippetsAt(ctx.workspaceId, fr) } });
  }
  await audit(ctx, "landing_page.folder_code", row.id, {
    count: next.length,
    gtm: next.filter((s) => s.type === "gtm").map((s) => s.containerId),
    custom: next.filter((s) => s.type === "custom").length,
    affected: affected.total,
    others: affected.others.length + affected.othersMore + affected.othersHidden,
  });
  await applyToSubtree(ctx, row.id, ui, "subtree");
  return { ...(await folderCodeView(ctx, row.id)), changed: true };
}

// ── 页面上的代码 ───────────────────────────────────────────────────────

/**
 * 从根到叶的各级文件夹（没进回收站的、有代码的）。给了 viewer 时按他的权限处理看不到的上级文件夹：
 * hidden = "redact"（编辑器列表、module_read）：不给文件夹名，标签只留 id、类型、位置、启用（名字、代码、容器 ID 都不给），标 hidden；
 * hidden = "drop"（导出给没有编辑权的人）：整个去掉。不给 viewer（出页、发布）= 完整。
 */
async function chainOf(workspaceId: string, pageId: string, viewer?: Context, hidden: "redact" | "drop" = "redact"): Promise<{ folderId: string; folderName: string | null; snippets: CodeSnippet[] }[]> {
  const up = (await repo(AssetPaths).find({ where: { assetId: pageId }, select: { ancestorId: true, depth: true } })).filter((r) => r.depth > 0).sort((a, b) => b.depth - a.depth);
  if (!up.length) return [];
  const folders = new Map((await repo(Assets).find({ where: { workspaceId, id: In(up.map((u) => u.ancestorId)), kind: "folder", deletedAt: IsNull() } })).map((f) => [f.id, f]));
  const withCode = up.map((u) => folders.get(u.ancestorId)).filter((f): f is NonNullable<typeof f> => !!f && !!refOf(f.summary));
  const perms = viewer ? await permissionsOf(asUser(viewer), withCode) : null;
  const out: { folderId: string; folderName: string | null; snippets: CodeSnippet[] }[] = [];
  for (const f of withCode) {
    const snippets = await snippetsAt(workspaceId, refOf(f.summary));
    if (!snippets.length) continue;
    const visible = !perms || (perms.get(f.id) ?? "none") !== "none";
    if (visible) out.push({ folderId: f.id, folderName: f.name, snippets });
    else if (hidden === "redact")
      out.push({ folderId: f.id, folderName: null, snippets: snippets.map((x) => ({ id: x.id, name: "", enabled: x.enabled, type: x.type, ...(x.type === "custom" ? { position: x.position ?? "head" } : {}), hidden: true })) });
  }
  return out;
}

const pageCodeOf = (row: Pick<LandingPageRow, "settings">): PageCode => {
  try {
    return readPageCode((JSON.parse(row.settings || "{}") as { code?: unknown }).code);
  } catch {
    return { snippets: [], disabledInherited: [] };
  }
};

/** 出页 / 发布 / 导出时注入的代码（按现在的继承链与页面设置）；any = 有没有真正注入东西（托管页据此放开 CSP） */
export async function effectiveCodeFor(workspaceId: string, row: Pick<LandingPageRow, "id" | "settings">, o: { viewer?: Context } = {}): Promise<{ parts: CodeParts; any: boolean }> {
  // viewer：导出给某个人（ZIP）——看不到的上级文件夹里的代码只给对这页有编辑权的人（他发布出去本来也带着），别人导出时去掉
  let viewer = o.viewer;
  if (viewer) {
    const a = await getAsset(asUser(viewer), row.id, { withData: false }).catch(() => null);
    if (a && atLeast(a.permission, "edit") && viewer.role !== "viewer") viewer = undefined;
  }
  const { effective } = mergeCode(await chainOf(workspaceId, row.id, viewer, "drop"), pageCodeOf(row));
  return renderCode(effective, headCloses);
}

export async function pageCodeView(ctx: Context, pageId: string): Promise<PageCodeView> {
  const { loadPage, plannedFor } = await import("./service.ts");
  const { asset, row } = await loadPage(ctx, pageId);
  // 页面实际在哪：发布了是线上地址，没发布是发布会发到的地址（Kumi 托管 /s/ 跑在沙箱里，代码标签读写不了 Cookie）
  const address = row.publishedVersion && row.publishedUrl ? { kumi: row.host !== "edge", url: row.publishedUrl } : await plannedFor(ctx, row, (await import("../oauth.ts")).publicBaseUrl()).then((p) => ({ kumi: p.host === "kumi", url: p.url }));
  const own = pageCodeOf(row);
  const { inherited } = mergeCode(await chainOf(ctx.workspaceId, row.id, ctx), own);
  return {
    inherited,
    snippets: own.snippets,
    disabledInherited: own.disabledInherited,
    hash: pageCodeHash(own),
    canEdit: atLeast(asset.permission, "edit") && (ctx.role === "owner" || ctx.role === "editor"),
    published: !!row.publishedVersion,
    host: row.publishedVersion ? (row.host === "edge" ? "edge" : "kumi") : null,
    address,
  };
}

/**
 * 改页面自己的代码 / 本页停用（给了哪个改哪个，整份覆盖）。和 SEO 与分享一样是「草稿以外的一格设置」：修订号 +1、记一条 user 修订（快照是改之前的代码，
 * 编辑器 / module_undo 能撤回；编辑器的草稿保存认得出期间只有设置改动，不算冲突）；写审计；当场对线上生效。
 * AI 的改动走 adapter（module_edit { code }），落到同一个 writePageCode。
 */
export async function savePageCode(ctx: Context, pageId: string, body: { snippets?: unknown; disabledInherited?: unknown; baseHash?: string }, ui: Locale): Promise<PageCodeView & { rev: number; apply: RedeployState | null }> {
  const { loadPage } = await import("./service.ts");
  const { row } = await loadPage(ctx, pageId, "edit");
  let w: Awaited<ReturnType<typeof writePageCode>>;
  for (let attempt = 0; ; attempt++) {
    const cur = await repo(LandingPages).findOne({ where: { id: row.id, workspaceId: ctx.workspaceId }, select: { id: true, draftRev: true } });
    try {
      w = await writePageCode(ctx, row.id, body, { bumpFrom: cur!.draftRev, ...(body.baseHash !== undefined ? { baseHash: body.baseHash } : {}) });
      break;
    } catch (e) {
      if (attempt < 2 && (e as { code?: string })?.code === "stale_rev") continue;
      throw e;
    }
  }
  if (w.changed) {
    const { recordRevision } = await import("../modules/revisions.ts");
    await recordRevision(ctx, { assetId: row.id, rev: w.rev, label: translate(ui, msg("修改了代码标签")), source: "user", snapshot: codeSnapshot(w.before) });
  }
  const apply = w.changed ? await applyToPage(ctx, row.id, ui) : null;
  return { ...(await pageCodeView(ctx, row.id)), rev: w.rev, apply };
}

/** 修订快照前缀：module_revisions 里这条快照是「改之前的代码标签」（不是整份草稿、也不是 SEO 设置） */
export const CODE_SNAPSHOT = "<!--kumi:lp-code-->";
export const codeSnapshot = (code: PageCode): string => CODE_SNAPSHOT + JSON.stringify(code);
export function parseCodeSnapshot(snap: string): PageCode | null {
  if (!snap.startsWith(CODE_SNAPSHOT)) return null;
  try {
    return readPageCode(JSON.parse(snap.slice(CODE_SNAPSHOT.length)));
  } catch {
    return null;
  }
}

const sameCode = (a: PageCode, b: PageCode): boolean => a.snippets.length === b.snippets.length && a.snippets.every((s, i) => sameSnippet(s, b.snippets[i]!)) && a.disabledInherited.join("\n") === b.disabledInherited.join("\n");

/**
 * 写页面 settings.code（条件更新整格，见 seo.ts casSettings；bumpFrom 时修订号 +1）。没有变化时不写（unchangedFails 时 400 code_unchanged）。
 * restoring：撤回时换回快照里的代码（快照里的条目当时就校验过，不再按「改过的要校验」卡；系统管理的条目仍按现在的保留）。
 */
type CodeBody = { snippets?: unknown; disabledInherited?: unknown };
/** 在 cur 上应用一笔改动（校验不过抛 400 code_invalid） */
function nextPageCode(cur: PageCode, body: CodeBody, restoring = false): PageCode {
  let snippets = cur.snippets;
  if (body.snippets !== undefined) {
    if (restoring) snippets = [...cur.snippets.filter((s) => s.managed), ...readSnippets(body.snippets).filter((s) => !s.managed)];
    else {
      const r = checkSnippets(body.snippets, cur.snippets, headCloses);
      if (!r.ok) problemFail(r.problem);
      snippets = (r as { snippets: CodeSnippet[] }).snippets;
    }
  }
  const disabledInherited = body.disabledInherited !== undefined ? readPageCode({ disabledInherited: body.disabledInherited }).disabledInherited : cur.disabledInherited;
  return { snippets, disabledInherited };
}

/** 确认卡用：这笔改动会把代码改成什么（不写；校验不过抛 400，没有变化抛 400 code_unchanged） */
export async function planPageCode(ctx: Context, pageId: string, body: CodeBody): Promise<{ before: PageCode; after: PageCode }> {
  const { settingsOf } = await import("./seo.ts");
  const row = await repo(LandingPages).findOne({ where: { id: pageId, workspaceId: ctx.workspaceId }, select: { id: true, settings: true } });
  if (!row) fail(404, "找不到资产，或资产不属于当前工作空间");
  const before = settingsOf(row!).code;
  const after = nextPageCode(before, body);
  if (sameCode(before, after)) fail(400, "代码标签没有变化", undefined, { code: "code_unchanged" });
  return { before, after };
}

/** 页面代码的指纹（编辑器保存时作 baseHash：别处改过就 409 code_stale，不拿旧列表覆盖） */
export const pageCodeHash = (code: PageCode): string => createHash("sha256").update(JSON.stringify(code)).digest("hex").slice(0, 32);

/**
 * via：这笔改动从哪来（user 编辑器 / ai module_edit / undo 撤回），写进审计。有变化时写审计（所有入口都经这里，不会漏）。
 * baseHash：读到的那份代码的指纹，和现在的不一样时 409 code_stale（details 带现在的代码与指纹）。
 */
export async function writePageCode(ctx: Context, pageId: string, body: CodeBody, o: { bumpFrom?: number; unchangedFails?: boolean; restoring?: boolean; baseHash?: string; via?: "user" | "ai" | "undo" } = {}): Promise<{ before: PageCode; code: PageCode; changed: boolean; rev: number }> {
  const next = (cur: PageCode): PageCode => {
    if (o.baseHash !== undefined && pageCodeHash(cur) !== o.baseHash) fail(409, "这一页的代码在别处改过了，已经换成最新的，请再操作一次", undefined, { code: "code_stale", details: { code: cur, hash: pageCodeHash(cur) } });
    return nextPageCode(cur, body, o.restoring);
  };
  const { casSettings, settingsOf } = await import("./seo.ts");
  const row = await repo(LandingPages).findOne({ where: { id: pageId, workspaceId: ctx.workspaceId }, select: { id: true, settings: true, draftRev: true } });
  if (!row) fail(404, "找不到资产，或资产不属于当前工作空间");
  const cur = settingsOf(row!).code;
  // 先在读到的那份上算一遍：没变就不动修订号
  if (sameCode(next(cur), cur)) {
    if (o.unchangedFails) fail(400, "代码标签没有变化", undefined, { code: "code_unchanged" });
    return { before: cur, code: cur, changed: false, rev: row!.draftRev };
  }
  const w = await casSettings(ctx, pageId, (s) => ({ ...s, code: next(s.code) }), o.bumpFrom !== undefined ? { bumpFrom: o.bumpFrom } : {});
  const changed = !sameCode(w.before.code, w.settings.code);
  if (changed) {
    const c = w.settings.code;
    await audit(ctx, "landing_page.code", pageId, { via: o.via ?? "user", count: c.snippets.length, gtm: c.snippets.filter((x) => x.type === "gtm").map((x) => x.containerId), custom: c.snippets.filter((x) => x.type === "custom").length, disabledInherited: c.disabledInherited.length });
  }
  return { before: w.before.code, code: w.settings.code, changed, rev: w.rev };
}

/** AI 改代码的结果说明（module_edit 的 summary，按用户的界面语言） */
export function codeChangeSummary(ui: Locale, before: PageCode, after: PageCode, apply: RedeployState | null | "preview"): string[] {
  const out: string[] = [];
  const old = new Map(before.snippets.map((s) => [s.id, s]));
  const ids = new Set(after.snippets.map((s) => s.id));
  const added = after.snippets.filter((s) => !old.has(s.id)).length;
  const removed = before.snippets.filter((s) => !ids.has(s.id)).length;
  const edited = after.snippets.filter((s) => old.has(s.id) && !sameSnippet(old.get(s.id)!, s)).length;
  if (added) out.push(translate(ui, msg("新增 {n} 条代码标签"), { n: added }));
  if (edited) out.push(translate(ui, msg("修改 {n} 条代码标签"), { n: edited }));
  if (removed) out.push(translate(ui, msg("删除 {n} 条代码标签"), { n: removed }));
  const kept = after.snippets.filter((s) => old.has(s.id)).map((s) => s.id);
  const was = before.snippets.filter((s) => ids.has(s.id)).map((s) => s.id);
  if (!added && !removed && kept.join() !== was.join()) out.push(translate(ui, msg("调整了代码标签的顺序")));
  const offBefore = new Set(before.disabledInherited);
  const offAfter = new Set(after.disabledInherited);
  const off = after.disabledInherited.filter((x) => !offBefore.has(x)).length;
  const on = before.disabledInherited.filter((x) => !offAfter.has(x)).length;
  if (off) out.push(translate(ui, msg("本页停用 {n} 条继承来的代码"), { n: off }));
  if (on) out.push(translate(ui, msg("本页恢复 {n} 条继承来的代码"), { n: on }));
  if (apply === "preview") out.push(translate(ui, msg("确认后线上页面立即更新，不用重新发布")));
  else if (!apply) out.push(translate(ui, msg("页面还没发布：发布后带上这些代码")));
  else if (apply.status === "failed") out.push(translate(ui, msg("代码已保存，但线上页面没能更新：{error}"), { error: apply.error ?? "" }));
  else out.push(translate(ui, msg("线上页面已更新，不用重新发布")));
  return out;
}

// ── 让改动对线上生效 ───────────────────────────────────────────────────

const empty = (seq: number, hosted: number): RedeployState => ({ status: "none", total: 0, processed: 0, ok: 0, failed: [], hosted, startedAt: now(), finishedAt: now(), seq });

/** 清掉这些页面的托管缓存（多了就整个清：失效广播一条一条发太多） */
async function forgetMany(ids: string[]): Promise<void> {
  if (!ids.length) return;
  const { invalidate } = await import("../cluster/invalidate.ts");
  if (ids.length > 50) return invalidate("lp", null);
  for (const id of ids) await invalidate("lp", id);
}

// ── 客户域名上的 Ptengine 追踪代码（设计 2026-11-22-domains.md §3.3、§3.5）──────────

/** 追踪代码地址的最大长度、<script 标签头的最大长度（找命中点附近时只往回看这么远：真实写法远小于它，也让每个命中点的工作量有上限） */
const TAG_URL_MAX = 512;
const TAG_HEAD_MAX = 1024;

/**
 * HTML 注释的区间 [开始, 结束)（按浏览器的规则：`<!--` 开始，`-->` 或 `--!>` 结束；`<!-->`、`<!--->` 立即结束；没闭合的到结尾）。
 * 两种结束标记各记一个「下一个出现的位置」，只在越过它时往后再找一次——每个字符最多被找过常数次，整体线性。
 */
function commentRanges(code: string): [number, number][] {
  const out: [number, number][] = [];
  let endA = -2; // 下一个 "-->" 的位置（-1 = 后面没有了，-2 = 还没找）
  let endB = -2; // 下一个 "--!>" 的位置
  const next = (cur: number, mark: string, from: number) => (cur === -1 ? -1 : cur >= from ? cur : code.indexOf(mark, from));
  let i = code.indexOf("<!--");
  while (i >= 0) {
    let end: number;
    if (code.startsWith(">", i + 4)) end = i + 5;
    else if (code.startsWith("->", i + 4)) end = i + 6;
    else {
      endA = next(endA, "-->", i + 4);
      endB = next(endB, "--!>", i + 4);
      const a = endA < 0 ? Infinity : endA + 3;
      const b = endB < 0 ? Infinity : endB + 4;
      end = Math.min(a, b);
      if (end === Infinity) {
        out.push([i, code.length]);
        break;
      }
    }
    out.push([i, end]);
    i = code.indexOf("<!--", end);
  }
  return out;
}

/** 位置在不在某个注释里（区间有序，二分） */
function inRanges(ranges: [number, number][], pos: number): boolean {
  let lo = 0;
  let hi = ranges.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const [a, b] = ranges[mid]!;
    if (pos < a) hi = mid - 1;
    else if (pos >= b) lo = mid + 1;
    else return true;
  }
  return false;
}

const isWord = (c: string | undefined) => !!c && /[A-Za-z0-9_]/.test(c);
const isSpace = (c: string | undefined) => c === " " || c === "\t" || c === "\n" || c === "\r" || c === "\f";
/** 地址的边界：引号、>、空白，以及不带引号写法里紧挨着地址的 =（src=https://…） */
const isUrlStop = (c: string) => c === '"' || c === "'" || c === ">" || c === "=" || isSpace(c);

/**
 * 命中点 at（lower 里「/<sid>.js」的位置）是不是某个 <script … src="…ptengine…/<sid>.js"> 的地址：
 * 往回找地址开头（遇到引号、空白、> 停，最多 TAG_URL_MAX），地址里要有 ptengine；地址前面是 src\s*=\s*["']?，src 前不是字母数字；
 * 再往回 TAG_HEAD_MAX 内找最近的 <script，<script 后面不是字母数字，它与 src 之间没有 >。每一步都有上限，整体线性。
 * 超过上限的不认：地址长于 TAG_URL_MAX（512）、<script 到 src 隔了 TAG_HEAD_MAX（1024）以上的写法当作没有追踪代码。调用方给的内容要自己先截断（客户站检测只扫前 256KB）。
 */
function scriptSrcAt(lower: string, at: number): boolean {
  let start = at;
  const floor = Math.max(0, at - TAG_URL_MAX);
  while (start > floor && !isUrlStop(lower[start - 1]!)) start--;
  if (start > 0 && start === floor && !isUrlStop(lower[start - 1]!)) return false;
  if (lower.slice(start, at).indexOf("ptengine") < 0) return false;
  let k = start - 1;
  if (lower[k] === '"' || lower[k] === "'") k--;
  let n = 0;
  while (k >= 0 && isSpace(lower[k]) && n++ < 64) k--;
  if (lower[k] !== "=") return false;
  k--;
  n = 0;
  while (k >= 0 && isSpace(lower[k]) && n++ < 64) k--;
  if (k < 2 || lower.slice(k - 2, k + 1) !== "src" || isWord(lower[k - 3])) return false;
  const headFrom = Math.max(0, k - 2 - TAG_HEAD_MAX);
  const head = lower.slice(headFrom, k - 2);
  const s = head.lastIndexOf("<script");
  if (s < 0 || isWord(head[s + 7])) return false;
  return head.indexOf(">", s) < 0;
}

/**
 * 这段代码里有没有同一个档案（sid）的 Ptengine 追踪代码（同 Ptengine track-events 的去重口径）。代码标签与客户站检测（server/onsite/sitecheck.ts）共用：
 * 两边都是用户给的内容，一律线性扫描、不用回溯正则（Task 28 评审 C1：原来的正则在病态输入上会灾难性回溯）。
 *   ① <script … src=".../ptengine.../<sid>.js">（js.ptengine.jp / .com / 测试环境；大小写不敏感，.js 后面不能接字母数字）；
 *   ② 旧版写法 _pt_sp_2.push('setAccount,<sid>')（setAccount\s*,\s*<sid>，sid 后面不能接字母数字）。
 * 注释里的不算（注释区间用 indexOf 循环找，没闭合的注释到结尾）。
 */
export function hasPtengineTag(code: string, sid: string): boolean {
  if (!sid || !code) return false;
  const comments = commentRanges(code);
  const lower = code.toLowerCase();
  const needle = `/${sid.toLowerCase()}.js`;
  for (let i = lower.indexOf(needle); i >= 0; i = lower.indexOf(needle, i + 1)) {
    if (isWord(lower[i + needle.length]) || inRanges(comments, i)) continue;
    if (scriptSrcAt(lower, i)) return true;
  }
  for (let i = code.indexOf("setAccount"); i >= 0; i = code.indexOf("setAccount", i + 10)) {
    let k = i + 10;
    while (isSpace(code[k])) k++;
    if (code[k] !== ",") continue;
    k++;
    while (isSpace(code[k])) k++;
    if (code.startsWith(sid, k) && !isWord(code[k + sid.length]) && !inRanges(comments, i)) return true;
  }
  return false;
}

export type TrackingState = "injected" | "code_tag" | "none";

/**
 * 发到客户域名的页面要注入的追踪代码：域名绑了档案就注入这个档案的（档案需要重新连接时照样注入：JS 是公开的，不依赖凭证）；
 * 代码标签里已经有同一个 sid 的就不注入（code_tag；force 时照样注入，见下）；没绑档案 none。
 */
export async function trackingFor(workspaceId: string, profileAssetId: string | null, code: CodeParts | null, o: { force?: boolean } = {}): Promise<{ snippet: string | null; state: TrackingState; profile: { id: string; sid: string } | null }> {
  if (!profileAssetId) return { snippet: null, state: "none", profile: null };
  const p = await repo(PtengineProfiles).findOne({ where: { id: profileAssetId, workspaceId }, select: { id: true, sid: true, area: true } });
  if (!p) return { snippet: null, state: "none", profile: null };
  const profile = { id: p.id, sid: p.sid };
  // force：页面挂着进入发布的 A/B 测试（server/landing-pages/publish.ts edgePage）——追踪代码必须在 <head> 最前面，代码标签里有也照放
  if (!o.force && code && hasPtengineTag(`${code.head}\n${code.bodyStart}\n${code.bodyEnd}`, p.sid)) return { snippet: null, state: "code_tag", profile };
  const { trackingSnippet } = await import("../integrations/ptengine/client.ts");
  return { snippet: trackingSnippet(p.sid, p.area), state: "injected", profile };
}

/** 一页：托管的清缓存（出页即新代码）；边缘的当场用已发布版本重新部署 */
export async function applyToPage(ctx: Context, pageId: string, ui: Locale): Promise<RedeployState | null> {
  const row = await repo(LandingPages).findOne({ where: { id: pageId, workspaceId: ctx.workspaceId }, select: { id: true, publishedVersion: true, host: true } });
  if (!row?.publishedVersion) return null;
  await forgetMany([row.id]);
  const seq = now();
  if (row.host !== "edge") return { ...empty(seq, 1) };
  const name = (await repo(Assets).findOne({ where: { id: row.id }, select: { id: true, name: true } }))?.name ?? "";
  const started = now();
  try {
    const { redeployLive } = await import("./publish.ts");
    await redeployLive({ ...ctx, system: true }, row.id);
    return { status: "done", total: 1, processed: 1, ok: 1, failed: [], hosted: 0, startedAt: started, finishedAt: now(), seq };
  } catch (e) {
    log.warn("[landing-pages] 页面代码改了，但重新部署失败", { pageId, err: e instanceof Error ? e.message : String(e) });
    return { status: "failed", total: 1, processed: 1, ok: 0, failed: [{ id: row.id, name }], error: errorText(ui, e), hosted: 0, startedAt: started, finishedAt: now(), seq };
  }
}

/**
 * 一个客户域名上的全部已发布页面（server/domains 改所属档案后）：同子树的做法——托管页清缓存、边缘页排后台重新部署（任务键 = 域名 id），
 * 结果用 redeployState(workspaceId, domainId) 读。
 */
export async function applyToDomain(ctx: Context, domainId: string, ui: Locale): Promise<void> {
  await applyToSubtree(ctx, domainId, ui, "domain");
}

/**
 * 一页按库里的线上版本重新部署（排 lp_code_redeploy，键 = 页面 id：任务在库里，崩溃 / 换节点照样做完）。
 * 用在「原版的新版本刚部署出去、记线上版本时被进入发布的 A/B 测试拦下」（publish.ts restoreFrozen）：边缘上要撤回成库里那一版（并集）。
 */
export async function queuePageRedeploy(ctx: Context, pageId: string, ui: Locale): Promise<void> {
  await applyToSubtree(ctx, pageId, ui, "subtree");
  (await import("../engine/scheduler.ts")).kickScheduler();
}

/** 子树（文件夹或挪动的资产）：托管页清缓存；有边缘页时排一次后台重新部署（从头开始） */
async function applyToSubtree(ctx: Context, rootId: string, ui: Locale, scope: RedeployScope): Promise<void> {
  const pages = await publishedIn(ctx.workspaceId, rootId, scope);
  await forgetMany(pages.map((p) => p.id));
  const hosted = pages.filter((p) => p.host !== "edge").length;
  const edge = pages.filter((p) => p.host === "edge").length;
  const { ensureJob, schedulerNow, removeJob } = await import("../engine/scheduler.ts");
  const seq = Date.now();
  if (!edge) {
    // 没有要重新部署的：上一次的结果（可能是失败 / 截断）已经过时，换成「已是最新」
    await removeJob(ctx.workspaceId, REDEPLOY_JOB, rootId);
    await ensureJob(ctx.workspaceId, REDEPLOY_JOB, rootId, schedulerNow() + RESULT_TTL_MS, { scopeId: rootId, scope, by: ctx.userId, ui, cursor: null, state: empty(seq, hosted) } satisfies Payload);
    return;
  }
  const state: RedeployState = { status: "queued", total: edge, processed: 0, ok: 0, failed: [], hosted, startedAt: now(), finishedAt: null, seq };
  await ensureJob(ctx.workspaceId, REDEPLOY_JOB, rootId, schedulerNow(), { scopeId: rootId, scope, by: ctx.userId, ui, cursor: null, state } satisfies Payload);
}

/** 「重试」（从头再部署一遍）/「继续」（截断后接着处理下一批） */
export async function retryRedeploy(ctx: Context, folderId: string, mode: "retry" | "continue", ui: Locale): Promise<RedeployState | null> {
  const { row } = await loadFolder(ctx, folderId, "edit");
  return retryScope(ctx, row.id, "subtree", mode, ui);
}

/** 客户域名上的页面换档案后的重新部署：「重试」/「继续」（权限由调用方 server/domains/service.ts redeployDomain 查） */
export async function retryDomainRedeploy(ctx: Context, domainId: string, mode: "retry" | "continue", ui: Locale): Promise<RedeployState | null> {
  return retryScope(ctx, domainId, "domain", mode, ui);
}

async function retryScope(ctx: Context, rootId: string, scope: RedeployScope, mode: "retry" | "continue", ui: Locale): Promise<RedeployState | null> {
  const row = { id: rootId };
  if (mode === "retry") {
    await applyToSubtree(ctx, row.id, ui, scope);
    return redeployState(ctx.workspaceId, row.id, ctx);
  }
  const { getJob, ensureJob, schedulerNow } = await import("../engine/scheduler.ts");
  const job = await getJob(ctx.workspaceId, REDEPLOY_JOB, row.id);
  const p = job ? parsePayload(job.payload) : null;
  if (!p || p.state.status !== "truncated") fail(409, "没有要继续更新的页面了", undefined, { code: "redeploy_nothing" });
  const state: RedeployState = { ...p!.state, status: "queued", finishedAt: null, seq: Date.now() };
  await ensureJob(ctx.workspaceId, REDEPLOY_JOB, row.id, schedulerNow(), { ...p!, by: ctx.userId, ui, state } satisfies Payload);
  return state;
}

/** 页面或目录挪了位置：继承链变了，同样让它们的线上代码跟上（失败只记日志，不挡移动） */
export async function onSubtreeMoved(ctx: Context, assetId: string): Promise<void> {
  const pages = await publishedIn(ctx.workspaceId, assetId, "subtree");
  if (!pages.length) return;
  const { userLocale } = await import("../forms/service.ts");
  await applyToSubtree(ctx, assetId, await userLocale(ctx.userId).catch(() => "zh" as Locale), "subtree");
}

// ── 后台重新部署任务 ───────────────────────────────────────────────────

/** batchDone：这一批（一次「保存」或「继续」）已处理几页（按时间预算分几趟跑时累计，到 batchSize 就截断） */
type Payload = { scopeId: string; scope: RedeployScope; by: string; ui: Locale; cursor: string | null; batchDone?: number; state: RedeployState };
const parsePayload = (raw: string): Payload | null => {
  try {
    const p = JSON.parse(raw) as Payload;
    return p && typeof p.scopeId === "string" && (p.scope === "subtree" || p.scope === "domain") && p.state && typeof p.state.status === "string" ? p : null;
  } catch {
    return null;
  }
};

/** 这个子树最近一次的线上更新结果（没有过 / 过期了 null）；running 但任务行已经被认领很久没心跳的，调度器会接手，照常显示进行中 */
export async function redeployState(workspaceId: string, rootId: string, viewer?: Context): Promise<RedeployState | null> {
  const { getJob } = await import("../engine/scheduler.ts");
  const job = await getJob(workspaceId, REDEPLOY_JOB, rootId);
  const p = job ? parsePayload(job.payload) : null;
  if (!p) return null;
  if (!viewer || !p.state.failed.length) return p.state;
  // 失败的页面：看不到的不给名字（界面只报个数）
  const rows = await repo(Assets).find({ where: { workspaceId, id: In(p.state.failed.map((f) => f.id)) } });
  const perms = await permissionsOf(asUser(viewer), rows);
  return { ...p.state, failed: p.state.failed.map((f) => ((perms.get(f.id) ?? "none") !== "none" ? f : { id: f.id, name: "" })) };
}

function errorText(ui: Locale, e: unknown): string {
  const a = e as { source?: string; params?: Record<string, string | number>; message?: string };
  if (a?.source) return translate(ui, a.source, a.params);
  return translate(ui, msg("部署没有成功，稍后再试"));
}

/** 登记任务种类（server/index.ts 启动时调用；worker 节点认领） */
export async function registerCodeRedeployJob(): Promise<void> {
  const { registerJobKind } = await import("../engine/scheduler.ts");
  registerJobKind(REDEPLOY_JOB, {
    timeoutMs: JOB_TIMEOUT_MS,
    async handler(sys, job, o) {
      const p = parsePayload(job.payload);
      if (!p) return { nextRunAt: null };
      // 做完的结果：留到期限再删
      if (p.state.status !== "queued" && p.state.status !== "running") {
        const until = (p.state.finishedAt ?? o.now) + RESULT_TTL_MS;
        // expectPayload：期间又有人要求做一次（ensureJob 换了 payload）时不推迟，马上再跑
        return until <= o.now ? { nextRunAt: null } : { nextRunAt: until, expectPayload: job.payload };
      }
      let text = job.payload;
      /** 条件写进度：任务行的 payload 还是上次写的那份才写（期间又有人改了代码 → 被新的请求顶掉，返回 false，这一趟马上收手） */
      const save = async (): Promise<boolean> => {
        const next = JSON.stringify(p);
        const r = await repo(ScheduledJobs).createQueryBuilder().update().set({ payload: next }).where("id = :id AND payload = :old", { id: job.id, old: text }).execute();
        if (!r.affected) return false;
        text = next;
        return true;
      };
      const ctx: Context = { ...sys, userId: p.by || "system" };
      const all = (await publishedIn(sys.workspaceId, p.scopeId, p.scope)).filter((x) => x.host === "edge");
      const rest = p.cursor ? all.filter((x) => x.id > p.cursor!) : all;
      if (p.state.status === "queued") {
        p.state.status = "running";
        // 继续时总数按「已处理 + 还剩的」重算（期间可能有页面下线 / 新发布）
        p.state.total = p.state.processed + rest.length;
        p.batchDone = 0;
        if (!(await save())) return { nextRunAt: o.now };
      }
      // 这一批（每次最多 batchSize 页）还能处理几页：跑到时间预算就先收手、马上接着跑（不让整批撞上任务超时被算作失败重跑）
      const batch = rest.slice(0, Math.max(0, batchSize - (p.batchDone ?? 0)));
      const started = Date.now();
      const { redeployLive } = await import("./publish.ts");
      let done = 0;
      for (const page of batch) {
        if (o.signal.aborted) throw o.signal.reason ?? new Error("aborted");
        // 每一趟至少处理一页再看时间预算：否则机器慢时（进入循环前就超了预算）每趟都零进度、无限重跑
        if (done > 0 && Date.now() - started > timeBudgetMs) return { nextRunAt: o.now, expectPayload: text };
        done++;
        try {
          await redeployLive(ctx, page.id);
          p.state.ok++;
        } catch (e) {
          log.warn("[landing-pages] 代码改了，重新部署这一页失败", { pageId: page.id, err: e instanceof Error ? e.message : String(e) });
          p.state.failed = [...p.state.failed, { id: page.id, name: page.name }].slice(-200);
          p.state.error = errorText(p.ui, e);
        }
        p.state.processed++;
        p.batchDone = (p.batchDone ?? 0) + 1;
        p.cursor = page.id;
        if (!(await save())) return { nextRunAt: o.now };
      }
      const remaining = rest.length - batch.length;
      p.state.status = remaining > 0 ? "truncated" : p.state.failed.length === 0 ? "done" : p.state.ok === 0 ? "failed" : "partial";
      if (p.state.status !== "truncated") p.cursor = null;
      p.state.finishedAt = now();
      if (!(await save())) return { nextRunAt: o.now };
      // 只在任务行还是这份结果时才推迟到保留期满（期间又有新请求：调度器放回空闲、马上再跑）
      return { nextRunAt: o.now + RESULT_TTL_MS, expectPayload: text };
    },
  });
}

export type { InheritedSnippet };
