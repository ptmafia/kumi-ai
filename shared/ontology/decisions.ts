/**
 * 本体构建的选择题规则（计划 M2-6，设计 §3.5，构建调研 §4.4）。本体构建助手（Agent 开了 ontologyCreator）用 ask_user 提问时，
 * server/engine/cards/ask-user.ts 先用 decisionFormProblems 检查表单，不合规就作为工具错误退回，并写清改法。
 *
 * 规则：
 * - 一批最多 10 题（按影响排序，低影响的放后面一批）；表单要开「全部按推荐」（x-kumi-accept-recommended）；
 * - 每题都是选择题（单选 oneOf / enum，或多选），2–6 个选项；例外：第 1 步「定范围」（x-kumi-step: 1）可以有可选的多行开放题
 *   （例如「你们最常问的 3 个问题」），但不能是必填；
 * - 每题有推荐项（x-kumi-recommended，同时是 default），并写推荐理由（x-kumi-reason）；
 * - 每个选项都写依据（description），第 1 步以外的依据里必须有用他们自己的数据算出的数字；
 * - 用业务话：标题、说明、选项里不出现建模术语（对象类型、外键、主键……）。
 *
 * 文案是给模型看的（中文，模型按用户语言重写给用户），不进界面。纯函数，前后端共用。
 */
import { formFieldKeys, optionsOf, recommendedOf, type FormField, type FormSchema } from "../schema-form.ts";

export const DECISION_MAX_FIELDS = 10;
export const DECISION_MAX_OPTIONS = 6;
export const DECISION_MIN_OPTIONS = 2;

export type DecisionProblem = { field?: string; problem: string; fix: string };

/** 建模术语（三语）：营销人员看不懂，提问里换成业务话 */
// i18n-ignore：用来匹配的术语表，不是界面文案
const JARGON: RegExp[] = [/对象类型/, /外键/, /主键/, /槽位/, /表达式/, /JSON/i, /\bschema\b/i, /\bslug\b/i, /\bobject types?\b/i, /\bforeign keys?\b/i, /\bprimary keys?\b/i, /\bcardinality\b/i, /オブジェクトタイプ/, /外部キー/, /主キー/, /カーディナリティ/, /スキーマ/];

const hasDigit = (s: string | undefined) => !!s && /\p{Nd}/u.test(s);
/** 第一个出现的建模术语（没有时 null）；基准问题的题目也用它检查 */
export const jargonIn = (texts: (string | undefined)[]): string | null => {
  for (const t of texts) {
    if (!t) continue;
    for (const re of JARGON) {
      const m = re.exec(t);
      if (m) return m[0];
    }
  }
  return null;
};

const optionsOfField = (f: FormField) => (f.type === "array" ? optionsOf(f.items) : f.type === "string" ? optionsOf(f) : null);

// i18n-ignore：以下都是给模型看的改法（中文）
/** 检查一张提问表单是否符合选择题规则；合规时返回空数组 */
export function decisionFormProblems(form: FormSchema): DecisionProblem[] {
  const out: DecisionProblem[] = [];
  const keys = formFieldKeys(form);
  const step = form["x-kumi-step"];
  const scope = step === 1;
  const required = new Set(form.required ?? []);
  if (keys.length > DECISION_MAX_FIELDS)
    out.push({ problem: `一次问了 ${keys.length} 题，超过 ${DECISION_MAX_FIELDS} 题`, fix: `按影响排序，这一批只问前 ${DECISION_MAX_FIELDS} 题，其余的下一批再问` });
  if (form["x-kumi-accept-recommended"] !== true) out.push({ problem: "表单没有「全部按推荐」", fix: "在表单顶层加 \"x-kumi-accept-recommended\": true" });
  const formJargon = jargonIn([form.title, form.description]);
  if (formJargon) out.push({ problem: `表单标题或说明用了建模术语「${formJargon}」`, fix: "改用业务话，例如「这笔订单算哪个活动」「一个客户可能有几个邮箱」" });
  for (const key of keys) {
    const f = form.properties[key];
    const title = f.title || key;
    const opts = optionsOfField(f);
    if (!opts) {
      const open = scope && f.type === "string" && f["x-kumi-widget"] === "textarea" && !required.has(key);
      if (!open)
        out.push({
          field: key,
          problem: `「${title}」不是选择题`,
          fix: scope
            ? "改成 2–6 个选项的单选（oneOf）或多选；只有第 1 步可以留一个可选的多行开放题（x-kumi-widget: textarea，不放进 required）"
            : "改成 2–6 个选项的单选（oneOf），每个选项的 description 写上用他们自己的数据算出的数字（preview_metric 的结果）",
        });
      const j = jargonIn([f.title, f.description]);
      if (j) out.push({ field: key, problem: `「${title}」用了建模术语「${j}」`, fix: "改用业务话，不说对象类型、外键、主键" });
      continue;
    }
    if (opts.length < DECISION_MIN_OPTIONS || opts.length > DECISION_MAX_OPTIONS)
      out.push({ field: key, problem: `「${title}」有 ${opts.length} 个选项`, fix: `每题 ${DECISION_MIN_OPTIONS}–${DECISION_MAX_OPTIONS} 个选项；选项太多时拆成两题，或只列最常见的几种` });
    if (recommendedOf(f) === undefined)
      out.push({ field: key, problem: `「${title}」没有推荐项`, fix: "在推荐的选项上标 \"x-kumi-recommended\": true，并把它设成这题的 default" });
    const reason = f.type === "string" || f.type === "array" ? f["x-kumi-reason"]?.trim() : undefined;
    if (!reason) out.push({ field: key, problem: `「${title}」没写推荐理由`, fix: "用 \"x-kumi-reason\" 写一句为什么推荐，例如「和你上传的周报一致」「和 Shopify 后台的净销售额一致」" });
    for (const o of opts) {
      const name = o.title ?? o.const;
      if (!o.description?.trim()) out.push({ field: key, problem: `「${title}」的选项「${name}」没写依据`, fix: "在选项的 description 里写这个选项意味着什么、用他们自己的数据算出来是多少" });
      else if (!scope && !hasDigit(o.description))
        out.push({ field: key, problem: `「${title}」的选项「${name}」没有数字依据`, fix: "在 description 里写上用他们自己的数据算出的数字，例如「上个月 ¥1,102,000」「近 30 天 412 单」" });
    }
    const j = jargonIn([f.title, f.description, reason, ...opts.flatMap((o) => [o.title, o.description])]);
    if (j) out.push({ field: key, problem: `「${title}」用了建模术语「${j}」`, fix: "改用业务话：说「这笔订单算哪个活动」「一个客户可能有几个邮箱」，不说对象类型、外键、主键" });
  }
  return out;
}

/** 给模型的工具错误：逐条写问题和改法 */
export function decisionProblemsText(problems: DecisionProblem[]): string {
  // i18n-ignore：给模型看的工具错误
  const head = "本体构建的提问要按选择题规则写（设计 §3.5），这张表单还不行，改好再问：";
  return [head, ...problems.map((p, i) => `${i + 1}. ${p.problem}。改法：${p.fix}`)].join("\n");
}

/** 基准问题的题目要是营销人员会问的原话：不出现建模术语和字段名（ad_spend_daily 这类带下划线的标识） */
export function questionJargon(input: string): string | null {
  return jargonIn([input]) ?? /\b[a-z][a-z0-9]*_[a-z0-9_]+\b/.exec(input)?.[0] ?? null;
}
