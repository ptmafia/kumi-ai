// 客户站追踪代码检测（计划 2026-11-22-ptengine-native Task 30；设计 §9.9；静态稿 p5-02「投到客户站 · 追踪代码检测」、p5-04「客户站页面规则」）。
// 三态：找到了 / 没找到（怎么安装 · 我已通过标签管理器安装）/ 人说已通过标签管理器装好；还没检测给「检测」；主机名不在档案的采集范围 = 等待登记（打开 Ptengine 档案设置 · 我已添加，重新检查）。
// 打不开不改结论，如实写原因；页面里有标签管理器时提示「可能装在标签管理器里」。
import { useState } from "react";
import { toast } from "sonner";
import { CircleCheck, CircleDashed, ExternalLink, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { CopyButton } from "@/components/CopyButton";
import { formatTime } from "@/lib/format";
import { t } from "@/lib/i18n";
import type { OnsiteSiteCheck } from "../../../shared/onsite/schema.ts";
import type { OnsiteSiteCheckResult } from "../../../shared/onsite/api.ts";
import { ptengineProfile } from "@/features/ptengine/api";
import { checkOnsiteSite, markOnsiteInstalled } from "./api";

/** 打不开的原因写成人话 */
export function unreachableText(reason: string | null): string {
  if (!reason) return t("页面打不开");
  if (reason === "timeout") return t("页面 15 秒没打开");
  if (reason === "HTTP_404" || reason === "HTTP_410") return t("这个页面不存在（{code}）", { code: reason.slice(5) });
  if (/^HTTP_4\d\d$/.test(reason)) return t("网站拒绝了 Kumi 的访问（{code}）", { code: reason.slice(5) });
  if (/^HTTP_5\d\d$/.test(reason)) return t("网站暂时出错（{code}）", { code: reason.slice(5) });
  if (reason.startsWith("HTTP_")) return t("页面打不开（{reason}）", { reason: reason.slice(5) });
  if (reason === "too_many_redirects") return t("页面跳转太多次");
  return t("页面打不开（{reason}）", { reason });
}

/** 安装说明：这个档案的追踪代码（复制贴进页面 <head>，或在标签管理器里加一个自定义 HTML 标签） */
export function InstallHelp({ profileId }: { profileId: string }) {
  const [snippet, setSnippet] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const toggle = () => {
    setOpen((v) => !v);
    if (!snippet) ptengineProfile(profileId).then((d) => setSnippet(d.trackingSnippet), (e) => setSnippet(`— ${(e as Error).message}`));
  };
  return (
    <span className="contents">
      <Button variant="link" size="sm" className="h-auto p-0" aria-expanded={open} onClick={toggle} data-onsite-install-help>
        {t("怎么安装")}
      </Button>
      {open && (
        <span className="mt-1 flex w-full flex-col gap-1.5 rounded-md bg-surface-2 p-2.5">
          <span className="text-caption text-ink-2">{t("把下面这段代码放进页面每一页的 <head> 里；用标签管理器的，加一个「自定义 HTML」标签，在所有页面触发。")}</span>
          {snippet === null ? (
            <Spinner className="size-3.5" />
          ) : (
            <>
              <pre className="m-0 overflow-x-auto rounded-md border border-border-soft bg-surface px-2 py-1.5 font-mono text-micro text-ink-2">{snippet}</pre>
              <span>
                <CopyButton text={snippet} label={t("复制代码")} />
              </span>
            </>
          )}
        </span>
      )}
    </span>
  );
}

/**
 * 这条（客户站）的检测结论一行。awaiting：前提检查说主机名还不在档案的采集范围（给 Ptengine 设置与重新检查）；
 * onRecheck：重新检查前提（等待登记时用）；onChanged：结论变了（父级刷新前提检查）。
 */
export function SiteCheck({
  id,
  url,
  check,
  checkedAt,
  editable,
  profile,
  awaiting,
  onRecheck,
  onChanged,
}: {
  id: string;
  url: string;
  check: OnsiteSiteCheck | null;
  checkedAt: number | null;
  editable: boolean;
  profile: { id: string; name: string | null; ptengineUrl: string | null };
  awaiting: boolean;
  onRecheck: () => Promise<void>;
  onChanged: (r: OnsiteSiteCheckResult) => void;
}) {
  const [busy, setBusy] = useState<"check" | "manual" | "recheck" | null>(null);
  const [last, setLast] = useState<OnsiteSiteCheckResult | null>(null);
  const host = url.replace(/^https?:\/\//, "").replace(/[/?#].*$/, "");
  const run = async (kind: "check" | "manual" | "unmark") => {
    setBusy(kind === "check" ? "check" : "manual");
    try {
      const r = kind === "check" ? await checkOnsiteSite(id) : await markOnsiteInstalled(id, kind === "manual");
      setLast(r);
      onChanged(r);
      if (kind === "manual") toast.success(t("已按「通过标签管理器安装」处理"), { action: { label: t("undo::撤回"), onClick: () => void run("unmark") } });
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  if (awaiting)
    return (
      <div className="flex flex-col gap-1.5 text-caption" data-onsite-sitecheck="awaiting">
        <p className="m-0 flex items-start gap-1.5 text-warn-fg">
          <TriangleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0" />
          {t("{host} 不在档案「{profile}」的采集范围里：在 Ptengine 的档案设置里加上这个域名，访客才会被判定、看到这条。", { host, profile: profile.name ?? "—" })}
        </p>
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {profile.ptengineUrl && (
            <a href={profile.ptengineUrl} target="_blank" rel="noreferrer noopener" className="relative hit-area inline-flex items-center gap-0.5 text-accent-ink">
              {t("打开 Ptengine 档案设置")}
              <ExternalLink aria-hidden className="size-3" />
            </a>
          )}
          <Button
            variant="link"
            size="sm"
            className="h-auto p-0"
            disabled={busy !== null}
            onClick={async () => {
              setBusy("recheck");
              try {
                await onRecheck();
              } finally {
                setBusy(null);
              }
            }}
            data-onsite-sitecheck-recheck
          >
            {busy === "recheck" && <Spinner className="size-3" />}
            {t("我已添加，重新检查")}
          </Button>
        </span>
      </div>
    );
  const unreachable = last?.outcome === "unreachable" ? unreachableText(last.reason) : null;
  return (
    <div className="flex flex-col gap-1 text-caption" data-onsite-sitecheck={unreachable ? "unreachable" : (check ?? "unchecked")}>
      {/* 一个结论：这次打不开就只说打不开（之前的结论不变、不重复写） */}
      {unreachable ? (
        <p className="m-0 flex items-start gap-1.5 text-warn-fg">
          <TriangleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0" />
          {t("{reason}，这次没能确认 {host} 有没有装追踪代码。", { reason: unreachable, host })}
        </p>
      ) : check === "found" ? (
        <p className="m-0 flex items-center gap-1.5 text-ok-fg">
          <CircleCheck aria-hidden className="size-3.5 shrink-0" />
          {checkedAt ? t("追踪代码已在 {host}（{time} 检测）", { host, time: formatTime(checkedAt) }) : t("追踪代码已在 {host}", { host })}
        </p>
      ) : check === "manual" ? (
        <p className="m-0 flex items-center gap-1.5 text-ink-2">
          <CircleCheck aria-hidden className="size-3.5 shrink-0 text-ok-fg" />
          {t("已标记为通过标签管理器安装。发布 24 小时后还没有曝光会提醒「可能没装上」。")}
        </p>
      ) : check === "missing" ? (
        <p className="m-0 flex items-start gap-1.5 text-err-fg">
          <TriangleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0" />
          {t("{host} 的页面里没找到档案「{profile}」的追踪代码。", { host, profile: profile.name ?? "—" })}
        </p>
      ) : (
        <p className="m-0 flex items-center gap-1.5 text-ink-2">
          <CircleDashed aria-hidden className="size-3.5 shrink-0" />
          {t("还没检测 {host} 有没有装追踪代码", { host })}
        </p>
      )}
      {last?.tagManager && check === "missing" && <p className="m-0 text-ink-3">{t("这个页面用了标签管理器：追踪代码可能装在里面，抓下来的页面里看不到。装在里面的话，勾「我已通过标签管理器安装」。")}</p>}
      {editable && (
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {check === "missing" && <InstallHelp profileId={profile.id} />}
          {check === "missing" && (
            <Button variant="link" size="sm" className="h-auto p-0" disabled={busy !== null} onClick={() => void run("manual")} data-onsite-sitecheck-manual>
              {t("我已通过标签管理器安装")}
            </Button>
          )}
          {check === "manual" && (
            <Button variant="link" size="sm" className="h-auto p-0" disabled={busy !== null} onClick={() => void run("unmark")}>
              {t("取消标记")}
            </Button>
          )}
          <Button variant={check ? "link" : "secondary"} size="sm" className={check ? "h-auto p-0" : undefined} disabled={busy !== null} onClick={() => void run("check")} data-onsite-sitecheck-run>
            {busy === "check" && <Spinner className="size-3" />}
            {check ? t("重新检测") : t("检测")}
          </Button>
        </span>
      )}
    </div>
  );
}
