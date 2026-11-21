import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { ArrowUp, Sparkles, UserRound } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Segmented } from "@/components/ui/segmented";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { PlanAct } from "../../../../shared/plans/schema.ts";
import type { PlanAi, AiEntry } from "../usePlanAi";
import { ACT_LABEL } from "../model";
import { TaskFailure } from "./AiDialogs";

/** 每幕 4 条建议问法（构成 / 线框照 Ptengine userSim.chips；诉求设计是 Kumi 加的） */
const CHIPS: Record<PlanAct, (() => string)[]> = {
  messaging: [() => t("这些画像里有你吗？哪里不像你？"), () => t("这几条诉求，哪条最打动你？"), () => t("看到核心文案，你第一反应是什么？"), () => t("哪句话让你觉得不可信？")],
  outline: [() => t("开头这段你会怎么理解？"), () => t("看到哪里你会停下来？"), () => t("价格部分让你想到什么？"), () => t("按现在这样，你不下单的最大理由是什么？")],
  wireframe: [() => t("第一屏你先看到什么？"), () => t("哪一块你会直接跳过？"), () => t("要按下按钮，你还缺哪些信息？"), () => t("这个布局哪里会让你直接关掉？")],
};

/**
 * 右栏「模拟用户」（设计 §5.3；照 Ptengine UserSimTab，服务端是一次性能力 plan_ai sim）：
 *   选扮演哪个画像、默认 / 严格两档，问这一幕的内容；每次都带完整上下文、没有记忆（照 Ptengine），问答留一小时（离开再回来接得上）；
 *   回答下面「交给 AI 改」：把结论带进 AI 页签的输入框（不自动发送），由你补一句再发。
 */
export function SimPanel({ act, ai, personas, editable, onHandOff }: { act: PlanAct; ai: PlanAi; personas: string[]; editable: boolean; onHandOff: (text: string) => void }) {
  const [persona, setPersona] = useState<string>(personas[0] ?? "");
  const [stance, setStance] = useState<"default" | "strict">("default");
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (persona && !personas.includes(persona)) setPersona(personas[0] ?? "");
    else if (!persona && personas[0]) setPersona(personas[0]);
  }, [personas, persona]);
  const who = persona || t("目标受众");
  // 这一幕的问答（最早的在上）
  const thread = useMemo(() => ai.entries.filter((e) => e.task.op === "sim" && e.input.act === act).sort((a, b) => a.task.startedAt - b.task.startedAt), [ai.entries, act]);
  useEffect(() => {
    list.current?.scrollTo({ top: list.current.scrollHeight });
  }, [thread.length, thread[thread.length - 1]?.task.status]);
  const ask = async (question: string) => {
    const text = question.trim();
    if (!text || busy) return;
    setBusy(true);
    try {
      await ai.start("sim", { act, question: text, stance, ...(persona ? { persona } : {}) });
      setQ("");
    } catch (e) {
      toast.error(t("没能问出去：{error}", { error: (e as Error).message }));
    } finally {
      setBusy(false);
    }
  };
  const handOff = (e: AiEntry) => {
    const r = e.task.result;
    if (r?.op !== "sim") return;
    onHandOff(t("模拟用户（{who}）看了{act}后说：「{answer}」\n请据此修改{act}（交提案给我对照）：", { who: r.persona || t("目标受众"), act: ACT_LABEL[act](), answer: r.answer.slice(0, 1200) }));
  };
  const opening = stance === "strict" ? t("我是一个非常挑剔的「{who}」。问我对这版{act}的第一反应、看不看得懂、会在哪里离开——我不会客气。", { who, act: ACT_LABEL[act]() }) : t("我是「{who}」。可以问问我对这版{act}的第一印象、看不看得懂、会不会心动。", { who, act: ACT_LABEL[act]() });

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-sim-panel={act}>
      <div className="flex flex-col gap-2 border-b border-divider px-3 py-2.5">
        <p className="m-0 text-caption text-ink-3">{t("模拟目标受众看到这一幕内容时的真实反应：不客套，先说会让他离开的地方。")}</p>
        <div className="flex flex-wrap items-center gap-2">
          {personas.length > 0 ? (
            <Select value={persona} onValueChange={setPersona}>
              <SelectTrigger size="sm" className="w-44 min-w-0" aria-label={t("扮演谁")} data-sim-persona>
                <SelectValue>{persona}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                {personas.map((p) => (
                  <SelectItem key={p} value={p}>
                    {p}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : (
            <span className="text-caption text-ink-3">{t("还没有画像，按目标受众来演")}</span>
          )}
          <Segmented
            aria-label={t("严格程度")}
            value={stance}
            onChange={setStance}
            options={[
              { value: "default", label: t("plan-sim::默认") },
              { value: "strict", label: t("plan-sim::严格") },
            ]}
          />
        </div>
      </div>
      <div ref={list} className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-3 py-3" aria-live="polite" data-sim-thread>
        <Bubble side="sim" who={who}>
          {opening}
        </Bubble>
        {thread.map((e) => (
          <div key={e.task.id} className="flex flex-col gap-2" data-sim-entry={e.task.status}>
            <Bubble side="me">{String(e.input.question ?? "")}</Bubble>
            {e.task.status === "running" ? (
              <div role="status" className="flex items-center gap-2 text-caption text-ink-3">
                <Spinner className="size-3.5" />
                {t("「{who}」在看…", { who: String(e.input.persona || who) })}
              </div>
            ) : e.task.status === "failed" ? (
              <TaskFailure task={e.task} onRetry={editable ? () => (ai.dismiss(e.task.id), void ask(String(e.input.question ?? ""))) : undefined} />
            ) : e.task.result?.op === "sim" ? (
              <Bubble side="sim" who={e.task.result.persona || t("目标受众")} strict={e.task.result.stance === "strict"}>
                {e.task.result.answer}
                {editable && (
                  <Button variant="secondary" size="sm" className="mt-2 self-start" onClick={() => handOff(e)} data-sim-handoff>
                    <Sparkles />
                    {t("交给 AI 改")}
                  </Button>
                )}
              </Bubble>
            ) : null}
          </div>
        ))}
      </div>
      {editable ? (
        <div className="flex flex-col gap-2 border-t border-divider p-3">
          <div className="flex flex-wrap gap-1.5" aria-label={t("建议问法")}>
            {CHIPS[act].map((c, i) => (
              <button key={i} type="button" disabled={busy} onClick={() => void ask(c())} className="relative hit-area rounded-full border border-border-soft px-2.5 py-1 text-left text-caption text-ink-2 outline-none transition-colors duration-fast hover:border-border-strong hover:text-ink focus-visible:shadow-focus disabled:opacity-50" data-sim-chip={i}>
                {c()}
              </button>
            ))}
          </div>
          <div className="flex items-end gap-2">
            <Textarea
              value={q}
              onChange={(e) => setQ(e.target.value)}
              rows={2}
              maxLength={2000}
              placeholder={act === "wireframe" ? t("问问模拟用户看到布局的反应…") : t("问问模拟用户的真实反应…")}
              aria-label={t("问模拟用户")}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void ask(q);
                }
              }}
              className="min-h-0 flex-1 resize-none"
              data-sim-input
            />
            <Button size="icon-sm" aria-label={t("发送")} disabled={!q.trim() || busy} onClick={() => void ask(q)} data-sim-send>
              {busy ? <Spinner className="size-3.5" /> : <ArrowUp />}
            </Button>
          </div>
        </div>
      ) : (
        <p className="m-0 border-t border-divider px-3 py-2 text-caption text-ink-3">{t("有编辑权限的人才能问模拟用户。")}</p>
      )}
    </div>
  );
}

function Bubble({ side, who, strict, children }: { side: "me" | "sim"; who?: string; strict?: boolean; children: React.ReactNode }) {
  if (side === "me") return <p className="m-0 max-w-[85%] self-end rounded-lg bg-surface-2 px-3 py-2 text-ui whitespace-pre-wrap text-ink">{children}</p>;
  return (
    <div className="flex max-w-[95%] flex-col gap-1">
      <span className="flex items-center gap-1 text-micro text-ink-3">
        <UserRound aria-hidden className="size-3" />
        {who}
        {strict && <span className="rounded-full bg-warn-bg px-1.5 text-warn-fg">{t("plan-sim::严格")}</span>}
      </span>
      <div className={cn("flex flex-col rounded-lg border border-border-soft bg-surface px-3 py-2 text-ui whitespace-pre-wrap text-ink")}>{children}</div>
    </div>
  );
}
