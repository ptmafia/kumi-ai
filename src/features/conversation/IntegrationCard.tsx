import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { AlertTriangle, Cable, CheckCircle2 } from "lucide-react";
import { toast } from "sonner";
import { api, post } from "@/api";
import { BlockedPanel, ChoicePicker } from "@/features/home/AnswerFirst";
import type { AnswerFirstBlock, AnswerFirstChoice, AnswerFirstState, FirstAnswer } from "../../../shared/ontology/answer-first.ts";
import { formatChange, formatNumber } from "@/features/cards/format";
import { periodText } from "@/features/home/answerFirstModel";
import { openIntegration, onIntegrationChanged } from "./inlineIntegration";
import { continueStep } from "./answerFirstContinue";
import {
  requestIntegrationSetup,
  startOAuth,
  useOAuthDone,
} from "@/features/connections/integrations/api";
import { hostedActionLabel, isWorkspaceOwner, openAuthWindow } from "@/features/connections/integrations/hosted";
import { Spinner } from "@/components/ui/spinner";
import { IntegrationPublishDialog } from "@/features/connections/integrations/IntegrationPublish";
import { integrationTags } from "@/features/agents/capabilities";
import {
  connectionState,
  type Connection,
} from "@/features/connections/integrations/model";
import { Button } from "@/components/ui/button";
import { locale, t } from "@/lib/i18n";
import type { IntegrationRef } from "./types";

/**
 * 会话里 save_integration / test_integration 之后的集成卡片（docs/superpowers/specs/2026-10-07-integrations-design.md §4）：
 * 名称、状态（草稿 / 已发布）、连接状态；「去连接」（还没连接时）与「打开集成」都去「连接与能力 → 系统集成」里这个集成的详情。
 * 凭据只在那里填，对话里不出现。
 * 连接状态以 GET /integrations/:id/connection 为准（显示时取一次、回到页面或授权完成时再取）：工具结果只是当时的状态，
 * 用户可能已经去连接过了；取不到（集成被删、没有权限）时退回工具结果里的。
 */
/** 当前用户对这个集成的连接状态：显示时取一次，回到页面、OAuth 授权完成时再取 */
function useLiveConnection(id: string): Connection | null {
  const [live, setLive] = useState<Connection | null>(null);
  const load = useCallback(() => {
    api<Connection>(`/integrations/${id}/connection`)
      .then(setLive)
      .catch(() => {});
  }, [id]);
  useEffect(() => {
    load();
    const onVisible = () => document.visibilityState === "visible" && load();
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
    };
  }, [load]);
  useOAuthDone(load);
  // 对话里就地打开的抽屉接好了（同一页面，没有回到前台的事件）
  useEffect(() => onIntegrationChanged((x) => x === id && load()), [id, load]);
  return live;
}

/** 打开集成详情：在对话页里就地打开（盖在对话上），别处去集成页（src/features/conversation/inlineIntegration.ts） */
export { openIntegration };

export function IntegrationCard({
  integration,
  canPublish = false,
  onContinue,
}: {
  integration: IntegrationRef;
  /** 能改配置的人才有「发布…」（发布后 Kumi 就能用，不再「绑定到 Agent」，单一主助手 S1-4） */
  canPublish?: boolean;
  /**
   * 先答后建：这张卡在最后一轮、能发消息时给。看着它从「没接好」变成「已发布 + 已连接」后，替用户发一句「接好了，接着答」——
   * 不用回到对话里再说一遍；连接的账号能看到多个广告账户时先在卡片上选一个（卡点）
   */
  onContinue?: (text: string) => void;
}) {
  const open = () => openIntegration(integration.id);
  // 发布由人来点（Kumi 接入数据时只保存草稿）：这里发布后按本地状态显示，卡片上的状态是工具结果的快照
  const [published, setPublished] = useState(integration.status === "ready");
  const [pubLoaded, setPubLoaded] = useState(false);
  /** 集成定义（托管授权按钮要知道是哪个平台、Shopify 填没填店铺） */
  const [def, setDef] = useState<{ data?: Record<string, unknown> } | null>(null);
  // 状态以集成当前的为准（K-36）：工具结果只是当时的快照，之后可能已经发布或改回草稿
  const reloadDef = useRef<() => void>(() => {});
  // 在新窗口里授权完成（回调页经 BroadcastChannel 通知）：OAuth 回调时服务端已经自动发布了，这里重新取发布状态——
  // 授权窗口和对话窗口并排时对话页一直「可见」，没有 visibilitychange，不重取就停在「草稿」、接不上第一个数（ho 走查）
  useOAuthDone(() => reloadDef.current());
  useEffect(() => {
    let live = true;
    const load = () =>
      api<{ data?: { status?: string } & Record<string, unknown> }>(`/resources/${integration.id}`)
        .then((r) => {
          if (!live) return;
          setPublished(r.data?.status === "ready");
          setDef(r);
          setPubLoaded(true);
        })
        .catch(() => {});
    load();
    reloadDef.current = () => void load();
    const onVisible = () => document.visibilityState === "visible" && load();
    document.addEventListener("visibilitychange", onVisible);
    const off = onIntegrationChanged((x) => x === integration.id && load());
    return () => {
      live = false;
      off();
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [integration.id]);
  const state = integrationTags({
    data: { status: published ? "ready" : "draft" },
  }).statusLabel;
  const live = useLiveConnection(integration.id);
  const [publishing, setPublishing] = useState(false);
  const status = live
    ? connectionState(live)
    : integration.connected === true
      ? "connected"
      : integration.connected === false
        ? "disconnected"
        : "unknown";
  const continued = useAnswerFirstContinue(integration, { loaded: pubLoaded && !!live, ready: published && status === "connected", onContinue });
  // 用 Kumi 的平台应用授权（托管）、还没连上、自己是所有者：卡片上一点就到平台的同意页（不再先开抽屉）
  const hostedLabel = live?.hosted && status !== "connected" && isWorkspaceOwner() ? hostedActionLabel(def as never, status === "reauth") : null;
  const { authorizing, authorize } = useHostedAuthorize(integration.id);
  const connection =
    status === "connected"
      ? t("已连接")
      : status === "disconnected"
        ? t("未连接")
        : status === "reauth"
          ? t("需要重新授权")
          : null;
  return (
    // K-46：文字区占满剩余宽度、元信息每项不断行；按钮另成一组，窄了整组换到下一行（日文的按钮更长）
    <div className="flex max-w-xl flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-border-soft bg-surface px-3 py-2.5">
      <span
        aria-hidden
        className="flex h-10 w-13 shrink-0 items-center justify-center rounded-md border border-border-strong bg-surface-2"
      >
        <Cable className="size-4 text-ink-3" />
      </span>
      <div className="min-w-48 flex-1">
        <p className="m-0 truncate text-ui font-medium text-ink">
          {integration.name}
        </p>
        <p className="m-0 flex flex-wrap gap-x-1 text-caption text-ink-3">
          <span className="whitespace-nowrap">{t("系统集成")}</span>
          <span aria-hidden>·</span>
          <span className="whitespace-nowrap">{state}</span>
          {connection && (
            <>
              <span aria-hidden>·</span>
              <span className="whitespace-nowrap">{connection}</span>
            </>
          )}
        </p>
      </div>
      <div
        data-actions="true"
        className="ml-auto flex flex-wrap items-center gap-2"
      >
        {/* 没连接时「去连接」是主按钮（K-36）；托管授权时换成「授权 X / 在 Shopify 安装 / 重新授权」，直接到平台的同意页 */}
        {hostedLabel ? (
          <Button size="sm" onClick={() => void authorize()} disabled={authorizing} aria-busy={authorizing || undefined} data-hosted-authorize>
            {authorizing && <Spinner aria-hidden className="size-3.5" />}
            {authorizing ? t("正在打开…") : hostedLabel}
          </Button>
        ) : (
          status !== "connected" && (
            <Button size="sm" onClick={open}>
              {t("去连接")}
            </Button>
          )
        )}
        {/* 还没连接时不给「发布…」：先连接、试调用通过再发布（走查 8：未连接也能点发布） */}
        {canPublish && !published && status === "connected" && (
          <Button variant="ghost" size="sm" onClick={() => setPublishing(true)}>
            {t("发布…")}
          </Button>
        )}
        <Button
          variant={status !== "connected" ? "ghost" : "secondary"}
          size="sm"
          onClick={open}
        >
          {t("打开集成")}
        </Button>
      </div>
      {canPublish && (
        <IntegrationPublishDialog
          integration={integration}
          mode={publishing ? "publish" : null}
          onClose={() => setPublishing(false)}
          onDone={() => setPublished(true)}
        />
      )}
      {continued.answer && <FirstNumber answer={continued.answer} />}
      {continued.choices && (
        <div className="w-full">
          <ChoicePicker choices={continued.choices} busy={continued.busy} onPick={continued.pick} />
        </div>
      )}
      {continued.blocked && (
        <div className="w-full">
          <BlockedPanel blocked={continued.blocked} />
        </div>
      )}
    </div>
  );
}

/** 托管授权：点击的那一刻先开窗口，授权地址回来再跳过去（等请求回来再开会被当成弹窗拦下） */
function useHostedAuthorize(id: string) {
  const [authorizing, setAuthorizing] = useState(false);
  const authorize = async () => {
    if (authorizing) return;
    const w = openAuthWindow();
    setAuthorizing(true);
    try {
      const url = await startOAuth(id, "workspace", w);
      if (url && !w) toast(t("授权页已在新窗口打开；没看到的话点这里"), { action: { label: t("打开授权页"), onClick: () => window.open(url, "_blank", "noopener,noreferrer") } });
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setAuthorizing(false);
    }
  };
  return { authorizing, authorize };
}

/**
 * 集成接好后（已发布 + 已连接）做什么的替换：给了就调它，不再替用户发「接好了，接着答」。
 * 对话式上手的「开始使用 Kumi」会话停在接数据这一步时给（src/features/onboarding），由上手接着出第一个答案
 */
export const IntegrationReadyContext = createContext<((text: string) => void) | null>(null);

/** 卡片看到「没接好」的记号（离开对话去连接、回来后卡片重新挂载也认得出是刚接好的） */
const waitingKey = (id: string) => `kumi.answerFirst.waiting.${id}`;
/** 卡片还没挂上就去连接了（回答下面的「连接 X」直接打开抽屉，ConnectOfferBar）：先记下「没接好」，回来接好了照样接着答 */
export function markIntegrationWaiting(id: string): void {
  try {
    sessionStorage.setItem(waitingKey(id), "1");
  } catch {
    /* 存不了就只认挂载后看到的变化 */
  }
}

/**
 * 先答后建在对话里的一半：集成刚接好（看到过没接好，现在已发布 + 已连接）→ 请服务端按默认口径生成公共本体（POST /ontology/answer-first），
 * 要选账户就把候选交给卡片；生成好了（或这个人不能生成）就替用户发一句接着答。只触发一次
 */
function useAnswerFirstContinue(integration: IntegrationRef, o: { loaded: boolean; ready: boolean; onContinue?: (text: string) => void }) {
  const [choices, setChoices] = useState<AnswerFirstChoice[] | null>(null);
  const [blocked, setBlocked] = useState<AnswerFirstBlock[] | null>(null);
  /** 接好后的第一个数（按刚接的平台，C 成熟连接）：卡片上先给出来，再接着答 */
  const [answer, setAnswer] = useState<FirstAnswer | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const fired = useRef(false);
  // 对话式上手停在「接上数据」：接好后不替用户说「接着答」，交给上手往下走（出第一个答案）
  const override = useContext(IntegrationReadyContext);
  const cont = useRef(override ?? o.onContinue);
  cont.current = override ?? o.onContinue;
  const say = () => cont.current?.(t("「{name}」接好了，请接着把刚才的问题答完。", { name: integration.name }));
  useEffect(() => {
    if (!o.loaded) return;
    if (!o.ready) {
      try {
        sessionStorage.setItem(waitingKey(integration.id), "1");
      } catch {
        /* 存不了就只认这次挂载里看到的变化 */
      }
      return;
    }
    let waited = false;
    try {
      waited = sessionStorage.getItem(waitingKey(integration.id)) === "1";
    } catch {
      waited = false;
    }
    if (!waited || fired.current || !cont.current) return;
    fired.current = true;
    try {
      sessionStorage.removeItem(waitingKey(integration.id));
    } catch {
      /* 同上 */
    }
    // 上手接着出第一个答案（要选账户也在那里选），卡片上不再重复
    if (override) return void say();
    void post<AnswerFirstState>("/ontology/answer-first", { integrationId: integration.id })
      .then((s) => {
        const step = continueStep(s);
        if (step.kind === "choose") setChoices(step.choices);
        else if (step.kind === "blocked") setBlocked(step.blocked);
        else {
          if (step.answer) setAnswer(step.answer);
          say();
        }
      })
      .catch(() => say());
  }, [o.loaded, o.ready, integration.id]);
  const pick = (c: AnswerFirstChoice, value: string) => {
    setBusy(value);
    void post<AnswerFirstState>("/ontology/answer-first", { picks: { [c.key]: value }, integrationId: integration.id })
      .then((s) => {
        // 填的编号没通过（格式 / 试调用）：卡片留着、写明原因，改了再试
        const step = continueStep(s);
        if (step.kind === "choose") return setChoices(step.choices);
        setChoices(null);
        if (step.kind === "say" && step.answer) setAnswer(step.answer);
        say();
      })
      .catch((e) => toast.error((e as Error).message))
      .finally(() => setBusy(null));
  };
  return { choices, blocked, busy, pick, answer };
}

/** 卡片上的第一个数：「访问次数 · 昨天 · GA4」+ 数值 + 和前一天比（数字来自服务端 compute_metric，同首页「接上就答」） */
export function FirstNumber({ answer }: { answer: FirstAnswer }) {
  const unit = answer.format === "currency" && answer.currency ? `currency:${answer.currency}` : answer.format === "percent" ? "percent" : undefined;
  return (
    <div data-integration-first-answer className="flex w-full flex-col gap-0.5 rounded-md bg-surface-2 px-3 py-2">
      <p className="m-0 text-caption text-ink-3">{[answer.title, periodText(answer), answer.provenance.platforms.join(locale() === "en" ? ", " : "、")].filter(Boolean).join(" · ")}</p>
      <p className="m-0 flex flex-wrap items-baseline gap-x-2">
        <span className="text-title font-medium text-ink tabular-nums">{formatNumber(answer.value, unit)}</span>
        {answer.change !== null && <span className="text-caption text-ink-2">{t("比前一天 {change}", { change: formatChange(answer.change) })}</span>}
      </p>
    </div>
  );
}

/**
 * 集成动作因为当前用户没连接 / 授权失效而失败时，会话里挂的卡片（K-13）：「去连接」打开集成详情（凭据只在那里填）；
 * 回到页面或授权完成后按实时状态变成「已连接」，可以「重试这一步」（onRetry：让 Agent 重新执行刚才失败的那一步）；
 * 不能重试（不是最后一轮、正在运行、查看者）时提示重新发送消息。
 * 集成还没设置好（OAuth 应用没登记，K-02）时：写「请工作空间所有者完成设置」，可以一键通知所有者，也能打开集成看看。
 * initialConnected / initialSetupRequired 只给渲染测试用：实时状态取到之前的假定值。
 */
export function NeedsConnectionCard({
  integration,
  kind,
  onRetry,
  initialConnected,
  initialSetupRequired,
}: {
  integration: { id: string; name: string };
  kind: "connect" | "reauth";
  onRetry?: () => void;
  initialConnected?: boolean;
  initialSetupRequired?: boolean;
}) {
  const live = useLiveConnection(integration.id);
  const [requesting, setRequesting] = useState(false);
  // 托管授权失效 / 没连上、自己是所有者：直接重新授权（不先开抽屉）
  const { authorizing, authorize } = useHostedAuthorize(integration.id);
  const hostedNow = kind === "reauth" && !!live?.hosted && isWorkspaceOwner();
  const setupRequired = live
    ? live.setupRequired === true
    : initialSetupRequired === true;
  const connected = live
    ? connectionState(live) === "connected"
    : initialConnected === true;
  if (setupRequired)
    return (
      <section
        aria-label={t("「{name}」还没有设置好", { name: integration.name })}
        className="flex max-w-md flex-wrap items-center gap-3 rounded-lg border border-warn-border bg-warn-surface px-3 py-2.5"
      >
        <span aria-hidden className="text-warn-fg">
          <AlertTriangle className="size-4" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="m-0 text-ui font-medium text-ink">
            {t("「{name}」还没有设置好", { name: integration.name })}
          </p>
          <p className="m-0 text-caption text-ink-2">
            {t(
              "请工作空间所有者完成设置（登记平台的 OAuth 应用），之后就能连接自己的账号。",
            )}
          </p>
        </div>
        <Button
          size="sm"
          disabled={requesting}
          onClick={() => {
            setRequesting(true);
            void requestIntegrationSetup(integration.id)
              .catch((e) => toast.error((e as Error).message))
              .finally(() => setRequesting(false));
          }}
        >
          {t("通知所有者")}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => openIntegration(integration.id)}
        >
          {t("打开集成")}
        </Button>
      </section>
    );
  const title = connected
    ? t("已连接「{name}」", { name: integration.name })
    : kind === "reauth"
      ? t("「{name}」的授权已失效", { name: integration.name })
      : t("需要连接「{name}」", { name: integration.name });
  const description = connected
    ? onRetry
      ? t("可以重试刚才没能完成的那一步。")
      : t("已连接，重新发送消息就能继续。")
    : kind === "reauth"
      ? t("这一步没能执行：需要重新连接你的账号。")
      : t("这一步没能执行：你还没有连接自己的账号。连接后可以重试。");
  return (
    <section
      aria-label={title}
      className={
        connected
          ? "flex max-w-md items-center gap-3 rounded-lg border border-border-soft bg-surface px-3 py-2.5"
          : "flex max-w-md items-center gap-3 rounded-lg border border-warn-border bg-warn-surface px-3 py-2.5"
      }
    >
      <span aria-hidden className={connected ? "text-ok-fg" : "text-warn-fg"}>
        {connected ? (
          <CheckCircle2 className="size-4" />
        ) : (
          <AlertTriangle className="size-4" />
        )}
      </span>
      <div className="min-w-0 flex-1">
        <p className="m-0 text-ui font-medium text-ink">{title}</p>
        <p className="m-0 text-caption text-ink-2">{description}</p>
      </div>
      {connected ? (
        onRetry && (
          <Button size="sm" onClick={onRetry}>
            {t("重试这一步")}
          </Button>
        )
      ) : hostedNow ? (
        <Button size="sm" onClick={() => void authorize()} disabled={authorizing} aria-busy={authorizing || undefined}>
          {authorizing && <Spinner aria-hidden className="size-3.5" />}
          {authorizing ? t("正在打开…") : t("重新授权")}
        </Button>
      ) : (
        <Button size="sm" onClick={() => openIntegration(integration.id)}>
          {kind === "reauth" ? t("重新连接") : t("去连接")}
        </Button>
      )}
    </section>
  );
}
