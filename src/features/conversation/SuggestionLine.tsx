/**
 * 缺什么自己提（流 g，设计 docs/superpowers/specs/2026-10-26-g-design.md §5）：碰到 Kumi 补得上的缺口时，那一轮回答下面的一行进展。
 *   - 已提：别人看到「Google Ads 数据：已提给 Nathan（这周第 2 次有人问到）· 补上后这里会写一句」（连接类紧跟在「X 的数据还没接入」下面时不再重复主语）；
 *     所有者看到「…：已放进「等你处理」」+「现在补上」——点了先展开与「等你处理」同一份三行（补上之后 / 你要做的 / 花多少），再点「补上」才开工；
 *   - 正在补：「Kumi 正在补上 Google Ads 数据」（拍板的人有「看过程」/「看自动化」与「撤回」；连接类在等人授权时写「等 Nathan 在平台上完成授权」；报告建好后写「已建好，正在跑第一份」）；
 *   - 补上了：「Google Ads 数据已补上 · Nathan 10/27」+ 按种类的下一步（连接：带上它再答一次；看板：打开看板；报告：看自动化）；
 *   - 没建成（只给所有者）：原因 +「看原因」+「再试」；所有者先不补（只给别人）：「这次先不补」。
 * 数据来自会话详情 runs[].suggestions（server/suggestions/service.ts suggestionLinesFor）；不弹窗、不发通知。
 */
import { useState } from "react";
import { Check, CircleDashed, CircleSlash, Inbox, Loader2, RotateCcw, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { post } from "@/api";
import { go } from "@/app/useRoute";
import { formatDay } from "@/lib/format";
import { t } from "@/lib/i18n";
import type { DecisionReceipt, DecisionText } from "../../../shared/decisions";
import type { SuggestionLineView } from "../../../shared/suggestions";
import { conversationReload } from "./inlineIntegration";

const BTN =
  "relative hit-area inline-flex max-w-full items-center gap-1.5 rounded-full border border-border-strong bg-surface px-3 py-0.5 text-left text-ui break-words text-ink-2 transition-colors duration-fast ease-standard hover:bg-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-ink disabled:cursor-wait disabled:opacity-80";
const BTN_PRIMARY =
  "relative hit-area inline-flex max-w-full items-center gap-1.5 rounded-full border border-transparent bg-ink px-3 py-0.5 text-left text-ui break-words text-ink-inverse transition-colors duration-fast ease-standard hover:bg-ink/90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-ink disabled:cursor-wait disabled:opacity-80";
const LINK = "relative hit-area rounded-xs px-1 text-ui text-ink-2 underline underline-offset-2 hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-ink";

const tx = (x: DecisionText) => t(x.m, x.p);
/** 中文里主语前后的空格：拉丁字母前留一个，「」前后不留（「Kumi 正在补上 Google Ads 数据」「Kumi 正在补上「周报」」） */
const tight = (x: string) => x.replace(/ (?=「)/g, "").replace(/(?<=」) (?=[\u4e00-\u9fff·])/g, "");

/** 一行的说明文字（纯函数，可测）。merged：连接类紧跟在「X 的数据还没接入」下面，不再重复主语 */
export function suggestionNote(s: SuggestionLineView, o: { merged?: boolean } = {}): string {
  const subject = tx(s.subject);
  const owners = s.owners.join(t("、"));
  if (s.state === "done") return t("{subject}已补上", { subject });
  if (s.state === "building" && s.kind === "report" && s.target) return tight(t("{subject}已建好，正在跑第一份", { subject }));
  if (s.state === "building" && s.kind === "connection" && s.by !== undefined && !s.receiptId) return tight(t("{subject}：等 {by} 在平台上完成授权", { subject, by: s.by || owners }));
  if (s.state === "building") return s.by ? tight(t("Kumi 正在补上 {subject}（{by} 同意的）", { subject, by: s.by })) : tight(t("Kumi 正在补上 {subject}", { subject }));
  if (s.state === "failed") return s.reason ? tight(t("{subject} · {reason}", { subject, reason: tx(s.reason) })) : tight(t("{subject}：这次没补成，{owners} 可以再试", { subject, owners }));
  if (s.state === "declined") return t("{subject}：{by} 这次先不补", { subject, by: s.by || owners });
  if (s.canFill) return t("{subject}：已放进「等你处理」", { subject });
  const head = o.merged ? "" : t("{subject}：", { subject });
  if (s.week >= 2) return head + t("已提给 {owners}（这周第 {n} 次有人问到） · 补上后这里会写一句", { owners, n: s.week });
  if (s.wishedBy) return head + t("{name} 说过想要，已提给 {owners} · 补上后这里会写一句", { name: s.wishedBy, owners });
  return head + t("已提给 {owners} · 补上后这里会写一句", { owners });
}

/** 补上了之后这一行的署名与日期（「Nathan 10/27」，看的人自己就只写日期） */
export const doneByline = (s: SuggestionLineView, now = Date.now()) => (s.at ? (s.by ? t("{by} {date}", { by: s.by, date: formatDay(s.at, now) }) : formatDay(s.at, now)) : s.by || "");

/** 回答下面「X 的数据还没接入」：这个平台已经补上了就不再写（纯函数，可测） */
export function visibleConnectOffers<T extends { key: string }>(offers: readonly T[] | undefined, suggestions: readonly SuggestionLineView[] | undefined): readonly T[] {
  if (!offers?.length) return [];
  const done = new Set((suggestions ?? []).filter((s) => s.kind === "connection" && s.state === "done" && s.platform).map((s) => s.platform!));
  return done.size ? offers.filter((o) => !done.has(o.key)) : offers;
}

/** 第 i 轮的原问题后面又原样问过一次（点过「再答一次」）（纯函数，可测） */
export function reaskedLater(turns: readonly { user?: { text?: string } | null }[], i: number): boolean {
  const q = turns[i]?.user?.text?.trim();
  return !!q && turns.slice(i + 1).some((x) => x.user?.text?.trim() === q);
}

export function SuggestionLine({ items, question, onAsk, offered }: { items: readonly SuggestionLineView[]; question?: string; onAsk?: (text: string) => void; /** 这一轮回答下面已经写了「X 的数据还没接入」的平台 */ offered?: readonly string[] }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  // 刚点了「补上」：会话详情重读回来之前先写成「正在补上」，按钮收起（不让人以为没点上）
  const [started, setStarted] = useState<ReadonlyMap<string, SuggestionLineView["target"] | undefined>>(() => new Map());
  if (!items.length) return null;
  const act = async (s: SuggestionLineView, fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(s.id);
    try {
      await fn();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  const fill = (s: SuggestionLineView) =>
    act(s, async () => {
      const r = await post<DecisionReceipt>("/decisions/decide", { itemId: s.itemId, actionId: "fill" });
      // 报告：自动化已经建好，行内直接写「已建好，正在跑第一份 · 看自动化」，与 toast 一致
      setStarted((x) => new Map(x).set(s.id, r.link?.name === "automation" ? { name: "automation", id: r.link.id } : undefined));
      setOpen(null);
      toast.success(tx(r.done), {
        action: { label: t("撤回"), onClick: () => void post(`/decisions/receipts/${encodeURIComponent(r.id)}/revert`, {}).then(() => conversationReload(), (e) => toast.error((e as Error).message)) },
      });
      conversationReload();
    });
  const notNow = (s: SuggestionLineView) =>
    act(s, async () => {
      const r = await post<DecisionReceipt>("/decisions/decide", { itemId: s.itemId, actionId: "not_now" });
      setOpen(null);
      toast.success(tx(r.done));
      conversationReload();
    });
  const mute = (s: SuggestionLineView) =>
    act(s, async () => {
      const r = await post<DecisionReceipt>("/decisions/decide", { itemId: s.itemId, actionId: "mute" });
      setOpen(null);
      toast.success(tx(r.done));
      conversationReload();
    });
  const stop = (s: SuggestionLineView) =>
    act(s, async () => {
      const r = await post<DecisionReceipt>(`/decisions/receipts/${encodeURIComponent(s.receiptId!)}/revert`, {});
      if (r.result?.text) toast.success(tx(r.result.text));
      conversationReload();
    });
  return (
    <div data-suggestion-lines className="flex min-w-0 flex-col gap-1.5 motion-safe:animate-in motion-safe:fade-in-0 motion-safe:duration-base motion-safe:ease-standard">
      {items.map((raw) => {
        const s: SuggestionLineView = started.has(raw.id) && (raw.state === "proposed" || raw.state === "failed") ? { ...raw, state: "building", canFill: false, by: "", ...(started.get(raw.id) ? { target: started.get(raw.id) } : {}) } : raw;
        const merged = s.kind === "connection" && s.state === "proposed" && !!s.platform && !!offered?.includes(s.platform);
        const Icon = s.state === "done" ? Check : s.state === "building" ? CircleDashed : s.state === "failed" ? TriangleAlert : s.state === "declined" ? CircleSlash : Inbox;
        const panel = open === s.id && !!s.offer;
        return (
          <div key={s.id} data-suggestion-line={s.state} data-suggestion-kind={s.kind} className="flex min-w-0 flex-col gap-1.5">
            <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1">
              <span className={`flex min-w-0 items-start gap-1.5 text-ui break-words ${s.state === "done" ? "text-ink" : "text-ink-2"}`}>
                <Icon aria-hidden className={`mt-[3px] size-3.5 shrink-0 ${s.state === "done" ? "text-ok-fg" : s.state === "failed" ? "text-warn-fg" : "text-ink-3"}`} />
                <span data-suggestion-note>
                  {suggestionNote(s, { merged })}
                  {s.state === "done" && doneByline(s) && (
                    <span className="whitespace-nowrap text-ink-3">
                      {" · "}
                      {doneByline(s)}
                    </span>
                  )}
                </span>
              </span>
              {s.canFill && !panel && (
                <button type="button" data-suggestion-fill aria-expanded={false} disabled={!!busy} onClick={() => setOpen(s.id)} className={BTN}>
                  <span>{s.state === "failed" ? t("再试") : t("现在补上")}</span>
                </button>
              )}
              {s.state === "done" && s.kind === "connection" && question && onAsk && (
                <button type="button" data-suggestion-reanswer onClick={() => onAsk(question)} className={BTN}>
                  <RotateCcw aria-hidden className="size-3.5 shrink-0" />
                  <span>{tight(t("带上 {subject}再答一次", { subject: tx(s.subject) }))}</span>
                </button>
              )}
              {s.target && (s.state === "done" || s.state === "building") && (
                <button type="button" data-suggestion-target onClick={() => (s.target!.name === "automation" ? go({ name: "automation", id: s.target!.id }) : go({ name: "app", ref: `res:${s.target!.id}` }))} className={LINK}>
                  {s.target.name === "automation" ? t("看自动化") : t("打开看板")}
                </button>
              )}
              {s.fillSessionId && (s.state === "building" || s.state === "failed") && (
                <button type="button" data-suggestion-open onClick={() => go({ name: "chat", sessionId: s.fillSessionId! })} className={LINK}>
                  {s.state === "failed" ? t("看原因") : t("suggest::看过程")}
                </button>
              )}
              {s.state === "failed" && s.target && (
                <button type="button" data-suggestion-target onClick={() => go({ name: "automation", id: s.target!.id })} className={LINK}>
                  {t("看原因")}
                </button>
              )}
              {s.receiptId && s.state === "building" && (
                <button type="button" data-suggestion-stop aria-busy={busy === s.id || undefined} disabled={!!busy} onClick={() => void stop(s)} className={BTN}>
                  {busy === s.id && <Loader2 aria-hidden className="size-3.5 shrink-0 motion-safe:animate-spin" />}
                  <span>{t("撤回")}</span>
                </button>
              )}
            </div>
            {panel && (
              <div data-suggestion-offer role="group" aria-label={tx(s.subject)} className="flex min-w-0 flex-col gap-1 rounded-md border border-border-soft bg-surface px-3 py-2 text-ui text-ink-2">
                <p className="m-0 break-words">{tx(s.offer!.after)}</p>
                <p className="m-0 break-words">{tx(s.offer!.todo)}</p>
                <p className="m-0 break-words text-ink-3">{tx(s.offer!.cost)}</p>
                <div className="mt-1 flex flex-wrap items-center gap-1.5">
                  <button type="button" data-suggestion-confirm aria-busy={busy === s.id || undefined} disabled={!!busy} onClick={() => void fill(s)} className={BTN_PRIMARY}>
                    {busy === s.id && <Loader2 aria-hidden className="size-3.5 shrink-0 motion-safe:animate-spin" />}
                    <span>{s.state === "failed" ? t("再试") : t("补上")}</span>
                  </button>
                  <button type="button" data-suggestion-not-now disabled={!!busy} onClick={() => void notNow(s)} className={BTN}>
                    <span>{t("先不")}</span>
                  </button>
                  <button type="button" data-suggestion-mute disabled={!!busy} onClick={() => void mute(s)} className={LINK}>
                    {t("不再提")}
                  </button>
                  <button type="button" data-suggestion-collapse onClick={() => setOpen(null)} className={LINK}>
                    {t("收起")}
                  </button>
                </div>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
