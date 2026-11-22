/**
 * 编辑器与发布页里这一页的 A/B 测试状态（计划 2026-11-22-ptengine-native Task 20）：没结束的那个测试（同一页同时只有一个，CP-11）、
 * 它的完整视图（设置、状态、版本 B 修订号）、「B 改了」的区块清单（对照组 = 建测试时的线上版本）、前提检查（设置抽屉的档案一行与发布前检查用）。
 * 设置改动乐观更新、失败回滚（PATCH 只在草稿时）。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import type { AbChangedBlock, AbTestPrereq, AbTestView } from "../../../shared/abtests/api.ts";
import type { AbTestSettingsPatch } from "../../../shared/abtests/schema.ts";
import type { ApiError } from "@/lib/apiClient";
import { t } from "@/lib/i18n";
import { abTestChanges, abTestPrereq, getAbTest, landingVersionSource, listPageAbTests, updateAbTest } from "./api";
import { isActiveTest } from "./model";

const CHANGED = "kumi-abtests-changed";
/**
 * 这一页的测试在别处变了（toast 里的「撤回」把刚建的测试放进回收站——toast 跟着人跳到了编辑器，建它的发布页小节已经不在）：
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
  changes: AbChangedBlock[] | null;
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
  const [changes, setChanges] = useState<AbChangedBlock[] | null>(null);
  const [prereq, setPrereq] = useState<AbTestPrereq | null>(null);
  const testRef = useRef<AbTestView | null>(null);
  testRef.current = test;

  const loadChanges = useCallback(async (id: string) => {
    try {
      const r = await abTestChanges(id);
      if (testRef.current?.id === id) setChanges(r.blocks);
    } catch {
      /* 取不到「B 改了」不挡编辑：下次保存后再取 */
    }
  }, []);

  const reload = useCallback(async () => {
    try {
      const { tests } = await listPageAbTests(pageId);
      const active = tests.find(isActiveTest) ?? null;
      const v = active ? await getAbTest(active.id) : null;
      testRef.current = v;
      setTest(v);
      setChanges(null);
      if (v) void loadChanges(v.id);
      return v;
    } catch {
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
      testRef.current = v;
      setTest(v);
      setChanges(null);
      setLoaded(true);
      void loadChanges(v.id);
    },
    [loadChanges],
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

  const patch = useCallback(async (body: { name?: string; settings?: AbTestSettingsPatch }) => {
    const before = testRef.current;
    if (!before) return false;
    const optimistic: AbTestView = { ...before, ...(body.name !== undefined ? { name: body.name } : {}), settings: { ...before.settings, ...(body.settings ?? {}) } };
    testRef.current = optimistic;
    setTest(optimistic);
    try {
      const v = await updateAbTest(before.id, body);
      // 别的改动在途时不回退到更早的值：只在还是这一次的乐观值时换上服务端的
      if (testRef.current === optimistic) {
        testRef.current = v;
        setTest(v);
      }
      return true;
    } catch (e) {
      const err = e as ApiError;
      if (testRef.current === optimistic) {
        testRef.current = before;
        setTest(before);
      }
      toast.error(err.code === "abtest_not_draft" ? t("测试已经发布，设置不能在这里改了") : t("没能保存测试设置：{error}", { error: err.message }));
      return false;
    }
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

  return { loaded, test, changes, prereq, reload, adopt, refreshChanges, refreshPrereq, setPrereq, patch, baseline };
}
