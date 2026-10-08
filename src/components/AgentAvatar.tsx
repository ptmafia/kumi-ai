import { Bot } from "lucide-react";
import { cn } from "@/lib/utils";

const TONE: Record<string, string> = {
  blue: "bg-agent-blue-bg text-agent-blue-fg",
  violet: "bg-agent-violet-bg text-agent-violet-fg",
  teal: "bg-agent-teal-bg text-agent-teal-fg",
};
const SIZE = {
  /** 侧栏「最近」会话行前的小标识 */
  "2xs": "size-4 rounded-full [&>svg]:size-2.5",
  xs: "size-5 rounded-full [&>svg]:size-3",
  sm: "size-7 rounded-md [&>svg]:size-4",
  md: "size-9 rounded-md [&>svg]:size-5",
  lg: "size-11 rounded-lg [&>svg]:size-6",
} as const;

/** Agent 的标识头像。color 取 AgentConfig.color（blue / violet / teal），未知值回落到 blue。 */
export function AgentAvatar({
  color,
  size = "sm",
  className,
}: {
  color?: string;
  size?: keyof typeof SIZE;
  className?: string;
}) {
  return (
    <span
      aria-hidden
      className={cn("inline-flex shrink-0 items-center justify-center", TONE[color ?? ""] ?? TONE.blue, SIZE[size], className)}
    >
      <Bot />
    </span>
  );
}
