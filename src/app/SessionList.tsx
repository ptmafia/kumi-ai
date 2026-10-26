import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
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
import { groupSessionsByDate, sameNameHints, sessionBadges, sessionDisplayName, type SessionAction } from "./sessions";
import { go } from "./useRoute";
import { buildListHint, buildListLabel, buildListTag } from "@/features/conversation/buildBadge";
import { hatchListTag } from "@/features/hatch/model";
import { useHatchSwapPending } from "@/features/hatch/live";
import { HatchTag } from "@/features/hatch/HatchRing";
import type { Route } from "./routes";
import { t } from "@/lib/i18n";
import { useRovingFocus } from "@/lib/useRovingFocus";
import { isMenuKey } from "@/features/apps/appMenu";

export function SessionList({
  data,
  route,
  refresh,
}: {
  data: Bootstrap;
  route: Route;
  refresh: () => Promise<void>;
}) {
  // 对话列表 = bootstrap 的 recentSessions：服务端按类型取的真实会话（未归档、最近 30 个），评估 / 调试会话再多也挤不掉
  const groups = useMemo(() => groupSessionsByDate(data.recentSessions, Date.now()), [data.recentSessions]);
  // 侧栏正在播合环、还没换字：「开始使用 Kumi」的标签同一刻再换
  const swapPending = useHatchSwapPending();
  const currentId = route.name === "chat" ? route.sessionId : null;
  const { run, dialogs } = useSessionActions({ data, refresh, currentSessionId: currentId });
  // 运行状态以运行中的会话（轮询更新）为准：「最近」只在运行开始 / 结束时刷新
  const active = useMemo(() => new Map(data.activeSessions.map((s) => [s.id, s])), [data.activeSessions]);
  const liveOf = (s: Session): Session => active.get(s.id) ?? { ...s, activeRun: null };
  const agents = useMemo(() => new Map(data.resources.filter((r) => r.kind === "agent").map((r) => [r.id, r as Resource<AgentConfig>])), [data.resources]);
  // 整张会话列表只占一个 Tab 位（界面扫描 I4）：↑↓ 在会话之间移动，Shift+F10 / 菜单键打开会话操作
  const ids = useMemo(() => groups.flatMap((g) => g.items.map((s) => s.id)), [groups]);
  const roving = useRovingFocus(ids, currentId);
  // 同名的几条各带开始时间，一眼分得开（乔布斯评审 P1-10）
  const hints = useMemo(() => sameNameHints(groups.flatMap((g) => g.items)), [groups]);

  return (
    <div ref={roving.container} className="flex flex-col gap-px">
      {/* 标题行「对话 · 全部 ›」：会话全部归档、分组为空时也不能消失；吸在滚动区顶部（侧栏 RecentArea），会话行从它下面经过 */}
      <div data-slot="recent-head" className="sticky top-0 z-10 flex h-8 items-end bg-surface-2 px-2.5 pb-1 text-micro text-ink-3">
        {t("nav::会话")}
        {/* 整个页头高度（32px）都是按钮：文字小，命中区不能跟着小（界面扫描 I7）；读屏念「全部会话」 */}
        <button
          type="button"
          aria-label={t("全部会话")}
          onClick={() => go({ name: "sessions" })}
          className="-mb-1 ml-auto flex h-8 items-end rounded-xs pb-1 text-ink-3 outline-none hover:text-ink focus-visible:shadow-focus"
        >
          {t("nav::全部 ›")}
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
              hint={hints.get(s.id)}
              badges={sessionBadges({ ...liveOf(s), unread: s.unread }, currentId)}
              role={data.workspace.role}
              hatch={hatchListTag(data.hatch, s.id, swapPending)}
              onAction={(a) => run(a, s)}
              roving={roving.itemProps(s.id)}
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
  roving,
  hint,
  hatch,
}: {
  session: Session;
  /** 同名会话的区分（开始时间） */
  hint?: string;
  agent: Resource<AgentConfig> | undefined;
  /** 这是和 Kumi 的会话（session.agentId 是本工作空间的 Kumi） */
  kumi: boolean;
  active: boolean;
  badges: ReturnType<typeof sessionBadges>;
  role: Role;
  onAction: (a: SessionAction) => void;
  roving: ReturnType<ReturnType<typeof useRovingFocus>["itemProps"]>;
  /** 「开始使用 Kumi」跟着孵化的标签（孵化中 / 已孵化），有它时不显示搭建标签 */
  hatch?: { text: string; closed: boolean } | null;
}) {
  const name = sessionDisplayName(session);
  const [menuOpen, setMenuOpen] = useState(false);
  // 从会话行本身（Shift+F10 / 菜单键）打开的菜单，关上后焦点回到会话行，不落在不进 Tab 顺序的 ⋯ 上
  const fromRow = useRef(false);
  const rowButton = useRef<HTMLButtonElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  const onRowKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    // → 移到这一行的 ⋯（它不进 Tab 顺序；Mac 没有菜单键，Shift+F10 也不好发现），← 回来
    if (e.key === "ArrowRight" && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
      e.preventDefault();
      menuButton.current?.focus();
      return;
    }
    if (isMenuKey(e)) {
      e.preventDefault();
      fromRow.current = true;
      setMenuOpen(true);
      return;
    }
    roving.onKeyDown(e);
  };
  // 搭建过的会话（UX 审查 #10，与全部会话页一致）：行文字是会话名，旁边一个小标签「搭建中 / 搭建」
  const build = hatch ? null : buildListTag(session.build);
  // 「孵化中 / 已孵化」标签把会话名挤成省略号时（英文、日文常见）只留记号：会话名优先
  const titleRef = useRef<HTMLSpanElement>(null);
  const fitKey = `${name}|${hatch?.text ?? ""}`;
  const [compactFor, setCompactFor] = useState<string | null>(null);
  const compact = !!hatch && compactFor === fitKey;
  useLayoutEffect(() => {
    const el = titleRef.current;
    if (!hatch || compact || !el) return;
    if (el.scrollWidth > el.clientWidth + 1) setCompactFor(fitKey);
  });
  const agentName = kumi ? "Kumi" : (agent?.name ?? t("已删除的 Agent"));
  const full = hint ? `${name} · ${hint}` : name;
  return (
    <div
      className={cn(
        "group relative flex h-8 items-center rounded-md text-ui text-ink-2 transition-colors duration-fast ease-standard hover:bg-selected/60 hover:text-ink",
        active && "bg-selected font-medium text-ink hover:bg-selected",
      )}
    >
      <button
        ref={rowButton}
        type="button"
        {...roving}
        onKeyDown={onRowKeyDown}
        aria-keyshortcuts="Shift+F10 ContextMenu"
        onClick={() => go({ name: "chat", sessionId: session.id })}
        aria-current={active ? "page" : undefined}
        title={build !== null ? [`${agentName} · ${buildListLabel(session.build, name)} · ${full}`, buildListHint(session.build)].filter(Boolean).join("\n") : `${agentName} · ${full}`}
        className="flex h-8 min-w-0 flex-1 items-center gap-1.5 overflow-hidden rounded-md pr-1 pl-2 text-left outline-none focus-visible:shadow-focus"
      >
        {kumi ? <KumiMark size={16} /> : <AgentAvatar {...agentAvatarProps(agent)} gone={!agent} size="2xs" />}
        <SessionBadges badges={badges} dense>
          <span className="min-w-0 flex-1 truncate" ref={titleRef}>{name}</span>
          {hint && (
            <span data-session-hint className="shrink-0 text-micro tabular-nums text-ink-3">
              {hint}
            </span>
          )}
          {hatch && <HatchTag tag={hatch} compact={compact} />}
          {build !== null && (
            <span data-session-build className="shrink-0 rounded-full bg-surface-2 px-1.5 text-micro leading-4 text-ink-3">
              {build}
            </span>
          )}
        </SessionBadges>
        {/* 放在截断的标题外面：sr-only 是绝对定位，放在长标题里面会被摆到整行文字的末尾，把侧栏撑出横向滚动 */}
        <span className="sr-only"> · {agentName}</span>
      </button>
      <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
        <DropdownMenuTrigger asChild>
          <Button
            ref={menuButton}
            variant="ghost"
            size="icon-sm"
            tabIndex={-1}
            onKeyDown={(e) => {
              if (e.key !== "ArrowLeft") return;
              e.preventDefault();
              rowButton.current?.focus();
            }}
            aria-label={t("会话操作 · {name}", { name: sessionDisplayName(session) })}
            className="mr-0.5 size-6 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100"
          >
            <MoreHorizontal />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          className="w-44"
          onCloseAutoFocus={(e) => {
            if (!fromRow.current) return;
            fromRow.current = false;
            e.preventDefault();
            rowButton.current?.focus();
          }}
        >
          <SessionActionItems session={session} role={role} onAction={onAction} />
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
