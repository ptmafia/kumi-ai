/**
 * 站内触达的创意（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 27；设计 §9.6）：存、读、改、撤回，与 AI 编辑层的适配器。
 *
 * - 创意是落地页编辑器的「弹窗画布」文档（shared/onsite/creative.ts OnsiteCreativeDoc：片段型 v4 源 + 信封 + 依据 + 底图），整份存在对象存储
 *   （onsite_messages.creativeSha，保留期按它保留：server/engine/retention.ts moduleContentShas），修订号 creativeRev 是乐观锁——
 *   写一律条件更新 `creativeRev = creativeRev + 1 WHERE creativeRev = baseRev`，0 行 → 409 stale_rev。还没写过（creativeRev 0）时读到的是按形式与设计规范生成的空白创意。
 * - 每一笔改动（编辑器保存 source user、AI 的 module_edit / 生成草稿 source ai）在 module_revisions 记一条修订（assetId = 这条的资产 id），快照是改之前的整份文档，
 *   module_undo 与编辑器撤销都能回去；彻底删除这条时修订一起删（server/onsite/service.ts purgeOnsiteRows）。
 * - 校验（任一条不过整笔不写）：必有关闭动作（删掉关闭按钮被拒，400 onsite_close_required）、只用弹窗组件集（400 onsite_component_not_allowed）、
 *   v4 片段型文档的致命规则（脚本、内联样式、结构……400 onsite_invalid_creative）。外链图片先存进图片库并改写地址（与落地页同一套 localizeSource）。
 * - 形式跟着信封的位置走：位置改成悬浮条（顶部 / 底部）就是悬浮条，onsite_messages.form 与资产摘要同步改写。
 * - 图片：源里引用的图片与画布底图登记在这条名下（module_media，同落地页：防回收、协作者能读）；访客经 GET /o/<id>/img/<sha>.<ext> 读
 *   （handleOnsiteImage：只出现行创意源里引用到、登记在这条名下、扩展名对得上的——底图不对外）。
 * - AI 编辑层（server/modules/tools.ts）：站内触达是落地页模块的一种文档（shared/modules/registry.ts documentKinds），module_read / module_edit / module_undo
 *   认它的资产 id。change = op 数组（与落地页同一套 ops，作用在创意源上）或 { frame: {…信封字段} }（位置、遮罩、宽度、背景、圆角、内边距）；
 *   发布不经 module_publish（站内触达的发布与确认卡在 Task 29）。
 * - A/B「两版创意」的版本 B（计划 Task 32；doc.variant）：同一份文档里的另一份片段源（信封、依据、底图与原版共用）。编辑器 PUT 带 variant: "b"、
 *   AI 的 module_read / module_edit / module_undo 带 variant "b"（或人在编辑器里正看着版本 B）读写它；还没有版本 B 时第一次改它从原版复制一份再改。
 *   同一个修订号、同一条修订历史（撤回一笔回到改之前的整份文档，两版一起）；校验、图片登记、访客读图两版都算。
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { repo } from "../db/data-source.ts";
import { Assets, ModuleMedia, OnsiteMessages, type OnsiteMessageRow } from "../db/entities.ts";
import { audit, fail, now, type Context } from "../store";
import { getAsset } from "../assets/repo.ts";
import { getBlobText, putBlob } from "../blobs/store.ts";
import { readStoredBytes } from "../engine/assets.ts";
import { rateLimit } from "../cluster/ratelimit.ts";
import { clientIp } from "../auth.ts";
import { ExpiringMap } from "../rate-window.ts";
import { In } from "typeorm";
import { msg, translate, type Locale } from "../../shared/i18n/index.ts";
import { IMAGE_EXT, IMAGE_FILE_RE, imageRefsIn } from "../../shared/images.ts";
import { ONSITE_KIND, type OnsiteForm } from "../../shared/onsite/schema.ts";
import {
  CLOSE_SELECTOR,
  decodeCreative,
  formCodesIn,
  encodeCreative,
  hasCloseButton,
  withPlacement,
  onsiteStructureProblem,
  resolveFrame,
  blankPopupFragment,
  blankStickyFragment,
  type OnsiteBackdrop,
  type OnsiteBasis,
  type OnsiteCreativeDoc,
  type OnsiteBackdropView,
  type OnsiteCreativeView,
} from "../../shared/onsite/creative.ts";
import { registerModuleDocument, staleRev, type ModuleAdapter } from "../modules/adapter.ts";
import { ONSITE_PLACEMENTS, parseRules } from "../../shared/onsite/rules.ts";

const asUser = (ctx: Context): Context => ({ ...ctx, trusted: false });
const userLocale = async (userId: string): Promise<Locale> => (await import("../forms/service.ts")).userLocale(userId);

/** 信封里的位置按这一条的投放规则（rules.placement，Task 28）填：位置只在规则里存一份 */
function placed(row: Pick<OnsiteMessageRow, "form" | "rules">, envelope: unknown) {
  return withPlacement(envelope, row.form as OnsiteForm, parseRules(row.rules)?.placement ?? null);
}

export type LoadedCreative = { row: OnsiteMessageRow; name: string; permission: string; rev: number; doc: OnsiteCreativeDoc; blank: boolean };

/** 空白创意：按形式的骨架（文案按界面语言）、主题合上工作空间最近的一套设计规范的颜色（字体不进弹窗：片段型成品不带 <head>） */
export async function blankCreative(ctx: Context, form: OnsiteForm, ui: Locale): Promise<OnsiteCreativeDoc> {
  const { core } = await import("../landing-pages/core.ts");
  const copy = {
    headline: translate(ui, form === "sticky_bar" ? msg("写一句话：给谁、什么好处") : msg("写一句标题")),
    body: translate(ui, msg("说清楚为什么现在值得看一眼")),
    cta: translate(ui, msg("立即领取")),
    dismiss: translate(ui, msg("先不用，谢谢")),
    close: translate(ui, msg("关闭")),
    names: {
      content: translate(ui, form === "sticky_bar" ? msg("悬浮条内容") : msg("弹窗内容")),
      headline: translate(ui, msg("onsite-layer::标题")),
      body: translate(ui, msg("onsite-layer::正文")),
      cta: translate(ui, msg("主按钮")),
      dismiss: translate(ui, msg("「先不用」按钮")),
      close: translate(ui, msg("关闭按钮（必有）")),
    },
  };
  const doc = core.wrap(form === "sticky_bar" ? blankStickyFragment(copy) : blankPopupFragment(copy));
  const spec = await (await import("../design-spec/landing.ts")).specForNewPage(asUser(ctx), undefined).catch(() => ({ spec: null }));
  if (spec.spec) {
    const el = doc.querySelector('style[data-pt-id="theme"]');
    if (el) el.textContent = (await import("../../shared/design-spec/theme.ts")).themeWithSpec(el.textContent ?? "", spec.spec.fields).theme;
  }
  return { source: core.serialize(doc), envelope: resolveFrame({}, form), basis: null, backdrop: null, variant: null };
}

/** 读这条的创意（按它自己的可见范围）；还没写过时给空白的（rev 0） */
export async function loadCreative(ctx: Context, id: string, need: "view" | "edit" = "view", ui?: Locale): Promise<LoadedCreative> {
  const { loadOnsite } = await import("./service.ts");
  const { asset, row } = await loadOnsite(ctx, id, need);
  const permission = asset.permission === "none" ? "view" : asset.permission;
  if (!row.creativeSha || row.creativeRev === 0) {
    const blank = await blankCreative(ctx, row.form as OnsiteForm, ui ?? (await userLocale(ctx.userId)));
    return { row, name: asset.name, permission, rev: 0, doc: { ...blank, envelope: placed(row, blank.envelope) }, blank: true };
  }
  const doc = decodeCreative(await getBlobText(ctx.workspaceId, row.creativeSha));
  if (!doc) fail(500, "这条站内触达的创意读不出来了，请联系平台管理员", undefined, { code: "onsite_creative_unreadable" });
  return { row, name: asset.name, permission, rev: row.creativeRev, doc: { ...doc!, envelope: placed(row, doc!.envelope) }, blank: false };
}

/** 校验一份创意（写之前）：解得出、是片段型文档、有关闭动作、只用弹窗组件集、没有致命问题 */
export async function checkedCreative(doc: OnsiteCreativeDoc): Promise<OnsiteCreativeDoc> {
  await checkSource(doc.source);
  if (doc.variant) await checkSource(doc.variant.source);
  return { ...doc, envelope: resolveFrame(doc.envelope) };
}

/** 一份片段源的校验（原版与版本 B 同一套） */
async function checkSource(source: string): Promise<void> {
  const { core } = await import("../landing-pages/core.ts");
  const { fatalIssues, execUrlInTree } = await import("../landing-pages/ops.ts");
  const d = core.parse(source);
  // 可执行内容（脚本、事件属性）与可执行地址（javascript: / vbscript: / data:text/html，夹空白控制字符也算；href、data-pt-href、src…）：与落地页保存同一句
  const exec = core.guards.rejectExecutableContent(d) ?? (execUrlInTree(d) ? { code: "SCRIPT_FORBIDDEN", ptId: undefined } : null);
  if (exec) fail(400, "这份创意没通过校验（{rule}），没有保存", { rule: "SCRIPT_FORBIDDEN" }, { code: "onsite_invalid_creative", details: { rule: "SCRIPT_FORBIDDEN", ...(exec.ptId ? { ptId: exec.ptId } : {}) } });
  const wrapped = !!d.body?.querySelector(':scope > section[data-pt-wrap] > [data-pt-wrap]');
  if (!wrapped || core.validate(d).issues.some((i) => i.rule === "FORMAT_MISSING")) fail(400, "创意不是弹窗画布的文档格式", undefined, { code: "onsite_invalid_creative", details: { rule: "FRAGMENT" } });
  if (!hasCloseButton(d.body)) fail(400, "关闭按钮必须保留：访客要能随时关掉弹窗", undefined, { code: "onsite_close_required" });
  const p = onsiteStructureProblem(d);
  if (p) fail(400, "弹窗里只能放标题、正文、图片、按钮、优惠码、Kumi 表单和关闭按钮", undefined, { code: "onsite_component_not_allowed", details: { rule: p.rule, ptId: p.ptId, what: p.what } });
  const fatal = [...fatalIssues(d), ...core.validate(d, { singleSection: true, allowVhUnits: false }).issues.filter((i) => ["STRUCTURE", "UNIT_FORBIDDEN", "INLINE_STYLE", "SCRIPT_FORBIDDEN"].includes(i.rule))];
  if (fatal.length) fail(400, "这份创意没通过校验（{rule}），没有保存", { rule: fatal[0]!.rule }, { code: "onsite_invalid_creative", details: { rule: fatal[0]!.rule, ...(fatal[0]!.ptId ? { ptId: fatal[0]!.ptId } : {}) } });
}

/** 引用的图片要保留的（各修订快照里用到的）：重算引用时不删（撤回要用） */
async function revisionImageShas(workspaceId: string, id: string): Promise<Set<string>> {
  const { ModuleRevisions } = await import("../db/entities.ts");
  const { imageRefsIn } = await import("../../shared/images.ts");
  const revs = await repo(ModuleRevisions).find({ where: { workspaceId, assetId: id }, select: { assetId: true, rev: true, snapshotSha: true } });
  const texts = await Promise.all([...new Set(revs.map((r) => r.snapshotSha))].map((sha) => getBlobText(workspaceId, sha)));
  return new Set(texts.flatMap((t) => imageRefsIn(t).map((r) => r.sha)));
}

/**
 * 版本 B 只在做「两版创意」时能改：规则里是两版创意；投放中 / 已排期的投放规则改动先留在界面本地（还没投出去），以那时 Ptengine 里在跑的为准也放行——
 * 版本 B 本身不影响访客，更新投放卡会核对（规则里没有两版创意时版本 B 不会写进 Ptengine）。
 */
function assertVariantAllowed(row: OnsiteMessageRow): void {
  if (parseRules(row.rules)?.ab.enabled && (parseRules(row.rules)!.ab as { kind?: string }).kind === "creative") return;
  if (row.status === "live" || row.status === "scheduled") return;
  fail(409, "这条站内触达没有做「两版创意」的 A/B 测试，没有版本 B：先在投放页签打开「做成 A/B 测试」选「两版创意」", undefined, { code: "onsite_variant_off" });
}

/** 访客看得到版本 B 吗：现在在 Ptengine 里跑着的是两版创意（上一次生效的规则） */
const variantLive = (row: Pick<OnsiteMessageRow, "publishedSpec">): boolean => {
  try {
    const ab = (JSON.parse(row.publishedSpec ?? "null") as { rules?: { ab?: { enabled?: boolean; kind?: string } } } | null)?.rules?.ab;
    return !!ab?.enabled && ab.kind === "creative";
  } catch {
    return false;
  }
};

const imageText = (doc: OnsiteCreativeDoc) => [doc.source, doc.variant?.source ?? "", doc.backdrop?.image ?? ""].join("\n");
/** 访客可能看到的源：原版，加上 Ptengine 里正跑着两版创意时的版本 B（live 不给 = 只看文档）——访客读图、答卷来源核对按它 */
export const visitorSources = (doc: Pick<OnsiteCreativeDoc, "source" | "variant"> | null, live = true): string[] => (doc ? [doc.source, ...(doc.variant && live ? [doc.variant.source] : [])] : []);

export type WriteOptions = { label: string; source: "user" | "ai"; sessionId?: string | null; record?: boolean; origin?: string | null };

/**
 * 写一笔（条件写）：外链图片存进来 → 校验 → 存对象存储 → creativeRev + 1（WHERE creativeRev = baseRev）→ 形式跟着位置 → 记修订（快照 = 改之前）→ 重算图片引用。
 * 返回新修订号与写下的文档（外链图片地址可能被改写）。
 */
export async function writeCreative(ctx: Context, id: string, baseRev: number, next: OnsiteCreativeDoc, o: WriteOptions): Promise<{ rev: number; doc: OnsiteCreativeDoc; before: LoadedCreative }> {
  const before = await loadCreative(ctx, id, "edit");
  // 发布 / 更新投放进行中：写进 Ptengine 的就是确认卡上那一版，这时不能改（做完或放弃后再改，改了走「更新投放」；server/onsite/publish.ts）
  if (before.row.status === "publishing" || before.row.status === "updating") fail(409, "这条站内触达正在发布或更新投放：等这一次做完再改创意", undefined, { code: "onsite_busy", details: { status: before.row.status } });
  if (before.rev !== baseRev) staleRev(before.rev);
  const { localizeSource } = await import("../landing-pages/media.ts");
  const localized = await localizeSource(asUser(ctx), id, next.source, before.doc.source);
  const localizedB = next.variant ? await localizeSource(asUser(ctx), id, next.variant.source, before.doc.variant?.source ?? before.doc.source) : null;
  // 位置只在投放规则里（rules.placement）：写进对象存储的信封按规则收口，信封里给的位置不算数
  const checked = await checkedCreative({ ...next, source: localized.source, variant: localizedB ? { source: localizedB.source } : null });
  const doc = { ...checked, envelope: placed(before.row, checked.envelope) };
  const blob = await putBlob(ctx.workspaceId, encodeCreative(doc));
  const r = await repo(OnsiteMessages)
    .createQueryBuilder()
    .update()
    .set({ creativeSha: blob.sha, creativeRev: () => `"creativeRev" + 1`, updatedAt: now() })
    .where(`id = :id AND "workspaceId" = :ws AND "creativeRev" = :base`, { id, ws: ctx.workspaceId, base: baseRev })
    .execute();
  if (!r.affected) {
    const cur = await repo(OnsiteMessages).findOne({ where: { id, workspaceId: ctx.workspaceId }, select: { id: true, creativeRev: true } });
    staleRev(cur?.creativeRev ?? baseRev);
  }
  const rev = baseRev + 1;
  if (o.record !== false) {
    const { recordRevision } = await import("../modules/revisions.ts");
    await recordRevision(ctx, { assetId: id, rev, label: o.label, source: o.source, snapshot: encodeCreative(before.doc), sessionId: o.sessionId ?? null, ...(o.origin ? { origin: o.origin } : {}) });
  }
  const { syncReferences } = await import("../images/service.ts");
  await syncReferences(asUser(ctx), id, imageText(doc), { keep: () => revisionImageShas(ctx.workspaceId, id) }).catch((e) => console.warn("[onsite] 图片引用重算失败：" + (e instanceof Error ? e.message : String(e))));
  return { rev, doc, before };
}

/**
 * 编辑器保存（PUT /onsite-messages/:id/creative）：编辑器只改源、信封、底图；依据（AI 写的）保留现在的。
 * variant "b"：改的是 A/B「两版创意」的版本 B（信封、底图两版共用，照样能改）；还没有版本 B 时这一笔就建出来。
 */
export async function saveCreative(ctx: Context, id: string, input: { baseRev: number; source: string; envelope: unknown; backdrop?: OnsiteBackdrop | null; variant?: "b" }, ui: Locale): Promise<{ rev: number; source?: string }> {
  const cur = await loadCreative(ctx, id, "edit", ui);
  if (input.variant === "b") assertVariantAllowed(cur.row);
  const backdrop = input.backdrop === undefined ? cur.doc.backdrop : (decodeCreative(encodeCreative({ ...cur.doc, backdrop: input.backdrop }))?.backdrop ?? null);
  const b = input.variant === "b";
  // 版本 B：弹窗设置（信封）与底图两版共用，版本 B 视图的保存沿用原版的（与 AI 在版本 B 上改 frame 被拒同一条）
  const next: OnsiteCreativeDoc = b
    ? { ...cur.doc, variant: { source: input.source } }
    : { source: input.source, envelope: resolveFrame(input.envelope), basis: cur.doc.basis, backdrop, variant: cur.doc.variant };
  const w = await writeCreative(ctx, id, input.baseRev, next, { label: translate(ui, b ? msg("在编辑器里修改版本 B") : msg("在编辑器里修改")), source: "user" });
  await audit(ctx, "onsite_message.creative_save", id, { rev: w.rev, ...(b ? { variant: "b" } : {}) }).catch(() => undefined);
  const saved = b ? (w.doc.variant?.source ?? input.source) : w.doc.source;
  return { rev: w.rev, ...(saved !== input.source ? { source: saved } : {}) };
}

/** 视图（GET /onsite-messages/:id/creative） */
export async function creativeView(ctx: Context, id: string, ui: Locale): Promise<OnsiteCreativeView> {
  const c = await loadCreative(ctx, id, "view", ui);
  const pageId = (JSON.parse(c.row.pageRefs || "[]") as string[])[0] ?? null;
  return {
    id: c.row.id,
    name: c.name,
    rev: c.rev,
    form: c.row.form as OnsiteForm,
    status: c.row.status,
    permission: c.permission,
    source: c.doc.source,
    envelope: c.doc.envelope,
    basis: c.doc.basis,
    backdrop: c.doc.backdrop,
    target: pageId ? { kind: "page" as const, pageId } : { kind: "url" as const, url: c.row.siteUrl ?? "" },
    forms: await embeddedForms(ctx, visitorSources(c.doc).join("\n")),
    variant: c.doc.variant,
  };
}

/** 创意里嵌的 Kumi 表单（投放页签「目标」默认选它；看不到的不列） */
async function embeddedForms(ctx: Context, source: string): Promise<{ id: string; name: string }[]> {
  const { formCodesIn } = await import("../../shared/onsite/creative.ts");
  const codes = [...new Set(formCodesIn(source))];
  if (!codes.length) return [];
  const { In } = await import("typeorm");
  const { Forms } = await import("../db/entities.ts");
  const rows = await repo(Forms).find({ where: { workspaceId: ctx.workspaceId, code: In(codes) }, select: { id: true, code: true } });
  const out: { id: string; name: string }[] = [];
  for (const r of rows) {
    const a = await getAsset({ ...ctx, trusted: false }, r.id, { need: "view", kinds: ["form"], withData: false }).catch(() => null);
    if (a) out.push({ id: a.id, name: a.name });
  }
  return out;
}

/** 发布前检查 + 两端信封（GET …/creative/check、…/creative/envelope；Task 29 的发布编排同样调 buildEnvelope） */
export async function creativeEnvelope(ctx: Context, id: string, o: { variant?: boolean } = {}) {
  const c = await loadCreative(ctx, id, "view");
  const { buildEnvelope } = await import("./envelope.ts");
  // 版本 B：同一个信封套版本 B 的源（还没有版本 B 时就是原版的复制）
  const doc = o.variant ? { ...c.doc, source: c.doc.variant?.source ?? c.doc.source } : c.doc;
  return buildEnvelope(ctx, id, doc, { rev: c.rev, name: c.name, form: c.row.form as OnsiteForm });
}

/**
 * 画布底图（GET …/backdrop）：投到 Kumi 落地页时 = 这一页草稿现编的成品（与预览同一套编译；看不到页面时 null），
 * 投到客户站时 = 网址 + 人上传的截图（在创意的 backdrop 里）。
 */
/**
 * 底图只是展示：去掉成品里的脚本（组件运行时、JSON-LD 等）。画布里的底图帧本来就不给 allow-scripts，
 * 留着脚本只会让浏览器每条报一句「Blocked script execution」；页面布局不靠脚本（表单 iframe 在底图里本来就不加载）。
 */
export async function backdropDocument(html: string): Promise<string> {
  const { JSDOM } = await import("jsdom");
  const dom = new JSDOM(html);
  for (const s of dom.window.document.querySelectorAll("script")) s.remove();
  return dom.serialize();
}

export async function creativeBackdrop(ctx: Context, id: string): Promise<OnsiteBackdropView> {
  const c = await loadCreative(ctx, id, "view");
  const pageId = (JSON.parse(c.row.pageRefs || "[]") as string[])[0] ?? null;
  if (!pageId) return { kind: "site", url: c.row.siteUrl ?? "", image: c.doc.backdrop?.image ?? null };
  try {
    const { loadPage } = await import("../landing-pages/service.ts");
    const { row } = await loadPage(asUser(ctx), pageId, "view");
    const { compileFor } = await import("../landing-pages/compile.ts");
    const out = await compileFor(asUser(ctx), row.draft);
    const name = (await repo(Assets).findOne({ where: { id: pageId }, select: { id: true, name: true } }))?.name ?? null;
    return { kind: "page", pageId, name, html: out.document ? await backdropDocument(out.document) : null };
  } catch {
    return { kind: "page", pageId, name: null, html: null };
  }
}

// ── 访客读图 ─────────────────────────────────────────────────────────

/** 每个 IP 每分钟最多读多少次弹窗图片（跨节点共享计数；一个弹窗只有几张图、地址带内容哈希长缓存，正常访客远到不了） */
const IMAGE_PER_IP_PER_MIN = 300;
/**
 * 访客能读到的图（文件名 <sha>.<ext> → 类型）随行缓存：键带现行创意的内容哈希与「版本 B 在不在投」，行一改键就变——
 * 不会读到旧集合，跨节点也不用另发失效通知；这条删了由每次按 id 读行兜住（404）。10 分钟过期只为回收内存。
 */
const imageAllow = new ExpiringMap<{ files: Map<string, string>; until: number }>((v) => v.until, { max: 2000 });
const IMAGE_ALLOW_TTL_MS = 10 * 60_000;

async function allowedImages(row: Pick<OnsiteMessageRow, "id" | "workspaceId" | "creativeSha" | "publishedSpec">): Promise<Map<string, string>> {
  if (!row.creativeSha) return new Map();
  const live = variantLive(row);
  const key = `${row.id}:${row.creativeSha}:${live ? 1 : 0}`;
  const hit = imageAllow.get(key);
  if (hit) return hit.files;
  // 只出现行创意的源里引用到的图：画布底图（客户站截图）同样登记在这条名下（防回收、协作者能看），但它不是访客该看到的东西
  const text = await getBlobText(row.workspaceId, row.creativeSha).catch(() => null);
  const refs = text === null ? [] : imageRefsIn(visitorSources(decodeCreative(text), live).join("\n"));
  const files = new Map<string, string>();
  if (refs.length) {
    const media = await repo(ModuleMedia).find({ where: { workspaceId: row.workspaceId, ownerAssetId: row.id, sha256: In([...new Set(refs.map((r) => r.sha))]) }, select: { sha256: true, mime: true } });
    const mime = new Map(media.map((m) => [m.sha256, m.mime]));
    for (const r of refs) if (mime.has(r.sha) && IMAGE_EXT[mime.get(r.sha)!] === r.ext) files.set(`${r.sha}.${r.ext}`, mime.get(r.sha)!);
  }
  // 创意读不到（对象存储暂时出错）不缓存：下一次再读
  if (text !== null) imageAllow.set(key, { files, until: Date.now() + IMAGE_ALLOW_TTL_MS });
  return files;
}

/**
 * GET /o/:id/img/<sha>.<ext>：弹窗里的图片（访客在客户站上看到的弹窗从这里读图，匿名）。只出现行创意的源里引用到、登记在这条站内触达名下（module_media）、
 * 扩展名与存下的类型一致的图；这条彻底删了就 404。按 IP 限流（跨节点共享）。长缓存（地址带内容哈希），跨源可读。
 */
export async function handleOnsiteImage(req: IncomingMessage, res: ServerResponse, id: string, file: string): Promise<void> {
  const notFound = () => {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
    res.end("Not found");
  };
  const m = IMAGE_FILE_RE.exec(file);
  if (!m) return notFound();
  const rl = await rateLimit(`onsite-img:ip:${clientIp(req)}`, IMAGE_PER_IP_PER_MIN, 60_000);
  if (!rl.ok) {
    res.writeHead(429, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", "Retry-After": String(rl.retryAfter), "X-Content-Type-Options": "nosniff" });
    res.end("Too many requests");
    return;
  }
  const row = await repo(OnsiteMessages).findOne({ where: { id }, select: { id: true, workspaceId: true, creativeSha: true, publishedSpec: true } });
  const mime = row ? (await allowedImages(row)).get(`${m[1]}.${m[2]}`) : undefined;
  const bytes = mime ? await readStoredBytes({ workspaceId: row!.workspaceId } as Context, m[1]!).catch(() => null) : null;
  if (!bytes) return notFound();
  res.removeHeader("X-Frame-Options");
  res.writeHead(200, {
    "Content-Type": mime!,
    "Content-Length": String(bytes.byteLength),
    "Cache-Control": "public, max-age=31536000, immutable",
    "X-Content-Type-Options": "nosniff",
    "X-Robots-Tag": "noindex",
    "Cross-Origin-Resource-Policy": "cross-origin",
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
  });
  res.end(req.method === "HEAD" ? undefined : bytes);
}

// ── AI 编辑层 ────────────────────────────────────────────────────────

type Node = { id: string; tag: string; type?: string; name?: string; text?: string; action?: string; children?: Node[] };

/** 给 AI 看的结构（弹窗里元素不多，整棵给）：data-pt-id、标签、类型、名字、文字、按钮动作 */
function outlineOfCreative(doc: Document): Node[] {
  const walk = (el: Element): Node => {
    const node: Node = { id: el.getAttribute("data-pt-id") ?? "", tag: el.tagName.toLowerCase() };
    const type = el.getAttribute("data-pt-type");
    if (type) node.type = type;
    const name = el.getAttribute("data-pt-name");
    if (name) node.name = name;
    if (el.matches(CLOSE_SELECTOR)) node.action = "close";
    else if (el.getAttribute("href")) node.action = `link ${el.getAttribute("href")!.slice(0, 120)}`;
    if (el.getAttribute("data-pt-component-id")) node.type = `component:${el.getAttribute("data-pt-component-id")}`;
    const kids = Array.from(el.children).filter((c) => c.hasAttribute("data-pt-id") && !c.hasAttribute("data-pt-wrap"));
    const wrapKids = Array.from(el.children).filter((c) => c.hasAttribute("data-pt-wrap"));
    const all = [...kids, ...wrapKids.flatMap((w) => Array.from(w.querySelectorAll(":scope > [data-pt-wrap] > [data-pt-id], :scope > [data-pt-id]")).filter((x) => !x.hasAttribute("data-pt-wrap")))];
    if (all.length && !el.hasAttribute("data-pt-component")) node.children = all.map(walk);
    else {
      const text = (el.textContent ?? "").replace(/\s+/g, " ").trim();
      if (text) node.text = text.slice(0, 160);
      const src = el.querySelector("img")?.getAttribute("src") ?? (el.tagName === "IMG" ? el.getAttribute("src") : null);
      if (src) node.text = `${node.text ? node.text + " " : ""}[img ${src.slice(0, 120)}]`;
    }
    return node;
  };
  return [walk(doc.body)];
}

/** module_edit 的 change 里要改的位置（{ placement: "center" | "bottom_right" | "top" | "bottom" }，可与 frame 一起给） */
const placementChange = (change: unknown): string | null => {
  const p = change && typeof change === "object" && !Array.isArray(change) ? (change as { placement?: unknown }).placement : undefined;
  return typeof p === "string" ? p : null;
};

/** module_edit 的 change 是不是改信封（{ frame: {…} }） */
const frameChange = (change: unknown): Record<string, unknown> | null => {
  const c = change && typeof change === "object" && !Array.isArray(change) ? (change as { frame?: unknown }).frame : undefined;
  return c && typeof c === "object" && !Array.isArray(c) ? (c as Record<string, unknown>) : null;
};

export const onsiteCreativeAdapter: ModuleAdapter<unknown> = {
  id: "landing_page",
  async create() {
    // i18n-ignore：给模型看的拒绝原因（工具层翻成工具结果）
    fail(400, "站内触达不用 module_create 建：在资产库「新建 › 站内触达」或从本体人群 / 企划画像出发新建", undefined, { code: "onsite_create_elsewhere" });
  },
  async read(ctx, id, q) {
    const c = await loadCreative(ctx, id, "view");
    const { core } = await import("../landing-pages/core.ts");
    const b = q?.variant === "b";
    // 版本 B 还没有时读到的是原版的复制（第一次改它时就建出来）
    const doc = core.parse(b ? (c.doc.variant?.source ?? c.doc.source) : c.doc.source);
    const part = q?.part?.trim();
    if (part === "frame") return { rev: c.rev, content: { form: c.row.form, frame: c.doc.envelope } };
    if (part === "theme") return { rev: c.rev, content: { theme: doc.querySelector('style[data-pt-id="theme"]')?.textContent ?? "" } };
    if (part) {
      const el = core.guards.findById(doc, part);
      if (!el) fail(404, "页面里没有 data-pt-id 为「{id}」的元素", { id: part.slice(0, 80) }, { code: "part_not_found" });
      return { rev: c.rev, content: { id: part, html: core.serialize(el!) } };
    }
    return {
      rev: c.rev,
      content: {
        kind: "onsite_message",
        form: c.row.form,
        frame: c.doc.envelope,
        theme: doc.querySelector('style[data-pt-id="theme"]')?.textContent ?? "",
        outline: outlineOfCreative(doc),
        basis: c.doc.basis ? { line: c.doc.basis.line, evidence: c.doc.basis.evidence.map((e) => e.label) } : null,
        ...(b ? { variant: "b", variantExists: !!c.doc.variant } : c.doc.variant ? { hasVariantB: true } : {}),
        // i18n-ignore：给模型看的说明
        note: b
          ? "这是站内触达 A/B「两版创意」的版本 B：只改文案、图片、按钮这些内容（op 数组，与原版同一套写法）；弹窗设置与位置两版共用，在原版里改。关闭按钮必须保留。"
          : "这是站内触达（弹窗 / 悬浮条）的创意，按技能 onsite-messaging 改：change 是作用在这份源上的 op 数组（与落地页同一套），或 { frame: {...} } 改遮罩、宽度、背景、圆角、内边距，或 { placement } 改位置（写进投放规则）。关闭按钮（data-pt-href=popup:close）必须保留。",
      },
    };
  },
  async applyChange(ctx, id, baseRev, change, label, meta) {
    const b = meta?.variant === "b";
    const ui = await userLocale(ctx.userId);
    const cur = await loadCreative(ctx, id, "edit", ui);
    if (b) assertVariantAllowed(cur.row);
    if (cur.rev !== baseRev) staleRev(cur.rev);
    const fc = frameChange(change);
    const pc = placementChange(change);
    // i18n-ignore：给模型看的拒绝原因
    if (b && (fc || pc)) fail(400, "弹窗设置与位置是原版和版本 B 共用的：不带 variant（在原版上）改，两版一起生效", undefined, { code: "onsite_variant_shared" });
    if (fc || pc) {
      // 位置是投放规则的一项（rules.placement，与冲突检查同一份）：用 { placement } 改，写进规则（只在草稿 / 已停止），不进创意修订、不在撤销里
      // i18n-ignore：给模型看的拒绝原因
      if (fc && "position" in fc) fail(400, "位置不在 frame 里改：用 { placement: \"center\" | \"bottom_right\" }（悬浮条 \"top\" | \"bottom\"）写进投放规则", undefined, { code: "onsite_position_in_rules" });
      let placement: { before: string; after: string; at: number } | null = null;
      if (pc) {
        const form = cur.row.form as OnsiteForm;
        // i18n-ignore：给模型看的拒绝原因
        if (!ONSITE_PLACEMENTS[form].includes(pc)) fail(400, "这种形式的位置只能是 {list}", { list: ONSITE_PLACEMENTS[form].join(" / ") }, { code: "onsite_position_in_rules" });
        const rules = parseRules(cur.row.rules);
        if (!rules) fail(409, "这条的投放规则读不出来，先在「投放」里改好规则", undefined, { code: "onsite_rules_invalid" });
        if (rules!.placement !== pc) {
          const r = await (await import("./rules.ts")).setOnsiteTargeting(ctx, id, { rules: { ...rules!, placement: pc as never } }, ui);
          placement = { before: rules!.placement, after: pc, at: r.view.updatedAt };
        }
      }
      const envelope = resolveFrame({ ...cur.doc.envelope, ...(fc ?? {}) });
      const changed = Object.keys(fc ?? {}).filter((k) => JSON.stringify((cur.doc.envelope as Record<string, unknown>)[k]) !== JSON.stringify((envelope as Record<string, unknown>)[k]));
      // 位置事件走自己的序号（规则的 updatedAt），不占创意修订号：只改位置不写创意、不记修订
      const placed = placement ? { placement: placement.after, placementBefore: placement.before, placementAt: placement.at } : {};
      const summary = [
        ...(changed.length ? [translate(ui, msg("改了弹窗设置：{list}"), { list: changed.join("、") })] : []),
        ...(placement ? [translate(ui, msg("位置改成了 {placement}：写进投放规则，不在撤销里"), { placement: placement.after })] : []),
      ];
      if (!changed.length) return { rev: cur.rev, summary: summary.length ? summary : [translate(ui, "没有变化")], event: placed };
      const w = await writeCreative(ctx, id, baseRev, { ...cur.doc, envelope }, { label, source: "ai", sessionId: meta?.sessionId ?? null, record: false });
      return { rev: w.rev, summary, event: { frame: true, envelope: w.doc.envelope, ...placed } };
    }
    const { requireGolden } = await import("../landing-pages/core.ts");
    await requireGolden();
    const { applyOps, OPS_EXAMPLE, OPS_SHAPE } = await import("../landing-pages/ops.ts");
    const { opsOf, opsSummary } = await import("../landing-pages/adapter.ts");
    const { localizeOps } = await import("../landing-pages/media.ts");
    const base = b ? (cur.doc.variant?.source ?? cur.doc.source) : cur.doc.source;
    const r = applyOps(base, await localizeOps(asUser(ctx), id, opsOf(change), base));
    if (!r.ok) {
      const shape = r.code === "INVALID_OPS" || r.code === "INVALID_OP" ? { expected: OPS_SHAPE, example: OPS_EXAMPLE } : {};
      fail(400, "这笔改动没有生效：第 {n} 步没通过校验（{code}），整笔都没有改", { n: r.index + 1, code: r.code }, { code: "invalid_ops", details: { index: r.index, rule: r.code, ...(r.ptId ? { ptId: r.ptId } : {}), ...(r.params ? { params: r.params } : {}), ...shape } });
    }
    const w = await writeCreative(ctx, id, baseRev, b ? { ...cur.doc, variant: { source: r.source } } : { ...cur.doc, source: r.source }, { label, source: "ai", sessionId: meta?.sessionId ?? null, record: false });
    const saved = b ? w.doc.variant?.source : w.doc.source;
    const tag = b ? { variant: "b" } : {};
    // 外链图片被改写过：编辑器整份载入（推给它的 op 与库里不一致）
    if (saved !== r.source) return { rev: w.rev, summary: opsSummary(ui, r.ops), event: { reload: true, ...tag } };
    const summary = opsSummary(ui, r.ops);
    return { rev: w.rev, summary: summary.length ? summary : [translate(ui, "没有变化")], event: { ops: r.ops, ...tag } };
  },
  async snapshot(ctx, id) {
    const c = await loadCreative(ctx, id, "view");
    return { rev: c.rev, snapshot: encodeCreative(c.doc) };
  },
  async restore(ctx, id, snapshot, baseRev) {
    const doc = decodeCreative(snapshot);
    if (!doc) fail(400, "这一版创意读不出来，撤回不了", undefined, { code: "onsite_creative_unreadable" });
    const w = await writeCreative(ctx, id, baseRev, doc!, { label: "", source: "ai", record: false });
    return { rev: w.rev, event: { reload: true } };
  },
  async publish() {
    // i18n-ignore：给模型看的拒绝原因
    fail(400, "站内触达的发布在编辑页右上角「发布…」（会出发布确认卡），不经 module_publish", undefined, { code: "onsite_publish_elsewhere" });
  },
  async publishPreview() {
    // i18n-ignore：给模型看的拒绝原因
    fail(400, "站内触达的发布在编辑页右上角「发布…」（会出发布确认卡），不经 module_publish", undefined, { code: "onsite_publish_elsewhere" });
  },
  async stats() {
    return null;
  },
};

registerModuleDocument(ONSITE_KIND, onsiteCreativeAdapter);

export type { OnsiteBasis };

/**
 * 答卷来源核对（server/forms/public.ts）：meta.onsite 写的那条站内触达在同一个工作空间、创意里嵌的就是这份表单才算——
 * 弹窗里的 Kumi 表单按 Kumi 答卷给站内触达计数（不进 Ptengine 施策报告），来源要可信。
 */
export async function onsiteEmbedsForm(workspaceId: string, onsiteId: string, formCode: string): Promise<boolean> {
  const row = await repo(OnsiteMessages).findOne({ where: { id: onsiteId, workspaceId }, select: { id: true, creativeSha: true, publishedSpec: true } });
  if (!row?.creativeSha) return false;
  const doc = decodeCreative(await getBlobText(workspaceId, row.creativeSha).catch(() => ""));
  return !!doc && visitorSources(doc, variantLive(row)).some((src) => formCodesIn(src).includes(formCode));
}
