import type { ReactNode } from "react";
import { Clock } from "lucide-react";
import { StatusPill } from "@/components/StatusPill";
import type { SessionBadges as BadgeState } from "./sessions";
import { t } from "@/lib/i18n";

const DENSE = "px-1.5 text-micro";

/**
 * 会话行的状态标记（侧栏与全部会话页共用，M8）：运行中的静态小点在名字前（不转圈：全屏只有会话里的状态行在动），
 * 待审批、调试标签与「有新结果」的墨靛小点在名字后（docs/ui-patterns.md「运行中与等待」）。
 * children 是名字；dense：侧栏的小号标签，待审批只显示时钟图标。
 */
export function SessionBadges({ badges, dense = false, children }: { badges: BadgeState; dense?: boolean; children?: ReactNode }) {
  const cls = dense ? DENSE : undefined;
  return (
    <>
      {badges.running && (
        <span role="img" aria-label={t("运行中")} title={t("运行中")} data-session-running className="flex size-3 shrink-0 items-center justify-center">
          <span className="size-1.5 rounded-full bg-ink-3" />
        </span>
      )}
      {children}
      {badges.unread && (
        <span role="img" aria-label={t("有新结果")} title={t("有新结果")} data-session-unread className="flex size-3 shrink-0 items-center justify-center">
          <span className="size-1.5 rounded-full bg-accent-ink" />
        </span>
      )}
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
          {t("session::试用")}
        </StatusPill>
      )}
      {badges.automation && (
        <span data-session-automation className="contents">
          <StatusPill tone="neutral" icon={null} className={cls}>
            {t("session::自动规则")}
          </StatusPill>
        </span>
      )}
    </>
  );
}
