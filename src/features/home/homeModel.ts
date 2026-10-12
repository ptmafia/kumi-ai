/**
 * 首页「问 Kumi」（单一主助手计划 S1-3，设计 §4.1，效果图 01 / 02 / 11）的纯函数：谁来回答、输入框下的一行、「试试」每条怎么显示。
 * 没有 Agent 选择器：会话都属于 Kumi；要某个 Agent 回答就 @ 它（这一条由它回答，会话仍属于 Kumi）。
 */
import type { AgentConfig, Resource } from "../../../shared/types";
import type { HomeScope, HomeStarter, HomeSuggestion } from "../../../shared/home-suggestions.ts";
import { joinList, locale, t } from "@/lib/i18n";

type Agent = Resource<AgentConfig>;

/**
 * 路由里的 ?agent=（Agent 编辑页「开始会话」、⌘K 搜到的 Agent、各处「问它」）落到首页时怎么用：
 *   - 是 Kumi 或没给：问 Kumi；
 *   - 是能 @ 的 Agent：预先 @ 它（第一条由它回答）；
 *   - 是内置构建助手（本体 / 集成 / 应用构建助手的入口还在用，批 2 并入 Kumi 的搭建模式后删掉）：会话直接建在它名下；
 *   - 其余（不存在、草稿、看不到）：问 Kumi。
 */
export function routeTarget(agentId: string | undefined, o: { kumiId?: string; builderIds: readonly string[]; mentionable: readonly Pick<Agent, "id">[] }): { kind: "kumi" } | { kind: "mention"; agentId: string } | { kind: "builder"; agentId: string } {
  if (!agentId || agentId === o.kumiId) return { kind: "kumi" };
  if (o.builderIds.includes(agentId)) return { kind: "builder", agentId };
  if (o.mentionable.some((a) => a.id === agentId)) return { kind: "mention", agentId };
  return { kind: "kumi" };
}

/** 本体名加引号：「DTC 投放」（英文用 “…”） */
const quoted = (names: string[]) => names.map((n) => t("「{name}」", { name: n })).join(locale() === "en" ? ", " : "");

/**
 * 输入框下的一行（效果图 02）：「按本体「DTC 投放」「达人营销」回答 · 可用 2 个系统集成、6 个技能」。
 * 本体多于 2 个只写前两个和总数；可用的东西一个都没有时只写本体那半句；都没有时 null。
 */
export function scopeLine(scope: HomeScope | null | undefined): string | null {
  if (!scope) return null;
  const names = scope.ontologies.map((o) => o.name);
  const onto =
    names.length === 0
      ? null
      : names.length <= 2
        ? t("按本体{names}回答", { names: quoted(names) })
        : t("按本体{names}等 {n} 个回答", { names: quoted(names.slice(0, 2)), n: names.length });
  const caps = [
    scope.integrations > 0 ? t("{n} 个系统集成", { n: scope.integrations }) : null,
    scope.skills > 0 ? t("{n} 个技能", { n: scope.skills }) : null,
    scope.tools > 0 ? t("{n} 个工具", { n: scope.tools }) : null,
  ].filter((x): x is string => !!x);
  const can = caps.length ? t("可用 {list}", { list: joinList(caps) }) : null;
  const parts = [onto, can].filter((x): x is string => !!x);
  return parts.length ? parts.join(" · ") : null;
}

/** 「试试」一条怎么显示、点了做什么 */
export type SuggestionView = {
  key: string;
  text: string;
  /** 第二行的来源：本体 · X / 接着最近的会话 / 你建的自动规则 / 新建本体 / 上传文件 / 接入数据 / 了解 Kumi */
  source: string;
  icon: "ontology" | "session" | "rule" | "upload" | "connect" | "about";
  /** prompt：填进输入框；session：打开那个会话；upload：填进输入框并打开选文件 */
  action: { kind: "prompt"; text: string } | { kind: "session"; sessionId: string } | { kind: "upload"; text: string };
};

const STARTER_TEXT: Record<HomeStarter, () => { text: string; source: string }> = {
  ontology: () => ({ text: t("帮我建一套投放分析的本体，看各渠道花了多少、回报多少"), source: t("新建本体") }),
  upload: () => ({ text: t("我有一份销售表，看看能分析什么"), source: t("上传文件") }),
  connect: () => ({ text: t("接入广告平台的数据"), source: t("接入数据") }),
  about: () => ({ text: t("Kumi 能帮我做什么？"), source: t("了解 Kumi") }),
};

export function suggestionView(s: HomeSuggestion): SuggestionView {
  switch (s.kind) {
    case "ontology":
      return { key: `o:${s.ontologyId}:${s.text}`, text: s.text, source: t("本体 · {name}", { name: s.ontologyName }), icon: "ontology", action: { kind: "prompt", text: s.text } };
    case "session":
      return { key: `s:${s.sessionId}`, text: t("接着做：{name}", { name: s.name }), source: t("接着最近的会话"), icon: "session", action: { kind: "session", sessionId: s.sessionId } };
    case "rule": {
      const text = t("「{title}」最近有没有触发？", { title: s.title });
      return { key: `r:${s.ruleId}`, text, source: t("你建的自动规则"), icon: "rule", action: { kind: "prompt", text } };
    }
    case "starter": {
      const { text, source } = STARTER_TEXT[s.starter]();
      const icon = s.starter === "ontology" ? "ontology" : s.starter;
      return { key: `starter:${s.starter}`, text, source, icon, action: s.starter === "upload" ? { kind: "upload", text } : { kind: "prompt", text } };
    }
  }
}

/** 「先让 Kumi 认识你的业务」卡的两个按钮预填的话（设计 §4.6；批 2 接上搭建模式） */
export const onboardingPrefill = () => ({ ontology: t("帮我新建一个本体"), connect: t("帮我接入数据：") });
