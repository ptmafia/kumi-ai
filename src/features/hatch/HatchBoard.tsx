/**
 * 首页里的「你的 Kumi」（孵化你的 Kumi，所有者）：
 *   - 空白的 0（还没确认界面）：一块空白画布，一句话请他在对话里说负责什么，「回到对话」；
 *   - 孵化中 / 已孵化：按首页「今天」的板块顺序画格子——亮的写真实状态并能点开，示例的标「示例」，等接通的写「接上 X 后亮起」
 *     并能回到对话里接着做；刚亮的格子短暂高亮一次，本次会话里带「刚长出来」角标。
 * 「今天」本身照常显示在下面（等你处理、连接需要重新授权这些产品保证的板块不受影响）。
 */
import { ArrowRight, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { locale, t } from "@/lib/i18n";
import { msg } from "../../../shared/i18n/index.ts";
import { NARRATIVE } from "../../../shared/narrative.ts";
import { go } from "@/app/useRoute";
import { itemLabel } from "@/features/ui-config/model";
import { useIsNew } from "@/features/ui-config/live";
import { SECTION_CELL, type HatchCell, type HatchCellState, type HatchView } from "../../../shared/hatch.ts";
import type { TodayKind } from "../../../shared/today.ts";
import { progressText, sectionLine } from "./model";

const BADGE: Record<HatchCellState, { text: string; cls: string }> = {
  lit: { text: msg("hatch::已亮"), cls: "bg-ok-bg text-ok-fg" },
  sample: { text: msg("hatch::示例"), cls: "bg-warn-bg text-warn-fg" },
  waiting: { text: msg("hatch::等接通"), cls: "bg-hover text-ink-3" },
};
/** 规则格等的不是连接，是第一条规则：写「还没亮」 */
const badgeOf = (kind: TodayKind, state: HatchCellState) => (state === "waiting" && kind === "rule" ? { text: msg("hatch::还没亮"), cls: BADGE.waiting.cls } : BADGE[state]);

function Cell({ kind, view, pending, fresh }: { kind: TodayKind; view: HatchView; pending: number; fresh: boolean }) {
  const cell = SECTION_CELL[kind] as HatchCell | undefined;
  const isNew = useIsNew(`hatch:${cell ?? "pending"}`) && !!cell;
  const line = sectionLine(kind, view, pending);
  if (!line) return null;
  const badge = badgeOf(kind, line.state);
  return (
    <li
      data-hatch-section={kind}
      data-state={line.state}
      data-fresh={fresh ? "" : undefined}
      data-ui-new={isNew ? "" : undefined}
      className={cn("relative flex min-w-0 flex-col gap-1.5 rounded-lg border bg-surface px-3 py-2.5", line.state === "waiting" ? "border-dashed border-border-strong" : "border-border-soft")}
    >
      <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        {/* 亮了的连接格写「连接」：「连接需要重新授权」和「授权正常」放在一起会打架 */}
        <span className="min-w-0 truncate text-ui font-medium text-ink">{kind === "connection" && line.state !== "waiting" ? t("hatch::连接") : itemLabel(kind)}</span>
        <span className={cn("shrink-0 rounded-xs px-1.5 text-micro", badge.cls)}>{t(badge.text)}</span>
        {fresh && (
          <span className="inline-flex shrink-0 items-center gap-1 rounded-xs bg-accent-soft px-1.5 text-micro font-medium text-accent-ink">
            <Sparkles aria-hidden className="size-3" />
            {t("hatch::刚长出来")}
          </span>
        )}
      </span>
      <span className="text-caption break-words text-ink-2">{line.text}</span>
      {line.action && (
        <Button variant="link" size="sm" className="h-auto self-start p-0 text-caption" onClick={() => go(line.action!.route)}>
          {line.action.label}
          <ArrowRight />
        </Button>
      )}
    </li>
  );
}

export function HatchBoard({ view, sections, pending, fresh, promoted }: { view: HatchView; sections: readonly TodayKind[]; pending: number; fresh: HatchCell[]; promoted: string[] }) {
  if (view.phase === "empty")
    return (
      <section data-hatch-canvas aria-label={t("hatch::你的 Kumi")} className="mt-2 flex flex-col items-center gap-3 rounded-xl border border-dashed border-border-strong px-6 py-10 text-center">
        <p className="m-0 max-w-[30rem] text-body text-balance text-ink">{t(NARRATIVE)}</p>
        <p className="m-0 max-w-[30rem] text-caption text-balance text-ink-3">{t("hatch::你的 Kumi 还是空的。在「开始使用 Kumi」里选一个你负责的事，或用一句话说你做什么，我们一起把它做出来。")}</p>
        <Button variant="secondary" size="sm" onClick={() => go({ name: "chat", sessionId: view.sessionId })}>
          {t("hatch::回到对话")}
          <ArrowRight />
        </Button>
      </section>
    );
  const names = promoted.map((id) => itemLabel(id));
  return (
    <section data-hatch-board aria-labelledby="hatch-board-title" className="mt-2 flex flex-col gap-2">
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1 px-1">
        <h2 id="hatch-board-title" className="m-0 text-ui font-semibold text-ink">
          {t("hatch::你的 Kumi")}
        </h2>
        <span className="text-caption text-ink-3">{progressText(view)}</span>
        {names.length > 0 && <span className="min-w-0 text-caption text-ink-3">{t("hatch::侧栏：{items}", { items: names.join(locale() === "en" ? ", " : "、") })}</span>}
      </div>
      <ul role="list" className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(min(100%,240px),1fr))] gap-2 p-0">
        {sections.map((kind) => (
          <Cell key={kind} kind={kind} view={view} pending={pending} fresh={!!SECTION_CELL[kind] && fresh.includes(SECTION_CELL[kind]!)} />
        ))}
      </ul>
    </section>
  );
}
