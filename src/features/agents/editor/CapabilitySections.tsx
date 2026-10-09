import type { ReactNode } from "react";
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
import { Section } from "./FormField";
import { bindableSkills, skillDescription, skillDisplayName } from "@/features/connections/skills/builtin";
import type { AgentForm, SectionProps } from "./useAgentForm";
import { builderAgentIds } from "@/features/home/lastAgent";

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
}: {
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
          onToggle={(id) => form.set(field, toggleId(selected, id))}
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

/** 能力（spec §9.2）：Skills、工具、MCP、系统集成四组，上限 30 / 30 / 10 / 10。 */
export function CapabilitySection({ form, readOnly, data }: SectionProps) {
  const dangling = danglingRefs(form.draft, data.resources);
  const hidden = hiddenRefsOf(form.draft, data.resources);
  const of = (kind: string) => data.resources.filter((r) => r.kind === kind);
  // 我对每个集成的连接状态（一次取齐）：未连接的标出来——每个人凭据的集成，运行时用运行者自己的账号
  const conns = useIntegrationConnections(of("integration").map((r) => r.id));
  return (
    <Section
      id="capabilities"
      title={t("能力")}
      description={t("只开放任务需要的能力。技能用到时才加载全文，不会扩大工具权限。")}
    >
      <ChoiceGroup
        form={form}
        readOnly={readOnly}
        field="skillIds"
        title={FIELD_LABEL.skillIds}
        manage={{ name: "connections", tab: "skills" }}
        dangling={countOf(dangling, "skillIds")}
        hidden={countOf(hidden, "skillIds")}
        empty={t("还没有技能。先上传 SKILL.md 或完整的 ZIP 技能包，再绑定给 Agent。")}
        // 内置技能由下面「记忆与资产」里的开关提供，不在这里勾（走查 K-21）；已勾上的仍列出来，好取消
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
              <span className="block text-ink-3">{(s.data?.files?.length ?? 0) === 1 ? t("1 个文件 · 按需加载") : t("{n} 个文件 · 按需加载", { n: s.data?.files?.length ?? 0 })}</span>
            </>
          ),
        }))}
      />
      <ChoiceGroup
        form={form}
        readOnly={readOnly}
        field="toolIds"
        title={FIELD_LABEL.toolIds}
        manage={{ name: "connections", tab: "tools" }}
        dangling={countOf(dangling, "toolIds")}
        hidden={countOf(hidden, "toolIds")}
        empty={t("还没有工具。")}
        items={of("tool").map((tool) => {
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
        empty={t("尚未添加 MCP 服务。支持 Streamable HTTP 与 SSE 连接。")}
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
        empty={t("还没有系统集成。可以在「连接与能力 → 系统集成」里让集成构建助手帮你新建。")}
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
    </Section>
  );
}

/** 子 Agent（spec §9.2）：除自己以外的 Agent，最多 5 个。内置构建助手不列（已经勾上的仍列出来，好取消）。 */
export function SubAgentSection({ form, readOnly, data, agentId }: SectionProps) {
  const builders = builderAgentIds(data.settings ?? {});
  const others = data.resources.filter(
    (r) => r.kind === "agent" && r.id !== agentId && (!builders.includes(r.id) || form.draft.subAgentIds.includes(r.id)),
  ) as Resource<AgentConfig>[];
  return (
    <Section id="subagents" title={t("子 Agent")} description={t("这个 Agent 可以把任务交给子 Agent。最多套 3 层，子 Agent 用掉的 token 计入这次运行。")}>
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
    </Section>
  );
}

/** 审批（spec §9.2）：免审批白名单只能移除，不能在这里添加（基线 §3）。 */
export function ApprovalSection({ form, readOnly, data }: SectionProps) {
  const label = useToolLabeler(data.resources);
  const list = form.draft.autoApprove;
  return (
    <Section
      id="approvals"
      title={t("审批")}
      description={t("白名单里的工具不再逐次询问，直接执行。白名单只能在会话的审批卡上勾选「以后自动允许」来添加，这里只能移除。")}
    >
      <h3 className="m-0 text-ui font-semibold text-ink">{FIELD_LABEL.autoApprove}</h3>
      {list.length === 0 ? (
        <p className="m-0 text-caption text-ink-3">{t("当前没有免审批工具，所有设成「调用前确认」的工具都会逐次询问。")}</p>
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
    </Section>
  );
}
