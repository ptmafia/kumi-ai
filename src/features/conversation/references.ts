/**
 * 会话里 @ 资产（引用）的前端纯函数：输入框里的 @ 识别、引用列表、资产选择的请求地址、最近使用、发送载荷、步骤的人话名。
 * 服务端见 server/engine/references.ts；消息里的引用块解析在 shared/references.ts。
 */
import { REFERENCE_KINDS, REFERENCE_MAX_COUNT, type ReferenceKind, type ReferenceRef } from "../../../shared/references";
import { t } from "@/lib/i18n";

export { REFERENCE_KINDS, REFERENCE_MAX_COUNT, type ReferenceKind, type ReferenceRef };

/** 资产选择的类型筛选 */
export type ReferenceFilter = "all" | ReferenceKind;
export const REFERENCE_FILTERS: { value: ReferenceFilter; label: string }[] = [
  { value: "all", label: t("全部") },
  { value: "page", label: t("页面") },
  { value: "file", label: t("kind::文件") },
  { value: "message", label: t("消息") },
  { value: "folder", label: t("目录") },
];

/**
 * 光标前的 @ 提及：@ 在开头或空白之后，后面到光标为止没有空白（最多 40 字）。返回 @ 的位置与查询词；不是提及时 null。
 * 邮箱（a@b）不算：@ 前面是字母数字。
 */
export function mentionAt(value: string, caret: number): { start: number; query: string } | null {
  const before = value.slice(0, caret);
  const m = /(^|\s)@([^\s@]{0,40})$/.exec(before);
  if (!m) return null;
  return { start: before.length - m[2].length - 1, query: m[2] };
}

/** 选中后从输入框里去掉「@查询词」，返回新的文本与光标位置 */
export function removeMention(value: string, mention: { start: number; query: string }): { value: string; caret: number } {
  const end = mention.start + 1 + mention.query.length;
  return { value: value.slice(0, mention.start) + value.slice(end), caret: mention.start };
}

/** 加一项引用：已经有了不重复；超过上限时给出原因 */
export function addReference(list: ReferenceRef[], ref: ReferenceRef): { list: ReferenceRef[]; error?: string } {
  if (list.some((r) => r.id === ref.id)) return { list };
  if (list.length >= REFERENCE_MAX_COUNT) return { list, error: t("一条消息最多引用 {n} 项", { n: REFERENCE_MAX_COUNT }) };
  return { list: [...list, { id: ref.id, kind: ref.kind, name: ref.name }] };
}

/** 资产选择一页的数量 */
export const PICKER_PAGE_SIZE = 30;

/**
 * 资产选择的请求（复用资产库的分页 / 搜索接口 GET /assets）：有搜索词时在全部内容里搜；没有时浏览目录（默认根目录，目录在前）。
 * 只列能引用的类型；接口只返回当前用户看得到的。
 */
export function pickerPath(o: { q: string; filter: ReferenceFilter; folderId?: string | null; cursor?: string | null }): string {
  const p = new URLSearchParams();
  p.set("kind", o.filter === "all" ? REFERENCE_KINDS.join(",") : o.filter === "folder" ? "folder" : `folder,${o.filter}`);
  if (o.q.trim()) {
    p.set("q", o.q.trim());
    // 搜索时只按所选类型（不夹带目录）
    if (o.filter !== "all") p.set("kind", o.filter);
  } else if (o.folderId) p.set("parentId", o.folderId);
  p.set("limit", String(PICKER_PAGE_SIZE));
  if (o.cursor) p.set("cursor", o.cursor);
  return `/assets?${p.toString()}`;
}

/** 这些 id 里当前用户还看得到哪些（GET /assets?ids=） */
export const visibleRefsPath = (ids: string[]) => `/assets?ids=${encodeURIComponent([...new Set(ids)].slice(0, 200).join(","))}&limit=200`;

// ---------------------------------------------------------------- 最近使用（按工作空间存在本机）

const RECENT_MAX = 6;
const recentKey = (ws: string) => `kumi.references.recent.${ws}`;
type StorageIO = { read: (k: string) => string | null; write: (k: string, v: string) => void };

export function readRecentRefs(ws: string, io: StorageIO): ReferenceRef[] {
  try {
    const v = JSON.parse(io.read(recentKey(ws)) ?? "[]");
    return Array.isArray(v) ? v.filter((x) => x && typeof x.id === "string" && typeof x.name === "string" && (REFERENCE_KINDS as readonly string[]).includes(x.kind)).slice(0, RECENT_MAX) : [];
  } catch {
    return [];
  }
}

/** 发送后记下这次引用的（最新的在前，去重） */
export function rememberRefs(ws: string, refs: ReferenceRef[], io: StorageIO & { read: (k: string) => string | null }): void {
  if (!refs.length) return;
  const seen = new Set(refs.map((r) => r.id));
  const next = [...refs.map((r) => ({ id: r.id, kind: r.kind, name: r.name })), ...readRecentRefs(ws, io).filter((r) => !seen.has(r.id))].slice(0, RECENT_MAX);
  io.write(recentKey(ws), JSON.stringify(next));
}

// ---------------------------------------------------------------- 发送载荷

/** POST /sessions/:id/runs 的请求体：附件只带 upload id、引用只带资产 id */
export function runBody(input: string, o: { attachments?: { id: string }[]; references?: { id: string }[] } = {}): Record<string, unknown> {
  return {
    input,
    ...(o.attachments?.length ? { attachments: o.attachments.map((a) => a.id) } : {}),
    ...(o.references?.length ? { references: o.references.map((r) => r.id) } : {}),
  };
}

// ---------------------------------------------------------------- 步骤的人话名

/**
 * read_reference / search_references 的步骤名：有结果时用结果里的资产名与结果数——「读取「Q3 投放复盘」」
 * 「在引用范围里搜索「转化率」：3 个结果」；还在执行时用已知的名字（引用标签里的）或泛称。
 */
export function referenceStepName(toolName: string, args: Record<string, unknown>, result: string | undefined, names?: ReadonlyMap<string, string>): string | null {
  let parsed: Record<string, unknown> | null = null;
  try {
    parsed = result ? (JSON.parse(result) as Record<string, unknown>) : null;
  } catch {
    parsed = null;
  }
  if (toolName === "read_reference") {
    const name = (typeof parsed?.name === "string" && parsed.name) || names?.get(String(args?.id ?? ""));
    if (!name) return t("读取引用的内容");
    const offset = Number(args?.offset) || 0;
    return offset > 0 ? t("读取「{name}」（续）", { name }) : t("读取「{name}」", { name });
  }
  if (toolName === "search_references") {
    const q = typeof args?.query === "string" ? args.query.trim() : "";
    const total = typeof parsed?.total === "number" ? parsed.total : null;
    if (!q) return total === null ? t("列出引用范围里的内容") : t("列出引用范围里的内容：{n} 项", { n: total });
    return total === null ? t("在引用范围里搜索「{q}」", { q }) : t("在引用范围里搜索「{q}」：{n} 个结果", { q, n: total });
  }
  return null;
}
