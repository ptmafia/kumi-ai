import { useState } from "react";
import { toast } from "sonner";
import { Copy, Download, History, Send } from "lucide-react";
import type { LandingPagePublishResult, LandingPageRecord, LandingPageVersionInfo } from "../../../../shared/landing-pages/api.ts";
import { download } from "@/api";
import { go } from "@/app/useRoute";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { formatFullTime, formatListTime } from "@/lib/format";
import { t } from "@/lib/i18n";
import { Section, SettingRow } from "@/features/forms/publish/ui";
import { copyLandingToAssets, landingZipPath, publishLandingPage } from "../api";
import { useAbPageLive } from "@/features/abtests/host";
import { VersionsDrawer } from "../editor/VersionsDrawer";

const SHOWN = 5;

/**
 * 版本（静态稿 07 左下）：最近几版（谁、什么时候、说明、线上 / 发布过 / 有阻止项），没在线上、能发的版本可以直接「发布这一版」（回退到旧版也是这样）；
 * 「全部版本」打开和编辑器同一个版本抽屉（预览成品、回到这一版）。
 */
export function VersionsSection({ record, list, error, canEdit, blocked, onChanged, onResult }: { record: LandingPageRecord; list: LandingPageVersionInfo[] | null; error: string; canEdit: boolean; blocked: boolean; onChanged: () => Promise<void>; onResult?: (r: LandingPagePublishResult) => void }) {
  const [busy, setBusy] = useState<number | null>(null);
  const [drawer, setDrawer] = useState(false);
  const [rollback, setRollback] = useState<number | null>(null);
  const live = record.publishedVersion;
  // 这页正在 A/B 测试：发布中 / 推全中 / 正在改流量或停止时换版本不行（409 abtest_page_live）；测试中可以换，碰到测试中的块服务端会拒（abtest_block_locked）
  const pageLive = useAbPageLive();
  const publish = async (v: number) => {
    if (pageLive?.version) return void toast.info(pageLive.version, { id: "lp-page-live" });
    setBusy(v);
    try {
      const r = await publishLandingPage(record.id, { version: v });
      onResult?.(r);
      toast.success(t("已发布第 {v} 版", { v: r.version }), { description: r.url });
      await onChanged();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  // 线上换回比它旧的版本 = 回退：先确认（下线状态下重新发布某一版不用）
  const pick = (v: number) => (live !== null && v < live ? setRollback(v) : void publish(v));
  return (
    <Section
      title={t("版本")}
      description={t("存为版本或发布时留一版（最近 50 个，发布过的一直保留）。")}
      actions={
        <Button variant="ghost" size="sm" onClick={() => setDrawer(true)} data-lp-versions-all>
          <History />
          {t("全部版本")}
        </Button>
      }
    >
      {pageLive && canEdit && (
        <p className="m-0 text-caption text-warn-fg" data-lp-versions-live>
          {pageLive.version ?? pageLive.note}
        </p>
      )}
      <div data-lp-publish-versions>
        {error ? (
          <p role="alert" className="m-0 text-caption text-err-fg">
            {error}
          </p>
        ) : !list ? (
          <Skeleton className="h-16" />
        ) : list.length === 0 ? (
          <p className="m-0 text-caption text-ink-3">{t("还没有版本。第一次发布时会存成第 1 版。")}</p>
        ) : (
          <ul className="m-0 flex list-none flex-col p-0">
            {record.hasUnpublishedChanges && (
              <li className="flex min-w-0 items-center gap-3 border-b border-divider pb-2">
                <span className="w-10 shrink-0 text-caption font-medium text-ink-2">{t("草稿")}</span>
                <span className="min-w-0 flex-1 truncate text-caption text-ink-3">{t("还没发布的修改：发布时存成新的一版")}</span>
                {blocked && <span className="shrink-0 rounded-full bg-warn-bg px-1.5 text-micro text-warn-fg">{t("待修")}</span>}
              </li>
            )}
            {list.slice(0, SHOWN).map((v) => (
              <li key={v.version} className="flex min-w-0 items-center gap-3 border-t border-divider py-2 first:border-t-0" data-lp-publish-version={v.version}>
                <span className="w-10 shrink-0 text-caption font-medium text-ink tabular-nums">v{v.version}</span>
                <span className="min-w-0 flex-1 truncate text-caption text-ink-2" title={`${v.note ?? ""} · ${v.createdBy} · ${formatFullTime(v.createdAt)}`}>
                  {[v.note || t("（没写说明）"), v.createdBy, formatListTime(v.createdAt)].filter(Boolean).join(" · ")}
                </span>
                {v.live ? (
                  <span className="shrink-0 rounded-full bg-ok-bg px-1.5 text-micro text-ok-fg">{t("线上")}</span>
                ) : v.blocking.length > 0 ? (
                  <span className="shrink-0 rounded-full bg-warn-bg px-1.5 text-micro text-warn-fg">{t("有阻止发布项")}</span>
                ) : canEdit ? (
                  <Button variant="secondary" size="sm" className="shrink-0" disabled={busy !== null} onClick={() => pick(v.version)} data-lp-publish-version-btn={v.version}>
                    {busy === v.version ? <Spinner className="size-3.5" /> : <Send />}
                    {t("发布这一版")}
                  </Button>
                ) : null}
              </li>
            ))}
            {list.length > SHOWN && <li className="pt-1 text-micro text-ink-3">{t("还有 {n} 个更早的版本，在「全部版本」里看", { n: list.length - SHOWN })}</li>}
          </ul>
        )}
      </div>
      <VersionsDrawer
        pageId={record.id}
        open={drawer}
        onClose={() => setDrawer(false)}
        canEdit={canEdit}
        flush={async () => {}}
        onRestored={onChanged}
      />
      <ConfirmDialog
        open={rollback !== null}
        onClose={() => setRollback(null)}
        title={t("把线上换成第 {v} 版？", { v: rollback ?? 0 })}
        description={t("访客刷新就看到第 {v} 版，现在线上的第 {live} 版下线（版本还在，随时能再发布回来）。", { v: rollback ?? 0, live: live ?? 0 })}
        confirmLabel={t("换成第 {v} 版", { v: rollback ?? 0 })}
        tone="danger"
        errorPrefix={t("没能发布：")}
        blockedReason={pageLive?.version ?? null}
        onConfirm={async () => {
          if (rollback === null) return;
          const r = await publishLandingPage(record.id, { version: rollback });
          onResult?.(r);
          toast.success(t("已发布第 {v} 版", { v: r.version }), { description: r.url });
          await onChanged();
        }}
      />
    </Section>
  );
}

/** 其他出口（静态稿 07 右下）：下载 ZIP 自托管、复制成品到资产库（自定义域名并进了「地址」） */
export function ExportsSection({ record, canEdit }: { record: LandingPageRecord; canEdit: boolean }) {
  const [zipping, setZipping] = useState(false);
  const [copying, setCopying] = useState(false);
  const hasVersion = record.publishedVersion !== null;
  const version = record.publishedVersion ?? undefined;
  const zip = async () => {
    setZipping(true);
    try {
      await download(landingZipPath(record.id, version), `${record.slug || "landing-page"}.zip`);
    } catch (e) {
      toast.error(t("没能下载：{error}", { error: (e as Error).message }));
    } finally {
      setZipping(false);
    }
  };
  const copy = async () => {
    setCopying(true);
    try {
      const r = await copyLandingToAssets(record.id, version);
      toast.success(t("已复制到资产库"), { action: { label: t("打开"), onClick: () => go({ name: "asset", assetId: r.id }) } });
    } catch (e) {
      toast.error(t("没能复制：{error}", { error: (e as Error).message }));
    } finally {
      setCopying(false);
    }
  };
  const which = hasVersion ? t("线上那一版") : t("当前草稿");
  return (
    <Section title={t("其他出口")} description={t("用的是{which}的成品。", { which })}>
      <SettingRow label={t("下载 ZIP 自托管")} hint={t("index.html 和图片打成一个包，放到自己的服务器上；打开、点击、提交照样记进这里的「数据」。")}>
        <Button variant="secondary" size="sm" onClick={() => void zip()} disabled={zipping} data-lp-zip>
          {zipping ? <Spinner className="size-3.5" /> : <Download />}
          {t("下载")}
        </Button>
      </SettingRow>
      {canEdit && (
        <SettingRow label={t("复制成品到资产库")} hint={t("成为一份页面资产，可以在对话里 @ 引用、分享。")}>
          <Button variant="secondary" size="sm" onClick={() => void copy()} disabled={copying} data-lp-copy-asset>
            {copying ? <Spinner className="size-3.5" /> : <Copy />}
            {t("复制")}
          </Button>
        </SettingRow>
      )}
    </Section>
  );
}
