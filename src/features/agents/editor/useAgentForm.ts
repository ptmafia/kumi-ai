/**
 * 编辑器的表单状态（spec §9.4、§9.5，裁定 M2-2）。
 * - base：表单打开或上次合并 / 保存时的服务端版本；draft：正在编辑的内容；dirty = isDirty(base, draft)。
 * - 别处保存了新版本（另一个标签页、调试栏里勾"以后自动允许"、回滚……）：bootstrap 刷新后 original.updatedAt 变了，
 *   就用 rebaseDraft 合并进来；两边都改了的字段记下来，保存时再问。合并改到了本地没改过的字段时提示一句
 *   "已载入别处保存的新版本"（只动了免审批白名单的不提示）。
 * - 保存的编排（保存前复查、改拉资源表、合并、冲突确认）在 ./saveFlow 里，依赖由这里注入（终审 I2）。
 * - accounted（见下）记着这个表单自己已经处理过的 updatedAt，bootstrap 刷新带来同一个值时跳过合并——
 *   不依赖时钟单调，也不假设各处 refresh() 请求谁先谁后落地。
 * - 这个文件会 import @/api，不能在 node 测试里加载；纯逻辑在 ../model、../merge、./saveFlow 里测。
 */
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { api, post, put } from "@/api";
import type { AgentConfig, Bootstrap, Resource } from "../../../../shared/types";
import { conflictLabels, rebaseDraft } from "../merge";
import { draftFromResource, isDirty, newAgentDraft, validateAgent, visibleErrors, type AgentDraft, type DraftKey } from "../model";
import { saveAgentFlow, worthAnnouncing } from "./saveFlow";

export function useAgentForm({
  original,
  isNew,
  resources,
  refresh,
  askOverwrite,
  onInvalid,
}: {
  original: Resource<AgentConfig> | undefined;
  isNew: boolean;
  resources: Resource[];
  refresh: () => Promise<void>;
  /** 保存前发现别处也改了同一批字段：返回 true 继续保存（覆盖），false 取消 */
  askOverwrite: (keys: DraftKey[]) => Promise<boolean>;
  /** 校验没过：页面滚动并聚焦到这个字段 */
  onInvalid: (field: string) => void;
}) {
  const [base, setBaseState] = useState<AgentDraft>(() => (original ? draftFromResource(original) : newAgentDraft()));
  const [draft, setDraftState] = useState<AgentDraft>(base);
  // base / draft 的同步镜像：保存编排在 await 之后要读"这一刻"的草稿（F2）。所有写入都经过下面两个 setter，镜像与 state 始终一致
  const baseRef = useRef(base);
  const draftRef = useRef(draft);
  const setBase = (b: AgentDraft) => {
    baseRef.current = b;
    setBaseState(b);
  };
  const setDraft = (d: AgentDraft) => {
    draftRef.current = d;
    setDraftState(d);
  };
  const [stamp, setStamp] = useState<number | null>(original?.updatedAt ?? null);
  const [conflicts, setConflicts] = useState<DraftKey[]>([]);
  const [touched, setTouched] = useState<ReadonlySet<string>>(() => new Set());
  const [submitted, setSubmitted] = useState(false);
  const [saving, setSaving] = useState(false);
  // 同步的"保存中"：连点两次「保存」时第二次还等不到重新渲染
  const savingRef = useRef(false);
  // 这个表单已经处理过的 updatedAt（初始版本、保存前复查、保存成功、回滚都会记进来）。
  // bootstrapLoader 本身已经有"只有最新请求才生效"的闸门，不会把过期响应套用到 state 上；
  // 但保存前发现新版本时会 void refresh()（不等待），这次刷新拿到的 bootstrap 快照
  // 仍然可能比本地"已经用同一个时间戳处理过一次"的时刻更晚落地。用一个"见过的时间戳"集合而不是
  // 时间戳大小比较：只要这个 updatedAt 是本表单自己在别处（复查 / 保存 / 回滚）已经处理过的，
  // 这次 bootstrap 刷新带来的合并就跳过——不依赖时钟单调，也不需要猜请求谁先谁后落地。
  const accounted = useRef<Set<number>>(new Set(original ? [original.updatedAt] : []));

  const latestStamp = original?.updatedAt ?? null;
  useEffect(() => {
    if (!original || latestStamp === null || accounted.current.has(latestStamp)) return;
    accounted.current.add(latestStamp);
    const latest = draftFromResource(original);
    const r = rebaseDraft(base, draft, latest);
    setBase(latest);
    setDraft(r.draft);
    setStamp(latestStamp);
    if (r.conflicts.length) {
      setConflicts((c) => [...new Set([...c, ...r.conflicts])]);
      toast.warning(`这个 Agent 在别处保存了新版本。你改过的${conflictLabels(r.conflicts)}保留了你的内容，其余字段已更新为最新。`);
    } else if (worthAnnouncing(r.adopted)) toast.info("已载入别处保存的新版本");
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只在服务端版本变化时合并一次
  }, [latestStamp]);

  const dirty = isDirty(base, draft);
  const errors = validateAgent(draft, { resources });
  const shown = visibleErrors(errors, touched, submitted);

  const set = <K extends DraftKey>(key: K, value: AgentDraft[K]) => setDraft({ ...draftRef.current, [key]: value });
  const touch = (field: string) => setTouched((t) => (t.has(field) ? t : new Set([...t, field])));

  /** 保存成功返回服务端的新资源；校验没过、用户取消覆盖、请求失败都返回 null（失败时已经 toast）。 */
  const save = async (): Promise<Resource<AgentConfig> | null> => {
    if (savingRef.current || (!isNew && !original)) return null;
    setSubmitted(true);
    const r = await saveAgentFlow(
      {
        get: (id) => api<Resource<AgentConfig>>(`/resources/${id}`),
        getResources: () => api<Resource[]>("/resources"),
        put: (id, body) => put<Resource<AgentConfig>>(`/resources/${id}`, body),
        post: (body) => post<Resource<AgentConfig>>("/resources", body),
        refresh,
        askOverwrite,
        readDraft: () => draftRef.current,
        update: (p) => {
          if (p.base) setBase(p.base);
          if (p.draft) setDraft(p.draft);
          if (p.stamp !== undefined) setStamp(p.stamp);
          if (p.conflicts) setConflicts(p.conflicts);
        },
        account: (t) => void accounted.current.add(t),
        begin: () => {
          savingRef.current = true;
          setSaving(true);
        },
        onInvalid,
        notify: (kind, m) => void (kind === "info" ? toast.info(m) : toast.error(m)),
      },
      { original, base, draft, stamp, conflicts, resources },
    );
    savingRef.current = false;
    setSaving(false);
    if (!r.ok) return null;
    setSubmitted(false);
    setTouched(new Set());
    toast.success("Agent 已保存");
    return r.saved;
  };

  const discard = () => {
    setDraft(base);
    setConflicts([]);
    setSubmitted(false);
    setTouched(new Set());
  };
  /** 用一份新的表单内容替换（历史版本"载入到编辑器"），不改 base，所以会出现未保存更改。 */
  const replaceDraft = (d: AgentDraft) => {
    setDraft(d);
    setSubmitted(false);
  };
  /** 以服务端返回的资源为准重置（回滚之后）。 */
  const resetTo = (r: Resource<AgentConfig>) => {
    accounted.current.add(r.updatedAt);
    const n = draftFromResource(r);
    setBase(n);
    setDraft(n);
    setStamp(r.updatedAt);
    setConflicts([]);
    setSubmitted(false);
    setTouched(new Set());
  };

  return { draft, dirty, canSave: isNew || dirty, errors, shown, saving, set, touch, save, discard, replaceDraft, resetTo };
}

export type AgentForm = ReturnType<typeof useAgentForm>;
export type SectionProps = { form: AgentForm; readOnly: boolean; data: Bootstrap; agentId: string };
