import type { ReactNode } from "react";
import { agentSkillToggle, builtinTools, looseTools, toolsOfSkill } from "@/features/connections/skills/skillTools";
import { ArrowUpRight, CircleSlash, ShieldCheck, Undo2 } from "lucide-react";
import type { AgentConfig, Resource } from "../../../../shared/types";
import { AgentAvatar, agentAvatarProps } from "@/components/AgentAvatar";
import { readOnlyGuard } from "@/components/readOnly";
import { StatusPill } from "@/components/StatusPill";
import { Button } from "@/components/ui/button";
import { ChoiceList } from "@/components/ChoiceList";
import { FieldError } from "@/components/ui/field";
import type { Route } from "@/app/routes";
import { go } from "@/app/useRoute";
import { useToolLabeler } from "@/features/conversation/useToolLabeler";
import { useIntegrationConnections } from "@/features/connections/integrations/api";
import { connectionState } from "@/features/connections/integrations/model";
import { t } from "@/lib/i18n";
import { INTEGRATION_DRAFT_HINT, MCP_UNAVAILABLE_HINT, danglingText, integrationTags, limitReason, mcpState, mcpToolsText, toggleId, toolTags } from "../capabilities";
import { FIELD_LABEL, LIMITS, danglingRefs, hiddenRefsOf, type IdListKey } from "../model";
import { fieldDomId } from "../sections";
import { BUILTIN_GROUP_TEXT, bindableSkills, skillDescription, skillDisplayName } from "@/features/connections/skills/builtin";
import { BUILTIN_GROUPS, builtinEnvOf, groupActive, groupReady, setBuiltinGroup } from "../../../../shared/builtin-skills.ts";
import { AppGapNote } from "../appReadiness";
import type { AgentForm, SectionProps } from "./useAgentForm";
import { hiddenAgentIds } from "@/app/hiddenAgents";

type Item = { id: string; title: string; searchText?: string; leading?: ReactNode; tags?: ReactNode; description?: ReactNode; hint?: (checked: boolean) => ReactNode };

/** 一组勾选列表（共用 ChoiceList）：标题、已选 n / 共 m、上限与达到上限的说明、「管理 ↗」、失效引用的提示、勾选行。 */
function ChoiceGroup({
  field,
  title,
  manage,
  form,
  readOnly,
  dangling,
  hidden = 0,
  empty,
  items,
  onToggle,
}: {
  /** 勾选时另有联动（技能带上它附带的工具）；不给就只改这一项 */
  onToggle?: (id: string, on: boolean) => void;
  field: IdListKey;
  title: string;
  manage?: Route;
  form: AgentForm;
  readOnly: boolean;
  dangling: number;
  /** 绑定着、但在我看不到的目录里的（保存时保留） */
  hidden?: number;
  empty: string;
  items: Item[];
}) {
  const selected = form.draft[field];
  const max = LIMITS[field];
  const guard = readOnlyGuard(readOnly);
  const error = form.shown[field];
  const heading = <h3 className="m-0 text-ui font-semibold text-ink">{title}</h3>;
  const manageLink = manage && (
    <Button variant="link" size="sm" className="ml-auto" onClick={() => go(manage)}>
      {t("管理")}
      <ArrowUpRight />
    </Button>
  );
  const notes = (
    <>
      {error && <FieldError>{error}</FieldError>}
      {dangling > 0 && <p className="m-0 text-caption text-warn-fg">{danglingText(field, dangling)}</p>}
      {hidden > 0 && <p className="m-0 text-caption text-ink-3">{t("另有 {n} 项绑定在你无权查看的目录里，保存时会保留。", { n: hidden })}</p>}
    </>
  );
  return (
    <div id={fieldDomId(field)} tabIndex={-1} className="flex flex-col gap-1.5 outline-none">
      {items.length === 0 ? (
        <>
          <div className="flex items-center gap-2">
            {heading}
            {manageLink}
          </div>
          {notes}
          <p className="m-0 text-caption text-ink-3">{empty}</p>
        </>
      ) : (
        <ChoiceList
          label={title}
          title={heading}
          aside={
            <>
              <span className="text-micro text-ink-3">{t("最多 {n} 个", { n: max })}</span>
              {!readOnly && selected.length >= max && <span className="text-caption text-ink-3">{t("已达上限，取消勾选其他项后才能再选")}</span>}
              {manageLink}
            </>
          }
          checkboxProps={guard}
          onToggle={(id) => (onToggle ? onToggle(id, !selected.includes(id)) : form.set(field, toggleId(selected, id)))}
          items={items.map((it) => {
            const checked = selected.includes(it.id);
            // 查看者不置灰（只读 ≠ 禁用），所以上限规则只对可编辑的用户生效
            const reason = readOnly ? null : limitReason(field, selected, it.id);
            return {
              id: it.id,
              label: it.title,
              searchText: it.searchText,
              checked,
              disabled: !!reason,
              tooltip: reason ?? undefined,
              leading: it.leading,
              tags: it.tags,
              description: it.description,
              hint: it.hint?.(checked),
            };
          })}
        />
      )}
      {items.length > 0 && notes}
    </div>
  );
}

const countOf = (list: { key: IdListKey }[], key: IdListKey) => list.filter((x) => x.key === key).length;

/** 「添加能力」对话框里的四组勾选（技能、工具、MCP、系统集成，上限 30 / 30 / 10 / 10）。 */
export function CapabilityChoices({ form, readOnly, data }: SectionProps) {
  const dangling = danglingRefs(form.draft, data.resources);
  const hidden = hiddenRefsOf(form.draft, data.resources);
  const of = (kind: string) => data.resources.filter((r) => r.kind === kind);
  // 我对每个集成的连接状态（一次取齐）：未连接的标出来——每个人凭据的集成，运行时用运行者自己的账号
  const conns = useIntegrationConnections(of("integration").map((r) => r.id));
  return (
    <>
      <ChoiceGroup
        form={form}
        readOnly={readOnly}
        field="skillIds"
        title={FIELD_LABEL.skillIds}
        manage={{ name: "connections", tab: "skills" }}
        dangling={countOf(dangling, "skillIds")}
        hidden={countOf(hidden, "skillIds")}
        empty={t("还没有技能。先在「连接与能力 → 技能」里新建或上传。")}
        // 技能附带的工具跟着技能一起绑定 / 解绑（一致性审查附录 A-10：工具并进技能）
        onToggle={(id, on) => form.update(agentSkillToggle({ skillIds: form.draft.skillIds, toolIds: form.draft.toolIds }, data.resources, id, on))}
        // 内置技能在下面单独一组（开关的视图），不按资源勾进 skillIds；老配置里已勾上的仍列出来，好取消
        items={bindableSkills(of("skill"), form.draft.skillIds).map((s) => ({
          id: s.id,
          title: skillDisplayName(s),
          searchText: `${s.name} ${skillDescription(s) ?? ""}`,
          tags: (
            <StatusPill tone="neutral" icon={null} className="font-mono">
              {`v${s.data?.version ?? "1.0"}`}
            </StatusPill>
          ),
          description: (
            <>
              {skillDescription(s)}
              <span className="block text-ink-3">
                {(s.data?.files?.length ?? 0) === 1 ? t("1 个文件 · 按需加载") : t("{n} 个文件 · 按需加载", { n: s.data?.files?.length ?? 0 })}
                {toolsOfSkill(data.resources, s.id).length > 0 && <> · {t("附带 {n} 个工具", { n: toolsOfSkill(data.resources, s.id).length })}</>}
              </span>
            </>
          ),
        }))}
      />
      <BuiltinSkillChoices form={form} readOnly={readOnly} data={data} />
      <ChoiceGroup
        form={form}
        readOnly={readOnly}
        field="toolIds"
        title={t("内置工具")}
        manage={{ name: "connections", tab: "skills" }}
        dangling={countOf(dangling, "toolIds")}
        hidden={countOf(hidden, "toolIds")}
        empty={t("还没有工具。")}
        // 技能附带的工具不在这里单独勾（跟着技能走，附录 A-10）；这里只列内置工具和没归到技能下的
        items={[...builtinTools(of("tool"), { demo: true }), ...looseTools(data.resources)].map((tool) => {
          const tag = toolTags(tool);
          return {
            id: tool.id,
            title: tool.name,
            searchText: tool.data?.description,
            tags: (
              <>
                <StatusPill tone="neutral" icon={null}>
                  {tag.typeLabel}
                </StatusPill>
                {tag.disabled && (
                  <StatusPill tone="neutral" icon={CircleSlash}>
                    {t("已停用")}
                  </StatusPill>
                )}
                {tag.approval && (
                  <StatusPill tone="warn" icon={ShieldCheck}>
                    {t("调用前确认")}
                  </StatusPill>
                )}
              </>
            ),
            description: tool.data?.description,
          };
        })}
      />
      <ChoiceGroup
        form={form}
        readOnly={readOnly}
        field="mcpIds"
        title={FIELD_LABEL.mcpIds}
        manage={{ name: "connections", tab: "mcp" }}
        dangling={countOf(dangling, "mcpIds")}
        hidden={countOf(hidden, "mcpIds")}
        empty={t("尚未添加 MCP 服务。支持 Streamable HTTP 连接。")}
        items={of("mcp").map((m) => {
          const st = mcpState(m);
          return {
            id: m.id,
            title: m.name,
            searchText: `${m.data?.description ?? ""} ${m.data?.url ?? ""}`,
            tags: (
              <>
                <StatusPill tone={st.tone}>{st.label}</StatusPill>
                <span className="text-caption font-normal text-ink-3 tabular-nums">{mcpToolsText(m)}</span>
              </>
            ),
            // 没有描述时显示服务地址：URL 用等宽（spec §4.2）
            description: m.data?.description || <span className="font-mono">{m.data?.url}</span>,
            hint: (checked) => (checked && st.unavailable ? <span className="mt-1 block text-caption text-warn-fg">{MCP_UNAVAILABLE_HINT}</span> : null),
          };
        })}
      />
      <ChoiceGroup
        form={form}
        readOnly={readOnly}
        field="integrationIds"
        title={FIELD_LABEL.integrationIds}
        manage={{ name: "connections", tab: "integrations" }}
        dangling={countOf(dangling, "integrationIds")}
        hidden={countOf(hidden, "integrationIds")}
        empty={t("还没有系统集成。可以在「连接与能力 → 系统集成」里点「接入数据」，让 Kumi 帮你接上。")}
        items={of("integration").map((i) => {
          const tag = integrationTags(i);
          const conn = connectionState(conns.map[i.id]);
          return {
            id: i.id,
            title: i.name,
            searchText: i.data?.description,
            tags: (
              <>
                <StatusPill tone={tag.draft ? "neutral" : "ok"}>{tag.statusLabel}</StatusPill>
                <StatusPill tone="neutral" icon={null}>
                  {tag.authLabel}
                </StatusPill>
                {conn === "disconnected" && <StatusPill tone="warn">{t("未连接")}</StatusPill>}
                {conn === "reauth" && <StatusPill tone="warn">{t("需要重新授权")}</StatusPill>}
                <span className="text-caption font-normal text-ink-3 tabular-nums">{tag.actionsText}</span>
              </>
            ),
            description: i.data?.description,
            // 草稿也能绑定（先绑好、改成可用后就生效），但要说清楚现在运行时没有它的工具
            hint: (checked) =>
              tag.draft ? (
                <span className="mt-1 block text-caption text-warn-fg">{INTEGRATION_DRAFT_HINT}</span>
              ) : checked && (conn === "disconnected" || conn === "reauth") ? (
                <span className="mt-1 block text-caption text-warn-fg">
                  {conns.map[i.id]?.scope === "user" ? t("你还没连接自己的账号，Agent 用到它时会提示你先连接。") : t("还没有设置凭据，调用会失败。")}
                </span>
              ) : null,
          };
        })}
      />
    </>
  );
}

/**
 * 「内置技能」组（2026-10-09，取代走查 K-21「内置技能不在勾选列表里」）：一行一个开关，勾选框是开关的视图——
 * 技能构建 = 能创建技能、应用构建 = 能做应用（一并打开沙箱）、集成构建 = 能接入新系统、交互卡片技能（五个一组）= 交互卡片。
 * 勾选显示的是「现在提供给 Agent 没有」（shared/builtin-skills.ts groupActive）；应用构建在工作空间没准备好时不能勾，写明原因，
 * 所有者有「去设置」。
 */
export function BuiltinSkillChoices({ form, readOnly, data }: Omit<SectionProps, "agentId">) {
  const env = builtinEnvOf(data.settings);
  const title = t("内置技能");
  const guard = readOnlyGuard(readOnly);
  return (
    <div id="builtin-skills" data-builtin-skills className="flex flex-col gap-1.5">
      <ChoiceList
        label={title}
        title={<h3 className="m-0 text-ui font-semibold text-ink">{title}</h3>}
        aside={<span className="text-micro text-ink-3">{t("随 Agent 的开关提供，不占技能名额")}</span>}
        checkboxProps={guard}
        onToggle={(id, next) => form.update(setBuiltinGroup(builtinFlagsOf(form.draft), id as (typeof BUILTIN_GROUPS)[number]["id"], next))}
        items={BUILTIN_GROUPS.map((g) => {
          const text = BUILTIN_GROUP_TEXT[g.id];
          const checked = groupActive(form.draft, g.id, env);
          const blocked = !groupReady(g.id, env);
          return {
            id: g.id,
            label: t(text.name),
            searchText: `${g.skills.join(" ")} ${t(text.description)}`,
            checked,
            // 工作空间没准备好：不能勾（查看者不置灰，只读 ≠ 禁用）
            disabled: !readOnly && blocked && !checked,
            tags: (
              <StatusPill tone="neutral" icon={null}>
                {t("内置")}
              </StatusPill>
            ),
            description: (
              <>
                {t(text.description)}
                <span className="block text-ink-3">{t(text.linked)}</span>
              </>
            ),
            hint: blocked ? (
              <span className="mt-1 block text-caption">
                <AppGapNote data={data} />
              </span>
            ) : undefined,
          };
        })}
      />
    </div>
  );
}

/** 表单草稿里决定内置技能的几个开关（form.update 只改这几项） */
const builtinFlagsOf = (d: AgentForm["draft"]) => ({ skillCreator: d.skillCreator === true, appCreator: d.appCreator === true, sandboxTools: d.sandboxTools, integrationCreator: d.integrationCreator === true, ontologyCreator: d.ontologyCreator === true, interactiveUi: d.interactiveUi !== false });

/** 「选择 Agent」对话框：除自己以外的 Agent，最多 5 个。内置的 Agent 不列（已经勾上的仍列出来，好取消）。 */
export function SubAgentChoices({ form, readOnly, data, agentId }: SectionProps) {
  const builders = hiddenAgentIds(data.settings ?? {});
  const others = data.resources.filter(
    (r) => r.kind === "agent" && r.id !== agentId && (!builders.includes(r.id) || form.draft.subAgentIds.includes(r.id)),
  ) as Resource<AgentConfig>[];
  return (
      <ChoiceGroup
        form={form}
        readOnly={readOnly}
        field="subAgentIds"
        title={FIELD_LABEL.subAgentIds}
        dangling={countOf(danglingRefs(form.draft, data.resources), "subAgentIds")}
        hidden={countOf(hiddenRefsOf(form.draft, data.resources), "subAgentIds")}
        empty={t("还没有其他 Agent 可以作为子 Agent。先创建一个专职 Agent 再回来绑定。")}
        items={others.map((a) => ({
          id: a.id,
          title: a.name,
          searchText: a.data?.description,
          leading: <AgentAvatar {...agentAvatarProps(a)} size="xs" />,
          description: a.data?.description || t("没有填写描述"),
        }))}
      />
  );
}

/** 免确认的工具（高级 → 权限）：只能移除，不能在这里添加——要在会话的确认卡上勾「以后自动允许」（基线 §3）。 */
export function AutoApproveList({ form, readOnly, data }: SectionProps) {
  const label = useToolLabeler(data.resources);
  const list = form.draft.autoApprove;
  return (
    <div id={fieldDomId("autoApprove")} tabIndex={-1} className="flex flex-col gap-1.5 outline-none">
      <p className="m-0 text-ui font-medium text-ink">{FIELD_LABEL.autoApprove}</p>
      <p className="m-0 text-caption text-ink-3">{t("在会话的确认卡上勾「以后自动执行」后出现在这里，对所有使用这个 Agent 的人生效；这里只能移除。")}</p>
      {list.length === 0 ? (
        <p className="m-0 text-caption text-ink-3">{t("还没有。")}</p>
      ) : (
        <div className="rounded-lg border border-border-soft bg-surface px-3">
          {list.map((name) => (
            <div key={name} className="flex items-center gap-3 border-b border-divider py-2.5 last:border-0">
              <span className="min-w-0 flex-1">
                <span className="block truncate text-ui font-medium text-ink">{label(name, {}).name}</span>
                <span className="block truncate font-mono text-micro text-ink-3">{name}</span>
              </span>
              {!readOnly && (
                <Button variant="secondary" size="sm" onClick={() => form.set("autoApprove", list.filter((x) => x !== name))}>
                  <Undo2 />
                  {t("恢复询问")}
                </Button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
