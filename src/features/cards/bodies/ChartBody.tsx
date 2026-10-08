import { useState } from "react";
import type { TableColumn } from "../../../../shared/cards/types";
import type { BodyProps } from "./props";
import { Chart } from "../charts/Chart";
import { TableBody } from "./Table";
import { Segmented } from "@/components/ui/segmented";
import { t } from "@/lib/i18n";

/**
 * 图表卡：可以切到「表格」看全部数值（有几种系列色对白底不足 3:1，表格是读不清颜色时的替代）。
 * 降级（数字没对上出处）时不画图，只给表格。
 */
export function ChartBody(p: BodyProps<"chart">) {
  const { card, degraded } = p;
  const [view, setView] = useState<"chart" | "table">("chart");
  const d = card.data;
  const columns: TableColumn[] = [
    { key: d.x.key, label: d.x.label, type: d.x.type === "time" ? "date" : "text", priority: 1 },
    ...d.series.map((s) => ({ key: s.key, label: s.label, type: d.unit === "percent" ? ("percent" as const) : d.unit?.startsWith("currency:") ? ("currency" as const) : ("number" as const), unit: d.unit })),
  ];
  const table = <TableBody {...(p as unknown as BodyProps<"table">)} readOnly card={{ ...card, type: "table", data: { columns, rows: d.rows, select: "none" } } as never} columnsOverride={columns} />;
  if (degraded) return table;
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex justify-end">
        <Segmented
          aria-label={t("显示方式")}
          value={view}
          onChange={setView}
          options={[
            { value: "chart", label: t("view::图表") },
            { value: "table", label: t("view::表格") },
          ]}
        />
      </div>
      {view === "chart" ? <Chart data={d} title={card.title} /> : table}
    </div>
  );
}
