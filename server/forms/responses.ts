/**
 * 答卷列表 / 详情 / 删除（设计 §7「分析」）。
 * 列表：没有按答案筛选 / 检索时，游标（updatedAt + id，新的在前）与 take(limit + 1) 下推到数据库，总数用 COUNT，翻得到全部答卷；
 * 有内存筛选时在读出来的最新 MAX_ROWS 份上筛、分页（truncated）。
 */
import { repo } from "../db/data-source.ts";
import { FormResponses, type FormResponseRow } from "../db/entities.ts";
import { fail, type Context } from "../store";
import type { Locale as UiLocale } from "../../shared/i18n/index.ts";
import { isEmptyAnswer, resolvedQuestion, type Question } from "../../shared/forms/form.ts";
import { asFilledLookup, filledLocale } from "../../shared/forms/answerText.ts";
import type { ResponseDetail, ResponseFilter, ResponseRow } from "../../shared/forms/api.ts";
import { loadForm, type LoadedForm } from "./service.ts";
import { baseQuery, displayAnswer, firstNpsKey, loadDefs, titleText, needsScan, numberOf, rangeOf, selectRows, stateOf, toLoaded, type Loaded } from "./analytics.ts";

function toRow(r: Loaded, npsKey: string | null, steps: number): ResponseRow {
  return {
    id: r.id,
    status: r.status,
    version: r.version,
    locale: r.locale,
    source: r.source,
    device: r.device,
    durationMs: r.durationMs || null,
    // 停在第几步：完成的是最后一步；未完成的是已走完的步数 + 1
    lastStep: r.status === "complete" ? steps : Math.min(steps, r.step + 1),
    nps: npsKey ? numberOf(r.answers[npsKey]) : null,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

/** 游标 = 上一页最后一份的 updatedAt + id（新的在前） */
const cursorOf = (r: Loaded) => `${r.updatedAt}:${r.id}`;
function parseCursor(cursor: string | undefined): { t: number; id: string } | null {
  const m = /^(\d+):(.+)$/.exec(cursor ?? "");
  return m ? { t: Number(m[1]), id: m[2]! } : null;
}

/** 答卷来自哪条站内触达（meta.onsite）：名字只给看得到那条的人（Task 31） */
async function withOnsite(ctx: Context, rows: Loaded[], out: ResponseRow[]): Promise<ResponseRow[]> {
  const ids = [...new Set(rows.map((r) => r.meta.onsite).filter((x): x is string => !!x && /^[A-Za-z0-9_-]{1,64}$/.test(x)))];
  if (!ids.length) return out;
  const { In, IsNull } = await import("typeorm");
  const { Assets } = await import("../db/entities.ts");
  const assets = await repo(Assets).find({ where: { id: In(ids), workspaceId: ctx.workspaceId, kind: "onsite_message", deletedAt: IsNull() }, select: { id: true, kind: true, ownerId: true, visibility: true, summary: true, name: true } });
  const { permissionsOf, atLeast } = await import("../assets/acl.ts");
  const perms = await permissionsOf({ ...ctx, trusted: false }, assets as never);
  const names = new Map(assets.filter((a) => atLeast(perms.get(a.id) ?? "none", "view")).map((a) => [a.id, a.name]));
  return out.map((o, i) => {
    const id = rows[i]!.meta.onsite;
    return id && ids.includes(id) ? { ...o, onsite: { id, name: names.get(id) ?? null } } : o;
  });
}

export async function listResponses(ctx: Context, id: string, filter: ResponseFilter & { cursor?: string; limit?: number }): Promise<{ total: number; items: ResponseRow[]; nextCursor: string | null; truncated: boolean }> {
  const f = await loadForm(ctx, id);
  const defs = await loadDefs(f);
  const limit = Math.min(100, Math.max(1, Math.floor(filter.limit ?? 20) || 20));
  const status = stateOf(filter, "all");
  const range = rangeOf(filter);
  const npsKey = firstNpsKey(defs);
  const steps = defs.current.steps.length;
  const cur = parseCursor(filter.cursor);
  if (!needsScan(filter)) {
    const total = await baseQuery(f, filter, status, range).getCount();
    const qb = baseQuery(f, filter, status, range);
    if (cur) qb.andWhere(`(r."updatedAt" < :ct OR (r."updatedAt" = :ct AND r.id < :cid))`, { ct: cur.t, cid: cur.id });
    const list = (await qb.orderBy(`r."updatedAt"`, "DESC").addOrderBy("r.id", "DESC").take(limit + 1).getMany()).map(toLoaded);
    const page = list.slice(0, limit);
    return { total, items: await withOnsite(ctx, page, page.map((r) => toRow(r, npsKey, steps))), nextCursor: list.length > limit ? cursorOf(page[page.length - 1]!) : null, truncated: false };
  }
  const { rows, truncated } = await selectRows(f, defs, filter, status, range);
  // 行的顺序来自数据库：按游标那一份的位置往后翻（不在 JS 里比较 id，避免与数据库排序规则不一致）
  const at = cur ? rows.findIndex((r) => r.updatedAt === cur.t && r.id === cur.id) : -1;
  const rest = cur ? (at >= 0 ? rows.slice(at + 1) : rows.filter((r) => r.updatedAt < cur.t)) : rows;
  const page = rest.slice(0, limit);
  return { total: rows.length, items: await withOnsite(ctx, page, page.map((r) => toRow(r, npsKey, steps))), nextCursor: rest.length > limit ? cursorOf(page[page.length - 1]!) : null, truncated };
}

async function responseRow(f: LoadedForm, rid: string): Promise<FormResponseRow> {
  const r = await repo(FormResponses).findOneBy({ id: String(rid), formId: f.row.id, workspaceId: f.row.workspaceId });
  if (!r) fail(404, "找不到这份答卷，可能已经删除了");
  return r;
}

export async function responseDetail(ctx: Context, id: string, rid: string, ui: UiLocale): Promise<ResponseDetail> {
  const f = await loadForm(ctx, id);
  const r = toLoaded(await responseRow(f, rid));
  const defs = await loadDefs(f);
  const def = defs.current;
  // 题目名给看报表的人（当前版本、默认语言）；答案按这份答卷填写时的版本和语言翻，和导出同一口径；继承选项的题按这个人自己的作答解析出选项
  const asFilled = asFilledLookup(defs.byVersion);
  const locale = filledLocale(r.locale, def.defaultLocale);
  const defAt = (v: number) => defs.byVersion.get(v) ?? def;
  const filledQ = (q: Question) => resolvedQuestion(defAt(r.version), asFilled(r.version, q), r.answers, locale);
  return {
    ...(await withOnsite(ctx, [r], [toRow(r, firstNpsKey(defs), def.steps.length)]))[0]!,
    answers: r.answers,
    meta: r.meta,
    objectId: r.objectId,
    items: defs.questions
      .filter((x) => !x.deleted || !isEmptyAnswer(r.answers[x.q.key]))
      .map((x) => ({ questionId: x.q.id, key: x.q.key, title: titleText(def, x.q), type: x.q.type, display: displayAnswer(def, filledQ(x.q), r.answers, ui, locale), deleted: x.deleted })),
  };
}

/** 删一份答卷（编辑者以上）；本体里由它写出的「表单答卷」对象一并删掉（线索是人，留着） */
export async function deleteResponse(ctx: Context, id: string, rid: string): Promise<void> {
  const f = await loadForm(ctx, id, "edit");
  const r = await responseRow(f, rid);
  await repo(FormResponses).delete({ id: r.id, formId: f.row.id, workspaceId: f.row.workspaceId });
  // 这份答卷的 Shopify 推送记录一起删（还没推的也就不会再推了）
  await (await import("./shopify.ts")).deleteOrphanSync(f.row.workspaceId, f.row.id);
  if (r.objectId) {
    try {
      const { deleteResponseObject } = await import("./ontology.ts");
      await deleteResponseObject(f.row.workspaceId, r.id);
    } catch (e) {
      console.warn("[forms] 删除答卷对应的本体对象失败：" + (e instanceof Error ? e.message : String(e)));
    }
  }
}
