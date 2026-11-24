import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { ArrowUpRight, Check, ChevronDown, ExternalLink, RefreshCw } from "lucide-react";
import type { AnalysisAction, AnalysisState, BlockDevice, BlockMetricsResult } from "../../../../shared/landing-pages/block-metrics.ts";
import type { LandingPageRecord } from "../../../../shared/landing-pages/api.ts";
import { go } from "@/app/useRoute";
import { LP_EDITOR_DATA_LAYER } from "@/app/routes";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { StatusPill } from "@/components/StatusPill";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { ApiError } from "@/lib/apiClient";
import { ChangeProfileDialog } from "@/features/domains/DomainActions";
import { getDomain, listProfiles, recheckPtengine } from "@/features/domains/api";
import type { ProfileOption } from "@/features/domains/model";
import { ptengineProfile } from "@/features/ptengine/api";
import { PtengineLoginDialog } from "@/features/ptengine/PtengineLoginDialog";
import { keepLandingBlocks, landingAnalysis, landingBlockMetrics, landingHeatmapLink, recheckLandingAnalysis, retryLandingBlocks, takeoverLandingBlocks } from "../api";
import { usePageGoal } from "../usePageGoal";
import { analysisCopy, connectStep, connectStepLabels, connectTitle, goalLabel, metricText, refreshDelay, sentenceGap, sinceLine, type AnalysisButton, type AnalysisCopy } from "../publish/ptengineModel";

type Reconnect = {
  profileId: string;
  name: string;
  sid: string;
  email: string;
};
type ChooseProfile = {
  domain: {
    id: string;
    host: string;
    unicode: string;
    profileAssetId: string | null;
  };
  profiles: ProfileOption[];
};

/** 还差接上 Ptengine 的某一步（前提卡在显示） */
export const connectPending = (a: LandingAnalysis) => !!a.state && connectStep(a.state.state) !== null;

/** 「发布」「发布到我的域名」交给宿主（数据 / 优化页签：切到发布页签，打开发布框 / 滚到地址行并展开域名下拉） */
type Host = { onPublish: () => void; onPickDomain: () => void };

/**
 * 这一页接 Ptengine 的情况（GET /landing-pages/:id/analysis，服务端统一推导，编辑器、Agent 同一份）：发布、换地址、下线之后重新推导；
 * 后台在变的状态自己刷新（正在写区块配置每 5 秒、采集中到预计时间、等登记 / 未开通每分钟、切回标签页时）。
 */
export function useLandingAnalysis(record: LandingPageRecord) {
  const pageId = record.id;
  const [state, setState] = useState<AnalysisState | null>(null);
  const [error, setError] = useState("");
  const seq = useRef(0);
  const load = useCallback(async () => {
    const mine = ++seq.current;
    try {
      const s = await landingAnalysis(pageId);
      if (mine === seq.current) (setState(s), setError(""));
    } catch (e) {
      if (mine === seq.current) setError((e as Error).message);
    }
  }, [pageId]);
  useEffect(() => void load(), [load, record.publishedVersion, record.url, record.domain?.id, record.updatedAt]);
  useEffect(() => {
    const delay = state ? refreshDelay(state) : null;
    const timer = delay === null ? null : setTimeout(() => document.visibilityState !== "hidden" && void load(), delay);
    const onVisible = () => document.visibilityState === "visible" && void load();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      if (timer) clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [state, load]);
  return { state, error, load, setState };
}
export type LandingAnalysis = ReturnType<typeof useLandingAnalysis>;
type Analysis = LandingAnalysis;

/**
 * 卡上按钮的动作（前提卡与数据卡同一套）：发布交给宿主；选择档案、重新连接打开同一个对话框；重新检查、重写区块配置就地做；接管先确认。
 * dialogs 要放进宿主的树里。
 */
function useAnalysisActions(pageId: string, a: Analysis, host: Host) {
  const { state, load, setState } = a;
  const [busy, setBusy] = useState<AnalysisAction["kind"] | null>(null);
  const [takeover, setTakeover] = useState(false);
  const [reconnect, setReconnect] = useState<Reconnect | null>(null);
  const [choose, setChoose] = useState<ChooseProfile | null>(null);

  /** 保留 / 撤回保留（记在服务端，全团队一致；保留期间不写入） */
  const keep = async (on: boolean) => {
    setBusy("keep_blocks");
    try {
      await keepLandingBlocks(pageId, on);
      await load();
      if (on)
        toast.success(t("已保留原有的区块配置，Kumi 不会覆盖它"), {
          action: { label: t("撤回"), onClick: () => void keep(false) },
        });
      else toast.success(t("已撤回保留"));
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  /** 打开热图：先同步开一个空白标签页（不被拦截），拿到带令牌的分享链接后再跳过去；失败就关掉它并说原因 */
  const openHeatmap = async (device: BlockDevice) => {
    if (busy !== null) return;
    const w = window.open("about:blank", "_blank");
    setBusy("open_heatmap");
    try {
      const r = await landingHeatmapLink(pageId, device);
      if (w) {
        w.opener = null;
        w.location.href = r.url;
      } else window.open(r.url, "_blank", "noopener,noreferrer");
    } catch (e) {
      w?.close();
      toast.error(t("没能打开热图：{error}", { error: (e as Error).message }));
    } finally {
      setBusy(null);
    }
  };

  const act = async (b: AnalysisButton) => {
    const a = b.action;
    switch (a.kind) {
      case "publish":
        return host.onPublish();
      case "publish_to_domain":
        return host.onPickDomain();
      case "open_domain":
        return state?.domain?.id && go({ name: "asset", assetId: state.domain.id });
      case "view_data":
        return go({
          name: "landingPageEdit",
          id: pageId,
          section: LP_EDITOR_DATA_LAYER,
        });
      case "takeover_blocks":
        return setTakeover(true);
      case "keep_blocks":
        return void keep(true);
      case "open_heatmap":
        return;
      case "open_ptengine_settings":
      case "enable_v5":
      case "open_ptengine":
      case "request_access":
        return;
    }
    setBusy(a.kind);
    try {
      if (a.kind === "choose_profile" && state?.domain?.id) {
        const [d, profiles] = await Promise.all([getDomain(state.domain.id), listProfiles()]);
        setChoose({
          domain: {
            id: d.id,
            host: d.host,
            unicode: d.unicode,
            profileAssetId: d.profile?.id ?? null,
          },
          profiles,
        });
      } else if (a.kind === "reconnect" && state?.profile) {
        const p = await ptengineProfile(state.profile.id);
        setReconnect({
          profileId: p.id,
          name: p.name,
          sid: p.sid,
          email: p.account.email,
        });
      } else if (a.kind === "recheck_registration" && state?.domain?.id) {
        const r = await recheckPtengine(state.domain.id);
        if (r.recheck.result === "covered") toast.success(r.recheck.message);
        else toast.info(r.recheck.message);
        await load();
      } else if (a.kind === "recheck_v5") {
        const s = await recheckLandingAnalysis(pageId);
        setState(s);
        if (s.state === "v5_not_enabled") toast.info(t("档案「{name}」还没开通新版分析。在 Ptengine 开通后再检查一次。", { name: s.profile?.name ?? "" }));
        else toast.success(t("新版分析已开通"));
      } else if (a.kind === "retry_blocks") {
        const s = await retryLandingBlocks(pageId);
        setState(s);
        toast.success(t("已开始写区块配置，通常几分钟内完成"));
      }
    } catch (e) {
      const err = e as ApiError;
      toast.error(err.message);
    } finally {
      setBusy(null);
    }
  };

  const dialogs = (
    <>
      <ConfirmDialog
        open={takeover}
        onClose={() => setTakeover(false)}
        title={t("接管这个地址的区块配置？")}
        description={t("Ptengine 里 {url} 现有的区块配置会被这一版的区块整份覆盖，原来的配置不再保留。之后每次发布都由 Kumi 自动更新。", { url: state?.url ?? "" })}
        confirmLabel={t("接管并覆盖")}
        tone="danger"
        errorPrefix={t("没能接管：")}
        onConfirm={async () => {
          await takeoverLandingBlocks(pageId);
          toast.success(t("已接管，正在写入这一版的区块配置"));
          await load();
        }}
      />
      {reconnect && (
        <PtengineLoginDialog
          open
          mode={{
            kind: "reconnect",
            profileId: reconnect.profileId,
            name: reconnect.name,
            sid: reconnect.sid,
            email: reconnect.email,
          }}
          onClose={() => setReconnect(null)}
          onDone={() => void load()}
        />
      )}
      {choose && <ChangeProfileDialog domain={choose.domain} profiles={choose.profiles} onClose={() => setChoose(null)} onDone={() => void load()} />}
    </>
  );
  return { busy, act, keep, openHeatmap, dialogs };
}
type Actions = ReturnType<typeof useAnalysisActions>;

/** 一个动作按钮（外部链接带 ↗；重新检查类带刷新图标；忙时转圈） */
function ActionButton({ b, primary, actions }: { b: AnalysisButton; primary: boolean; actions: Actions }) {
  const variant = primary ? "primary" : "secondary";
  if (b.external)
    return (
      <Button size="sm" variant={variant} asChild>
        <a href={b.action.href} target="_blank" rel="noreferrer noopener" data-lp-analysis-action={b.kind}>
          {b.label}
          <ExternalLink aria-hidden />
        </a>
      </Button>
    );
  return (
    <Button size="sm" variant={variant} disabled={actions.busy !== null} onClick={() => void actions.act(b)} data-lp-analysis-action={b.kind}>
      {actions.busy === b.kind ? <Spinner className="size-3.5" /> : b.kind === "view_data" ? <ArrowUpRight /> : b.kind.startsWith("recheck") || b.kind === "retry_blocks" ? <RefreshCw /> : null}
      {b.label}
    </Button>
  );
}

/**
 * 接上 Ptengine 的前提卡（「优化」页签顶部、「数据」页签里没接上时；同一张卡、同一组动作）：
 * 三步（发布到你的域名 → 域名归到档案 → 档案开始采集）走到哪一步、这一步的说明与按钮（与 A/B 测试前提说明同一个动作、同一个叫法），不能做时写找谁。
 * lead 一句说接上之后这个页签能做什么。
 */
function ConnectCard({ state, copy, lead, actions, error }: { state: AnalysisState; copy: AnalysisCopy; lead: string; actions: Actions; /** 后台刷新没成功（卡上还是上一次的情况） */ error: string }) {
  const step = connectStep(state.state) ?? 1;
  const labels = connectStepLabels();
  return (
    <section aria-labelledby="lp-connect-heading" aria-describedby="lp-connect-title" className="flex min-w-0 flex-col gap-3 rounded-lg border border-border-soft bg-surface p-4" data-lp-connect={state.state} data-lp-connect-step={step}>
      <div className="flex min-w-0 flex-col gap-0.5">
        <h3 id="lp-connect-heading" className="m-0 text-ui font-medium text-ink">
          {t("先接上 Ptengine")}
        </h3>
        <p className="m-0 text-caption text-ink-3">{lead}</p>
      </div>
      <ol className="m-0 flex min-w-0 list-none flex-wrap items-center gap-x-2 gap-y-1.5 p-0" aria-label={t("接上 Ptengine 的步骤")}>
        {labels.map((label, i) => {
          const n = (i + 1) as 1 | 2 | 3;
          const done = n < step;
          const now = n === step;
          return (
            <li key={label} className="flex min-w-0 items-center gap-2" aria-current={now ? "step" : undefined} data-lp-connect-item={done ? "done" : now ? "now" : "todo"}>
              {i > 0 && <span aria-hidden className="h-px w-4 shrink-0 bg-divider" />}
              <span
                aria-hidden
                className={cn(
                  "flex size-5 shrink-0 items-center justify-center rounded-full text-micro font-medium tabular-nums",
                  done ? "bg-accent-soft text-accent-ink" : now ? "bg-accent-ink text-ink-inverse" : "bg-surface text-ink-3 ring-1 ring-border-soft",
                )}
              >
                {done ? <Check className="size-3" /> : n}
              </span>
              <span className={cn("text-caption", now ? "font-medium text-ink" : done ? "text-ink-2" : "text-ink-3")}>
                {label}
                {done && <span className="sr-only">{t("（已完成）")}</span>}
              </span>
            </li>
          );
        })}
      </ol>
      <div className="flex min-w-0 flex-col gap-1 rounded-md bg-surface-2 px-3 py-2.5">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <p className="m-0 text-ui font-medium text-ink" id="lp-connect-title">
            {connectTitle(state.state)}
          </p>
          {copy.pill && <StatusPill tone={copy.pill.tone}>{copy.pill.label}</StatusPill>}
        </div>
        {copy.body && (
          <p className="m-0 text-caption text-ink-2" data-lp-analysis-body>
            {copy.body}
          </p>
        )}
        {copy.buttons.length > 0 && (
          <div className="mt-1.5 flex flex-wrap items-center gap-2" data-lp-analysis-actions>
            {copy.buttons.map((b, i) => (
              <ActionButton key={b.kind} b={b} primary={i === 0} actions={actions} />
            ))}
          </div>
        )}
        {copy.blocked && (
          <p className="m-0 text-caption text-ink-3" data-lp-analysis-blocked>
            {copy.blocked}
          </p>
        )}
      </div>
      {error && (
        <p role="alert" className="m-0 text-micro text-err-fg">
          {t("刷新状态没成功：{error}", { error })}
        </p>
      )}
    </section>
  );
}

/**
 * 「优化」页签顶部的前提卡：页面还没接上 Ptengine（A/B 测试、站内触达都要它）时说清还差哪一步、给那一步的按钮；接上了不显示。
 * 情况还在取时不占位（取到才知道要不要这张卡）；取不到时一行说明 + 重试。
 * 卡在的时候它的按钮是这一页的主按钮，A/B 测试、站内触达的「新建」退成次按钮（connectPending）。
 */
export function PtengineConnect({ record, analysis, domainsEnabled, onPublish, onPickDomain }: { record: LandingPageRecord; /** 页签自己取（新建按钮要知道前提满没满足） */ analysis: LandingAnalysis; /** 这个部署能不能发到客户域名；还没取到为 null（取到前不出卡，免得按钮先少后多） */ domainsEnabled: boolean | null } & Host) {
  const actions = useAnalysisActions(record.id, analysis, { onPublish, onPickDomain });
  const { state, error } = analysis;
  if (error && !state)
    return (
      <div role="alert" className="flex flex-wrap items-center gap-2 rounded-lg border border-border-soft bg-surface px-4 py-3 text-caption text-err-fg" data-lp-connect="error">
        <span className="min-w-0 flex-1">{t("没取到这个页面接 Ptengine 的情况：{error}", { error })}</span>
        <Button size="sm" variant="secondary" onClick={() => void analysis.load()}>
          {t("重试")}
        </Button>
      </div>
    );
  if (!state || domainsEnabled === null || connectStep(state.state) === null) return null;
  return (
    <>
      <ConnectCard state={state} copy={analysisCopy(state, { domains: domainsEnabled })} lead={t("A/B 测试和站内触达都由 Ptengine 在你的域名上运行，页面要先接上。")} actions={actions} error={error} />
      {actions.dialogs}
    </>
  );
}

/**
 * 「数据」页签的「Ptengine 分析」（设计 2026-11-22-ptengine-native-design.md §3.1；静态稿 p2-01；计划 Task 14）：
 * 还没接上时是同一张前提卡（说明接上后这里有什么）；接上之后是状态 + 下一步（新版分析、区块配置）与这一版上线以来的访客、平均停留、转化率、热图。
 */
export function PtengineSection({ record, canEdit, onRecord, domainsEnabled, onPublish, onPickDomain }: { record: LandingPageRecord; canEdit: boolean; onRecord: (r: LandingPageRecord) => void; /** 还没取到为 null（按加载中） */ domainsEnabled: boolean | null } & Host) {
  const analysis = useLandingAnalysis(record);
  const actions = useAnalysisActions(record.id, analysis, { onPublish, onPickDomain });
  const { state, error } = analysis;
  const [heatMenu, setHeatMenu] = useState(false);

  if (error && !state)
    return (
      <Shell title={t("Ptengine 分析")}>
        <div role="alert" className="flex flex-wrap items-center gap-2 text-caption text-err-fg" data-lp-analysis-error>
          <span className="min-w-0 flex-1">{t("Ptengine 分析的情况没取到：{error}", { error })}</span>
          <Button size="sm" variant="secondary" onClick={() => void analysis.load()}>
            {t("重试")}
          </Button>
        </div>
      </Shell>
    );
  if (!state || domainsEnabled === null)
    return (
      <Shell title={t("Ptengine 分析")}>
        <Skeleton className="h-12" />
      </Shell>
    );

  const copy = analysisCopy(state, { domains: domainsEnabled });
  if (connectStep(state.state) !== null)
    return (
      <>
        <ConnectCard state={state} copy={copy} lead={t("接上后，这里有这一版上线以来的访客、平均停留、转化率和热图。")} actions={actions} error={error} />
        {actions.dialogs}
      </>
    );
  const buttons = copy.buttons;
  const body = copy.body;
  const busy = actions.busy;
  const openHeatmap = (device: BlockDevice) => {
    setHeatMenu(false);
    void actions.openHeatmap(device);
  };
  // 就绪时数字在最上面；其余状态先说现在怎样、要做什么（正文 + 按钮），页面整体的数放在后面
  const ready = state.state === "ready";
  const numbers = copy.numbers && state.profile ? <Numbers record={record} canEdit={canEdit} onRecord={onRecord} state={state} /> : null;
  return (
    <Shell title={copy.title} pill={copy.pill} state={state.state}>
      {ready && numbers}
      {body && (
        <p className="m-0 text-caption text-ink-2" data-lp-analysis-body>
          {body}
        </p>
      )}
      {state.state === "blocks_conflict" && <ConflictLook state={state} canOpenHeatmap={buttons.some((b) => b.kind === "open_heatmap")} onOpenHeatmap={() => openHeatmap("pc")} />}
      {buttons.length > 0 && (
        <div className="flex flex-wrap items-center gap-2" data-lp-analysis-actions>
          {buttons.map((b, i) => {
            const primary = i === 0 && !(state.kept && b.kind === "takeover_blocks");
            if (b.kind === "open_heatmap")
              return (
                <DropdownMenu key={b.kind} open={heatMenu} onOpenChange={(o) => setHeatMenu(o && busy === null)}>
                  <DropdownMenuTrigger asChild>
                    <Button size="sm" variant={primary ? "primary" : "secondary"} aria-busy={busy === b.kind || undefined} data-lp-analysis-action={b.kind}>
                      {busy === b.kind ? <Spinner className="size-3.5" /> : null}
                      {b.label}
                      <ChevronDown aria-hidden />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start" className="max-w-[min(20rem,calc(100vw-2rem))]">
                    <DropdownMenuLabel>{t("在页面上叠加区块与点击热图（新标签页）")}</DropdownMenuLabel>
                    <DropdownMenuItem onSelect={() => openHeatmap("pc")} data-lp-heatmap-device="pc">
                      {t("PC 热图")}
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => openHeatmap("phone")} data-lp-heatmap-device="phone">
                      {t("手机热图")}
                    </DropdownMenuItem>
                    <p className="m-0 px-2 pt-1 pb-1.5 text-micro text-ink-3" data-lp-heatmap-share-note>
                      {t("打开时会生成一个分享链接：拿到这个链接的人都能看这页的热图，链接目前无法作废。")}
                    </p>
                    {state.ptengineUrl && (
                      <>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem asChild>
                          <a href={state.ptengineUrl} target="_blank" rel="noreferrer noopener" data-lp-heatmap-open-profile>
                            {t("在 Ptengine 打开档案")}
                            <ExternalLink aria-hidden className="ml-auto" />
                          </a>
                        </DropdownMenuItem>
                      </>
                    )}
                  </DropdownMenuContent>
                </DropdownMenu>
              );
            return <ActionButton key={b.kind} b={b} primary={primary} actions={actions} />;
          })}
        </div>
      )}
      {copy.blocked && (
        <p className="m-0 text-caption text-ink-3" data-lp-analysis-blocked>
          {copy.blocked}
        </p>
      )}
      {!ready && numbers && <div className="border-t border-divider pt-2.5">{numbers}</div>}
      {(copy.blocksNote || (copy.numbers && state.profile)) && (
        <p className="m-0 text-micro text-ink-3" data-lp-analysis-note>
          {[
            copy.blocksNote,
            state.profile
              ? t("这页的访问计入档案「{name}」的月 PV 配额。", {
                  name: state.profile.name,
                })
              : "",
          ]
            .filter(Boolean)
            .join(sentenceGap())}
        </p>
      )}
      {error && (
        <p role="alert" className="m-0 text-micro text-err-fg">
          {t("刷新状态没成功：{error}", { error })}
        </p>
      )}
      {actions.dialogs}
    </Shell>
  );
}

/**
 * 冲突时「先看看 Ptengine 里现有的是什么」：能开热图时用区块热图打开这页（Ptengine 的区块热图会画出现有的区块配置）；不能时在 Ptengine 打开档案
 */
function ConflictLook({ state, canOpenHeatmap, onOpenHeatmap }: { state: AnalysisState; canOpenHeatmap: boolean; onOpenHeatmap: () => void }) {
  if (!canOpenHeatmap && !state.ptengineUrl) return null;
  return (
    <p className="m-0 flex min-w-0 flex-wrap items-center gap-x-1 text-caption text-ink-3" data-lp-conflict-look>
      <span>{t("不确定选哪个？先看看 Ptengine 里现有的区块：")}</span>
      {canOpenHeatmap ? (
        <Button variant="link" size="sm" className="h-auto p-0 text-caption" onClick={onOpenHeatmap} data-lp-conflict-look-heatmap>
          {t("在区块热图里看")}
        </Button>
      ) : (
        <Button variant="link" size="sm" className="h-auto p-0 text-caption" asChild>
          <a href={state.ptengineUrl!} target="_blank" rel="noreferrer noopener" data-lp-conflict-look-profile>
            {t("在 Ptengine 打开档案")}
            <ExternalLink aria-hidden />
          </a>
        </Button>
      )}
    </p>
  );
}

/** 区的外壳：标题 + 状态标签 */
function Shell({
  title,
  pill,
  state,
  children,
}: {
  title: string;
  pill?: {
    tone: "ok" | "warn" | "err" | "neutral" | "info";
    label: string;
  } | null;
  state?: string;
  children: ReactNode;
}) {
  return (
    <section aria-labelledby="lp-analysis" className="flex min-w-0 flex-col gap-2.5 rounded-lg border border-border-soft bg-surface p-4" data-lp-analysis={state ?? "loading"}>
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <h3 id="lp-analysis" className="m-0 text-ui font-medium text-ink">
          {title}
        </h3>
        {pill && <StatusPill tone={pill.tone}>{pill.label}</StatusPill>}
      </div>
      {children}
    </section>
  );
}

/**
 * 这一版上线以来的访客、平均停留、转化率（页面整体，全部设备合计）。转化率按档案的一个转化目标算（usePageGoal：页面设置 analysisGoal，
 * 默认 Kumi 表单提交 kumi_form_submit；有页面 edit 的人能换，大家看到同一个）；档案里没有转化目标时写怎么设。
 */
function Numbers({ record, canEdit, onRecord, state }: { record: LandingPageRecord; canEdit: boolean; onRecord: (r: LandingPageRecord) => void; state: AnalysisState }) {
  const pageId = record.id;
  const profile = state.profile!;
  const { goals, goal, label: goalName, canPick, saving, pick } = usePageGoal(record, profile, { canEdit, onRecord });
  const [data, setData] = useState<BlockMetricsResult | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const seq = useRef(0);

  const load = useCallback(
    async (fresh = false) => {
      const mine = ++seq.current;
      setLoading(true);
      setError("");
      try {
        const r = await landingBlockMetrics(pageId, {
          device: "pc",
          range: "since_version",
          goal,
          fresh,
        });
        if (mine === seq.current) setData(r);
      } catch (e) {
        if (mine === seq.current) setError((e as Error).message);
      } finally {
        if (mine === seq.current) setLoading(false);
      }
    },
    [pageId, goal],
  );
  // 等转化目标列表回来再取（避免先不带目标取一次、选好目标再取一次）
  useEffect(() => {
    if (goals === null) return;
    void load();
  }, [load, goals === null, state.version, state.url]); // eslint-disable-line react-hooks/exhaustive-deps

  const page = data?.page ?? null;
  const tiles: {
    key: "visitors" | "duration" | "conversion";
    label: string;
  }[] = [
    { key: "visitors", label: t("访客") },
    { key: "duration", label: t("平均停留") },
    { key: "conversion", label: t("转化率") },
  ];
  return (
    <div className="flex min-w-0 flex-col gap-2" data-lp-analysis-numbers>
      <p className="m-0 text-caption text-ink-3">
        {sinceLine(state)}
        {" · "}
        <span data-user-content>{t("档案「{name}」", { name: profile.name })}</span>
      </p>
      {error ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 rounded-md bg-err-surface px-3 py-2 text-caption text-err-fg" data-lp-analysis-metrics-error>
          <span className="min-w-0 flex-1">{t("没能取到数据：{error}", { error })}</span>
          <Button size="sm" variant="secondary" onClick={() => void load(true)}>
            {t("重试")}
          </Button>
        </div>
      ) : (
        <dl className="m-0 grid grid-cols-3 gap-2" aria-busy={loading || undefined}>
          {tiles.map((x) => (
            <div key={x.key} className="flex min-w-0 flex-col gap-0.5 rounded-md border border-border-soft bg-canvas px-2.5 py-2" data-lp-analysis-metric={x.key}>
              <dt className="order-2 truncate text-micro text-ink-3">{x.label}</dt>
              <dd className={cn("order-1 m-0 truncate font-serif text-title-sm font-semibold tabular-nums text-ink", loading && !data && "text-ink-4")}>
                {loading && !data ? "—" : metricText(page, x.key)}
              </dd>
            </div>
          ))}
        </dl>
      )}
      {data?.insufficient && !error && <p className="m-0 text-micro text-ink-3">{t("访问还不多（不到 100 次浏览），数字仅供参考。")}</p>}
      {Array.isArray(goals) && (
        <div className="flex min-w-0 flex-wrap items-center gap-x-1 gap-y-0.5 text-micro text-ink-3" data-lp-analysis-goal={goal ?? "none"}>
          <span className="min-w-0">
            {goalName
              ? t("转化率按 Ptengine 转化目标「{name}」算", { name: goalName })
              : goals.length === 0
                ? t("转化率默认按 Ptengine 转化目标 kumi_form_submit（Kumi 表单提交）算：档案里还没有任何转化目标，在 Ptengine 建一个以事件 kumi_form_submit 触发的目标后，这里就有转化率。")
                : canPick
                  ? t("转化率默认按 Ptengine 转化目标 kumi_form_submit（Kumi 表单提交）算，档案里还没有它：在 Ptengine 建一个，或选一个已有的目标。")
                  : t("转化率默认按 Ptengine 转化目标 kumi_form_submit（Kumi 表单提交）算，档案里还没有它；有编辑权限的人可以选一个已有的目标。")}
          </span>
          {!goalName && state.ptengineUrl && (
            <Button variant="link" size="sm" className="h-6 px-1 text-micro" asChild>
              <a href={state.ptengineUrl} target="_blank" rel="noreferrer noopener" data-lp-analysis-goal-create>
                {t("去 Ptengine 建")}
                <ExternalLink aria-hidden />
              </a>
            </Button>
          )}
          {canPick && goals.length > 0 && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="sm" className="h-6 px-1.5 text-micro" disabled={saving} data-lp-analysis-goal-pick>
                  {saving ? <Spinner className="size-3" /> : null}
                  {goalName ? t("换一个") : t("选择目标")}
                  <ChevronDown aria-hidden />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="max-w-[min(22rem,calc(100vw-2rem))]">
                <DropdownMenuLabel>{t("算转化率用的 Ptengine 转化目标（大家看到同一个）")}</DropdownMenuLabel>
                <DropdownMenuRadioGroup value={goal ?? ""} onValueChange={(v) => void pick(v)}>
                  {goals.map((g) => (
                    <DropdownMenuRadioItem key={g.id} value={g.id}>
                      <span className="min-w-0 truncate" data-user-content>
                        {goalLabel(g)}
                      </span>
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      )}
    </div>
  );
}
