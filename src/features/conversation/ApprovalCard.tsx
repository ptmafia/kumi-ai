import { Fragment, useId, useRef, useState, type ReactNode } from "react";
import { readableKey } from "../../../shared/human-text.ts";
import { AlertTriangle, ChevronDown, ChevronRight, MessageSquareReply, Pencil, Plus } from "lucide-react";
import { PreviewPanel } from "../cards/PreviewPanel";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { formatJson } from "@/components/JsonView";
import { StatusPill } from "@/components/StatusPill";
import { formatTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { splitForwardedName } from "./labels";
import type { PendingApproval } from "./types";
import type { ApprovalCode, ApprovalSummary } from "./approvalSummary";
import { nameIn, tidyName } from "./nameInText";
import { t } from "@/lib/i18n";

export function splitApprovalName(name: string): { source: string | null; name: string } {
  const f = splitForwardedName(name);
  return f ? { source: f.agent, name: f.name } : { source: null, name };
}

/**
 * 审批来自哪个 Agent（I1）：用数据判断，不从名字里猜。approval_required.agentId 就是实际执行这个工具的
 * Agent（server/engine/approval.ts）；子 Agent 的审批转发到顶层运行时，名字会加上「子 Agent 名 · 」前缀。
 * - agentId 是本会话的 Agent：顶层工具，名字原样显示（工具名、MCP 服务名里本来就可能有「 · 」）；
 * - 是别的 Agent：来源就是它的名字，只去掉这一段前缀（子 Agent 名自己含「 · 」也不会拆错）；
 * - 找不到这个 Agent（例如已被删除）：才退回按名字拆。
 */
export function approvalOrigin(
  a: Pick<PendingApproval, "agentId" | "name" | "subtask">,
  sessionAgentId: string,
  agentName: (id: string) => string | undefined,
): { source: string | null; label: string } {
  // 临时子任务的确认：执行的还是 Kumi 自己（agentId 相同），来源是子任务标题
  if (a.subtask) {
    const prefix = `${a.subtask} · `;
    return { source: a.subtask, label: a.name.startsWith(prefix) ? a.name.slice(prefix.length) : a.name };
  }
  if (a.agentId === sessionAgentId) return { source: null, label: a.name };
  const source = a.agentId ? agentName(a.agentId) : undefined;
  if (!source) {
    const s = splitApprovalName(a.name);
    return { source: s.source, label: s.name };
  }
  const prefix = `${source} · `;
  return { source, label: a.name.startsWith(prefix) ? a.name.slice(prefix.length) : a.name };
}

const isPlainObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** 确认卡上「为什么要你确认」的一句（服务端只给代码） */
export function approvalNoticeText(notice: NonNullable<PendingApproval["notice"]>, vars: readonly string[] = []): string {
  if (notice === "skill_env")
    return t("这个技能的脚本将拿到环境变量 {names}，脚本可以访问外网。确认后，这个技能用同一组变量时不再提示。", { names: vars.join(t("、")) });
  if (notice === "web_unlisted_url")
    return t("这次对话读到了网上的内容，现在要打开的网址没有出现在你的消息或搜索结果里。为防止网页里夹带的指令把资料带到外面，打开前请看一眼地址。");
  return notice === "team_memory"
    ? t("这是团队共享的记忆：工作空间里每个人用 Kumi 时都会用到，所以每次改动都要确认。")
    : t("这次对话读到了外部内容（连接的服务、上传的文件或代码执行的结果）。为防止里面夹带的指令悄悄改动记忆，保存前请看一眼内容。");
}

/**
 * 「不，改成…」走哪条路（T 可信与可控，设计 §4.2）：运行还在等这张卡 → run（拒绝 + 修改意见交回这次运行）；
 * 挂起的确认（自动规则准备的动作，有 expiresAt，没有运行在等）→ 能发消息时 message（拒绝 + 替用户说一句），不能时 null（不给这个按钮）
 */
export function reviseMode(a: Pick<PendingApproval, "expiresAt">, canAsk: boolean): "run" | "message" | null {
  if (!a.expiresAt) return "run";
  return canAsk ? "message" : null;
}

/** 「不，改成…」展开后的输入区（可静态渲染测试）：要怎么改？+ 举例占位 + 说明这张不执行；取消 / 让 Kumi 重改（没写字时禁用） */
export function ReviseBox({ answerer, text, busy, onText, onCancel, onSubmit }: { answerer: string; text: string; busy: boolean; onText: (s: string) => void; onCancel: () => void; onSubmit: () => void }) {
  const id = useId();
  const ready = !!text.trim() && !busy;
  return (
    // 和按钮行一样贴在卡片底部（卡片比屏幕高时，写的地方和「让 Kumi 重改」始终看得到）
    <div data-approval-revise-box data-sticky-actions className="sticky bottom-0 -mx-4 -mb-3 flex flex-col gap-1.5 rounded-b-lg border-t border-warn-border bg-warn-surface px-4 pt-2 pb-3 before:pointer-events-none before:absolute before:inset-x-0 before:-top-5 before:h-4 before:bg-gradient-to-t before:from-warn-surface before:to-transparent before:content-['']">
      <label htmlFor={id} className="text-ui font-medium text-ink">
        {t("要怎么改？")}
      </label>
      <Textarea
        id={id}
        rows={2}
        maxLength={500}
        value={text}
        autoFocus
        placeholder={t("说说要改哪里，比如：数字改成 3000、只针对前两个、换到下周一")}
        onChange={(e) => onText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            onCancel();
          } else if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && ready) {
            e.preventDefault();
            onSubmit();
          }
        }}
      />
      <div className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 flex-1 basis-48 text-caption text-ink-3">{tidyName(t("这张不会执行，{name}按你说的重新准备一张", { name: nameIn(answerer) }))}</span>
        <div className="ml-auto flex items-center gap-2">
          <Button variant="secondary" size="sm" disabled={busy} onClick={onCancel}>
            {t("取消")}
          </Button>
          <Button size="sm" disabled={!ready} onClick={onSubmit} data-approval-revise-send>
            {busy && <Spinner label={t("处理中…")} />}
            {tidyName(t("让{name}重改", { name: nameIn(answerer) }))}
          </Button>
        </div>
      </div>
    </div>
  );
}

/** 自定义按钮区（renderDecision）拿到的东西：决定、进行中的是哪个、主按钮该写什么、是否被拦下 */
export type ApprovalDecisionApi = { decide: (approved: boolean) => Promise<void>; busy: null | "allow" | "deny"; allowLabel: string; blocked: boolean };

function timeoutText(seconds: number) {
  return seconds < 120 ? t("{n} 秒内未处理将自动拒绝", { n: seconds }) : t("{n} 分钟内未处理将自动拒绝", { n: Math.round(seconds / 60) });
}

/**
 * 过期的确认卡（调研 ③「确认卡不静默超时」）：等到时限没人点，服务端发 approval_decided（expired）。原位置换成一行说明——
 * 这一步没有执行、内容还没保存（不显示成通过），给「重新发起」（替用户发一句，Kumi 用同样的内容再提交一次，出新的确认卡）。
 */
export function ExpiredApprovalCard({ label, onResubmit }: { label: string; onResubmit?: () => void }) {
  return (
    <div data-approval-expired role="status" className="flex max-w-2xl flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-warn-border bg-warn-surface px-3 py-2.5">
      <AlertTriangle aria-hidden className="size-4 shrink-0 text-warn-fg" />
      <p className="m-0 min-w-48 flex-1 text-ui text-ink">
        {t("确认已过期：「{name}」没有执行，内容还没保存", { name: label })}
      </p>
      {onResubmit && (
        <Button size="sm" variant="secondary" className="ml-auto" onClick={onResubmit} data-approval-resubmit>
          {t("重新发起")}
        </Button>
      )}
    </div>
  );
}

/**
 * 审批卡（spec §7.4）：参数键值表 / 原始 JSON 切换，理由默认收起，标明子 Agent 来源；retry_after_interrupt 是结果未知的重试确认。
 * source / label 由调用方用 approvalOrigin 算好传进来（I1）：卡片自己不从名字里猜来源。
 */
export function ApprovalCard({
  approval,
  source,
  label: rawName,
  summary: given,
  timeoutSeconds,
  canEdit,
  waitingFor = null,
  canAutoApprove = true,
  autoApproveNote,
  answerer = "Kumi",
  onDecide,
  renderDecision,
  footer,
  canRevise = true,
}: {
  approval: PendingApproval;
  /** 子 Agent 转发来的审批：子 Agent 的名字；本会话 Agent 自己的调用为 null */
  source: string | null;
  /** 标题里的工具名（已去掉子 Agent 前缀） */
  label: string;
  /** 内置工具 / 系统集成动作的人话摘要（approvalSummary.ts）；有它时原始参数折叠进「查看详情」 */
  summary?: ApprovalSummary | null;
  timeoutSeconds: number;
  canEdit: boolean;
  /** 这一步只有发起人能确认、我不是他：他的名字（不给按钮，写「等待 <名字> 确认」） */
  waitingFor?: string | null;
  /** 「以后自动允许」会改 Agent 的配置：成员不能改配置，不显示（K-23） */
  canAutoApprove?: boolean;
  /** 勾选框旁的范围说明（Kumi 会话：只对你自己的会话生效） */
  autoApproveNote?: string;
  /** 回答者名：理由「会一并告诉 Kumi」（UX 审查 #24） */
  answerer?: string;
  onDecide: (d: { approved: boolean; reason: string; alwaysAllow: boolean; buildScope?: boolean; args?: Record<string, unknown>; revise?: boolean }) => Promise<void>;
  /** 能不能「不，改成…」（挂起的确认又不能发消息时 false；见 reviseMode）。默认能 */
  canRevise?: boolean;
  /**
   * 可选：换掉右下角的「拒绝 / 允许」按钮（在 Kumi 里确认页的高风险两步、MCP Apps 确认卡）。不传时外观与行为不变。
   * 理由、修改、过期说明仍由卡片自己画。
   */
  renderDecision?: (api: ApprovalDecisionApi) => ReactNode;
  /** 可选：换掉整块处理区（理由、选项与按钮），例如确认卡上没有确认权限时只给「在 Kumi 里确认」。不传时不变 */
  footer?: ReactNode;
}) {
  // 认不出的工具（MCP、自定义工具，稳定性反馈 I10）：标题是人话（标识符转成可读文字），参数收进「查看详情」，不默认摊开原始参数
  const name = readableKey(rawName);
  const summary: ApprovalSummary | null = given ?? { title: name, facts: [], code: [] };
  const retry = approval.reason === "retry_after_interrupt";
  // 在等别人确认（只有运行发起人能确认）：标题不写「需要你确认」
  const title = retry ? t("上次执行结果未知，确认再执行一次？") : waitingFor ? t("需要 {who} 确认：{name}", { who: waitingFor, name }) : t("需要你确认：{name}", { name });
  const [raw, setRaw] = useState(false);
  const [details, setDetails] = useState(false);
  const [reasonOpen, setReasonOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [always, setAlways] = useState(false);
  // 应用搭建里的构建操作（走查 s4b）：默认勾上「这次搭建里不再询问构建命令」，一次确认管到这次搭建结束
  const buildOffer = approval.buildScope === "app" && !retry;
  const [buildAll, setBuildAll] = useState(true);
  const [busy, setBusy] = useState<null | "allow" | "deny">(null);
  // 「不，改成…」（T 可信与可控）：打开后别的选择收起；换了按钮区的确认页（外部 AI 的写操作）不给，照旧用理由框
  const reviseOffered = canRevise && !renderDecision && !retry;
  const [revising, setRevising] = useState(false);
  const [reviseText, setReviseText] = useState("");
  const reviseButton = useRef<HTMLButtonElement | null>(null);
  const closeRevise = () => {
    setRevising(false);
    requestAnimationFrame(() => reviseButton.current?.focus());
  };
  const sendRevise = async () => {
    const text = reviseText.trim();
    if (!text) return;
    setBusy("deny");
    try {
      await onDecide({ approved: false, reason: text, alwaysAllow: false, revise: true });
    } finally {
      setBusy(null);
    }
  };
  const entries = isPlainObject(approval.args) ? Object.entries(approval.args) : null;
  // 修改后执行（交互卡片 §3.7.3）：预览声明了可修改的参数时，确认前可以改
  const preview = approval.preview;
  // 有单独的预览面板（发出去的样子）时，摘要只留一句标题；发布应用的预览直接写进摘要，没有面板
  const panel = !!preview && preview.component !== "app_publish" && preview.component !== "ontology_enable_action" && preview.component !== "integration_save" && preview.component !== "benchmark_save" && preview.component !== "agent_save" && preview.component !== "external_signals";
  const canModify = !!preview?.editable.length && !retry && canEdit;
  // 预览面板里直接改参数（学一下的勾选框）：一直可改，不出「直接改」开关
  const inline = canModify && !!summary?.inlineEdit;
  const [editing, setEditing] = useState(false);
  const original = isPlainObject(approval.args) ? approval.args : {};
  const [edited, setEdited] = useState<Record<string, unknown>>(original);
  const changed = canModify && JSON.stringify(edited) !== JSON.stringify(original);
  // 摘要框：标题和卡片标题一样时不再重复（本体动作「本体动作 · 改预算」）；有预览面板时事实与代码已在面板里，框里什么都不剩就不画
  const summaryTitle = !!summary && summary.title !== name;
  const summaryBox = !!summary && (summaryTitle || (!panel && (summary.facts.length > 0 || summary.code.length > 0)));

  const dynamic = summary?.confirmFor && !retry ? summary.confirmFor(edited) : undefined;
  const allowLabel = retry ? t("确认再执行一次") : dynamic ? dynamic : dynamic === null && summary?.confirmEmpty ? summary.confirmEmpty : changed ? (summary?.confirmEdited ?? t("修改后执行")) : buildOffer && buildAll ? t("允许构建命令") : (summary?.confirm ?? t("允许执行"));
  // 主按钮随参数变、现在不能确认（学一下一条都没勾）：和 blocked 一样禁用并写原因
  const blockedNow = summary?.blocked ?? (dynamic === null ? (summary?.blockedFor ?? "") : undefined);
  const decide = async (approved: boolean) => {
    setBusy(approved ? "allow" : "deny");
    try {
      await onDecide({
        approved,
        reason: reason.trim(),
        alwaysAllow: approved && always && !buildOffer && !retry && !!approval.tool && !changed,
        ...(approved && changed ? { args: edited } : {}),
        ...(approved && buildOffer && buildAll && !changed ? { buildScope: true } : {}),
      });
    } finally {
      setBusy(null);
    }
  };

  const paramsView = (
      <div className="rounded-md border border-warn-border bg-surface">
        <div className="flex items-center border-b border-divider py-0.5 pr-1 pl-2.5 text-caption text-ink-3">
          <span>{t("参数")}</span>
          {entries && (
            <Button variant="ghost" size="sm" className="ml-auto" onClick={() => setRaw(!raw)}>
              {raw ? t("键值视图") : t("原始 JSON")}
            </Button>
          )}
        </div>
        {raw || !entries ? (
          <pre className="m-0 max-h-60 overflow-auto px-2.5 py-2 font-mono text-caption break-all whitespace-pre-wrap text-ink-2">{formatJson(approval.args)}</pre>
        ) : (
          <dl className="m-0 grid grid-cols-[minmax(80px,max-content)_1fr] gap-x-3 gap-y-1 px-2.5 py-2 text-caption">
            {entries.map(([k, v]) => (
              <Fragment key={k}>
                <dt className="font-mono text-ink-3">{k}</dt>
                <dd className="m-0 break-all text-ink">{typeof v === "string" ? v : JSON.stringify(v)}</dd>
              </Fragment>
            ))}
          </dl>
        )}
      </div>
  );

  return (
    <section
      aria-label={title}
      data-approval={approval.actionId}
      className={cn("@container/approval flex flex-col gap-2.5 rounded-lg border px-4 py-3", retry ? "border-err-border bg-err-surface" : "border-warn-border bg-warn-surface")}
    >
      <header className="flex flex-wrap items-center gap-2">
        <span className={cn("inline-flex size-5 items-center justify-center rounded-full", retry ? "bg-err-bg text-err-fg" : "bg-warn-bg text-warn-fg")}>
          <AlertTriangle className="size-3" />
        </span>
        <h3 className="m-0 text-ui font-semibold text-ink">{title}</h3>
        {source && (
          <StatusPill tone="warn" icon={null}>
            {approval.subtask ? t("来自子任务 · {source}", { source }) : t("来自子 Agent · {source}", { source })}
          </StatusPill>
        )}
      </header>
      {retry && (
        <>
          <Alert variant="destructive">
            <AlertTriangle />
            <AlertDescription>
              {approval.interruptedAt
                ? t("上次执行结果未知（服务中断，{time}）：这个工具用同样的参数执行到一半就中断了，可能已经生效。请先核实，确认要再执行一次吗？", { time: formatTime(approval.interruptedAt) })
                : t("上次执行结果未知（服务中断）：这个工具用同样的参数执行到一半就中断了，可能已经生效。请先核实，确认要再执行一次吗？")}
            </AlertDescription>
          </Alert>
          <p className="m-0 text-ui text-ink-2">{name}</p>
        </>
      )}
      {approval.notice && !retry && (
        <p data-approval-notice={approval.notice} className="m-0 text-ui break-words text-ink-2">
          {approvalNoticeText(approval.notice, approval.noticeVars)}
        </p>
      )}
      {summary?.subject && (
        <p data-approval-subject className="m-0 text-ui break-words text-ink-2">
          {summary.subject}
        </p>
      )}
      {/* 要明显提醒的（例如要删除的系统集成动作还在被使用）：警示框，不收进「查看详情」 */}
      {!!summary?.warnings?.length && (
        <Alert variant="destructive" data-approval-warnings>
          <AlertTriangle />
          <AlertDescription>
            <ul className="m-0 flex list-none flex-col gap-1 p-0">
              {summary.warnings.map((w, i) => (
                <li key={i}>{w}</li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      )}
      {preview && <PreviewPanel preview={preview} args={edited} editing={editing || inline} onArgs={canModify ? setEdited : () => {}} />}
      {summary ? (
        <>
          {summaryBox && (
            <div className="flex flex-col gap-1.5 rounded-md border border-warn-border bg-surface px-3 py-2">
              {summaryTitle && <p className="m-0 text-ui break-words text-ink">{summary.title}</p>}
              {/* 有预览时参数已经以「发出去的样子」显示，不再逐条列一遍（原始参数仍在「查看详情」里） */}
              {!panel && summary.facts.length > 0 && (
                <ul className="m-0 flex list-none flex-col gap-0.5 p-0 text-caption break-words text-ink-2">
                  {summary.facts.map((f, i) => (
                    <li key={i}>{f}</li>
                  ))}
                </ul>
              )}
              {!panel && summary.code.map((c, i) => (
                <CodeBlock key={i} code={c} />
              ))}
            </div>
          )}
          <Button variant="ghost" size="sm" className="self-start" aria-expanded={details} onClick={() => setDetails(!details)}>
            {details ? <ChevronDown /> : <ChevronRight />}
            {t("查看详情")}
          </Button>
          {details && paramsView}
        </>
      ) : (
        paramsView
      )}
      {footer !== undefined ? (
        footer
      ) : waitingFor ? (
        <p data-approval-waiting className="m-0 text-caption text-ink-3">
          {t("等待 {name} 确认", { name: waitingFor })}
        </p>
      ) : canEdit ? (
        <>
          {revising ? (
            <ReviseBox answerer={answerer} text={reviseText} busy={busy === "deny"} onText={setReviseText} onCancel={closeRevise} onSubmit={() => void sendRevise()} />
          ) : reviseOffered ? null : reasonOpen ? (
            <Textarea
              rows={2}
              maxLength={500}
              value={reason}
              autoFocus
              aria-label={t("审批理由")}
              placeholder={t("说明允许或拒绝的理由，会一并告诉 {name}", { name: answerer })}
              onChange={(e) => setReason(e.target.value)}
            />
          ) : (
            <Button variant="ghost" size="sm" className="self-start" onClick={() => setReasonOpen(true)}>
              <Plus />
              {t("附上理由（会一并告诉 {name}）", { name: answerer })}
            </Button>
          )}
          {/* 卡片窄（手机、预览分栏旁）：勾选与说明一行，按钮另起一行靠右（UX 审查 #21）；卡片宽时同一行。按卡片宽度（容器查询），不按窗口 */}
          {!revising && <div data-approval-bar data-sticky-actions className="sticky bottom-0 -mx-4 -mb-3 flex flex-col gap-2 rounded-b-lg border-t border-warn-border bg-warn-surface px-4 pt-2 pb-3 before:pointer-events-none before:absolute before:inset-x-0 before:-top-5 before:h-4 before:bg-gradient-to-t before:from-warn-surface before:to-transparent before:content-[''] @[36rem]/approval:flex-row @[36rem]/approval:flex-wrap @[36rem]/approval:items-center">
            <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 @[36rem]/approval:flex-1">
              {canModify && !inline && (
                <Button variant="ghost" size="sm" aria-pressed={editing} onClick={() => setEditing(!editing)} title={t("自己直接改卡上的数，改完点「修改后执行」")}>
                  <Pencil />
                  {editing ? t("收起修改") : t("approval::直接改")}
                </Button>
              )}
              {changed && !inline && (
                <Button variant="ghost" size="sm" onClick={() => setEdited(original)}>
                  {t("撤销修改")}
                </Button>
              )}
              {/* 自动规则准备好的动作（挂起的确认）不给「以后自动允许」：自动执行只能在规则上单独勾选 */}
              {/* 自动规则（ontology_rule）建、改每次都要人确认：不给「以后自动允许」 */}
              {/* 发布本体（ontology_publish）每次都要人确认：也不给 */}
              {/* 团队记忆每次都要确认（免确认名单不放行）：也不给 */}
              {buildOffer && !changed && (
                <label className="flex items-center gap-2 text-caption text-ink-2">
                  <Checkbox checked={buildAll} onCheckedChange={(v) => setBuildAll(!!v)} />
                  {t("这次搭建里不再询问构建命令")}
                  <span className="text-ink-3">· {t("访问外部和发布仍会问")}</span>
                </label>
              )}
              {!buildOffer && approval.tool && !retry && canAutoApprove && !changed && !approval.expiresAt && !approval.notice && !approval.alwaysAsk && preview?.component !== "ontology_rule" && preview?.component !== "ontology_publish" && (
                <label className="flex items-center gap-2 text-caption text-ink-2">
                  <Checkbox checked={always} onCheckedChange={(v) => setAlways(!!v)} />
                  {t("以后自动执行「{name}」", { name })}
                  {autoApproveNote && <span className="text-ink-3">· {autoApproveNote}</span>}
                </label>
              )}
              {blockedNow ? (
                <span data-approval-blocked className="text-caption break-words text-warn-fg @[36rem]/approval:ml-auto">
                  {blockedNow}
                </span>
              ) : (
                <span className="text-caption text-ink-3 @[36rem]/approval:ml-auto">{approval.expiresAt ? t("{time} 前没处理会过期，不执行", { time: formatTime(approval.expiresAt) }) : approval.createdAt && timeoutSeconds ? t("{time} 前没处理会过期，不执行", { time: formatTime(approval.createdAt + timeoutSeconds * 1000) }) : timeoutText(timeoutSeconds)}</span>
              )}
            </div>
            {renderDecision ? (
              renderDecision({ decide, busy, allowLabel, blocked: blockedNow !== undefined && !retry })
            ) : (
              <div className="flex flex-wrap items-center justify-end gap-2">
                <Button variant="secondary" size="sm" disabled={!!busy} onClick={() => void decide(false)}>
                  {busy === "deny" && <Spinner label={t("处理中…")} />}
                  {summary?.deny ?? t("拒绝")}
                </Button>
                {/* 让 Kumi 改（用一句话说怎么改）：自己动手改卡上的数时（修改中）不给，免得两条路一起出现 */}
                {reviseOffered && !editing && (
                  <Button ref={reviseButton} variant="secondary" size="sm" disabled={!!busy} onClick={() => setRevising(true)} data-approval-revise title={tidyName(t("用一句话告诉{name}要怎么改，它重新准备一张", { name: nameIn(answerer) }))}>
                    <MessageSquareReply aria-hidden />
                    {t("不，改成…")}
                  </Button>
                )}
                <Button size="sm" disabled={!!busy || (blockedNow !== undefined && !retry)} onClick={() => void decide(true)} data-approval-allow>
                  {busy === "allow" && <Spinner label={t("处理中…")} />}
                  {allowLabel}
                </Button>
              </div>
            )}
          </div>}
        </>
      ) : (
        <p className="m-0 text-caption text-ink-3">{t("查看者无法处理审批。")}</p>
      )}
    </section>
  );
}

/** 摘要里的命令 / 源码：等宽、可滚动；长的默认折叠成一行「查看内容（N 行）」 */
function CodeBlock({ code }: { code: ApprovalCode }) {
  const [open, setOpen] = useState(!code.collapsed);
  return (
    <div className="flex flex-col gap-1">
      {code.collapsed && (
        <Button variant="ghost" size="sm" className="self-start" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? <ChevronDown /> : <ChevronRight />}
          {code.toggle}
        </Button>
      )}
      {open && (
        // 文字类（Agent 的指令）按正文字体换行，窄屏不横向滚动；命令、源码、修改内容照旧等宽不换行
        <pre aria-label={code.label} className={`m-0 max-h-72 overflow-auto rounded-md border border-divider bg-surface-2 px-2.5 py-2 text-caption text-ink-2 ${code.prose ? "font-sans whitespace-pre-wrap break-words" : "font-mono whitespace-pre"}`}>{code.text}</pre>
      )}
    </div>
  );
}
