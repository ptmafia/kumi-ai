import { useEffect, useRef, useState, type ReactNode } from "react";
import { Maximize2, Replace, RotateCcw, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import type { Bootstrap } from "../../../shared/types";
import { del, post } from "@/api";
import { toHash } from "@/app/routes";
import { assetRoute } from "@/app/assetRoute";
import { Drawer } from "@/components/Drawer";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { CopyButton } from "@/components/CopyButton";
import { StatusPill } from "@/components/StatusPill";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { t } from "@/lib/i18n";
import { formatBytes } from "../../../shared/attachments";
import { trashImpact } from "../../../shared/images.ts";
import { ShareDialog } from "../assets/ShareDialog";
import { joinList } from "../connections/model";
import { ExposureLabel, NameChip, toastTrashed } from "../assets/assetUi";
import { publicLinksEnabled, purgeCountdown, daysUntilPurge } from "../assets/library";
import { ORIGIN_LABEL, dimensions, imageDetail, ownerKindLabel, replaceImage, undoReplace, updateImage, type ImageDetail, type ImageUse, type ReplacePlan } from "./api";
import { ImagePicker, type PickedImage } from "./ImagePicker";
import { Thumb } from "./ImageTile";

const absolute = (url: string) => new URL(url, location.origin).toString();

/** 一处引用：类型、名字（可跳转）、状态 */
function UseRow({ use, onNavigate }: { use: ImageUse; onNavigate?: () => void }) {
  return (
    <li className="flex items-center gap-2 border-t border-divider py-1.5 text-ui first:border-t-0">
      <span className="shrink-0 text-caption text-ink-3">{ownerKindLabel(use.kind)}</span>
      <a href={toHash(assetRoute(use.kind, use.id))} onClick={onNavigate} className="relative hit-area flex min-w-0 flex-1 text-ink no-underline hover:underline" data-user-content>
        <span className="truncate">{use.name}</span>
      </a>
      {!use.inDraft ? <StatusPill tone="neutral">{use.published ? t("只在已发布版本里") : t("只在历史版本里")}</StatusPill> : use.published ? <StatusPill tone="ok">{t("已发布")}</StatusPill> : <StatusPill tone="neutral">{t("草稿")}</StatusPill>}
    </li>
  );
}

function UseList({ uses, hidden, onNavigate }: { uses: ImageUse[]; hidden?: number; onNavigate?: () => void }) {
  return (
    <>
      {uses.length > 0 && (
        <ul className="m-0 list-none p-0">
          {uses.map((u) => (
            <UseRow key={u.id} use={u} onNavigate={onNavigate} />
          ))}
        </ul>
      )}
      {!!hidden && <p className="m-0 text-caption text-ink-3">{t("另有 {n} 份你看不到的资产也用着它", { n: hidden })}</p>}
    </>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-caption text-ink-3">{label}</dt>
      <dd className="m-0 min-w-0 text-ui text-ink">{children}</dd>
    </>
  );
}

/**
 * 图片详情抽屉（设计 §3）：预览（点开全屏）、尺寸与压缩前后、替代文字（可改，AI 写的第一版）、标签、可见范围（分享）、被谁用着、
 * 整体替换（所有引用一起换，先列影响清单；每份资产一笔可撤回的修订；已发布的版本重新发布才生效）、复制地址、移到回收站（草稿里还用着时挡住并列出来）。
 * 回收站里的图：恢复 / 彻底删除。
 */
export function ImageDetailDrawer({ id, data, onClose, onChanged, onPreview }: { id: string | null; data: Bootstrap; onClose: () => void; onChanged: () => void; onPreview: (img: ImageDetail) => void }) {
  const [detail, setDetail] = useState<ImageDetail | null>(null);
  const [error, setError] = useState("");
  const [alt, setAlt] = useState("");
  const [tagDraft, setTagDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [dialog, setDialog] = useState<null | "share" | "pick" | "trash" | "blocked" | "purge" | { replace: PickedImage; plan: ReplacePlan | null }>(null);
  const [blocked, setBlocked] = useState<{ uses: ImageUse[]; hidden: number } | null>(null);
  const [replacing, setReplacing] = useState(false);

  const load = async (imageId: string) => {
    try {
      const d = await imageDetail(imageId);
      setDetail(d);
      setAlt(d.alt);
      setError("");
    } catch (e) {
      setError((e as Error).message);
    }
  };
  useEffect(() => {
    setDetail(null);
    setError("");
    setDialog(null);
    if (id) void load(id);
  }, [id]);

  const canEdit = !!detail && (detail.permission === "edit" || detail.permission === "manage") && !detail.deletedAt;
  const canManage = !!detail && detail.permission === "manage";
  const trashed = !!detail?.deletedAt;

  // 连着加两个标签时第二次要基于第一次的结果：标签先在本地改好（乐观），请求按顺序发
  const tagsRef = useRef<string[]>([]);
  tagsRef.current = detail?.tags ?? [];
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const save = (patch: { alt?: string; tags?: string[] }) => {
    if (!detail) return Promise.resolve();
    if (patch.tags) {
      tagsRef.current = patch.tags;
      setDetail((d) => (d ? { ...d, tags: patch.tags! } : d));
    }
    const run = queue.current.then(() => saveNow(patch));
    queue.current = run.catch(() => undefined);
    return run;
  };
  const saveNow = async (patch: { alt?: string; tags?: string[] }) => {
    if (!detail) return;
    setSaving(true);
    try {
      const r = await updateImage(detail.id, patch);
      // 只回写这次改的字段：并发的另一笔（标签 / 替代文字）不被这次的回答盖掉
      setDetail((d) => (d ? { ...d, ...(patch.alt !== undefined ? { alt: r.alt } : {}), ...(patch.tags ? { tags: tagsRef.current } : {}) } : d));
      if (patch.alt !== undefined) setAlt(r.alt);
      onChanged();
    } catch (e) {
      toast.error(t("保存失败：{error}", { error: (e as Error).message }));
    } finally {
      setSaving(false);
    }
  };
  const addTags = () => {
    if (!detail) return;
    const add = tagDraft.split(/[,，]/).map((x) => x.trim()).filter(Boolean);
    setTagDraft("");
    const cur = tagsRef.current;
    if (add.some((x) => !cur.includes(x))) void save({ tags: [...cur, ...add.filter((x) => !cur.includes(x))] });
  };

  const askTrash = () => {
    if (!detail) return;
    const imp = trashImpact(detail.refs);
    if (imp.blocking.length || detail.hiddenInDraft) {
      setBlocked({ uses: imp.blocking, hidden: detail.hiddenInDraft });
      setDialog("blocked");
    } else if (imp.publishedOnly.length) setDialog("trash");
    else void trashNow();
  };
  const trashNow = async () => {
    if (!detail) return;
    try {
      await del(`/assets/${detail.id}`);
      toastTrashed(detail, onChanged);
      onChanged();
      onClose();
    } catch (e) {
      const err = e as { status?: number; code?: string; details?: { uses?: ImageUse[]; hidden?: number } };
      if (err.code === "image_in_use") {
        setBlocked({ uses: err.details?.uses ?? [], hidden: err.details?.hidden ?? 0 });
        setDialog("blocked");
      } else toast.error(t("删除失败：{error}", { error: (e as Error).message }));
    }
  };
  const restore = async () => {
    if (!detail) return;
    try {
      await post(`/assets/${detail.id}/restore`);
      toast.success(t("已恢复"), { description: <span className="line-clamp-1 break-all">{detail.name}</span> });
      onChanged();
      onClose();
    } catch (e) {
      toast.error(t("恢复失败：{error}", { error: (e as Error).message }));
    }
  };

  const pickReplacement = async (img: PickedImage) => {
    if (!detail) return;
    setDialog({ replace: img, plan: null });
    try {
      const r = await replaceImage(detail.id, img.assetId, true);
      setDialog({ replace: img, plan: r.plan });
    } catch (e) {
      setDialog(null);
      toast.error(t("没能算出影响范围：{error}", { error: (e as Error).message }));
    }
  };
  const doReplace = async (img: PickedImage) => {
    if (!detail) return;
    setReplacing(true);
    try {
      const r = await replaceImage(detail.id, img.assetId);
      setDialog(null);
      onChanged();
      await load(detail.id);
      if (r.failed.length) toast.error(t("{n} 份没换成：{names}", { n: r.failed.length, names: joinList(r.failed.map((f) => t("{name}（{error}）", { name: f.name, error: f.error }))) }));
      if (r.changed.length) {
        const items = r.changed.map((c) => ({ id: c.id, rev: c.rev }));
        toast.success(t("已在 {n} 份资产里换成新图", { n: r.changed.length }), {
          description: r.plan.republish.length ? t("已发布的要重新发布后才换成新图") : undefined,
          duration: 10_000,
          action: {
            label: t("undo::撤销"),
            onClick: () =>
              void undoReplace(items).then(
                (u) => {
                  if (u.skipped.length) toast.warning(t("{n} 份之后又改过，没有撤回：{names}", { n: u.skipped.length, names: joinList(u.skipped.map((s) => s.name)) }));
                  else toast.success(t("已撤回替换"));
                  onChanged();
                  void load(detail.id);
                },
                (e) => toast.error(t("撤回失败：{error}", { error: (e as Error).message })),
              ),
          },
        });
      }
    } catch (e) {
      toast.error(t("替换失败：{error}", { error: (e as Error).message }));
    } finally {
      setReplacing(false);
    }
  };

  const replaceState = dialog && typeof dialog === "object" ? dialog : null;
  const days = detail && trashed ? daysUntilPurge(detail) : null;

  return (
    <>
      <Drawer
        open={!!id}
        onClose={onClose}
        width={420}
        eyebrow={t("图片")}
        title={detail?.name ?? (error ? t("图片") : t("正在加载…"))}
        footerStart={
          detail &&
          canManage &&
          (trashed ? (
            <Button variant="ghost" className="text-err-fg" onClick={() => setDialog("purge")}>
              <Trash2 />
              {t("彻底删除")}
            </Button>
          ) : (
            <Button variant="ghost" onClick={askTrash} data-image-trash>
              <Trash2 />
              {t("移到回收站")}
            </Button>
          ))
        }
        footer={
          detail &&
          (trashed ? (
            canManage && (
              <Button onClick={() => void restore()}>
                <RotateCcw />
                {t("恢复")}
              </Button>
            )
          ) : (
            <>
              <CopyButton text={absolute(detail.url)} label={t("复制地址")} />
              {canEdit && detail.refs.some((u) => u.inDraft) && (
                <Button variant="secondary" onClick={() => setDialog("pick")} data-image-replace>
                  <Replace />
                  {t("整体替换")}
                </Button>
              )}
            </>
          ))
        }
      >
        {error ? (
          <p role="alert" className="m-0 text-ui text-err-fg">
            {error}
          </p>
        ) : !detail ? (
          <Spinner className="size-5" />
        ) : (
          <div className="flex flex-col gap-5" data-image-detail={detail.id}>
            {/* 整块预览图就是按钮（208px 高），不需要再扩命中区 */}
            <button type="button" data-hit-exempt="image-preview" onClick={() => onPreview(detail)} className="group relative block overflow-hidden rounded-lg border border-border-soft outline-none focus-visible:shadow-focus" aria-label={t("全屏查看")}>
              <Thumb src={detail.url} alt={detail.alt || detail.name} className="h-52 w-full" />
              <span className="absolute right-2 bottom-2 rounded-md bg-surface/90 p-1 text-ink-2 opacity-0 transition-opacity duration-fast group-hover:opacity-100 group-focus-visible:opacity-100">
                <Maximize2 aria-hidden className="size-4" />
              </span>
            </button>
            {trashed && days !== null && <p className="m-0 rounded-md bg-surface-2 px-3 py-2 text-ui text-ink-2">{t("在回收站里，{when}。已发布页面里的图不受影响。", { when: purgeCountdown(days) })}</p>}
            <dl className="m-0 grid grid-cols-[5.5rem_1fr] gap-x-3 gap-y-1.5">
              {dimensions(detail) && <Fact label={t("尺寸")}>{dimensions(detail)}</Fact>}
              <Fact label={t("大小")}>{detail.originalBytes ? t("{size}（原图 {original}）", { size: formatBytes(detail.bytes), original: formatBytes(detail.originalBytes) }) : formatBytes(detail.bytes)}</Fact>
              <Fact label={t("格式")}>{detail.mime.replace("image/", "").toUpperCase()}</Fact>
              <Fact label={t("来源")}>{ORIGIN_LABEL[detail.origin] ?? detail.origin}</Fact>
              <Fact label={t("所有者")}>{detail.ownerName || t("已删除的成员")}</Fact>
              <Fact label={t("可见范围")}>
                <span className="flex min-w-0 items-center gap-2">
                  <ExposureLabel item={detail as never} className="text-ui" />
                  {canManage && !trashed && (
                    <Button variant="link" size="sm" onClick={() => setDialog("share")}>
                      {t("分享…")}
                    </Button>
                  )}
                </span>
              </Fact>
            </dl>

            <section className="flex flex-col gap-1.5">
              <label htmlFor="image-alt" className="text-ui font-medium text-ink">
                {t("替代文字")}
              </label>
              <Textarea
                id="image-alt"
                rows={2}
                value={alt}
                maxLength={250}
                disabled={!canEdit || saving}
                placeholder={canEdit ? t("说明图里有什么，读屏和搜索引擎会用到") : t("还没有替代文字")}
                onChange={(e) => setAlt(e.target.value)}
                onBlur={() => alt.trim() !== detail.alt && void save({ alt })}
                data-image-alt
              />
              <p className="m-0 text-micro text-ink-3">{t("上传后 AI 会先看图写一版，可以改；发布时页面里没写替代文字的图用它补上。")}</p>
            </section>

            <section className="flex flex-col gap-1.5">
              <span className="text-ui font-medium text-ink">{t("标签")}</span>
              <div className="flex flex-wrap items-center gap-1.5">
                {detail.tags.map((tag) => (
                  <span key={tag} className="inline-flex items-center gap-1 rounded-md bg-surface-2 px-2 py-0.5 text-caption text-ink-2">
                    {tag}
                    {canEdit && (
                      <button type="button" className="relative hit-area text-ink-3 hover:text-ink" aria-label={t("去掉标签 {tag}", { tag })} onClick={() => void save({ tags: tagsRef.current.filter((x) => x !== tag) })}>
                        <X className="size-3" />
                      </button>
                    )}
                  </span>
                ))}
                {!detail.tags.length && !canEdit && <span className="text-caption text-ink-3">{t("没有标签")}</span>}
                {canEdit && (
                  <Input
                    value={tagDraft}
                    onChange={(e) => setTagDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                        e.preventDefault();
                        addTags();
                      }
                    }}
                    onBlur={addTags}
                    placeholder={t("加标签，回车确认")}
                    aria-label={t("加标签")}
                    className="h-7 w-36 text-caption"
                    data-image-tag-input
                  />
                )}
              </div>
            </section>

            <section className="flex flex-col gap-1.5">
              <span className="text-ui font-medium text-ink">{t("被这些用着")}</span>
              {detail.refs.length || detail.hiddenUses ? <UseList uses={detail.refs} hidden={detail.hiddenUses} onNavigate={onClose} /> : <p className="m-0 text-caption text-ink-3">{t("还没有页面或表单用到它。")}</p>}
              {!trashed && detail.refs.length > 0 && <p className="m-0 text-micro text-ink-3">{t("已发布的页面里的图在发布时已随页面一起发出：移到回收站或整体替换都不影响线上，重新发布后才换。")}</p>}
            </section>
          </div>
        )}
      </Drawer>

      {detail && dialog === "share" && (
        <ShareDialog assetId={detail.id} name={detail.name} kind="file" publicLinksEnabled={publicLinksEnabled(data.settings)} isWorkspaceOwner={data.workspace.role === "owner"} onClose={() => setDialog(null)} onSaved={() => (void load(detail.id), onChanged())} />
      )}

      {detail && (
        <ImagePicker
          open={dialog === "pick"}
          onClose={() => setDialog((d) => (d === "pick" ? null : d))}
          onPick={(img) => void pickReplacement(img)}
          exclude={detail.id}
          title={t("选一张图来替换")}
          description={t("用到「{name}」的页面和表单草稿会一起换成这张；下一步先看影响范围再确认。", { name: detail.name })}
        />
      )}

      {/* 整体替换：影响清单与确认 */}
      <Dialog open={!!replaceState} onOpenChange={(v) => !v && !replacing && setDialog(null)}>
        <DialogContent size="md" data-image-replace-confirm>
          <DialogHeader>
            <DialogTitle>{t("整体替换这张图？")}</DialogTitle>
            <DialogDescription>{replaceState ? t("把「{from}」换成「{to}」。", { from: detail?.name ?? "", to: replaceState.replace.name }) : ""}</DialogDescription>
          </DialogHeader>
          <DialogBody>
            {!replaceState?.plan ? (
              <Spinner className="size-5" />
            ) : (
              <>
                <div className="flex items-center gap-3">
                  <Thumb src={detail?.url ?? ""} alt="" className="size-16 shrink-0 rounded-md border border-border-soft" />
                  <span aria-hidden className="text-ink-3">→</span>
                  <Thumb src={replaceState.replace.url} alt="" className="size-16 shrink-0 rounded-md border border-border-soft" />
                </div>
                {replaceState.plan.change.length ? (
                  <section>
                    <p className="m-0 mb-1 text-ui font-medium text-ink">{t("会换掉这 {n} 份草稿里的图", { n: replaceState.plan.change.length })}</p>
                    <UseList uses={replaceState.plan.change} />
                  </section>
                ) : (
                  <p className="m-0 text-ui text-ink-2">{t("没有你能改的草稿用着它，不会改动任何内容。")}</p>
                )}
                {replaceState.plan.noEdit.length > 0 && (
                  <section>
                    <p className="m-0 mb-1 text-ui font-medium text-ink">{t("你没有编辑权限，不会改动")}</p>
                    <UseList uses={replaceState.plan.noEdit} />
                  </section>
                )}
                {replaceState.plan.hidden > 0 && <p className="m-0 text-caption text-ink-3">{t("另有 {n} 份你看不到的资产用着它，不会改动", { n: replaceState.plan.hidden })}</p>}
                <p className="m-0 rounded-md bg-surface-2 px-3 py-2 text-caption text-ink-2">
                  {replaceState.plan.republish.length
                    ? t("其中 {n} 份已发布：线上版本不变，重新发布后才换成新图。每份草稿各记一笔修改，可以撤销。", { n: replaceState.plan.republish.length })
                    : t("已发布的版本不受影响。每份草稿各记一笔修改，可以撤销。")}
                </p>
              </>
            )}
          </DialogBody>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setDialog(null)} disabled={replacing}>
              {t("取消")}
            </Button>
            <Button disabled={!replaceState?.plan?.change.length || replacing} onClick={() => replaceState && void doReplace(replaceState.replace)} data-image-replace-go>
              {replacing && <Spinner className="size-3.5" />}
              {t("全部换掉")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 还在草稿里用着：不能移到回收站，列出来可跳过去 */}
      <Dialog open={dialog === "blocked"} onOpenChange={(v) => !v && setDialog(null)}>
        <DialogContent size="md" data-image-blocked>
          <DialogHeader>
            <DialogTitle>{t("这张图还在用着，不能移到回收站")}</DialogTitle>
            <DialogDescription>{t("先在下面这些草稿里换掉或删掉它，或者用「整体替换」一次换成别的图。")}</DialogDescription>
          </DialogHeader>
          <DialogBody>
            {detail && <NameChip name={detail.name} />}
            <UseList uses={blocked?.uses ?? []} hidden={blocked?.hidden} onNavigate={() => (setDialog(null), onClose())} />
          </DialogBody>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setDialog(null)}>
              {t("知道了")}
            </Button>
            {canEdit && !!blocked?.uses.length && (
              <Button variant="secondary" onClick={() => setDialog("pick")}>
                <Replace />
                {t("整体替换…")}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={dialog === "trash"}
        onClose={() => setDialog(null)}
        title={t("移到回收站？")}
        confirmLabel={t("移到回收站")}
        description={
          <div className="flex flex-col gap-2">
            {detail && <NameChip name={detail.name} />}
            <p className="m-0">{t("已发布的这些页面还用着它；页面里的图在发布时已随页面发出，线上不受影响。30 天内可以从回收站恢复。")}</p>
            <UseList uses={detail ? trashImpact(detail.refs).publishedOnly : []} />
          </div>
        }
        onConfirm={trashNow}
      />
      <ConfirmDialog
        open={dialog === "purge"}
        onClose={() => setDialog(null)}
        title={t("彻底删除这张图？")}
        confirmLabel={t("彻底删除")}
        description={
          <div className="flex flex-col gap-2">
            {detail && <NameChip name={detail.name} />}
            <p className="m-0">{t("删除后不能恢复。已发布页面里的图不受影响。")}</p>
          </div>
        }
        onConfirm={async () => {
          await del(`/assets/${detail!.id}?purge=1`);
          toast.success(t("已彻底删除"));
          onChanged();
          onClose();
        }}
      />
    </>
  );
}
