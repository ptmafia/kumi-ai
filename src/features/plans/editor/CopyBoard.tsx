import { useState } from "react";
import { Check, Plus, Star, Tags, X } from "lucide-react";
import { FilterChips } from "@/components/FilterChips";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { COPY_USES, resolveCoreCopyId, type CopyUse, type Messaging, type PlanCopy } from "../../../../shared/plans/schema.ts";
import { COPY_USE_LABEL, COPY_ZONE_LABEL, copyUseCounts, copyZones, toggleTarget, type CopyAction, type CopyZone } from "../model";
import { InlineText } from "./InlineText";
import { TaskFailure } from "./AiDialogs";
import type { PlanAiTask } from "../api";

const ZONE_EMPTY: Record<CopyZone, () => string> = {
  adopted: () => t("还没有采用的文案。在候选里点对勾采用，采用的会当后续区块的标题。"),
  candidate: () => t("候选都处理完了。还要更多就再来 20 条。"),
  avoided: () => t("点了叉的文案会放在这里，类似的说法以后不会再写。"),
};
/** 「再来 20 条」的常用方向（照 Ptengine directionPresets） */
const PRESETS = [() => t("更口语、更像日常说话"), () => t("多写具体的使用场景"), () => t("突出成分和依据"), () => t("突出价格和性价比"), () => t("更有情绪、更打动人"), () => t("用提问的形式开头")];

/**
 * 03 价值主张（照 Ptengine CatchCopyList）：采用 / 候选 / 避免三区。星 = 核心价值主张（首屏，排在采用区第一，默认第一条），对勾 = 采用，叉 = 避免，再点一次退回候选；
 * 编号跟着生成顺序、换区不变号；顶上按用途筛（三区一起筛）。「再来 20 条」先问方向（可以留空），在后台写，离开再回来也能看到结果。
 * readOnly：候选里的文案（还没采用这份候选）、只读者。
 */
export function CopyBoard({
  m,
  readOnly,
  adding,
  addFailed,
  classifyFailed,
  classifying,
  onAction,
  onAdd,
  onClassify,
}: {
  m: Messaging;
  readOnly: boolean;
  adding: boolean;
  /** 这批文案 / 补用途失败的任务（说明原因；没有模型连接时给「去配模型」） */
  addFailed: PlanAiTask | null;
  classifyFailed: PlanAiTask | null;
  classifying: boolean;
  onAction: (a: CopyAction) => void;
  onAdd: (direction: string) => Promise<void>;
  onClassify: () => void;
}) {
  const [use, setUse] = useState<CopyUse | "all">("all");
  const [asking, setAsking] = useState(false);
  const core = resolveCoreCopyId(m);
  const zones = copyZones(m, use === "all" ? null : use);
  const counts = copyUseCounts(m.copies);
  const untagged = m.copies.filter((c) => !c.use).length;
  const card = ({ copy: c, no }: { copy: PlanCopy; no: number }) => {
    const isCore = c.id === core;
    const zone: CopyZone = isCore ? "adopted" : c.status;
    const idx = m.copies.indexOf(c);
    const action = (label: string, Icon: typeof Star, pressed: boolean, onClick: () => void, disabled = false) => (
      <Button variant="ghost" size="icon-sm" aria-label={label} title={label} aria-pressed={pressed} disabled={disabled} onClick={onClick} className={cn(pressed && "bg-selected text-ink")}>
        <Icon className={cn(Icon === Star && pressed && "fill-current")} />
      </Button>
    );
    return (
      <li key={c.id} data-copy={c.id} data-copy-zone-of={zone}>
        <div className={cn("group/copy relative flex h-full flex-col gap-1 rounded-lg border bg-surface px-4 py-3 transition-colors duration-fast", isCore ? "border-accent-ink ring-1 ring-accent-ink" : "border-border-soft hover:border-border-strong")}>
          <div className="flex h-5 items-center gap-2 text-micro text-ink-3">
            <span className="font-semibold text-accent-ink tabular-nums">{String(no).padStart(2, "0")}</span>
            {isCore && <span className="rounded-full bg-accent-soft px-1.5 text-accent-ink">{t("核心价值主张 · 首屏")}</span>}
            {c.use && <span className="rounded-full bg-surface-2 px-1.5">{COPY_USE_LABEL[c.use]()}</span>}
          </div>
          {!readOnly && (
            <div className="absolute top-2 right-2 flex items-center gap-0.5 rounded-md border border-border-soft bg-surface p-0.5 opacity-100 shadow-pop transition-opacity duration-fast md:opacity-0 md:group-hover/copy:opacity-100 md:group-focus-within/copy:opacity-100" role="toolbar" aria-label={t("第 {n} 条文案的操作", { n: no })}>
              {action(t("设置为核心价值主张"), Star, isCore, () => !isCore && onAction({ id: c.id, to: "core" }))}
              {action(t("plan-copy::采用"), Check, zone === "adopted", () => onAction({ id: c.id, to: toggleTarget(zone, "adopted") }), isCore)}
              {action(t("plan-copy::避免"), X, zone === "avoided", () => onAction({ id: c.id, to: toggleTarget(zone, "avoided") }), isCore)}
            </div>
          )}
          <div className={cn(zone === "avoided" && "opacity-50")}>
            <InlineText path={`/messaging/copies/${idx}/text`} value={c.text} label={t("第 {n} 条文案的标题", { n: no })} readOnly={readOnly} className={cn("text-ui font-semibold text-ink", zone === "avoided" && "line-through")} />
            {(c.subhead || !readOnly) && <InlineText path={`/messaging/copies/${idx}/subhead`} value={c.subhead ?? ""} label={t("第 {n} 条文案的副标", { n: no })} readOnly={readOnly} className="text-caption text-ink-2" placeholder={t("（没有副标）")} />}
          </div>
        </div>
      </li>
    );
  };
  const zone = (z: CopyZone, tail?: React.ReactNode) => {
    const list = zones[z];
    return (
      <div data-copy-zone={z} className="flex flex-col gap-2">
        <div className="flex items-baseline gap-2">
          <h4 className="m-0 text-ui font-semibold text-ink">{COPY_ZONE_LABEL[z]()}</h4>
          <span className="text-caption text-ink-3 tabular-nums">{list.length}</span>
        </div>
        {list.length === 0 && !tail ? (
          <p className="m-0 rounded-lg border border-dashed border-border-strong px-4 py-3 text-caption text-ink-3">{ZONE_EMPTY[z]()}</p>
        ) : (
          <ul className="m-0 grid list-none grid-cols-1 gap-2 p-0 lg:grid-cols-2">
            {list.map(card)}
            {tail}
          </ul>
        )}
      </div>
    );
  };
  const skeletons = adding
    ? Array.from({ length: 4 }, (_, i) => (
        <li key={`adding-${i}`} className="flex h-24 items-center gap-2 rounded-lg border border-border-soft bg-surface px-4">
          <Skeleton className="h-4 flex-1" />
          {i === 0 && <Spinner label={t("正在写下一批…")} className="size-3.5" />}
        </li>
      ))
    : undefined;
  return (
    <div className="flex flex-col gap-4" data-copy-board>
      {m.copies.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <FilterChips
            aria-label={t("按用途筛选")}
            value={use}
            onChange={setUse}
            options={[{ value: "all", label: t("plan-copy::全部"), count: m.copies.length }, ...COPY_USES.filter((u) => counts[u] > 0).map((u) => ({ value: u, label: COPY_USE_LABEL[u](), count: counts[u] }))]}
          />
          {!readOnly && untagged > 0 && (
            <Button variant="ghost" size="sm" onClick={onClassify} disabled={classifying} data-copy-classify>
              {classifying ? <Spinner className="size-3.5" /> : <Tags />}
              {t("给 {n} 条补用途", { n: untagged })}
            </Button>
          )}
        </div>
      )}
      {!readOnly && classifyFailed && <TaskFailure task={{ ...classifyFailed, error: t("没能补上用途：{error}", { error: classifyFailed.error ?? "" }) }} onRetry={onClassify} />}
      {zone("adopted")}
      {zone("candidate", skeletons)}
      {!readOnly &&
        (addFailed ? (
          <TaskFailure task={{ ...addFailed, error: t("这批文案没写出来：{error}", { error: addFailed.error ?? "" }) }} onRetry={() => setAsking(true)} />
        ) : (
          !adding && (
            <Button variant="secondary" onClick={() => setAsking(true)} disabled={!m.personas.length} className="w-full border-dashed" data-copy-add title={!m.personas.length ? t("先有画像（采用诉求设计的提案）再写文案") : undefined}>
              <Plus />
              {t("再来 20 条")}
            </Button>
          )
        ))}
      {zone("avoided")}
      <DirectionDialog open={asking} onClose={() => setAsking(false)} onSubmit={onAdd} />
    </div>
  );
}

/** 「再来 20 条」先问方向（可以留空；照 Ptengine CatchCopyDirectionDialog） */
function DirectionDialog({ open, onClose, onSubmit }: { open: boolean; onClose: () => void; onSubmit: (direction: string) => Promise<void> }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    try {
      await onSubmit(text.trim());
      setText("");
      onClose();
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={(v) => !v && !busy && onClose()}>
      <DialogContent size="md" data-copy-direction>
        <DialogHeader>
          <DialogTitle>{t("这一批想往什么方向写？")}</DialogTitle>
          <DialogDescription>{t("写下方向，AI 按它再写 20 条；留空就照常写不同角度的。")}</DialogDescription>
        </DialogHeader>
        <DialogBody>
          <Textarea
            autoFocus
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={3}
            maxLength={500}
            aria-label={t("方向")}
            placeholder={t("例如：更口语一点，多写早上赶时间的场景")}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void submit();
            }}
          />
          <div className="flex flex-wrap gap-1.5">
            {PRESETS.map((p) => (
              <Button key={p()} variant="secondary" size="sm" onClick={() => setText((cur) => (cur.trim() ? `${cur.trim()}${t("plan-sentence::、")}${p()}` : p()))}>
                {p()}
              </Button>
            ))}
          </div>
        </DialogBody>
        <DialogFooter>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            {t("取消")}
          </Button>
          <Button onClick={() => void submit()} disabled={busy} data-copy-direction-submit>
            {busy && <Spinner className="size-3.5" />}
            {text.trim() ? t("按这个方向写") : t("不限方向，直接写")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
