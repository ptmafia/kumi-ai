import { useCallback, useEffect, useRef, useState } from "react";
import type { CodeSnippet } from "./model";

/**
 * 代码标签列表的落库流程（文件夹对话框与编辑器「代码」分区共用）：没有「最后统一保存」，每个动作各自整份落库。
 *
 * - 显示的列表 = 服务端最近一次确认的那份（persisted）上依次叠加还没落库的动作（ops）。拨开关、拖顺序、删除点下即动（乐观），
 *   失败时只撤掉这一个动作（其它排着的照常）——不会把别的动作一起回滚，也不会把没存上的改动顺手存进去。
 * - 写串行：每个动作排在上一个之后，轮到自己时才在「当时的 persisted」上算出整份（整份覆盖，拿点击那一刻的快照去写会把前面的改动盖回去）。
 * - 连点不丢：不是「有人在跑就拒绝」的锁，一个都不丢，依次执行。
 * - persist 抛错 = 这个动作没存上；抛 { silent: true } 的（用户在确认框里取消）不提示。
 */
export type CodeOp = { key: number; apply: (list: CodeSnippet[]) => CodeSnippet[] };

export function useCodeList(o: { persist: (next: CodeSnippet[]) => Promise<CodeSnippet[]>; onError: (e: unknown) => void }) {
  const [persisted, setPersistedState] = useState<CodeSnippet[]>([]);
  const persistedRef = useRef<CodeSnippet[]>([]);
  const [ops, setOps] = useState<CodeOp[]>([]);
  const chain = useRef<Promise<unknown>>(Promise.resolve());
  const seq = useRef(0);
  const gen = useRef(0);
  const persistRef = useRef(o.persist);
  persistRef.current = o.persist;
  const onErrorRef = useRef(o.onError);
  onErrorRef.current = o.onError;

  const setPersisted = useCallback((list: CodeSnippet[]) => {
    persistedRef.current = list;
    setPersistedState(list);
  }, []);

  /** 换了对象（另一个文件夹 / 页面）或重新载入：清掉排队的动作（还在飞的写回来也不再改这份列表） */
  const reset = useCallback(
    (list: CodeSnippet[]) => {
      gen.current++;
      chain.current = Promise.resolve();
      setOps([]);
      setPersisted(list);
    },
    [setPersisted],
  );

  /**
   * 一个动作：apply 在轮到它时作用于当时的 persisted，算出整份交给 persist。optimistic：点下就显示（开关、顺序、删除）；
   * 否则等落库（编辑弹层：按钮转圈，成功才回列表）。返回有没有存上。
   */
  const commit = useCallback((apply: (list: CodeSnippet[]) => CodeSnippet[], optimistic = true): Promise<boolean> => {
    const key = ++seq.current;
    const mine = gen.current;
    if (optimistic) setOps((x) => [...x, { key, apply }]);
    const run = chain.current.then(async () => {
      if (mine !== gen.current) return false;
      const next = apply(persistedRef.current);
      try {
        const saved = await persistRef.current(next);
        if (mine !== gen.current) return false;
        setPersisted(saved);
        return true;
      } catch (e) {
        if (mine === gen.current && !(e as { silent?: boolean })?.silent) onErrorRef.current(e);
        return false;
      } finally {
        if (optimistic) setOps((x) => x.filter((op) => op.key !== key));
      }
    });
    chain.current = run.catch(() => undefined);
    return run;
  }, [setPersisted]);

  const entries = ops.reduce((list, op) => op.apply(list), persisted);
  const busy = ops.length > 0;
  useEffect(() => () => void gen.current++, []);
  return { entries, persisted, busy, commit, reset, setPersisted };
}
