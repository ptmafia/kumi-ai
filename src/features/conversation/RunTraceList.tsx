import { formatDuration } from "@/lib/format";
import { cn } from "@/lib/utils";
import { t } from "@/lib/i18n";

/** GET /runs/:id/spans 的一条记录 */
export type TraceSpan = {
  id: string;
  parentId: string | null;
  name: string;
  attributes: Record<string, unknown>;
  startedAt: number;
  endedAt: number;
  status: string;
  error: string | null;
};

type Row = { span: TraceSpan; level: number };

/** 按 parentId 排成树、再按开始时间展平成带层级的行。找不到父的当根。 */
export function flattenSpans(spans: TraceSpan[]): Row[] {
  const byParent = new Map<string | null, TraceSpan[]>();
  const ids = new Set(spans.map((s) => s.id));
  for (const s of spans) {
    const key = s.parentId && ids.has(s.parentId) ? s.parentId : null;
    const list = byParent.get(key) ?? [];
    list.push(s);
    byParent.set(key, list);
  }
  const out: Row[] = [];
  const walk = (parent: string | null, level: number) => {
    for (const s of (byParent.get(parent) ?? []).sort((a, b) => a.startedAt - b.startedAt)) {
      out.push({ span: s, level });
      walk(s.id, level + 1);
    }
  };
  walk(null, 1);
  return out;
}

const summarize = (attrs: Record<string, unknown>) =>
  Object.entries(attrs)
    .filter(([k]) => !["events"].includes(k))
    .slice(0, 4)
    .map(([k, v]) => `${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`)
    .join(" · ");

/** 运行追踪列表（spec Phase 7）：studio.run 根 span 与挂在其下的 harness 钩子 span。 */
export function RunTraceList({ spans }: { spans: TraceSpan[] }) {
  const rows = flattenSpans(spans);
  if (!rows.length) return <p className="m-0 text-caption text-ink-3">{t("没有追踪记录。")}</p>;
  return (
    <ul role="tree" className="flex flex-col gap-1 font-sans text-caption">
      {rows.map(({ span, level }) => (
        <li key={span.id} role="treeitem" aria-level={level} className="flex items-baseline gap-2" style={{ paddingLeft: `${(level - 1) * 16}px` }}>
          {/* 等宽只给标识符（span 名）；时长、说明里可能有日文，用正文字体 + 等宽数字（日文评审 #11） */}
          <span className={cn("shrink-0 font-mono", span.status === "error" ? "text-err-fg" : "text-ink")}>{span.name}</span>
          <span className="shrink-0 tabular-nums text-ink-3">{formatDuration(Math.max(0, span.endedAt - span.startedAt))}</span>
          <span className="min-w-0 truncate text-ink-3">{summarize(span.attributes)}</span>
          {span.error && <span className="min-w-0 truncate text-err-fg">{span.error}</span>}
        </li>
      ))}
    </ul>
  );
}

