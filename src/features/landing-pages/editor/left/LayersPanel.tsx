import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { Box, ChevronDown, ChevronRight, Image, LayoutTemplate, Link2, MousePointerClick, Puzzle, Shapes, Type, Video } from "lucide-react";
import type { DropPosition, LayerItem } from "@ptengine/lp-editor";
import { Input } from "@/components/ui/input";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { EditorSession } from "../editorHost";
import { listLpComponents } from "../../api";
import { FORM_COMPONENT_ID } from "../kumiFormComponent";

/** 库组件壳：ptId → 组件 id（图层里显示组件的名字，而不是统一的「组件」） */
function libShellsOf(source: string): Map<string, string> {
  const doc = new DOMParser().parseFromString(source, "text/html");
  return new Map(Array.from(doc.querySelectorAll('[data-pt-component="lib"][data-pt-id]')).map((el) => [el.getAttribute("data-pt-id")!, el.getAttribute("data-pt-component-id") ?? ""]));
}

/** 图层上的 A/B 测试标记：顶层区块 id → 标记（「B 改了」「B 新增」；原版里「B 有另一版」）；removed：版本 B 里删掉的块（列在末尾，原版照常显示） */
export type LayerAbMarks = { byId: ReadonlyMap<string, string>; removed: readonly { id: string; name: string }[] };

const KIND_ICON: Record<string, typeof Box> = { section: LayoutTemplate, container: Box, text: Type, button: MousePointerClick, link: Link2, image: Image, video: Video, shape: Shapes, component: Puzzle };

/** 拖到一行的上 1/4 = 放在前面，下 1/4 = 放在后面，中间 = 放进去（只有容器 / 区块能放进去，判据以 canMove 为准） */
export function dropPositionAt(offsetY: number, height: number, container: boolean): DropPosition {
  const r = height > 0 ? offsetY / height : 0.5;
  if (!container) return r < 0.5 ? "before" : "after";
  return r < 0.25 ? "before" : r > 0.75 ? "after" : "inside";
}

/**
 * 图层（静态稿 06 左栏）：以区块为根的树（合成层不出现、内置组件是叶子）。点一行选中并把画布转过去；⇧ 点多选；
 * 双击或 F2 改名（写 data-pt-name）；拖动排序 / 移进容器（落点合法性以编辑器 canMove 为准，不合法不落）；悬停在画布上描边。
 */
export function LayersPanel({ session, locked, componentsKey, abMarks }: { session: EditorSession; locked: boolean; componentsKey: number; abMarks?: LayerAbMarks }) {
  const { handle } = session;
  const tick = useSyncExternalStore(session.tick.subscribe, session.tick.get);
  const [names, setNames] = useState<Map<string, string>>(new Map());
  useEffect(() => {
    let alive = true;
    listLpComponents().then(
      (r) => alive && setNames(new Map(r.components.map((c) => [c.id, c.name]))),
      () => {},
    );
    return () => {
      alive = false;
    };
  }, [componentsKey]);
  const shells = useMemo(() => libShellsOf(handle.getHtml()), [handle, tick]); // eslint-disable-line react-hooks/exhaustive-deps
  const labelOf = (item: LayerItem) => {
    if (item.name || item.kind !== "component") return item.label;
    const cid = shells.get(item.ptId);
    if (!cid) return item.label;
    return cid === FORM_COMPONENT_ID ? t("Kumi 表单") : t("组件 · {name}", { name: names.get(cid) ?? t("找不到的组件") });
  };
  const hover = useSyncExternalStore(session.hover.subscribe, session.hover.get);
  const items = handle.layerItems();
  const selected = new Set(handle.selectedIds());
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [renaming, setRenaming] = useState<string | null>(null);
  const [drag, setDrag] = useState<{ ids: string[]; over: string | null; pos: DropPosition | null; ok: boolean } | null>(null);
  if (!items.length) return <p className="m-0 px-3 py-4 text-caption text-ink-3">{t("页面还是空的：从顶栏插入一个区块。")}</p>;

  const row = (item: LayerItem, depth: number): React.ReactNode => {
    const Icon = KIND_ICON[item.kind] ?? Box;
    const open = !collapsed.has(item.ptId);
    const isSel = selected.has(item.ptId);
    const canNest = item.kind === "section" || item.kind === "container";
    const marker = drag?.over === item.ptId ? drag.pos : null;
    return (
      <li key={item.ptId} role="treeitem" aria-selected={isSel} aria-expanded={item.children.length ? open : undefined}>
        <div
          className={cn(
            "group relative flex h-7 items-center gap-1 rounded-md pr-1 text-caption",
            isSel ? "bg-surface-2 font-medium text-ink" : hover === item.ptId ? "bg-hover text-ink" : "text-ink-2 hover:bg-hover",
            marker === "inside" && (drag?.ok ? "ring-1 ring-ink" : "ring-1 ring-err-fg"),
          )}
          style={{ paddingLeft: 4 + depth * 14 }}
          draggable={!locked && renaming !== item.ptId}
          onDragStart={(e) => {
            const ids = isSel ? [...selected] : [item.ptId];
            setDrag({ ids, over: null, pos: null, ok: false });
            e.dataTransfer.effectAllowed = "move";
            e.dataTransfer.setData("text/plain", ids.join(","));
          }}
          onDragOver={(e) => {
            if (!drag) return;
            const r = e.currentTarget.getBoundingClientRect();
            const pos = dropPositionAt(e.clientY - r.top, r.height, canNest);
            const ok = !drag.ids.includes(item.ptId) && handle.canMove(drag.ids, item.ptId, pos).ok;
            if (ok) e.preventDefault();
            if (drag.over !== item.ptId || drag.pos !== pos || drag.ok !== ok) setDrag({ ...drag, over: item.ptId, pos, ok });
          }}
          onDragLeave={() => drag?.over === item.ptId && setDrag({ ...drag, over: null, pos: null })}
          onDrop={(e) => {
            e.preventDefault();
            if (drag?.ok && drag.pos && drag.over) handle.moveTo(drag.ids, drag.over, drag.pos);
            setDrag(null);
          }}
          onDragEnd={() => setDrag(null)}
          onMouseEnter={() => handle.highlight(item.ptId)}
          onMouseLeave={() => handle.highlight(null)}
          data-lp-layer={item.ptId}
          data-lp-layer-kind={item.kind}
        >
          {marker === "before" && <span aria-hidden className={cn("absolute inset-x-1 top-0 h-0.5 rounded-full", drag?.ok ? "bg-ink" : "bg-err-fg")} />}
          {marker === "after" && <span aria-hidden className={cn("absolute inset-x-1 bottom-0 h-0.5 rounded-full", drag?.ok ? "bg-ink" : "bg-err-fg")} />}
          {item.children.length ? (
            <button
              type="button"
              aria-label={open ? t("收起") : t("展开")}
              className="relative hit-area flex size-4 shrink-0 items-center justify-center rounded-xs text-ink-3 hover:text-ink"
              onClick={() =>
                setCollapsed((s) => {
                  const n = new Set(s);
                  if (n.has(item.ptId)) n.delete(item.ptId);
                  else n.add(item.ptId);
                  return n;
                })
              }
            >
              {open ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
            </button>
          ) : (
            <span className="size-4 shrink-0" />
          )}
          <Icon aria-hidden className="size-3.5 shrink-0 text-ink-3" />
          {renaming === item.ptId ? (
            <Input
              autoFocus
              defaultValue={item.name ?? ""}
              placeholder={labelOf(item)}
              aria-label={t("图层名称")}
              className="h-6 px-1 text-caption"
              onBlur={(e) => {
                handle.rename(item.ptId, e.target.value.trim() || null);
                setRenaming(null);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                if (e.key === "Escape") setRenaming(null);
              }}
              data-lp-layer-rename
            />
          ) : (
            <button
              type="button"
              className="relative hit-area flex min-w-0 flex-1 text-left outline-none focus-visible:underline"
              title={labelOf(item)}
              data-lp-layer-label
              onClick={(e) => {
                if (e.shiftKey || e.metaKey) {
                  const next = new Set(selected);
                  if (next.has(item.ptId)) next.delete(item.ptId);
                  else next.add(item.ptId);
                  handle.selectMany([...next]);
                } else {
                  handle.select(item.ptId);
                  handle.reveal(item.ptId);
                }
              }}
              onDoubleClick={() => !locked && setRenaming(item.ptId)}
              onKeyDown={(e) => e.key === "F2" && !locked && setRenaming(item.ptId)}
            >
              <span className="min-w-0 flex-1 truncate">{labelOf(item)}</span>
              {depth === 0 && abMarks?.byId.get(item.ptId) && (
                <span className="ml-1 max-w-[65%] min-w-0 shrink-0 truncate text-micro font-normal text-accent-ink" title={abMarks.byId.get(item.ptId)} data-lp-layer-ab={item.ptId}>
                  {abMarks.byId.get(item.ptId)}
                </span>
              )}
            </button>
          )}
        </div>
        {item.children.length > 0 && open && (
          <ul role="group" className="m-0 list-none p-0">
            {item.children.map((c) => row(c, depth + 1))}
          </ul>
        )}
      </li>
    );
  };
  return (
    <ul role="tree" aria-label={t("图层")} aria-multiselectable className="m-0 list-none px-1.5 py-2" data-lp-layers onMouseLeave={() => handle.highlight(null)}>
      {items.map((i) => row(i, 0))}
      {abMarks?.removed.map((r) => (
        <li key={`removed-${r.id}`} role="treeitem" aria-selected={false} aria-disabled className="flex h-7 items-center gap-1 rounded-md pr-1 pl-1 text-caption text-ink-4" data-lp-layer-removed={r.id} title={t("版本 B 里删掉了这块；原版照常显示")}>
          <span className="size-4 shrink-0" />
          <LayoutTemplate aria-hidden className="size-3.5 shrink-0" />
          <span className="min-w-0 flex-1 truncate line-through">{r.name}</span>
          <span className="ml-1 shrink-0 text-micro text-accent-ink">{t("B 删掉")}</span>
        </li>
      ))}
    </ul>
  );
}

