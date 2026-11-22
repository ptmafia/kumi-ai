import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, Globe, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { api, post } from "@/api";
import { EmptyState } from "@/components/EmptyState";
import { PageHeader } from "@/components/PageHeader";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { formatFullTime, formatListTime } from "@/lib/format";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { LoadError } from "@/features/settings/SettingsHeader";
import { displayHost } from "@/features/domains/model";

/**
 * 平台管理 · 域名健康 #/domain-health（第 1 期整改 A15；只有平台管理员能进）。
 * 客户自定义域名每天自动对账一次（server/domains/routes.ts reconcileDomains）：核对边缘路径表与库是否一致（不一致就自动修好）、
 * 检查分发服务是否绑着路径表、找出域名服务里有但 Kumi 里没有对应域名的「孤儿主机名」。这里显示最近一次的报告，可以立即对账。
 * 用户可见处不写供应商名：分发服务、域名服务。
 */
export type Binding = "ok" | "missing" | "wrong_namespace" | "worker_missing" | "unknown";
export type Report = {
  startedAt: number;
  finishedAt: number;
  checked: number;
  repaired: string[];
  orphans: string[];
  missing: string[];
  counts: { repaired: number; orphans: number; missing: number };
  binding: Binding;
  errors: number;
};
export type DomainHealth = { configured: boolean; report: Report | null; running: boolean; nextRunAt: number | null; lastError: string | null };

/** 分发服务绑定的结论：短句（格子里）与后果 + 怎么办（出问题时的提示条） */
export const BINDING_TEXT: Record<Binding, { label: string; fix?: string }> = {
  ok: { label: t("正常") },
  missing: { label: t("没有绑定路径表"), fix: t("分发服务没有绑定客户域名的路径表，客户域名上的页面现在都打不开。按部署文档重新运行分发服务的部署脚本（会自动绑好），再点「立即对账」确认。") },
  wrong_namespace: { label: t("绑定的不是这个平台的路径表"), fix: t("分发服务绑定的路径表和 Kumi 写入的不是同一个，客户域名上的页面读不到最新的地址。按部署文档用同一个路径表重新部署分发服务，再点「立即对账」确认。") },
  worker_missing: { label: t("找不到分发服务"), fix: t("账号里找不到配置的分发服务，客户域名上的页面现在都打不开。确认分发服务的名字配置正确、服务已部署，再点「立即对账」确认。") },
  unknown: { label: t("这次没能检查") },
};

/** 对账在跑时多久看一次；读失败时翻倍退避到 30 秒；最多看 3 分钟，之后停下、提示稍后刷新 */
const POLL_MS = 2_000;
const POLL_MAX_MS = 30_000;
const POLL_FOR_MS = 3 * 60_000;

export function DomainHealthPage({ isPlatformAdmin }: { isPlatformAdmin: boolean }) {
  const [data, setData] = useState<DomainHealth | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [starting, setStarting] = useState(false);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  const load = useCallback(async () => {
    try {
      const d = await api<DomainHealth>("/admin/domains");
      if (live.current) setData(d);
    } catch (e) {
      if (live.current) setError((e as Error).message);
    }
  }, []);
  useEffect(() => {
    if (!isPlatformAdmin) return;
    setData(null);
    setError(null);
    void load();
  }, [isPlatformAdmin, attempt, load]);
  // 对账在跑：每 2 秒看一次，跑完停；读失败翻倍退避（不把页面换成错误），最多看 3 分钟
  const [pollStale, setPollStale] = useState(false);
  const polling = !!data?.running;
  useEffect(() => {
    if (!polling) return;
    setPollStale(false);
    let delay = POLL_MS;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const until = Date.now() + POLL_FOR_MS;
    const tick = async () => {
      if (!live.current) return;
      if (Date.now() >= until) return setPollStale(true);
      try {
        const d = await api<DomainHealth>("/admin/domains");
        if (!live.current) return;
        setData(d);
        if (!d.running) return;
        delay = POLL_MS;
      } catch {
        delay = Math.min(delay * 2, POLL_MAX_MS);
      }
      timer = setTimeout(() => void tick(), delay);
    };
    timer = setTimeout(() => void tick(), delay);
    return () => clearTimeout(timer);
  }, [polling]);

  const reconcile = async () => {
    setStarting(true);
    try {
      const d = await post<DomainHealth>("/admin/domains/reconcile", {});
      if (live.current) setData(d);
    } catch (e) {
      toast.error(t("没能开始对账：{error}", { error: (e as Error).message }));
    } finally {
      if (live.current) setStarting(false);
    }
  };

  if (!isPlatformAdmin) return <EmptyState icon={Globe} title={t("只有平台管理员可以查看域名健康")} />;
  const running = !!data?.running || starting;
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <PageHeader
        title={t("域名健康")}
        description={t("客户自定义域名每天自动对账一次：核对边缘的路径表和 Kumi 里是否一致（不一致会自动修好），检查分发服务的配置，找出域名服务里有、Kumi 里却没有对应域名的主机名。")}
        actions={
          data?.configured ? (
            <Button variant="secondary" onClick={() => void reconcile()} disabled={running} data-domain-health-run>
              {running ? <Spinner aria-hidden /> : <RefreshCw aria-hidden />}
              {running ? t("正在对账…") : t("立即对账")}
            </Button>
          ) : undefined
        }
      />
      {error ? (
        <LoadError what={t("域名健康")} message={error} onRetry={() => setAttempt((n) => n + 1)} />
      ) : !data ? (
        <div className="flex flex-col gap-3 px-4 pb-8 md:px-8">
          <Skeleton className="h-20 w-full" />
          <Skeleton className="h-32 w-full" />
        </div>
      ) : (
        <div className="flex flex-col gap-4 px-4 pb-8 md:px-8">
          {pollStale && data.running && (
            <p role="status" className="m-0 text-caption text-ink-3">
              {t("对账还在进行，这一页已停止自动刷新。")}{" "}
              <Button variant="link" size="sm" onClick={() => setAttempt((n) => n + 1)}>
                {t("刷新")}
              </Button>
            </p>
          )}
          <HealthBody data={data} />
        </div>
      )}
      <MeasureProbeSection />
    </div>
  );
}

/** 离线沙箱出口自检（server/landing-pages/measure-probe.ts）：区块坐标测量要跑不可信页面，靠离线沙箱「网络层没有出口」，这里看最近一次自检、可以立即自检 */
export type ProbeCheck = { name: "https_example" | "http_ip" | "udp_dns" | "metadata"; blocked: boolean; detail: string };
export type MeasureProbeView = { configured: boolean; writeEnabled: boolean; maxAgeMs: number; probe: { ok: boolean; at: number; checks: ProbeCheck[]; error: string | null } | null; problem: string | null };
export const PROBE_CHECK_TEXT: Record<ProbeCheck["name"], string> = {
  https_example: t("访问外网网站（https）"),
  http_ip: t("直连外网 IP"),
  udp_dns: t("UDP 发往外网（DNS 53 端口）"),
  metadata: t("访问云实例元数据地址"),
};

function MeasureProbeSection() {
  const [view, setView] = useState<MeasureProbeView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const load = useCallback(async () => {
    try {
      setView(await api<MeasureProbeView>("/admin/measure-probe"));
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  const run = async () => {
    setRunning(true);
    try {
      setView(await post<MeasureProbeView>("/admin/measure-probe/run", {}));
    } catch (e) {
      toast.error(t("没能自检：{error}", { error: (e as Error).message }));
    } finally {
      setRunning(false);
    }
  };
  return (
    <section aria-labelledby="measure-probe-title" className="flex flex-col gap-3 px-4 pb-8 md:px-8" data-measure-probe>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <h2 id="measure-probe-title" className="m-0 text-ui font-medium text-ink">
            {t("区块测量沙箱出口自检")}
          </h2>
          <p className="m-0 text-caption text-ink-3">{t("给 Ptengine 写区块配置前，页面要在离线沙箱里量坐标。沙箱必须连不上任何外部网络：这里在沙箱里试四条出口，全部被挡住才算通过。没通过或超过 24 小时没自检时，测量会先补测，仍不通过就暂停。")}</p>
        </div>
        {view?.configured && (
          <Button variant="secondary" onClick={() => void run()} disabled={running} data-measure-probe-run>
            {running ? <Spinner aria-hidden /> : <RefreshCw aria-hidden />}
            {running ? t("正在自检…") : t("立即自检")}
          </Button>
        )}
      </div>
      {error ? (
        <LoadError what={t("出口自检")} message={error} onRetry={() => void load()} />
      ) : !view ? (
        <Skeleton className="h-20 w-full" />
      ) : !view.configured ? (
        <p className="m-0 text-ui text-ink-3">{t("平台还没有开通执行服务，区块坐标没法测量。")}</p>
      ) : (
        <MeasureProbeBody view={view} />
      )}
    </section>
  );
}

export function MeasureProbeBody({ view, now = Date.now() }: { view: MeasureProbeView; now?: number }) {
  const p = view.probe;
  if (!p) return <p className="m-0 text-ui text-ink-3">{view.writeEnabled ? t("还没有自检过：第一次测量前会自动自检，也可以点「立即自检」。") : t("还没有自检过。写区块配置的开关打开前，先点「立即自检」确认通过。")}</p>;
  const stale = now - p.at >= view.maxAgeMs;
  return (
    <div className="flex flex-col gap-3">
      <p className="m-0 text-caption text-ink-3">
        <span title={formatFullTime(p.at)}>{t("上次自检：{time}", { time: formatListTime(p.at, now) })}</span>
      </p>
      {p.ok && !stale ? (
        <p role="status" className="m-0 flex items-center gap-2 text-ui text-ok-fg">
          <CheckCircle2 aria-hidden className="size-4 shrink-0" />
          {t("通过：四条出口都被挡住")}
        </p>
      ) : (
        <Notice tone={p.ok ? "warn" : "err"}>{p.ok ? t("自检已超过 24 小时：下次测量前会自动补测，也可以现在点「立即自检」。") : p.error ? t("没通过：{error}。区块坐标测量已暂停。", { error: p.error }) : t("没通过：有出口没被挡住，区块坐标测量已暂停。检查执行服务的离线沙箱配置（MeasureSandbox 应以无外网方式启动），再点「立即自检」。")}</Notice>
      )}
      {p.checks.length > 0 && (
        <ul className="m-0 flex list-none flex-col divide-y divide-border-soft rounded-lg border border-border-soft bg-surface p-0" aria-label={t("自检项")}>
          {p.checks.map((c) => (
            <li key={c.name} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-ui">
              <span className="text-ink-2">{PROBE_CHECK_TEXT[c.name]}</span>
              <span className={cn("flex items-center gap-1.5", c.blocked ? "text-ok-fg" : "text-err-fg")} title={c.detail}>
                {c.blocked ? <CheckCircle2 aria-hidden className="size-4" /> : <AlertTriangle aria-hidden className="size-4" />}
                {c.blocked ? t("已挡住") : t("没挡住")}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function HealthBody({ data, now = Date.now() }: { data: DomainHealth; now?: number }) {
  if (!data.configured) return <EmptyState icon={Globe} title={t("平台没有开启客户自定义域名")} description={t("服务端配置好客户自定义域名之后，这里显示每天对账的结果。")} />;
  const r = data.report;
  if (!r)
    return (
      <EmptyState
        icon={Globe}
        title={data.running ? t("正在进行第一次对账…") : t("还没有对账过")}
        description={data.running ? t("通常一两分钟内完成，这一页会自动刷新。") : t("服务启动 10 分钟后会自动对账一次，之后每天一次；也可以点「立即对账」。")}
      />
    );
  const bindingBad = r.binding !== "ok" && r.binding !== "unknown";
  return (
    <div className="flex flex-col gap-6" data-domain-health>
      <p className="m-0 text-caption text-ink-3" data-domain-health-when>
        <span title={formatFullTime(r.finishedAt)}>{t("上次对账：{time}", { time: formatListTime(r.finishedAt, now) })}</span>
        {" · "}
        {t("查了 {n} 个域名", { n: r.checked })}
        {data.nextRunAt && !data.running ? (
          <>
            {" · "}
            <span title={formatFullTime(data.nextRunAt)}>{t("下次：{time}", { time: formatFullTime(data.nextRunAt) })}</span>
          </>
        ) : null}
      </p>
      {data.lastError && (
        <Notice tone="warn">{t("上一次对账没有跑完：{error}。下次对账会再试，也可以点「立即对账」。", { error: data.lastError })}</Notice>
      )}
      {bindingBad && <Notice tone="err">{BINDING_TEXT[r.binding].fix}</Notice>}
      <section aria-label={t("对账结果")} className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Stat label={t("分发服务配置")} value={BINDING_TEXT[r.binding].label} tone={r.binding === "ok" ? "ok" : bindingBad ? "err" : "warn"} hint={r.binding === "unknown" ? t("服务暂时不通，下次对账会再查") : t("客户域名的访问靠它找到页面")} />
        <Stat label={t("孤儿主机名")} value={String(r.counts.orphans)} tone={r.counts.orphans ? "warn" : undefined} hint={t("域名服务里有、Kumi 里没有")} />
        <Stat label={t("自动修好的路径表")} value={String(r.counts.repaired)} hint={t("和 Kumi 里不一致、已按 Kumi 重写或删掉")} />
      </section>
      {r.errors > 0 && <Notice tone="warn">{t("有 {n} 项这次没能检查（服务暂时不通），下次对账会再查。", { n: r.errors })}</Notice>}
      <HostList
        title={t("孤儿主机名")}
        description={t("域名服务里还在、Kumi 里已经没有对应域名的主机名（建立超过 1 小时）。它们不会自动删除：确认没有人在用之后，到域名服务的控制台删掉。")}
        hosts={r.orphans}
        total={r.counts.orphans}
        empty={t("没有孤儿主机名。")}
        data-domain-health-orphans
      />
      {r.counts.missing > 0 && (
        <HostList title={t("域名服务里不见了的主机名")} description={t("Kumi 里登记着、域名服务里却没有了。已经安排重新检测，会按原设置自动重建。")} hosts={r.missing} total={r.counts.missing} />
      )}
      {r.counts.repaired > 0 && <HostList title={t("这次修好的路径表")} description={t("边缘的路径表和 Kumi 里不一致，已经按 Kumi 重写；没有对应域名的已删掉。")} hosts={r.repaired} total={r.counts.repaired} />}
    </div>
  );
}

function Notice({ tone, children }: { tone: "warn" | "err"; children: React.ReactNode }) {
  return (
    <p role={tone === "err" ? "alert" : "status"} className={cn("m-0 flex items-start gap-2 rounded-md px-3 py-2 text-ui", tone === "err" ? "bg-err-bg text-err-fg" : "bg-warn-bg text-warn-fg")}>
      <AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0" />
      <span>{children}</span>
    </p>
  );
}

function Stat({ label, value, hint, tone }: { label: string; value: string; hint: string; tone?: "ok" | "warn" | "err" }) {
  return (
    <div className="flex min-w-0 flex-col gap-1 rounded-lg border border-border-soft bg-surface px-4 py-3">
      <span className="text-caption text-ink-3">{label}</span>
      <span className={cn("flex items-center gap-1.5 text-title font-medium text-ink", tone === "ok" && "text-ok-fg", tone === "warn" && "text-warn-fg", tone === "err" && "text-err-fg")}>
        {tone === "ok" && <CheckCircle2 aria-hidden className="size-4 shrink-0" />}
        <span className="min-w-0 break-words">{value}</span>
      </span>
      <span className="text-caption text-ink-3">{hint}</span>
    </div>
  );
}

function HostList({ title, description, hosts, total, empty, ...rest }: { title: string; description: string; hosts: string[]; total: number; empty?: string; [k: `data-${string}`]: unknown }) {
  return (
    <section aria-label={title} className="flex flex-col gap-2" {...rest}>
      <h2 className="m-0 text-ui font-medium text-ink">
        {title}
        {total > 0 && <span className="ml-2 text-caption font-normal text-ink-3">{total}</span>}
      </h2>
      <p className="m-0 text-caption text-ink-3">{description}</p>
      {hosts.length === 0 ? (
        <p className="m-0 text-ui text-ink-3">{empty}</p>
      ) : (
        <ul className="m-0 flex list-none flex-col divide-y divide-border-soft rounded-lg border border-border-soft bg-surface p-0">
          {hosts.map((h) => {
            // 国际化域名显示 Unicode（悬停给 punycode）；同形字只显示 punycode（同域名列表的规则）
            const d = displayHost(h);
            return (
              <li key={h} className="truncate px-3 py-2 font-mono text-caption text-ink-2" title={d.secondary ?? h}>
                {d.primary}
              </li>
            );
          })}
          {total > hosts.length && <li className="px-3 py-2 text-caption text-ink-3">{t("还有 {n} 个没有列出", { n: total - hosts.length })}</li>}
        </ul>
      )}
    </section>
  );
}
