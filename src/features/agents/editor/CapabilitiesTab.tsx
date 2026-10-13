import { useState, type ComponentType, type ReactNode } from "react";
import { agentSkillToggle } from "@/features/connections/skills/skillTools";
import { MemoryPanel } from "@/features/connections/memory/MemoryPanel";
import { ArrowUpRight, Plus, Sparkles, X } from "lucide-react";
import { KIND_ICON } from "@/features/assets/assetIcon";
import { memoryFlags, setMemoryEnabled } from "../../../../shared/agent-memory";
import type { AgentConfig, Resource } from "../../../../shared/types";
import { AgentAvatar, agentAvatarProps } from "@/components/AgentAvatar";
import { readOnlyGuard } from "@/components/readOnly";
import { StatusPill } from "@/components/StatusPill";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { go } from "@/app/useRoute";
import { useIntegrationConnections } from "@/features/connections/integrations/api";
import { connectionState } from "@/features/connections/integrations/model";
import { BUILTIN_GROUP_TEXT, skillDescription, skillDisplayName } from "@/features/connections/skills/builtin";
import { BUILTIN_GROUPS, builtinEnvOf, groupActive, setBuiltinGroup, type BuiltinEnv, type BuiltinFlags, type BuiltinGroupId } from "../../../../shared/builtin-skills.ts";
import { t } from "@/lib/i18n";
import { TOOL_SAFE_LIMIT, estimateAgentToolCount } from "../../../../shared/mcp-tools.ts";
import { INTEGRATION_DRAFT_HINT, MCP_UNAVAILABLE_HINT, danglingText, mcpState, toolTags } from "../capabilities";
import { FIELD_LABEL, danglingRefs, hiddenRefsOf, type IdListKey } from "../model";
import { fieldDomId } from "../sections";
import { CapabilityChoices, SubAgentChoices } from "./CapabilitySections";
import { OntologySection } from "./OntologySection";
import { Group, SwitchRow } from "./FormField";
import type { SectionProps } from "./useAgentForm";

const KIND: Record<"skillIds" | "toolIds" | "mcpIds" | "integrationIds", { kind: string; icon: ComponentType<{ className?: string }>; label: string }> = {
  skillIds: { kind: "skill", icon: KIND_ICON.skill, label: t("kind::技能") },
  toolIds: { kind: "tool", icon: KIND_ICON.tool, label: t("kind::工具") },
  mcpIds: { kind: "mcp", icon: KIND_ICON.mcp, label: t("MCP 服务") },
  integrationIds: { kind: "integration", icon: KIND_ICON.integration, label: t("系统集成") },
};
const LISTS = Object.keys(KIND) as (keyof typeof KIND)[];

/** 「已添加」里列出的内置技能组：现在提供给 Agent 的（开关开着、条件满足；shared/builtin-skills.ts） */
export const activeBuiltinGroups = (d: BuiltinFlags, env: BuiltinEnv): BuiltinGroupId[] => BUILTIN_GROUPS.filter((g) => groupActive(d, g.id, env)).map((g) => g.id);

/** 能力页签上「已添加」的数量（页签上的角标）：与「已添加」列表一致，内置技能按组算一项 */
export const capabilityCount = (d: Pick<AgentConfig, IdListKey | "ontology"> & BuiltinFlags, env: BuiltinEnv): number =>
  d.skillIds.length + d.toolIds.length + d.mcpIds.length + d.integrationIds.length + d.subAgentIds.length + (d.ontology?.ids.length ?? 0) + activeBuiltinGroups(d, env).length;

/**
 * 「能力」页签（spec 2026-10-09-agent-create §4.3）：已添加的能力一张列表（状态、移除）+「添加能力」对话框（四类合在一起、可搜索）；
 * 默认开启的三个开关；请其他 Agent 帮忙（子 Agent）。
 */
export function CapabilitiesTab(props: SectionProps) {
  const { form, readOnly, data } = props;
  const d = form.draft;
  const guard = readOnlyGuard(readOnly);
  const [picking, setPicking] = useState<"capabilities" | "agents" | null>(null);
  const byId = new Map(data.resources.map((r) => [r.id, r]));
  const integrations = d.integrationIds.filter((id) => byId.has(id));
  const conns = useIntegrationConnections(integrations);
  const dangling = danglingRefs(d, data.resources);
  const hidden = hiddenRefsOf(d, data.resources);
  // 技能附带的工具不单独成行（跟着技能，一致性审查附录 A-10）
  const viaSkill = (key: IdListKey, r: Resource) => key === "toolIds" && !!r.data?.skillId && d.skillIds.includes(String(r.data.skillId));
  const rows = LISTS.flatMap((key) => d[key].flatMap((id) => (byId.get(id)?.kind === KIND[key].kind && !viaSkill(key, byId.get(id)!) ? [{ key, r: byId.get(id)! }] : [])));
  const subAgents = d.subAgentIds.flatMap((id) => (byId.get(id)?.kind === "agent" ? [byId.get(id) as Resource<AgentConfig>] : []));
  // 工具总数超过安全上限时运行时 MCP 工具按需加载（server/engine/deferred-tools.ts）：这里按绑定估算，只写一行说明
  const manyTools = d.mcpIds.some((id) => byId.get(id)?.kind === "mcp") && estimateAgentToolCount(d, byId) > TOOL_SAFE_LIMIT;
  // 移除技能时一并移除它附带的工具
  const remove = (key: IdListKey, id: string) => (key === "skillIds" ? form.update(agentSkillToggle({ skillIds: d.skillIds, toolIds: d.toolIds }, data.resources, id, false)) : form.set(key, d[key].filter((x) => x !== id)));
  // 内置技能（开关的视图）：现在提供给 Agent 的列在已添加里，移除 = 关掉对应开关
  const builtins = activeBuiltinGroups(d, builtinEnvOf(data.settings));
  const removeBuiltin = (id: BuiltinGroupId) => form.update(setBuiltinGroup({ skillCreator: d.skillCreator === true, appCreator: d.appCreator === true, sandboxTools: d.sandboxTools, integrationCreator: d.integrationCreator === true, ontologyCreator: d.ontologyCreator === true, interactiveUi: d.interactiveUi !== false }, id, false));
  const notes = (keys: IdListKey[]) =>
    keys.map((key) => {
      const n = dangling.filter((x) => x.key === key).length;
      const h = hidden.filter((x) => x.key === key).length;
      return (
        <div key={key}>
          {form.shown[key] && <p className="m-0 text-caption text-err-fg">{form.shown[key]}</p>}
          {n > 0 && <p className="m-0 text-caption text-warn-fg">{danglingText(key, n)}</p>}
          {h > 0 && <p className="m-0 text-caption text-ink-3">{t("另有 {n} 项绑定在你无权查看的目录里，保存时会保留。", { n: h })}</p>}
        </div>
      );
    });
  return (
    <>
      <Group
        id="capabilities"
        title={t("capability::已添加")}
        aside={
          !readOnly && (
            <Button variant="secondary" size="sm" className="ml-auto" onClick={() => setPicking("capabilities")}>
              <Plus />
              {t("添加能力")}
            </Button>
          )
        }
      >
        <div id={fieldDomId("skillIds")} tabIndex={-1} className="flex flex-col gap-2 outline-none">
          {rows.length === 0 && builtins.length === 0 ? (
            <p className="m-0 text-caption text-ink-3">{t("还没有添加技能、工具、MCP 服务或系统集成。")}</p>
          ) : (
            <ul className="m-0 flex list-none flex-col rounded-lg border border-border-soft bg-surface p-0 px-3" data-capability-list>
              {rows.map(({ key, r }) => {
                const Icon = KIND[key].icon;
                const status = rowStatus(key, r, conns.map[r.id]);
                return (
                  <li key={r.id} className="flex items-start gap-3 border-b border-divider py-2.5 last:border-0">
                    <Icon aria-hidden className="mt-0.5 size-4 shrink-0 text-ink-3" />
                    <span className="min-w-0 flex-1">
                      <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                        <span className="min-w-0 truncate text-ui font-medium text-ink" title={displayName(key, r)}>
                          {displayName(key, r)}
                        </span>
                        {status.pills}
                      </span>
                      <span className="line-clamp-2 text-caption text-ink-3">
                        {KIND[key].label}
                        {describe(key, r) ? ` · ${describe(key, r)}` : ""}
                      </span>
                      {status.hint && <span className="block text-caption text-warn-fg">{status.hint}</span>}
                    </span>
                    {!readOnly && (
                      <Button variant="ghost" size="icon-sm" aria-label={t("移除「{name}」", { name: displayName(key, r) })} onClick={() => remove(key, r.id)}>
                        <X />
                      </Button>
                    )}
                  </li>
                );
              })}
              {builtins.map((id) => (
                <li key={`builtin:${id}`} data-builtin-row={id} className="flex items-start gap-3 border-b border-divider py-2.5 last:border-0">
                  <Sparkles aria-hidden className="mt-0.5 size-4 shrink-0 text-ink-3" />
                  <span className="min-w-0 flex-1">
                    <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                      <span className="min-w-0 truncate text-ui font-medium text-ink">{t(BUILTIN_GROUP_TEXT[id].name)}</span>
                      <StatusPill tone="neutral" icon={null}>
                        {t("内置")}
                      </StatusPill>
                    </span>
                    <span className="line-clamp-2 text-caption text-ink-3">
                      {/* 和开关不同名的（交互卡片技能）写明随哪个开关提供：× 就是关掉那个开关 */}
                      {[t("内置技能"), BUILTIN_GROUP_TEXT[id].providedBy ? t(BUILTIN_GROUP_TEXT[id].providedBy!) : null, t(BUILTIN_GROUP_TEXT[id].description)].filter(Boolean).join(" · ")}
                    </span>
                  </span>
                  {!readOnly && (
                    <Button variant="ghost" size="icon-sm" aria-label={t("移除「{name}」", { name: t(BUILTIN_GROUP_TEXT[id].name) })} onClick={() => removeBuiltin(id)}>
                      <X />
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
          {notes(LISTS)}
          {manyTools && (
            <p className="m-0 text-caption text-ink-3" data-many-tools>
              {t("工具较多，Kumi 会在需要时再加载 MCP 工具")}
            </p>
          )}
        </div>
      </Group>
      <OntologySection {...props} />
      <Group id="defaults" title={t("内置能力")}>
        <div className="rounded-lg border border-border-soft bg-surface px-3">
          <SwitchRow id={fieldDomId("interactiveUi")} title={FIELD_LABEL.interactiveUi} description={t("用卡片展示数据和选项，用表单向你提问；一并提供「交互卡片技能」。")}>
            <Switch checked={d.interactiveUi !== false} onCheckedChange={(v) => form.set("interactiveUi", v)} aria-label={FIELD_LABEL.interactiveUi} {...guard} />
          </SwitchRow>
          <SwitchRow id={fieldDomId("artifactEnabled")} title={FIELD_LABEL.artifactEnabled} description={t("把做好的报表、看板存进资产库。")}>
            <Switch checked={d.artifactEnabled} onCheckedChange={(v) => form.set("artifactEnabled", v)} aria-label={FIELD_LABEL.artifactEnabled} {...guard} />
          </SwitchRow>
          <SwitchRow
            id={fieldDomId("memoryEnabled")}
            title={FIELD_LABEL.memoryEnabled}
            description={
              <>
                {t("记得团队记忆和这个 Agent 自己的记忆；关掉不会删除已有记忆。")}
              </>
            }
          >
            <Switch checked={d.memoryEnabled} onCheckedChange={(v) => form.update(setMemoryEnabled(memoryFlags(d), v))} aria-label={FIELD_LABEL.memoryEnabled} {...guard} />
          </SwitchRow>
        </div>
      </Group>
      {/* 这个 Agent 自己的记忆（一致性审查附录 A-7：不再在「连接与能力 → 记忆」里按 Agent 筛） */}
      {props.refresh && props.agentId !== "new" && (
        <Group id="memories" title={t("这个 Agent 的记忆")} description={t("只有这个 Agent 会用到。团队记忆在「工作空间设置 → Kumi 助手」里。")}>
          <MemoryPanel data={data} refresh={props.refresh} of={{ agentId: props.agentId }} readOnly={readOnly} />
        </Group>
      )}
      <Group
        id="subagents"
        title={t("子 Agent")}
        description={t("遇到专门的任务时交给另一个 Agent，最多 5 个。")}
        aside={
          !readOnly && (
            <Button variant="secondary" size="sm" className="ml-auto" onClick={() => setPicking("agents")}>
              <Plus />
              {t("选择 Agent")}
            </Button>
          )
        }
      >
        <div id={fieldDomId("subAgentIds")} tabIndex={-1} className="flex flex-col gap-2 outline-none">
          {subAgents.length === 0 ? (
            <p className="m-0 text-caption text-ink-3">{t("还没有。")}</p>
          ) : (
            <ul className="m-0 flex list-none flex-col rounded-lg border border-border-soft bg-surface p-0 px-3">
              {subAgents.map((a) => (
                <li key={a.id} className="flex items-center gap-3 border-b border-divider py-2.5 last:border-0">
                  <AgentAvatar {...agentAvatarProps(a)} size="xs" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-ui font-medium text-ink">{a.name}</span>
                    {a.data?.description && <span className="block truncate text-caption text-ink-3">{a.data.description}</span>}
                  </span>
                  {!readOnly && (
                    <Button variant="ghost" size="icon-sm" aria-label={t("移除「{name}」", { name: a.name })} onClick={() => remove("subAgentIds", a.id)}>
                      <X />
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
          {notes(["subAgentIds"])}
        </div>
      </Group>
      <Dialog open={picking !== null} onOpenChange={(o) => !o && setPicking(null)}>
        <DialogContent size="lg">
          <DialogHeader>
            <DialogTitle>{picking === "agents" ? t("选择 Agent") : t("添加能力")}</DialogTitle>
            <DialogDescription>{picking === "agents" ? t("勾选的 Agent 可以接手这个 Agent 交给它的任务。") : t("勾选后马上加到这个 Agent，保存后生效。")}</DialogDescription>
          </DialogHeader>
          <DialogBody>{picking === "agents" ? <SubAgentChoices {...props} /> : <CapabilityChoices {...props} />}</DialogBody>
          <DialogFooter>
            <Button onClick={() => setPicking(null)}>{t("完成")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

function displayName(key: keyof typeof KIND, r: Resource): string {
  return key === "skillIds" ? skillDisplayName(r) : r.name;
}
function describe(key: keyof typeof KIND, r: Resource): string {
  return String((key === "skillIds" ? skillDescription(r) : r.data?.description) ?? "");
}

/** 一行的状态：工具已停用 / 调用前确认；MCP 不可用；集成是草稿 / 我还没连接 / 要重新授权 */
function rowStatus(key: keyof typeof KIND, r: Resource, conn: Parameters<typeof connectionState>[0]): { pills?: ReactNode; hint?: string } {
  if (key === "toolIds") {
    const tag = toolTags(r);
    return {
      pills: (
        <>
          {tag.disabled && <StatusPill tone="neutral">{t("已停用")}</StatusPill>}
          {tag.approval && <StatusPill tone="warn">{t("调用前确认")}</StatusPill>}
        </>
      ),
    };
  }
  if (key === "mcpIds") {
    const st = mcpState(r);
    return { pills: <StatusPill tone={st.tone}>{st.label}</StatusPill>, hint: st.unavailable ? MCP_UNAVAILABLE_HINT : undefined };
  }
  if (key === "integrationIds") {
    if (r.data?.status !== "ready") return { pills: <StatusPill tone="neutral">{t("草稿")}</StatusPill>, hint: INTEGRATION_DRAFT_HINT };
    const s = connectionState(conn);
    if (s === "disconnected") return { pills: <StatusPill tone="warn">{t("未连接")}</StatusPill>, hint: conn?.scope === "user" ? t("你还没连接自己的账号，Agent 用到它时会提示你先连接。") : t("还没有设置凭据，调用会失败。") };
    if (s === "reauth") return { pills: <StatusPill tone="warn">{t("需要重新授权")}</StatusPill> };
  }
  return {};
}
