import { useEffect, useId, useState } from "react";
import { toast } from "sonner";
import { BookOpen, ChevronDown, Pencil, RotateCw, SlidersHorizontal } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectSeparator, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Slider } from "@/components/ui/slider";
import { Textarea } from "@/components/ui/textarea";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { OutlinePreferences } from "../../../../shared/plans/schema.ts";
import { methodologies } from "../api";
import { ACT_LABEL } from "../model";
import { CTA_CHOICES, CTA_LABEL, finalizePrefs, HEADING_MODE_LABEL, HEADING_MODES, headingModeOf, LEVEL_HINT, prefsMissingCustom, SLIDER_LABEL, SLIDERS, summarizePreferences, withPrefDefaults, type HeadingMode } from "../outlineModel";
import { SourcePicker, type PickedRef } from "../SourcePicker";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { usePlanEditor } from "./context";

const AUTO = "auto";

/**
 * 构成的生成设置（照 Ptengine OutlineSettings）：「方法」与「页面偏好」各一张卡，直接写出当前选择；点卡打开设置。
 * 改设置只保存、不立刻生成（避免一改就盖掉看板）：已有构成时保存后提示「按新设置重新生成」；
 * 换方法时直接问一句「按新方法重新生成构成？」（照 Ptengine schoolSwitchConfirm）。
 */
export function OutlineSettings() {
  const ed = usePlanEditor();
  const { record, editable } = ed;
  const prefs = withPrefDefaults(record.draft.outline.preferences);
  const [prefsOpen, setPrefsOpen] = useState(false);
  const [methodOpen, setMethodOpen] = useState(false);
  const [askRegen, setAskRegen] = useState<string | null>(null);
  const [presets, setPresets] = useState<{ id: string; slug: string; name: string }[]>([]);
  useEffect(() => {
    methodologies().then(setPresets, () => setPresets([]));
  }, []);
  const method = record.draft.intake.methodology ?? null;
  const methodName = !method
    ? t("交给 AI 判断")
    : method.startsWith("object:")
      ? record.teamMethod?.missing
        ? t("团队的方法（读不到了）")
        : record.teamMethod?.title || t("团队的方法")
      : (presets.find((p) => p.id === method)?.name ?? t("行业预设"));
  const hasOutline = record.draft.outline.sections.length > 0;
  const card = (label: string, value: string, Icon: typeof BookOpen, onClick: () => void, attr: string) => (
    <button
      type="button"
      onClick={onClick}
      disabled={!editable}
      className="group relative hit-area flex min-w-0 flex-1 items-start gap-3 rounded-lg border border-border-soft bg-surface px-4 py-3 text-left outline-none transition-colors duration-fast hover:border-border-strong focus-visible:shadow-focus disabled:cursor-default disabled:hover:border-border-soft"
      {...{ [attr]: "" }}
    >
      <Icon aria-hidden className="mt-0.5 size-4 shrink-0 text-ink-3" />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-micro text-ink-3">{label}</span>
        <span className="text-ui font-medium break-words text-ink">{value}</span>
      </span>
      {editable && <Pencil aria-hidden className="mt-0.5 size-3.5 shrink-0 text-ink-4 group-hover:text-ink-2" />}
    </button>
  );
  return (
    <div className="flex flex-col gap-2">
      <h3 className="m-0 text-ui font-semibold text-ink">{t("生成设置")}</h3>
      <p className="m-0 text-caption text-ink-3">{t("构成按这两项写：方法决定每块讲什么、怎么讲，页面偏好决定篇幅和文案的样子。改了只保存，重新生成时生效。")}</p>
      <div className="flex flex-col gap-2 md:flex-row">
        {card(t("方法"), methodName, BookOpen, () => setMethodOpen(true), "data-outline-method")}
        {card(t("页面偏好"), summarizePreferences(prefs), SlidersHorizontal, () => setPrefsOpen(true), "data-outline-prefs")}
      </div>
      {prefsOpen && (
        <PreferencesDialog
          initial={prefs}
          onClose={() => setPrefsOpen(false)}
          onSave={async (p) => {
            const ok = await ed.edit((d) => ({ outline: { ...d.outline, preferences: p } }));
            if (!ok) return;
            setPrefsOpen(false);
            if (hasOutline)
              toast.success(t("已保存页面偏好，重新生成构成时生效"), { action: { label: t("现在重新生成"), onClick: () => ed.askAi(t("按新的页面偏好重新生成构成提案（交提案给我逐项审阅）"), true) } });
            else toast.success(t("已保存页面偏好"));
          }}
        />
      )}
      {methodOpen && (
        <MethodologyDialog
          value={method}
          presets={presets}
          teamTitle={record.teamMethod?.title ?? ""}
          onClose={() => setMethodOpen(false)}
          onSave={async (next, name) => {
            if (next === method) return void setMethodOpen(false);
            const ok = await ed.edit((d) => ({ intake: { ...d.intake, methodology: next } }));
            if (!ok) return;
            setMethodOpen(false);
            if (hasOutline) setAskRegen(name);
            else toast.success(t("构成会按「{name}」来写", { name }));
          }}
        />
      )}
      <ConfirmDialog
        open={askRegen !== null}
        onClose={() => setAskRegen(null)}
        tone="primary"
        title={t("按「{name}」重新生成构成？", { name: askRegen ?? "" })}
        description={t("现在的构成是按之前的方法写的。重新生成会写成一份新提案，你逐项对照后再采用；不重新生成就先保留现在的。")}
        cancelLabel={t("先保留")}
        confirmLabel={t("重新生成")}
        onConfirm={async () => {
          const name = askRegen ?? "";
          ed.askAi(name === t("交给 AI 判断") ? t("不固定方法，按资料与页面类型重新组织构成提案（交提案给我逐项审阅）") : t("按「{name}」这套方法重新组织构成提案：区块的顺序、数量、信息量和侧重都照它来（交提案给我逐项审阅）", { name }), true);
        }}
      />
    </div>
  );
}

/**
 * 页面偏好（照 Ptengine OutlinePreferencesPanel）：页面长度 / 文案量 / 文案长度 / 内容取向四条五档滑轨，标题形式与按钮形式各三选一；
 * 选了「自定义」要写下想要的样子，没写不能保存（按钮旁说明缺哪一项）。
 */
function PreferencesDialog({ initial, onClose, onSave }: { initial: OutlinePreferences; onClose: () => void; onSave: (p: OutlinePreferences) => Promise<void> }) {
  const [p, setP] = useState<OutlinePreferences>(initial);
  const [mode, setMode] = useState<HeadingMode>(() => headingModeOf(initial));
  const [busy, setBusy] = useState(false);
  const ids = useId();
  const missing = prefsMissingCustom(p, mode);
  return (
    <Dialog open onOpenChange={(v) => !v && onClose()}>
      <DialogContent size="lg" data-outline-prefs-dialog>
        <DialogHeader>
          <DialogTitle>{t("页面偏好")}</DialogTitle>
          <DialogDescription>{t("先定页面的篇幅和文案的样子，构成与线框都照它来写。")}</DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-6">
          <div className="grid gap-x-8 gap-y-5 md:grid-cols-2">
            {SLIDERS.map(({ key, values }) => {
              const idx = (values as readonly string[]).indexOf(p[key]);
              const L = SLIDER_LABEL[key];
              return (
                <div key={key} className="flex flex-col gap-2" data-pref-slider={key}>
                  <div className="flex items-baseline justify-between gap-3">
                    <span id={`${ids}-${key}`} className="text-ui font-medium text-ink">
                      {L.label()}
                    </span>
                    <span className="text-caption text-ink-3">{LEVEL_HINT[key][p[key]]?.hint()}</span>
                  </div>
                  <Slider min={0} max={values.length - 1} step={1} steps={values.length} value={[Math.max(0, idx)]} onValueChange={([v]) => setP((x) => ({ ...x, [key]: values[v ?? 0] }))} aria-labelledby={`${ids}-${key}`} aria-valuetext={LEVEL_HINT[key][p[key]]?.hint()} />
                  <div className="flex justify-between text-micro text-ink-3">
                    <span>{L.min()}</span>
                    <span>{L.max()}</span>
                  </div>
                </div>
              );
            })}
          </div>
          <Choices
            label={t("标题形式")}
            value={mode}
            options={Object.keys(HEADING_MODES) as HeadingMode[]}
            labelOf={(o) => HEADING_MODE_LABEL[o]}
            onChange={(m) => (setMode(m), setP((x) => ({ ...x, headings: [...HEADING_MODES[m]] })))}
            custom={p.headingsCustom ?? ""}
            onCustom={(v) => setP((x) => ({ ...x, headingsCustom: v }))}
            placeholder={t("例如：标题上方一行讲好处，标题用名词收尾")}
            attr="headings"
          />
          <Choices
            label={t("按钮形式")}
            value={(CTA_CHOICES as readonly string[]).includes(p.cta) ? (p.cta as (typeof CTA_CHOICES)[number]) : "shortWithNote"}
            options={[...CTA_CHOICES]}
            labelOf={(o) => CTA_LABEL[o]}
            onChange={(c) => setP((x) => ({ ...x, cta: c }))}
            custom={p.ctaCustom ?? ""}
            onCustom={(v) => setP((x) => ({ ...x, ctaCustom: v }))}
            placeholder={t("例如：只写动作，旁边一行写价格")}
            attr="cta"
          />
        </DialogBody>
        <DialogFooter start={missing ? <span className="text-caption text-warn-fg">{missing === "headings" ? t("选了自定义标题形式，写一下想要的样子") : t("选了自定义按钮形式，写一下想要的样子")}</span> : undefined}>
          <Button variant="secondary" onClick={onClose}>
            {t("取消")}
          </Button>
          <Button
            disabled={!!missing || busy}
            onClick={async () => {
              setBusy(true);
              try {
                await onSave(finalizePrefs(p, mode));
              } finally {
                setBusy(false);
              }
            }}
            data-prefs-save
          >
            {t("保存")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Choices<T extends string>({
  label,
  value,
  options,
  labelOf,
  onChange,
  custom,
  onCustom,
  placeholder,
  attr,
}: {
  label: string;
  value: T;
  options: T[];
  labelOf: (o: T) => { label: () => string; example: () => string };
  onChange: (v: T) => void;
  custom: string;
  onCustom: (v: string) => void;
  placeholder: string;
  attr: string;
}) {
  const name = useId();
  return (
    <fieldset className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0" data-pref-choice={attr}>
      <legend className="mb-2 p-0 text-ui font-medium text-ink">{label}</legend>
      <div className="grid gap-2 md:grid-cols-3">
        {options.map((o) => {
          const on = o === value;
          return (
            <label key={o} className={cn("flex min-w-0 cursor-pointer items-start gap-2 rounded-lg border px-3 py-2.5 transition-colors duration-fast has-[:focus-visible]:shadow-focus", on ? "border-ink" : "border-border-soft hover:border-border-strong")}>
              <input type="radio" name={name} value={o} checked={on} onChange={() => onChange(o)} className="mt-1 accent-current" />
              <span className="flex min-w-0 flex-1 flex-col gap-1">
                <span className="text-ui font-medium text-ink">{labelOf(o).label()}</span>
                {o === "custom" && on ? (
                  <Input autoFocus value={custom} maxLength={200} onChange={(e) => onCustom(e.target.value)} placeholder={placeholder} aria-label={t("{label}：自定义", { label })} className="h-8 text-caption" />
                ) : (
                  <span className="text-caption text-ink-3">{labelOf(o).example()}</span>
                )}
              </span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

/** 方法（ノウハウ / Playbook）：交给 AI 判断 / 团队的方法（本体里的背景记录）/ 16 个行业预设 */
function MethodologyDialog({ value, presets, teamTitle, onClose, onSave }: { value: string | null; presets: { id: string; name: string }[]; teamTitle: string; onClose: () => void; onSave: (v: string | null, name: string) => Promise<void> }) {
  const [v, setV] = useState<string>(value ?? AUTO);
  const [team, setTeam] = useState<PickedRef | null>(value?.startsWith("object:") ? ({ kind: "object", id: value.slice(7), title: teamTitle } as PickedRef) : null);
  const [picker, setPicker] = useState(false);
  const [busy, setBusy] = useState(false);
  const id = useId();
  const nameOf = (x: string) => (x === AUTO ? t("交给 AI 判断") : x === "team" ? team?.title || t("团队的方法") : (presets.find((p) => p.id === x)?.name ?? x));
  const current = v.startsWith("object:") ? "team" : v;
  return (
    <>
      <Dialog open={!picker} onOpenChange={(o) => !o && !picker && onClose()}>
        <DialogContent size="sm" data-outline-method-dialog>
          <DialogHeader>
            <DialogTitle>{t("方法")}</DialogTitle>
            <DialogDescription>{t("构成照哪套方法写：区块的顺序、数量、信息量和侧重。不选就交给 AI 按资料与页面类型判断。")}</DialogDescription>
          </DialogHeader>
          <DialogBody className="flex flex-col gap-2">
            <label htmlFor={id} className="text-caption text-ink-2">
              {t("方法")}
            </label>
            <Select
              value={current}
              onValueChange={(x) => {
                if (x === "team") return void setPicker(true);
                setV(x);
              }}
            >
              <SelectTrigger id={id} data-method-select>
                <SelectValue>{nameOf(current)}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={AUTO} hint={t("按资料与页面类型挑构成的写法")}>
                  {t("交给 AI 判断")}
                </SelectItem>
                <SelectItem value="team" hint={t("从本体的背景记录里挑团队自己的方法")}>
                  {team ? team.title : t("团队的方法…")}
                </SelectItem>
                {presets.length > 0 && (
                  <>
                    <SelectSeparator />
                    <SelectGroup>
                      <SelectLabel>{t("行业预设")}</SelectLabel>
                      {presets.map((p) => (
                        <SelectItem key={p.id} value={p.id}>
                          {p.name}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </>
                )}
              </SelectContent>
            </Select>
            {current === "team" && team && (
              <Button variant="ghost" size="sm" className="self-start" onClick={() => setPicker(true)}>
                {t("换一条团队的方法…")}
              </Button>
            )}
          </DialogBody>
          <DialogFooter>
            <Button variant="secondary" onClick={onClose}>
              {t("取消")}
            </Button>
            <Button
              disabled={busy || (current === "team" && !team?.id)}
              onClick={async () => {
                setBusy(true);
                try {
                  const next = current === AUTO ? null : current === "team" ? `object:${team!.id}` : current;
                  await onSave(next, nameOf(current));
                } finally {
                  setBusy(false);
                }
              }}
              data-method-save
            >
              {t("保存")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <SourcePicker
        open={picker}
        onClose={() => setPicker(false)}
        title={t("挑团队的方法")}
        description={t("团队记在本体里的做法（背景记录）：构成按它来写。")}
        value={team ? [team] : []}
        single
        contextOnly
        onChange={(list) => {
          const m = list[0] ?? null;
          if (m) {
            setTeam(m);
            setV(`object:${m.id}`);
          }
        }}
      />
    </>
  );
}

/**
 * 整体重新生成（构成：增加 / 精简 / 重新生成 / 自定义；线框：丰富 / 精简 / 重新生成 / 自定义）：
 * 交给右边的 AI，写成一份提案，回来在差异审阅 / 逐块对照里采用。
 */
export function RegenerateMenu({ act, disabled }: { act: "outline" | "wireframe"; disabled?: boolean }) {
  const ed = usePlanEditor();
  const [custom, setCustom] = useState(false);
  const [text, setText] = useState("");
  const name = ACT_LABEL[act]();
  const items =
    act === "outline"
      ? [
          { key: "more", label: t("增加区块"), msg: t("请重新生成构成提案：区块多一些，每块的要点更丰富、更细（交提案给我逐项审阅）。") },
          { key: "less", label: t("精简区块"), msg: t("请重新生成构成提案：区块少一些，只留必需的，要点更精炼（交提案给我逐项审阅）。") },
        ]
      : [
          { key: "more", label: t("更丰富"), msg: t("请重新画线框：每块的版面更丰富——多用图位、列表和对比，信息层次更清楚（文案仍照构成，交提案给我逐块对照）。") },
          { key: "less", label: t("更精简"), msg: t("请重新画线框：每块的版面更精简——留白多一些、元素少一些（文案仍照构成，交提案给我逐块对照）。") },
        ];
  const send = (msg: string) => ed.askAi(msg, true);
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="secondary" size="sm" disabled={disabled} data-regenerate-menu={act}>
            <RotateCw />
            {t("重新生成")}
            <ChevronDown className="size-3.5" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56">
          {items.map((i) => (
            <DropdownMenuItem key={i.key} onSelect={() => send(i.msg)} data-regenerate={i.key}>
              {i.label}
            </DropdownMenuItem>
          ))}
          <DropdownMenuItem onSelect={() => send(act === "outline" ? t("请重新生成构成提案（交提案给我逐项审阅）。") : t("请按构成重新画线框（交提案给我逐块对照）。"))} data-regenerate="plain">
            {t("直接重新生成")}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => setCustom(true)} data-regenerate="custom">
            {t("自定义…")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <Dialog open={custom} onOpenChange={(v) => !v && setCustom(false)}>
        <DialogContent size="sm" data-regenerate-custom>
          <DialogHeader>
            <DialogTitle>{t("按你的要求重新生成{act}", { act: name })}</DialogTitle>
            <DialogDescription>{t("写下要怎么调整；留空就直接重新生成。生成的是提案，你对照后再采用。")}</DialogDescription>
          </DialogHeader>
          <DialogBody>
            <Textarea autoFocus value={text} onChange={(e) => setText(e.target.value)} rows={4} maxLength={1000} aria-label={t("怎么调整")} placeholder={act === "outline" ? t("例如：把价格放到用户之声后面，FAQ 多两条") : t("例如：首屏用左文右图，比较那块用表格")} />
          </DialogBody>
          <DialogFooter>
            <Button variant="secondary" onClick={() => setCustom(false)}>
              {t("取消")}
            </Button>
            <Button
              onClick={() => {
                const v = text.trim();
                setCustom(false);
                setText("");
                send(
                  act === "outline"
                    ? v
                      ? t("请按下面的要求重新生成构成提案（交提案给我逐项审阅）：{text}", { text: v })
                      : t("请重新生成构成提案（交提案给我逐项审阅）。")
                    : v
                      ? t("请按下面的要求重新画线框（文案仍照构成，交提案给我逐块对照）：{text}", { text: v })
                      : t("请按构成重新画线框（交提案给我逐块对照）。"),
                );
              }}
              data-regenerate-send
            >
              {t("重新生成")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
