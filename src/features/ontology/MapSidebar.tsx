import { useEffect, useRef, type KeyboardEvent } from "react";
import { ChevronRight, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { joinList, t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { MapData, MapEdge, MapMetric, MapNode } from "./mapModel";

/**
 * 业务地图的右侧栏（宽 360，浮在画布右边；窗口窄于 1024 时不用它，改用现有的抽屉）：
 * 点一个类型——一句话说明、关系（整句，点了打开关系抽屉）、指标列表（名字 + 一句话公式，点了打开指标抽屉）、
 * 和别的类型一起算的指标；点一个跨类型指标——公式、用到哪些类型。底部「查看详情」打开类型 / 指标抽屉。
 * 指向一个指标时地图上亮它用到的类型（onHoverMetric）。Esc 关闭，焦点回到地图上的节点。
 */
export function MapSidebar({
  node,
  data,
  edges,
  label,
  focusOnOpen,
  highlight,
  onClose,
  onDetails,
  onMetric,
  onEdge,
  onHoverMetric,
}: {
  node: MapNode;
  data: MapData;
  edges: MapEdge[];
  label: (id: string) => string;
  /** 键盘打开时把焦点放进侧栏 */
  focusOnOpen: boolean;
  /** 搜索命中的指标：滚到它、高亮 */
  highlight: string | null;
  onClose: () => void;
  onDetails: () => void;
  onMetric: (name: string) => void;
  onEdge: (id: string) => void;
  onHoverMetric: (m: MapMetric | null) => void;
}) {
  const head = useRef<HTMLHeadingElement>(null);
  const box = useRef<HTMLElement>(null);
  useEffect(() => {
    if (focusOnOpen) head.current?.focus();
  }, [node.id, focusOnOpen]);
  useEffect(() => {
    if (!highlight) return;
    box.current?.querySelector(`[data-ontology-map-sidebar-metric="${CSS.escape(highlight)}"]`)?.scrollIntoView({ block: "nearest" });
  }, [highlight, node.id]);
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      onClose();
    }
  };
  const metricRow = (m: MapMetric) => (
    <li key={m.name} data-ontology-map-sidebar-metric={m.name} className={cn("rounded-md", highlight === m.name && "bg-accent-soft")} onPointerEnter={() => onHoverMetric(m)} onPointerLeave={() => onHoverMetric(null)}>
      <button type="button" className="flex w-full flex-col gap-0.5 rounded-md px-2 py-1.5 text-left outline-none hover:bg-hover focus-visible:shadow-focus" onFocus={() => onHoverMetric(m)} onBlur={() => onHoverMetric(null)} onClick={() => onMetric(m.name)}>
        <span className="flex items-center gap-2 text-ui text-ink">
          <span data-user-content className="min-w-0 flex-1 truncate font-medium">
            {m.label}
          </span>
          {m.status && m.status.key !== "live" && <span className={cn("shrink-0 text-caption", m.status.tone === "err" ? "text-err-fg" : m.status.tone === "warn" ? "text-warn-fg" : "text-ink-3")}>{m.status.label}</span>}
        </span>
        <span data-user-content className="text-caption text-ink-3">
          {m.formula}
        </span>
      </button>
    </li>
  );
  const links = edges.filter((e) => e.kind === "link" && (e.from === node.id || e.to === node.id));
  const cross = (node.cross ?? []).map((id) => data.metrics.find((m) => m.id === id)).filter((m): m is MapMetric => !!m);
  const metric = node.kind === "metric" ? data.metrics.find((m) => m.id === node.id) : undefined;
  return (
    <aside
      ref={box}
      data-map-overlay
      data-ontology-map-sidebar={node.id}
      aria-label={t("{name}：详情", { name: node.label })}
      onKeyDown={onKey}
      className="absolute inset-y-0 right-0 z-20 flex w-[360px] max-w-full cursor-auto flex-col border-l border-border-soft bg-surface shadow-pop select-text"
    >
      <div className="flex items-start gap-2 border-b border-divider px-4 pt-3 pb-2.5">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="text-caption text-ink-3">{node.kind === "type" ? t("对象类型") : t("跨类型指标")}</span>
          <h3 ref={head} tabIndex={-1} data-user-content className="m-0 truncate text-heading font-semibold text-ink outline-none">
            {node.label}
          </h3>
        </div>
        <Button size="icon-sm" variant="ghost" aria-label={t("关闭")} title={t("关闭")} onClick={onClose}>
          <X />
        </Button>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-3">
        {node.kind === "type" ? (
          <>
            <p className="m-0 flex flex-col gap-1 text-ui text-ink-2">
              <span className="text-caption text-ink-3">{[node.status?.label ?? node.sub, ...(node.platforms ?? [])].filter(Boolean).join(" · ")}</span>
              {node.sentence && <span data-user-content>{node.sentence}</span>}
              {node.status?.detail && node.status.key !== "live" && node.status.key !== "has_data" && <span className="text-caption text-ink-3">{node.status.detail}</span>}
            </p>
            <section className="flex flex-col gap-1" aria-label={t("关系")}>
              <h4 className="m-0 text-caption font-semibold text-ink-3">{t("关系 {n}", { n: links.length })}</h4>
              {links.length ? (
                <ul className="m-0 flex list-none flex-col p-0">
                  {links.map((e) => (
                    <li key={e.id}>
                      <button type="button" data-user-content className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-ui text-ink-2 outline-none hover:bg-hover focus-visible:shadow-focus" onClick={() => onEdge(e.id)}>
                        <span className="min-w-0 flex-1">{e.title}</span>
                        <ChevronRight aria-hidden className="size-4 shrink-0 text-ink-4" />
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="m-0 text-caption text-ink-4">{t("还没有和别的类型连起来")}</p>
              )}
            </section>
            <section className="flex flex-col gap-1" aria-label={t("指标")}>
              <h4 className="m-0 text-caption font-semibold text-ink-3">{t("指标 {n}", { n: node.metrics?.length ?? 0 })}</h4>
              {node.metrics?.length ? <ul className="m-0 flex list-none flex-col p-0">{node.metrics.map(metricRow)}</ul> : <p className="m-0 text-caption text-ink-4">{t("还没有指标")}</p>}
            </section>
            {cross.length > 0 && (
              <section className="flex flex-col gap-1" aria-label={t("和别的类型一起算的指标")}>
                <h4 className="m-0 text-caption font-semibold text-ink-3">{t("和别的类型一起算的指标 {n}", { n: cross.length })}</h4>
                <ul className="m-0 flex list-none flex-col p-0">{cross.map(metricRow)}</ul>
              </section>
            )}
          </>
        ) : (
          metric && (
            <div className="flex flex-col gap-2 text-ui text-ink-2">
              <span data-user-content>{metric.formula}</span>
              <span className="text-caption text-ink-3">
                <span data-user-content>{t("用到：{types}", { types: joinList(metric.types.map(label)) })}</span>
                {metric.status && metric.status.key !== "live" ? ` · ${metric.status.label}` : ""}
              </span>
              {metric.status?.detail && metric.status.key !== "live" && <span className="text-caption text-ink-3">{metric.status.detail}</span>}
            </div>
          )
        )}
      </div>
      <div className="border-t border-divider px-4 py-2.5">
        <Button size="sm" variant="secondary" onClick={onDetails} data-ontology-map-sidebar-details>
          {t("查看详情")}
        </Button>
      </div>
    </aside>
  );
}
