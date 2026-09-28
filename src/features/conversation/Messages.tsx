import ReactMarkdown from "react-markdown";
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
        <ReactMarkdown remarkPlugins={[remarkGfm]}>{markdown}</ReactMarkdown>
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
