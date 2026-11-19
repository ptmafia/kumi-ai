/**
 * 选项继承（carry forward）的**准入判定** —— 编辑器的来源下拉、发布前校验共用这一份。
 *
 * 「怎么解析出选项」在 `shared/form.ts`（`carryOf` / `effectiveOptions` / `resolvedQuestion`）：
 * 那几个填写端和后端校验都要用，住在 form.ts 才不用多一层依赖。这里只管「哪些题能当来源」，
 * 因为它要看整份表单的步骤图。
 *
 * 和答案引用（`shared/piping.ts`）是同一套四条准入 —— 必填、自己没有显示条件、所在步骤必经、
 * 在前面的步骤里。另外两条**故意不一样**：
 *
 * - **题型是反的**：引用的来源不能是多选（答案拼不成一句话），继承的来源**必须**是多选
 *   （单选只传得过来一项，继承题就只剩一个选项，没有意义）。两个功能正好互补，
 *   拼起来覆盖「多选的答案怎么往后传」：多选 → 继承成单选 → 单选再被题干引用。
 * - **`other_blank` 这条不要**：引用那条规则是为了「替换进一句话里得有个名词」，
 *   而继承出来的「其他」是作为**一个选项**展示的，写着「其他」读起来完全正常。
 *   照搬 `pipeSourceProblem` 会把任何一道带普通「其他」选项的多选题都判成不合格 ——
 *   而那正是最典型的来源题。
 *
 * **不需要成环检测**：来源必须在**前面的步骤**里，步号严格递增，环构造不出来。
 */

import {
    allQuestions, alwaysVisitedSteps, carryOf, findQuestion, isMultiChoice, stepDominates,
    type Answers, type FormDef, type Question
} from './form.ts';

export type CarrySourceProblem =
    /** 题目不存在（被删了） */
    | 'missing'
    /** 不在前面的步骤里（同一步、或排在后面）：同一步的题离开本步前还没提交 */
    | 'not_earlier'
    /** 题型不对：只有能选多项的题才有「他选中的那几项」 */
    | 'type'
    /** 不是必填：可以跳过不答 */
    | 'optional'
    /** 自己带显示条件：条件不满足时整道题不显示、不校验、答案不提交 */
    | 'conditional'
    /** 所在步骤不是必经的：有跳转规则能绕过它 */
    | 'skippable';

export interface CarrySourceContext {
    /** 必经的步骤 id；不给就现算。 */
    always?: Set<string>;
}

/** 能当继承来源的题：能选多项的选择题（多选、图片多选）。 */
export function canBeCarrySource(q: Question): boolean {
    return isMultiChoice(q);
}

/**
 * 这道题能不能被「第 targetStepIndex 步」里的题继承；null = 可以。
 *
 * 来源题自己也可以是继承题（多选继承多选），不用特殊处理：它要是解析不出选项，
 * 继承它的那道题同样解析不出，`isShown` 会把两道一起藏掉，不会留下半截状态。
 */
export function carrySourceProblem(
    form: FormDef, sourceId: string, targetStepIndex: number, ctx: CarrySourceContext = {}
): CarrySourceProblem | null {
    const found = allQuestions(form).find(x => x.q.id === sourceId);
    if (!found) return 'missing';
    const { q, stepIndex } = found;
    if (stepIndex >= targetStepIndex) return 'not_earlier';
    if (!canBeCarrySource(q)) return 'type';
    if (!q.required) return 'optional';
    if (q.showIf?.conditions?.length) return 'conditional';
    // 先走快的那条：这一步人人必经，那它一定也支配目标步。
    const always = ctx.always ?? alwaysVisitedSteps(form);
    if (always.has(form.steps[stepIndex]!.id)) return null;
    // 不是人人必经，也未必有问题：只要「能看到用它的那道题的人」都经过了它就行（stepDominates）。
    // 结束页里的引用没有「目标步」可言，只能要求人人必经。
    if (targetStepIndex === Infinity || !stepDominates(form, stepIndex, targetStepIndex)) return 'skippable';
    return null;
}

/** 编辑器的来源下拉：前面步骤的题，按顺序，连同不能用的原因（置灰并说明，而不是藏起来）。 */
export function carrySources(
    form: FormDef, targetStepIndex: number
): Array<{ q: Question; stepIndex: number; problem: CarrySourceProblem | null }> {
    const always = alwaysVisitedSteps(form);
    return allQuestions(form)
        .filter(x => x.stepIndex < targetStepIndex)
        .map(({ q, stepIndex }) => ({ q, stepIndex, problem: carrySourceProblem(form, q.id, targetStepIndex, { always }) }));
}

export interface CarryUsage {
    /** 继承选项的那道题 */
    q: Question;
    stepIndex: number;
    /** 来源题 id */
    sourceId: string;
    /** 来源题的问题；null = 这条继承是好的 */
    problem: CarrySourceProblem | null;
}

/** 整份表单里所有的继承，连同各自的问题。发布前校验和编辑器提示都用它。 */
export function carryUsages(form: FormDef): CarryUsage[] {
    const always = alwaysVisitedSteps(form);
    const out: CarryUsage[] = [];
    for (const { q, stepIndex } of allQuestions(form)) {
        const from = carryOf(q);
        if (!from) continue;
        out.push({ q, stepIndex, sourceId: from.questionId, problem: carrySourceProblem(form, from.questionId, stepIndex, { always }) });
    }
    return out;
}

/** 哪些题正在被别的题继承（编辑器给来源题打个标记，删之前就知道有人依赖它）。 */
export function carriedSourceIds(form: FormDef): Set<string> {
    return new Set(carryUsages(form).map(u => u.sourceId));
}

/**
 * 继承题里，每个选项**被多少人看到过** —— 逐题统计的分母。
 *
 * 继承题和普通题的差别在这儿：不同人看到的选项不一样。拿「答过这题的人数」当分母，
 * 一个只被三分之一的人看到过的选项，占比会被压到实际的三分之一，读报表的人会以为它不受欢迎。
 * 「看到过某一项」= 他在来源题里选中了它。
 *
 * 不是继承题返回 null（调用方照旧用「答过这题的人数」）。
 */
export function carryExposure(
    form: FormDef, q: Question, rows: ReadonlyArray<{ answers: Answers }>
): Map<string, number> | null {
    const from = carryOf(q);
    if (!from) return null;
    const srcKey = findQuestion(form, from.questionId)?.key;
    if (!srcKey) return null;
    const m = new Map<string, number>();
    for (const r of rows) {
        const v = r.answers[srcKey];
        for (const x of Array.isArray(v) ? v : typeof v === 'string' && v ? [v] : []) {
            const k = String(x);
            m.set(k, (m.get(k) ?? 0) + 1);
        }
    }
    return m;
}
