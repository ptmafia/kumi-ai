import { useEffect, useId, useRef, useState } from "react";
import { BookmarkCheck, Check, ChevronDown, ChevronRight, CircleHelp, Ellipsis, PauseCircle, PenLine, Plus, Shapes, Sparkles, UserRoundPlus, Zap, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Spinner } from "@/components/ui/spinner";
import { go } from "@/app/useRoute";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { DecisionAction, DecisionItem, DecisionKind, DecisionReceipt } from "../../../shared/decisions.ts";
import { blockerLine, collapsedLine, routeOf, secondsLeft, tx, whenText, type Pending } from "./model";
import { actOn, cancelPending, countdownText, redoReceipt, revertReceipt } from "./store";

const ICON: Record<DecisionKind, LucideIcon> = {
  approval: Check,
  question: CircleHelp,
  rule_action: Zap,
  review: PenLine,
  setup_request: UserRoundPlus,
  learned: Sparkles,
  suggestion: Plus,
  paused: PauseCircle,
  uncertified_metric: BookmarkCheck,
  ontology_change: Shapes,
};

/** 每秒刷新一次（倒计时、等了多久）；不在等的时候不跑 */
function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const h = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(h);
  }, [active]);
  return now;
}

/** 等 5 秒的那一行：一句话 + 撤销 */
export function PendingLine({ p, item }: { p: Pending; item?: DecisionItem }) {
  const now = useNow(true);
  const Icon = item ? ICON[item.kind] : Zap;
  return (
    <div data-decision-pending className="flex min-h-11 items-center gap-2.5 rounded-lg border border-border-soft bg-surface px-3 py-2">
      <Icon aria-hidden className="size-4 shrink-0 text-ink-3" />
      <span className="min-w-0 flex-1 text-ui text-ink-2 tabular-nums">{countdownText(p.label, Math.max(1, secondsLeft(p, now)))}</span>
      <kbd aria-hidden className="hidden font-sans text-caption text-ink-3 md:inline">⌘Z</kbd>
      <Button size="sm" variant="secondary" data-decision-undo className="focus:shadow-focus max-md:h-10" onClick={() => cancelPending(p.key)}>
        {t("decisions::撤销")}
      </Button>
    </div>
  );
}

/**
 * 拍过的那一行：✓ 结果 · 时间 · 撤回 / 恢复原样；恢复原样之后的平台操作给「重新{动作}」（p2）。
 * pending：这一行的恢复原样 / 重新做正在等 5 秒（行内写几秒后 + 撤销）；failed：上一次撤回 / 重新做没成的原因。
 */
export function DoneLine({ r, itemId, busy, pending, failed: error }: { r: DecisionReceipt; itemId: string; busy: boolean; pending?: Pending; failed?: string }) {
  const reverted = r.revertedAt != null;
  const failed = r.result?.state === "failed";
  if (pending) return <PendingLine p={pending} />;
  return (
    <div data-decision-done={reverted ? "reverted" : "done"} className="flex min-h-11 flex-wrap items-center gap-x-2.5 gap-y-1 rounded-lg bg-surface-2 px-3 py-2">
      {/* 手机上「✓ + 文字」占满一行、按钮另起一行（不把文字挤成窄条，勾也不单独占一行） */}
      <span className="flex min-w-0 flex-1 items-start gap-2.5 max-md:basis-full">
        <Check aria-hidden className={cn("mt-0.5 size-4 shrink-0", reverted ? "text-ink-3" : "text-ok-fg")} />
        <span className="min-w-0 flex-1 text-ui text-ink-2">
          {reverted && r.result ? tx(r.result.text) : tx(r.done)}
          {!reverted && r.result && <span className={cn("ml-1.5", failed ? "text-err-fg" : "text-ink-3")}>· {tx(r.result.text)}</span>}
          <span className="ml-1.5 text-caption whitespace-nowrap text-ink-3">· {whenText(r.revertedAt ?? r.at, Date.now())}</span>
        </span>
      </span>
      {r.link && (
        <Button size="sm" variant="link" data-decision-open className="h-auto p-0 max-md:h-10" onClick={() => go(routeOf(r.link!))}>
          {r.link.name === "chat" ? t("decisions::在会话里看") : t("decisions::打开看看")}
        </Button>
      )}
      {r.revertLabel && !reverted && (
        <Button size="sm" variant="secondary" data-decision-revert className="focus:shadow-focus max-md:h-10" disabled={busy} onClick={() => void revertReceipt(itemId, r)}>
          {busy ? <Spinner className="size-3.5" /> : null}
          {tx(r.revertLabel)}
        </Button>
      )}
      {r.redoLabel && reverted && (
        <Button size="sm" variant="secondary" data-decision-redo className="focus:shadow-focus max-md:h-10" disabled={busy} onClick={() => void redoReceipt(itemId, r)}>
          {busy ? <Spinner className="size-3.5" /> : null}
          {tx(r.redoLabel)}
        </Button>
      )}
      {error && (
        <p role="alert" className="m-0 basis-full pl-6.5 text-caption text-err-fg">
          {error}
        </p>
      )}
    </div>
  );
}

/**
 * 一件事（三层）：要定什么 / 卡在哪、等了多久 / Kumi 推荐与理由；主按钮就是推荐的做法。
 * collapsed：有空再看那组默认只给标题 + 一句推荐，点「展开」看全。compact：对话里的卡片（不显示「在会话里看」——就在会话里）。
 */
export function DecisionRow({
  item,
  busy,
  failed,
  collapsed = false,
  compact = false,
  onSettled,
}: {
  item: DecisionItem;
  busy?: string;
  failed?: string;
  collapsed?: boolean;
  compact?: boolean;
  /** 这一件收起了（拍板或开始等 5 秒）：把焦点交给下一件 */
  onSettled?: (id: string) => void;
}) {
  const [open, setOpen] = useState(!collapsed);
  const [asking, setAsking] = useState<DecisionAction | null>(null);
  const [text, setText] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  const titleId = useId();
  const now = useNow(false);
  const Icon = ICON[item.kind];
  useEffect(() => {
    if (asking) input.current?.focus();
  }, [asking]);
  // 收起 / 展开跟着外面变（窄屏只展开最急的一件；拍完一件后下一件成了最急的就展开）
  useEffect(() => setOpen(!collapsed), [collapsed]);
  const ordered = [...item.actions.filter((a) => a.primary), ...item.actions.filter((a) => !a.primary && a.id !== "defer")];
  const defer = item.actions.find((a) => a.id === "defer");
  const click = async (a: DecisionAction, value?: string) => {
    if (a.input && value === undefined) {
      setAsking(a);
      return;
    }
    const gone = await actOn(item, a, value);
    if (gone) {
      setAsking(null);
      setText("");
      onSettled?.(item.id);
    }
  };
  const rec = item.recommendation;
  return (
    <article
      data-decision={item.id}
      data-decision-kind={item.kind}
      aria-labelledby={titleId}
      className={cn("flex flex-col gap-2 rounded-lg border bg-surface px-3.5 py-3", item.hot ? "border-warn-fg/40" : "border-border-soft")}
    >
      <div className="flex min-w-0 items-start gap-2.5">
        <span aria-hidden className={cn("mt-0.5 grid size-6 shrink-0 place-items-center rounded-md", item.urgency === "blocking" ? "bg-warn-bg text-warn-fg" : "bg-info-bg text-info-fg")}>
          <Icon className="size-3.5" />
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <h3 id={titleId} className="m-0 text-ui font-medium break-words text-ink">
            {tx(item.title)}
          </h3>
          {open && (
            <p className="m-0 text-caption break-words text-ink-3">
              {item.hot && <span className="font-medium text-warn-fg">{tx(item.hot)} · </span>}
              {blockerLine(item, now)}
            </p>
          )}
          {!open && <p className="m-0 line-clamp-2 text-caption break-words text-ink-3">{collapsedLine(item, now)}</p>}
        </div>
        {!open ? (
          <Button size="sm" variant="ghost" className="shrink-0" aria-expanded={false} aria-label={t("decisions::展开「{title}」", { title: tx(item.title) })} onClick={() => setOpen(true)}>
            {t("decisions::展开")}
            <ChevronDown />
          </Button>
        ) : (
          (defer || (item.link && !compact)) && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button size="icon-sm" variant="ghost" className="shrink-0 text-ink-3" aria-label={t("decisions::更多")}>
                  <Ellipsis />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {item.link && !compact && <DropdownMenuItem onSelect={() => go(routeOf(item.link!))}>{item.link.name === "chat" ? t("decisions::在会话里看") : t("decisions::打开看看")}</DropdownMenuItem>}
                {defer && <DropdownMenuItem onSelect={() => void click(defer)}>{tx(defer.label)}</DropdownMenuItem>}
              </DropdownMenuContent>
            </DropdownMenu>
          )
        )}
      </div>

      {open && rec && (
        <div data-decision-rec className="ml-8.5 flex flex-col gap-0.5 rounded-md bg-surface-2 px-3 py-2">
          <p className="m-0 text-ui font-medium break-words text-ink">{t("decisions::Kumi 推荐：{text}", { text: tx(rec.text) })}</p>
          <p className="m-0 text-caption break-words text-ink-2">{tx(rec.reason)}</p>
          {rec.source && <p className="m-0 text-micro text-ink-3">{tx(rec.source)}</p>}
        </div>
      )}

      {open && item.reference && (
        <div data-decision-reference className="ml-8.5 flex flex-col gap-0.5 rounded-md border border-dashed border-border-strong px-3 py-2">
          <p className="m-0 text-caption font-medium break-words text-ink-2">{item.reference.source ? t("decisions::参考 · {source}", { source: tx(item.reference.source) }) : t("decisions::参考")}</p>
          <p className="m-0 text-ui break-words text-ink">{tx(item.reference.text)}</p>
          <p className="m-0 text-micro text-ink-3">{t("decisions::只是参考，Kumi 不替你下结论")}</p>
        </div>
      )}

      {open && !asking && (
        <div className="ml-8.5 flex flex-wrap items-center gap-2">
          {ordered.map((a) => (
            <Button
              key={a.id}
              size="sm"
              variant={a.primary ? "primary" : "secondary"}
              data-primary={a.primary ? "" : undefined}
              data-decision-action={a.id}
              className={cn("focus:shadow-focus max-md:h-10", a.primary && "max-md:w-full")}
              disabled={!!busy}
              onClick={() => void click(a)}
            >
              {busy === a.id && <Spinner className="size-3.5" />}
              {tx(a.label)}
            </Button>
          ))}
          {defer && !compact && (
            <Button size="sm" variant="ghost" data-decision-action="defer" className="focus:shadow-focus max-md:h-10" disabled={!!busy} onClick={() => void click(defer)}>
              {tx(defer.label)}
            </Button>
          )}
          {item.link && !compact && !item.actions.some((a) => a.open) && (
            <Button size="sm" variant="link" className="ml-auto max-md:hidden" onClick={() => go(routeOf(item.link!))}>
              {item.link.name === "chat" ? t("decisions::在会话里看") : t("decisions::打开看看")}
              <ChevronRight />
            </Button>
          )}
        </div>
      )}

      {open && asking && (
        <form
          className="ml-8.5 flex flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (asking.input?.required && !text.trim()) return;
            void click(asking, text.trim());
          }}
        >
          <label className="sr-only" htmlFor={`${titleId}-input`}>
            {tx(asking.label)}
          </label>
          <textarea
            id={`${titleId}-input`}
            ref={input}
            rows={2}
            value={text}
            maxLength={2000}
            placeholder={tx(asking.input?.placeholder)}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") setAsking(null);
              // Enter 发送，Shift+Enter 换行（输入法组字时不发）
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                e.currentTarget.form?.requestSubmit();
              }
            }}
            className="w-full resize-y rounded-md border border-border-strong bg-surface px-2.5 py-1.5 text-ui text-ink outline-none placeholder:text-ink-4 focus-visible:shadow-focus"
          />
          {asking.input?.hint && <p className="m-0 text-caption text-ink-3">{tx(asking.input.hint)}</p>}
          <div className="flex items-center gap-2">
            <Button size="sm" type="submit" className="focus:shadow-focus max-md:h-10" disabled={!!busy || (asking.input?.required && !text.trim())}>
              {busy === asking.id && <Spinner className="size-3.5" />}
              {tx(asking.input?.submit ?? asking.label)}
            </Button>
            <Button size="sm" variant="ghost" type="button" onClick={() => setAsking(null)}>
              {t("取消")}
            </Button>
          </div>
        </form>
      )}

      {failed && (
        <p role="alert" className="m-0 ml-8.5 text-caption text-err-fg">
          {failed}
        </p>
      )}
    </article>
  );
}
