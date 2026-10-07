import type { ReactNode } from "react";
import { Clock } from "lucide-react";
import { StatusPill } from "@/components/StatusPill";
import { Spinner } from "@/components/ui/spinner";
import type { SessionBadges as BadgeState } from "./sessions";
import { t } from "@/lib/i18n";

const DENSE = "px-1.5 text-micro";

/**
 * 会话行的状态标记（侧栏与全部会话页共用，M8）：运行中的转圈在名字前，待审批、调试标签在名字后。
 * children 是名字；dense：侧栏的小号标签，待审批只显示时钟图标。
 */
export function SessionBadges({ badges, dense = false, children }: { badges: BadgeState; dense?: boolean; children?: ReactNode }) {
  const cls = dense ? DENSE : undefined;
  return (
    <>
      {badges.running && <Spinner label={t("运行中")} className="size-3 text-ink-3" />}
      {children}
      {badges.awaitingApproval &&
        (dense ? (
          // 侧栏里只放时钟图标（英文 / 日文的字更长，会挤掉会话名），名字留给读屏和悬停提示
          <StatusPill tone="warn" icon={Clock} className={`${DENSE} py-0.5`} title={t("待审批")}>
            <span className="sr-only">{t("待审批")}</span>
          </StatusPill>
        ) : (
          <StatusPill tone="warn" icon={null}>
            {t("待审批")}
          </StatusPill>
        ))}
      {badges.debug && (
        <StatusPill tone="neutral" icon={null} className={cls}>
          {t("调试")}
        </StatusPill>
      )}
    </>
  );
}
