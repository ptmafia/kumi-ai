/**
 * 编辑器「保存」的编排（spec §9.4、§9.5，裁定 M2-2、M2-3），从 useAgentForm 原样抽出（终审 I2），
 * 依赖全部注入，仿照 M1 的 conversation/flows.ts，测试见 tests/agent-save-flow.test.ts。
 * - 保存前先 GET 一次最新版本复查（bootstrap 可能还没刷新）。时间戳变了、或者内容变了（同一毫秒两次保存、
 *   服务端时钟回拨，F6），就同时拉最新的资源表：新版本可能引用了别处刚建的资源，校验和剔除失效引用
 *   都要用同一时刻的资源表（预检 C1）。然后三方合并；仍有冲突就问"覆盖别处的修改？"。
 * - 复查和写入期间用户可能又敲了字：写回表单时读 readDraft() 拿这一刻的草稿，不能用点「保存」那一刻的值覆盖（F2）。
 * - accounted：复查拿到的与保存返回的 updatedAt 都交给 account() 记下，bootstrap 刷新带来同一个值时跳过合并。
 * - 成功提示由调用方决定：新建时要看用户还在不在这一页，决定要不要带「打开」（终审 I1）。
 * 这里不能 import "@/api"（它在模块顶层读 localStorage，node 测试里没有）。
 */
import type { AgentConfig, Resource } from "../../../../shared/types";
import { t } from "@/lib/i18n";
import { rebaseDraft } from "../merge";
import { draftFromResource, firstErrorField, isDirty, sameValue, toSavePayload, validateAgent, type AgentDraft, type DraftKey } from "../model";

export type SaveBody = { kind: "agent"; name: string; data: AgentConfig };
export type SaveOutcome = { ok: true; saved: Resource<AgentConfig> } | { ok: false; reason: "busy" | "invalid" | "cancelled" | "failed" };

/** 点「保存」那一刻的表单状态 */
export type SaveFlowState = {
  /** 已保存的 Agent；新建时为空 */
  original: Resource<AgentConfig> | undefined;
  base: AgentDraft;
  draft: AgentDraft;
  stamp: number | null;
  conflicts: DraftKey[];
  resources: Resource[];
};

export type SaveFlowDeps = {
  get: (id: string) => Promise<Resource<AgentConfig>>;
  getResources: () => Promise<Resource[]>;
  put: (id: string, body: SaveBody) => Promise<Resource<AgentConfig>>;
  post: (body: SaveBody) => Promise<Resource<AgentConfig>>;
  refresh: () => Promise<void>;
  /** 返回 true 继续保存（覆盖），false 取消 */
  askOverwrite: (keys: DraftKey[]) => Promise<boolean>;
  /** 表单这一刻的草稿（请求进行中用户可能又改了） */
  readDraft: () => AgentDraft;
  /** 写回表单，只写给出的几项 */
  update: (patch: { base?: AgentDraft; draft?: AgentDraft; stamp?: number; conflicts?: DraftKey[] }) => void;
  /** 这个 updatedAt 本表单已经处理过 */
  account: (updatedAt: number) => void;
  /** 点保存时的校验通过，开始发请求（页头与浮条进入"保存中"） */
  begin: () => void;
  /** 校验没过：页面滚动并聚焦到这个字段 */
  onInvalid: (field: string) => void;
  notify: (kind: "info" | "error", message: string) => void;
};

/**
 * 合并取了别处的新值时才提示。不算的：免审批白名单（调试栏里勾"以后自动允许"会频繁触发，不打扰）、
 * 状态（页头「发布 / 改回草稿」就是这个页面自己做的，确认框后已有提示）。
 */
export const worthAnnouncing = (adopted: DraftKey[]) => adopted.some((k) => k !== "autoApprove" && k !== "status");

export async function saveAgentFlow(deps: SaveFlowDeps, s: SaveFlowState): Promise<SaveOutcome> {
  const { original } = s;
  // 已有 Agent 先不查模型连接是否还在：页面的资源表可能比表单里的 providerId 旧（上一次复查合并进来的新连接），
  // 那一项等拿到最新资源表后再查，免得把保存误挡住
  const first = firstErrorField(validateAgent(s.draft, original ? {} : { resources: s.resources }));
  if (first) {
    deps.onInvalid(first);
    return { ok: false, reason: "invalid" };
  }
  deps.begin();
  try {
    let toSave = s.draft;
    let saveResources = s.resources;
    if (original) {
      const fresh = await deps.get(original.id);
      deps.account(fresh.updatedAt);
      let serverBase = s.base;
      let pending = s.conflicts;
      if (fresh.updatedAt !== s.stamp || isDirty(s.base, draftFromResource(fresh))) {
        // GET /resources 与 bootstrap 的 resources 同源（server/api.ts:476-477）
        saveResources = await deps.getResources();
        serverBase = draftFromResource(fresh);
        const r = rebaseDraft(s.base, s.draft, serverBase);
        toSave = r.draft;
        pending = [...pending, ...r.conflicts];
        // 草稿还是点「保存」时那一份就直接用合并结果；不是（上面两个 await 期间又敲了字），
        // 就拿这一刻的草稿重新合并一遍，否则复查期间敲的字会被悄悄吞掉（F2）
        const now = deps.readDraft();
        deps.update({ base: serverBase, draft: now === s.draft ? r.draft : rebaseDraft(s.base, now, serverBase).draft, stamp: fresh.updatedAt });
        if (!r.conflicts.length && worthAnnouncing(r.adopted)) deps.notify("info", t("已载入别处保存的新版本"));
        // 页面上的资源表也跟上，否则表单会按旧表把新连接标成"已删除"
        void deps.refresh().catch(() => {});
      }
      const invalid = firstErrorField(validateAgent(toSave, { resources: saveResources }));
      if (invalid) {
        deps.onInvalid(invalid);
        return { ok: false, reason: "invalid" };
      }
      // 用户已经把冲突字段改成和服务端一样的，就不再算冲突
      const unresolved = [...new Set(pending)].filter((k) => !sameValue(k, toSave[k], serverBase[k]));
      if (unresolved.length && !(await deps.askOverwrite(unresolved))) {
        deps.update({ conflicts: unresolved });
        return { ok: false, reason: "cancelled" };
      }
    }
    const body: SaveBody = { kind: "agent", ...toSavePayload(toSave, saveResources) };
    const saved = original ? await deps.put(original.id, body) : await deps.post(body);
    deps.account(saved.updatedAt);
    const next = draftFromResource(saved);
    // 请求进行中用户又改了：保留新改的内容（它相对新的 base 仍是未保存的更改）
    const now = deps.readDraft();
    deps.update({ base: next, draft: isDirty(toSave, now) ? now : next, stamp: saved.updatedAt, conflicts: [] });
    await deps.refresh().catch(() => {});
    return { ok: true, saved };
  } catch (e) {
    // 依赖以非 Error 的值 reject 时也不能在这里再抛一次（复审遗留）
    deps.notify("error", t("保存 Agent 失败：{message}，请检查填写内容后重试", { message: (e as Error)?.message ?? String(e) }));
    // 404 多半是引用的资源刚在别处被删了：刷新资源表，下一次保存就能把它当作失效引用去掉
    if ((e as { status?: number } | undefined)?.status === 404) void deps.refresh().catch(() => {});
    return { ok: false, reason: "failed" };
  }
}

/**
 * 保存进行中确认离开、用户选了「保存完成后离开」（终审 I1），等这次保存结束后：
 * 成功且没有新的未保存修改 → 离开；成功但保存期间又改了内容 → 改问"放弃未保存的更改？"，不能悄悄丢掉；
 * 没保存成功 → 留下（失败原因保存时已经提示，校验没过时已经滚到出错的字段）。
 */
export function leaveAfterSave(outcome: SaveOutcome, stillDirty: boolean): "leave" | "stay" | "confirmDiscard" {
  if (!outcome.ok) return "stay";
  return stillDirty ? "confirmDiscard" : "leave";
}

/**
 * 离开请求到达时怎么问（终审 I1、复审 N1）：
 * - 保存正停在"覆盖别处的修改？"上 → 先把它按取消结算（保存随即结束、草稿和冲突标记都留着），
 *   再问普通的"放弃未保存的更改？"。不能叠一个等保存结束的确认框上去：保存在等下层的回答，上层在等保存，两边互相等；
 * - 保存进行中 → 问"正在保存更改"，saving 是这次保存；
 * - 都不是 → 普通的放弃确认。
 */
export function leavePrompt(s: { overwritePending: boolean; saving: Promise<SaveOutcome> | null }): {
  cancelOverwrite: boolean;
  saving: Promise<SaveOutcome> | null;
} {
  if (s.overwritePending) return { cancelOverwrite: true, saving: null };
  return { cancelOverwrite: false, saving: s.saving };
}

/**
 * 新建保存成功后怎么收尾（终审 I1）：
 * - 用户还在 #/agents/new 这一页 → 换到 #/agents/<id> 并交接（"open"）；
 * - 离开确认框正开着 → 等用户选完（"wait"）：留下就照常 open，离开就只提示；
 * - 已经离开（页面卸载了，或地址已经不是 #/agents/new）→ 只提示"Agent 已保存"，带「打开」（"announce"），
 *   不能把用户拉回来。
 */
export function landingAfterCreate(s: { mounted: boolean; onNewPage: boolean; leavePending: boolean }): "open" | "wait" | "announce" {
  if (!s.mounted || !s.onNewPage) return "announce";
  return s.leavePending ? "wait" : "open";
}
