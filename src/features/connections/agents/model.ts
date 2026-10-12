/**
 * 「连接与能力 → Agent」页签的纯函数（单一主助手设计 §4.5、§6.1，效果图 08a / 08b）：列出哪些 Agent、每行的来源与范围、「让 Kumi 新建」的落点。
 * node 测试直接加载。
 */
import type { AgentConfig, Bootstrap, PinnedApp, Resource } from "../../../../shared/types";
import { isKumiConfig } from "../../../../shared/assistant.ts";
import { hiddenAgentIdsOf, type BuilderSettings } from "../../../../shared/builder-agents.ts";
import type { Route } from "@/app/routes";
import { draftKey } from "@/features/conversation/drafts";
import { ontologyOptions } from "@/features/agents/ontologyBinding";
import { formatDay } from "@/lib/format";
import { locale, t } from "@/lib/i18n";

export type AgentResource = Resource<AgentConfig>;

/**
 * 不在页签里列出、也不计数的 Agent：主助手 Kumi 与内置的 Agent——与 @ 点名、子 Agent 勾选同一份名单（shared/builder-agents.ts hiddenAgentIdsOf）。
 * Kumi 的 id 取 bootstrap.assistant（工作空间设置里的 assistant 键不一定带到前端）。
 */
export function hiddenAgentIds(data: { settings?: BuilderSettings | null; assistant?: { agentId: string } | null }): Set<string> {
  return new Set(hiddenAgentIdsOf({ ...(data.settings ?? {}), ...(data.assistant ? { assistant: data.assistant } : {}) }));
}

/** 是不是页签里列出的 Agent：kind = agent，不是 Kumi（配置上的 system 标记兜底），不在 hidden 里 */
export const isListedAgent = (r: Pick<Resource, "id" | "kind" | "data">, hidden: ReadonlySet<string>): boolean =>
  r.kind === "agent" && !isKumiConfig(r.data) && !hidden.has(r.id);

export const listedAgents = (data: Pick<Bootstrap, "resources" | "settings" | "assistant">): AgentResource[] => {
  const hidden = hiddenAgentIds(data);
  return data.resources.filter((r) => isListedAgent(r, hidden)) as AgentResource[];
};

export type OriginKind = NonNullable<AgentConfig["origin"]>["kind"];

/**
 * 每行的来源（设计 §6.1）：来自自动规则 / 来自应用：X / 从对话存成 · 林夏 10/12 / 从旧版迁移。没有 origin 的老数据不写来源。
 * 规则名前端拿不到（bootstrap 里没有规则），只写「来自自动规则」；应用名取侧栏固定的应用（res:<id>），找不到时只写「来自应用」。
 * 对话存成的写起草人：只认得自己（bootstrap 里没有成员名单），别人存的只写日期。
 */
export function originText(a: AgentResource, ctx: { pinnedApps: PinnedApp[]; me: { id: string; name?: string } }): { kind: OriginKind; text: string } | null {
  const o = a.data?.origin;
  if (!o) return null;
  switch (o.kind) {
    case "rule":
      return { kind: "rule", text: t("来自自动规则") };
    case "app": {
      const name = o.ref ? ctx.pinnedApps.find((p) => p.ref === `res:${o.ref}`)?.name : undefined;
      return { kind: "app", text: name ? t("来自应用：{name}", { name }) : t("来自应用") };
    }
    case "conversation": {
      const date = formatDay(a.createdAt);
      const who = a.ownerId && a.ownerId === ctx.me.id ? ctx.me.name : undefined;
      return { kind: "conversation", text: who ? t("从对话存成 · {name} {date}", { name: who, date }) : t("从对话存成 · {date}", { date }) };
    }
    case "migrated":
      return { kind: "migrated", text: t("从旧版迁移") };
  }
}

const join = (items: string[]) => items.join(locale() === "en" ? ", " : "、");

/**
 * 每行的范围（设计 §6.2）：「只用本体 DTC 投放、资产 双11复盘」。本体取绑定的本体（ontology.ids），资产取 scope.assets；
 * 资产名在 bootstrap 的资源里找得到就写名字，找不到的合成「资产 N 个」。都没有返回 null（不写范围）。
 */
export function scopeText(a: AgentResource, resources: Resource[]): string | null {
  const names = new Map(ontologyOptions(resources).map((o) => [o.id, o.name]));
  const ontologies = (a.data?.ontology?.ids ?? []).map((id) => names.get(id)).filter((n): n is string => !!n);
  const assetIds = a.data?.scope?.assets ?? [];
  const known = assetIds.map((id) => resources.find((r) => r.id === id)?.name).filter((n): n is string => !!n);
  const unknown = assetIds.length - known.length;
  const items = [
    ...ontologies.map((name) => t("本体 {name}", { name })),
    ...known.map((name) => t("资产 {name}", { name })),
    ...(unknown > 0 ? [t("资产 {n} 个", { n: unknown })] : []),
  ];
  return items.length ? t("只用{items}", { items: join(items) }) : null;
}

/** 「让 Kumi 新建」预填的话（设计 §4.5）：光标停在末尾，用户接着写用途 */
export const askKumiCreatePrompt = () => t("帮我新建一个 Agent，用来");

/**
 * 「让 Kumi 新建」与 #/agents/new 的落点：回首页、选中 Kumi，把预填的话放进首页输入框（第一条消息发出时才建会话，
 * 与 assistantLanding 同一个做法）。还没有 Kumi（bootstrap.assistant 缺）时回首页，不点名 Agent。
 */
export function askKumiCreateLanding(workspaceId: string, kumiAgentId?: string): { route: Route; draft: { key: string; text: string } } {
  return { route: kumiAgentId ? { name: "home", agentId: kumiAgentId } : { name: "home" }, draft: { key: draftKey(workspaceId, "home"), text: askKumiCreatePrompt() } };
}
