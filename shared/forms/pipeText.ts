/**
 * 引用占位符的**纯文本**操作：认出来、去掉、换成别的文字。
 *
 * 单独成一个文件只有一个原因：`shared/form.ts` 的 `fieldNames()` 也要用 `pipeTemplate`
 * （题干当字段名时不能把 `{{a:xx}}` 原样带进 CSV 列名），而 `piping.ts` 反过来要用 form.ts 的
 * `allQuestions` / `alwaysVisitedSteps`。这一层不 import 任何东西，循环依赖就不存在了。
 *
 * 要「这道题能不能被引用」「哪些位置能插」这类需要看整份表单的判断，在 `shared/piping.ts`
 * （它把这里的东西原样 re-export，所以外面统一从 `piping.ts` import 就行）。
 */

// 只取类型：`import type` 编译后整行消失，不会把循环依赖带回来。
import type { Locale } from './form.ts';

/** id 的字符集放宽到 `[A-Za-z0-9_-]`，容得下导入进来的表单。 */
const PIPE_SOURCE = String.raw`\{\{a:([A-Za-z0-9_-]{1,64})\}\}`;

export function pipeToken(questionId: string): string {
    return `{{a:${questionId}}}`;
}

export function hasPipe(text: string | undefined): boolean {
    return !!text && new RegExp(PIPE_SOURCE).test(text);
}

/** 文字里引用了哪些题（按出现顺序去重）。 */
export function pipeRefs(text: string | undefined): string[] {
    if (!text) return [];
    const out: string[] = [];
    for (const m of text.matchAll(new RegExp(PIPE_SOURCE, 'g'))) {
        const id = m[1]!;
        if (!out.includes(id)) out.push(id);
    }
    return out;
}

/** 把占位符换成 `get` 给的文字。`get` 返回空串就留空（正常情况下不会发生，见 piping.ts 的三条件）。 */
export function resolvePipes(text: string, get: (questionId: string) => string): string {
    return text.replace(new RegExp(PIPE_SOURCE, 'g'), (_, id: string) => get(id));
}

/** 去掉占位符（纯文本用途：导出列名、给 AI 看的题目清单）。 */
export function stripPipes(text: string): string {
    return resolvePipes(text, () => '');
}

/**
 * 占位符紧挨着拉丁字母 / 数字时补一个空格。
 *
 * AI 写英文题干时常把占位符和后面的词粘在一起（`Regarding the {{a:q3}}you purchased`），
 * 替换成答案后就成了 `the Flatsyou purchased`。提示词里的例子一直是中文的，中文本来就不分词，
 * 模型照搬到英文就漏了空格 —— 提示词补了说明，这里再兜一道。
 *
 * 中日韩不受影响：相邻的是汉字 / 假名，不是 ASCII 词字符，一个字都不会动。
 */
export function padPipes(text: string): string {
    return text
        .replace(new RegExp(`([A-Za-z0-9])(${PIPE_SOURCE})`, 'g'), '$1 $2')
        .replace(new RegExp(`(${PIPE_SOURCE})([A-Za-z0-9])`, 'g'), '$1 $3');
}

/**
 * 报表里显示用的「人话模板」：`你对{{a:q_x}}最在意什么？` → `你对〔第 2 题的答案〕最在意什么？`
 * 答卷里存的是题号不是题面（统计按字段聚合），所以这里也只显示题号，不显示某个人的答案。
 *
 * 文案跟**问卷自己的语言**走，不跟管理端界面语言：它会进 CSV 表头和对外的字段名，
 * 一份英文问卷的表头里夹一句中文，拿去给客户看就很难看。
 */
const PIPE_LABEL: Record<Locale, { answer: (n: number) => string; gone: string }> = {
    'zh-CN': { answer: n => `〔第 ${n} 题的答案〕`, gone: '〔已删除的题〕' },
    'en-US': { answer: n => `[answer to Q${n}]`, gone: '[deleted question]' },
    'ja-JP': { answer: n => `〔Q${n}の回答〕`, gone: '〔削除された設問〕' },
    'ko-KR': { answer: n => `〔Q${n} 답변〕`, gone: '〔삭제된 문항〕' },
    'de-DE': { answer: n => `[Antwort auf F${n}]`, gone: '[gelöschte Frage]' },
    'fr-FR': { answer: n => `[réponse à Q${n}]`, gone: '[question supprimée]' },
    ar: { answer: n => `[الإجابة على س${n}]`, gone: '[سؤال محذوف]' }
};

export function pipeTemplate(text: string, numberOf: (questionId: string) => number | null, locale: Locale): string {
    const L = PIPE_LABEL[locale] ?? PIPE_LABEL['zh-CN'];
    return resolvePipes(text, id => {
        const n = numberOf(id);
        return n === null ? L.gone : L.answer(n);
    });
}
