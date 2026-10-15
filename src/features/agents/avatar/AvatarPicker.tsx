import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { ImageUp, Pencil, ZoomIn } from "lucide-react";
import type { AgentAvatar as AvatarValue } from "../../../../shared/agent-avatar.ts";
import { AgentAvatar, AGENT_ICONS, agentToneClass, type AgentAvatarSize } from "@/components/AgentAvatar";
import { SearchInput } from "@/components/SearchInput";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Segmented } from "@/components/ui/segmented";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { COLOR_OPTIONS } from "../model";
import { AVATAR_CHOICES, filterChoices, type AvatarChoice } from "./choices";
import { ZOOM_MAX, ZOOM_MIN, centerCrop, coverScale, moveCrop, sourceRect, zoomTo, type Crop } from "./crop";
import { encodeAvatar, loadImage, uploadProblem } from "./encode";

export type AvatarState = { color: string; avatar?: AvatarValue };
type Tab = "upload" | "emoji" | "default";
const BOX = 176;
const PREVIEWS: { size: AgentAvatarSize; px: number; round: boolean }[] = [
  { size: "lg", px: 44, round: false },
  { size: "md", px: 36, round: false },
  { size: "sm", px: 28, round: false },
  { size: "xs", px: 20, round: true },
  { size: "2xs", px: 16, round: true },
];
const tabOf = (a?: AvatarValue): Tab => (a?.type === "image" ? "upload" : a ? "emoji" : "default");

/**
 * 名称左边的头像按钮 + 头像弹层（spec 2026-10-09-agent-create §5.4）：上传图片（方形取景、圆形遮罩、缩放、五档预览）、
 * 表情与图标（搜索、底色）、默认（底色 + 首字）。「使用」才交给调用方；编辑页还要点「保存」才落库。
 */
export function AvatarPicker({ name, value, onChange, readOnly, size = "lg", id }: { name: string; value: AvatarState; onChange: (v: AvatarState) => void; readOnly?: boolean; size?: "md" | "lg"; id?: string }) {
  const [open, setOpen] = useState(false);
  const avatar = <AgentAvatar name={name} color={value.color} avatar={value.avatar} size={size} />;
  if (readOnly) return avatar;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          id={id}
          type="button"
          aria-label={t("更换头像")}
          title={t("更换头像")}
          className="hit-area relative shrink-0 rounded-lg outline-none transition-shadow duration-fast hover:shadow-focus focus-visible:shadow-focus"
        >
          {avatar}
          <span aria-hidden className="absolute -right-1 -bottom-1 inline-flex size-4 items-center justify-center rounded-full border border-border-soft bg-surface text-ink-3 [&>svg]:size-2.5">
            <Pencil />
          </span>
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[min(440px,calc(100vw-16px))] p-4" aria-label={t("头像")}>
        {open && (
          <AvatarPanel
            name={name}
            value={value}
            onCancel={() => setOpen(false)}
            onApply={(v) => {
              onChange(v);
              setOpen(false);
            }}
          />
        )}
      </PopoverContent>
    </Popover>
  );
}

function AvatarPanel({ name, value, onApply, onCancel }: { name: string; value: AvatarState; onApply: (v: AvatarState) => void; onCancel: () => void }) {
  const [tab, setTab] = useState<Tab>(tabOf(value.avatar));
  const [color, setColor] = useState(value.color);
  const [choice, setChoice] = useState<AvatarValue | undefined>(value.avatar?.type === "image" ? undefined : value.avatar);
  const upload = useUpload(value.avatar);
  const [busy, setBusy] = useState(false);
  const apply = async () => {
    if (tab === "default") return onApply({ color });
    if (tab === "emoji") return onApply({ color, avatar: choice ?? value.avatar });
    if (!upload.img) return onApply(value);
    setBusy(true);
    try {
      onApply({ color, avatar: encodeAvatar(upload.img, sourceRect(upload.crop, upload.size, BOX)) });
    } finally {
      setBusy(false);
    }
  };
  const canApply = tab === "default" || (tab === "emoji" ? !!(choice ?? (value.avatar && value.avatar.type !== "image")) : !!upload.img);
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="m-0 text-ui font-semibold text-ink">{t("头像")}</h2>
        <Segmented
          aria-label={t("头像来源")}
          value={tab}
          onChange={setTab}
          options={[
            { value: "upload", label: t("上传图片") },
            { value: "emoji", label: t("表情与图标") },
            { value: "default", label: t("avatar::默认") },
          ]}
        />
      </div>
      {tab === "upload" && <UploadTab name={name} color={color} upload={upload} />}
      {tab === "emoji" && <EmojiTab name={name} color={color} onColor={setColor} choice={choice} onChoice={setChoice} />}
      {tab === "default" && (
        <div className="flex flex-col gap-3">
          <ColorRow value={color} onChange={setColor} />
          <PreviewRow render={(s) => <AgentAvatar name={name} color={color} size={s} />} />
          <p className="m-0 text-caption text-ink-3">{t("默认头像是底色加名称的第一个字。")}</p>
        </div>
      )}
      <div className="flex items-center gap-2 border-t border-divider pt-3">
        <Button variant="ghost" size="sm" onClick={() => onApply({ color })}>
          {t("恢复默认")}
        </Button>
        <span className="ml-auto" />
        <Button variant="secondary" size="sm" onClick={onCancel}>
          {t("取消")}
        </Button>
        <Button size="sm" disabled={!canApply || busy} onClick={() => void apply()}>
          {t("使用")}
        </Button>
      </div>
    </div>
  );
}

type Upload = ReturnType<typeof useUpload>;
function useUpload(current?: AvatarValue) {
  const [img, setImg] = useState<HTMLImageElement | null>(null);
  const [crop, setCrop] = useState<Crop>({ zoom: 1, x: 0, y: 0 });
  const [error, setError] = useState<string | null>(null);
  const size = { width: img?.naturalWidth || 1, height: img?.naturalHeight || 1 };
  const take = async (src: Blob) => {
    setError(null);
    try {
      const el = await loadImage(src);
      setImg(el);
      setCrop(centerCrop({ width: el.naturalWidth, height: el.naturalHeight }, BOX));
    } catch (e) {
      setError((e as Error).message);
    }
  };
  // 已经是图片头像：载入现在这张，可以重新取景
  useEffect(() => {
    if (current?.type !== "image" || !current.data) return;
    void fetch(current.data)
      .then((r) => r.blob())
      .then(take)
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只在打开时载入一次
  }, []);
  return {
    img,
    crop,
    size,
    error,
    setCrop,
    pick: (file: File | undefined) => {
      if (!file) return;
      const problem = uploadProblem(file);
      if (problem) return setError(problem);
      void take(file);
    },
  };
}

function UploadTab({ name, color, upload }: { name: string; color: string; upload: Upload }) {
  const input = useRef<HTMLInputElement>(null);
  const drag = useRef<{ x: number; y: number } | null>(null);
  const { img, crop, size } = upload;
  const scale = coverScale(size, BOX) * crop.zoom;
  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (!img) return;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, y: e.clientY };
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!drag.current || !img) return;
    const dx = e.clientX - drag.current.x;
    const dy = e.clientY - drag.current.y;
    drag.current = { x: e.clientX, y: e.clientY };
    upload.setCrop(moveCrop(crop, dx, dy, size, BOX));
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!img) return;
    const step = e.shiftKey ? 16 : 4;
    const moves: Record<string, [number, number]> = { ArrowLeft: [step, 0], ArrowRight: [-step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] };
    if (moves[e.key]) {
      e.preventDefault();
      upload.setCrop(moveCrop(crop, moves[e.key][0], moves[e.key][1], size, BOX));
    } else if (e.key === "+" || e.key === "=" || e.key === "-") {
      e.preventDefault();
      upload.setCrop(zoomTo(crop, crop.zoom + (e.key === "-" ? -0.2 : 0.2), size, BOX));
    }
  };
  const cropped = (px: number) =>
    img ? (
      <img
        src={img.src}
        alt=""
        draggable={false}
        className="pointer-events-none absolute top-0 left-0 max-w-none select-none"
        style={{ width: size.width * scale * (px / BOX), height: size.height * scale * (px / BOX), transform: `translate(${crop.x * (px / BOX)}px, ${crop.y * (px / BOX)}px)` }}
      />
    ) : null;
  return (
    <div className="flex flex-col gap-2">
      <input
        ref={input}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        className="hidden"
        data-avatar-file
        onChange={(e) => {
          upload.pick(e.target.files?.[0]);
          e.target.value = "";
        }}
      />
      <div className="flex flex-wrap gap-4">
        <div className="flex flex-col gap-2">
          <div
            role={img ? "application" : undefined}
            tabIndex={img ? 0 : -1}
            aria-label={img ? t("拖动或用方向键调整取景，+ / - 缩放") : undefined}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={() => (drag.current = null)}
            onKeyDown={onKeyDown}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              upload.pick(e.dataTransfer.files?.[0]);
            }}
            data-avatar-crop
            className={cn("relative shrink-0 touch-none overflow-hidden rounded-md bg-surface-2 outline-none focus-visible:shadow-focus", img ? "cursor-grab active:cursor-grabbing" : "")}
            style={{ width: BOX, height: BOX }}
          >
            {img ? (
              <>
                {cropped(BOX)}
                {/* 圆形取景：圆外压暗；圆内是 xs / 2xs 的圆形头像会看到的范围 */}
                <span aria-hidden className="pointer-events-none absolute inset-0 bg-overlay [mask-image:radial-gradient(circle_closest-side,transparent_98%,black_100%)]" />
                <span aria-hidden className="pointer-events-none absolute inset-0 rounded-full border border-dashed border-surface" />
              </>
            ) : (
              <button type="button" onClick={() => input.current?.click()} className="relative hit-area flex size-full flex-col items-center justify-center gap-2 px-3 text-center text-caption text-ink-3 outline-none hover:bg-hover focus-visible:shadow-focus">
                <ImageUp aria-hidden className="size-5" />
                {t("选择图片，或拖到这里")}
              </button>
            )}
          </div>
          {img && (
            <label className="flex items-center gap-2 text-ink-3">
              <ZoomIn aria-hidden className="size-4 shrink-0" />
              <input
                type="range"
                aria-label={t("缩放")}
                min={ZOOM_MIN}
                max={ZOOM_MAX}
                step={0.05}
                value={crop.zoom}
                onChange={(e) => upload.setCrop(zoomTo(crop, Number(e.target.value), size, BOX))}
                className="min-w-0 flex-1 accent-ink"
              />
            </label>
          )}
        </div>
        <div className="flex min-w-0 flex-1 basis-40 flex-col gap-2">
          <span className="text-caption font-medium text-ink-3">{t("各处的样子")}</span>
          <div className="flex flex-wrap items-end gap-2.5" data-avatar-previews>
            {PREVIEWS.map((p) =>
              p.size === "2xs" || !img ? (
                // 2xs 与没有图片时：画的是回落后的首字（与 AgentAvatar 一致）
                <AgentAvatar key={p.size} name={name} color={color} size={p.size} />
              ) : (
                <span key={p.size} aria-hidden className={cn("relative shrink-0 overflow-hidden bg-surface-2", p.round ? "rounded-full" : p.px >= 44 ? "rounded-lg" : "rounded-md")} style={{ width: p.px, height: p.px }}>
                  {cropped(p.px)}
                </span>
              ),
            )}
          </div>
          <p className="m-0 text-caption text-ink-3">{t("最小一档在侧栏和消息里，显示成名称的第一个字；看不清时换一张主体更大的图。")}</p>
          {img && (
            <Button variant="secondary" size="sm" className="self-start" onClick={() => input.current?.click()}>
              {t("换一张")}
            </Button>
          )}
        </div>
      </div>
      {upload.error && (
        <p role="alert" className="m-0 text-caption text-err-fg">
          {upload.error}
        </p>
      )}
      <p className="m-0 text-caption text-ink-3">{t("PNG、JPG、WebP，不超过 2 MB；保存时压缩到 256 像素。")}</p>
    </div>
  );
}

function EmojiTab({ name, color, onColor, choice, onChoice }: { name: string; color: string; onColor: (c: string) => void; choice?: AvatarValue; onChoice: (a: AvatarValue) => void }) {
  const [q, setQ] = useState("");
  const list = filterChoices(q);
  const grid = useRef<HTMLDivElement>(null);
  const selected = (c: AvatarChoice) => !!choice && choice.type === c.kind && choice.value === c.value;
  // 方向键在网格里移动（8 列）
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const buttons = [...(grid.current?.querySelectorAll<HTMLButtonElement>("button") ?? [])];
    const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (i < 0) return;
    const d = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: 8, ArrowUp: -8 }[e.key];
    if (!d) return;
    e.preventDefault();
    buttons[Math.min(buttons.length - 1, Math.max(0, i + d))]?.focus();
  };
  return (
    <div className="flex flex-col gap-3">
      <SearchInput value={q} onChange={setQ} placeholder={t("搜索表情或图标")} />
      {list.length ? (
        <div ref={grid} role="group" aria-label={t("表情与图标")} onKeyDown={onKeyDown} className="grid max-h-40 grid-cols-8 gap-1 overflow-y-auto">
          {list.map((c) => {
            const Icon = c.kind === "icon" ? AGENT_ICONS[c.value] : null;
            return (
              <button
                key={`${c.kind}:${c.value}`}
                type="button"
                aria-pressed={selected(c)}
                aria-label={c.kind === "emoji" ? c.value : c.value.replace(/-/g, " ")}
                onClick={() => onChoice(c.kind === "emoji" ? { type: "emoji", value: c.value } : { type: "icon", value: c.value })}
                className={cn(
                  "relative hit-area flex aspect-square items-center justify-center rounded-md text-heading outline-none transition-colors duration-fast hover:bg-hover focus-visible:shadow-focus",
                  selected(c) && "bg-selected ring-1 ring-ink",
                )}
              >
                {Icon ? <Icon className="size-4 text-ink-2" /> : c.value}
              </button>
            );
          })}
        </div>
      ) : (
        <p className="m-0 text-caption text-ink-3">{t("没有匹配「{q}」的表情或图标", { q })}</p>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <ColorRow value={color} onChange={onColor} />
        <span className="ml-auto inline-flex items-end gap-2">
          {(["lg", "md", "xs"] as const).map((s) => (
            <AgentAvatar key={s} name={name} color={color} avatar={choice} size={s} />
          ))}
        </span>
      </div>
    </div>
  );
}

function ColorRow({ value, onChange }: { value: string; onChange: (c: string) => void }) {
  return (
    <div className="flex items-center gap-2">
      <span id="avatar-color-label" className="text-caption text-ink-3">
        {t("底色")}
      </span>
      {/* 间距 8px：每个色块的命中区（32px）不压到旁边那个 */}
      <div role="radiogroup" aria-labelledby="avatar-color-label" className="flex gap-2">
        {COLOR_OPTIONS.map((c) => (
          <button
            key={c.value}
            type="button"
            role="radio"
            aria-checked={value === c.value}
            aria-label={c.label}
            onClick={() => onChange(c.value)}
            className={cn("relative hit-area rounded-full p-0.5 outline-none transition-shadow duration-fast focus-visible:shadow-focus", value === c.value ? "ring-2 ring-ink" : "ring-1 ring-border-strong")}
          >
            <span aria-hidden className={cn("block size-5 rounded-full", agentToneClass(c.value))} />
          </button>
        ))}
      </div>
    </div>
  );
}

function PreviewRow({ render }: { render: (s: AgentAvatarSize) => ReactNode }) {
  return <div className="flex items-end gap-2.5">{PREVIEWS.map((p) => <span key={p.size}>{render(p.size)}</span>)}</div>;
}
