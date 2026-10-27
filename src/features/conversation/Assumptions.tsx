import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { Button } from "@/components/ui/button";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { Spinner } from "@/components/ui/spinner";
import { api } from "@/api";
import type { TrustObject } from "../../../shared/ontology/trust.ts";
import { withAlternatives, type AssumptionView } from "./assumptionView";

/** 同名的其他几件（GET /ontology/same-name；只读、服务端限时）。取不到就是空列表 */
const sameName = (l: NonNullable<AssumptionView["lazy"]>) =>
  api<{ alternatives: TrustObject[] }>(`/ontology/same-name/${encodeURIComponent(l.type)}?${new URLSearchParams({ title: l.title, oid: l.oid })}`, { timeoutMs: 15_000 }).then(
    (r) => r.alternatives ?? [],
    () => [] as TrustObject[],
  );

/**
 * 回答里的「我替你做了这些选择」（feat/trust-explain，静态稿 kumi-mockups/trust-explain.html）：列出 Kumi 替用户做的选择——
 * 口径、时间范围、认成了哪件——每条写半句来源。能改时（最后一轮、运行结束、能发消息）每条带「改」：就地展开选项，
 * 「按这个重算」替用户发一句普通消息（走现有的发送流程，不新增工具）。窄于 28rem 时来源半句只给读屏与悬停。
 */
export function Assumptions({ items, onAsk }: { items: AssumptionView[]; onAsk?: (text: string) => void }) {
  const [editing, setEditing] = useState<string | null>(null);
  // 点「改」后取到同名几件的那几条（按 key）
  const [loaded, setLoaded] = useState<Record<string, AssumptionView>>({});
  const toggles = useRef(new Map<string, HTMLButtonElement | null>());
  const close = (key: string) => {
    setEditing(null);
    toggles.current.get(key)?.focus();
  };
  return (
    <section aria-label={t("我替你做了这些选择")} data-assumptions className="@container/assume rounded-lg border border-border-soft bg-surface px-3 py-2.5">
      <div className="mb-1.5 flex items-center justify-between gap-2 text-caption text-ink-3">
        <h3 className="m-0 text-caption font-semibold text-ink-2">{t("我替你做了这些选择")}</h3>
        {onAsk && <span className="hidden text-right @md/assume:inline">{t("不对就改，我按新的重算")}</span>}
      </div>
      <ul className="m-0 flex list-none flex-col gap-1 p-0">
        {items.map((given) => {
          const a = loaded[given.key] ?? given;
          const open = editing === a.key;
          const canEdit = !!onAsk && (a.options.some((o) => !o.current) || !!a.lazy);
          return (
            <li key={a.key} data-assumption className="min-w-0">
              <div className="flex items-baseline gap-2 text-ui text-ink-2">
                <span className="w-20 shrink-0 text-caption text-ink-3 @md/assume:w-24">{a.label}</span>
                <span className="min-w-0 flex-1 break-words" title={a.why}>
                  {a.plain ? <span className="text-ink">{a.value}</span> : <b className="font-semibold text-ink">{a.value}</b>}
                  {a.extra}
                  {a.keepWhy ? (
                    // 结论的一部分（排除了哪些）：窄处单独占一行、不截断；宽处接在值后面
                    <span data-assumption-why className="block text-caption text-ink-3 @md/assume:inline @md/assume:text-ui @md/assume:text-ink-4">
                      <span className="hidden @md/assume:inline"> · </span>
                      {a.why}
                    </span>
                  ) : (
                    <span className="sr-only @md/assume:not-sr-only @md/assume:text-ink-4"> · {a.why}</span>
                  )}
                </span>
                {canEdit && (
                  <button
                    type="button"
                    ref={(el) => {
                      toggles.current.set(a.key, el);
                    }}
                    aria-expanded={open}
                    aria-label={open ? t("收起「{label}」的选项", { label: a.label }) : t("改「{label}」", { label: a.label })}
                    onClick={() => (open ? close(a.key) : setEditing(a.key))}
                    className="relative hit-area shrink-0 rounded-xs px-0.5 text-caption text-accent-ink outline-none hover:underline focus-visible:shadow-focus"
                  >
                    {open ? t("收起") : t("改")}
                  </button>
                )}
              </div>
              {open && onAsk && (
                <EditChoice
                  key={a.lazy ? "lazy" : "ready"}
                  item={a}
                  onLoaded={(v) => setLoaded((x) => ({ ...x, [a.key]: v }))}
                  onCancel={() => close(a.key)}
                  onSend={(text) => {
                    setEditing(null);
                    onAsk(text);
                  }}
                />
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** 就地展开的选项：单选（方向键在选项间移动），「按这个重算」发一句话；当前这个不能发 */
function EditChoice({ item, onCancel, onSend, onLoaded }: { item: AssumptionView; onCancel: () => void; onSend: (text: string) => void; onLoaded: (v: AssumptionView) => void }) {
  const qid = useId();
  // 按记录认出、这一轮没有同名几件：展开时再去取（加载中一行字；取不到就只留现有的选项）
  const [loading, setLoading] = useState(!!item.lazy);
  useEffect(() => {
    if (!item.lazy) return;
    let live = true;
    void sameName(item.lazy).then((alts) => {
      if (!live) return;
      setLoading(false);
      onLoaded(withAlternatives(item, alts));
    });
    return () => {
      live = false;
    };
    // 只在展开时取一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [sel, setSel] = useState(item.options.find((o) => o.current)?.id ?? item.options[0]?.id);
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const picked = item.options.find((o) => o.id === sel);
  const move = (e: KeyboardEvent, i: number) => {
    const d = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!d) {
      if (e.key === "Escape") onCancel();
      return;
    }
    e.preventDefault();
    const n = (i + d + item.options.length) % item.options.length;
    setSel(item.options[n].id);
    refs.current[n]?.focus();
  };
  return (
    <div data-assumption-edit className="mt-2 rounded-md border border-dashed border-border-strong bg-canvas px-3 py-2.5" onKeyDown={(e) => e.key === "Escape" && onCancel()}>
      <p id={qid} className="m-0 mb-1.5 text-caption text-ink-3">
        {item.question}
      </p>
      {loading && (
        <p role="status" className="m-0 mb-1.5 flex items-center gap-1.5 text-caption text-ink-3">
          <Spinner aria-hidden />
          {t("正在找同名的其他几件…")}
        </p>
      )}
      <div role="radiogroup" aria-labelledby={qid} className="flex flex-wrap gap-1.5">
        {item.options.map((o, i) => {
          const on = o.id === sel;
          return (
            <button
              key={o.id}
              ref={(el) => {
                refs.current[i] = el;
              }}
              type="button"
              role="radio"
              aria-checked={on}
              tabIndex={on ? 0 : -1}
              autoFocus={on}
              onClick={() => setSel(o.id)}
              onKeyDown={(e) => move(e, i)}
              className={cn(
                "relative hit-area max-w-full rounded-full border px-3 py-0.5 text-left text-ui break-words outline-none transition-colors duration-fast ease-standard focus-visible:shadow-focus",
                on ? "border-accent-ink bg-accent-soft text-accent-ink" : "border-border-strong bg-surface text-ink-2 hover:bg-hover",
              )}
            >
              {o.label}
            </button>
          );
        })}
      </div>
      <div className="mt-2 flex flex-wrap items-center justify-end gap-2">
        {picked?.current && <span className="mr-auto text-caption text-ink-3">{t("选一个别的再重算")}</span>}
        <Button variant="secondary" size="sm" onClick={onCancel}>
          {t("取消")}
        </Button>
        <Button variant="primary" size="sm" disabled={!picked?.message} onClick={() => picked?.message && onSend(picked.message)}>
          {t("按这个重算")}
        </Button>
      </div>
    </div>
  );
}
