// 决策服务的一道题：上传的表里哪些列是个人信息（设计 §3.4 的 pii_columns；计划 WP3）。上传画像时每张表问一次（decideOnce），不在首字路径上。
// 一张表一次请求、每列一道 choice（c0、c1……，各自独立给概率；System One 一次可以问多道题）。只给表头和样本的形状（例如 ###-####-####、Aaaa Aaaa），不给原值。
// 读答案：一列「不是个人信息」的概率 < 0.5（= 是个人信息 ≥ 0.5）时取概率最高的那一档，否则 none；这一列没答 → null（调用方标「未判定」）。
// 只升不降：和规则、模型声明取并集由调用方（WP3 piiOfColumns）做，决策服务的结论不能把规则判为个人信息的列降级。
// 默认 shadow。每列的问法与评估集 run-decide.ts 的 pii 题同一份说明；一张表合问的写法见 run-merge.ts 的 pii 对照。
import type { ClassifierContext, ClassifierResult } from "@earendil-works/pi-ai";
import { DECLARED_PII_LEVELS, type DeclaredPiiLevel } from "../../../../shared/declared/types.ts";
import type { DecisionKindSpec } from "../index.ts";

export const PII_BUDGET_MS = 1500;
export const PII_THRESHOLD = 0.5;
/** 一次最多问多少列（再多就分几次，由调用方切） */
export const PII_MAX_COLUMNS = 40;
const HEADER_MAX = 80;

export const PII_INSTRUCTIONS = "A spreadsheet column (header in any language, plus the shape of a few values) is being imported. How private is it?";
export const PII_CRITERIA: Record<DeclaredPiiLevel, string> = {
  none: "Not about an individual person (orders, products, money, campaigns, dates, categories)",
  contact: "Lets someone reach a person: phone, email, address, postal code, messaging ID",
  identity: "Identifies a person: name, national/tax ID, passport, birth date, username, IP",
  sensitive: "Special category or financial: health, religion, ethnicity, sexual orientation, politics, disability, criminal record, biometrics, bank or card numbers",
};

export type PiiColumn = { header: string; shapes: string[] };
export type PiiColumnsInput = { columns: PiiColumn[] };
/** 表头 → 档位；null = 这一列没有答案（未判定） */
export type PiiColumnsValue = Record<string, DeclaredPiiLevel | null>;

const line = (c: PiiColumn, i: number) => `c${i}: ${c.header.slice(0, HEADER_MAX)} | ${c.shapes.slice(0, 3).join(" | ")}`;

export function piiColumnsPrompt(columns: PiiColumn[]): ClassifierContext {
  const cols = columns.slice(0, PII_MAX_COLUMNS);
  const questions: ClassifierContext["questions"] = {};
  cols.forEach((c, i) => {
    questions[`c${i}`] = { type: "choice", instructions: `${PII_INSTRUCTIONS} Judge column c${i} ("${c.header.slice(0, HEADER_MAX)}") only.`, criteria: PII_CRITERIA };
  });
  return { state: { columns: cols.map(line).join("\n") }, questions };
}

export function readPiiColumns(result: ClassifierResult, input: PiiColumnsInput): { value: PiiColumnsValue; p: number } | null {
  if (result.stopReason !== "stop") return null;
  const value: PiiColumnsValue = {};
  let minP = 1;
  let any = false;
  input.columns.slice(0, PII_MAX_COLUMNS).forEach((c, i) => {
    const a = result.answers[`c${i}`];
    if (a?.type !== "choice") return void (value[c.header] = null);
    any = true;
    const pr = (k: DeclaredPiiLevel) => a.probabilities[k] ?? 0;
    const personal = 1 - pr("none");
    if (personal < PII_THRESHOLD) {
      value[c.header] = "none";
      minP = Math.min(minP, pr("none"));
      return;
    }
    const best = DECLARED_PII_LEVELS.filter((k) => k !== "none").sort((x, y) => pr(y) - pr(x))[0];
    value[c.header] = best;
    minP = Math.min(minP, personal);
  });
  return any ? { value, p: minP } : null;
}

export const piiColumnsKind: DecisionKindSpec<PiiColumnsInput, PiiColumnsValue> = {
  id: "pii_columns",
  budgetMs: PII_BUDGET_MS,
  thresholds: { pii: PII_THRESHOLD },
  evalSet: "server/evals/multilingual/pii",
  prompt: (i) => piiColumnsPrompt(i.columns),
  read: (r, i) => readPiiColumns(r, i),
  show: (v) =>
    Object.values(v)
      .map((x) => x ?? "?")
      .join(","),
};
