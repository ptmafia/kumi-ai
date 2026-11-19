import { Play } from "lucide-react";
import type { AnimationPhase, AnimationView, Easing, EmphasisSpec, EntranceSpec, HoverSpec, LoopSpec, LpEditorHandle, PhaseSpec } from "@ptengine/lp-editor";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Select } from "./locked";
import { Switch } from "@/components/ui/switch";
import { t } from "@/lib/i18n";
import { EMPHASIS_EFFECTS, ENTRANCE_EFFECTS, HOVER_EFFECTS, LOOP_EFFECTS } from "../../../../../shared/landing-pages/editorStyle.ts";

type Phase = Exclude<AnimationPhase, "exit">;
/** 落地页里能用的四个阶段（退场没有触发时机，不放；发布产物里的运行时见 server/landing-pages/compile.ts animationRuntime） */
const PHASES: Phase[] = ["entrance", "emphasis", "loop", "hover"];

const DEFAULTS: { [K in Phase]: PhaseSpec } = {
  entrance: { effect: "fade", duration: 500, delay: 0, easing: "smooth" } satisfies EntranceSpec,
  emphasis: { effect: "scale", duration: 600, delay: 0, easing: "spring", intensity: 1.2, repeat: "1", direction: "normal" } satisfies EmphasisSpec,
  loop: { effect: "float-y", duration: 2000, easing: "linear" } satisfies LoopSpec,
  hover: { effect: "grow", duration: 200 } satisfies HoverSpec,
};

function phaseLabel(p: Phase): { title: string; hint: string } {
  switch (p) {
    case "entrance":
      return { title: t("入场"), hint: t("滚到这里时出现") };
    case "emphasis":
      return { title: t("强调"), hint: t("出现后再动一下，吸引注意") };
    case "loop":
      return { title: t("循环"), hint: t("一直轻轻地动") };
    case "hover":
      return { title: t("悬停"), hint: t("鼠标移上去时的反馈") };
  }
}

/** 每个阶段的效果：取值在 shared（写进页面的值），显示名按同样的顺序 */
function effects(p: Phase): [string, string][] {
  const zip = (values: readonly string[], labels: string[]) => values.map((v, i) => [v, labels[i] ?? v] as [string, string]);
  switch (p) {
    case "entrance":
      return zip(ENTRANCE_EFFECTS, [t("淡入"), t("从下滑入"), t("从上滑入"), t("从左滑入"), t("从右滑入"), t("放大出现")]);
    case "emphasis":
      return zip(EMPHASIS_EFFECTS, [t("放大"), t("抖动"), t("闪烁"), t("心跳")]);
    case "loop":
      return zip(LOOP_EFFECTS, [t("上下浮动"), t("左右浮动"), t("呼吸"), t("旋转")]);
    case "hover":
      return zip(HOVER_EFFECTS, [t("放大"), t("上浮"), t("加阴影"), t("变暗")]);
  }
}

const EASINGS = (): [Easing, string][] => [
  ["smooth", t("平滑")],
  ["standard", t("标准")],
  ["spring", t("弹性")],
  ["linear", t("匀速")],
];

/**
 * 动画页签（inspectorSlot 的 animation）：入场 / 强调 / 循环 / 悬停，每个阶段开关 + 效果 + 时长 / 延迟 / 缓动；两端共享（不分 PC / 手机）。
 * 改完在画布里回放一次；「预览全部」按入场 → 强调 → 循环播一遍。
 */
export function AnimationPanel({ handle }: { handle: LpEditorHandle }) {
  const id = handle.inspector().targetId;
  if (!id) return null;
  const view: AnimationView = handle.animationOf(id);
  const anyOn = PHASES.some((p) => view[p]);
  return (
    <div className="flex flex-col gap-3 px-3 py-3" data-lp-animation-panel>
      {PHASES.map((p) => (
        <PhaseRow key={p} handle={handle} id={id} phase={p} spec={view[p]} />
      ))}
      <Button variant="secondary" size="sm" disabled={!anyOn} onClick={() => handle.previewSequence(id)} data-lp-anim-preview>
        <Play />
        {t("预览全部")}
      </Button>
    </div>
  );
}

function PhaseRow({ handle, id, phase, spec }: { handle: LpEditorHandle; id: string; phase: Phase; spec: PhaseSpec | null }) {
  const label = phaseLabel(phase);
  const set = (next: PhaseSpec | null) => handle.setAnimation(id, phase, next);
  const patch = (p: Record<string, unknown>) => spec && set({ ...spec, ...p } as PhaseSpec);
  const num = (v: string, min: number, max: number) => Math.max(min, Math.min(max, Math.round(Number(v) || 0)));
  return (
    <section className="flex flex-col gap-2 rounded-md border border-border-soft px-2.5 py-2" data-lp-anim-phase={phase}>
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1">
          <p className="m-0 text-caption font-medium text-ink">{label.title}</p>
          <p className="m-0 text-micro text-ink-3">{label.hint}</p>
        </div>
        {spec && (
          <Button variant="ghost" size="icon-sm" className="size-6" aria-label={t("播放一次")} title={t("播放一次")} onClick={() => handle.playAnimation(id, phase)}>
            <Play className="size-3.5" />
          </Button>
        )}
        <Switch checked={!!spec} onCheckedChange={(on) => set(on ? DEFAULTS[phase] : null)} aria-label={label.title} data-lp-anim-toggle={phase} />
      </div>
      {spec && (
        <div className="grid grid-cols-2 gap-2">
          <Select value={spec.effect} onValueChange={(v) => patch({ effect: v })}>
            <SelectTrigger className="col-span-2 h-7 text-caption" aria-label={t("效果")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {effects(phase).map(([v, l]) => (
                <SelectItem key={v} value={v}>
                  {l}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <NumberField label={t("时长（毫秒）")} value={spec.duration} onCommit={(v) => patch({ duration: num(v, 50, 10000) })} />
          {"delay" in spec && <NumberField label={t("延迟（毫秒）")} value={spec.delay} onCommit={(v) => patch({ delay: num(v, 0, 10000) })} />}
          {"easing" in spec && (
            <Select value={spec.easing} onValueChange={(v) => patch({ easing: v })}>
              <SelectTrigger className="h-7 text-caption" aria-label={t("缓动")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {EASINGS().map(([v, l]) => (
                  <SelectItem key={v} value={v}>
                    {l}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          {phase === "emphasis" && "repeat" in spec && (
            <Select value={spec.repeat} onValueChange={(v) => patch({ repeat: v })}>
              <SelectTrigger className="h-7 text-caption" aria-label={t("次数")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="1">{t("1 次")}</SelectItem>
                <SelectItem value="2">{t("2 次")}</SelectItem>
                <SelectItem value="3">{t("3 次")}</SelectItem>
                <SelectItem value="infinite">{t("一直")}</SelectItem>
              </SelectContent>
            </Select>
          )}
        </div>
      )}
    </section>
  );
}

function NumberField({ label, value, onCommit }: { label: string; value: number; onCommit: (v: string) => void }) {
  return (
    <label className="flex flex-col gap-0.5 text-micro text-ink-3">
      {label}
      <Input
        key={value}
        className="h-7 text-caption"
        inputMode="numeric"
        defaultValue={String(value)}
        onBlur={(e) => e.target.value !== String(value) && onCommit(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
      />
    </label>
  );
}
