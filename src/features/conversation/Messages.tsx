import ReactMarkdown, { defaultUrlTransform, type Components, type UrlTransform } from "react-markdown";
import remarkGfm from "remark-gfm";
import { AgentAvatar } from "@/components/AgentAvatar";
import { CopyButton } from "@/components/CopyButton";
import { Spinner } from "@/components/ui/spinner";
import { formatTime, formatTokens } from "@/lib/format";

const hoverMeta =
  "flex items-center gap-1 text-caption text-ink-4 opacity-0 transition-opacity duration-120 group-hover:opacity-100 focus-within:opacity-100";

export function UserMessage({ text, createdAt }: { text: string; createdAt: number }) {
  return (
    <div className="group flex flex-col items-end gap-1">
      <div className="max-w-[80%] rounded-xl rounded-br-xs bg-user-bubble px-3.5 py-2 text-body whitespace-pre-wrap break-words text-ink">{text}</div>
      <div className={hoverMeta}>
        <span>{formatTime(createdAt)}</span>
        <CopyButton text={text} />
      </div>
    </div>
  );
}

export function AgentByline({ name, color }: { name: string; color?: string }) {
  return (
    <div className="flex items-center gap-2 text-caption text-ink-3">
      <AgentAvatar color={color} size="xs" />
      <span>{name}</span>
    </div>
  );
}

/**
 * Markdown 里的图片与链接（I3、M1）：
 * - 图片只直接显示 data: / blob:。外链图片会被浏览器立刻请求，模型被提示词注入后可以把对话内容
 *   拼进图片地址带出去（零点击外发），所以改成"外部图片 · {alt 或域名}"的链接，点了才在新标签页打开。
 *   index.html 的 CSP（img-src 'self' data: blob:）是第二道防线。
 * - http(s) 链接在新标签页打开，不让 Pi Studio 所在的标签页跳走、丢掉输入框里的草稿；
 *   站内 #/ 链接保持原样。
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

const markdownComponents: Components = {
  img: ({ node: _node, src, alt, ...rest }) => {
    const url = typeof src === "string" ? src : "";
    if (INLINE_IMAGE.test(url)) return <img src={url} alt={alt ?? ""} {...rest} />;
    if (!url) return null;
    return (
      <a href={url} target="_blank" rel="noopener noreferrer">
        外部图片 · {alt || hostOf(url)}
      </a>
    );
  },
  a: ({ node: _node, href, children, ...rest }) =>
    href && EXTERNAL.test(href) ? (
      <a href={href} target="_blank" rel="noopener noreferrer" {...rest}>
        {children}
      </a>
    ) : (
      <a href={href} {...rest}>
        {children}
      </a>
    ),
};

export function AssistantText({
  markdown,
  streaming,
  tokens,
  createdAt,
  showTokens,
}: {
  markdown: string;
  streaming: boolean;
  tokens?: number;
  createdAt: number;
  showTokens: boolean;
}) {
  return (
    <div className="group">
      <div className="prose-chat">
        <ReactMarkdown remarkPlugins={[remarkGfm]} components={markdownComponents} urlTransform={urlTransform}>
          {markdown}
        </ReactMarkdown>
        {streaming && <span aria-hidden className="ml-0.5 inline-block h-4 w-0.5 translate-y-0.5 animate-pulse bg-ink-3" />}
      </div>
      {!streaming && (
        <div className={`mt-1 ${hoverMeta}`}>
          <span>{formatTime(createdAt)}</span>
          {showTokens && tokens ? <span className="font-mono">· {formatTokens(tokens)} tokens</span> : null}
          <CopyButton text={markdown} />
        </div>
      )}
    </div>
  );
}

export function Thinking() {
  return (
    <div className="flex items-center gap-2 text-ui text-ink-3">
      <Spinner label="正在思考" className="size-3.5" />
      正在思考…
    </div>
  );
}
