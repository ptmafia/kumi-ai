/**
 * 会话里 @ 资产（引用）的前端纯函数：输入框里的 @ 识别、引用列表、资产选择的请求地址、最近使用、发送载荷、步骤的人话名。
 * 服务端见 server/engine/references.ts；消息里的引用块解析在 shared/references.ts。
 */
import { REFERENCE_KINDS, REFERENCE_MAX_COUNT, type ReferenceKind, type ReferenceRef } from "../../../shared/references";
import { joinList, t } from "@/lib/i18n";
import { toHash } from "@/app/routes";

export { REFERENCE_KINDS, REFERENCE_MAX_COUNT, type ReferenceKind, type ReferenceRef };

/** 资产选择的类型筛选；「Agent」只列能点名的 Agent（会话里 @ 点名，有能点名的 Agent 时才出现） */
export type ReferenceFilter = "all" | "agent" | ReferenceKind;
export const REFERENCE_FILTERS: { value: ReferenceFilter; label: string }[] = [
  { value: "all", label: t("全部") },
  { value: "agent", label: t("picker-filter::Agent") },
  { value: "page", label: t("页面") },
  { value: "file", label: t("kind::文件") },
  { value: "message", label: t("消息") },
  { value: "table", label: t("数据表") },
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
export function pickerPath(o: { q: string; filter: Exclude<ReferenceFilter, "agent">; folderId?: string | null; cursor?: string | null }): string {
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

/** 随消息一起发的东西：附件（upload id）、引用（资产 id）、这一条的推理深度 */
export type RunExtras = {
  attachments?: { id: string }[];
  references?: { id: string }[];
  reasoningLevel?: string | null;
  /** 会话里 @ 点名：由哪个 Agent 回答 */ agentId?: string;
  /** 编辑器上下文（shared/editor-context.ts）：落地页编辑器的 AI 面板说明人在看原版还是版本 B */
  editorContext?: import("../../../shared/editor-context.ts").EditorContext | null;
};

/**
 * POST /sessions/:id/runs 的请求体：附件只带 upload id、引用只带资产 id；command 是斜杠命令（模板或技能，commandRequest 给出），
 * 与 @ 引用、附件、推理深度可以同用（docs/superpowers/specs/2026-10-08-composer-design.md §2）
 */
export function runBody(input: string | { template: string; args: string[] } | { skill: string; input?: string }, o: RunExtras = {}): Record<string, unknown> {
  return {
    ...(typeof input === "string" ? { input } : input),
    ...(o.attachments?.length ? { attachments: o.attachments.map((a) => a.id) } : {}),
    ...(o.references?.length ? { references: o.references.map((r) => r.id) } : {}),
    ...(o.reasoningLevel ? { reasoningLevel: o.reasoningLevel } : {}),
    // 会话里 @ 点名：这一条由哪个 Agent 回答（docs/superpowers/specs/2026-10-08-at-agent-design.md）
    ...(o.agentId ? { agentId: o.agentId } : {}),
    ...(o.editorContext ? { editorContext: o.editorContext } : {}),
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
    if (!name) return t("读取资产");
    const offset = Number(args?.offset) || 0;
    return offset > 0 ? t("读取「{name}」（续）", { name }) : t("读取「{name}」", { name });
  }
  if (toolName === "read_attachment") {
    // 附件 id（up_…）对人没有意义：有结果用结果里的文件名，模型传的是文件名时用它
    const arg = String(args?.id ?? "");
    const name = (typeof parsed?.name === "string" && parsed.name) || (arg && !/^up_[a-f0-9]{20}$/.test(arg) ? arg : "");
    // 步骤行前面已经有类型「附件」，名字不再重复
    return name ? t("读取「{name}」", { name }) : t("读取附件");
  }
  if (toolName === "query_table") {
    const name = (typeof parsed?.name === "string" && parsed.name) || names?.get(String(args?.id ?? ""));
    const agg = !!args?.aggregate;
    if (!name && /^up_[a-f0-9]{20}$/.test(String(args?.id ?? ""))) return agg ? t("统计附件") : t("查询附件");
    if (!name) return agg ? t("统计数据表") : t("查询数据表");
    return agg ? t("统计「{name}」", { name }) : t("查询「{name}」", { name });
  }
  if (toolName === "search_assets") {
    const q = typeof args?.query === "string" ? args.query.trim() : "";
    const total = typeof parsed?.total === "number" ? parsed.total : null;
    if (!q) return total === null ? t("列出最近的资产") : t("列出最近的资产：{n} 项", { n: total });
    return total === null ? t("搜索资产「{q}」", { q }) : t("搜索资产「{q}」：{n} 个结果", { q, n: total });
  }
  if (toolName === "search_references") {
    const q = typeof args?.query === "string" ? args.query.trim() : "";
    const total = typeof parsed?.total === "number" ? parsed.total : null;
    if (!q) return total === null ? t("列出引用范围里的内容") : t("列出引用范围里的内容：{n} 项", { n: total });
    return total === null ? t("在引用范围里搜索「{q}」", { q }) : t("在引用范围里搜索「{q}」：{n} 个结果", { q, n: total });
  }
  return null;
}

/**
 * 引用工具成功后的一句摘要（展开步骤时看到的那句，stepSummary.ts 调用）：读了哪一段、目录清单、放进沙箱的路径；搜到几个、是哪些。
 * 认不出结果时返回 null，走通用的「名字：成功」。
 */
export function referenceStepSummary(toolName: string, result: string | undefined): string | null {
  if (toolName !== "read_reference" && toolName !== "search_references" && toolName !== "search_assets" && toolName !== "read_attachment" && toolName !== "query_table") return null;
  let r: Record<string, any>;
  try {
    r = JSON.parse(result ?? "");
  } catch {
    return null;
  }
  if (!r || typeof r !== "object") return null;
  if (toolName === "search_references" || toolName === "search_assets") {
    if (typeof r.total !== "number") return null;
    if (!r.total) return toolName === "search_assets" ? t("没有找到「{q}」", { q: String(r.query ?? "") }) : t("在引用范围里没有找到「{q}」", { q: String(r.query ?? "") });
    const names = (Array.isArray(r.results) ? r.results : []).slice(0, 5).map((x: any) => String(x?.name ?? "")).filter(Boolean);
    return t("找到 {n} 个结果：{names}", { n: r.total, names: joinList(names) + (r.total > names.length ? "…" : "") });
  }
  const name = String(r.name ?? "");
  if (!name) return null;
  // 表格类文件读成了行（read_attachment，或 read_reference 读 CSV / XLSX）
  if (Array.isArray(r.rows) && typeof r.totalRows === "number") {
    const from = (Number(r.offset) || 0) + 1;
    const to = from + r.rows.length - 1;
    return r.rows.length < r.totalRows
      ? t("读取「{name}」：第 {from}–{to} 行（共 {total} 行）", { name, from, to, total: r.totalRows })
      : t("读取「{name}」：{total} 行", { name, total: r.totalRows });
  }
  // 数据表（query_table，或 read_reference 读数据表）：几行 / 几组
  if (Array.isArray(r.groups)) return t("「{name}」：{n} 组统计结果", { name, n: r.groups.length });
  if (Array.isArray(r.rows) && typeof r.total === "number")
    return r.rows.length < r.total ? t("「{name}」：{n} 行（共 {total} 行）", { name, n: r.rows.length, total: r.total }) : t("「{name}」：{total} 行", { name, total: r.total });
  if (typeof r.listing === "string") return t("读取「{name}」：目录清单", { name });
  if (typeof r.path === "string") return t("「{name}」已放进执行环境：{path}", { name, path: r.path });
  if (typeof r.content === "string" && typeof r.length === "number") {
    const from = (Number(r.offset) || 0) + 1;
    const to = (Number(r.offset) || 0) + r.content.length;
    return typeof r.nextOffset === "number"
      ? t("读取「{name}」：第 {from}–{to} 字，共 {total} 字，还有后续", { name, from, to, total: r.length })
      : t("读取「{name}」：第 {from}–{to} 字，共 {total} 字", { name, from, to, total: r.length });
  }
  return null;
}

/** 步骤里能点开的资产：读取 / 查询的那一项，或搜索结果的前 5 项（结果 JSON 里的 id、kind、name） */
export type StepAsset = { id: string; kind: string; name: string };
export function stepAssets(toolName: string, result: string | undefined): StepAsset[] {
  if (toolName !== "read_reference" && toolName !== "query_table" && toolName !== "search_assets" && toolName !== "search_references") return [];
  let r: Record<string, any>;
  try {
    r = JSON.parse(result ?? "");
  } catch {
    return [];
  }
  const ok = (x: any): x is StepAsset => !!x && typeof x.id === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(x.id) && typeof x.name === "string" && !!x.name;
  if (toolName === "search_assets" || toolName === "search_references") return (Array.isArray(r?.results) ? r.results : []).filter(ok).slice(0, 5).map((x: any) => ({ id: x.id, kind: String(x.kind ?? ""), name: x.name }));
  // 会话附件（query_table 查附件，kind: attachment）不是资产，没有详情页
  return ok(r) && r.kind !== "attachment" ? [{ id: r.id, kind: String(r.kind ?? (toolName === "query_table" ? "table" : "")), name: r.name }] : [];
}
/** 资产的站内地址：对话打开会话，其余打开资产详情 */
export const stepAssetHref = (a: StepAsset) => toHash(a.kind === "conversation" ? { name: "chat", sessionId: a.id } : { name: "asset", assetId: a.id });
