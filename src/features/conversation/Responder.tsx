import { useEffect, useImperativeHandle, useMemo, useState, type Ref } from "react";
import { ChevronDown, X } from "lucide-react";
import type { AgentConfig, Resource } from "../../../shared/types";
import { AgentAvatar, agentAvatarProps } from "@/components/AgentAvatar";
import { cn } from "@/lib/utils";
import { locale, t } from "@/lib/i18n";
import { PickerFrame, PickerGroup, PickerNote, pickerKeyAction, stepActive, type PickerHandle } from "./ComposerPicker";
import { AgentOption } from "./ReferencePicker";
import { agentGroup } from "./mentionAgents";
import { usePinyin } from "@/lib/search";

type Agent = Resource<AgentConfig>;
type AgentLike = Pick<Agent, "id" | "name" | "data">;

/**
 * 输入框底栏的「谁来回答」（会话里 @ 点名 Agent，docs/superpowers/specs/2026-10-08-at-agent-design.md §2.2）。
 * main：会话的主 Agent；current：这条消息点名的 Agent（null = 主 Agent 回答）；options：能点名的 Agent（mentionableAgents）。
 * locked：运行中等不能换回答者时的说明（按钮不可点、× 不可点）。
 */
export type ResponderProps = {
  main: AgentLike;
  current: AgentLike | null;
  options: Agent[];
  recentIds: readonly string[];
  popularIds: readonly string[];
  onChange: (agentId: string | null) => void;
  locked?: string | null;
};

/**
 * 名字：任何宽度都显示（第三轮走查：420px 宽时只剩头像和 ×，看不出谁来回答），放不下时截断、悬停看全名；
 * 名字长时留出至少 3 个字宽，底栏挤的时候先让给它，再挤也看得到开头。短名字不加最小宽度，免得留空白。
 */
function ResponderName({ name }: { name: string }) {
  return (
    <span data-responder-name className="max-w-36 min-w-0 truncate" style={Array.from(name).length > 3 ? { minWidth: "3em" } : undefined}>
      {name}
    </span>
  );
}

/** 底栏按钮：没点名时是主 Agent（可点开选择器）；点名后强调底色 + 名字 + ×。名字截断，全名在悬停与读屏里 */
export function ResponderControl({ main, current, options, locked, onOpen, onClear, disabled }: ResponderProps & { onOpen: () => void; onClear: () => void; disabled?: boolean }) {
  const who = current ?? main;
  const pickable = options.length > 0;
  const off = disabled || !!locked;
  const hover = locked ?? t("这条消息由「{name}」回答", { name: who.name });
  // 没有可以点名的其他 Agent：只读显示
  if (!pickable && !current)
    return (
      <span data-agent-badge title={t("这条消息由「{name}」回答", { name: who.name })} className="inline-flex h-7 min-w-0 items-center gap-1.5 rounded-md px-1.5 text-caption text-ink-2">
        <AgentAvatar {...agentAvatarProps(who)} size="2xs" />
        <ResponderName name={who.name} />
      </span>
    );
  return (
    <span
      data-agent-badge
      data-responder={current ? "mentioned" : "main"}
      className={cn("inline-flex h-7 min-w-0 shrink items-center rounded-md", current && "bg-accent-soft text-accent-ink")}
    >
      <button
        type="button"
        disabled={off}
        onClick={onOpen}
        title={hover}
        aria-label={current ? t("谁来回答：{name}（点名回答这一条，点击换一个）", { name: who.name }) : t("谁来回答：{name}（点击请其他 Agent 回答）", { name: who.name })}
        aria-haspopup="listbox"
        className={cn(
          "inline-flex h-7 min-w-0 items-center gap-1.5 rounded-md px-1.5 text-caption outline-none focus-visible:shadow-focus disabled:cursor-not-allowed disabled:opacity-60",
          current ? "text-accent-ink hover:bg-accent-soft" : "text-ink-2 hover:bg-hover hover:text-ink",
        )}
      >
        <AgentAvatar {...agentAvatarProps(who)} size="2xs" />
        <ResponderName name={who.name} />
        {!current && <ChevronDown className="size-3 shrink-0 text-ink-3" />}
      </button>
      {current && (
        <button
          type="button"
          disabled={off}
          onClick={onClear}
          aria-label={t("改回由「{name}」回答", { name: main.name })}
          title={t("改回由「{name}」回答", { name: main.name })}
          className="flex size-6 shrink-0 items-center justify-center rounded-xs text-accent-ink outline-none hover:bg-hover focus-visible:shadow-focus disabled:cursor-not-allowed disabled:opacity-60"
        >
          <X className="size-3.5" />
        </button>
      )}
    </span>
  );
}

/** 只列 Agent 的选择器（底栏或「+」菜单打开，标题「谁来回答」）：主 Agent 在最上面，下面是能点名的 */
export function ResponderPicker({ main, current, options, recentIds, popularIds, onChange, onClose, maxHeight, handle }: ResponderProps & { onClose: () => void; maxHeight?: number; handle?: Ref<PickerHandle> }) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const pinyin = usePinyin(query);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- pinyin 变了要重新匹配
  const others = useMemo(() => agentGroup(options, { query, recentIds, popularIds, locale: locale(), limit: 50 }), [options, query, recentIds, popularIds, pinyin]);
  const q = query.trim().toLowerCase();
  const showMain = !q || main.name.toLowerCase().includes(q);
  const list: { agent: AgentLike; main: boolean }[] = [...(showMain ? [{ agent: main, main: true }] : []), ...others.map((a) => ({ agent: a, main: false }))];
  useEffect(() => setActive(0), [query]);
  const pick = (i: number) => {
    const it = list[i];
    if (!it) return false;
    onChange(it.main ? null : it.agent.id);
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
  const listId = "responder-picker-list";
  useEffect(() => {
    document.getElementById(`${listId}-${active}`)?.scrollIntoView({ block: "nearest" });
  }, [active]);
  const currentId = current?.id ?? main.id;
  return (
    <PickerFrame
      data-responder-picker
      title={t("谁来回答")}
      label={t("谁来回答")}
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
      footer={t("↑↓ 选择 · Enter 确定 · Esc 关闭")}
    >
      <PickerGroup first title={t("谁来回答")} />
      {list.map((it, i) => (
        <AgentOption
          key={it.agent.id}
          id={`${listId}-${i}`}
          agent={it.agent}
          active={i === active}
          current={it.agent.id === currentId}
          meta={it.main ? t("这个会话的 Agent") : undefined}
          onPick={() => pick(i)}
          onHover={() => setActive(i)}
        />
      ))}
      {!list.length && <PickerNote>{t("没有匹配「{q}」的 Agent", { q: query })}</PickerNote>}
    </PickerFrame>
  );
}
