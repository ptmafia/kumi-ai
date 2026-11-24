import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { CircleAlert, CircleCheck, ExternalLink, Eye, Megaphone, PencilLine, PowerOff, Send, SquareSplitHorizontal } from "lucide-react";
import type { LandingPageCheck, LandingPagePublishResult, LandingPageRecord, LandingPageVersionInfo } from "../../../../shared/landing-pages/api.ts";
import { SEO_TITLE_MAX } from "../../../../shared/landing-pages/seo.ts";
import { go, replaceRoute } from "@/app/useRoute";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { StatusPill } from "@/components/StatusPill";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { t } from "@/lib/i18n";
import { scrollMotion } from "@/lib/motion";
import { Section } from "@/features/forms/publish/ui";
import { useAbPageLive } from "@/features/abtests/host";
import { checkLandingPage, landingVersions, publishLandingPage, unpublishLandingPage, updateLandingSettings } from "../api";
import { hostingLabel, LP_STATUS } from "../model";
import { AddressSection, type PendingAddress } from "./AddressSection";
import { ExportsSection, VersionsSection } from "./MoreSections";
import { OntologySection } from "./OntologySection";
import { OnsiteImpact } from "./OnsiteImpact";
import { useDomainList } from "@/features/domains/DomainList";
import { PlanSection } from "./PlanSection";
import { PageAudit } from "./PageAudit";
import { SeoSection } from "./SeoSection";
import { listOnsite } from "@/features/onsite/api";
import { countByState } from "@/features/onsite/model";
import { optimizeBadges } from "../optimize/model";
import { useAbTests } from "@/features/abtests/useAbTests";
import { AbPageLiveContext } from "@/features/abtests/host";
import { abPageLive } from "@/features/abtests/model";
import type { AbTestStatus } from "../../../../shared/abtests/schema.ts";

/** 数据 / 优化页签里点了「发布」「发布到我的域名」：切到这里打开发布框 / 滚到地址行并展开域名下拉 */
export type PublishIntent = "publish" | "pick_domain";

/** 发布页的分区（#/landing-pages/:id/publish[/seo|/audit]）：缺省「地址与版本」就是原来的发布页 */
export const LP_PUBLISH_SECTIONS = ["main", "seo", "audit"] as const;
export type LpPublishSection = (typeof LP_PUBLISH_SECTIONS)[number];
const SECTION_LABEL: Record<LpPublishSection, () => string> = { main: () => t("地址与版本"), seo: () => t("SEO 与分享"), audit: () => t("页面体检") };
/** 页面标题没填：唯一一条可以在发布框里当场补上的阻止项 */
const TITLE_RULE = "SEO_TITLE_MISSING";

/**
 * 落地页的发布页（设计 docs/superpowers/specs/2026-11-18-official-modules-design.md §8「发布」、§14，静态稿 07）：
 * 顶部状态与「发布 / 下线」（这页有在跑的 A/B 测试、在投的站内触达时带小标签，点了去「优化」页签）；
 * 下面三个分区：地址与版本（缺省：左栏 地址 · 发布前检查 · 版本；右栏 企划 · 这页在本体里 · 其他出口）、
 * SEO 与分享（设计 2026-11-19 §2）、页面体检（纯展示）。
 * 发布 = 把草稿存成新版本（服务端编译成品）再发出去；有阻止发布项时不能发——页面标题没填除外：发布框里预填建议标题，确认即填上并发布（步数不变）。
 */
export function LandingPagePublishPage({
  record,
  canEdit,
  section: rawSection,
  onRecord,
  reload,
  intent,
  onIntentHandled,
}: {
  record: LandingPageRecord;
  canEdit: boolean;
  section?: string;
  /** 换上新记录（外层顺带告诉打开着的编辑器修订号变了） */
  onRecord: (r: LandingPageRecord) => void;
  reload: () => Promise<void>;
  /** 从数据 / 优化页签带过来的意图：打开发布框 / 滚到地址行展开域名下拉；处理完调 onIntentHandled */
  intent: PublishIntent | null;
  onIntentHandled: () => void;
}) {
  const section: LpPublishSection = (LP_PUBLISH_SECTIONS as readonly string[]).includes(rawSection ?? "") ? (rawSection as LpPublishSection) : "main";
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
  // 这次打开发布页后最近一次发布 / 换地址的结果（地址区写「通常 1 分钟内全球生效 / 稍后生效」与追踪代码情况）
  const [result, setResult] = useState<LandingPagePublishResult | null>(null);
  // 地址行上还没保存、但有效的修改：发布照它发（看到什么就发到哪）
  const [pending, setPending] = useState<PendingAddress | null>(null);
  // 发布过、现在下线了：和「从没发布过」说法不同
  const everPublished = !!versions?.some((v) => v.published);
  const titleMissing = !record.settings.seo.title.trim();
  const domains = useDomainList(true);
  // 发布框开合提到这里：数据 / 优化页签的「发布」带过来也打开它；「发布到我的域名」让地址行滚到眼前并展开域名下拉
  const [publishOpen, setPublishOpen] = useState(false);
  const [pickRequest, setPickRequest] = useState(0);
  const clearPick = useCallback(() => setPickRequest(0), []);
  // 这页的 A/B 测试：进入发布后换地址、下线都不行；测试中照常发布新版本（测试中的块两版都锁定），发布中 / 推全中 / 正在改流量或停止时也不能发布（Task 21、23）
  const ab = useAbTests(record.id);
  const pageLive = abPageLive(ab.test);
  // 带过来的意图：发布要等发布前检查做完（有阻止项时滚到检查、说明）；选域名交给地址行
  useEffect(() => {
    if (!intent) return;
    if (intent === "pick_domain") {
      if (section !== "main") replaceRoute({ name: "landingPageEdit", id: record.id, tab: "publish" });
      setPickRequest((n) => n + 1);
      return onIntentHandled();
    }
    if (!check && !checkError) return;
    onIntentHandled();
    if (!canEdit) return;
    const blocking = check ? check.blocking.filter((b) => b.rule !== TITLE_RULE).length : null;
    if (blocking === 0) return setPublishOpen(true);
    if (section !== "main") replaceRoute({ name: "landingPageEdit", id: record.id, tab: "publish" });
    requestAnimationFrame(() => document.querySelector("[data-lp-publish-check]")?.scrollIntoView({ behavior: scrollMotion(), block: "center" }));
    toast.info(blocking === null ? t("发布前检查没做完，处理好后再发布") : t("先处理发布前检查里的问题"));
  }, [intent, check, checkError]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <AbPageLiveContext.Provider value={pageLive}>
    <div className="min-h-0 flex-1 overflow-y-auto" data-lp-publish-page={section}>
      <div className="mx-auto flex w-full max-w-[1120px] min-w-0 flex-col gap-4 px-4 pt-5 pb-16 md:px-6">
        <PublishBar record={record} canEdit={canEdit} abStatus={ab.test?.status ?? null} check={check} everPublished={everPublished} pending={pending} open={publishOpen} setOpen={setPublishOpen} onRecord={onRecord} onChanged={changed} onResult={setResult} />
        <Tabs value={section} onValueChange={(v) => replaceRoute({ name: "landingPageEdit", id: record.id, tab: "publish", ...(v === "main" ? {} : { section: v }) })}>
          <TabsList aria-label={t("发布设置")}>
            {LP_PUBLISH_SECTIONS.map((s) => (
              <TabsTrigger key={s} value={s} data-lp-publish-section={s}>
                {SECTION_LABEL[s]()}
                {s === "seo" && titleMissing && <span className="size-1.5 rounded-full bg-err-fg" aria-label={t("页面标题没填")} />}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        {section === "main" && (
          <div className="grid min-w-0 grid-cols-1 items-start gap-4 lg:grid-cols-2">
            <div className="flex min-w-0 flex-col gap-4">
              <AddressSection record={record} canEdit={canEdit} onRecord={onRecord} result={result} onResult={setResult} onPending={setPending} domains={domains} pickRequest={pickRequest} onPickHandled={clearPick} />
              <CheckSection record={record} canEdit={canEdit} check={check} error={checkError} onRetry={() => void loadCheck()} onRecord={onRecord} />
              <VersionsSection record={record} list={versions} error={versionsError} canEdit={canEdit} blocked={(check?.blocking.length ?? 0) > 0} onChanged={changed} onResult={setResult} />
            </div>
            <div className="flex min-w-0 flex-col gap-4">
              <PlanSection record={record} />
              <OntologySection record={record} canEdit={canEdit} onRecord={onRecord} />
              <ExportsSection record={record} canEdit={canEdit} />
            </div>
          </div>
        )}
        {section === "seo" && <SeoSection record={record} canEdit={canEdit} onRecord={onRecord} />}
        {section === "audit" && <PageAudit record={record} />}
      </div>
    </div>
    </AbPageLiveContext.Provider>
  );
}

/** 顶部：状态、线上第几版、草稿有没有没发布的修改、这页正在优化的小标签；打开页面、下线、发布 */
function PublishBar({ record, canEdit, abStatus, check, everPublished, pending, open, setOpen, onRecord, onChanged, onResult }: { record: LandingPageRecord; canEdit: boolean; abStatus: AbTestStatus | null; check: LandingPageCheck | null; everPublished: boolean; pending: PendingAddress | null; open: boolean; setOpen: (v: boolean) => void; onRecord: (r: LandingPageRecord) => void; onChanged: () => Promise<void>; onResult: (r: LandingPagePublishResult) => void }) {
  const pageLive = useAbPageLive();
  // 页面标题没填不算挡住发布按钮：发布框里当场补上
  const blocking = check ? check.blocking.filter((b) => b.rule !== TITLE_RULE).length : null;
  const [offline, setOffline] = useState(false);
  const published = record.status === "published" && record.publishedVersion !== null;
  const s = LP_STATUS[record.status] ?? LP_STATUS.draft;
  const offlineNow = !published && everPublished;
  // 地址行上有要换的地址时也能发（发布 = 把草稿发到新地址）；只换地址、草稿没改时按钮与状态都说「发到新地址」
  const changed = !published || record.hasUnpublishedChanges || !!pending?.target;
  const moveOnly = published && !record.hasUnpublishedChanges && !!pending?.target;
  // 这页上在投的站内触达（小标签用）：发布、下线之后重新取
  const [onsiteLive, setOnsiteLive] = useState(0);
  useEffect(() => {
    let live = true;
    listOnsite({ pageId: record.id }).then(
      (r) => live && setOnsiteLive(countByState(r.items).live),
      () => live && setOnsiteLive(0),
    );
    return () => void (live = false);
  }, [record.id, record.publishedVersion, record.status]);
  const badges = optimizeBadges({ abStatus, onsiteLive });
  return (
    <section aria-label={t("发布状态")} data-lp-publish-status={record.status} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-border-soft bg-surface p-4">
      <StatusPill tone={offlineNow ? "warn" : s.tone}>{offlineNow ? t("lp-status::已下线") : s.label()}</StatusPill>
      <span className="text-ui text-ink tabular-nums">{published ? t("线上是第 {v} 版", { v: record.publishedVersion! }) : offlineNow ? t("地址现在打不开") : t("还没有发布过")}</span>
      <span className="min-w-0 text-caption text-ink-3">
        {offlineNow ? t("版本和数据都还在：重新发布，或在「版本」里发布某一版。") : !published ? t("发布后页面才能打开，打开、点击、提交开始记数。") : moveOnly ? t("地址换了，还没发到新地址") : record.hasUnpublishedChanges ? t("草稿里有还没发布的修改") : t("草稿和线上版本一样")}
      </span>
      {badges.map((b) => (
        <button
          key={b.key}
          type="button"
          className="relative hit-area inline-flex shrink-0 items-center gap-1 rounded-full bg-accent-soft px-2 py-0.5 text-caption text-accent-ink outline-none hover:underline focus-visible:shadow-focus"
          title={t("去「优化」页签看")}
          onClick={() => go({ name: "landingPageEdit", id: record.id, tab: "optimize" })}
          data-lp-optimize-badge={b.key}
        >
          {b.key === "abtest" ? <SquareSplitHorizontal aria-hidden className="size-3.5" /> : <Megaphone aria-hidden className="size-3.5" />}
          {b.label}
        </button>
      ))}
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
          {moveOnly ? t("发到新地址") : published ? t("发布新版本") : offlineNow ? t("重新发布") : t("发布")}
        </Button>
      )}
      {pageLive && (canEdit || published) && (
        <p className="m-0 w-full text-caption text-warn-fg" data-lp-publish-live>
          {pageLive.note}
        </p>
      )}
      {canEdit && <PublishDialog open={open} onOpenChange={setOpen} record={record} again={offlineNow} pending={pending} suggestedTitle={check?.suggestedTitle ?? record.name} onRecord={onRecord} onDone={onChanged} onResult={onResult} />}
      <ConfirmDialog
        open={offline}
        onClose={() => setOffline(false)}
        title={t("下线这个落地页？")}
        description={
          <>
            {t("下线后地址打不开，广告点进来会看到「找不到页面」。版本和数据都保留，随时可以再发布。")}
            <OnsiteImpact record={record} kind="pause" className="mt-2 flex flex-col gap-1 text-caption text-warn-fg" />
          </>
        }
        confirmLabel={t("下线")}
        tone="danger"
        blockedReason={pageLive?.address ?? null}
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

function PublishDialog({ open, onOpenChange, record, again, pending, suggestedTitle, onRecord, onDone, onResult }: { open: boolean; onOpenChange: (v: boolean) => void; record: LandingPageRecord; again: boolean; pending: PendingAddress | null; suggestedTitle: string; onRecord: (r: LandingPageRecord) => void; onDone: () => Promise<void>; onResult: (r: LandingPagePublishResult) => void }) {
  const [note, setNote] = useState("");
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const pageLive = useAbPageLive();
  /** 服务端拒绝的原因就地写在框里（例如这页正在 A/B 测试：409 abtest_page_live） */
  const [refused, setRefused] = useState<string | null>(null);
  const published = record.publishedVersion !== null;
  const host = hostingLabel(record.planned.host);
  // 地址行上有要换的地址：发到那里（回到 Kumi 地址时完整地址发布后才知道）
  const targetUrl = pending?.target ? (pending.url ?? t("Kumi 地址")) : record.planned.url;
  // 已发布、要换到新地址：标题「发到新地址」；旧地址会打不开时按钮是危险色、写明会停用旧地址
  const moving = published && !!pending?.target;
  const breaks = moving && !!pending?.old?.breaks;
  // 页面标题没填：发布框里多一行，预填建议标题（草稿里第一个标题或页面名称），确认时一起填上
  const [needTitle, setNeedTitle] = useState(false);
  useEffect(() => {
    if (!open) return;
    setNote("");
    setRefused(null);
    const missing = !record.settings.seo.title.trim();
    setNeedTitle(missing);
    if (missing) setTitle(suggestedTitle.slice(0, SEO_TITLE_MAX));
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const submit = async () => {
    if (busy || (needTitle && !title.trim())) return;
    setBusy(true);
    try {
      if (needTitle) onRecord(await updateLandingSettings(record.id, { seo: { title: title.trim() } }));
      const r = await publishLandingPage(record.id, { ...(note.trim() ? { note: note.trim() } : {}), ...(pending?.target ?? {}) });
      onResult(r);
      toast.success(t("已发布第 {v} 版", { v: r.version }), { description: r.url });
      onOpenChange(false);
      await onDone();
    } catch (e) {
      const err = e as { code?: string; message: string };
      if (err.code === "abtest_page_live" || err.code === "abtest_block_locked") setRefused(err.message);
      else toast.error(err.message);
    } finally {
      setBusy(false);
    }
  };
  const live = refused ?? (pending?.target ? pageLive?.address : pageLive?.version) ?? null;
  return (
    <Dialog open={open} onOpenChange={(v) => !busy && onOpenChange(v)}>
      <DialogContent size="md">
        <DialogHeader>
          <DialogTitle>{moving ? t("发到新地址") : published ? t("发布新版本") : again ? t("重新发布") : t("发布落地页")}</DialogTitle>
          <DialogDescription>{pending?.target ? t("草稿存成新版本，发到「地址」里选的新地址。") : published ? t("草稿存成新版本后发出去，地址不变，访客刷新就看到新版。") : again ? t("把草稿发出去（和最近一版一样时直接用那一版），地址恢复可以打开。") : t("草稿存成第一个版本发出去，之后在这个地址打开。")}</DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-3">
          {live && (
            <p role="alert" className="m-0 rounded-md bg-warn-surface px-3 py-2 text-caption text-warn-fg" data-lp-publish-live-alert>
              {live}
            </p>
          )}
          {needTitle && (
            <div className="flex flex-col gap-1" data-lp-publish-title>
              <Label htmlFor="lp-publish-title" className="text-caption text-ink-2">
                {t("页面标题（搜索结果和浏览器标签里显示）")}
              </Label>
              <Input id="lp-publish-title" value={title} maxLength={SEO_TITLE_MAX} autoFocus aria-invalid={!title.trim() || undefined} onChange={(e) => setTitle(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void submit()} />
              <span className="text-micro text-ink-3">{t("还没填页面标题，先用这个；之后在「SEO 与分享」里随时改。")}</span>
            </div>
          )}
          <div className="flex min-w-0 flex-col gap-0.5 rounded-md bg-surface-2 px-3 py-2" data-lp-publish-target>
            <span className="truncate font-mono text-caption text-ink" title={targetUrl}>
              {targetUrl}
            </span>
            <span className="text-micro text-ink-3">{pending?.target ? (pending.target.domainId ? t("你的域名") : hostingLabel(record.kumi.host).title) : host.title}</span>
          </div>
          {pending?.target && pending.old && (
            <p className={pending.old.breaks ? "m-0 text-caption text-warn-fg" : "m-0 text-caption text-ink-3"} data-lp-publish-old>
              {t("旧地址：")}
              {pending.old.text}
            </p>
          )}
          {moving && !!record.adMatch?.count && (
            <p className="m-0 text-caption text-warn-fg" data-lp-publish-ads>
              {breaks
                ? t("本体里有 {n} 个广告的落地页还是旧地址，换过去后会打不开：先在广告平台把落地页改成新地址", { n: record.adMatch.count })
                : t("本体里有 {n} 个广告的落地页还是旧地址，能跳转，但建议在广告平台改成新地址", { n: record.adMatch.count })}
            </p>
          )}
          {moving && record.domain && <OnsiteImpact record={record} kind={pending!.target!.domainId ? "follow" : "leave"} />}
          {pending?.slugPending && <p className="m-0 text-caption text-warn-fg">{t("地址里的名字还没保存：这次仍发到上面的地址，名字在「地址」里保存后再换。")}</p>}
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
          <Button variant={breaks ? "danger" : "primary"} disabled={busy || (needTitle && !title.trim()) || !!live} onClick={() => void submit()} data-lp-publish-confirm>
            {busy && <Spinner className="size-3.5" />}
            {breaks ? t("发布并停用旧地址") : moving ? t("发到新地址") : published ? t("发布新版本") : again ? t("重新发布") : t("发布")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** 发布前检查：服务端对草稿的检查（阻止发布项）；修要回编辑器（页面检查里能定位到元素）。页面标题没填这一条当场就能填上 */
function CheckSection({ record, canEdit, check, error, onRetry, onRecord }: { record: LandingPageRecord; canEdit: boolean; check: LandingPageCheck | null; error: string; onRetry: () => void; onRecord: (r: LandingPageRecord) => void }) {
  const pageId = record.id;
  const others = check ? check.issues.filter((i) => !i.blocking).length : 0;
  return (
    <Section
      title={t("发布前检查")}
      description={t("和编辑器里「页面检查」同一套：阻止发布的问题清掉才能发。")}
      actions={
        <Button variant="ghost" size="sm" onClick={() => go({ name: "landingPageEdit", id: pageId })} data-lp-check-open={canEdit ? "edit" : "view"}>
          {canEdit ? <PencilLine /> : <Eye />}
          {canEdit ? t("去编辑器") : t("在编辑器里看")}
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
            {check.blocking.map((b) =>
              b.rule === TITLE_RULE ? (
                <TitleFix key={b.rule} record={record} canEdit={canEdit} text={b.text} suggested={check.suggestedTitle ?? record.name} onRecord={onRecord} />
              ) : (
                <li key={b.rule} className="flex items-start gap-2 border-t border-divider py-2 first:border-t-0 first:pt-0" data-lp-blocking-rule={b.rule}>
                  <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-warn-fg" />
                  <span className="min-w-0 flex-1 text-ui text-ink">{b.text}</span>
                  {b.count > 1 && <span className="shrink-0 text-caption text-ink-3 tabular-nums">×{b.count}</span>}
                </li>
              ),
            )}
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

/** 阻止项「页面标题没填」：就地填上（预填建议标题），一步完成；也可以去「SEO 与分享」写完整 */
function TitleFix({ record, canEdit, text, suggested, onRecord }: { record: LandingPageRecord; canEdit: boolean; text: string; suggested: string; onRecord: (r: LandingPageRecord) => void }) {
  const [title, setTitle] = useState(suggested.slice(0, SEO_TITLE_MAX));
  const [busy, setBusy] = useState(false);
  const save = async () => {
    if (!title.trim() || busy) return;
    setBusy(true);
    try {
      onRecord(await updateLandingSettings(record.id, { seo: { title: title.trim() } }));
      toast.success(t("页面标题已填上"));
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <li className="flex flex-col gap-2 border-t border-divider py-2 first:border-t-0 first:pt-0" data-lp-blocking-rule={TITLE_RULE}>
      <div className="flex items-start gap-2">
        <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-warn-fg" />
        <span className="min-w-0 flex-1 text-ui text-ink">{text}</span>
      </div>
      {canEdit && (
        <div className="flex min-w-0 flex-wrap items-center gap-2 pl-6">
          <Input aria-label={t("页面标题")} className="h-7 min-w-[12rem] flex-1 text-caption" value={title} maxLength={SEO_TITLE_MAX} onChange={(e) => setTitle(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void save()} data-lp-title-fix />
          <Button size="sm" disabled={busy || !title.trim()} onClick={() => void save()}>
            {busy && <Spinner className="size-3.5" />}
            {t("用这个标题")}
          </Button>
          <Button variant="ghost" size="sm" onClick={() => replaceRoute({ name: "landingPageEdit", id: record.id, tab: "publish", section: "seo" })}>
            {t("去 SEO 与分享")}
          </Button>
        </div>
      )}
    </li>
  );
}
