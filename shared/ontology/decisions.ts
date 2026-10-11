/**
 * 本体构建的选择题规则（计划 M2-6，设计 §3.5，构建调研 §4.4）。本体构建助手（Agent 开了 ontologyCreator）用 ask_user 提问时，
 * server/engine/cards/ask-user.ts 先用 decisionFormProblems 检查表单，不合规就作为工具错误退回，并写清改法。
 *
 * 规则：
 * - 一批最多 10 题（按影响排序，低影响的放后面一批）；表单要开「全部按推荐」（x-kumi-accept-recommended）；
 * - 每题都是选择题（单选 oneOf / enum，或多选），单选 2–6 个选项；多选是「勾选清单」（保留哪些基准问题、在用哪些平台），2–20 个选项；
 *   例外：第 1 步「定范围」（x-kumi-step: 1）可以有可选的多行开放题（例如「你们最常问的 3 个问题」），但不能是必填；
 * - 每题有推荐项（x-kumi-recommended，同时是 default），并写推荐理由（x-kumi-reason）；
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
import { fillMissingTypes, fixFormSchema, formFieldKeys, normalizeFormSchema, optionsOf, recommendedOf, REASON_MAX, type FormField, type FormSchema } from "../schema-form.ts";
import { translate } from "../i18n/index.ts";

export const DECISION_MAX_FIELDS = 10;
export const DECISION_MAX_OPTIONS = 6;
export const DECISION_MIN_OPTIONS = 2;
/** 多选（勾选清单）最多几项：基准问题一批 10–20 道整批勾选 */
export const DECISION_MAX_CHECKLIST = 20;

export type DecisionProblem = { field?: string; problem: string; fix: string };

/** 建模术语（三语）：营销人员看不懂，提问里换成业务话 */
// i18n-ignore：用来匹配的术语表，不是界面文案
const JARGON: RegExp[] = [/对象类型/, /外键/, /主键/, /槽位/, /表达式/, /JSON/i, /\bschema\b/i, /\bslug\b/i, /\bobject types?\b/i, /\bforeign keys?\b/i, /\bprimary keys?\b/i, /\bcardinality\b/i, /オブジェクトタイプ/, /外部キー/, /主キー/, /カーディナリティ/, /スキーマ/];

const hasDigit = (s: string | undefined) => !!s && /\p{Nd}/u.test(s);

/**
 * 报表时区、币种这类题（真实模型走查 9：第 1 步时区 / 币种选项缺说明被退回）：选项本身就说明了自己（「北京（Asia/Shanghai）」「人民币（CNY）」），
 * 第 1 步不要求写说明。按字段名、标题，或选项全是时区 / 币种代码认。
 */
// i18n-ignore：用来匹配的词表，不是界面文案
const TZ_CURRENCY = /(时区|時區|币种|幣種|货币|貨幣|通貨|タイムゾーン|time ?zone|currency)/i;
const tzOrCurrencyCode = (v: unknown) => typeof v === "string" && (/^[A-Z]{3}$/.test(v) || v === "UTC" || /^[A-Z][A-Za-z_]+\/[A-Za-z_]+(\/[A-Za-z_]+)?$/.test(v));
export function isTimezoneOrCurrencyField(key: string, f: { title?: unknown }, consts: unknown[]): boolean {
  return TZ_CURRENCY.test(key) || (typeof f.title === "string" && TZ_CURRENCY.test(f.title)) || (consts.length > 0 && consts.every(tzOrCurrencyCode));
}

/**
 * 组合 / 兜底选项（「两个都要」「都不要」「其他」「以上都要」）：没有单独的数可算，不要求数字（真实模型走查 9：「两个都要」没有数字被退回）。
 */
// i18n-ignore：用来匹配的词表，不是界面文案
const COMBO_OPTION = /(两个都|兩個都|都要|都不要|都不用|都不算|以上都|全都|全部都要|其他|其它|暂不|暫不|先不|不需要|不设|不設|^\s*(不用|不要|否)|both|neither|all of the above|none of|\bother\b|どちらも|両方|すべて|その他)/i;
export const isComboOption = (o: { title?: string; const?: string }): boolean => COMBO_OPTION.test(String(o.title ?? "")) || COMBO_OPTION.test(String(o.const ?? ""));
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
    const selfExplained = multi || (scope && isTimezoneOrCurrencyField(key, f, opts.map((o) => o.const)));
    for (const o of opts) {
      const name = o.title ?? o.const;
      if (!o.description?.trim()) {
        if (!selfExplained && !isComboOption(o)) out.push({ field: key, problem: `${label}的选项「${name}」没写依据`, fix: `在这个选项里加 "description": "这个选项意味着什么、用他们自己的数据算出来是多少"` });
      } else if (!scope && !multi && !isComboOption(o) && !hasDigit(o.description))
        out.push({
          field: key,
          problem: `${label}的选项「${name}」没有数字依据`,
          fix:
            `在这个选项的 description 里写上用他们自己的数据算出的数字（preview_metric 的结果），例如「上个月 ¥1,102,000」「近 30 天 412 单」` +
            (step === undefined ? `；如果这是第 1 步定范围，在表单顶层加 "x-kumi-step": 1，定范围的题不要求数字` : ""),
        });
    }
    const j = jargonIn([f.title, f.description, reason, ...opts.flatMap((o) => [o.title, o.description])]);
    if (j) out.push({ field: key, problem: `「${title}」用了建模术语「${j}」`, fix: "改用业务话：说「这笔订单算哪个活动」「一个客户可能有几个邮箱」，不说对象类型、外键、主键" });
  }
  return out;
}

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

const firstSentence = (s: unknown, max: number) => {
  const t = typeof s === "string" ? s.trim() : "";
  const one = (/^[^。！？!?\n]*/.exec(t)?.[0] ?? t).trim();
  return one.length > max ? one.slice(0, max - 1) + "…" : one;
};

/**
 * 构建助手的提问表单先做机械修补（对原始参数、在 normalizeFormSchema 之前；不改传入的对象）。能确定的都补上，不退回：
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
export function repairDecisionForm(raw: unknown, o: { step?: number } = {}): { form: unknown; changes: string[] } {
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
      f.oneOf = (f.enum as unknown[]).filter((v) => typeof v === "string" || typeof v === "number").map((v) => ({ const: String(v), title: String(v) }));
      delete f.enum;
      changes.push(`「${title}」的 enum 换成了 oneOf`);
    }
    if (f.type === "array" && isObj(f.items) && Array.isArray(f.items.enum) && !Array.isArray(f.items.oneOf)) {
      f.items = { oneOf: (f.items.enum as unknown[]).filter((v) => typeof v === "string" || typeof v === "number").map((v) => ({ const: String(v), title: String(v) })) };
      changes.push(`「${title}」的 items.enum 换成了 items.oneOf`);
    }
    const opts = rawOptions(f);
    if (!opts) continue;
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
    if (rec && (typeof f["x-kumi-reason"] !== "string" || !String(f["x-kumi-reason"]).trim())) {
      const why = firstSentence(rec.description, 150);
      f["x-kumi-reason"] = `推荐「${String(rec.title ?? rec.const)}」${why ? `：${why}` : ""}`.slice(0, REASON_MAX);
      changes.push(`「${title}」用推荐项的说明写了推荐理由`);
    }
  }
  // 第 1 步：时区、币种这类题放到最后（其余按模型给的顺序）
  if (form["x-kumi-step"] === 1) {
    const keys = Object.keys(props);
    const late = keys.filter((k) => isObj(props[k]) && isTimezoneOrCurrencyField(k, props[k] as Obj, (rawOptions(props[k] as Obj) ?? []).map((op) => op.const)));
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
 * - 超出的题（最多 10 题）、超出的选项（单选留推荐项和前几个，最多 6 个；多选最多 20 个）、不是选择题的题（第 1 步的可选开放题保留）去掉；
 * - enum 换成 oneOf（才能写说明和推荐项）；还没有推荐项的题：标第一个选项（并写明「换成你真正推荐的那个」）；没写推荐理由的：用推荐项的说明写一句；
 * - 选项没写说明的：第 1 步与多选用选项标题，其余要模型补数字（remaining）。
 * remaining 是还要模型补内容的地方（数字依据、建模术语）；为空时照抄就能通过。
 */
export function exampleDecisionForm(raw: unknown, o: { step?: number } = {}): DecisionExample | null {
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
      const rec = flagged[0];
      const why = firstSentence(rec?.description, 150);
      f["x-kumi-reason"] = `推荐「${String(rec?.title ?? rec?.const)}」${why ? `：${why}` : ""}`.slice(0, REASON_MAX);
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
