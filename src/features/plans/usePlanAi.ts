/**
 * 企划的一次性 AI 能力（后台任务 plan_ai，server/plans/oneshot.ts）在界面上的接线：
 *   - start：POST 发起（立即 202），之后每 1.5 秒查一次，直到做完或失败；
 *   - 打开编辑器时先取这个人在这份企划上的最近任务（GET /plans/:id/ai）：还在跑的接着等，做完的结果还能看、能应用——离开再回来不丢；
 *   - 做完时通知调用方（文案批次 / 补用途直接写了定稿 → 重新读企划）。
 * 状态都在服务端（任务进库，多节点安全）；这里只是轮询与展示。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { aiState, aiTasks, startAi, type PlanAiOp, type PlanAiTask } from "./api";

export type AiEntry = { task: PlanAiTask; input: Record<string, unknown> };
const POLL_MS = 1500;

export function usePlanAi(planId: string, onDone: (e: AiEntry) => void) {
  const [entries, setEntries] = useState<AiEntry[]>([]);
  const ref = useRef<AiEntry[]>([]);
  const done = useRef(onDone);
  done.current = onDone;
  /** 正在查的任务（上一次还没回来就不再发）与已经通知过做完的任务（只通知一次） */
  const inflight = useRef(new Set<string>());
  const notified = useRef(new Set<string>());
  const put = useCallback((next: AiEntry[]) => {
    ref.current = next;
    setEntries(next);
  }, []);
  const upsert = useCallback(
    (e: AiEntry) => {
      const rest = ref.current.filter((x) => x.task.id !== e.task.id);
      put([e, ...rest].sort((a, b) => b.task.startedAt - a.task.startedAt));
    },
    [put],
  );

  useEffect(() => {
    let alive = true;
    aiTasks(planId)
      .then((list) => alive && put(list))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [planId, put]);

  // 还在跑的轮询（一个定时器管全部）
  const running = entries.some((e) => e.task.status === "running");
  useEffect(() => {
    if (!running) return;
    let alive = true;
    const timer = setInterval(() => {
      for (const e of ref.current.filter((x) => x.task.status === "running")) {
        if (inflight.current.has(e.task.id)) continue;
        inflight.current.add(e.task.id);
        aiState(planId, e.task.id)
          .then((task) => {
            if (!alive || task.status === "running" || notified.current.has(task.id)) return;
            notified.current.add(task.id);
            const next = { ...e, task };
            upsert(next);
            done.current(next);
          })
          .catch((err: { status?: number; message?: string }) => {
            // 任务找不到了（过期）：当失败处理，界面给重试
            if (alive && err.status === 404) upsert({ ...e, task: { ...e.task, status: "failed", error: err.message ?? "", code: "plan_ai_missing" } });
          })
          .finally(() => inflight.current.delete(e.task.id));
      }
    }, POLL_MS);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [running, planId, upsert]);

  const start = useCallback(
    async (op: PlanAiOp, input: Record<string, unknown>): Promise<AiEntry> => {
      const task = await startAi(planId, op, input);
      const e = { task, input };
      upsert(e);
      return e;
    },
    [planId, upsert],
  );
  /** 应用过 / 不要了：从界面上拿掉（服务端的任务一小时后自己过期） */
  const dismiss = useCallback((taskId: string) => put(ref.current.filter((x) => x.task.id !== taskId)), [put]);
  const markApplied = useCallback((taskId: string) => put(ref.current.map((x) => (x.task.id === taskId ? { ...x, task: { ...x.task, applied: true } } : x))), [put]);
  const get = useCallback((taskId: string) => ref.current.find((x) => x.task.id === taskId) ?? null, []);
  return { entries, start, dismiss, markApplied, get };
}

export type PlanAi = ReturnType<typeof usePlanAi>;
