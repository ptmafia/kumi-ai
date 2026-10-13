import { useState, type ComponentType } from "react";
import { KumiMark } from "@/components/brand/KumiLogo";
import {
  Bot,
  Calendar,
  ChartColumn,
  Compass,
  Eye,
  FileText,
  Handshake,
  Image,
  LayoutTemplate,
  Lightbulb,
  Mail,
  Megaphone,
  MessageCircle,
  PenLine,
  Search,
  ShoppingCart,
  Sparkles,
  Target,
  TrendingUp,
  Users,
} from "lucide-react";
import { avatarInitial, type AgentAvatar as AvatarValue, type AgentIconName } from "../../shared/agent-avatar.ts";
import { cn } from "@/lib/utils";

/** 图标头像的组件（名单与服务端校验共用 shared/agent-avatar.ts 的 AGENT_ICON_NAMES） */
export const AGENT_ICONS: Record<AgentIconName, ComponentType<{ className?: string }>> = {
  bot: Bot,
  megaphone: Megaphone,
  "chart-column": ChartColumn,
  "pen-line": PenLine,
  "layout-template": LayoutTemplate,
  "file-text": FileText,
  eye: Eye,
  target: Target,
  "trending-up": TrendingUp,
  "shopping-cart": ShoppingCart,
  lightbulb: Lightbulb,
  calendar: Calendar,
  search: Search,
  handshake: Handshake,
  compass: Compass,
  mail: Mail,
  users: Users,
  sparkles: Sparkles,
  image: Image,
  "message-circle": MessageCircle,
};

const TONE: Record<string, string> = {
  blue: "bg-agent-blue-bg text-agent-blue-fg",
  violet: "bg-agent-violet-bg text-agent-violet-fg",
  teal: "bg-agent-teal-bg text-agent-teal-fg",
};
const GONE = "bg-neutral-bg text-neutral-fg";
/** 底色的类名（头像弹层的底色色块也用它；Agent 标识色只在这个文件里出现） */
export const agentToneClass = (color?: string): string => TONE[color ?? ""] ?? TONE.blue;
/** 形状与尺寸：2xs / xs 圆形（侧栏、消息、选择器），sm / md / lg 圆角方形。text 是首字与表情的字号 */
const SIZE = {
  /** 侧栏「最近」会话行、谁来回答、@ 标记 */
  "2xs": { box: "size-4 rounded-full text-micro [&>svg]:size-2.5", px: 16 },
  xs: { box: "size-5 rounded-full text-micro [&>svg]:size-3", px: 20 },
  sm: { box: "size-7 rounded-md text-caption [&>svg]:size-4", px: 28 },
  md: { box: "size-9 rounded-md text-body [&>svg]:size-5", px: 36 },
  lg: { box: "size-11 rounded-lg text-heading [&>svg]:size-6", px: 44 },
} as const;
export type AgentAvatarSize = keyof typeof SIZE;

export type AgentAvatarProps = {
  /** Agent 名称：默认头像画它的第一个字 */
  name?: string;
  /** 底色（AgentConfig.color：blue / violet / teal），未知值回落到 blue */
  color?: string;
  avatar?: AvatarValue | null;
  /** 已删除 / 看不到：中性灰底 + 首字 */
  gone?: boolean;
  /** 主助手 Kumi：一律画品牌标志（一致性审查附录 A-16：首页、会话、资产库、选择器同一个标志） */
  kumi?: boolean;
  size?: AgentAvatarSize;
  className?: string;
};

/** 从 Agent 资源（全文或摘要）取头像的三项 */
export const agentAvatarProps = (a: { name?: string; data?: { color?: string; avatar?: AvatarValue | null; system?: string } | null } | null | undefined): Pick<AgentAvatarProps, "name" | "color" | "avatar" | "kumi"> => ({
  name: a?.name,
  color: a?.data?.color,
  avatar: a?.data?.avatar ?? undefined,
  ...(a?.data?.system === "kumi" ? { kumi: true } : {}),
});

/** 这一档实际画什么（纯函数，测试用）：图片在 2xs 回落到首字（照片在 16px 只剩一团颜色），加载失败也回落 */
export function avatarKind(avatar: AvatarValue | null | undefined, size: AgentAvatarSize, failed = false): "image" | "emoji" | "icon" | "initial" {
  if (avatar?.type === "image") return size === "2xs" || failed || !(avatar.data || avatar.thumb) ? "initial" : "image";
  if (avatar?.type === "emoji") return "emoji";
  if (avatar?.type === "icon") return "icon";
  return "initial";
}

/**
 * Agent 头像（docs/superpowers/specs/2026-10-09-agent-create-design.md §5.3）：图片 / 表情 / 图标 / 默认（底色 + 名称首字）。
 * 装饰性（aria-hidden），名字由旁边的文字给。图片优先用 256px 全图，摘要里只有 64px 缩略图；加载失败回落到首字。
 */
export function AgentAvatar({ name, color, avatar, gone, kumi, size = "sm", className }: AgentAvatarProps) {
  const [failed, setFailed] = useState<string | null>(null);
  const s = SIZE[size];
  if (kumi && !gone)
    return (
      <span aria-hidden data-avatar="kumi" className={cn("inline-flex shrink-0 select-none items-center justify-center", s.box, className)}>
        <KumiMark size={s.px} />
      </span>
    );
  const src = avatar?.type === "image" ? (avatar.data ?? avatar.thumb) : undefined;
  const kind = gone ? "initial" : avatarKind(avatar, size, !!src && failed === src);
  const tone = gone ? GONE : (TONE[color ?? ""] ?? TONE.blue);
  const initial = avatarInitial(name);
  const Icon = avatar?.type === "icon" && !gone ? (AGENT_ICONS[avatar.value] ?? Bot) : Bot;
  return (
    <span
      aria-hidden
      data-avatar={kind}
      className={cn("inline-flex shrink-0 select-none items-center justify-center overflow-hidden leading-none font-medium", kind === "image" ? "bg-surface-2" : tone, s.box, className)}
    >
      {kind === "image" ? (
        <img src={src} alt="" width={s.px} height={s.px} draggable={false} className="size-full object-cover" onError={() => setFailed(src ?? null)} />
      ) : kind === "emoji" ? (
        <span className="font-normal">{(avatar as { value: string }).value}</span>
      ) : kind === "icon" || !initial ? (
        <Icon />
      ) : (
        <span>{initial}</span>
      )}
    </span>
  );
}
