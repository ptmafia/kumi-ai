import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronDown, CircleCheck, Info, Lightbulb, RefreshCw } from "lucide-react";
import type { LandingPageRecord, PageAudit as Audit, PageAuditDiagnostic, PageAuditHostGroup, PageAuditWeightItem } from "../../../../shared/landing-pages/api.ts";
import { formatBytes } from "../../../../shared/attachments";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { Section } from "@/features/forms/publish/ui";
import { landingPageAudit } from "../api";

const KIND_LABEL: Record<string, () => string> = {
  script: () => t("audit-kind::脚本"),
  stylesheet: () => t("audit-kind::样式表"),
  preload: () => t("audit-kind::预加载"),
  icon: () => t("audit-kind::图标"),
  img: () => t("audit-kind::图片"),
  iframe: () => t("audit-kind::内嵌页面"),
  media: () => t("audit-kind::音视频"),
  object: () => t("audit-kind::嵌入对象"),
  embed: () => t("audit-kind::嵌入对象"),
  form: () => t("audit-kind::表单提交"),
  "css-url": () => t("audit-kind::样式里的资源"),
  "js-literal": () => t("audit-kind::脚本里的地址"),
  document: () => t("audit-kind::页面 HTML（压缩后）"),
  placeholder: () => t("audit-kind::占位图"),
};
const kindLabel = (k: string) => KIND_LABEL[k]?.() ?? k;

const UNKNOWN_REASON: Record<NonNullable<PageAuditWeightItem["unknownReason"]>, () => string> = {
  notProbed: () => t("没探测（超出这次的数量或时间上限）"),
  noContentLength: () => t("服务器没告诉大小（多半是压缩传输，资源本身没问题）"),
  probeFailed: () => t("探测失败，资源可能有问题"),
};

function diagnosticText(d: PageAuditDiagnostic): string {
  const n = d.count ?? 0;
  switch (d.key) {
    case "blocking-script":
      return t("{n} 个外部脚本会挡住首屏显示，可以考虑加 defer 或 async", { n });
    case "blocking-stylesheet":
      return t("{n} 个样式表会挡住首次绘制（字体样式表常见，一般不用管）", { n });
    case "unknown-size-resource":
      return t("{n} 个外部资源测不到实际大小，可以手动确认一下", { n });
    case "non-webp-external-image":
      return t("{n} 张外链图片不是 WebP，换成 WebP 通常能明显变小（上传到图片资产会自动转）", { n });
    case "placeholder-remaining":
      return t("页面里还有 {n} 张占位图，发布前换成真实图片", { n });
    case "font-weight-narrowable":
      return t("{families} 声明的字重比页面用到的多，收窄能少下载字体分片", { families: (d.families ?? []).join(t("list-sep::、")) });
  }
}

/**
 * 页面体检（设计 §2，照 Ptengine PageAuditCard；纯展示：不计分、不阻止发布、没有「应用」按钮）：检测的是「下次发布会是什么样」（草稿现编的发布产物）。
 * 外部请求按主机归组（第三方可能带出数据 / 只加载资源 / Kumi 自己的）、引用的脚本、页面体积（精确 / 探测 / 测不到并说明原因）、可优化项。
 * 外链要逐个探测大小，最多十来秒：单独加载、可以刷新；刷新时旧结果先留着。服务端按草稿缓存几分钟（「重新检测」不用缓存），按工作空间限流。
 */
export function PageAudit({ record }: { record: LandingPageRecord }) {
  const [data, setData] = useState<Audit | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const gen = useRef(0);
  const load = useCallback(async (fresh = false) => {
    const mine = ++gen.current;
    setLoading(true);
    setError("");
    try {
      const r = await landingPageAudit(record.id, fresh);
      if (mine === gen.current) setData(r);
    } catch (e) {
      if (mine === gen.current) setError((e as Error).message);
    } finally {
      if (mine === gen.current) setLoading(false);
    }
  }, [record.id]);
  useEffect(() => void load(), [load, record.draftHash]);
  const refresh = (
    <Button variant="ghost" size="sm" disabled={loading} onClick={() => void load(true)} data-lp-audit-refresh>
      <RefreshCw className={cn(loading && "animate-spin")} />
      {t("重新检测")}
    </Button>
  );
  if (error && !data)
    return (
      <Section title={t("页面体检")} actions={refresh}>
        <div role="alert" className="text-caption text-err-fg">
          {t("没检测完：{error}", { error })}
        </div>
      </Section>
    );
  if (!data)
    return (
      <Section title={t("页面体检")} description={t("正在检测页面会向哪些地址发请求、有多重……外链要逐个探测，最多十几秒。")}>
        <div className="flex flex-col gap-2" data-lp-audit-loading>
          <Skeleton className="h-10" />
          <Skeleton className="h-24" />
          <Skeleton className="h-16" />
        </div>
      </Section>
    );
  const a = data;
  const external = a.requests.thirdParty.length + a.requests.assets.length;
  return (
    <div className="flex min-w-0 flex-col gap-4" data-lp-audit>
      <p className="m-0 flex items-center gap-1.5 text-caption text-ink-3">
        <Info aria-hidden className="size-3.5 shrink-0" />
        <span className="min-w-0 flex-1">{record.hasUnpublishedChanges || record.status !== "published" ? t("检测的是草稿：下次发布出去会是这个样子。") : t("检测的是现在的草稿（和线上版本一样）。")}</span>
        {refresh}
      </p>
      {error && (
        <p role="alert" className="m-0 text-caption text-err-fg">
          {t("没检测完：{error}", { error })}
        </p>
      )}
      <div className="grid min-w-0 grid-cols-1 items-start gap-4 xl:grid-cols-2">
        <Section title={t("外部请求")} description={a.requests.verdict === "no-third-party" ? t("没有可能带出数据的第三方请求。") : t("有 {n} 处第三方请求可能带出访客数据，逐个确认是你要的。", { n: a.requests.thirdParty.length + a.requests.inlineVendors.length })}>
          <div className="flex min-w-0 flex-col gap-3" data-lp-audit-requests>
            <HostList title={t("第三方（可能带出数据）")} tone="warn" groups={a.hosts.thirdParty} empty={t("没有")} />
            {a.requests.inlineVendors.length > 0 && (
              <div className="flex flex-col gap-1">
                <span className="text-caption font-medium text-ink-2">{t("页面脚本里的统计 / 广告代码")}</span>
                {a.requests.inlineVendors.map((v) => (
                  <span key={v.vendor + v.id} className="font-mono text-caption text-ink">
                    {v.vendor === "google_analytics" ? t("网站统计") : v.vendor === "facebook_pixel" ? t("广告像素") : v.vendor} · {v.id}
                  </span>
                ))}
              </div>
            )}
            <HostList title={t("只加载资源的外链")} tone="neutral" groups={a.hosts.assets} empty={t("没有：图片都随页面一起发出")} />
            {a.hosts.kumi.length > 0 && <HostList title={t("Kumi（数据信标、表单）——数据留在 Kumi")} tone="ok" groups={a.hosts.kumi} empty="" />}
            {a.requests.preconnect.length > 0 && (
              <p className="m-0 text-caption text-ink-3">{t("另有 {n} 个预连接（只握手、不传数据）：{hosts}", { n: a.requests.preconnect.length, hosts: [...new Set(a.requests.preconnect.map((p) => p.host))].join(", ") })}</p>
            )}
            {external === 0 && a.hosts.kumi.length === 0 && (
              <p className="m-0 flex items-center gap-1.5 text-caption text-ink-2">
                <CircleCheck aria-hidden className="size-3.5 text-ok-fg" />
                {t("页面只用随它一起发出的文件，不向外部地址发请求。")}
              </p>
            )}
          </div>
        </Section>
        <Section title={t("页面体积")} description={t("访客打开这页要下载的量（不含之后脚本再拉的内容）。")}>
          <Weight a={a} />
        </Section>
        <Section title={t("引用的脚本")} description={t("外链脚本库与会挡住首屏的脚本、样式表。")}>
          <Scripts a={a} />
        </Section>
        <Section title={t("可优化项")} description={t("只是提示，不挡发布。")}>
          {a.diagnostics.length ? (
            <ul className="m-0 flex list-none flex-col gap-2 p-0" data-lp-audit-diagnostics>
              {a.diagnostics.map((d) => (
                <li key={d.key} className="flex items-start gap-2 text-ui text-ink">
                  {d.severity === "suggestion" ? <Lightbulb aria-hidden className="mt-0.5 size-4 shrink-0 text-warn-fg" /> : <Info aria-hidden className="mt-0.5 size-4 shrink-0 text-ink-4" />}
                  <span className="min-w-0">{diagnosticText(d)}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="m-0 flex items-center gap-1.5 text-caption text-ink-2">
              <CircleCheck aria-hidden className="size-3.5 text-ok-fg" />
              {t("没有要优化的地方。")}
            </p>
          )}
        </Section>
      </div>
    </div>
  );
}

function HostList({ title, groups, empty, tone }: { title: string; groups: PageAuditHostGroup[]; empty: string; tone: "warn" | "neutral" | "ok" }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <span className="text-caption font-medium text-ink-2">
        {title}
        {groups.length > 0 && <span className="ml-1 text-ink-3 tabular-nums">· {groups.length}</span>}
      </span>
      {groups.length === 0 ? (
        empty && <span className="text-caption text-ink-3">{empty}</span>
      ) : (
        <ul className="m-0 flex list-none flex-col p-0">
          {groups.map((g) => (
            <HostRow key={g.host} g={g} tone={tone} />
          ))}
        </ul>
      )}
    </div>
  );
}

function HostRow({ g, tone }: { g: PageAuditHostGroup; tone: "warn" | "neutral" | "ok" }) {
  const [open, setOpen] = useState(false);
  return (
    <li className="min-w-0 border-t border-divider first:border-t-0" data-lp-audit-host={g.host}>
      <button type="button" className="hit-area relative flex w-full min-w-0 items-center gap-2 py-1.5 text-left hover:bg-hover" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <span className={cn("size-1.5 shrink-0 rounded-full", tone === "warn" ? "bg-warn-fg" : tone === "ok" ? "bg-ok-fg" : "bg-ink-4")} aria-hidden />
        <span className="min-w-0 flex-1 truncate font-mono text-caption text-ink" title={g.host}>
          {g.host}
        </span>
        <span className="flex shrink-0 flex-wrap justify-end gap-1">
          {g.kinds.map((k) => (
            <span key={k} className="rounded-xs bg-surface-2 px-1.5 text-micro text-ink-3">
              {kindLabel(k)}
            </span>
          ))}
        </span>
        <span className="w-8 shrink-0 text-right text-caption text-ink-3 tabular-nums">×{g.count}</span>
        <ChevronDown aria-hidden className={cn("size-3.5 shrink-0 text-ink-4 transition-transform duration-fast", open && "rotate-180")} />
      </button>
      {open && <p className="m-0 pb-2 pl-3.5 text-micro break-all text-ink-3">{t("出现在：{where}", { where: g.wheres.join(", ") })}</p>}
    </li>
  );
}

function Weight({ a }: { a: Audit }) {
  const [all, setAll] = useState(false);
  const items = [...a.weight.payload.breakdown].sort((x, y) => y.bytes - x.bytes);
  const unknown = items.filter((b) => b.precision === "unknown");
  const shown = all ? items : items.slice(0, 8);
  return (
    <div className="flex min-w-0 flex-col gap-2" data-lp-audit-weight>
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="text-title-sm font-semibold text-ink tabular-nums">{formatBytes(a.weight.payload.totalBytes)}</span>
        <span className="text-caption text-ink-3">{t("{n} 个请求", { n: a.weight.payload.requestCount })}</span>
        {unknown.length > 0 && <span className="text-caption text-warn-fg">{t("另有 {n} 项测不到大小，没算进总数", { n: unknown.length })}</span>}
      </div>
      <ul className="m-0 flex list-none flex-col p-0">
        {shown.map((b, i) => (
          <li key={i} className="flex min-w-0 items-center gap-2 border-t border-divider py-1 first:border-t-0">
            <span className="shrink-0 rounded-xs bg-surface-2 px-1.5 text-micro text-ink-3">{kindLabel(b.kind)}</span>
            <span className="min-w-0 flex-1 truncate font-mono text-caption text-ink-2" title={b.host || undefined}>
              {b.kind === "document" ? "" : b.host || t("随页面发出")}
            </span>
            {b.precision === "unknown" ? (
              <span className="shrink-0 text-right text-caption text-warn-fg" title={b.unknownReason ? UNKNOWN_REASON[b.unknownReason]() : undefined}>
                {t("未知")}
                {b.unknownStatus ? ` · HTTP ${b.unknownStatus}` : ""}
              </span>
            ) : (
              <span className="shrink-0 text-caption text-ink tabular-nums">
                {formatBytes(b.bytes)}
                {b.precision === "probed" && <span className="ml-1 text-micro text-ink-3">{t("探测")}</span>}
              </span>
            )}
          </li>
        ))}
      </ul>
      {items.length > 8 && (
        <Button variant="ghost" size="sm" className="self-start" onClick={() => setAll((v) => !v)}>
          {all ? t("收起") : t("全部 {n} 项", { n: items.length })}
        </Button>
      )}
      {unknown.length > 0 && (
        <ul className="m-0 flex list-none flex-col gap-0.5 p-0 text-micro text-ink-3">
          {[...new Set(unknown.map((u) => u.unknownReason).filter(Boolean))].map((r) => (
            <li key={r}>
              {t("未知：")}
              {UNKNOWN_REASON[r!]()}
            </li>
          ))}
        </ul>
      )}
      <p className="m-0 text-micro text-ink-3">
        {t("页面里的内联样式 {css}、内联脚本 {js}", { css: formatBytes(a.weight.code.inlineStyleBlock + a.weight.code.inlineStyleAttr), js: formatBytes(a.weight.code.inlineScript) })}
      </p>
    </div>
  );
}

function Scripts({ a }: { a: Audit }) {
  const blockingScripts = a.scripts.filter((s) => s.blocking && s.src);
  const blockingSheets = a.stylesheets.filter((s) => s.blocking);
  if (!a.libraries.external.length && !blockingScripts.length && !blockingSheets.length)
    return (
      <p className="m-0 flex items-center gap-1.5 text-caption text-ink-2">
        <CircleCheck aria-hidden className="size-3.5 text-ok-fg" />
        {t("没有引用外部脚本库，也没有挡住首屏的脚本或样式表。")}
      </p>
    );
  return (
    <div className="flex min-w-0 flex-col gap-3" data-lp-audit-scripts>
      {a.libraries.external.length > 0 && (
        <ul className="m-0 flex list-none flex-col p-0">
          {a.libraries.external.map((l) => (
            <li key={l.url} className="flex min-w-0 items-center gap-2 border-t border-divider py-1 first:border-t-0">
              <span className="min-w-0 flex-1 truncate font-mono text-caption text-ink" title={l.url}>
                {l.name ? `${l.name}${l.version ? `@${l.version}` : ""}` : l.url}
              </span>
              <span className="shrink-0 text-micro text-ink-3">{l.host}</span>
            </li>
          ))}
        </ul>
      )}
      {(blockingScripts.length > 0 || blockingSheets.length > 0) && (
        <div className="flex flex-col gap-1">
          <span className="text-caption font-medium text-ink-2">{t("会挡住首屏的")}</span>
          {[...blockingScripts.map((s) => ({ k: "script", url: s.src!, pos: s.position })), ...blockingSheets.map((s) => ({ k: "stylesheet", url: s.href, pos: s.position }))].map((x) => (
            <span key={x.k + x.url} className="flex min-w-0 items-center gap-2">
              <span className="shrink-0 rounded-xs bg-surface-2 px-1.5 text-micro text-ink-3">{kindLabel(x.k)}</span>
              <span className="min-w-0 flex-1 truncate font-mono text-caption text-ink-2" title={x.url}>
                {x.url}
              </span>
              <span className="shrink-0 text-micro text-ink-3">{x.pos === "head" ? t("在 head 里") : x.pos === "body-early" ? t("在正文中间") : t("在正文末尾")}</span>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
