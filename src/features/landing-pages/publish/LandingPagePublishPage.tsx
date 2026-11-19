import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { CircleAlert, CircleCheck, ExternalLink, PencilLine, PowerOff, Send } from "lucide-react";
import type { LandingPageCheck, LandingPageRecord, LandingPageVersionInfo } from "../../../../shared/landing-pages/api.ts";
import { go } from "@/app/useRoute";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { StatusPill } from "@/components/StatusPill";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { t } from "@/lib/i18n";
import { Section } from "@/features/forms/publish/ui";
import { checkLandingPage, landingVersions, publishLandingPage, unpublishLandingPage } from "../api";
import { hostingLabel, LP_STATUS } from "../model";
import { AddressSection } from "./AddressSection";
import { ExportsSection, VersionsSection } from "./MoreSections";
import { OntologySection, SiteDataLater } from "./OntologySection";

/**
 * 落地页的发布页（设计 docs/superpowers/specs/2026-11-18-official-modules-design.md §8「发布」、§14，静态稿 07）：
 * 顶部状态与「发布 / 下线」；左栏 地址（与托管方式）· 发布前检查 · 版本；右栏 这页在本体里 · 网站数据（晚点）· 其他出口。
 * 发布 = 把草稿存成新版本（服务端编译成品）再发出去；有阻止发布项时不能发。
 */
export function LandingPagePublishPage({ record, canEdit, onRecord, reload }: { record: LandingPageRecord; canEdit: boolean; onRecord: (r: LandingPageRecord) => void; reload: () => Promise<void> }) {
  const [check, setCheck] = useState<LandingPageCheck | null>(null);
  const [checkError, setCheckError] = useState("");
  const [versions, setVersions] = useState<LandingPageVersionInfo[] | null>(null);
  const [versionsError, setVersionsError] = useState("");
  const loadVersions = useCallback(async () => {
    setVersionsError("");
    try {
      setVersions((await landingVersions(record.id)).versions);
    } catch (e) {
      setVersionsError((e as Error).message);
    }
  }, [record.id]);
  useEffect(() => void loadVersions(), [loadVersions]);
  const loadCheck = useCallback(async () => {
    setCheckError("");
    try {
      setCheck(await checkLandingPage(record.id));
    } catch (e) {
      setCheckError((e as Error).message);
    }
  }, [record.id]);
  useEffect(() => void loadCheck(), [loadCheck, record.updatedAt]);
  const changed = async () => {
    await Promise.all([reload(), loadVersions()]);
  };
  // 发布过、现在下线了：和「从没发布过」说法不同
  const everPublished = !!versions?.some((v) => v.published);
  return (
    <div className="min-h-0 flex-1 overflow-y-auto" data-lp-publish-page>
      <div className="mx-auto flex w-full max-w-[1120px] min-w-0 flex-col gap-4 px-4 pt-5 pb-16 md:px-6">
        <PublishBar record={record} canEdit={canEdit} blocking={check?.blocking.length ?? null} everPublished={everPublished} onChanged={changed} />
        <div className="grid min-w-0 grid-cols-1 items-start gap-4 lg:grid-cols-2">
          <div className="flex min-w-0 flex-col gap-4">
            <AddressSection record={record} canEdit={canEdit} onRecord={onRecord} />
            <CheckSection pageId={record.id} check={check} error={checkError} onRetry={() => void loadCheck()} />
            <VersionsSection record={record} list={versions} error={versionsError} canEdit={canEdit} blocked={(check?.blocking.length ?? 0) > 0} onChanged={changed} />
          </div>
          <div className="flex min-w-0 flex-col gap-4">
            <OntologySection record={record} canEdit={canEdit} onRecord={onRecord} />
            <SiteDataLater />
            <ExportsSection record={record} canEdit={canEdit} />
          </div>
        </div>
      </div>
    </div>
  );
}

/** 顶部：状态、线上第几版、草稿有没有没发布的修改；打开页面、下线、发布 */
function PublishBar({ record, canEdit, blocking, everPublished, onChanged }: { record: LandingPageRecord; canEdit: boolean; blocking: number | null; everPublished: boolean; onChanged: () => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [offline, setOffline] = useState(false);
  const published = record.status === "published" && record.publishedVersion !== null;
  const s = LP_STATUS[record.status] ?? LP_STATUS.draft;
  const offlineNow = !published && everPublished;
  const changed = !published || record.hasUnpublishedChanges;
  return (
    <section aria-label={t("发布状态")} data-lp-publish-status={record.status} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-border-soft bg-surface p-4">
      <StatusPill tone={offlineNow ? "warn" : s.tone}>{offlineNow ? t("lp-status::已下线") : s.label()}</StatusPill>
      <span className="text-ui text-ink tabular-nums">{published ? t("线上是第 {v} 版", { v: record.publishedVersion! }) : offlineNow ? t("地址现在打不开") : t("还没有发布过")}</span>
      <span className="min-w-0 text-caption text-ink-3">
        {offlineNow ? t("版本和数据都还在：重新发布，或在「版本」里发布某一版。") : !published ? t("发布后页面才能打开，打开、点击、提交开始记数。") : record.hasUnpublishedChanges ? t("草稿里有还没发布的修改") : t("草稿和线上版本一样")}
      </span>
      <div className="min-w-0 flex-1" />
      {published && record.url && (
        <Button variant="ghost" size="sm" asChild>
          <a href={record.url} target="_blank" rel="noreferrer noopener" data-lp-open-live>
            <ExternalLink />
            {t("打开页面")}
          </a>
        </Button>
      )}
      {canEdit && published && (
        <Button variant="secondary" size="sm" onClick={() => setOffline(true)} data-lp-unpublish>
          <PowerOff />
          {t("下线")}
        </Button>
      )}
      {canEdit && (
        <Button size="sm" disabled={!changed || blocking === null || blocking > 0} title={blocking ? t("先处理发布前检查里的问题") : undefined} onClick={() => setOpen(true)} data-lp-publish-open>
          <Send />
          {published ? t("发布新版本") : offlineNow ? t("重新发布") : t("发布")}
        </Button>
      )}
      {canEdit && <PublishDialog open={open} onOpenChange={setOpen} record={record} again={offlineNow} onDone={onChanged} />}
      <ConfirmDialog
        open={offline}
        onClose={() => setOffline(false)}
        title={t("下线这个落地页？")}
        description={t("下线后地址打不开，广告点进来会看到「找不到页面」。版本和数据都保留，随时可以再发布。")}
        confirmLabel={t("下线")}
        tone="danger"
        errorPrefix={t("没能下线：")}
        onConfirm={async () => {
          await unpublishLandingPage(record.id);
          await onChanged();
          toast.success(t("已下线"));
        }}
      />
    </section>
  );
}

function PublishDialog({ open, onOpenChange, record, again, onDone }: { open: boolean; onOpenChange: (v: boolean) => void; record: LandingPageRecord; again: boolean; onDone: () => Promise<void> }) {
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const published = record.publishedVersion !== null;
  const host = hostingLabel(record.planned.host);
  useEffect(() => {
    if (open) setNote("");
  }, [open]);
  const submit = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const r = await publishLandingPage(record.id, note.trim() ? { note: note.trim() } : {});
      toast.success(t("已发布第 {v} 版", { v: r.version }), { description: r.url });
      onOpenChange(false);
      await onDone();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={(v) => !busy && onOpenChange(v)}>
      <DialogContent size="md">
        <DialogHeader>
          <DialogTitle>{published ? t("发布新版本") : again ? t("重新发布") : t("发布落地页")}</DialogTitle>
          <DialogDescription>{published ? t("草稿存成新版本后发出去，地址不变，访客刷新就看到新版。") : again ? t("把草稿发出去（和最近一版一样时直接用那一版），地址恢复可以打开。") : t("草稿存成第一个版本发出去，之后在这个地址打开。")}</DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-3">
          <div className="flex min-w-0 flex-col gap-0.5 rounded-md bg-surface-2 px-3 py-2">
            <span className="truncate font-mono text-caption text-ink" title={record.planned.url}>
              {record.planned.url}
            </span>
            <span className="text-micro text-ink-3">{host.title}</span>
          </div>
          <div className="flex flex-col gap-1">
            <Label htmlFor="lp-publish-note" className="text-caption text-ink-2">
              {t("这一版改了什么（可选）")}
            </Label>
            <Input id="lp-publish-note" value={note} maxLength={500} placeholder={t("例如：首屏换成试用装主图")} onChange={(e) => setNote(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void submit()} />
          </div>
        </DialogBody>
        <DialogFooter>
          <Button variant="secondary" disabled={busy} onClick={() => onOpenChange(false)}>
            {t("取消")}
          </Button>
          <Button disabled={busy} onClick={() => void submit()} data-lp-publish-confirm>
            {busy && <Spinner className="size-3.5" />}
            {published ? t("发布新版本") : again ? t("重新发布") : t("发布")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** 发布前检查：服务端对草稿的检查（阻止发布项）；修要回编辑器（页面检查里能定位到元素） */
function CheckSection({ pageId, check, error, onRetry }: { pageId: string; check: LandingPageCheck | null; error: string; onRetry: () => void }) {
  const others = check ? check.issues.filter((i) => !i.blocking).length : 0;
  return (
    <Section
      title={t("发布前检查")}
      description={t("和编辑器里「页面检查」同一套：阻止发布的问题清掉才能发。")}
      actions={
        <Button variant="ghost" size="sm" onClick={() => go({ name: "landingPageEdit", id: pageId })}>
          <PencilLine />
          {t("去编辑器")}
        </Button>
      }
    >
      <div data-lp-publish-check>
        {error ? (
          <div role="alert" className="flex flex-wrap items-center gap-2 text-caption text-err-fg">
            <span className="min-w-0 flex-1">{t("检查没做完：{error}", { error })}</span>
            <Button size="sm" variant="secondary" onClick={onRetry}>
              {t("重试")}
            </Button>
          </div>
        ) : !check ? (
          <Skeleton className="h-10" />
        ) : (
          <ul className="m-0 flex list-none flex-col p-0">
            {check.blocking.map((b) => (
              <li key={b.rule} className="flex items-start gap-2 border-t border-divider py-2 first:border-t-0 first:pt-0" data-lp-blocking-rule={b.rule}>
                <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-warn-fg" />
                <span className="min-w-0 flex-1 text-ui text-ink">{b.text}</span>
                {b.count > 1 && <span className="shrink-0 text-caption text-ink-3 tabular-nums">×{b.count}</span>}
              </li>
            ))}
            {check.blocking.length === 0 && (
              <li className="flex items-start gap-2 py-0.5">
                <CircleCheck aria-hidden className="mt-0.5 size-4 shrink-0 text-ok-fg" />
                <span className="text-ui text-ink">{t("没有阻止发布的问题")}</span>
              </li>
            )}
            {others > 0 && (
              <li className="flex items-start gap-2 border-t border-divider pt-2 mt-2">
                <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-ink-4" />
                <span className="min-w-0 flex-1 text-caption text-ink-3">{t("另有 {n} 条提醒不挡发布，在编辑器的「页面检查」里逐条看。", { n: others })}</span>
              </li>
            )}
          </ul>
        )}
      </div>
    </Section>
  );
}
