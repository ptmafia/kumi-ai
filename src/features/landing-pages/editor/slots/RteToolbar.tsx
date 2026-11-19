import { useState } from "react";
import { AlignCenter, AlignLeft, AlignRight, Bold, Italic, Link2, RemoveFormatting, Strikethrough, Underline } from "lucide-react";
import type { LpEditorHandle, RteFormatKind, RteStateView } from "@ptengine/lp-editor";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { RTE_FONT_SIZES as SIZES } from "../../../../../shared/landing-pages/editorStyle.ts";


const WEIGHTS: [string, string][] = [
  ["font-normal", "400"],
  ["font-medium", "500"],
  ["font-semibold", "600"],
  ["font-bold", "700"],
  ["font-black", "900"],
];

/** 不让按下按钮把焦点从画布里的文字选区拿走 */
const keep = (e: React.MouseEvent) => e.preventDefault();

/**
 * 富文本工具条（uiSlots.rteToolbar，双击文字进入编辑时出现在文字上方）：粗体 / 斜体 / 下划线 / 删除线、字号、字重、颜色（主题色 + 任意色）、
 * 对齐、链接、清除格式。产物全是 class（不写 style），对齐 / 字重恒作用于整个元素。只有光标没有选区时整条不可用。
 */
export function RteToolbar({ handle }: { handle: LpEditorHandle }) {
  const state: RteStateView = handle.rteState();
  const [linkOpen, setLinkOpen] = useState(false);
  const [href, setHref] = useState("");
  const [blank, setBlank] = useState(false);
  if (!state.active) return null;
  const m = state.marks;
  const off = state.collapsed;
  const fmt = (kind: RteFormatKind, value: string | null = null) => handle.rteFormat(kind, value);
  const colors = handle.themeTokens().filter((x) => x.namespace === "color");
  const toggle = (kind: RteFormatKind, on: boolean, Icon: typeof Bold, label: string) => (
    <Button variant="ghost" size="icon-sm" className={cn("size-7", on && "bg-surface-2 text-ink")} aria-pressed={on} aria-label={label} title={label} disabled={off} onMouseDown={keep} onClick={() => fmt(kind)} data-lp-rte={kind}>
      <Icon className="size-3.5" />
    </Button>
  );
  return (
    <div role="toolbar" aria-label={t("文字格式")} data-lp-rte-toolbar onPointerDown={(e) => e.stopPropagation()} className="flex h-9 items-center gap-0.5 rounded-md border border-border-soft bg-surface px-1 whitespace-nowrap shadow-pop">
      {toggle("bold", m.bold, Bold, t("粗体（⌘B）"))}
      {toggle("italic", m.italic, Italic, t("斜体（⌘I）"))}
      {toggle("underline", m.underline, Underline, t("下划线（⌘U）"))}
      {toggle("strike", m.strike, Strikethrough, t("删除线"))}
      <span aria-hidden className="mx-0.5 h-4 w-px bg-divider" />
      <Select value={m.fontSize && SIZES.includes(m.fontSize) ? m.fontSize : ""} onValueChange={(v) => fmt("font-size", v)} disabled={off}>
        <SelectTrigger className="h-7 w-[84px] text-caption" aria-label={t("字号")} onMouseDown={keep}>
          <SelectValue placeholder={t("字号")} />
        </SelectTrigger>
        <SelectContent>
          {SIZES.map((s) => (
            <SelectItem key={s} value={s}>
              {s.slice(5)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Select value={m.fontWeight ?? ""} onValueChange={(v) => fmt("font-weight", v)}>
        <SelectTrigger className="h-7 w-[64px] text-caption" aria-label={t("字重")} onMouseDown={keep}>
          <SelectValue placeholder={t("字重")} />
        </SelectTrigger>
        <SelectContent>
          {WEIGHTS.map(([cls, label]) => (
            <SelectItem key={cls} value={cls}>
              {label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Popover>
        <PopoverTrigger asChild>
          <Button variant="ghost" size="sm" className="h-7 px-1.5" disabled={off} onMouseDown={keep} aria-label={t("文字颜色")} data-lp-rte="color">
            <span aria-hidden className="size-3.5 rounded-xs border border-border-strong" style={{ background: m.color?.startsWith("#") ? m.color : "currentColor" }} />
            {t("颜色")}
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-56" onOpenAutoFocus={(e) => e.preventDefault()}>
          {colors.length > 0 && (
            <>
              <p className="m-0 mb-1.5 text-micro text-ink-3">{t("主题色")}</p>
              <div className="mb-3 flex flex-wrap gap-1.5">
                {colors.map((c) => (
                  <button key={c.name} type="button" title={c.name} aria-label={c.name} onMouseDown={keep} onClick={() => fmt("color", `text-${c.name}`)} className="relative hit-area size-6 rounded-xs border border-border-strong outline-none focus-visible:shadow-focus" style={{ background: c.value }} />
                ))}
              </div>
            </>
          )}
          <label className="flex items-center gap-2 text-caption text-ink-2">
            {t("任意颜色")}
            <input
              type="color"
              className="h-7 w-10 cursor-pointer rounded-xs border border-border-strong bg-surface"
              ref={(el) => {
                // 取色器选定（change）才写，拖动中不写，免得每一步都进撤销栈
                if (el && !el.dataset.bound) {
                  el.dataset.bound = "1";
                  el.addEventListener("change", () => handle.rteFormat("color", el.value));
                }
              }}
            />
          </label>
          <Button variant="ghost" size="sm" className="mt-2" onMouseDown={keep} onClick={() => fmt("highlight", null)}>
            {t("去掉高亮")}
          </Button>
        </PopoverContent>
      </Popover>
      <span aria-hidden className="mx-0.5 h-4 w-px bg-divider" />
      {(
        [
          ["left", AlignLeft, t("左对齐")],
          ["center", AlignCenter, t("居中")],
          ["right", AlignRight, t("右对齐")],
        ] as const
      ).map(([v, Icon, label]) => (
        <Button key={v} variant="ghost" size="icon-sm" className={cn("size-7", m.align === v && "bg-surface-2 text-ink")} aria-pressed={m.align === v} aria-label={label} title={label} onMouseDown={keep} onClick={() => fmt("align", v)}>
          <Icon className="size-3.5" />
        </Button>
      ))}
      <Popover
        open={linkOpen}
        onOpenChange={(v) => {
          setLinkOpen(v);
          if (v) {
            setHref(m.link?.href ?? "");
            setBlank(m.link?.target === "_blank");
          }
        }}
      >
        <PopoverTrigger asChild>
          <Button variant="ghost" size="icon-sm" className={cn("size-7", m.link && "bg-surface-2 text-ink")} aria-label={t("链接")} title={t("链接")} disabled={off && !m.link} onMouseDown={keep} data-lp-rte="link">
            <Link2 className="size-3.5" />
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-72">
          <form
            className="flex flex-col gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              const v = href.trim();
              handle.rteLink(v ? { href: v, target: blank ? "_blank" : "_self", title: null } : null);
              setLinkOpen(false);
            }}
          >
            <Input value={href} onChange={(e) => setHref(e.target.value)} placeholder="https://" aria-label={t("链接地址")} autoFocus />
            <label className="flex items-center gap-2 text-caption text-ink-2">
              <Switch checked={blank} onCheckedChange={setBlank} />
              {t("在新窗口打开")}
            </label>
            <div className="flex justify-end gap-2">
              {m.link && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    handle.rteLink(null);
                    setLinkOpen(false);
                  }}
                >
                  {t("去掉链接")}
                </Button>
              )}
              <Button type="submit" size="sm">
                {t("确定")}
              </Button>
            </div>
          </form>
        </PopoverContent>
      </Popover>
      {toggle("clear", false, RemoveFormatting, t("清除格式"))}
    </div>
  );
}
