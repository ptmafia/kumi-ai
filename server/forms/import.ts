/**
 * 导入表单和答卷（JSON，设计 §7「新建」：编辑者以上都可导入，数据只进自己的工作空间）：把别处做过的调研整理成 ImportFile 搬进来，
 * 建一份表单、发布为第 1 版，按原来的时间写入答卷（source "import"）。照 survey-form backend/src/importForm.ts。
 *
 * 顺序：先把所有答卷校验完（格式、每题答案）再建表单，免得校验到一半失败留下半份数据；答卷写入在一个事务里，
 * 失败就彻底删掉已建的表单（补偿），再把错误抛出去。
 */
import { randomBytes } from "node:crypto";
import { repo } from "../db/data-source.ts";
import { FormResponses } from "../db/entities.ts";
import { fail, requireEdit, transaction, type Context } from "../store";
import type { Locale as UiLocale } from "../../shared/i18n/index.ts";
import { allQuestions, isEmptyAnswer, isLocale, ptx, resolvedQuestion, validateAnswer, type Answers } from "../../shared/forms/form.ts";
import { answerFieldsOf } from "../../shared/forms/lint.ts";
import { FORM_EXPORT_KIND, type FormRecord } from "../../shared/forms/api.ts";
import { assertPublishable, checkDraft, createForm, getForm, publishForm, setFormStatus } from "./service.ts";

export const IMPORT_MAX_RESPONSES = 5000;
const DEVICES = ["desktop", "mobile", "tablet", "unknown"];
const CHANNELS = ["link", "embed", "popup", "api"];

const newResponseId = () => `r_${randomBytes(15).toString("base64").replace(/[^A-Za-z0-9]/g, "").slice(0, 20).padEnd(20, "0")}`;
const timeOr = (v: unknown, fallback: number) => (typeof v === "string" && !Number.isNaN(Date.parse(v)) ? Date.parse(v) : fallback);

export async function importForm(ctx: Context, raw: unknown, base: string, ui: UiLocale): Promise<FormRecord> {
  requireEdit(ctx);
  let body: any = raw;
  if (typeof raw === "string") {
    try {
      body = JSON.parse(raw);
    } catch {
      fail(400, "导入文件不是合法的 JSON", undefined, { code: "invalid_import" });
    }
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) fail(400, "导入文件不是合法的 JSON", undefined, { code: "invalid_import" });
  const list: unknown[] = Array.isArray(body.responses) ? body.responses : [];
  const live = body.status === "live";
  // 本应用导出的文件（照 survey-form fromExport）：答卷来自各个历史版本，和当前题目对不上的答案跳过；不带答卷时建成草稿
  const fromExport = body.kind === FORM_EXPORT_KIND;
  // 不继续收集、又没有答卷 = 导入了个空壳，多半是文件选错了
  if (!list.length && !live && !fromExport) fail(400, "文件里没有答卷", undefined, { code: "no_responses" });
  if (list.length > IMPORT_MAX_RESPONSES) fail(400, "一次最多导入 {max} 份答卷", { max: IMPORT_MAX_RESPONSES }, { code: "too_many_responses" });
  const def = checkDraft(body.form);
  if (fromExport && !list.length && !live) {
    const title = ptx(def.title, def.defaultLocale, def.defaultLocale);
    const { id } = await createForm(ctx, { name: (typeof body.name === "string" && body.name.trim()) || title, def }, ui);
    return getForm(ctx, id, base);
  }
  assertPublishable(def);

  // ── 1. 校验全部答卷（不碰数据库） ──
  const qs = allQuestions(def).map((x) => x.q);
  const allowed = new Set(qs.flatMap((q) => answerFieldsOf(q)));
  const t0 = Date.now();
  const prepared = list.map((item, i) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) fail(400, "第 {n} 份答卷格式不对", { n: i + 1 }, { code: "invalid_import" });
    const r = item as Record<string, unknown>;
    if (r.answers !== undefined && (!r.answers || typeof r.answers !== "object" || Array.isArray(r.answers))) fail(400, "第 {n} 份答卷的 answers 必须是对象", { n: i + 1 }, { code: "invalid_import" });
    const answers: Answers = {};
    for (const [k, v] of Object.entries((r.answers ?? {}) as Record<string, unknown>)) if (allowed.has(k) && v !== undefined && v !== null) answers[k] = v as Answers[string];
    // 每题按填写页同一套规则校验格式；不强制必填（外部数据常有跳题 / 分支，导入的是历史事实）
    for (const q of qs) {
      const v = answers[q.key];
      if (isEmptyAnswer(v)) continue;
      // 选项继承的题：合法值是来源题里选中的那几项
      const err = validateAnswer({ ...resolvedQuestion(def, q, answers), required: false }, v, answers);
      if (err && fromExport) {
        delete answers[q.key];
        continue;
      }
      if (err)
        fail(400, "第 {n} 份答卷的「{title}」（{key}）答案不对：{reason}", { n: i + 1, title: (ptx(q.title, def.defaultLocale, def.defaultLocale) || q.key).slice(0, 80), key: q.key, reason: err }, { code: "invalid_import" });
    }
    const submitted = timeOr(r.submittedAt, timeOr(r.startedAt, t0));
    const started = Math.min(timeOr(r.startedAt, submitted), submitted);
    return {
      answers,
      locale: isLocale(r.locale) ? r.locale : def.defaultLocale,
      durationMs: typeof r.durationMs === "number" && Number.isFinite(r.durationMs) && r.durationMs >= 0 ? Math.min(86_400_000, Math.round(r.durationMs)) : 0,
      device: DEVICES.includes(String(r.device)) ? String(r.device) : "unknown",
      meta: CHANNELS.includes(String(r.channel)) ? { channel: String(r.channel) } : {},
      started,
      submitted,
    };
  });

  // ── 2. 建表单、发布第 1 版、写答卷 ──
  const title = ptx(def.title, def.defaultLocale, def.defaultLocale);
  const name = (typeof body.name === "string" && body.name.trim()) || title;
  const { id } = await createForm(ctx, { name, def }, ui);
  try {
    await publishForm(ctx, id, base);
    if (!live) await setFormStatus(ctx, id, "paused");
    await transaction(async () => {
      const rows = prepared.map((p) => ({
        id: newResponseId(),
        formId: id,
        workspaceId: ctx.workspaceId,
        version: 1,
        answers: JSON.stringify(p.answers),
        locale: p.locale,
        status: "complete",
        endingId: null,
        durationMs: p.durationMs,
        source: "import",
        clientId: "",
        meta: JSON.stringify(p.meta),
        step: def.steps.length,
        device: p.device,
        objectId: null,
        createdAt: p.started,
        updatedAt: p.submitted,
      }));
      for (let i = 0; i < rows.length; i += 200) await repo(FormResponses).insert(rows.slice(i, i + 200));
    });
  } catch (e) {
    try {
      const { purgeAsset } = await import("../assets/repo.ts");
      await purgeAsset({ workspaceId: ctx.workspaceId, userId: ctx.userId, role: "owner", system: true }, id);
    } catch (cleanup) {
      console.warn("[forms] 导入失败后清理没有完成：" + (cleanup instanceof Error ? cleanup.message : String(cleanup)));
    }
    throw e;
  }
  // 类型已发布时补写进本体（后台，失败只记日志）
  void import("./ontology.ts")
    .then((m) => m.backfillFormObjects(ctx.workspaceId, id))
    .catch((e) => console.warn("[forms] 补写本体对象失败：" + (e instanceof Error ? e.message : String(e))));
  return getForm(ctx, id, base);
}
