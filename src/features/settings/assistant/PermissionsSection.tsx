import type { ReactNode } from "react";
import type { Bootstrap } from "../../../../shared/types";
import { builtinEnvOf } from "../../../../shared/builtin-skills.ts";
import type { AssistantSettingsView } from "../../../../shared/assistant.ts";
import { Pick } from "@/components/Field";
import { readOnlyGuard } from "@/components/readOnly";
import { useConfirm } from "@/components/useConfirm";
import { Switch } from "@/components/ui/switch";
import { t } from "@/lib/i18n";
import { AppGapNote, SandboxGapNote, appGapOf } from "@/features/agents/appReadiness";
import { FIELD_LABEL } from "@/features/agents/model";
import { FormField, SwitchRow } from "@/features/agents/editor/FormField";
import { SUBTASK_PARALLEL } from "../../../../shared/subtasks.ts";

/** 并行子任务数的选项（1 = 不并行） */
const PARALLEL_OPTIONS = Array.from({ length: SUBTASK_PARALLEL.max - SUBTASK_PARALLEL.min + 1 }, (_, i) => SUBTASK_PARALLEL.min + i).filter((n) => n <= 4 || n % 2 === 0);
import { reasoningHint } from "@/features/agents/runtime";
import { go } from "@/app/useRoute";
import { PermissionSwitch, ReasoningPick, RunLimitInput, confirmAutoRun, permissionDescription } from "@/features/agents/editor/PermissionControls";
import { assistantModelFromValue, limitError, type AssistantDraft, type PermissionsDraft } from "./model";

/** 确认方式的三档：与会话输入框的「确认方式」同名同说明 */
const approvalOptions = () => [
  { value: "ask", label: t("始终询问"), description: t("要确认的操作都先问你，代码执行也问") },
  { value: "sandbox", label: t("重要操作时询问"), description: t("在隔离的执行环境里执行代码、改文件直接做；写入外部系统、发出去的操作仍先问你") },
  { value: "solo", label: t("自动运行"), description: t("不停下来问你，所有操作直接执行（包括写入外部系统），每一步都留记录；适合你不在场时跑完整个任务") },
];

/** 一小组：小标题 + 一句说明 + 内容 */
function Block({ id, title, description, children }: { id: string; title: string; description?: ReactNode; children: ReactNode }) {
  return (
    <div role="group" aria-labelledby={id} className="flex flex-col gap-2">
      <div className="flex flex-col gap-0.5">
        <h3 id={id} className="m-0 text-ui font-medium text-ink">
          {title}
        </h3>
        {description && <p className="m-0 text-caption text-ink-3">{description}</p>}
      </div>
      {children}
    </div>
  );
}

const box = "rounded-lg border border-border-soft bg-surface px-3";

/**
 * 「Kumi 助手 → 权限与执行」（2026-10-13 更正）：与 Agent 编辑器「高级」同一套控件（src/features/agents/editor/PermissionControls.tsx）。
 * 只有所有者能改；编辑者看得到、改不了（控件只读）。
 */
export function PermissionsSection({ data, view, draft, onChange }: { data: Bootstrap; view: AssistantSettingsView; draft: AssistantDraft; onChange: (d: AssistantDraft) => void }) {
  const p = draft.permissions;
  const readOnly = !view.canEditPermissions;
  const [confirmEl, ask] = useConfirm();
  const set = (patch: Partial<PermissionsDraft>) => onChange({ ...draft, permissions: { ...p, ...patch } });
  const setLimit = (k: keyof PermissionsDraft["limits"], v: string) => set({ limits: { ...p.limits, [k]: v } });
  const sandboxReady = builtinEnvOf(data.settings).sandbox;
  const providerId = assistantModelFromValue(draft.model).providerId ?? data.settings.defaultProviderId ?? "";
  const hint = providerId ? reasoningHint(providerId, data.resources) : null;
  const toggleAgent = (id: string, on: boolean) => set({ delegate: { ...p.delegate, agentIds: on ? [...new Set([...p.delegate.agentIds, id])] : p.delegate.agentIds.filter((x) => x !== id) } });
  return (
    <div data-assistant-permissions className="flex flex-col gap-5">
      {confirmEl}
      {/* 整页只读时页顶已经写了「只有所有者能修改」，这里不再重复 */}
      {readOnly && view.canEdit && <p className="m-0 rounded-md bg-surface-2 px-3 py-2 text-caption text-ink-2">{t("只有工作空间所有者可以改这一节。")}</p>}
      <Block id="assistant-approval" title={t("确认方式")} description={t("Kumi 会话默认怎么确认；每个会话里还可以再换。")}>
        <div className="max-w-sm">
          <Pick
            label={t("确认方式")}
            value={p.approval}
            options={approvalOptions()}
            onChange={(v) =>
              // 换成自动运行会让没单独设过的会话都不再问人：先说清楚再换；收紧直接生效
              v === "solo"
                ? confirmAutoRun(ask, t("保存后，工作空间里所有人和 Kumi 的会话（没有单独换过确认方式的）都不再等人确认，包括写入外部系统，每一步记在操作审计里。会话里仍可以换回「始终询问」。"), () => set({ approval: "solo" }))
                : set({ approval: v as PermissionsDraft["approval"] })
            }
            {...readOnlyGuard(readOnly)}
          />
        </div>
        {/* 「以后自动执行」按人生效（UX 审查 #17）：每个人在「个性化」里管自己的，这里只有总开关，不列别人的。
            个人授权在任何确认方式下都生效（上面的确认方式只管会话），所有者可以整体关掉（主控裁定 2026-10-14） */}
        <div data-auto-approve-note className={box}>
          <PermissionSwitch
            id="assistant-member-auto-approve"
            title={t("允许成员设置自动执行")}
            description={t("打开后，每个人可以在确认卡上勾「以后自动执行」，之后他自己发起的同类操作不再询问；改团队记忆等操作仍每次确认。关掉后所有人（包括你）的都暂停，名单保留，重新打开即恢复。")}
            note={
              <button type="button" className="relative hit-area rounded-xs text-accent-ink underline-offset-2 outline-none hover:underline focus-visible:shadow-focus" onClick={() => go({ name: "settings", tab: "personalization" })}>
                {t("在「个性化」里查看我的")}
              </button>
            }
            checked={p.memberAutoApprove}
            onChange={(v) => set({ memberAutoApprove: v })}
            readOnly={readOnly}
          />
        </div>
      </Block>
      <Block id="assistant-abilities" title={t("执行能力")}>
        {/* 运行代码是 Kumi 的内置能力、默认开启，不单独开关；执行前要不要确认跟着上面的确认方式。执行服务没开通时说明 */}
        {!sandboxReady && <SandboxGapNote data={data} kumi />}
        <div className={box}>
          {/* 首行只读说明运行代码（UX 审查 #20）：内置能力、不单独开关，执行前问不问跟着上面的确认方式 */}
          {sandboxReady && (
            <SwitchRow title={t("运行代码")} description={t("执行前是否询问跟着上面的确认方式。")}>
              <span data-run-code className="shrink-0 pt-0.5 text-caption text-ink-2">
                {t("run-code::已开启")}
              </span>
            </SwitchRow>
          )}
          <PermissionSwitch title={FIELD_LABEL.tableWrite} description={permissionDescription.tableWrite()} checked={p.tableWrite} onChange={(v) => set({ tableWrite: v })} readOnly={readOnly} />
          <PermissionSwitch title={FIELD_LABEL.artifactEnabled} description={permissionDescription.artifactEnabled()} checked={p.artifactEnabled} onChange={(v) => set({ artifactEnabled: v })} readOnly={readOnly} />
          <PermissionSwitch title={FIELD_LABEL.interactiveUi} description={permissionDescription.interactiveUi()} checked={p.interactiveUi} onChange={(v) => set({ interactiveUi: v })} readOnly={readOnly} />
          <PermissionSwitch title={FIELD_LABEL.workspaceAssets} description={permissionDescription.workspaceAssets()} checked={p.workspaceAssets} onChange={(v) => set({ workspaceAssets: v })} readOnly={readOnly} />
          <PermissionSwitch title={FIELD_LABEL.memoryWrite} description={permissionDescription.memoryWrite()} checked={p.memoryWrite} onChange={(v) => set({ memoryWrite: v })} readOnly={readOnly} />
        </div>
      </Block>
      <Block id="assistant-delegate" title={t("委派")} description={t("Kumi 遇到合适的任务时交给这些 Agent 处理。每个人只能委派给自己看得到的 Agent。")}>
        <div className="max-w-sm">
          <Pick
            label={t("委派")}
            value={p.delegate.mode}
            options={[
              { value: "all", label: t("全部已发布 Agent") },
              { value: "some", label: t("指定 Agent") },
              { value: "none", label: t("不委派") },
            ]}
            onChange={(v) => set({ delegate: { ...p.delegate, mode: v as PermissionsDraft["delegate"]["mode"] } })}
            {...readOnlyGuard(readOnly)}
          />
        </div>
        {p.delegate.mode === "some" &&
          (view.agents.length === 0 ? (
            <p className="m-0 text-caption text-ink-3">{t("还没有已发布的 Agent。")}</p>
          ) : (
            <ul aria-label={t("指定 Agent")} className={`m-0 list-none p-0 ${box}`}>
              {view.agents.map((a) => (
                <li key={a.id}>
                  <PermissionSwitch title={a.name} description={a.description} checked={p.delegate.agentIds.includes(a.id)} onChange={(v) => toggleAgent(a.id, v)} readOnly={readOnly} />
                </li>
              ))}
            </ul>
          ))}
      </Block>
      <Block id="assistant-limits" title={t("运行上限")}>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <RunLimitInput field="maxTurns" value={p.limits.maxTurns} onChange={(v) => setLimit("maxTurns", v)} error={limitError("maxTurns", p.limits.maxTurns)} readOnly={readOnly} />
          <RunLimitInput field="timeoutSeconds" value={p.limits.timeoutSeconds} onChange={(v) => setLimit("timeoutSeconds", v)} error={limitError("timeoutSeconds", p.limits.timeoutSeconds)} readOnly={readOnly} />
          <RunLimitInput field="approvalTimeoutSeconds" value={p.limits.approvalTimeoutSeconds} onChange={(v) => setLimit("approvalTimeoutSeconds", v)} error={limitError("approvalTimeoutSeconds", p.limits.approvalTimeoutSeconds)} readOnly={readOnly} />
          <ReasoningPick auto value={p.limits.reasoningLevel} onChange={(v) => setLimit("reasoningLevel", v)} hint={hint} readOnly={readOnly} />
          <FormField field="parallelSubtasks" label={t("并行子任务")} help={t("一件事能拆成几件相互独立的（例如几个平台分别分析）时，Kumi 最多同时做几件。选「不并行」就按顺序一件件做。")}>
            {(a) => (
              <Pick
                label={t("并行子任务")}
                value={String(p.limits.parallelSubtasks)}
                onChange={(v) => set({ limits: { ...p.limits, parallelSubtasks: Number(v) } })}
                options={PARALLEL_OPTIONS.map((n) => ({ value: String(n), label: n === 1 ? t("不并行") : t("最多同时 {n} 件", { n }) }))}
                {...a}
                {...readOnlyGuard(readOnly)}
              />
            )}
          </FormField>
        </div>
      </Block>
    </div>
  );
}
