/**
 * 表单服务（设计 docs/superpowers/specs/2026-11-18-official-modules-design.md §5、§7）：草稿、修订号、版本、发布、回滚、状态、预览链接、提交密钥。
 * 语义照 survey-form 的 backend/src/{index,db,preview}.ts，存储换成 Kumi 的 forms / form_versions / form_responses，权限走资产 ACL。
 *
 * 约定：
 * - 一份表单 = assets 表一行（kind "form"，明细 null）+ forms 一行（id 相同）。读写先 getAsset（没权限 404、只有查看权限 403），写再 requireEdit。
 * - 草稿是唯一真相，draftRev 是乐观锁。所有草稿写入（编辑器保存、AI 编辑、撤回、回滚）都是一条带 draftRev 条件的 UPDATE，
 *   0 行受影响 = 别处先改了 → staleRev(当前修订号)。编辑器保存成功后记一条 source "user" 的修订（快照是改之前的草稿），module_undo 据此认出人手改过。
 * - forms.settings（FormSettings：收集规则、自定义事件、本体开关）立即生效、不进版本；读草稿时 draft.settings / draft.events 由它覆盖。
 * - 公开码 code 首次发布时生成（10 位小写字母数字，之后不变）；没发布过时库里是占位值 "~<id>"（列非空且唯一），对外一律 null。
 * - 提交密钥只存哈希（submitKeyHash），明文只在生成时返回一次。
 */
import { randomBytes } from "node:crypto";
import { In } from "typeorm";
import { repo } from "../db/data-source.ts";
import { Forms, FormResponses, FormVersions, ModuleRevisions, Users, type FormRow, type FormVersionRow } from "../db/entities.ts";
import { getBlobText, putBlob } from "../blobs/store.ts";
import { imageRefsIn } from "../../shared/images.ts";
import { fail, now, requireEdit, sha, transaction, type Context } from "../store";
import { createAsset, getAsset, type LoadedAsset } from "../assets/repo.ts";
import { findVisible } from "../assets/query.ts";
import { atLeast, type Level } from "../assets/acl.ts";
import { staleRev } from "../modules/adapter.ts";
import { recordRevision } from "../modules/revisions.ts";
import { allQuestions, createBlankForm, isLocale, KEY_PATTERN, normalizeForm, type FormDef, type Locale } from "../../shared/forms/form.ts";
import { issueMessage, lintForm, type FormIssue } from "../../shared/forms/lint.ts";
import { buildTemplate, isTemplateId, type TemplateId } from "../../shared/forms/templates.ts";
import { diffForms, editableOf } from "../../shared/forms/aiEdit.ts";
import { formDiffSummary } from "../../shared/forms/diff.ts";
import type { FormRecord, FormSettings, FormStatus, FormSummary, FormVersionDiff, FormVersionInfo } from "../../shared/forms/api.ts";
import { normalizeLocale, translate, type Locale as UiLocale } from "../../shared/i18n/index.ts";

const asUser = (ctx: Context): Context => ({ ...ctx, trusted: false });

/** 没有请求可看时（Agent 工具）按用户设置的界面语言写给人看的话 */
export async function userLocale(userId: string): Promise<UiLocale> {
  const u = await repo(Users).findOne({ where: { id: userId }, select: { id: true, locale: true } });
  return normalizeLocale(String(u?.locale ?? "")) ?? "zh";
}

// ── 随机码 ─────────────────────────────────────────────────────────────

const LOWER_ALNUM = "abcdefghijklmnopqrstuvwxyz0123456789";
const ALNUM = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
/** 均匀分布的随机串（拒绝采样，避免取模偏差） */
function randomFrom(alphabet: string, len: number): string {
  const limit = 256 - (256 % alphabet.length);
  let out = "";
  while (out.length < len) for (const b of randomBytes(len * 2)) if (b < limit && out.length < len) out += alphabet[b % alphabet.length];
  return out;
}
export const PUBLIC_CODE_RE = /^[a-z0-9]{10}$/;
export const PREVIEW_TOKEN_RE = /^[A-Za-z0-9]{24}$/;
const newPublicCode = () => randomFrom(LOWER_ALNUM, 10);
const newPreviewToken = () => randomFrom(ALNUM, 24);
const newSubmitKey = () => `sk_${randomFrom(ALNUM, 24)}`;
export const hashSubmitKey = (key: string) => sha(`kumi-form-submit-key:${key}`);
const placeholderCode = (id: string) => `~${id}`;
export const isPublicCode = (code: string | null | undefined): code is string => !!code && PUBLIC_CODE_RE.test(code);

// ── 定义与设置 ─────────────────────────────────────────────────────────

const MAX_DRAFT_BYTES = 512 * 1024;

/** 保存草稿时的结构校验：形状对、字段名合法且唯一、不超大（照 survey-form checkDraft）。返回规范化后的定义 */
export function checkDraft(raw: unknown): FormDef {
  if (!raw || typeof raw !== "object") fail(400, "草稿格式不对");
  const d = raw as Partial<FormDef>;
  if (!Array.isArray(d.steps) || !Array.isArray(d.endings) || !isLocale(d.defaultLocale)) fail(400, "草稿格式不对");
  for (const s of d.steps) if (!s || typeof s.id !== "string" || !Array.isArray(s.items)) fail(400, "草稿格式不对");
  const def = normalizeForm(d as FormDef);
  if (Buffer.byteLength(JSON.stringify(def)) > MAX_DRAFT_BYTES) fail(400, "表单太大了（超过 512KB），请减少题目或选项");
  const seen = new Set<string>();
  for (const { q } of allQuestions(def)) {
    if (!KEY_PATTERN.test(q.key)) fail(400, "字段名「{key}」不合法：只能用小写字母、数字和下划线，并以字母开头", { key: String(q.key).slice(0, 60) });
    if (seen.has(q.key)) fail(400, "字段名「{key}」重复了，每道题的字段名必须唯一", { key: q.key });
    seen.add(q.key);
  }
  return def;
}

/** 补齐缺省的设置（收集规则与事件借 normalizeForm 补，本体开关默认开） */
export function normalizeSettings(raw: any): FormSettings {
  const f = normalizeForm({ ...createBlankForm("zh-CN"), settings: raw?.collect ?? {}, events: Array.isArray(raw?.events) ? raw.events : [] } as FormDef);
  return { collect: f.settings, events: f.events, ontology: { responses: raw?.ontology?.responses !== false, leads: raw?.ontology?.leads !== false } };
}

export function settingsOf(row: Pick<FormRow, "settings">): FormSettings {
  try {
    return normalizeSettings(JSON.parse(row.settings || "{}"));
  } catch {
    return normalizeSettings({});
  }
}

const withSettings = (def: FormDef, s: FormSettings): FormDef => normalizeForm({ ...def, settings: s.collect, events: s.events });

/** 带草稿正文的表单行：草稿 JSON 在对象存储里（draftSha），读的时候取回（按 sha 有进程内缓存） */
export type FormDraftRow = FormRow & { draft: string };

export async function withDraft(row: FormRow): Promise<FormDraftRow> {
  return { ...row, draft: await getBlobText(row.workspaceId, row.draftSha) };
}

/** 版本定义（对象存储里） */
const versionDefText = (v: Pick<FormVersionRow, "workspaceId" | "defSha">): Promise<string> => getBlobText(v.workspaceId, v.defSha);

/** 当前草稿（设置已覆盖进去） */
export function draftOf(row: { draft: string; settings: string }): FormDef {
  return withSettings(JSON.parse(row.draft) as FormDef, settingsOf(row));
}

// ── 读 ─────────────────────────────────────────────────────────────────

export type LoadedForm = { asset: LoadedAsset; row: FormDraftRow };

/** 按资产权限取一份表单：没权限 404、只有查看权限却要 edit 时 403；写操作（need edit）还要编辑者以上 */
export async function loadForm(ctx: Context, id: string, need: Level = "view"): Promise<LoadedForm> {
  const asset = await getAsset(asUser(ctx), String(id ?? ""), { need, kinds: ["form"], withData: false });
  if (need !== "view") requireEdit(ctx);
  const row = await repo(Forms).findOneBy({ id: asset.id, workspaceId: ctx.workspaceId });
  if (!row) fail(404, "找不到资产，或资产不属于当前工作空间");
  return { asset, row: await withDraft(row!) };
}

export async function completesOf(workspaceId: string, formId: string): Promise<number> {
  return repo(FormResponses).count({ where: { workspaceId, formId, status: "complete" } });
}

async function latestVersion(row: FormRow): Promise<{ version: number; def: FormDef } | null> {
  if (!row.publishedVersion) return null;
  const v = await repo(FormVersions).findOneBy({ formId: row.id, version: row.publishedVersion });
  return v ? { version: v.version, def: normalizeForm(JSON.parse(await versionDefText(v)) as FormDef) } : null;
}

/** 对外的定义：最新发布版本 + 当前设置（收集规则、事件立即生效、不进版本）。没发布过 null */
export async function publishedDef(row: FormRow): Promise<{ version: number; def: FormDef } | null> {
  const latest = await latestVersion(row);
  return latest ? { version: latest.version, def: withSettings(latest.def, settingsOf(row)) } : null;
}

/** 由手动状态 + 当前收集规则算出对外状态（照 survey-form effectiveStatus） */
export function effectiveStatus(row: Pick<FormRow, "status" | "publishedVersion">, s: FormSettings, completes: number): { status: FormStatus; closedReason: "deadline" | "limit" | null } {
  if (!row.publishedVersion || row.status === "draft") return { status: "draft", closedReason: null };
  if (row.status === "paused") return { status: "paused", closedReason: null };
  if (s.collect.closesAt && Date.parse(s.collect.closesAt) <= Date.now()) return { status: "closed", closedReason: "deadline" };
  if (s.collect.maxResponses && completes >= s.collect.maxResponses) return { status: "closed", closedReason: "limit" };
  return { status: "collecting", closedReason: null };
}

export const formPageUrl = (base: string, code: string) => `${base}/f/${code}`;

/** 转发请求头的值可能是对方接口的凭据：没有编辑权限的人只看到名字 */
const MASK = "••••••";
function maskForward(s: FormSettings["collect"]): FormSettings["collect"] {
  return { ...s, forward: { ...s.forward, headers: s.forward.headers.map((h) => ({ name: h.name, value: h.value ? MASK : "" })) } };
}

export async function formRecord(ctx: Context, f: LoadedForm, base: string): Promise<FormRecord> {
  const { asset, row } = f;
  const canEdit = atLeast(asset.permission, "edit") && ctx.role !== "viewer" && ctx.role !== "member";
  let settings = settingsOf(row);
  let draft = draftOf(row);
  if (!canEdit) {
    settings = { ...settings, collect: maskForward(settings.collect) };
    draft = { ...draft, settings: maskForward(draft.settings) };
  }
  const completes = await completesOf(ctx.workspaceId, row.id);
  const { status, closedReason } = effectiveStatus(row, settings, completes);
  const latest = await latestVersion(row);
  const code = isPublicCode(row.code) ? row.code : null;
  return {
    id: row.id,
    name: asset.name,
    draft,
    draftRev: row.draftRev,
    status,
    closedReason,
    code,
    publishedVersion: row.publishedVersion,
    settings,
    links: code ? { page: formPageUrl(base, code), submitApi: `${base}/api/public/forms/${code}/responses` } : null,
    hasSubmitKey: !!row.submitKeyHash,
    hasUnpublishedChanges: !!latest && JSON.stringify(editableOf(latest.def)) !== JSON.stringify(editableOf(draftOf(row))),
    responses: completes,
    permission: asset.permission,
    updatedAt: row.updatedAt,
  };
}

export async function getForm(ctx: Context, id: string, base: string): Promise<FormRecord> {
  return formRecord(ctx, await loadForm(ctx, id), base);
}

export async function listForms(ctx: Context): Promise<FormSummary[]> {
  const assets = await findVisible(asUser(ctx), { kinds: ["form"] });
  if (!assets.length) return [];
  const ids = assets.map((a) => a.id);
  const rows = new Map((await repo(Forms).findBy({ workspaceId: ctx.workspaceId, id: In(ids) })).map((r) => [r.id, r]));
  const counts = new Map<string, number>();
  const grouped = await repo(FormResponses)
    .createQueryBuilder("r")
    .select("r.formId", "formId")
    .addSelect("COUNT(*)", "n")
    .where("r.workspaceId = :ws AND r.status = :st AND r.formId IN (:...ids)", { ws: ctx.workspaceId, st: "complete", ids })
    .groupBy("r.formId")
    .getRawMany<{ formId: string; n: string | number }>();
  for (const g of grouped) counts.set(g.formId, Number(g.n));
  // 列表的「所有者」列（src/features/modules/ModuleListPage.tsx）
  const ownerIds = [...new Set(assets.map((a) => a.ownerId))];
  const owners = new Map((await repo(Users).find({ where: { id: In(ownerIds) }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
  const out: FormSummary[] = [];
  for (const a of assets) {
    const row = rows.get(a.id);
    if (!row) continue;
    const settings = settingsOf(row);
    const responses = counts.get(a.id) ?? 0;
    let questionCount = 0;
    try {
      questionCount = allQuestions(draftOf(await withDraft(row))).length;
    } catch {
      /* 坏数据不挡列表 */
    }
    out.push({ id: a.id, name: a.name, status: effectiveStatus(row, settings, responses).status, publishedVersion: row.publishedVersion, questionCount, responses, ownerName: owners.get(a.ownerId) ?? "", updatedAt: row.updatedAt });
  }
  return out.sort((x, y) => y.updatedAt - x.updatedAt);
}

// ── 建 ─────────────────────────────────────────────────────────────────

/** Kumi 界面语言 → 表单默认语言 */
export function formLocaleOf(l: string | undefined): Locale {
  if (isLocale(l)) return l;
  return l === "en" ? "en-US" : l === "ja" ? "ja-JP" : "zh-CN";
}

export async function createForm(ctx: Context, input: { name: string; template?: TemplateId; def?: unknown; locale?: Locale }, ui: UiLocale): Promise<{ id: string; rev: number }> {
  requireEdit(ctx);
  const name = String(input.name ?? "").trim().slice(0, 200) || translate(ui, "未命名表单");
  const locale = formLocaleOf(input.locale);
  let def: FormDef;
  if (input.def !== undefined) def = checkDraft(input.def);
  else if (isTemplateId(input.template)) {
    def = buildTemplate(input.template, locale);
    def.title = { ...def.title, [locale]: name };
  } else def = createBlankForm(locale, name);
  // 新建（导入文件、带 def 建、AI 新建）一律不带出站设置：答卷转发与推送到 Shopify 只能在 PUT /forms/:id/settings 里打开
  // （那里按操作人的权限校验集成并记审计），免得一份伪造的文件借别人的集成凭据往外发
  const { forward: _forward, shopify: _shopify, ...collect } = def.settings;
  def = { ...def, settings: collect as FormDef["settings"] };
  const settings = normalizeSettings({ collect, events: def.events });
  // 先存内容、再写库：库里只有 sha（对象存储里多出的无主内容由保留期回收）
  const ref = await putBlob(ctx.workspaceId, JSON.stringify(def));
  return transaction(async () => {
    const a = await createAsset(asUser(ctx), "form", name, null);
    await repo(Forms).insert({
      id: a.id,
      workspaceId: ctx.workspaceId,
      draftSha: ref.sha,
      draftSize: ref.size,
      draftRev: 1,
      code: placeholderCode(a.id),
      status: "draft",
      publishedVersion: null,
      settings: JSON.stringify(settings),
      submitKeyHash: null,
      previewToken: null,
      updatedAt: now(),
    });
    return { id: a.id, rev: 1 };
  }).then(async (r) => {
    await syncFormImages(ctx, r.id, def).catch((e) => console.warn("[forms] 重算图片引用失败：" + (e instanceof Error ? e.message : String(e))));
    return r;
  });
}

// ── 草稿 ───────────────────────────────────────────────────────────────

/**
 * 条件写草稿：只有修订号还是 baseRev 才写（同一条 UPDATE，不会「先读后写」之间被插队），修订号 +1。
 * 0 行受影响 → staleRev(现在的修订号)。返回新修订号。
 */
export async function writeDraft(ctx: Context, id: string, baseRev: number, def: FormDef): Promise<number> {
  // 先把内容存进对象存储，再条件更新 sha（修订号语义不变；没写成的内容由保留期回收）
  const ref = await putBlob(ctx.workspaceId, JSON.stringify(def));
  const r = await repo(Forms)
    .createQueryBuilder()
    .update()
    .set({ draftSha: ref.sha, draftSize: ref.size, draftRev: () => `"draftRev" + 1`, updatedAt: now() })
    .where(`id = :id AND "workspaceId" = :ws AND "draftRev" = :rev`, { id, ws: ctx.workspaceId, rev: baseRev })
    .execute();
  if (!r.affected) {
    const cur = await repo(Forms).findOne({ where: { id, workspaceId: ctx.workspaceId }, select: { id: true, draftRev: true } });
    if (!cur) fail(404, "找不到资产，或资产不属于当前工作空间");
    staleRev(cur.draftRev);
  }
  // 引用了哪些图片资产（匿名填写页读图、资产库「被谁用着」）；失败只记日志，草稿已经存上了（与落地页一致）
  await syncFormImages(ctx, id, def).catch((e) => console.warn("[forms] 重算图片引用失败：" + (e instanceof Error ? e.message : String(e))));
  return baseRev + 1;
}

/** 各版本与修订快照里用到的图（引用不删：已发布的填写页、回滚、撤回要用） */
async function formHistoryImageShas(workspaceId: string, formId: string): Promise<Set<string>> {
  const versions = await repo(FormVersions).find({ where: { workspaceId, formId }, select: { formId: true, version: true, defSha: true } });
  const revs = await repo(ModuleRevisions).find({ where: { workspaceId, assetId: formId }, select: { assetId: true, rev: true, snapshotSha: true } });
  // 内容在对象存储里：同一份只读一次（读有进程内缓存）。读失败直接抛：syncReferences 接住后这次只登记新引用、不删旧引用
  const shas = [...new Set([...versions.map((v) => v.defSha), ...revs.map((r) => r.snapshotSha)].filter(Boolean))];
  const texts = await Promise.all(shas.map((sha) => getBlobText(workspaceId, sha)));
  return new Set(texts.flatMap((t) => imageRefsIn(t).map((x) => x.sha)));
}

/**
 * 按草稿重算这份表单引用的图片（资产库里的图：图片题选项、开始页 / 结束页的图；设计 2026-11-19 §3）。
 * 登记了的图匿名访客才能经 /f/<公开码>/img/… 读到（server/forms/public.ts）。外链 https 图片不登记。
 */
export async function syncFormImages(ctx: Context, formId: string, def: FormDef): Promise<void> {
  const { syncReferences } = await import("../images/service.ts");
  await syncReferences(ctx, formId, JSON.stringify(def), { keep: () => formHistoryImageShas(ctx.workspaceId, formId) });
}

/** 编辑器保存草稿（PUT /draft）：写成功后记一条 source "user" 的修订，快照是改之前的草稿 */
export async function saveDraft(ctx: Context, id: string, baseRev: number, raw: unknown, ui: UiLocale): Promise<{ rev: number }> {
  const { row } = await loadForm(ctx, id, "edit");
  if (row.draftRev !== baseRev) staleRev(row.draftRev);
  const def = checkDraft(raw);
  const rev = await writeDraft(ctx, row.id, baseRev, def);
  await recordRevision(ctx, { assetId: row.id, rev, label: translate(ui, "编辑器里的修改"), source: "user", snapshot: row.draft });
  return { rev };
}

// ── 设置 ───────────────────────────────────────────────────────────────

/** 改发布设置（部分字段）：立即生效；转发地址、事件名等不合法时 400 */
export async function updateSettings(ctx: Context, id: string, patch: { collect?: Record<string, unknown>; events?: unknown[]; ontology?: Partial<FormSettings["ontology"]> }, ui: UiLocale): Promise<void> {
  const { row } = await loadForm(ctx, id, "edit");
  const cur = settingsOf(row);
  const collect = { ...cur.collect, ...(patch.collect ?? {}), forward: { ...cur.collect.forward, ...((patch.collect?.forward as object) ?? {}) } };
  const next = normalizeSettings({ collect, events: patch.events ?? cur.events, ontology: { ...cur.ontology, ...(patch.ontology ?? {}) } });
  // 推送到 Shopify：打开或换集成时按操作人的权限校验集成（server/forms/shopify.ts checkShopifySettings），没选时存下唯一能用的那个
  if (patch.collect && "shopify" in patch.collect) next.collect.shopify = await (await import("./shopify.ts")).checkShopifySettings(ctx, row.id, cur.collect.shopify, next.collect.shopify);
  const issue = lintForm(withSettings(draftOf(row), next)).find((i) => i.code.startsWith("EVENT_") || i.code === "FORWARD_URL_INVALID");
  if (issue) fail(400, "设置有问题：{reason}", { reason: issueText(ui, issue) }, { details: { issue: { code: issue.code, text: issue.text, ...(issue.vars ? { vars: issue.vars } : {}), ...(issue.parts ? { parts: issue.parts } : {}) } } });
  await repo(Forms).update({ id: row.id, workspaceId: ctx.workspaceId }, { settings: JSON.stringify(next), updatedAt: now() });
}

/**
 * 往「允许的来源」里追加一个来源（发布页「把客户域名加进允许来源」）：按读到的设置原文条件写，别人同时改过就重读再追加（不整份覆盖别人的修改）；
 * 已经有了（按 ASCII 主机比较）就不动。权限同改设置（表单 edit + 编辑者以上）。
 */
export async function addAllowedOrigin(ctx: Context, id: string, origin: string): Promise<string[]> {
  const { originAllowed } = await import("./public.ts");
  let o: URL;
  try {
    o = new URL(origin);
  } catch {
    fail(400, "来源要是完整的网址，例如 https://lp.brand.com", undefined, { code: "invalid_origin" });
  }
  if (o!.protocol !== "https:" && o!.protocol !== "http:") fail(400, "来源要是完整的网址，例如 https://lp.brand.com", undefined, { code: "invalid_origin" });
  const want = o!.origin;
  for (let i = 0; i < 5; i++) {
    const { row } = await loadForm(ctx, id, "edit");
    const raw = row.settings;
    const cur = settingsOf(row);
    const list = cur.collect.allowedOrigins.filter((x) => x.trim());
    if (originAllowed(want, list.map((x) => { try { return new URL(x).origin; } catch { return x; } }))) return list;
    const next = normalizeSettings({ ...cur, collect: { ...cur.collect, allowedOrigins: [...list, want] } });
    const r = await repo(Forms).update({ id: row.id, workspaceId: ctx.workspaceId, settings: raw }, { settings: JSON.stringify(next), updatedAt: now() });
    if (r.affected) return next.collect.allowedOrigins;
  }
  fail(409, "表单设置刚被别人改过，请再试一次", undefined, { code: "form_settings_busy" });
}

// ── 发布 / 状态 / 版本 ─────────────────────────────────────────────────

/**
 * 发布后的钩子（设计 §14-4）：按「答卷去哪」的开关，在公共本体里确保「表单答卷」「线索」类型（有邮箱 / 电话题才要线索）。
 * 发布人能发布本体就直接生效，否则进草稿；已生效的类型顺手补写还没写进本体的答卷。失败只记日志，不影响发布。
 */
export async function onFormPublished(ctx: Context, formId: string): Promise<void> {
  try {
    const row = await repo(Forms).findOneBy({ id: formId, workspaceId: ctx.workspaceId });
    const pub = row && (await publishedDef(row));
    if (!row || !pub) return;
    const s = settingsOf(row);
    const hasContact = allQuestions(pub.def).some(({ q }) => q.type === "email" || q.type === "phone");
    const { ensureFormOntologyTypes, backfillFormObjects } = await import("./ontology.ts");
    await ensureFormOntologyTypes(ctx, { responses: s.ontology.responses, leads: s.ontology.leads && hasContact }, await userLocale(ctx.userId));
    // 已生效的类型（可能只有「表单答卷」，「线索」还在等所有者同意）先补写；没有能写的类型时什么都不做
    void backfillFormObjects(ctx.workspaceId, formId).catch((e) => console.warn("[forms] 补写本体对象失败：" + (e instanceof Error ? e.message : String(e))));
  } catch (e) {
    console.warn("[forms] 确保本体类型失败：" + (e instanceof Error ? e.message : String(e)));
  }
}

/** 发布前的问题按界面语言写成一句话（lint 的模板登记在 officialModules 词表里） */
/** 一条发布前问题的说明（按界面语言）：parts 里的短语（「第 2 步的标题」「不是必填…」）先翻译再填进去 */
export const issueText = (ui: UiLocale, i: FormIssue) => issueMessage(i, (p) => translate(ui, p.text, p.vars));

export function assertPublishable(def: FormDef): void {
  const issues = lintForm(def);
  if (issues.length)
    fail(400, "表单还有 {count} 个问题要先处理，处理完才能发布", { count: issues.length }, {
      code: "form_not_publishable",
      details: { issues: issues.map((i: FormIssue) => ({ code: i.code, text: i.text, ...(i.vars ? { vars: i.vars } : {}), ...(i.parts ? { parts: i.parts } : {}), ...(i.questionId ? { questionId: i.questionId } : {}) })) },
    });
}

async function uniqueCode(): Promise<string> {
  for (;;) {
    const code = newPublicCode();
    if (!(await repo(Forms).exists({ where: { code } }))) return code;
  }
}

/** 把一份定义发布成新版本（发布与回滚共用）；首次发布生成公开码，暂停中的保持暂停 */
async function publishDef(ctx: Context, row: FormRow, def: FormDef, note: string | null): Promise<{ version: number; code: string }> {
  assertPublishable(def);
  const version = (row.publishedVersion ?? 0) + 1;
  const code = isPublicCode(row.code) ? row.code : await uniqueCode();
  const status = row.status === "paused" ? "paused" : "collecting";
  const t = now();
  const defRef = await putBlob(ctx.workspaceId, JSON.stringify(def));
  await transaction(async () => {
    // 先按「发布版本还是读到的那个」条件更新：两个人同时发布时后到的那个 0 行 → 409 stale_rev（不让版本主键冲突变成 500）
    const qb = repo(Forms)
      .createQueryBuilder()
      .update()
      .set({ publishedVersion: version, code, status, updatedAt: t })
      .where(`id = :id AND "workspaceId" = :ws`, { id: row.id, ws: ctx.workspaceId });
    if (row.publishedVersion == null) qb.andWhere(`"publishedVersion" IS NULL`);
    else qb.andWhere(`"publishedVersion" = :pv`, { pv: row.publishedVersion });
    if (!(await qb.execute()).affected) {
      const cur = await repo(Forms).findOne({ where: { id: row.id, workspaceId: ctx.workspaceId }, select: { id: true, draftRev: true } });
      staleRev(cur?.draftRev ?? row.draftRev);
    }
    await repo(FormVersions).insert({ formId: row.id, version, workspaceId: ctx.workspaceId, defSha: defRef.sha, defSize: defRef.size, publishedBy: ctx.userId, publishedAt: t, note: note?.slice(0, 500) || null });
  });
  await onFormPublished(ctx, row.id);
  return { version, code };
}

export async function publishForm(ctx: Context, id: string, base: string, note?: string): Promise<{ version: number; url: string }> {
  const { row } = await loadForm(ctx, id, "edit");
  const r = await publishDef(ctx, row, draftOf(row), note ?? null);
  return { version: r.version, url: formPageUrl(base, r.code) };
}

export async function setFormStatus(ctx: Context, id: string, status: "collecting" | "paused"): Promise<void> {
  const { row } = await loadForm(ctx, id, "edit");
  if (!row.publishedVersion) fail(400, "表单还没有发布", undefined, { code: "form_not_published" });
  await repo(Forms).update({ id: row.id, workspaceId: ctx.workspaceId }, { status, updatedAt: now() });
}

export async function listVersions(ctx: Context, id: string): Promise<FormVersionInfo[]> {
  const { row } = await loadForm(ctx, id);
  const versions = await repo(FormVersions).find({ where: { formId: row.id, workspaceId: ctx.workspaceId }, order: { version: "DESC" } });
  const grouped = await repo(FormResponses)
    .createQueryBuilder("r")
    .select("r.version", "version")
    .addSelect("COUNT(*)", "n")
    .where("r.workspaceId = :ws AND r.formId = :id AND r.status = :st", { ws: ctx.workspaceId, id: row.id, st: "complete" })
    .groupBy("r.version")
    .getRawMany<{ version: string | number; n: string | number }>();
  const counts = new Map(grouped.map((g) => [Number(g.version), Number(g.n)]));
  // 发布人写名字（账号已删时为空，界面写「已删除的成员」）
  const ids = [...new Set(versions.map((v) => v.publishedBy).filter(Boolean))];
  const names = new Map(ids.length ? (await repo(Users).find({ where: { id: In(ids) }, select: { id: true, name: true } })).map((u) => [u.id, u.name]) : []);
  return versions.map((v) => ({ version: v.version, publishedAt: v.publishedAt, publishedBy: names.get(v.publishedBy) ?? "", note: v.note, responses: counts.get(v.version) ?? 0 }));
}

async function versionDef(row: FormRow, version: number): Promise<FormDef> {
  const v = Number.isInteger(version) && version > 0 ? await repo(FormVersions).findOneBy({ formId: row.id, version }) : null;
  if (!v) fail(404, "找不到第 {version} 版", { version: String(version).slice(0, 20) });
  return normalizeForm(JSON.parse(await versionDefText(v!)) as FormDef);
}

/** 空表单（第 1 版的对比基准）：没有步骤、结束页的定义，diffForms 会把第 1 版的内容全列成新增 */
const emptyLike = (def: FormDef): FormDef => ({ ...def, title: {}, description: undefined, steps: [], endings: [], locales: [], welcome: null });

/** 版本差异：:v 与上一版比；"draft" 时草稿与最新发布版比（没发布过就和空表单比） */
export async function versionDiff(ctx: Context, id: string, v: string, ui: UiLocale): Promise<FormVersionDiff> {
  const { row } = await loadForm(ctx, id);
  let after: FormDef;
  let against: number | null;
  if (v === "draft") {
    after = draftOf(row);
    against = row.publishedVersion ?? null;
  } else {
    const n = Number(v);
    after = await versionDef(row, n);
    against = n > 1 ? n - 1 : null;
  }
  const before = against ? await versionDef(row, against) : emptyLike(after);
  return { version: v === "draft" ? "draft" : Number(v), against, changes: diffForms(before, after), summary: formDiffSummary(before, after, ui) };
}

/** 草稿与最新发布版的差异摘要（发布确认卡用）；没发布过时说首次发布 */
export async function publishSummary(row: FormDraftRow, ui: UiLocale): Promise<string[]> {
  const draft = draftOf(row);
  const latest = await latestVersion(row);
  if (!latest) return [translate(ui, "首次发布，共 {count} 题", { count: allQuestions(draft).length })];
  const lines = formDiffSummary(latest.def, draft, ui);
  return lines.length ? lines : [translate(ui, "和已发布的版本相比没有改动，会再发一个相同内容的版本")];
}

/** 回滚：把某一版设为草稿（条件写、记一条 user 修订）并发布成新版本 */
export async function rollbackForm(ctx: Context, id: string, version: number, base: string, ui: UiLocale): Promise<{ version: number; url: string }> {
  const { row } = await loadForm(ctx, id, "edit");
  const def = withSettings(await versionDef(row, version), settingsOf(row));
  assertPublishable(def);
  const rev = await writeDraft(ctx, row.id, row.draftRev, def);
  const label = translate(ui, "回滚到第 {version} 版", { version });
  await recordRevision(ctx, { assetId: row.id, rev, label, source: "user", snapshot: row.draft });
  const fresh = (await repo(Forms).findOneBy({ id: row.id, workspaceId: ctx.workspaceId }))!;
  const r = await publishDef(ctx, fresh, def, label);
  return { version: r.version, url: formPageUrl(base, r.code) };
}

// ── 预览链接 / 提交密钥 ────────────────────────────────────────────────

export const previewUrl = (base: string, token: string) => `${base}/f/p/${token}`;

/** 取（没有就建）预览链接；reset 时换一个新的，旧链接立即失效 */
export async function previewLink(ctx: Context, id: string, base: string, reset: boolean): Promise<{ url: string }> {
  const { row } = await loadForm(ctx, id, "edit");
  if (!reset && row.previewToken) return { url: previewUrl(base, row.previewToken) };
  const token = newPreviewToken();
  // 首次生成：两个标签页同时点时只认先写进去的那个（条件写 previewToken IS NULL 后读回）
  const qb = repo(Forms).createQueryBuilder().update().set({ previewToken: token }).where(`id = :id AND "workspaceId" = :ws`, { id: row.id, ws: ctx.workspaceId });
  if (!reset) qb.andWhere(`"previewToken" IS NULL`);
  await qb.execute();
  const cur = await repo(Forms).findOne({ where: { id: row.id, workspaceId: ctx.workspaceId }, select: { id: true, previewToken: true } });
  return { url: previewUrl(base, cur?.previewToken ?? token) };
}

/** 生成新的提交密钥（旧的立即失效）：只存哈希，明文只返回这一次 */
export async function resetSubmitKey(ctx: Context, id: string): Promise<{ key: string }> {
  const { row } = await loadForm(ctx, id, "edit");
  const key = newSubmitKey();
  await repo(Forms).update({ id: row.id, workspaceId: ctx.workspaceId }, { submitKeyHash: hashSubmitKey(key), updatedAt: now() });
  return { key };
}
