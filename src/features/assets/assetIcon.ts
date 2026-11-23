/**
 * 资产类型图标（fix/asset-type-icons，docs/design-system.md「图标」）：资产库、@ 选择、引用芯片、共享给我的、文件缩略卡、
 * 产出卡片、附件都从这里取同一套 lucide 线性图标。文件再按 MIME 与扩展名细分（压缩包、PDF、表格、图片、代码、音视频…）。
 *
 * 资产类型处只用类型图标，不放 Agent 头像（表情、图片）——Agent 自己的头像只用在识别 Agent 本身的地方（design-lint 规则 15）。
 * 图标是装饰（aria-hidden），类型名已经写在旁边的文字里。
 */
import { createElement } from "react";
import {
  AppWindow,
  BookOpen,
  Bot,
  Brain,
  AlarmClock,
  Blocks,
  Cable,
  ClipboardCheck,
  ClipboardList,
  Cpu,
  File,
  FileArchive,
  FileAudio,
  FileCode,
  FileImage,
  FileSpreadsheet,
  FileText,
  FileVideoCamera,
  Folder,
  LayoutPanelTop,
  LayoutTemplate,
  ListChecks,
  Megaphone,
  Lightbulb,
  MessageSquareText,
  MessagesSquare,
  PanelsTopLeft,
  PanelLeftDashed,
  Presentation,
  Network,
  Radar,
  Earth,
  SquareSplitHorizontal,
  Palette,
  Server,
  Table2,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import type { AssetKind } from "../../../shared/types";

/** 每种资产类型一个图标，互不相同（与「连接与能力」各页签、Agent 能力区的图标一致） */
export const KIND_ICON: Record<AssetKind, LucideIcon> = {
  folder: Folder,
  page: PanelsTopLeft,
  file: File,
  app: AppWindow,
  message: MessageSquareText,
  table: Table2,
  conversation: MessagesSquare,
  agent: Bot,
  skill: BookOpen,
  tool: Wrench,
  mcp: Server,
  integration: Cable,
  provider: Cpu,
  memory: Brain,
  template: LayoutTemplate,
  evalset: ListChecks,
  review: ClipboardCheck,
  ontology: Network,
  automation: AlarmClock,
  ui_config: PanelLeftDashed,
  // Kumi 官方模块：落地页不用 LayoutTemplate（应用模板已用），换同族的 LayoutPanelTop，保持各类型图标互不相同
  form: ClipboardList,
  landing_page: LayoutPanelTop,
  // 落地页组件（设计 §16）
  lp_component: Blocks,
  // 企划（做页面之前的策划案）、设计规范（品牌的标志、色彩、字体）
  plan: Lightbulb,
  design_spec: Palette,
  // Ptengine 档案（被采集的站点：热图、访问、转化的数据来源）
  ptengine_profile: Radar,
  // 客户自定义域名（落地页发到客户自己的地址）；不用 Globe：资产列表里 Globe 是「公开」的可见范围标记
  domain: Earth,
  // A/B 测试（同一页的原版与版本 B 对比；不用烧瓶：界面不出现「实验」的意象）
  ab_test: SquareSplitHorizontal,
  // 站内触达（弹窗 / 悬浮条：对站内访客说话；与「消息」的对话气泡区分开）
  onsite_message: Megaphone,
};

export type FileIconKind = "archive" | "pdf" | "document" | "spreadsheet" | "presentation" | "image" | "code" | "audio" | "video" | "text" | "generic";

export const FILE_ICON: Record<FileIconKind, LucideIcon> = {
  archive: FileArchive,
  pdf: FileText,
  document: FileText,
  spreadsheet: FileSpreadsheet,
  presentation: Presentation,
  image: FileImage,
  code: FileCode,
  audio: FileAudio,
  video: FileVideoCamera,
  text: FileText,
  generic: File,
};

const EXT: Record<Exclude<FileIconKind, "generic">, string[]> = {
  archive: ["zip", "tar", "gz", "tgz", "bz2", "xz", "rar", "7z", "jar", "whl"],
  pdf: ["pdf"],
  document: ["doc", "docx", "odt", "rtf", "pages", "epub"],
  spreadsheet: ["xlsx", "xls", "xlsm", "ods", "csv", "tsv", "numbers", "parquet"],
  presentation: ["ppt", "pptx", "odp", "key"],
  image: ["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "ico", "avif", "heic", "tif", "tiff"],
  code: ["js", "mjs", "cjs", "ts", "tsx", "jsx", "py", "rb", "go", "rs", "java", "kt", "swift", "c", "h", "cpp", "cs", "php", "sh", "sql", "json", "yaml", "yml", "toml", "xml", "html", "htm", "css", "scss", "vue", "svelte", "ipynb"],
  audio: ["mp3", "wav", "m4a", "aac", "flac", "ogg", "opus"],
  video: ["mp4", "mov", "webm", "mkv", "avi", "m4v"],
  text: ["md", "markdown", "txt", "log", "rst"],
};

/** 文件的细分类型：先看 MIME 的大类（图片 / 音频 / 视频），再看扩展名，最后看 MIME 的细节 */
export function fileIconKind(name: string, mimeType = ""): FileIconKind {
  const m = mimeType.toLowerCase();
  if (m.startsWith("image/")) return "image";
  if (m.startsWith("audio/")) return "audio";
  if (m.startsWith("video/")) return "video";
  const base = name.toLowerCase();
  const ext = base.includes(".") ? base.split(".").pop()! : "";
  if (ext) for (const [k, list] of Object.entries(EXT)) if (list.includes(ext)) return k as FileIconKind;
  if (m === "application/pdf") return "pdf";
  if (/spreadsheet|excel|csv|tab-separated/.test(m)) return "spreadsheet";
  if (/presentation|powerpoint/.test(m)) return "presentation";
  if (/wordprocessing|msword|opendocument\.text|rtf/.test(m)) return "document";
  if (/zip|tar|gzip|compressed|rar|7z|bzip/.test(m)) return "archive";
  if (/json|javascript|typescript|xml|x-sh|x-python|html|css|sql|yaml|toml/.test(m)) return "code";
  if (m.startsWith("text/")) return "text";
  return "generic";
}

export type AssetIconInput = { kind: AssetKind; name: string; summary?: { mimeType?: unknown } | Record<string, any> | null; mimeType?: string };

/** 资产的类型图标：文件用 MIME（摘要里或直接给的）+ 名字细分；其他按类型。Agent 一律是 Bot，不看它的头像 */
export function assetIcon(item: AssetIconInput): LucideIcon {
  if (item.kind === "file") {
    const mime = item.mimeType ?? (typeof item.summary?.mimeType === "string" ? item.summary.mimeType : "");
    return FILE_ICON[fileIconKind(item.name, mime)];
  }
  return KIND_ICON[item.kind] ?? File;
}

/** 资产类型图标；不给 className 时是列表行的 size-4、次要色。装饰，aria-hidden */
export function AssetTypeIcon({ item, className }: { item: AssetIconInput; className?: string }) {
  return createElement(assetIcon(item), { "aria-hidden": true, className: className ?? "size-4 shrink-0 text-ink-3" });
}
