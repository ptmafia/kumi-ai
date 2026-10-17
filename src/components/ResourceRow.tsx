import type { ReactNode } from "react";
import { AlertTriangle, Check, CircleSlash, Clock, MoreHorizontal, ShieldCheck, X, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { StatusPill, type Tone } from "./StatusPill";
import { t } from "@/lib/i18n";

export type PillIcon = "check" | "clock" | "x" | "slash" | "alert" | "shield";
/** 一个状态标签的内容；三重编码（图标 + 文字 + 底色）由 StatusPill 负责。纯函数模块只 import type 这个类型。 */
/** title：悬停说明（标签是术语时写它是什么意思） */
export type Pill = { tone: Tone; icon: PillIcon | null; label: string; mono?: boolean; title?: string };
export type RowMenuItem = { key: string; label: string; onSelect: () => void; destructive?: boolean; disabled?: boolean };

const ICON: Record<PillIcon, LucideIcon> = { check: Check, clock: Clock, x: X, slash: CircleSlash, alert: AlertTriangle, shield: ShieldCheck };

export function Pills({ pills }: { pills: Pill[] }) {
  return (
    <div className="mt-1.5 flex flex-wrap gap-1.5">
      {pills.map((p) => (
        <StatusPill key={p.label} tone={p.tone} icon={p.icon ? ICON[p.icon] : null} className={p.mono ? "font-mono" : undefined} title={p.title}>
          {p.label}
        </StatusPill>
      ))}
    </div>
  );
}

/**
 * 资源列表的统一行（spec §10.2；连接与能力、模型连接、API Key 共用）：图标、名称、描述（单行）、状态标签、
 * "N 个 Agent 使用"、主操作、⋯。只负责显示；主操作和菜单项由调用方算好传进来，菜单为空时不显示 ⋯。
 */
export function ResourceRow({
  icon,
  name,
  description,
  pills,
  hint,
  usage,
  primary,
  menu,
  menuLabel,
  indent = false,
}: {
  /** 附属行（技能附带的工具）：往里缩一级 */
  indent?: boolean;
  icon: ReactNode;
  name: string;
  description: { text: string; tone: "muted" | "err"; mono: boolean };
  pills: Pill[];
  hint?: ReactNode;
  usage?: string;
  primary: { label: string; onClick: () => void; busy?: boolean; disabled?: boolean; strong?: boolean } | null;
  menu: RowMenuItem[];
  menuLabel: string;
}) {
  const plain = menu.filter((m) => !m.destructive);
  const danger = menu.filter((m) => m.destructive);
  return (
    <li className={cn("flex items-center gap-3 border-b border-divider px-4 py-3 last:border-0", indent && "bg-surface-2/40 pl-10 sm:pl-14")}>
      <span aria-hidden className="inline-flex size-8 shrink-0 items-center justify-center rounded-md bg-surface-2 text-neutral-fg [&>svg]:size-4">
        {icon}
      </span>
      <div className="min-w-0 flex-1">
        <p className="m-0 truncate text-ui font-semibold text-ink">{name}</p>
        {/* 没有说明时不占一行（系统集成卡片只留名称与人话状态，说明收进详情：乔布斯评审 P2-9） */}
        {description.text && (
          // 出错说明（连不上、授权过期）写的是下一步，要读得完：换行显示，不截断（窄屏 390 也看得全）
          <p className={cn("m-0 text-caption", description.tone === "err" ? "break-words text-err-fg" : "truncate text-ink-3", description.mono && "font-mono")} title={description.text}>
            {description.text}
          </p>
        )}
        <Pills pills={pills} />
        {hint && <div className="mt-1.5 text-caption text-ink-3">{hint}</div>}
      </div>
      {usage !== undefined && <span className="hidden min-w-32 shrink-0 text-right text-caption whitespace-nowrap text-ink-3 sm:inline">{usage}</span>}
      {primary && (
        <Button size="sm" variant={primary.strong ? "primary" : "secondary"} disabled={primary.busy || primary.disabled} onClick={primary.onClick}>
          {primary.busy && <Spinner label={t("处理中…")} className="size-3.5" />}
          {primary.label}
        </Button>
      )}
      {menu.length > 0 && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon-sm" aria-label={menuLabel}>
              <MoreHorizontal />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-44">
            {plain.map((m) => (
              <DropdownMenuItem key={m.key} disabled={m.disabled} onSelect={m.onSelect}>
                {m.label}
              </DropdownMenuItem>
            ))}
            {danger.length > 0 && <DropdownMenuSeparator />}
            {danger.map((m) => (
              <DropdownMenuItem key={m.key} variant="destructive" disabled={m.disabled} onSelect={m.onSelect}>
                {m.label}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </li>
  );
}
