import { useCallback, useEffect, useState, type ReactNode } from "react";
import { ExternalLink, FileText, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { go } from "@/app/useRoute";
import { toHash } from "@/app/routes";
import { formatFullTime, formatTime } from "@/lib/format";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { Section } from "@/features/forms/publish/ui";
import { RedeployNotice } from "@/features/landing-pages/code/RedeployNotice";
import { getDomain, listProfiles, redeployDomain, type DomainView as DomainViewData } from "./api";
import { ChangeProfileDialog, DeleteDomainDialog } from "./DomainActions";
import { DomainStatus, Dot } from "./DomainStatus";
import { DomainRouting } from "./DomainRouting";
import { CheckNowButton, guideLead, GuideFooterNote, PtengineRegPanel, RecordsTable, SetupGuideBody, useCelebration, useGuideActions, useGuidePolling } from "./SetupGuide";
import { displayHost, ptengineCell, statusCopy, statusInputOf, type ProfileOption } from "./model";

/**
 * 域名详情（资产详情页 #/assets/<域名> 的正文，src/features/assets/OtherAssetPage.tsx；设计 2026-11-22-domains.md §7 D，静态稿 p1-04）：
 *   - 状态（点 + 文案 + 下一步）；还没连上时就是接入指引（与添加对话框同一份，接入中自动刷新、立即检测）；
 *   - Ptengine 采集登记（需要人去加时：打开 Ptengine 档案设置 /「已在 Ptengine 添加，重新检查」）；
 *   - 「这个域名下的页面」：路径 → 页面（含根路径），点了去页面的发布页；看不到的只计数；
 *   - 归属：所属档案（可改，有已发布页面时先确认并列出页面）、Ptengine 采集、追踪代码；状态与历史（添加、所有权、第一次可用、最近检测）；
 *   - 删除：有已发布页面时被拦并列出页面、可「全部下线后删除」；可选「同时从档案移除」。
 */
export function DomainView({ assetId, onChanged, onDeleted }: { assetId: string; onChanged?: () => void; onDeleted: () => void }) {
  const [view, setView] = useState<DomainViewData | null>(null);
  const [error, setError] = useState("");
  const [profiles, setProfiles] = useState<ProfileOption[] | null>(null);
  const [dialog, setDialog] = useState<null | "profile" | "delete">(null);
  const [redeploying, setRedeploying] = useState(false);
  const load = useCallback(() => {
    setError("");
    getDomain(assetId).then(setView, (e) => setError((e as Error).message));
  }, [assetId]);
  useEffect(load, [load]);
  const actions = useGuideActions(view, setView);
  useGuidePolling(view, setView);
  const celebrate = useCelebration(view);
  // 页面重新部署进行中：每 5 秒刷新进度
  const redeployLive = view?.redeploy?.status === "queued" || view?.redeploy?.status === "running";
  useEffect(() => {
    if (!redeployLive) return;
    const timer = setInterval(() => void getDomain(assetId).then(setView, () => undefined), 5000);
    return () => clearInterval(timer);
  }, [redeployLive, assetId]);
  // 改档案的选择器要档案列表：打开对话框时再取
  const openProfile = () => {
    setDialog("profile");
    if (!profiles) void listProfiles().then(setProfiles, () => setProfiles([]));
  };

  if (error)
    return (
      <div role="alert" className="mx-auto flex max-w-[1040px] flex-col items-start gap-2 text-ui text-err-fg">
        {t("域名加载失败：{error}", { error })}
        <Button size="sm" variant="secondary" onClick={load}>
          {t("重试")}
        </Button>
      </div>
    );
  if (!view)
    return (
      <div className="mx-auto flex max-w-[1040px] flex-col gap-4" aria-busy>
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-40" />
      </div>
    );
  const canEdit = view.permission !== "view";
  const active = view.status === "active";
  const shown = displayHost(view.host, view.unicode);
  const copy = statusCopy(statusInputOf(view), { canEdit });
  const live = view.pages.length + view.hiddenPages;
  const reg = ptengineCell(view.ptengineReg);
  return (
    <div className="mx-auto flex max-w-[1040px] flex-col gap-4" data-domain-view={view.status}>
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        <DomainStatus copy={copy} compact />
        {active && <span className="rounded-full bg-surface-2 px-2 py-0.5 text-micro text-ink-2">{t("HTTPS 证书有效 · 自动续期")}</span>}
        {shown.secondary && <span className="text-caption [overflow-wrap:anywhere] text-ink-3">{shown.secondary}</span>}
      </div>
      <div className="grid min-w-0 grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <div className="flex min-w-0 flex-col gap-4">
          {!active && (
            <Section title={t("接入指引")} description={guideLead(view) ?? copy.hint ?? undefined}>
              <SetupGuideBody view={view} actions={actions} celebrate={celebrate} />
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-divider pt-3">
                <GuideFooterNote view={view} />
                <CheckNowButton view={view} actions={actions} />
              </div>
            </Section>
          )}
          {active && (view.ptengineReg === "needs_action" || view.ptengineReg === "failed" || view.ptengine.profileStatus === "reconnect") && (
            <div data-domain-ptengine-banner>
              <PtengineRegPanel view={view} actions={actions} />
            </div>
          )}
          {active && celebrate && live === 0 && !view.redirectHost && (
            <p className="m-0 flex items-center gap-2 rounded-md bg-ok-bg px-3 py-2.5 text-caption text-ok-fg" data-domain-ready="celebrate">
              <Sparkles aria-hidden className="size-4 shrink-0 motion-safe:animate-in motion-safe:zoom-in-50 motion-safe:fade-in-0 motion-safe:duration-panel" />
              {t("现在可以把落地页发布到这个域名了：在落地页的发布页把地址换成这个域名。")}
            </p>
          )}
          <PagesSection view={view} />
          {(active || view.redirectHost || view.notFoundPage || view.redirectedFrom.length > 0) && <DomainRouting view={view} onView={setView} />}
          {active && (
            <Section title={t("DNS 设置")} description={t("这些记录都检测到了。之后改 DNS 时请保留它们。")}>
              <RecordsTable view={view} />
            </Section>
          )}
        </div>
        <div className="flex min-w-0 flex-col gap-4">
          <Section title={t("归属")}>
            <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-caption" data-domain-owner>
              <dt className="text-ink-3">{t("Ptengine 档案")}</dt>
              <dd className="m-0 flex min-w-0 flex-wrap items-center gap-x-2 text-ink">
                {view.profile ? (
                  <Button variant="link" size="sm" asChild>
                    <a href={toHash({ name: "asset", assetId: view.profile.id })} data-user-content>
                      {view.profile.name ?? t("看不到的档案")}
                    </a>
                  </Button>
                ) : (
                  <span className="text-ink-3">{t("没有归属档案")}</span>
                )}
                {canEdit && (
                  <Button variant="link" size="sm" onClick={openProfile} data-domain-change-profile>
                    {view.profile ? t("更改…") : t("绑定档案…")}
                  </Button>
                )}
              </dd>
              <dt className="text-ink-3">{t("Ptengine 采集")}</dt>
              <dd className="m-0 flex min-w-0 flex-wrap items-center gap-x-1.5 text-ink" data-domain-ptengine-cell>
                <Dot tone={reg.tone} />
                {reg.label}
                {/* Kumi 经 Ptengine 接口登记进去的（与「本来就覆盖」分开说） */}
                {view.ptengineReg === "covered" && view.ptengineRegisteredAt != null && (
                  <span className="text-ink-3" title={formatFullTime(view.ptengineRegisteredAt)} data-domain-ptengine-registered>
                    {"· "}
                    {t("Kumi 于 {time} 登记", { time: formatTime(view.ptengineRegisteredAt) })}
                  </span>
                )}
              </dd>
              <dt className="text-ink-3">{t("追踪代码")}</dt>
              <dd className="m-0 text-ink">{view.profile ? t("自动注入（档案「{name}」）", { name: view.profile.name ?? t("看不到的档案") }) : t("不注入（没有归属档案）")}</dd>
            </dl>
            <RedeployNotice
              state={view.redeploy}
              busy={redeploying}
              canEdit={canEdit}
              onRetry={(mode) => {
                setRedeploying(true);
                redeployDomain(view.id, mode)
                  .then(setView, (e) => toast.error(t("没能重新开始：{error}", { error: (e as Error).message })))
                  .finally(() => setRedeploying(false));
              }}
            />
          </Section>
          <Section title={t("状态与历史")}>
            <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-caption" data-domain-history>
              <HistoryRow at={view.createdAt} label={t("添加到 Kumi")} />
              <HistoryRow at={view.ownershipAt} label={t("所有权验证通过")} />
              <HistoryRow at={view.activeAt} label={t("第一次可用")} />
              <HistoryRow at={view.check.at} label={t("最近检测")} />
              {view.nextCheckAt && <HistoryRow at={view.nextCheckAt} label={t("下次自动检测")} />}
              {!active && view.expiresAt && <HistoryRow at={view.expiresAt} label={t("到这个时间还没连上会过期")} warn />}
            </dl>
          </Section>
          {view.permission === "manage" && (
            <Section title={<span className="text-err-fg">{t("删除域名")}</span>} description={live ? t("有页面在线时不能直接删：先下线，或用「全部下线后删除」。") : t("移到回收站，30 天内可以恢复。")}>
              <div>
                <Button variant="secondary" size="sm" onClick={() => setDialog("delete")} data-domain-delete>
                  {t("删除…")}
                </Button>
              </div>
            </Section>
          )}
        </div>
      </div>
      {dialog === "profile" && profiles && (
        <ChangeProfileDialog
          domain={{ id: view.id, host: view.host, unicode: view.unicode, profileAssetId: view.profile?.id ?? null }}
          profiles={profiles}
          onClose={() => setDialog(null)}
          onDone={(v) => (setView(v), onChanged?.())}
        />
      )}
      {dialog === "delete" && <DeleteDomainDialog domainId={view.id} onClose={() => setDialog(null)} onDone={onDeleted} />}
    </div>
  );
}

function HistoryRow({ at, label, warn }: { at: number | null; label: string; warn?: boolean }) {
  return (
    <>
      <dt className="text-ink-3 tabular-nums" title={at ? formatFullTime(at) : undefined}>
        {at ? formatTime(at) : "—"}
      </dt>
      <dd className={cn("m-0", !at ? "text-ink-4" : warn ? "text-warn-fg" : "text-ink")}>{label}</dd>
    </>
  );
}

/** 这个域名下的页面：路径 → 页面（根路径写 /），点了去页面的发布页；看不到的只计数 */
function PagesSection({ view }: { view: DomainViewData }) {
  const offline = new Set((view.offlinePages ?? []).map((p) => p.id));
  const notFoundId = view.notFoundPage?.id ?? null;
  const pages = [...view.pages, ...(view.offlinePages ?? [])].sort((a, b) => (a.path || "/").localeCompare(b.path || "/"));
  const n = pages.length + view.hiddenPages;
  let body: ReactNode;
  if (!n)
    body = (
      <p className="m-0 text-caption text-ink-3" data-domain-pages-empty>
        {view.redirectHost
          ? t("设了跳转到 {host}，这个域名上不能发页面。", { host: displayHost(view.redirectHost).primary })
          : view.status === "active"
            ? t("还没有页面发布到这里。打开一个落地页的发布页，把「地址」换成这个域名。")
            : t("连上之后，在落地页的发布页把「地址」换成这个域名。")}
      </p>
    );
  else
    body = (
      <>
        <ul className="m-0 flex list-none flex-col divide-y divide-divider rounded-md border border-border-soft p-0" data-domain-page-list>
          {pages.map((p) => (
            <li key={p.id} className="flex min-w-0 items-center gap-3 px-3 py-2" data-domain-page={p.path || "/"}>
              <code className="w-28 shrink-0 truncate rounded-xs bg-surface-2 px-1.5 py-0.5 font-mono text-caption text-ink-2" title={p.path || "/"}>
                {p.path || "/"}
              </code>
              <Button variant="link" size="sm" className="min-w-0 justify-start truncate text-ink no-underline hover:underline" onClick={() => go({ name: "landingPageEdit", id: p.id, tab: "publish" })}>
                <FileText aria-hidden className="size-3.5 shrink-0 text-ink-3" />
                <span className="truncate" data-user-content>
                  {p.name}
                </span>
              </Button>
              {p.id === notFoundId && (
                <span className="shrink-0 rounded-full bg-surface-2 px-2 py-0.5 text-micro text-ink-2" title={t("找不到的路径显示这一页")} data-domain-404-badge>
                  {t("404 页")}
                </span>
              )}
              {offline.has(p.id) ? (
                <span className="ml-auto shrink-0 text-caption text-ink-3" title={t("下线了，地址还留着：恢复上线回到这里；别的页面要用这个路径时会让出")}>
                  {t("已下线 · 404")}
                </span>
              ) : (
                <span className="ml-auto flex shrink-0 items-center gap-1.5 text-caption text-ink-2">
                  <Dot tone="ok" />
                  {t("线上")}
                </span>
              )}
              {p.url && (
                <Button variant="ghost" size="icon-sm" asChild className="shrink-0">
                  <a href={p.url} target="_blank" rel="noreferrer noopener" aria-label={t("打开 {path}", { path: p.path || "/" })} title={p.url}>
                    <ExternalLink />
                  </a>
                </Button>
              )}
            </li>
          ))}
        </ul>
        {view.hiddenPages > 0 && <p className="m-0 text-caption text-ink-3">{t("另有 {n} 个你看不到的页面", { n: view.hiddenPages })}</p>}
      </>
    );
  return (
    <Section
      actions={
        view.status === "active" && view.permission !== "view" && !view.redirectHost ? (
          <Button variant="secondary" size="sm" onClick={() => go({ name: "landingPages" })} data-domain-publish-here>
            {t("发布一个页面到这里")}
          </Button>
        ) : undefined
      }
      title={
        <span className="flex items-baseline gap-2">
          {t("这个域名下的页面")}
          {n > 0 && <span className="text-caption font-normal text-ink-3 tabular-nums">{t("{n} 个路径", { n })}</span>}
        </span>
      }
    >
      {body}
    </Section>
  );
}
