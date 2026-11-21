/**
 * 企划编辑器的数据（GET /plans/:id + PUT /plans/:id/draft）：
 *   - 人的每次改动（改一个字段、标一条文案、采用候选、应用 AI 结果）都是一笔条件写（baseRev = 现在的修订号），服务端记一笔可撤回的修订；
 *     先在界面上立即换上（即时反馈），失败时退回原样并说明；改动排队一个接一个写，不会拿旧修订号去写；
 *   - 别处先改了（409 stale_rev）：不覆盖，重新载入并提示；
 *   - AI 在会话里交了候选或改了定稿（module_edited）、别的标签页改了：重新载入（候选、缺项、过时都由服务端算）；
 *   - 撤回 = 回到最近一笔之前（服务端再写一笔，仍可再撤回）。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { t } from "@/lib/i18n";
import { onModuleEdited } from "@/features/modules/moduleEvents";
import type { PlanDraft } from "../../../shared/plans/schema.ts";
import { getPlan, listRevisions, restoreRevision, saveDraft, type PlanRecord } from "./api";
import { undoTargets } from "./model";

export type PlanLoad = { status: "loading" } | { status: "ready" } | { status: "error"; message: string; notFound: boolean };
export type SaveState = "idle" | "saving" | "saved" | "failed";
type Patch = { intake?: PlanDraft["intake"]; messaging?: PlanDraft["messaging"]; outline?: PlanDraft["outline"]; wireframe?: PlanDraft["wireframe"] };

export function usePlan(id: string) {
  const [record, setRecordState] = useState<PlanRecord | null>(null);
  const [load, setLoad] = useState<PlanLoad>({ status: "loading" });
  const [save, setSave] = useState<SaveState>("idle");
  const ref = useRef<PlanRecord | null>(null);
  const setRecord = useCallback((r: PlanRecord | null) => {
    ref.current = r;
    setRecordState(r);
  }, []);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const seq = useRef(0);

  const reload = useCallback(async () => {
    const my = ++seq.current;
    try {
      const r = await getPlan(id);
      if (my === seq.current) {
        setRecord(r);
        setLoad({ status: "ready" });
      }
      return r;
    } catch (e) {
      const err = e as { status?: number; message?: string };
      if (my === seq.current && !ref.current) setLoad({ status: "error", message: err.message ?? "", notFound: err.status === 404 });
      throw e;
    }
  }, [id, setRecord]);
  useEffect(() => {
    setLoad({ status: "loading" });
    setRecord(null);
    void reload().catch(() => {});
  }, [reload, setRecord]);
  // AI 交了候选 / 改了定稿、别的标签页改了：重新读（候选、缺项、过时由服务端算）
  useEffect(() => onModuleEdited(id, () => void reload().catch(() => {})), [id, reload]);

  /** 排队执行写操作：一个写完再写下一个，用的总是最新的修订号 */
  const enqueue = useCallback(<T,>(fn: () => Promise<T>): Promise<T> => {
    const p = queue.current.then(fn, fn);
    queue.current = p.catch(() => {});
    return p;
  }, []);

  const conflict = useCallback(async () => {
    toast.warning(t("这份企划在别处改过了，已载入最新内容，刚才那一下没有保存"));
    await reload().catch(() => {});
  }, [reload]);

  /**
   * 改定稿的一部分：先在界面上换上，再写；失败退回并说明。返回是否写成。
   * make 拿到的是写的那一刻的最新草稿（排队期间别的改动已经写进去了）。
   */
  const edit = useCallback(
    (make: (d: PlanDraft) => Patch | null): Promise<boolean> =>
      enqueue(async () => {
        const cur = ref.current;
        if (!cur) return false;
        const patch = make(cur.draft);
        if (!patch) return false;
        const before = cur;
        setRecord({ ...cur, draft: { ...cur.draft, ...patch } });
        setSave("saving");
        try {
          const r = await saveDraft(id, cur.draftRev, patch);
          if (ref.current) setRecord({ ...ref.current, draft: r.draft, draftRev: r.rev });
          setSave("saved");
          // 候选是否作废、缺项、进度都跟着变：后台再读一次（不挡下一笔）
          void reload().catch(() => {});
          return true;
        } catch (e) {
          const err = e as { status?: number; message?: string };
          setSave("failed");
          if (err.status === 409) {
            await conflict();
            return false;
          }
          setRecord(before);
          toast.error(t("没保存上：{error}", { error: err.message ?? "" }));
          return false;
        }
      }),
    [enqueue, id, setRecord, reload, conflict],
  );

  /** 换上服务端刚写好的定稿（采用候选、应用 AI 结果之后），再读一次拿到候选与缺项 */
  const adoptServer = useCallback(
    (rev: number, draft: PlanDraft) => {
      if (ref.current) setRecord({ ...ref.current, draft, draftRev: rev });
      void reload().catch(() => {});
    },
    [setRecord, reload],
  );

  /**
   * 撤回 / 重做（人改的、AI 采用的都算）：沿修订链找目标（model.ts undoTargets，跳过撤回本身与已经撤过的），
   * 回到它之前 = 再写一笔（带 restoredFrom），所以 ⌘Z 连按一笔一笔往回撤，⌘⇧Z 把撤掉的恢复。
   */
  const step = useCallback(
    (dir: "undo" | "redo"): Promise<boolean> =>
      enqueue(async () => {
        const cur = ref.current;
        if (!cur) return false;
        try {
          const revs = await listRevisions(id);
          const target = undoTargets(revs)[dir];
          const row = revs.find((r) => r.rev === target);
          if (target === null || !row) {
            toast.info(dir === "undo" ? t("还没有可以撤回的改动") : t("没有可以重做的改动"));
            return false;
          }
          const r = await restoreRevision(id, target, cur.draftRev, true);
          adoptServer(r.rev, r.draft);
          // 重做的那一笔是「回到「X」之前」：提示里说被恢复的那一笔
          const redone = dir === "redo" ? revs.find((x) => x.rev === row.restoredFrom) : null;
          toast.success(dir === "undo" ? t("已撤回「{label}」", { label: row.label }) : t("已重做「{label}」", { label: redone?.label ?? row.label }));
          return true;
        } catch (e) {
          const err = e as { status?: number; message?: string };
          if (err.status === 409) await conflict();
          else toast.error(t("没能撤回：{error}", { error: err.message ?? "" }));
          return false;
        }
      }),
    [enqueue, id, adoptServer, conflict],
  );
  const undo = useCallback(() => step("undo"), [step]);
  const redo = useCallback(() => step("redo"), [step]);

  /** 回到某一笔之前（修订记录里点的） */
  const restore = useCallback(
    (rev: number, label: string): Promise<boolean> =>
      enqueue(async () => {
        const cur = ref.current;
        if (!cur) return false;
        try {
          const r = await restoreRevision(id, rev, cur.draftRev);
          adoptServer(r.rev, r.draft);
          toast.success(t("已回到「{label}」之前", { label }));
          return true;
        } catch (e) {
          const err = e as { status?: number; message?: string };
          if (err.status === 409) await conflict();
          else toast.error(t("没能回到这一笔之前：{error}", { error: err.message ?? "" }));
          return false;
        }
      }),
    [enqueue, id, adoptServer, conflict],
  );

  /** 写操作之后再读（用于不经 edit 的写：采用、丢弃、存回本体） */
  const run = enqueue;
  const current = useCallback(() => ref.current, []);
  return { record, load, save, reload, edit, adoptServer, undo, redo, restore, run, current, conflict, setRecord };
}

export type PlanState = ReturnType<typeof usePlan>;
