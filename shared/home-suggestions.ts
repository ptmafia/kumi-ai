/**
 * 首页「试试」与输入框下的一行（单一主助手设计 §4.1、效果图 01 / 02）：GET /home/suggestions 的返回形状与拼法。前后端共用、纯函数。
 *
 * 纯规则生成，不调模型：
 *   - 有已发布的本体：本体的基准问题（按本体排序轮流取，至多 2 条）→ 最近 7 天自己的会话「接着做」（至多 1 条）
 *     → 自己建的自动规则（至多 1 条）→ 不够 4 条时再用基准问题补；
 *   - 没有已发布的本体（新用户）：新建本体 / 接着最近的会话（有才有）/ 上传文件 / 接入数据 / 了解 Kumi，取前 4 条。
 * 每条都带来源（本体 · X / 接着最近的会话 / 你建的自动规则），界面写在第二行。
 */

export const HOME_SUGGESTION_MAX = 4;
/** 基准问题在前半段至多几条 */
export const HOME_ONTOLOGY_FIRST = 2;

/** 新用户的固定建议：新建本体 / 上传文件 / 接入数据 / 了解 Kumi（文案在前端按语言给） */
export type HomeStarter = "ontology" | "upload" | "connect" | "about";

export type HomeSuggestion =
  /** 本体的基准问题：点了填进输入框 */
  | { kind: "ontology"; text: string; ontologyId: string; ontologyName: string }
  /** 最近 7 天自己的会话：点了打开那个会话接着做 */
  | { kind: "session"; sessionId: string; name: string }
  /** 自己建的自动规则：点了填进输入框问它最近的情况 */
  | { kind: "rule"; ruleId: string; title: string; ontologyId: string }
  | { kind: "starter"; starter: HomeStarter };

/** 输入框下的一行：Kumi 这次按哪些本体回答、能用多少系统集成 / 技能 / 工具（按当前用户的权限算，与运行时同一份 resolveKumiConfig） */
export type HomeScope = { ontologies: { id: string; name: string }[]; integrations: number; skills: number; tools: number };

export type HomeSuggestions = { suggestions: HomeSuggestion[]; scope: HomeScope; hasPublishedOntology: boolean };

export type OntologyQuestions = { ontologyId: string; ontologyName: string; questions: string[] };

/** 按规则拼出「试试」：ontologies 已按优先顺序排好（最近发布的在前） */
export function composeSuggestions(o: {
  ontologies: OntologyQuestions[];
  hasPublishedOntology: boolean;
  session?: { sessionId: string; name: string } | null;
  rule?: { ruleId: string; title: string; ontologyId: string } | null;
  max?: number;
}): HomeSuggestion[] {
  const max = o.max ?? HOME_SUGGESTION_MAX;
  const session: HomeSuggestion[] = o.session ? [{ kind: "session", ...o.session }] : [];
  if (!o.hasPublishedOntology) {
    const starter = (s: HomeStarter): HomeSuggestion => ({ kind: "starter", starter: s });
    // 讲结果在前：接数据、上传表格、常问的问题；「新建本体」这类概念词放最后（h 流叙事收窄）
    return [starter("connect"), ...session, starter("upload"), starter("about"), starter("ontology")].slice(0, max);
  }
  // 基准问题：各本体轮流取（同一个问题只出现一次），先给每个本体一次机会
  const queue: HomeSuggestion[] = [];
  const seen = new Set<string>();
  const lists = o.ontologies.map((x) => x.questions.map((q) => q.trim()).filter(Boolean));
  for (let round = 0; queue.length < max; round++) {
    let any = false;
    lists.forEach((qs, i) => {
      const q = qs[round];
      if (q === undefined) return;
      any = true;
      const key = q.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      queue.push({ kind: "ontology", text: q, ontologyId: o.ontologies[i].ontologyId, ontologyName: o.ontologies[i].ontologyName });
    });
    if (!any) break;
  }
  const out: HomeSuggestion[] = queue.slice(0, HOME_ONTOLOGY_FIRST);
  out.push(...session);
  if (o.rule) out.push({ kind: "rule", ...o.rule });
  for (const s of queue.slice(HOME_ONTOLOGY_FIRST)) if (out.length < max) out.push(s);
  return out.slice(0, max);
}
