import { useRef, useState, type ReactNode } from "react";
import { Archive, FlaskConical, ListChecks, Pencil, Share2 } from "lucide-react";
import type { AgentConfig, Bootstrap, Resource, Run, Session } from "../../../shared/types";
import type { Turn } from "./types";
import { AgentAvatar, agentAvatarProps } from "@/components/AgentAvatar";
import { StatusPill } from "@/components/StatusPill";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { agentCapabilities, agentModelLabel, agentOntologyLine, isDemoAgent } from "@/app/agentInfo";
import { go } from "@/app/useRoute";
import { isImeComposing } from "@/lib/ime";
import { sessionStatsText } from "./stats";
import { latestBuildProgress } from "./buildProgress";
import { locale, t } from "@/lib/i18n";
import { buildProgressText } from "../../../shared/ontology/build/progress.ts";
import { TeamNoteCard } from "@/features/settings/assistant/TeamNoteCard";

/** 会话页头（spec §7.1）：标题点击就地改名、会话的 Agent（「与 X」，点开小卡片）、演示与归档标签、累计统计、⋯ 菜单。 */
export function ConversationHeader({
  title,
  session,
  agent,
  data,
  runs,
  turns,
  otherBranchTurns = 0,
  canEdit,
  onRename,
  onShare,
  references,
  menu,
}: {
  title: string;
  session: Session;
  agent?: Resource<AgentConfig>;
  data: Bootstrap;
  runs: Run[];
  /** 当前显示的轮次（一问一答算一轮） */
  turns: Turn[];
  /** 其他分支上的提问数：「N 轮」与同一行的工具调用、tokens、费用一样按整个会话算 */
  otherBranchTurns?: number;
  canEdit: boolean;
  onRename: (name: string) => Promise<void>;
  /** 能分享时给：页头上可见的「分享」按钮（日文评审 #17） */
  onShare?: () => void;
  /** 「本会话引用」按钮（没有引用时不显示） */
  references?: ReactNode;
  menu: ReactNode;
}) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(title);
  // Enter / Esc 之后输入框被卸载，浏览器可能还会补发一次 blur：同一次编辑只结束一次，Esc 不能被 blur 当成提交
  const settled = useRef(false);
  const statsText = sessionStatsText(runs, turns, otherBranchTurns);
  // 本体构建会话：页头显示进度「第 6 步 · 口径 · 已决定 12 / 约 22」（离开再回来也看得到做到哪了）
  // 工具结果里是结构化进度，按当前界面语言渲染（M2-12）
  const progressData = latestBuildProgress(turns);
  const progress = progressData ? buildProgressText(progressData, locale()) : null;
  const finish = async (save: boolean) => {
    if (settled.current) return;
    settled.current = true;
    setEditing(false);
    const v = value.trim();
    if (save && v && v !== title) await onRename(v);
  };
  return (
    <header className="flex min-h-12 shrink-0 flex-wrap items-center gap-x-2.5 gap-y-1 border-b border-divider px-3 py-1.5 sm:h-12 sm:flex-nowrap sm:px-5 sm:py-0">
      {editing ? (
        <Input
          autoFocus
          value={value}
          maxLength={120}
          aria-label={t("会话名称")}
          className="h-7 max-w-md max-sm:flex-1"
          onChange={(e) => setValue(e.target.value)}
          onBlur={() => void finish(true)}
          onKeyDown={(e) => {
            // 输入法变换中的 Enter / Esc 属于输入法（确定候选 / 取消变换），不能当成保存或放弃改名（日文评审 #2）
            if (isImeComposing(e)) return;
            if (e.key === "Enter") {
              e.preventDefault();
              void finish(true);
            }
            if (e.key === "Escape") {
              e.preventDefault(); // 只放弃改名，不连带关掉已打开的资产分栏
              void finish(false);
            }
          }}
        />
      ) : (
        <button
          type="button"
          disabled={!canEdit}
          title={canEdit ? t("点击改名") : undefined}
          onClick={() => {
            settled.current = false;
            setValue(title);
            setEditing(true);
          }}
          className="min-w-0 truncate rounded-md px-1 text-left text-ui font-semibold text-ink outline-none enabled:hover:bg-hover focus-visible:shadow-focus max-sm:flex-1"
        >
          {title}
        </button>
      )}
      {/* 手机宽度：第一行会话名 + 分享 / ⋯，Agent 名单独一行、能放多长放多长（走查 11 G9：420 宽「走查 11 · 会员积分…」被截、按钮挤到第二行） */}
      {(agent || !!session.archived) && (
        <div data-session-agent-row className="flex min-w-0 items-center gap-x-2.5 max-sm:order-2 max-sm:basis-full">
          {agent && <AgentIdentity agent={agent} data={data} canEdit={canEdit} />}
          {agent && isDemoAgent(agent) && (
            <StatusPill tone="neutral" icon={FlaskConical}>
              {t("演示")}
            </StatusPill>
          )}
          {!!session.archived && (
            <StatusPill tone="neutral" icon={Archive}>
              {t("已归档")}
            </StatusPill>
          )}
        </div>
      )}
      {progress && (
        // 窄的时候截断：悬停看全文，点开（触屏也行）弹出完整的进度（走查 9：1280 宽下「第 1 步 · 定范围 · 已决定 0 / …」读不全）；
        // 手机宽度换到第二行占满一行，Agent 名和进度都看得全（走查 10：420 宽下「本…」「第 5 步 · 定指…」）
        <Popover>
          <PopoverTrigger asChild>
            <button
              type="button"
              data-build-progress
              title={[progress.line, progress.pending].filter(Boolean).join("\n")}
              aria-label={t("构建进度：{line}", { line: progress.line })}
              className="order-last flex min-w-0 shrink basis-full items-center rounded-full outline-none focus-visible:shadow-focus sm:order-none sm:basis-auto"
            >
              <StatusPill tone={progress.pending ? "warn" : "info"} icon={ListChecks} className="min-w-0 max-w-full">
                <span className="truncate">{progress.line}</span>
              </StatusPill>
            </button>
          </PopoverTrigger>
          <PopoverContent align="start" data-build-progress-full className="flex w-80 max-w-[calc(100vw-2rem)] flex-col gap-1">
            <p className="m-0 text-ui break-words text-ink">{progress.line}</p>
            {progress.pending && <p className="m-0 text-caption break-words text-warn-fg">{progress.pending}</p>}
          </PopoverContent>
        </Popover>
      )}
      {/* 英文 / 日文更长：统计可以截断（悬停看全文），不把会话名挤没；窄屏收进 ⋯ 菜单（ConversationPage） */}
      {/* 含日文的文字不用等宽字体，数字用等宽数字（日文评审 #11） */}
      <span className="ml-auto hidden min-w-0 truncate font-sans text-caption tabular-nums text-ink-3 sm:inline" title={statsText}>
        {statsText}
      </span>
      <span className="flex shrink-0 items-center gap-x-2.5 max-sm:order-1">
        {references}
        {onShare && (
          <Button variant="ghost" size="sm" className="shrink-0 whitespace-nowrap" onClick={onShare} aria-label={t("分享")}>
            <Share2 />
            <span className="hidden sm:inline">{t("分享")}</span>
          </Button>
        )}
        {menu}
      </span>
    </header>
  );
}

/**
 * 会话的 Agent 是身份、不是开关（2026-10-09 方案 A）：「{头像} 与 {名字}」，没有边框、没有 ⌄；会话建好后不能换，
 * 要请别的 Agent 回答一条用输入框的 @。点开仍是小卡片（说明、模型与能力、去编辑）。窄屏去掉「与」，名字截断，全名在悬停里。
 */
function AgentIdentity({ agent, data, canEdit }: { agent: Resource<AgentConfig>; data: Bootstrap; canEdit: boolean }) {
  const caps = agentCapabilities(agent);
  const ontologyLine = agentOntologyLine(agent, data.resources);
  // 「与 {name}」：中英日语序不同（日文「{name} と」），按占位符切开，名字单独加粗截断
  const [before, after = ""] = t("与 {name}").split("{name}");
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-session-agent
          title={[agent.name, t("这个会话的 Agent · 建好后不能更换")].join("\n")}
          aria-label={t("这个会话的 Agent：{name}，查看详情", { name: agent.name })}
          className="inline-flex h-7 min-w-0 shrink items-center gap-1.5 rounded-md pr-2 pl-1 text-caption text-ink-2 outline-none transition-colors duration-fast hover:bg-hover focus-visible:shadow-focus"
        >
          <AgentAvatar {...agentAvatarProps(agent)} size="xs" />
          {before.trim() && <span className="hidden shrink-0 text-ink-3 sm:inline">{before.trim()}</span>}
          <span className="min-w-0 truncate font-medium text-ink sm:max-w-48">{agent.name}</span>
          {after.trim() && <span className="hidden shrink-0 text-ink-3 sm:inline">{after.trim()}</span>}
        </button>
      </PopoverTrigger>
      <PopoverContent className="flex flex-col gap-2">
        <div className="flex items-center gap-2">
          <AgentAvatar {...agentAvatarProps(agent)} size="sm" />
          <p className="m-0 font-serif text-heading font-semibold text-ink">{agent.name}</p>
        </div>
        {agent.data.description && <p className="m-0 text-ui text-ink-2">{agent.data.description}</p>}
        {/* Kumi 行上的技能 / 工具列表是空的（每次运行按发起人权限现算），不写「0 个技能」 */}
        <p className="m-0 text-caption text-ink-3">
          {agentModelLabel(agent, data.resources)}
          {agent.data.system !== "kumi" && " · "}
          {agent.data.system !== "kumi" && t("{skills} 个技能 · {tools} 个工具 · {mcps} 个 MCP", { skills: caps.skills, tools: caps.tools + caps.integrations, mcps: caps.mcps })}
        </p>
        {ontologyLine && <p className="m-0 text-caption text-ink-3" data-agent-ontology>{ontologyLine}</p>}
        {/* Kumi：团队说明只读（S1-5）；Kumi 不能在 Agent 编辑页改，改设置去「工作空间设置 → Kumi 助手」 */}
        {agent.data.system === "kumi" && <TeamNoteCard data={data} />}
        {canEdit && agent.data.system !== "kumi" && (
          <Button variant="secondary" size="sm" className="self-start" onClick={() => go({ name: "agent", agentId: agent.id })}>
            <Pencil />
            {t("编辑 Agent")}
          </Button>
        )}
      </PopoverContent>
    </Popover>
  );
}
