import { AlertTriangle, CalendarClock, Database, FlaskConical, Sparkles } from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { t } from "@/lib/i18n";
import { getPointer, setPointer } from "../../../../shared/cards/values";
import { readKnobs, writeKnobs } from "../../../../shared/ontology/readable";
import { SayMsg } from "@/features/ontology/parts";
import { RunAsNotice } from "@/features/automations/RunAsNotice";
import { msgSay } from "@/features/ontology/readable";
import type { RuleBacktest, RulePreviewData } from "../../../../shared/ontology/rules";
import { agentOn, autoTrialNote, autoWarning, backtestLine, costLine, currentLine, fireLine, quotaLine, recipientsOf, setAgent, setRecipients, sourcesLine, watchingLine } from "./ontologyRuleModel";

/**
 * 自动规则的确认卡（本体 P1 N7，tc.previews 的 ontology_rule）：一句话 → 试跑「按过去 30 天会提醒 2 次」与每次是谁 →
 * 现在符合的（不补发）→ 费用 / 自动执行的警示 / 数据来源。「修改」时阈值、天数、检查时间、收件人、要不要请 Agent 分析可以改（写回参数）。
 * 默认值都给好了：用户只决定「要不要」（计划 §I.5）。
 */
export function OntologyRuleView({ data, args, editing, onArgs }: { data: RulePreviewData; args: Record<string, unknown>; editing: boolean; onArgs: (next: Record<string, unknown>) => void }) {
  const bt = backtestLine(data.backtest);
  const fires = data.backtest && "fires" in data.backtest ? (data.backtest as RuleBacktest).fires : [];
  const current = currentLine(data.current);
  const sources = sourcesLine(data.sources);
  const agentNow = data.agent ? agentOn(args, data.agent.id) : false;
  const pauseOnly = data.op === "pause" || data.op === "resume";
  return (
    <div data-ontology-rule-preview={data.op} className={cn("flex min-w-0 flex-col gap-2.5 rounded-md border bg-surface p-3", data.auto ? "border-err-border" : "border-warn-border")}>
      {data.previous && !data.before && (
        <p data-rule-previous className="m-0 text-caption break-words text-ink-3">
          {t("上一版：")}
          <SayMsg m={data.previous} className="line-through decoration-ink-4" />
        </p>
      )}
      {data.before && JSON.stringify(data.before) !== JSON.stringify(data.sentence) && (
        <p className="m-0 text-caption break-words text-ink-3">
          {t("改之前：")}
          <SayMsg m={data.before} className="line-through decoration-ink-4" />
        </p>
      )}
      <p data-rule-sentence className="m-0 text-ui font-medium break-words text-ink">
        <SayMsg m={data.sentence} />
      </p>
      {data.watching?.length ? (
        <ul data-rule-watching className="m-0 flex list-none flex-col gap-0.5 p-0 text-caption break-words text-ink-2">
          {data.watching.map((w) => (
            <li key={w.key} data-user-content>
              {watchingLine(w)}
            </li>
          ))}
        </ul>
      ) : null}
      {!pauseOnly && bt && (
        <section aria-label={t("试跑")} data-rule-backtest className="flex min-w-0 flex-col gap-1">
          <p className={cn("m-0 flex items-start gap-1.5 text-caption break-words", bt.failed ? "text-warn-fg" : "text-ink-2")}>
            <CalendarClock aria-hidden className="mt-0.5 size-3.5 shrink-0 text-ink-3" />
            <span>{bt.text}</span>
          </p>
          {fires.length > 0 && (
            <ul className="m-0 flex list-none flex-col gap-0.5 pl-5 text-caption break-words text-ink-2">
              {fires.map((f) => (
                <li key={f.day} data-user-content>
                  {fireLine(f)}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
      {!pauseOnly && current && (
        <p data-rule-current className="m-0 text-caption break-words text-ink-2">
          <span data-user-content>{current}</span>
          {data.current && data.current.count > 0 && <span className="text-ink-3">{t("；要分析可以直接在这里问我")}</span>}
        </p>
      )}
      {!pauseOnly && data.agent && agentNow ? (
        <p data-rule-cost className="m-0 flex items-start gap-1.5 text-caption break-words text-ink-2"><Sparkles aria-hidden className="mt-0.5 size-3.5 shrink-0 text-ink-3" />{costLine(data.agent, data.quota)}</p>
      ) : (
        !pauseOnly && quotaLine(data.quota) && <p data-rule-cost className="m-0 flex items-start gap-1.5 text-caption break-words text-ink-3"><Sparkles aria-hidden className="mt-0.5 size-3.5 shrink-0" />{quotaLine(data.quota)}</p>
      )}
      {data.auto && (
        <p role="alert" data-rule-auto className="m-0 flex items-start gap-1.5 text-caption font-medium break-words text-err-fg">
          <AlertTriangle aria-hidden className="mt-0.5 size-3.5 shrink-0" />
          {autoWarning(data.auto)}
        </p>
      )}
      {data.auto?.trial && (
        <p data-rule-auto-trial className="m-0 flex items-start gap-1.5 text-caption break-words text-ink-2">
          <FlaskConical aria-hidden className="mt-0.5 size-3.5 shrink-0" />
          {autoTrialNote()}
        </p>
      )}
      {!pauseOnly && sources && (
        <p className="m-0 flex items-start gap-1.5 text-caption break-words text-ink-3">
          <Database aria-hidden className="mt-0.5 size-3.5 shrink-0" />
          {sources}
        </p>
      )}
      {editing && !pauseOnly && <RuleEditor data={data} args={args} onArgs={onArgs} />}
      {data.where && !pauseOnly && (
        // 条件表达式只放在技术细节里（句子已经说清楚；要核对口径的人展开看）
        <details data-rule-tech className="min-w-0 text-caption text-ink-3">
          <summary className="cursor-pointer select-none outline-none hover:text-ink-2 focus-visible:shadow-focus">{t("技术细节")}</summary>
          <code data-rule-tech-where className="mt-1 block font-mono text-micro break-all text-ink-2">{[getPointer(args, "/when/type"), getPointer(args, "/when/where") ?? data.where.text].filter((x) => x !== undefined && x !== null && x !== "").map(String).join(": ")}</code>
        </details>
      )}
      {data.runAs && !pauseOnly && (data.runAs.switches || editing) && <RunAsNotice fromName={data.runAs.fromName} mode={data.runAs.switches ? "switches" : "editing"} kind="rule" />}
    </div>
  );
}

/** 「修改」：句子里的数字、检查时间、收件人、要不要请 Agent 分析（改完按改后的条件运行；试跑数字按改之前的条件） */
function RuleEditor({ data, args, onArgs }: { data: RulePreviewData; args: Record<string, unknown>; onArgs: (next: Record<string, unknown>) => void }) {
  const set = (ptr: string, v: unknown) => {
    const next = structuredClone(args);
    setPointer(next, ptr, v);
    onArgs(next);
  };
  const curWhere = getPointer(args, "/when/where") as string | undefined;
  const values = data.where && curWhere !== undefined ? readKnobs(data.where.text, data.where.knobs, curWhere) : null;
  const metricKnob = data.knobs.find((k) => k.key === "value");
  const timeKnob = data.knobs.find((k) => k.key === "time");
  const check = String(getPointer(args, "/check") ?? (timeKnob ? `daily@${timeKnob.value}` : ""));
  const time = check.startsWith("daily@") ? check.slice(6) : "";
  const who = recipientsOf(args);
  const whereChanged = data.where && curWhere !== undefined && curWhere !== data.where.text;
  return (
    <fieldset data-rule-editor className="m-0 flex min-w-0 flex-col gap-2.5 border-0 border-t border-divider p-0 pt-2.5">
      <legend className="sr-only">{t("修改这条规则")}</legend>
      <div className="flex min-w-0 flex-wrap items-end gap-2">
        {data.where &&
          values &&
          data.where.knobs.map((k, i) => (
            <label key={k.pos} className="flex min-w-0 flex-col gap-0.5 text-caption text-ink-3">
              <SayMsg m={k.label} />
              <Input type="number" className="w-28" aria-label={t("「{name}」的阈值", { name: msgSay(k.label) })} value={String(values[i])} onChange={(e) => set("/when/where", writeKnobs(data.where!.text, data.where!.knobs, values.map((v, j) => (j === i ? Number(e.target.value) : v))))} />
            </label>
          ))}
        {metricKnob && (
          <label className="flex min-w-0 flex-col gap-0.5 text-caption text-ink-3">
            <SayMsg m={metricKnob.label} />
            <Input type="number" className="w-28" aria-label={msgSay(metricKnob.label)} value={String(getPointer(args, "/when/metric/value") ?? metricKnob.value)} onChange={(e) => set("/when/metric/value", Number(e.target.value))} />
          </label>
        )}
        {timeKnob && (
          <label className="flex min-w-0 flex-col gap-0.5 text-caption text-ink-3">
            <span>{t("每天几点检查")}</span>
            <Input type="time" className="w-32" aria-label={t("每天几点检查")} value={time} onChange={(e) => e.target.value && set("/check", `daily@${e.target.value}`)} />
          </label>
        )}
        {data.recipients.canOthers && data.recipients.hasOwner && who !== "other" && (
          <label className="flex min-w-0 flex-col gap-0.5 text-caption text-ink-3">
            <span>{t("提醒谁")}</span>
            <Select value={who} onValueChange={(v) => onArgs(setRecipients(args, v as "owner" | "creator"))}>
              <SelectTrigger size="sm" className="w-40" aria-label={t("提醒谁")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="owner">{t("每个对象的负责人")}</SelectItem>
                <SelectItem value="creator">{t("只提醒我")}</SelectItem>
              </SelectContent>
            </Select>
          </label>
        )}
      </div>
      {data.agent && (
        <label className="flex min-w-0 items-start gap-2 text-caption text-ink-2">
          <Checkbox checked={agentOn(args, data.agent.id)} onCheckedChange={(v) => onArgs(setAgent(args, data.agent!, v === true))} aria-label={t("同时请「{agent}」分析", { agent: data.agent.name })} />
          <span>{t("同时请「{agent}」分析（每天最多 {n} 次，按 Agent 的模型计费）", { agent: data.agent.name, n: data.agent.perDay })}</span>
        </label>
      )}
      {whereChanged && <p className="m-0 text-caption text-ink-3">{t("试跑和现在符合的是按「改之前的条件」算的；确认后按「改后的条件」运行")}</p>}
    </fieldset>
  );
}
