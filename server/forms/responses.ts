/**
 * 答卷列表 / 详情 / 删除（设计 §7「分析」）。
 * 列表：没有按答案筛选 / 检索时，游标（updatedAt + id，新的在前）与 take(limit + 1) 下推到数据库，总数用 COUNT，翻得到全部答卷；
 * 有内存筛选时在读出来的最新 MAX_ROWS 份上筛、分页（truncated）。
 */
import { repo } from "../db/data-source.ts";
import { FormResponses, type FormResponseRow } from "../db/entities.ts";
import { fail, type Context } from "../store";
import type { Locale as UiLocale } from "../../shared/i18n/index.ts";
import { isEmptyAnswer } from "../../shared/forms/form.ts";
import type { ResponseDetail, ResponseFilter, ResponseRow } from "../../shared/forms/api.ts";
import { loadForm, type LoadedForm } from "./service.ts";
import { baseQuery, displayAnswer, firstNpsKey, label, loadDefs, needsScan, numberOf, rangeOf, selectRows, stateOf, toLoaded, type Loaded } from "./analytics.ts";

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
    return { total, items: page.map((r) => toRow(r, npsKey, steps)), nextCursor: list.length > limit ? cursorOf(page[page.length - 1]!) : null, truncated: false };
  }
  const { rows, truncated } = await selectRows(f, defs, filter, status, range);
  // 行的顺序来自数据库：按游标那一份的位置往后翻（不在 JS 里比较 id，避免与数据库排序规则不一致）
  const at = cur ? rows.findIndex((r) => r.updatedAt === cur.t && r.id === cur.id) : -1;
  const rest = cur ? (at >= 0 ? rows.slice(at + 1) : rows.filter((r) => r.updatedAt < cur.t)) : rows;
  const page = rest.slice(0, limit);
  return { total: rows.length, items: page.map((r) => toRow(r, npsKey, steps)), nextCursor: rest.length > limit ? cursorOf(page[page.length - 1]!) : null, truncated };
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
  return {
    ...toRow(r, firstNpsKey(defs), def.steps.length),
    answers: r.answers,
    meta: r.meta,
    objectId: r.objectId,
    items: defs.questions
      .filter((x) => !x.deleted || !isEmptyAnswer(r.answers[x.q.key]))
      .map((x) => ({ questionId: x.q.id, key: x.q.key, title: label(def, x.q.title) || x.q.key, type: x.q.type, display: displayAnswer(def, x.q, r.answers, ui), deleted: x.deleted })),
  };
}

/** 删一份答卷（编辑者以上）；本体里由它写出的「表单答卷」对象一并删掉（线索是人，留着） */
export async function deleteResponse(ctx: Context, id: string, rid: string): Promise<void> {
  const f = await loadForm(ctx, id, "edit");
  const r = await responseRow(f, rid);
  await repo(FormResponses).delete({ id: r.id, formId: f.row.id, workspaceId: f.row.workspaceId });
  if (r.objectId) {
    try {
      const { deleteResponseObject } = await import("./ontology.ts");
      await deleteResponseObject(f.row.workspaceId, r.id);
    } catch (e) {
      console.warn("[forms] 删除答卷对应的本体对象失败：" + (e instanceof Error ? e.message : String(e)));
    }
  }
}
