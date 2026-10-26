/**
 * 学一下的两张卡（设计 docs/superpowers/specs/2026-10-26-l-design.md §2、§4）：
 *   - LearnPreview：确认卡正文（预览组件 learn）——「从「X」学到 N 条」，每条勾选框 + 类别 + 是什么 + 写进哪 / 交给谁 +
 *     现在 → 学完（窄时上下排）+ 以后 + 出处（第 N 段 · 原话）；记不进去的写原因、不能勾；没读懂的写在最后。勾选直接改参数 skip。
 *   - LearnedCard：结果卡（save_learnings 的结果 details）——现取批次（口径发布了吗、所有者点头了吗），每行写进了哪 · 状态 · 去看 · 撤回，
 *     底部「全部撤回」；原文在资产库里能打开。别人看这个会话时只读。
 */
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { ArrowDown, ArrowRight, Check, ChevronDown, ChevronRight, CircleDashed, CornerUpRight, FileText, MessageSquarePlus, Minus, Undo2, X } from "lucide-react";
import { api, post } from "@/api";
import { go } from "@/app/useRoute";
import { Checkbox } from "@/components/ui/checkbox";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { formatDay } from "@/lib/format";
import { t } from "@/lib/i18n";
import { msg } from "../../../shared/i18n/index.ts";
import { cn } from "@/lib/utils";
import { learnKindLabel, learnTargetLabel, type LearnBatchItem, type LearnBatchView, type LearnCardData, type LearnCardItem, type LearnText } from "../../../shared/learn.ts";
import { fmtYmd, cardNote, conflictNote, isChecked, ownerNote, resultTitle, rowStatus, skipOf, targetLine, toggleItem, usageText, type RowTone } from "./model";

/** 写出一段文案；参数里本身是源文案的（「写进：{target}」的去处名）也翻译 */
const tx = (x: LearnText | null | undefined) => (x ? t(x.m, x.p ? Object.fromEntries(Object.entries(x.p).map(([k, v]) => [k, typeof v === "string" && v.startsWith("learn::") ? t(v) : v])) : undefined) : "");

function KindTag({ kind }: { kind: LearnCardItem["kind"] }) {
  return <span className="shrink-0 rounded-xs bg-info-bg px-1.5 py-0.5 text-micro font-medium text-info-fg">{t(learnKindLabel(kind))}</span>;
}

/** 现在 → 学完：宽时左右两格，窄（卡片 < 34rem）时上下排、箭头朝下 */
/** 生效期 / 决定日期（策略、主推写起止，决定写哪天） */
function DateLine({ it }: { it: LearnCardItem }) {
  if (!it.start && !it.end) return null;
  if (it.kind === "decision") return it.start ? <div className="text-micro text-info-fg">{t("learn::{date} 决定", { date: fmtYmd(it.start) })}</div> : null;
  const text = it.start && it.end ? t("learn::{from}–{to}", { from: fmtYmd(it.start), to: fmtYmd(it.end) }) : it.start ? t("learn::{date} 起", { date: fmtYmd(it.start) }) : t("learn::到 {date}", { date: fmtYmd(it.end!) });
  return <div className="text-micro text-info-fg">{text}</div>;
}

function BeforeAfter({ it }: { it: LearnCardItem }) {
  // 新增的（现在没有）：只一格「新增」，不画空着的「现在」
  if (!it.before)
    return (
      <div data-learn-after className="min-w-0 rounded-md bg-info-bg px-2.5 py-1.5">
        <div className="text-micro text-info-fg">{t("learn::新增")}</div>
        <div className="text-caption break-words text-ink" data-user-content>
          {it.after}
        </div>
        <DateLine it={it} />
      </div>
    );
  return (
    <div className="@container/ba">
      <div className="grid grid-cols-1 gap-1.5 @[34rem]/ba:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] @[34rem]/ba:items-stretch">
        <div data-learn-before className="min-w-0 rounded-md border border-border-soft bg-surface-2 px-2.5 py-1.5">
          <div className="text-micro text-ink-3">{it.beforeAt ? t("learn::现在 · {date} 记下的", { date: formatDay(it.beforeAt) }) : t("learn::现在")}</div>
          <div className="text-caption break-words text-ink-2" data-user-content>
            {it.before}
          </div>
        </div>
        <span aria-hidden className="flex items-center justify-center text-ink-4">
          <ArrowDown className="size-3.5 @[34rem]/ba:hidden" />
          <ArrowRight className="hidden size-3.5 @[34rem]/ba:block" />
        </span>
        <div data-learn-after className="min-w-0 rounded-md border border-transparent bg-info-bg px-2.5 py-1.5">
          <div className="text-micro text-info-fg">{t("learn::学完")}</div>
          <div className="text-caption break-words text-ink" data-user-content>
            {it.after}
          </div>
          <DateLine it={it} />
        </div>
      </div>
    </div>
  );
}

function PreviewItem({ it, card, checked, collapsed, onExpand, onToggle }: { it: LearnCardItem; card: LearnCardData; checked: boolean; collapsed?: boolean; onExpand: (open: boolean) => void; onToggle: (on: boolean) => void }) {
  const id = useId();
  const note = ownerNote(it, card.owner);
  const conflict = conflictNote(it, card.owner);
  return (
    <li data-learn-item={it.kind} data-learn-route={it.route} data-learn-collapsed={collapsed || undefined} data-learn-unchecked={!checked || undefined} className="flex min-w-0 gap-2.5 py-2.5">
      {/* 勾选框点击区 44px（hit-area）；记不进去的不能勾 */}
      <Checkbox id={id} className="relative mt-0.5 hit-area" checked={checked} disabled={!!it.disabled} onCheckedChange={(v) => onToggle(!!v)} aria-describedby={`${id}-target`} />
      {/* 勾掉的、记不进去的变淡（勾选框照常清楚） */}
      <div className={cn("flex min-w-0 flex-1 flex-col gap-1.5 transition-opacity duration-fast motion-reduce:transition-none", !checked && !it.disabled && "opacity-55")}>
        <div className="flex min-w-0 items-start gap-1">
          <label htmlFor={id} className="flex min-w-0 flex-1 items-start gap-x-2">
            <KindTag kind={it.kind} />
            <span className="min-w-0 flex-1 basis-0 text-ui font-medium break-words text-ink" data-user-content>
              {it.title}
            </span>
          </label>
          {/* 窄时收起的条目：点开看现在 / 学完、以后、出处 */}
          {collapsed !== undefined && <ExpandToggle collapsed={collapsed} title={it.title} onClick={() => onExpand(collapsed)} />}
        </div>
        <div id={`${id}-target`} className="text-caption text-ink-3">
          {tx(targetLine(it, card.owner))}
          {conflict && (
            <span className={it.route === "owner" ? "text-ink-2" : "text-warn-fg"}>
              {" · "}
              {tx(conflict)}
            </span>
          )}
        </div>
        {it.disabled ? (
          <p data-learn-disabled className="m-0 flex flex-wrap items-center gap-x-2 text-caption text-warn-fg">
            {tx(it.disabled)}
            {/* 个人记忆关着：直接去个性化打开 */}
            {it.disabled.m === msg("learn::你的个人记忆关着") && (
              <button type="button" className="relative hit-area inline-flex rounded-xs px-1 py-0.5 text-ink-2 underline underline-offset-2 outline-none hover:text-ink focus-visible:shadow-focus" onClick={() => go({ name: "settings", tab: "personalization" })}>
                {t("learn::打开个性化")}
              </button>
            )}
          </p>
        ) : collapsed ? null : (
          <>
            {it.kind !== "preference" && <BeforeAfter it={it} />}
            {it.kind === "preference" && (
              <div className="text-caption break-words text-ink-2" data-user-content>
                {it.after}
              </div>
            )}
            {/* 成员的口径：定下来之前仍按现在的口径算，不写「以后怎么用」 */}
            {!(it.route === "owner" && it.kind === "definition") && <p className="m-0 text-caption break-words text-ink-2">{t("learn::以后：{usage}", { usage: usageText(it.usage) })}</p>}
            {note && <p className="m-0 text-caption text-ink-3">{tx(note)}</p>}
          </>
        )}
        {!collapsed && (
          <p className="m-0 flex min-w-0 items-start gap-1 text-micro text-ink-3">
            <FileText aria-hidden className="mt-px size-3 shrink-0" />
            <span className="min-w-0 break-words" data-user-content>
              {it.paragraph ? t("learn::第 {n} 段 · {quote}", { n: it.paragraph, quote: it.quote }) : it.quote}
            </span>
          </p>
        )}
      </div>
    </li>
  );
}

function ExpandToggle({ collapsed, title, onClick }: { collapsed: boolean; title: string; onClick: () => void }) {
  return (
    <button type="button" aria-expanded={!collapsed} aria-label={collapsed ? t("learn::展开「{title}」", { title }) : t("learn::收起「{title}」", { title })} onClick={onClick} className="relative hit-area inline-flex shrink-0 items-center gap-0.5 rounded-xs px-1 py-0.5 text-caption text-ink-3 outline-none hover:bg-hover hover:text-ink focus-visible:shadow-focus">
      {collapsed ? <ChevronRight aria-hidden className="size-3.5" /> : <ChevronDown aria-hidden className="size-3.5" />}
      {collapsed ? t("learn::展开") : t("learn::收起")}
    </button>
  );
}

/** 卡片窄（手机、分栏旁，< 34rem）时收起不冲突的条目；compact 给静态测试用 */
function useNarrow(compact?: boolean) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [narrow, setNarrow] = useState(!!compact);
  useEffect(() => {
    if (compact !== undefined || !ref.current || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(([e]) => setNarrow(e.contentRect.width < 544));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, [compact]);
  return { ref, narrow: compact ?? narrow };
}

/** 确认卡正文 */
export function LearnPreview({ data, args, onArgs, compact }: { data: LearnCardData; args: Record<string, unknown>; onArgs: (next: Record<string, unknown>) => void; compact?: boolean }) {
  const skip = skipOf(args);
  const { ref, narrow } = useNarrow(compact);
  // 窄时默认展开的：冲突的、记不进去的（要人看清的）；其余收成一行，点开看
  const [open, setOpen] = useState<Set<number>>(() => new Set());
  const note = cardNote(data);
  return (
    <div ref={ref} data-learn-preview className="flex min-w-0 flex-col rounded-md border border-warn-border bg-surface px-3 py-2.5">
      <div className="flex min-w-0 flex-col gap-0.5 border-b border-divider pb-2">
        <h4 className="m-0 text-ui font-semibold break-words text-ink">{t("learn::从「{source}」学到 {n} 条", { source: data.source, n: data.items.length })}</h4>
        <p className="m-0 text-caption text-ink-3">{data.same ? t("learn::另有 {n} 条和现在记下的一致，没列出来 · 勾掉的不记", { n: data.same }) : t("learn::勾掉的不记")}</p>
        {note && <p className="m-0 text-caption text-ink-2">{tx(note)}</p>}
      </div>
      <ul className="m-0 flex list-none flex-col divide-y divide-divider p-0">
        {data.items.map((it) => {
          const pinned = !!it.conflict || !!it.disabled;
          const collapsed = narrow && !pinned ? !open.has(it.index) : undefined;
          return (
            <PreviewItem
              key={it.index}
              it={it}
              card={data}
              checked={isChecked(it, skip)}
              collapsed={collapsed}
              onExpand={(wasCollapsed) => setOpen((cur) => { const n = new Set(cur); if (wasCollapsed) n.add(it.index); else n.delete(it.index); return n; })}
              onToggle={(on) => onArgs(toggleItem(args, it.index, on))}
            />
          );
        })}
      </ul>
      {data.unclear.length > 0 && (
        <div data-learn-unclear className="border-t border-divider pt-2 text-caption text-ink-2">
          <p className="m-0 font-medium">{t("learn::没读懂、先不记：")}</p>
          <ul className="m-0 list-disc pl-4">
            {data.unclear.map((u, i) => (
              <li key={i} data-user-content>
                {u}
              </li>
            ))}
          </ul>
          <p className="m-0 text-ink-3">{t("learn::要记的话，点「不，改成…」告诉 Kumi 是什么意思")}</p>
        </div>
      )}
    </div>
  );
}

const TONE: Record<RowTone, string> = { ok: "text-ok-fg", wait: "text-warn-fg", muted: "text-ink-3", err: "text-err-fg" };
const TONE_ICON = { ok: Check, wait: CircleDashed, muted: Undo2, err: X } as const;

/** 「去看」去哪：背景信息在公共本体的对象页、团队记忆在「Kumi 助手」、个人记忆在个性化、口径在公共本体的指标页 */
function openOf(it: LearnBatchItem): (() => void) | null {
  if (it.status === "reverted" || it.status === "failed") return null;
  if (it.route === "owner" && it.status !== "active") return it.personal ? () => go({ name: "settings", tab: "personalization" }) : null;
  // 口径还在等检查和发布：变更卡就在这个对话里（或所有者的新对话里），这里没有可看的
  if (it.status === "awaiting_check") return null;
  if (it.open === "context") return () => go(it.ref ? { name: "ontologyCore", tab: "objects", type: it.ref.type, oid: it.ref.oid } : { name: "ontologyCore", tab: "objects" });
  if (it.open === "team_memory") return () => go({ name: "settings", tab: "assistant" });
  if (it.open === "personal_memory") return () => go({ name: "settings", tab: "personalization" });
  if (it.open === "ontology") return () => go({ name: "ontologyCore", tab: "metrics" });
  return null;
}

/** 结果卡（可静态渲染测试：传 view 就不去取） */
export function LearnedCard({ batchId, initial, readOnly, onAsk }: { batchId: string; initial?: LearnBatchView; readOnly?: boolean; /** 替用户在这个对话里说一句（口径还没出变更卡时「让 Kumi 准备变更卡」）；不能发消息时不给 */ onAsk?: (text: string) => void }) {
  const [view, setView] = useState<LearnBatchView | null>(initial ?? null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [rowError, setRowError] = useState<{ id: string; message: string } | null>(null);
  // 读屏播报（撤回了几条）；全部撤回先在原位确认一次
  const [said, setSaid] = useState("");
  const [confirmAll, setConfirmAll] = useState(false);
  const box = useRef<HTMLElement | null>(null);
  const allBtn = useRef<HTMLButtonElement | null>(null);
  const closeConfirm = () => {
    setConfirmAll(false);
    requestAnimationFrame(() => allBtn.current?.focus());
  };
  const load = useCallback(() => {
    api<LearnBatchView>(`/learnings/batches/${batchId}`)
      .then((v) => (setView(v), setError(null)))
      .catch((e) => setError((e as Error).message));
  }, [batchId]);
  useEffect(() => {
    if (!initial) load();
  }, [initial, load]);
  const revert = async (id: string | "all") => {
    setBusy(id);
    setRowError(null);
    try {
      const before = view?.items.filter((x) => x.status === "reverted").length ?? 0;
      const next = await post<LearnBatchView>(id === "all" ? `/learnings/batches/${batchId}/revert` : `/learnings/items/${id}/revert`, {});
      setView(next);
      setConfirmAll(false);
      setSaid(t("learn::已撤回 {n} 条", { n: next.items.filter((x) => x.status === "reverted").length - before }));
      // 撤回的那一行按钮没了：焦点放到卡片上（不落到页面开头）
      requestAnimationFrame(() => box.current?.focus());
    } catch (e) {
      setRowError({ id, message: (e as Error).message });
    } finally {
      setBusy(null);
    }
  };
  if (!view)
    return error ? (
      <p data-learned-card="error" className="m-0 flex flex-wrap items-center gap-2 text-caption text-ink-3">
        {t("learn::学到的内容暂时取不到")}
        <Button variant="ghost" size="sm" onClick={load}>
          {t("重试")}
        </Button>
      </p>
    ) : (
      <div data-learned-card="loading" aria-busy className="h-10 max-w-2xl rounded-lg border border-border-soft bg-surface-2 " />
    );
  const mine = view.mine && !readOnly;
  const revertable = view.items.filter((x) => x.canRevert).length;
  const all = mine && revertable > 1;
  const live = view.items.some((x) => x.status === "active" || x.status === "awaiting_check" || ((x.status === "pending_owner" || x.status === "declined") && x.personal));
  return (
    <section ref={box} tabIndex={-1} data-learned-card aria-label={t("learn::学到的内容")} className="flex max-w-2xl min-w-0 flex-col gap-2 rounded-lg border border-border-soft bg-surface px-4 py-3 outline-none focus-visible:shadow-focus">
      <span className="sr-only" aria-live="polite">
        {said}
      </span>
      <header className="flex min-w-0 flex-col gap-0.5">
        <p className="m-0 flex min-w-0 items-start gap-1.5 text-ui font-medium text-ink">
          {live && <Check aria-hidden className="mt-0.5 size-4 shrink-0 text-ok-fg" />}
          <span className="min-w-0 break-words">{tx(resultTitle(view))}</span>
        </p>
        {view.source.assetId ? (
          <p className="m-0 text-caption text-ink-3">
            {t("learn::原文存进了资产库「{name}」", { name: view.source.name })}
            {" · "}
            <button type="button" className="relative hit-area inline-flex rounded-xs px-1 py-0.5 text-ink-2 underline underline-offset-2 outline-none hover:bg-hover hover:text-ink focus-visible:shadow-focus" onClick={() => go({ name: "asset", assetId: view.source.assetId! })}>
              {t("打开")}
            </button>
          </p>
        ) : null}
      </header>
      <ul className="m-0 flex list-none flex-col divide-y divide-divider p-0">
        {view.items.map((it) => {
          const st = rowStatus(it, view.owner);
          const Icon = it.status === "declined" ? Minus : TONE_ICON[st.tone];
          const open = openOf(it);
          return (
            <li key={it.id} data-learned-row={it.status} className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 py-2">
              <Icon aria-hidden className={cn("size-3.5 shrink-0", TONE[st.tone])} />
              <span className="shrink-0 text-micro text-ink-3">{t(learnTargetLabel(it.kind))}</span>
              <span className={cn("min-w-0 flex-1 basis-40 text-caption break-words", it.status === "reverted" ? "text-ink-3 line-through decoration-ink-4" : "text-ink")} data-user-content>
                {it.title}
              </span>
              <span className={cn("text-micro", TONE[st.tone])}>{tx(st.text)}</span>
              <span className="ml-auto flex shrink-0 items-center gap-1">
                {open && (
                  <Button variant="ghost" size="sm" onClick={open} aria-label={t("learn::去看「{title}」", { title: it.title })}>
                    <CornerUpRight aria-hidden />
                    {t("learn::去看")}
                  </Button>
                )}
                {/* 口径还没变更卡：替你在这个对话里说一句，让 Kumi 准备（所有者自己学的才有） */}
                {mine && onAsk && it.status === "awaiting_check" && it.route === "team" && (
                  <Button variant="ghost" size="sm" onClick={() => onAsk(t("learn::把「{term}」这个口径加进团队本体：先进入搭建本体，再出本体变更卡", { term: it.title }))} data-learned-ask-change>
                    <MessageSquarePlus aria-hidden />
                    {t("learn::让 Kumi 准备变更卡")}
                  </Button>
                )}
                {mine && it.canRevert && (
                  <Button variant="ghost" size="sm" disabled={!!busy} onClick={() => void revert(it.id)} aria-label={t("learn::撤回「{title}」", { title: it.title })} data-learned-revert>
                    {busy === it.id ? <Spinner label={t("处理中…")} /> : <Undo2 aria-hidden />}
                    {t("learn::撤回")}
                  </Button>
                )}
              </span>
              {rowError?.id === it.id && <p className="m-0 w-full text-caption text-err-fg">{t("learn::没撤回：{reason}", { reason: rowError.message })}</p>}
            </li>
          );
        })}
      </ul>
      {all && (
        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-divider pt-2">
          {rowError?.id === "all" && <span className="text-caption text-err-fg">{t("learn::没撤回：{reason}", { reason: rowError.message })}</span>}
          {confirmAll ? (
            <>
              <span className="text-caption text-ink-2">{t("learn::撤回这 {n} 条？写进去的都会拿掉", { n: revertable })}</span>
              <Button variant="ghost" size="sm" autoFocus disabled={!!busy} onClick={closeConfirm} onKeyDown={(e) => e.key === "Escape" && closeConfirm()}>
                {t("取消")}
              </Button>
              <Button variant="secondary" size="sm" disabled={!!busy} onClick={() => void revert("all")} onKeyDown={(e) => e.key === "Escape" && closeConfirm()} data-learned-revert-all-confirm>
                {busy === "all" && <Spinner label={t("处理中…")} />}
                {t("learn::撤回")}
              </Button>
            </>
          ) : (
            <Button ref={allBtn} variant="secondary" size="sm" disabled={!!busy} onClick={() => setConfirmAll(true)} data-learned-revert-all>
              {t("learn::撤回这 {n} 条", { n: revertable })}
            </Button>
          )}
        </div>
      )}
    </section>
  );
}
