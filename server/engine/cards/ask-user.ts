// ask_user：用表单向人提问（docs/superpowers/specs/2026-10-08-interactive-ui-design.md §3.3）。
// 暂停与恢复复用确认的等人机制（server/engine/human-wait.ts）：问题写成 actions 行（kind=question，awaiting_input），
// 发 input_required，等人回答；回答经 POST /actions/:id/answer 写库后唤醒（别的实例在轮询里拿到）。
// 跳过、超时、运行被取消都不是工具错误：模型拿到「没人回答」并按最合理的假设继续。
// replay safe：崩溃重放时先查 actions 行，已回答 / 跳过 / 过期的直接返回，不重复问。
import { type KumiTool } from "../agent-types.ts";
import { Type } from "typebox";
import { In } from "typeorm";
import { repo } from "../../db/data-source.ts";
import { Actions, Runs } from "../../db/entities.ts";
import { audit, authorize, fail, now, requireRun, resource, type Context } from "../../store";
import { emit } from "../../runtime";
import { liveRedactor } from "../../redact.ts";
import { computeActionId, runInitiator, userName } from "../approval";
import { openWait, takeWaiter, waitForHuman } from "../human-wait";
import { rootRunOf } from "../run-tree";
import { agentCfgOf } from "../agent-cfg.ts";
import { uiAvailability } from "../interactive";
import { coerceFormValues, fillMissingTypes, fixFormSchema, FORM_EXAMPLE, normalizeFormSchema, splitPending, validateFormValues, withPending, type FormError, type FormSchema, type FormValues } from "../../../shared/schema-form.ts";
import { jsonErrorSpot, jsonStringError, parseJsonString, prepareJsonArgs, repairJson } from "../../../shared/tool-args.ts";
import { DECISION_FALLBACK, stripTechIds, decisionFormProblems, decisionProblemsText, exampleDecisionForm, exampleText, keepFieldOrder, repairDecisionForm } from "../../../shared/ontology/decisions.ts";
import { buildStepOf } from "../../ontology/build/session-step.ts";
import { coreSettingsSettled, decisionNumberRefusal, sessionScenario } from "../../ontology/build/session-build.ts";
import { translate } from "../../../shared/i18n/index.ts";
import type { AgentConfig } from "../../../shared/types";
import { buildKindChoiceKey } from "../../../shared/assistant.ts";
import type { ToolContext } from "../tools";

export const ASK_USER = "ask_user";

/** from：问题不是 Agent 自己问的时写明来源（外部 MCP 服务的 elicitation），提问卡上显示「来自 MCP 服务「X」」 */
export type QuestionArgs = { title: string; description?: string; form: FormSchema; submitLabel?: string; allowSkip: boolean; from?: { kind: "mcp"; name: string } };
export type QuestionStatus = "awaiting_input" | "answered" | "skipped" | "expired";
/** ask_user 工具结果的 details（界面靠它在刷新后显示已回答的内容） */
export type QuestionDetails = QuestionArgs & {
  kind: "question";
  v: 1;
  actionId: string;
  status: QuestionStatus | "unavailable";
  values?: FormValues;
  /** 「先按推荐，之后再看」的题（选择题，计划 M2-6） */
  pending?: string[];
  answeredBy?: string;
  answeredAt?: number;
  /** 用户没在卡片上选，而是在输入框里直接说了（复测 P1-2）：卡片显示「你在输入框里回复了」 */
  replied?: boolean;
};
export type Outcome =
  | { kind: "answered"; values: FormValues; pending?: string[]; by: string; at: number }
  | { kind: "skipped"; by: string; at: number }
  | { kind: "replied"; text: string; by: string; at: number }
  | { kind: "timeout" }
  | { kind: "cancelled" };

// i18n-ignore：给模型看的固定句子
const REPLIED_NOTE = "用户没有在卡片上选，而是在输入框里直接说了（userMessage，也会作为下一条用户消息给你）：按用户说的做——用户的新要求优先于卡片上的选项，卡片上的问题不用再问一遍；还有没定的再问。";
/** 回答记录里「在输入框里说了」的标记（status 记 skipped，answer 存这个） */
const REPLY_KEY = "$reply";

// i18n-ignore：给模型看的固定句子（中文，模型按用户语言回复）
const PENDING_NOTE = "pending 里的题用户选了「先按推荐，之后再看」：按推荐值继续，记为待定（update_build_progress 里 pending: true），基准问题评估时标出受影响的题";
// i18n-ignore：给模型看的固定句子（中文，模型按用户语言回复）
const NOBODY = "没人回答：按最合理的假设继续，并在最终回复里列出你做的假设";
// i18n-ignore：给模型看的说明
const NOBODY_BUILD = "用户没有选做成哪一种：不要替他选、不要进入任何搭建，照常回答他能问的部分；他之后说了要哪一种再进入。";

const params = Type.Object({
  title: Type.String({ maxLength: 80, description: "问题本身，例如「这次活动更看重什么？」" }),
  description: Type.Optional(Type.String({ maxLength: 500, description: "为什么问、怎么填（可选）" })),
  form: Type.Record(Type.String(), Type.Unknown(), {
    description: '表单（JSON 对象，直接传对象，不要写成字符串）：{ "type": "object", "properties": { 字段名: 字段定义 }, "required": [字段名] }。字段写法见工具说明',
  }),
  submitLabel: Type.Optional(Type.String({ maxLength: 20, description: "提交按钮的文字，默认「提交」" })),
  allowSkip: Type.Optional(Type.Boolean({ description: "默认 true：用户可以跳过，让你自己判断" })),
});

// i18n-ignore：给模型看的工具说明
const DESCRIPTION = [
  "用一张表单向用户提问，等用户填完再继续。只在缺的信息会明显改变结果、而且你没法合理假设时才问；能从对话、引用的资产、工具结果里推出来的不要问。",
  "把要问的放进一张表单，不要连续问；预填你最有把握的值（default），但预算、目标值这类关键数字不预填、留空让用户填；字段 ≤ 7 个，选项 ≤ 6 个时用 choice。",
  "用户已经说过的信息（例如消息里的「预算 5 万元」「11 月上旬」「目标拉新」），作为字段默认值（default）预填，并在这个字段的 description 里标「来自你的消息」（用用户的语言写，英文 From your message、日文 メッセージより）——关键数字也一样：这是用户自己给的，不是你猜的。不要让用户再填一遍他说过的话。",
  "form 直接传 JSON 对象，不要先序列化成字符串（字符串里少一个括号就会失败）。form 是扁平的 JSON Schema：{ \"type\": \"object\", \"properties\": { 字段名: 字段定义 }, \"required\": [字段名] }，最多 12 个字段、8 KB。字段类型：",
  "string（title / description / default / minLength / maxLength / pattern / format: date|date-time|email|uri；x-kumi-widget: textarea 多行）；",
  "string + enum 或 oneOf（单选；x-kumi-widget: choice 按钮组）；number / integer（minimum / maximum / multipleOf；x-kumi-unit: currency:CNY|percent|文字；x-kumi-widget: slider 要有 minimum / maximum）；",
  "boolean（开关）；array + items.enum / items.oneOf（多选，minItems / maxItems；多选不用 x-kumi-widget）。不支持嵌套 object、$ref、anyOf。",
  "Single or multiple choice is declared by the field type, not by the wording: options that exclude each other (only one can be true or chosen, e.g. what to do when a value is missing) are a single choice — type string with enum / oneOf. Use an array only when several options can apply at once.",
  "选项两种写法：enum: [\"Meta\", \"Google Ads\"]（值就是显示名）；或 oneOf: [{ \"const\": \"值\", \"title\": \"显示名\", \"description\": \"一行说明（可选）\" }]——每个选项只能有 const / title / description / x-kumi-recommended（本体构建的选项另有 x-kumi-option-role、x-kumi-binds 等声明，写法见搭建技能），值写在 const（文字），不要写 value、label。",
  "推荐项：只在推荐的那个选项上写 \"x-kumi-recommended\": true（其余选项不写这个键），单选的推荐项同时写成字段的 default，多选的 default 就是推荐的那几项；在这题上写 \"x-kumi-reason\": 一句为什么推荐（带数或出处，例如「和 10/20 记下的本月主推一致」，不重复选项名）。问用户手里有什么、做过什么（上传了哪几份）是事实题，不写推荐项、不设 default。",
  "完整示例：{ \"type\": \"object\", \"properties\": { \"goal\": { \"type\": \"string\", \"title\": \"这次活动更看重什么？\", \"oneOf\": [{ \"const\": \"acquire\", \"title\": \"拉新\", \"x-kumi-recommended\": true }, { \"const\": \"convert\", \"title\": \"转化\" }], \"default\": \"acquire\", \"x-kumi-widget\": \"choice\" }, \"channels\": { \"type\": \"array\", \"title\": \"投放渠道\", \"items\": { \"enum\": [\"Meta\", \"Google Ads\", \"TikTok\"] } }, \"budget\": { \"type\": \"number\", \"title\": \"总预算\", \"minimum\": 0, \"x-kumi-unit\": \"currency:CNY\" } }, \"required\": [\"goal\", \"budget\"] }",
  "表单不合规时工具会返回哪个字段、第几个选项、哪个键要怎么改；照着改一次就能过，同一类问题再错会直接给出改好的 form。",
  "字段的 title 只写字段名，title 里不要写「可选」「选填」「(optional)」：没放进 required 的字段，界面会自己标出可选。",
  "返回 { answered: true, values } 或 { answered: false, reason: skipped|timeout|eval|unavailable }。没人回答不是错误：按最合理的假设继续，并在最终回复里列出你做的假设。用户填的数字可以在 show_card 里用 { \"$ref\": \"<这次的 id>#/values/<字段>\" } 引用。",
].join("\n");

const tryJson = (v: unknown) => {
  if (typeof v !== "string") return v;
  try {
    return JSON.parse(v);
  } catch {
    return v;
  }
};
const isPlainObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const formOk = (v: unknown) => isPlainObject(v) && normalizeFormSchema(v).ok;

/** 整份参数写成了字符串：能解析就解析；不合法时保守修复（修好且 form 合规才用），否则照通用的说法报错 */
function parseArgsString(raw: string): unknown {
  try {
    return parseJsonString("参数", raw);
  } catch (e) {
    const fixed = repairJson(raw, (v) => isPlainObject(v) && formOk(typeof v.form === "string" ? tryJson(v.form) : v.form));
    if (fixed) return fixed.value;
    throw e;
  }
}

/**
 * form 写成了字符串（2026-10-11 真实使用，deepseek 3 天 8 次，都是 JSON 本身写坏了：结尾少 }、多写 }、字段名前多一个 {）：
 * 合法就解析；不合法时保守修复，修好且表单合规才用；修不好报错，写清第几个字符附近、附近原文，能按原内容修好的给出修好的 form。
 */
export function parseFormString(s: string): unknown {
  let cause: unknown;
  try {
    const v = JSON.parse(s.trim());
    if (typeof v !== "string") return v;
  } catch (e) {
    cause = e;
  }
  // 修好、补上漏写的 type 之后表单合规才用（真实模型走查 9：去掉多余的 } 后能解析，但单选漏写了 type）
  const okLoose = (v: unknown) => formOk(fillMissingTypes(v));
  const fixed = repairJson(s, okLoose);
  if (fixed) return fillMissingTypes(fixed.value);
  // 漏了最外层的 {"properties": …（走查 9：字符串从第一个字段开始，后面跟着 "required" / "type"）
  if (!/"properties"\s*:/.test(s) && /^\s*\{\s*"[^"]+"\s*:\s*\{/.test(s)) {
    const wrapped = repairJson(`{"properties": ${s.trim()}`, okLoose);
    if (wrapped) return fillMissingTypes(wrapped.value);
  }
  const lines = [jsonStringError("form", s, "object", cause).message];
  if (cause) {
    const spot = jsonErrorSpot(s, cause);
    // i18n-ignore：给模型看的修改说明（以下同）
    lines.push(`你传的内容在第 ${spot.at} 个字符附近：${spot.snippet}`);
  }
  const loose = repairJson(s, isPlainObject);
  if (loose) {
    const norm = normalizeFormSchema(loose.value);
    const suggestion = fixFormSchema(loose.value);
    lines.push(`${loose.fixes.length ? `按原内容做了这些修补（${loose.fixes.join("；")}）后能解析` : "能解析"}，但表单还有问题：${norm.ok ? "" : problemText(norm.error)}`);
    if (suggestion) lines.push(`按你的内容改好的 form（直接把它作为对象传给 form，不要再包成字符串）：${JSON.stringify(suggestion)}`);
  } else {
    lines.push(`常见原因：结尾少了 } 或 ]、在字段名前多写了 {、字符串里的引号没有转义、内容被截断。最省事的做法：form 直接传对象，不要写成字符串。最小示例：${FORM_EXAMPLE}`);
  }
  throw new Error(lines.join("\n"));
}

/** 表单定义错误的完整说法（给模型看）：源文案按中文写出 + 哪里、怎么改 */
const problemText = (e: FormError) => `${translate("zh", e.message, e.params)}${e.hint ? `。${e.hint}` : ""}`;

/**
 * 同一次运行里表单被退回的记录（ToolContext 随运行释放）：上一次退回是哪一类（key）、连续几次。
 * 通用的 ask_user 按错误类别记（同一类错误连续第二次）；本体搭建（Kumi）按题目标题记（同一题第 2 次被退回，不论这次是哪种错）。
 * 连续第二次起附上按模型自己的内容改好的完整 form；问出去了就清掉。
 */
const rejections = new WeakMap<object, { key: string; n: number }>();
/** 搭建模式上一次被退回的表单的题序（重交时按它排） */
const lastOrders = new WeakMap<object, string[]>();
function noteRejection(tc: object, key: string): number {
  const last = rejections.get(tc);
  const n = last?.key === key ? last.n + 1 : 1;
  rejections.set(tc, { key, n });
  return n;
}

/** 通用的改好的 form（fixFormSchema）；改不好时给最小示例 */
function fixedFormText(form: unknown, n: number): string {
  const fixed = fixFormSchema(form);
  // i18n-ignore：给模型看的修改说明（以下同）
  return fixed
    ? `同一类问题已经连续 ${n} 次了。这是按你的内容改好的完整 form，直接把它作为 form 的对象值重试：${JSON.stringify(fixed)}`
    : `同一类问题已经连续 ${n} 次了。按这个最小示例的写法重写有问题的字段：${FORM_EXAMPLE}`;
}

/**
 * 表单定义不合规时给模型的说法：问题与改法；连续第二次起附上改好的完整 form（suggest 给出，本体搭建（Kumi）换成按选择题规则改好的）。
 */
function formProblemText(e: FormError, n: number, suggest: () => string): string {
  // i18n-ignore：给模型看的修改说明
  const lines = [`表单不对：${problemText(e)}`];
  if (n >= 2) lines.push(suggest());
  return lines.join("\n");
}

function resultOf(actionId: string, q: QuestionArgs, o: Outcome | { kind: "eval" } | { kind: "unavailable" }) {
  const answered = o.kind === "answered";
  if (o.kind === "replied") {
    const content = { answered: false, reason: "replied", userMessage: o.text, note: REPLIED_NOTE };
    const details: QuestionDetails = { kind: "question", v: 1, actionId, ...q, status: "skipped", replied: true, answeredBy: o.by, answeredAt: o.at };
    return { content: [{ type: "text" as const, text: JSON.stringify(content) }], details };
  }
  const reason = o.kind === "skipped" ? "skipped" : o.kind === "timeout" || o.kind === "cancelled" ? "timeout" : o.kind === "eval" ? "eval" : o.kind === "unavailable" ? "unavailable" : undefined;
  const pending = answered ? ((o as { pending?: string[] }).pending ?? []) : [];
  const content = answered
    ? { answered: true, values: (o as { values: FormValues }).values, ...(pending.length ? { pending, pendingNote: PENDING_NOTE } : {}) }
    : { answered: false, reason, note: buildKindChoiceKey(q.form) ? NOBODY_BUILD : NOBODY };
  const status: QuestionDetails["status"] = answered ? "answered" : o.kind === "skipped" ? "skipped" : o.kind === "timeout" || o.kind === "cancelled" ? "expired" : o.kind === "unavailable" ? "unavailable" : "expired";
  const details: QuestionDetails = {
    kind: "question",
    v: 1,
    actionId,
    ...q,
    status,
    ...(answered ? { values: (o as { values: FormValues }).values } : {}),
    ...(pending.length ? { pending } : {}),
    ...("by" in o ? { answeredBy: o.by, answeredAt: o.at } : {}),
  };
  return { content: [{ type: "text" as const, text: JSON.stringify(content) }], details };
}

function outcomeOfRow(row: { status: string; answer?: string | null; decidedBy?: string | null; updatedAt: number }): Outcome | undefined {
  if (row.status === "answered") {
    const { values, pending } = splitPending(JSON.parse(row.answer || "{}"));
    return { kind: "answered", values, ...(pending.length ? { pending } : {}), by: row.decidedBy ?? "", at: row.updatedAt };
  }
  if (row.status === "skipped") {
    const reply = (() => {
      try {
        const a = JSON.parse(row.answer || "null");
        return a && typeof a[REPLY_KEY] === "string" ? (a[REPLY_KEY] as string) : null;
      } catch {
        return null;
      }
    })();
    if (reply !== null) return { kind: "replied", text: reply, by: row.decidedBy ?? "", at: row.updatedAt };
    return { kind: "skipped", by: row.decidedBy ?? "", at: row.updatedAt };
  }
  if (row.status === "expired") return { kind: "timeout" };
  return undefined;
}

export function askUserTool(): KumiTool<ToolContext, typeof params, QuestionDetails> {
  return {
    name: ASK_USER,
    label: "提问",
    description: DESCRIPTION,
    parameters: params,
    executionMode: "sequential",
    durableReplay: "safe",
    // 与 show_card 同一套：整份参数或 form 写成字符串时解析；多包了一层的拆掉。form 字符串不合法时先保守修复（修好且表单合规才用），
    // 修不好再报错（位置、附近原文、按原内容修好的建议）。保证交给 harness 校验时 form 一定是对象，不会被「must be object」拦下。
    prepareArguments: (raw: unknown) => {
      let v = typeof raw === "string" ? parseArgsString(raw) : (raw as any);
      if (isPlainObject(v) && !("form" in v) && Object.keys(v).length === 1) {
        const inner = Object.values(v)[0];
        const parsed = typeof inner === "string" ? tryJson(inner) : inner;
        if (isPlainObject(parsed) && "form" in parsed) v = parsed;
      }
      if (isPlainObject(v) && typeof v.form === "string") v = { ...v, form: parseFormString(v.form) };
      const out = prepareJsonArgs(params, v) as any;
      if (isPlainObject(out)) {
        // i18n-ignore：给模型看的修改说明
        if (out.form === undefined) throw new Error(`缺少 form：把要问的字段写成一个对象传给 form，例如 ${FORM_EXAMPLE}`);
        // i18n-ignore：给模型看的修改说明
        if (!isPlainObject(out.form)) throw new Error(`form 要是对象（{ "type": "object", "properties": { … } }），收到的是${Array.isArray(out.form) ? "数组" : out.form === null ? " null" : ` ${typeof out.form}`}。例如：${FORM_EXAMPLE}`);
      }
      return out;
    },
    async execute(toolCallId, p, _onUpdate, tc, _invocation, context) {
      context.abortSignal?.throwIfAborted();
      // 本体搭建（Kumi）：提问一律是带数字和推荐项的选择题（计划 M2-6）；能确定的先机械修补（default 就是推荐项、补「全部按推荐」……），
      // 不合规退回并写清改法。退回记录与「连续第二次附改好的 form」和通用的 ask_user 是同一套（noteRejection），
      // 搭建模式按题目计数、附的是按选择题规则改好的表单（exampleDecisionForm，在 fixFormSchema 之上叠加选择题规则）
      // 本体搭建：开了「本体构建」的 Agent，或 Kumi 在本体搭建模式里（有效配置的开关由 build-modes.ts withBuildFlags 打开）
      const cfg = await agentCfgOf(tc);
      const builder = cfg.ontologyCreator === true;
      const step = builder ? buildStepOf(tc.sessionId) : undefined;
      // 这个对话在搭场景：不问时区、币种（场景跟公共本体；真实模型走查 11 一般 8）
      const scenario = builder ? !!(await sessionScenario(tc.ctx, tc.sessionId).catch(() => null)) : false;
      // 公共本体已有内容（用模板起步时起步对话框已定了时区、币种）：不再问（门槛 A09）
      const settled = builder ? await coreSettingsSettled(tc.ctx).catch(() => null) : null;
      const settingsKnown = builder && !scenario ? settled === true : false;
      // 公共本体还是空的（工作空间第一次搭本体）：搭场景也确认一次报表时区（演示主线缺陷 5；默认是工作空间时区）
      const coreEmpty = builder && settled === false;
      // 同一题重交时按上一次的题序排（deepseek 重交时会把键按字母重排，见 keepFieldOrder）
      const form = builder ? keepFieldOrder(repairDecisionForm(p.form, { step, scenario, settingsKnown, coreEmpty }).form, lastOrders.get(tc)) : fillMissingTypes(p.form);
      const remember = () => {
        if (builder && isPlainObject(form) && isPlainObject((form as { properties?: unknown }).properties)) lastOrders.set(tc, Object.keys((form as { properties: object }).properties));
      };
      const decisionExample = () => exampleDecisionForm(p.form, { step, scenario, settingsKnown, coreEmpty });
      const norm = normalizeFormSchema(form);
      if (!norm.ok) {
        remember();
        const n = noteRejection(tc, builder ? `question:${p.title}` : `form:${norm.error.message}`);
        throw new Error(
          formProblemText(norm.error, n, () => {
            const ex = builder ? decisionExample() : null;
            return ex ? exampleText(ex) : fixedFormText(form, n);
          }),
        );
      }
      if (builder) {
        const problems = decisionFormProblems(norm.schema);
        if (problems.length) {
          remember();
          const ex = noteRejection(tc, `question:${p.title}`) >= 2 ? decisionExample() : null;
          throw new Error(decisionProblemsText(problems, ex ? { example: ex } : {}));
        }
        // 选项里的数字要出自本会话的试算（数据没导入时先发布、导入）——真实模型走查 9
        const refusal = await decisionNumberRefusal(tc, context, norm.schema as unknown as Record<string, unknown>);
        if (refusal) {
          remember();
          noteRejection(tc, `question:${p.title}`);
          throw new Error(`${refusal}\n${DECISION_FALLBACK}`);
        }
        // 新建场景时说到了已有的场景：必须给「新开一个场景」（复测 P1-2，server/ontology/scenario-choice.ts）
        const { newScenarioChoiceRefusal } = await import("../../ontology/scenario-choice.ts");
        const choice = await newScenarioChoiceRefusal(tc, { title: p.title, ...(p.description ? { description: p.description } : {}), form: norm.schema });
        if (choice) {
          remember();
          noteRejection(tc, `question:${p.title}`);
          throw new Error(choice);
        }
      }
      // 提问卡上给人看的文字露了实现细节（所有场景，稳定性反馈 I2）：当场退回改写（工具层，不占运行保护的提醒名额）
      const { questionTexts, refuseLeaks } = await import("../text-guard.ts");
      refuseLeaks(tc, ASK_USER, "提问卡", questionTexts({ title: p.title, description: p.description && builder ? stripTechIds(p.description).text : p.description, form: norm.schema }), Object.keys((norm.schema as { properties?: Record<string, unknown> }).properties ?? {}));
      rejections.delete(tc);
      lastOrders.delete(tc);
      // 搭建的提问：说明里括号带的字段名去掉（复测 P1-3；选项里的挪进选项说明，repairDecisionForm）
      const description = p.description && builder ? stripTechIds(p.description).text : p.description;
      // 「做成哪一种搭建」：不预选（去掉 default），由用户自己点
      const kindKey = buildKindChoiceKey(norm.schema);
      if (kindKey) delete (norm.schema.properties[kindKey] as { default?: unknown }).default;
      const q: QuestionArgs = { title: p.title, ...(description ? { description } : {}), form: norm.schema, ...(p.submitLabel ? { submitLabel: p.submitLabel } : {}), allowSkip: p.allowSkip !== false };
      const aid = computeActionId(tc.runId, toolCallId, ASK_USER, p);
      return resultOf(aid, q, await askHuman(tc, aid, toolCallId, q));
    },
  };
}


/**
 * 向人要信息、等回答（ask_user 与外部 MCP 的 elicitation 共用）：插一条 kind=question 的操作记录、发 input_required（子 Agent 的转发到顶层）、
 * 用等人机制等（跨实例轮询、超时、提醒、取消解除），超时落 expired。评估运行返回 eval，没人能回答返回 unavailable。重放时库里已有结果直接返回。
 */
export async function askHuman(tc: ToolContext, aid: string, toolCallId: string, q: QuestionArgs): Promise<Outcome | { kind: "eval" } | { kind: "unavailable" }> {
    const ctx = tc.ctx;
    const cfg = (await resource(ctx, tc.agentId, "agent")).data as AgentConfig;
    // 每次调用时现判一次：运行中切到了全自动（Solo）就不再等人
    const avail = await uiAvailability(tc, cfg, { runId: tc.runId });
    if (avail.askUser === "record") return { kind: "eval" };
    if (avail.askUser !== "on") return { kind: "unavailable" };

    const old = await repo(Actions).findOneBy({ id: aid });
    const done = old ? outcomeOfRow(old) : undefined;
    if (done) return done;
    const wait = openWait<Outcome>({ actionId: aid, runId: tc.runId, onRelease: () => ({ kind: "cancelled" }) });
    if (!old) {
      try {
        await repo(Actions).insert({
          id: aid,
          workspaceId: ctx.workspaceId,
          runId: tc.runId,
          toolCallId,
          name: q.title,
          args: JSON.stringify(q),
          status: "awaiting_input",
          result: null,
          kind: "question",
          createdAt: now(),
          updatedAt: now(),
        });
      } catch (e) {
        wait.unregister();
        throw e;
      }
    }
    const rid = tc.runId;
    const agent = await resource(ctx, tc.agentId, "agent");
    // 发起这次运行的人（与写操作确认一致）：只有他能回答；别人看到「等待 <名字> 回答」
    const by = (await runInitiator(ctx.workspaceId, rid).catch(() => null)) ?? ctx.userId;
    const requestedBy = { id: by, name: await userName(by) };
    const required = { actionId: aid, toolCallId, name: q.title, agentId: tc.agentId, ...liveRedactor(ctx.workspaceId)(q), requestedBy };
    if (!wait.settled) {
      emit(ctx, rid, "input_required", required);
      // 子 Agent 的提问与确认一样转发到顶层运行（前端只订阅顶层），名字加子 Agent 前缀
      const root = rootRunOf(rid);
      if (root !== rid) emit(ctx, root, "input_required", { ...required, name: `${agent.name} · ${q.title}`, source: agent.name });
    }
    const outcome: Outcome = await waitForHuman<Outcome>(wait, {
      runId: rid,
      timeoutMs: (cfg.approvalTimeoutSeconds || 1800) * 1000,
      onTimeout: () => ({ kind: "timeout" }),
      poll: async () => {
        const row = await repo(Actions).findOneBy({ id: aid });
        return row ? outcomeOfRow(row) : undefined;
      },
      remind: async (stillWaiting) => {
        const run = await repo(Runs).findOne({ where: { id: rootRunOf(rid) }, select: { id: true, sessionId: true } });
        if (!run || !stillWaiting()) return;
        const { notify } = await import("../../assets/notifications");
        if (!stillWaiting()) return;
        await notify({ workspaceId: ctx.workspaceId, userId: ctx.userId, actorId: "", kind: "question_pending", assetId: run.sessionId, data: { name: q.title, assetKind: "conversation", ref: aid } });
      },
    });
    // 等回答的提醒处理过了（回答、跳过、超时）：标已读（走查 11 G7）
    // 结果写进提醒（走查 12 G7）：铃铛里改成「已回答 / 已跳过 / 已过期」
    const noticeOutcome = outcome.kind === "answered" ? "answered" : outcome.kind === "skipped" ? "skipped" : "expired";
    await import("../../assets/notifications").then((m) => m.settlePendingNotice({ workspaceId: ctx.workspaceId, userId: ctx.userId, kind: "question_pending", ref: aid, outcome: noticeOutcome }));
    if (outcome.kind === "timeout" || outcome.kind === "cancelled") {
      // 超时不是拒绝：落 expired，模型按假设继续
      const changed = await repo(Actions).update({ id: aid, status: "awaiting_input" }, { status: "expired", updatedAt: now() });
      if (changed.affected) {
        const ev = { actionId: aid, skipped: true, expired: true };
        emit(ctx, rid, "input_answered", ev);
        if (rootRunOf(rid) !== rid) emit(ctx, rootRunOf(rid), "input_answered", ev);
      } else {
        // 刚好有人回答了：以库里的为准
        const row = await repo(Actions).findOneBy({ id: aid });
        const late = row ? outcomeOfRow(row) : undefined;
        if (late && late.kind !== "timeout") return late as Outcome;
      }
    }
    return outcome;
}

/** 回答里有字段不合规：接口返回 400 与逐字段错误 */
export class FormAnswerError extends Error {
  constructor(public fields: Record<string, FormError>) {
    super("form");
  }
}

const answering = new Set<string>();

/**
 * 回答一个问题（POST /actions/:id/answer）。调用方已校验对会话有编辑权限。服务端用存下的表单校验；
 * 条件更新 awaiting_input → answered / skipped，受影响 0 行返回 409；本进程有等待方就唤醒，否则驱动实例在轮询里拿到。
 */
export async function answerQuestion(ctx: Context, actionId: string, body: { values?: FormValues; pending?: string[]; skipped?: boolean }) {
  if (ctx.apiKeyId) fail(403, "回答问题需要登录 Kumi");
  requireRun(await authorize(ctx.userId, ctx.workspaceId));
  const a = await repo(Actions).findOneBy({ id: actionId, workspaceId: ctx.workspaceId });
  if (!a || a.kind !== "question") fail(404, "这个问题不存在");
  if (a!.status !== "awaiting_input" || answering.has(actionId)) fail(409, "这个问题已经回答过或已过期");
  // 只有发起这次运行的人能回答（与写操作确认一致，安全复审 K 的延伸）：会话分享给别人编辑，别人看得到问题、不能替他答
  const by = await runInitiator(ctx.workspaceId, a!.runId);
  if (by && by !== ctx.userId) fail(403, "只有发起这次对话的人能回答这个问题");
  const q = JSON.parse(a!.args) as QuestionArgs;
  let values: FormValues | undefined;
  let pending: string[] = [];
  if (body.skipped) {
    if (!q.allowSkip) fail(400, "这个问题不能跳过");
  } else {
    // 「先按推荐，之后再看」：值换成推荐值（只认有推荐项的题）
    const stored = splitPending(withPending(q.form, body.values ?? {}, body.pending));
    pending = stored.pending;
    values = coerceFormValues(q.form, stored.values);
    const errors = validateFormValues(q.form, values);
    if (Object.keys(errors).length) throw new FormAnswerError(errors);
  }
  answering.add(actionId);
  const resolve = takeWaiter<Outcome>(actionId);
  const at = now();
  try {
    const changed = await repo(Actions).update(
      { id: actionId, status: "awaiting_input" },
      { status: body.skipped ? "skipped" : "answered", answer: values ? JSON.stringify(withPending(q.form, values, pending)) : null, decidedBy: ctx.userId, updatedAt: at },
    );
    if (!changed.affected) {
      resolve?.({ kind: "timeout" });
      fail(409, "这个问题已经回答过或已过期");
    }
  } catch (e) {
    resolve?.({ kind: "timeout" });
    throw e;
  } finally {
    answering.delete(actionId);
  }
  resolve?.(body.skipped ? { kind: "skipped", by: ctx.userId, at } : { kind: "answered", values: values!, ...(pending.length ? { pending } : {}), by: ctx.userId, at });
  const ev = { actionId, skipped: !!body.skipped };
  emit(ctx, a!.runId, "input_answered", ev);
  const root = rootRunOf(a!.runId);
  if (root !== a!.runId) emit(ctx, root, "input_answered", ev);
  await audit(ctx, "question.answer", actionId, { actionId, title: q.title, skipped: !!body.skipped, ...(values ? { values: liveRedactor(ctx.workspaceId)(values) } : {}), ...(pending.length ? { pending } : {}) });
  return { ok: true, resumed: !!resolve };
}

/**
 * 运行在等提问卡时用户在输入框里发了消息（插话，复测 P1-2）：以前这条消息要排队、等卡片处理完才被读到，用户只能先点「跳过」。
 * 现在把这次运行（及它的子运行）里还在等的提问一并收掉：记成「在输入框里回复了」，工具结果带上这句话，模型按它继续；
 * 消息本身照常作为插话进会话。只收发起人自己的运行（插话的人就是发起人，调用方已校验）。返回收掉了几张。
 */
export async function replyToPendingQuestions(ctx: Context, runId: string, text: string): Promise<number> {
  const children = await repo(Runs).find({ where: { workspaceId: ctx.workspaceId, parentRunId: runId }, select: { id: true } });
  const runIds = [runId, ...children.map((r) => r.id)];
  const rows = await repo(Actions).find({ where: { workspaceId: ctx.workspaceId, runId: In(runIds), kind: "question", status: "awaiting_input" }, select: { id: true, runId: true } });
  let n = 0;
  for (const a of rows) {
    if (answering.has(a.id)) continue;
    answering.add(a.id);
    const at = now();
    try {
      const changed = await repo(Actions).update({ id: a.id, status: "awaiting_input" }, { status: "skipped", answer: JSON.stringify({ [REPLY_KEY]: text.slice(0, 4000) }), decidedBy: ctx.userId, updatedAt: at });
      if (!changed.affected) continue;
    } finally {
      answering.delete(a.id);
    }
    n++;
    takeWaiter<Outcome>(a.id)?.({ kind: "replied", text: text.slice(0, 4000), by: ctx.userId, at });
    const ev = { actionId: a.id, skipped: true, replied: true };
    emit(ctx, a.runId, "input_answered", ev);
    const root = rootRunOf(a.runId);
    if (root !== a.runId) emit(ctx, root, "input_answered", ev);
  }
  return n;
}
