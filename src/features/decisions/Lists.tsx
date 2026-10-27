import { ChevronRight, Inbox } from "lucide-react";
import { useRef } from "react";
import { Button } from "@/components/ui/button";
import { go } from "@/app/useRoute";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { DECISION_KIND_LABEL, type DecisionItem, type DecisionKind } from "../../../shared/decisions.ts";
import { DecisionRow, DoneLine, PendingLine } from "./DecisionRow";
import { deskView, homeLine, tx } from "./model";
import { hiddenIds, receiptPending, refreshDecisions, shownDesk, useDecisions, type DecisionsState } from "./store";

/** 拍板后把焦点交给下一件的主按钮；没有下一件交给页标题（键盘一件件过：Tab、Enter、⌘Z） */
export function focusAfter(root: HTMLElement | null, id: string) {
  if (!root) return;
  requestAnimationFrame(() => {
    const rows = [...root.querySelectorAll<HTMLElement>("[data-decision]")];
    const i = rows.findIndex((r) => r.dataset.decision === id);
    const next = rows.slice(i + 1).find((r) => r.querySelector("[data-primary]")) ?? rows.find((r) => r.dataset.decision !== id && r.querySelector("[data-primary]"));
    const btn = next?.querySelector<HTMLElement>("[data-primary]");
    if (btn) btn.focus();
    else root.querySelector<HTMLElement>("[data-decisions-title]")?.focus();
  });
}

/** 一组里的行：等 5 秒的、刚拍过的、还没定的按原来的顺序 */
/** collapsed："rest" = 只展开第一件还没定的（窄屏：最急的一件展开，其余一句推荐，点开再看） */
export function Rows({ items, s, collapsed, compact, onSettled }: { items: DecisionItem[]; s: DecisionsState; collapsed: boolean | "rest"; compact?: boolean; onSettled: (id: string) => void }) {
  const firstLive = items.find((it) => !s.done[it.id] && !s.pending.some((x) => x.itemId === it.id))?.id;
  return (
    <ul role="list" className="m-0 flex list-none flex-col gap-2 p-0">
      {items.map((it) => {
        const p = s.pending.find((x) => x.itemId === it.id);
        const done = s.done[it.id];
        return (
          <li key={it.id}>
            {p ? <PendingLine p={p} item={it} /> : done ? <DoneLine r={done} itemId={it.id} busy={!!s.busy[it.id]} pending={receiptPending(s, it.id)} failed={s.failed[it.id]} /> : <DecisionRow item={it} busy={s.busy[it.id]} failed={s.failed[it.id]} collapsed={collapsed === "rest" ? it.id !== firstLive : collapsed} compact={compact} onSettled={onSettled} />}
          </li>
        );
      })}
    </ul>
  );
}

/** 这一组里取不到的类：一行说明 + 重试 */
export function GapLines({ kinds }: { kinds: DecisionKind[] }) {
  if (!kinds.length) return null;
  return (
    <ul role="list" className="m-0 flex list-none flex-col gap-1 p-0">
      {kinds.map((k) => (
        <li key={k} data-decision-gap={k} className="flex flex-wrap items-center gap-x-2 rounded-lg border border-dashed border-border-strong px-3 py-2 text-caption text-ink-3">
          {t("decisions::「{kind}」这部分暂时取不到，其余的都已列出", { kind: t(DECISION_KIND_LABEL[k]) })}
          <Button size="sm" variant="link" className="h-auto p-0" onClick={() => void refreshDecisions()}>
            {t("重试")}
          </Button>
        </li>
      ))}
    </ul>
  );
}

/** 对话里的「等你处理」卡（today_brief 的回答下面）：卡着的逐件、不急的一句；读的是同一个仓，在这里拍板页面与侧栏同步 */
export function DecisionsInline() {
  const s = useDecisions(5_000);
  const root = useRef<HTMLDivElement>(null);
  // 在别处（页面、别的卡）早先拍过的不在这张卡上显示；只显示这张卡出现后在这里拍的结果
  const before = useRef<Set<string> | null>(null);
  before.current ??= new Set(Object.keys(s.done));
  if (!s.desk) return null;
  const hidden = hiddenIds(s);
  const v = deskView(shownDesk(s)!);
  const blocking = v.blocking.filter((x) => !before.current!.has(x.id) && (!hidden.has(x.id) || !!s.done[x.id] || s.pending.some((p) => p.itemId === x.id)));
  const later = v.later.filter((x) => !hidden.has(x.id));
  if (!blocking.length && !later.length) return null;
  return (
    <div ref={root} data-decisions-inline className="flex flex-col gap-2 rounded-lg border border-border-soft bg-surface-2 p-2.5">
      <p className="m-0 flex items-center gap-1.5 px-1 text-caption font-medium text-ink-2">
        <Inbox aria-hidden className="size-3.5" />
        {t("decisions::等你处理")}
      </p>
      {blocking.length > 0 && <Rows items={blocking} s={s} collapsed={false} compact onSettled={(id) => focusAfter(root.current, id)} />}
      <p className="m-0 flex flex-wrap items-center gap-x-2 px-1 text-caption text-ink-3">
        {later.length > 0 && <span>{t("decisions::另有 {n} 件不急：{titles}", { n: later.length, titles: later.slice(0, 2).map((x) => tx(x.title)).join(t("decisions::；")) })}</span>}
        <Button size="sm" variant="link" className="h-auto p-0" onClick={() => go({ name: "decisions" })}>
          {t("decisions::全部在「等你处理」")}
          <ChevronRight />
        </Button>
      </p>
    </div>
  );
}

/** 首页「今天」顶部一行：有卡着的写件数与最急的一件；只剩不急的浅色一行；都没有不出现 */
export function DecisionsHomeLine() {
  const s = useDecisions(15_000);
  if (!s.desk) return null;
  const hidden = hiddenIds(s);
  const v = deskView(s.desk, hidden);
  const line = homeLine(s.desk, hidden, s.carry);
  if (line.state === "none") return null;
  if (line.state === "later" || line.state === "partial") {
    // 卡着的某一类取不到、又一件都不知道：写明有一部分取不到，不说成「只剩不急的」
    const partial = line.state === "partial" || !!line.partial;
    const text =
      line.state === "partial" ? t("decisions::「等你处理」有一部分暂时取不到，点开看看") : partial ? t("decisions::「等你处理」有一部分暂时取不到 · 另有 {n} 件不急", { n: line.later }) : t("decisions::{n} 件不急，有空看", { n: line.later });
    return (
      <button type="button" data-decisions-home={partial ? "partial" : "later"} onClick={() => go({ name: "decisions" })} className="flex w-full items-center gap-2 rounded-lg border border-border-soft bg-surface px-3 py-2.5 text-left text-caption text-ink-3 outline-none transition-colors duration-fast hover:bg-hover focus-visible:shadow-focus">
        <Inbox aria-hidden className="size-4 shrink-0" />
        <span className="min-w-0 flex-1">{text}</span>
        <ChevronRight aria-hidden className="size-4 shrink-0" />
      </button>
    );
  }
  const top = v.blocking[0];
  // 件数与侧栏同一个算法：取不到的那一类沿用上次取到的件数（model.ts homeLine）
  const count = line.state === "blocking" ? line.count : String(v.blocking.length);
  const plus = count.endsWith("+");
  return (
    <button
      type="button"
      data-decisions-home="blocking"
      onClick={() => go({ name: "decisions" })}
      className={cn("flex w-full items-start gap-3 rounded-lg border bg-surface px-3 py-2.5 text-left outline-none transition-colors duration-fast hover:bg-hover focus-visible:shadow-focus", top.hot ? "border-warn-fg/40" : "border-border-soft")}
    >
      <span aria-hidden className="grid size-7 shrink-0 place-items-center rounded-md bg-warn-bg text-ui font-semibold text-warn-fg tabular-nums">
        {count}
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-ui font-medium text-ink">{plus ? t("decisions::至少 {n} 件事等你决定", { n: count.slice(0, -1) }) : t("decisions::{n} 件事等你决定", { n: count })}</span>
        <span className="text-caption break-words text-ink-3">
          {t("decisions::最急的：{title}", { title: tx(top.title) })}
          {top.hot && <span className="text-warn-fg">{t("decisions::，{hot}", { hot: tx(top.hot) })}</span>}
          {v.later.length > 0 && <span>{t("decisions:: · 另有 {n} 件不急", { n: v.later.length })}</span>}
        </span>
      </span>
      <span className="flex shrink-0 items-center gap-0.5 self-center text-caption font-medium text-accent-ink">
        {t("decisions::去处理")}
        <ChevronRight aria-hidden className="size-4" />
      </span>
    </button>
  );
}
