import { useEffect, useState } from "react";
import { toast } from "sonner";
import { ArrowUp, Download, Sparkles, Trash2 } from "lucide-react";
import type { SavedReport } from "../../../../shared/forms/api.ts";
import { allQuestions, type FormDef } from "../../../../shared/forms/form.ts";
import { download } from "@/api";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { formatFullTime } from "@/lib/format";
import { t } from "@/lib/i18n";
import { createReport, deleteReport, followupReport, reportHtmlPath } from "../api";
import { ReportView } from "./ReportView";

/** 等模型时的提示：大约要多久、已经等了几秒（一次调用最长约 90 秒） */
function Waiting({ text }: { text: string }) {
  const [s, setS] = useState(0);
  useEffect(() => {
    const at = Date.now();
    const timer = setInterval(() => setS(Math.round((Date.now() - at) / 1000)), 1000);
    return () => clearInterval(timer);
  }, []);
  return (
    <div role="status" className="flex items-center gap-2 rounded-md bg-surface-2 px-3 py-2 text-caption text-ink-2" data-ai-report-waiting>
      <Spinner className="size-3.5" />
      <span className="min-w-0 flex-1">{text}</span>
      <span className="shrink-0 text-ink-3 tabular-nums">{t("已等 {n} 秒", { n: s })}</span>
    </div>
  );
}

/** 错误的人话：答卷不够、没有可用模型、积分用完 / 套餐限制（402 由外壳弹升级对话框，这里只写一句） */
function errorText(e: unknown): string {
  const err = e as { status?: number; code?: string; message?: string; timeout?: boolean };
  if (err.timeout) return t("AI 这次太久没回应，请稍后再试");
  if (err.status === 402) return t("积分不够或套餐不含这项功能，充值或升级后再试");
  return err.message ?? String(e);
}

function Ask({ placeholder, busy, onSend }: { placeholder: string; busy: boolean; onSend: (text: string) => void }) {
  const [text, setText] = useState("");
  const send = () => {
    const v = text.trim();
    if (!v || busy) return;
    onSend(v);
    setText("");
  };
  return (
    <div className="flex min-w-0 items-end gap-2 rounded-lg border border-border-strong bg-surface p-2 focus-within:shadow-focus">
      <Textarea
        aria-label={placeholder}
        rows={2}
        maxLength={2000}
        className="min-h-0 flex-1 resize-none border-0 bg-transparent shadow-none focus-visible:shadow-none"
        placeholder={placeholder}
        value={text}
        disabled={busy}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            send();
          }
        }}
      />
      <Button size="icon-sm" aria-label={t("发送")} disabled={busy || !text.trim()} onClick={send} data-ai-report-send>
        <ArrowUp />
      </Button>
    </div>
  );
}

/** 「AI 报告」页签：说想看什么 → AI 规划分析 → 程序按原始完成答卷计算 → AI 只写解读；生成后存成一个页签 */
export function AiReportStart({ formId, def, onCreated }: { formId: string; def: FormDef; onCreated: (r: SavedReport) => void }) {
  const [busy, setBusy] = useState(false);
  const [chat, setChat] = useState<Array<{ role: "user" | "assistant"; content: string; failed?: boolean }>>([]);
  const hasNps = allQuestions(def).some(({ q }) => q.type === "nps");
  const suggestions = [
    t("整体来看，大家最满意和最不满意的是什么？"),
    ...(hasNps ? [t("推荐者和贬损者在其他题上有什么不同？")] : []),
    t("选了不同选项的人，打分有差别吗？"),
  ];
  const send = async (ask: string) => {
    setBusy(true);
    setChat((c) => [...c, { role: "user", content: ask }]);
    try {
      const r = await createReport(formId, ask);
      if (r.report) {
        toast.success(t("报告已生成，存成了页签「{title}」", { title: r.report.title }));
        onCreated(r.report);
      } else setChat((c) => [...c, { role: "assistant", content: r.reply }]);
    } catch (e) {
      setChat((c) => [...c, { role: "assistant", content: errorText(e), failed: true }]);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="mx-auto flex w-full max-w-[680px] min-w-0 flex-col gap-4 py-6" data-ai-report-start>
      <div className="flex flex-col items-center gap-2 text-center">
        <Sparkles aria-hidden className="size-6 text-accent-ink" />
        <h3 className="m-0 text-heading font-medium text-ink">{t("让 AI 写一份分析报告")}</h3>
        <p className="m-0 text-ui text-ink-2">{t("说说想从答卷里看出什么。AI 规划要做哪些交叉分析，程序按全部完成的答卷算出均值、分布和显著性，AI 再基于算好的数字写解读。报告会存成上面的一个页签。")}</p>
      </div>
      {chat.length > 0 && (
        <ol className="m-0 flex list-none flex-col gap-2 p-0">
          {chat.map((m, i) => (
            <li key={i} className={m.role === "user" ? "self-end rounded-lg bg-user-bubble px-3 py-2 text-ui text-ink" : m.failed ? "rounded-lg bg-err-surface px-3 py-2 text-ui text-err-fg" : "rounded-lg bg-surface-2 px-3 py-2 text-ui whitespace-pre-wrap text-ink"}>
              {m.content}
            </li>
          ))}
        </ol>
      )}
      {busy && <Waiting text={t("AI 正在规划分析并计算，通常 30–60 秒…")} />}
      <Ask placeholder={t("例如：哪类顾客更愿意推荐我们？")} busy={busy} onSend={(v) => void send(v)} />
      {chat.length === 0 && (
        <div className="flex flex-wrap justify-center gap-2">
          {suggestions.map((s) => (
            <Button key={s} variant="secondary" size="sm" disabled={busy} onClick={() => void send(s)}>
              {s}
            </Button>
          ))}
        </div>
      )}
    </div>
  );
}

/** 存下来的报告页签：报告正文 + 追问 / 修改（AI 在原来的分析规格上改，数字重新计算）；下载 HTML、删除 */
export function SavedReportView({ formId, report, canEdit, canRun, onUpdated, onDeleted }: { formId: string; report: SavedReport; canEdit: boolean; canRun: boolean; onUpdated: (r: SavedReport) => void; onDeleted: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [confirm, setConfirm] = useState(false);
  const ask = async (text: string) => {
    setBusy(true);
    setError("");
    try {
      const r = await followupReport(formId, report.id, text);
      onUpdated(r.report);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const chat = report.chat;
  return (
    <div className="grid min-w-0 items-start gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
      <div className="flex min-w-0 flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="min-w-0 flex-1 text-caption text-ink-3">{t("生成于 {time}", { time: formatFullTime(report.createdAt) })}</span>
          <Button
            variant="secondary"
            size="sm"
            onClick={() =>
              void download(reportHtmlPath(formId, report.id), `${report.title}.html`).then(
                () => toast.success(t("已开始下载 {name}", { name: `${report.title}.html` })),
                (e) => toast.error((e as Error).message),
              )
            }
          >
            <Download />
            {t("下载 HTML")}
          </Button>
          {canEdit && (
            <Button variant="danger-soft" size="sm" onClick={() => setConfirm(true)}>
              <Trash2 />
              {t("删除报告")}
            </Button>
          )}
        </div>
        <ReportView report={report.report} />
      </div>
      <aside className="flex min-w-0 flex-col gap-2 rounded-lg border border-border-soft bg-surface p-3 lg:sticky lg:top-2">
        <p className="m-0 text-ui font-medium text-ink">{t("追问或修改")}</p>
        <p className="m-0 text-caption text-ink-3">{canRun ? t("问报告里的结论，或让 AI 改分析（例如再按来源分组）；改动会重新计算并更新这份报告。") : t("你是查看者，可以看报告和之前的追问；追问或修改要成员以上。")}</p>
        {chat.length > 0 && (
          <ol className="m-0 flex max-h-80 list-none flex-col gap-2 overflow-y-auto p-0">
            {chat.map((m, i) => (
              <li key={i} className={m.role === "user" ? "self-end rounded-lg bg-user-bubble px-3 py-2 text-caption text-ink" : "rounded-lg bg-surface-2 px-3 py-2 text-caption whitespace-pre-wrap text-ink"}>
                {m.content}
              </li>
            ))}
          </ol>
        )}
        {busy && <Waiting text={t("AI 正在思考，改分析要重新计算…")} />}
        {error && (
          <p role="alert" className="m-0 text-caption text-err-fg">
            {error}
          </p>
        )}
        {canRun && <Ask placeholder={t("例如：「差异明显」是什么意思？")} busy={busy} onSend={(v) => void ask(v)} />}
      </aside>
      {confirm && (
        <ConfirmDialog
          open
          onClose={() => setConfirm(false)}
          title={t("删除报告「{title}」？", { title: report.title })}
          description={t("报告和追问记录一起删除，这一步不能撤销。答卷不受影响。")}
          confirmLabel={t("删除")}
          tone="danger"
          onConfirm={async () => {
            await deleteReport(formId, report.id);
            onDeleted();
          }}
        />
      )}
    </div>
  );
}
