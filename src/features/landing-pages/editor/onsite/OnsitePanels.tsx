/**
 * 弹窗画布右栏与检视面板顶上的几块（计划 2026-11-22-ptengine-native Task 27；静态稿 p5-03）：
 *   - OnsiteSettingsPanel「弹窗设置」：形式与位置、遮罩（PC）、手机端位置与遮罩、尺寸、外观。每次改动 = 一笔 commitEnvelope（进撤销栈，⌘Z 撤回），自动保存；
 *   - OnsiteCheckPanel「检查」：发布前检查（服务端编译信封后算），阻止项在前、提醒在后，每条就地修（一键加深、换成底部小弹窗、改成按钮、定位）；
 *   - OnsiteElementCard（检视面板顶上）：选中按钮时的「点了做什么」（打开链接 / 关闭弹窗 / 跳到页面某块 / 打开表单页）、选中 Kumi 表单时「改成按钮」、选中关闭按钮时的说明；
 *   - BasisStrip（AI 面板顶上固定一行）：生成草稿时的依据（人群、画像、本体背景），换语气、出三版都以它为准。
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { AlertTriangle, CircleAlert, CircleCheck, Crosshair, Lightbulb, X } from "lucide-react";
import type { LpEditorHandle } from "@ptengine/lp-editor";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Segmented } from "@/components/ui/segmented";
import { Switch } from "@/components/ui/switch";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { getForm } from "@/features/forms/api";
import {
  CLOSE_BUTTON_ID,
  CLOSE_SELECTOR,
  POSITION_BOTTOM_CENTER,
  POSITION_BOTTOM_RIGHT,
  POSITION_CENTER,
  POSITION_STICKY_BOTTOM,
  POSITION_STICKY_TOP,
  DEFAULT_FRAME,
  colorClassOf,
  formButtonFragment,
  fixedTextColor,
  isStickyPosition,
  resolveFrame,
  themeColors,
  type OnsiteBasis,
  type OnsiteCheck,
  type OnsiteCheckItem,
  type OnsiteFrame,
} from "../../../../../shared/onsite/creative.ts";
import { buttonActionOf, buttonAttrsFor, checkText, isSafeHref, kb, type ButtonAction } from "../onsiteModel";
import { FORM_COMPONENT_ID } from "../kumiFormComponent";

/** 右栏的壳：标题、关闭；打开时焦点进来，Esc（焦点在里面时）关，关掉焦点还给打开它的按钮 */
function SidePanel({ title, attr, onClose, children }: { title: string; attr: string; onClose: () => void; children: ReactNode }) {
  const root = useRef<HTMLElement>(null);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const el = root.current;
    el?.focus({ preventScroll: true });
    return () => {
      const now = document.activeElement;
      if (before?.isConnected && (!now || now === document.body || el?.contains(now))) before.focus({ preventScroll: true });
    };
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !e.defaultPrevented && (e.target as HTMLElement | null)?.closest?.(`[${attr}]`) && onClose();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose, attr]);
  return (
    <aside ref={root} tabIndex={-1} aria-label={title} className="flex min-h-0 w-full flex-1 flex-col bg-surface outline-none" {...{ [attr]: "" }}>
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-divider pr-2 pl-4">
        <span className="flex-1 text-ui font-medium text-ink">{title}</span>
        <Button variant="ghost" size="icon-sm" aria-label={t("关闭")} onClick={onClose}>
          <X />
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
    </aside>
  );
}

function Section({ title, children, hint }: { title: string; children: ReactNode; hint?: string }) {
  return (
    <section className="flex flex-col gap-2 border-b border-divider px-4 py-3">
      <h3 className="m-0 text-caption font-medium text-ink">{title}</h3>
      {children}
      {hint && <p className="m-0 text-micro text-ink-3">{hint}</p>}
    </section>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="flex items-center justify-between gap-3 text-caption text-ink-2">
      <span>{label}</span>
      {children}
    </label>
  );
}

/** 数字输入：回车或失焦才提交（一笔撤销），范围外的拉回范围 */
function NumberField({ value, min, max, onCommit, label, suffix, disabled }: { value: number | null; min: number; max: number; onCommit: (v: number | null) => void; label: string; suffix?: string; disabled?: boolean }) {
  const [text, setText] = useState(value === null ? "" : String(value));
  useEffect(() => setText(value === null ? "" : String(value)), [value]);
  const commit = () => {
    const v = text.trim();
    if (!v) return onCommit(null);
    const n = Math.round(Number(v));
    if (!Number.isFinite(n)) return setText(value === null ? "" : String(value));
    onCommit(Math.min(max, Math.max(min, n)));
  };
  return (
    <span className="flex items-center gap-1">
      <Input
        aria-label={label}
        inputMode="numeric"
        className="h-7 w-20 text-right"
        value={text}
        disabled={disabled}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), commit())}
      />
      {suffix && <span className="text-micro text-ink-3">{suffix}</span>}
    </span>
  );
}

export type Pos = "center" | "br" | "top" | "bottom";
const POS_OF: Record<number, Pos> = { [POSITION_CENTER]: "center", [POSITION_BOTTOM_RIGHT]: "br", [POSITION_STICKY_TOP]: "top", [POSITION_STICKY_BOTTOM]: "bottom" };
/** 选项 → 规则里的 placement */
export const PLACEMENT_OF: Record<Pos, "center" | "bottom_right" | "top" | "bottom"> = { center: "center", br: "bottom_right", top: "top", bottom: "bottom" };

/**
 * 弹窗设置：遮罩、尺寸、外观每次改动一笔 commitEnvelope（⌘Z 能撤回），自动保存。
 * 位置是投放规则的一项（rules.placement，与冲突检查同一份）：在这里选 = 改这条的投放规则（草稿 / 已停止时），不进创意的撤销栈。
 */
export function OnsiteSettingsPanel({ handle, editable, onClose, placement }: { handle: LpEditorHandle; editable: boolean; onClose: () => void; placement: { onPick: (p: Pos) => void; busy: boolean; locked: string | null; position: number | null } }) {
  const f0 = resolveFrame(handle.envelope());
  // 位置在投放规则里（不在编辑器的信封历史里）：按宿主给的现在的位置显示
  const f = placement.position === null ? f0 : resolveFrame({ ...f0, position: placement.position });
  const sticky = isStickyPosition(f.position);
  const set = (patch: Partial<OnsiteFrame>) => {
    if (!editable) return;
    const cur = resolveFrame(handle.envelope());
    const next = resolveFrame({ ...cur, ...patch });
    if (JSON.stringify(next) !== JSON.stringify(cur)) handle.commitEnvelope(next);
  };
  return (
    <SidePanel title={t("弹窗设置")} attr="data-onsite-settings" onClose={onClose}>
      <fieldset disabled={!editable} className="m-0 min-w-0 border-0 p-0">
        <Section title={t("出现位置")} hint={placement.locked ?? (sticky ? t("悬浮条悬浮在页面上，不推开页面内容。位置随投放规则保存，不在 ⌘Z 里。") : t("弹窗按真实尺寸叠在页面上。位置随投放规则保存，不在 ⌘Z 里。"))}>
          {/* 投放中：位置在「更新投放」里改——选项置灰点不动，说明在提示行 */}
          <fieldset disabled={!!placement.locked} data-onsite-placement-locked={placement.locked ? "" : undefined} className={cn("m-0 min-w-0 border-0 p-0", placement.locked && "opacity-60")}>
            <Segmented<Pos>
              aria-label={t("出现位置")}
              value={POS_OF[f.position] ?? "center"}
              onChange={(v) => !placement.busy && !placement.locked && placement.onPick(v)}
              options={sticky ? [{ value: "top", label: t("顶部") }, { value: "bottom", label: t("底部") }] : [{ value: "center", label: t("居中") }, { value: "br", label: t("右下角") }]}
            />
          </fieldset>
        </Section>
        {!sticky && (
          <Section title={t("遮罩（PC）")} hint={t("遮罩盖住页面、让访客先看弹窗；点遮罩关闭更友好。")}>
            <Row label={t("显示遮罩")}>
              <Switch checked={f.maskVisible} onCheckedChange={(v) => set({ maskVisible: v })} aria-label={t("显示遮罩")} data-onsite-mask />
            </Row>
            <Row label={t("点遮罩关闭")}>
              <Switch checked={f.maskCloseOnClick} disabled={!f.maskVisible} onCheckedChange={(v) => set({ maskCloseOnClick: v })} aria-label={t("点遮罩关闭")} />
            </Row>
            <Row label={t("遮罩不透明度")}>
              <NumberField label={t("遮罩不透明度")} value={f.maskOpacity} min={0} max={100} suffix="%" disabled={!f.maskVisible} onCommit={(v) => set({ maskOpacity: v ?? 50 })} />
            </Row>
          </Section>
        )}
        {!sticky && (
          <Section title={t("手机")} hint={f.mobileMask ? t("手机上的全屏遮罩会被发布前检查拦下：搜索引擎会给移动端的侵入式弹窗降权。") : t("手机默认底部小弹窗、不带遮罩。")}>
            <Segmented<"center" | "bottom">
              aria-label={t("手机上的位置")}
              value={f.mobilePosition === POSITION_BOTTOM_CENTER ? "bottom" : "center"}
              onChange={(v) => set({ mobilePosition: v === "bottom" ? POSITION_BOTTOM_CENTER : POSITION_CENTER })}
              options={[
                { value: "bottom", label: t("底部小弹窗") },
                { value: "center", label: t("居中") },
              ]}
            />
            <Row label={t("手机上也显示遮罩")}>
              <Switch checked={f.mobileMask} onCheckedChange={(v) => set({ mobileMask: v })} aria-label={t("手机上也显示遮罩")} data-onsite-mobile-mask />
            </Row>
          </Section>
        )}
        {!sticky && (
          <Section title={t("尺寸")}>
            <Row label={t("PC 宽度")}>
              <NumberField label={t("PC 宽度")} value={f.pcWidth} min={240} max={960} suffix="px" onCommit={(v) => set({ pcWidth: v ?? 440 })} />
            </Row>
            <Row label={t("手机宽度（空着自动）")}>
              <NumberField label={t("手机宽度")} value={f.mobileWidth} min={200} max={375} suffix="px" onCommit={(v) => set({ mobileWidth: v })} />
            </Row>
          </Section>
        )}
        <Section title={t("外观")}>
          <Row label={t("背景色")}>
            <span className="flex items-center gap-1.5">
              <input type="color" aria-label={t("背景色")} className="h-7 w-9 cursor-pointer rounded-xs border border-border-soft bg-surface p-0.5" value={/^#[0-9a-f]{6}$/i.test(f.bg) ? f.bg : DEFAULT_FRAME.bg} onChange={(e) => set({ bg: e.target.value })} />
            </span>
          </Row>
          {!sticky && (
            <Row label={t("圆角")}>
              <NumberField label={t("圆角")} value={f.radius} min={0} max={48} suffix="px" onCommit={(v) => set({ radius: v ?? 16 })} />
            </Row>
          )}
          <Row label={t("内边距")}>
            <NumberField label={t("内边距")} value={f.padding} min={0} max={64} suffix="px" onCommit={(v) => set({ padding: v ?? 24 })} />
          </Row>
          <Row label={t("阴影")}>
            <Switch checked={f.shadow} onCheckedChange={(v) => set({ shadow: v })} aria-label={t("阴影")} />
          </Row>
        </Section>
      </fieldset>
    </SidePanel>
  );
}

/** 「一键加深」：把这一处文字色换成够对比度的颜色（一笔，⌘Z 能撤回） */
export function deepenOps(handle: LpEditorHandle, item: OnsiteCheckItem): { op: "set"; id: string; classes: { add: string[]; remove?: string[] } }[] | null {
  if (!item.ptId || typeof item.params?.bg !== "string" || typeof item.params?.fg !== "string") return null;
  const color = fixedTextColor(String(item.params.fg), String(item.params.bg), Number(item.params.min ?? 4.5));
  if (!color) return null;
  const doc = new DOMParser().parseFromString(handle.getHtml(), "text/html");
  const el = doc.querySelector(`[data-pt-id="${CSS.escape(item.ptId)}"]`);
  if (!el) return null;
  const theme = doc.querySelector('style[data-pt-id="theme"]')?.textContent ?? "";
  const own = colorClassOf(el, "text", themeColors(theme))?.cls;
  return [{ op: "set", id: item.ptId, classes: { add: [`text-[${color}]`], ...(own ? { remove: [own] } : {}) } }];
}

/** 检查：阻止项在前、提醒在后；没有问题时一行「可以发布」 */
export function OnsiteCheckPanel({ check, handle, editable, onClose, onFixMobileMask, onFormToButton }: { check: OnsiteCheck | null; handle: LpEditorHandle; editable: boolean; onClose: () => void; onFixMobileMask: () => void; onFormToButton: (ptId: string) => void }) {
  const items = check?.items ?? [];
  const blocks = items.filter((i) => i.severity === "block");
  const warns = items.filter((i) => i.severity === "warn");
  const goTo = (ptId: string) => {
    handle.select(ptId);
    handle.reveal(ptId);
  };
  const formShells = () => Array.from(new DOMParser().parseFromString(handle.getHtml(), "text/html").querySelectorAll(`[data-pt-component-id="${FORM_COMPONENT_ID}"]`)).map((x) => x.getAttribute("data-pt-id") ?? "").filter(Boolean);
  const fix = (i: OnsiteCheckItem): ReactNode => {
    if (!editable) return null;
    if (i.rule === "ONSITE_CONTRAST") {
      const ops = deepenOps(handle, i);
      return ops ? (
        <Button size="sm" variant="secondary" onClick={() => handle.applyOps(ops)} data-onsite-fix="contrast">
          {t("一键加深")}
        </Button>
      ) : null;
    }
    if (i.rule === "ONSITE_MOBILE_MASK")
      return (
        <Button size="sm" variant="secondary" onClick={onFixMobileMask} data-onsite-fix="mobile-mask">
          {t("换成底部小弹窗")}
        </Button>
      );
    if (i.rule === "ONSITE_FORM_IFRAME") {
      const shells = formShells();
      return shells.length ? (
        <Button size="sm" variant="secondary" onClick={() => shells.forEach(onFormToButton)} data-onsite-fix="form-button">
          {t("改成按钮")}
        </Button>
      ) : null;
    }
    return null;
  };
  const line = (i: OnsiteCheckItem, k: number) => (
    <li key={k} className="flex flex-col gap-1.5 px-4 py-2.5" data-onsite-check-item={i.rule} data-severity={i.severity}>
      <span className="flex items-start gap-2 text-caption text-ink">
        {i.severity === "block" ? <CircleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0 text-err-fg" /> : <AlertTriangle aria-hidden className="mt-0.5 size-3.5 shrink-0 text-warn-fg" />}
        <span className="min-w-0 flex-1">{checkText(i.rule, i.params)}</span>
      </span>
      <span className="flex flex-wrap gap-1.5 pl-5.5">
        {fix(i)}
        {i.ptId && (
          <Button size="sm" variant="ghost" onClick={() => goTo(i.ptId!)}>
            <Crosshair />
            {t("定位")}
          </Button>
        )}
      </span>
    </li>
  );
  return (
    <SidePanel title={t("发布前检查")} attr="data-onsite-check" onClose={onClose}>
      {!check ? (
        <p className="m-0 px-4 py-3 text-caption text-ink-3">{t("正在检查…")}</p>
      ) : (
        <>
          {blocks.length === 0 && (
            <p className="m-0 flex items-center gap-2 border-b border-divider px-4 py-3 text-caption text-ink" data-onsite-check-ok>
              <CircleCheck aria-hidden className="size-3.5 text-ok-fg" />
              {t("有关闭按钮 · 图片都在 Kumi 公开地址 · 没有脚本")}
            </p>
          )}
          {blocks.length > 0 && <ul className="m-0 list-none divide-y divide-divider border-b border-divider p-0">{blocks.map(line)}</ul>}
          {warns.length > 0 && <ul className="m-0 list-none divide-y divide-divider border-b border-divider p-0">{warns.map(line)}</ul>}
          <p className={cn("m-0 px-4 py-3 text-caption", check.bytes > check.max ? "text-err-fg" : "text-ink-3")} data-onsite-size>
            {t("弹窗大小 {size} / 上限 {max}", { size: kb(check.bytes), max: kb(check.max) })}
          </p>
        </>
      )}
    </SidePanel>
  );
}

/** 检视面板顶上：选中按钮时「点了做什么」；Kumi 表单「改成按钮」；关闭按钮的说明 */
export function OnsiteElementCard({ handle, editable, anchors, formPrefix, onFormToButton }: { handle: LpEditorHandle; editable: boolean; anchors: { id: string; label: string }[]; formPrefix: string; onFormToButton: (ptId: string) => void }) {
  const id = handle.selection();
  if (!id) return null;
  const doc = new DOMParser().parseFromString(handle.getHtml(), "text/html");
  const el = doc.querySelector(`[data-pt-id="${CSS.escape(id)}"]`);
  if (!el) return null;
  if (id === CLOSE_BUTTON_ID && el.matches(CLOSE_SELECTOR))
    return (
      <p className="m-0 flex items-start gap-2 border-b border-divider px-3 py-2 text-caption text-ink-3" data-onsite-close-note>
        <Lightbulb aria-hidden className="mt-0.5 size-3.5 shrink-0" />
        {t("关闭按钮必须保留：访客要能随时关掉弹窗。可以改样式与位置。")}
      </p>
    );
  if (el.getAttribute("data-pt-component-id") === FORM_COMPONENT_ID)
    return (
      <div className="flex flex-col gap-2 border-b border-divider px-3 py-2" data-onsite-form-card>
        <p className="m-0 text-caption text-ink-3">{t("线索进 Kumi 表单的回复，来源记这条站内触达。弹窗里嵌表单还在和投放平台确认；确认前发布时会提醒，也可以改成「按钮 → 打开表单页」。")}</p>
        {editable && (
          <Button size="sm" variant="secondary" className="self-start" onClick={() => onFormToButton(id)} data-onsite-form-to-button>
            {t("改成按钮")}
          </Button>
        )}
      </div>
    );
  if (el.getAttribute("data-pt-type") !== "button") return null;
  return <ButtonActionCard key={id} handle={handle} id={id} el={el} editable={editable} anchors={anchors} formPrefix={formPrefix} />;
}

function ButtonActionCard({ handle, id, el, editable, anchors, formPrefix }: { handle: LpEditorHandle; id: string; el: Element; editable: boolean; anchors: { id: string; label: string }[]; formPrefix: string }) {
  const action = buttonActionOf({ href: el.getAttribute("href"), ptHref: el.getAttribute("data-pt-href") }, formPrefix);
  const [href, setHref] = useState(action.kind === "link" || action.kind === "form" ? action.href : "");
  const [bad, setBad] = useState(false);
  const write = (a: ButtonAction) => {
    if (!editable) return;
    // 链接只收 http(s)、#锚点、mailto:、tel:（空着 = 不跳）；别的写法（javascript: 之类）不写进去，就地说明
    if (a.kind === "link" && a.href && !isSafeHref(a.href)) return void setBad(true);
    setBad(false);
    const attrs = buttonAttrsFor(a);
    handle.applyOps([{ op: "set", id, attrs: attrs as Record<string, string> }]);
  };
  const kinds: { value: ButtonAction["kind"]; label: string }[] = [
    { value: "link", label: t("打开链接") },
    { value: "close", label: t("关闭弹窗") },
    ...(anchors.length ? [{ value: "anchor" as const, label: t("跳到页面某块") }] : []),
  ];
  return (
    <div className="flex flex-col gap-2 border-b border-divider px-3 py-2" data-onsite-button-card>
      <span className="text-caption font-medium text-ink">{t("点了做什么")}</span>
      <Segmented<ButtonAction["kind"]>
        aria-label={t("点了做什么")}
        value={action.kind === "form" ? "link" : action.kind}
        onChange={(v) => (v === "close" ? write({ kind: "close" }) : v === "anchor" ? write({ kind: "anchor", anchor: anchors[0]!.id }) : write({ kind: "link", href: href && !href.startsWith("#") ? href : "" }))}
        options={kinds}
      />
      {(action.kind === "link" || action.kind === "form") && (
        <Input
          aria-label={t("链接地址")}
          placeholder="https://"
          className="h-7"
          value={href}
          disabled={!editable}
          aria-invalid={bad || undefined}
          onChange={(e) => (setHref(e.target.value), setBad(false))}
          onBlur={() => href.trim() !== (action.kind === "link" || action.kind === "form" ? action.href : "") && write({ kind: "link", href: href.trim() })}
          onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), write({ kind: "link", href: href.trim() }))}
        />
      )}
      {bad && (
        <p role="alert" className="m-0 text-micro text-err-fg" data-onsite-href-invalid>
          {t("链接只能是 https:// 开头的网址、#锚点、mailto: 或 tel:")}
        </p>
      )}
      {action.kind === "anchor" && (
        <select
          aria-label={t("跳到页面哪一块")}
          className="h-7 rounded-xs border border-border-soft bg-surface px-2 text-caption text-ink"
          value={action.anchor}
          disabled={!editable}
          onChange={(e) => write({ kind: "anchor", anchor: e.target.value })}
        >
          {anchors.map((a) => (
            <option key={a.id} value={a.id}>
              {a.label}
            </option>
          ))}
        </select>
      )}
      {action.kind === "close" && <p className="m-0 text-micro text-ink-3">{t("点了关掉弹窗（和右上角 × 一样）。")}</p>}
    </div>
  );
}

/** 「改成按钮」：Kumi 表单壳换成一个打开表单页的按钮（一笔 replace，⌘Z 能撤回）；表单没选或没发布时说明 */
export async function formButtonHtml(handle: LpEditorHandle, ptId: string, onsiteId: string): Promise<string | null> {
  const doc = new DOMParser().parseFromString(handle.getHtml(), "text/html");
  const el = doc.querySelector(`[data-pt-id="${CSS.escape(ptId)}"]`);
  let formId = "";
  try {
    formId = String(JSON.parse(el?.getAttribute("data-pt-component-settings") || "{}").form ?? "");
  } catch {
    /* 坏设置按空 */
  }
  if (!formId) return null;
  const rec = await getForm(formId).catch(() => null);
  if (!rec?.links?.page) return null;
  const href = `${rec.links.page}${rec.links.page.includes("?") ? "&" : "?"}channel=link&onsite=${encodeURIComponent(onsiteId)}`;
  return formButtonFragment(ptId, href, t("填写表单"));
}

/** AI 面板顶上固定一行：依据（人群、画像、本体背景） */
export function BasisStrip({ basis }: { basis: OnsiteBasis | null }) {
  if (!basis) return null;
  return (
    <div className="flex flex-col gap-1 border-b border-divider bg-surface-2 px-3 py-2" data-onsite-basis>
      <span className="text-micro font-medium text-ink-3">{t("依据")}</span>
      <p className="m-0 text-caption text-ink">{basis.line}</p>
      {basis.evidence.length > 0 && (
        <span className="flex flex-wrap gap-1">
          {basis.evidence.map((e, k) => (
            <span key={k} className="rounded-full border border-border-soft bg-surface px-2 py-0.5 text-micro text-ink-2" title={e.kind === "persona" ? t("企划画像") : t("本体对象")}>
              {e.label}
            </span>
          ))}
        </span>
      )}
    </div>
  );
}
