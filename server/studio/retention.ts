// 数据保留期清理（生产加固 2026-10-07，审查 D2）：事件 / 追踪 / 运行命令 / 幂等记录随运行无限增长，过期令牌也从不删除。
//   - 结束了且早于 RETENTION_DAYS（默认 90 天）的运行：删它的 events、spans、run_commands、idempotency；runs 行保留作历史统计；
//   - 过期的登录会话、OAuth state、应用令牌、过期 30 天以上的邀请；
//   - 审计日志不删。
// 按批次删（每批 500 个运行），游标记在 system_meta，下次从上次停下的地方继续，不会每次重扫全表。
// 多个实例同时跑也安全（删除幂等）；默认每 6 小时一次（带抖动），由 server/index.ts 在就绪后启动。
import { In, IsNull, LessThan, MoreThan } from "typeorm";
import { repo } from "../db/data-source.ts";
import { AppTokens, AuthSessions, Events, Idempotency, Invites, OAuthStates, RunCommands, Runs, Spans, SystemMeta } from "../db/entities.ts";
import { now } from "../store";
import { RUNNING_STATUSES } from "./instance";

const CURSOR = "retention_runs_cursor";
const DAY = 86_400_000;

export async function runRetention(o: { days?: number; batch?: number } = {}): Promise<{ runs: number; expired: number }> {
  const days = o.days ?? (Number(process.env.RETENTION_DAYS) || 90);
  const batch = o.batch ?? 500;
  const cutoff = now() - days * DAY;
  // 游标是 (createdAt, id)：同一毫秒创建的多个运行跨批次也不会被跳过
  const saved = String((await repo(SystemMeta).findOneBy({ key: CURSOR }))?.value || "0|");
  let cursor = Number(saved.split("|")[0]) || 0;
  let cursorId = saved.split("|")[1] ?? "";
  let runs = 0;
  for (;;) {
    // 按创建时间顺序往前推；遇到还在跑的运行就停在它前面（它结束后下次再清，不会被游标跳过）
    const rows = await repo(Runs).find({
      where: [{ createdAt: MoreThan(cursor) as never }, { createdAt: cursor as never, id: MoreThan(cursorId) }],
      select: { id: true, createdAt: true, status: true },
      order: { createdAt: "ASC", id: "ASC" },
      take: batch,
    });
    const due: typeof rows = [];
    let blocked = false;
    for (const r of rows) {
      if (Number(r.createdAt) >= cutoff || RUNNING_STATUSES.includes(r.status)) {
        blocked = true;
        break;
      }
      due.push(r);
    }
    if (due.length) {
      const ids = due.map((r) => r.id);
      await repo(Events).delete({ runId: In(ids) });
      await repo(Spans).delete({ runId: In(ids) });
      await repo(RunCommands).delete({ runId: In(ids) });
      await repo(Idempotency).delete({ runId: In(ids) });
      runs += ids.length;
      cursor = Number(due[due.length - 1].createdAt);
      cursorId = due[due.length - 1].id;
      await repo(SystemMeta).upsert({ key: CURSOR, value: `${cursor}|${cursorId}`, updatedAt: now() }, ["key"]);
    }
    if (blocked || rows.length < batch) break;
  }
  const t = now();
  let expired = 0;
  expired += (await repo(AuthSessions).delete({ expiresAt: LessThan(t) })).affected ?? 0;
  expired += (await repo(OAuthStates).delete({ expiresAt: LessThan(t) })).affected ?? 0;
  expired += (await repo(AppTokens).delete({ expiresAt: LessThan(t) })).affected ?? 0;
  expired += (await repo(Invites).delete({ expiresAt: LessThan(t - 30 * DAY), acceptedAt: IsNull() })).affected ?? 0;
  // 起运行前就中断留下的幂等空占位
  expired += (await repo(Idempotency).delete({ runId: IsNull(), createdAt: LessThan(t - 3600_000) })).affected ?? 0;
  return { runs, expired };
}

let timer: ReturnType<typeof setTimeout> | undefined;
/** 定期清理（就绪后调用一次）。第一次在启动后 5–15 分钟，之后每 6 小时左右。 */
export function startRetention(): () => void {
  const schedule = (ms: number) => {
    timer = setTimeout(() => {
      void runRetention()
        .then((r) => r.runs + r.expired > 0 && console.log(`[retention] 清理了 ${r.runs} 个过期运行的明细、${r.expired} 条过期令牌 / 会话`))
        .catch((e) => console.warn("[retention] 清理失败：" + (e instanceof Error ? e.message : String(e))))
        .finally(() => schedule(6 * 3600_000 + Math.random() * 1800_000));
    }, ms);
    timer.unref();
  };
  if (!timer) schedule(5 * 60_000 + Math.random() * 600_000);
  return () => timer && clearTimeout(timer);
}
