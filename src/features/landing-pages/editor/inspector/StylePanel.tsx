import { useEffect, useMemo, useRef, useState } from "react";
import { Palette, Unlink2 } from "lucide-react";
import type { LpEditorHandle, PanelPropertyView } from "@ptengine/lp-editor";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Select } from "./locked";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { slotLabel } from "../controller";
import { SECTION_PROPS, sectionLabel, styleProps, toClass, type StyleProp } from "./styleProps";

const CLEAR = "__clear";

/**
 * 样式页签（inspectorSlot 的 style，静态稿 06 右栏）：按包给的控件组（文字 / 媒体 / 布局 / 填充与边框 / 尺寸 / 区块背景）列属性。
 * 三槽：两端没分开时改的是基线（PC 与手机一起变）；点「分开」后各改各的（改的是顶栏选中的那一端），回显「PC … · 手机 …」，「合并」以当前端的值合回一份。
 */
export function StylePanel({ handle, tick, readOnly }: { handle: LpEditorHandle; tick: number; readOnly: boolean }) {
  const view = handle.inspector();
  const focus = handle.focusFrame();
  // panel() 每读一次包都会把检视面板的内容节点重新挂一次（节点先摘下再放回，焦点会丢）：只在编辑器状态变了时读，打字时不读
  const panel = useMemo(() => handle.panel(), [handle, tick, view.targetId, focus]); // eslint-disable-line react-hooks/exhaustive-deps
  const fonts = useMemo(() => handle.fontFamilies(), [handle, tick]); // eslint-disable-line react-hooks/exhaustive-deps
  const props = styleProps(fonts);
  if (!panel) return null;
  const anySplit = Object.values(panel.properties).some((p) => p.split);
  return (
    <div className="flex flex-col gap-4 px-3 py-3" data-lp-style-panel>
      <div className="flex items-center gap-2 text-micro text-ink-3">
        <span className="min-w-0 flex-1">{readOnly ? (focus === "pc" ? t("显示的是 PC 端的值") : t("显示的是手机端的值")) : focus === "pc" ? t("正在改 PC 端") : t("正在改手机端")}</span>
        {anySplit && <span className="rounded-full bg-surface-2 px-1.5 py-0.5 text-ink-2">{t("有属性 PC 与手机已分开")}</span>}
      </div>
      {view.sections.map((s) => (
        <section key={s} className="flex flex-col gap-2" data-lp-style-section={s}>
          <h3 className="m-0 text-micro font-medium text-ink-3">{sectionLabel(s)}</h3>
          {SECTION_PROPS[s]
            .filter((name) => props[name])
            .map((name) => (
              <PropRow key={`${view.targetId}:${name}`} handle={handle} prop={props[name]!} view={panel.properties[name]} />
            ))}
        </section>
      ))}
      {panel.hints.length > 0 && (
        <ul className="m-0 flex list-none flex-col gap-1 p-0 text-micro text-ink-3">
          {panel.hints.map((h) => (
            <li key={h}>{h}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

function PropRow({ handle, prop, view }: { handle: LpEditorHandle; prop: StyleProp; view: PanelPropertyView | undefined }) {
  const label = slotLabel(view, prop.prefix);
  const focus = handle.focusFrame();
  // 当前端生效的值（输入框里显示的）
  const current = focus === "pc" ? label.pc : label.mobile;
  const set = (cls: string | null) => (cls === null ? handle.setProperties({ [prop.name]: null }) : handle.setProperty(prop.name, cls));
  return (
    <div className="flex flex-col gap-1" data-lp-prop={prop.name} data-split={label.split || undefined}>
      <div className="flex items-center gap-2">
        <label className="w-[72px] shrink-0 truncate text-caption text-ink-2" title={prop.label}>
          {prop.label}
        </label>
        <div className="min-w-0 flex-1">
          {prop.kind === "color" ? (
            <ColorControl handle={handle} prop={prop} current={current} onSet={set} />
          ) : prop.kind === "choice" ? (
            <Select value={prop.steps.find((s) => s.label === current || s.cls.endsWith(`-${current}`))?.cls ?? ""} onValueChange={(v) => set(v === CLEAR ? null : v)}>
              <SelectTrigger className="h-7 text-caption" aria-label={prop.label}>
                <SelectValue placeholder={current || t("默认")} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={CLEAR}>{t("默认")}</SelectItem>
                {prop.steps.map((s) => (
                  <SelectItem key={s.cls} value={s.cls}>
                    {s.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : (
            <StepsInput prop={prop} current={current} onSet={set} />
          )}
        </div>
        {view?.split ? (
          <Button variant="ghost" size="sm" className="h-6 shrink-0 px-1.5 text-micro" title={t("合并为两端一致（用当前端的值）")} onClick={() => handle.mergeBothEnds(prop.name)} data-lp-split={prop.name}>
            {t("合并")}
          </Button>
        ) : (
          <Button variant="ghost" size="icon-sm" className="size-6 shrink-0" aria-label={t("PC 与手机分开设")} title={t("PC 与手机分开设")} onClick={() => handle.splitBothEnds(prop.name)} data-lp-split={prop.name}>
            <Unlink2 className="size-3.5 text-ink-3" />
          </Button>
        )}
      </div>
      {label.split && (
        <p className="m-0 pl-[80px] text-micro text-ink-3 tabular-nums" data-lp-split-label>
          {label.text}
        </p>
      )}
    </div>
  );
}

function StepsInput({ prop, current, onSet }: { prop: StyleProp; current: string; onSet: (cls: string | null) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const listId = `lp-steps-${prop.name}`;
  const commit = () => {
    if (draft === null) return;
    const v = draft;
    setDraft(null);
    if (v.trim() === current) return;
    const cls = toClass(prop, v);
    onSet(cls);
  };
  return (
    <>
      <Input
        className="h-7 text-caption"
        value={draft ?? current}
        placeholder={t("默认")}
        list={listId}
        aria-label={prop.label}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") commit();
          if (e.key === "Escape") setDraft(null);
        }}
      />
      <datalist id={listId}>
        {prop.steps.map((s) => (
          <option key={s.cls} value={s.label} />
        ))}
      </datalist>
    </>
  );
}

/** 颜色：主题色（@theme 里的 --color-*）+ 任意色（取色器选定后才写，拖动中不写）；任意色由包落成主题 token */
function ColorControl({ handle, prop, current, onSet }: { handle: LpEditorHandle; prop: StyleProp; current: string; onSet: (cls: string | null) => void }) {
  const tokens = handle.themeTokens().filter((x) => x.namespace === "color");
  const shown = tokens.find((c) => c.name === current)?.value ?? (current.startsWith("x-") ? `#${current.slice(2)}` : null);
  const picker = useRef<HTMLInputElement>(null);
  const commit = useRef(onSet);
  commit.current = onSet;
  useEffect(() => {
    const el = picker.current;
    if (!el) return;
    const on = () => commit.current(el.value);
    el.addEventListener("change", on);
    return () => el.removeEventListener("change", on);
  }, []);
  return (
    <div className="flex items-center gap-1">
      {tokens.slice(0, 6).map((c) => (
        <button
          key={c.name}
          type="button"
          title={c.name}
          aria-label={c.name}
          aria-pressed={current === c.name}
          onClick={() => onSet(`${prop.prefix}${c.name}`)}
          className={cn("relative hit-area size-5 shrink-0 rounded-xs border border-border-strong outline-none focus-visible:shadow-focus", current === c.name && "ring-2 ring-accent-ink")}
          style={{ background: c.value }}
        />
      ))}
      <label className="relative hit-area flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-xs border border-border-strong" title={t("任意颜色")} style={shown ? { background: shown } : undefined}>
        {!shown && <Palette aria-hidden className="size-3.5 text-ink-3" />}
        <input ref={picker} type="color" aria-label={t("任意颜色")} className="absolute inset-0 cursor-pointer opacity-0" defaultValue={shown && /^#[0-9a-f]{6}$/i.test(shown) ? shown : undefined} />
      </label>
      <span className="min-w-0 flex-1 truncate text-micro text-ink-3" title={current}>
        {current || t("默认")}
      </span>
      {current && (
        <button type="button" className="relative hit-area text-micro text-ink-3 underline-offset-2 hover:text-ink hover:underline" onClick={() => onSet(null)}>
          {t("清除")}
        </button>
      )}
    </div>
  );
}
