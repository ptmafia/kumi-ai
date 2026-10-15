import { memo, useState } from "react";
import { AlertTriangle, Bot, ChevronDown, ChevronRight, CircleAlert, Loader2, Play, RotateCcw, Undo2, Zap } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { INTERRUPTED_TEXT } from "./runState";
import { t } from "@/lib/i18n";
import { isRewrittenServerText, serverText } from "./serverText";
import { MarkdownBody } from "./Messages";
import { SayMsg } from "@/features/ontology/parts";
import type { TextMsg } from "@/features/ontology/readable";

/** 会话里与连接、运行状态相关的提示文案（集中放，后续 i18n 抽取） */
export const NOTICE_TEXT = {
  reconnecting: t("重新连接中…"),
} as const;

/** 事件连接断了、正在自动重连（F1）：一行安静的状态，不是错误 */
export function ReconnectingLine() {
  return (
    <div role="status" className="flex items-center gap-2 text-caption text-ink-3">
      {NOTICE_TEXT.reconnecting}
      <Loader2 aria-hidden className="size-3 animate-spin" />
    </div>
  );
}

export const NoticeLine = memo(function NoticeLine({ tone, text, who }: { tone: "info" | "warn"; text: string; /** 回答者名：运行保护提示的主语 */ who?: string }) {
  if (tone === "info")
    return (
      <div
        role="note"
        className="flex items-center gap-3 text-caption text-ink-3 before:flex-1 before:border-t before:border-dashed before:border-border-strong after:flex-1 after:border-t after:border-dashed after:border-border-strong"
      >
        {serverText(text, who)}
      </div>
    );
  return (
    <div role="note" className="flex items-start gap-2 rounded-md border border-warn-border bg-warn-surface px-3 py-2 text-ui text-warn-fg">
      <AlertTriangle className="mt-0.5 size-4 shrink-0" />
      <span>{serverText(text, who)}</span>
    </div>
  );
});

/** 运行被服务升级 / 重启中断（F8）：说明 + 「继续」（发一句"请继续完成刚才被中断的工作。"，走普通发送） */
export function InterruptedItem({ text, onContinue }: { text: string; onContinue?: () => void }) {
  return (
    <div role="note" className="flex items-center gap-3 rounded-md border border-warn-border bg-warn-surface px-3 py-2 text-ui text-warn-fg">
      <AlertTriangle className="size-4 shrink-0" />
      <span className="min-w-0 flex-1 break-words">{serverText(text)}</span>
      {onContinue && (
        <Button variant="secondary" size="sm" onClick={onContinue}>
          <Play />
          {INTERRUPTED_TEXT.continue}
        </Button>
      )}
    </div>
  );
}

/** 失败说明换成了人话时，原文收在这里（「详情」，默认收起；稳定性反馈：所有失败处原文进详情） */
export function RawDetails({ raw }: { raw: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <button type="button" data-raw-details aria-expanded={open} onClick={() => setOpen(!open)} className="relative hit-area inline-flex items-center gap-0.5 self-start rounded-xs text-caption text-ink-3 outline-none hover:text-ink-2 focus-visible:shadow-focus">
        {open ? <ChevronDown aria-hidden className="size-3.5" /> : <ChevronRight aria-hidden className="size-3.5" />}
        {t("详情")}
      </button>
      {open && <pre className="m-0 max-h-48 overflow-auto rounded-xs bg-surface px-2 py-1.5 font-mono text-caption break-all whitespace-pre-wrap text-ink-2">{raw}</pre>}
    </div>
  );
}

export function RunErrorItem({ message, onRetry, retryLabel = t("重试"), who }: { message: string; onRetry?: () => void; retryLabel?: string; who?: string }) {
  const rewritten = isRewrittenServerText(message);
  return (
    <div role="alert" className="flex items-start gap-3 rounded-md border border-err-border bg-err-surface px-3 py-2 text-ui text-err-fg">
      <CircleAlert className="mt-0.5 size-4 shrink-0" />
      <span className="flex min-w-0 flex-1 flex-col gap-1 break-words">
        <span>{serverText(message, who)}</span>
        {rewritten && <RawDetails raw={message} />}
      </span>
      {onRetry && (
        <Button variant="secondary" size="sm" onClick={onRetry}>
          <RotateCcw />
          {retryLabel}
        </Button>
      )}
    </div>
  );
}

/**
 * 发布应用最终没做成（K-37；2026-10-14 按用户反馈「失败样式太重」改成轻量说明）：只在运行结束时最后一次发布仍没成功才出现，
 * 放在这一轮正文的末尾（workLayout.unresolved）；中途失败、Kumi 后来又发布成功的不出现。不是红底告警卡：一行中性色的人话原因
 * （publishFailure.ts，不露权限标识、沙箱路径、目录名；原始报错在工作卡片那一步的详情里）+ 下一步「让 Kumi 再试一次」。
 */
const NAME_SLOT = "\uE000";
const HALF = /[A-Za-z0-9]/;
const WIDE = /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff]/;
const gap = (a: string | undefined, b: string | undefined) => (a && b && ((HALF.test(a) && WIDE.test(b)) || (WIDE.test(a) && HALF.test(b))) ? " " : "");
/**
 * 把回答者名放进已经翻译好的句子：中文 / 日文的句式里名字两边不写空格，只在半角名字（Kumi）与汉字・假名相接处补半角空格
 * （docs/copy-style.md 第 9 条：「让 Kumi 再试一次」「让助手再试一次」「Kumi にもう一度」）；英文句式自带空格，不再加。
 */
export function withName(say: (slot: string) => string, name: string): string {
  const [before, after = ""] = say(NAME_SLOT).split(NAME_SLOT);
  return before + gap(before.slice(-1), name[0]) + name + gap(name.slice(-1), after[0]) + after;
}

export function PublishFailedCard({ reason, version = false, who = "Kumi", onRetry }: { /** 人话原因（publishFailureReason） */ reason: string; /** 给已有应用发布新版本 */ version?: boolean; who?: string; onRetry?: () => void }) {
  const what = version ? t("新版本还没发布：{reason}", { reason }) : t("应用还没发布：{reason}", { reason });
  return (
    <div role="note" data-publish-unresolved className="flex max-w-xl flex-wrap items-center gap-x-3 gap-y-1.5 text-ui text-ink-2">
      <span className="flex min-w-0 flex-[1_1_16rem] items-start gap-1.5">
        <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-ink-3" />
        <span className="min-w-0 break-words">{onRetry ? what : withName((slot) => t("{what}，可以让{who}再试一次", { what, who: slot }), who)}</span>
      </span>
      {onRetry && (
        <Button variant="secondary" size="sm" onClick={onRetry} data-publish-retry>
          <RotateCcw />
          {withName((slot) => t("让{who}再试一次", { who: slot }), who)}
        </Button>
      )}
    </div>
  );
}

/**
 * 自动规则写进会话的说明（本体 P1 N6）：这次准备了 / 自动执行了 / 提交评审了什么，结果写回时也是一条。
 * 自动执行过的对象各有「撤回」：为反向动作准备一张确认卡（同样要确认，不直接执行）。
 */
/** 后台子 Agent 做完后写回会话的结果（call_agent background）：谁做的、做成了没有、它的回答或没做成的原因 */
export function SubagentReportItem({ agent, status, text }: { agent: string; status: "completed" | "failed" | "cancelled"; text: string }) {
  const title =
    status === "completed" ? t("子 Agent「{name}」在后台完成了", { name: agent }) : status === "cancelled" ? t("子 Agent「{name}」的后台任务已停止", { name: agent }) : t("子 Agent「{name}」没能完成后台任务", { name: agent });
  return (
    <div role="note" data-subagent-report={status} className="flex flex-col gap-1.5 rounded-md border border-border-soft bg-surface-2 px-3 py-2">
      <span className="flex items-center gap-1.5 text-caption text-ink-3">
        {status === "completed" ? <Bot aria-hidden className="size-3.5" /> : <CircleAlert aria-hidden className="size-3.5" />}
        {title}
      </span>
      {/* 做完了：它的回答按 Markdown 显示（与回答同一套渲染，先去调用标记，稳定性反馈 I9）；没做成：一句人话，原文在「详情」 */}
      {text && status === "completed" && (
        <div className="text-ui break-words text-ink-2" data-user-content>
          <MarkdownBody markdown={text} />
        </div>
      )}
      {text && status !== "completed" && (
        <div className="flex flex-col gap-1">
          <p className="m-0 text-ui break-words whitespace-pre-line text-ink-2">{serverText(text)}</p>
          {isRewrittenServerText(text) && <RawDetails raw={text} />}
        </div>
      )}
    </div>
  );
}

export function RuleNoteItem({ text, msg, undo, onUndo }: { text: string; /** 结构化的说明（N9a-2）：按界面语言显示；没有时显示 text */ msg?: TextMsg; undo?: { oid: string; title: string; actionTitle: string }[]; onUndo?: (oid: string) => Promise<void> }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [asked, setAsked] = useState<ReadonlySet<string>>(new Set());
  const run = async (oid: string) => {
    setBusy(oid);
    try {
      await onUndo!(oid);
      setAsked((s) => new Set([...s, oid]));
    } finally {
      setBusy(null);
    }
  };
  return (
    <div role="note" data-rule-note className="flex flex-col gap-1.5 rounded-md border border-border-soft bg-surface-2 px-3 py-2">
      <span className="flex items-center gap-1.5 text-caption text-ink-3">
        <Zap aria-hidden className="size-3.5" />
        {t("自动规则")}
      </span>
      {msg ? (
        <p className="m-0 text-ui break-words whitespace-pre-line text-ink-2">
          <SayMsg m={msg} />
        </p>
      ) : (
        <p className="m-0 text-ui break-words whitespace-pre-line text-ink-2" data-user-content>
          {text}
        </p>
      )}
      {undo && onUndo && (
        <ul className="m-0 flex list-none flex-col gap-1 p-0" aria-label={t("可以撤回的")}>
          {undo.map((u) => (
            <li key={u.oid} className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="min-w-0 flex-[1_1_12rem] text-caption break-words text-ink-2" data-user-content>
                {t("{action}「{object}」", { action: u.actionTitle, object: u.title })}
              </span>
              <Button variant="secondary" size="sm" disabled={busy !== null || asked.has(u.oid)} onClick={() => void run(u.oid)} data-rule-undo={u.oid}>
                {busy === u.oid ? <Spinner label={t("处理中…")} /> : <Undo2 />}
                {asked.has(u.oid) ? t("撤回等你确认") : t("撤回")}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
