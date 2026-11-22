import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { Check, ExternalLink, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { CopyButton } from "@/components/CopyButton";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { toHash } from "@/app/routes";
import { formatFullTime, formatTime } from "@/lib/format";
import { t } from "@/lib/i18n";
import { readStorage, writeStorage } from "@/lib/storage";
import { cn } from "@/lib/utils";
import type { ApiError } from "@/lib/apiClient";
import type { DnsRecord } from "../../../shared/domains/api.ts";
import { checkDomain, getDomain, recheckPtengine, registerPtengine, reissueDomain, restartDomain, type DomainView } from "./api";
import { Dot, HelpLink } from "./DomainStatus";
import { CAA_VALUES, CELEBRATED_KEY, certPhase, copyCells, displayHost, isConnecting, pendingRows, recordChecks, setupSteps, statusCopy, statusInputOf, stepNames, viewChanged, type RecordCheck } from "./model";

/** 指引打开期间、还在接入时自动刷新的间隔（列表是 30 秒；指引里人在等，快一点） */
const GUIDE_POLL_MS = 15_000;

/** 第一次看到「已连接」：本机只撒花一次 */
function firstCelebration(id: string): boolean {
  const seen = (readStorage(CELEBRATED_KEY) ?? "").split(",").filter(Boolean);
  if (seen.includes(id)) return false;
  writeStorage(CELEBRATED_KEY, [...seen.slice(-49), id].join(","));
  return true;
}

/**
 * 接入指引的动作与状态（立即检测的 10 秒冷却、重新签发、重新开始、Ptengine 重新检查）。
 * 对话框和 Task 8 的域名详情共用；onView 收到最新详情。
 */
export function useGuideActions(view: DomainView | null, onView: (v: DomainView) => void) {
  const [busy, setBusy] = useState<null | "check" | "reissue" | "restart" | "recheck" | "register">(null);
  const [cooldown, setCooldown] = useState(0);
  const [recheck, setRecheck] = useState<{ ok: boolean; message: string } | null>(null);
  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = setTimeout(() => setCooldown((n) => n - 1), 1000);
    return () => clearTimeout(timer);
  }, [cooldown]);
  const run = async (kind: NonNullable<typeof busy>, fn: () => Promise<DomainView>, failPrefix: string) => {
    setBusy(kind);
    try {
      const v = await fn();
      onView(v);
      return v;
    } catch (e) {
      const err = e as ApiError;
      const retry = Number(err.details?.retryAfter);
      if (err.status === 429 && retry > 0) setCooldown(Math.ceil(retry));
      else if (err.code === "domain_busy") toast.info(t("Kumi 正在检测这个域名，几秒后结果会自动更新"));
      else toast.error(failPrefix + err.message);
      return null;
    } finally {
      setBusy(null);
    }
  };
  const id = view?.id ?? "";
  return {
    busy,
    cooldown,
    recheck,
    check: async () => {
      const v = await run("check", () => checkDomain(id), t("检测失败："));
      if (v) setCooldown(10);
    },
    reissue: () => run("reissue", () => reissueDomain(id), t("重新签发失败：")),
    restart: () => run("restart", () => restartDomain(id), t("重新开始失败：")),
    register: () => run("register", () => registerPtengine(id), t("登记失败：")),
    recheckPtengine: async () => {
      setRecheck(null);
      const v = await run(
        "recheck",
        async () => {
          const r = await recheckPtengine(id);
          setRecheck({ ok: r.recheck.result === "covered", message: r.recheck.message });
          return r;
        },
        t("重新检查失败："),
      );
      return v;
    },
  };
}

export type GuideActions = ReturnType<typeof useGuideActions>;

function CheckText({ check }: { check: RecordCheck }) {
  return (
    <span className="flex items-center gap-1.5 text-caption text-ink">
      <Dot tone={check.tone} />
      {check.label}
    </span>
  );
}

/** 一格可复制的值：等宽、长了换行（不截断），悬停看全文 */
function CopyCell({ display, copy, title, label, host = false }: { display: string; copy: string; title: string; label: string; host?: boolean }) {
  return (
    <span className="flex min-w-0 items-start gap-1">
      <code className={cn("min-w-0 rounded-xs bg-surface-2 px-1.5 py-0.5 font-mono text-caption text-ink", host ? "[overflow-wrap:anywhere]" : "break-all")} title={title}>
        {host ? hostBreaks(display) : display}
      </code>
      <CopyButton text={copy} label={label} labelClassName="sr-only" className="-my-1 shrink-0" />
    </span>
  );
}

/** 主机记录只在「.」后面断行（连字符换成不断行的，免得在 _kumi-verify 中间断开）；复制的仍是原文 */
function hostBreaks(text: string): ReactNode {
  const parts = text.replaceAll("-", "\u2011").split(".");
  return parts.map((p, i) => (
    <span key={i}>
      {p}
      {i < parts.length - 1 && (
        <>
          .<wbr />
        </>
      )}
    </span>
  ));
}

/** 三步进度：证明所有权 → 指向 Kumi → 签发证书（预验证：证明所有权 → 签发证书 → 切换 CNAME） */
function Steps({ view }: { view: DomainView }) {
  const { done, failed } = setupSteps(view);
  const names = stepNames(view.validation);
  return (
    <ol aria-label={t("接入进度")} className="m-0 flex list-none flex-wrap items-center gap-1.5 p-0 text-caption">
      {names.map((n, i) => {
        const state = i < done ? "done" : i === done ? (failed ? "failed" : "current") : "todo";
        return (
          <li key={n} className="flex items-center gap-1.5">
            {i > 0 && <span aria-hidden className="h-px w-3 bg-divider" />}
            <span
              className={cn(
                "inline-flex items-center gap-1 rounded-full px-2 py-0.5",
                state === "done" && "bg-ok-bg text-ok-fg",
                state === "current" && "bg-info-bg text-info-fg",
                state === "failed" && "bg-err-bg text-err-fg",
                state === "todo" && "bg-neutral-bg text-neutral-fg",
              )}
              aria-current={state === "current" ? "step" : undefined}
            >
              {state === "done" ? <Check aria-hidden className="size-3" /> : <span aria-hidden>{i + 1}</span>}
              {n}
              <span className="sr-only">{state === "done" ? t("（已完成）") : state === "failed" ? t("（需要处理）") : state === "current" ? t("（进行中）") : ""}</span>
            </span>
          </li>
        );
      })}
    </ol>
  );
}

function Box({ tone, children, className, ...rest }: { tone: "ok" | "warn" | "err" | "info"; children: ReactNode; className?: string } & Record<`data-${string}`, string>) {
  return (
    <div
      {...rest}
      className={cn(
        "flex flex-col gap-2 rounded-md px-3 py-2.5 text-caption",
        tone === "ok" && "bg-ok-bg text-ok-fg",
        tone === "warn" && "bg-warn-surface text-warn-fg",
        tone === "err" && "bg-err-surface text-err-fg",
        tone === "info" && "bg-info-bg text-info-fg",
        className,
      )}
    >
      {children}
    </div>
  );
}

/** 证书、冲突、过期这些「DNS 表格之外」的状态块 */
function StateBlocks({ view, actions, celebrate }: { view: DomainView; actions: GuideActions; celebrate: boolean }) {
  const phase = certPhase(view);
  const canEdit = view.permission !== "view";
  const host = displayHost(view.host, view.unicode).primary;
  const reissueBtn = canEdit && (
    <Button size="sm" onClick={() => void actions.reissue()} disabled={!!actions.busy} data-domain-reissue>
      {actions.busy === "reissue" ? t("正在重新签发…") : t("重新签发")}
    </Button>
  );
  const blocks: ReactNode[] = [];
  const code = view.check.code;
  // C3 预验证（主机名正在别处使用）：不停机——先 TXT，证书签好再切 CNAME
  const txtWaiting = view.validation === "txt" && (view.status === "dns_pending" || view.status === "issuing") && code !== "HOSTNAME_TAKEN_KUMI" && code !== "HOSTNAME_REJECTED" && code !== "CAA_BLOCKED";
  if (txtWaiting && view.status === "dns_pending") {
    const d = view.check.detail;
    const now = d?.cnameValue ?? d?.a[0] ?? null;
    blocks.push(
      <Box key="prevalidate" tone="info" data-domain-prevalidation="intro">
        <p className="m-0 [overflow-wrap:anywhere]">{now ? t("{host} 正在使用中（现在指向 {now}）。不用停机：先加 TXT 记录，Kumi 提前签好证书、通知你之后再切 CNAME。", { host, now }) : t("{host} 正在使用中。不用停机：先加 TXT 记录，Kumi 提前签好证书、通知你之后再切 CNAME。", { host })}</p>
      </Box>,
    );
  }
  if (txtWaiting && view.status === "issuing")
    blocks.push(
      <Box key="prevalidate-txt" tone="info" data-domain-prevalidation="txt">
        <p className="m-0">{t("所有权已证明。再把下面新给出的 TXT 记录加上，Kumi 用它们签发证书；现在先别改 CNAME，网站照常访问。")}</p>
        {view.pendingRecords.length > 0 && <p className="m-0">{t("证书的 TXT 记录生成中，通常 1 分钟内出现在下面，不用刷新。")}</p>}
      </Box>,
    );
  if (view.status === "cert_ready")
    blocks.push(
      <Box key="cert-ready" tone="ok" data-domain-prevalidation="cert-ready">
        <p className="m-0 font-medium">{t("证书已签好，可以切换 CNAME 了")}</p>
        <p className="m-0 [overflow-wrap:anywhere]">{t("把 {host} 现在的记录换成下面这条 CNAME（同一个主机名上的 A 记录一并删掉）。切换不会中断访问，切好后 Kumi 几分钟内检测到并连上。", { host })}</p>
        <HelpLink anchor="prevalidation" className="w-fit" />
      </Box>,
    );
  const unsupported = view.status === "issuing" && code === "PREVALIDATION_UNSUPPORTED";
  if (unsupported)
    blocks.push(
      <Box key="unsupported" tone="warn" data-domain-prevalidation="unsupported">
        <p className="m-0 font-medium">{t("这个域名不能提前签发证书")}</p>
        <p className="m-0">{t("它的 DNS 服务不支持提前签发证书，只能直接切换：把 CNAME 切到 Kumi 后几分钟内签好证书，这期间用 https 打开可能报证书错误。建议在访问少的时候切。")}</p>
        <HelpLink anchor="prevalidation-unsupported" className="w-fit" />
      </Box>,
    );
  if (phase === "ready")
    blocks.push(
      <Box key="ready" tone="ok" className={cn(celebrate && "items-center py-4 text-center")} data-domain-ready={celebrate ? "celebrate" : "ready"}>
        {celebrate && <Sparkles aria-hidden className="size-6 motion-safe:animate-in motion-safe:zoom-in-50 motion-safe:fade-in-0 motion-safe:duration-panel" />}
        <p className="m-0">{t("现在可以把落地页发布到这个域名了：在落地页的发布页把地址换成这个域名。")}</p>
      </Box>,
    );
  const waitingCname = !unsupported && view.validation !== "txt" && phase === "issuing" && !!view.check.detail && view.check.detail.cname !== "ok" && view.check.detail.cname !== "a_record";
  if (waitingCname)
    blocks.push(
      <Box key="cname" tone="warn">
        <p className="m-0">{t("所有权已证明，证书要等 CNAME 指向 Kumi 才能签发：照下面的 CNAME 改好 DNS。")}</p>
        {view.check.detail?.cname === "wrong_target" && <HelpLink anchor="cname-wrong-target" className="w-fit" />}
      </Box>,
    );
  else if (phase === "issuing")
    blocks.push(
      <Box key="issuing" tone="info">
        <p className="m-0">{t("证书签发中，通常几分钟。期间用 https 打开可能报证书错误，属于正常现象。")}</p>
      </Box>,
    );
  if (phase === "failed" || phase === "expired")
    blocks.push(
      <Box key="failed" tone="err">
        <p className="m-0 font-medium">{phase === "expired" ? t("证书已过期") : t("证书签发失败")}</p>
        <p className="m-0">{phase === "expired" ? t("页面暂时打不开。确认 CNAME 仍指向 Kumi 后点「重新签发」。") : t("验证请求没能到达这个域名：CNAME 可能开着 DNS 后台的「代理 / 加速」。改成「仅 DNS」后重新签发。")}</p>
        <div className="flex flex-wrap items-center gap-3 empty:hidden">
          {reissueBtn}
          <HelpLink anchor={phase === "expired" ? "cert-expired" : "cert-failed"} />
        </div>
      </Box>,
    );
  // 曾连上的域名 DNS 被改走（CNAME 不再指向 Kumi）：改回来就自动恢复，不用重新签发
  if (view.status === "attention" && view.nextAction === "fix_dns")
    blocks.push(
      <Box key="fix-dns" tone="err">
        <p className="m-0">{t("CNAME 不再指向 Kumi，页面暂时打不开：照下面的 CNAME 改回来，Kumi 会自动恢复，不用重新签发。")}</p>
        <HelpLink anchor="cname-wrong-target" className="w-fit" />
      </Box>,
    );
  if (phase === "caa")
    blocks.push(
      <Box key="caa" tone="err">
        <p className="m-0 font-medium">{t("DNS 里的 CAA 记录不允许签发证书")}</p>
        <p className="m-0">{t("在 {host}（或它的上级域名，CAA 记录在哪一级就加在哪一级）上再加下面的 CAA 记录，保留原有的，然后点「重新签发」：", { host: view.host })}</p>
        <div className="flex flex-col gap-1 rounded-xs bg-surface px-2 py-1.5 text-ink">
          {CAA_VALUES.map((v) => (
            <span key={v} className="flex items-center gap-2">
              <span className="w-10 shrink-0 text-caption text-ink-3">CAA</span>
              <CopyCell display={v} copy={v} title={v} label={t("复制 CAA 记录值")} />
            </span>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-3 empty:hidden">
          {view.status === "attention" && reissueBtn}
          <HelpLink anchor="caa-blocked" />
        </div>
      </Box>,
    );
  if (phase === "blocked")
    blocks.push(
      <Box key="blocked" tone="err">
        <p className="m-0">{t("这个域名被停用了，重新签发也没用：请联系 Kumi 支持")}</p>
        <HelpLink anchor="hostname-blocked" className="w-fit" />
      </Box>,
    );
  if (view.check.code === "HOSTNAME_TAKEN_KUMI")
    blocks.push(
      <Box key="taken" tone="err">
        <p className="m-0 font-medium">{t("{host} 已经被另一个 Kumi 工作空间验证并使用", { host })}</p>
        <p className="m-0">{t("谁先在 DNS 里证明所有权，主机名就归谁。如果这是你的域名，请让对方先删除；或者改用别的子域名。")}</p>
        <HelpLink anchor="hostname-taken" className="w-fit" />
      </Box>,
    );
  if (view.check.code === "HOSTNAME_TAKEN_EXTERNAL")
    blocks.push(
      <Box key="taken-external" tone="err">
        <p className="m-0 font-medium">{t("{host} 正在别的平台上使用", { host })}</p>
        <p className="m-0">{t("CNAME 已经指向 Kumi，但这个域名还接在别的平台上（例如 Ptengine 落地页），同一个域名同时只能在一个地方生效。先在原平台删除这个域名，Kumi 会自动接着签发证书。")}</p>
        <HelpLink anchor="hostname-taken-external" className="w-fit" />
      </Box>,
    );
  if (view.check.code === "HOSTNAME_REJECTED")
    blocks.push(
      <Box key="rejected" tone="err">
        <p className="m-0">{t("这个域名不能接入（格式或配额不被接受）：换一个子域名再试；仍不行请联系 Kumi 支持。")}</p>
        <HelpLink anchor="hostname-rejected" className="w-fit" />
      </Box>,
    );
  if (view.check.code === "CF_UNAVAILABLE")
    blocks.push(
      <Box key="busy" tone="warn">
        <p className="m-0">{t("暂时没能完成检测（服务繁忙），Kumi 会自动重试，状态不变。")}</p>
      </Box>,
    );
  if (view.status === "expired")
    blocks.push(
      <Box key="expired" tone="warn">
        <p className="m-0">{t("7 天内没完成验证，Kumi 已停止检测并释放这个域名。重新开始后照下面的记录改好 DNS，计时重新算。")}</p>
        {canEdit && (
          <div>
            <Button size="sm" onClick={() => void actions.restart()} disabled={!!actions.busy} data-domain-restart>
              {actions.busy === "restart" ? t("正在重新开始…") : t("domain::重新开始")}
            </Button>
          </div>
        )}
      </Box>,
    );
  return <>{blocks}</>;
}

/** 宽的时候四列（类型 / 主机记录 / 记录值 / 检测），窄的时候（对话里的卡片、窄屏）每条记录竖着排、格子前写名字 */
// 主机记录比记录值宽一点：预验证的 _cf-custom-hostname.www 这类名字只在「.」处断行，记录值（随机串）可以任意断
// 类型列放得下用途小字（日文「ホスト名の確認」等不折行）
const COLS_CHECK = "@min-[34rem]/records:grid-cols-[6rem_minmax(0,1.35fr)_minmax(0,1.05fr)_6.5rem]";
const COLS = "@min-[34rem]/records:grid-cols-[6rem_minmax(0,1.4fr)_minmax(0,1.1fr)]";

/**
 * 要加的 DNS 记录表格（每格可复制、悬停看完整名）+ 逐条检测结果。资产库接入指引、域名详情、发布页、对话里添加域名的确认卡与结果卡共用：
 * 给 view 时带「检测」一列，预验证还没给出的记录显示占位（「验证所有权后给出」/「生成中」）；只给 records（还没添加，确认卡上）时没有。
 * 预验证的 CNAME 标「证书签好后再切」，证书签好（cert_ready）时这一行高亮。复制按钮的读屏名称带记录类型（「复制 TXT 主机记录」）。
 */
export function RecordsTable({ view, records }: { view?: DomainView; records?: DnsRecord[] }) {
  const rows = copyCells(view?.records ?? records ?? []);
  const checks = view ? recordChecks(view) : null;
  const pending = view ? pendingRows(view) : [];
  const cols = checks ? COLS_CHECK : COLS;
  const switchNow = view?.status === "cert_ready";
  // 占位行插在 CNAME 之前（与服务端给出后的顺序一致）
  const cnameAt = rows.findIndex((r) => r.purpose === "cname");
  const items: ({ kind: "row"; row: (typeof rows)[number] } | { kind: "pending"; row: (typeof pending)[number] })[] = rows.map((row) => ({ kind: "row" as const, row }));
  items.splice(cnameAt < 0 ? items.length : cnameAt, 0, ...pending.map((row) => ({ kind: "pending" as const, row })));
  return (
    <div className="@container/records min-w-0">
      <div role="table" aria-label={t("要加的 DNS 记录")} className="overflow-hidden rounded-md border border-border-soft" data-domain-records>
        <div role="row" className={cn("hidden gap-3 border-b border-divider bg-surface-2 px-3 py-1.5 text-caption text-ink-3", "@min-[34rem]/records:grid", cols)}>
          <span role="columnheader">{t("类型")}</span>
          <span role="columnheader">{t("主机记录")}</span>
          <span role="columnheader">{t("记录值")}</span>
          {checks && <span role="columnheader">{t("检测")}</span>}
        </div>
        {items.map((it) => {
          if (it.kind === "pending")
            return (
              <div role="row" key={`pending-${it.row.purpose}`} className="border-b border-divider px-3 py-2.5 last:border-b-0" data-record="TXT" data-record-purpose={it.row.purpose} data-record-pending={it.row.waiting ? "ownership" : "generating"}>
                <div className={cn("grid grid-cols-1 items-start gap-1.5", "@min-[34rem]/records:gap-3", cols)}>
                  <span role="cell" className={cn("flex items-baseline gap-2", "@min-[34rem]/records:flex-col @min-[34rem]/records:gap-0")}>
                    <span className="text-ui font-medium text-ink-3">TXT</span>
                    <span className="text-micro text-ink-3">{it.row.purposeLabel}</span>
                  </span>
                  <span role="cell" className="flex min-w-0 items-center gap-1.5 text-caption text-ink-3 @min-[34rem]/records:col-span-3">
                    {!it.row.waiting && <Spinner className="size-3" label={it.row.label} />}
                    {it.row.label}
                  </span>
                </div>
              </div>
            );
          const r = it.row;
          const check = checks?.[r.purpose] ?? null;
          const highlight = switchNow && r.purpose === "cname";
          return (
            <div role="row" key={`${r.purpose}-${r.host.copy}`} className={cn("border-b border-divider px-3 py-2.5 last:border-b-0", highlight && "bg-info-bg")} data-record={r.type} data-record-purpose={r.purpose}>
              <div className={cn("grid grid-cols-1 items-start gap-1.5", "@min-[34rem]/records:gap-3", cols)}>
                <span role="cell" className={cn("flex items-baseline gap-2", "@min-[34rem]/records:flex-col @min-[34rem]/records:gap-0")}>
                  <span className="text-ui font-medium text-ink">{r.type}</span>
                  <span className="text-micro text-ink-3">{r.purposeLabel}</span>
                  {/* 只给记录（确认卡）时没有「检测」一列：预验证的 CNAME 在这里写明「证书签好后再切」 */}
                  {!checks && r.afterCert && <span className="text-micro text-warn-fg" data-record-after-cert>{t("证书签好后再切")}</span>}
                </span>
                <span role="cell" className="flex min-w-0 flex-col gap-0.5">
                  <span className={cn("text-micro text-ink-3", "@min-[34rem]/records:hidden")}>{t("主机记录")}</span>
                  <CopyCell {...r.host} host label={t("复制 {type} {label}", { type: r.type, label: t("主机记录") })} />
                </span>
                <span role="cell" className="flex min-w-0 flex-col gap-0.5">
                  <span className={cn("text-micro text-ink-3", "@min-[34rem]/records:hidden")}>{t("记录值")}</span>
                  {/* CNAME 的值是主机名：同主机记录只在「.」处断行 */}
                  <CopyCell {...r.value} host={r.type === "CNAME"} label={t("复制 {type} {label}", { type: r.type, label: t("记录值") })} />
                </span>
                {check && (
                  <span role="cell" className="min-w-0" aria-live="polite">
                    <CheckText check={check} />
                  </span>
                )}
              </div>
              {/* 检测结果的说明（实际指向、怎么改）占整行，长主机名不挤在窄列里 */}
              {check?.note && <p className={cn("m-0 mt-1.5 text-caption [overflow-wrap:anywhere]", "@min-[34rem]/records:pl-[6.75rem]", check.tone === "err" ? "text-err-fg" : check.tone === "warn" ? "text-warn-fg" : check.tone === "info" ? "text-info-fg" : "text-ink-3")}>{check.note}</p>}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** 三条提示 + 根域名 + 正在用的域名怎么切（预验证时不停机，否则建议先用新的子域名） */
function Tips({ view }: { view: DomainView }) {
  const full = view.records.find((r) => r.purpose === "cname")?.name ?? view.host;
  const txt = view.validation === "txt";
  return (
    <ul className="m-0 flex list-disc flex-col gap-1 pl-5 text-caption text-ink-2">
      <li>{t("DNS 后台有「代理 / 加速」开关（例如橙色云朵）的，把这条 CNAME 设成「仅 DNS」。")}</li>
      <li>{t("不要再套别的 CDN 或代理，否则证书签不下来。")}</li>
      <li>{t("主机记录只填前缀；有的服务商要填完整名 {name}（悬停可看）。", { name: full })}</li>
      {view.isApex && <li>{t("这是根域名：DNS 服务商要支持 CNAME 拉平或 ALIAS 记录（多数支持）；不确定的话用子域名（例如 lp.{host}）更省事。", { host: view.host })}</li>}
      {txt ? (
        <li>{t("TXT 记录不影响现在的网站；CNAME 等 Kumi 通知证书签好之后再切。")}</li>
      ) : view.check.code === "PREVALIDATION_UNSUPPORTED" ? null : (
        <li>{t("这个域名现在正在用的话，切换 CNAME 后几分钟内用 https 打开可能报证书错误；建议用新的子域名先接入，再开始投放。")}</li>
      )}
    </ul>
  );
}

/** Ptengine 采集登记（设计 §2.3；CP-2：只说档案设置里看到了 / 还没看到）。指引与 Task 8 详情共用 */
export function PtengineRegPanel({ view, actions }: { view: DomainView; actions: GuideActions }) {
  if (!view.profile) return null;
  const p = view.ptengine;
  const name = view.profile.name ?? t("看不到的档案");
  const domain = view.ptengineRegDomain ?? view.host;
  if (p.profileStatus === "reconnect")
    return (
      <Box tone="warn">
        <p className="m-0">{t("档案「{name}」需要重新连接：Ptengine 登记与重新检查暂停，页面上的追踪代码照常生效。", { name })}</p>
        <div>
          <Button size="sm" variant="secondary" asChild>
            <a href={toHash({ name: "asset", assetId: view.profile.id })}>{t("打开档案")}</a>
          </Button>
        </div>
      </Box>
    );
  // Kumi 登记进去的（ptengineRegisteredAt）与本来就覆盖的分开说
  if (view.ptengineReg === "covered" && view.ptengineRegisteredAt != null)
    return (
      <p className="m-0 flex items-center gap-2 text-caption text-ink-2" data-ptengine-reg="registered">
        <Dot tone="ok" />
        {t("已把 {domain} 登记进档案「{name}」的采集范围", { domain, name })}
      </p>
    );
  if (view.ptengineReg === "covered")
    return (
      <p className="m-0 flex items-center gap-2 text-caption text-ink-2" data-ptengine-reg="covered">
        <Dot tone="ok" />
        {t("Ptengine 档案设置里看到了 {domain}，不需要在 Ptengine 里改什么", { domain })}
      </p>
    );
  if (view.ptengineReg !== "needs_action" && view.ptengineReg !== "failed") return null;
  return (
    <Box tone={view.ptengineReg === "failed" ? "err" : "warn"} data-ptengine-reg={view.ptengineReg}>
      <p className="m-0 font-medium">{view.ptengineReg === "failed" ? t("没能把 {domain} 登记进档案「{name}」的采集范围", { domain, name }) : t("还需要你在 Ptengine 档案设置里添加 {domain}", { domain })}</p>
      <p className="m-0">{t("不加的话这个域名上的页面不会被 Ptengine 采集；域名本身照常可用。加好后通常 {n} 分钟内生效。", { n: p.delayMinutes })}</p>
      <div className="flex flex-wrap items-center gap-2">
        {p.canRegister && (
          <Button size="sm" onClick={() => void actions.register()} disabled={!!actions.busy}>
            {actions.busy === "register" ? t("正在登记…") : view.ptengineReg === "failed" ? t("重试登记") : t("登记")}
          </Button>
        )}
        {p.settingsUrl && (
          <Button size="sm" variant="secondary" asChild>
            <a href={p.settingsUrl} target="_blank" rel="noreferrer">
              {t("打开 Ptengine 档案设置")}
              <ExternalLink aria-hidden />
            </a>
          </Button>
        )}
        <Button size="sm" variant="secondary" onClick={() => void actions.recheckPtengine()} disabled={!!actions.busy} data-ptengine-recheck>
          {actions.busy === "recheck" ? t("正在检查…") : t("我已添加，重新检查")}
        </Button>
      </div>
      {actions.recheck && (
        <p role="status" className="m-0">
          {actions.recheck.message}
        </p>
      )}
    </Box>
  );
}

/** 指引的标题（按状态；CNAME 还没指向 Kumi 时说要做的事，需要处理时说原因） */
export function guideTitle(view: DomainView): string {
  const host = displayHost(view.host, view.unicode).primary;
  if (view.status === "active") return t("{host} 已连接", { host });
  if (view.status === "cert_ready") return t("证书已签好：切换 CNAME");
  if (view.status === "issuing" && view.check.code === "PREVALIDATION_UNSUPPORTED") return t("把 CNAME 指向 Kumi");
  if (view.status === "issuing" && view.validation === "txt" && view.check.code !== "CAA_BLOCKED") return t("再加新给出的 TXT 记录");
  if (view.status === "issuing") return view.check.detail && view.check.detail.cname !== "ok" && view.check.detail.cname !== "a_record" ? t("把 CNAME 指向 Kumi") : t("证书签发中");
  if (view.status === "expired") return t("已过期");
  if (view.status === "attention") return statusCopy(statusInputOf(view)).reason ?? t("需要处理");
  return view.validation === "txt" ? t("先在 DNS 里加一条 TXT 记录") : t("在 DNS 里加两条记录");
}

/**
 * 接入指引的正文（添加对话框原地展开、行菜单「查看接入指引」、Task 8 域名详情共用）：
 * 进度、两条记录（每格可复制）与逐条检测结果、三条提示、证书 / 冲突 / 过期状态块、Ptengine 采集登记。
 */
export function SetupGuideBody({ view, actions, celebrate = false, onDone, tips = true }: { view: DomainView; actions: GuideActions; celebrate?: boolean; onDone?: () => void; /** 对话里的结果卡收起三条提示（详情里看全） */ tips?: boolean }) {
  const active = view.status === "active";
  return (
    <div className="flex flex-col gap-3" data-setup-guide={view.status}>
      {!active && view.status !== "expired" && <Steps view={view} />}
      <StateBlocks view={view} actions={actions} celebrate={celebrate} />
      {active ? (
        <details className="group text-caption text-ink-3">
          <summary className="relative hit-area w-fit cursor-pointer rounded-xs text-ink-2 outline-none focus-visible:shadow-focus">{t("查看 DNS 记录")}</summary>
          <div className="mt-2">
            <RecordsTable view={view} />
          </div>
        </details>
      ) : (
        <>
          <RecordsTable view={view} />
          {tips && <Tips view={view} />}
        </>
      )}
      <PtengineRegPanel view={view} actions={actions} />
    </div>
  );
}

/** 底栏左侧：最近检测时间 + 自动检测说明（人可以直接关掉） */
export function GuideFooterNote({ view }: { view: DomainView }) {
  if (view.status === "active" || view.status === "expired") return null;
  return (
    <span className="min-w-0 text-caption text-ink-3" data-guide-note>
      {view.check.at ? (
        <>
          <span title={formatFullTime(view.check.at)}>{t("最近检测 {time}", { time: formatTime(view.check.at) })}</span>
          {" · "}
        </>
      ) : null}
      {t("Kumi 会自动检测，好了会通知你")}
    </span>
  );
}

/** 「立即检测」：10 秒冷却时写明还要几秒（不是报错）；已连接 / 已过期不显示 */
export function CheckNowButton({ view, actions, variant }: { view: DomainView; actions: GuideActions; variant?: "primary" | "secondary" }) {
  if (view.status === "active" || view.status === "expired") return null;
  // 证书签发失败 / 过期 / CAA 挡住时，主要动作是指引里的「重新签发」，立即检测降为次要
  const phase = certPhase(view);
  variant ??= phase === "failed" || phase === "expired" || phase === "caa" ? "secondary" : "primary";
  return (
    <Button variant={variant} onClick={() => void actions.check()} disabled={!!actions.busy || actions.cooldown > 0} data-domain-check>
      {actions.busy === "check" ? (
        <>
          <Spinner className="size-3.5" label={t("正在检测…")} />
          {t("正在检测…")}
        </>
      ) : actions.cooldown > 0 ? (
        t("立即检测（{n} 秒后可再点）", { n: actions.cooldown })
      ) : view.status === "cert_ready" ? (
        t("已切换，立即检测")
      ) : (
        t("立即检测")
      )}
    </Button>
  );
}

/** 指引打开期间还在接入时定时刷新（后台检测的结果自动出现） */
export function useGuidePolling(view: DomainView | null, onView: (v: DomainView) => void) {
  const live = useRef(onView);
  live.current = onView;
  const id = view?.id;
  const pending = !!view && isConnecting(view.status);
  useEffect(() => {
    if (!id || !pending) return;
    const refresh = () => void getDomain(id).then((v) => live.current(v), () => undefined);
    const timer = setInterval(() => document.visibilityState !== "hidden" && refresh(), GUIDE_POLL_MS);
    // 切回这个标签页时马上刷新一次
    const onVisible = () => document.visibilityState === "visible" && refresh();
    document.addEventListener("visibilitychange", onVisible);
    return () => (clearInterval(timer), document.removeEventListener("visibilitychange", onVisible));
  }, [id, pending]);
}

/** 第一次进「已连接」时撒花（只一次）：指引打开期间状态变成 active，或打开时就是第一次看到 */
export function useCelebration(view: DomainView | null): boolean {
  const [celebrate, setCelebrate] = useState(false);
  const id = view?.id;
  const active = view?.status === "active";
  useEffect(() => {
    if (id && active && firstCelebration(id)) setCelebrate(true);
  }, [id, active]);
  return celebrate;
}

/** 指引的标题行：标题 + 状态（一行）+ 主机名与档案 */
export function GuideHeader({ view, lead }: { view: DomainView; lead?: string }) {
  const shown = displayHost(view.host, view.unicode);
  const copy = statusCopy(statusInputOf(view));
  const title = guideTitle(view);
  return (
    <DialogHeader>
      <DialogTitle className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span>{title}</span>
        {/* 状态（点 + 名字）：与标题重复时不再写 */}
        {view.status !== "active" && view.status !== "expired" && copy.label !== title && (
          <span className="flex items-center gap-1.5 font-sans text-caption font-normal text-ink-2">
            <Dot tone={copy.tone} />
            {copy.label}
          </span>
        )}
      </DialogTitle>
      <DialogDescription>
        <span className="[overflow-wrap:anywhere] text-ink-2" data-user-content>
          {shown.primary}
        </span>
        {shown.secondary && <span className="[overflow-wrap:anywhere]"> ({shown.secondary})</span>}
        {" · "}
        {view.profile ? t("计入档案「{name}」", { name: view.profile.name ?? t("看不到的档案") }) : t("没有归属档案")}
        {lead && <span className="mt-1 block">{lead}</span>}
      </DialogDescription>
    </DialogHeader>
  );
}

/** 标题下的引导（等待 DNS 时）：一般一次加好两条；预验证先只加 TXT，CNAME 等证书签好 */
export function guideLead(view: DomainView): string | undefined {
  if (view.status !== "dns_pending") return undefined;
  return view.validation === "txt" ? t("登录你的域名服务商（买域名或管理 DNS 的地方），先加 TXT 记录；CNAME 现在先别改。") : t("登录你的域名服务商（买域名或管理 DNS 的地方），一次加好这两条。");
}

/**
 * 接入指引对话框（资产库行菜单「查看接入指引」、状态链接）：打开时取最新详情，接入中每 15 秒刷新；
 * 「立即检测」「稍后再说」——Kumi 会自动检测，好了会通知，用户可以直接关。
 */
export function SetupGuideDialog({ domainId, onClose, onChanged }: { domainId: string; onClose: () => void; onChanged?: (v: DomainView) => void }) {
  const [view, setView] = useState<DomainView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const changed = useRef(onChanged);
  changed.current = onChanged;
  // 只有状态真的变了才让外面重取列表（打开时那一次、轮询本身都不算）
  const last = useRef<DomainView | null>(null);
  const update = useCallback((v: DomainView) => {
    const prev = last.current;
    last.current = v;
    setView(v);
    if (prev && viewChanged(prev, v)) changed.current?.(v);
  }, []);
  const load = useCallback(() => {
    setError(null);
    getDomain(domainId).then(update, (e) => setError((e as Error).message));
  }, [domainId, update]);
  useEffect(load, [load]);
  const actions = useGuideActions(view, update);
  useGuidePolling(view, update);
  const celebrate = useCelebration(view);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent size="xl" className="top-[8vh] translate-y-0" data-setup-guide-dialog aria-busy={!view || undefined}>
        {view ? (
          <>
            <GuideHeader view={view} lead={guideLead(view)} />
            <DialogBody>
              <SetupGuideBody view={view} actions={actions} celebrate={celebrate} onDone={onClose} />
            </DialogBody>
            <DialogFooter start={<GuideFooterNote view={view} />}>
              <Button variant="secondary" onClick={onClose}>
                {view.status === "active" || view.status === "expired" ? t("关闭") : t("稍后再说")}
              </Button>
              <CheckNowButton view={view} actions={actions} />
            </DialogFooter>
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>{t("接入指引")}</DialogTitle>
              <DialogDescription>{error ? t("加载失败：{error}", { error }) : t("正在加载…")}</DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="secondary" onClick={onClose}>
                {t("关闭")}
              </Button>
              {error && <Button onClick={load}>{t("重试")}</Button>}
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
