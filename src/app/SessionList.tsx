import { useMemo } from "react";
import { AppWindow, MoreHorizontal } from "lucide-react";
import type { Bootstrap, Session } from "../../shared/types";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import type { Role } from "./permissions";
import { SessionBadges } from "./SessionBadges";
import { SessionActionItems, useSessionActions } from "./sessionActions";
import { groupSessionsByDate, recentSessions, sessionBadges, sessionDisplayName, type SessionAction } from "./sessions";
import { go } from "./useRoute";
import type { Route } from "./routes";
import { t } from "@/lib/i18n";

export function SessionList({
  data,
  route,
  refresh,
}: {
  data: Bootstrap;
  route: Route;
  refresh: () => Promise<void>;
}) {
  const groups = useMemo(() => groupSessionsByDate(recentSessions(data.sessions), Date.now()), [data.sessions]);
  const currentId = route.name === "chat" ? route.sessionId : null;
  const { run, dialogs } = useSessionActions({ data, refresh, currentSessionId: currentId });

  return (
    <div className="flex flex-col gap-px">
      {/* 「全部会话 ›」放在固定的一行：会话全部归档、分组为空时也不能消失 */}
      <div className="flex items-center px-2.5 pt-3 pb-1 text-micro text-ink-3">
        {t("最近")}
        <button type="button" onClick={() => go({ name: "sessions" })} className="ml-auto text-ink-3 hover:text-ink">
          {t("全部会话 ›")}
        </button>
      </div>
      {groups.length === 0 && <p className="m-0 px-2.5 py-2 text-caption text-ink-3">{t("还没有会话")}</p>}
      {groups.map((g) => (
        <div key={g.label} className="flex flex-col gap-px">
          <div className="px-2.5 pt-2 pb-1 text-micro text-ink-3">{g.label}</div>
          {g.items.map((s) => (
            <SessionRow
              key={s.id}
              session={s}
              active={s.id === currentId}
              badges={sessionBadges(s, data.runs)}
              role={data.workspace.role}
              onAction={(a) => run(a, s)}
            />
          ))}
        </div>
      ))}

      {dialogs}
    </div>
  );
}

function SessionRow({
  session,
  active,
  badges,
  role,
  onAction,
}: {
  session: Session;
  active: boolean;
  badges: ReturnType<typeof sessionBadges>;
  role: Role;
  onAction: (a: SessionAction) => void;
}) {
  return (
    <div
      className={cn(
        "group relative flex h-8 items-center rounded-md text-ui text-ink-2 transition-colors hover:bg-selected/60 hover:text-ink",
        active && "bg-selected font-medium text-ink hover:bg-selected",
      )}
    >
      <button
        type="button"
        onClick={() => go({ name: "chat", sessionId: session.id })}
        aria-current={active ? "page" : undefined}
        className="flex h-full min-w-0 flex-1 items-center gap-1.5 rounded-md pr-1 pl-2.5 text-left outline-none focus-visible:shadow-focus"
      >
        <SessionBadges badges={badges} dense>
          {session.appRef && <AppWindow aria-label={t("来自应用")} className="size-3.5 shrink-0 text-ink-3" />}
          <span className="min-w-0 flex-1 truncate">{sessionDisplayName(session)}</span>
        </SessionBadges>
      </button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t("会话操作 · {name}", { name: sessionDisplayName(session) })}
            className="mr-0.5 size-6 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100"
          >
            <MoreHorizontal />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-44">
          <SessionActionItems session={session} role={role} onAction={onAction} />
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
