import { CircleCheck, Clock, ExternalLink, QrCode as QrIcon } from "lucide-react";
import type { LandingPagePublishResult } from "../../../../shared/landing-pages/api.ts";
import { CopyButton } from "@/components/CopyButton";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { toHash } from "@/app/routes";
import { formatTime } from "@/lib/format";
import { t } from "@/lib/i18n";
import { QrCode } from "@/features/forms/publish/ui";
import type { DomainView } from "@/features/domains/api";
import { Dot } from "@/features/domains/DomainStatus";
import { PtengineRegPanel, type GuideActions } from "@/features/domains/SetupGuide";

/**
 * 发布结果（设计 2026-11-22-domains.md §7 E-3；静态稿 p1-05「发布成功」）：线上地址可复制 / 打开 / 二维码（弹层，不出屏）；
 * 刚发布过时写「通常 1 分钟内全球生效」或「稍后生效」（路径表这次没写成，后台会补上）；发在客户域名上时写 Ptengine 采集的情况：
 * 已就绪 / 等待登记（附动作，与资产库接入指引同一块）/ 档案需要重新连接 / 域名没绑档案。
 */
export function PublishResult({
  url,
  name,
  result,
  domain,
  actions,
}: {
  url: string;
  name: string;
  /** 这次会话里刚发布 / 换地址的结果（没有就只显示地址） */
  result: LandingPagePublishResult | null;
  /** 页面在客户域名上时的域名详情（Ptengine 采集情况） */
  domain: DomainView | null;
  actions: GuideActions | null;
}) {
  const queued = result?.routes === "queued";
  return (
    <div className="flex min-w-0 flex-col gap-2" data-lp-publish-result>
      {result && (
        <p className="m-0 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-caption text-ink-2" role="status">
          {queued ? <Clock aria-hidden className="size-3.5 text-warn-fg" /> : <CircleCheck aria-hidden className="size-3.5 text-ok-fg" />}
          <span className="font-medium text-ink">{t("已发布第 {v} 版", { v: result.version })}</span>
          <span className="text-ink-3" data-lp-publish-effect={queued ? "queued" : "synced"}>
            {queued
              ? result.routesRetryAt
                ? t("稍后生效：路由正在写入，Kumi 会在 {time} 前后自动补上", { time: formatTime(result.routesRetryAt) })
                : t("稍后生效：路由正在写入，Kumi 会自动补上")
              : t("通常 1 分钟内全球生效")}
          </span>
        </p>
      )}
      <div className="flex min-w-0 items-center gap-1 rounded-md border border-border-soft bg-surface-2 pl-3">
        <span aria-label={t("落地页地址")} className="min-w-0 flex-1 truncate py-1.5 font-mono text-caption text-ink" title={url} data-lp-live-url>
          {url}
        </span>
        <CopyButton text={url} label={t("复制")} labelClassName="sr-only" className="shrink-0" />
        <Button variant="ghost" size="icon-sm" asChild className="shrink-0">
          <a href={url} target="_blank" rel="noreferrer noopener" aria-label={t("打开页面")} title={t("打开页面")}>
            <ExternalLink />
          </a>
        </Button>
        <Popover>
          <PopoverTrigger asChild>
            <Button variant="ghost" size="icon-sm" className="shrink-0" aria-label={t("二维码")} title={t("二维码")} data-lp-qr>
              <QrIcon />
            </Button>
          </PopoverTrigger>
          <PopoverContent align="end" collisionPadding={16} className="flex w-auto flex-col items-center gap-1 p-3" data-lp-qr-popover>
            <QrCode text={url} size={144} name={name} alt={t("落地页的二维码")} />
            <span className="max-w-[12rem] text-center text-micro text-ink-3">{t("扫码打开线上页面；下载的是可无损放大的 SVG，适合印刷。")}</span>
          </PopoverContent>
        </Popover>
      </div>
      {domain && <PtengineLine domain={domain} actions={actions} tracking={result?.domain?.id === domain.id ? result.tracking : undefined} />}
    </div>
  );
}

/** 「Ptengine 采集：…」一行（发在客户域名上时） */
function PtengineLine({ domain, actions, tracking }: { domain: DomainView; actions: GuideActions | null; tracking?: LandingPagePublishResult["tracking"] }) {
  if (!domain.profile)
    return (
      <p className="m-0 flex flex-wrap items-center gap-x-2 text-caption text-ink-3" data-lp-ptengine="none">
        <Dot tone="neutral" />
        {t("Ptengine 采集：这个域名没绑档案，页面不带追踪代码")}
        {domain.permission !== "view" && (
          <Button variant="link" size="sm" asChild>
            <a href={toHash({ name: "asset", assetId: domain.id })}>{t("去绑定")}</a>
          </Button>
        )}
      </p>
    );
  const name = domain.profile.name ?? t("看不到的档案");
  if (domain.ptengine.profileStatus === "reconnect")
    return (
      <div className="flex flex-col gap-1.5 rounded-md bg-warn-surface px-3 py-2 text-caption text-warn-fg" data-lp-ptengine="reconnect">
        <p className="m-0">{t("Ptengine 采集：档案「{name}」需要重新连接。页面照常带追踪代码、照常采集；Kumi 暂时读不到数据。", { name })}</p>
        <div>
          <Button size="sm" variant="secondary" asChild>
            <a href={toHash({ name: "asset", assetId: domain.profile.id })}>{t("重新连接")}</a>
          </Button>
        </div>
      </div>
    );
  if (domain.ptengineReg === "needs_action" || domain.ptengineReg === "failed")
    return actions ? (
      <div className="flex flex-col gap-1" data-lp-ptengine="waiting">
        <p className="m-0 text-caption font-medium text-warn-fg">{t("Ptengine 采集：等待登记 · 页面已带上档案「{name}」的追踪代码", { name })}</p>
        <PtengineRegPanel view={domain} actions={actions} />
      </div>
    ) : null;
  return (
    <p className="m-0 flex flex-wrap items-center gap-x-2 rounded-md bg-ok-bg px-3 py-2 text-caption text-ok-fg" data-lp-ptengine="ready">
      <Dot tone="ok" />
      {t("Ptengine 采集：已就绪 · 计入档案「{name}」", { name })}
      {tracking === "code_tag" && <span className="text-ink-3">{t("（代码标签里已有这个档案的追踪代码，没有重复加）")}</span>}
    </p>
  );
}
