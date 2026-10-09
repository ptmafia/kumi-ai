import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, Plus } from "lucide-react";
import type { AgentConfig, Resource } from "../../../shared/types";
import { AgentAvatar, agentAvatarProps } from "@/components/AgentAvatar";
import { Combobox, ComboboxPanel } from "@/components/Combobox";
import { Badge } from "@/components/ui/badge";
import { t } from "@/lib/i18n";
import { agentPickerOptions, type PickerContext } from "./agentPickerModel";

type Props = {
  agents: Resource<AgentConfig>[];
  value?: Resource<AgentConfig>;
  resources: Resource[];
  onChange: (id: string) => void;
  recentIds: string[];
  popularIds: string[];
  builderIds: string[];
  /** 能新建 Agent（底部栏给「新建 Agent」） */
  canCreate: boolean;
  now?: number;
};

/** 选择器里除了列表之外的东西：占位、底部栏、无结果的出路（弹层与静态渲染共用） */
function usePickerProps({ agents, resources, recentIds, popularIds, builderIds, canCreate, now }: Props) {
  const ctx: PickerContext = { recentIds, popularIds, builderIds, resources, now };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- 列表与分组只随数据变化
  const { options, groups } = useMemo(() => agentPickerOptions(agents, ctx), [agents, resources, recentIds.join(), popularIds.join(), builderIds.join(), now]);
  return {
    options,
    groups,
    label: t("选择 Agent"),
    searchPlaceholder: t("搜索 Agent（名称、描述、拼音）"),
    emptyText: (q: string) => t("没有匹配「{q}」的 Agent", { q }),
    emptyAction: canCreate ? (
      <a href="#/agents" className="text-accent-ink hover:underline">
        {t("去 Agent 页新建 ↗")}
      </a>
    ) : undefined,
    footer: (
      <>
        <span className="tabular-nums">{t("共 {n} 个 Agent", { n: agents.length })}</span>
        <span className="flex-1" />
        {canCreate && (
          <a href="#/agents/new" className="inline-flex items-center gap-1 text-accent-ink hover:underline">
            <Plus className="size-3.5" />
            {t("新建 Agent")}
          </a>
        )}
        <a href="#/agents" className="text-accent-ink hover:underline">
          {t("管理 Agent ↗")}
        </a>
      </>
    ),
  };
}

/** 静态渲染（测试与截图）用：不带弹层的选择器内容 */
export function AgentPickerPanel(props: Props & { query: string; onQuery: (q: string) => void }) {
  const p = usePickerProps(props);
  return <ComboboxPanel {...p} value={props.value?.id} query={props.query} onQuery={props.onQuery} onSelect={props.onChange} />;
}

/**
 * 首页 Agent 选择器（规模化审查第 5 节）：胶囊触发器 + 带搜索的分组列表（Combobox）。
 * 选中后焦点回到输入框，选完直接打字；输入框为空时 ⌘J / Ctrl+J 打开。
 */
export function AgentPicker(props: Props) {
  const { value, onChange } = props;
  const p = usePickerProps(props);
  const [open, setOpen] = useState(false);
  const picked = useRef(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "j") return;
      const box = document.querySelector<HTMLTextAreaElement>("textarea[data-composer]");
      if (box?.value.trim()) return;
      e.preventDefault();
      setOpen(true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const draft = value && value.data?.status !== "ready";
  return (
    <Combobox
      {...p}
      value={value?.id}
      open={open}
      onOpenChange={setOpen}
      // 向下展开：输入框在页面上部，下方空间够；向上展开时结果变少会在上下之间跳
      side="bottom"
      contentClassName="w-[360px]"
      onChange={(id) => {
        picked.current = true;
        onChange(id);
      }}
      onCloseAutoFocus={(e) => {
        if (!picked.current) return;
        picked.current = false;
        e.preventDefault();
        document.querySelector<HTMLTextAreaElement>("textarea[data-composer]")?.focus();
      }}
      trigger={
        <button
          type="button"
          aria-label={t("选择 Agent")}
          aria-haspopup="listbox"
          aria-expanded={open}
          title={value?.name}
          className="inline-flex max-w-[240px] min-w-0 shrink items-center gap-1.5 rounded-full border border-border-strong bg-surface py-0.5 pr-2.5 pl-0.5 text-caption text-ink-2 outline-none transition-colors duration-fast hover:bg-hover focus-visible:shadow-focus"
        >
          <AgentAvatar {...agentAvatarProps(value)} size="xs" />
          <span className="truncate">{value?.name ?? t("选择 Agent")}</span>
          {draft && (
            <Badge variant="outline" className="px-1.5 text-micro">
              {t("草稿")}
            </Badge>
          )}
          <ChevronDown className="size-3 shrink-0" />
        </button>
      }
    />
  );
}
