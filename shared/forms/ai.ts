/**
 * AI 创建表单 —— 前后端共用的类型与组装逻辑。
 *
 * 两步：
 *   1. 问题设计：AI 按诉求给出一组候选问题（AiQuestion），用户勾选、改写。
 *   2. 生成页面：AI 只决定「页面怎么排」（PageLayout：标题、分几步、结束语），
 *      题目本身用第 1 步确认过的内容，由 buildFormFromAi 确定性地组装成 FormDef ——
 *      这样用户确认过的题目不会在第 2 步被 AI 悄悄改掉。
 */

import {
    allQuestions, createEnding, createQuestion, createStep, defaultSettings, defaultTheme, hasOptions, newId, slugify, uniqueValue,
    type Condition, type ConditionOp, type FormDef, type Locale, type LogicRule, type LText, type OptionsFrom,
    type Question, type QuestionType, type Theme
} from './form.ts';
import { padPipes, pipedSourceIds, pipeRefs, pipeToken } from './piping.ts';

/** AI 可以出的题型（图片选择、同意勾选需要额外素材或法务文本，不让 AI 出）。 */
export const AI_QUESTION_TYPES = [
    'single', 'multiple', 'dropdown', 'nps', 'rating', 'scale', 'matrix',
    'text', 'textarea', 'email', 'phone', 'number', 'date'
] as const satisfies readonly QuestionType[];
export type AiQuestionType = (typeof AI_QUESTION_TYPES)[number];

export function isAiQuestionType(v: unknown): v is AiQuestionType {
    return typeof v === 'string' && (AI_QUESTION_TYPES as readonly string[]).includes(v);
}

export interface AiQuestion {
    id: string;
    type: AiQuestionType;
    title: string;
    description?: string;
    /** single / multiple / dropdown 的选项；matrix 的列（不给就用 5 级满意度）。 */
    options?: string[];
    /** matrix 的行（要评价的各个方面）。 */
    rows?: string[];
    /** scale / nps 两端的说明。 */
    lowLabel?: string;
    highLabel?: string;
    required: boolean;
    /**
     * 这道题只问满足条件的人（落地成 `showIf`）。条件只能指向排在它前面的题。
     *
     * 「首次购买的原因」只问新客、「复购的原因」只问老客 —— 两道题放同一步，各挂一个 askWhen。
     * 一期只支持单条件：真实需求里题级条件基本都是单条件，多条件的那种（「女性**且**买女士鞋履」）
     * 通常是整段跳过，走 `AiJump` 而不是这里。
     */
    askWhen?: AskWhen;
    /**
     * 选项继承：这道题的选项 = 填写者在**那道多选题**里选中的那几项（来源题的 id）。
     * 「主要在哪些场景穿？（多选）」→「这些场景里最主要的是哪个？」——
     * 后一道不要把前一道的选项再抄一遍，写这个字段就行。
     */
    optionsFrom?: string;
    /**
     * 多选题最少 / 最多能选几个（「Pick up to 3」「至少选 2 个」）。不设 = 不限。
     *
     * 1.20.2 之前这一步传不了它，而用户贴进来的问卷十有八九写着「Pick up to N」——
     * AI 没有字段可写，就在 clarify 里告诉用户「多选题暂不支持设置最大可选数量」，
     * 那是**错的**（编辑器里一直能设）。能力得在这一步就说明，否则它只能猜。
     */
    minSelect?: number;
    maxSelect?: number;
    /** 选项随机排序（「其他」「以上都不是」这类固定项仍然压在最后，不参与随机）。 */
    randomize?: boolean;
    /** 为什么问这一题：这题的答案能帮用户判断什么。 */
    purpose: string;
    /** 用户是否保留这一题。 */
    selected: boolean;
}

/**
 * 步级跳转：满足条件时，从某一步直接跳到后面的某一步 / 结束页（中间整段跳过）。
 *
 * 「女性且购买女士鞋履的用户跳至画像板块」就是这种 —— 它和 `askWhen`（题级显示条件）
 * 是两回事：askWhen 管「这道题给谁看」，jump 管「这个人接下来去哪」。
 *
 * **一律用题目 id 指步**，不写「第 N 步」：步数后面还会变（例如为了让来源题排到前面而多切一刀）。
 */
/**
 * 一条条件。**选项用序号认，不用文字认。**
 *
 * 上平台实测踩的坑：条件里存的是选项文字，而第 ② 步把那个选项润色成了别的说法，
 * 条件就指向了一个不存在的选项，发布直接被拦。文字是会变的，序号不会 ——
 * 所以 AI 两样都给：`optionIndex`（这道题的第几个选项，从 0 数）和 `value`（那一项的原文）。
 * 落地时（`buildFormFromAi` 的 `optValue`）**先按原文对，对不上再按序号取** ——
 * 两道保险各管一头：原文能对上说明选项没被改动，序号则能扛住改措辞。
 */
export interface AskWhen {
    questionId: string;
    op: ConditionOp;
    /** 选择题：这道题的第几个选项（从 0 数）。数值 / 文本题不用给。 */
    optionIndex?: number;
    /** 选项原文；数值 / 文本 / 日期题的条件写值本身。 */
    value?: string | number;
}

export interface AiJump {
    /** 从哪一步出发：这一步里任意一道题的 id。 */
    fromQuestionId: string;
    match?: 'all' | 'any';
    conditions: AskWhen[];
    /** 跳到哪一步：目标步里任意一道题的 id。不给（或给不出来）就跳到结束页。 */
    toQuestionId?: string;
}

/**
 * 骨架：题目之间的关系定完之后，**哪几道题一屏**、以及**谁跳到哪**。
 *
 * 这两件事看着像排版，其实是关系问题（继承和引用的来源必须在更前面的步），
 * 所以和题目一起在第 ① 步产出，不等到第 ② 步 —— 详见 docs/design-ai-create-pipeline.md。
 */
export interface AiPlan {
    /** 每一步装哪几道题，按顺序。标题不在这里，那是第 ② 步的事。 */
    steps: Array<{ questionIds: string[] }>;
    jumps?: AiJump[];
}

/**
 * 第 ② 步产出的**文字**：表单标题、每一步的标题、结束页，以及打磨后的题干与选项。
 *
 * `steps` 按骨架的步序一一对应（只有文字，没有 questionIds）；`questions` 按题目 id 对应。
 * 选项可以润色措辞，但**个数和顺序必须保持原样** —— 条件按**序号**认选项（见 `AskWhen.optionIndex`），
 * 个数或顺序一变，序号就指错了。`applyCopy` 按个数对齐，对不上就整个不采纳。
 */
export interface PageCopy {
    title: string;
    description?: string;
    steps: Array<{ title: string; description?: string }>;
    questions?: Array<{ id: string; title?: string; description?: string; options?: string[] }>;
    ending: { title: string; message: string };
}

/** 骨架 + 文字合并后的编排，`buildFormFromAi` 吃的就是它。 */
export interface PageLayout {
    title: string;
    description?: string;
    steps: Array<{ title: string; description?: string; questionIds: string[] }>;
    ending: { title: string; message: string };
    jumps?: AiJump[];
}

/** AI 编排最多分几步（问卷带分支时步数会多；超出的题并到最后一步）。 */
export const MAX_LAYOUT_STEPS = 30;

/** 用户随诉求附上的文件：文档是浏览器里提取的文字，图片是缩小后的 JPEG data URL。 */
export interface AiAttachment {
    name: string;
    kind: 'document' | 'image';
    text?: string;
    dataUrl?: string;
}

export interface AiChatTurn {
    role: 'user' | 'assistant';
    content: string;
}

/** 从设计规范里取出、能套到表单上的样式。 */
export interface StyleChoice {
    /** 设计规范的资产 id；null = Ptengine 默认样式。 */
    specId: string | null;
    name: string;
    accent: string;
    background?: string;
    foreground?: string;
    fontFamily?: string;
    radius: Theme['radius'];
}

export function defaultStyle(name: string): StyleChoice {
    const t = defaultTheme();
    return { specId: null, name, accent: t.accent, radius: t.radius };
}

/** 设计规范资产（kind = design_spec）的内容结构，见 apps/x 的 DesignSpecContent。 */
export interface DesignSpecContent {
    brandName?: string;
    colors?: Array<{ name?: string; hex?: string; usage?: string; percentage?: number }>;
    fonts?: Array<{ role?: string; family?: string; note?: string }>;
}

const HEX = /^#[0-9a-f]{6}$/i;

function normHex(v: string | undefined): string | null {
    if (!v) return null;
    let h = v.trim();
    if (/^#[0-9a-f]{3}$/i.test(h)) h = '#' + [...h.slice(1)].map(c => c + c).join('');
    return HEX.test(h) ? h.toUpperCase() : null;
}

function luminance(hex: string): number {
    const n = parseInt(hex.slice(1), 16);
    const lin = (c: number) => { const x = c / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; };
    return 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
}

function saturation(hex: string): number {
    const n = parseInt(hex.slice(1), 16);
    const r = ((n >> 16) & 255) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    return max === 0 ? 0 : (max - min) / max;
}

/**
 * 设计规范 → 表单样式。按颜色的名称与用途说明找角色：
 *   强调色 = 写着主色 / CTA / 按钮 / アクセント 的那个；找不到就取最鲜艳的。
 *   背景 = 写着背景 / ベース 且足够浅的；文字色 = 写着文字 / 本文 且足够深的。
 *   字体 = 正文 / 本文 那条；没有就取第一条。
 */
export function styleFromSpec(specId: string, name: string, c: DesignSpecContent): StyleChoice {
    const colors = (c.colors ?? [])
        .map(x => ({ hex: normHex(x.hex), text: `${x.name ?? ''} ${x.usage ?? ''}`.toLowerCase() }))
        .filter((x): x is { hex: string; text: string } => !!x.hex);
    const find = (re: RegExp, ok: (h: string) => boolean = () => true) => colors.find(x => re.test(x.text) && ok(x.hex))?.hex;

    // i18n-ignore：按设计规范里颜色 / 字体的名字认用途（快路：没命中只会退回按饱和度、亮度挑，或用默认外观）——下面四条同理
    const accent =
        find(/accent|cta|button|primary|brand|主色|强调|按钮|ボタン|アクセント|メイン|キー/, h => saturation(h) > 0.25) ??
        [...colors].sort((a, b) => saturation(b.hex) - saturation(a.hex))[0]?.hex ??
        defaultTheme().accent;
    // i18n-ignore：按名字认背景色（快路：没命中就不改背景）
    const background = find(/background|base|背景|底色|ベース|地色/, h => luminance(h) > 0.75);
    // i18n-ignore：按名字认文字色（快路：没命中就不改文字色）
    const foreground = find(/text|body|font|文字|正文|本文|テキスト/, h => luminance(h) < 0.2);
    const fonts = (c.fonts ?? []).filter(f => f.family?.trim());
    // i18n-ignore：按角色认正文字体（快路：没命中就用第一种字体）
    const font = fonts.find(f => /body|正文|本文|text/i.test(`${f.role ?? ''} ${f.note ?? ''}`)) ?? fonts[0];

    return {
        specId,
        name: c.brandName?.trim() || name,
        accent,
        background: background ?? undefined,
        foreground: foreground ?? undefined,
        fontFamily: font?.family ? quoteFont(font.family) : undefined,
        radius: 'md'
    };
}

/** `Noto Sans JP` → `"Noto Sans JP"`；已经是一串字体栈就原样保留。 */
function quoteFont(family: string): string {
    const f = family.trim();
    if (f.includes(',') || /^["']/.test(f)) return f;
    return /\s/.test(f) ? `"${f.replace(/"/g, '')}"` : f;
}

export function themeFromStyle(s: StyleChoice): Theme {
    return {
        ...defaultTheme(),
        accent: normHex(s.accent) ?? defaultTheme().accent,
        radius: s.radius,
        background: normHex(s.background) ?? undefined,
        foreground: normHex(s.foreground) ?? undefined,
        fontFamily: s.fontFamily || undefined,
        styleSource: s.specId ? s.name : undefined,
        styleSpecId: s.specId ?? undefined
    };
}

// ── 组装 ─────────────────────────────────────────────────────────────

/** AI 写的每一段文字都过这里：顺手把粘在一起的占位符和英文单词分开（见 padPipes）。 */
function lt(locale: Locale, s: string | undefined): LText {
    return { [locale]: padPipes((s ?? '').trim()) };
}

/**
 * AI 给的标签 → 选项 / 矩阵行的值，和编辑器里手打选项走同一份规则（`slugify`）。
 *
 * 选项值会进 **CSV 的单元格**、显示条件和 Shopify 推送。原来一律写死 `option_1`、`option_2`，
 * 于是每一份 AI 建的问卷导出来都是一张看不懂的表（「这人选的 option_4 是哪一项？」）。
 * 中日韩标签 slugify 不出 ASCII，照旧退回 `option_n` / `row_n`。
 */
function values(labels: string[], prefix: 'o' | 'r'): Array<{ id: string; value: string; label: string }> {
    const base = prefix === 'o' ? 'option' : 'row';
    const used: string[] = [];
    return labels.map((label, i) => {
        const value = uniqueValue(used, slugify(label) || `${base}_${i + 1}`);
        used.push(value);
        return { id: newId(prefix), value, label };
    });
}

/** 「其他」的各种写法（七种语言）。中日韩和阿拉伯文字不算 \b 的单词字符，放在后一组按开头匹配。 */
// i18n-ignore：认 AI 题目里的「其他」选项（快路：没命中只是不自动设成「其他」选项，题目照常可用）
const OTHER_RE = /^(其他|其它|其他（请注明）|その他|other|others|기타|sonstige|andere|autre|autres)\b|^(其他|其它|その他|기타|أخرى|اخرى|غير ذلك)/i;

/** 一道 AiQuestion → 表单里的 Question。key 由调用方按顺序给。 */
export function toQuestion(a: AiQuestion, key: string, locale: Locale): Question {
    const q = createQuestion(a.type, key);
    q.title = lt(locale, a.title);
    q.description = a.description?.trim() ? lt(locale, a.description) : undefined;
    q.required = a.required;
    const opts = (a.options ?? []).map(s => s.trim()).filter(Boolean);
    if ((q.type === 'single' || q.type === 'multiple' || q.type === 'dropdown') && opts.length) {
        q.options = values(opts, 'o').map(o => ({ id: o.id, value: o.value, label: lt(locale, o.label) }));
        // 最后一项是「其他」这类说法：设成「其他」选项（固定在最后），并开启自由填写。
        const last = q.options[q.options.length - 1];
        if (last && OTHER_RE.test(opts[opts.length - 1]!)) Object.assign(last, { isOther: true, allowOther: true });
        // 选项随机：normalizeOptions 会把「其他」固定压在最后，所以这里不用自己排除它。
        if (a.randomize) (q as { randomize?: boolean }).randomize = true;
    }
    // 最少 / 最多选几个：只有多选题有这两个字段；夹到选项数以内由 normalizeQuestion 兜。
    if (q.type === 'multiple') {
        const n = q.options.length;
        if (a.minSelect) q.minSelect = Math.min(a.minSelect, Math.max(1, n));
        if (a.maxSelect) q.maxSelect = Math.min(a.maxSelect, Math.max(1, n));
        if (q.minSelect && q.maxSelect && q.maxSelect < q.minSelect) q.maxSelect = q.minSelect;
    }
    if (q.type === 'matrix') {
        const rows = (a.rows ?? []).map(s => s.trim()).filter(Boolean);
        if (rows.length) q.rows = values(rows, 'r').map(r => ({ id: r.id, value: r.value, label: lt(locale, r.label) }));
        // 列从左到右计分 1..n，value 用分值。
        if (opts.length >= 2) q.columns = opts.map((label, i) => ({ id: newId('c'), value: String(i + 1), label: lt(locale, label) }));
        else q.columns = q.columns.map(c => ({ ...c, label: { [locale]: c.label[locale] ?? Object.values(c.label)[0] ?? '' } }));
    }
    if ((q.type === 'nps' || q.type === 'scale')) {
        if (a.lowLabel?.trim()) q.lowLabel = lt(locale, a.lowLabel);
        else q.lowLabel = { [locale]: q.lowLabel[locale] ?? Object.values(q.lowLabel)[0] ?? '' };
        if (a.highLabel?.trim()) q.highLabel = lt(locale, a.highLabel);
        else q.highLabel = { [locale]: q.highLabel[locale] ?? Object.values(q.highLabel)[0] ?? '' };
    }
    if ('placeholder' in q && q.placeholder) q.placeholder = { [locale]: q.placeholder[locale] ?? Object.values(q.placeholder)[0] ?? '' };
    // 选项继承：选项填写时才按来源题的作答算出来，这里就不写死了（矩阵继承的是行）。
    // `fixRefs` 已经保证到这一步时来源是合法的，所以不用再判一次。
    if (a.optionsFrom && CARRY_RECEIVERS.has(q.type)) {
        (q as { optionsFrom?: OptionsFrom }).optionsFrom = { questionId: a.optionsFrom, mode: 'selected' };
        if (q.type === 'matrix') q.rows = [];
        else if (hasOptions(q)) q.options = [];
    }
    return q;
}

/** 能继承选项的接收题型；来源只能是多选（AI 出不了图片题，所以就这一种）。 */
const CARRY_RECEIVERS: ReadonlySet<QuestionType> = new Set<QuestionType>(['single', 'dropdown', 'multiple', 'matrix']);

/** 能被引用的题型（和 shared/piping.ts 的白名单一致，这里是 AI 出题阶段的那一份）。 */
const PIPEABLE: ReadonlySet<AiQuestionType> = new Set<AiQuestionType>([
    'single', 'dropdown', 'text', 'textarea', 'email', 'phone', 'number', 'date', 'nps', 'rating', 'scale'
]);

type Group = { title: string; description?: string; questionIds: string[] };

function dropPipe(text: string | undefined, id: string): string | undefined {
    return text === undefined ? undefined : text.split(pipeToken(id)).join('');
}

/**
 * AI 新建是两段式的：**出题的时候还不知道会怎么分页**，所以它写的引用（`{{a:id}}`）和选项继承
 * （`optionsFrom`）都可能指到同一步、甚至后面的题 —— 那样引用会落空、继承会是空的，发布也会被拦。
 * 提示词只是请求，这里才是保证。两者的准入条件几乎一样，切步的时机也一样，所以放在一个函数里。
 *
 * **引用**（`{{a:id}}`）：
 *   - 指到不存在 / 没选中 / 题型不支持的题 → 去掉占位符；
 *   - 指到**后面**步骤的题 → 去掉占位符（挪题目会打乱 AI 排好的顺序，不如不引用）；
 *   - 指到**同一步靠前**的题 → 在引用者前面切一刀，把它和它后面的题分成新的一步。
 *
 * **继承**（`optionsFrom`）：同样三条，但失败的降级方式不一样 —— 去掉 optionsFrom 之后这道题就
 * 一个选项都没有了（发布会被 `OPTIONS_EMPTY` 拦下），所以**把来源题的选项抄一份过来**，
 * 退回成 AI 以前的做法（一道选项写死的普通题），而不是留个空壳。
 *
 * 两者都强制来源题 `required: true`（准入条件之一，AI 常常漏掉）。
 *
 * 入参里的 AiQuestion 会被改到，所以调用方传的是副本。
 */
function fixRefs(groups: Group[], byId: Map<string, AiQuestion>): void {
    // 每切一刀就重算一遍；步数最多和题数一样多，这个上限兜住任何意外。
    for (let pass = 0; pass <= byId.size + 1; pass++) {
        const groupOf = new Map<string, number>();
        const posOf = new Map<string, number>();
        groups.forEach((g, gi) => g.questionIds.forEach((id, i) => { groupOf.set(id, gi); posOf.set(id, i); }));

        let split: { gi: number; at: number } | null = null;
        for (const g of groups) {
            for (const id of g.questionIds) {
                const q = byId.get(id);
                if (!q) continue;
                const gi = groupOf.get(id)!;

                // 显示条件：条件可以指向**前面步骤的题，或同一步里排在它上面的题**
                // （比继承和引用都宽松一档，见 shared/form.ts 的 showIf 注释），所以不用切步。
                if (q.askWhen) {
                    const src = q.askWhen.questionId;
                    const sgi = groupOf.get(src);
                    const earlier = sgi !== undefined && (sgi < gi || (sgi === gi && posOf.get(src)! < posOf.get(id)!));
                    if (!byId.get(src) || !earlier) delete q.askWhen;
                }

                // 选项继承：来源必须是**前面步骤**里的一道必选多选题。
                if (q.optionsFrom) {
                    const src = q.optionsFrom;
                    const sq = byId.get(src);
                    const sgi = groupOf.get(src);
                    const sameStepEarlier = sgi === gi && posOf.get(src)! < posOf.get(id)!;
                    if (!sq || sgi === undefined || sq.type !== 'multiple' || sgi > gi || (sgi === gi && !sameStepEarlier)) {
                        // 降级成一道写死选项的普通题：抄来源题的选项，抄不到就留题型自带的默认选项。
                        if (sq?.options?.length && !q.options?.length) q.options = [...sq.options];
                        delete q.optionsFrom;
                    } else {
                        sq.required = true;
                        if (sameStepEarlier && !split) split = { gi, at: posOf.get(id)! };
                    }
                }

                for (const src of pipeRefs(`${q.title} ${q.description ?? ''}`)) {
                    const sq = byId.get(src);
                    const sgi = groupOf.get(src);
                    const sameStepEarlier = sgi === gi && posOf.get(src)! < posOf.get(id)!;
                    if (!sq || sgi === undefined || !PIPEABLE.has(sq.type) || (sgi > gi) || (sgi === gi && !sameStepEarlier)) {
                        q.title = dropPipe(q.title, src)!;
                        q.description = dropPipe(q.description, src);
                        continue;
                    }
                    sq.required = true;
                    if (sameStepEarlier && !split) split = { gi, at: posOf.get(id)! };
                }
            }
        }
        // 被引用 / 被继承的题自己不能带显示条件（否则走另一条路的人没答过它）。
        // 两者撞上时保引用、丢显示条件：引用是题干里的一句话，丢了整句话就残；
        // 显示条件丢了只是多问一道题，而且用户在编辑器里一眼就能看出来。
        const needed = new Set<string>();
        for (const q of byId.values()) {
            if (q.optionsFrom) needed.add(q.optionsFrom);
            for (const r of pipeRefs(`${q.title} ${q.description ?? ''}`)) needed.add(r);
        }
        for (const q of byId.values()) if (q.askWhen && needed.has(q.id)) delete q.askWhen;

        if (!split) return;
        const g = groups[split.gi]!;
        // 切出来的后半步沿用同一个标题：它们本来就是同一个主题，只是不得不分页。
        groups.splice(split.gi + 1, 0, { title: g.title, questionIds: g.questionIds.splice(split.at) });
    }
}

/**
 * 确认过的题目 + 页面编排 + 样式 → 一份完整的 FormDef。
 * 编排里漏掉的题目补到最后一步，编排里多出来的 id 忽略 —— 题目以第 1 步确认的为准。
 */
/**
 * 一份**零题**的表单：一步（没有题）、一个结束页、选好的样式。
 *
 * 只给「AI 有卡点、问卷还没生成」那条路用（见 docs/design-ai-create-clarify.md）：
 * 先把壳建出来进编辑器，左边是空状态、右边接着聊，谈妥了再把问卷填进去。
 * 和 `createBlankForm()` 的区别就是**不塞那道占位单选题** —— 这里的空是真的空，
 * 画布要靠它认出「问卷还没生成」。
 */
export function blankDraft(locale: Locale, style: StyleChoice, title = ''): FormDef {
    return {
        schema: 1,
        // 标题给用户自己的说法（诉求第一行）：问卷还没生成，表单列表里只能靠它认出这是哪一份。
        title: lt(locale, title),
        defaultLocale: locale,
        locales: [locale],
        steps: [createStep(1)],
        endings: [createEnding()],
        theme: themeFromStyle(style),
        settings: defaultSettings(),
        events: []
    };
}

export function buildFormFromAi(questions: AiQuestion[], layout: PageLayout, locale: Locale, style: StyleChoice): FormDef {
    const picked = questions.filter(q => q.selected);
    // 副本：fixPipes 会改 required、去掉落空的占位符，不该影响调用方手上的那份。
    const byId = new Map(picked.map(q => [q.id, { ...q }]));
    const used = new Set<string>();
    const groups = layout.steps
        .map(s => ({ ...s, questionIds: s.questionIds.filter(id => byId.has(id) && !used.has(id) && (used.add(id), true)) }))
        .filter(s => s.questionIds.length);
    const rest = picked.filter(q => !used.has(q.id)).map(q => q.id);
    if (rest.length) {
        if (groups.length) groups[groups.length - 1]!.questionIds.push(...rest);
        else groups.push({ title: layout.title, questionIds: rest });
    }

    fixRefs(groups, byId);

    let n = 0;
    const steps = groups.map((g, i) => {
        const step = createStep(i + 1);
        step.title = lt(locale, g.title);
        if (g.description?.trim()) step.description = lt(locale, g.description);
        // 题目 id 沿用 AI 起的（如 trips_per_year_a）：编排里的分支说明按这个 id 指题，之后交给编辑器 AI 设显示条件时才对得上。
        step.items = g.questionIds.map(id => ({ ...toQuestion(byId.get(id)!, `q${++n}`, locale), id }));
        return step;
    });
    if (!steps.length) steps.push({ ...createStep(1), title: lt(locale, layout.title) });

    const ending = createEnding();
    if (layout.ending.title) ending.title = lt(locale, layout.ending.title);
    if (layout.ending.message) ending.message = lt(locale, layout.ending.message);

    // askWhen → showIf：第 ① 步就定好的「这题给谁看」，这里是确定性翻译，不经过 AI。
    const stepOf = new Map<string, number>();
    const byQid = new Map<string, Question>();
    steps.forEach((st, i) => st.items.forEach(it => {
        stepOf.set(it.id, i);
        if (it.kind === 'question') byQid.set(it.id, it);
    }));

    /**
     * AI 写条件时给的是**选项文字**（它只见过文字），而选项值是 `toQuestion` 按标签生成的 slug ——
     * 直接存文字的话条件永远匹配不上，发布前检查会报「显示条件已失效」。这里按文字找回选项值。
     *
     * 匹配放宽了三档，因为上平台实测发现它**经常对不上一个字**：条件写「首次购买」，
     * 而它给那道题写的选项是「是，第一次购买」。一字不差地要求模型复述选项，实际做不到。
     *   1. 选项值或选项文字完全相同
     *   2. 去掉空白和标点、转小写之后相同
     *   3. 一方包含另一方（「第一次购买」⊂「是，第一次购买」）
     * 还是对不上就原样留着 —— **故意不丢掉这条条件**：留着会被发布前检查拦下，
     * 编辑器里显示成「选项已不存在，请重新选择」，用户两下就能改好；
     * 悄悄丢掉的话分支就没了，而且没人知道，那更糟。
     * 数值题、文本题的条件本来就不走选项，原样返回即可。
     */
    const norm = (v: string) => v.normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');
    const optValue = (c: AskWhen): string | number | undefined => {
        const q = byQid.get(c.questionId);
        if (!q || !hasOptions(q)) return c.value;
        const label = (o: { label: LText }) => o.label[locale] ?? '';
        const text = c.value === undefined ? '' : String(c.value);

        // ① 原文对得上 → 选项没被改动过，这是最强的信号
        if (text) {
            const exact = q.options.find(o => o.value === text || label(o) === text);
            if (exact) return exact.value;
        }
        // ② 对不上多半是第 ② 步润色过措辞 → 按序号取，序号不会随文字变
        const byIndex = c.optionIndex === undefined ? undefined : q.options[c.optionIndex];
        if (byIndex) return byIndex.value;
        // ③ 两样都没给准：去掉空白标点再试，最后试互相包含
        const t = norm(text);
        if (!t) return c.value;
        const loose = q.options.find(o => norm(label(o)) === t)
            ?? q.options.find(o => { const l = norm(label(o)); return l.includes(t) || t.includes(l); });
        return loose ? loose.value : c.value;
    };
    for (const st of steps) {
        for (const it of st.items) {
            const a = byId.get(it.id)?.askWhen;
            if (it.kind === 'question' && a) {
                it.showIf = { match: 'all', conditions: [{ questionId: a.questionId, op: a.op, value: optValue(a) } as Condition] };
            }
        }
    }
    // jumps → 步级跳转。只认往后跳：往回跳会绕圈，发布校验本来就禁。
    for (const j of layout.jumps ?? []) {
        const from = stepOf.get(j.fromQuestionId);
        if (from === undefined) continue;
        const to = j.toQuestionId === undefined ? undefined : stepOf.get(j.toQuestionId);
        const goTo = to !== undefined && to > from ? steps[to]!.id : ending.id;
        const conditions = j.conditions.map(c => ({ questionId: c.questionId, op: c.op, value: optValue(c) } as Condition));
        const rule: LogicRule = { id: newId('r'), match: j.match ?? 'all', conditions, goTo };
        steps[from]!.logic = [...(steps[from]!.logic ?? []), rule];
    }

    const def: FormDef = {
        schema: 1,
        title: lt(locale, layout.title),
        // 表单说明不让 AI 写：用户在编辑器第 1 步里自己加（AI 写的开头说明常和步骤标题重复，编辑器里也不显眼）。
        defaultLocale: locale,
        locales: [locale],
        steps,
        endings: [ending],
        theme: themeFromStyle(style),
        settings: defaultSettings(),
        events: []
    };
    fixPipedOther(def);
    return def;
}

/**
 * 被引用的题里的「其他」必须让人填内容 —— 引用时放的就是他填的那个词（见 `otherAsDetail`），
 * 不填就没东西可替换。和 `fixPipes` 里强制 `required` 是同一类兜底：提示词只是请求，这里才是保证。
 *
 * 要等表单建好了才能做：`isOther` / `allowOther` 是 `toQuestion` 按选项文字认出来的，出题那一步还没有。
 */
function fixPipedOther(def: FormDef): void {
    const sources = pipedSourceIds(def);
    if (!sources.size) return;
    for (const { q } of allQuestions(def)) {
        if (!sources.has(q.id) || !hasOptions(q)) continue;
        for (const o of q.options) if (o.isOther) { o.allowOther = true; delete o.detailOptional; }
    }
}

/** 清洗 AI 返回的题目：丢掉题型不认识、没有题目文字的；补 id 与默认值。 */
/** AI 写的题级显示条件。op 不认识、questionId 不是字符串，一律当没写。 */
function sanitizeAskWhen(raw: unknown): AskWhen | undefined {
    if (!raw || typeof raw !== 'object') return undefined;
    const a = raw as Record<string, unknown>;
    if (typeof a.questionId !== 'string' || !a.questionId.trim()) return undefined;
    if (typeof a.op !== 'string' || !OPS.has(a.op)) return undefined;
    const value = typeof a.value === 'string' || typeof a.value === 'number' ? a.value : undefined;
    return { questionId: a.questionId.trim().slice(0, 40), op: a.op as ConditionOp, optionIndex: optionIndexOf(a.optionIndex), value };
}

/**
 * 被丢掉的那道题：是哪一道、AI 写的题型是什么、为什么丢。
 *
 * 丢题本身是对的（题型不认识、没有题干的题放进表单只会更糟），**但丢得无声无息不对** ——
 * 一份 17 道题的问卷里有 5 道是图片题，以前的表现是生成出来只剩 12 道、没有任何提示；
 * 碰上整份都是图片题，表现是一句「AI 返回的问题格式不对」，而那句话既不对也没法照着做。
 * 所以清洗时把丢掉的原因收集出来，由调用方决定是写进报错还是写进给用户的回复。
 */
export type QuestionDropReason = 'bad_shape' | 'unsupported_type' | 'no_title' | 'no_options';
export interface QuestionDrop {
    /** 在 AI 给的那个数组里的下标（从 0 数）。 */
    index: number;
    /** AI 写的 type 原文（不是字符串就是空串），用来看它到底想出什么题。 */
    type: string;
    reason: QuestionDropReason;
}

/** 编辑器里能加、但这一步不生成的三种题型（要配图片素材 / 法务文本 / 纯展示文字）。 */
export const TOOLBOX_ONLY_TYPES = ['image', 'consent', 'note'] as const;

/**
 * 卡点：这个平台做不到、要用户先定的一件事。
 *
 * 出题那一步撞上做不到的要求时，以前的表现是**整个不输出 JSON**（实测：一份 17 道题的问卷里，
 * 只有 Q7 要「隐藏上一题已选的选项」做不到，结果 17 道题一道都没出来，报「AI 返回的问题格式不对」）。
 * 现在它可以把这件事写成一条 blocker 抛回来，由前端摆到对话里问用户 ——
 * 做不到的事本来就该用户定怎么改，不该让 AI 硬凑，更不该把整份问卷赔进去。
 */
export interface AiBlocker {
    /** 哪道题的什么要求，用用户自己的说法（「Q7 要隐藏 Q6 里已选的选项」）。 */
    what: string;
    /** 为什么做不到（「选项继承只支持只显示选中的那几项，没有反过来的」）。 */
    why: string;
    /** 建议的改法；AI 想不出就留空。 */
    workaround?: string;
}

/** 一轮最多带回几条卡点：再多用户也读不完，而且多半是它在列愿望清单。 */
const MAX_BLOCKERS = 6;

/** 清洗 AI 写的卡点。三个字段全空的丢掉（空壳条目只会在对话里占一行）。 */
export function sanitizeBlockers(raw: unknown): AiBlocker[] {
    if (!Array.isArray(raw)) return [];
    const str = (v: unknown) => (typeof v === 'string' ? v.trim().slice(0, 300) : '');
    const out: AiBlocker[] = [];
    for (const r of raw.slice(0, MAX_BLOCKERS)) {
        if (!r || typeof r !== 'object') continue;
        const x = r as Record<string, unknown>;
        const what = str(x.what);
        const why = str(x.why);
        const workaround = str(x.workaround);
        if (!what && !why && !workaround) continue;
        out.push({ what, why, ...(workaround ? { workaround } : {}) });
    }
    return out;
}

/**
 * 被丢掉的题 → 卡点。图片选择 / 同意条款 / 说明文字这三种编辑器里有、这一步不生成，
 * AI 照着用户的清单写了它们就会被 `sanitizeQuestions` 丢掉 —— 以前丢得一声不吭，
 * 17 道题生成出来只剩 12 道，没人告诉用户少了哪几道。
 *
 * 文案要跟着界面语言走，所以只在这里产出「占位」的结构，具体措辞由调用方填。
 */
export function toolboxDrops(drops: QuestionDrop[]): QuestionDrop[] {
    return drops.filter(d => (TOOLBOX_ONLY_TYPES as readonly string[]).includes(d.type));
}

export function sanitizeQuestions(raw: unknown, drops?: QuestionDrop[]): AiQuestion[] {
    if (!Array.isArray(raw)) return [];
    const out: AiQuestion[] = [];
    const seen = new Set<string>();
    const drop = (index: number, type: unknown, reason: QuestionDropReason) =>
        drops?.push({ index, type: typeof type === 'string' ? type.slice(0, 40) : '', reason });
    // 上限放宽到 100 题：用户给了现成的题目清单时要原样照用，不能悄悄截掉。
    for (const [i, r] of raw.slice(0, 100).entries()) {
        if (!r || typeof r !== 'object') { drop(i, undefined, 'bad_shape'); continue; }
        const x = r as Record<string, unknown>;
        if (!isAiQuestionType(x.type)) { drop(i, x.type, 'unsupported_type'); continue; }
        if (typeof x.title !== 'string' || !x.title.trim()) { drop(i, x.type, 'no_title'); continue; }
        const strs = (v: unknown) => Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string' && !!s.trim()).map(s => s.trim()).slice(0, 50) : undefined;
        let id = typeof x.id === 'string' && x.id.trim() ? x.id.trim().slice(0, 40) : newId('aq');
        if (seen.has(id)) id = newId('aq');
        seen.add(id);
        // 选项继承的题**本来就没有选项**（填写时按来源题的作答算出来），所以不能按「选项少于 2 个
        // 就丢掉整道题」处理 —— 那条规则是用来挡 AI 漏写选项的，碰上继承题会把对的题也扔了。
        const carry = typeof x.optionsFrom === 'string' && x.optionsFrom.trim() ? x.optionsFrom.trim().slice(0, 40) : undefined;
        const needsOptions = !carry && (x.type === 'single' || x.type === 'multiple' || x.type === 'dropdown');
        const options = strs(x.options);
        if (needsOptions && (!options || options.length < 2)) { drop(i, x.type, 'no_options'); continue; }
        out.push({
            id,
            type: x.type,
            title: x.title.trim().slice(0, 300),
            description: typeof x.description === 'string' && x.description.trim() ? x.description.trim().slice(0, 300) : undefined,
            options,
            // 这个清洗函数是**逐字段重建**对象的：不在这里写一行，AI 写的字段就被静默丢掉，
            // 出题那一步的提示词等于白写。**新增 AiQuestion 字段时都要记得补这里** ——
            // optionsFrom 在 1.18.0 漏过一次，askWhen 在 1.19.0 又漏了一次，两次都是上平台实测才发现的。
            optionsFrom: carry,
            // ⚠️ 逐字段重建：新增字段必须在这里补一行，否则 AI 写了也会被静默丢掉。
            minSelect: countOf(x.minSelect),
            maxSelect: countOf(x.maxSelect),
            randomize: x.randomize === true ? true : undefined,
            askWhen: sanitizeAskWhen(x.askWhen),
            rows: x.type === 'matrix' ? strs(x.rows) : undefined,
            lowLabel: typeof x.lowLabel === 'string' ? x.lowLabel.trim().slice(0, 60) : undefined,
            highLabel: typeof x.highLabel === 'string' ? x.highLabel.trim().slice(0, 60) : undefined,
            required: x.required === true,
            purpose: typeof x.purpose === 'string' ? x.purpose.trim().slice(0, 300) : '',
            selected: typeof x.selected === 'boolean' ? x.selected : true
        });
    }
    return out;
}

export function sanitizeLayout(raw: unknown, questionIds: string[]): PageLayout | null {
    if (!raw || typeof raw !== 'object') return null;
    const x = raw as Record<string, unknown>;
    if (typeof x.title !== 'string' || !x.title.trim()) return null;
    const known = new Set(questionIds);
    const steps = Array.isArray(x.steps)
        ? x.steps.slice(0, MAX_LAYOUT_STEPS).flatMap(s => {
            if (!s || typeof s !== 'object') return [];
            const y = s as Record<string, unknown>;
            const ids = Array.isArray(y.questionIds) ? y.questionIds.filter((id): id is string => typeof id === 'string' && known.has(id)) : [];
            return [{
                title: typeof y.title === 'string' ? y.title.trim().slice(0, 120) : '',
                description: typeof y.description === 'string' && y.description.trim() ? y.description.trim().slice(0, 300) : undefined,
                questionIds: ids
            }];
        })
        : [];
    const e = (x.ending && typeof x.ending === 'object' ? x.ending : {}) as Record<string, unknown>;
    return {
        title: x.title.trim().slice(0, 200),
        description: typeof x.description === 'string' && x.description.trim() ? x.description.trim().slice(0, 500) : undefined,
        steps,
        ending: {
            title: typeof e.title === 'string' && e.title.trim() ? e.title.trim().slice(0, 120) : '',
            message: typeof e.message === 'string' ? e.message.trim().slice(0, 500) : ''
        },
        jumps: sanitizeJumps(x.jumps, known)
    };
}

/** AI 能写的条件运算符（和 shared/form.ts 的 ConditionOp 一致，这里是运行时那一份）。 */
const OPS: ReadonlySet<string> = new Set<ConditionOp>([
    'answered', 'notAnswered', 'eq', 'neq', 'includes', 'excludes', 'gt', 'lt', 'between', 'contains', 'notContains'
]);

/** 选择个数：1–50 的整数，别的当没写（填写页还会按实际选项数再夹一次）。 */
function countOf(raw: unknown): number | undefined {
    return typeof raw === 'number' && Number.isInteger(raw) && raw >= 1 && raw <= 50 ? raw : undefined;
}

function optionIndexOf(raw: unknown): number | undefined {
    return typeof raw === 'number' && Number.isInteger(raw) && raw >= 0 && raw < 100 ? raw : undefined;
}

function sanitizeCondition(raw: unknown, known: Set<string>): AskWhen | null {
    if (!raw || typeof raw !== 'object') return null;
    const c = raw as Record<string, unknown>;
    if (typeof c.questionId !== 'string' || !known.has(c.questionId)) return null;
    if (typeof c.op !== 'string' || !OPS.has(c.op)) return null;
    const value = typeof c.value === 'string' || typeof c.value === 'number' ? c.value : undefined;
    return { questionId: c.questionId, op: c.op as ConditionOp, optionIndex: optionIndexOf(c.optionIndex), value };
}

function sanitizeJumps(raw: unknown, known: Set<string>): AiJump[] | undefined {
    if (!Array.isArray(raw)) return undefined;
    const out: AiJump[] = [];
    for (const r of raw.slice(0, 30)) {
        if (!r || typeof r !== 'object') continue;
        const j = r as Record<string, unknown>;
        if (typeof j.fromQuestionId !== 'string' || !known.has(j.fromQuestionId)) continue;
        const conditions = (Array.isArray(j.conditions) ? j.conditions : [])
            .map(c => sanitizeCondition(c, known)).filter((c): c is NonNullable<typeof c> => !!c).slice(0, 10);
        if (!conditions.length) continue;
        out.push({
            fromQuestionId: j.fromQuestionId,
            match: j.match === 'any' ? 'any' : 'all',
            conditions,
            toQuestionId: typeof j.toQuestionId === 'string' && known.has(j.toQuestionId) ? j.toQuestionId : undefined
        });
    }
    return out.length ? out : undefined;
}

/** 第 ① 步的骨架：分步 + 跳转。题目本身在 `questions` 里，这里只管结构。 */
export function sanitizePlan(raw: unknown, questionIds: string[]): AiPlan | null {
    if (!raw || typeof raw !== 'object') return null;
    const x = raw as Record<string, unknown>;
    const known = new Set(questionIds);
    const used = new Set<string>();
    const steps = (Array.isArray(x.steps) ? x.steps : []).slice(0, MAX_LAYOUT_STEPS).flatMap(st => {
        if (!st || typeof st !== 'object') return [];
        const ids = (Array.isArray((st as Record<string, unknown>).questionIds) ? (st as Record<string, unknown>).questionIds as unknown[] : [])
            .filter((id): id is string => typeof id === 'string' && known.has(id) && !used.has(id) && (used.add(id), true));
        return ids.length ? [{ questionIds: ids }] : [];
    });
    // 漏掉的题补到最后一步，一道都不能丢。
    const rest = questionIds.filter(id => !used.has(id));
    if (rest.length) {
        if (steps.length) steps[steps.length - 1]!.questionIds.push(...rest);
        else steps.push({ questionIds: rest });
    }
    return steps.length ? { steps, jumps: sanitizeJumps(x.jumps, known) } : null;
}

/** 第 ② 步的文字。结构一概不收 —— 它改不动骨架。 */
export function sanitizeCopy(raw: unknown, questionIds: string[]): PageCopy | null {
    if (!raw || typeof raw !== 'object') return null;
    const x = raw as Record<string, unknown>;
    if (typeof x.title !== 'string' || !x.title.trim()) return null;
    const known = new Set(questionIds);
    const str = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined);
    const steps = (Array.isArray(x.steps) ? x.steps : []).slice(0, MAX_LAYOUT_STEPS).map(st => {
        const y = (st && typeof st === 'object' ? st : {}) as Record<string, unknown>;
        return { title: str(y.title, 120) ?? '', description: str(y.description, 300) };
    });
    const questions = (Array.isArray(x.questions) ? x.questions : []).flatMap(q => {
        if (!q || typeof q !== 'object') return [];
        const y = q as Record<string, unknown>;
        if (typeof y.id !== 'string' || !known.has(y.id)) return [];
        const options = Array.isArray(y.options)
            ? y.options.filter((o): o is string => typeof o === 'string' && !!o.trim()).map(o => o.trim().slice(0, 200))
            : undefined;
        return [{ id: y.id, title: str(y.title, 300), description: str(y.description, 300), options }];
    });
    const e = (x.ending && typeof x.ending === 'object' ? x.ending : {}) as Record<string, unknown>;
    return {
        title: x.title.trim().slice(0, 200),
        description: str(x.description, 500),
        steps,
        questions: questions.length ? questions : undefined,
        ending: { title: str(e.title, 120) ?? '', message: str(e.message, 500) ?? '' }
    };
}

/**
 * 骨架 + 文字 → 编排。
 *
 * 文字按**位置**对齐步、按 **id** 对齐题；对不上的一概忽略，骨架说了算。
 * 选项只换措辞：个数和顺序由骨架定，`applyCopy` 按个数截齐，多的少的都不采纳。
 */
export function mergeLayout(plan: AiPlan, copy: PageCopy): PageLayout {
    return {
        title: copy.title,
        description: copy.description,
        steps: plan.steps.map((st, i) => ({
            title: copy.steps[i]?.title ?? '',
            description: copy.steps[i]?.description,
            questionIds: st.questionIds
        })),
        ending: copy.ending,
        jumps: plan.jumps
    };
}

/** 把打磨过的文字贴回题目上（只改文字，结构不动）。返回新数组，不改调用方手上的那份。 */
export function applyCopy(questions: AiQuestion[], copy: PageCopy | null): AiQuestion[] {
    const byId = new Map((copy?.questions ?? []).map(c => [c.id, c]));
    return questions.map(q => {
        const c = byId.get(q.id);
        if (!c) return q;
        const next = { ...q };
        if (c.title) next.title = c.title;
        if (c.description) next.description = c.description;
        // 个数必须一致：条件按序号认选项，个数一变序号就指错了。对不齐就整个不采纳。
        if (c.options && q.options && c.options.length === q.options.length) next.options = c.options;
        return next;
    });
}
