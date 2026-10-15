import { createElement, useRef, useState } from "react";
import { Pencil, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { t } from "@/lib/i18n";
import { AppIcon } from "../AppIcon";
import { APP_ICON_COLORS, APP_ICON_EMOJIS, APP_ICON_GLYPHS, APP_ICON_GLYPH_NAMES, tintOf } from "../../../../shared/app-icon-custom.ts";
import { ICON_ACCEPT, iconFromFile } from "./iconUpload";
import type { IconDraft } from "./model";

/** 底色的名字（读屏、悬停提示），与 APP_ICON_COLORS 一一对应 */
const COLOR_LABELS = [t("蓝"), t("青"), t("绿"), t("琥珀"), t("橙"), t("玫红"), t("紫"), t("墨")];
export const colorName = (c: string) => COLOR_LABELS[(APP_ICON_COLORS as readonly string[]).indexOf(c)] ?? c;

/** 内置图标的读屏名字（名单里的 lucide 名字转成人话） */
const GLYPH_NAMES: Record<string, string> = {
  "layout-dashboard": t("看板"),
  "chart-column": t("柱状图"),
  "chart-pie": t("饼图"),
  "trending-up": t("增长"),
  target: t("目标"),
  megaphone: t("喇叭"),
  users: t("人群"),
  calendar: t("日历"),
  "clipboard-list": t("清单"),
  "file-text": t("文档"),
  table: t("表格"),
  mail: t("邮件"),
  "message-circle": t("消息"),
  "shopping-cart": t("购物车"),
  tag: t("标签"),
  gift: t("礼物"),
  rocket: t("火箭"),
  sparkles: t("闪光"),
  lightbulb: t("灯泡"),
  compass: t("指南针"),
  "map-pin": t("地点"),
  bell: t("铃铛"),
  star: t("星标"),
  heart: t("爱心"),
  briefcase: t("公文包"),
  globe: t("地球"),
  search: t("搜索"),
  zap: t("闪电"),
  "book-open": t("书本"),
  camera: t("相机"),
  "pen-line": t("笔"),
  "list-checks": t("待办"),
};

/** 名单里的线条图标（与服务端生成 SVG 同一份数据），用当前文字色描边 */
export function GlyphSvg({ name, className }: { name: string; className?: string }) {
  const nodes = APP_ICON_GLYPHS[name] ?? [];
  return (
    <svg aria-hidden viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className={cn("size-4", className)}>
      {nodes.map(([tag, attrs], i) => createElement(tag, { key: i, ...attrs }))}
    </svg>
  );
}

/** 一组单选（原生 radio：方向键在组内移动，Tab 跳到下一组）；视觉上是按钮格 */
function Choice({ name, checked, label, onSelect, children, className }: { name: string; checked: boolean; label: string; onSelect: () => void; children: React.ReactNode; className?: string }) {
  return (
    <label title={label} className="relative block cursor-pointer">
      <input type="radio" name={name} checked={checked} onChange={onSelect} aria-label={label} className="peer sr-only" />
      <span
        className={cn(
          "flex size-8 items-center justify-center rounded-md border border-transparent bg-surface-2 text-ink-2 transition-colors duration-fast ease-standard hover:bg-hover peer-focus-visible:shadow-focus",
          checked && "border-ink bg-selected text-ink",
          className,
        )}
      >
        {children}
      </span>
    </label>
  );
}

function ColorRow({ value, onChange, name }: { value: string; onChange: (c: string) => void; name: string }) {
  return (
    <div role="radiogroup" aria-label={t("底色")} className="flex flex-wrap gap-1.5">
      {APP_ICON_COLORS.map((c) => (
        <label key={c} title={colorName(c)} className="relative block cursor-pointer">
          <input type="radio" name={name} checked={value === c} onChange={() => onChange(c)} aria-label={colorName(c)} className="peer sr-only" />
          <span aria-hidden style={{ backgroundColor: c }} className={cn("block size-6 rounded-full ring-offset-2 ring-offset-surface peer-focus-visible:shadow-focus", value === c && "ring-2 ring-ink")} />
        </label>
      ))}
    </div>
  );
}

/**
 * 换图标：点大图标打开弹层，三个页签——图标（线条图标 + 底色）、表情（+ 浅底色）、上传图片。
 * 选了就是草稿（页面底部的保存条里保存或撤销）；「用应用自带的图标」回到发布时应用自己的图标（没有就是名字首字）。
 * 没有「让 Kumi 画」：仓库里还没有生成图片的能力，不放做不到的入口。
 */
export function AppIconPicker({ name, iconUrl, draft, current, hasCustom, onChange }: {
  name: string;
  /** 现在要显示的（草稿里的优先） */
  iconUrl?: string;
  draft: IconDraft;
  /** 服务端现在存的设置（回显选中项） */
  current: IconDraft | null;
  /** 现在用的是设置里换的图标（不是应用自带的）：给「用应用自带的图标」 */
  hasCustom: boolean;
  onChange: (icon: IconDraft) => void;
}) {
  const shown = draft.kind === "keep" ? current : draft;
  const [tab, setTab] = useState<"glyph" | "emoji" | "image">(shown?.kind === "emoji" ? "emoji" : shown?.kind === "image" ? "image" : "glyph");
  const [color, setColor] = useState<string>(shown && "color" in shown ? shown.color : APP_ICON_COLORS[0]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const glyph = shown?.kind === "glyph" ? shown.glyph : null;
  const emoji = shown?.kind === "emoji" ? shown.emoji : null;
  const pickFile = async (f: File | undefined) => {
    if (!f) return;
    setBusy(true);
    setError(null);
    try {
      onChange({ kind: "image", data: await iconFromFile(f) });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
      if (file.current) file.current.value = "";
    }
  };
  const showReset = hasCustom ? draft.kind !== "default" : draft.kind !== "keep" && draft.kind !== "default";
  return (
    <div className="flex flex-col items-center gap-1.5">
      <Popover>
        <PopoverTrigger asChild>
          <button
            type="button"
            aria-label={t("更换图标")}
            data-app-icon-trigger
            className="hit-area group relative rounded-xl outline-none transition-transform duration-fast ease-standard focus-visible:shadow-focus motion-safe:active:scale-95"
          >
            <AppIcon name={name} iconUrl={iconUrl} className="size-[72px] rounded-xl text-display" />
            <span aria-hidden className="absolute -right-1.5 -bottom-1.5 flex size-6 items-center justify-center rounded-full border border-border-strong bg-surface text-ink-2 group-hover:text-ink">
              <Pencil className="size-3" />
            </span>
          </button>
        </PopoverTrigger>
        <PopoverContent data-app-icon-picker className="w-[min(20rem,calc(100vw-2rem))] p-3">
          <Tabs value={tab} onValueChange={(v) => setTab(v as typeof tab)}>
            <TabsList aria-label={t("图标的来源")}>
              <TabsTrigger value="glyph">{t("图标")}</TabsTrigger>
              <TabsTrigger value="emoji">{t("表情")}</TabsTrigger>
              <TabsTrigger value="image">{t("上传图片")}</TabsTrigger>
            </TabsList>
            <TabsContent value="glyph" className="mt-3 flex flex-col gap-3">
              <div role="radiogroup" aria-label={t("图标")} className="grid grid-cols-8 gap-1">
                {APP_ICON_GLYPH_NAMES.map((g) => (
                  <Choice key={g} name="app-icon-glyph" checked={glyph === g} label={GLYPH_NAMES[g] ?? g} onSelect={() => onChange({ kind: "glyph", glyph: g, color })}>
                    <GlyphSvg name={g} />
                  </Choice>
                ))}
              </div>
              <ColorRow
                name="app-icon-glyph-color"
                value={color}
                onChange={(c) => {
                  setColor(c);
                  onChange({ kind: "glyph", glyph: glyph ?? APP_ICON_GLYPH_NAMES[0], color: c });
                }}
              />
            </TabsContent>
            <TabsContent value="emoji" className="mt-3 flex flex-col gap-3">
              <div role="radiogroup" aria-label={t("表情")} className="grid grid-cols-8 gap-1">
                {APP_ICON_EMOJIS.map((e) => (
                  <Choice key={e} name="app-icon-emoji" checked={emoji === e} label={e} onSelect={() => onChange({ kind: "emoji", emoji: e, color })}>
                    <span aria-hidden className="text-body leading-none">
                      {e}
                    </span>
                  </Choice>
                ))}
              </div>
              <ColorRow
                name="app-icon-emoji-color"
                value={color}
                onChange={(c) => {
                  setColor(c);
                  onChange({ kind: "emoji", emoji: emoji ?? APP_ICON_EMOJIS[0], color: c });
                }}
              />
              <span className="flex items-center gap-1.5 text-caption text-ink-3">
                <span aria-hidden style={{ backgroundColor: tintOf(color) }} className="inline-block size-3 rounded-xs border border-border-soft" />
                {t("表情用浅色底")}
              </span>
            </TabsContent>
            <TabsContent value="image" className="mt-3 flex flex-col items-start gap-2">
              <p className="m-0 text-caption text-ink-2">{t("PNG、JPEG、WebP 都可以，会居中裁成正方形。不支持 SVG。")}</p>
              <input ref={file} type="file" accept={ICON_ACCEPT} className="sr-only" tabIndex={-1} aria-hidden onChange={(e) => void pickFile(e.target.files?.[0])} />
              <Button size="sm" variant="secondary" disabled={busy} onClick={() => file.current?.click()}>
                {busy ? <Spinner aria-hidden className="size-3.5" /> : <Upload />}
                {busy ? t("处理中…") : t("选择图片…")}
              </Button>
              {error && (
                <p role="alert" className="m-0 text-caption text-err-fg">
                  {error}
                </p>
              )}
            </TabsContent>
          </Tabs>
          {showReset && (
            <div className="mt-3 border-t border-divider pt-2">
              <Button size="sm" variant="ghost" onClick={() => onChange(hasCustom ? { kind: "default" } : { kind: "keep" })}>
                {hasCustom ? t("用应用自带的图标") : t("不换了")}
              </Button>
            </div>
          )}
        </PopoverContent>
      </Popover>
      <span className="text-caption text-ink-3">{t("点击更换")}</span>
    </div>
  );
}
