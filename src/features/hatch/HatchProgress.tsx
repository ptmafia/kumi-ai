/**
 * 侧栏顶部的名字与成长环（孵化你的 Kumi，所有者；2026-10-26 孵化闭环 docs/superpowers/specs/2026-10-26-r-design.md）：
 * 左边一个围着名字首字的环（界面、连接、本体、规则四段），右边名字与「孵化中 · 2 / 4」/「还差真实数据 · 1 / 4」/「还差规则 · 3 / 4」/
 * 「已孵化 · 日期」。四样都是真的时环在 12 点合上（只播一次），下面多一行「看看它是怎么长出来的 →」（点过收起）。7 天后不再出现（服务端 hatchView 决定）。
 * 点整行：孵化中回到「开始使用 Kumi」，已孵化去诞生记录。悬停 300ms / ↓ / 点环：一张卡列出四格（是什么、还差什么、点了就去做）。
 * 窄屏抽屉里卡片在原地展开（没有悬停，右边也放不下）。
 */
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { ArrowRight } from "lucide-react";
import { HATCH_CELLS, type HatchCell, type HatchView } from "../../../shared/hatch.ts";
import { t } from "@/lib/i18n";
import { go } from "@/app/useRoute";
import { useIsNew } from "@/features/ui-config/live";
import { useViewport } from "@/lib/useViewport";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { CELL_LABEL, birthSeen, cardFooter, cardLine, cellState, markBirthSeen, progressText, rowAria, type RingState } from "./model";
import { HatchRing, HatchSegmentIcon } from "./HatchRing";
import { openBirth, useHatchClosing } from "./live";

const local = () => {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
};
const HOVER_OPEN_MS = 300;
const HOVER_CLOSE_MS = 150;

/** 刚亮的格子（任意一格）：环外淡淡亮一下强调色（data-ring-new，约 0.8 秒淡出；合环时不叠加） */
function useAnyNew() {
  const a = useIsNew("hatch:ui");
  const b = useIsNew("hatch:connection");
  const c = useIsNew("hatch:ontology");
  const d = useIsNew("hatch:rule");
  return a || b || c || d;
}

export function HatchProgress({ view, fresh, ws }: { view: HatchView; fresh: HatchCell[]; ws: string }) {
  const { closing, swapped, announce } = useHatchClosing(ws, view);
  const isNew = useAnyNew();
  const narrow = useViewport() === "narrow";
  const [open, setOpen] = useState(false);
  const [hot, setHot] = useState<HatchCell | null>(null);
  const [seen, setSeen] = useState(() => birthSeen(local(), ws));
  useEffect(() => setSeen(birthSeen(local(), ws)), [ws]);
  const viaKeys = useRef(false);
  const rowRef = useRef<HTMLButtonElement>(null);
  const items = useRef<(HTMLButtonElement | null)[]>([]);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const hatched = view.phase === "hatched";
  // 合上前（动画的前 960ms）还写合上前的样子
  const shown: HatchView = hatched && !swapped ? { ...view, phase: "hatching", lit: Math.max(0, view.lit - 1) } : view;
  const states = Object.fromEntries(HATCH_CELLS.map((c) => [c, cellState(view, c)])) as Record<HatchCell, RingState>;
  // 合上时补上的那一段：这次浏览器会话里最后长出来的；不知道时是规则（缺口正好在 12 点）
  const drawCell = [...HATCH_CELLS].reverse().find((c) => fresh.includes(c)) ?? "rule";
  const firstMissing = Math.max(0, HATCH_CELLS.findIndex((c) => view.cells[c] !== "lit"));

  const toBirth = () => {
    markBirthSeen(local(), ws);
    setSeen(true);
    setOpen(false);
    openBirth(view.sessionId);
  };
  const onRow = () => (hatched ? toBirth() : go({ name: "chat", sessionId: view.sessionId }));

  const show = (keys: boolean) => {
    viaKeys.current = keys;
    setOpen(true);
    if (keys) requestAnimationFrame(() => items.current[firstMissing]?.focus());
  };
  const close = () => {
    setOpen(false);
    setHot(null);
    if (viaKeys.current) rowRef.current?.focus();
    viaKeys.current = false;
  };
  const hoverIn = (e: PointerEvent) => {
    if (e.pointerType !== "mouse" || narrow) return;
    clearTimeout(timer.current);
    if (!open) timer.current = setTimeout(() => show(false), HOVER_OPEN_MS);
  };
  const hoverOut = (e: PointerEvent) => {
    if (e.pointerType !== "mouse" || narrow) return;
    clearTimeout(timer.current);
    if (!viaKeys.current) timer.current = setTimeout(() => setOpen(false), HOVER_CLOSE_MS);
  };
  const onRowKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key !== "ArrowDown" || e.altKey || e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    show(true);
  };
  const onItemKey = (e: KeyboardEvent<HTMLButtonElement>, i: number) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const n = HATCH_CELLS.length;
      items.current[(i + (e.key === "ArrowDown" ? 1 : n - 1)) % n]?.focus();
    } else if (e.key === "Escape" && narrow) {
      e.preventDefault();
      close();
    }
  };
  // 指着环上的哪一段：卡里那一行高亮（按角度，12 点起顺时针）
  const onRingMove = (e: PointerEvent<HTMLElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const deg = (Math.atan2(e.clientY - (r.top + r.height / 2), e.clientX - (r.left + r.width / 2)) * 180) / Math.PI + 90;
    setHot(HATCH_CELLS[Math.floor(((deg + 360) % 360) / 90)]!);
  };

  const card = (
    <div data-hatch-parts className="flex flex-col gap-1.5">
      <p className="m-0 px-1.5 text-micro font-medium text-ink-3">{t("hatch::你的 Kumi · 四个部分")}</p>
      <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
        {HATCH_CELLS.map((c, i) => {
          const line = cardLine(c, view);
          return (
            <li key={c}>
              <button
                ref={(el) => void (items.current[i] = el)}
                type="button"
                data-hatch-card-cell={c}
                data-hot={hot === c ? "" : undefined}
                onKeyDown={(e) => onItemKey(e, i)}
                onPointerEnter={() => setHot(c)}
                onFocus={() => setHot(c)}
                onClick={() => {
                  setOpen(false);
                  if (line.action) go(line.action.route);
                }}
                className="flex w-full min-w-0 items-start gap-2 rounded-md px-1.5 py-1.5 text-left outline-none transition-colors duration-fast ease-standard hover:bg-hover focus-visible:shadow-focus data-[hot]:bg-hover"
              >
                <span className="mt-0.5 inline-flex">
                  <HatchSegmentIcon cell={c} state={line.state} />
                </span>
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="text-caption text-ink">
                    <span className="font-medium">{t(CELL_LABEL[c])}</span>
                    <span className="text-ink-3"> · {line.status}</span>
                  </span>
                  <span className="text-caption break-words text-ink-2">{line.text}</span>
                </span>
                {line.action && (
                  <span className="mt-0.5 inline-flex max-w-[45%] shrink-0 items-center gap-0.5 text-right text-micro font-medium text-accent-ink">
                    {line.action.label}
                    <ArrowRight aria-hidden className="size-3 shrink-0" />
                  </span>
                )}
              </button>
            </li>
          );
        })}
      </ul>
      {hatched ? (
        <button type="button" onClick={toBirth} className="relative hit-area self-start rounded-md px-1.5 text-caption font-medium text-accent-ink outline-none hover:underline focus-visible:shadow-focus">
          {t("hatch::看诞生记录")} →
        </button>
      ) : (
        <p className="m-0 px-1.5 text-micro break-words text-ink-3">{cardFooter(view)}</p>
      )}
    </div>
  );

  return (
    <div data-hatch-progress className="mb-1.5" onPointerEnter={hoverIn} onPointerLeave={hoverOut}>
      <Popover open={open && !narrow} onOpenChange={(o) => (o ? setOpen(true) : close())} modal={false}>
        <PopoverAnchor asChild>
          <div className="flex w-full min-w-0 items-center gap-2.5 rounded-md px-2 py-1.5 transition-colors duration-fast ease-standard hover:bg-selected/60">
            {/* 点环：展开四格的卡（手机上没有悬停也没有方向键，就靠它：窄屏时进 Tab 顺序、读屏读得到）；宽屏键盘从整行按 ↓ 打开，环不进 Tab 顺序 */}
            <button
              type="button"
              tabIndex={narrow ? 0 : -1}
              aria-hidden={narrow ? undefined : true}
              aria-label={narrow ? t("hatch::你的 Kumi · 四个部分") : undefined}
              aria-expanded={narrow ? open : undefined}
              data-hatch-ring-button
              data-ring-new={isNew && !closing ? "" : undefined}
              onClick={() => (open ? close() : show(false))}
              onPointerMove={(e) => e.pointerType === "mouse" && open && onRingMove(e)}
              className="relative hit-area -m-0.5 inline-flex rounded-full p-0.5 outline-none focus-visible:shadow-focus max-md:[--hit-min:44px]"
            >
              <HatchRing name={view.name} states={states} closed={hatched} closing={closing} drawCell={drawCell} hot={open ? hot : null} />
            </button>
            <button
              ref={rowRef}
              type="button"
              data-hatch-row
              aria-label={rowAria(shown)}
              aria-keyshortcuts={narrow ? undefined : "ArrowDown"}
              onClick={onRow}
              onKeyDown={onRowKey}
              className="relative hit-area flex min-w-0 flex-1 flex-col gap-0.5 rounded-md text-left outline-none focus-visible:shadow-focus"
            >
              <span className="w-full truncate text-ui font-semibold text-ink" title={view.name}>
                {view.name}
              </span>
              <span data-hatch-text className="w-full truncate text-micro text-ink-3">
                {progressText(shown)}
              </span>
            </button>
          </div>
        </PopoverAnchor>
        <PopoverContent
          side="right"
          align="start"
          sideOffset={10}
          className="w-80 p-1.5"
          onOpenAutoFocus={(e) => e.preventDefault()}
          onCloseAutoFocus={(e) => e.preventDefault()}
          onEscapeKeyDown={() => close()}
          onPointerEnter={() => clearTimeout(timer.current)}
          onPointerLeave={hoverOut}
        >
          {card}
        </PopoverContent>
      </Popover>
      {narrow && open && <div className="mx-1 mt-1 rounded-lg border border-border-soft bg-surface p-1.5">{card}</div>}
      {hatched && swapped && !seen && !(narrow && open) && (
        <button type="button" data-hatch-birth-link onClick={toBirth} className="relative hit-area mt-0.5 ml-[48px] flex items-center gap-1 rounded-md px-0.5 text-caption font-medium text-accent-ink outline-none hover:underline focus-visible:shadow-focus">
          {t("hatch::看看它是怎么长出来的")}
          <ArrowRight aria-hidden className="size-3.5" />
        </button>
      )}
      <span role="status" aria-live="polite" className="sr-only">
        {announce}
      </span>
    </div>
  );
}
