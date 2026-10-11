import { ArrowRight } from "lucide-react";
import type { BodyProps } from "./props";
import { formatChange, formatNumber } from "../format";
import { t } from "@/lib/i18n";
import { diffValueText } from "../../../../shared/cards/preview";

/** 数字按界面语言格式化；单选 / 多选属性显示选项名（本体动作的确认卡、评审卡） */
const show = (v: number | string | null, unit?: string, options?: { value: string; label: string }[]) => (typeof v === "number" || v === null ? formatNumber(v, unit) : diffValueText(v, options, t("、")));

/** 变更前后对比（预算、出价、配置）：数字两边都有时附上变化率 */
export function DiffBody({ card }: BodyProps<"diff">) {
  return (
    <table className="w-full table-fixed border-collapse text-ui">
      <thead className="sr-only">
        <tr>
          <th scope="col">{t("项目")}</th>
          <th scope="col">{t("修改前")}</th>
          <th scope="col">{t("修改后")}</th>
        </tr>
      </thead>
      <tbody>
        {card.data.rows.map((r, k) => {
          const change = typeof r.before === "number" && typeof r.after === "number" && r.before !== 0 ? (r.after - r.before) / Math.abs(r.before) : null;
          return (
            <tr key={k} className="border-b border-divider align-top last:border-b-0">
              <th scope="row" className="w-1/3 py-1.5 pr-2 text-left font-normal break-words text-ink-3">
                {r.label}
              </th>
              <td className="py-1.5 pr-2 break-words text-ink-3 tabular-nums line-through decoration-ink-4">{show(r.before, r.unit, r.options)}</td>
              <td className="py-1.5 break-words text-ink tabular-nums">
                <span className="inline-flex flex-wrap items-center gap-1">
                  <ArrowRight aria-hidden className="size-3.5 shrink-0 text-ink-4" />
                  <span className="font-medium">{show(r.after, r.unit, r.options)}</span>
                  {change !== null && <span className="text-caption text-ink-3">{formatChange(change)}</span>}
                </span>
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
