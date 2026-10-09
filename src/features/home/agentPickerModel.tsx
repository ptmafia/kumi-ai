// 首页 Agent 选择器的选项与分组（规模化审查第 5 节、docs/ui-lists.md）。纯函数，node 测试直接加载。
import type { AgentConfig, Resource } from "../../../shared/types";
import type { ComboGroup, ComboOption } from "@/components/Combobox";
import { AgentAvatar, agentAvatarProps } from "@/components/AgentAvatar";
import { Badge } from "@/components/ui/badge";
import { agentCapabilities, agentModelLabel } from "@/app/agentInfo";
import { locale, t } from "@/lib/i18n";
import { compareNames } from "@/lib/search";
import { COMBO_SEARCH_THRESHOLD } from "@/components/Combobox";

/** 创建不到 7 天、我还没用过的已发布 Agent 标「新」 */
const NEW_MS = 7 * 86400_000;

export type PickerContext = {
  /** 本人最近用过的（bootstrap.recentAgentIds，没有时用本机记的上次那个） */
  recentIds: string[];
  /** 团队常用（bootstrap.popularAgentIds） */
  popularIds: string[];
  /** 内置构建助手 */
  builderIds: string[];
  resources: Resource[];
  now?: number;
};

/**
 * 分组：最近用过（≤5）→ 团队常用（≤5，排除最近用过的）→ 全部 Agent（已发布，按名称）→ 内置助手 → 我的草稿（只有能编辑的人看得到）。
 * 同一个 Agent 只出现一次；草稿只在「我的草稿」里。8 个以内不分组，直接平铺。
 */
export function agentPickerOptions(agents: Resource<AgentConfig>[], ctx: PickerContext): { options: ComboOption[]; groups: ComboGroup[] } {
  const now = ctx.now ?? Date.now();
  const providers = new Set(ctx.resources.filter((r) => r.kind === "provider").map((r) => r.id));
  const builders = new Set(ctx.builderIds);
  const byId = new Map(agents.map((a) => [a.id, a]));
  const isDraft = (a: Resource<AgentConfig>) => a.data?.status !== "ready";
  const normal = (id: string) => {
    const a = byId.get(id);
    return a && !isDraft(a) && !builders.has(a.id) ? a : undefined;
  };
  const used = new Set<string>();
  const take = (ids: string[]) => {
    const out: Resource<AgentConfig>[] = [];
    for (const id of ids) {
      const a = normal(id);
      if (a && !used.has(a.id) && out.length < 5) {
        out.push(a);
        used.add(a.id);
      }
    }
    return out;
  };
  const recent = take(ctx.recentIds);
  const popular = take(ctx.popularIds);
  const lang = locale();
  const byName = (a: Resource, b: Resource) => compareNames(a.name, b.name, lang);
  const all = agents.filter((a) => !used.has(a.id) && !isDraft(a) && !builders.has(a.id)).sort(byName);
  const builtin = agents.filter((a) => builders.has(a.id)).sort(byName);
  const drafts = agents.filter((a) => isDraft(a) && !builders.has(a.id)).sort(byName);
  const recentSet = new Set(ctx.recentIds);

  const option = (a: Resource<AgentConfig>, group: string): ComboOption => {
    const d = a.data ?? ({} as AgentConfig);
    const caps = agentCapabilities(a);
    const description = d.description?.trim() || t("{skills} 个技能 · {tools} 个工具", { skills: caps.skills, tools: caps.tools + caps.mcps + caps.integrations });
    const brokenModel = !!d.providerId && d.providerId !== "demo" && !providers.has(d.providerId);
    const fresh = !isDraft(a) && !builders.has(a.id) && now - (a.createdAt ?? 0) < NEW_MS && !recentSet.has(a.id);
    return {
      value: a.id,
      label: a.name,
      description,
      group,
      title: [a.name, d.description?.trim(), t("模型：{model}", { model: brokenModel ? t("模型不可用") : agentModelLabel(a, ctx.resources) })].filter(Boolean).join("\n"),
      leading: <AgentAvatar {...agentAvatarProps(a)} size="xs" />,
      tags: (
        <>
          {isDraft(a) && <Badge variant="outline">{t("草稿")}</Badge>}
          {fresh && <Badge variant="info">{t("新")}</Badge>}
          {brokenModel && <Badge variant="warn">{t("模型不可用")}</Badge>}
        </>
      ),
    };
  };

  if (agents.length <= COMBO_SEARCH_THRESHOLD) {
    const flat = [...recent, ...popular, ...all, ...builtin, ...drafts];
    return { options: flat.map((a) => ({ ...option(a, ""), group: undefined })), groups: [] };
  }
  const groups: ComboGroup[] = [
    { key: "recent", title: t("最近用过") },
    { key: "popular", title: t("团队常用") },
    { key: "all", title: t("全部 Agent（{n}）", { n: all.length }) },
    { key: "builtin", title: t("内置助手") },
    { key: "drafts", title: t("我的草稿") },
  ];
  return {
    options: [...recent.map((a) => option(a, "recent")), ...popular.map((a) => option(a, "popular")), ...all.map((a) => option(a, "all")), ...builtin.map((a) => option(a, "builtin")), ...drafts.map((a) => option(a, "drafts"))],
    groups,
  };
}
