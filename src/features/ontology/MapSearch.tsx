import { useId, useMemo, useState, type KeyboardEvent } from "react";
import { SearchInput } from "@/components/SearchInput";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { searchMap, type MapData, type MapHit } from "./mapModel";

/**
 * 业务地图的搜索框（画布左上的工具栏里）：输入就列出命中的类型和指标（最多 8 条），↑ ↓ 选、Enter 定位、Esc 收起；
 * 点一条或回车后清空输入，交给地图居中并高亮（命中指标时选中它所在的类型，侧栏滚到这个指标）。
 */
export function MapSearch({ data, onPick, className }: { data: Pick<MapData, "nodes" | "metrics">; onPick: (hit: MapHit) => void; className?: string }) {
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);
  const [open, setOpen] = useState(false);
  const hits = useMemo(() => searchMap(data, q), [data, q]);
  const list = useId();
  const shown = open && q.trim().length > 0;
  const pick = (h: MapHit) => {
    onPick(h);
    setQ("");
    setOpen(false);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      setOpen(true);
      if (hits.length) setActive((a) => (a + (e.key === "ArrowDown" ? 1 : hits.length - 1)) % hits.length);
    } else if (e.key === "Enter" && hits[active]) {
      e.preventDefault();
      pick(hits[active]);
    } else if (e.key === "Escape") setOpen(false);
  };
  return (
    <div className={cn("relative", className)} data-ontology-map-search onBlur={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setOpen(false)}>
      <SearchInput
        value={q}
        onChange={(v) => {
          setQ(v);
          setActive(0);
          setOpen(true);
        }}
        placeholder={t("搜索类型或指标")}
        role="combobox"
        aria-expanded={shown}
        aria-controls={list}
        aria-autocomplete="list"
        aria-activedescendant={shown && hits[active] ? `${list}-${active}` : undefined}
        onKeyDown={onKey}
      />
      {shown && (
        <ul id={list} role="listbox" aria-label={t("搜索结果")} className="absolute top-full left-0 z-30 mt-1 max-h-80 w-full min-w-64 overflow-y-auto rounded-md border border-border-soft bg-surface p-1 shadow-pop">
          {hits.length === 0 ? (
            <li className="px-2 py-1.5 text-caption text-ink-3">{t("没有找到")}</li>
          ) : (
            hits.map((h, i) => (
              <li
                key={`${h.kind}:${h.metric ?? h.node}`}
                id={`${list}-${i}`}
                role="option"
                aria-selected={i === active}
                data-ontology-map-search-hit={h.metric ?? h.node}
                className={cn("flex cursor-pointer flex-col rounded-xs px-2 py-1.5", i === active && "bg-hover")}
                onPointerDown={(e) => e.preventDefault()}
                onPointerEnter={() => setActive(i)}
                onClick={() => pick(h)}
              >
                <span data-user-content className="truncate text-ui text-ink">
                  {h.label}
                </span>
                <span className="truncate text-caption text-ink-3">
                  {h.kind === "type" ? t("对象类型") : <span data-user-content>{t("指标 · {types}", { types: h.sub ?? "" })}</span>}
                </span>
              </li>
            ))
          )}
        </ul>
      )}
    </div>
  );
}
