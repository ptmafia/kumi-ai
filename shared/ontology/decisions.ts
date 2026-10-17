/**
 * 本体构建的选择题规则（计划 M2-6，设计 §3.5，构建调研 §4.4）。本体搭建（Kumi）（Agent 开了 ontologyCreator）用 ask_user 提问时，
 * server/engine/cards/ask-user.ts 先用 decisionFormProblems 检查表单，不合规就作为工具错误退回，并写清改法。
 *
 * 规则：
 * - 一批最多 3 题（门槛 A07：一张提问卡 ≤ 3 题；按影响排序，低影响的放后面一批）；表单要开「全部按推荐」（x-kumi-accept-recommended）；
 * - 每题都是选择题（单选 oneOf / enum，或多选），单选 2–6 个选项；多选是「勾选清单」（保留哪些基准问题、在用哪些平台），2–20 个选项；
 *   例外：第 1 步「定范围」（x-kumi-step: 1）可以有可选的多行开放题（例如「你们最常问的 3 个问题」），但不能是必填；
 * - 每题有推荐项（x-kumi-recommended，同时是 default），并写推荐理由（x-kumi-reason）；
 * - 单选题声明种类（x-kumi-kind，第 1 步默认范围题；选项全是时区 / 币种代码的认成设置题），选项按需声明角色（x-kumi-option-role）、
 *   算法（x-kumi-binds）、算不算得出（x-kumi-computable）、阈值（x-kumi-threshold）、条数（x-kumi-count）——语言无关设计 3.1、WP10：
 *   这些判断都看声明，不按题目 / 选项文字认（按文字认在中英日以外的语言里会静默失效或误伤）；
 * - 每个选项都写依据（description），第 1 步以外单选题的依据里必须有用他们自己的数据算出的数字（多选清单的每项是事实，不要求数字）；
 * - 用业务话：标题、说明、选项里不出现建模术语（对象类型、外键、主键……）。
 *
 * 真实模型走查 8：模型在「x-kumi-recommended: false」和「没有推荐项」之间来回 40 次。所以：
 * - normalizeFormSchema 把 false 当没写；repairDecisionForm 再做机械修补（default 就是推荐项、补「全部按推荐」、没写步骤时用构建进度的步骤），能确定的不退回；
 * - 退回时写清是哪一题（标题 + 字段名）、哪个选项、怎么改（照他们自己的内容写出改法）；
 * - 同一题被退回第 2 次起，exampleDecisionForm 按模型当前的内容给一份改好的完整表单，照抄就能通过（还要人补的写清楚）：
 *   格式问题交给通用的 fixFormSchema（与普通 ask_user 同一套），这里只叠加选择题规则。
 *
 * 文案是给模型看的（中文，模型按用户语言重写给用户），不进界面。纯函数，前后端共用。
 */
import { DECISION_KINDS, FORM_SETTINGS, fillMissingTypes, fixFormSchema, formFieldKeys, normalizeFormSchema, optionsOf, reasonWithoutOptionEcho, recommendedOf, REASON_MAX, type DecisionKind, type FormField, type FormOption, type FormSchema, type FormSetting } from "../schema-form.ts";
import { translate } from "../i18n/index.ts";

export const DECISION_MAX_FIELDS = 3;
export const DECISION_MAX_OPTIONS = 6;
export const DECISION_MIN_OPTIONS = 2;
/** 多选（勾选清单）最多几项：基准问题一批 10–20 道整批勾选 */
export const DECISION_MAX_CHECKLIST = 20;

export type DecisionProblem = { field?: string; problem: string; fix: string };

/** 建模术语（三语）：营销人员看不懂，提问里换成业务话 */
// i18n-ignore：快路——中英日建模术语表，命中即确定是术语；没命中只是少一条提醒（不当成「没有术语」用于别的决定；其余语言交给质量把关记录，审计 #102）
const JARGON: RegExp[] = [/对象类型/, /外键/, /主键/, /槽位/, /表达式/, /JSON/i, /\bschema\b/i, /\bslug\b/i, /\bobject types?\b/i, /\bforeign keys?\b/i, /\bprimary keys?\b/i, /\bcardinality\b/i, /オブジェクトタイプ/, /外部キー/, /主キー/, /カーディナリティ/, /スキーマ/];

const hasDigit = (s: string | undefined) => !!s && /\p{Nd}/u.test(s);

type FieldLike = { "x-kumi-kind"?: unknown; "x-kumi-setting"?: unknown };

/** 选项全是时区 / 币种代码（「Asia/Shanghai」「UTC」「CNY」）：结构规则，与语言无关 */
const isCurrencyCode = (v: unknown) => typeof v === "string" && /^[A-Z]{3}$/.test(v);
const isTimezoneCode = (v: unknown) => typeof v === "string" && (v === "UTC" || /^[A-Z][A-Za-z_]+\/[A-Za-z_]+(\/[A-Za-z_]+)?$/.test(v));

/**
 * 设置题问的是哪一项（真实模型走查 9：第 1 步时区 / 币种选项缺说明被退回）：题上声明的 x-kumi-setting；没声明时选项全是时区代码 / 币种代码的
 * 认成 timezone / currency（结构，审计 #123 保留的代码规则）。都不是返回 undefined。选项本身就说明了自己，不要求写说明。
 */
export function settingOf(f: FieldLike, consts: unknown[]): FormSetting | undefined {
  const own = f["x-kumi-setting"];
  if (typeof own === "string" && (FORM_SETTINGS as readonly string[]).includes(own)) return own as FormSetting;
  if (consts.length && consts.every(isTimezoneCode)) return "timezone";
  if (consts.length && consts.every(isCurrencyCode)) return "currency";
  return undefined;
}
/** 报表时区、币种题（第 1 步放最后；搭场景时不问） */
export const isTimezoneOrCurrencyField = (f: FieldLike, consts: unknown[]): boolean => {
  const s = settingOf(f, consts);
  return s === "timezone" || s === "currency";
};

/** 起名题（场景名，真实模型走查 11 一般 8）：题上声明 "x-kumi-kind": "name"。选项就是名字本身，免写依据；表单在问场景名 = 在搭场景 */
export const isNameField = (f: FieldLike): boolean => f["x-kumi-kind"] === "name";

/** 选项说明只是选项名里的一部分（「北京时间（Asia/Shanghai）」的说明写「Asia/Shanghai」）：界面上重复，去掉 */
const looseText = (s: unknown) => String(s ?? "").normalize("NFKC").toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, "");
export function repeatsTitle(title: unknown, description: unknown): boolean {
  const t = looseText(title);
  const d = looseText(description);
  if (!t || !d) return false;
  return t.includes(d);
}

/** 选项文字里的金额写成 ¥（「18.82 元/人」→「¥18.82/人」「5 万元」→「¥5 万」）：和卡片、回答里的金额写法一致 */
export function yuanToSymbol(s: string): string {
  return s.replace(/(?<![¥\d.,])(\d[\d,]*(?:\.\d+)?)\s*(万|亿)?\s*元(?![素宵旦])/g, (_m, n: string, unit: string | undefined) => `¥${n}${unit ? ` ${unit}` : ""}`);
}

type OptionLike = Pick<FormOption, "x-kumi-other" | "x-kumi-option-role" | "x-kumi-computable"> & { title?: string; const?: string };

/** 选项的角色（声明的 x-kumi-option-role；「自己填」x-kumi-other 就是 other） */
export const optionRoleOf = (o: OptionLike) => o["x-kumi-option-role"] ?? (o["x-kumi-other"] === true ? ("other" as const) : undefined);

/**
 * 组合 / 兜底选项（两个都要 / 都不要 / 其他、自己填）：没有单独的数可算，免写依据、免数字（真实模型走查 9：「两个都要」没有数字被退回）。
 * 看声明的角色（combo / none / other），不按选项文字认（审计 #87：「Ninguno」「둘 다」「Beide」被要求写依据）。
 */
export const isComboOption = (o: OptionLike): boolean => {
  const r = optionRoleOf(o);
  return r === "combo" || r === "none" || r === "other";
};
/** 不要求数字的选项：组合 / 兜底、新开 / 接着已有场景、声明了现在算不出来（x-kumi-computable: false） */
const numberExempt = (o: OptionLike) => isComboOption(o) || o["x-kumi-option-role"] === "new_scenario" || o["x-kumi-option-role"] === "existing_scenario" || o["x-kumi-computable"] === false;
/** 不要求写依据的选项：组合 / 兜底、新开场景 */
const descriptionExempt = (o: OptionLike) => isComboOption(o) || o["x-kumi-option-role"] === "new_scenario";

/** 第一个出现的建模术语（没有时 null）；基准问题的题目也用它检查。快路：只认中英日的术语表，没找到不代表没有 */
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

/**
 * 一题的种类：题上写的 x-kumi-kind → 表单上的 → 第 1 步是范围题 → 设置题（题上写了 x-kumi-setting，或选项全是时区 / 币种代码）；
 * 都没有返回 undefined——本体构建的单选题会因此被退回、要求声明（审计 #68：不再按题目文字认口径题，认不出时口径题就不要求数字了）。
 */
export function decisionKindOf(form: FormSchema, key: string): DecisionKind | undefined {
  const f = form.properties[key] as FormField & FieldLike;
  const own = f?.["x-kumi-kind"] as DecisionKind | undefined;
  if (own && DECISION_KINDS.includes(own)) return own;
  const top = form["x-kumi-kind"];
  if (top && DECISION_KINDS.includes(top)) return top;
  if (form["x-kumi-step"] === 1) return "scope";
  if (!f) return undefined;
  const opts = optionsOfField(f);
  if (settingOf(f, (opts ?? []).map((o) => o.const))) return "setting";
  return undefined;
}

/** 技术标识：小写英文带下划线 / 点（omni_purchase、offsite_conversion.fb_pixel_purchase） */
const TECH_ID = /^[a-z][a-z0-9]*(?:[_.][a-z0-9]+)+$/;
/**
 * 去掉文字里括号带的技术标识（「全渠道购买（omni_purchase）」→「全渠道购买」），返回去掉的标识。
 * 只认整段括号里都是标识（可以用「、」「/」「,」隔开几个）；括号里有别的话（「近 7 天（10/07–10/13）」）不动。
 */
export function stripTechIds(text: string, known: string[] = []): { text: string; ids: string[] } {
  const ids: string[] = [];
  const out = text.replace(/\s*[（(]\s*([^（）()]{3,120}?)\s*[）)]/g, (m, inner: string) => {
    const parts = inner.split(/\s*[、,，/]\s*/).map((x) => x.trim()).filter(Boolean);
    if (!parts.length || !parts.every((x) => TECH_ID.test(x) || (/^[a-z][a-z0-9]+$/.test(x) && known.includes(x)))) return m;
    ids.push(...parts);
    return "";
  });
  return { text: out.trim(), ids };
}

/** 只有标识、没有给人看的文字的选项（q1、cost_total）：用户看不懂（真实模型走查 10 严重 6、一般） */
const bareIdentifier = (o: { const: string; title?: string }) => {
  const shown = (o.title ?? o.const).trim();
  return shown === String(o.const).trim() && /^[a-z][a-z0-9]*([_-][a-z0-9]+)+$|^[a-z]+\d+$/.test(shown);
};

const optionsOfField = (f: FormField) => (f.type === "array" ? optionsOf(f.items) : f.type === "string" ? optionsOf(f) : null);

// i18n-ignore：以下都是给模型看的改法（中文）
/** 检查一张提问表单是否符合选择题规则；合规时返回空数组 */
/** 能用填空题问的设置值（数据包的账户编号；列表取不到时请用户填） */
export const ACCOUNT_SETTING_KEYS: ReadonlySet<string> = new Set(["meta_account_id", "google_customer_id", "ga4_property_id"]);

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
      // 平台账户编号这类设置值（Meta 广告账户、Google Ads 客户编号、GA4 媒体资源）：账号能看到的列表是空的（系统用户 token 常见）时只能请用户填，
      // 可以是填空题（演示主线缺陷 8）
      const settingValue = f.type === "string" && (ACCOUNT_SETTING_KEYS.has(key) || ACCOUNT_SETTING_KEYS.has(String((f as { "x-kumi-setting"?: unknown })["x-kumi-setting"] ?? "")));
      if (settingValue) continue;
      const open = scope && f.type === "string" && f["x-kumi-widget"] === "textarea" && !required.has(key);
      if (!open)
        out.push({
          field: key,
          problem: `「${title}」（${key}）不是选择题`,
          fix: scope
            ? "改成 2–6 个选项的单选（oneOf）或多选；只有第 1 步可以留一个可选的多行开放题（x-kumi-widget: textarea，不放进 required）"
            : "改成 2–6 个选项的单选（oneOf），每个选项的 description 写上用他们自己的数据算出的数字（preview_metric 的结果）",
        });
      const j = jargonIn([f.title, f.description]);
      if (j) out.push({ field: key, problem: `「${title}」用了建模术语「${j}」`, fix: "改用业务话，不说对象类型、外键、主键" });
      continue;
    }
    const multi = f.type === "array";
    const max = multi ? DECISION_MAX_CHECKLIST : DECISION_MAX_OPTIONS;
    const label = `「${title}」（${key}）`;
    if (opts.length < DECISION_MIN_OPTIONS || opts.length > max)
      out.push({
        field: key,
        problem: `${label}有 ${opts.length} 个选项`,
        fix: multi
          ? `多选（勾选清单）${DECISION_MIN_OPTIONS}–${DECISION_MAX_CHECKLIST} 项；超过 ${DECISION_MAX_CHECKLIST} 项拆成两批`
          : `单选每题 ${DECISION_MIN_OPTIONS}–${DECISION_MAX_OPTIONS} 个选项；选项太多时拆成两题，或只列最常见的几种；要用户整批勾选（例如保留哪些基准问题）就改成多选：{"type":"array","items":{"oneOf":[…]},"default":[推荐保留的那些]}`,
      });
    if (recommendedOf(f) === undefined) {
      const def = f.default;
      const first = opts[0];
      const fix =
        def !== undefined && !(Array.isArray(def) ? def.every((d) => opts.some((o) => o.const === d)) : opts.some((o) => o.const === def))
          ? `default ${JSON.stringify(def)} 不是这题的选项（选项的 const 是 ${opts.map((o) => JSON.stringify(o.const)).join("、")}）：把 default 改成你推荐的那个选项的 const，并在那个选项上写 "x-kumi-recommended": true`
          : multi
            ? `在推荐勾选的选项上写 "x-kumi-recommended": true，并把这题的 default 写成这些选项的 const 数组，例如 ${JSON.stringify(opts.slice(0, 2).map((o) => o.const))}`
            : `在你推荐的那个选项上写 "x-kumi-recommended": true（其他选项不写这个键），并把这题的 default 写成它的 const，例如推荐「${first?.title ?? first?.const}」就写 "default": ${JSON.stringify(first?.const)}`;
      out.push({ field: key, problem: `${label}没有推荐项`, fix });
    }
    const reason = f.type === "string" || f.type === "array" ? f["x-kumi-reason"]?.trim() : undefined;
    // 多选是勾选清单（保留哪些基准问题、在用哪些平台）：每项是事实，推荐理由、选项说明都可以不写（真实模型走查 9）
    if (!reason && !multi) out.push({ field: key, problem: `${label}没写推荐理由`, fix: `在这题上（和 title、oneOf 同一层）加 "x-kumi-reason": "一句为什么推荐"，例如「和你上传的周报一致」「和 Shopify 后台的净销售额一致」；最多 ${REASON_MAX} 字` });
    const kind = decisionKindOf(form, key);
    // 单选题要声明种类（审计 #68：按题目文字认口径题，在中英日以外的语言里认不出，口径题就不要求数字了）
    if (!kind && !multi)
      out.push({
        field: key,
        problem: `${label}没写题目种类`,
        fix:
          `在这题上（和 title、oneOf 同一层）加 "x-kumi-kind"：决定指标怎么算（分母、算不算进、按哪种口径）写 "metric"（每个选项要带 preview_metric 算出的数字）；` +
          `金额怎么存、用什么区分每一条写 "structure"；某列导不进去怎么办写 "handling"；放进哪个场景、先做哪块业务写 "scope"；起名字（场景名）写 "name"；时区、币种、平台账户写 "setting"（再加 "x-kumi-setting": "timezone" / "currency" / …）` +
          (step === undefined ? `；第 1 步定范围的题在表单顶层加 "x-kumi-step": 1` : ""),
      });
    // 多选是勾选清单，设置题、起名题的选项说明了自己：不要求写依据
    const selfExplained = multi || kind === "setting" || kind === "name";
    // 只有口径题要求选项带数字；结构题、处理方式题、范围题都不要求（严重 2）
    const needsNumber = kind === "metric" && !scope && !multi;
    const bare = opts.filter(bareIdentifier);
    if (bare.length)
      out.push({
        field: key,
        problem: `${label}的选项「${bare.slice(0, 3).map((o) => o.const).join("」「")}」只有标识，用户看不懂`,
        fix: `每个选项写成 { "const": 标识, "title": 给人看的话 }：基准问题的 title 写题目原话（例如「上个月各渠道的每千次阅读成本」），指标写指标的中文名（例如「转化成本」）`,
      });
    const leaked = opts.filter((o) => o.title && o.title.split(/[\s（）()「」、，,/：:]+/).some((w) => TECH_ID.test(w)));
    if (leaked.length)
      out.push({
        field: key,
        problem: `${label}的选项「${leaked.slice(0, 3).map((o) => o.title).join("」「")}」写了字段名，用户看不懂`,
        fix: "选项的 title 只写人话（例如「全渠道购买」「网站购买」「Pixel 购买」）；平台里的字段名不用写给用户，要写就放进这个选项的 description 末尾（「平台字段：omni_purchase」）",
      });
    // 「新开 / 接着已有场景」是单选里的一个去向，勾选清单里没有意义
    const scenarioRoles = opts.filter((o) => o["x-kumi-option-role"] === "new_scenario" || o["x-kumi-option-role"] === "existing_scenario");
    if (multi && scenarioRoles.length)
      out.push({ field: key, problem: `${label}是多选，却有「新开 / 接着已有场景」的选项`, fix: "「接着哪一套」用单选问（type: \"string\" + oneOf），新开、接着已有的各是一个选项" });
    for (const o of opts) {
      const name = o.title ?? o.const;
      if (!o.description?.trim()) {
        if (!selfExplained && !descriptionExempt(o))
          out.push({
            field: key,
            problem: `${label}的选项「${name}」没写依据`,
            fix: `在这个选项里加 "description": "这个选项意味着什么、用他们自己的数据算出来是多少"；「两个都要」「都不要」「其他」这类选项不用写——在选项上声明 "x-kumi-option-role": "combo" / "none" / "other"`,
          });
      } else if (needsNumber && !numberExempt(o) && !hasDigit(o.description))
        out.push({
          field: key,
          problem: `${label}的选项「${name}」没有数字依据`,
          fix:
            `这是口径题（决定指标怎么算）：在这个选项的 description 里写上用他们自己的数据算出的数字（preview_metric 的结果），例如「上个月 ¥1,102,000」「近 30 天 412 单」，并在选项上写 "x-kumi-binds": { "previewRef": "那次 preview_metric 的调用 id" }。` +
            `现在算不出来的选项声明 "x-kumi-computable": false（不要求数字，但不能推荐）；「两个都要」「都不要」「其他」声明 "x-kumi-option-role": "combo" / "none" / "other"。` +
            `如果这题不是口径题，把 "x-kumi-kind" 改成 "structure" / "handling" / "scope"，就不要求数字` +
            (step === undefined ? `；第 1 步定范围的题在表单顶层加 "x-kumi-step": 1` : ""),
        });
    }
    // 口径题不能推荐现在算不出来的选项（真实模型走查 11 严重 1：「本体暂时算不出这个数」的选项被标成推荐，同一题问了 3 次）。
    // 看声明（x-kumi-computable: false）；引用的试算算不出来的，出卡前按会话里的结果再核（session-build，审计 #69）
    if (kind === "metric" && !multi) {
      const rec = recommendedOf(f);
      const recOpt = opts.find((o) => o.const === rec);
      if (recOpt?.["x-kumi-computable"] === false)
        out.push({
          field: key,
          problem: `${label}的推荐项「${recOpt.title ?? recOpt.const}」声明了现在算不出来`,
          fix: UNCOMPUTABLE_FIX,
        });
    }
    const j = jargonIn([f.title, f.description, reason, ...opts.flatMap((o) => [o.title, o.description])]);
    if (j) out.push({ field: key, problem: `「${title}」用了建模术语「${j}」`, fix: "改用业务话：说「这笔订单算哪个活动」「一个客户可能有几个邮箱」，不说对象类型、外键、主键" });
  }
  return out;
}

/** 推荐了算不出来的口径时的改法（给模型看） */
// i18n-ignore：给模型看的改法
export const UNCOMPUTABLE_FIX =
  "推荐项必须是 preview_metric 算得出数的口径：把推荐改到算得出的那个选项上；算不出来的选项照样列出、说明里写原因，并声明 \"x-kumi-computable\": false。分母在另一个类型上（例如「该等级在会员表里的全部人数」）时，两个类型之间有关系就算得出——先用 preview_metric 算出来（分母写另一个类型上的度量，分组用两边都有的维度），再出题";

/** 提问被退回后不能替用户做决定（真实模型走查 8：选择题失败后助手自己定了「测试单」口径） */
export const DECISION_FALLBACK =
  "改好再问；不要因为提问被退回就自己替用户定口径、身份、划分、存储这类要人定的事。实在问不出去时，用最简单的单选题（2–3 个选项、一个推荐项）再问一次，或者直接告诉用户「这一项需要你来定」并停下来等用户回答。";

/** 给模型的工具错误：逐条写问题和改法；example 是按模型当前内容改好的完整表单（同一题第 2 次被退回起给） */
export function decisionProblemsText(problems: DecisionProblem[], o: { example?: DecisionExample } = {}): string {
  // i18n-ignore：给模型看的工具错误
  const head = "本体构建的提问要按选择题规则写（设计 §3.5），这张表单还不行，改好再问：";
  const lines = [head, ...problems.map((p, i) => `${i + 1}. ${p.problem}。改法：${p.fix}`)];
  if (o.example) lines.push(exampleText(o.example));
  lines.push(DECISION_FALLBACK);
  return lines.join("\n");
}

/** 同一题又被退回时附在错误后面：改好的完整 form（照抄就能通过；还要补内容的写清哪几处） */
export function exampleText(e: DecisionExample): string {
  // i18n-ignore：给模型看的工具错误
  const json = JSON.stringify(e.form);
  const changed = e.changes.length ? `（改了：${e.changes.join("；")}）` : "";
  if (!e.remaining.length) return `这一题已经被退回不止一次。下面是按你这次的内容改好的完整 form${changed}，原样作为 ask_user 的 form 再调一次就能通过：\n${json}`;
  return `这一题已经被退回不止一次。下面是按你这次的内容改好格式的完整 form${changed}，在它的基础上只改这几处（其他照抄）：${e.remaining.map((p) => `${p.problem}（${p.fix}）`).join("；")}\n${json}`;
}

// ── 机械修补与改好的示例 ──

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
/** 一题的选项数组（原始参数里的，可能是 enum） */
const rawOptions = (f: Obj): Obj[] | null => {
  const holder = f.type === "array" ? (isObj(f.items) ? f.items : null) : f;
  if (!holder) return null;
  if (Array.isArray(holder.oneOf)) return holder.oneOf.filter(isObj);
  return null;
};

/** 自动补的推荐理由：推荐项说明的第一句（没有说明时用它的标题） */
const reasonFrom = (rec: Obj | undefined) => (firstSentence(rec?.description, 150) || String(rec?.title ?? rec?.const ?? "")).slice(0, REASON_MAX);

/**
 * 模型给了选项的显示名（enumNames / x-enumNames / enumTitles，或者在题目说明里逐行写「q1：题目」）：enum 换成 oneOf 时带上，
 * 不然勾选清单只显示 q1…q12（真实模型走查 10 严重 6）
 */
function enumTitles(values: unknown[], ...holders: Obj[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const h of holders)
    for (const k of ["enumNames", "x-enumNames", "enumTitles", "x-enum-titles", "x-kumi-titles"]) {
      const names = h[k];
      if (Array.isArray(names)) names.forEach((n, i) => i < values.length && typeof n === "string" && n.trim() && !out.has(String(values[i])) && out.set(String(values[i]), n.trim()));
    }
  for (const h of holders) {
    if (typeof h.description !== "string") continue;
    for (const line of h.description.split(/\n|；|;/)) {
      const m = /^\s*[-*•]?\s*([A-Za-z0-9_-]+)\s*[：:.、)）]\s*(.+?)\s*$/.exec(line);
      if (m && values.map(String).includes(m[1]) && !out.has(m[1])) out.set(m[1], m[2]);
    }
  }
  return out;
}

const firstSentence = (s: unknown, max: number) => {
  const t = typeof s === "string" ? s.trim() : "";
  const one = (/^[^。！？!?\n]*/.exec(t)?.[0] ?? t).trim();
  return one.length > max ? one.slice(0, max - 1) + "…" : one;
};

/**
 * 搭建模式的提问表单先做机械修补（对原始参数、在 normalizeFormSchema 之前；不改传入的对象）。能确定的都补上，不退回：
 * （选项上的 "x-kumi-recommended": false 由 normalizeFormSchema 统一当作没写，这里不另做；推荐标记只认 true。）
 * - 没开「全部按推荐」→ 打开；没写步骤时用构建进度里的当前步骤（o.step，1–11）；步骤写在了每一题上（"x-kumi-step": 1）→ 提到表单顶层；
 * - 有 oneOf / enum 却没写 type → "string"；有 items 没写 type → "array"（真实模型走查 9：C 连退 3 次都是缺 type）；
 * - enum 换成 oneOf（才能标推荐项）：多选的 items.enum 换成 items.oneOf，default 就是推荐的那一组（走查 9：多选 enum 是最常见的失败）；
 * - 单选：有 default 且是某个选项、没有推荐标记 → 那个选项就是推荐项；只有一个推荐标记、没写 default → default 设成它；
 *   没写推荐理由 → 用推荐项的说明写一句（「推荐「X」：……」）；
 * - 多选：default 那一组 ↔ 推荐标记那一组，同理；都没写就默认全部勾上；
 * - 第 1 步：报表时区、币种这类题挪到最后（走查 9：题序被打乱，币种排第一）。
 * 返回修补后的表单与改了什么（给模型的话）。
 */
export function repairDecisionForm(
  raw: unknown,
  o: {
    step?: number;
    /** 这个对话在搭场景（场景跟公共本体的时区、币种，不问） */
    scenario?: boolean;
    /** 公共本体的时区、币种已经定了（用模板起步或公共本体已有内容；门槛 A09），不再问 */
    settingsKnown?: boolean;
    /** 公共本体还是空的（工作空间第一次搭本体）：搭场景也要确认一次时区（演示主线缺陷 5），时区题不去掉 */
    coreEmpty?: boolean;
  } = {},
): { form: unknown; changes: string[] } {
  if (!isObj(raw) || !isObj(raw.properties)) return { form: raw, changes: [] };
  const form = clone(fillMissingTypes(raw) as Obj);
  const changes: string[] = [];
  if (form["x-kumi-accept-recommended"] !== true) {
    form["x-kumi-accept-recommended"] = true;
    changes.push("加了 \"x-kumi-accept-recommended\": true");
  }
  const props = form.properties as Obj;
  // 步骤写在了题上：每题都写了同一个步骤就提到顶层（题上的去掉）
  const fieldSteps = Object.values(props)
    .filter(isObj)
    .map((f) => f["x-kumi-step"]);
  if (form["x-kumi-step"] === undefined && fieldSteps.length && fieldSteps.every((x) => x === fieldSteps[0]) && Number.isInteger(fieldSteps[0])) {
    form["x-kumi-step"] = fieldSteps[0];
    changes.push(`步骤 "x-kumi-step": ${String(fieldSteps[0])} 写在表单顶层`);
  }
  for (const f of Object.values(props)) if (isObj(f)) delete f["x-kumi-step"];
  if (form["x-kumi-step"] === undefined && o.step !== undefined && Number.isInteger(o.step) && o.step >= 1 && o.step <= 11) form["x-kumi-step"] = o.step;
  for (const [key, f] of Object.entries(props)) {
    if (!isObj(f)) continue;
    const title = String(f.title ?? key);
    // 缺 type：有选项的单选补 string，有 items 的补 array
    if (f.type === undefined && (Array.isArray(f.oneOf) || Array.isArray(f.enum))) {
      f.type = "string";
      changes.push(`「${title}」补了 "type": "string"`);
    } else if (f.type === undefined && isObj(f.items)) {
      f.type = "array";
      changes.push(`「${title}」补了 "type": "array"`);
    }
    // enum 换成 oneOf（才能写说明、标推荐项）
    if (f.type === "string" && Array.isArray(f.enum) && !Array.isArray(f.oneOf)) {
      const names = enumTitles(f.enum as unknown[], f);
      f.oneOf = (f.enum as unknown[]).filter((v) => typeof v === "string" || typeof v === "number").map((v) => ({ const: String(v), title: names.get(String(v)) ?? String(v) }));
      delete f.enum;
      for (const k of ["enumNames", "x-enumNames", "enumTitles", "x-enum-titles", "x-kumi-titles"]) delete f[k];
      changes.push(`「${title}」的 enum 换成了 oneOf`);
    }
    if (f.type === "array" && isObj(f.items) && Array.isArray(f.items.enum) && !Array.isArray(f.items.oneOf)) {
      const names = enumTitles(f.items.enum as unknown[], f.items, f);
      f.items = { oneOf: (f.items.enum as unknown[]).filter((v) => typeof v === "string" || typeof v === "number").map((v) => ({ const: String(v), title: names.get(String(v)) ?? String(v) })) };
      for (const k of ["enumNames", "x-enumNames", "enumTitles", "x-enum-titles", "x-kumi-titles"]) delete f[k];
      changes.push(`「${title}」的 items.enum 换成了 items.oneOf${names.size ? "（带上了每项的文字）" : ""}`);
    }
    // oneOf 的选项只有 const：说明里逐行写了「标识：文字」就当标题
    for (const holder of [f, isObj(f.items) ? f.items : null]) {
      if (!holder || !Array.isArray(holder.oneOf)) continue;
      const list = (holder.oneOf as unknown[]).filter(isObj);
      if (!list.some((o) => o.title === undefined)) continue;
      const names = enumTitles(list.map((o) => o.const), holder, f);
      for (const o of list) if (o.title === undefined && names.has(String(o.const))) o.title = names.get(String(o.const));
    }
    const opts = rawOptions(f);
    if (!opts) continue;
    // 选项全是时区 / 币种代码、题上没写种类：就是设置题（结构，能确定的补上）
    const setting = settingOf(f, opts.map((op) => op.const));
    if (setting && f["x-kumi-kind"] === undefined) {
      f["x-kumi-kind"] = "setting";
      if (f["x-kumi-setting"] === undefined) f["x-kumi-setting"] = setting;
      changes.push(`「${title}」的选项都是${setting === "timezone" ? "时区" : "币种"}代码：标成设置题（"x-kumi-kind": "setting"）`);
    }
    // 时区、币种的选项说明只重复选项名的去掉（这两题不要求说明）；金额写成 ¥（真实模型走查 11 一般 8）
    const tzField = setting === "timezone" || setting === "currency";
    for (const op of opts) {
      if (tzField && typeof op.description === "string" && repeatsTitle(op.title ?? op.const, op.description)) {
        delete op.description;
        changes.push(`「${title}」的选项「${String(op.title ?? op.const)}」说明只重复了选项名，去掉了`);
      }
      for (const k of ["title", "description"] as const)
        if (typeof op[k] === "string" && yuanToSymbol(op[k] as string) !== op[k]) {
          op[k] = yuanToSymbol(op[k] as string);
          changes.push(`「${title}」选项里的金额写成了 ¥`);
        }
    }
    if (typeof f["x-kumi-reason"] === "string" && yuanToSymbol(f["x-kumi-reason"]) !== f["x-kumi-reason"]) f["x-kumi-reason"] = yuanToSymbol(f["x-kumi-reason"]);
    const flagged = opts.filter((op) => op["x-kumi-recommended"] === true);
    const consts = opts.map((op) => op.const);
    if (f.type === "array") {
      const def = Array.isArray(f.default) ? (f.default as unknown[]) : undefined;
      if (!flagged.length && def?.length && def.every((d) => consts.includes(d))) {
        for (const op of opts) if (def.includes(op.const)) op["x-kumi-recommended"] = true;
        changes.push(`「${title}」按 default 标了推荐项`);
      } else if (flagged.length && def === undefined) {
        f.default = flagged.map((op) => op.const);
        changes.push(`「${title}」的 default 写成了推荐的那一组`);
      } else if (!flagged.length && !def?.length) {
        // 勾选清单没写推荐也没写 default：默认全部勾上（用户取消不要的）
        for (const op of opts) op["x-kumi-recommended"] = true;
        f.default = consts;
        changes.push(`「${title}」没写推荐，默认全部勾上`);
      }
      continue;
    }
    let rec = flagged.length === 1 ? flagged[0] : undefined;
    if (!flagged.length && typeof f.default === "string" && consts.includes(f.default)) {
      rec = opts.find((op) => op.const === f.default)!;
      rec["x-kumi-recommended"] = true;
      changes.push(`「${title}」按 default 把「${String(rec.title ?? rec.const)}」标成推荐项`);
    } else if (flagged.length === 1 && f.default === undefined) {
      f.default = flagged[0].const;
      changes.push(`「${title}」的 default 写成了推荐项「${String(flagged[0].title ?? flagged[0].const)}」`);
    }
    // 理由开头又写了一遍推荐项的名字（「Recomendado: X — …」）：界面自己写推荐的是哪一项，理由只留「为什么」（审计 #111）
    if (rec && typeof f["x-kumi-reason"] === "string") {
      const r = reasonWithoutOptionEcho(f["x-kumi-reason"], rec as FormOption);
      if (r !== f["x-kumi-reason"]) {
        f["x-kumi-reason"] = r;
        changes.push(`「${title}」的推荐理由去掉了开头重复的推荐项名字`);
      }
    }
    if (rec && (typeof f["x-kumi-reason"] !== "string" || !String(f["x-kumi-reason"]).trim())) {
      // 界面上会写「推荐「X」：理由」，理由里不再带「推荐「X」」（真实模型走查 10：「推荐「X」：推荐「X」：…」每题都有）
      f["x-kumi-reason"] = reasonFrom(rec);
      changes.push(`「${title}」用推荐项的说明写了推荐理由`);
    }
  }
  // 搭场景时不问时区、币种：场景跟公共本体的设置走，场景里改不了（真实模型走查 11 一般 8）。在搭场景 = 这个对话建了场景，或这张表单在问场景名
  const tzKeys = (p: Obj) => Object.keys(p).filter((k) => isObj(p[k]) && isTimezoneOrCurrencyField(p[k] as Obj, (rawOptions(p[k] as Obj) ?? []).map((op) => op.const)));
  const asksScenario = o.scenario || Object.values(props).some((f) => isObj(f) && isNameField(f));
  if ((asksScenario || o.settingsKnown) && !o.coreEmpty) {
    const drop = tzKeys(props);
    if (drop.length && drop.length < Object.keys(props).length) {
      for (const k of drop) delete props[k];
      if (Array.isArray(form.required)) form.required = (form.required as unknown[]).filter((k) => !drop.includes(String(k)));
      changes.push(
        asksScenario
          ? `搭场景不问时区、币种（场景跟公共本体的设置）：去掉了「${drop.join("」「")}」`
          : `公共本体的时区、币种已经定了（起步时选的），不再问：去掉了「${drop.join("」「")}」`,
      );
    }
  }
  // 选项、题目里括号带的平台字段名（「全渠道购买（omni_purchase）」）：标题只留人话，字段名挪到选项说明末尾（复测 P1-3）
  for (const f of Object.values(props)) {
    if (!isObj(f)) continue;
    for (const k of ["title", "description"] as const) if (typeof f[k] === "string") f[k] = stripTechIds(f[k] as string).text;
    const items = isObj(f.items) ? f.items : null;
    for (const op of [...(Array.isArray(f.oneOf) ? f.oneOf : []), ...(items && Array.isArray(items.oneOf) ? items.oneOf : [])]) {
      if (!isObj(op) || typeof op.title !== "string") continue;
      const t = stripTechIds(op.title, [String(op.const ?? "")]);
      if (!t.ids.length) continue;
      op.title = t.text;
      const d = typeof op.description === "string" ? stripTechIds(op.description).text : "";
      op.description = `${d ? d + " · " : ""}平台字段：${t.ids.join("、")}`;
      changes.push(`选项「${t.text}」的字段名挪到了说明里`);
    }
  }
  if (typeof form.description === "string") form.description = stripTechIds(form.description).text;
  // 第 1 步：时区、币种这类题放到最后（其余按模型给的顺序）
  if (form["x-kumi-step"] === 1) {
    const keys = Object.keys(props);
    const late = keys.filter((k) => isObj(props[k]) && isTimezoneOrCurrencyField(props[k] as Obj, (rawOptions(props[k] as Obj) ?? []).map((op) => op.const)));
    if (late.length && late.length < keys.length && keys.slice(-late.length).join("\n") !== late.join("\n"))
      form.properties = Object.fromEntries([...keys.filter((k) => !late.includes(k)), ...late].map((k) => [k, props[k]]));
  }
  return { form, changes };
}

/**
 * 同一题被退回后再交的表单按上一次的题序排（真实模型走查 9：deepseek 重交时把整份表单的键按字母重排，币种跑到第一题——
 * 不是服务端或界面排的序：存下的参数、规范化、界面都按 properties 的顺序）。和上一次的题有一半以上相同才按它排，新加的题放后面。
 */
export function keepFieldOrder(form: unknown, previous: string[] | undefined): unknown {
  if (!previous?.length || !isObj(form) || !isObj(form.properties)) return form;
  const keys = Object.keys(form.properties);
  const same = keys.filter((k) => previous.includes(k));
  if (same.length * 2 < keys.length) return form;
  const ordered = [...previous.filter((k) => keys.includes(k)), ...keys.filter((k) => !previous.includes(k))];
  if (ordered.join("\n") === keys.join("\n")) return form;
  const props = form.properties as Obj;
  return { ...form, properties: Object.fromEntries(ordered.map((k) => [k, props[k]])) };
}

export type DecisionExample = { form: Obj; changes: string[]; remaining: DecisionProblem[] };

/**
 * 按模型当前的内容改出一份能通过的完整表单（同一题第 2 次被退回起附在错误后面）。格式问题（选项写法、多余的键、说明长度、
 * 推荐项与 default 对齐……）交给通用的 fixFormSchema（普通 ask_user 连续出错时给的也是它），这里先 repairDecisionForm，再叠加选择题规则：
 * - 超出的题（最多 3 题）、超出的选项（单选留推荐项和前几个，最多 6 个；多选最多 20 个）、不是选择题的题（第 1 步的可选开放题保留）去掉；
 * - enum 换成 oneOf（才能写说明和推荐项）；还没有推荐项的题：标第一个选项（并写明「换成你真正推荐的那个」）；没写推荐理由的：用推荐项的说明写一句；
 * - 选项没写说明的：第 1 步与多选用选项标题，其余要模型补数字（remaining）。
 * remaining 是还要模型补内容的地方（数字依据、建模术语）；为空时照抄就能通过。
 */
export function exampleDecisionForm(raw: unknown, o: { step?: number; scenario?: boolean; settingsKnown?: boolean; coreEmpty?: boolean } = {}): DecisionExample | null {
  const r = repairDecisionForm(raw, o);
  if (!isObj(r.form) || !isObj(r.form.properties)) return null;
  // 先按通用规则改对格式；改不对（例如题太多、有嵌套题）就从修补后的原样开始，叠加完选择题规则后再改一次
  const form = clone(((fixFormSchema(r.form) as Obj | null) ?? r.form) as Obj);
  const changes = [...r.changes];
  const step = form["x-kumi-step"];
  const props = form.properties as Obj;
  const required = new Set(Array.isArray(form.required) ? (form.required as unknown[]) : []);
  const keys = Object.keys(props);
  if (keys.length > DECISION_MAX_FIELDS) {
    for (const k of keys.slice(DECISION_MAX_FIELDS)) delete props[k];
    changes.push(`只留前 ${DECISION_MAX_FIELDS} 题，其余下一批再问`);
  }
  for (const [key, f] of Object.entries(props)) {
    const title = isObj(f) ? String(f.title ?? key) : key;
    if (!isObj(f)) {
      delete props[key];
      continue;
    }
    // 单选的 enum 换成 oneOf（才能写说明和推荐项）
    if (f.type === "string" && Array.isArray(f.enum) && !f.oneOf) {
      f.oneOf = (f.enum as unknown[]).map((v) => ({ const: String(v), title: String(v) }));
      delete f.enum;
    }
    if (f.type === "array" && isObj(f.items) && Array.isArray(f.items.enum) && !f.items.oneOf) {
      f.items = { oneOf: (f.items.enum as unknown[]).map((v) => ({ const: String(v), title: String(v) })) };
    }
    const opts = rawOptions(f);
    if (!opts) {
      const open = step === 1 && f.type === "string" && f["x-kumi-widget"] === "textarea";
      if (open) {
        required.delete(key);
        continue;
      }
      delete props[key];
      required.delete(key);
      changes.push(`去掉了不是选择题的「${title}」（改成选择题下一批再问）`);
      continue;
    }
    const multi = f.type === "array";
    let list = opts;
    const max = multi ? DECISION_MAX_CHECKLIST : DECISION_MAX_OPTIONS;
    if (list.length > max) {
      const rec = list.filter((op) => op["x-kumi-recommended"] === true);
      list = [...rec, ...list.filter((op) => op["x-kumi-recommended"] !== true)].slice(0, max);
      changes.push(`「${title}」只留 ${max} 个选项`);
    }
    let flagged = list.filter((op) => op["x-kumi-recommended"] === true);
    if (!flagged.length && list.length) {
      list[0]["x-kumi-recommended"] = true;
      flagged = [list[0]];
      changes.push(`「${title}」先把第一个选项「${String(list[0].title ?? list[0].const)}」标成推荐项（换成你真正推荐的那个）`);
    }
    f.default = multi ? flagged.map((op) => op.const) : flagged[0]?.const;
    if (multi) f.items = { oneOf: list };
    else f.oneOf = list;
    for (const op of list)
      if (typeof op.description !== "string" || !op.description.trim()) {
        if (step === 1 || multi) op.description = String(op.title ?? op.const);
      }
    if (typeof f["x-kumi-reason"] !== "string" || !String(f["x-kumi-reason"]).trim()) {
      f["x-kumi-reason"] = reasonFrom(flagged[0]);
      changes.push(`「${title}」用推荐项的说明写了推荐理由`);
    }
  }
  if (Array.isArray(form.required)) form.required = [...required].filter((k) => typeof k === "string" && k in props);
  // 再按通用规则改一次格式（推荐项与 default 对齐、去掉不支持的键……）；还改不对时把通用的错误与改法列进 remaining
  const fixed = fixFormSchema(form) as Obj | null;
  if (fixed) return { form: fixed, changes, remaining: decisionFormProblems(fixed as FormSchema) };
  const norm = normalizeFormSchema(form);
  const remaining: DecisionProblem[] = norm.ok
    ? decisionFormProblems(norm.schema)
    : [{ problem: `表单还不对：${translate("zh", norm.error.message, norm.error.params)}`, fix: norm.error.hint ?? "按这句改" }];
  return { form, changes, remaining };
}

/** 基准问题的题目要是营销人员会问的原话：不出现建模术语和字段名（ad_spend_daily 这类带下划线的标识） */
export function questionJargon(input: string): string | null {
  return jargonIn([input]) ?? /\b[a-z][a-z0-9]*_[a-z0-9_]+\b/.exec(input)?.[0] ?? null;
}

// ── 选项角色：排除、新开 / 接着已有场景（语言无关设计 3.1，WP10：审计 #20 #55 #63） ──

type RawOption = { const?: unknown; title?: unknown; description?: unknown; "x-kumi-option-role"?: unknown; "x-kumi-scenario"?: unknown };
type RawField = { type?: unknown; title?: unknown; description?: unknown; oneOf?: unknown; items?: unknown };
/** 表单里每一题的选项（原样，单选和多选都算） */
function fieldOptions(form: unknown): { key: string; field: RawField; options: RawOption[] }[] {
  const props = isObj(form) && isObj(form.properties) ? (form.properties as Record<string, unknown>) : {};
  const out: { key: string; field: RawField; options: RawOption[] }[] = [];
  for (const [key, f] of Object.entries(props)) {
    if (!isObj(f)) continue;
    const holder = f.type === "array" && isObj(f.items) ? f.items : f;
    out.push({ key, field: f as RawField, options: (Array.isArray(holder.oneOf) ? holder.oneOf : []).filter(isObj) as RawOption[] });
  }
  return out;
}

/** 用户在这张表单里选中的「排除」选项（x-kumi-option-role: "exclude"）：保存时这批要有带 filter 的度量（真实模型走查 9 严重 2） */
export function excludePicks(form: unknown, values: Record<string, unknown>): { question: string; option: string }[] {
  const out: { question: string; option: string }[] = [];
  for (const { key, field, options } of fieldOptions(form)) {
    const picked = ([] as unknown[]).concat(values[key] ?? []);
    for (const o of options) if (o["x-kumi-option-role"] === "exclude" && picked.includes(o.const)) out.push({ question: String(field.title ?? key), option: String(o.title ?? o.const) });
  }
  return out;
}

export type ScenarioRef = { id: string; slug?: string; name: string };
const squashName = (s: string): string => s.normalize("NFKC").toLowerCase().replace(/\s+/g, "");

/**
 * 新建场景时提问卡说到了已有的场景，却没给「新开一个场景」的选项（复测 P1-2）：
 * - 说到已有场景 = 有选项声明 "x-kumi-option-role": "existing_scenario" + "x-kumi-scenario": 场景 id；
 *   快路：卡上的文字原样写了某个已有场景的名字（命中即确定；没命中只看声明——模型把场景名翻译了也认，审计 #55）；
 * - 「新开」= 有选项声明 "x-kumi-option-role": "new_scenario"（不按选项文字认，审计 #20：「새 시나리오 만들기」被判成没有）。
 * 返回问题（unresolved：x-kumi-scenario 对不上任何已有场景；missing_new：说到了已有场景却没有新开选项）；没问题返回 null。
 */
export function newScenarioChoiceProblem(form: unknown, texts: string[], scenarios: ScenarioRef[]): { kind: "unresolved"; ref: string } | { kind: "missing_new"; hit: ScenarioRef } | null {
  const fields = fieldOptions(form);
  const options = fields.flatMap((f) => f.options);
  const find = (ref: string) => scenarios.find((s) => s.id === ref || (!!s.slug && s.slug === ref));
  let hit: ScenarioRef | undefined;
  for (const o of options) {
    if (o["x-kumi-option-role"] !== "existing_scenario") continue;
    const ref = String(o["x-kumi-scenario"] ?? "");
    const s = find(ref);
    if (!s) return { kind: "unresolved", ref };
    hit ??= s;
  }
  if (!hit && scenarios.length) {
    const t = squashName([...texts, ...fields.flatMap((f) => [f.field.title, f.field.description]), ...options.flatMap((o) => [o.title, o.description])].filter((x): x is string => typeof x === "string").join("\n"));
    hit = scenarios.find((s) => squashName(s.name).length >= 2 && t.includes(squashName(s.name)));
  }
  if (!hit || options.some((o) => o["x-kumi-option-role"] === "new_scenario")) return null;
  return { kind: "missing_new", hit };
}
