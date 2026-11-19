/**
 * 把一道题的答案转成给人看的一句文字 —— 答卷详情、答案转发、题干里的引用共用这一份口径。
 *
 * 在它之前，「答案转文字」在仓库里有两处各写各的（后端的 displayAnswer、填写端的 readableFields），
 * 连接符和空值的写法都不一样。加引用（piping）时没有再写第三份，而是把差异收成参数：
 * 调用方给连接符、空值、同意条款的说法，其余逻辑只有这一份。
 */

import {
    allQuestions, detailValue, hasOptions, isEmptyAnswer, isLocale, tx,
    type Answers, type ChoiceOption, type FormDef, type Locale, type Question
} from './form.ts';

export interface AnswerTextOptions {
    /** 按哪种语言取选项文字。 */
    locale: Locale;
    /** 缺译文时回退到的语言；不给就用 locale。 */
    fallback?: Locale;
    /** 多个值之间的连接符（多选、矩阵的行）。不给按语言选：中日韩用「、」，其余用「, 」。 */
    join?: string;
    /** 没作答时返回什么。默认空字符串。 */
    empty?: string;
    /** 同意条款题的说法。不给就按 true / false 返回空字符串以外的默认。 */
    consentYes?: string;
    consentNo?: string;
    /**
     * 「其他」选项只取填写者自己填的那段话，不要「其他」两个字也不要括号。
     * **只有题干里的引用用它**：报表和导出要的是完整信息（`其他（模块E）`），
     * 塞进句子里要的是能读通的名词（`您对模块E的满意度如何？`）。
     */
    otherAsDetail?: boolean;
}

/** 中日韩的顿号和西文的逗号，直接 join(', ') 在日语问卷里会很难看。 */
function defaultJoin(locale: Locale): string {
    return locale === 'zh-CN' || locale === 'ja-JP' || locale === 'ko-KR' ? '、' : ', ';
}

/**
 * 一个选项的显示文字，带上它的追加填写，如「其他（自己做咖啡）」。
 * `otherAsDetail` 时「其他」只返回填写内容（`自己做咖啡`）—— 引用用这个，见 AnswerTextOptions。
 * 没填（老数据、或没开追加填写）就回落到选项文字本身：**绝不能返回空**，
 * 不然引用它的句子会变成「您对的满意度如何？」。
 */
export function optionText(
    q: Question & { options: ChoiceOption[] }, value: string, answers: Answers, locale: Locale, fallback: Locale,
    otherAsDetail = false
): string {
    const o = q.options.find(x => x.value === value);
    if (!o) return value;
    const text = tx(o.label, locale, fallback) || o.value;
    const d = o.allowOther ? detailValue(answers, q, o) : undefined;
    const detail = typeof d === 'string' && d.trim() ? d.trim() : '';
    if (!detail) return text;
    return otherAsDetail && o.isOther ? detail : `${text}（${detail}）`;
}

/**
 * 一道题的答案的文字形式。多选、矩阵会拼成一句；没作答返回 `empty`。
 * 矩阵拼成「行：列；行：列」，中间的分号固定（它是行与行之间的分隔，不随 join 变）。
 */
export function answerText(q: Question, answers: Answers, o: AnswerTextOptions): string {
    const locale = o.locale;
    const fallback = o.fallback ?? o.locale;
    const empty = o.empty ?? '';
    const join = o.join ?? defaultJoin(locale);
    const L = (t: Parameters<typeof tx>[0]) => tx(t, locale, fallback);
    const v = answers[q.key];

    if (q.type === 'consent') {
        if (v === true) return o.consentYes ?? '';
        return o.consentNo ?? empty;
    }
    if (isEmptyAnswer(v)) return empty;

    if (hasOptions(q)) {
        const arr = Array.isArray(v) ? v : [String(v)];
        return arr.map(x => optionText(q, String(x), answers, locale, fallback, o.otherAsDetail)).join(join);
    }
    if (q.type === 'matrix' && typeof v === 'object' && !Array.isArray(v)) {
        const m = v as Record<string, string>;
        return q.rows
            .filter(r => m[r.value])
            .map(r => {
                const col = q.columns.find(c => c.value === m[r.value]);
                return `${L(r.label) || r.value}：${col ? L(col.label) || col.value : m[r.value]}`;
            })
            .join('；');
    }
    return String(v);
}

// ── 导出 / 答卷详情：按「那个人当时看到的」来翻 ──────────────────────────

/**
 * 「这份答卷填写时看到的那道题」的查表。按版本建一次，之后每行每列都是一次 Map 取值 ——
 * 导出是按行×列走的，不能每个单元格都遍历一遍整份表单。
 *
 * `byVersion` 是版本号 → 当时那一版的定义。查不到那一版（预览数据、老得已经没有记录的答卷）
 * 就原样返回传进来的题，也就是回落到当前版本。
 */
export function asFilledLookup(byVersion: Map<number, FormDef>): (version: number, q: Question) => Question {
    const cache = new Map<number, Map<string, Question>>();
    return (version, q) => {
        let m = cache.get(version);
        if (!m) {
            m = new Map();
            const def = byVersion.get(version);
            // 先放 key 再放 id：同一道题两个键都指向它，id 对得上时优先用 id（改过字段名也不会错配）。
            if (def) for (const { q: x } of allQuestions(def)) { m.set(`k:${x.key}`, x); m.set(`i:${x.id}`, x); }
            cache.set(version, m);
        }
        return m.get(`i:${q.id}`) ?? m.get(`k:${q.key}`) ?? q;
    };
}

/** 一份答卷填写时用的语言；没记下来（老数据）就用表单的默认语言。 */
export function filledLocale(locale: string | null | undefined, fallback: Locale): Locale {
    return isLocale(locale) ? locale : fallback;
}

/**
 * CSV 单元格里的答案文字。
 *
 * 以前这里导的是**原始值**（`option_4`、`row_1=1`）。CSV 是这个产品里唯一一条「只带数据、不带码表」
 * 的导出路 —— 分析页、答卷详情、AI 报告、表单导出都带着选项的 value→label 对照，只有它不带，
 * 于是拿到的是一张没有字典的密文表。现在翻成文字。
 *
 * `q` 必须是**这份答卷填写时**那一版的题（见 `asFilledLookup`），`locale` 是填写者当时用的语言：
 * 选项后来改名或被删掉，导出的仍是那个人当时看到的说法；查不到才回落到原始值（不能导成空，那是丢数据）。
 *
 * 两处故意不翻：同意条款仍是 `true` / `false`（布尔值，不分语言，机器也好读）；多值之间固定用
 * `; ` 分隔（不跟语言走的顿号，Excel 里好拆列）。
 */
export function exportCell(q: Question, a: Answers, locale: Locale, fallback: Locale): string {
    const v = a[q.key];
    if (q.type === 'consent') return v === true ? 'true' : 'false';
    if (isEmptyAnswer(v)) return '';
    return answerText(q, a, { locale, fallback, join: '; ', empty: '' });
}
