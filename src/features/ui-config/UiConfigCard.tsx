import { ArrowUpDown, Minus, Plus } from "lucide-react";
import { cn } from "@/lib/utils";
import { t } from "@/lib/i18n";
import { diffUiConfig, type UiArea, type UiAreaDiff, type UiConfig, type UiConfigCardData, type UiDiffMark } from "../../../shared/ui-config.ts";
import { itemLabel } from "./model";

const MARK_CLASS: Record<UiDiffMark, string> = {
  same: "text-ink-2",
  added: "bg-ok-bg text-ok-fg font-medium",
  moved: "bg-info-bg text-info-fg font-medium",
  removed: "bg-err-bg text-err-fg line-through decoration-err-fg/60",
};
const MARK_ICON = { added: Plus, moved: ArrowUpDown, removed: Minus } as const;
const markName = (m: Exclude<UiDiffMark, "same">) => (m === "added" ? t("ui::新增") : m === "moved" ? t("ui::移动") : t("ui::去掉"));

/** 迷你预览里不能改的那几行（新会话、等你处理、会话列表、工作空间）：灰字，只是让人认出这是侧栏 */
function Fixed({ children }: { children: string }) {
  return <li className="truncate px-2 py-0.5 text-micro text-ink-4">{children}</li>;
}

function Row({ id, mark, labels }: { id: string; mark: UiDiffMark; labels: Record<string, string> }) {
  const Icon = mark === "same" ? null : MARK_ICON[mark];
  return (
    <li data-ui-mark={mark} className={cn("flex min-w-0 items-center gap-1 rounded-xs px-2 py-0.5 text-caption", MARK_CLASS[mark])}>
      {Icon && <Icon aria-hidden className="size-3 shrink-0" />}
      <span className="min-w-0 truncate">{itemLabel(id, labels)}</span>
      {mark !== "same" && <span className="sr-only">{` (${markName(mark)})`}</span>}
    </li>
  );
}

/** 一区的「现在 / 改后」一栏 */
function Pane({ area, side, rows, labels }: { area: UiArea; side: "before" | "after"; rows: UiAreaDiff["before"]; labels: Record<string, string> }) {
  const title =
    area === "home"
      ? side === "before"
        ? t("ui::现在 · 首页的看板")
        : t("ui::改后 · 首页的看板")
      : side === "before"
        ? area === "sidebar"
          ? t("ui::现在 · 侧栏")
          : t("ui::现在 · 首页「今天」")
        : area === "sidebar"
          ? t("ui::改后 · 侧栏")
          : t("ui::改后 · 首页「今天」");
  return (
    <figure data-ui-pane={`${area}-${side}`} className="m-0 flex min-w-0 flex-col gap-1 rounded-md border border-border-soft bg-surface-2 p-2">
      <figcaption className="px-2 text-micro font-medium text-ink-3">{title}</figcaption>
      <ul role="list" className="m-0 flex list-none flex-col gap-0.5 p-0">
        {area === "sidebar" && (
          <>
            <Fixed>{t("新会话")}</Fixed>
            <Fixed>{t("nav::等你处理")}</Fixed>
          </>
        )}
        {rows.map((r) => (
          <Row key={r.id} id={r.id} mark={r.mark} labels={labels} />
        ))}
        {area === "today" && rows.length === 0 && <li className="px-2 py-0.5 text-caption text-ink-3">{t("ui::（不显示「今天」）")}</li>}
        {area === "home" && rows.length === 0 && <li className="px-2 py-0.5 text-caption text-ink-3">{t("ui::（没有看板）")}</li>}
        {area === "sidebar" && (
          <>
            <Fixed>{t("ui::会话…")}</Fixed>
            <Fixed>{t("nav::工作空间")}</Fixed>
          </>
        )}
      </ul>
    </figure>
  );
}

/** 一句说明：改谁的、基于哪一版 */
function scopeLine(d: UiConfigCardData): string {
  if (d.scope === "team") return t("ui::工作空间所有人的默认（确认后是团队默认 v{n}）· 成员自己的改动会保留", { n: d.nextVersion });
  return d.teamVersion ? t("ui::只影响你自己 · 确认后是你的界面 v{n}，基于团队默认 v{team}", { n: d.nextVersion, team: d.teamVersion }) : t("ui::只影响你自己 · 确认后是你的界面 v{n}", { n: d.nextVersion });
}

/**
 * 修改界面的确认卡正文（update_ui_config）：改到的那一区（侧栏 / 首页「今天」）各一组「现在 / 改后」迷你预览，
 * 新增标绿、移动标蓝、去掉标红（色块之外还有图标与读屏文字，不只靠颜色）。窄（<30rem）时上下排。
 */
export function UiConfigCardView({ data }: { data: UiConfigCardData }) {
  const diff = diffUiConfig(data.before, data.after);
  const areas = (["sidebar", "today", "home"] as const).filter((a) => diff[a].changed);
  const marks = new Set(areas.flatMap((a) => [...diff[a].before, ...diff[a].after].map((r) => r.mark)).filter((m) => m !== "same")) as Set<Exclude<UiDiffMark, "same">>;
  return (
    <div data-ui-config-card className="@container/uicard flex min-w-0 flex-col gap-2.5">
      <p className="m-0 text-caption text-ink-3">{scopeLine(data)}</p>
      {areas.map((area) => (
        <div key={area} className="grid min-w-0 grid-cols-1 gap-2 @min-[30rem]/uicard:grid-cols-2">
          <Pane area={area} side="before" rows={diff[area].before} labels={data.labels} />
          <Pane area={area} side="after" rows={diff[area].after} labels={data.labels} />
        </div>
      ))}
      {marks.size > 0 && (
        <ul aria-label={t("ui::图例")} className="m-0 flex list-none flex-wrap gap-x-3 gap-y-1 p-0 text-micro text-ink-3">
          {(["added", "moved", "removed"] as const)
            .filter((m) => marks.has(m))
            .map((m) => {
              const Icon = MARK_ICON[m];
              return (
                <li key={m} className="flex items-center gap-1">
                  <span aria-hidden className={cn("inline-flex size-3.5 items-center justify-center rounded-xs", MARK_CLASS[m])}>
                    <Icon className="size-2.5" />
                  </span>
                  {markName(m)}
                </li>
              );
            })}
        </ul>
      )}
    </div>
  );
}

/** 资产页、「用这份界面」用的同一套对比（两份完整配置） */
export function UiConfigCompare({ before, after, labels, beforeTitle, afterTitle }: { before: UiConfig; after: UiConfig; labels: Record<string, string>; beforeTitle?: string; afterTitle?: string }) {
  const diff = diffUiConfig(before, after);
  const areas = (["sidebar", "today", "home"] as const).filter((a) => diff[a].changed);
  if (!areas.length) return <p className="m-0 text-caption text-ink-3">{t("ui::和现在一样，没有变化")}</p>;
  return (
    <div className="@container/uicard flex min-w-0 flex-col gap-2">
      {(beforeTitle || afterTitle) && (
        <div className="hidden grid-cols-2 gap-2 px-1 text-micro text-ink-3 @min-[30rem]/uicard:grid">
          <span>{beforeTitle}</span>
          <span>{afterTitle}</span>
        </div>
      )}
      {areas.map((area) => (
        <div key={area} className="grid min-w-0 grid-cols-1 gap-2 @min-[30rem]/uicard:grid-cols-2">
          <Pane area={area} side="before" rows={diff[area].before} labels={labels} />
          <Pane area={area} side="after" rows={diff[area].after} labels={labels} />
        </div>
      ))}
    </div>
  );
}
