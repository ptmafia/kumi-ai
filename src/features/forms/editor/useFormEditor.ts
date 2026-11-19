/**
 * 表单编辑器的状态（设计 docs/superpowers/specs/2026-11-18-official-modules-design.md §6.4、§7）：
 *   - 草稿：useModuleDraft（服务端草稿是唯一真相；防抖 800ms 自动保存 PUT /forms/:id/draft { baseRev }；409 进冲突）；
 *   - 撤销栈：编辑器自己的历史（history.ts），AI 应用的那一步也进栈，⌘Z 撤完照常自动保存；
 *   - AI 改好一笔（module_edited 带整份 form）：rev 正好接上就换上新草稿（adopt），对不上（跳号）就整份重载，不尝试修补；
 *   - 只读：查看者 / 没有这份表单的编辑权限、AI 这一轮在跑（AI 锁定）、冲突待重载。
 */
import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import type { FormDef, Locale } from "../../../../shared/forms/form.ts";
import type { FormRecord } from "../../../../shared/forms/api.ts";
import { canEdit as canEditRole } from "@/app/permissions";
import { useModuleDraft } from "@/features/modules/useModuleDraft";
import type { ModuleEditedEvent } from "@/features/modules/moduleEvents";
import { getForm, saveFormDraft } from "../api";
import { historyPush, historyRedo, historyUndo, initialHistory, type History } from "./history";

export type Selection = { kind: "form" | "welcome" | "step" | "question" | "note" | "ending"; id: string } | null;

export function useFormEditor(id: string, role: Parameters<typeof canEditRole>[0]) {
  const [record, setRecord] = useState<FormRecord | null>(null);
  const [loadError, setLoadError] = useState<{ status?: number; message: string } | null>(null);
  const load = useCallback(async () => {
    try {
      const r = await getForm(id);
      setRecord(r);
      setLoadError(null);
      return { rev: r.draftRev, value: r.draft };
    } catch (e) {
      const err = e as { status?: number; message?: string };
      setLoadError({ status: err.status, message: err.message ?? "" });
      throw e;
    }
  }, [id]);
  const save = useCallback((baseRev: number, def: FormDef) => saveFormDraft(id, baseRev, def), [id]);
  const draft = useModuleDraft<FormDef>(load, save);

  const history = useRef<History<FormDef>>(initialHistory());
  const [, bump] = useReducer((x: number) => x + 1, 0);
  const [running, setRunning] = useState(false);
  // 按下发送到运行真正开始之间也锁着（pending）；运行开始后交给 running。运行一直没起来（网络、额度）时 20 秒后自动解锁
  const [pending, setPending] = useState(false);
  const pendingTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearPending = useCallback(() => {
    if (pendingTimer.current) clearTimeout(pendingTimer.current);
    pendingTimer.current = null;
    setPending(false);
  }, []);
  const setAiRunning = useCallback(
    (v: boolean) => {
      setRunning(v);
      if (v) clearPending();
    },
    [clearPending],
  );
  useEffect(() => clearPending, [clearPending]);
  const aiRunning = running || pending;
  const canEdit = canEditRole(role) && (record?.permission === "edit" || record?.permission === "manage");
  const readOnly = !canEdit || aiRunning || draft.status === "conflict";

  // 编辑语言：默认语言下改结构；切到别的语言时只填译文（增删题目、排序在默认语言下做）
  const [editLocale, setEditLocale] = useState<Locale | null>(null);
  const value = draft.value;
  const locale: Locale = value && editLocale && value.locales.includes(editLocale) ? editLocale : (value?.defaultLocale ?? "zh-CN");
  const translating = !!value && locale !== value.defaultLocale;

  const latest = useRef(value);
  latest.current = value;
  /** 改一下：fn 返回新表单（不改传入的）；key 相同的连续输入在撤销栈里并成一步 */
  const update = useCallback(
    (fn: (f: FormDef) => FormDef, key?: string) => {
      const cur = latest.current;
      if (!cur || readOnly) return;
      const next = fn(cur);
      if (next === cur) return;
      history.current = historyPush(history.current, cur, { key, at: Date.now() });
      latest.current = next;
      draft.setValue(next);
    },
    [readOnly, draft],
  );

  const undo = useCallback(() => {
    const cur = latest.current;
    if (!cur || readOnly) return false;
    const r = historyUndo(history.current, cur);
    if (!r) return false;
    history.current = r.history;
    latest.current = r.value;
    draft.setValue(r.value);
    return true;
  }, [readOnly, draft]);
  const redo = useCallback(() => {
    const cur = latest.current;
    if (!cur || readOnly) return false;
    const r = historyRedo(history.current, cur);
    if (!r) return false;
    history.current = r.history;
    latest.current = r.value;
    draft.setValue(r.value);
    return true;
  }, [readOnly, draft]);

  const reload = useCallback(async () => {
    history.current = initialHistory();
    await draft.reload();
    bump();
  }, [draft]);

  /**
   * AI 改好了一笔：接得上就换上（进撤销栈）；本地还有没存的改动时交给草稿状态机（adopt 会进冲突，横幅给「重新载入」，不悄悄丢掉）；
   * 跳号（中间漏了一笔）就整份重载。
   */
  const onEdited = useCallback(
    (e: ModuleEditedEvent) => {
      const cur = latest.current;
      if (!e.form || !cur) return void reload().catch(() => {});
      if (e.rev <= draft.rev) return;
      if (draft.status === "dirty" || draft.status === "saving") return draft.adopt(e.rev, e.form as FormDef);
      if (e.baseRev !== draft.rev) return void reload().catch(() => {});
      history.current = historyPush(history.current, cur, { at: Date.now() });
      latest.current = e.form as FormDef;
      draft.adopt(e.rev, e.form as FormDef);
    },
    [draft, reload],
  );

  /** AI 面板发消息前：先存掉没存的改动，再从按下发送那一刻起锁住编辑器（运行状态由面板接着报） */
  const beforeSend = useCallback(async () => {
    await draft.flush();
    if (pendingTimer.current) clearTimeout(pendingTimer.current);
    pendingTimer.current = setTimeout(clearPending, 20_000);
    setPending(true);
  }, [draft, clearPending]);

  // 换了表单：撤销栈清空
  useEffect(() => {
    history.current = initialHistory();
  }, [id]);

  return {
    record,
    setRecord,
    loadError,
    draft,
    value,
    update,
    undo,
    redo,
    canUndo: history.current.past.length > 0,
    canRedo: history.current.future.length > 0,
    reload,
    onEdited,
    beforeSend,
    /** 发出去了但没开始（建会话失败等）：立即解锁 */
    sendFailed: clearPending,
    aiRunning,
    setAiRunning,
    canEdit,
    readOnly,
    locale,
    setEditLocale,
    translating,
  };
}

export type FormEditor = ReturnType<typeof useFormEditor>;
