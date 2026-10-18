// 质量把关的记录（设计 §3.7「记录」）：上线后的哨兵。
//   - span：每条查过的回答一个 kumi.quality（hit = 第一项命中的检查，没有为空）；每项命中 / 判断一个 kumi.quality.<id>
//     （action、via、severity、mode、p、几个短的计数字段）。不记用户原文与回答原文。
//   - 计数：quality_total{check, action}（/metrics）；按天的 quality_daily 表（平台管理 → 回答质量，按天看命中率）。
// action：hit = 命中并补了一轮；log = 只记录（copy_absolute 0.5–0.7）；shadow = 决策服务 shadow 时「本来会命中」；
//   miss = 问了决策服务、判定没问题；failed = 决策服务超时 / 出错 / 不可用（当作没问题）；checked = 这天查过的回答数（checkId "*"）。
// 写库：内存里攒着，每 15 秒合并写一次（同一天同一项一行，n 累加）；写失败只记日志，不影响回答。
import { outsideTx, repo } from "../../db/data-source.ts";
import { QualityDaily } from "../../db/entities.ts";
import { inc } from "../../metrics.ts";
import { log } from "../../log.ts";
import type { RunRecord } from "../run-context";

export type QualityAction = "hit" | "log" | "shadow" | "miss" | "failed" | "checked";
export const QUALITY_ACTIONS: readonly QualityAction[] = ["checked", "hit", "log", "shadow", "miss", "failed"];
export type QualityEvent = { check: string; action: QualityAction; via: string; severity: string; mode?: string; p?: number; status?: string; ms?: number; detail?: Record<string, string | number | boolean> };

const FLUSH_MS = 15_000;
const pending = new Map<string, number>();
let timer: ReturnType<typeof setTimeout> | null = null;
let writing: Promise<void> = Promise.resolve();

/** UTC 日期（YYYY-MM-DD）：按天统计的键 */
export const dayOf = (at: number): string => new Date(at).toISOString().slice(0, 10);

function bump(check: string, action: QualityAction, at = Date.now()): void {
  const k = `${dayOf(at)}\0${check}\0${action}`;
  pending.set(k, (pending.get(k) ?? 0) + 1);
  if (!timer) {
    timer = setTimeout(() => void flushQualityDaily(), FLUSH_MS);
    timer.unref?.();
  }
}

/** 把攒着的计数写进 quality_daily（测试与停机时调） */
export function flushQualityDaily(): Promise<void> {
  if (timer) clearTimeout(timer);
  timer = null;
  const rows = [...pending.entries()];
  pending.clear();
  if (!rows.length) return writing;
  writing = writing.then(() =>
    outsideTx(async () => {
      for (const [k, by] of rows) {
        const [day, checkId, action] = k.split("\0");
        const r = repo(QualityDaily);
        await r.createQueryBuilder().insert().values({ day, checkId, action, n: 0 }).orIgnore().execute();
        // by 是本进程数出来的整数，不来自外部输入
        await r.createQueryBuilder().update().set({ n: () => `"n" + ${Math.floor(by)}` }).where({ day, checkId, action }).execute();
      }
    }).catch((e) => log.warn("质量把关计数写库失败", { err: e })),
  );
  return writing;
}

function span(rec: RunRecord, name: string, attributes: Record<string, unknown>): void {
  if (!rec.ctx?.workspaceId || !rec.runId) return;
  void import("../telemetry.ts")
    .then(({ recordSpan, rootSpanId }) => {
      const at = Date.now();
      recordSpan({ workspaceId: rec.ctx.workspaceId, runId: rec.runId }, { parentId: rootSpanId(rec.runId), name, attributes, startedAt: at, endedAt: at });
    })
    .catch((e) => log.warn("质量把关 span 失败", { err: e }));
}

/** 一条回答查完：第一项命中的检查（没有为 null）；retry = 补轮机会已用过，只查了正文数字 */
export function recordChecked(rec: RunRecord, hit: string | null, retry: boolean): void {
  inc("quality_total", { check: "*", action: "checked" });
  bump("*", "checked");
  span(rec, "kumi.quality", { hit: hit ?? "", retry });
}

/** 一项检查的结果（命中、只记录、shadow 时本来会命中、判断没问题、判断失败） */
export function recordQuality(rec: RunRecord, ev: QualityEvent): void {
  inc("quality_total", { check: ev.check, action: ev.action });
  bump(ev.check, ev.action);
  span(rec, `kumi.quality.${ev.check}`, {
    action: ev.action,
    via: ev.via,
    severity: ev.severity,
    ...(ev.mode ? { mode: ev.mode } : {}),
    ...(ev.status ? { status: ev.status } : {}),
    ...(ev.p !== undefined ? { p: ev.p } : {}),
    ...(ev.ms !== undefined ? { ms: Math.round(ev.ms) } : {}),
    ...(ev.detail ?? {}),
  });
}

/** 管理端：最近 days 天（UTC，含今天）每项检查每种结果每天的次数；checked 是分母 */
export async function qualityDaily(days: number, now = Date.now()): Promise<{ days: string[]; rows: { checkId: string; action: string; counts: number[] }[] }> {
  await flushQualityDaily();
  const n = Math.max(1, Math.min(31, Math.floor(days)));
  const list = Array.from({ length: n }, (_, i) => dayOf(now - (n - 1 - i) * 86_400_000));
  const found = await repo(QualityDaily).createQueryBuilder("q").where(`q.day >= :from`, { from: list[0] }).getMany();
  const by = new Map<string, number[]>();
  for (const r of found) {
    const i = list.indexOf(r.day);
    if (i < 0) continue;
    const k = `${r.checkId}\0${r.action}`;
    const counts = by.get(k) ?? Array<number>(n).fill(0);
    counts[i] += Number(r.n);
    by.set(k, counts);
  }
  return { days: list, rows: [...by.entries()].map(([k, counts]) => ({ checkId: k.split("\0")[0], action: k.split("\0")[1], counts })) };
}
