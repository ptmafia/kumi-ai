// 会话里 @ 资产（引用）：用户在会话里 @ 页面、文件、消息、目录，被 @ 的就成为这次会话的上下文。
//
//   - 不在 Agent 构建时圈定范围、也不给 Agent 开放整个资产库：范围只由会话里的用户自己圈定（session_references 表）。
//   - 发送时用发送人的权限逐个校验（resolveReferences）；内容按类型转成给模型看的文本，写进用户消息末尾的
//     <references> 块（referencesBlock，与附件的 <attachments> 同一种写法），并把引用写进会话的引用范围（addToScope）。
//   - 会话有引用范围时，Agent 多两个只读工具（server/engine/tools.ts）：read_reference / search_references。
//     每次调用都用当前运行用户的权限复查（scopedAsset / searchScope）：资产被移出目录、取消分享、删除后就读不到了。
//   - 子 Agent 在同一个会话里、以同一个用户的权限运行，委派时继承同一个引用范围（工具按会话编译，见 tools.ts）。
//   - 给模型看的说明是中文固定文本（与附件说明一致），不随界面语言变化。
//   - Agent 开着「可以读取工作空间资产」（AgentConfig.workspaceAssets，默认开）时，read_reference / query_table 从「只限 @ 范围」
//     放宽为「有查看权限即可」（readReference 的 access = "workspace"，访问检查见 server/engine/workspace-assets.ts）；
//     @ 仍然是「精确指定 + 优先」：内容随消息内联，search_assets 的结果里排在最前。
import { maskPersonalText } from "../../shared/pii-text.ts";
import { type ChordContext } from "./agent-types.ts";
import { In, IsNull } from "typeorm";
import { repo } from "../db/data-source.ts";
import { AssetMessages, AssetPages, AssetPaths, Assets, SessionReferences, type AssetRow, type SessionReferenceRow } from "../db/entities.ts";
import { ApiError, fail, now, type Context } from "../store";
import { getAsset, listAssets, type LoadedAsset } from "../assets/repo";
import { atLeast, permissionsOf } from "../assets/acl";
import { readAssetFile } from "./assets";
import { isTextLike, sanitizeFileName } from "./uploads";
import { docxText, isDocx } from "./docx-text.ts";
import { inlineTableStats, readTable, tableFormatOf, TABLE_MAX_FILE_BYTES } from "./tabular";
import type { SandboxEnv } from "./sandbox";
import { formatBytes } from "../../shared/attachments";
import { REFERENCE_KINDS, REFERENCE_MAX_COUNT, isReferenceKind, type ReferenceKind } from "../../shared/references";
import { activeColumns } from "../../shared/tables.ts";
import { countRows, openTableById, queryRows, type TableHandle } from "./tables/store";
import { describeTable } from "./tables/api";

/** 单项内联上限（字符）：超过就截断，写明可以用 read_reference 读后续 */
export const INLINE_MAX_CHARS = 32 * 1024;
/** 一条消息里所有引用内联的合计上限（字符）：放不下的只给说明，按需读取 */
export const INLINE_TOTAL_MAX_CHARS = 96 * 1024;
/** read_reference 一次返回的字符数 */
export const READ_CHUNK_CHARS = 32 * 1024;
/** 目录清单：最多列多少项、展开几层 */
export const FOLDER_LIST_MAX = 100;
export const FOLDER_DEPTH_MAX = 3;
/** 范围内搜索：候选上限、返回条数、正文按文本读的文件数与大小上限 */
export const SEARCH_CANDIDATE_MAX = 2000;
export const SEARCH_RESULT_MAX = 20;
const SEARCH_FILE_BODIES_MAX = 100;
const TEXT_FILE_MAX_BYTES = 5 * 1024 * 1024;
const SEARCH_FILE_MAX_BYTES = 1024 * 1024;
/** 二进制文件按需放进沙箱的目录 */
export const SANDBOX_REFERENCES_DIR = "/home/user/references";
const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

/** 引用一律按运行 / 发送用户本人的权限读：去掉运行内部的 trusted（它只对配置类有意义，这里写明不依赖它） */
const asUser = (ctx: Context): Context => ({ ...ctx, trusted: false, system: false });

const KIND_NAME: Record<string, string> = { page: "页面", file: "文件", message: "消息", table: "数据表", folder: "目录", app: "应用", ontology: "本体", conversation: "对话" };
const ymd = (t: number) => new Date(Number(t)).toISOString().slice(0, 10);
const attr = (s: string | number) => String(s).replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
/** 内联内容里出现的块标记（页面里贴着别的会话的引用块、附件块）改写掉，免得把块提前结束或伪造引用标签 */
const neutralize = (s: string) => s.replace(/<(\/?)(references|ref|attachments|file)\b/gi, "&lt;$1$2");
const oneLine = (s: string, max: number) => {
  const chars = Array.from(String(s ?? "").replace(/\s+/g, " ").trim());
  return chars.length > max ? chars.slice(0, max - 1).join("") + "…" : chars.join("");
};

// ---------------------------------------------------------------- 页面 → 文本

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}
const inlineText = (s: string) => decodeEntities(s.replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();

/**
 * 页面（HTML）→ 给模型读的纯文本 / Markdown：去掉脚本、样式与不可见内容，保留标题（#）、列表（-）、表格（| |）、
 * 链接、粗体与代码块的结构。不是 HTML（Markdown、纯文本）时原样返回。
 */
export function htmlToText(html: string): string {
  if (!/<\/?[a-z][a-z0-9]*(\s[^>]*)?\/?>/i.test(html)) return html.trim();
  let s = html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style|noscript|template|svg|canvas|iframe|object|head)\b[\s\S]*?<\/\1\s*>/gi, "")
    .replace(/<(script|style|link|meta)\b[^>]*>/gi, "");
  // 代码块先换成占位，最后原样放回（不参与空白压缩）
  const pres: string[] = [];
  s = s.replace(/<pre\b[^>]*>([\s\S]*?)<\/pre\s*>/gi, (_, inner: string) => {
    pres.push("```\n" + decodeEntities(inner.replace(/<[^>]*>/g, "")).replace(/\n+$/, "") + "\n```");
    return `\n\n\u0000PRE${pres.length - 1}\u0000\n\n`;
  });
  s = s.replace(/<table\b[\s\S]*?<\/table\s*>/gi, (table) => {
    const rows = [...table.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr\s*>/gi)]
      .map((r) => [...r[1].matchAll(/<t[hd]\b[^>]*>([\s\S]*?)<\/t[hd]\s*>/gi)].map((c) => inlineText(c[1]).replaceAll("|", "\\|")))
      .filter((cells) => cells.length);
    if (!rows.length) return "\n";
    const width = Math.max(...rows.map((r) => r.length));
    const line = (cells: string[]) => "| " + [...cells, ...Array(width - cells.length).fill("")].join(" | ") + " |";
    return "\n\n" + [line(rows[0]), "|" + " --- |".repeat(width), ...rows.slice(1).map(line)].join("\n") + "\n\n";
  });
  s = s
    .replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1\s*>/gi, (_, n: string, inner: string) => `\n\n${"#".repeat(Number(n))} ${inlineText(inner)}\n\n`)
    .replace(/<a\b[^>]*href\s*=\s*["'](https?:[^"']+)["'][^>]*>([\s\S]*?)<\/a\s*>/gi, (_, href: string, inner: string) => {
      const text = inlineText(inner);
      return text && text !== href ? `[${text}](${href})` : href;
    })
    .replace(/<(strong|b)\b[^>]*>([\s\S]*?)<\/\1\s*>/gi, (_, _t, inner: string) => (inlineText(inner) ? `**${inlineText(inner)}**` : ""))
    .replace(/<code\b[^>]*>([\s\S]*?)<\/code\s*>/gi, (_, inner: string) => "`" + inlineText(inner) + "`")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<li\b[^>]*>/gi, "\n- ")
    .replace(/<\/li\s*>/gi, "\n")
    .replace(/<\/?(p|div|section|article|header|footer|main|nav|aside|blockquote|ul|ol|dl|dt|dd|figure|figcaption|hr|body|html)\b[^>]*>/gi, "\n\n")
    .replace(/<[^>]+>/g, "");
  s = decodeEntities(s)
    .split("\n")
    .map((l) => l.replace(/[ \t ]+/g, " ").trim())
    .join("\n")
    // 「- 」后面紧跟空行再是文字（<li><p>…）：接回同一行
    .replace(/^- *\n+(?=\S)/gm, "- ")
    .replace(/^-\s*$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return s.replace(/\u0000PRE(\d+)\u0000/g, (_, i: string) => pres[Number(i)] ?? "");
}

// ---------------------------------------------------------------- 内容

export type ReferenceContent =
  | { type: "text"; text: string }
  | { type: "image"; mimeType: string; size: number }
  | { type: "binary"; mimeType: string; size: number; fileName: string }
  | { type: "folder" };

const fileMeta = (a: LoadedAsset) => ({
  fileName: String(a.data?.fileName || a.name || "file"),
  mimeType: String(a.data?.mimeType || "application/octet-stream").toLowerCase(),
  size: Number(a.data?.size) || Number(a.size) || 0,
});

/**
 * 数据表给模型看的说明：结构（列、类型、选项、主键）与行数，提示用 query_table 查（docs/superpowers/specs/2026-10-09-app-tables-design.md §7）。
 * 键值存储（应用的键值数据，没有表结构）列出前 50 个键。
 */
export async function tableReferenceText(a: LoadedAsset): Promise<string> {
  const h = a.locatorId ? await openTableById(a.locatorId) : null;
  if (!h) {
    const { tableRows } = await import("./apps/app-data");
    const rows = a.locatorId ? await tableRows(a.locatorId, { limit: 50 }) : [];
    return [`这是应用的键值数据（没有表结构），共 ${Number((a.summary as { rows?: number })?.rows) || rows.length} 个键：`, ...rows.map((r) => `- ${r.key}：${oneLine(JSON.stringify(r.value), 200)}`)].join("\n");
  }
  return tableSchemaText(h, await countRows(h));
}
export function tableSchemaText(h: TableHandle, rows: number): string {
  const cols = activeColumns(h.schema).map((c) => {
    const extra = [c.type, c.required ? "必填" : "", c.unique ? "唯一" : "", c.options?.length ? `选项：${c.options.map((o) => (o.label && o.label !== o.value ? `${o.value}（${o.label}）` : o.value)).join(" / ")}` : "", c.type === "currency" ? c.currency : "", c.type === "percentage" ? "比例，0.12 = 12%" : ""].filter(Boolean).join("，");
    return `- ${c.name}${c.title && c.title !== c.name ? `（${c.title}）` : ""}：${extra}${c.description ? ` — ${oneLine(c.description, 100)}` : ""}`;
  });
  return [
    `数据表「${h.schema.title}」（${h.scope === "shared" ? "全空间共享" : "个人"}），共 ${rows} 行。${h.schema.description ? oneLine(h.schema.description, 200) : ""}`,
    "列：",
    ...cols,
    `系统字段：_id（主键${h.schema.primaryKey ? ` = ${h.schema.primaryKey}` : "，系统生成"}）、_createdAt、_updatedAt（毫秒时间戳）、_createdBy、_updatedBy（用户 id）。`,
    "用 query_table 查询：where 条件、sort 排序、cursor 翻页、aggregate 统计（count / sum / avg / min / max，可分组）。卡片里的数字用 query_table 结果的 $ref 引用。",
  ].join("\n");
}

/** 一个引用的内容：页面转文本、消息原文、文本类文件原文、数据表的结构；图片与其他二进制只给元数据。
 * 应用、本体、对话（只在读取工作空间资产时出现）：应用的说明与数据表、本体的元信息、对话的文字记录 */
export async function referenceContent(ctx: Context, a: LoadedAsset): Promise<ReferenceContent> {
  if (a.kind === "folder") return { type: "folder" };
  if (a.kind === "app" || a.kind === "ontology" || a.kind === "conversation") {
    const w = await import("./workspace-assets");
    return { type: "text", text: a.kind === "app" ? await w.appText(asUser(ctx), a) : a.kind === "ontology" ? w.ontologyText(a) : await w.conversationText(asUser(ctx), a) };
  }
  if (a.kind === "table") return { type: "text", text: await tableReferenceText(a) };
  // 设计规范（设计 2026-11-19 §4）：品牌、色彩占比、字体、Logo 规则、图片风格、语气与禁用（AI 写文案与做页面时按它）
  if (a.kind === "design_spec") {
    const { fieldsOf } = await import("../design-spec/service.ts");
    const { specDigest } = await import("../../shared/design-spec/schema.ts");
    const f = fieldsOf(a);
    return { type: "text", text: JSON.stringify({ ...specDigest({ ...f, name: a.name }), ...(f.logoText ? { logoText: f.logoText } : {}), ...(f.logoTagline ? { logoTagline: f.logoTagline } : {}), ...(f.logoRules.clearSpace ? { clearSpace: f.logoRules.clearSpace } : {}), ...(f.logoRules.minSize ? { minSize: f.logoRules.minSize } : {}), ...(f.sourceUrl ? { sourceUrl: f.sourceUrl } : {}) }, null, 1) };
  }
  if (a.kind === "page") return { type: "text", text: htmlToText(String(a.data?.content ?? "")) };
  if (a.kind === "message") return { type: "text", text: String(a.data?.content ?? "") };
  const f = fileMeta(a);
  if (IMAGE_TYPES.has(f.mimeType)) return { type: "image", mimeType: f.mimeType, size: f.size };
  if (isTextLike({ name: f.fileName, mimeType: f.mimeType }) && f.size <= TEXT_FILE_MAX_BYTES) {
    const { bytes } = await readAssetFile(asUser(ctx), a.id);
    return { type: "text", text: bytes.toString("utf8") };
  }
  // Word 文档：正文（段落文字）
  if (isDocx({ name: f.fileName, mimeType: f.mimeType }) && f.size <= TEXT_FILE_MAX_BYTES) {
    const text = docxText((await readAssetFile(asUser(ctx), a.id)).bytes);
    if (text) return { type: "text", text };
  }
  return { type: "binary", ...f };
}

/** 图片文件的正文（发送时作为图片内容给模型） */
export async function referenceImage(ctx: Context, a: LoadedAsset): Promise<{ data: string; mimeType: string }> {
  const { bytes, mimeType } = await readAssetFile(asUser(ctx), a.id);
  return { data: bytes.toString("base64"), mimeType: mimeType.toLowerCase() };
}
export const isImageReference = (a: LoadedAsset) => a.kind === "file" && IMAGE_TYPES.has(fileMeta(a).mimeType);
export const referenceSize = (a: LoadedAsset) => (a.kind === "file" ? fileMeta(a).size : Number(a.size) || 0);

// ---------------------------------------------------------------- 发送时校验

/**
 * 发送人能看到的引用（按传入顺序、去重）。不存在、在回收站、没有查看权限的一律拒绝，不透露它是什么；
 * 不能引用的类型（会话、应用、配置类）400。
 */
export async function resolveReferences(ctx: Context, ids: string[]): Promise<LoadedAsset[]> {
  const uniq = [...new Set(ids)];
  if (uniq.length > REFERENCE_MAX_COUNT) fail(400, "一条消息最多引用 {n} 项", { n: REFERENCE_MAX_COUNT });
  const out: LoadedAsset[] = [];
  for (const id of uniq) {
    let a: LoadedAsset;
    try {
      a = await getAsset(asUser(ctx), id, { withData: true });
    } catch (e) {
      if (e instanceof ApiError && (e.status === 404 || e.status === 403)) fail(404, "引用的内容不存在，或你没有查看权限，请移除后再发送", undefined, { code: "reference_unavailable" });
      throw e;
    }
    if (!isReferenceKind(a.kind)) fail(400, "只能引用页面、文件、消息、数据表和目录");
    out.push(a);
  }
  return out;
}

// ---------------------------------------------------------------- 目录清单

type Listed = Awaited<ReturnType<typeof listAssets>>[number];
function entryLine(k: Listed, deeper: boolean): string {
  const kind = k.kind;
  const meta = [`id: ${k.id}`];
  if (kind === "file") meta.push(String((k.summary as { mimeType?: string })?.mimeType || "application/octet-stream"));
  if (kind === "table") meta.push(`${Number((k.summary as { rows?: number })?.rows) || 0} 行`);
  else if (kind !== "folder") meta.push(formatBytes(Number(k.size) || 0));
  meta.push(`更新于 ${ymd(k.updatedAt)}`);
  if (deeper) meta.push("里面的内容未展开，可用 read_reference 读取这个目录");
  if (kind === "table") meta.push("用 query_table 查询");
  const desc = oneLine(k.description || "", 80);
  return `[${KIND_NAME[kind]}] ${oneLine(k.name, 120)}（${meta.join(" · ")}）${desc ? ` — ${desc}` : ""}`;
}

/** 目录清单（名称、类型、描述摘要、大小、更新时间）：递归 FOLDER_DEPTH_MAX 层、最多 FOLDER_LIST_MAX 项；只列这个用户看得到的 */
export async function folderListing(ctx: Context, folder: { id: string; name: string }, o: { maxItems?: number; maxDepth?: number; kinds?: readonly string[]; searchTool?: string } = {}): Promise<{ text: string; count: number; truncated: boolean }> {
  const maxItems = o.maxItems ?? FOLDER_LIST_MAX;
  const maxDepth = o.maxDepth ?? FOLDER_DEPTH_MAX;
  const lines: string[] = [];
  let count = 0;
  let truncated = false;
  const walk = async (parentId: string, depth: number): Promise<void> => {
    const kids = (await listAssets(asUser(ctx), { parentId, kinds: [...(o.kinds ?? REFERENCE_KINDS)] })).sort((a, b) => Number(b.kind === "folder") - Number(a.kind === "folder"));
    for (const k of kids) {
      if (count >= maxItems) {
        truncated = true;
        return;
      }
      count++;
      const deeper = k.kind === "folder" && depth + 1 >= maxDepth;
      lines.push(`${"  ".repeat(depth)}- ${entryLine(k, deeper)}`);
      if (k.kind === "folder" && !deeper) await walk(k.id, depth + 1);
    }
  };
  await walk(folder.id, 0);
  const head = count ? `目录「${oneLine(folder.name, 120)}」里的内容（共列出 ${count} 项${truncated ? `，只列出前 ${maxItems} 项` : ""}）：` : `目录「${oneLine(folder.name, 120)}」是空的（或里面没有你能查看的内容）。`;
  const tail = truncated ? (o.searchTool === "search_assets" ? "\n（还有更多内容没有列出，可用 search_assets 搜索。）" : "\n（还有更多内容没有列出，可用 search_references 在引用范围里搜索。）") : "";
  return { text: [head, ...lines].join("\n") + tail, count, truncated };
}

// ---------------------------------------------------------------- 引用块

/**
 * 引用块（追加在用户消息正文之后、附件块之前）。
 *   imageIds：已作为图片内容直接发给模型的图片文件；supportsImages：模型连接是否支持图片；sandbox：这次运行的 Agent 能用沙箱工具。
 */
export async function referencesBlock(
  ctx: Context,
  assets: LoadedAsset[],
  o: { imageIds?: ReadonlySet<string>; supportsImages?: boolean; sandbox?: boolean; onTableStats?: (result: unknown) => void } = {},
): Promise<string> {
  const lines: string[] = [
    "<references>",
    "（用户在这条消息里引用了下面这些资产库内容。它们已加入本会话的引用范围：之后的轮次也可以用 read_reference 读取全文、用 search_references 在范围内搜索。）",
  ];
  let used = 0;
  for (const a of assets) {
    const size = referenceSize(a);
    const head = `<ref id="${attr(a.id)}" kind="${a.kind}" name="${attr(oneLine(a.name, 200))}" updated="${ymd(a.updatedAt)}"${a.kind === "folder" ? "" : ` size="${size}"`}>`;
    const c = await referenceContent(ctx, a);
    let body: string;
    if (c.type === "folder") body = (await folderListing(ctx, a)).text;
    else if (c.type === "text") {
      const cap = Math.min(INLINE_MAX_CHARS, INLINE_TOTAL_MAX_CHARS - used);
      if (!c.text.trim()) body = "（内容为空）";
      else if (c.text.length <= cap) {
        body = c.text;
        used += c.text.length;
        // 表格文件原文内联时附全表数值列统计（稳定性审查 I2），并交给运行保护核对回答里的合计
        const f = a.kind === "file" ? fileMeta(a) : null;
        const stats = f && tableFormatOf({ name: f.fileName, mimeType: f.mimeType }) ? inlineTableStats({ name: f.fileName, mimeType: f.mimeType, bytes: new TextEncoder().encode(c.text) }) : null;
        if (stats) {
          body += `\n${stats.text}`;
          o.onTableStats?.(stats.result);
        }
      } else if (cap >= 1024) {
        body = c.text.slice(0, cap) + `\n（已截断：全文 ${c.text.length} 字，这里是前 ${cap} 字。可用 read_reference 读取后续，offset=${cap}）`;
        used += cap;
      } else body = `（内容较长（${c.text.length} 字），这条消息里放不下，没有内联。可用 read_reference 读取，offset 从 0 开始）`;
    } else if (c.type === "image") {
      const tool = o.sandbox ? "；需要用工具处理时，调用 read_reference 会把它放进沙箱并返回路径" : "";
      body = o.imageIds?.has(a.id)
        ? `（图片，${formatBytes(c.size)}，已作为图片内容直接发给你${tool}）`
        : o.supportsImages
          ? `（图片，${formatBytes(c.size)}，这条消息里的图片太多或太大，没有作为图片内容发给你${tool}）`
          : `（图片，${formatBytes(c.size)}；当前模型不支持图片输入，看不到图片内容${tool}）`;
    } else
      body = o.sandbox
        ? `（${formatBytes(c.size)}，${c.mimeType}，二进制或较大的文件，没有内联。需要处理时调用 read_reference，它会把文件放进沙箱并返回路径，再用 bash / python 处理）`
        : `（${formatBytes(c.size)}，${c.mimeType}，二进制或较大的文件，没有内联；当前 Agent 不能运行代码、处理文件，无法读取该文件内容。可以告诉用户在 Agent 设置里开启「代码执行」）`;
    // 内联的正文同样把个人信息打码（门槛 I07：模型拿不到原值，shared/pii-text.ts）
    lines.push(`${head}\n${neutralize(maskPersonalText(body))}\n</ref>`);
  }
  lines.push("</references>");
  return lines.join("\n");
}

// ---------------------------------------------------------------- 引用范围（持久化）

export async function scopeRows(ctx: Context, sessionId: string): Promise<SessionReferenceRow[]> {
  return repo(SessionReferences).find({ where: { sessionId, workspaceId: ctx.workspaceId }, order: { createdAt: "ASC", assetId: "ASC" } });
}

/** 把这次引用的资产加入会话的引用范围（已在范围里的更新名字快照） */
export async function addToScope(ctx: Context, sessionId: string, assets: { id: string; kind: string; name: string }[]): Promise<void> {
  if (!assets.length) return;
  const existing = new Set((await scopeRows(ctx, sessionId)).map((r) => r.assetId));
  const t = now();
  for (const [i, a] of assets.entries()) {
    const name = oneLine(a.name, 500);
    if (existing.has(a.id)) {
      await repo(SessionReferences).update({ sessionId, assetId: a.id, workspaceId: ctx.workspaceId }, { name });
      continue;
    }
    await repo(SessionReferences).insert({ sessionId, assetId: a.id, workspaceId: ctx.workspaceId, kind: a.kind, name, addedBy: ctx.userId || "", createdAt: t + i });
  }
}

/** 从引用范围里移除一项：之后的轮次不再能读（已经写进历史的内容不变） */
export async function removeFromScope(ctx: Context, sessionId: string, assetId: string): Promise<void> {
  const r = await repo(SessionReferences).delete({ sessionId, assetId, workspaceId: ctx.workspaceId });
  if (!r.affected) fail(404, "这一项已经不在本会话的引用范围里");
}

export async function deleteSessionReferences(ctx: Context, sessionId: string): Promise<void> {
  await repo(SessionReferences).delete({ sessionId, workspaceId: ctx.workspaceId });
}

export type ScopeItem = { id: string; kind: ReferenceKind; name: string; available: boolean; addedAt: number };

/** 页头「本会话引用」：看得到的用当前名字；已删除 / 在回收站 / 无权查看的用加入时的名字，标为不可用 */
export async function scopeView(ctx: Context, sessionId: string): Promise<ScopeItem[]> {
  const rows = await scopeRows(ctx, sessionId);
  if (!rows.length) return [];
  const assets = await repo(Assets).find({ where: { workspaceId: ctx.workspaceId, id: In(rows.map((r) => r.assetId)), deletedAt: IsNull() } });
  const perms = await permissionsOf(asUser(ctx), assets);
  const byId = new Map(assets.map((a) => [a.id, a]));
  return rows.map((r) => {
    const a = byId.get(r.assetId);
    const available = !!a && atLeast(perms.get(a.id) ?? "none", "view");
    return { id: r.assetId, kind: r.kind as ReferenceKind, name: available ? a!.name : r.name, available, addedAt: r.createdAt };
  });
}

// ---------------------------------------------------------------- 范围内读取

/** 范围内的一个资产（直接被引用，或在被引用的目录下）；按当前用户的权限读，读不到就报错 */
export async function scopedAsset(ctx: Context, sessionId: string, id: string): Promise<LoadedAsset> {
  const rows = await scopeRows(ctx, sessionId);
  if (!rows.length) fail(403, "本会话还没有引用任何内容");
  if (!rows.some((r) => r.assetId === id)) {
    const folders = rows.filter((r) => r.kind === "folder").map((r) => r.assetId);
    const inside =
      folders.length > 0 &&
      (await repo(AssetPaths).createQueryBuilder("p").where("p.assetId = :id AND p.depth > 0 AND p.ancestorId IN (:...folders)", { id: String(id).slice(0, 64), folders }).getCount()) > 0;
    if (!inside) fail(403, "这项内容不在本会话的引用范围里：只能读取用户在会话里引用的资产（以及被引用目录里的内容）");
  }
  let a: LoadedAsset;
  try {
    a = await getAsset(asUser(ctx), id, { withData: true });
  } catch (e) {
    if (e instanceof ApiError && (e.status === 404 || e.status === 403)) fail(404, "这项内容已被删除、移到了回收站，或当前用户没有查看权限");
    throw e;
  }
  if (!isReferenceKind(a.kind)) fail(403, "这项内容不在本会话的引用范围里：只能读取用户在会话里引用的资产（以及被引用目录里的内容）");
  return a;
}

/** read_reference 的结果：文本分段读（offset 按字符），目录给清单，二进制按需放进沙箱 */
export async function readReference(
  ctx: Context,
  sessionId: string,
  id: string,
  offset: number | undefined,
  o: { env?: () => Promise<SandboxEnv | undefined>; context?: ChordContext; sheet?: string; access?: "scope" | "workspace" } = {},
): Promise<Record<string, unknown>> {
  // 工作空间模式：有查看权限即可（类型限 WORKSPACE_KINDS）；否则只限本会话的 @ 范围
  const workspace = o.access === "workspace";
  const a = workspace ? await (await import("./workspace-assets")).workspaceAsset(ctx, id) : await scopedAsset(ctx, sessionId, id);
  const base = { id: a.id, kind: a.kind, name: a.name, updated: ymd(a.updatedAt) };
  // 数据表：结构 + 第一页（与不带条件的 query_table 相同），卡片可以 $ref 到某一格
  if (a.kind === "table") {
    const h = a.locatorId ? await openTableById(a.locatorId) : null;
    if (!h) return { ...base, content: await tableReferenceText(a) };
    const page = await queryRows(h, { limit: 50 });
    return { ...base, table: describeTable(h), total: await countRows(h), ...page, ...(page.nextCursor ? { note: "还有更多行：用 query_table 带 cursor 翻页，或用 where / aggregate 缩小范围" } : {}) };
  }
  // 表格类文件（CSV / TSV / XLSX / JSON）：返回结构化的行（server/engine/tabular.ts），offset 按行；卡片用 $ref 精确引用某一格。
  // 解析失败时按原来的方式读（文本分段 / 放进沙箱）。
  if (a.kind === "file") {
    const f = fileMeta(a);
    if (tableFormatOf({ name: f.fileName, mimeType: f.mimeType }) && f.size <= TABLE_MAX_FILE_BYTES) {
      try {
        const { bytes } = await readAssetFile(asUser(ctx), a.id);
        return { ...base, mimeType: f.mimeType, size: f.size, ...readTable({ name: f.fileName, mimeType: f.mimeType, bytes }, { offset, sheet: o.sheet }) };
      } catch {
        /* 解析不了：落到下面 */
      }
    }
  }
  const c = await referenceContent(ctx, a);
  if (c.type === "folder") {
    const l = workspace ? await folderListing(ctx, a, { kinds: (await import("./workspace-assets")).WORKSPACE_KINDS, searchTool: "search_assets" }) : await folderListing(ctx, a);
    return { ...base, listing: l.text };
  }
  if (c.type === "text") {
    const start = Math.max(0, Math.floor(Number(offset) || 0));
    const content = c.text.slice(start, start + READ_CHUNK_CHARS);
    const next = start + content.length < c.text.length ? start + content.length : null;
    return {
      ...base,
      length: c.text.length,
      offset: start,
      content,
      ...(next !== null ? { nextOffset: next, note: `还有后续内容，用 offset=${next} 继续读取` } : {}),
    };
  }
  const env = o.env ? await o.env() : undefined;
  const meta = { ...base, mimeType: c.mimeType, size: c.size };
  if (!env)
    return {
      ...meta,
      note: c.type === "image" ? "这是图片文件；当前 Agent 不能运行代码、处理文件，没法把它放进沙箱处理" : "这是二进制文件；当前 Agent 不能运行代码、处理文件，无法读取该文件内容。可以告诉用户在 Agent 设置里开启「代码执行」",
    };
  const { bytes, fileName } = await readAssetFile(asUser(ctx), a.id);
  const path = `${SANDBOX_REFERENCES_DIR}/${a.id.slice(-6)}-${sanitizeFileName(fileName)}`;
  const w = await env.writeFile(path, new Uint8Array(bytes), o.context ?? ({} as ChordContext));
  if (!w.ok) fail(500, "把文件放进沙箱失败：{error}", { error: w.error.message });
  return { ...meta, path, note: "文件已放进沙箱，可以用 bash / python 按路径处理" };
}

// ---------------------------------------------------------------- 范围内搜索

const likePattern = (q: string) => `%${q.toLowerCase().replace(/[!%_]/g, (c) => "!" + c)}%`;

/** 范围内的全部内容资产（被直接引用的 + 被引用目录下的），当前用户看得到的；最多 SEARCH_CANDIDATE_MAX 项 */
async function scopeCandidates(ctx: Context, sessionId: string): Promise<AssetRow[]> {
  const rows = await scopeRows(ctx, sessionId);
  const content = ["page", "file", "message", "table"];
  const direct = rows.filter((r) => r.kind !== "folder").map((r) => r.assetId);
  const folders = rows.filter((r) => r.kind === "folder").map((r) => r.assetId);
  const ids = new Set(direct);
  if (folders.length) {
    const inside = await repo(AssetPaths)
      .createQueryBuilder("p")
      .innerJoin("assets", "a", "a.id = p.assetId")
      .select(["p.assetId AS \"assetId\""])
      .where("p.ancestorId IN (:...folders) AND p.depth > 0", { folders })
      .andWhere("a.workspaceId = :ws AND a.deletedAt IS NULL AND a.kind IN (:...content)", { ws: ctx.workspaceId, content })
      .limit(SEARCH_CANDIDATE_MAX)
      .getRawMany<{ assetId: string }>();
    for (const r of inside) ids.add(r.assetId);
  }
  const list = [...ids].slice(0, SEARCH_CANDIDATE_MAX);
  const out: AssetRow[] = [];
  for (let i = 0; i < list.length; i += 500) {
    out.push(...(await repo(Assets).find({ where: { workspaceId: ctx.workspaceId, id: In(list.slice(i, i + 500)), deletedAt: IsNull() } })));
  }
  const perms = await permissionsOf(asUser(ctx), out.filter((a) => content.includes(a.kind)));
  return out.filter((a) => atLeast(perms.get(a.id) ?? "none", "view"));
}

/** 正文里命中词附近的一段（给模型判断要不要读全文） */
function snippetOf(text: string, terms: string[]): string {
  const lower = text.toLowerCase();
  const at = terms.map((t) => lower.indexOf(t)).filter((i) => i >= 0).sort((a, b) => a - b)[0];
  if (at === undefined) return oneLine(text, 160);
  const start = Math.max(0, at - 60);
  return (start > 0 ? "…" : "") + oneLine(text.slice(start, start + 200), 200);
}

export type SearchHit = { id: string; kind: string; name: string; description: string; size: number; updated: string; matched: string[]; snippet?: string };

/**
 * search_references：只在引用范围里按名称、描述与正文搜（多个词用空格分开，命中越多越靠前；名称命中优先）。
 * query 为空时列出范围里的内容。
 */
export async function searchScope(ctx: Context, sessionId: string, query: string): Promise<{ query: string; total: number; results: SearchHit[] }> {
  const rows = await scopeRows(ctx, sessionId);
  if (!rows.length) fail(403, "本会话还没有引用任何内容");
  const candidates = await scopeCandidates(ctx, sessionId);
  const terms = [...new Set(String(query ?? "").toLowerCase().split(/\s+/).filter(Boolean))].slice(0, 8);
  const score = new Map<string, number>();
  const matched = new Map<string, Set<string>>();
  const hit = (id: string, where: string, w: number) => {
    score.set(id, (score.get(id) ?? 0) + w);
    (matched.get(id) ?? matched.set(id, new Set()).get(id)!).add(where);
  };
  for (const a of candidates)
    for (const t of terms) {
      if (a.name.toLowerCase().includes(t)) hit(a.id, "名称", 3);
      if ((a.description || "").toLowerCase().includes(t)) hit(a.id, "描述", 2);
    }
  // 正文：页面、消息在数据库里按词 LIKE；文本类文件读出来找（数量、大小有上限）
  const bodies = new Map<string, string>();
  if (terms.length) {
    for (const [kind, table] of [["page", AssetPages], ["message", AssetMessages]] as const) {
      const of = candidates.filter((a) => a.kind === kind && a.locatorId);
      const byLocator = new Map(of.map((a) => [a.locatorId!, a.id]));
      for (let i = 0; i < of.length; i += 500) {
        const chunk = of.slice(i, i + 500).map((a) => a.locatorId!);
        for (const t of terms) {
          const found = await repo(table as typeof AssetPages)
            .createQueryBuilder("d")
            .select(["d.id AS \"id\""])
            .where("d.id IN (:...chunk)", { chunk })
            .andWhere(`LOWER(d.${kind === "page" ? "searchText" : "content"}) LIKE :q ESCAPE '!'`, { q: likePattern(t) })
            .getRawMany<{ id: string }>();
          for (const r of found) hit(byLocator.get(r.id)!, "正文", 1);
        }
      }
    }
    const files = candidates.filter((a) => a.kind === "file");
    let read = 0;
    for (const a of files) {
      if (read >= SEARCH_FILE_BODIES_MAX) break;
      const s = (() => {
        try {
          return JSON.parse(a.summary || "{}");
        } catch {
          return {};
        }
      })();
      const name = String(s.fileName || a.name);
      const mimeType = String(s.mimeType || "application/octet-stream");
      if (!isTextLike({ name, mimeType }) || (Number(a.size) || 0) > SEARCH_FILE_MAX_BYTES) continue;
      read++;
      try {
        const text = (await readAssetFile(asUser(ctx), a.id)).bytes.toString("utf8");
        const lower = text.toLowerCase();
        let any = false;
        for (const t of terms) if (lower.includes(t)) (hit(a.id, "正文", 1), (any = true));
        if (any) bodies.set(a.id, text);
      } catch {
        /* 读不到的文件跳过 */
      }
    }
  }
  const ranked = (terms.length ? candidates.filter((a) => score.has(a.id)) : candidates).sort(
    (x, y) => (score.get(y.id) ?? 0) - (score.get(x.id) ?? 0) || Number(y.updatedAt) - Number(x.updatedAt),
  );
  const top = ranked.slice(0, SEARCH_RESULT_MAX);
  // 结果里的正文片段：只给前几条读正文（页面转成文本后再取片段）
  const results: SearchHit[] = [];
  for (const a of top) {
    let snippet: string | undefined;
    if (terms.length && matched.get(a.id)?.has("正文")) {
      try {
        const text = bodies.get(a.id) ?? (a.kind === "file" ? "" : (await referenceContent(ctx, await getAsset(asUser(ctx), a.id, { withData: true })) as { text?: string }).text ?? "");
        if (text) snippet = snippetOf(text, terms);
      } catch {
        /* 片段取不到不影响结果 */
      }
    }
    results.push({
      id: a.id,
      kind: a.kind,
      name: a.name,
      description: oneLine(a.description || "", 120),
      size: Number(a.size) || 0,
      updated: ymd(a.updatedAt),
      matched: [...(matched.get(a.id) ?? [])],
      ...(snippet ? { snippet } : {}),
    });
  }
  return { query: String(query ?? ""), total: ranked.length, results };
}

/** 给工具说明用的范围清单（模型和子 Agent 都能直接看到范围里有什么） */
export function scopeSummary(rows: SessionReferenceRow[], max = 30): string {
  const lines = rows.slice(0, max).map((r) => `- [${KIND_NAME[r.kind] ?? r.kind}] ${oneLine(r.name, 80)}（id: ${r.assetId}）`);
  if (rows.length > max) lines.push(`- ……另有 ${rows.length - max} 项`);
  return lines.join("\n");
}
