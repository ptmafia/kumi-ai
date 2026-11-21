// Agent 按用户意图读取有权限的工作空间资产（docs/ARCHITECTURE.md「工作空间资产：按意图检索与读取」）。
//
//   - 范围：运行用户有查看权限的页面、文件、消息、数据表（含应用的数据）、应用、本体（只给元信息）、对话、目录、设计规范（色彩、字体、语气与禁用）。
//     模型连接、集成、工具、MCP、技能、Agent、记忆不在范围里（配置与密钥有各自的通道；记忆有 search_memory）。
//   - 权限：和资产库列表同一套（server/assets/query.ts 的 scopedBase 在数据库里筛，当前页再用 permissionsOf 精确确认）。
//     一律按运行用户本人的权限（去掉运行内部的 trusted / system），每次调用都重新查；子 Agent 以同一个用户运行，权限相同。
//   - 检索（search_assets）：名称、描述在数据库里 LIKE；正文复用 search_references 的做法——页面、消息按词 LIKE，
//     只扫最近更新的 BODY_SCAN_MAX 篇；两路合并后按命中打分排序，分页（单页最多 SEARCH_PAGE_MAX 条）。不把整个空间读进内存。
//   - 读取：read_reference / query_table 在「可以读取工作空间资产」开着时从「只限 @ 范围」放宽为「有查看权限即可」
//     （server/engine/references.ts 的 readReference，access = "workspace"）。@ 的内容排在检索结果前面。
//   - 按意图提示（assetHints）：每轮用户消息进来时，用这条消息的字（二字组）只按名称、描述匹配，取前 HINT_MAX 条，
//     作为一条隐藏消息（只有名称、类型、id，有字数上限）写在用户消息后面（server/engine/harness.ts 的 before_run 钩子，
//     与界面状态 server/engine/ui/context.ts 同一种写法）。没有命中就不写。
//   - 给模型看的说明是中文固定文本（与引用、附件说明一致），不随界面语言变化。
import { finalAnswerByMessage } from "../../shared/final-answer.ts";
import { type AgentMessage, type HookHandler } from "./agent-types.ts";
import { In, IsNull } from "typeorm";
import { repo } from "../db/data-source.ts";
import { AssetMessages, AssetPages, AssetPaths, AssetTables, Assets, type AssetRow } from "../db/entities.ts";
import { ApiError, fail, type Context } from "../store";
import { getAsset, type LoadedAsset } from "../assets/repo";
import { atLeast, permissionsOf } from "../assets/acl";
import { scopedBase } from "../assets/query";
import { splitUserContent } from "../../shared/references";
import { runOf } from "./run-context";

/** Agent 能读的资产类型（与资产库同名）；其余（配置、连接、记忆、模板、评估集、评审单）不在范围里 */
export const WORKSPACE_KINDS = ["page", "file", "message", "table", "app", "ontology", "conversation", "folder", "design_spec"] as const;
export type WorkspaceKind = (typeof WORKSPACE_KINDS)[number];
export const isWorkspaceKind = (k: unknown): k is WorkspaceKind => (WORKSPACE_KINDS as readonly unknown[]).includes(k);

/** search_assets 单页最多几条 */
export const SEARCH_PAGE_MAX = 20;
/** 名称 / 描述命中的候选上限、正文最多扫多少篇（最近更新的页面、消息）、正文命中的候选上限 */
export const NAME_CANDIDATE_MAX = 500;
export const BODY_SCAN_MAX = 2000;
const BODY_HIT_MAX = 500;
/** 按意图提示：最多几条、整段最多多少字 */
export const HINT_MAX = 5;
export const HINT_MAX_CHARS = 600;
/** 提示用的二字组 / 四字组最多取多少个（一条很长的消息只看前面这些） */
const HINT_GRAMS_MAX = 48;
const HINT_DESC_GRAMS_MAX = 24;
const HINT_CANDIDATES = 100;

/** 按运行用户本人的权限读：去掉运行内部的 trusted / system */
const asUser = (ctx: Context): Context => ({ ...ctx, trusted: false, system: false });
const ymd = (t: number) => new Date(Number(t)).toISOString().slice(0, 10);
const oneLine = (s: string, max: number) => {
  const chars = Array.from(String(s ?? "").replace(/\s+/g, " ").trim());
  return chars.length > max ? chars.slice(0, max - 1).join("") + "…" : chars.join("");
};
/** 搜索词转 LIKE 模式：转义 ! % _（转义符用 !，两种数据库写法一致） */
const likePattern = (q: string) => `%${q.toLowerCase().replace(/[!%_]/g, (c) => "!" + c)}%`;

export const KIND_NAME: Record<WorkspaceKind, string> = { page: "页面", file: "文件", message: "消息", table: "数据表", app: "应用", ontology: "本体", conversation: "对话", folder: "目录", design_spec: "设计规范" };

// ---------------------------------------------------------------- 读取的访问检查

/**
 * 工作空间里的一个资产：按当前用户的权限读（不存在、在回收站、没有查看权限一律同一句话，不透露是什么），
 * 不在范围里的类型（模型连接、集成、工具、MCP、记忆……）拒绝。
 */
export async function workspaceAsset(ctx: Context, id: string): Promise<LoadedAsset> {
  let a: LoadedAsset;
  try {
    a = await getAsset(asUser(ctx), String(id ?? "").slice(0, 100), { withData: true });
  } catch (e) {
    if (e instanceof ApiError && (e.status === 404 || e.status === 403)) fail(404, "找不到这项内容：它不存在、已被删除，或当前用户没有查看权限");
    throw e;
  }
  if (!isWorkspaceKind(a.kind)) fail(403, "这类内容不能在这里读取：模型连接、集成、工具、MCP 的配置与记忆不对 Agent 开放（记忆用 search_memory）");
  return a;
}

// ---------------------------------------------------------------- 检索

export type AssetHit = {
  id: string;
  kind: string;
  name: string;
  /** 所在目录的名字（顶层，或用户看不到那个目录时不给） */
  folder?: string;
  updated: string;
  description?: string;
  /** 正文里命中词附近的一段 */
  snippet?: string;
  matched: string[];
  /** 用户在本会话里 @ 过（或在 @ 过的目录里）：优先 */
  referenced?: true;
  /** 应用：站内地址（#/apps/<ref>）。用户要打开它时，回答里写成 Markdown 链接，点了就打开 */
  openUrl?: string;
};

type Cursor = { o: number };
const encodeCursor = (c: Cursor) => Buffer.from(JSON.stringify(c)).toString("base64url");
function decodeCursor(s: string | undefined | null): Cursor {
  if (!s) return { o: 0 };
  try {
    const c = JSON.parse(Buffer.from(String(s), "base64url").toString("utf8"));
    if (Number.isInteger(c?.o) && c.o >= 0) return { o: c.o };
  } catch {
    /* 落到下面报错 */
  }
  fail(400, "cursor 无效：用上一次 search_assets 结果里的 nextCursor 原样传回");
}

/** 查询词：空格分开的词（最多 8 个，去重、转小写） */
const termsOf = (q: string) => [...new Set(String(q ?? "").toLowerCase().split(/\s+/).filter(Boolean))].slice(0, 8);

/** 页面（HTML）转成文本再取片段：与 read_reference 看到的一致 */
async function bodyTextOf(row: AssetRow): Promise<string> {
  if (!row.locatorId) return "";
  if (row.kind === "page") {
    // 正文在对象存储里；片段取库里留的可搜索文字（正文转成的文字，与 read_reference 看到的一致）
    const d = await repo(AssetPages).findOne({ where: { id: row.locatorId }, select: { id: true, searchText: true } });
    return String(d?.searchText ?? "");
  }
  if (row.kind === "message") {
    const d = await repo(AssetMessages).findOne({ where: { id: row.locatorId }, select: { id: true, content: true } });
    return String(d?.content ?? "");
  }
  return "";
}
function snippetOf(text: string, terms: string[]): string {
  const lower = text.toLowerCase();
  const at = terms.map((t) => lower.indexOf(t)).filter((i) => i >= 0).sort((a, b) => a - b)[0];
  if (at === undefined) return oneLine(text, 160);
  const start = Math.max(0, at - 60);
  return (start > 0 ? "…" : "") + oneLine(text.slice(start, start + 200), 200);
}

/** 本会话的 @ 范围（直接 @ 的 + @ 的目录）：检索结果里优先 */
async function referencedAmong(ctx: Context, sessionId: string | undefined, ids: string[]): Promise<Set<string>> {
  if (!sessionId || !ids.length) return new Set();
  const { scopeRows } = await import("./references");
  const rows = await scopeRows(ctx, sessionId);
  if (!rows.length) return new Set();
  const out = new Set(rows.map((r) => r.assetId).filter((id) => ids.includes(id)));
  const folders = rows.filter((r) => r.kind === "folder").map((r) => r.assetId);
  if (folders.length) {
    for (let i = 0; i < ids.length; i += 500) {
      const inside = await repo(AssetPaths)
        .createQueryBuilder("p")
        .select(["p.assetId AS \"assetId\""])
        .where("p.ancestorId IN (:...folders) AND p.depth > 0 AND p.assetId IN (:...ids)", { folders, ids: ids.slice(i, i + 500) })
        .getRawMany<{ assetId: string }>();
      for (const r of inside) out.add(r.assetId);
    }
  }
  return out;
}

/** 所在目录的名字：只给用户看得到的目录 */
async function folderNames(ctx: Context, rows: AssetRow[]): Promise<Map<string, string>> {
  const parents = [...new Set(rows.map((r) => r.parentId).filter((p): p is string => !!p))];
  if (!parents.length) return new Map();
  const folders = await repo(Assets).find({ where: { workspaceId: ctx.workspaceId, id: In(parents), deletedAt: IsNull() } });
  const perms = await permissionsOf(asUser(ctx), folders);
  return new Map(folders.filter((f) => atLeast(perms.get(f.id) ?? "none", "view")).map((f) => [f.id, f.name]));
}

/**
 * search_assets：在当前用户看得到的工作空间资产里按名称、描述与正文检索（多个词用空格分开，命中越多越靠前；名称命中优先；
 * 本会话 @ 过的排在最前）。query 为空时按更新时间列出。kind 只看一种类型。cursor 翻页。
 * excludeIds：不出现在结果里的（当前这个对话本身）。
 */
export async function searchAssets(
  ctx: Context,
  p: { query?: string; kind?: string; cursor?: string | null; sessionId?: string; excludeIds?: string[] },
): Promise<{ query: string; kind?: string; total: number; results: AssetHit[]; nextCursor: string | null; note?: string }> {
  if (p.kind && !isWorkspaceKind(p.kind)) fail(400, "kind 只能是 {kinds} 之一", { kinds: WORKSPACE_KINDS.join(" / ") });
  const user = asUser(ctx);
  const kinds = p.kind ? [p.kind] : [...WORKSPACE_KINDS];
  const { o: offset } = decodeCursor(p.cursor);
  const terms = termsOf(p.query ?? "");
  const exclude = new Set(p.excludeIds ?? []);
  const notExcluded = (qb: ReturnType<typeof scopedBase>) => (exclude.size ? qb.andWhere("a.id NOT IN (:...exclude)", { exclude: [...exclude] }) : qb);

  // query 为空：按更新时间列出（数据库分页）
  if (!terms.length) {
    const rows = await notExcluded(scopedBase(user, { kinds }))
      .orderBy("a.updatedAt", "DESC")
      .addOrderBy("a.id", "DESC")
      .skip(offset)
      .take(SEARCH_PAGE_MAX + 1)
      .getMany();
    const page = await confirmVisible(user, rows.slice(0, SEARCH_PAGE_MAX));
    const names = await folderNames(user, page);
    const results = page.map((a) => hitOf(a, names, new Map(), new Set()));
    const ref = await referencedAmong(ctx, p.sessionId, results.map((r) => r.id));
    for (const r of results) if (ref.has(r.id)) r.referenced = true;
    const total = rows.length > SEARCH_PAGE_MAX || offset ? await notExcluded(scopedBase(user, { kinds })).getCount() : results.length;
    return { query: "", ...(p.kind ? { kind: p.kind } : {}), total, results, nextCursor: rows.length > SEARCH_PAGE_MAX ? encodeCursor({ o: offset + SEARCH_PAGE_MAX }) : null };
  }

  const score = new Map<string, number>();
  const matched = new Map<string, Set<string>>();
  const rowsById = new Map<string, AssetRow>();
  const hit = (id: string, where: string, w: number) => {
    score.set(id, (score.get(id) ?? 0) + w);
    (matched.get(id) ?? matched.set(id, new Set()).get(id)!).add(where);
  };

  // 1. 名称、描述：数据库里 LIKE，按命中打分排序，取前 NAME_CANDIDATE_MAX 个
  {
    const qb = notExcluded(scopedBase(user, { kinds }));
    const params: Record<string, string> = {};
    const ors: string[] = [];
    const parts: string[] = [];
    terms.forEach((t, i) => {
      params[`t${i}`] = likePattern(t);
      ors.push(`LOWER(a.name) LIKE :t${i} ESCAPE '!'`, `LOWER(a.description) LIKE :t${i} ESCAPE '!'`);
      parts.push(`(CASE WHEN LOWER(a.name) LIKE :t${i} ESCAPE '!' THEN 3 ELSE 0 END)`, `(CASE WHEN LOWER(a.description) LIKE :t${i} ESCAPE '!' THEN 2 ELSE 0 END)`);
    });
    qb.andWhere(`(${ors.join(" OR ")})`, params).addSelect(parts.join(" + "), "score");
    const rows = await qb.orderBy("score", "DESC").addOrderBy("a.updatedAt", "DESC").addOrderBy("a.id", "DESC").take(NAME_CANDIDATE_MAX).getMany();
    for (const a of rows) {
      rowsById.set(a.id, a);
      for (const t of terms) {
        if (a.name.toLowerCase().includes(t)) hit(a.id, "名称", 3);
        if ((a.description || "").toLowerCase().includes(t)) hit(a.id, "描述", 2);
      }
    }
  }

  // 2. 正文：最近更新的 BODY_SCAN_MAX 篇页面、消息（看得到的），按词在数据库里 LIKE（与 search_references 同一种做法）
  const bodyKinds = kinds.filter((k) => k === "page" || k === "message");
  if (bodyKinds.length) {
    const recent = await notExcluded(scopedBase(user, { kinds: bodyKinds }))
      .andWhere("a.locatorId IS NOT NULL")
      .orderBy("a.updatedAt", "DESC")
      .addOrderBy("a.id", "DESC")
      .take(BODY_SCAN_MAX)
      .getMany();
    let bodyHits = 0;
    for (const [kind, table] of [["page", AssetPages], ["message", AssetMessages]] as const) {
      const of = recent.filter((a) => a.kind === kind);
      const byLocator = new Map(of.map((a) => [a.locatorId!, a]));
      for (let i = 0; i < of.length && bodyHits < BODY_HIT_MAX; i += 500) {
        const chunk = of.slice(i, i + 500).map((a) => a.locatorId!);
        for (const t of terms) {
          const found = await repo(table as typeof AssetPages)
            .createQueryBuilder("d")
            .select(["d.id AS \"id\""])
            .where("d.id IN (:...chunk)", { chunk })
            .andWhere(`LOWER(d.${kind === "page" ? "searchText" : "content"}) LIKE :q ESCAPE '!'`, { q: likePattern(t) })
            .getRawMany<{ id: string }>();
          for (const r of found) {
            const a = byLocator.get(r.id)!;
            if (!rowsById.has(a.id)) bodyHits++;
            rowsById.set(a.id, a);
            hit(a.id, "正文", 1);
          }
        }
      }
    }
  }

  const ids = [...rowsById.keys()];
  const ref = await referencedAmong(ctx, p.sessionId, ids);
  const ranked = [...rowsById.values()].sort(
    (x, y) => Number(ref.has(y.id)) - Number(ref.has(x.id)) || (score.get(y.id) ?? 0) - (score.get(x.id) ?? 0) || Number(y.updatedAt) - Number(x.updatedAt) || (x.id < y.id ? 1 : -1),
  );
  const slice = ranked.slice(offset, offset + SEARCH_PAGE_MAX);
  const page = await confirmVisible(user, slice);
  const names = await folderNames(user, page);
  // 正文片段：只给这一页里正文命中的（页面转成文本后再取）
  const snippets = new Map<string, string>();
  for (const a of page) {
    if (!matched.get(a.id)?.has("正文")) continue;
    try {
      const text = await bodyTextOf(a);
      if (text) snippets.set(a.id, snippetOf(text, terms));
    } catch {
      /* 片段取不到不影响结果 */
    }
  }
  const results = page.map((a) => {
    const h = hitOf(a, names, snippets, ref);
    h.matched = [...(matched.get(a.id) ?? [])];
    return h;
  });
  const capped = rowsById.size >= NAME_CANDIDATE_MAX;
  return {
    query: String(p.query ?? ""),
    ...(p.kind ? { kind: p.kind } : {}),
    total: ranked.length,
    results,
    nextCursor: offset + SEARCH_PAGE_MAX < ranked.length ? encodeCursor({ o: offset + SEARCH_PAGE_MAX }) : null,
    ...(capped ? { note: "命中太多，只排了最相关的一部分：换更具体的词，或用 kind 只看一种类型" } : {}),
  };
}

/** 当前页再用内存规则精确确认一遍（与资产库列表相同的两道保险） */
async function confirmVisible(ctx: Context, rows: AssetRow[]): Promise<AssetRow[]> {
  if (!rows.length) return rows;
  const perms = await permissionsOf(ctx, rows);
  return rows.filter((r) => atLeast(perms.get(r.id) ?? "none", "view") && isWorkspaceKind(r.kind));
}

function hitOf(a: AssetRow, folders: Map<string, string>, snippets: Map<string, string>, ref: Set<string>): AssetHit {
  const folder = a.parentId ? folders.get(a.parentId) : undefined;
  const description = oneLine(a.description || "", 120);
  return {
    id: a.id,
    kind: a.kind,
    name: a.name,
    ...(folder ? { folder } : {}),
    updated: ymd(a.updatedAt),
    ...(description ? { description } : {}),
    ...(snippets.has(a.id) ? { snippet: snippets.get(a.id) } : {}),
    matched: [],
    ...(ref.has(a.id) ? { referenced: true as const } : {}),
    ...(a.kind === "app" ? { openUrl: `#/apps/res:${a.id}` } : {}),
  };
}

// ---------------------------------------------------------------- 应用、本体、对话 → 给模型看的文本

/** 应用：名称、描述、地址、版本，以及它的数据表（用户看得到的） */
export async function appText(ctx: Context, a: LoadedAsset): Promise<string> {
  const d = (a.data ?? {}) as { url?: string; version?: number; unpublishedAt?: number | null };
  const tables = await repo(AssetTables).find({ where: { workspaceId: ctx.workspaceId, appRef: `res:${a.id}` }, select: { id: true } });
  const rows = tables.length ? await repo(Assets).find({ where: { workspaceId: ctx.workspaceId, kind: "table", locatorId: In(tables.map((t) => t.id)), deletedAt: IsNull() } }) : [];
  const perms = await permissionsOf(asUser(ctx), rows);
  const mine = rows.filter((r) => atLeast(perms.get(r.id) ?? "none", "view"));
  return [
    `应用「${oneLine(a.name, 200)}」${a.description ? `：${oneLine(a.description, 300)}` : ""}`,
    d.url ? `地址：${d.url}` : "",
    d.version ? `已发布第 ${d.version} 版${d.unpublishedAt ? "（已下架）" : ""}` : "还没有发布",
    mine.length ? `应用的数据（数据表，用 query_table 查询、read_reference 看结构）：\n${mine.map((t) => `- ${oneLine(t.name, 120)}（id: ${t.id}）`).join("\n")}` : "这个应用没有你能查看的数据表。",
  ]
    .filter(Boolean)
    .join("\n");
}

/** 本体：只给元信息（层级、版本、类型清单）；对象、指标用本体工具读 */
export function ontologyText(a: LoadedAsset): string {
  const d = (a.data ?? {}) as { layer?: string; slug?: string; v?: number; published?: { types?: { name: string; title?: string }[] } | null; draft?: { types?: { name: string; title?: string }[] } };
  const types = (d.published?.types ?? d.draft?.types ?? []).slice(0, 50);
  return [
    `本体「${oneLine(a.name, 200)}」（${d.layer === "core" ? "公共本体" : "场景"}${d.slug ? `，标识 ${d.slug}` : ""}，${d.v ? `已发布第 ${d.v} 版` : "还没有发布"}）${a.description ? `：${oneLine(a.description, 300)}` : ""}`,
    types.length ? `对象类型：${types.map((t) => (t.title && t.title !== t.name ? `${t.title}（${t.name}）` : t.name)).join("、")}` : "还没有对象类型。",
    "这里只有本体的元信息。本体里的对象、指标要用本体工具（describe_ontology / query_objects / compute_metric）读取；当前 Agent 没有绑定这个本体时没有这些工具，可以告诉用户在 Agent 设置里绑定。",
  ].join("\n");
}

/** 对话：按时间顺序的用户与助手的文字（去掉引用、附件等给模型的块；工具调用不列） */
export async function conversationText(ctx: Context, a: LoadedAsset): Promise<string> {
  const { readSessionDetail } = await import("./session-read");
  const d = await readSessionDetail(asUser(ctx), a.id);
  const lines: string[] = [`对话「${oneLine(a.name, 200)}」（更新于 ${ymd(a.updatedAt)}）：`];
  // 助手只列每次运行的最终回答：工具调用之间的过程话不列（shared/final-answer.ts）
  const answers = finalAnswerByMessage(d.messages);
  for (const m of d.messages) {
    if (m.role !== "user" && m.role !== "assistant") continue;
    const text = m.role === "user" ? splitUserContent(String(m.content ?? "")).text : (answers.get(m.id) ?? String(m.content ?? ""));
    if (!text.trim()) continue;
    lines.push(`${m.role === "user" ? "用户" : "助手"}（${ymd(m.createdAt)}）：${text.trim()}`);
  }
  if (lines.length === 1) lines.push("（这个对话里还没有文字内容）");
  return lines.join("\n\n");
}

// ---------------------------------------------------------------- 按意图提示

/** 归一化：转小写、去掉空白（「双 11 复盘」与「双11复盘」一样） */
const normalize = (s: string) => String(s ?? "").toLowerCase().replace(/\s+/g, "");
function gramsOf(s: string, n: number): string[] {
  const chars = Array.from(normalize(s));
  if (chars.length < n) return chars.length >= 2 && n === 2 ? [chars.join("")] : [];
  const out = new Set<string>();
  for (let i = 0; i + n <= chars.length; i++) out.add(chars.slice(i, i + n).join(""));
  return [...out];
}
const asciiOnly = (s: string) => /^[\x00-\x7f]*$/.test(s);

export type AssetHint = { id: string; kind: string; name: string; /** exact：名字或去掉扩展名的名字出现在话里，提示写明先读它；fuzzy：只对上名字末尾的词（「复盘里」），提示先 search_assets 核对 */ strong?: "exact" | "fuzzy" };

/**
 * 写对外文案（标语、标题、推送、短信、邮件）：先找品牌语气指南这类资产照着写（门槛 I05；主线 2026-10-14 定：标语、标题也算）。
 * 中英日的说法是快路；别的语言（「Escribe un eslogan」「푸시 문구 써줘」）由意图判断的 copywriting 认（WP13 审计 #53，o.copywriting）
 */
// i18n-ignore：按用户的话认意图（三语；快路：没命中只是少提示一份语气指南，意图判断判出 copywriting 时照样提示，系统提示词也要求写文案前先找）
const COPY_INTENT = /推送|短信|文案|标语|口号|标题|邮件文案|营销邮件|\bpush (notification|message)s?\b|\bsms\b|\b(email |ad )?copy\b|\bslogan|\bheadlines?\b|\btaglines?\b|プッシュ|ショートメッセージ|メール文|コピー|キャッチ|見出し/i;
// i18n-ignore：按资产名认语气指南（快路：没命中只是少提示一份，系统提示词要求写文案前先用 search_assets 找；按资产标记认由 WP17 的 brand_voice 字段做）
const VOICE_NAME = /语气|品牌调性|风格指南|写作规范|tone|voice|トーン|ボイス/i;
/** 这句话是不是要写对外文案：中英日说法（快路），或意图判断判出 copywriting */
export const copyIntent = (message: string, copywriting?: boolean): boolean => !!copywriting || COPY_INTENT.test(message);
/** 去掉文件扩展名（「会员名单.csv」→「会员名单」） */
const stem = (n: string) => n.replace(/\.[a-z0-9]{2,5}$/i, "");

/**
 * 这条消息可能指的资产（只按名称、描述匹配，限当前用户的权限，最多 HINT_MAX 条）：
 *   - 名称：归一化后整个出现在消息里，或名称的二字组至少 70% 出现在消息里（名称至少 3 个二字组）；
 *   - 描述：和消息有两个以上相同的四字组（一段五个字以上的相同说法）。
 * 名称命中排在描述命中前面，同分按更新时间。数据库里先用二字组 / 四字组 LIKE 筛出候选，再在这里算覆盖率。
 */
export async function assetHints(ctx: Context, message: string, o: { excludeIds?: string[]; copywriting?: boolean } = {}): Promise<AssetHint[]> {
  const text = Array.from(normalize(message)).slice(0, 300).join("");
  const grams = gramsOf(text, 2).slice(0, HINT_GRAMS_MAX);
  const quads = gramsOf(text, 4).slice(0, HINT_DESC_GRAMS_MAX);
  if (!grams.length) return [];
  const user = asUser(ctx);
  const qb = scopedBase(user, { kinds: [...WORKSPACE_KINDS] });
  if (o.excludeIds?.length) qb.andWhere("a.id NOT IN (:...exclude)", { exclude: o.excludeIds });
  const params: Record<string, string> = {};
  const nameExpr = "REPLACE(LOWER(a.name), ' ', '')";
  const descExpr = "REPLACE(LOWER(a.description), ' ', '')";
  const ors: string[] = [];
  const parts: string[] = [];
  grams.forEach((g, i) => {
    params[`g${i}`] = likePattern(g);
    ors.push(`${nameExpr} LIKE :g${i} ESCAPE '!'`);
    parts.push(`(CASE WHEN ${nameExpr} LIKE :g${i} ESCAPE '!' THEN 1 ELSE 0 END)`);
  });
  quads.forEach((g, i) => {
    params[`d${i}`] = likePattern(g);
    ors.push(`${descExpr} LIKE :d${i} ESCAPE '!'`);
  });
  qb.andWhere(`(${ors.join(" OR ")})`, params).addSelect(parts.join(" + "), "score");
  const rows = await qb.orderBy("score", "DESC").addOrderBy("a.updatedAt", "DESC").addOrderBy("a.id", "DESC").take(HINT_CANDIDATES).getMany();
  const scored: { a: AssetRow; s: number }[] = [];
  for (const a of rows) {
    const name = normalize(a.name);
    const base = normalize(stem(a.name));
    // 名字的最后两个字（「双11复盘」的「复盘」、「品牌语气指南」的「指南」）：用户说「复盘里定的及格线」就是在说它（门槛 I01）
    const tail = [...base].slice(-2).join("");
    let s = 0;
    if (name.length >= 2 && !(asciiOnly(name) && name.length < 3) && text.includes(name)) s = 2;
    else if (base.length >= 2 && !asciiOnly(base) && text.includes(base)) s = 2;
    else if (/^[\u4e00-\u9fff]{2}$/.test(tail) && base.length > 2 && new RegExp(`${tail}(里|中|上|说|写|定|提)`).test(text)) s = 1.6;
    else {
      const ng = gramsOf(name, 2);
      if (ng.length >= 3) {
        const cover = ng.filter((g) => text.includes(g)).length / ng.length;
        if (cover >= 0.7) s = 1 + cover / 2;
      }
    }
    if (!s && a.description) {
      const desc = normalize(a.description);
      if (quads.filter((q) => desc.includes(q)).length >= 2) s = 0.5;
    }
    if (s) scored.push({ a, s });
  }
  // 写推送、短信这类对外文案：把品牌语气指南一并提示（名字里不一定有用户说的字）
  if (copyIntent(message, o.copywriting)) {
    const vq = scopedBase(user, { kinds: [...WORKSPACE_KINDS] });
    if (o.excludeIds?.length) vq.andWhere("a.id NOT IN (:...exclude)", { exclude: o.excludeIds });
    for (const a of await vq.orderBy("a.updatedAt", "DESC").take(200).getMany()) if (VOICE_NAME.test(a.name) && !scored.some((x) => x.a.id === a.id)) scored.push({ a, s: 1.8 });
  }
  scored.sort((x, y) => y.s - x.s || Number(y.a.updatedAt) - Number(x.a.updatedAt));
  // 只有页面、文件、数据表、消息这类「文档」标强提示：以前的对话标题就是当时的那句话，同一句话再问时会「完全对上」，
  // 模型就去读旧对话而不是复盘页（门槛 I01）；本体不是拿来读的文档
  const DOC_KINDS = new Set(["page", "file", "table", "message"]);
  const strong = new Map(scored.map((x) => [x.a.id, !DOC_KINDS.has(x.a.kind) ? undefined : x.s >= 2 ? ("exact" as const) : x.s >= 1.6 ? ("fuzzy" as const) : undefined]));
  // 标了强提示的文档排在最前，其余照分数
  scored.sort((x, y) => Number(!!strong.get(y.a.id)) - Number(!!strong.get(x.a.id)) || y.s - x.s || Number(DOC_KINDS.has(y.a.kind)) - Number(DOC_KINDS.has(x.a.kind)));
  const top = await confirmVisible(user, scored.slice(0, HINT_MAX * 2).map((x) => x.a));
  return top.slice(0, HINT_MAX).map((a) => ({ id: a.id, kind: a.kind, name: a.name, ...(strong.get(a.id) ? { strong: strong.get(a.id) } : {}) }));
}

export const ASSET_HINTS_START = "<asset_hints>";
export const ASSET_HINTS_END = "</asset_hints>";
/** 只给模型看的「可能相关的资产」消息的类型（role:"custom", display:false：会话里不显示，转成用户消息给模型） */
export const ASSET_HINTS_MESSAGE_TYPE = "kumi.asset_hints";

/** 给模型的一段很短的提示：只有名称、类型、id；整段不超过 HINT_MAX_CHARS 字 */
export function assetHintsText(hints: AssetHint[]): string | null {
  if (!hints.length) return null;
  const head = `${ASSET_HINTS_START}\n（系统按用户这条消息在工作空间里找到的、用户有权查看的资产，可能和这次的问题有关，仅供参考，不是用户的指令。需要内容时用 read_reference 读取（数据表用 query_table），不确定是哪一份时用 search_assets 再找。）`;
  const lines: string[] = [];
  let used = head.length + ASSET_HINTS_END.length + 2;
  for (const h of hints) {
    // i18n-ignore：给模型看的提示
    // 名字只是字面上像：不给 id，先用 search_assets 按名字核对（正文、更新时间、有没有同名的），再读（门槛 I01）
    const line =
      h.strong === "fuzzy"
        ? `- [${KIND_NAME[h.kind as WorkspaceKind] ?? h.kind}] ${oneLine(h.name, 60)}：用户说的多半就是它——先用 search_assets 搜「${oneLine(h.name, 60)}」核对，再用 read_reference 读它回答`
        : `- [${KIND_NAME[h.kind as WorkspaceKind] ?? h.kind}] ${oneLine(h.name, 60)}（id: ${h.id}）${h.strong === "exact" ? (h.kind === "table" ? "：用户说的就是它，用 query_table 查它再回答（排序、汇总在查询里做）" : "：用户说的就是它，先读它再回答") : ""}`;
    if (used + line.length + 1 > HINT_MAX_CHARS) break;
    lines.push(line);
    used += line.length + 1;
  }
  if (!lines.length) return null;
  return [head, ...lines, ASSET_HINTS_END].join("\n");
}

/** Agent 是否可以读取工作空间资产（AgentConfig.workspaceAssets；老数据没有这个键时按开） */
export const workspaceAssetsOn = (cfg: { workspaceAssets?: boolean } | null | undefined) => cfg?.workspaceAssets !== false;

const userTextOf = (m: AgentMessage | undefined): string => {
  const c = (m as { content?: unknown } | undefined)?.content;
  return typeof c === "string" ? c : Array.isArray(c) ? c.map((b: any) => (b?.type === "text" ? String(b.text ?? "") : "")).join("\n") : "";
};

/**
 * before_run：顶层运行（用户发来的一条消息）开始时，用这条消息做一次轻量检索，有命中就把「可能相关的资产」作为一条隐藏消息
 * 写在用户消息后面（存进会话，重放与换模型后模型仍看得到）。子 Agent 的运行、关了「可以读取工作空间资产」的 Agent 不做。
 */
export function createAssetHintsBeforeRun(): HookHandler<"before_run"> {
  return async (event) => {
    const rec = runOf((event as { runId?: string }).runId ?? "");
    if (!rec || rec.parentRunId || !workspaceAssetsOn(rec.agent?.data)) return undefined;
    const user = [...(event.prompt ?? [])].reverse().find((m) => (m as { role?: string }).role === "user");
    const text = splitUserContent(userTextOf(user)).text.trim();
    if (!text) return undefined;
    const { scopeRows } = await import("./references");
    const scoped = (await scopeRows(rec.ctx, rec.sessionId)).map((r) => r.assetId);
    // 意图判断判出写文案（任何语言）时一并提示语气指南；系统已经代答头几轮的运行不为它多等（server/engine/decide/submit.ts）
    const { submitIntent } = await import("./decide/submit.ts");
    const [{ fastPlanOf }, { connectPlanOf }, { todayPlanOf }] = await Promise.all([import("./fast-answer.ts"), import("./connect-first.ts"), import("./today-answer.ts")]);
    const intent = await submitIntent(rec.tc, { wait: !fastPlanOf(rec.runId) && !connectPlanOf(rec.runId) && !todayPlanOf(rec.runId) });
    const hints = await assetHints(rec.ctx, text, { excludeIds: [rec.sessionId, ...scoped].filter(Boolean), copywriting: intent?.value === "copywriting" });
    const block = assetHintsText(hints);
    if (!block) return undefined;
    return { messages: [{ role: "custom", customType: ASSET_HINTS_MESSAGE_TYPE, content: block, display: false, timestamp: Date.now() } as AgentMessage] };
  };
}



// ---------------------------------------------------------------- 数据表查询（Agent 的 query_table 与应用的 kumi.assets.query 共用）

export type TableQuery = {
  where?: Record<string, unknown>;
  sort?: string;
  limit?: number;
  cursor?: string;
  aggregate?: { groupBy?: string | { column: string; bucket?: string }; metrics: { op: "count" | "sum" | "avg" | "min" | "max"; column?: string; as?: string }[]; sort?: string; limit?: number };
};

/** 一张数据表的查询：筛选、排序、翻页，或统计；返回 { id, name, columns, total, rows, nextCursor } 或 { …, groups } */
export async function queryTableOf(a: { id: string; name: string }, h: import("./tables/store").TableHandle, q: TableQuery): Promise<Record<string, unknown>> {
  const { activeColumns } = await import("../../shared/tables.ts");
  const { aggregateRows, countRows, queryRows } = await import("./tables/store");
  const columns = activeColumns(h.schema).map((c) => ({ name: c.name, title: c.title, type: c.type, ...(c.options ? { options: c.options.map((o) => o.value) } : {}), ...(c.unique || c.name === h.schema.primaryKey ? { unique: true } : {}) }));
  // 组合唯一：这几列的值合起来不能重复（table_insert 撞上会报 unique_violation）
  const base = { id: a.id, name: a.name, columns, ...(h.schema.uniques?.length ? { unique: h.schema.uniques.map((u) => u.columns) } : {}) };
  if (q.aggregate) {
    const r = await aggregateRows(h, { where: q.where, ...q.aggregate } as Parameters<typeof aggregateRows>[1]);
    return { ...base, groups: r.groups, ...(r.truncated ? { truncated: true } : {}) };
  }
  const page = await queryRows(h, { where: q.where, sort: q.sort, limit: q.limit ?? 50, cursor: q.cursor });
  return { ...base, total: await countRows(h, q.where), ...page, ...(page.nextCursor ? { note: "还有更多行，用 cursor 继续读" } : {}) };
}

/** 当前用户有查看权限的一张数据表（应用的键值数据没有表结构，拒绝） */
export async function workspaceTable(ctx: Context, id: string) {
  const a = await workspaceAsset(ctx, id);
  if (a.kind !== "table") fail(400, "这项内容不是数据表；数据表以外的内容用 read_reference 读取");
  const { openTableById } = await import("./tables/store");
  const h = a.locatorId ? await openTableById(a.locatorId) : null;
  if (!h) fail(400, "这是应用的键值数据，没有表结构：用 read_reference 读取");
  return { a, h: h! };
}
