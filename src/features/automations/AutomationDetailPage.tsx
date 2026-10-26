import { useCallback, useEffect, useState, type ReactNode } from "react";
import { ArrowLeft, MoreHorizontal, Pause, Pencil, Play, Share2, Network, Trash2, ExternalLink, UserRoundCheck } from "lucide-react";
import { toast } from "sonner";
import { api, del, post } from "@/api";
import { StickyPageBar } from "@/components/PageHeader";
import { EmptyState } from "@/components/EmptyState";
import { StatusPill } from "@/components/StatusPill";
import { useConfirm } from "@/components/useConfirm";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { ShareDialog } from "@/features/assets/ShareDialog";
import { askKumi } from "@/features/home/openKumi";
import { runActionText, runLine } from "@/features/ontology/rulesModel";
import { usePageTitle } from "@/app/pageTitle";
import { go } from "@/app/useRoute";
import { toHash } from "@/app/routes";
import { formatFullTime, formatTime } from "@/lib/format";
import { joinList, t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { AutomationDetail, AutomationRestricted, AutomationRunNowResult } from "../../../shared/automations";
import type { RuleRunView } from "../../../shared/ontology/rules";
import { checkText, editPrompt, noteText, orphanDeleteText, runAsTakeoverText, runView, scheduleText, statusOf, takeoverText, whenText } from "./model";
import { TriggerTile } from "./AutomationsPage";

type State = { status: "loading" } | { status: "error"; message: string; notFound: boolean } | { status: "ready"; d: AutomationDetail | AutomationRestricted };
const isRestricted = (d: AutomationDetail | AutomationRestricted): d is AutomationRestricted => "restricted" in d && d.restricted === true;
const enc = encodeURIComponent;

/**
 * 自动化详情 #/automations/<id>（效果图「详情（盯盘）」）：左边最近运行（命中了什么、提醒了谁、哪些在等你确认），
 * 右边做什么 / 时间 / 谁能看。立刻运行一次（按条件的叫「立刻检查一次」）、暂停 / 恢复、⋯（在会话里修改、分享、打开所属本体、删除）。
 * 只有创建者和能编辑的人看得到操作；按条件的操作与本体里的「自动规则」同一套（服务端调规则自己的函数）。
 */
export function AutomationDetailPage({ id, refresh }: { id: string; refresh?: () => void | Promise<unknown> }) {
  const [state, setState] = useState<State>({ status: "loading" });
  const [busy, setBusy] = useState<"run" | "toggle" | null>(null);
  const [sharing, setSharing] = useState(false);
  const [confirmEl, ask] = useConfirm();
  const load = useCallback(async () => {
    try {
      setState({ status: "ready", d: await api<AutomationDetail | AutomationRestricted>(`/automations/${enc(id)}`) });
    } catch (e) {
      setState({ status: "error", message: (e as Error).message, notFound: (e as { status?: number }).status === 404 });
    }
  }, [id]);
  useEffect(() => void load(), [load]);
  const d = state.status === "ready" ? state.d : null;
  usePageTitle(d?.title);
  // 正在运行时每 5 秒刷新一次（运行完写回摘要与状态）
  const running = !!d && !isRestricted(d) && (d.runs ?? []).some((r) => r.status === "running" || r.status === "queued");
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => void load(), 5000);
    return () => clearInterval(timer);
  }, [running, load]);

  if (state.status === "loading")
    return (
      <div aria-busy className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-6 py-6">
        <span className="sr-only">{t("正在加载…")}</span>
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-40 w-full max-w-[1040px]" />
      </div>
    );
  if (state.status === "error")
    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        <EmptyState
          title={state.notFound ? t("找不到这个自动化") : t("自动化加载失败")}
          description={state.notFound ? t("可能已经删除，或者你没有查看权限。") : state.message}
          action={
            <Button variant="secondary" size="sm" onClick={() => (state.notFound ? go({ name: "automations" }) : void load())}>
              {state.notFound ? t("回到自动化") : t("重试")}
            </Button>
          }
        />
      </div>
    );
  if (isRestricted(d!)) {
    const r = d!;
    const takeover = () =>
      ask({
        title: t("接管「{name}」？", { name: r.title }),
        description: takeoverText(r.createdByName),
        confirmLabel: t("接管"),
        tone: "primary",
        onConfirm: async () => {
          await post(`/automations/${enc(r.id)}/takeover`, {});
          toast.success(t("已接管：看过每次做什么后点「恢复」"));
          await load();
          await refresh?.();
        },
      });
    const removeOrphan = () =>
      ask({
        title: t("删除「{name}」？", { name: r.title }),
        description: orphanDeleteText(r.createdByName),
        confirmLabel: t("删除"),
        onConfirm: async () => {
          await del(`/automations/${enc(r.id)}`);
          toast.success(t("已删除"));
          await refresh?.();
          go({ name: "automations" });
        },
      });
    return (
      <RestrictedAutomationView d={r} onTakeover={takeover} onDelete={removeOrphan}>
        {confirmEl}
      </RestrictedAutomationView>
    );
  }
  const it = d as AutomationDetail;
  const cond = it.trigger === "condition";
  const act = async (kind: "run" | "toggle", path: string, ok: string, body: Record<string, unknown> = {}) => {
    setBusy(kind);
    try {
      const res = await post<Partial<AutomationRunNowResult>>(`/automations/${enc(it.id)}/${path}`, body);
      // 立刻运行没跑成（今天的次数用完、积分不足…）：如实说原因，不说「已开始运行」
      if (kind === "run" && res?.status === "skipped") toast.warning(res.message ? t("这次没有运行：{reason}", { reason: res.message }) : t("这次没有运行"));
      else if (kind === "run" && res?.status === "failed") toast.error(res.message || t("没能开始运行"));
      else toast.success(ok);
      await load();
      await refresh?.();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  const remove = () =>
    ask({
      title: t("删除「{name}」？", { name: it.title }),
      description: cond ? t("这条自动规则和它的运行记录会一起删掉，到点不再检查。") : t("这个自动化和它的运行记录会一起删掉，到点不再运行；已经存到资产库的结果保留。"),
      confirmLabel: t("删除"),
      onConfirm: async () => {
        await del(`/automations/${enc(it.id)}`);
        toast.success(t("已删除"));
        await refresh?.();
        go({ name: "automations" });
      },
    });
  return (
    <AutomationDetailView
      d={it}
      busy={busy}
      onAct={(kind, path, ok) => {
        // 工作空间所有者立刻运行别人的：先确认「之后以你的身份运行」（服务端不允许用别人的身份立刻跑一次）
        if (kind === "run" && it.runNow === "takeover")
          return ask({
            title: cond ? t("以你的身份立刻检查「{name}」？", { name: it.title }) : t("以你的身份立刻运行「{name}」？", { name: it.title }),
            description: runAsTakeoverText(it.createdByName, cond),
            confirmLabel: cond ? t("接管并检查") : t("接管并运行"),
            tone: "primary",
            onConfirm: () => act(kind, path, ok, { takeover: true }),
          });
        void act(kind, path, ok);
      }}
      onDelete={remove}
      onShare={() => setSharing(true)}
    >
      {sharing && <ShareDialog assetId={it.id} name={it.title} kind="automation" onClose={() => setSharing(false)} onSaved={() => void load()} />}
      {confirmEl}
    </AutomationDetailView>
  );
}

/** 详情的样子（不取数，渲染测试用）：页头操作通过回调交给页面 */
export function AutomationDetailView({ d: it, busy, onAct, onDelete, onShare, children }: { d: AutomationDetail; busy: "run" | "toggle" | null; onAct: (kind: "run" | "toggle", path: string, ok: string) => void; onDelete: () => void; onShare: () => void; children?: ReactNode }) {
  const cond = it.trigger === "condition";
  const st = statusOf(it);
  const live = it.status === "active" || it.status === "snoozed";
  const runLabel = cond ? t("立刻检查一次") : t("立刻运行一次");
  const sub = [cond ? t("按条件") : t("按时间"), whenText(it), it.nextAt && live ? t("下次 {time}", { time: formatTime(it.nextAt) }) : st.label].join(" · ");
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <StickyPageBar width="standard" className="flex flex-wrap items-center gap-2 px-4 py-3 md:px-8">
        <Button variant="ghost" size="icon-sm" aria-label={t("返回")} onClick={() => (history.length > 1 ? history.back() : go({ name: "automations" }))}>
          <ArrowLeft />
        </Button>
        <TriggerTile trigger={it.trigger} />
        <div className="min-w-0 flex-1 basis-48">
          <h1 className="m-0 truncate font-serif text-title-sm font-semibold text-ink" title={it.title} data-user-content>
            {it.title}
          </h1>
          <p className="m-0 text-caption break-words text-ink-3">{sub}</p>
        </div>
        <StatusPill tone={st.tone} title={st.reason || undefined}>
          {st.label}
        </StatusPill>
        {it.canManage && (
          <>
            {it.runNow !== "none" && (
              <Button variant="secondary" size="sm" disabled={!live || busy !== null} title={live ? undefined : t("已暂停：先恢复再运行")} onClick={() => onAct("run", "run", cond ? t("已开始检查，结果稍后写进最近运行") : t("已开始运行，完成后通知收件人"))}>
                <Play />
                {busy === "run" ? t("正在开始…") : runLabel}
              </Button>
            )}
            {it.status !== "expired" && (
              <Button variant="secondary" size="sm" disabled={busy !== null} onClick={() => onAct("toggle", live ? "pause" : "resume", live ? t("已暂停：到点不再运行") : t("已恢复，下次到点照常运行"))}>
                {live ? <Pause /> : <Play />}
                {live ? t("暂停") : t("automations::恢复")}
              </Button>
            )}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon-sm" aria-label={t("更多操作")}>
                  <MoreHorizontal />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={() => askKumi(cond ? t("修改自动规则「{title}」：", { title: it.title }) : editPrompt(it.title))}>
                  <Pencil />
                  {t("在会话里修改")}
                </DropdownMenuItem>
                {!cond && it.canShare && (
                  <DropdownMenuItem onSelect={onShare}>
                    <Share2 />
                    {t("分享")}
                  </DropdownMenuItem>
                )}
                {cond && it.ontologyId && (
                  <DropdownMenuItem onSelect={() => go({ name: "ontologyScene", id: it.ontologyId!, rules: it.id })}>
                    <Network />
                    {t("在本体里查看")}
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem variant="destructive" onSelect={onDelete}>
                  <Trash2 />
                  {t("删除")}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </>
        )}
      </StickyPageBar>
      {st.reason && (
        <p role="note" className="mx-4 mt-4 mb-0 max-w-[1040px] rounded-md border border-warn-border bg-warn-surface px-3 py-2 text-ui text-warn-fg md:mx-8">
          {st.reason}
        </p>
      )}
      <div className="mx-4 mt-4 mb-10 grid max-w-[1040px] grid-cols-1 items-start gap-5 md:mx-8 min-[1000px]:grid-cols-[minmax(0,1fr)_320px]">
        <Card title={t("最近运行")}>{cond ? <RuleRuns runs={(it.ruleRuns ?? []) as RuleRunView[]} /> : <TimeRuns d={it} />}</Card>
        <div className="flex min-w-0 flex-col gap-4">
          <Card title={t("做什么")}>
            {cond ? (
              <KV
                rows={[
                  [t("条件"), <span data-user-content>{it.description}</span>],
                  [
                    t("本体"),
                    it.ontologyId ? (
                      <a href={toHash({ name: "ontologyScene", id: it.ontologyId, rules: it.id })} className="relative hit-area inline-flex items-center gap-1 text-ink underline-offset-2 hover:underline">
                        {it.ontologyName}
                        <ExternalLink aria-hidden className="size-3.5 text-ink-3" />
                      </a>
                    ) : (
                      "—"
                    ),
                  ],
                ]}
              />
            ) : (
              <KV
                rows={[
                  [t("每次做"), <span className="whitespace-pre-wrap" data-user-content>{it.def?.instruction}</span>],
                  [t("发给"), <span data-user-content>{joinList((it.def?.recipientNames ?? []).map((r) => r.name || t("（已离开）")))}</span>],
                  [t("存到资产库"), it.def?.saveToLibrary ? t("每次的结果都存一份") : t("不存")],
                  [t("动作"), it.def?.writes ? t("要改投放时每次都停下等你确认") : t("只出报告，不改投放")],
                ]}
              />
            )}
          </Card>
          <Card title={t("时间")}>
            <KV
              rows={[
                [cond ? t("检查") : t("运行"), cond ? checkText(it.check, it.timezone) : it.schedule ? scheduleText(it.schedule, it.timezone) : "—"],
                [t("下次"), it.nextAt && live ? <span title={formatFullTime(it.nextAt)}>{formatTime(it.nextAt)}</span> : st.label],
                ...(!cond ? ([[t("有效期"), it.def?.endsAt ? t("到 {day}", { day: formatFullTime(it.def.endsAt) }) : t("不过期")]] as [string, ReactNode][]) : []),
              ]}
            />
          </Card>
          <Card title={t("谁能看")}>
            <KV
              rows={[
                [t("运行身份"), <span data-user-content>{it.createdByName || "—"}</span>],
                [t("可见"), cond ? t("能看到「{name}」的人", { name: it.ontologyName ?? "" }) : it.visibility === "private" ? (it.sharedWith ? t("你和分享给的 {n} 人", { n: it.sharedWith }) : t("只有你")) : t("工作空间所有人")],
              ]}
            />
          </Card>
        </div>
      </div>
      {children}
    </div>
  );
}

/**
 * 「需要处理」里的自动化（工作空间所有者打开、还没接管）：只有名字、创建人、暂停原因与时间——看不到每次做什么。
 * 操作：接管（改由你的身份运行，接管后能看到并修改要求，再决定恢复）或删除。
 */
export function RestrictedAutomationView({ d, onTakeover, onDelete, children }: { d: AutomationRestricted; onTakeover: () => void; onDelete: () => void; children?: ReactNode }) {
  const reason = noteText(d.pausedReason);
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <StickyPageBar width="standard" className="flex flex-wrap items-center gap-2 px-4 py-3 md:px-8">
        <Button variant="ghost" size="icon-sm" aria-label={t("返回")} onClick={() => (history.length > 1 ? history.back() : go({ name: "automations" }))}>
          <ArrowLeft />
        </Button>
        <TriggerTile trigger="time" />
        <div className="min-w-0 flex-1 basis-48">
          <h1 className="m-0 truncate font-serif text-title-sm font-semibold text-ink" title={d.title} data-user-content>
            {d.title}
          </h1>
          <p className="m-0 text-caption break-words text-ink-3">{t("按时间 · 暂停于 {time}", { time: formatTime(d.pausedAt) })}</p>
        </div>
        <StatusPill tone="warn" title={reason || undefined}>
          {t("已暂停")}
        </StatusPill>
        <Button size="sm" onClick={onTakeover}>
          <UserRoundCheck />
          {t("接管")}
        </Button>
        <Button variant="secondary" size="sm" onClick={onDelete}>
          <Trash2 />
          {t("删除")}
        </Button>
      </StickyPageBar>
      {reason && (
        <p role="note" className="mx-4 mt-4 mb-0 max-w-[1040px] rounded-md border border-warn-border bg-warn-surface px-3 py-2 text-ui text-warn-fg md:mx-8">
          {reason}
        </p>
      )}
      <div className="mx-4 mt-4 mb-10 max-w-[640px] md:mx-8">
        <Card title={t("需要你处理")}>
          <p className="m-0 mb-3 text-ui text-ink-2">{t("这是成员的私有自动化，现在没人能运行它。接管前看不到它每次做什么。")}</p>
          <KV
            rows={[
              [t("创建人"), <span data-user-content>{d.createdByName || t("（已离开）")}</span>],
              [t("暂停于"), <span title={formatFullTime(d.pausedAt)}>{formatTime(d.pausedAt)}</span>],
            ]}
          />
        </Card>
      </div>
      {children}
    </div>
  );
}

function Card({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="min-w-0 rounded-lg border border-border-soft bg-surface px-4 py-3.5">
      <h2 className="m-0 mb-2.5 text-ui font-semibold text-ink">{title}</h2>
      {children}
    </section>
  );
}

function KV({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="m-0 grid grid-cols-[minmax(64px,auto)_minmax(0,1fr)] gap-x-3 gap-y-2 text-ui">
      {rows.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-ink-3">{k}</dt>
          <dd className="m-0 min-w-0 break-words text-ink">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

function TimeRuns({ d }: { d: AutomationDetail }) {
  const runs = d.runs ?? [];
  if (!runs.length) return <p className="m-0 text-ui text-ink-3">{d.nextAt ? t("还没运行过，下次 {time}", { time: formatTime(d.nextAt) }) : t("还没运行过")}</p>;
  return (
    <ul className="m-0 flex list-none flex-col p-0">
      {runs.map((r) => {
        const v = runView(r);
        return (
          <li key={r.id} data-run={r.id} className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 border-t border-divider py-2.5 first:border-t-0 first:pt-0 min-[640px]:grid-cols-[112px_minmax(0,1fr)_auto]">
            <span className="text-caption text-ink-2 tabular-nums" title={formatFullTime(r.slotAt)}>
              {formatTime(r.slotAt)}
              {r.manual && <span className="block text-ink-4">{t("手动运行")}</span>}
            </span>
            <span className="col-span-2 row-start-2 flex min-w-0 flex-col gap-0.5 min-[640px]:col-span-1 min-[640px]:col-start-2 min-[640px]:row-start-1">
              <span className="text-ui break-words text-ink">{v.detail || v.label}</span>
              <span className="flex flex-wrap gap-x-3 text-caption text-ink-3">
                {r.recipients.length > 0 && <span data-user-content>{t("发给 {names}", { names: joinList(r.recipients.map((x) => x.name)) })}</span>}
                {r.assetId && (
                  <a href={toHash({ name: "asset", assetId: r.assetId })} className="relative hit-area text-ink-2 underline-offset-2 hover:underline">
                    {t("看报告「{name}」", { name: r.assetName ?? "" })}
                  </a>
                )}
                {r.sessionId && (
                  <a href={toHash({ name: "chat", sessionId: r.sessionId })} className={cn("relative hit-area underline-offset-2 hover:underline", r.waiting ? "font-medium text-info-fg" : "text-ink-2")}>
                    {r.waiting ? t("去确认") : t("看过程")}
                  </a>
                )}
              </span>
            </span>
            <span className="col-start-2 row-start-1 justify-self-end min-[640px]:col-start-3">
              <StatusPill tone={v.tone} icon={null}>
                {v.label}
              </StatusPill>
            </span>
          </li>
        );
      })}
    </ul>
  );
}

function RuleRuns({ runs }: { runs: RuleRunView[] }) {
  if (!runs.length) return <p className="m-0 text-ui text-ink-3">{t("还没检查过")}</p>;
  return (
    <ul className="m-0 flex list-none flex-col p-0">
      {runs.map((r) => (
        <li key={r.id} data-run={r.id} className="flex flex-col gap-1 border-t border-divider py-2.5 first:border-t-0 first:pt-0">
          <span className="flex min-w-0 items-start justify-between gap-3">
            <span className="min-w-0 text-ui break-words text-ink">{runLine(r)}</span>
            <StatusPill tone={r.count > 0 ? "warn" : "neutral"} icon={null}>
              {r.count > 0 ? t("命中 {n}", { n: r.count }) : r.status === "ok" ? t("无命中") : t("没有检查")}
            </StatusPill>
          </span>
          {(r.actions.length > 0 || r.sessionId || r.recipients > 0) && (
            <span className="flex flex-wrap gap-x-3 text-caption text-ink-3">
              {r.recipients > 0 && <span>{t("已提醒 {n} 人", { n: r.recipients })}</span>}
              {r.actions.slice(0, 3).map((a, i) => (
                <span key={i} data-user-content>
                  {runActionText(a)}
                </span>
              ))}
              {r.sessionId && (
                <a href={toHash({ name: "chat", sessionId: r.sessionId })} className="text-ink-2 underline-offset-2 hover:underline">
                  {t("看分析")}
                </a>
              )}
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}
