import type { ReactNode } from "react";
import { CircleCheck, Clock, CircleAlert, Circle, Info, type LucideIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";

export type Tone = "ok" | "warn" | "err" | "neutral" | "info";

const DEFAULT_ICON: Record<Tone, LucideIcon> = {
  ok: CircleCheck,
  warn: Clock,
  err: CircleAlert,
  neutral: Circle,
  info: Info,
};

/** 状态标签：图标 + 文字 + 底色三重编码（spec §4.1）。不传 icon 时按色调取默认图标；icon=null 表示不要图标。 */
export function StatusPill({
  tone,
  icon,
  children,
  className,
  title,
}: {
  tone: Tone;
  icon?: LucideIcon | null;
  children?: ReactNode;
  className?: string;
  title?: string;
}) {
  const Icon = icon === null ? null : (icon ?? DEFAULT_ICON[tone]);
  return (
    <Badge variant={tone} className={className} title={title}>
      {Icon && <Icon aria-hidden />}
      {children}
    </Badge>
  );
}
