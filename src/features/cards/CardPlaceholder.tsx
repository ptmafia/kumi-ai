import { Skeleton } from "@/components/ui/skeleton";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { cardSkeleton, type CardSkeleton } from "../../../shared/cards/skeleton";
import { SHORT_COL, columnNeeds, columnWidths, visibleColumns } from "./bodies/Table";
import type { TableColumn } from "../../../shared/cards/types";
import { CHART_HEIGHT } from "./charts/Chart";
import { useWidth } from "./useWidth";

/**
 * 卡片还在生成（show_card 的参数在流式写出来、或已经写完在核对）时的骨架（docs/ui-patterns.md「运行中与等待」，docs/CARDS.md「流式骨架」）：
 * 与 CardView 同一个外壳和同样的行高——标题、副标题、列名、行名、指标名先出来，数字位是静态的灰条（数字要核对通过才显示，
 * 被退回的卡片不会先露出数字再撤回）；底栏写「数字核对后显示」，占住来源那一行的位置。卡片出来后在同一位置换成真的，下面的内容不被推开。
 * 骨架只来自 shared/cards/skeleton.ts（服务端的 card_partial 与这里同一个函数）。读屏：整张 aria-busy，出来后才读卡片。
 */
const BODY_HEIGHT: Record<string, number> = {
  kpi: 112,
  table: 232,
  chart: 264,
  compare: 296,
  checklist: 232,
  timeline: 184,
  diff: 152,
  meta_ad: 420,
  google_ad: 232,
  email: 360,
  channel_post: 320,
};
const DEFAULT_HEIGHT = 200;
/** 还不知道有几行（整行引用、行还没写出来）时先占几行 */
const GUESS_ROWS = 3;
const NUMERIC = new Set(["number", "currency", "percent"]);
const DATA_TYPES = new Set(["table", "chart", "kpi", "diff"]);

export function cardPlaceholderHeight(type: unknown): number {
  return (typeof type === "string" && BODY_HEIGHT[type]) || DEFAULT_HEIGHT;
}

/** 数字位：和一行文字同高的灰条（不动，不读出来） */
function Bar({ className }: { className?: string }) {
  return <span aria-hidden data-skeleton-value className={cn("inline-block h-[0.8em] w-14 max-w-full rounded-xs bg-surface-2 align-middle", className)} />;
}

function TableSkeleton({ sk }: { sk: CardSkeleton }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const columns = (sk.columns ?? []) as TableColumn[];
  const rows: Record<string, string>[] = sk.rows?.length ? sk.rows : Array.from({ length: GUESS_ROWS }, () => ({}));
  const { shown, hidden } = visibleColumns(columns, width, false);
  const widths = columnWidths(shown, rows as never, width - (hidden.length ? 64 : 0));
  // 与表格同一条规则：短的文字列（渠道、状态）不换行
  const short = new Set(columnNeeds(shown, rows as never).flatMap((n, k) => (n <= SHORT_COL && shown[k].type !== "link" && !NUMERIC.has(shown[k].type) ? [shown[k].key] : [])));
  return (
    <div ref={ref} className="flex min-w-0 flex-col gap-2">
      <table className="w-full table-fixed border-collapse text-ui">
        <colgroup>
          {shown.map((c, k) => (
            <col key={c.key} style={{ width: `${widths[k]}%` }} />
          ))}
          {hidden.length > 0 && <col className="w-16" />}
        </colgroup>
        <thead>
          <tr className="border-b border-divider">
            {shown.map((c) => (
              <th key={c.key} scope="col" className={cn("px-2 py-1.5 align-bottom font-medium", NUMERIC.has(c.type) ? "text-right" : "text-left")}>
                <span className="text-caption break-words text-ink-3">{c.label}</span>
              </th>
            ))}
            {hidden.length > 0 && <th scope="col" className="w-16 py-1.5" />}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-b border-divider align-top">
              {shown.map((c) => (
                <td key={c.key} className={cn("px-2 py-1.5 break-words text-ink", NUMERIC.has(c.type) && "text-right", short.has(c.key) && "whitespace-nowrap")}>
                  {r[c.key] ?? <Bar className={NUMERIC.has(c.type) ? "w-12" : "w-3/4"} />}
                </td>
              ))}
              {/* 放不下的列收进「更多」：留出按钮的高度，卡片出来时行高不变 */}
              {hidden.length > 0 && (
                <td className="py-1 text-right">
                  <span aria-hidden className="block h-7" />
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function KpiSkeleton({ sk }: { sk: CardSkeleton }) {
  return (
    <ul className="m-0 grid list-none grid-cols-[repeat(auto-fit,minmax(132px,1fr))] gap-2 p-0">
      {(sk.items ?? []).map((i, k) => (
        <li key={k} className="flex min-w-0 flex-col gap-1 rounded-md bg-surface-2 px-3 py-2.5">
          <span className="break-words text-caption text-ink-3">{i.label || " "}</span>
          <span className="text-title-sm font-semibold">
            <Bar className="w-20 bg-surface" />
          </span>
        </li>
      ))}
    </ul>
  );
}

function ChartSkeleton({ sk }: { sk: CardSkeleton }) {
  const legend = (sk.series ?? []).length >= 2 ? sk.series! : [];
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {/* 「图表 / 表格」切换的位置 */}
      <div className="h-7" />
      <Skeleton className="w-full animate-none" style={{ height: CHART_HEIGHT }} />
      {legend.length > 0 && (
        <ul className="m-0 flex list-none flex-wrap gap-x-3 gap-y-1 p-0">
          {legend.map((s) => (
            <li key={s.key} className="text-caption text-ink-3">
              {s.label}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function DiffSkeleton({ sk }: { sk: CardSkeleton }) {
  return (
    <table className="w-full table-fixed border-collapse text-ui">
      <tbody>
        {(sk.items ?? []).map((r, k) => (
          <tr key={k} className="border-b border-divider align-top last:border-b-0">
            <th scope="row" className="w-1/3 py-1.5 pr-2 text-left font-normal break-words text-ink-3">
              {r.label || " "}
            </th>
            <td className="py-1.5 pr-2">
              <Bar />
            </td>
            <td className="py-1.5">
              <Bar />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Body({ sk, type }: { sk: CardSkeleton | null; type: unknown }) {
  if (sk?.type === "table" && sk.columns?.length) return <TableSkeleton sk={sk} />;
  if (sk?.type === "kpi" && sk.items?.length) return <KpiSkeleton sk={sk} />;
  if (sk?.type === "chart") return <ChartSkeleton sk={sk} />;
  if (sk?.type === "diff" && sk.items?.length) return <DiffSkeleton sk={sk} />;
  return <Skeleton className="w-full animate-none" style={{ height: cardPlaceholderHeight(type) }} />;
}

export function CardPlaceholder({ stepId, args }: { stepId: string; args: Record<string, unknown> }) {
  const sk = cardSkeleton(args);
  const title = sk?.title ?? (typeof args.title === "string" && args.title.trim() ? args.title : t("正在生成卡片…"));
  const type = typeof args.type === "string" ? args.type : "";
  return (
    <section data-step-id={stepId} data-card-placeholder={type} aria-busy="true" aria-label={title} className="flex w-full min-w-0 flex-col rounded-lg border border-border-soft bg-surface">
      <header className="flex items-start gap-2 px-4 pt-3">
        <div data-content className="flex min-w-0 flex-1 flex-col">
          <h3 className={cn("m-0 text-ui font-semibold break-words", sk ? "text-ink" : "text-ink-3")}>{title}</h3>
          {sk?.subtitle && (
            <p data-user-content className="m-0 text-caption break-words text-ink-3">
              {sk.subtitle}
            </p>
          )}
        </div>
      </header>
      <div data-content className="min-w-0 px-4 py-3">
        <Body sk={sk} type={type} />
      </div>
      {/* 数据卡片：占住来源那一行，数字核对通过后整张换成卡片（文案、清单这类没有数字要核对，不写） */}
      {DATA_TYPES.has(type) && (
      <footer className="flex items-center border-t border-divider px-4 py-2.5">
        <p data-card-verifying className="m-0 text-caption text-ink-3">
          {t("数字核对后显示")}
        </p>
      </footer>
      )}
    </section>
  );
}
