import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { statusCopy, type DomainAction, type StatusCopy, type Tone } from "./model";
import type { DomainListItem } from "../../../shared/domains/api.ts";

const DOT: Record<Tone, string> = { ok: "bg-ok-fg", info: "bg-info-fg", warn: "bg-warn-fg", err: "bg-err-fg", neutral: "bg-ink-4" };

/** 状态点：颜色只是辅助，旁边总有文字（状态名不靠颜色传达） */
export function Dot({ tone, className }: { tone: Tone; className?: string }) {
  return <span aria-hidden className={cn("inline-block size-2 shrink-0 rounded-full", DOT[tone], className)} />;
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
  return (
    <span className={cn("flex min-w-0 flex-col gap-0.5", className)} data-domain-status>
      <span className="flex min-w-0 items-center gap-2 text-ui text-ink">
        <Dot tone={copy.tone} />
        <span className="min-w-0">{head}</span>
      </span>
      {!compact && (copy.hint || (copy.action && onAction)) && (
        <span className="pl-4 text-caption text-ink-3">
          {copy.hint}
          {copy.hint && copy.action && onAction && " · "}
          {copy.action && onAction && (
            <Button variant="link" size="sm" className="align-baseline" onClick={() => onAction(copy.action!.kind)} data-domain-action={copy.action.kind}>
              {copy.action.label}
            </Button>
          )}
        </span>
      )}
    </span>
  );
}
