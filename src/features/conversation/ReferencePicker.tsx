import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type Ref } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { api, workspaceId } from "@/api";
import { formatDay } from "@/lib/format";
import { readStorage, writeStorage } from "@/lib/storage";
import { cn } from "@/lib/utils";
import { t } from "@/lib/i18n";
import { formatBytes } from "../../../shared/attachments";
import { withLocalNames } from "@/features/assets/library";
import { pickerPath, readRecentRefs, REFERENCE_FILTERS, visibleRefsPath, type ReferenceFilter, type ReferenceKind, type ReferenceRef } from "./references";

import { ReferenceIcon, REFERENCE_KIND_LABEL } from "./ReferenceIcon";
import { AgentAvatar, agentAvatarProps } from "@/components/AgentAvatar";
import { usePinyin } from "@/lib/search";
import type { AgentConfig, Resource } from "../../../shared/types";
import { PickerBadge, PickerFrame, PickerGroup, PickerLoading, PickerNote, PickerOption, pickerKeyAction, stepActive, type PickerAction, type PickerHandle } from "./ComposerPicker";

export { pickerKeyAction, type PickerAction, type PickerHandle };

/** 选择列表里的一项（GET /assets 的列表项里用到的字段） */
export type PickerItem = { id: string; kind: ReferenceKind; name: string; description: string; updatedAt: number; size: number; summary?: { mimeType?: string } };

/** 「最近使用」里已经列出的项，下面的列表里不再重复 */
export function withoutRecent<T extends { id: string }>(items: T[], recent: ReferenceRef[]): T[] {
  if (!recent.length) return items;
  const seen = new Set(recent.map((r) => r.id));
  return items.filter((i) => !seen.has(i.id));
}

/** 「交给 Agent 回答」组（会话里 @ 点名，docs/superpowers/specs/2026-10-08-at-agent-design.md §2.1）：按查询词给出要列的 Agent，选中由谁回答 */
export type AgentGroupSource = {
  /** limit：最多几个（不给按组的默认上限；「Agent」筛选下列更多） */
  forQuery: (query: string, limit?: number) => Resource<AgentConfig>[];
  onPick: (agent: Resource<AgentConfig>) => void;
  /** 当前回答者（行尾标「当前」） */
  currentId?: string | null;
};

type ViewProps = {
  maxHeight?: number;
  /** 列在最上面的「Agent」组；没有时不显示这一组 */
  agents?: Resource<AgentConfig>[];
  /** 类型筛选里有没有「Agent」（有能点名的 Agent 时）；不给时按 agents 是否为空 */
  agentFilter?: boolean;
  currentAgentId?: string | null;
  onPickAgent?: (agent: Resource<AgentConfig>) => void;
  /** @ 唤起：查询词来自输入框（不显示搜索框）；按钮唤起：自带搜索框 */
  inline: boolean;
  query: string;
  filter: ReferenceFilter;
  trail: { id: string; name: string }[];
  recent: ReferenceRef[];
  items: PickerItem[];
  status: "loading" | "ready" | "error";
  error?: string;
  hasMore: boolean;
  loadingMore?: boolean;
  activeIndex: number;
  selectedIds: ReadonlySet<string>;
  onQuery: (q: string) => void;
  onFilter: (f: ReferenceFilter) => void;
  onPick: (r: ReferenceRef) => void;
  onEnter: (folder: { id: string; name: string }) => void;
  onBack: () => void;
  onMore: () => void;
  onHover: (i: number) => void;
  onKey?: (e: React.KeyboardEvent<HTMLInputElement>) => void;
  searchRef?: Ref<HTMLInputElement>;
};

/** 资产选择的界面（无状态）：搜索框 / 类型筛选 / 面包屑 / 最近使用 / 列表 / 加载更多（外观与键盘与 / 选择共用 ComposerPicker） */
export function ReferencePickerView(p: ViewProps) {
  // 「Agent」筛选：只列 Agent，不列资产
  const agentOnly = p.filter === "agent";
  const showRecent = !agentOnly && !p.query.trim() && !p.trail.length && p.filter === "all" && p.recent.length > 0;
  const recent = showRecent ? p.recent : [];
  const items = agentOnly ? [] : p.items;
  const agents = p.agents ?? [];
  // 会话里（能点名）：选择器分「交给 Agent 回答」「资产」两组，行尾写「点名」/「引用」（2026-10-09 方案 A）；试用只有资产
  const canMention = p.agentFilter ?? agents.length > 0;
  const filters = REFERENCE_FILTERS.filter((f) => f.value !== "agent" || canMention);
  const base = agents.length;
  const listId = "reference-picker-list";
  // key 按区块 + id（不用序号）：进出目录时「最近使用」出现 / 消失，序号会整体移动，按钮被重建，正在点的那个会脱离文档
  const row = (r: { id: string; kind: ReferenceKind; name: string; summary?: { mimeType?: string } }, i: number, meta: string, section: "recent" | "list") => (
    <PickerOption
      key={`${section}:${r.id}`}
      id={`${listId}-${base + i}`}
      active={base + i === p.activeIndex}
      icon={<ReferenceIcon kind={r.kind} name={r.name} mimeType={r.summary?.mimeType} className="size-4 shrink-0 text-ink-3" />}
      label={r.name}
      meta={meta}
      badge={p.selectedIds.has(r.id) ? <PickerBadge>{t("已引用")}</PickerBadge> : undefined}
      action="reference"
      onPick={() => p.onPick({ id: r.id, kind: r.kind, name: r.name })}
      onHover={() => p.onHover(base + i)}
      trailing={
        r.kind === "folder" ? (
          <button
            type="button"
            aria-label={t("进入目录 {name}", { name: r.name })}
            title={t("进入目录")}
            onMouseDown={(e) => {
              e.preventDefault();
              p.onEnter({ id: r.id, name: r.name });
            }}
            className="relative hit-area flex size-7 shrink-0 items-center justify-center rounded-md text-ink-3 outline-none hover:bg-hover hover:text-ink focus-visible:shadow-focus"
          >
            <ChevronRight className="size-4" />
          </button>
        ) : undefined
      }
    />
  );
  const itemMeta = (it: PickerItem) =>
    [REFERENCE_KIND_LABEL[it.kind], it.kind === "folder" ? "" : formatBytes(it.size), formatDay(it.updatedAt), it.description].filter(Boolean).join(" · ");
  const toolbar = (
    <>
      <div className="flex flex-wrap items-center gap-1 px-2 pt-2" role="group" aria-label={t("按类型筛选")}>
        {filters.map((f) => (
          <button
            key={f.value}
            type="button"
            aria-pressed={p.filter === f.value}
            onMouseDown={(e) => {
              e.preventDefault();
              p.onFilter(f.value);
            }}
            className={cn(
              "relative hit-area h-6 rounded-full px-2.5 text-caption outline-none focus-visible:shadow-focus",
              p.filter === f.value ? "bg-accent-soft text-accent-ink" : "text-ink-3 hover:bg-hover hover:text-ink-2",
            )}
          >
            {f.label}
          </button>
        ))}
      </div>
      {p.trail.length > 0 && (
        <div className="flex min-w-0 items-center gap-1 px-2 pt-2 text-caption text-ink-3">
          <button
            type="button"
            aria-label={t("返回上一级")}
            onMouseDown={(e) => {
              e.preventDefault();
              p.onBack();
            }}
            className="relative hit-area flex size-6 shrink-0 items-center justify-center rounded-md outline-none hover:bg-hover hover:text-ink focus-visible:shadow-focus"
          >
            <ChevronLeft className="size-4" />
          </button>
          <span className="min-w-0 truncate">{[t("资产库"), ...p.trail.map((f) => f.name)].join(" / ")}</span>
        </div>
      )}
    </>
  );
  return (
    <PickerFrame
      data-reference-picker
      title={canMention ? t("提及或引用") : t("引用资产")}
      label={t("可以引用的资产")}
      inline={p.inline}
      query={p.query}
      searchLabel={t("搜索资产")}
      searchPlaceholder={t("搜索资产：页面、文件、消息、目录")}
      onQuery={p.onQuery}
      onKey={p.onKey}
      searchRef={p.searchRef}
      listId={listId}
      activeId={`${listId}-${p.activeIndex}`}
      maxHeight={p.maxHeight}
      toolbar={toolbar}
      footer={agentOnly ? t("↑↓ 选择 · Enter 提及 · Esc 关闭") : canMention ? t("↑↓ 选择 · Enter 提及 / 引用 · → 进入目录 · Esc 关闭") : t("↑↓ 选择 · Enter 引用 · → 进入目录 · Esc 关闭")}
    >
      {base > 0 && !agentOnly && <PickerGroup first title={t("交给 Agent 回答")} />}
      {agents.map((a, i) => (
        <AgentOption key={`agent:${a.id}`} id={`${listId}-${i}`} agent={a} active={i === p.activeIndex} current={a.id === p.currentAgentId} onPick={() => p.onPickAgent?.(a)} onHover={() => p.onHover(i)} />
      ))}
      {/* 有「交给 Agent 回答」时，最近使用与资产库并成一组「资产」（最近使用的排在前面），两组一眼分开 */}
      {base > 0 && !agentOnly && <PickerGroup title={t("资产")} />}
      {showRecent && !base && <PickerGroup first title={t("最近使用")} />}
      {recent.map((r, i) => row(r, i, REFERENCE_KIND_LABEL[r.kind], "recent"))}
      {showRecent && !base && <PickerGroup title={t("资产库")} />}
      {items.map((it, i) => row(it, recent.length + i, itemMeta(it), "list"))}
      {agentOnly && !base && <PickerNote>{p.query.trim() ? t("没有匹配「{q}」的 Agent", { q: p.query.trim() }) : t("没有能提及的 Agent")}</PickerNote>}
      {!agentOnly && p.status === "loading" && <PickerLoading />}
      {!agentOnly && p.status === "error" && <PickerNote tone="error">{p.error || t("加载失败，请稍后重试")}</PickerNote>}
      {!agentOnly && p.status === "ready" && !items.length && !recent.length && (
        <PickerNote>{p.query.trim() ? t("没有找到能引用的内容，换个关键词试试") : t("没有找到能引用的内容")}</PickerNote>
      )}
      {!agentOnly && p.hasMore && p.status === "ready" && (
        <li>
          <button
            type="button"
            disabled={p.loadingMore}
            onMouseDown={(e) => {
              e.preventDefault();
              p.onMore();
            }}
            className="relative hit-area w-full rounded-md px-2.5 py-1.5 text-caption text-accent-ink outline-none hover:bg-surface-2 disabled:text-ink-4"
          >
            {p.loadingMore ? t("加载中…") : t("加载更多")}
          </button>
        </li>
      )}
    </PickerFrame>
  );
}

type Page = { items: PickerItem[]; nextCursor: string | null };
const storageIO = { read: readStorage, write: writeStorage };

/**
 * 资产选择（输入框里 @ 或点「引用资产」打开）：搜索、按类型筛选、最近使用、进目录浏览；只列当前用户能查看的（资产库接口按权限过滤）。
 * 搜索走服务端分页接口，输入停顿 150ms 再请求。
 */
export function ReferencePicker(p: {
  inline: boolean;
  /** 「Agent」组（会话里 @ 点名）；不给就只列资产 */
  agents?: AgentGroupSource;
  /** 最高多少像素（输入框按上下可用空间算好传进来，避免超出窗口） */
  maxHeight?: number;
  /** inline 时的查询词（@ 后面的字） */
  query?: string;
  selectedIds: ReadonlySet<string>;
  onPick: (r: ReferenceRef) => void;
  onClose: () => void;
  handle?: Ref<PickerHandle>;
}) {
  const [ownQuery, setOwnQuery] = useState("");
  const query = p.inline ? (p.query ?? "") : ownQuery;
  const [filter, setFilter] = useState<ReferenceFilter>("all");
  const [trail, setTrail] = useState<{ id: string; name: string }[]>([]);
  const [page, setPage] = useState<Page>({ items: [], nextCursor: null });
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [error, setError] = useState<string>();
  const [loadingMore, setLoadingMore] = useState(false);
  const [active, setActive] = useState(0);
  const [recent, setRecent] = useState<ReferenceRef[]>([]);
  const folderId = trail.at(-1)?.id ?? null;
  // 搜索时不在目录里
  const searching = !!query.trim();
  useEffect(() => {
    if (searching && trail.length) setTrail([]);
  }, [searching, trail.length]);

  // 最近使用：本机记下的，再问服务端哪些还看得到（名字用当前的）
  useEffect(() => {
    const saved = readRecentRefs(workspaceId, storageIO);
    if (!saved.length) return;
    let alive = true;
    api<Page>(visibleRefsPath(saved.map((r) => r.id)))
      .then((r) => {
        if (!alive) return;
        const byId = new Map(r.items.map((i) => [i.id, i]));
        setRecent(saved.filter((s) => byId.has(s.id)).map((s) => ({ ...s, name: byId.get(s.id)!.name })));
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  const gen = useRef(0);
  useEffect(() => {
    const g = ++gen.current;
    // 「Agent」筛选只列 Agent（客户端），不请求资产
    if (filter === "agent") {
      setPage({ items: [], nextCursor: null });
      setStatus("ready");
      setActive(0);
      return;
    }
    setStatus("loading");
    const timer = setTimeout(
      () => {
        api<Page>(pickerPath({ q: query, filter: filter as Exclude<ReferenceFilter, "agent">, folderId: searching ? null : folderId }))
          .then((r) => {
            if (gen.current !== g) return;
            setPage({ items: withLocalNames(r.items), nextCursor: r.nextCursor });
            setStatus("ready");
            setActive(0);
          })
          .catch((e) => {
            if (gen.current !== g) return;
            setError((e as Error).message);
            setStatus("error");
          });
      },
      query ? 150 : 0,
    );
    return () => clearTimeout(timer);
  }, [query, filter, folderId, searching]);

  const more = useCallback(() => {
    if (!page.nextCursor || loadingMore || filter === "agent") return;
    setLoadingMore(true);
    const g = gen.current;
    api<Page>(pickerPath({ q: query, filter: filter as Exclude<ReferenceFilter, "agent">, folderId: searching ? null : folderId, cursor: page.nextCursor }))
      .then((r) => {
        if (gen.current !== g) return;
        setPage((cur) => {
          const seen = new Set(cur.items.map((i) => i.id));
          return { items: [...cur.items, ...withLocalNames(r.items).filter((i) => !seen.has(i.id))], nextCursor: r.nextCursor };
        });
      })
      .catch(() => undefined)
      .finally(() => setLoadingMore(false));
  }, [page.nextCursor, loadingMore, query, filter, folderId, searching]);

  const showRecent = !query.trim() && !trail.length && filter === "all" ? recent : [];
  const listItems = useMemo(() => withoutRecent(page.items, showRecent), [page.items, showRecent]);
  // Agent 组只在「全部」、不在目录里时出现；查询词同时匹配 Agent（客户端）与资产（服务端）
  const agentSource = p.agents;
  // 拼音按需加载（shared/match.ts）：加载好后重新匹配一次
  const pinyin = usePinyin(query);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- pinyin 变了要重新匹配
  // 「Agent」筛选下列出全部能点名的（最多 50 个），不只是组里的前几个
  const agentItems = useMemo(
    () => (!agentSource || trail.length ? [] : filter === "agent" ? agentSource.forQuery(query, 50) : filter === "all" ? agentSource.forQuery(query) : []),
    [agentSource, filter, trail.length, query, pinyin],
  );
  const options = useMemo<{ id: string; kind: ReferenceKind; name: string }[]>(() => [...showRecent, ...listItems], [showRecent, listItems]);
  const total = agentItems.length + options.length;
  const pickedAgent = active < agentItems.length ? agentItems[active] : undefined;
  const current = pickedAgent ? undefined : options[active - agentItems.length];
  const enter = (f: { id: string; name: string }) => {
    if (p.inline && query) return; // @ 查询中不进目录（查询词仍在输入框里）
    setTrail((tr) => [...tr, f]);
    setActive(0);
  };
  const back = () => {
    setTrail((tr) => tr.slice(0, -1));
    setActive(0);
  };
  const act = (a: PickerAction | null): boolean => {
    switch (a) {
      case "down":
        if (!total) return false;
        setActive((i) => stepActive(i, 1, total));
        return true;
      case "up":
        if (!total) return false;
        setActive((i) => stepActive(i, -1, total));
        return true;
      case "pick":
        if (pickedAgent) {
          agentSource?.onPick(pickedAgent);
          return true;
        }
        if (!current) return false;
        p.onPick({ id: current.id, kind: current.kind, name: current.name });
        return true;
      case "enter":
        if (current?.kind !== "folder") return false;
        enter(current);
        return true;
      case "back":
        if (!trail.length) return false;
        back();
        return true;
      case "close":
        p.onClose();
        return true;
      default:
        return false;
    }
  };
  // @ 唤起时：只有还没输入查询词时 → / ← 才用来进出目录，否则留给输入框移动光标
  useImperativeHandle(p.handle, () => ({ key: (key) => act(pickerKeyAction(key, { activeIsFolder: !query && current?.kind === "folder", inFolder: !query && trail.length > 0 })) }));
  // 当前项滚进视野
  useEffect(() => {
    document.getElementById(`reference-picker-list-${active}`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  return (
    <ReferencePickerView
      maxHeight={p.maxHeight}
      inline={p.inline}
      agents={agentItems}
      agentFilter={!!agentSource}
      currentAgentId={agentSource?.currentId}
      onPickAgent={agentSource?.onPick}
      query={query}
      filter={filter}
      trail={searching ? [] : trail}
      recent={recent}
      items={listItems}
      status={status}
      error={error}
      hasMore={!!page.nextCursor}
      loadingMore={loadingMore}
      activeIndex={active}
      selectedIds={p.selectedIds}
      onQuery={setOwnQuery}
      onFilter={(f) => {
        setFilter(f);
        setActive(0);
      }}
      onPick={p.onPick}
      onEnter={enter}
      onBack={back}
      onMore={more}
      onHover={setActive}
      onKey={(e) => {
        if (e.nativeEvent.isComposing || e.keyCode === 229) return;
        // 搜索框里有字时 ← → 用来移动光标；光标在末尾时 → 进目录，空搜索框时 ← 回上一级
        const el = e.currentTarget;
        const atEnd = el.selectionStart === el.value.length;
        const a = pickerKeyAction(e.key, { activeIsFolder: atEnd && current?.kind === "folder", inFolder: !el.value && trail.length > 0 });
        if (act(a)) e.preventDefault();
      }}
    />
  );
}

/** 选择列表里的一个 Agent：彩色头像 + 名字 + 一行说明；当前回答者标「当前」（空闲时「回答中」读起来像正在运行） */
export function AgentOption({ id, agent, active, current, onPick, onHover, meta }: { id: string; agent: Pick<Resource<AgentConfig>, "id" | "name" | "data">; active: boolean; current?: boolean; onPick: () => void; onHover: () => void; meta?: string }) {
  return (
    <PickerOption
      id={id}
      active={active}
      icon={<AgentAvatar {...agentAvatarProps(agent)} size="xs" />}
      label={agent.name}
      meta={meta ?? agent.data?.description ?? undefined}
      badge={current ? <PickerBadge>{t("当前")}</PickerBadge> : undefined}
      action="mention"
      onPick={onPick}
      onHover={onHover}
    />
  );
}
