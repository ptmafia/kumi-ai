/**
 * 编辑器的表单状态（spec §9.4、§9.5，裁定 M2-2）。
 * - base：表单打开或上次合并 / 保存时的服务端版本；draft：正在编辑的内容；dirty = isDirty(base, draft)。
 * - 别处保存了新版本（另一个标签页、调试栏里勾"以后自动允许"、回滚……）：bootstrap 刷新后 original.updatedAt 变了，
 *   就用 rebaseDraft 合并进来；两边都改了的字段记下来，保存时再问。合并改到了本地没改过的字段时提示一句
 *   "已载入别处保存的新版本"（只动了免审批白名单的不提示）。
 * - 保存前先 GET 一次最新版本复查 updatedAt（bootstrap 可能还没刷新）。发现新版本时，同时拉最新的资源表：
 *   新版本可能引用了别处刚建的资源，校验和剔除失效引用都要用同一时刻的资源表（裁定 M2-2、M2-3）。
 *   仍有冲突就问"覆盖别处的修改？"。
 * - accounted（见下）记着这个表单自己已经处理过的 updatedAt，bootstrap 刷新带来同一个值时跳过合并——
 *   不依赖时钟单调，也不假设各处 refresh() 请求谁先谁后落地。
 * - 这个文件会 import @/api，不能在 node 测试里加载；纯逻辑都在 ../model 与 ../merge 里测。
 */
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { api, post, put } from "@/api";
import type { AgentConfig, Bootstrap, Resource } from "../../../../shared/types";
import { conflictLabels, rebaseDraft } from "../merge";
import {
  draftFromResource,
  firstErrorField,
  isDirty,
  newAgentDraft,
  sameValue,
  toSavePayload,
  validateAgent,
  visibleErrors,
  type AgentDraft,
  type DraftKey,
} from "../model";

/** 合并取了别处的新值、且不只是免审批白名单（调试栏里勾"以后自动允许"会频繁触发，不打扰）时才提示 */
const worthAnnouncing = (adopted: DraftKey[]) => adopted.some((k) => k !== "autoApprove");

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
  const [base, setBase] = useState<AgentDraft>(() => (original ? draftFromResource(original) : newAgentDraft()));
  const [draft, setDraft] = useState<AgentDraft>(base);
  const [stamp, setStamp] = useState<number | null>(original?.updatedAt ?? null);
  const [conflicts, setConflicts] = useState<DraftKey[]>([]);
  const [touched, setTouched] = useState<ReadonlySet<string>>(() => new Set());
  const [submitted, setSubmitted] = useState(false);
  const [saving, setSaving] = useState(false);
  // 这个表单已经处理过的 updatedAt（初始版本、保存前复查、保存成功、回滚都会记进来）。
  // bootstrapLoader 本身已经有"只有最新请求才生效"的闸门，不会把过期响应套用到 state 上；
  // 但 save() 里保存前发现新版本时会 void refresh()（不等待），这次刷新拿到的 bootstrap 快照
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

  const set = <K extends DraftKey>(key: K, value: AgentDraft[K]) => setDraft((d) => ({ ...d, [key]: value }));
  const touch = (field: string) => setTouched((t) => (t.has(field) ? t : new Set([...t, field])));

  /** 保存成功返回服务端的新资源；校验没过、用户取消覆盖、请求失败都返回 null（失败时已经 toast）。 */
  const save = async (): Promise<Resource<AgentConfig> | null> => {
    if (saving || (!isNew && !original)) return null;
    setSubmitted(true);
    // 已有 Agent 先不查模型连接是否还在：本页的资源表可能比表单里的 providerId 旧（上一次复查合并进来的新连接），
    // 那一项等拿到最新资源表后再查，免得把保存误挡住
    const first = firstErrorField(validateAgent(draft, original ? {} : { resources }));
    if (first) {
      onInvalid(first);
      return null;
    }
    setSaving(true);
    try {
      let toSave = draft;
      let saveResources = resources;
      if (original) {
        const fresh = await api<Resource<AgentConfig>>(`/resources/${original.id}`);
        accounted.current.add(fresh.updatedAt);
        let serverBase = base;
        let pending = conflicts;
        // 光比时间戳不够：两次保存可能落在同一毫秒，服务端时钟也可能回拨。加一层内容比较兜底（F6）。
        if (fresh.updatedAt !== stamp || isDirty(base, draftFromResource(fresh))) {
          // 别处保存过：新版本可能引用了本页 bootstrap 里还没有的资源（别处新建并绑定的），
          // 剔除失效引用要用同一时刻的资源表（GET /resources 与 bootstrap 的 resources 同源，server/api.ts:476-477）
          saveResources = await api<Resource[]>("/resources");
          serverBase = draftFromResource(fresh);
          const r = rebaseDraft(base, draft, serverBase);
          toSave = r.draft;
          pending = [...pending, ...r.conflicts];
          setBase(serverBase);
          // 函数式更新：上面两个 await 之间用户可能又敲了新内容，draft 闭包里的值已经过期。
          // d 与闭包里的 draft 引用相同就说明没有新输入，直接用算好的 r.draft；
          // 不同就拿 d（这一刻真正最新的输入）重新跑一遍合并，不能用 r.draft 直接覆盖，
          // 否则复查期间敲的字会被悄悄吞掉（F2）。
          setDraft((d) => (d === draft ? r.draft : rebaseDraft(base, d, serverBase).draft));
          setStamp(fresh.updatedAt);
          if (!r.conflicts.length && worthAnnouncing(r.adopted)) toast.info("已载入别处保存的新版本");
          // 页面上的资源表也跟上，否则表单会按旧表把新连接标成"已删除"
          void refresh().catch(() => {});
        }
        const invalid = firstErrorField(validateAgent(toSave, { resources: saveResources }));
        if (invalid) {
          onInvalid(invalid);
          return null;
        }
        // 用户已经把冲突字段改成和服务端一样的，就不再算冲突
        const unresolved = [...new Set(pending)].filter((k) => !sameValue(k, toSave[k], serverBase[k]));
        if (unresolved.length && !(await askOverwrite(unresolved))) {
          setConflicts(unresolved);
          return null;
        }
      }
      const body = { kind: "agent", ...toSavePayload(toSave, saveResources) };
      const saved = original
        ? await put<Resource<AgentConfig>>(`/resources/${original.id}`, body)
        : await post<Resource<AgentConfig>>("/resources", body);
      accounted.current.add(saved.updatedAt);
      const next = draftFromResource(saved);
      setBase(next);
      // 请求进行中用户又改了：保留新改的内容（它相对新的 base 仍是未保存的更改）
      setDraft((d) => (isDirty(toSave, d) ? d : next));
      setStamp(saved.updatedAt);
      setConflicts([]);
      setSubmitted(false);
      setTouched(new Set());
      toast.success("Agent 已保存");
      await refresh().catch(() => {});
      return saved;
    } catch (e) {
      toast.error(`保存 Agent 失败：${(e as Error).message}，请检查填写内容后重试`);
      // 404 多半是引用的资源刚在别处被删了：刷新资源表，下一次保存就能把它当作失效引用去掉
      if ((e as { status?: number }).status === 404) void refresh().catch(() => {});
      return null;
    } finally {
      setSaving(false);
    }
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
