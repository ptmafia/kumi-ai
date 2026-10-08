/**
 * 编辑器的表单状态（spec §9.4、§9.5，裁定 M2-2）。
 * - base：表单打开或上次合并 / 保存时的服务端版本；draft：正在编辑的内容；dirty = isDirty(base, draft)。
 * - 别处保存了新版本（另一个标签页、调试栏里勾"以后自动允许"、回滚……）：bootstrap 刷新后 original.updatedAt 变了，
 *   就用 rebaseDraft 合并进来；两边都改了的字段记下来，保存时再问。合并改到了本地没改过的字段时提示一句
 *   "已载入别处保存的新版本"（只动了免审批白名单的不提示）。
 * - 保存的编排（保存前复查、改拉资源表、合并、冲突确认）在 ./saveFlow 里，依赖由这里注入（终审 I2）。
 *   pending() / isSaving() 让页面的离开拦截知道有保存正在进行（终审 I1）。
 * - accounted（见下）记着这个表单自己已经处理过的 updatedAt，bootstrap 刷新带来同一个值时跳过合并——
 *   不依赖时钟单调，也不假设各处 refresh() 请求谁先谁后落地。
 * - 这个文件会 import @/api，不能在 node 测试里加载；纯逻辑在 ../model、../merge、./saveFlow 里测。
 */
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { api, post, put } from "@/api";
import { t } from "@/lib/i18n";
import type { AgentConfig, Bootstrap, Resource } from "../../../../shared/types";
import { conflictLabels, rebaseDraft } from "../merge";
import { draftFromResource, isDirty, newAgentDraft, validateAgent, visibleErrors, type AgentDraft, type DraftKey } from "../model";
import { saveAgentFlow, worthAnnouncing, type SaveFlowDeps, type SaveOutcome } from "./saveFlow";

export function useAgentForm({
  original,
  isNew,
  resources,
  refresh,
  askOverwrite,
  onInvalid,
  initialDraft,
  defaultProviderId,
}: {
  original: Resource<AgentConfig> | undefined;
  isNew: boolean;
  resources: Resource[];
  refresh: () => Promise<void>;
  /** 保存前发现别处也改了同一批字段：返回 true 继续保存（覆盖），false 取消 */
  askOverwrite: (keys: DraftKey[]) => Promise<boolean>;
  /** 校验没过：页面滚动并聚焦到这个字段 */
  onInvalid: (field: string) => void;
  /** 初始草稿（新建保存后交接来的左栏内容，见 debug.ts 的 handoffDraft）；不传就是 base */
  initialDraft?: (base: AgentDraft) => AgentDraft;
  /** 工作空间默认模型（bootstrap settings.defaultProviderId）：新建 Agent 默认用它 */
  defaultProviderId?: string | null;
}) {
  const [base, setBaseState] = useState<AgentDraft>(() => (original ? draftFromResource(original) : newAgentDraft({ resources, defaultProviderId })));
  const [draft, setDraftState] = useState<AgentDraft>(() => initialDraft?.(base) ?? base);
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
  // 进行中的这次保存（同步可读）：连点两次「保存」时第二次还等不到重新渲染；离开拦截要等它结束（终审 I1）
  const inflight = useRef<Promise<SaveOutcome> | null>(null);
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
    // 在这一刻的草稿上合并（终审 Minor 3）：draftRef 是 draft 的同步镜像，效果等于 setDraft((d) => rebaseDraft(base, d, latest).draft)，
    // 渲染提交与这个 effect 之间敲的字不会被闭包里旧的 draft 覆盖；冲突也按同一份结果计算
    const r = rebaseDraft(baseRef.current, draftRef.current, latest);
    setBase(latest);
    setDraft(r.draft);
    setStamp(latestStamp);
    if (r.conflicts.length) {
      setConflicts((c) => [...new Set([...c, ...r.conflicts])]);
      toast.warning(t("这个 Agent 在别处保存了新版本。你改过的{fields}保留了你的内容，其余字段已更新为最新。", { fields: conflictLabels(r.conflicts) }));
    } else if (worthAnnouncing(r.adopted)) toast.info(t("已载入别处保存的新版本"));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只在服务端版本变化时合并一次
  }, [latestStamp]);

  const dirty = isDirty(base, draft);
  const errors = validateAgent(draft, { resources });
  const shown = visibleErrors(errors, touched, submitted);

  const set = <K extends DraftKey>(key: K, value: AgentDraft[K]) => setDraft({ ...draftRef.current, [key]: value });
  const touch = (field: string) => setTouched((prev) => (prev.has(field) ? prev : new Set([...prev, field])));

  /** 校验没过、用户取消覆盖、请求失败都返回 ok: false（失败时已经 toast）。新建成功的提示由页面决定（要不要带「打开」）。 */
  const save = (): Promise<SaveOutcome> => {
    if (inflight.current) return Promise.resolve({ ok: false, reason: "busy" });
    if (!isNew && !original) return Promise.resolve({ ok: false, reason: "invalid" });
    setSubmitted(true);
    const deps: SaveFlowDeps = {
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
      account: (stamp) => void accounted.current.add(stamp),
      begin: () => setSaving(true),
      onInvalid,
      notify: (kind, m) => void (kind === "info" ? toast.info(m) : toast.error(m)),
    };
    const run = async (): Promise<SaveOutcome> => {
      let r: SaveOutcome;
      try {
        r = await saveAgentFlow(deps, { original, base, draft, stamp, conflicts, resources });
      } finally {
        // 任何异常路径都要复位，否则页头会一直转圈（复审遗留）
        setSaving(false);
      }
      if (r.ok) {
        setSubmitted(false);
        setTouched(new Set());
        if (!isNew) toast.success(t("Agent 已保存"));
      }
      return r;
    };
    const p = run().finally(() => (inflight.current = null));
    inflight.current = p;
    return p;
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

  // 下面四个只读 ref，页面在只注册一次的回调（离开拦截）里调用也拿得到最新值
  /** 进行中的保存；没有时为 null */
  const pending = () => inflight.current;
  const isSaving = () => inflight.current !== null;
  /** 这一刻的草稿（新建保存后交接给新实例） */
  const current = () => draftRef.current;
  /** 这一刻是否有未保存的更改（保存结束后、重新渲染之前也准确） */
  const isDirtyNow = () => isDirty(baseRef.current, draftRef.current);

  return {
    draft,
    dirty,
    canSave: isNew || dirty,
    errors,
    shown,
    saving,
    set,
    touch,
    save,
    discard,
    replaceDraft,
    resetTo,
    pending,
    isSaving,
    current,
    isDirtyNow,
  };
}

export type AgentForm = ReturnType<typeof useAgentForm>;
export type SectionProps = { form: AgentForm; readOnly: boolean; data: Bootstrap; agentId: string };
