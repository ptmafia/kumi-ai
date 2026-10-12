import type { ReactNode } from "react";
import type { Bootstrap, KumiCreators } from "../../../../shared/types";
import { builtinEnvOf } from "../../../../shared/builtin-skills.ts";
import type { AssistantSettingsView } from "../../../../shared/assistant.ts";
import { Pick } from "@/components/Field";
import { readOnlyGuard } from "@/components/readOnly";
import { useConfirm } from "@/components/useConfirm";
import { Switch } from "@/components/ui/switch";
import { t } from "@/lib/i18n";
import { AppGapNote, SandboxGapNote, appGapOf } from "@/features/agents/appReadiness";
import { FIELD_LABEL } from "@/features/agents/model";
import { reasoningHint } from "@/features/agents/runtime";
import { AutoApproveItems, PermissionSwitch, ReasoningPick, RunLimitInput, confirmAutoRun, permissionDescription } from "@/features/agents/editor/PermissionControls";
import { assistantModelFromValue, limitError, type AssistantDraft, type PermissionsDraft } from "./model";

/** 确认方式的三档：与会话输入框的「确认方式」同名同说明 */
const approvalOptions = () => [
  { value: "ask", label: t("始终询问"), description: t("要确认的操作都先问你，代码执行也问") },
  { value: "sandbox", label: t("重要操作时询问"), description: t("在隔离的执行环境里执行代码、改文件直接做；写入外部系统、发出去的操作仍先问你") },
  { value: "solo", label: t("自动运行"), description: t("不停下来问你，所有操作直接执行（包括写入外部系统），每一步都留记录；适合你不在场时跑完整个任务") },
];

/** 创建能力：做应用 / 接入数据 / 搭建本体 / 创建技能 / 接入 MCP（Kumi 的五种搭建） */
const creatorRows = (): { key: keyof KumiCreators; title: string; description: string }[] => [
  { key: "app", title: t("做应用"), description: permissionDescription.appCreator() },
  { key: "integration", title: t("接入数据"), description: permissionDescription.integrationCreator() },
  { key: "ontology", title: t("搭建本体"), description: permissionDescription.ontologyCreator() },
  { key: "skill", title: t("创建技能"), description: t("让它把一套做法存成工作空间的技能，每次保存都要你确认。") },
  { key: "mcp", title: t("接入 MCP"), description: t("让它找到 MCP 服务的地址、建好连接并选好要用的工具，保存前要你确认。") },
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
      {readOnly && <p className="m-0 rounded-md bg-surface-2 px-3 py-2 text-caption text-ink-2">{t("只有工作空间所有者可以改这一节。")}</p>}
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
      </Block>
      <Block id="assistant-abilities" title={t("执行能力")}>
        <div className={box}>
          <PermissionSwitch
            title={FIELD_LABEL.sandboxTools}
            description={permissionDescription.sandboxTools()}
            note={p.sandboxTools && !sandboxReady ? <SandboxGapNote data={data} /> : p.sandboxTools ? t("执行前要不要确认跟着上面的确认方式：「始终询问」时每次都问。") : undefined}
            checked={p.sandboxTools}
            onChange={(v) => set({ sandboxTools: v })}
            readOnly={readOnly}
          />
          <PermissionSwitch title={FIELD_LABEL.tableWrite} description={permissionDescription.tableWrite()} checked={p.tableWrite} onChange={(v) => set({ tableWrite: v })} readOnly={readOnly} />
          <PermissionSwitch title={FIELD_LABEL.artifactEnabled} description={permissionDescription.artifactEnabled()} checked={p.artifactEnabled} onChange={(v) => set({ artifactEnabled: v })} readOnly={readOnly} />
          <PermissionSwitch title={FIELD_LABEL.interactiveUi} description={permissionDescription.interactiveUi()} checked={p.interactiveUi} onChange={(v) => set({ interactiveUi: v })} readOnly={readOnly} />
          <PermissionSwitch title={FIELD_LABEL.workspaceAssets} description={permissionDescription.workspaceAssets()} checked={p.workspaceAssets} onChange={(v) => set({ workspaceAssets: v })} readOnly={readOnly} />
          <PermissionSwitch title={FIELD_LABEL.memoryWrite} description={permissionDescription.memoryWrite()} checked={p.memoryWrite} onChange={(v) => set({ memoryWrite: v })} readOnly={readOnly} />
        </div>
        <AutoApproveItems
          list={p.autoApprove}
          onRemove={(name) => set({ autoApprove: p.autoApprove.filter((x) => x !== name) })}
          readOnly={readOnly}
          resources={data.resources}
          description={t("在会话的确认卡上勾「以后自动允许」后出现在这里，对工作空间里所有人和 Kumi 的会话生效；这里只能移除。")}
        />
      </Block>
      <Block id="assistant-creators" title={t("创建能力")} description={t("默认全开。关掉后对应的入口按钮不可用，Kumi 也不会进这种搭建。")}>
        <div className={box}>
          {creatorRows().map((c) => (
            <PermissionSwitch
              key={c.key}
              title={c.title}
              description={c.description}
              note={c.key === "app" && appGapOf(data) ? <AppGapNote data={data} /> : undefined}
              checked={p.creators[c.key]}
              onChange={(v) => set({ creators: { ...p.creators, [c.key]: v } })}
              readOnly={readOnly}
            />
          ))}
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
          <ReasoningPick value={p.limits.reasoningLevel} onChange={(v) => setLimit("reasoningLevel", v)} hint={hint} readOnly={readOnly} />
        </div>
      </Block>
    </div>
  );
}
