import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronRight, ImageUp, Images, Link2, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import type { Bootstrap } from "../../../shared/types";
import { toHash } from "@/app/routes";
import { assetRoute } from "@/app/assetRoute";
import { canRun as canEditRole } from "@/app/permissions";
import { copyText } from "@/components/CopyButton";
import { EmptyState } from "@/components/EmptyState";
import { FilterChips } from "@/components/FilterChips";
import { FilterRow, PageHeader } from "@/components/PageHeader";
import { SearchInput } from "@/components/SearchInput";
import { Button } from "@/components/ui/button";
import { Segmented } from "@/components/ui/segmented";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { t } from "@/lib/i18n";
import { formatBytes } from "../../../shared/attachments";
import { IMAGE_SOURCES, type ImageSource } from "../../../shared/images.ts";
import { TRASH_DAYS, daysUntilPurge, purgeCountdown } from "../assets/library";
import { SOURCE_LABEL, dimensions, imageGroups, listImages, ownerKindLabel, type ImageGroup, type ImageItem, type ImageScope } from "./api";
import { ImageDetailDrawer } from "./ImageDetailDrawer";
import { ImageLightbox } from "./ImageLightbox";
import { ImageTile, Thumb, TileBadge } from "./ImageTile";
import { UploadProgress } from "./UploadProgress";
import { IMAGE_ACCEPT } from "./uploadPipeline";
import { useImageUpload } from "./useImageUpload";

type Listing = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; items: ImageItem[]; nextCursor: string | null; total: number | null; counts: Partial<Record<ImageSource, number>> };
type Groups = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; groups: ImageGroup[]; truncated: boolean };

const absolute = (url: string) => new URL(url, location.origin).toString();

/**
 * 资产库「图片」视图 #/assets/images（设计 docs/superpowers/specs/2026-11-19-plan-and-assets-design.md §3、§10-2；照 Ptengine ImageAssetPanel）：
 * 网格、搜索（名字、标签、替代文字、用在哪）、来源筛选（带数量）、平铺 / 按引用分组（点一组看它用到的图）、全屏预览、复制地址、
 * 上传（按钮、拖进页面、多张一起；浏览器端先压缩）、详情抽屉；回收站 #/assets/images?trash=1（恢复 / 彻底删除）。
 */
export function ImageLibraryPage({ data, trash, openId }: { data: Bootstrap; trash: boolean; openId?: string }) {
  const canWrite = canEditRole(data.workspace.role);
  const [scope, setScope] = useState<Exclude<ImageScope, "trash">>("all");
  const [source, setSource] = useState<ImageSource>("all");
  const [view, setView] = useState<"grid" | "groups">("grid");
  const [usedBy, setUsedBy] = useState<{ id: string; name: string; kind: string } | null>(null);
  const [query, setQuery] = useState("");
  const [q, setQ] = useState("");
  const [listing, setListing] = useState<Listing>({ status: "loading" });
  const [groups, setGroups] = useState<Groups>({ status: "loading" });
  const [more, setMore] = useState<"idle" | "loading" | string>("idle");
  const [open, setOpen] = useState<string | null>(openId ?? null);
  const [lightbox, setLightbox] = useState<{ images: ImageItem[]; index: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const seq = useRef(0);

  useEffect(() => {
    const timer = setTimeout(() => setQ(query), 250);
    return () => clearTimeout(timer);
  }, [query]);

  const grouped = view === "groups" && !trash && !usedBy;
  const effScope: ImageScope = trash ? "trash" : scope;
  const load = useCallback(async () => {
    const mine = ++seq.current;
    try {
      if (grouped) {
        const r = await imageGroups({ scope: effScope, q, source });
        if (mine === seq.current) setGroups({ status: "ready", groups: r.groups, truncated: r.truncated });
        // 数量（来源筛选上的）照样要：取第一页
        const c = await listImages({ scope: effScope, q, source, limit: 1 });
        if (mine === seq.current) setListing((l) => ({ status: "ready", items: l.status === "ready" ? l.items : [], nextCursor: null, total: c.total ?? null, counts: c.counts ?? {} }));
        return;
      }
      const r = await listImages({ scope: effScope, q, source: usedBy ? "all" : source, usedBy: usedBy?.id });
      if (mine === seq.current) setListing((l) => ({ status: "ready", items: r.items, nextCursor: r.nextCursor, total: r.total ?? null, counts: r.counts ?? (l.status === "ready" ? l.counts : {}) }));
    } catch (e) {
      if (mine !== seq.current) return;
      if (grouped) setGroups({ status: "error", message: (e as Error).message });
      else setListing({ status: "error", message: (e as Error).message });
    }
  }, [grouped, effScope, q, source, usedBy]);
  useEffect(() => {
    if (grouped) setGroups({ status: "loading" });
    else setListing((l) => (l.status === "ready" ? l : { status: "loading" }));
    void load();
  }, [load, grouped]);

  const loadMore = async () => {
    if (listing.status !== "ready" || !listing.nextCursor || more === "loading") return;
    const mine = seq.current;
    setMore("loading");
    try {
      const r = await listImages({ scope: effScope, q, source: usedBy ? "all" : source, usedBy: usedBy?.id, cursor: listing.nextCursor });
      if (mine !== seq.current) return;
      setListing((l) => (l.status === "ready" ? { ...l, items: [...l.items, ...r.items.filter((x) => !l.items.some((y) => y.id === x.id))], nextCursor: r.nextCursor } : l));
      setMore("idle");
    } catch (e) {
      setMore((e as Error).message);
    }
  };
  // 滚到底自动加载下一页
  const sentinel = useRef<HTMLDivElement>(null);
  const cursor = listing.status === "ready" ? listing.nextCursor : null;
  useEffect(() => {
    const el = sentinel.current;
    if (!el || !cursor || more !== "idle" || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver((es) => es.some((x) => x.isIntersecting) && void loadMore(), { rootMargin: "300px" });
    io.observe(el);
    return () => io.disconnect();
  }); // eslint-disable-line react-hooks/exhaustive-deps

  const upload = useImageUpload((images) => {
    if (!images.length) return;
    toast.success(t("已存入 {n} 张图片", { n: images.length }));
    void load();
  });
  const startFiles = (files: File[]) => files.length && upload.start(files);

  const copy = async (url: string) => {
    if (await copyText(absolute(url))) toast.success(t("已复制地址"));
  };
  const items = listing.status === "ready" ? listing.items : [];
  const counts = listing.status === "ready" ? listing.counts : {};
  const tileMeta = (i: ImageItem) => {
    if (trash) {
      const d = daysUntilPurge(i);
      return d === null ? dimensions(i) : purgeCountdown(d);
    }
    return [dimensions(i), i.originalBytes ? `${formatBytes(i.originalBytes)} → ${formatBytes(i.bytes)}` : formatBytes(i.bytes)].filter(Boolean).join(" · ");
  };
  const usesBadge = (i: ImageItem) => {
    const n = i.uses.length + i.hiddenUses;
    if (trash) return undefined;
    return n ? <TileBadge>{t("用在 {n} 处", { n })}</TileBadge> : <TileBadge>{t("未使用")}</TileBadge>;
  };

  const sourceOptions = IMAGE_SOURCES.map((s) => ({ value: s, label: SOURCE_LABEL[s], ...(counts[s] !== undefined ? { count: counts[s] } : {}) }));
  const filtered = !!(q || source !== "all" || scope !== "all" || usedBy);

  const grid = (
    <>
      <ul className="m-0 grid grid-cols-[repeat(auto-fill,minmax(160px,1fr))] gap-4 p-0" aria-label={t("图片")}>
        {items.map((i, idx) => (
          <ImageTile
            key={i.id}
            image={i}
            onClick={() => setOpen(i.id)}
            onDoubleClick={() => setLightbox({ images: items, index: idx })}
            meta={tileMeta(i)}
            badge={usesBadge(i)}
            action={
              !trash && (
                <Button variant="secondary" size="icon-sm" aria-label={t("复制地址")} title={t("复制地址")} onClick={() => void copy(i.url)}>
                  <Link2 />
                </Button>
              )
            }
          />
        ))}
      </ul>
      {cursor && (
        <div ref={sentinel} className="flex justify-center py-2">
          {more === "loading" ? (
            <Spinner className="size-4" />
          ) : more !== "idle" ? (
            <Button variant="secondary" size="sm" onClick={() => (setMore("idle"), void loadMore())}>
              {t("加载失败，重试")}
            </Button>
          ) : (
            <Button variant="ghost" size="sm" onClick={() => void loadMore()}>
              {t("加载更多")}
            </Button>
          )}
        </div>
      )}
    </>
  );

  return (
    <div
      className="flex min-h-0 flex-1 flex-col overflow-y-auto"
      data-image-library={trash ? "trash" : "all"}
      onDragOver={(e) => {
        if (trash || !canWrite || !e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(e) => e.currentTarget === e.target && setDragging(false)}
      onDrop={(e) => {
        if (trash || !canWrite) return;
        e.preventDefault();
        setDragging(false);
        startFiles(Array.from(e.dataTransfer.files));
      }}
    >
      <PageHeader
        title={trash ? t("图片回收站") : t("图片")}
        description={trash ? undefined : t("上传、粘贴、Figma 导出、AI 生成、页面里贴的外链图都存在这里。上传前自动压缩成 WebP；落地页、表单都从这里选图。")}
        notice={
          trash ? (
            <p role="note" className="m-0 rounded-md bg-surface-2 px-3 py-2 text-ui text-ink-2">
              {t("回收站里的图片在移入 {n} 天后自动彻底删除。已发布页面里的图不受影响（发布时已随页面一起发出）。", { n: TRASH_DAYS })}
            </p>
          ) : undefined
        }
        actions={
          <>
            <SearchInput value={query} onChange={setQuery} placeholder={t("搜索名字、标签、用在哪")} className="w-56" />
            {!trash && (
              <Segmented
                aria-label={t("排列方式")}
                value={usedBy ? "grid" : view}
                onChange={(v) => (setUsedBy(null), setView(v))}
                options={[
                  { value: "grid", label: t("平铺") },
                  { value: "groups", label: t("按引用分组") },
                ]}
              />
            )}
            {trash ? (
              <Button variant="secondary" asChild>
                <a href={toHash({ name: "images" })}>{t("返回图片")}</a>
              </Button>
            ) : (
              <>
                <Button variant="ghost" asChild>
                  <a href={toHash({ name: "images", trash: true })}>
                    <Trash2 />
                    {t("回收站")}
                  </a>
                </Button>
                {canWrite && (
                  <Button onClick={() => file.current?.click()} disabled={upload.summary.active} data-image-upload>
                    <ImageUp />
                    {t("上传图片")}
                  </Button>
                )}
              </>
            )}
            <input ref={file} type="file" multiple accept={IMAGE_ACCEPT} className="hidden" data-image-upload-file onChange={(e) => (startFiles(Array.from(e.target.files ?? [])), (e.target.value = ""))} />
          </>
        }
      >
        <nav aria-label={t("当前位置")} className="flex flex-wrap items-center gap-1 text-ui text-ink-3">
          <a href={toHash({ name: "assets" })} className="relative hit-area text-ink-2 no-underline hover:text-ink">
            {t("资产库")}
          </a>
          <ChevronRight aria-hidden className="size-3.5" />
          {trash ? (
            <>
              <a href={toHash({ name: "images" })} className="relative hit-area text-ink-2 no-underline hover:text-ink">
                {t("图片")}
              </a>
              <ChevronRight aria-hidden className="size-3.5" />
              <span>{t("回收站")}</span>
            </>
          ) : (
            <span>{t("图片")}</span>
          )}
        </nav>
        {!trash && (
          <FilterRow>
            <Select value={scope} onValueChange={(v) => setScope(v as typeof scope)}>
              <SelectTrigger size="sm" className="w-auto" aria-label={t("范围")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{t("所有人的")}</SelectItem>
                <SelectItem value="mine">{t("assets::我的")}</SelectItem>
                <SelectItem value="shared">{t("共享给我")}</SelectItem>
              </SelectContent>
            </Select>
            <span aria-hidden className="h-4 w-px bg-divider" />
            {usedBy ? (
              <span className="inline-flex min-w-0 items-center gap-1 rounded-md bg-surface-2 px-2 py-1 text-caption text-ink-2">
                <span className="truncate">{t("用在{kind}「{name}」里的图", { kind: ownerKindLabel(usedBy.kind), name: usedBy.name })}</span>
                <button type="button" className="relative hit-area text-ink-3 hover:text-ink" aria-label={t("回到分组")} onClick={() => setUsedBy(null)}>
                  <X className="size-3.5" />
                </button>
              </span>
            ) : (
              <FilterChips aria-label={t("来源")} value={source} onChange={setSource} options={sourceOptions} />
            )}
          </FilterRow>
        )}
      </PageHeader>

      <div className="mx-4 mt-1 mb-8 flex flex-col gap-4 md:mx-8">
        {dragging && <p className="m-0 rounded-lg border border-dashed border-accent-ink bg-accent-soft px-3 py-8 text-center text-ui text-ink">{t("松开就上传到资产库")}</p>}
        <UploadProgress upload={upload} />

        {grouped ? (
          groups.status === "loading" ? (
            <p className="m-0 text-ui text-ink-3">{t("正在加载…")}</p>
          ) : groups.status === "error" ? (
            <EmptyState compact title={t("图片加载失败")} description={groups.message} action={<Button variant="secondary" size="sm" onClick={() => void load()}>{t("重试")}</Button>} />
          ) : !groups.groups.length ? (
            <EmptyState icon={Images} title={filtered ? t("没有符合条件的图片") : t("还没有图片")} />
          ) : (
            <ul className="m-0 flex list-none flex-col gap-3 p-0" aria-label={t("按引用分组")}>
              {groups.truncated && <li className="text-caption text-ink-3">{t("图片太多，只按最近的 5000 张分组。")}</li>}
              {groups.groups.map((g) => (
                <li key={g.owner?.id ?? "unused"} className="rounded-lg border border-border-soft bg-surface p-3" data-image-group={g.owner?.id ?? "unused"}>
                  <div className="flex items-center gap-2">
                    {g.owner ? (
                      <>
                        <span className="shrink-0 text-caption text-ink-3">{ownerKindLabel(g.owner.kind)}</span>
                        <a href={toHash(assetRoute(g.owner.kind, g.owner.id))} className="relative hit-area flex min-w-0 text-ui font-medium text-ink no-underline hover:underline" data-user-content>
                          <span className="truncate">{g.owner.name}</span>
                        </a>
                      </>
                    ) : (
                      <span className="text-ui font-medium text-ink">{t("未使用")}</span>
                    )}
                    <span className="shrink-0 text-caption text-ink-3">{t("{n} 张", { n: g.count })}</span>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="ml-auto"
                      onClick={() => {
                        if (g.owner) setUsedBy(g.owner);
                        else {
                          setSource("unused");
                          setView("grid");
                        }
                      }}
                    >
                      {t("查看全部")}
                      <ChevronRight />
                    </Button>
                  </div>
                  <div className="mt-2 grid grid-cols-[repeat(auto-fill,minmax(96px,1fr))] gap-2">
                    {g.previews.map((p) => (
                      // 缩略图本身至少 96px 见方，不需要再扩命中区
                      <button key={p.id} type="button" data-hit-exempt="image-group-thumb" onClick={() => setOpen(p.id)} className="overflow-hidden rounded-md border border-border-soft outline-none focus-visible:shadow-focus" aria-label={p.name} title={p.name}>
                        <Thumb src={p.url} alt="" className="aspect-square w-full" />
                      </button>
                    ))}
                  </div>
                </li>
              ))}
            </ul>
          )
        ) : listing.status === "loading" ? (
          <p className="m-0 text-ui text-ink-3">{t("正在加载…")}</p>
        ) : listing.status === "error" ? (
          <EmptyState compact title={t("图片加载失败")} description={listing.message} action={<Button variant="secondary" size="sm" onClick={() => void load()}>{t("重试")}</Button>} />
        ) : items.length === 0 ? (
          <EmptyState
            icon={trash ? Trash2 : Images}
            title={trash ? t("回收站是空的") : filtered ? t("没有符合条件的图片") : t("还没有图片")}
            description={trash || filtered ? undefined : t("上传图片，或者直接拖进这个页面；页面和表单里用到的图也会自动出现在这里。")}
            action={
              filtered ? (
                <Button variant="secondary" size="sm" onClick={() => (setQuery(""), setSource("all"), setScope("all"), setUsedBy(null))}>
                  {t("清空筛选")}
                </Button>
              ) : !trash && canWrite ? (
                <Button size="sm" onClick={() => file.current?.click()}>
                  <ImageUp />
                  {t("上传图片")}
                </Button>
              ) : undefined
            }
          />
        ) : (
          grid
        )}
      </div>

      <ImageDetailDrawer
        id={open}
        data={data}
        onClose={() => setOpen(null)}
        onChanged={() => void load()}
        onPreview={(d) => {
          const idx = items.findIndex((i) => i.id === d.id);
          setLightbox(idx >= 0 ? { images: items, index: idx } : { images: [d], index: 0 });
        }}
      />
      <ImageLightbox images={lightbox?.images ?? []} index={lightbox?.index ?? null} onIndex={(index) => setLightbox((l) => (l ? { ...l, index } : l))} onClose={() => setLightbox(null)} />
    </div>
  );
}
