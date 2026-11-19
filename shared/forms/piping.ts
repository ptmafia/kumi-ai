/**
 * 引用前面题的答案（answer piping）—— 编辑器插入、填写端渲染、发布前校验共用这一份。
 *
 * 写法是 `{{a:题目id}}`，直接存在 LText 的字符串里，所以表单的存储格式没有变化。
 * **绑 id 不绑题号、也不绑字段名**：改题干、改字段名、调顺序都不会把引用弄断
 * （SurveyMonkey 绑的是题号，所以它的帮助文档得写一句「设计完再加引用」）。
 *
 * 来源题要同时满足三条才允许被引用，见 `pipeSourceProblem`：必填、自己没有显示条件、
 * 所在步骤必经。三条凑齐才能保证「显示引用它的那道题时，它一定已经答过了」——
 * 只靠「必填」是不够的：必填只管「显示出来时必须答」，不管「会不会显示」。
 */

import {
    allQuestions, alwaysVisitedSteps, carryMayBeEmpty, stepDominates, collectTexts, hasOptions, isMultiChoice, ptx, tx,
    type FormDef, type Locale, type LText, type Question, type QuestionType
} from './form.ts';
import { pipeRefs, pipeTemplate, resolvePipes } from './pipeText.ts';

// 占位符的纯文本操作住在 pipeText.ts（form.ts 也要用，分开才没有循环依赖）。
// 外面统一从这里 import，不用关心它在哪一层。
export { hasPipe, padPipes, pipeRefs, pipeTemplate, pipeToken, resolvePipes, stripPipes } from './pipeText.ts';

/** 一段多语言文字里引用了哪些题（各语言合起来算）。 */
export function pipeRefsOf(text: LText | undefined): string[] {
    const out: string[] = [];
    for (const s of Object.values(text ?? {})) {
        for (const id of pipeRefs(s)) if (!out.includes(id)) out.push(id);
    }
    return out;
}

// ── 哪些题能当来源 ─────────────────────────────────────────────────────

/** 能被引用的题型：答案是一句话读得通的。多选、矩阵、同意条款不在内。 */
const SOURCE_TYPES: readonly QuestionType[] = [
    'single', 'dropdown', 'image', 'text', 'textarea', 'email', 'phone', 'number', 'date', 'nps', 'rating', 'scale'
];

export type PipeSourceProblem =
    /** 题目不存在（被删了） */
    | 'missing'
    /** 不在前面的步骤里（同一步、或排在后面）：同一步的题离开本步前还没提交 */
    | 'not_earlier'
    /** 题型不支持：多选、矩阵、同意条款 */
    | 'type'
    /** 有「其他」选项，但没开追加填写、或者允许不填：选了它的人没有可替换进句子的文字 */
    | 'other_blank'
    /** 不是必填：可以跳过不答 */
    | 'optional'
    /** 自己带显示条件：条件不满足时整道题不显示、不校验、答案不提交 */
    | 'conditional'
    /** 选项继承来的，而且有可能一项都继承不到（来源题带互斥选项）：那样它整道不显示 */
    | 'carry_empty'
    /** 所在步骤不是必经的：有跳转规则能绕过它 */
    | 'skippable';

/**
 * 这道题的「其他」选项没东西可替换进句子里吗？
 *
 * 「其他」本身不该让一道题失去资格 —— 几乎每道选择题都有它，那样引用基本没法用。
 * 选了「其他」的人会自己填一个词，那个词就是个名词，替换进去完全通顺（见 `otherAsDetail`）。
 * 但前提是**他真的填了**：所以「其他」必须开着追加填写、而且不能允许不填。
 * 没有「其他」选项的题不受这条管（选项个个都是具体的名词，本来就最适合当来源）。
 */
function otherBlank(q: Question): boolean {
    if (!hasOptions(q)) return false;
    return q.options.some(o => o.isOther && !(o.allowOther && !o.detailOptional));
}

export interface PipeSourceContext {
    /** 必经的步骤 id；不给就现算。 */
    always?: Set<string>;
}

/**
 * 这道题能不能被「第 targetStepIndex 步」里的文字引用；null = 可以。
 * 结束页引用时 targetStepIndex 传 Infinity（所有步骤都在它前面）。
 */
export function pipeSourceProblem(
    form: FormDef, sourceId: string, targetStepIndex: number, ctx: PipeSourceContext = {}
): PipeSourceProblem | null {
    const found = allQuestions(form).find(x => x.q.id === sourceId);
    if (!found) return 'missing';
    const { q, stepIndex } = found;
    if (stepIndex >= targetStepIndex) return 'not_earlier';
    if (!SOURCE_TYPES.includes(q.type) || isMultiChoice(q)) return 'type';
    if (otherBlank(q)) return 'other_blank';
    if (!q.required) return 'optional';
    if (q.showIf?.conditions?.length) return 'conditional';
    // 继承选项的题不带 showIf，光看上面那一条会以为它一定显示 —— 但它可能一个选项都继承不到，
    // 那时 `isShown` 会把它整道藏掉，引用就渲染成残句（「在里，您通常穿哪些鞋？」）。
    if (carryMayBeEmpty(form, q)) return 'carry_empty';
    // 先走快的那条：这一步人人必经，那它一定也支配目标步。
    const always = ctx.always ?? alwaysVisitedSteps(form);
    if (always.has(form.steps[stepIndex]!.id)) return null;
    // 不是人人必经，也未必有问题：只要「能看到用它的那道题的人」都经过了它就行（stepDominates）。
    // 结束页里的引用没有「目标步」可言，只能要求人人必经。
    if (targetStepIndex === Infinity || !stepDominates(form, stepIndex, targetStepIndex)) return 'skippable';
    return null;
}

/** 编辑器的 `@` 下拉：前面步骤的题，按顺序，连同不能引用的原因（置灰并说明，而不是藏起来）。 */
export function pipeSources(form: FormDef, targetStepIndex: number): Array<{ q: Question; stepIndex: number; problem: PipeSourceProblem | null }> {
    const always = alwaysVisitedSteps(form);
    return allQuestions(form)
        .filter(x => x.stepIndex < targetStepIndex)
        .map(({ q, stepIndex }) => ({ q, stepIndex, problem: pipeSourceProblem(form, q.id, targetStepIndex, { always }) }));
}

// ── 哪些位置能插 ──────────────────────────────────────────────────────

/**
 * 这个位置（collectTexts 的 path）能不能放引用。
 *
 * 取舍标准只有一条：**这段文字会不会出现在统计 / 导出 / AI 报告里**。
 * 会出现的要额外做一次「人话模板」处理，那是增量成本 —— 所以选项文字、矩阵行列标签都不开放
 * （矩阵列标签还会干扰计分：isNonScored 是拿列标签的文字去匹配「不知道 / N/A」的）。
 * 题干是例外：它也进报表，但它就是这个功能本身。
 * 表单标题和开始页在所有题之前，引用必然落空，也不开放。
 */
export function pipeSlotAllowed(path: string): boolean {
    if (path === 'title' || path === 'description' || path.startsWith('welcome.')) return false;
    if (/^steps\.\d+\.items\.\d+\.options\.\d+\.label$/.test(path)) return false;
    // i18n-ignore：按程序生成的文字位置路径判断（结构：没命中就当作可以放引用）
    if (/^steps\.\d+\.items\.\d+\.(rows|columns)\.\d+\.label$/.test(path)) return false;
    return true;
}

/**
 * 这个位置的引用落空时，**有没有「跳过」这个出口**？
 *
 * 题目和说明块自己的文字：有 —— `isShown` 会把这个 item 整个跳过，填写者看不到残句
 * （`shared/form.ts` 的 `isShown`）。所以这类位置的 `carry_empty` 不必拦着不让发布。
 * 步骤标题 / 步骤说明 / 结束页：没有 —— 整步或整个结束页不可能因为一句话里的引用就不显示，
 * 落空就是实打实的残句，只能在发布前拦下。
 */
export function pipeSlotSkippable(path: string): boolean {
    return /^steps\.\d+\.items\.\d+\./.test(path);
}

/** 这个位置的文字显示时，前面哪些步骤已经答过了。结束页是 Infinity。 */
function slotStepIndex(path: string): number {
    const m = /^steps\.(\d+)\./.exec(path);
    return m ? Number(m[1]) : Infinity;
}

export interface PipeUsage {
    /** collectTexts 的 path */
    path: string;
    /** 被引用的题 id */
    sourceId: string;
    /** 这段文字所在的步骤（结束页为 Infinity） */
    targetStepIndex: number;
    /** 位置本身允许不允许放引用 */
    slotAllowed: boolean;
    /** 来源题的问题；null = 这条引用是好的 */
    problem: PipeSourceProblem | null;
}

/** 整份表单里所有的引用，连同各自的问题。发布前校验和编辑器提示都用它。 */
export function pipeUsages(form: FormDef): PipeUsage[] {
    const always = alwaysVisitedSteps(form);
    const out: PipeUsage[] = [];
    for (const { path, text } of collectTexts(form)) {
        const targetStepIndex = slotStepIndex(path);
        const slotAllowed = pipeSlotAllowed(path);
        for (const sourceId of pipeRefsOf(text)) {
            out.push({ path, sourceId, targetStepIndex, slotAllowed, problem: pipeSourceProblem(form, sourceId, targetStepIndex, { always }) });
        }
    }
    return out;
}

/** 某道题的题干 / 描述引用了别的题时，那几道题的 id（删除来源题前提示用）。 */
export function pipeRefsOfQuestion(q: Question): string[] {
    const out = pipeRefsOf(q.title);
    for (const id of pipeRefsOf(q.description)) if (!out.includes(id)) out.push(id);
    return out;
}

/** 哪些题正在被别的文字引用（编辑器里给来源题加个标记，删之前就知道有人依赖它）。 */
export function pipedSourceIds(form: FormDef): Set<string> {
    return new Set(pipeUsages(form).map(u => u.sourceId));
}

// ── 给管理端看的题干 ──────────────────────────────────────────────────

/** 题目在整份表单里的序号（跨步骤连续，从 1 开始）。按表单缓存，报表一次要算几十遍。 */
const numberCache = new WeakMap<FormDef, Map<string, number>>();

export function questionNumbers(form: FormDef): Map<string, number> {
    let m = numberCache.get(form);
    if (!m) {
        m = new Map(allQuestions(form).map((x, i) => [x.q.id, i + 1]));
        numberCache.set(form, m);
    }
    return m;
}

/** 把一段已经取好语言的文字里的引用换成「〔第 2 题的答案〕」（文案跟问卷的默认语言走）。 */
export function pipeNumbered(form: FormDef, text: string): string {
    return pipeTemplate(text, id => questionNumbers(form).get(id) ?? null, form.defaultLocale);
}

/**
 * 一道题在**管理端**显示的名字：默认语言、去掉链接写法、引用显示成题号。
 *
 * 凡是把题干显示给「看报表 / 配表单的人」的地方都要走它 —— 直接 `ptx(q.title, …)` 会把
 * `{{a:q2}}` 原文漏到界面上（筛选器、发布差异、发布前的问题列表都踩过这个）。
 * 填写端不要用它：那边要换成填写者自己的答案，用 `txPiped`。
 *
 * 题干为空时返回空串，兜底文字由调用方自己定（有的回落字段名，有的写「未命名」）。
 */
export function questionLabel(form: FormDef, q: Question): string {
    return pipeNumbered(form, ptx(q.title, form.defaultLocale, form.defaultLocale));
}

/** 取某语言的文字并把引用换成答案（填写端）。 */
export function txPiped(text: LText | undefined, locale: Locale, fallback: Locale, get: (questionId: string) => string): string {
    return resolvePipes(tx(text, locale, fallback), get);
}
