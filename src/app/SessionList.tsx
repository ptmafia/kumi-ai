import { useMemo } from "react";
import { MoreHorizontal } from "lucide-react";
import type { AgentConfig, Bootstrap, Resource, Session } from "../../shared/types";
import { AgentAvatar, agentAvatarProps } from "@/components/AgentAvatar";
import { KumiMark } from "@/components/brand/KumiLogo";
import { isKumiConfig } from "../../shared/assistant.ts";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import type { Role } from "./permissions";
import { SessionBadges } from "./SessionBadges";
import { SessionActionItems, useSessionActions } from "./sessionActions";
import { groupSessionsByDate, sessionBadges, sessionDisplayName, type SessionAction } from "./sessions";
import { go } from "./useRoute";
import { buildListLabel, buildListPrefix } from "@/features/conversation/buildBadge";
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
  // 「最近」= bootstrap 的 recentSessions：服务端按类型取的真实会话（未归档、最近 30 个），评估 / 调试会话再多也挤不掉
  const groups = useMemo(() => groupSessionsByDate(data.recentSessions, Date.now()), [data.recentSessions]);
  const currentId = route.name === "chat" ? route.sessionId : null;
  const { run, dialogs } = useSessionActions({ data, refresh, currentSessionId: currentId });
  // 运行状态以运行中的会话（轮询更新）为准：「最近」只在运行开始 / 结束时刷新
  const active = useMemo(() => new Map(data.activeSessions.map((s) => [s.id, s])), [data.activeSessions]);
  const liveOf = (s: Session): Session => active.get(s.id) ?? { ...s, activeRun: null };
  const agents = useMemo(() => new Map(data.resources.filter((r) => r.kind === "agent").map((r) => [r.id, r as Resource<AgentConfig>])), [data.resources]);

  return (
    <div className="flex flex-col gap-px">
      {/* 「全部会话 ›」放在固定的一行：会话全部归档、分组为空时也不能消失 */}
      {/* 吸在「最近」滚动区的顶部（侧栏 RecentArea）：滚动时会话行从它下面经过，不会滑到「探索应用」下面被切掉 */}
      <div data-slot="recent-head" className="sticky top-0 z-10 flex h-8 items-end bg-surface-2 px-2.5 pb-1 text-micro text-ink-3">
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
              agent={agents.get(s.agentId)}
              kumi={s.agentId === data.assistant?.agentId || isKumiConfig(agents.get(s.agentId)?.data)}
              active={s.id === currentId}
              badges={sessionBadges({ ...liveOf(s), unread: s.unread }, currentId)}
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

/**
 * 会话行（feat/sidebar）：名字前是所属 Agent 的小标识，悬停提示写「Agent 名 · 完整标题」。
 * 单一主助手（效果图 07）：和 Kumi 的会话行首是 Kumi 标志；属于某个 Agent 的会话（应用、旧会话）是那个 Agent 的头像。
 */
function SessionRow({
  session,
  agent,
  kumi,
  active,
  badges,
  role,
  onAction,
}: {
  session: Session;
  agent: Resource<AgentConfig> | undefined;
  /** 这是和 Kumi 的会话（session.agentId 是本工作空间的 Kumi） */
  kumi: boolean;
  active: boolean;
  badges: ReturnType<typeof sessionBadges>;
  role: Role;
  onAction: (a: SessionAction) => void;
}) {
  const name = sessionDisplayName(session);
  // 搭建过的会话（效果图 04）：行文字「搭建 · DTC 投放」，名字取搭建对象，没有时用会话名
  const build = session.build ? (session.build.target?.name?.trim() || name) : null;
  const agentName = kumi ? "Kumi" : (agent?.name ?? t("已删除的 Agent"));
  return (
    <div
      className={cn(
        "group relative flex h-8 items-center rounded-md text-ui text-ink-2 transition-colors duration-fast ease-standard hover:bg-selected/60 hover:text-ink",
        active && "bg-selected font-medium text-ink hover:bg-selected",
      )}
    >
      <button
        type="button"
        onClick={() => go({ name: "chat", sessionId: session.id })}
        aria-current={active ? "page" : undefined}
        title={build !== null ? `${agentName} · ${buildListLabel(session.build, name)} · ${name}` : `${agentName} · ${name}`}
        className="flex h-full min-w-0 flex-1 items-center gap-1.5 overflow-hidden rounded-md pr-1 pl-2 text-left outline-none focus-visible:shadow-focus"
      >
        {kumi ? <KumiMark size={16} /> : <AgentAvatar {...agentAvatarProps(agent)} gone={!agent} size="2xs" />}
        <SessionBadges badges={badges} dense>
          <span className="min-w-0 flex-1 truncate" data-session-build={build !== null ? "" : undefined}>
            {build !== null ? (
              <>
                <span className="text-ink-3">{buildListPrefix()} </span>
                {build}
              </>
            ) : (
              name
            )}
          </span>
        </SessionBadges>
        {/* 放在截断的标题外面：sr-only 是绝对定位，放在长标题里面会被摆到整行文字的末尾，把侧栏撑出横向滚动 */}
        <span className="sr-only"> · {agentName}</span>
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
