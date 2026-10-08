import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type Ref } from "react";
import { ChevronLeft, ChevronRight, Search } from "lucide-react";
import { api, workspaceId } from "@/api";
import { Spinner } from "@/components/ui/spinner";
import { formatDay } from "@/lib/format";
import { readStorage, writeStorage } from "@/lib/storage";
import { cn } from "@/lib/utils";
import { t } from "@/lib/i18n";
import { formatBytes } from "../../../shared/attachments";
import { pickerPath, readRecentRefs, REFERENCE_FILTERS, visibleRefsPath, type ReferenceFilter, type ReferenceKind, type ReferenceRef } from "./references";

import { ReferenceIcon, REFERENCE_KIND_LABEL } from "./ReferenceIcon";

/** 选择列表里的一项（GET /assets 的列表项里用到的字段） */
export type PickerItem = { id: string; kind: ReferenceKind; name: string; description: string; updatedAt: number; size: number };

/** 「最近使用」里已经列出的项，下面的列表里不再重复 */
export function withoutRecent<T extends { id: string }>(items: T[], recent: ReferenceRef[]): T[] {
  if (!recent.length) return items;
  const seen = new Set(recent.map((r) => r.id));
  return items.filter((i) => !seen.has(i.id));
}

export type PickerAction = "up" | "down" | "pick" | "enter" | "back" | "close";
/** 键盘 → 动作：↑↓ 换项、Enter / Tab 选中、→ 进目录（当前项是目录时）、← 回上一级（在目录里时）、Esc 关闭 */
export function pickerKeyAction(key: string, o: { activeIsFolder?: boolean; inFolder?: boolean } = {}): PickerAction | null {
  if (key === "ArrowDown") return "down";
  if (key === "ArrowUp") return "up";
  if (key === "Enter" || key === "Tab") return "pick";
  if (key === "ArrowRight") return o.activeIsFolder ? "enter" : null;
  if (key === "ArrowLeft") return o.inFolder ? "back" : null;
  if (key === "Escape") return "close";
  return null;
}

/** 输入框把键盘事件交给打开着的选择列表：处理了返回 true（调用方 preventDefault） */
export type PickerHandle = { key: (key: string) => boolean };

type ViewProps = {
  maxHeight?: number;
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

const ROW = "flex w-full min-w-0 cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left outline-none";

/** 资产选择的界面（无状态）：搜索框 / 类型筛选 / 面包屑 / 最近使用 / 列表 / 加载更多 */
export function ReferencePickerView(p: ViewProps) {
  const showRecent = !p.query.trim() && !p.trail.length && p.filter === "all" && p.recent.length > 0;
  const recent = showRecent ? p.recent : [];
  const listId = "reference-picker-list";
  // key 按区块 + id（不用序号）：进出目录时「最近使用」出现 / 消失，序号会整体移动，按钮被重建，正在点的那个会脱离文档
  const row = (r: { id: string; kind: ReferenceKind; name: string }, i: number, meta: string, section: "recent" | "list") => {
    const active = i === p.activeIndex;
    const chosen = p.selectedIds.has(r.id);
    return (
      <li key={`${section}:${r.id}`} className="flex items-center gap-1">
        <div
          role="option"
          id={`${listId}-${i}`}
          aria-selected={active}
          onMouseDown={(e) => {
            e.preventDefault();
            p.onPick({ id: r.id, kind: r.kind, name: r.name });
          }}
          onMouseEnter={() => p.onHover(i)}
          className={cn(ROW, active ? "bg-surface-2 text-ink" : "text-ink-2 hover:bg-surface-2")}
        >
          <ReferenceIcon kind={r.kind} className="size-4 shrink-0 text-ink-3" />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-ui">{r.name}</span>
            {meta && <span className="block truncate text-micro text-ink-3">{meta}</span>}
          </span>
          {chosen && <span className="shrink-0 rounded-xs bg-accent-soft px-1.5 py-0.5 text-micro text-accent-ink">{t("已引用")}</span>}
        </div>
        {r.kind === "folder" && (
          <button
            type="button"
            aria-label={t("进入目录 {name}", { name: r.name })}
            title={t("进入目录")}
            onMouseDown={(e) => {
              e.preventDefault();
              p.onEnter({ id: r.id, name: r.name });
            }}
            className="flex size-7 shrink-0 items-center justify-center rounded-sm text-ink-3 outline-none hover:bg-hover hover:text-ink focus-visible:shadow-focus"
          >
            <ChevronRight className="size-4" />
          </button>
        )}
      </li>
    );
  };
  const itemMeta = (it: PickerItem) =>
    [REFERENCE_KIND_LABEL[it.kind], it.kind === "folder" ? "" : formatBytes(it.size), formatDay(it.updatedAt), it.description].filter(Boolean).join(" · ");
  return (
    <div className="flex max-h-[min(420px,60vh)] flex-col overflow-hidden rounded-xl border border-border-strong bg-surface shadow-pop" style={p.maxHeight ? { maxHeight: p.maxHeight } : undefined} data-reference-picker>
      {p.inline ? (
        <div className="flex items-center gap-2 border-b border-divider px-3 py-2 text-caption text-ink-3">
          <span className="font-medium text-ink-2">{t("引用资产")}</span>
          <span className="min-w-0 truncate">{p.query ? t("搜索「{q}」", { q: p.query }) : t("继续输入名字搜索")}</span>
        </div>
      ) : (
        <div className="flex items-center gap-2 border-b border-divider px-3 py-2">
          <Search className="size-4 shrink-0 text-ink-3" aria-hidden />
          <input
            ref={p.searchRef}
            autoFocus
            role="combobox"
            aria-expanded
            aria-controls={listId}
            aria-activedescendant={`${listId}-${p.activeIndex}`}
            aria-label={t("搜索资产")}
            placeholder={t("搜索资产：页面、文件、消息、目录")}
            value={p.query}
            onChange={(e) => p.onQuery(e.target.value)}
            onKeyDown={p.onKey}
            className="min-w-0 flex-1 bg-transparent text-ui text-ink outline-none placeholder:text-ink-4"
          />
        </div>
      )}
      <div className="flex flex-wrap items-center gap-1 px-2 pt-2" role="group" aria-label={t("按类型筛选")}>
        {REFERENCE_FILTERS.map((f) => (
          <button
            key={f.value}
            type="button"
            aria-pressed={p.filter === f.value}
            onMouseDown={(e) => {
              e.preventDefault();
              p.onFilter(f.value);
            }}
            className={cn(
              "h-6 rounded-full px-2.5 text-caption outline-none focus-visible:shadow-focus",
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
            className="flex size-6 shrink-0 items-center justify-center rounded-sm outline-none hover:bg-hover hover:text-ink focus-visible:shadow-focus"
          >
            <ChevronLeft className="size-4" />
          </button>
          <span className="min-w-0 truncate">{[t("资产库"), ...p.trail.map((f) => f.name)].join(" / ")}</span>
        </div>
      )}
      <ul id={listId} role="listbox" aria-label={t("可以引用的资产")} className="m-0 min-h-0 flex-1 list-none overflow-y-auto p-1.5">
        {showRecent && <li className="px-2.5 pt-1 pb-0.5 text-micro font-medium text-ink-3">{t("最近使用")}</li>}
        {recent.map((r, i) => row(r, i, REFERENCE_KIND_LABEL[r.kind], "recent"))}
        {showRecent && <li className="px-2.5 pt-2 pb-0.5 text-micro font-medium text-ink-3">{t("资产库")}</li>}
        {p.items.map((it, i) => row(it, recent.length + i, itemMeta(it), "list"))}
        {p.status === "loading" && (
          <li className="flex items-center justify-center py-4">
            <Spinner />
          </li>
        )}
        {p.status === "error" && <li className="px-2.5 py-3 text-caption text-err-fg">{p.error || t("加载失败，请稍后重试")}</li>}
        {p.status === "ready" && !p.items.length && !recent.length && (
          <li className="px-2.5 py-4 text-center text-caption text-ink-3">{p.query.trim() ? t("没有找到能引用的内容，换个关键词试试") : t("没有找到能引用的内容")}</li>
        )}
        {p.hasMore && p.status === "ready" && (
          <li>
            <button
              type="button"
              disabled={p.loadingMore}
              onMouseDown={(e) => {
                e.preventDefault();
                p.onMore();
              }}
              className="w-full rounded-md px-2.5 py-1.5 text-caption text-accent-ink outline-none hover:bg-surface-2 disabled:text-ink-4"
            >
              {p.loadingMore ? t("加载中…") : t("加载更多")}
            </button>
          </li>
        )}
      </ul>
      <p className="m-0 border-t border-divider px-3 py-1.5 text-micro text-ink-3">{t("↑↓ 选择 · Enter 引用 · → 进入目录 · Esc 关闭")}</p>
    </div>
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
    setStatus("loading");
    const timer = setTimeout(
      () => {
        api<Page>(pickerPath({ q: query, filter, folderId: searching ? null : folderId }))
          .then((r) => {
            if (gen.current !== g) return;
            setPage({ items: r.items, nextCursor: r.nextCursor });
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
    if (!page.nextCursor || loadingMore) return;
    setLoadingMore(true);
    const g = gen.current;
    api<Page>(pickerPath({ q: query, filter, folderId: searching ? null : folderId, cursor: page.nextCursor }))
      .then((r) => {
        if (gen.current !== g) return;
        setPage((cur) => {
          const seen = new Set(cur.items.map((i) => i.id));
          return { items: [...cur.items, ...r.items.filter((i) => !seen.has(i.id))], nextCursor: r.nextCursor };
        });
      })
      .catch(() => undefined)
      .finally(() => setLoadingMore(false));
  }, [page.nextCursor, loadingMore, query, filter, folderId, searching]);

  const showRecent = !query.trim() && !trail.length && filter === "all" ? recent : [];
  const listItems = useMemo(() => withoutRecent(page.items, showRecent), [page.items, showRecent]);
  const options = useMemo<{ id: string; kind: ReferenceKind; name: string }[]>(() => [...showRecent, ...listItems], [showRecent, listItems]);
  const current = options[active];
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
        if (!options.length) return false;
        setActive((i) => (i + 1) % options.length);
        return true;
      case "up":
        if (!options.length) return false;
        setActive((i) => (i - 1 + options.length) % options.length);
        return true;
      case "pick":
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
