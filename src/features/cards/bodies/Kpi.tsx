import { ArrowDownRight, ArrowUpRight, Minus } from "lucide-react";
import type { BodyProps } from "./props";
import { formatChange, formatNumber } from "../format";
import { cn } from "@/lib/utils";
import { t } from "@/lib/i18n";

const norm = (s: string) => s.replace(/[\s（）()]/g, "").toLowerCase();
/**
 * 只有一项、标签就是卡片标题（或标题「花费 · Meta」的第一段）时不再重复写标签（乔布斯评审 P2-2：「花费 · Meta」下面 KPI 又写「花费」）；
 * 标签仍给读屏。
 */
export function kpiLabelRedundant(items: readonly { label: string }[], title: string | undefined): boolean {
  if (items.length !== 1 || !title) return false;
  const label = norm(items[0].label);
  return !!label && (norm(title) === label || norm(title.split(/\s*[·・|｜]\s*/)[0] ?? "") === label);
}

/** 指标卡：1–6 项，有对比时算变化率并按 goodWhen 着色（颜色之外带箭头，不只靠颜色；没取全的不算涨跌）。降级时显示成「标签：值」列表。 */
export function KpiBody({ card, degraded }: BodyProps<"kpi">) {
  const items = card.data.items;
  const quiet = kpiLabelRedundant(items, card.title);
  if (degraded)
    return (
      <dl className="m-0 grid grid-cols-[minmax(0,max-content)_minmax(0,1fr)] gap-x-4 gap-y-1 text-ui">
        {items.map((i, k) => (
          <div key={k} className="contents">
            <dt className="break-words text-ink-3">{i.label}</dt>
            <dd className="m-0 break-words text-ink tabular-nums">
              {formatNumber(i.value, i.unit)}
              {i.compare && <span className="text-ink-3">{t("（{label} {value}）", { label: i.compare.label, value: formatNumber(i.compare.value, i.unit) })}</span>}
            </dd>
          </div>
        ))}
      </dl>
    );
  return (
    <ul className="m-0 grid list-none grid-cols-[repeat(auto-fit,minmax(132px,1fr))] gap-2 p-0">
      {items.map((i, k) => {
        // 没取全的数（服务端核对时标的 incomplete）：不算涨跌、不给方向箭头，写中性提示（真实复测 r14 P1-8：订单数没取全，卡上照样是红色 -6.7%）
        const change = i.compare && !i.incomplete && i.value !== null && i.compare.value ? (i.value - i.compare.value) / Math.abs(i.compare.value) : null;
        const good = change === null || change === 0 || !i.goodWhen ? null : (change > 0) === (i.goodWhen === "up");
        const Icon = change === null || change === 0 ? Minus : change > 0 ? ArrowUpRight : ArrowDownRight;
        return (
          <li key={k} className="flex min-w-0 flex-col gap-1 rounded-md bg-surface-2 px-3 py-2.5">
            <span data-kpi-label className={quiet ? "sr-only" : "break-words text-caption text-ink-3"}>{i.label}</span>
            <span className="break-all text-title-sm font-semibold text-ink tabular-nums">{formatNumber(i.value, i.unit)}</span>
            {i.compare && (
              <span className="flex flex-wrap items-center gap-x-1 text-caption text-ink-3">
                {i.incomplete && <span data-kpi-partial className="text-ink-3">{t("没取全，不比涨跌")}</span>}
                {change !== null && (
                  <span className={cn("inline-flex items-center gap-0.5 font-medium tabular-nums", good === true ? "text-ok-fg" : good === false ? "text-err-fg" : "text-ink-2")}>
                    <Icon aria-hidden className="size-3.5" />
                    {formatChange(change)}
                  </span>
                )}
                <span className="break-words">{t("对比{label} {value}", { label: i.compare.label, value: formatNumber(i.compare.value, i.unit) })}</span>
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}
