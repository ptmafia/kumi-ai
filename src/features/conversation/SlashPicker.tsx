import { useEffect, useImperativeHandle, useMemo, useState, type Ref } from "react";
import { BookOpen, FileText } from "lucide-react";
import { usePinyin } from "@/lib/search";
import { t } from "@/lib/i18n";
import { PickerBadge, PickerFrame, PickerGroup, PickerNote, PickerOption, pickerKeyAction, stepActive, type PickerHandle } from "./ComposerPicker";
import { filterCommands, type SlashCommand } from "./slash";

const GROUP_TITLE: Record<SlashCommand["group"], string> = {
  template: t("模板"),
  bound: t("已绑定的技能"),
  other: t("其他技能 · 本次临时使用，不会绑定到 Agent"),
};
const ORDER: SlashCommand["group"][] = ["template", "bound", "other"];
const LIST_ID = "slash-picker-list";

/** 要显示的行：不搜索时按 模板 → 这个 Agent 的技能 → 其他技能 分组；搜索时按得分平铺（共用匹配函数） */
export function slashRows(commands: SlashCommand[], query: string): { items: SlashCommand[]; groups: { group: SlashCommand["group"]; at: number }[] } {
  if (query.trim()) return { items: filterCommands(query, commands), groups: [] };
  const items: SlashCommand[] = [];
  const groups: { group: SlashCommand["group"]; at: number }[] = [];
  for (const g of ORDER) {
    const inGroup = commands.filter((c) => c.group === g);
    if (!inGroup.length) continue;
    groups.push({ group: g, at: items.length });
    items.push(...inGroup);
  }
  return { items, groups };
}

/** 选择列表的界面（无状态） */
export function SlashPickerView(p: {
  inline: boolean;
  query: string;
  items: SlashCommand[];
  groups: { group: SlashCommand["group"]; at: number }[];
  activeIndex: number;
  /** 一个都没有（Agent 没有模板，也没有能用的技能） */
  none: boolean;
  title: string;
  maxHeight?: number;
  onQuery?: (q: string) => void;
  onKey?: (e: React.KeyboardEvent<HTMLInputElement>) => void;
  onPick: (c: SlashCommand) => void;
  onHover: (i: number) => void;
}) {
  const groupAt = new Map(p.groups.map((g) => [g.at, g.group]));
  return (
    <PickerFrame
      data-slash-picker
      title={p.title}
      label={t("可以使用的技能与模板")}
      inline={p.inline}
      query={p.query}
      searchPlaceholder={t("搜索技能或模板")}
      onQuery={p.onQuery}
      onKey={p.onKey}
      listId={LIST_ID}
      activeId={p.items.length ? `${LIST_ID}-${p.activeIndex}` : undefined}
      maxHeight={p.maxHeight}
      footer={t("↑↓ 选择 · Enter 使用 · Esc 关闭")}
    >
      {p.items.map((c, i) => {
        const g = groupAt.get(i);
        return [
          g && <PickerGroup key={`g:${g}`} first={i === 0} title={GROUP_TITLE[g]} />,
          <PickerOption
            key={`${c.kind}:${c.name}`}
            id={`${LIST_ID}-${i}`}
            active={i === p.activeIndex}
            icon={c.kind === "template" ? <FileText className="size-4 shrink-0 text-ink-3" /> : <BookOpen className="size-4 shrink-0 text-ink-3" />}
            label={`/${c.name}`}
            mono
            meta={c.description}
            badge={c.group === "other" ? <PickerBadge tone="neutral">{t("本次临时使用")}</PickerBadge> : c.kind === "template" && !p.groups.length ? <PickerBadge tone="neutral">{t("模板")}</PickerBadge> : undefined}
            onPick={() => p.onPick(c)}
            onHover={() => p.onHover(i)}
          />,
        ];
      })}
      {!p.items.length && <PickerNote>{p.none ? t("这个 Agent 还没有模板，也没有你能用的技能") : t("没有匹配「{q}」的技能或模板", { q: p.query.trim() })}</PickerNote>}
    </PickerFrame>
  );
}

/**
 * `/` 选择：在输入框里打 / 唤起（inline，查询词是 / 后面的字），或从「+」菜单打开（自带搜索框，kind 只列技能或只列模板）。
 * 我看得到、但没绑定在这个 Agent 上的技能也在列表里，标「本次临时使用」：只这一条消息用，不改 Agent 配置。
 */
export function SlashPicker(p: {
  commands: SlashCommand[];
  inline: boolean;
  /** inline 时的查询词 */
  query?: string;
  /** 从菜单打开时只列一种 */
  kind?: SlashCommand["kind"];
  maxHeight?: number;
  onPick: (c: SlashCommand) => void;
  onClose: () => void;
  handle?: Ref<PickerHandle>;
}) {
  const [ownQuery, setOwnQuery] = useState("");
  const query = p.inline ? (p.query ?? "") : ownQuery;
  const pinyin = usePinyin(query);
  const list = useMemo(() => (p.kind ? p.commands.filter((c) => c.kind === p.kind) : p.commands), [p.commands, p.kind]);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- 拼音库加载完重算一次
  const { items, groups } = useMemo(() => slashRows(list, query), [list, query, pinyin]);
  const [active, setActive] = useState(0);
  useEffect(() => setActive(0), [query]);
  const act = (key: string): boolean => {
    const a = pickerKeyAction(key);
    if (a === "down" || a === "up") {
      if (!items.length) return false;
      setActive((i) => stepActive(i, a === "down" ? 1 : -1, items.length));
      return true;
    }
    if (a === "pick") {
      const c = items[active];
      if (!c) return false;
      p.onPick(c);
      return true;
    }
    if (a === "close") {
      p.onClose();
      return true;
    }
    return false;
  };
  useImperativeHandle(p.handle, () => ({ key: act }));
  useEffect(() => {
    document.getElementById(`${LIST_ID}-${active}`)?.scrollIntoView?.({ block: "nearest" });
  }, [active]);
  const title = p.kind === "template" ? t("插入模板") : p.kind === "skill" ? t("使用技能") : t("使用技能或模板");
  return (
    <SlashPickerView
      inline={p.inline}
      query={query}
      items={items}
      groups={groups}
      activeIndex={Math.min(active, Math.max(0, items.length - 1))}
      none={!list.length}
      title={title}
      maxHeight={p.maxHeight}
      onQuery={setOwnQuery}
      onKey={(e) => {
        if (e.nativeEvent.isComposing || e.keyCode === 229) return;
        if (act(e.key)) e.preventDefault();
      }}
      onPick={p.onPick}
      onHover={setActive}
    />
  );
}
