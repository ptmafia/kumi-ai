// query_table 查会话里的表格附件（2026-10-27 本体实测 P0 第 1 条：上传的 CRM 线索表、内容表没法按列分组汇总）。
// 附件按 read_attachment 同一套解析（server/engine/tabular.ts，表里自带的合计行不算）、同一套打码（调用方给的 masksOf，与 read_attachment 一致），
// 列类型按数据画像认（shared/ontology/build/profile.ts，上传导入用的那一个：数字、日期、编号），装进一个只活在这次调用里的内存 SQLite，
// 用数据表同一个查询引擎（server/engine/tables/query.ts）筛选、排序、翻页、统计——where / aggregate 的写法、报错与数据表完全一样。
// 只读、不落盘、不建资产：附件就是上传时的那一份，不会自动更新。
import Database from "better-sqlite3";
import { msg } from "../../shared/i18n/index.ts";
import { maskPersonalText, maskPersonalValues, type ColumnMask } from "../../shared/pii-text.ts";
import { profileTable, type ColumnProfile } from "../../shared/ontology/build/profile.ts";
import { parseDateLike, parseNumberLike, type Cell } from "../../shared/ontology/build/values.ts";
import type { ColumnType } from "../../shared/tables.ts";
import type { Context } from "../store";
import { ApiError } from "../store";
import { aggregateRaw, badQuery, countRaw, queryRaw, type QueryExec, type QueryTarget } from "./tables/query";
import { parseTableFile, tableFormatOf, totalRowsOf } from "./tabular";
import { listUploads, readUpload, type UploadMeta } from "./uploads";
import type { TableQuery } from "./workspace-assets";

/** 本会话里已发送的表格附件（按 id，或模型写的文件名）；不是附件返回 null（交给数据表的查法） */
export async function sentTableUpload(ctx: Context, sessionId: string, id: string): Promise<UploadMeta | null> {
  const key = String(id ?? "").trim();
  if (!key || !sessionId) return null;
  const sent = (await listUploads(ctx, sessionId).catch(() => [])).filter((u) => !u.pending && tableFormatOf(u));
  return sent.find((u) => u.id === key) ?? sent.filter((u) => u.name === key || u.sandboxName === key).at(-1) ?? null;
}

// i18n-ignore：给模型看的说明
export const ATTACHMENT_SNAPSHOT_NOTE =
  "这是用户在这个对话里上传的文件，按上传时的内容算：只读这一次，不会自动更新，定时任务和别的对话也看不到它。用户说以后会给新数据时，如实告诉他每次把新文件传到对话里再问。";

type Typed = { name: string; key: string; type: ColumnType; percent?: boolean };

/** 一列按画像定类型：数字（不是编号、小数点拿得准）→ number；日期（日月顺序拿得准）→ date（带时刻的按日期查）；其余按文字 */
export function attachmentColumnType(c: ColumnProfile): { type: ColumnType; percent?: boolean } {
  const numeric = !!c.numeric && (c.kind === "number" || c.kind === "currency" || c.kind === "percent") && !c.numberFormat?.ambiguous && c.role !== "identifier" && c.role !== "dimension";
  if (numeric) return { type: "number", ...(c.kind === "percent" ? { percent: true } : {}) };
  if ((c.kind === "date" || c.kind === "datetime") && c.dates && !c.dates.ambiguous) return { type: "date" };
  return { type: "text" };
}

function valueOf(t: Typed, c: ColumnProfile, v: Cell | undefined): string | number | null {
  if (v === null || v === undefined || (typeof v === "string" && !v.trim())) return null;
  if (t.type === "number") return parseNumberLike(v, { decimal: c.numberFormat?.decimal ?? undefined })?.value ?? null;
  if (t.type === "date") return parseDateLike(v, { monthFirst: c.dates?.monthFirst })?.ymd ?? null;
  // 文字列再按格式打一次码：手机号这类读成数字的格子（列名、判断都没认出）在这里才变成文字，库里也只存打码后的
  return maskPersonalText(typeof v === "string" ? v.trim() : String(v));
}

/** 画像只看前这么多行定列类型（整表画像在十几万行时栈溢出，也慢；类型不需要每一行） */
const PROFILE_ROWS = 5000;
/** 打码判断的样本：每列最多这么多个非空值（稀疏的列也能判到） */
const MASK_SAMPLE = 200;

/** 每列取前 MASK_SAMPLE 个非空值拼成样本表（给决策服务按表头 + 形状判哪些列是个人信息） */
function maskSample(columns: string[], rows: Record<string, Cell>[]): { columns: string[]; rows: Record<string, Cell>[] } {
  const per = columns.map(() => [] as Cell[]);
  for (const r of rows) {
    let open = false;
    columns.forEach((c, j) => {
      if (per[j].length >= MASK_SAMPLE) return;
      open = true;
      const v = r[c];
      if (v !== null && v !== undefined && v !== "") per[j].push(v);
    });
    if (!open) break;
  }
  const n = Math.max(0, ...per.map((x) => x.length));
  return { columns, rows: Array.from({ length: n }, (_, i) => Object.fromEntries(columns.map((c, j) => [c, per[j][i] ?? null]))) };
}

type Built = { db: Database.Database; cols: Typed[]; sheet?: string; sheets?: string[]; sample: { columns: string[]; rows: Record<string, Cell>[] }; masks: string; at: number };
/**
 * 装好的附件按附件 id 留一会儿（同一个问题模型常连着查好几次；大文件解析、找合计行要十几秒）：最多 4 份、10 分钟。
 * 只在调用方确认过这是本会话已发送的附件之后才查缓存（sentTableUpload），权限照旧每次复查；打码判断变了就重装。
 */
const BUILT_MAX = 4;
const BUILT_TTL_MS = 10 * 60_000;
const built = new Map<string, Built>();
function dropBuilt(key: string) {
  const b = built.get(key);
  if (!b) return;
  built.delete(key);
  try {
    b.db.close();
  } catch {
    /* 已经关了 */
  }
}

async function build(ctx: Context, sessionId: string, u: UploadMeta, masksOf: (sample: { columns: string[]; rows: Record<string, Cell>[] }) => Promise<Record<string, ColumnMask> | undefined>): Promise<Built> {
  const key = `${ctx.workspaceId}/${sessionId}/${u.id}`;
  const now = Date.now();
  for (const [k, b] of built) if (now - b.at > BUILT_TTL_MS) dropBuilt(k);
  const hit = built.get(key);
  if (hit) {
    const masks = await masksOf(hit.sample);
    if (JSON.stringify(masks ?? null) === hit.masks) {
      built.delete(key);
      built.set(key, { ...hit, at: now });
      return hit;
    }
    dropBuilt(key);
  }
  const { bytes } = await readUpload(ctx, sessionId, u.id);
  let parsed: ReturnType<typeof parseTableFile>;
  try {
    parsed = parseTableFile({ name: u.name, mimeType: u.mimeType, bytes });
  } catch (e) {
    // i18n-ignore：给模型看的工具错误
    throw new Error(`「${u.name}」解析失败：${(e as Error).message}`);
  }
  // i18n-ignore：给模型看的工具错误
  if (parsed.type !== "table") throw new Error(`「${u.name}」不是表格形状的 JSON，没法按列查：用 read_attachment 读它`);
  const table = parsed.table;
  const totals = totalRowsOf(table);
  const keep = table.rows.map((r, i) => ({ r, n: i + 1 })).filter((x) => !totals.has(x.n - 1));
  // 个人信息先打码再算：分组的取值、明细里都拿不到原值（与 read_attachment 同一套：列名规则、决策服务、没答的列按格式）
  const sample = maskSample(table.columns, keep.map((x) => x.r));
  const masks = await masksOf(sample);
  const masked = maskPersonalValues({ columns: table.columns, rows: keep.map((x) => x.r) }, masks ? { masks } : {});
  const profile = profileTable({ columns: table.columns, rows: masked.rows.slice(0, PROFILE_ROWS) });
  const cols: Typed[] = table.columns.map((name, i) => ({ name, key: `c${i}`, ...attachmentColumnType(profile.columns[i]) }));
  const db = new Database(":memory:");
  try {
    db.exec('CREATE TABLE att ("s" INTEGER NOT NULL, "k" TEXT NOT NULL, "n" INTEGER NOT NULL, "v" TEXT NOT NULL)');
    const ins = db.prepare("INSERT INTO att (s, k, n, v) VALUES (1, ?, ?, ?)");
    db.transaction(() => {
      masked.rows.forEach((r, i) => {
        const value: Record<string, string | number | null> = {};
        cols.forEach((c, j) => (value[c.key] = valueOf(c, profile.columns[j], r[c.name])));
        // 键按行号补零：同值排序时按文件顺序
        ins.run(String(keep[i].n).padStart(9, "0"), keep[i].n, JSON.stringify(value));
      });
    })();
  } catch (e) {
    db.close();
    throw e;
  }
  // 样本留在进程内存里（不落盘、不给模型），下次查时用它重查打码判断：判断变了（决策服务这次答了）就重装
  const b: Built = { db, cols, ...(table.sheet ? { sheet: table.sheet } : {}), ...(table.sheets ? { sheets: table.sheets } : {}), sample, masks: JSON.stringify(masks ?? null), at: now };
  built.set(key, b);
  while (built.size > BUILT_MAX) dropBuilt(built.keys().next().value as string);
  return b;
}

/**
 * 查一份表格附件：返回与数据表的 query_table 同形的结果（{ id, name, kind: "attachment", columns, groups } 或 { …, total, rows, nextCursor }），
 * rows 的每一行是 { _row: 文件里第几个数据行, 列名: 值 }。masksOf：按表头 + 每列的样本判断哪些列要打码（与 read_attachment 同一套）。
 * 调用方先用 sentTableUpload 确认这是本会话已发送的附件。
 */
export async function queryAttachment(
  ctx: Context,
  sessionId: string,
  u: UploadMeta,
  q: TableQuery,
  o: { masksOf: (sample: { columns: string[]; rows: Record<string, Cell>[] }) => Promise<Record<string, ColumnMask> | undefined> },
): Promise<Record<string, unknown>> {
  const { db, cols, sheet, sheets } = await build(ctx, sessionId, u, o.masksOf);
  const exec: QueryExec = { dialect: "sqlite", run: async (sql, params) => db.prepare(sql).all(...(params as never[])) as Record<string, unknown>[] };
  const target: QueryTarget<Record<string, unknown>> = {
    table: "att",
    scope: [{ column: "s", value: 1 }],
    // _row：文件里第几个数据行（默认按它排序，就是文件顺序）
    system: { _row: { column: "n", type: "system_number" }, _createdAt: { column: "n", type: "system_number" } },
    columns: cols.map((c) => ({ name: c.name, type: c.type, json: c.key })),
    valueColumn: "v",
    keyColumn: "k",
    select: [
      { as: "n", column: "n" },
      { as: "v", column: "v" },
    ],
    rowOf: (x) => {
      const v = JSON.parse(String(x.v)) as Record<string, unknown>;
      return { _row: Number(x.n), ...Object.fromEntries(cols.map((c) => [c.name, v[c.key] ?? null])) };
    },
  };
  const columns = cols.map((c) => ({ name: c.name, type: c.type, ...(c.percent ? { format: "percent" } : {}) }));
  const base = { id: u.id, name: u.name, kind: "attachment", columns, ...(sheet ? { sheet } : {}), ...(sheets ? { sheets } : {}) };
  // i18n-ignore：给模型看的说明
  const noteOf = (extra?: string) =>
    [extra, cols.some((c) => c.percent) ? "format 为 percent 的列存的是小数（12% 是 0.12）。" : "", sheets && sheet ? `只查了第一个工作表「${sheet}」；别的工作表用 read_attachment 带 sheet 读。` : "", ATTACHMENT_SNAPSHOT_NOTE].filter(Boolean).join(" ");
  const sort = typeof q.sort === "string" && q.sort.replace(/^-/, "") === "_createdAt" ? q.sort.replace("_createdAt", "_row") : q.sort;
  try {
    if (q.aggregate) {
      const r = await aggregateRaw(target as QueryTarget<unknown>, { where: q.where, ...q.aggregate } as Parameters<typeof aggregateRaw>[1], exec);
      return { ...base, groups: r.groups, ...(r.truncated ? { truncated: true } : {}), note: noteOf() };
    }
    const page = await queryRaw(target, { where: q.where, sort, limit: q.limit ?? 50, cursor: q.cursor }, exec);
    const total = await countRaw(target as QueryTarget<unknown>, q.where, exec);
    // i18n-ignore：给模型看的说明
    return { ...base, total, rows: page.rows, nextCursor: page.nextCursor, note: noteOf(page.nextCursor ? "还有更多行，用 cursor 继续读；要合计、分组用 aggregate。" : undefined) };
  } catch (e) {
    // 列名写错：列出这份附件有哪些列（模型常把「来源渠道」写成「渠道」）
    if (e instanceof ApiError && e.code === "unknown_column") badQuery(msg("没有列「{column}」。这份附件的列：{columns}"), { column: String((e.details as { column?: string } | undefined)?.column ?? ""), columns: cols.map((c) => c.name).join("、") });
    throw e;
  }
}
