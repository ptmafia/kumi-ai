import { ExternalLink } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { helpHref } from "@/lib/help";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { DOMAIN_HELP_SLUG, statusCopy, type DomainAction, type DomainHelpAnchor, type StatusCopy, type Tone } from "./model";
import type { DomainListItem } from "../../../shared/domains/api.ts";

const DOT: Record<Tone, string> = { ok: "bg-ok-fg", info: "bg-info-fg", warn: "bg-warn-fg", err: "bg-err-fg", neutral: "bg-ink-4" };

/** 状态点：颜色只是辅助，旁边总有文字（状态名不靠颜色传达） */
export function Dot({ tone, className }: { tone: Tone; className?: string }) {
  return <span aria-hidden className={cn("inline-block size-2 shrink-0 rounded-full", DOT[tone], className)} />;
}

/**
 * 帮助站「域名连不上……」页里某一节的外链（新标签页打开）；没配帮助站时不渲染（返回 null），调用方自己给产品内的说明。
 * 次要链接「看详细步骤」：列表里「怎么修 / 怎么解除」后面、接入指引的冲突 / 证书块、档案进回收站被拦的对话框共用
 */
export function HelpLink({ anchor, className }: { anchor: DomainHelpAnchor; className?: string }) {
  const href = helpHref(DOMAIN_HELP_SLUG, anchor);
  if (!href) return null;
  const text = t("看详细步骤");
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className={cn(buttonVariants({ variant: "link", size: "sm" }), "gap-0.5 align-baseline", className)}
      aria-label={t("{label}（在帮助中心打开）", { label: text })}
      data-domain-help={anchor}
    >
      {text}
      <ExternalLink aria-hidden className="size-3" />
    </a>
  );
}

/**
 * 域名状态：点 + 状态名（+ 原因），第二行说明与下一步链接（资产库域名列表、接入指引标题、Task 8 详情共用）。
 * onAction 不给时只显示文字、不出链接。
 */
export function DomainStatus({
  domain,
  copy: given,
  onAction,
  compact = false,
  canEdit,
  hasProfiles,
  className,
}: {
  domain?: Pick<DomainListItem, "status" | "lastCheckCode" | "checkDetail" | "nextAction" | "profileAssetId">;
  copy?: StatusCopy;
  onAction?: (a: DomainAction) => void;
  /** 只要一行（指引标题旁）：不出第二行 */
  compact?: boolean;
  canEdit?: boolean;
  hasProfiles?: boolean;
  className?: string;
}) {
  const copy = given ?? statusCopy(domain!, { canEdit, hasProfiles });
  const head = copy.reason ? `${copy.label} · ${copy.reason}` : copy.label;
  // 主动作（「怎么修 / 怎么解除」「看接入指引」…）按 kind 在产品里做（打开接入指引等）；带帮助站锚点且配了帮助站时，
  // 后面另给次要的「看详细步骤」外链。没有 onAction 的地方（只读展示）只剩那条外链
  const help = copy.action?.help && helpHref(DOMAIN_HELP_SLUG, copy.action.help) ? copy.action.help : null;
  const primary = !!copy.action && !!onAction;
  const showAction = primary || !!help;
  return (
    <span className={cn("flex min-w-0 flex-col gap-0.5", className)} data-domain-status>
      <span className="flex min-w-0 items-center gap-2 text-ui text-ink">
        <Dot tone={copy.tone} />
        <span className="min-w-0">{head}</span>
      </span>
      {!compact && (copy.hint || showAction) && (
        <span className="pl-4 text-caption text-ink-3">
          {copy.hint}
          {/* 分隔点跟着后面的链接走（不在行首单独出现一个「·」） */}
          {primary && (
            <span className="whitespace-nowrap">
              {copy.hint && " · "}
              <Button variant="link" size="sm" className="align-baseline" onClick={() => onAction!(copy.action!.kind)} data-domain-action={copy.action!.kind}>
                {copy.action!.label}
              </Button>
            </span>
          )}
          {help && (
            <span className="whitespace-nowrap">
              {(primary || copy.hint) && " · "}
              <HelpLink anchor={help} />
            </span>
          )}
        </span>
      )}
    </span>
  );
}
