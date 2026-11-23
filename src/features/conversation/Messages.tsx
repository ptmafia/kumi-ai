import { memo, useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import type { AgentAvatar as AvatarValue } from "../../../shared/agent-avatar.ts";
import { formatBytes, isPreviewImage } from "../../../shared/attachments";
import { AppWindow, BookOpen, BookmarkCheck, BookmarkPlus, CornerDownRight, Download, ListPlus, MoreHorizontal, RotateCcw, SquareSplitHorizontal } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { AttachmentIcon } from "./AttachmentIcon";
import { ReferenceIcon } from "./ReferenceIcon";
import type { ReferenceRef } from "./references";
import ReactMarkdown, { defaultUrlTransform, type Components, type UrlTransform } from "react-markdown";
import remarkGfm from "remark-gfm";
import { AgentAvatar } from "@/components/AgentAvatar";
import { CopyButton } from "@/components/CopyButton";
import { FeedbackButton } from "./FeedbackButton";
import { formatDuration, formatFullTime, formatTime, formatTokens } from "@/lib/format";
import { waitedText } from "./runActivity";
import { runCreditsText } from "./stats";
import { commitChunk, newChunkState, rehypeChunks } from "./chunkFade";
import { fixCjkEmphasis, rehypeStripZwsp } from "./cjkEmphasis";
import { cn } from "@/lib/utils";
import { currentHash, inAppCodeHref, withBack } from "./inAppLink";
import { t } from "@/lib/i18n";
import { humanText } from "../../../shared/human-text.ts";

const actionButton =
  "relative hit-area inline-flex h-6 items-center gap-1 rounded-md px-1.5 whitespace-nowrap text-ink-3 outline-none hover:bg-hover hover:text-ink focus-visible:shadow-focus";

/** 回复操作行的按钮文字：回复窄于 36rem（420px 宽的窗口、开着右侧分栏）时只留图标，文字给读屏；token 数同时收进时间的悬停提示 */
const narrowLabel = "@max-[36rem]/reply:sr-only";

const hoverMeta =
  "flex items-center gap-1 text-caption text-ink-3 opacity-0 transition-opacity duration-fast group-hover:opacity-100 focus-within:opacity-100";

export type UserMessageProps = {
  text: string;
  /** 显式调用的技能名：text 以「/名字」开头时把它显示成标签 */
  skill?: string;
  createdAt: number;
  /** 同一位置的兄弟分支；total>1 时显示 ‹ i/n › 切换器（spec Phase 5） */
  siblings?: { index: number; total: number; targets: string[] };
  /** 条目标签 */
  label?: string;
  /** 应用工具界面发来的消息：标「来自「应用名」」 */
  fromApp?: string;
  /** 切换到某个兄弟分支（参数是 siblings.targets 里的目标，`branch:<n>`） */
  onSwitch?: (targetId: string) => void;
  /** 编辑这条消息并重发（形成新分支） */
  onEdit?: () => void;
  /** 编辑标签 */
  onLabel?: () => void;
  /** 随消息发送的图片；imageSrc 按 index 给出可显示的地址（blob: URL），没有时显示占位 */
  images?: { index: number; mimeType: string }[];
  imageSrc?: (index: number) => string | undefined;
  /** 随消息上传的文件；onDownloadFile 按 id 下载 */
  files?: { id: string; name: string; mimeType: string; size: number }[];
  onDownloadFile?: (id: string, name: string) => void;
  /** 图片附件的可显示地址（刚发送时是本地预览，之后是服务端预览取回的 blob:）；还没取到时显示占位 */
  fileSrc?: (uploadId: string) => string | undefined;
  /** 这条消息 @ 的资产：标签可以点开；referenceAvailable 返回 false（已删除 / 无权）时是灰色、不可打开的标签 */
  references?: ReferenceRef[];
  referenceAvailable?: (assetId: string) => boolean | undefined;
  onOpenReference?: (r: ReferenceRef) => void;
  /** 这条消息点名由谁回答（会话里 @ 点名 Agent）：气泡上方的「@ 名字」；gone = Agent 已删除或看不到（灰色） */
  mention?: { name: string; color?: string; avatar?: AvatarValue; gone?: boolean };
  /** 在落地页编辑器看 A/B 测试的版本 B 时发的：气泡上方的「在版本 B 里」 */
  editorB?: boolean;
};

export function UserMessage({ text, skill, createdAt, siblings, label, fromApp, onSwitch, onEdit, onLabel, images, imageSrc, files, onDownloadFile, fileSrc, references, referenceAvailable, onOpenReference, mention, editorB }: UserMessageProps) {
  const [zoomed, setZoomed] = useState<{ id: string; name: string } | null>(null);
  const imageFiles = (files ?? []).filter((f) => isPreviewImage(f.mimeType));
  const otherFiles = (files ?? []).filter((f) => !isPreviewImage(f.mimeType));
  // 图片附件已经显示成缩略图：模型连接支持图片时同一张图也作为图片块存在消息里，不再重复显示
  const blockImages = imageFiles.length ? [] : (images ?? []);
  const zoomSrc = zoomed ? fileSrc?.(zoomed.id) : undefined;
  // 没有 onSwitch（查看者、归档、运行中）时不显示切换器：点了没反应比不显示更糟（评审 M5）
  const many = !!siblings && siblings.total > 1 && !!onSwitch;
  const go = (delta: number) => {
    if (!siblings || !onSwitch) return;
    const next = (siblings.index + delta + siblings.total) % siblings.total;
    onSwitch(siblings.targets[next]);
  };
  return (
    <div className="group flex flex-col items-end gap-1">
      {label && <span className="rounded-xs bg-surface-2 px-1.5 py-0.5 text-micro text-ink-3">{label}</span>}
      {editorB && (
        <span className="inline-flex items-center gap-1 rounded-xs bg-accent-soft px-1.5 py-0.5 text-micro text-accent-ink" data-user-editor="b">
          <SquareSplitHorizontal aria-hidden className="size-3" />
          {t("在版本 B 里")}
        </span>
      )}
      {fromApp && (
        <span className="inline-flex items-center gap-1 text-micro text-ink-3">
          <AppWindow aria-hidden className="size-3" />
          {t("来自「{app}」", { app: fromApp })}
        </span>
      )}
      {imageFiles.length > 0 && (
        <div className="flex max-w-[80%] flex-wrap justify-end gap-1.5">
          {imageFiles.map((f) => {
            const src = fileSrc?.(f.id);
            return src ? (
              <button
                key={f.id}
                type="button"
                aria-label={t("查看大图 {name}", { name: f.name })}
                title={f.name}
                onClick={() => setZoomed({ id: f.id, name: f.name })}
                // 图片缩略图：大小随图片（通常远大于 32px），不用 hit-area（design-lint 规则 16）
                data-hit-exempt="thumbnail"
                className="overflow-hidden rounded-lg border border-border-soft outline-none focus-visible:shadow-focus"
              >
                <img src={src} alt={f.name} className="block max-h-48 max-w-full object-contain" style={{ maxWidth: "min(100%, 320px)" }} />
              </button>
            ) : (
              <span
                key={f.id}
                data-attachment-loading
                title={f.name}
                className="flex size-24 animate-pulse items-center justify-center rounded-lg border border-border-soft bg-surface-2"
              >
                <AttachmentIcon name={f.name} mimeType={f.mimeType} className="size-5 text-ink-4" />
              </span>
            );
          })}
        </div>
      )}
      {blockImages.length > 0 && (
        <div className="flex max-w-[80%] flex-wrap justify-end gap-1.5">
          {blockImages.map((img) => {
            const src = imageSrc?.(img.index);
            return src ? (
              <img key={img.index} src={src} alt={t("图片 {n}", { n: img.index })} className="max-h-48 max-w-full rounded-lg border border-border-soft object-contain" />
            ) : (
              <span key={img.index} className="rounded-lg border border-border-soft bg-surface-2 px-2 py-1 text-caption text-ink-3">{t("图片 {n} 载入中…", { n: img.index })}</span>
            );
          })}
        </div>
      )}
      {otherFiles.length > 0 && (
        <div className="flex max-w-[80%] flex-wrap justify-end gap-1.5">
          {otherFiles.map((f) => (
            <button
              key={f.id}
              type="button"
              aria-label={t("下载附件 {name}", { name: f.name })}
              title={t("下载 {name}", { name: f.name })}
              disabled={!onDownloadFile}
              onClick={() => onDownloadFile?.(f.id, f.name)}
              className="flex w-56 max-w-full items-center gap-2.5 rounded-lg border border-border-soft bg-surface py-1.5 pl-1.5 pr-2.5 text-left hover:bg-surface-2 disabled:hover:bg-surface"
            >
              <span className="flex size-9 shrink-0 items-center justify-center rounded-md bg-surface-2">
                <AttachmentIcon name={f.name} mimeType={f.mimeType} className="size-4.5 text-ink-3" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-caption text-ink">{f.name}</span>
                <span className="block text-micro text-ink-3">{formatBytes(f.size)}</span>
              </span>
            </button>
          ))}
        </div>
      )}
      {!!references?.length && (
        <ul aria-label={t("引用的资产")} className="m-0 flex max-w-[80%] list-none flex-wrap justify-end gap-1.5 p-0">
          {references.map((r) => {
            const gone = referenceAvailable?.(r.id) === false;
            return (
              <li key={r.id} className="flex min-w-0">
                <button
                  type="button"
                  disabled={gone || !onOpenReference}
                  aria-label={gone ? undefined : t("打开 {name}", { name: r.name })}
                  title={gone ? t("已删除或你没有查看权限") : r.name}
                  onClick={() => onOpenReference?.(r)}
                  data-reference-unavailable={gone ? "true" : undefined}
                  className={cn(
                    "relative hit-area inline-flex h-7 max-w-64 min-w-0 items-center gap-1.5 rounded-md border px-2 text-caption outline-none focus-visible:shadow-focus",
                    gone ? "cursor-not-allowed border-border-soft bg-surface-2 text-ink-4" : "border-border-soft bg-surface text-ink-2 enabled:hover:bg-surface-2",
                  )}
                >
                  <ReferenceIcon kind={r.kind} name={r.name} className={cn("size-3.5 shrink-0", gone ? "text-ink-4" : "text-ink-3")} />
                  <span className={cn("min-w-0 truncate", gone && "line-through")}>{r.name}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <Dialog open={!!zoomed} onOpenChange={(o) => !o && setZoomed(null)}>
        <DialogContent className="w-auto max-w-[min(92vw,1200px)] items-center p-3 pt-11">
          <DialogTitle className="absolute top-3.5 left-4 max-w-[70%] truncate text-ui font-medium">{zoomed?.name}</DialogTitle>
          <DialogDescription className="sr-only">{t("附件图片预览")}</DialogDescription>
          {zoomSrc && <img src={zoomSrc} alt={zoomed?.name ?? ""} className="max-h-[78vh] max-w-full rounded-md object-contain" />}
          {zoomed && onDownloadFile && (
            <button
              type="button"
              onClick={() => onDownloadFile(zoomed.id, zoomed.name)}
              className="hit-area absolute top-3.5 right-12 inline-flex h-7 items-center gap-1 rounded-md px-2 text-caption text-ink-3 hover:bg-hover hover:text-ink"
            >
              <Download className="size-3.5" />
              {t("下载")}
            </button>
          )}
        </DialogContent>
      </Dialog>
      {(text || mention) && (
        <div data-content className="max-w-[80%] rounded-xl rounded-br-xs bg-user-bubble px-3.5 py-2 text-body whitespace-pre-wrap break-words text-ink">
          {/* 点名（方案 A）：与输入框开头同样的「↪ Y」标记，小号；看不到的 Agent 灰色划线 */}
          {mention && (
            <span
              data-user-mention
              title={mention.gone ? t("「{name}」已删除或你看不到", { name: mention.name }) : t("这条由「{name}」回答", { name: mention.name })}
              className={cn(
                "mr-1.5 inline-flex h-5 max-w-full min-w-0 items-center gap-1 rounded-xs px-1.5 align-[1px] text-caption font-medium",
                mention.gone ? "bg-surface-2 text-ink-4" : "bg-accent-soft text-accent-ink",
              )}
            >
              <CornerDownRight className="size-3 shrink-0" aria-hidden />
              <span className={cn("min-w-0 truncate", mention.gone && "line-through")}>{mention.name}</span>
            </span>
          )}
          {skill && text.startsWith(`/${skill}`) ? (
            <>
              <span data-skill-chip={skill} className="mr-1.5 inline-flex items-center gap-1 rounded-md bg-accent-soft px-1.5 align-[1px] text-caption text-accent-ink">
                <BookOpen className="size-3.5" />
                <span className="font-mono">/{skill}</span>
              </span>
              {text.slice(skill.length + 1).trim()}
            </>
          ) : (
            text
          )}
        </div>
      )}
      <div className={cn(hoverMeta, many && "opacity-100")}>
        {many && (
          <span className="flex items-center gap-0.5 text-ink-3">
            <button type="button" aria-label={t("上一个分支")} className="relative hit-area rounded-xs px-1 hover:bg-surface-2" onClick={() => go(-1)}>
              ‹
            </button>
            <span>
              {siblings!.index + 1} / {siblings!.total}
            </span>
            <button type="button" aria-label={t("下一个分支")} className="relative hit-area rounded-xs px-1 hover:bg-surface-2" onClick={() => go(1)}>
              ›
            </button>
          </span>
        )}
        <span title={formatFullTime(createdAt)}>{formatTime(createdAt)}</span>
        <CopyButton text={text} />
        {onEdit && (
          <button type="button" className="relative hit-area rounded-xs px-1 hover:bg-surface-2 hover:text-ink-2" onClick={onEdit}>
            {t("编辑重发")}
          </button>
        )}
        {onLabel && (
          <button type="button" className="relative hit-area rounded-xs px-1 hover:bg-surface-2 hover:text-ink-2" onClick={onLabel}>
            {label ? t("改标签") : t("标签")}
          </button>
        )}
      </div>
    </div>
  );
}

/**
 * 每一轮回答上方的署名：这次运行的 Agent（会话里 @ 点名时是被点名的那个，悬停「由你点名回答」）。
 * 发送的瞬间就画出来（不等第一个字）；运行中头像缓慢呼吸（live），名字后面是 status（正在思考… · 17 秒），
 * 下面一行是 below（15 / 60 秒的说明）。docs/ui-patterns.md「运行中与等待」。
 */
export function AgentByline({ name, color, avatar, kumi, mentioned, live, status, below }: { name: string; color?: string; avatar?: AvatarValue; /** 主助手 Kumi：画品牌标志 */ kumi?: boolean; mentioned?: boolean; live?: boolean; status?: ReactNode; below?: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <div
        data-agent-byline={mentioned ? "mentioned" : "main"}
        data-live={live ? "" : undefined}
        className="flex min-h-5 min-w-0 items-center gap-2 text-caption text-ink-3"
      >
        {/* 呼吸环画在外面一层的伪元素上（头像本身 overflow-hidden 会裁掉外圈），只动 transform / opacity */}
        <span className={cn("inline-flex shrink-0", live && "run-breathe")}>
          <AgentAvatar name={name} color={color} avatar={avatar} kumi={kumi} size="xs" />
        </span>
        <span className="max-w-[60%] min-w-0 shrink-0 truncate">{name}</span>
        {mentioned && (
          <span data-mention-tag title={t("由你提及回答")} className="shrink-0 rounded-xs bg-accent-soft px-1.5 text-micro text-accent-ink">
            {t("mention-tag::提及")}
          </span>
        )}
        {status}
      </div>
      {below}
    </div>
  );
}

/**
 * Markdown 里的图片与链接（I3、M1）：
 * - 图片只直接显示 data: / blob:。外链图片会被浏览器立刻请求，模型被提示词注入后可以把对话内容
 *   拼进图片地址带出去（零点击外发），所以改成"外部图片 · {alt 或域名}"的链接，点了才在新标签页打开。
 *   index.html 的 CSP（img-src 'self' data: blob:）是第二道防线。
 * - http(s) 链接在新标签页打开，不让 Kumi 所在的标签页跳走、丢掉输入框里的草稿；
 *   站内 #/ 链接在本页跳转；去集成页的带上当前地址（back），抽屉里能回到对话；行内代码里的站内地址也渲染成链接。
 * urlTransform：默认规则会把 data: / blob: 清成空地址，这里只对图片的 src 放行这两种；
 * 其余一律交给默认规则（javascript: 之类仍然被清掉）。
 */
const INLINE_IMAGE = /^(?:data|blob):/i;
/** 含协议相对的 //host：它同样指向外站 */
const EXTERNAL = /^(?:https?:)?\/\//i;
const urlTransform: UrlTransform = (url, key, node) =>
  key === "src" && node.tagName === "img" && INLINE_IMAGE.test(url) ? url : defaultUrlTransform(url);

const hostOf = (url: string) => {
  try {
    return new URL(url).hostname || url;
  } catch {
    return url;
  }
};

const REMARK_PLUGINS = [remarkGfm];
/** 中文全角标点挨着 ** 时的粗体（走查 12 N10）：渲染前插零宽空格，渲染后删掉 */
const BASE_REHYPE = [rehypeStripZwsp];

/** hast 节点里的纯文字（表格单元格量长短用） */
function hastText(n: unknown): string {
  const x = n as { type?: string; value?: unknown; children?: unknown[] } | null;
  if (!x) return "";
  if (x.type === "text") return String(x.value ?? "");
  return (x.children ?? []).map(hastText).join("");
}

/** 显示宽度（中日韩全角字按 2 个半角算） */
const cellWidth = (s: string): number => {
  let n = 0;
  for (const ch of s) n += /[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦]/.test(ch) ? 2 : 1;
  return n;
};

/**
 * 回答里表格的长文字格子（商品名、活动名，超过 24 个半角字）可以换行（演示走查：长商品名不在第一列时整行不换，表格右侧被挤出可见范围）；
 * 短的（数字、状态、渠道名）照旧不换行。放不下时整张表仍然横向滚动。
 */
export const LONG_CELL = 24;
const tableCell =
  (Tag: "td" | "th") =>
  ({ node, children, ...rest }: ComponentProps<"td"> & { node?: unknown }) => (
    <Tag {...rest} {...(cellWidth(hastText(node)) > LONG_CELL ? { "data-long": "" } : {})}>
      {children}
    </Tag>
  );

const markdownComponents: Components = {
  td: tableCell("td"),
  th: tableCell("th"),
  img:({ node: _node, src, alt, ...rest }) => {
    const url = typeof src === "string" ? src : "";
    if (INLINE_IMAGE.test(url)) return <img src={url} alt={alt ?? ""} {...rest} />;
    if (!url) return null;
    return (
      <a href={url} target="_blank" rel="noopener noreferrer">
        {t("外部图片 · {name}", { name: alt || hostOf(url) })}
      </a>
    );
  },
  a: ({ node: _node, href, children, ...rest }) =>
    href && EXTERNAL.test(href) ? (
      <a href={href} target="_blank" rel="noopener noreferrer" {...rest}>
        {children}
      </a>
    ) : (
      // 站内链接：去集成页时带上当前地址，集成抽屉里能「回到对话」
      <a href={href ? withBack(href, currentHash()) : href} {...rest}>
        {children}
      </a>
    ),
  // 行内代码里只有一个站内地址（助手把 #/connections/… 写成了代码）：渲染成能点的链接（走查 8）
  code: ({ node: _node, className, children, ...rest }) => {
    const href = !className && typeof children === "string" ? inAppCodeHref(children) : null;
    return href ? (
      <a href={withBack(href, currentHash())} className="font-mono" data-in-app-link>
        {children}
      </a>
    ) : (
      <code className={className} {...rest}>
        {children}
      </code>
    );
  },
};

/**
 * 一段 Markdown（与 Agent 回复同样的渲染与链接 / 图片规则）：资产库里存下来的消息、公开链接、评估的回答、子 Agent 的结果用。
 * 先过「给人看的文字」（shared/human-text.ts）：存下来的旧内容里的调用标记、思考过程、步骤标记不显示。
 */
export function MarkdownBody({ markdown }: { markdown: string }) {
  return (
    <div className="prose-chat">
      <ReactMarkdown remarkPlugins={REMARK_PLUGINS} rehypePlugins={BASE_REHYPE} components={markdownComponents} urlTransform={urlTransform}>
        {fixCjkEmphasis(humanText(markdown))}
      </ReactMarkdown>
    </div>
  );
}

/**
 * F6：props 都是基本类型，memo 让没变的回复不再随每个流式 token 重新解析 Markdown。
 * 流式中：新到的文字按块淡入（chunkFade.ts），没有竖线光标；停顿超过 1 秒时末尾一个呼吸点。
 * 操作行从流式开始就占好高度（看不见、不可点），完成时淡入——完成那一刻下面的内容不跳。
 */
export const AssistantText = memo(function AssistantText({
  markdown,
  streaming,
  tokens,
  createdAt,
  showTokens,
  durationMs,
  waitedMs = 0,
  credits,
  onSave,
  saved = false,
  onRegenerate,
  onAddToEvalSet,
  feedback,
  actions = true,
  reserveActions = true,
  copyText,
}: {
  markdown: string;
  streaming: boolean;
  tokens?: number;
  createdAt: number;
  showTokens: boolean;
  /** 这一轮运行的总用时（每轮最后一段回复，运行结束后才有；不算等你的时间） */
  durationMs?: number;
  /** 这一轮里等你确认 / 回答的时间：悬停「用时」看到「另等你 N」 */
  waitedMs?: number;
  /** 这一轮用 Kumi 模型扣的毫积分（每轮最后一段回复、运行结束后才有）：「约 X 积分」（计费 B8） */
  credits?: number;
  /** 把这条回复存到资产库（查看者、调试窄栏不给） */
  onSave?: () => void;
  /** 这条回复已经存进资产库：按钮变「已保存」，点了打开那份资产（onSave 负责） */
  saved?: boolean;
  /** 最后一段回复：「重新生成」放在同一行 */
  onRegenerate?: () => void;
  /** 每轮的最终回答：加入评估集（只给编辑者，一致性审查附录 A-6） */
  onAddToEvalSet?: () => void;
  /** 「这条回答不对」（试点的反馈通道）：这轮运行与回答全文 */
  feedback?: { runId: string; answer: string };
  /** 有没有操作行（时间、复制、存到资产库…）：一轮里只有最终回答的最后一段有（工作卡片，docs/ui-patterns.md）；流式中照常占位 */
  actions?: boolean;
  /** 「复制」复制的内容：最终回答分几段（卡片前后）时是合起来的全文；不给就是这一段 */
  copyText?: string;
  /** 流式中给操作行占位（默认）；后面已经跟着内容（卡片骨架）时不占 */
  reserveActions?: boolean;
}) {
  const chunks = useRef(newChunkState());
  const [stalled, setStalled] = useState(false);
  chunks.current.stall = streaming && stalled;
  // 渲染完记下这一次显示到哪：下一次新到的文字才是新块
  useLayoutEffect(() => {
    if (streaming) commitChunk(chunks.current);
  });
  // 停顿：1 秒没有新文字就显示末尾的呼吸点，来了新文字就收起
  useEffect(() => {
    setStalled(false);
    if (!streaming) return;
    const id = setTimeout(() => setStalled(true), 1000);
    return () => clearTimeout(id);
  }, [markdown, streaming]);
  // 零宽空格先删（中文粗体预处理插的，cjkEmphasis.ts），分块淡入再按删后的文字切
  const rehype = streaming ? [rehypeStripZwsp, rehypeChunks(chunks.current)] : BASE_REHYPE;
  return (
    <div className="group @container/reply" data-streaming={streaming ? "" : undefined}>
      <div className="prose-chat">
        <ReactMarkdown remarkPlugins={REMARK_PLUGINS} rehypePlugins={rehype} components={markdownComponents} urlTransform={urlTransform}>
          {fixCjkEmphasis(markdown)}
        </ReactMarkdown>
      </div>
      {/* 操作行常驻（60% 不透明度，悬停或聚焦时完全显示）：存到资产库是常用操作，不该藏起来（日文评审 #13）。
          不换行（第三轮走查：420px 宽时「评估…」单独掉到第二行）：放不下时整行横向滑动，边缘淡出提示还有内容。
          回复本身窄于 36rem 时按钮只留图标（文字留给读屏）、token 数收进时间的悬停提示：第三轮之后行里多了「用时」，420px 宽时「存到资产库」被淡出裁掉、
          「重新生成」「评估…」只能靠滑动（滚动条是藏起来的，鼠标几乎发现不了）——第七轮真实模型走查。
          固定高度、流式中就占好位置（看不见、不可点）：完成那一刻下面的内容不跳（docs/ui-patterns.md「运行中与等待」） */}
      {(actions || streaming) && (!streaming || reserveActions) && <div
        data-message-actions={streaming ? "reserved" : true}
        aria-hidden={streaming || undefined}
        inert={streaming}
        className={cn(
          "mt-0.5 flex h-8 flex-nowrap items-center gap-1 overflow-x-auto overflow-y-hidden scroll-fade-x py-0.5 text-caption text-ink-3 transition-opacity duration-base ease-standard [scrollbar-width:none] *:shrink-0",
          streaming ? "invisible opacity-0" : "opacity-60 group-hover:opacity-100 focus-within:opacity-100",
        )}
      >
        {!streaming && (
          <>
            <span className="whitespace-nowrap tabular-nums" title={showTokens && tokens ? `${formatFullTime(createdAt)} · ${formatTokens(tokens)} tokens` : formatFullTime(createdAt)}>
              {formatTime(createdAt)}
            </span>
            {durationMs !== undefined && (
              <span className="whitespace-nowrap tabular-nums" data-run-duration title={waitedText(waitedMs) ?? undefined}>
                · {t("用时 {time}", { time: formatDuration(durationMs) })}
              </span>
            )}
            {/* 用 Kumi 模型的回答写「约 X 积分」代替 tokens 数（tokens 仍在时间的悬停提示里）：两样都放时英文、日文界面在 1280 宽也把
                「重新生成」「评估…」挤到淡出的边缘（计费走查 B11） */}
            {showTokens && runCreditsText(credits) ? (
              <span className="whitespace-nowrap tabular-nums @max-[36rem]/reply:hidden" data-run-credits>
                · {runCreditsText(credits)}
              </span>
            ) : showTokens && tokens && durationMs !== undefined ? (
              <span className="whitespace-nowrap tabular-nums @max-[36rem]/reply:hidden">· {formatTokens(tokens)} tokens</span>
            ) : null}
            <CopyButton text={copyText ?? markdown} labelClassName={narrowLabel} />
            {feedback && <FeedbackButton runId={feedback.runId} answer={feedback.answer} />}
            {onSave &&
              (saved ? (
                <button type="button" onClick={onSave} title={t("打开资产库里的这份")} className={actionButton}>
                  <BookmarkCheck className="size-3.5 fill-current" />
                  <span className={narrowLabel}>{t("已保存")}</span>
                </button>
              ) : (
                <button type="button" onClick={onSave} className={actionButton}>
                  <BookmarkPlus className="size-3.5" />
                  <span className={narrowLabel}>{t("存到资产库")}</span>
                </button>
              ))}
            {onRegenerate && (
              <button type="button" onClick={onRegenerate} className={actionButton}>
                <RotateCcw className="size-3.5" />
                <span className={narrowLabel}>{t("重新生成")}</span>
              </button>
            )}
            {/* 「加入评估集」是开发者工具（乔布斯评审「该砍掉的」）：收进「…」菜单，只对编辑者有（一致性审查附录 A-6）；
                给回答打分在「Kumi 助手 → 质量」里 */}
            {onAddToEvalSet && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button type="button" aria-label={t("更多操作")} title={t("更多操作")} data-message-more className={actionButton}>
                    <MoreHorizontal className="size-3.5" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent side="top" align="start" className="min-w-40">
                  <DropdownMenuItem onSelect={onAddToEvalSet}>
                    <ListPlus />
                    {t("加入评估集")}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </>
        )}
      </div>}
    </div>
  );
});

