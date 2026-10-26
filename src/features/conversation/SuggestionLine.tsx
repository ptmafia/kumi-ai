/**
 * 缺什么自己提（流 g，设计 docs/superpowers/specs/2026-10-26-g-design.md §5）：碰到 Kumi 补得上的缺口时，那一轮回答下面的一行进展。
 *   - 已提：所有者「已放进「等你处理」· 现在补上」；别人「{标题} · 已提给 Nathan：这周第 2 次有人碰到。补上后这里会写一句」
 *   - 正在补：「正在补上：{标题}」（所有者有「看过程」去搭建会话）
 *   - 补上了：「✓ {标题} · 已补上 · Nathan 10/27」+「重新回答」（把这一轮的原问题再问一次）
 *   - 没建成（只给所有者）：「没建成：{原因}」+「看过程」
 * 数据来自会话详情 runs[].suggestions（server/suggestions/service.ts suggestionLinesFor）；不弹窗、不发通知。
 */
import { useState } from "react";
import { Check, CircleDashed, Loader2, Plus, RotateCcw, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { post } from "@/api";
import { go } from "@/app/useRoute";
import { formatDay } from "@/lib/format";
import { t } from "@/lib/i18n";
import type { DecisionReceipt } from "../../../shared/decisions";
import type { SuggestionLineView } from "../../../shared/suggestions";
import { conversationReload } from "./inlineIntegration";

const BTN =
  "relative hit-area inline-flex max-w-full items-center gap-1.5 rounded-full border px-3 py-0.5 text-left text-ui break-words outline-none transition-colors duration-fast ease-standard focus-visible:shadow-focus";
const LINK = "relative hit-area rounded-xs px-1 text-ui text-ink-2 underline-offset-2 outline-none hover:text-ink hover:underline focus-visible:shadow-focus";

const titleOf = (s: SuggestionLineView) => t(s.title.m, s.title.p);

/** 一行的说明文字（纯函数，可测） */
export function suggestionNote(s: SuggestionLineView, now = Date.now()): string {
  const title = titleOf(s);
  const owners = s.owners.join(t("、"));
  if (s.state === "done") return s.by && s.at ? t("{title} · 已补上 · {by} {date}", { title, by: s.by, date: formatDay(s.at, now) }) : t("{title} · 已补上", { title });
  if (s.state === "building") return s.canFill || s.fillSessionId || !s.by ? t("正在补上：{title}", { title }) : t("正在补上：{title}（{by}）", { title, by: s.by });
  if (s.state === "failed") return s.reason ? t(s.reason.m, s.reason.p) : t("没建成：{title}", { title });
  if (s.canFill) return t("{title} · 已放进「等你处理」", { title });
  if (s.week >= 2) return t("{title} · 已提给 {owners}：这周第 {n} 次有人碰到。补上后这里会写一句", { title, owners, n: s.week });
  if (s.wishedBy !== undefined) return s.wishedBy ? t("{title} · 已提给 {owners}：{name} 说过想要。补上后这里会写一句", { title, owners, name: s.wishedBy }) : t("{title} · 已提给 {owners}。补上后这里会写一句", { title, owners });
  return t("{title} · 已提给 {owners}。补上后这里会写一句", { title, owners });
}

export function SuggestionLine({ items, question, onAsk }: { items: readonly SuggestionLineView[]; question?: string; onAsk?: (text: string) => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  if (!items.length) return null;
  const fill = async (s: SuggestionLineView) => {
    if (busy) return;
    setBusy(s.id);
    try {
      const r = await post<DecisionReceipt>("/decisions/decide", { itemId: s.itemId, actionId: "fill" });
      toast.success(t(r.done.m, r.done.p));
      conversationReload();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  return (
    <div data-suggestion-lines className="flex min-w-0 flex-col gap-1.5 motion-safe:animate-in motion-safe:fade-in-0 motion-safe:duration-base motion-safe:ease-standard">
      {items.map((s) => {
        const Icon = s.state === "done" ? Check : s.state === "building" ? CircleDashed : s.state === "failed" ? TriangleAlert : Plus;
        return (
          <div key={s.id} data-suggestion-line={s.state} data-suggestion-kind={s.kind} className="flex min-w-0 flex-wrap items-center gap-1.5">
            <span className={`flex min-w-0 items-start gap-1.5 text-ui break-words ${s.state === "done" ? "text-ink" : "text-ink-2"}`}>
              <Icon aria-hidden className={`mt-[3px] size-3.5 shrink-0 ${s.state === "done" ? "text-ok-fg" : s.state === "failed" ? "text-warn-fg" : "text-ink-3"}`} />
              <span data-suggestion-note>{suggestionNote(s)}</span>
            </span>
            {s.canFill && (
              <button type="button" data-suggestion-fill aria-busy={busy === s.id || undefined} disabled={!!busy} onClick={() => void fill(s)} className={`${BTN} border-transparent bg-ink text-ink-inverse hover:bg-ink/90 disabled:cursor-wait disabled:opacity-80`}>
                {busy === s.id && <Loader2 aria-hidden className="size-3.5 shrink-0 animate-spin" />}
                <span>{t("现在补上")}</span>
              </button>
            )}
            {s.state === "done" && question && onAsk && (
              <button type="button" data-suggestion-reanswer onClick={() => onAsk(question)} className={`${BTN} border-border-strong bg-surface text-ink-2 hover:bg-hover hover:text-ink`}>
                <RotateCcw aria-hidden className="size-3.5 shrink-0" />
                <span>{t("重新回答")}</span>
              </button>
            )}
            {s.fillSessionId && (s.state === "building" || s.state === "failed") && (
              <button type="button" data-suggestion-open onClick={() => go({ name: "chat", sessionId: s.fillSessionId! })} className={LINK}>
                {t("suggest::看过程")}
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}
