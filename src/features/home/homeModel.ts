/**
 * 首页「问 Kumi」（单一主助手计划 S1-3，设计 §4.1，效果图 01 / 02 / 11）的纯函数：谁来回答、输入框下的一行、「试试」每条怎么显示。
 * 没有 Agent 选择器：会话都属于 Kumi；要某个 Agent 回答就 @ 它（这一条由它回答，会话仍属于 Kumi）。
 */
import type { AgentConfig, Resource } from "../../../shared/types";
import type { HomeScope, HomeStarter, HomeSuggestion } from "../../../shared/home-suggestions.ts";
import { locale, t } from "@/lib/i18n";

type Agent = Resource<AgentConfig>;

/**
 * 路由里的 ?agent=（Agent 编辑页「开始会话」、⌘K 搜到的 Agent、各处「问它」）落到首页时怎么用：
 *   - 是 Kumi 或没给：问 Kumi；
 *   - 是能 @ 的 Agent：预先 @ 它（第一条由它回答）；
 *   - 其余（不存在、草稿、看不到、内置的）：问 Kumi。搭建（本体 / 应用 / 集成）都在 Kumi 的搭建模式里，见 ./kumiBuild.ts。
 */
export function routeTarget(agentId: string | undefined, o: { kumiId?: string; mentionable: readonly Pick<Agent, "id">[] }): { kind: "kumi" } | { kind: "mention"; agentId: string } {
  if (!agentId || agentId === o.kumiId) return { kind: "kumi" };
  if (o.mentionable.some((a) => a.id === agentId)) return { kind: "mention", agentId };
  return { kind: "kumi" };
}

/** 本体名加引号：「DTC 投放」（英文用 “…”） */
const quoted = (names: string[]) => names.map((n) => t("「{name}」", { name: n })).join(locale() === "en" ? ", " : "");

/**
 * 输入框下的一行（效果图 02）：「会按本体「DTC 投放」「达人营销」回答」。本体多于 2 个只写前两个和总数（「会按「A」「B」等 4 套本体回答」）；没有本体时 null。
 * 不再写「可用 2 个系统集成、6 个技能、2 个工具」（一致性审查附录 A-9：露出实现细节，用户要的是「按什么回答」，不是 Kumi 手里有几样东西）。
 */
export function scopeLine(scope: HomeScope | null | undefined): string | null {
  if (!scope) return null;
  const names = scope.ontologies.map((o) => o.name);
  const onto =
    names.length === 0
      ? null
      : names.length <= 2
        ? t("会按本体{names}回答", { names: quoted(names) })
        : // 「等 4 个回答」读起来像「4 个回答」（UX 审查 #28）：写成「等 4 套本体」
          t("会按{names}等 {n} 套本体回答", { names: quoted(names.slice(0, 2)), n: names.length });
  return onto;
}

/**
 * 「试试」里放哪些（一致性审查附录 A-5：同一屏只留一处主入口）：新工作空间显示「先让 Kumi 认识你的业务」卡（新建本体 / 接入数据）时，
 * 「试试」只放问题，不再放同样指向新建本体、接入数据的两条起步建议。
 */
export function homeSuggestionsFor(list: readonly HomeSuggestion[], o: { onboarding: boolean }): HomeSuggestion[] {
  return o.onboarding ? list.filter((s) => !(s.kind === "starter" && (s.starter === "ontology" || s.starter === "connect"))) : [...list];
}

/** 「试试」一条怎么显示、点了做什么 */
export type SuggestionView = {
  key: string;
  text: string;
  /** 第二行的来源：本体 · X / 接着最近的会话 / 你建的自动规则 / 新建本体 / 上传文件 / 接入数据 / 常见问题 */
  source: string;
  icon: "ontology" | "session" | "rule" | "upload" | "connect" | "about";
  /** prompt：填进输入框；session：打开那个会话；upload：填进输入框并打开选文件 */
  action: { kind: "prompt"; text: string } | { kind: "session"; sessionId: string } | { kind: "upload"; text: string };
};

// 还没有已发布本体时的起步建议：营销人最常问的几件事，说法平实（不写通用聊天的例子）
const STARTER_TEXT: Record<HomeStarter, () => { text: string; source: string }> = {
  ontology: () => ({ text: t("帮我建一套投放分析的本体，看各渠道花了多少、回报多少"), source: t("新建本体") }),
  upload: () => ({ text: t("我有一份活动花费表，看看哪些活动不划算"), source: t("上传文件") }),
  connect: () => ({ text: t("把广告平台和店铺的数据接进来"), source: t("接入数据") }),
  about: () => ({ text: t("上个月各渠道花了多少钱、带来多少订单？"), source: t("常见问题") }),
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

