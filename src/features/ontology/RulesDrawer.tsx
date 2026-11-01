import { useEffect, useRef, useState } from "react";
import { BellOff, BellRing, ChevronDown, ChevronRight, MoreHorizontal, Pencil } from "lucide-react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Drawer } from "@/components/Drawer";
import { StatusPill } from "@/components/StatusPill";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { toHash } from "@/app/routes";
import { t } from "@/lib/i18n";
import type { RuleListItem, RuleRunView, RulesOverview } from "../../../shared/ontology/rules";
import { deleteRule, loadRuleRuns, loadRules, openRuleEditor, patchRule, ruleCommand, type RulePatch } from "./api";
import { LoadFailed, ManageRow } from "./parts";
import { RunAsNotice } from "@/features/automations/RunAsNotice";
import { groupRules, monthText, ruleStatus, rulesRowStatus, RULES_TITLE, runActionText, runLine, runNames, startAutoText, trialText } from "./rulesModel";

const SNOOZE_DAYS = 7;

/**
 * 自动规则抽屉（本体 P1 N7，设计 §4.7）：和「设置」「版本」同一种抽屉。分组「我建的」「提醒我的」，编辑者另有「其他人的」；
 * 每条一行句子 + 状态 + 本月计数；行内开关、「静默 7 天」、⋯（在会话里修改、复制给自己、接管、续期、删除）；别人只通知的规则有「也提醒我」。
 * 展开看运行记录（最近 30 次）与句子里的数字（即改即存）。focus：通知点开时展开并滚到这一条。没有「新建」：建规则在对话里说一句。
 */
export function RulesDrawer({ ontologyRef, ontologyName, focus, onClose, onChanged }: { ontologyRef: string; ontologyName: string; focus?: string; onClose: () => void; onChanged?: (o: RulesOverview) => void }) {
  const [data, setData] = useState<RulesOverview | null>(null);
  const [error, setError] = useState("");
  const load = () =>
    loadRules(ontologyRef).then(
      (d) => {
        setData(d);
        onChanged?.(d);
      },
      (e) => setError((e as Error).message),
    );
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ontologyRef]);
  const groups = data ? groupRules(data.rules) : [];
  return (
    <Drawer open onClose={onClose} eyebrow={ontologyName} title={t(RULES_TITLE)} description={t("条件满足时提醒你或负责人。要新建或改条件，在对话里跟 Kumi 说一句。")} width={560}>
      <div data-rules-drawer className="flex flex-col gap-5">
        {error && <LoadFailed message={error} onRetry={() => (setError(""), void load())} />}
        {!data && !error && <Skeleton className="h-24 w-full" />}
        {data && !data.rules.length && <p className="m-0 text-ui text-ink-3">{t("还没有和你有关的自动规则。")}</p>}
        {groups.map((g) => (
          <section key={g.group} aria-label={g.title} data-rules-group={g.group} className="flex flex-col gap-2">
            <h3 className="m-0 text-caption font-semibold text-ink-3">{g.title}</h3>
            <ul className="m-0 flex list-none flex-col gap-2 p-0">
              {g.items.map((r) => (
                <RuleRow key={r.id} rule={r} editAgent={data!.editAgent} focused={focus === r.id} onChanged={load} />
              ))}
            </ul>
          </section>
        ))}
      </div>
    </Drawer>
  );
}

function RuleRow({ rule: r, editAgent, focused, onChanged }: { rule: RuleListItem; editAgent: RulesOverview["editAgent"]; focused: boolean; onChanged: () => Promise<unknown> }) {
  const [open, setOpen] = useState(focused);
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [starting, setStarting] = useState(false);
  const ref = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (focused) ref.current?.scrollIntoView({ block: "nearest" });
  }, [focused]);
  const status = ruleStatus(r);
  const run = async (fn: () => Promise<unknown>, ok?: string) => {
    setBusy(true);
    try {
      await fn();
      if (ok) toast.success(ok);
      await onChanged();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const patch = (b: RulePatch, ok?: string) => run(() => patchRule(r.id, b), ok);
  const live = r.status === "active" || r.status === "snoozed";
  const snoozedSelf = !!r.mySnoozeUntil;
  return (
    <li ref={ref} data-rule={r.id} data-rule-status={r.status} className={cn("flex min-w-0 flex-col gap-2 rounded-lg border bg-surface px-3 py-2.5", focused ? "border-accent-border" : "border-border-soft")}>
      <div className="flex min-w-0 items-start gap-2">
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="relative hit-area -mx-1 flex min-w-0 flex-1 items-start gap-1.5 rounded-md px-1 py-0.5 text-left outline-none focus-visible:shadow-focus">
          <ChevronRight aria-hidden className={cn("mt-0.5 size-4 shrink-0 text-ink-3 transition-transform duration-fast", open && "rotate-90")} />
          <span className="flex min-w-0 flex-col gap-0.5">
            <span data-user-content className="text-ui font-semibold break-words text-ink">{r.title}</span>
            <span data-user-content className="text-caption break-words text-ink-2">{r.sentence}</span>
            <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-caption text-ink-3">
              <StatusPill tone={status.tone} icon={null} className="px-1.5 text-micro">
                {status.text}
              </StatusPill>
              <span>{monthText(r.month)}</span>
              {r.group !== "mine" && r.createdByName && <span data-user-content>{t("{name} 建的", { name: r.createdByName })}</span>}
            </span>
          </span>
        </button>
        {r.canManage && r.status !== "expired" && (
          <Switch checked={live} disabled={busy} aria-label={live ? t("暂停这条规则") : t("恢复这条规则")} data-rule-toggle onCheckedChange={(v) => void patch({ status: v ? "active" : "paused" }, v ? t("已恢复") : t("已暂停：到点不再检查"))} />
        )}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon-sm" aria-label={t("更多操作")} disabled={busy}>
              <MoreHorizontal />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {r.canManage && editAgent && (
              <DropdownMenuItem onSelect={() => openRuleEditor(r.title)}>
                <Pencil />
                {t("在会话里修改")}
              </DropdownMenuItem>
            )}
            {r.group !== "mine" && <DropdownMenuItem onSelect={() => void run(() => ruleCommand(r.id, "copy"), t("已复制给你：以你的身份运行"))}>{t("复制给自己")}</DropdownMenuItem>}
            {r.canTakeover && <DropdownMenuItem onSelect={() => void run(() => ruleCommand(r.id, "takeover"), t("已接管：以后用你的身份运行"))}>{t("接管")}</DropdownMenuItem>}
            {r.canManage && (r.hasAuto || r.status === "expired") && <DropdownMenuItem onSelect={() => void run(() => ruleCommand(r.id, "renew"), t("已续期 90 天"))}>{t("续期")}</DropdownMenuItem>}
            {r.canManage && (
              <DropdownMenuItem variant="destructive" onSelect={() => setDeleting(true)}>
                {t("删除")}
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {r.trial && r.status !== "expired" && (
        // 试运行（设计 2026-11-01）：本来会自动执行几次 + 「开始自动执行」（只有人在这里点才真正执行）
        <div data-rule-trial className="ml-6 flex min-w-0 flex-col items-start gap-2 rounded-md border border-border-soft bg-surface-2 px-2.5 py-2">
          <p className="m-0 text-caption break-words text-ink-2">{trialText(r.trial)}</p>
          {r.canManage && (
            <Button variant="secondary" size="sm" disabled={busy} data-rule-start-auto onClick={() => setStarting(true)}>
              {t("开始自动执行")}
            </Button>
          )}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2 pl-6">
        {live &&
          (r.status === "snoozed" && r.canManage ? (
            <Button variant="secondary" size="sm" disabled={busy} onClick={() => void patch({ snooze: { days: 0 } })}>
              {t("取消静默")}
            </Button>
          ) : snoozedSelf ? (
            <Button variant="secondary" size="sm" disabled={busy} onClick={() => void patch({ snooze: { days: 0, self: true } })}>
              {t("取消静默")}
            </Button>
          ) : (
            <Button variant="secondary" size="sm" disabled={busy} data-rule-snooze onClick={() => void patch({ snooze: { days: SNOOZE_DAYS, self: !r.canManage } }, t("静默 7 天"))}>
              {t("静默 7 天")}
            </Button>
          ))}
        {r.group !== "mine" &&
          (r.muted ? (
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => void patch({ mute: false })}>
              <BellRing />
              {t("重新提醒我")}
            </Button>
          ) : r.following || r.group === "forMe" ? (
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => void patch({ mute: true }, t("不再提醒你"))}>
              <BellOff />
              {t("不再提醒我")}
            </Button>
          ) : r.notifyOnly ? (
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => void patch({ follow: true }, t("以后也会提醒你"))}>
              <BellRing />
              {t("也提醒我")}
            </Button>
          ) : null)}
      </div>
      {open && <RuleDetail rule={r} busy={busy} onSave={(numbers) => patch({ numbers }, t("已保存"))} />}
      <ConfirmDialog
        open={starting}
        onClose={() => setStarting(false)}
        title={t("开始自动执行「{title}」？", { title: r.title })}
        description={
          <div className="flex flex-col gap-2">
            <p className="m-0">{startAutoText(r.limits)}</p>
            {r.group !== "mine" && <RunAsNotice fromName={r.createdByName ?? ""} mode="switches" kind="rule" />}
          </div>
        }
        confirmLabel={t("开始自动执行")}
        tone="primary"
        successMessage={t("已开始自动执行")}
        onConfirm={async () => {
          await ruleCommand(r.id, "start-auto", { updatedAt: r.updatedAt });
          await onChanged();
        }}
      />
      <ConfirmDialog
        open={deleting}
        onClose={() => setDeleting(false)}
        title={t("删除自动规则「{title}」？", { title: r.title })}
        description={t("删除后不再检查，运行记录一起删掉。只是想暂时停一下，可以关掉开关。")}
        onConfirm={async () => {
          await deleteRule(r.id);
          await onChanged();
        }}
      />
    </li>
  );
}

/** 展开：句子里的数字（即改即存）与运行记录（最近 30 次） */
function RuleDetail({ rule: r, busy, onSave }: { rule: RuleListItem; busy: boolean; onSave: (numbers: Record<string, number | string>) => Promise<unknown> }) {
  const [runs, setRuns] = useState<RuleRunView[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    loadRuleRuns(r.id).then((d) => setRuns(d.runs), (e) => setError((e as Error).message));
  }, [r.id, r.lastRunAt]);
  return (
    <div className="flex min-w-0 flex-col gap-2.5 border-t border-divider pt-2.5 pl-6">
      {/* 改别人的规则的阈值：保存后以你的身份运行（服务端强制；只改检查时间不换） */}
      {r.knobs.length > 0 && r.group !== "mine" && r.canManage && <RunAsNotice fromName={r.createdByName ?? ""} mode="editing" kind="rule" />}
      {r.knobs.length > 0 && (
        <div data-rule-knobs className="flex min-w-0 flex-wrap items-end gap-2">
          {r.knobs.map((k) => (
            <KnobInput key={k.key + String(k.value)} label={k.label} kind={k.kind} value={k.value} disabled={busy} onSave={(v) => onSave({ [k.key]: v })} />
          ))}
        </div>
      )}
      <section aria-label={t("运行记录")} data-rule-runs className="flex min-w-0 flex-col gap-1">
        <h4 className="m-0 text-caption font-semibold text-ink-3">{t("运行记录")}</h4>
        {error && <p className="m-0 text-caption text-warn-fg">{error}</p>}
        {!runs && !error && <Skeleton className="h-10 w-full" />}
        {runs && !runs.length && <p className="m-0 text-caption text-ink-3">{t("还没有检查过：到点后会在这里记下每次命中谁、做了什么。")}</p>}
        {runs && runs.length > 0 && (
          <ul className="m-0 flex max-h-72 list-none flex-col gap-1 overflow-y-auto p-0">
            {runs.map((x) => (
              <li key={x.id} className="flex min-w-0 flex-col gap-0.5 text-caption break-words text-ink-2">
                <span data-user-content>{runLine(x)}</span>
                {x.count > 0 && x.objects.length > 0 && <RuleRunNames run={x} />}
                {x.actions.map((a, i) => (
                  <span key={i} data-user-content className="pl-3 text-ink-3">
                    {runActionText(a)}
                  </span>
                ))}
                {(x.sessionId || x.reviewIds.length > 0) && (
                  <span className="flex flex-wrap gap-2 pl-3">
                    {x.sessionId && (
                      <a className="text-accent-ink underline-offset-2 hover:underline" href={toHash({ name: "chat", sessionId: x.sessionId })}>
                        {t("打开会话")}
                      </a>
                    )}
                    {x.reviewIds.map((id) => (
                      <a key={id} className="text-accent-ink underline-offset-2 hover:underline" href={toHash({ name: "review", reviewId: id })}>
                        {t("打开评审单")}
                      </a>
                    ))}
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

/** 运行记录里这次提醒了谁：收起来，「看名单」展开（键盘可达） */
export function RuleRunNames({ run }: { run: RuleRunView }) {
  const { names, more } = runNames(run);
  return (
    <details data-rule-run-names className="group/names pl-3 text-caption text-ink-3">
      <summary className="inline-flex cursor-pointer list-none items-center gap-0.5 rounded-xs text-accent-ink outline-none select-none focus-visible:shadow-focus [&::-webkit-details-marker]:hidden">
        {t("看名单")}
        <ChevronDown className="size-3 transition-transform duration-fast group-open/names:rotate-180" aria-hidden />
      </summary>
      <ul className="m-0 mt-1 flex list-none flex-col gap-0.5 p-0">
        {names.map((n, i) => (
          <li key={i} data-user-content className="break-words text-ink-2">
            {n}
          </li>
        ))}
        {more > 0 && <li>{t("还有 {n} 个", { n: more })}</li>}
      </ul>
    </details>
  );
}

/** 一个数字：改完离开输入框（或回车）就保存 */
function KnobInput({ label, kind, value, disabled, onSave }: { label: string; kind: "number" | "time"; value: number | string; disabled: boolean; onSave: (v: number | string) => Promise<unknown> }) {
  const [v, setV] = useState(String(value));
  const commit = () => {
    if (v === String(value) || v === "") return;
    void onSave(kind === "number" ? Number(v) : v);
  };
  return (
    <label className="flex min-w-0 flex-col gap-0.5 text-caption text-ink-3">
      <span data-user-content>{label}</span>
      <Input type={kind === "time" ? "time" : "number"} className="w-28" value={v} disabled={disabled} aria-label={label} onChange={(e) => setV(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === "Enter" && commit()} />
    </label>
  );
}

/**
 * 概览「管理」里的「自动规则」一行：只在这个本体至少有一条和你有关的规则时出现（计划 §I.2）；现状「3 条在运行 · 今天提醒 1 次」，
 * 有规则停了用提醒色写原因。「查看」打开抽屉；通知点开带 ?rules=<规则 id> 时直接打开并展开那一条。
 */
export function RulesRow({ ontologyRef, ontologyName, focus, onFocusDone }: { ontologyRef: string; ontologyName: string; focus?: string; onFocusDone: () => void }) {
  const [data, setData] = useState<RulesOverview | null>(null);
  const [open, setOpen] = useState(!!focus);
  useEffect(() => {
    loadRules(ontologyRef).then(setData, () => setData(null));
  }, [ontologyRef]);
  useEffect(() => {
    if (focus) setOpen(true);
  }, [focus]);
  const status = rulesRowStatus(data?.rules ?? null);
  const close = () => {
    setOpen(false);
    if (focus) onFocusDone();
  };
  return (
    <>
      {status && (
        <ManageRow
          title={t(RULES_TITLE)}
          status={status.text}
          tone={status.warn ? "warn" : "neutral"}
          data-ontology-rules
          actions={
            <Button variant="secondary" size="sm" onClick={() => setOpen(true)} data-ontology-rules-open>
              {t("查看")}
            </Button>
          }
        />
      )}
      {open && <RulesDrawer ontologyRef={ontologyRef} ontologyName={ontologyName} focus={focus} onClose={close} onChanged={setData} />}
    </>
  );
}
