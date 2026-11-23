/**
 * 答卷 / 线索进本体（设计 docs/superpowers/specs/2026-11-18-official-modules-design.md §7「本体」、§14-4）。
 *
 * - 类型：表单发布时（发布人是登录的编辑者）按模板确保公共本体里有「表单答卷」(form_response)、「线索」(lead)，照 signals 的 ensureEventType：
 *   已发布就不动；发布人能发布公共本体就直接发布这两项（草稿里别的改动原样留着），否则写进草稿等能发布的人发布。
 *   本体里已有同键类型就复用（写入时只填它有的属性），不另建，也不去猜用户自建的其他「线索」类类型。
 * - 写对象：匿名提交时类型已发布就同步写（writeResponseObjects）；没发布就只存答卷，objectId 留空，
 *   类型发布后下一次提交或打开分析页时补写（backfillFormObjects，最多 500 份，幂等：对象 id 由答卷 id / 联系方式确定）。
 * - 写对象失败不影响答卷保存：调用方只记日志（server/forms/public.ts）。
 */
import { getBlobText } from "../blobs/store.ts";
import { createHash } from "node:crypto";
import { repo } from "../db/data-source.ts";
import { Assets, FormResponses, Forms, FormVersions, OntoObjects, type FormResponseRow } from "../db/entities.ts";
import type { Context } from "../store";
import { msg, translate, type Locale as UiLocale } from "../../shared/i18n/index.ts";
import type { ObjectTypeDef, OntologyDef, PropertyDef } from "../../shared/ontology/types.ts";
import { keyOf, objectId } from "../../shared/ontology/ids.ts";
import { allQuestions, hasOptions, isEmptyAnswer, normalizeForm, resolvedQuestion, tx, type Answers, type FormDef } from "../../shared/forms/form.ts";
import { answerText } from "../../shared/forms/answerText.ts";
import { questionLabel } from "../../shared/forms/piping.ts";
import { settingsOf } from "./service.ts";

export const RESPONSE_TYPE = "form_response";
export const LEAD_TYPE = "lead";

const sysCtx = (workspaceId: string): Context => ({ workspaceId, userId: "", role: "owner", system: true });

// ── 模板 ───────────────────────────────────────────────────────────────

const p = (locale: UiLocale, name: string, type: PropertyDef["type"], title: string, description: string, extra: Partial<PropertyDef> = {}): PropertyDef => ({
  name,
  title: translate(locale, title),
  description: translate(locale, description),
  type,
  ...extra,
});

/** 「表单答卷」：每份完整答卷一个对象（按答卷 id 定主键，补写不重复） */
export function responseType(locale: UiLocale = "zh"): ObjectTypeDef {
  const T = (s: string) => translate(locale, s);
  return {
    name: RESPONSE_TYPE,
    title: T(msg("表单答卷")),
    synonyms: [T(msg("表单答卷")), T(msg("问卷回答")), "form response", "フォーム回答"],
    description: T(msg("Kumi 表单收到的每一份完整答卷：哪份表单、什么时候提交、NPS 与满意度打分、答案摘要。联系方式不写进摘要（留资写成「线索」）。")),
    kind: "event",
    origin: "native",
    storage: "stored",
    primaryKey: ["response_id"],
    titleProperty: "form_name",
    timeProperty: "submitted_at",
    properties: [
      p(locale, "response_id", "identifier", msg("答卷编号"), msg("表单答卷的编号，同一份答卷只写一次。"), { required: true }),
      p(locale, "form_name", "text", msg("表单"), msg("答卷来自哪份表单（表单的名字）。"), { required: true, index: true }),
      p(locale, "form_id", "identifier", msg("表单编号"), msg("表单在 Kumi 资产库里的编号。"), { index: true }),
      p(locale, "submitted_at", "datetime", msg("提交时间"), msg("填写人提交答卷的时间。"), { required: true }),
      p(locale, "completed", "boolean", msg("是否完成"), msg("答卷是否填完并提交（写进本体的都是完成的答卷）。")),
      p(locale, "nps_score", "number", msg("NPS 分"), msg("表单里有 NPS 题时的打分（0–10）。"), { min: 0, max: 10 }),
      p(locale, "rating_score", "number", msg("满意度分"), msg("表单里有评分题时的打分（第一道评分题）。"), { min: 0 }),
      p(locale, "source", "text", msg("来源"), msg("答卷从哪来：链接、网页内嵌、弹窗或接口。"), { index: true }),
      p(locale, "source_onsite", "text", msg("来源站内触达"), msg("从哪条站内触达（网页上的弹窗 / 悬浮条）里提交的；不是从站内触达来的为空。"), { index: true }),
      p(locale, "onsite_id", "identifier", msg("站内触达编号"), msg("来源站内触达在 Kumi 资产库里的编号（技术细节）。")),
      p(locale, "locale", "text", msg("填写语言"), msg("填写人看到的表单语言，例如 zh-CN、en-US。")),
      p(locale, "summary", "long_text", msg("答案摘要"), msg("各题的回答（题目：答案），不含邮箱和电话。")),
    ],
  };
}

/** 「线索」：表单里留下的联系方式，按邮箱去重（没有邮箱时按电话），重复提交更新同一个对象 */
export function leadType(locale: UiLocale = "zh"): ObjectTypeDef {
  const T = (s: string) => translate(locale, s);
  return {
    name: LEAD_TYPE,
    title: T(msg("线索")),
    synonyms: [T(msg("线索")), T(msg("留资")), "lead", "リード"],
    description: T(msg("在 Kumi 表单里留下联系方式的人：姓名、邮箱、电话、来自哪份表单、第一次提交的时间。同一个邮箱只算一条线索，再次提交会更新它。")),
    kind: "entity",
    origin: "native",
    storage: "stored",
    primaryKey: ["lead_key"],
    titleProperty: "name",
    properties: [
      p(locale, "lead_key", "identifier", msg("线索编号"), msg("按邮箱（没有邮箱时按电话）生成的编号，同一个人重复提交只更新不重复。"), { required: true }),
      p(locale, "name", "text", msg("姓名"), msg("填写人留下的姓名。"), { pii: "contact" }),
      p(locale, "email", "email", msg("邮箱"), msg("填写人留下的邮箱（统一转成小写）。"), { pii: "contact", unique: true }),
      p(locale, "phone", "phone", msg("电话"), msg("填写人留下的电话。"), { pii: "contact" }),
      p(locale, "source_form", "text", msg("来源表单"), msg("第一次留下联系方式的表单。"), { index: true }),
      p(locale, "source_form_id", "identifier", msg("来源表单编号"), msg("来源表单在 Kumi 资产库里的编号。")),
      p(locale, "source_onsite", "text", msg("来源站内触达"), msg("第一次留下联系方式时是从哪条站内触达（弹窗 / 悬浮条）里提交的；不是从站内触达来的为空。"), { index: true }),
      p(locale, "first_submitted_at", "datetime", msg("首次提交时间"), msg("这个人第一次在表单里留下联系方式的时间。")),
    ],
  };
}

// ── 确保类型 ───────────────────────────────────────────────────────────

export type FormOntologyWant = { responses: boolean; leads: boolean };

const wantedTypes = (want: FormOntologyWant, locale: UiLocale): ObjectTypeDef[] => [...(want.responses ? [responseType(locale)] : []), ...(want.leads ? [leadType(locale)] : [])];

const withTypes = (def: OntologyDef, types: ObjectTypeDef[]): OntologyDef => ({ ...def, types: [...def.types, ...types.filter((t) => !def.types.some((x) => x.name === t.name))] });

/**
 * 公共本体里确保「表单答卷」「线索」类型（表单发布时调用）。published = 要的类型都已发布（能写对象了）。
 * 两个类型分开发布：「线索」有个人信息属性（姓名、邮箱、电话），要工作空间所有者在本体里同意保存后才能发布，
 * 没同意时它留在草稿里（reason "blocked"），不拖住「表单答卷」。
 * 没有公共本体的编辑权限时什么都不改，返回 published=false（发布页显示「等本体发布后开始写入」）。
 */
export async function ensureFormOntologyTypes(ctx: Context, want: FormOntologyWant = { responses: true, leads: true }, locale: UiLocale = "zh"): Promise<{ published: boolean; reason?: "cannot_edit" | "cannot_publish" | "not_published" | "blocked" }> {
  const { ensureCore, getOntology, ontologyData, canPublishOf } = await import("../ontology/defs.ts");
  const { publishDefinition } = await import("../ontology/publish.ts");
  const { updateDraft } = await import("../ontology/auto-apply.ts");
  const { ApiError } = await import("../store");
  let reason: "cannot_publish" | "not_published" | "blocked" | undefined;
  for (const type of wantedTypes(want, locale)) {
    let a: Awaited<ReturnType<typeof getOntology>>;
    try {
      await ensureCore(ctx, locale);
      a = await getOntology(ctx, "core", { need: "edit" });
    } catch (e) {
      if (e instanceof ApiError && (e.status === 403 || e.status === 404)) return { published: false, reason: "cannot_edit" };
      throw e;
    }
    const data = ontologyData(a);
    if (data.published?.types.some((t) => t.name === type.name && !t.retired)) continue;
    const toDraft = async (r: NonNullable<typeof reason>) => {
      await updateDraft(ctx, a.id, (d) => withTypes(d, [type]));
      reason ??= r;
    };
    if (!data.published || !data.v) await toDraft("not_published");
    else if (!canPublishOf("core", a.permission)) await toDraft("cannot_publish");
    else
      try {
        await publishDefinition(ctx, a.id, { definition: { ...withTypes(data.published, [type]), build: data.draft?.build }, keepDraft: (cur) => withTypes(cur, [type]), kind: "auto_apply", expectV: data.v });
      } catch (e) {
        if (e instanceof ApiError && (e.code === "publish_blocked" || e.code === "conflict")) await toDraft("blocked");
        else throw e;
      }
  }
  return reason ? { published: false, reason } : { published: true };
}

// ── 写对象 ─────────────────────────────────────────────────────────────

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const leadKeyOf = (email: string, phone: string) => createHash("sha256").update(email ? `email:${email}` : `tel:${phone.replace(/[^\d+]/g, "")}`).digest("hex").slice(0, 32);

/** 答案摘要：「题目：答案」逐行（选项写选项文字），不含邮箱、电话题；最多 2000 字 */
export function answerSummary(def: FormDef, answers: Answers): string {
  const lines: string[] = [];
  for (const { q } of allQuestions(def)) {
    if (q.type === "email" || q.type === "phone") continue;
    if (isEmptyAnswer(answers[q.key])) continue;
    // 选项继承的题按这个人的作答解析出选项；题干里的引用显示成「〔第 2 题的答案〕」（shared/forms/piping.ts questionLabel）
    const text = answerText(resolvedQuestion(def, q, answers), answers, { locale: def.defaultLocale, fallback: def.defaultLocale, join: ", ", empty: "", consentYes: "true", consentNo: "false" });
    lines.push(`${questionLabel(def, q) || q.key}: ${text}`);
  }
  return lines.join("\n").slice(0, 2000);
}

/** 从答案里取联系方式：第一道邮箱题、第一道电话题、字段名是 name / full_name 的文字题 */
export function contactOf(def: FormDef, answers: Answers): { name: string; email: string; phone: string } {
  let name = "",
    email = "",
    phone = "";
  for (const { q } of allQuestions(def)) {
    const v = str(answers[q.key]);
    if (!v) continue;
    if (q.type === "email" && !email) email = v.toLowerCase();
    else if (q.type === "phone" && !phone) phone = v;
    else if ((q.type === "text" && (q.key === "name" || q.key === "full_name")) && !name) name = v;
  }
  return { name, email, phone };
}

const firstNumber = (def: FormDef, answers: Answers, type: "nps" | "rating"): number | null => {
  for (const { q } of allQuestions(def)) if (q.type === type && typeof answers[q.key] === "number") return answers[q.key] as number;
  return null;
};

/** 只留目标类型有的属性（复用用户已有的同键类型时） */
function fit(t: ObjectTypeDef, value: Record<string, unknown>): Record<string, unknown> {
  const names = new Set(t.properties.filter((x) => !x.retired).map((x) => x.name));
  return Object.fromEntries(Object.entries(value).filter(([k, v]) => names.has(k) && v !== null && v !== undefined && v !== ""));
}

/** 一次写入（或一轮补写）共用的东西：本体运行时、两个类型（没发布 / 开关关着为 null）、表单名、各版本定义 */
type WriteEnv = {
  workspaceId: string;
  ctx: Context;
  rt: Awaited<ReturnType<typeof import("../ontology/catalog.ts").loadInstanceRuntime>>;
  rType: { name: string; def: ObjectTypeDef } | null;
  lType: { name: string; def: ObjectTypeDef } | null;
  formName: string;
  defs: Map<number, FormDef | null>;
};

/** 这份表单现在能写哪些类型（类型已发布、是团队维护的、开关开着）；都不能写时 null */
async function writeEnv(workspaceId: string, formId: string): Promise<WriteEnv | null> {
  const form = await repo(Forms).findOneBy({ id: formId, workspaceId });
  if (!form) return null;
  const settings = settingsOf(form);
  if (!settings.ontology.responses && !settings.ontology.leads) return null;
  const { loadInstanceRuntime, catalogOf } = await import("../ontology/catalog.ts");
  const rt = await loadInstanceRuntime(workspaceId);
  const cat = catalogOf(rt);
  const native = (name: string) => {
    const t = cat.types.get(name);
    return t && t.def.origin === "native" ? { name: t.name, def: t.def } : null;
  };
  const rType = settings.ontology.responses ? native(RESPONSE_TYPE) : null;
  const lType = settings.ontology.leads ? native(LEAD_TYPE) : null;
  if (!rType && !lType) return null;
  const asset = await repo(Assets).findOne({ where: { id: formId }, select: { id: true, name: true } });
  return { workspaceId, ctx: sysCtx(workspaceId), rt, rType, lType, formName: asset?.name || formId, defs: new Map() };
}

/** 对象现在的原始值（软删的当不存在）：线索比较「有没有变」要原值，getObject 给的是打码后的 */
async function rawValue(workspaceId: string, oid: string): Promise<Record<string, unknown> | null> {
  const o = await repo(OntoObjects).findOne({ where: { workspaceId, id: oid }, select: { id: true, value: true, deletedAt: true } });
  if (!o || (o.deletedAt !== null && o.deletedAt !== undefined)) return null;
  try {
    return JSON.parse(o.value) as Record<string, unknown>;
  } catch {
    return {};
  }
}

/**
 * 一份完整答卷写成对象（幂等）：表单答卷按答卷 id 定对象 id，已有就跳过；线索按邮箱 / 电话定对象 id，没有就建、有新值才更新。
 * 不看 objectId：「线索」可能比「表单答卷」晚发布（要所有者同意），已经写过答卷对象的答卷之后还要补线索。返回答卷对象 id（没有时线索 id），都没写时 null
 */
async function writeRow(env: WriteEnv, row: FormResponseRow): Promise<string | null> {
  if (row.status !== "complete") return null;
  if (!env.defs.has(row.version)) {
    const v = await repo(FormVersions).findOneBy({ formId: row.formId, version: row.version });
    env.defs.set(row.version, v ? normalizeForm(JSON.parse(await getBlobText(v.workspaceId, v.defSha)) as FormDef) : null);
  }
  const def = env.defs.get(row.version);
  if (!def) return null;
  const { insertObject, updateObject } = await import("../ontology/objects.ts");
  const { ctx, rt, rType, lType, workspaceId } = env;
  const answers = JSON.parse(row.answers || "{}") as Answers;
  const submittedAt = new Date(row.updatedAt).toISOString();
  // 从站内触达的弹窗里提交的（meta.onsite，提交时核对过来源）：记那条站内触达的名字（Task 31）
  const onsiteId = (() => {
    try {
      const m = JSON.parse(row.meta || "{}") as Record<string, unknown>;
      return typeof m.onsite === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(m.onsite) ? m.onsite : null;
    } catch {
      return null;
    }
  })();
  const onsiteName = onsiteId ? ((await repo((await import("../db/entities.ts")).Assets).findOne({ where: { id: onsiteId, workspaceId }, select: { id: true, name: true } }))?.name ?? null) : null;
  let rOid: string | null = null;
  let lOid: string | null = null;

  if (rType) {
    const value = fit(rType.def, {
      response_id: row.id,
      form_name: env.formName,
      form_id: row.formId,
      submitted_at: submittedAt,
      completed: true,
      nps_score: firstNumber(def, answers, "nps"),
      rating_score: firstNumber(def, answers, "rating"),
      source: row.source,
      source_onsite: onsiteName,
      onsite_id: onsiteId,
      locale: row.locale,
      summary: answerSummary(def, answers),
    });
    const key = keyOf(rType.def, value);
    if (key !== null) {
      rOid = objectId(workspaceId, rType.name, key);
      if (!(await rawValue(workspaceId, rOid))) await insertObject(ctx, rt, rType.name, value);
    }
  }

  if (lType) {
    const c = contactOf(def, answers);
    if (c.email || c.phone) {
      const value = fit(lType.def, { lead_key: leadKeyOf(c.email, c.phone), name: c.name, email: c.email, phone: c.phone, source_form: env.formName, source_form_id: row.formId, source_onsite: onsiteName, first_submitted_at: submittedAt });
      const key = keyOf(lType.def, value);
      if (key !== null) {
        lOid = objectId(workspaceId, lType.name, key);
        const cur = await rawValue(workspaceId, lOid);
        if (!cur) await insertObject(ctx, rt, lType.name, value);
        else {
          // 再次提交：姓名、电话、邮箱有新值才更新；来源表单与首次提交时间保持第一次的
          const patch = fit(lType.def, { name: c.name, email: c.email, phone: c.phone });
          const changed = Object.fromEntries(Object.entries(patch).filter(([k, v]) => cur[k] !== v));
          if (Object.keys(changed).length) await updateObject(ctx, rt, lOid, changed);
        }
      }
    }
  }

  const written = rOid ?? lOid;
  if (written && row.objectId !== written) await repo(FormResponses).update({ id: row.id, workspaceId }, { objectId: written });
  return written;
}

/** 把一份完整答卷写成本体对象（类型已发布才写；幂等）。返回写进的对象 id，没写时 null */
export async function writeResponseObjects(workspaceId: string, responseId: string): Promise<string | null> {
  const row = await repo(FormResponses).findOneBy({ id: responseId, workspaceId });
  if (!row || row.status !== "complete") return null;
  const env = await writeEnv(workspaceId, row.formId);
  return env ? writeRow(env, row) : null;
}

/**
 * 补写进度（记在 forms.ontoSweep，所有节点共用；原来在进程内，各节点各扫一遍）：每份表单记「上次按哪种可写类型组合扫完了全部答卷」。
 * 组合变了（某个类型刚发布、开关刚打开）或超过一天就不看 objectId 从头扫一轮，每次最多 limit 份、按答卷 id 续扫；扫完之后只补 objectId 为空的。写入幂等
 */
type Sweep = { sig: string; after: string | null; at: number };
const SWEEP_TTL_MS = 86_400_000;

async function sweepOf(workspaceId: string, formId: string): Promise<Sweep | null> {
  const row = await repo(Forms).findOne({ where: { id: formId, workspaceId }, select: { id: true, ontoSweep: true } });
  try {
    const v = row?.ontoSweep ? (JSON.parse(row.ontoSweep) as Sweep) : null;
    return v && typeof v.sig === "string" && Date.now() - Number(v.at) < SWEEP_TTL_MS ? v : null;
  } catch {
    return null;
  }
}

/**
 * 补写：这份表单还没写进本体的完整答卷，最多 limit 份。一份失败只记日志，不挡后面的。返回写了几份。
 * 调用时机：表单发布（类型可能刚生效）、登录用户打开表单或分析页；匿名提交不触发。
 */
export async function backfillFormObjects(workspaceId: string, formId: string, limit = 500): Promise<number> {
  const env = await writeEnv(workspaceId, formId);
  if (!env) return 0;
  const sig = `${env.rType ? "r" : ""}${env.lType ? "l" : ""}`;
  const prev = await sweepOf(workspaceId, formId);
  const full = !prev || prev.sig !== sig || prev.after !== null;
  const qb = repo(FormResponses).createQueryBuilder("r").where(`r."workspaceId" = :ws AND r."formId" = :f AND r.status = :st`, { ws: workspaceId, f: formId, st: "complete" });
  if (!full) qb.andWhere(`r."objectId" IS NULL`);
  else if (prev && prev.sig === sig && prev.after) qb.andWhere("r.id > :after", { after: prev.after });
  const rows = await qb.orderBy("r.id", "ASC").take(limit).getMany();
  let n = 0;
  for (const r of rows)
    try {
      if (await writeRow(env, r)) n++;
    } catch (e) {
      console.warn(`[forms] 答卷 ${r.id} 写进本体失败：` + (e instanceof Error ? e.message : String(e)));
    }
  if (full) {
    const next: Sweep = { sig, after: rows.length === limit ? rows[rows.length - 1]!.id : null, at: Date.now() };
    await repo(Forms).update({ id: formId, workspaceId }, { ontoSweep: JSON.stringify(next) });
  }
  return n;
}

/** 测试用：忘掉补写进度 */
export async function resetFormBackfill(): Promise<void> {
  await repo(Forms).createQueryBuilder().update().set({ ontoSweep: null }).execute();
}

/** 删答卷时一并删掉它写出的「表单答卷」对象（对象 id 由答卷 id 定；类型不在或不是原生的就不动） */
export async function deleteResponseObject(workspaceId: string, responseId: string): Promise<boolean> {
  const { loadInstanceRuntime, catalogOf } = await import("../ontology/catalog.ts");
  const rt = await loadInstanceRuntime(workspaceId);
  const t = catalogOf(rt).types.get(RESPONSE_TYPE);
  if (!t || t.def.origin !== "native") return false;
  const key = keyOf(t.def, { response_id: responseId });
  if (key === null) return false;
  const { deleteObject } = await import("../ontology/objects.ts");
  return deleteObject(sysCtx(workspaceId), rt, objectId(workspaceId, t.name, key), "form_response_deleted");
}
