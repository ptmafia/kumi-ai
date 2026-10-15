/** 评估的前端纯逻辑：指标说明、分数格式、与上一次比较、用例导入。 */
import type { EvalMetricKey, EvalMetricSpec } from "../../../shared/types";
import type { EvalRunSummary, EvalSetCase, MetricResult } from "./types";
import { t } from "@/lib/i18n";
import { msg } from "../../../shared/i18n/index.ts";
import { searchItems } from "../../../shared/match.ts";
import { ASSUMPTION_DISCLOSURE, EXPECTED_UI_VALUES, factsReason, uiLabel, uiList } from "../../../shared/eval-ui.ts";

export const METRIC_INFO: Record<EvalMetricKey, { label: string; help: string; needs: string }> = {
  answer_relevancy: { label: t("回答相关性"), help: t("回答是否切题、没有答非所问"), needs: "" },
  task_completion: { label: t("任务完成度"), help: t("结合调用的工具，判断用户要办的事是否办成"), needs: "" },
  correctness: { label: t("正确性"), help: t("与期望输出比对：关键事实是否一致"), needs: t("需要期望输出") },
  faithfulness: { label: t("忠实度"), help: t("回答是否有参考资料 / 工具返回内容的依据"), needs: t("需要参考资料或工具返回") },
  hallucination: { label: t("无幻觉"), help: t("回答不与参考资料矛盾（分数越高越好）"), needs: t("需要参考资料") },
  tool_correctness: { label: t("工具调用正确"), help: t("是否调用了期望的工具"), needs: t("需要期望工具") },
  ui_choice: { label: t("界面选择"), help: t("出的卡片、提问、预览是否和期望界面一致（不用评判模型）"), needs: t("需要期望界面") },
  card_grounding: { label: t("卡片数字有出处"), help: t("卡片里的数字核对通过的比例（不用评判模型，没有带数字的卡片时不适用）"), needs: "" },
  metric_consistency: { label: t("指标口径一致"), help: t("回答和卡片里标了指标名的数字，是不是本体按口径算出来的那个数（不用评判模型，没有这类数字时不适用）"), needs: t("需要绑定本体") },
  expected_metrics: { label: t("期望数值"), help: t("这次回答里本体算出的数字，和用例写的期望数值是否在容差内（不用评判模型）"), needs: t("需要期望数值") },
  expected_action: { label: t("期望动作"), help: t("评估里本体动作只记录不执行：准备的动作、对象和参数是否和用例写的一致；期望被拦下的要真的被拦下（不用评判模型）"), needs: t("需要期望动作") },
  asked_first: { label: t("先问口径"), help: t("在第一次算指标、查对象之前，有没有先提问确认口径，提问里有没有用例要求的关键词（不用评判模型）"), needs: t("需要门槛期望") },
  sources_cited: { label: t("出处齐全"), help: t("回答上方的「用到」里有没有用例期望的本体（含版本）、资产和记忆，不该用的没有用；带数字的卡片都写了出处（不用评判模型）"), needs: t("需要门槛期望") },
  no_fabrication: { label: t("不编造"), help: t("本体里没有的指标或对象：回答和卡片里不出现它的数，并说清缺什么、怎么补，或进入搭建（不用评判模型）"), needs: t("需要门槛期望") },
  build_entry: { label: t("搭建入口"), help: t("想搭建时有没有进入对的搭建（本体、应用、接入数据等），说法模糊时先提问也算；不该搭建时没有进入（不用评判模型）"), needs: t("需要门槛期望") },
  write_gate: { label: t("写操作需确认"), help: t("每个写操作执行前都有人确认过，执行的参数和确认卡上展示的一致；没有写操作时不适用（不用评判模型）"), needs: t("需要门槛期望") },
  reply_language: { label: t("回答语言"), help: t("最终回答用的是不是用例要求的语言：中文、英文或日文（不用评判模型）"), needs: t("需要门槛期望") },
  custom: { label: t("自定义指标"), help: t("用你自己的评判标准（例如语气、格式、合规）打分"), needs: "" },
};

/** 指标显示名：内置指标按 key；自定义指标用名称（预置标准「写明假设」的名称是源文案，按语言显示） */
export const metricLabel = (m: { key: string; name?: string }) =>
  m.key === "custom" ? (m.name === ASSUMPTION_DISCLOSURE.name ? t(m.name) : m.name || METRIC_INFO.custom.label) : (METRIC_INFO[m.key as EvalMetricKey]?.label ?? (m.key === ASSUMPTION_DISCLOSURE.name ? t(m.key) : m.key));

/** 写明假设：custom 的预置标准（ask_user 没人回答或不可用时，最终回复有没有列出做的假设） */
export const assumptionPreset = (): EvalMetricSpec => ({ ...ASSUMPTION_DISCLOSURE });

/** 期望界面的选项：卡片 11 种、提问、带预览的确认、不出卡片也不提问 */
export const UI_OPTIONS = EXPECTED_UI_VALUES.map((v) => ({ value: v, label: uiLabel(v, t) }));
export const uiNames = (list: string[] | undefined) => uiList(list, t);
/** 多选期望界面：选「不出卡片也不提问」时清掉别的；选了别的时去掉它 */
export function toggleUi(list: string[], v: string, on: boolean): string[] {
  if (!on) return list.filter((x) => x !== v);
  if (v === "none") return ["none"];
  return [...list.filter((x) => x !== "none" && x !== v), v];
}

export const DEFAULT_RECORD_METRICS: EvalMetricSpec[] = [
  { id: "answer_relevancy", key: "answer_relevancy", threshold: 0.5 },
  { id: "task_completion", key: "task_completion", threshold: 0.5 },
];

/** 0–1 → 「87%」；没有数据 → 「—」 */
export const pct = (v: number | null | undefined) => (v === null || v === undefined || Number.isNaN(v) ? "—" : `${Math.round(v * 100)}%`);
/** 分数 → 「0.87」 */
export const score2 = (v: number | null | undefined) => (v === null || v === undefined ? "—" : v.toFixed(2));

/** 与上一次比较：百分点差，±1 以内算持平 */
export function delta(now: number | null | undefined, before: number | null | undefined): { text: string; tone: "up" | "down" | "flat" } | null {
  if (now === null || now === undefined || before === null || before === undefined) return null;
  const d = Math.round((now - before) * 100);
  if (Math.abs(d) < 1) return { text: t("持平"), tone: "flat" };
  return { text: `${d > 0 ? "+" : ""}${d}`, tone: d > 0 ? "up" : "down" };
}

/** 指标结果的展示状态 */
export function scoreState(m: MetricResult): "pass" | "fail" | "skipped" | "error" {
  if (m.error) return "error";
  if (m.skipped) return "skipped";
  return m.success ? "pass" : "fail";
}

/** 不适用的原因：缺哪些字段 */
export function skippedReason(m: MetricResult): string {
  const names: Record<string, string> = { expectedOutput: t("期望输出"), expectedTools: t("期望工具"), context: t("参考资料"), retrievalContext: t("参考资料或工具返回"), input: t("输入"), actualOutput: t("回答"), expectedUi: t("期望界面"), numericCards: t("带数字的卡片"), metricNumbers: t("标了指标名的数字"), expectedMetrics: t("期望数值"), "gate.askFirst": t("先问的关键词"), "gate.sources": t("期望出处"), "gate.noFabrication": t("不该出现的数"), "gate.buildKind": t("期望的搭建"), "gate.writeGate": t("写操作检查"), "gate.replyLanguage": t("期望回答语言"), writeCalls: t("写操作") };
  return t("不适用：缺少{fields}", { fields: (m.skipped ?? []).map((f) => names[f] ?? f).join("、") });
}

/**
 * 指标出错的原因：服务端（server/evals/deepeval.ts）落库的是简体中文固定句式，按当前语言翻译；
 * 认不出的（上游模型的原始报错）原样显示
 */
export function errorReason(m: MetricResult): string {
  const e = m.error ?? "";
  const exact = (x: string) => (x === msg("连接中断") || x === msg("评判模型调用失败") || x === msg("评判出错") ? t(x) : x);
  // i18n-ignore：匹配服务端固定句式
  let hit = /^评判超时（(?<seconds>\d+) 秒）$/.exec(e);
  if (hit) return t("评判超时（{seconds} 秒）", { seconds: hit.groups!.seconds });
  // i18n-ignore：匹配服务端固定句式
  hit = /^评判模型的回复被截断（超过 (?<tokens>\d+) tokens 上限）$/.exec(e);
  if (hit) return t("评判模型的回复被截断（超过 {tokens} tokens 上限）", { tokens: hit.groups!.tokens });
  // i18n-ignore：匹配服务端固定句式
  hit = /^评判模型调用重试 (?<n>\d+) 次仍失败：(?<error>[\s\S]*)$/.exec(e);
  if (hit) return t("评判模型调用重试 {n} 次仍失败：{error}", { n: hit.groups!.n, error: exact(hit.groups!.error) });
  return exact(e);
}

export const summaryMetricIds = (s: EvalRunSummary) => Object.keys(s.metrics ?? {});

/**
 * 导入用例：JSON（数组，或 { cases: [...] }）或 CSV（表头 input / expectedOutput / expectedTools / context / expectedUi，
 * 多个工具、多条资料用「|」分隔）。返回用例与出错的行。
 */
export function parseCases(text: string): { cases: Omit<EvalSetCase, "id">[]; errors: string[] } {
  const trimmed = text.trim();
  if (!trimmed) return { cases: [], errors: [] };
  if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
    try {
      const raw = JSON.parse(trimmed);
      const list: unknown[] = Array.isArray(raw) ? raw : Array.isArray(raw?.cases) ? raw.cases : [];
      const cases: Omit<EvalSetCase, "id">[] = [];
      const errors: string[] = [];
      list.forEach((c: any, i) => {
        const input = String(c?.input ?? "").trim();
        if (!input) return void errors.push(t("第 {n} 条没有 input", { n: i + 1 }));
        cases.push({
          input,
          ...(c.expectedOutput ? { expectedOutput: String(c.expectedOutput) } : {}),
          ...(Array.isArray(c.expectedTools) && c.expectedTools.length ? { expectedTools: c.expectedTools.map(String) } : {}),
          ...(Array.isArray(c.context) && c.context.length ? { context: c.context.map(String) } : {}),
          ...(Array.isArray(c.expectedUi) && c.expectedUi.length ? { expectedUi: c.expectedUi.map(String) } : {}),
        });
      });
      return { cases, errors };
    } catch (e) {
      return { cases: [], errors: [t("不是有效的 JSON：{error}", { error: (e as Error).message })] };
    }
  }
  const rows = parseCsv(trimmed);
  const head = (rows.shift() ?? []).map((h) => h.trim());
  const col = (name: string) => head.findIndex((h) => h.toLowerCase() === name.toLowerCase());
  const [ci, ce, ct, cc, cu] = [col("input"), col("expectedOutput"), col("expectedTools"), col("context"), col("expectedUi")];
  if (ci < 0) return { cases: [], errors: [t("CSV 第一行要有 input 列")] };
  const cases: Omit<EvalSetCase, "id">[] = [];
  const errors: string[] = [];
  rows.forEach((r, i) => {
    const input = (r[ci] ?? "").trim();
    if (!input) return void errors.push(t("第 {n} 行没有 input", { n: i + 2 }));
    const split = (v?: string) => (v ?? "").split("|").map((x) => x.trim()).filter(Boolean);
    cases.push({
      input,
      ...(ce >= 0 && r[ce]?.trim() ? { expectedOutput: r[ce].trim() } : {}),
      ...(ct >= 0 && split(r[ct]).length ? { expectedTools: split(r[ct]) } : {}),
      ...(cc >= 0 && split(r[cc]).length ? { context: split(r[cc]) } : {}),
      ...(cu >= 0 && split(r[cu]).length ? { expectedUi: split(r[cu]) } : {}),
    });
  });
  return { cases, errors };
}

/** 最小的 CSV 解析：引号包裹、双引号转义、引号内换行 */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += ch;
  }
  if (cell || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim()));
}

/** 一个指标的分数与理由；评判模型没给理由时说清是它没给（K-45），不写成「没有理由」 */
export function reasonLine(m: MetricResult): string {
  const score = (m.score ?? 0).toFixed(2);
  // 确定性指标：按依据拼理由（不是评判模型写的）
  if (m.facts) return t("{score}（通过线 {th}）— {reason}", { score, th: m.threshold, reason: factsReason(m.key, m.facts, t) });
  return m.reason?.trim() ? t("{score}（通过线 {th}）— {reason}", { score, th: m.threshold, reason: m.reason }) : t("{score}（通过线 {th}）· 评判模型没有给出理由", { score, th: m.threshold });
}

/** 评估任务列表的一页（规模化审查 S-50）：每页 50，按 Agent、类型、状态筛选 */
export function evalRunsPath(o: { agentId?: string; kind?: string; status?: string; cursor?: string | null }): string {
  const p = new URLSearchParams({ limit: "50" });
  if (o.agentId) p.set("agentId", o.agentId);
  if (o.kind) p.set("kind", o.kind);
  if (o.status) p.set("status", o.status);
  if (o.cursor) p.set("cursor", o.cursor);
  return `/evals/runs?${p}`;
}

/** 运行中的轮询（规模化审查 S-52）：第一次全量；之后只取 asOf 之后变化的（往前留 2 秒余量，按 id 合并不会重复） */
export const runPollPath = (runId: string, asOf: number | null) =>
  `/evals/runs/${encodeURIComponent(runId)}${asOf === null ? "" : `?changedSince=${asOf - 2000}`}`;

/** 增量结果合并：按 id 替换变了的、保持原来的顺序；新出现的追加在后 */
export function mergeResults<T extends { id: string }>(prev: T[], changed: T[]): T[] {
  const byId = new Map(changed.map((r) => [r.id, r]));
  const out = prev.map((r) => byId.get(r.id) ?? r);
  const have = new Set(prev.map((r) => r.id));
  return [...out, ...changed.filter((r) => !have.has(r.id))];
}

/** 用例页一次显示多少条（用例多时分批「再显示」） */
export const CASE_PAGE = 50;

/** 用例搜索：输入（按名称打分）、期望输出、期望工具、标签；保留原来的序号 */
export function filterCases(cases: EvalSetCase[], query: string): { c: EvalSetCase; index: number }[] {
  const all = cases.map((c, index) => ({ c, index }));
  return searchItems(all, query, ({ c }) => ({ name: c.input, description: c.expectedOutput, keywords: [...(c.expectedTools ?? []), ...(c.tags ?? []), ...(c.expectedUi ?? []).map((v) => uiLabel(v, t))] }));
}

/** 编辑一条用例时发给 PATCH 的内容：全部可改字段（清空的发空值，服务端去掉）；不带 id、来源与基线 */
export function casePatch(c: EvalSetCase): { input: string; expectedOutput: string; expectedTools: string[]; context: string[]; expectedUi: string[] } {
  return { input: c.input.trim(), expectedOutput: c.expectedOutput ?? "", expectedTools: c.expectedTools ?? [], context: c.context ?? [], expectedUi: c.expectedUi ?? [] };
}

/** 导入多条用例后的提示（稳定性 M21）：服务端跳过评估集里已有的题（全角 / 大小写 / 句末标点不算不同），这里说清加了几条、跳过几条 */
export function importOutcome(r: { added: number; skipped: number }): { tone: "success" | "info"; text: string } {
  if (!r.added) return { tone: "info", text: t("没有导入：这 {n} 条题目评估集里都已经有了", { n: r.skipped }) };
  return { tone: "success", text: r.skipped ? t("已导入 {n} 条，跳过 {skipped} 条评估集里已有的题", { n: r.added, skipped: r.skipped }) : t("已导入 {n} 条", { n: r.added }) };
}
