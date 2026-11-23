import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { ArrowRight, Check, ChevronDown, ExternalLink, Info, Loader, MessageSquare, TriangleAlert, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { go } from "@/app/useRoute";
import { formatDuration } from "@/lib/format";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { AddDomainDialog } from "@/features/domains/AddDomainDialog";
import { SetupGuideDialog } from "@/features/domains/SetupGuide";
import { redeployDomain } from "@/features/domains/api";
import { askKumi } from "@/features/home/openKumi";
import { initBusy, initCounts, initItems, initNeedsAttention, type PtengineInitTone } from "../../../shared/ptengine.ts";
import { ptengineInitMany, ptengineInitRetry, ptengineInitUndo, type PtengineInitStep, type PtengineInitView } from "./api";

/** 后台步骤还在跑时多久刷新一次（跑得久了放慢） */
const POLL_MS = 2000;
const POLL_SLOW_MS = 10_000;
const POLL_FAST_FOR_MS = 3 * 60_000;

type Loaded = PtengineInitView | { error: string };
const isView = (x: Loaded | undefined): x is PtengineInitView => !!x && !("error" in x);

/**
 * 读一组档案的初始化清单（导入完成页、档案详情的「初始化」卡片）：清单在服务端从库里推导，这里只取与刷新；
 * 有后台步骤在跑（本体数据包、自动归属、新版分析探测、重新部署）时每 2 秒刷新，3 分钟后放慢到 10 秒。
 */
export function useInitViews(ids: string[]) {
  const key = ids.join(",");
  const [views, setViews] = useState<Record<string, Loaded>>({});
  const started = useRef(Date.now());
  const load = useCallback(
    async (only?: string) => {
      const list = only ? [only] : key.split(",").filter(Boolean);
      if (!list.length) return;
      // 多个档案一个请求（服务端逐个推导，各自成败）
      const got: Record<string, Loaded> = {};
      try {
        for (const x of (await ptengineInitMany(list)).items) got[x.profileId] = "error" in x ? { error: x.error } : x;
      } catch (e) {
        for (const id of list) got[id] = { error: (e as Error).message };
      }
      setViews((cur) => ({ ...cur, ...got }));
    },
    [key],
  );
  useEffect(() => {
    started.current = Date.now();
    void load();
  }, [load]);
  const busy = Object.values(views).some((v) => isView(v) && initBusy(v));
  useEffect(() => {
    if (!busy) return;
    const ms = Date.now() - started.current > POLL_FAST_FOR_MS ? POLL_SLOW_MS : POLL_MS;
    const h = setTimeout(() => void load(), ms);
    return () => clearTimeout(h);
  }, [busy, views, load]);
  const put = useCallback((v: PtengineInitView) => setViews((cur) => ({ ...cur, [v.profileId]: v })), []);
  return { views, load, put, busy };
}

/** 一组档案合起来的计数（完成页标题下面那一行） */
export function initTotals(views: Record<string, Loaded>) {
  let done = 0;
  let todo = 0;
  let failed = 0;
  let running = 0;
  let start = Infinity;
  let end = 0;
  for (const v of Object.values(views)) {
    if (!isView(v)) continue;
    const c = initCounts(v);
    done += c.done;
    todo += c.todo;
    failed += c.failed;
    running += c.running;
    if (v.startedAt) start = Math.min(start, v.startedAt);
    if (v.finishedAt) end = Math.max(end, v.finishedAt);
  }
  const review = Object.values(views).find((v) => isView(v) && v.ontology.state === "review") as PtengineInitView | undefined;
  return { done, todo, failed, running, elapsed: running === 0 && Number.isFinite(start) && end - start >= 1000 ? end - start : null, review: review ? (review.ontology as { changes: number }).changes : null };
}

// ── 每一项的文案与动作 ────────────────────────────────────────────

type RowAction = { label: string; run: () => void | Promise<void>; kind?: "primary" | "secondary" | "link"; external?: string; disabled?: boolean };
/** short：折进「已完成」那一行摘要时用的短名 */
type Row = { id: string; tone: PtengineInitTone; title: string; short: string; desc?: string; actions: RowAction[] };

type Handlers = {
  retry: (step: PtengineInitStep) => Promise<void>;
  undo: (domainId: string, host: string, redo: boolean) => Promise<void>;
  addDomain: (host: string | null) => void;
  guide: (domainId: string) => void;
  /** 换档案后页面没能全部带上追踪代码：在这一行直接重试（POST /domains/:id/redeploy，与域名详情同一个） */
  redeploy: (domainId: string, mode: "retry" | "continue") => Promise<void>;
  openOntology: () => void;
  openProfile: () => void;
  /** 在档案详情里（卡片）：重新连接就在上面，不再给按钮 */
  inProfile: boolean;
};

function rowsOf(v: PtengineInitView, h: Handlers, busyKey: string | null, opts: { pagesNote?: boolean } = {}): Row[] {
  const rows: Row[] = [];
  const tones = initItems(v);
  const tone = (key: string, domainId?: string) => tones.find((i) => i.key === key && i.domainId === domainId)?.tone ?? "done";
  const retry = (step: PtengineInitStep, label = t("重试")): RowAction[] => (v.canEdit ? [{ label: busyKey === step ? t("正在重试…") : label, run: () => h.retry(step), kind: "secondary", disabled: busyKey === step }] : []);

  // 档案与凭证
  if (v.connection.status === "connected") rows.push({ id: "connection", short: t("档案与凭证"), tone: "done", title: t("档案进了资产库，连接凭证自动续期"), actions: [] });
  else
    rows.push({
      id: "connection", short: t("档案与凭证"),
      tone: "failed",
      title: t("档案的连接已失效"),
      desc: v.connection.canReconnect ? t("重新登录一次 Ptengine 就能恢复，本体和 Agent 暂时取不到这个档案的数据") : t("请档案的管理者重新连接，本体和 Agent 暂时取不到这个档案的数据"),
      actions: v.connection.canReconnect && !h.inProfile ? [{ label: t("去重新连接"), run: h.openProfile, kind: "secondary" }] : [],
    });

  // 本体
  const o = v.ontology;
  if (o.state === "running") rows.push({ id: "ontology", short: t("本体"), tone: "running", title: t("正在把 Ptengine 数据包放进本体草稿"), actions: [] });
  else if (o.state === "ready") rows.push({ id: "ontology", short: t("本体"), tone: "done", title: t("本体：已接上 Ptengine 数据"), desc: t("问访问、来源、落地页、转化时 Agent 直接从 Ptengine 取"), actions: [] });
  else if (o.state === "review")
    rows.push({
      id: "ontology", short: t("本体"),
      tone: "todo",
      title: t("本体：Ptengine 数据包已放进本体草稿"),
      desc: t("确认并发布后，Agent 就能从 Ptengine 取数；大多是 Ptengine 的标准指标，可以一次确认"),
      actions: [{ label: t("去本体确认 {n} 项", { n: o.changes }), run: h.openOntology, kind: "secondary" }],
    });
  else if (o.state === "later") rows.push({ id: "ontology", short: t("本体"), tone: "done", title: t("本体：建本体时会自动用上这个档案的数据"), actions: [] });
  else if (o.state === "other") rows.push({ id: "ontology", short: t("本体"), tone: "done", title: t("本体：用的是「{name}」的数据", { name: o.sourceName }), desc: t("一个本体目前只接一个站点的数据；要换成这个档案，在本体设置里改「Ptengine 站点」"), actions: [] });
  else rows.push({ id: "ontology", short: t("本体"), tone: "failed", title: t("没能把 Ptengine 数据包放进本体"), desc: o.error ?? undefined, actions: retry("ontology") });

  // 追踪代码
  rows.push({ id: "tracking", short: t("追踪代码"), tone: "done", title: t("追踪代码：不用安装"), desc: t("发到这个档案域名上的落地页会自动带上"), actions: [] });

  // 域名
  const d = v.domain;
  if (initItems(v).some((i) => i.key === "domain")) {
    if (d.state === "connected") rows.push({ id: "domain", short: t("域名"), tone: "done", title: t("域名：{host} 已连接", { host: d.unicode }), desc: t("发到这里的落地页自动带上追踪代码"), actions: [] });
    else if (d.state === "pending")
      rows.push({ id: "domain", short: t("域名"), tone: "todo", title: t("域名：{host} 还没连上", { host: d.unicode }), desc: t("按接入指引在域名服务商那里加好 DNS 记录，Kumi 会自动检测"), actions: [{ label: t("查看接入指引"), run: () => h.guide(d.domainId), kind: "secondary" }] });
    else if (d.state === "suggest" && d.host)
      rows.push({
        id: "domain", short: t("域名"),
        tone: "optional",
        title: t("域名：推荐把落地页放在 {host}", { host: d.unicode ?? d.host }),
        desc: d.covered ? t("采集范围里已有 {domain}，加上就直接计入，不用在 Ptengine 改", { domain: d.regDomain ?? "" }) : t("DNS 只能你来改；加好后需要在 Ptengine 档案设置里登记 {domain}", { domain: d.regDomain ?? "" }),
        actions: v.canEdit ? [{ label: t("添加 {host}", { host: d.unicode ?? d.host }), run: () => h.addDomain(d.host), kind: "secondary" }] : [],
      });
    else if (d.state === "suggest")
      rows.push({ id: "domain", short: t("域名"), tone: "optional", title: t("域名：给落地页加一个你自己的域名"), desc: t("发到这个域名上的落地页会自动带上追踪代码"), actions: v.canEdit ? [{ label: t("添加域名…"), run: () => h.addDomain(null), kind: "secondary" }] : [] });
    else if (d.state === "none")
      rows.push({
        id: "domain", short: t("域名"),
        tone: "optional",
        title: t("域名：先加一个你自己的域名"),
        desc: t("这个档案在 Ptengine 里还没有采集域名，加好后需要在 Ptengine 档案设置里登记"),
        actions: v.canEdit ? [{ label: t("添加域名…"), run: () => h.addDomain(null), kind: "secondary" }] : [],
      });
  }

  // 自动归属
  if (v.assign.state === "pending" || v.assign.state === "running") rows.push({ id: "assign", short: t("自动归属域名"), tone: "running", title: t("正在找能归到这个档案的已有域名"), actions: [] });
  else if (v.assign.state === "failed") rows.push({ id: "assign", short: t("自动归属域名"), tone: "failed", title: t("没能把已有域名归到这个档案"), desc: v.assign.error ?? undefined, actions: retry("assign") });
  for (const a of v.assigned) {
    const tn = tone("assigned", a.domainId);
    const key = `undo:${a.domainId}`;
    if (a.movedElsewhere) {
      // 初始化之后有人在别处把它改到了另一个档案：照实写，不给撤销（撤销会把别人的改动抢回来）；要改回去到域名详情里改
      rows.push({ id: key, short: a.unicode, tone: "info", title: t("{host} 已改到别的档案", { host: a.unicode }), desc: t("初始化后有人把它改到了另一个档案，这里不能撤销；要改回来，在域名详情里改档案"), actions: [{ label: t("查看域名"), run: () => go({ name: "asset", assetId: a.domainId }), kind: "link" }] });
      continue;
    }
    if (a.undone) {
      rows.push({
        id: key, short: a.unicode,
        tone: "info",
        title: t("{host} 已改回「未归属档案」", { host: a.unicode }),
        desc: a.pages ? t("上面的页面会重新部署、去掉追踪代码") : undefined,
        actions: v.canUndo ? [{ label: busyKey === key ? t("正在撤销…") : t("undo::撤销"), run: () => h.undo(a.domainId, a.unicode, true), kind: "link", disabled: busyKey === key }] : [],
      });
      continue;
    }
    const r = a.redeploy;
    const m = { domain: a.matched, n: a.pages };
    const pagesLine = !a.pages
      ? t("和 {domain} 是同一个主域，所以自动归到这个档案；以后发到这个域名的页面会带上追踪代码", m)
      : r?.status === "queued" || r?.status === "running"
        ? t("和 {domain} 是同一个主域，所以自动归到这个档案；上面 {n} 个页面正在带上追踪代码", m)
        : r && r.failed > 0
          ? t("和 {domain} 是同一个主域，所以自动归到这个档案；{n} 个页面没能带上追踪代码，到域名详情里重试", { domain: a.matched, n: r.failed })
          : t("和 {domain} 是同一个主域，所以自动归到这个档案；上面 {n} 个页面已带上追踪代码", m);
    const pending = d.state === "pending" && d.domainId === a.domainId;
    rows.push({
      id: key, short: a.unicode,
      tone: tn,
      title: t("已有域名 {host} 归到这个档案", { host: a.unicode }),
      desc: pending ? t("和 {domain} 是同一个主域，所以自动归到这个档案；域名还没连上，按接入指引改好 DNS 后生效", { domain: a.matched }) : pagesLine,
      actions: [
        // 「查看域名」都去域名详情（重新部署的重试在那里）；还没连上时是接入指引
        ...(pending || (r && r.failed > 0) ? [{ label: pending ? t("查看接入指引") : t("查看域名"), run: () => (pending ? h.guide(a.domainId) : go({ name: "asset", assetId: a.domainId })), kind: "secondary" as const }] : []),
        ...(!pending && v.canEdit && r && (r.failed > 0 || r.status === "truncated")
          ? [{ label: busyKey === `redeploy:${a.domainId}` ? t("正在重试…") : r.status === "truncated" ? t("继续更新") : t("重试更新"), run: () => h.redeploy(a.domainId, r.status === "truncated" ? "continue" : "retry"), kind: "secondary" as const, disabled: busyKey === `redeploy:${a.domainId}` }]
          : []),
        ...(v.canUndo ? [{ label: busyKey === key ? t("正在撤回…") : t("撤回"), run: () => h.undo(a.domainId, a.unicode, false), kind: "link" as const, disabled: busyKey === key }] : []),
      ],
    });
  }

  // 已发布的落地页
  // Kumi 地址上的页面是整个工作空间的：多档案时只在第一组说一次
  if (v.pages.onKumi > 0 && opts.pagesNote !== false) rows.push({ id: "pages", short: t("Kumi 地址上的页面"), tone: "info", title: t("{n} 个已发布的落地页还在 Kumi 地址上", { n: v.pages.onKumi }), desc: t("发到这个档案的域名后，访问才计入 Ptengine"), actions: [] });

  // 新版分析
  const s = v.v5.state;
  if (s === "enabled") rows.push({ id: "v5", short: t("新版分析"), tone: "done", title: t("新版分析已开通"), desc: t("页面上线后可以在编辑器里看区块数据"), actions: [] });
  else if (s === "not_enabled")
    rows.push({
      id: "v5", short: t("新版分析"),
      tone: "warn",
      title: t("新版分析还没开通"),
      desc: t("区块数据、用户分群需要档案开通新版分析；访问、来源等基础数据不受影响"),
      actions: [{ label: t("到 Ptengine 开通"), run: () => undefined, kind: "secondary", external: v.v5.enableUrl }, ...retry("v5", t("重新检查")).map((x) => ({ ...x, kind: "link" as const }))],
    });
  else if (s === "checking") rows.push({ id: "v5", short: t("新版分析"), tone: "running", title: t("正在检查新版分析的开通情况"), actions: [] });
  else if (s === "failed") rows.push({ id: "v5", short: t("新版分析"), tone: "failed", title: t("没能检查新版分析的开通情况"), desc: v.v5.error ?? undefined, actions: retry("v5") });
  else rows.push({ id: "v5", short: t("新版分析"), tone: "todo", title: t("新版分析：还没检查开通情况"), actions: retry("v5", t("检查")) });
  return rows;
}

const TONE_ICON: Record<PtengineInitTone, { icon: typeof Check; cls: string; label: () => string }> = {
  done: { icon: Check, cls: "bg-ok-bg text-ok-fg", label: () => t("已完成") },
  todo: { icon: ArrowRight, cls: "bg-accent-soft text-accent-ink", label: () => t("需要你") },
  running: { icon: Loader, cls: "bg-neutral-bg text-ink-3", label: () => t("进行中") },
  warn: { icon: TriangleAlert, cls: "bg-warn-bg text-warn-fg", label: () => t("需要你") },
  failed: { icon: X, cls: "bg-err-bg text-err-fg", label: () => t("没有完成") },
  info: { icon: Info, cls: "bg-neutral-bg text-ink-3", label: () => t("说明") },
  optional: { icon: ArrowRight, cls: "bg-neutral-bg text-ink-3", label: () => t("可选") },
};

function ToneIcon({ tone }: { tone: PtengineInitTone }) {
  const s = TONE_ICON[tone];
  const Icon = s.icon;
  return (
    <span className={cn("mt-px inline-flex size-4 shrink-0 items-center justify-center rounded-full", s.cls)} title={s.label()}>
      <Icon aria-hidden className={cn("size-2.5", tone === "running" && "motion-safe:animate-spin")} strokeWidth={3} />
      <span className="sr-only">{s.label()}</span>
    </span>
  );
}

function RowView({ row }: { row: Row }) {
  return (
    <li className="grid grid-cols-[16px_minmax(0,1fr)] gap-x-2.5 border-t border-divider px-3 py-2.5 first:border-t-0 sm:grid-cols-[16px_minmax(0,1fr)_auto]" data-init-row={row.id} data-init-tone={row.tone}>
      <ToneIcon tone={row.tone} />
      <div className="min-w-0">
        <p className="m-0 text-ui font-medium break-words text-ink">{row.title}</p>
        {row.desc && <p className="m-0 mt-0.5 text-caption break-words text-ink-3">{row.desc}</p>}
      </div>
      {row.actions.length > 0 && (
        <div className="col-start-2 mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 sm:col-start-3 sm:mt-0 sm:justify-end">
          {row.actions.map((a) =>
            a.external ? (
              <Button key={a.label} variant="secondary" size="sm" asChild>
                <a href={a.external} target="_blank" rel="noreferrer noopener">
                  {a.label}
                  <ExternalLink aria-hidden />
                  <span className="sr-only">{t("（在新窗口打开）")}</span>
                </a>
              </Button>
            ) : (
              <Button key={a.label} variant={a.kind === "primary" ? "primary" : a.kind === "link" ? "link" : "secondary"} size="sm" className={cn(a.kind === "link" && "h-auto p-0")} disabled={a.disabled} onClick={() => void a.run()}>
                {a.label}
              </Button>
            ),
          )}
        </div>
      )}
    </li>
  );
}

/** 逐行展开的：要人做的、失败的、进行中的、可选的推荐，以及刚撤回的（带「撤销」）；其余（已完成、说明）折成一行摘要 */
const shownAlone = (r: Row) => r.tone !== "done" && r.tone !== "info" ? true : r.actions.length > 0 && r.tone === "info";

/** 一个档案的清单行（导入完成页的每一组、档案详情卡片展开后） */
function InitRows({ view, handlers, busyKey, pagesNote }: { view: PtengineInitView; handlers: Handlers; busyKey: string | null; pagesNote?: boolean }) {
  const rows = rowsOf(view, handlers, busyKey, { pagesNote });
  const alone = rows.filter(shownAlone);
  const rest = rows.filter((r) => !shownAlone(r));
  const done = rest.filter((r) => r.tone === "done");
  const [openDone, setOpenDone] = useState(false);
  const panel = `init-done-${view.profileId}`;
  return (
    <ul aria-label={t("「{name}」的初始化清单", { name: view.name })} className="m-0 list-none p-0">
      {alone.map((r) => (
        <RowView key={r.id} row={r} />
      ))}
      {rest.length > 0 && (
        <li className="border-t border-divider first:border-t-0" data-init-done-summary>
          <button
            type="button"
            className="grid w-full grid-cols-[16px_minmax(0,1fr)_auto] items-center gap-x-2.5 px-3 py-2.5 text-left outline-none transition-colors duration-fast ease-standard hover:bg-hover focus-visible:shadow-focus"
            aria-expanded={openDone}
            aria-controls={panel}
            onClick={() => setOpenDone(!openDone)}
          >
            <ToneIcon tone="done" />
            <span className="min-w-0 truncate text-ui text-ink-2" title={done.map((r) => r.short).join(" · ")}>
              {t("已完成 {n} 项：{list}", { n: done.length, list: done.map((r) => r.short).join(" · ") })}
            </span>
            <ChevronDown aria-hidden className={cn("size-4 shrink-0 text-ink-3 transition-transform duration-fast ease-standard", openDone && "rotate-180")} />
          </button>
          {openDone && (
            <ul id={panel} className="m-0 list-none border-t border-divider p-0">
              {rest.map((r) => (
                <RowView key={r.id} row={r} />
              ))}
            </ul>
          )}
        </li>
      )}
    </ul>
  );
}

/** 读屏：每项完成（进行中 → 已完成 / 没有完成）时播报一次 */
function useAnnounce(views: Record<string, Loaded>) {
  const prev = useRef<Map<string, PtengineInitTone>>(new Map());
  const [text, setText] = useState("");
  useEffect(() => {
    const said: string[] = [];
    const next = new Map<string, PtengineInitTone>();
    for (const v of Object.values(views)) {
      if (!isView(v)) continue;
      for (const i of initItems(v)) {
        const k = `${v.profileId}:${i.key}:${i.domainId ?? ""}`;
        next.set(k, i.tone);
        if (prev.current.get(k) === "running" && i.tone !== "running") said.push(i.tone === "failed" ? t("「{name}」有一项没有完成", { name: v.name }) : t("「{name}」有一项已完成", { name: v.name }));
      }
    }
    prev.current = next;
    if (said.length) setText(said.join(" · "));
  }, [views]);
  return text;
}

/**
 * 导入完成页（PtengineLoginDialog 的「完成」一步）与档案详情卡片共用的清单（设计 §2.6）：每个档案一组，多档案可折叠；
 * 已完成的写「已完成」，只剩人能做的（改 DNS、在本体里确认、到 Ptengine 开通）写成按钮；某一项失败只影响它，各自重试。
 */
export function InitGroups({
  ids,
  state,
  mode,
  onLeave,
}: {
  ids: string[];
  state: ReturnType<typeof useInitViews>;
  /** import：导入完成页（多组、可折叠）；profile：档案详情卡片里（只一组，不要组标题） */
  mode: "import" | "profile";
  /** 要跳到别的页面前（导入对话框先关掉） */
  onLeave?: () => void;
}) {
  const { views, load, put } = state;
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [adding, setAdding] = useState<{ profileId: string; host: string | null } | null>(null);
  const [guide, setGuide] = useState<{ profileId: string; domainId: string } | null>(null);
  // 多于 2 个档案时只展开第一个与还有事要做的；人点过就按人的来
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const announce = useAnnounce(views);

  const handlersFor = (v: PtengineInitView): Handlers => ({
    inProfile: mode === "profile",
    retry: async (step) => {
      setBusyKey(`${v.profileId}:${step}`);
      try {
        put(await ptengineInitRetry(v.profileId, step));
      } catch (e) {
        toast.error((e as Error).message);
      } finally {
        setBusyKey(null);
      }
    },
    undo: async (domainId, host, redo) => {
      setBusyKey(`${v.profileId}:undo:${domainId}`);
      try {
        put(await ptengineInitUndo(v.profileId, domainId, redo));
        // 导入对话框是模态的（对话框外的提示条点不到）：那里只提示，「撤销」在这一行里；档案详情里提示条带「撤销」
        if (!redo && mode === "import") toast.success(t("{host} 已改回「未归属档案」，上面的页面会重新部署、去掉追踪代码", { host }));
        else if (!redo)
          toast.success(t("{host} 已改回「未归属档案」，上面的页面会重新部署、去掉追踪代码", { host }), {
            action: {
              label: t("undo::撤销"),
              onClick: () =>
                void ptengineInitUndo(v.profileId, domainId, true).then(put, (e: Error) => {
                  toast.error(e.message);
                }),
            },
          });
      } catch (e) {
        toast.error((e as Error).message);
        void load(v.profileId);
      } finally {
        setBusyKey(null);
      }
    },
    addDomain: (host) => setAdding({ profileId: v.profileId, host }),
    guide: (domainId) => setGuide({ profileId: v.profileId, domainId }),
    redeploy: async (domainId, mode) => {
      setBusyKey(`${v.profileId}:redeploy:${domainId}`);
      try {
        await redeployDomain(domainId, mode);
        toast.success(t("已重新开始更新这个域名上的页面"));
        void load(v.profileId);
      } catch (e) {
        toast.error((e as Error).message);
      } finally {
        setBusyKey(null);
      }
    },
    openOntology: () => (onLeave?.(), go({ name: "ontologyCore", open: "publish" })),
    openProfile: () => (onLeave?.(), go({ name: "asset", assetId: v.profileId })),
  });

  // 有失败的组排前面（其余保持导入顺序）
  const failedOf = (id: string) => {
    const v = views[id];
    return isView(v) ? initCounts(v).failed : 0;
  };
  const ordered = mode === "import" ? [...ids].sort((a, b) => Number(failedOf(b) > 0) - Number(failedOf(a) > 0)) : ids;
  return (
    <div className="flex flex-col gap-2.5" data-init-groups>
      {ordered.map((id, idx) => {
        const v = views[id];
        if (!v)
          return (
            <div key={id} className="rounded-lg border border-border-soft px-3 py-3 text-ui text-ink-3" aria-busy>
              {t("正在读取初始化结果…")}
            </div>
          );
        if (!isView(v))
          return (
            <div key={id} role="alert" className="flex flex-wrap items-center gap-2 rounded-lg border border-border-soft px-3 py-3 text-ui text-err-fg">
              {t("初始化结果读取失败：{error}", { error: v.error })}
              <Button variant="link" size="sm" className="h-auto p-0" onClick={() => void load(id)}>
                {t("重新读取")}
              </Button>
            </div>
          );
        const local = busyKey?.startsWith(`${id}:`) ? busyKey.slice(id.length + 1) : null;
        if (mode === "profile") return <InitRows key={id} view={v} handlers={handlersFor(v)} busyKey={local} />;
        const c = initCounts(v);
        // 一个档案时总是展开；多个时只展开有失败、新版分析没开通、本体待确认、进行中的
        const expanded = open[id] ?? (ids.length === 1 || initNeedsAttention(v));
        const status = [
          c.failed > 0 && { text: t("{n} 项没有完成", { n: c.failed }), cls: "text-err-fg" },
          c.todo > 0 && { text: t("{n} 件需要你", { n: c.todo }), cls: "text-ink-2" },
          c.running > 0 && { text: t("{n} 项进行中", { n: c.running }), cls: "text-ink-3" },
        ].filter(Boolean) as { text: string; cls: string }[];
        const panel = `init-group-${id}`;
        return (
          <section key={id} className="overflow-hidden rounded-lg border border-border-soft bg-surface" data-init-group={id}>
            <h3 className="m-0">
              <button
                type="button"
                className="flex w-full items-center gap-2 bg-surface-2 px-3 py-2 text-left outline-none transition-colors duration-fast ease-standard hover:bg-hover focus-visible:shadow-focus"
                aria-expanded={expanded}
                aria-controls={panel}
                onClick={() => setOpen((cur) => ({ ...cur, [id]: !expanded }))}
              >
                <span className="min-w-0 max-w-[45%] shrink truncate text-ui font-semibold text-ink" title={v.name}>
                  {v.name}
                </span>
                <span className="min-w-0 flex-1 truncate text-caption text-ink-3" title={v.domains.join(", ")}>
                  {v.domains.length ? v.domains.slice(0, 2).join(" · ") + (v.domains.length > 2 ? t(" 等 {n} 个域名", { n: v.domains.length }) : "") : t("还没有采集域名")}
                </span>
                <span className="flex shrink-0 items-center gap-2 text-caption tabular-nums" data-init-group-status>
                  {status.length ? (
                    status.map((x) => (
                      <span key={x.text} className={x.cls}>
                        {x.text}
                      </span>
                    ))
                  ) : (
                    <span className="text-ok-fg">{t("已完成")}</span>
                  )}
                </span>
                <ChevronDown aria-hidden className={cn("size-4 shrink-0 text-ink-3 transition-transform duration-fast ease-standard", expanded && "rotate-180")} />
              </button>
            </h3>
            {expanded && (
              <div id={panel}>
                <InitRows view={v} handlers={handlersFor(v)} busyKey={local} pagesNote={idx === 0} />
              </div>
            )}
          </section>
        );
      })}
      <p className={cn("m-0 text-caption text-ink-3", mode === "profile" && "px-3 pb-3")} data-init-note>
        <span>{t("落地页的访问会计入档案的月 PV 用量；超出上限时整个档案停止采集。")}</span>
        {mode === "import" && <span className="ms-1">{t("在档案详情的「初始化」卡里可以随时回来看这份清单。")}</span>}
      </p>
      <p className="sr-only" aria-live="polite">
        {announce}
      </p>
      <AddDomainDialog open={!!adding} initialHost={adding?.host ?? ""} initialProfileId={adding?.profileId} onClose={() => setAdding(null)} onAdded={() => adding && void load(adding.profileId)} />
      {guide && <SetupGuideDialog domainId={guide.domainId} onClose={() => (setGuide(null), void load(guide.profileId))} />}
    </div>
  );
}

/** 完成页标题下的一行：N 项已完成 · M 件需要你 · 用时（进行中时写进行中几项） */
export function InitSummary({ state }: { state: ReturnType<typeof useInitViews> }) {
  const s = initTotals(state.views);
  const parts: ReactNode[] = [
    <span key="d">{t("{n} 项已完成", { n: s.done })}</span>,
    s.failed > 0 && (
      <span key="f" className="font-medium text-err-fg">
        {t("{n} 项没有完成", { n: s.failed })}
      </span>
    ),
    s.todo > 0 && <span key="t">{t("{n} 件需要你", { n: s.todo })}</span>,
    s.running > 0 && (
      <span key="r" className="inline-flex items-center gap-1">
        <Loader aria-hidden className="size-3 motion-safe:animate-spin" />
        {t("{n} 项进行中", { n: s.running })}
      </span>
    ),
    s.elapsed !== null && <span key="e">{t("用时 {d}", { d: formatDuration(s.elapsed) })}</span>,
  ].filter(Boolean);
  return (
    <p className="m-0 flex flex-wrap gap-x-3.5 gap-y-0.5 text-caption text-ink-2 tabular-nums" data-init-summary>
      {parts}
    </p>
  );
}

/** 档案详情的「初始化」卡片：同一份清单；全部完成后折叠成一行「初始化已完成」，可展开再看 */
export function InitCard({ profileId }: { profileId: string }) {
  const ids = useMemo(() => [profileId], [profileId]);
  const state = useInitViews(ids);
  const v = state.views[profileId];
  const [expanded, setExpanded] = useState<boolean | null>(null);
  if (!v) return null;
  if (!isView(v))
    return (
      <section className="flex flex-col gap-2" data-init-card>
        <h2 className="m-0 text-caption font-semibold text-ink-2">{t("初始化")}</h2>
        <p role="alert" className="m-0 text-ui text-err-fg">
          {t("初始化结果读取失败：{error}", { error: v.error })}
        </p>
      </section>
    );
  const c = initCounts(v);
  const allDone = c.todo === 0 && c.running === 0 && c.failed === 0;
  const isOpen = expanded ?? false;
  const rows = rowsOf(v, { inProfile: true, retry: async () => undefined, undo: async () => undefined, addDomain: () => undefined, guide: () => undefined, redeploy: async () => undefined, openOntology: () => undefined, openProfile: () => undefined }, null);
  const left = rows.filter((r) => r.tone === "todo" || r.tone === "warn" || r.tone === "failed").map((r) => (r.actions.find((a) => a.kind !== "link")?.label ?? r.title).replace(/…$/, ""));
  const pct = c.total ? Math.round((c.done / c.total) * 100) : 100;
  const panel = `init-card-${profileId}`;
  return (
    <section className="flex flex-col gap-2" data-init-card data-init-done={allDone || undefined}>
      <div className="flex items-center justify-between gap-2">
        <h2 className="m-0 text-caption font-semibold text-ink-2">{t("初始化")}</h2>
        {/* 对话入口：Kumi 能读这份清单、重试没完成的步骤（ptengine_init）；只有能重试的人、还有没完成的项时给 */}
        {!allDone && v.canEdit && c.failed + c.todo > 0 && (
          <Button variant="ghost" size="sm" onClick={() => askKumi(t("接着完成 Ptengine 档案「{name}」的初始化", { name: v.name }))} data-init-ask>
            <MessageSquare aria-hidden />
            {t("在对话里接着完成")}
          </Button>
        )}
      </div>
      <div className="rounded-lg border border-border-soft bg-surface">
        <div className="flex items-center gap-3 px-4 py-3">
          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
            <p className="m-0 flex flex-wrap items-baseline gap-x-2 text-ui text-ink">
              {allDone ? (
                <span className="inline-flex items-center gap-1.5">
                  <ToneIcon tone="done" />
                  {t("初始化已完成")}
                </span>
              ) : (
                <>
                  <span className="font-medium">{t("{done} / {total} 已完成", { done: c.done, total: c.total })}</span>
                  {c.running > 0 && <span className="text-caption text-ink-3">{t("{n} 项进行中", { n: c.running })}</span>}
                </>
              )}
            </p>
            {!allDone && (
              <div className="h-1 overflow-hidden rounded-full bg-border-soft" role="progressbar" aria-label={t("初始化进度")} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
                <div className="h-full w-full origin-left rounded-full bg-ok-fg transition-transform duration-base ease-standard" style={{ transform: `scaleX(${pct / 100})` }} />
              </div>
            )}
            {!allDone && !isOpen && left.length > 0 && (
              <p className="m-0 truncate text-caption text-ink-3" title={left.join(" · ")}>
                {t("剩下：{list}", { list: left.join(" · ") })}
              </p>
            )}
          </div>
          <Button variant="ghost" size="sm" aria-expanded={isOpen} aria-controls={panel} onClick={() => setExpanded(!isOpen)} data-init-toggle>
            {isOpen ? t("收起") : t("展开")}
          </Button>
        </div>
        {isOpen && (
          <div id={panel} className="border-t border-divider">
            <InitGroups ids={ids} state={state} mode="profile" />
          </div>
        )}
      </div>
    </section>
  );
}
