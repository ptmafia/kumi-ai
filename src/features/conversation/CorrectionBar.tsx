/**
 * 纠正即沉淀（T 可信与可控，设计 docs/superpowers/specs/2026-10-25-t-design.md §2）：用户在对话里纠正了口径 / 叫法 / 范围，
 * 模型照常调 report_ontology_gap（kind = correction）——它的 details（只给界面）带叫法、用户要的意思、能不能改团队口径、记忆开没开。
 * 最后一轮回答下面问一句「下次也按这个算？」：
 *   - 存成团队口径：替用户对 Kumi 说一句，Kumi 走现成的本体变更卡 → 确认 → 前后对比回归 → 发布；
 *   - 存成我的记忆：POST /me/memory，马上生效，可撤回；
 *   - 不用：收起。
 * 同一会话里同一个叫法只出一次（前面某一轮出过就不再出）；处理过的记在本机（重开会话也不再出）。
 */
import { useEffect, useState } from "react";
import { BookPlus, BookmarkCheck, Repeat2 } from "lucide-react";
import { del, post } from "@/api";
import { go } from "@/app/useRoute";
import { Spinner } from "@/components/ui/spinner";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { readStorage, writeStorage } from "@/lib/storage";
import { normalizeText } from "../../../shared/ontology/normalize-text.ts";
import { nameIn, tidyName } from "./nameInText";
import type { Turn } from "./types";

/**
 * mode：choose = 这次已按现有的某种口径 / 说法回答，记忆能让下次也这样（问「下次也按这个算？」）；
 * define = 要新口径，记忆改不了算法，只能加进团队本体（问「把这个口径加进团队本体？」，只有能编辑本体的人看得到）
 */
export type CorrectionOffer = { term: string; expected: string; canTeam: boolean; canMemory: boolean; mode: "choose" | "define" };
type Details = { kind?: unknown; term?: unknown; expected?: unknown; canTeam?: unknown; canMemory?: unknown; mode?: unknown };

/** 一轮里的纠正（report_ontology_gap 的 details），后面的为准 */
function correctionsOf(turn: Turn): CorrectionOffer[] {
  const out: CorrectionOffer[] = [];
  for (const i of turn.items) {
    if (i.type !== "steps") continue;
    for (const s of i.steps) {
      const d = s.details as Details | undefined;
      if (s.toolName !== "report_ontology_gap" || d?.kind !== "correction" || typeof d.term !== "string" || typeof d.expected !== "string" || !d.term.trim() || !d.expected.trim()) continue;
      const mode = d.mode === "define" ? "define" : "choose";
      out.push({ term: d.term.trim(), expected: d.expected.trim(), canTeam: d.canTeam === true, canMemory: mode === "choose" && d.canMemory === true, mode });
    }
  }
  return out;
}

/** 第 index 轮要不要问「下次也按这个算？」：这一轮最后一个纠正；前面某一轮纠正过同一个叫法就不问；团队、记忆都存不了也不问 */
export function correctionOffer(turns: readonly Turn[], index: number): CorrectionOffer | null {
  const offer = correctionsOf(turns[index]!).at(-1);
  if (!offer || (!offer.canTeam && !offer.canMemory)) return null;
  if (offer.mode === "define" && !offer.canTeam) return null;
  const key = normalizeText(offer.term);
  if (turns.slice(0, index).some((x) => correctionsOf(x).some((c) => normalizeText(c.term) === key))) return null;
  return offer;
}

/** 「存成团队口径」替用户说的话；要新口径（define）时说「加进团队本体」，和按钮说的一致 */
export const correctionTeamPrompt = (term: string, expected: string, mode: CorrectionOffer["mode"] = "choose") =>
  mode === "define" ? t("把这个口径加进团队本体：「{term}」——{expected}", { term, expected }) : t("把刚才的纠正存成团队口径：「{term}」——{expected}", { term, expected });
/** 存进个人记忆的那句 */
export const correctionMemoryText = (term: string, expected: string) => t("「{term}」：{expected}", { term, expected });

export type CorrectionState = { kind: "idle" } | { kind: "busy"; which: "memory" } | { kind: "saved"; id: string; undoable?: boolean } | { kind: "error"; message: string };

const CHIP =
  "relative hit-area inline-flex max-w-full items-center gap-1.5 rounded-full border px-3 py-0.5 text-left text-ui break-words outline-none transition-colors duration-fast ease-standard focus-visible:shadow-focus disabled:opacity-60";

/** 这一行的样子（可静态渲染测试） */
export function CorrectionBarView({ offer, state, onTeam, onMemory, onDismiss, onUndo, answerer = "Kumi" }: { offer: CorrectionOffer; state: CorrectionState; onTeam: () => void; onMemory: () => void; onDismiss: () => void; onUndo: () => void; /** 回答者名（「交给投放助手加进本体」） */ answerer?: string }) {
  if (state.kind === "saved")
    return (
      <div role="status" data-correction-offer="saved" className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-ui text-ink-2">
        <BookmarkCheck aria-hidden className="size-4 shrink-0 text-ok-fg" />
        <span className="min-w-0 break-words">{t("已存进你的记忆：以后你问到「{term}」都按这个算", { term: offer.term })}</span>
        {state.undoable !== false && (
          <button type="button" onClick={onUndo} className="relative hit-area shrink-0 rounded-xs px-1 whitespace-nowrap text-caption text-accent-ink outline-none hover:underline focus-visible:shadow-focus">
            {t("撤回")}
          </button>
        )}
        <button type="button" onClick={() => go({ name: "settings", tab: "personalization" })} className="relative hit-area shrink-0 rounded-xs whitespace-nowrap text-caption text-ink-3 outline-none hover:text-ink hover:underline focus-visible:shadow-focus">
          {t("管理记忆")}
        </button>
      </div>
    );
  const busy = state.kind === "busy";
  const define = offer.mode === "define";
  // 主按钮：能马上生效的那一个（记忆马上对你生效；要新口径时只有「加进本体」）
  const memoryPrimary = !define && offer.canMemory;
  const Icon = define ? BookPlus : Repeat2;
  return (
    <div data-correction-offer="idle" data-correction-mode={offer.mode} className="flex min-w-0 flex-col gap-1.5 rounded-lg border border-border-soft bg-surface px-3 py-2">
      <div className="flex min-w-0 items-start gap-2">
        <Icon aria-hidden className="mt-0.5 size-4 shrink-0 text-ink-3" />
        <p className="m-0 min-w-0 flex-1 text-ui break-words text-ink-2">
          <span className="font-medium text-ink">{define ? t("要把这个口径加进团队本体吗？") : t("下次也按这个算？")}</span> <span data-user-content>{correctionMemoryText(offer.term, offer.expected)}</span>
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-1.5 pl-6">
        {offer.canMemory && !define && (
          <button type="button" disabled={busy} onClick={onMemory} data-correction-memory className={cn(CHIP, memoryPrimary ? "border-transparent bg-ink text-ink-inverse hover:bg-ink/90" : "border-border-strong bg-surface text-ink-2 hover:bg-hover")}>
            {busy && <Spinner label={t("处理中…")} />}
            {t("存成我的记忆")}
          </button>
        )}
        {offer.canTeam && (
          <button type="button" disabled={busy} onClick={onTeam} data-correction-team className={cn(CHIP, memoryPrimary ? "border-border-strong bg-surface text-ink-2 hover:bg-hover" : "border-transparent bg-ink text-ink-inverse hover:bg-ink/90")}>
            {define ? tidyName(t("交给{name}加进本体", { name: nameIn(answerer) })) : t("存成团队口径")}
          </button>
        )}
        <button type="button" disabled={busy} onClick={onDismiss} data-correction-dismiss className="relative hit-area rounded-xs px-1 text-caption text-ink-3 outline-none hover:text-ink hover:underline focus-visible:shadow-focus">
          {t("不用")}
        </button>
      </div>
      {offer.canTeam && <p className="m-0 pl-6 text-caption text-ink-3">{t("团队口径会先给你确认、检查过再生效")}</p>}
      {state.kind === "error" && (
        <p role="alert" className="m-0 pl-6 text-caption text-err-fg">
          {state.message}
        </p>
      )}
    </div>
  );
}

const storageKey = (sessionId: string, term: string) => `kumi-correction:${sessionId}:${normalizeText(term)}`;

/** 回答下面的那一行：处理过（存了 / 不用 / 交给 Kumi）记在本机，之后不再出 */
export function CorrectionBar({ offer, sessionId, onAsk, answerer }: { offer: CorrectionOffer; sessionId?: string; onAsk: (text: string) => void; answerer?: string }) {
  const key = sessionId ? storageKey(sessionId, offer.term) : null;
  const [done, setDone] = useState(() => !!key && !!readStorage(key));
  const [state, setState] = useState<CorrectionState>({ kind: "idle" });
  useEffect(() => setDone(!!key && !!readStorage(key)), [key]);
  if (done && state.kind !== "saved") return null;
  const finish = (v: string) => {
    if (key) writeStorage(key, v);
  };
  return (
    <div className="motion-safe:animate-in motion-safe:fade-in-0 motion-safe:duration-base motion-safe:ease-standard">
      <CorrectionBarView
        answerer={answerer}
        offer={offer}
        state={state}
        onTeam={() => {
          finish("team");
          setDone(true);
          onAsk(correctionTeamPrompt(offer.term, offer.expected, offer.mode));
        }}
        onMemory={async () => {
          setState({ kind: "busy", which: "memory" });
          try {
            const r = await post<{ id: string; action: "created" | "updated" }>("/me/memory", { content: correctionMemoryText(offer.term, offer.expected), ...(sessionId ? { sessionId } : {}) });
            finish("memory");
            setState({ kind: "saved", id: r.id, undoable: r.action === "created" });
          } catch (e) {
            setState({ kind: "error", message: t("没存上：{error}", { error: (e as Error).message }) });
          }
        }}
        onDismiss={() => {
          finish("dismissed");
          setDone(true);
        }}
        onUndo={async () => {
          if (state.kind !== "saved") return;
          try {
            await del(`/me/memory/${encodeURIComponent(state.id)}`);
            setState({ kind: "idle" });
            setDone(true);
          } catch (e) {
            setState({ kind: "error", message: t("没撤回：{error}", { error: (e as Error).message }) });
          }
        }}
      />
    </div>
  );
}
