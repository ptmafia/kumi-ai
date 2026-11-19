import { useCallback, useEffect, useState } from "react";
import { Eye, RotateCcw, Save } from "lucide-react";
import { toast } from "sonner";
import type { LandingPageVersionInfo } from "../../../../shared/landing-pages/api.ts";
import { AssetFrame } from "@/components/AssetFrame";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Drawer } from "@/components/Drawer";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { formatFullTime } from "@/lib/format";
import { t } from "@/lib/i18n";
import { landingVersionHtml, landingVersions, restoreLandingVersion, saveLandingVersion } from "../api";
import { inlineMedia } from "./PreviewPane";

/**
 * 版本（顶栏「版本」，设计 §14-2）：版本只在「存为版本」与发布时生成（自动保存只更新草稿）。这里：存为版本（可写一句说明）、
 * 列出版本（第几版、谁、什么时候、说明、发布过 / 线上），每版可以预览成品、回到这一版（草稿换成那一版的源，当前草稿先存成一版不会丢）。
 */
export function VersionsDrawer({ pageId, open, onClose, canEdit, flush, onRestored }: { pageId: string; open: boolean; onClose: () => void; canEdit: boolean; flush: () => Promise<void>; onRestored: () => Promise<void> }) {
  const [list, setList] = useState<LandingPageVersionInfo[] | null>(null);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [preview, setPreview] = useState<{ v: number; html: string | null } | null>(null);
  const [restoring, setRestoring] = useState<number | null>(null);
  const load = useCallback(async () => {
    try {
      setError("");
      setList((await landingVersions(pageId)).versions);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [pageId]);
  useEffect(() => {
    if (open) void load();
  }, [open, load]);

  const saveVersion = async () => {
    setSaving(true);
    try {
      await flush();
      const v = await saveLandingVersion(pageId, note.trim() || undefined);
      setNote("");
      toast.success(t("已存为第 {v} 版", { v: v.version }));
      await load();
    } catch (e) {
      toast.error(t("没存成版本：{error}", { error: (e as Error).message }));
    } finally {
      setSaving(false);
    }
  };
  const openPreview = async (v: number) => {
    setPreview({ v, html: null });
    try {
      const { html } = await landingVersionHtml(pageId, v);
      const inlined = await inlineMedia(html, pageId);
      setPreview((p) => (p?.v === v ? { v, html: inlined } : p));
    } catch (e) {
      setPreview(null);
      toast.error(t("预览没打开：{error}", { error: (e as Error).message }));
    }
  };
  return (
    <>
      <Drawer open={open} onClose={onClose} title={t("版本")} description={t("存为版本或发布时留一版（最近 50 个，发布过的一直保留）。自动保存只更新草稿。")} width={420}>
        <div className="flex flex-col gap-4" data-lp-versions-drawer>
          {canEdit && (
            <form
              className="flex items-center gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                void saveVersion();
              }}
            >
              <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder={t("这一版改了什么（可不填）")} aria-label={t("版本说明")} maxLength={200} disabled={saving} data-lp-version-note />
              <Button type="submit" disabled={saving} data-lp-save-version>
                {saving ? <Spinner className="size-3.5" /> : <Save />}
                {t("存为版本")}
              </Button>
            </form>
          )}
          {error ? (
            <p role="alert" className="m-0 text-caption text-err-fg">
              {error}
            </p>
          ) : !list ? (
            <Skeleton className="h-24 w-full" />
          ) : list.length === 0 ? (
            <p className="m-0 text-caption text-ink-3">{t("还没有版本。改到满意时点「存为版本」，或者发布时会自动留一版。")}</p>
          ) : (
            <ul className="m-0 flex list-none flex-col gap-2 p-0">
              {list.map((v) => (
                <li key={v.version} className="flex flex-col gap-1 rounded-md border border-border-soft px-3 py-2" data-lp-version={v.version}>
                  <div className="flex items-center gap-2">
                    <span className="text-ui font-medium text-ink tabular-nums">{t("第 {v} 版", { v: v.version })}</span>
                    {v.live && <span className="rounded-full bg-ok-bg px-1.5 text-micro text-ok-fg">{t("线上")}</span>}
                    {!v.live && v.published && <span className="rounded-full bg-surface-2 px-1.5 text-micro text-ink-3">{t("发布过")}</span>}
                    {v.blocking.length > 0 && <span className="rounded-full bg-warn-bg px-1.5 text-micro text-warn-fg">{t("有阻止发布项")}</span>}
                    <span className="ml-auto text-micro text-ink-3">{formatFullTime(v.createdAt)}</span>
                  </div>
                  <p className="m-0 text-caption text-ink-2">{v.note || t("（没写说明）")}</p>
                  <div className="flex items-center gap-1">
                    <span className="flex-1 text-micro text-ink-3">{v.createdBy}</span>
                    <Button variant="ghost" size="sm" onClick={() => void openPreview(v.version)}>
                      <Eye />
                      {t("预览")}
                    </Button>
                    {canEdit && (
                      <Button variant="ghost" size="sm" onClick={() => setRestoring(v.version)}>
                        <RotateCcw />
                        {t("回到这一版")}
                      </Button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </Drawer>
      <Dialog open={!!preview} onOpenChange={(v) => !v && setPreview(null)}>
        <DialogContent size="xl" className="h-[85vh]">
          <DialogHeader>
            <DialogTitle>{preview ? t("第 {v} 版", { v: preview.v }) : ""}</DialogTitle>
          </DialogHeader>
          <div className="min-h-0 flex-1 overflow-hidden rounded-md border border-border-soft">
            {preview?.html ? (
              <AssetFrame title={t("版本预览")} content={preview.html} />
            ) : (
              <div className="flex h-full items-center justify-center">
                <Spinner label={t("正在加载…")} />
              </div>
            )}
          </div>
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={restoring !== null}
        onClose={() => setRestoring(null)}
        title={t("回到第 {v} 版？", { v: restoring ?? 0 })}
        description={t("草稿会换成第 {v} 版的内容，编辑器的撤销记录清空。现在的草稿先存成一个新版本，之后还能回来。", { v: restoring ?? 0 })}
        confirmLabel={t("回到这一版")}
        tone="primary"
        errorPrefix={t("没能回到这一版：")}
        onConfirm={async () => {
          if (restoring === null) return;
          await flush();
          await saveLandingVersion(pageId, t("回到第 {v} 版之前的草稿", { v: restoring }));
          await restoreLandingVersion(pageId, restoring);
          await onRestored();
          await load();
          onClose();
          toast.success(t("已回到第 {v} 版", { v: restoring }));
        }}
      />
    </>
  );
}
