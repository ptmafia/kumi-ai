import { useCallback, useEffect, useRef, useState } from "react";
import { ImageUp, Images } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Segmented } from "@/components/ui/segmented";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { SearchInput } from "@/components/SearchInput";
import { EmptyState } from "@/components/EmptyState";
import { t } from "@/lib/i18n";
import { formatBytes } from "../../../shared/attachments";
import { IMAGE_SOURCES, type ImageSource } from "../../../shared/images.ts";
import { SOURCE_LABEL, dimensions, imageFromUrl, listImages, type ImageItem } from "./api";
import { ImageTile } from "./ImageTile";
import { UploadProgress } from "./UploadProgress";
import { IMAGE_ACCEPT } from "./uploadPipeline";
import { useImageUpload, type StoredImage } from "./useImageUpload";
import { GenerateTab, type GeneratePreset } from "./generate/GenerateTab";
import type { GeneratedImage } from "./generate/useImageGeneration";

/** 选出来的图（图片资产地址 /api/files/<id>/<sha>.<ext>） */
export type PickedImage = { assetId: string; url: string; width: number; height: number; name: string; alt: string };

const fromStored = (s: StoredImage, name: string): PickedImage => ({ assetId: s.assetId, url: s.url, width: s.width, height: s.height, name, alt: "" });
const fromItem = (i: ImageItem): PickedImage => ({ assetId: i.id, url: i.url, width: i.width, height: i.height, name: i.name, alt: i.alt });

/**
 * 统一选图器（设计 §3「选图入口统一」）：落地页换图 / 插图、表单图片题与开始 / 结束页、以后的分享图、网站图标、设计规范 Logo、企划附件都用它。
 * 第一屏就有「上传图片」和「贴图片地址」（与原来的换图对话框同样的步数：选文件 → 自动压缩上传 → 用上），下面是资产库里已有的图（点选 → 使用），
 * 「生成」按描述出图（src/features/images/generate/GenerateTab.tsx），生成的图存进图片资产后点选、用上；没有能出图的模型连接时是说明和去设置的链接。
 * 上传：多选、拖进对话框任意位置、在对话框里粘贴截图都行；只传了一张时直接用它，传了多张时回到资产库并选中第一张。
 */
export function ImagePicker({
  open,
  onClose,
  onPick,
  title = t("选择图片"),
  description,
  exclude,
  generate,
  initialMode = "library",
}: {
  open: boolean;
  onClose: () => void;
  onPick: (img: PickedImage) => void;
  title?: string;
  description?: string;
  /** 不列出的图（整体替换时不能选它自己） */
  exclude?: string;
  /** 「生成」页签的预设：归属资产（图登记为它的引用）、预填描述、固定比例、设计规范 */
  generate?: GeneratePreset;
  /** 打开时先到哪个页签（「AI 生成分享图」直接到「生成」） */
  initialMode?: "library" | "generate";
}) {
  const [mode, setMode] = useState<"library" | "generate">(initialMode);
  const [generated, setGenerated] = useState<GeneratedImage | null>(null);
  const [query, setQuery] = useState("");
  const [q, setQ] = useState("");
  const [source, setSource] = useState<ImageSource>("all");
  const [items, setItems] = useState<ImageItem[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loadError, setLoadError] = useState("");
  const [more, setMore] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [url, setUrl] = useState("");
  const [urlBusy, setUrlBusy] = useState(false);
  const [error, setError] = useState("");
  const [dragging, setDragging] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const seq = useRef(0);
  const [reloadKey, setReloadKey] = useState(0);

  const done = (img: PickedImage) => {
    onPick(img);
    onClose();
  };

  const load = useCallback(async () => {
    const mine = ++seq.current;
    setLoadError("");
    try {
      const r = await listImages({ q, source, limit: 48 });
      if (mine !== seq.current) return;
      setItems(r.items);
      setCursor(r.nextCursor);
    } catch (e) {
      if (mine === seq.current) setLoadError((e as Error).message);
    }
  }, [q, source, reloadKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const upload = useImageUpload((images, batch) => {
    if (!images.length) return;
    const first = batch.find((b) => b.image)!;
    // 只传了一张（与原来的换图一样）：直接用上
    if (batch.length === 1) return done(fromStored(images[0]!, first.prepared?.filename ?? first.file.name));
    setSelected(images[0]!.assetId);
    setMode("library");
    setSource("all");
    setQuery("");
    setQ("");
    // 筛选没变时也要重取一次（新传的图要出现）：经 reloadKey 触发同一个加载 effect，不在这里直接调
    setReloadKey((k) => k + 1);
  });

  useEffect(() => {
    const timer = setTimeout(() => setQ(query), 250);
    return () => clearTimeout(timer);
  }, [query]);
  useEffect(() => {
    if (!open) return;
    setItems(null);
    void load();
  }, [open, load]);
  // 关上再打开：从头开始（上一次的进度、错误、选择不留）
  useEffect(() => {
    if (open) return setMode(initialMode);
    setSelected(null);
    setUrl("");
    setError("");
    setGenerated(null);
    upload.clear();
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const loadMore = async () => {
    if (!cursor || more) return;
    setMore(true);
    const mine = seq.current;
    try {
      const r = await listImages({ q, source, limit: 48, cursor });
      if (mine !== seq.current) return;
      setItems((cur) => [...(cur ?? []), ...r.items.filter((i) => !(cur ?? []).some((c) => c.id === i.id))]);
      setCursor(r.nextCursor);
    } catch (e) {
      setLoadError((e as Error).message);
    } finally {
      setMore(false);
    }
  };

  const startFiles = (files: File[]) => {
    if (!files.length) return;
    setError("");
    upload.start(files);
  };
  const submitUrl = async () => {
    const v = url.trim();
    if (!/^https:\/\/\S+$/i.test(v)) return setError(t("请填以 https:// 开头的地址"));
    setUrlBusy(true);
    setError("");
    try {
      const r = await imageFromUrl(v);
      done(fromStored(r, decodeURIComponent(v.split(/[?#]/)[0]!.split("/").pop() || "") || t("图片")));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setUrlBusy(false);
    }
  };

  const busy = upload.summary.active || urlBusy;
  const visible = (items ?? []).filter((i) => i.id !== exclude);
  const chosen = visible.find((i) => i.id === selected);

  return (
    <Dialog open={open} onOpenChange={(v) => !v && !busy && onClose()}>
      <DialogContent
        size="xl"
        data-image-picker
        onDragOver={(e) => {
          if (!e.dataTransfer.types.includes("Files")) return;
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={(e) => e.currentTarget === e.target && setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          startFiles(Array.from(e.dataTransfer.files));
        }}
        onPaste={(e) => {
          const files = Array.from(e.clipboardData.files).filter((f) => f.type.startsWith("image/"));
          if (files.length) {
            e.preventDefault();
            startFiles(files);
          }
        }}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description ?? t("上传的图会先压缩成 WebP 再存进资产库；也可以贴地址，或者用资产库里已有的图。")}</DialogDescription>
        </DialogHeader>
        <DialogBody>
          {/* 第一屏：上传 / 贴地址（与原来的换图对话框一样快） */}
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="secondary" disabled={busy} onClick={() => file.current?.click()} data-image-picker-upload>
              {upload.summary.active ? <Spinner className="size-3.5" /> : <ImageUp />}
              {upload.summary.active ? t("正在上传…") : t("上传图片")}
            </Button>
            <input ref={file} type="file" multiple accept={IMAGE_ACCEPT} className="hidden" data-image-picker-file onChange={(e) => (startFiles(Array.from(e.target.files ?? [])), (e.target.value = ""))} />
            <form
              className="flex min-w-60 flex-1 items-center gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                void submitUrl();
              }}
            >
              <Input value={url} onChange={(e) => setUrl(e.target.value)} placeholder={t("或贴图片地址 https://")} aria-label={t("图片地址")} disabled={busy} data-image-picker-url />
              <Button type="submit" variant="secondary" disabled={busy || !url.trim()}>
                {urlBusy && <Spinner className="size-3.5" />}
                {t("用这个地址")}
              </Button>
            </form>
          </div>
          {dragging && <p className="m-0 rounded-md border border-dashed border-accent-ink bg-accent-soft px-3 py-4 text-center text-ui text-ink">{t("松开就上传")}</p>}
          <UploadProgress upload={upload} />
          {error && (
            <p role="alert" className="m-0 text-caption text-err-fg">
              {error}
            </p>
          )}

          <div className="flex flex-wrap items-center gap-2 border-t border-divider pt-3">
            <Segmented
              aria-label={t("从哪里选")}
              value={mode}
              onChange={setMode}
              options={[
                { value: "library", label: t("资产库") },
                { value: "generate", label: t("生成") },
              ]}
            />
            {mode === "library" && (
              <>
                <SearchInput value={query} onChange={setQuery} placeholder={t("搜索名字、标签、用在哪")} className="min-w-40 flex-1" />
                <Select value={source} onValueChange={(v) => setSource(v as ImageSource)}>
                  <SelectTrigger size="sm" className="w-auto" aria-label={t("来源")}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {IMAGE_SOURCES.map((s) => (
                      <SelectItem key={s} value={s}>
                        {s === "all" ? t("全部来源") : SOURCE_LABEL[s]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </>
            )}
          </div>

          {mode === "generate" ? (
            <GenerateTab open={open} preset={generate} onChosen={setGenerated} onNavigate={onClose} />
          ) : loadError ? (
            <EmptyState
              compact
              title={t("图片加载失败")}
              description={loadError}
              action={
                <Button variant="secondary" size="sm" onClick={() => void load()}>
                  {t("重试")}
                </Button>
              }
            />
          ) : items === null ? (
            <p className="m-0 text-ui text-ink-3">{t("正在加载…")}</p>
          ) : visible.length === 0 ? (
            <EmptyState
              compact
              icon={Images}
              title={q || source !== "all" ? t("没有符合条件的图片") : t("资产库里还没有图片")}
              description={q || source !== "all" ? undefined : t("上传一张，或者把图片拖进来。")}
            />
          ) : (
            <>
              <ul className="m-0 grid grid-cols-[repeat(auto-fill,minmax(128px,1fr))] gap-3 p-0" aria-label={t("资产库里的图片")}>
                {visible.map((i) => (
                  <ImageTile
                    key={i.id}
                    image={i}
                    selected={selected === i.id}
                    onClick={() => setSelected(i.id)}
                    onDoubleClick={() => done(fromItem(i))}
                    meta={[dimensions(i), formatBytes(i.bytes)].filter(Boolean).join(" · ")}
                  />
                ))}
              </ul>
              {cursor && (
                <div className="flex justify-center">
                  <Button variant="ghost" size="sm" onClick={() => void loadMore()} disabled={more}>
                    {more && <Spinner className="size-3.5" />}
                    {t("加载更多")}
                  </Button>
                </div>
              )}
            </>
          )}
        </DialogBody>
        <DialogFooter start={mode === "library" && chosen ? <span className="truncate text-caption text-ink-3">{t("已选：{name}", { name: chosen.name })}</span> : undefined}>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            {t("取消")}
          </Button>
          {mode === "library" ? (
            <Button disabled={!chosen || busy} onClick={() => chosen && done(fromItem(chosen))} data-image-picker-use>
              {t("使用这张图片")}
            </Button>
          ) : (
            // 「生成」页签：出了图、选中一张之后才有这个按钮（没有能出图的连接时不放做不了的按钮）
            generated && (
              <Button disabled={busy} onClick={() => done({ assetId: generated.assetId, url: generated.url, width: generated.width, height: generated.height, name: t("AI 生成"), alt: "" })} data-image-picker-use>
                {t("使用这张图片")}
              </Button>
            )
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
