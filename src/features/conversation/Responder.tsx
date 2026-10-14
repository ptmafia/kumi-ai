import { useEffect, useImperativeHandle, useMemo, useState, type Ref } from "react";
import { CornerDownRight, X } from "lucide-react";
import type { AgentConfig, Resource } from "../../../shared/types";
import { cn } from "@/lib/utils";
import { locale, t } from "@/lib/i18n";
import { PickerFrame, PickerGroup, PickerNote, pickerKeyAction, stepActive, type PickerHandle } from "./ComposerPicker";
import { AgentOption } from "./ReferencePicker";
import { agentGroup } from "./mentionAgents";
import { usePinyin } from "@/lib/search";

type Agent = Resource<AgentConfig>;
type AgentLike = Pick<Agent, "id" | "name" | "data">;

/**
 * 会话里 @ 点名 Agent（docs/superpowers/specs/2026-10-08-at-agent-design.md §2，2026-10-09 方案 A）：
 * 会话的 Agent 是页头的身份（「与 X」，不能换）；点名是输入框开头的「↪ Y ×」标记 + 输入框上方一行说明，底栏不再有 Agent。
 * main：会话的主 Agent；current：这条消息点名的 Agent（null = 主 Agent 回答）；options：能点名的 Agent（mentionableAgents）。
 * locked：运行中等不能改的时候的说明（× 不可点）。发送后自动改回主 Agent（useConversation）。
 */
export type MentionProps = {
  main: AgentLike;
  current: AgentLike | null;
  options: Agent[];
  recentIds: readonly string[];
  popularIds: readonly string[];
  onChange: (agentId: string | null) => void;
  locked?: string | null;
};

/** × 的读屏名与悬停：改回由主 Agent 回答 */
const backLabel = (main: AgentLike) => t("改回由「{name}」回答", { name: main.name });

/**
 * 输入框开头的「↪ Y ×」：浅品牌底色 + ↪ 转交箭头，没有 ⌄（不是开关，和资产标签的灰底也区分开）。
 * 名字任何宽度都显示（截断，名字长时至少 3 个字宽），全名在悬停里；× 命中区 24px，键盘可达。
 */
export function MentionToken({ agent, main, onClear, locked }: { agent: AgentLike; main: AgentLike; onClear?: () => void; locked?: string | null }) {
  return (
    <span
      data-mention-token
      role="group"
      aria-label={t("提及：{name}", { name: agent.name })}
      className={cn("inline-flex h-6 max-w-[min(100%,16rem)] min-w-0 shrink-0 items-center gap-1 rounded-xs bg-accent-soft text-ui text-accent-ink", onClear ? "pr-0.5 pl-1.5" : "px-1.5")}
    >
      <CornerDownRight className="size-3 shrink-0" aria-hidden />
      <span
        data-mention-name
        title={t("这条由「{name}」回答", { name: agent.name })}
        className="min-w-0 truncate font-medium"
        style={Array.from(agent.name).length > 3 ? { minWidth: "3em" } : undefined}
      >
        {agent.name}
      </span>
      {onClear && (
        <button
          type="button"
          disabled={!!locked}
          onClick={onClear}
          aria-label={backLabel(main)}
          title={locked ?? backLabel(main)}
          className="relative hit-area flex size-6 shrink-0 items-center justify-center rounded-xs outline-none hover:bg-accent-ink/10 focus-visible:shadow-focus disabled:cursor-not-allowed disabled:opacity-50"
        >
          <X className="size-3" />
        </button>
      )}
    </span>
  );
}

/**
 * 输入框上方一行：「↪ 这条由 Y 回答 · 推理深度与确认方式按它的设置　× 改回 X」。
 * 底栏不再显示 Agent，「现在用的是 Y 的配置」在这里写明；窄处（< 560px）只留短句。
 */
export function MentionNote({ agent, main, onClear, locked }: { agent: AgentLike; main: AgentLike; onClear: () => void; locked?: string | null }) {
  const [before, after = ""] = t("这条由 {name} 回答").split("{name}");
  const detail = t("思考等级与确认方式按它的设置");
  return (
    <div data-mention-note className="@container/note">
      <div className="flex min-w-0 items-center gap-1.5 px-1 pt-1.5 pb-1.5 text-caption text-ink-3">
        <CornerDownRight className="size-3.5 shrink-0 text-accent-ink" aria-hidden />
        <span className="min-w-0 truncate" title={`${before}${agent.name}${after} · ${detail}`}>
          {before}
          <b className="font-medium text-accent-ink">{agent.name}</b>
          {after}
          <span className="hidden @min-[560px]/note:inline">{` · ${detail}`}</span>
        </span>
        <button
          type="button"
          disabled={!!locked}
          onClick={onClear}
          aria-label={backLabel(main)}
          title={locked ?? backLabel(main)}
          className="relative hit-area ml-auto inline-flex h-6 max-w-[45%] shrink-0 items-center gap-1 rounded-md px-1.5 text-ink-2 outline-none hover:bg-hover hover:text-ink focus-visible:shadow-focus disabled:cursor-not-allowed disabled:opacity-50"
        >
          <X className="size-3 shrink-0" aria-hidden />
          <span className="min-w-0 truncate">{t("改回{name}", { name: main.name })}</span>
        </button>
      </div>
    </div>
  );
}

/**
 * 「+」菜单的「请其他 Agent 回答」：只列能点名的 Agent（不含主 Agent），自带搜索框；选了与 @ 一样放进输入框开头。
 */
export function MentionPicker({ current, options, recentIds, popularIds, onChange, onClose, maxHeight, handle }: MentionProps & { onClose: () => void; maxHeight?: number; handle?: Ref<PickerHandle> }) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const pinyin = usePinyin(query);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- pinyin 变了要重新匹配
  const list = useMemo(() => agentGroup(options, { query, recentIds, popularIds, locale: locale(), limit: 50 }), [options, query, recentIds, popularIds, pinyin]);
  useEffect(() => setActive(0), [query]);
  const pick = (i: number) => {
    const a = list[i];
    if (!a) return false;
    onChange(a.id);
    return true;
  };
  const act = (key: string): boolean => {
    const a = pickerKeyAction(key);
    if (a === "down" && list.length) return setActive((i) => stepActive(i, 1, list.length)), true;
    if (a === "up" && list.length) return setActive((i) => stepActive(i, -1, list.length)), true;
    if (a === "pick") return pick(active);
    if (a === "close") return onClose(), true;
    return false;
  };
  useImperativeHandle(handle, () => ({ key: act }));
  const listId = "mention-picker-list";
  useEffect(() => {
    document.getElementById(`${listId}-${active}`)?.scrollIntoView({ block: "nearest" });
  }, [active]);
  return (
    <PickerFrame
      data-mention-picker
      title={t("请其他 Agent 回答")}
      label={t("请其他 Agent 回答")}
      inline={false}
      query={query}
      searchLabel={t("搜索 Agent")}
      searchPlaceholder={t("搜索 Agent（名称、描述、拼音）")}
      onQuery={setQuery}
      onKey={(e) => {
        if (e.nativeEvent.isComposing || e.keyCode === 229) return;
        if (act(e.key)) e.preventDefault();
      }}
      listId={listId}
      activeId={`${listId}-${active}`}
      maxHeight={maxHeight}
      footer={t("↑↓ 选择 · Enter 提及 · Esc 关闭")}
    >
      <PickerGroup first title={t("交给 Agent 回答")} />
      {list.map((a, i) => (
        <AgentOption key={a.id} id={`${listId}-${i}`} agent={a} active={i === active} current={a.id === current?.id} onPick={() => pick(i)} onHover={() => setActive(i)} />
      ))}
      {!list.length && <PickerNote>{query.trim() ? t("没有匹配「{q}」的 Agent", { q: query }) : t("没有能提及的 Agent")}</PickerNote>}
    </PickerFrame>
  );
}
