import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { formatFullTime, formatTime } from "@/lib/format";
import { joinList, t } from "@/lib/i18n";
import { scheduleText } from "@/features/automations/model";
import { RunAsNotice } from "@/features/automations/RunAsNotice";
import { normalizeSchedule, type AutomationCardData } from "../../../../shared/automations";

/**
 * 按时间的自动化的确认卡（create_automation / update_automation，tc.previews 的 automation；效果图「在对话里新建」）：
 * 时间（下次哪天）、每次做什么、结果发给谁 / 存不存资产库、会不会改投放；有效期。「修改」时名字、每次做什么、时刻、存不存资产库能改（写回参数）。
 */
export function AutomationCardView({ data, args, editing, onArgs }: { data: AutomationCardData; args: Record<string, unknown>; editing: boolean; onArgs: (next: Record<string, unknown>) => void }) {
  const schedule = normalizeSchedule(args.schedule) ?? data.schedule;
  const set = (k: string, v: unknown) => onArgs({ ...args, [k]: v });
  const time = typeof (args.schedule as { time?: unknown } | undefined)?.time === "string" ? String((args.schedule as { time: string }).time) : data.schedule.time;
  const save = typeof args.save_to_library === "boolean" ? args.save_to_library : data.saveToLibrary;
  const recipients = joinList(data.recipients.map((r) => (r.me ? t("你") : r.name || "—")));
  const rows: [string, React.ReactNode][] = [
    [t("时间"), <>{scheduleText(schedule, data.timezone)}{data.next && <span className="text-ink-3">{t("，下次 {time}", { time: formatTime(data.next) })}</span>}</>],
    [t("每次做"), <span className="whitespace-pre-wrap" data-user-content>{typeof args.instruction === "string" && args.instruction.trim() ? args.instruction : data.instruction}</span>],
    [t("结果"), save ? t("发给 {who}；同时存到资产库", { who: recipients }) : t("发给 {who}", { who: recipients })],
    [t("动作"), data.writes ? t("要改投放时每次都停下等你确认") : t("只出报告，不改投放")],
    ...(data.endsAt ? ([[t("有效期"), t("到 {day}", { day: formatFullTime(data.endsAt) })]] as [string, React.ReactNode][]) : []),
  ];
  return (
    <div data-automation-preview={data.op} className="flex min-w-0 flex-col gap-3 rounded-md border border-border-soft bg-surface p-3">
      {data.op === "update" && data.changed?.length ? <p className="m-0 text-caption text-ink-3">{t("改之后的样子：")}</p> : null}
      {editing ? (
        <div className="flex min-w-0 flex-col gap-2.5">
          <label className="flex min-w-0 flex-col gap-1 text-caption text-ink-3">
            {t("名字")}
            <Input value={typeof args.title === "string" ? args.title : data.title} maxLength={120} onChange={(e) => set("title", e.target.value)} />
          </label>
          <label className="flex min-w-0 flex-col gap-1 text-caption text-ink-3">
            {t("每次做")}
            <Textarea value={typeof args.instruction === "string" ? args.instruction : data.instruction} rows={4} maxLength={4000} onChange={(e) => set("instruction", e.target.value)} />
          </label>
          <label className="flex w-fit flex-col gap-1 text-caption text-ink-3">
            {t("几点运行")}
            <Input type="time" value={time} className="w-32" onChange={(e) => set("schedule", { ...((args.schedule as object) ?? data.schedule), time: e.target.value })} />
          </label>
          <label className="flex items-center gap-2 text-ui text-ink">
            <Checkbox checked={save} onCheckedChange={(v) => set("save_to_library", v === true)} />
            {t("每次的结果同时存到资产库")}
          </label>
        </div>
      ) : (
        <dl className="m-0 grid grid-cols-[minmax(56px,auto)_minmax(0,1fr)] gap-x-3 gap-y-2 text-ui">
          {rows.map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="text-ink-3">{k}</dt>
              <dd className="m-0 min-w-0 break-words text-ink">{v}</dd>
            </div>
          ))}
        </dl>
      )}
      {data.runAs && (data.runAs.switches || editing) && <RunAsNotice fromName={data.runAs.fromName} mode={data.runAs.switches ? "switches" : "editing"} kind="automation" />}
    </div>
  );
}
