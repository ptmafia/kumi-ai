import type { ReactNode } from "react";
import { ArrowRight, MessageSquareText } from "lucide-react";
import { workspaceId } from "@/api";
import { go } from "@/app/useRoute";
import { Button } from "@/components/ui/button";
import { saveDraft } from "@/features/conversation/drafts";
import { assistantLanding } from "@/features/connections/integrations/assistantEntry";
import { locale, t } from "@/lib/i18n";
import { isMetricReuse, type OntologyDef } from "../../../shared/ontology/types.ts";
import { Say, UserText } from "./parts";
import { ontologySummary, sampleQuestions } from "./readable";
import { msg } from "../../../shared/i18n/index.ts";

/** 用这个 Agent 问：回首页选中它、把问题放进输入框（第一条消息发出时才建会话，与集成构建助手同一个入口） */
export function askAgent(agentId: string, question: string) {
  const landing = assistantLanding(workspaceId, agentId, question);
  if (landing.draft) saveDraft(landing.draft.key, landing.draft.text);
  go(landing.route);
}

/**
 * 总览与公共本体页概览开头的业务摘要（计划 §F.1）：几句话讲清覆盖哪些业务对象、数据从哪来、团队维护哪些、有哪些指标；
 * 下面 3–5 个「可以问的问题」，点了用绑定这个本体的 Agent 开新会话并预填。没有 Agent 绑定时写一句怎么做，给「去绑定」。
 * def 用已发布的定义（问题只问能算的指标）；还没发布时用草稿，问题不可点。
 * 公共本体页 / 场景页的概览把它当主行动区（计划 M2-9）：status 写现在能不能用，actions 是按状态给的主按钮与次要按钮，放在摘要和问题之间；
 * 这时「还没绑定 Agent」的提示交给主按钮（bindHint=false）。
 */
export function BusinessSummary({
  def,
  core = null,
  agents,
  published,
  benchmarks,
  status,
  actions,
  bindHint = true,
}: {
  def: OntologyDef;
  core?: OntologyDef | null;
  agents: { id: string; name: string }[];
  published: boolean;
  benchmarks?: string[];
  status?: ReactNode;
  actions?: ReactNode;
  bindHint?: boolean;
}) {
  const lines = ontologySummary(def, core);
  const availability = new Map(def.metrics.flatMap((m) => (isMetricReuse(m) ? [] : [[m.name, m.availability] as const])));
  const questions = sampleQuestions(def, { benchmarks, core, available: (n) => availability.get(n)?.live !== false });
  if (!lines.length && !actions) return null;
  const agent = agents[0];
  const canAsk = published && !!agent;
  return (
    <section className="flex flex-col gap-3 rounded-lg border border-border-soft bg-surface p-4" data-ontology-summary aria-label={t("这套本体讲的是什么")}>
      <div className="flex flex-col gap-1">
        <h2 className="m-0 text-ui font-semibold text-ink">{t("这套本体讲的是什么")}</h2>
        <p className="m-0 text-ui text-ink-2" data-ontology-summary-text>
          {lines.map((l, i) => (
            <span key={i}>
              {i > 0 && locale() === "en" && " "}
              <Say p={l} />
            </span>
          ))}
        </p>
        {status && (
          <p className="m-0 mt-1 text-ui text-ink" data-ontology-readiness>
            {status}
          </p>
        )}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      {questions.length > 0 && (
        <div className="flex flex-col gap-2" data-ontology-questions>
          <h3 className="m-0 text-caption font-medium text-ink-3">
            {canAsk ? <UserText source={msg("可以这样问（点一下用「{agent}」开新会话）")} params={{ agent: agent.name }} /> : t("可以这样问")}
          </h3>
          <ul className="m-0 flex list-none flex-wrap gap-2 p-0">
            {questions.map((q) => (
              <li key={q} className="min-w-0">
                {canAsk ? (
                  <Button variant="secondary" size="sm" className="h-auto max-w-full py-1.5 text-left whitespace-normal" onClick={() => askAgent(agent.id, q)} data-ontology-question>
                    <MessageSquareText />
                    <span data-user-content>{q}</span>
                  </Button>
                ) : (
                  <span data-ontology-question className="inline-flex items-center gap-1.5 rounded-md bg-surface-2 px-2.5 py-1.5 text-ui text-ink-2">
                    <MessageSquareText aria-hidden className="size-3.5 shrink-0 text-ink-3" />
                    <span data-user-content>{q}</span>
                  </span>
                )}
              </li>
            ))}
          </ul>
          {!published ? (
            <p className="m-0 text-caption text-ink-3">{t("发布后，绑定它的 Agent 就能回答这些问题。")}</p>
          ) : (
            !agent &&
            bindHint && (
              <p className="m-0 flex flex-wrap items-center gap-x-2 gap-y-1 text-caption text-ink-3" data-ontology-bind-hint>
                {t("还没有 Agent 绑定这个本体：在 Agent 编辑页的「能力 → 本体」里绑定后，点问题就能直接问。")}
                <Button variant="link" size="sm" className="h-auto p-0" onClick={() => go({ name: "agents" })} data-ontology-bind>
                  {t("去绑定")}
                  <ArrowRight />
                </Button>
              </p>
            )
          )}
        </div>
      )}
    </section>
  );
}
