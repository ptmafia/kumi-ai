/**
 * 编辑器、发布页与「优化」页签里这一页的 A/B 测试状态（计划 2026-11-22-ptengine-native Task 20）：没结束的那个测试（同一页同时只有一个，CP-11）、
 * 它的完整视图（设置、状态、版本 B 修订号）、「B 改了」的区块清单（对照组 = 建测试时的线上版本）、前提检查（设置抽屉的档案一行与发布前检查用）。
 * 设置改动乐观更新、失败回滚（PATCH 只在草稿时）。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import type { AbChangedBlock, AbTestPrereq, AbTestSummary, AbTestView } from "../../../shared/abtests/api.ts";
import type { AbTestSettingsPatch } from "../../../shared/abtests/schema.ts";
import type { ApiError } from "@/lib/apiClient";
import { t } from "@/lib/i18n";
import { abTestChanges, abTestPrereq, type AbChanges, getAbTest, landingVersionSource, listPageAbTests, updateAbTest } from "./api";
import { isActiveTest } from "./model";

const CHANGED = "kumi-abtests-changed";
/**
 * 这一页的测试在别处变了（toast 里的「撤回」把刚建的测试放进回收站——toast 跟着人跳到了编辑器，建它的「优化」页签已经不在）：
 * 告诉打开着的编辑器 / 发布页重新取。
 */
export function notifyAbTestsChanged(pageId: string): void {
  window.dispatchEvent(new CustomEvent(CHANGED, { detail: pageId }));
}

export type AbTests = {
  /** 列表取到了（取不到也算取过：当作没有测试，入口照常可用） */
  loaded: boolean;
  /** 没结束的测试（完整视图）；没有为 null */
  test: AbTestView | null;
  /** 这一页已经结束的测试（已推全 / 保留原版 / 已停止），新的在前（「优化」页签的「已结束」列表）；没取到为空 */
  ended: AbTestSummary[];
  /** 列表这次没取到（「优化」页签写原因、给重试，不说成「还没有做过」）；取到了为 null */
  error: string | null;
  changes: AbChangedBlock[] | null;
  /** 版本 B 现在发布不了的原因与对照组是否过时（GET /ab-tests/:id/changes 的其余字段）；没取到为 null */
  health: Omit<AbChanges, "blocks"> | null;
  prereq: AbTestPrereq | null;
  /** 重新取列表与视图（新建、撤回、别处改过之后） */
  reload: () => Promise<AbTestView | null>;
  /** 换上刚建好的测试（不用再取一次） */
  adopt: (v: AbTestView) => void;
  refreshChanges: () => void;
  refreshPrereq: () => Promise<void>;
  setPrereq: (p: AbTestPrereq) => void;
  /** 改名 / 改设置：乐观更新，失败回滚并提示 */
  patch: (body: { name?: string; settings?: AbTestSettingsPatch }) => Promise<boolean>;
  /** 建测试时线上版本的源（「和原版对照」「还原成原版」用；取一次） */
  baseline: () => Promise<string | null>;
};

export function useAbTests(pageId: string): AbTests {
  const [loaded, setLoaded] = useState(false);
  const [test, setTest] = useState<AbTestView | null>(null);
  const [ended, setEnded] = useState<AbTestSummary[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [changes, setChanges] = useState<AbChangedBlock[] | null>(null);
  const [health, setHealth] = useState<Omit<AbChanges, "blocks"> | null>(null);
  const [prereq, setPrereq] = useState<AbTestPrereq | null>(null);
  const testRef = useRef<AbTestView | null>(null);
  testRef.current = test;
  /** 服务端最后确认的那一份（改设置失败时按它退回）与改设置的顺序队列 */
  const confirmed = useRef<AbTestView | null>(null);
  const queue = useRef<Promise<unknown>>(Promise.resolve());

  const loadChanges = useCallback(async (id: string) => {
    try {
      const r = await abTestChanges(id);
      if (testRef.current?.id === id) {
        setChanges(r.blocks);
        const { blocks: _b, ...rest } = r;
        setHealth(rest);
      }
    } catch {
      /* 取不到「B 改了」不挡编辑：下次保存后再取 */
    }
  }, []);

  const reload = useCallback(async () => {
    try {
      const { tests } = await listPageAbTests(pageId);
      const active = tests.find(isActiveTest) ?? null;
      setEnded(tests.filter((x) => !isActiveTest(x)).sort((a, b) => b.updatedAt - a.updatedAt));
      const v = active ? await getAbTest(active.id) : null;
      testRef.current = v;
      confirmed.current = v;
      setTest(v);
      setChanges(null);
      setError(null);
      if (v) void loadChanges(v.id);
      return v;
    } catch (e) {
      setError((e as Error).message);
      return testRef.current;
    } finally {
      setLoaded(true);
    }
  }, [pageId, loadChanges]);
  useEffect(() => void reload(), [reload]);
  useEffect(() => {
    const on = (e: Event) => (e as CustomEvent<string>).detail === pageId && void reload();
    window.addEventListener(CHANGED, on);
    return () => window.removeEventListener(CHANGED, on);
  }, [pageId, reload]);

  const adopt = useCallback(
    (v: AbTestView) => {
      // 测试结束了（停止了）：这一页没有没结束的测试了，重新取（「上次的 A/B 测试」那一行）
      if (!isActiveTest(v)) return void reload();
      testRef.current = v;
      confirmed.current = v;
      setTest(v);
      setChanges(null);
      setLoaded(true);
      void loadChanges(v.id);
    },
    [loadChanges, reload],
  );

  // 「B 改了」随版本 B 保存变：停 500ms 再取（自动保存很频繁）
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const refreshChanges = useCallback(() => {
    const id = testRef.current?.id;
    if (!id) return;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void loadChanges(id), 500);
  }, [loadChanges]);
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);

  const refreshPrereq = useCallback(async () => {
    try {
      setPrereq(await abTestPrereq(pageId));
    } catch {
      /* 前提没取到：发布前检查停在「正在检查」，下次打开抽屉再取 */
    }
  }, [pageId]);
  const testId = test?.id ?? null;
  useEffect(() => {
    if (testId) void refreshPrereq();
  }, [testId, refreshPrereq]);

  /**
   * 改设置：乐观更新、按顺序一笔一笔发（不会出现后发的先到、把先改的盖掉）；某一笔失败只把它改的那几项退回到服务端最后确认的值，
   * 其他已经改了的项不动。
   */
  const patch = useCallback((body: { name?: string; settings?: AbTestSettingsPatch }) => {
    const cur = testRef.current;
    if (!cur) return Promise.resolve(false);
    if (!confirmed.current || confirmed.current.id !== cur.id) confirmed.current = cur;
    const optimistic: AbTestView = { ...cur, ...(body.name !== undefined ? { name: body.name } : {}), settings: { ...cur.settings, ...(body.settings ?? {}) } };
    testRef.current = optimistic;
    setTest(optimistic);
    const run = queue.current.then(async () => {
      try {
        const v = await updateAbTest(cur.id, body);
        confirmed.current = v;
        // 后面还有没确认的乐观改动：只把服务端的版本号类字段换上，乐观值保留
        if (testRef.current?.id === v.id) {
          const now = testRef.current;
          const merged: AbTestView = { ...v, name: now.name, settings: now.settings };
          testRef.current = merged;
          setTest(merged);
        }
        return true;
      } catch (e) {
        const err = e as ApiError;
        const base = confirmed.current;
        const now = testRef.current;
        if (base && now && now.id === base.id) {
          const keys = Object.keys(body.settings ?? {}) as (keyof AbTestView["settings"])[];
          const settings = { ...now.settings };
          for (const k of keys) (settings as Record<string, unknown>)[k] = base.settings[k];
          const back: AbTestView = { ...now, ...(body.name !== undefined ? { name: base.name } : {}), settings };
          testRef.current = back;
          setTest(back);
        }
        toast.error(err.code === "abtest_not_draft" ? t("测试已经发布，设置不能在这里改了") : t("没能保存测试设置：{error}", { error: err.message }));
        return false;
      }
    });
    queue.current = run.catch(() => false);
    return run;
  }, []);

  const base = useRef<{ key: string; src: Promise<string | null> } | null>(null);
  const baseline = useCallback(() => {
    const v = testRef.current;
    if (!v) return Promise.resolve(null);
    const key = `${v.id}:${v.baseVersion}`;
    if (base.current?.key !== key)
      base.current = {
        key,
        src: landingVersionSource(pageId, v.baseVersion).then(
          (r) => r.source,
          () => ((base.current = null), null),
        ),
      };
    return base.current.src;
  }, [pageId]);

  return { loaded, test, ended, error, changes, health, prereq, reload, adopt, refreshChanges, refreshPrereq, setPrereq, patch, baseline };
}
