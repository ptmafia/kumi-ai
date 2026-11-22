/**
 * 表单定义 —— 编辑器（web）、填写页渲染器（runtime）、后端校验与统计（backend）共用。
 *
 * 一份表单 = 若干步骤（Step）+ 若干结束页（Ending）+ 外观 / 收集规则 / 自定义事件。
 * 所有给填写者看的文字都是 `LText`（按语言存译文），缺译文时回退到默认语言。
 *
 * ⚠️ 这是已发布表单的存储格式（D1 里存的就是它的 JSON）。只加字段、别改语义；
 *    新字段一律可选，旧数据读进来要能用 `normalizeForm` 补齐。
 */

import { pipeRefs, pipeTemplate } from './pipeText.ts';
import { normalizeShopifySync, type ShopifySync } from './shopify.ts';

// ── 语言 ─────────────────────────────────────────────────────────────

export const LOCALES = ['zh-CN', 'en-US', 'ja-JP', 'ko-KR', 'de-DE', 'fr-FR', 'ar'] as const;
export type Locale = (typeof LOCALES)[number];

export const LOCALE_NAMES: Record<Locale, string> = {
    'zh-CN': '简体中文',
    'en-US': 'English',
    'ja-JP': '日本語',
    'ko-KR': '한국어',
    'de-DE': 'Deutsch',
    'fr-FR': 'Français',
    'ar': 'العربية'
};

/** 从右往左书写的语言。方向只跟语言走，没有单独的 RTL 开关。 */
const RTL_LOCALES: ReadonlySet<Locale> = new Set<Locale>(['ar']);

export function isRtlLocale(locale: Locale | null | undefined): boolean {
    return !!locale && RTL_LOCALES.has(locale);
}

/** 写进 `dir` 属性的值。 */
export function dirOf(locale: Locale | null | undefined): 'rtl' | 'ltr' {
    return isRtlLocale(locale) ? 'rtl' : 'ltr';
}

/** 多语言文本：键是语言，值是译文。缺的语言回退到默认语言。 */
export type LText = Partial<Record<Locale, string>>;

export function isLocale(v: unknown): v is Locale {
    return typeof v === 'string' && (LOCALES as readonly string[]).includes(v);
}

/** 把任意语言标签（`ja`、`ja-jp`、`zh-Hans-CN`）对到支持的语言上；对不上返回 null。 */
export function matchLocale(tag: string | null | undefined, allowed: readonly Locale[]): Locale | null {
    if (!tag) return null;
    const t = tag.toLowerCase();
    const exact = allowed.find(l => l.toLowerCase() === t);
    if (exact) return exact;
    const lang = t.split(/[-_]/)[0];
    return allowed.find(l => l.toLowerCase().split('-')[0] === lang) ?? null;
}

/** 取某语言的文字，缺则回退默认语言，再缺则取任意一个非空译文。 */
export function tx(text: LText | undefined, locale: Locale, fallback: Locale): string {
    if (!text) return '';
    // 缺译文时：默认语言 → 英语 → 随便一个有字的。
    return text[locale] || text[fallback] || text['en-US'] || Object.values(text).find(Boolean) || '';
}

/** 同意条款里的链接写成 `[文字](https://…)`；当纯文字用（大纲、字段名、导出列名）时只留文字。 */
export function stripLinks(s: string): string {
    return s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '$1');
}

/** 取某语言的纯文字（去掉链接标记）。 */
export function ptx(text: LText | undefined, locale: Locale, fallback: Locale): string {
    return stripLinks(tx(text, locale, fallback));
}

// ── 题目 ─────────────────────────────────────────────────────────────

export type QuestionType =
    | 'single' | 'multiple' | 'dropdown' | 'image'
    | 'nps' | 'rating' | 'scale' | 'matrix'
    | 'text' | 'textarea' | 'email' | 'phone' | 'number' | 'date'
    | 'consent';

export interface ChoiceOption {
    id: string;
    /** 提交与统计用的值，与语言无关（如 `heatmap`）。同一题内唯一。 */
    value: string;
    label: LText;
    /** 图片选择题的图片地址（https）。 */
    image?: string;
    /**
     * 「其他」选项：每题最多一个，固定排在最后（选项随机排序时也不动）。文字可以自定义，不一定叫「其他」。
     */
    isOther?: boolean;
    /**
     * 只用在「其他」选项上：选中后追加一个自由填写框。
     * 填写内容存在 `${题目 key}_${选项值}`（见 detailKey）。
     */
    allowOther?: boolean;
    /** 追加填写框里的提示文字；不填时用系统默认的「请填写」。 */
    detailPlaceholder?: LText;
    /** 追加填写可以不填。默认必须填。 */
    detailOptional?: boolean;
    /**
     * 只用在多选题的「其他」选项上：不与其他选项同时选中（适合「以上都不是」）。
     * 选它会清空已选的其他选项；之后再选别的选项，它会自动取消。
     */
    exclusive?: boolean;
}

export interface MatrixRow {
    id: string;
    value: string;
    label: LText;
}

/**
 * 选项继承（carry forward）：这道题的选项不是自己写死的，而是**前面某道多选题里他选中的那几项**。
 *
 * 「您主要在哪些场景穿？（多选）」→「这些场景里最主要的是哪个？（单选，选项 = 上一题选中的）」。
 * 矩阵题复用同一个字段，继承的是 **rows**（列是量表刻度，永远不继承）。
 *
 * **绑题目 id，不绑题号 / 字段名** —— 和答案引用（piping）同一条理由：改题干、改字段名、
 * 调顺序都不该把它弄断。来源题要满足的四个条件见 `shared/carryForward.ts` 的 `carrySourceProblem`。
 */
export interface OptionsFrom {
    questionId: string;
    /** 一期只有「他选中的那几项」。二期再加 'unselected'。 */
    mode: 'selected';
}

interface QuestionBase {
    kind: 'question';
    id: string;
    /** 字段名：提交 API 与导出的列名。全表单唯一，匹配 /^[a-z][a-z0-9_]{0,39}$/。 */
    key: string;
    /**
     * 用户自己定的字段名（导出列名、提交 API 的字段名）。留空 = 用题目（默认语言）。
     * 和 key 的区别：key 是内部固定编号，答卷按它存，改题目、改字段名都不影响已收到的数据。
     */
    name?: string;
    title: LText;
    description?: LText;
    required: boolean;
    /**
     * 保存为用户属性（Ptengine 的 User Tag）：提交后把这道题的答案写进访客的这些用户属性，
     * 一道题可以写进多个。只在 Ptengine 体验里生效（体验代码调 `ptengine.identify`）。
     */
    userTags?: string[];
    /**
     * 显示条件：满足时才显示这道题，不满足时整道题不显示、不校验、答案不提交。
     * 条件只能引用前面的题（前面步骤里的，或同一步里排在它上面的）。缺省 / 没有条件 = 总是显示。
     */
    showIf?: DisplayCondition | null;
}

/** 题目的显示条件（和跳转规则用同一套条件，只是没有跳转目标）。 */
export interface DisplayCondition {
    match: 'all' | 'any';
    conditions: Condition[];
}

export interface ChoiceQuestion extends QuestionBase {
    type: 'single' | 'dropdown';
    options: ChoiceOption[];
    randomize?: boolean;
    /** 选项继承：设了它，`options` 不用填（填写时按来源题的作答现算）。 */
    optionsFrom?: OptionsFrom | null;
}

export interface MultipleQuestion extends QuestionBase {
    type: 'multiple';
    options: ChoiceOption[];
    minSelect?: number | null;
    maxSelect?: number | null;
    randomize?: boolean;
    /** 选项继承：设了它，`options` 不用填（填写时按来源题的作答现算）。 */
    optionsFrom?: OptionsFrom | null;
}

export interface ImageQuestion extends QuestionBase {
    type: 'image';
    options: ChoiceOption[];
    multiple: boolean;
    showLabels: boolean;
    /** 选项继承：设了它，`options` 不用填（填写时按来源题的作答现算）。 */
    optionsFrom?: OptionsFrom | null;
}

export interface NpsQuestion extends QuestionBase {
    type: 'nps';
    lowLabel: LText;
    highLabel: LText;
}

export interface RatingQuestion extends QuestionBase {
    type: 'rating';
    /** 星星个数，3–10。 */
    max: number;
}

export interface ScaleQuestion extends QuestionBase {
    type: 'scale';
    /** 0 或 1。 */
    min: number;
    /** 2–10。 */
    max: number;
    lowLabel: LText;
    highLabel: LText;
}

export interface MatrixQuestion extends QuestionBase {
    type: 'matrix';
    rows: MatrixRow[];
    /** 列从左到右计分 1..n，用于加权平均。 */
    columns: MatrixRow[];
    /**
     * 选项继承：设了它，`rows` 不用填（填写时按来源题的作答现算）。
     * 「对你选中的每个品类逐个打分」—— 列不继承，见 `OptionsFrom`。
     */
    optionsFrom?: OptionsFrom | null;
}

export interface TextQuestion extends QuestionBase {
    type: 'text' | 'textarea';
    placeholder?: LText;
    minLength?: number | null;
    maxLength?: number | null;
}

export interface ContactQuestion extends QuestionBase {
    type: 'email' | 'phone';
    placeholder?: LText;
}

export interface NumberQuestion extends QuestionBase {
    type: 'number';
    placeholder?: LText;
    min?: number | null;
    max?: number | null;
}

export interface DateQuestion extends QuestionBase {
    type: 'date';
}

/** 隐私条款 / 同意勾选。`title` 是勾选框旁的文字；必填时必须勾上。 */
export interface ConsentQuestion extends QuestionBase {
    type: 'consent';
}

export type Question =
    | ChoiceQuestion | MultipleQuestion | ImageQuestion
    | NpsQuestion | RatingQuestion | ScaleQuestion | MatrixQuestion
    | TextQuestion | ContactQuestion | NumberQuestion | DateQuestion
    | ConsentQuestion;

/** 说明文字块（不是题目，不产生答案）。 */
export interface NoteBlock {
    kind: 'note';
    id: string;
    content: LText;
    /** 字号：大 / 中 / 小（同开始页、结束页的文字）。缺省 = 中。 */
    size?: 'lg' | 'md' | 'sm';
    /** '#RRGGBB'，或 'accent' = 跟随外观的强调色；不设 = 默认色。 */
    color?: string | null;
}

export type StepItem = Question | NoteBlock;

export const CHOICE_TYPES: QuestionType[] = ['single', 'multiple', 'dropdown', 'image'];

export function hasOptions(q: Question): q is ChoiceQuestion | MultipleQuestion | ImageQuestion {
    return q.type === 'single' || q.type === 'multiple' || q.type === 'dropdown' || q.type === 'image';
}

export function isMultiChoice(q: Question): boolean {
    return q.type === 'multiple' || (q.type === 'image' && q.multiple);
}

/**
 * 多选题点一个选项后的新答案。
 * 「不与其他选项同时选中」的选项（exclusive）：选它清空别的；它已选时再选别的，它自动取消。
 * 超过最多可选数时保留先选的。
 */
export function toggleMultiValue(options: ChoiceOption[], current: string[], value: string, max?: number | null): string[] {
    if (current.includes(value)) return current.filter(x => x !== value);
    const picked = options.find(o => o.value === value);
    if (picked?.exclusive) return [value];
    const solo = new Set(options.filter(o => o.exclusive).map(o => o.value));
    const next = [...current.filter(x => !solo.has(x)), value];
    return max && next.length > max ? next.slice(0, max) : next;
}

// ── 逻辑 ─────────────────────────────────────────────────────────────

export type ConditionOp =
    | 'answered' | 'notAnswered'
    /** 单选 / 下拉：等于某选项值；数值题：等于某数 */
    | 'eq' | 'neq'
    /** 多选：包含某选项值 / 不包含 */
    | 'includes' | 'excludes'
    /** 数值类（nps / rating / scale / number） */
    | 'gt' | 'lt' | 'between'
    /** 文本类 */
    | 'contains' | 'notContains';

export interface Condition {
    questionId: string;
    op: ConditionOp;
    /** eq / neq / includes / excludes / contains：string 或 number；between：[低, 高]（含两端）。 */
    value?: string | number | [number, number];
}

export interface LogicRule {
    id: string;
    match: 'all' | 'any';
    conditions: Condition[];
    /** 目标：某个 Step 的 id，或某个 Ending 的 id。 */
    goTo: string;
}

// ── 步骤与结束页 ───────────────────────────────────────────────────────

export interface Step {
    id: string;
    title: LText;
    description?: LText;
    items: StepItem[];
    /** 本步结束后的跳转规则，自上而下命中第一条即停；都不命中去 fallback。 */
    logic: LogicRule[];
    /**
     * 「否则去」：规则都不命中时去哪（没有规则时就是「总是去」）。某个后面步骤的 id 或结束页的 id。
     * 缺省 / null / 目标无效 = 默认去处：下一步，最后一步之后去第一个结束页。
     */
    fallback?: string | null;
}

/** 开始页 / 结束页上的一段文字：大、中、小三种，可以单独设颜色。 */
export interface TextBlock {
    id: string;
    size: 'lg' | 'md' | 'sm';
    text: LText;
    /** '#RRGGBB'，或 'accent' = 跟随外观的强调色；不设 = 文字默认色。 */
    color?: string | null;
}

/**
 * 开始页、结束页共用的展示块（都可选）。显示顺序：图片 → 文字 → 优惠码 → 按钮 → 按钮下注释。
 */
export interface PageBlocks {
    /** 图片位置：top = 文字上方（默认）；side = 左右分栏，图片占左半边（手机上变成上方）。 */
    imageLayout?: 'top' | 'side';
    /** 文字列表。没有时用 title（大）+ message（小）。 */
    texts?: TextBlock[];
    /** 优惠码：填写者可以一键复制。 */
    coupon?: { label?: LText; code: string } | null;
    /** 按钮（结束页：跳到 url，新窗口打开）。 */
    button?: { label: LText; url: string } | null;
    /** 按钮下注释，如使用条件。 */
    note?: LText | null;
}

/** 编辑前把文字列表落成 texts（旧数据只有标题 / 说明）。改的是传入的对象。 */
export function ensureTexts(p: PageBlocks & { title?: LText; message?: LText }): TextBlock[] {
    if (!p.texts) p.texts = pageTexts(p).map(b => ({ ...b, id: newId('t') }));
    return p.texts;
}

/** 页面上实际显示的文字列表：设过 texts 就用它，否则由标题（大）+ 说明（小）组成。 */
export function pageTexts(p: PageBlocks & { title?: LText; message?: LText }): TextBlock[] {
    if (p.texts) return p.texts;
    const out: TextBlock[] = [];
    if (p.title) out.push({ id: 'title', size: 'lg', text: p.title, color: p.imageLayout === 'side' ? 'accent' : null });
    if (p.message) out.push({ id: 'message', size: 'sm', text: p.message });
    return out;
}

/** 开始页：第一步之前显示，点按钮开始填写。 */
export interface Welcome extends PageBlocks {
    enabled: boolean;
    title: LText;
    message?: LText;
    /** 图片（https，可来自 Ptengine Drive）。 */
    image?: string | null;
    /** 开始按钮的文字；不填用系统默认的「开始填写」。 */
    startLabel?: LText;
}

export interface Ending extends PageBlocks {
    id: string;
    title: LText;
    message: LText;
    /** 旧功能（显示 3 秒后跳转），已停用：留着字段只为读旧数据，不再生效。 */
    redirectUrl?: string | null;
    /** 顶部图片（https，可来自 Ptengine Drive）。设了就替换默认的对勾。 */
    image?: string | null;
}

// ── 外观 / 收集规则 / 事件 ─────────────────────────────────────────────

export interface Theme {
    /** 强调色（按钮、进度条、选中态），#RRGGBB。 */
    accent: string;
    /** 圆角：none 直角 / md 小 / lg 大 / pill 胶囊（按钮、选项、输入框全圆角）。 */
    radius: 'none' | 'md' | 'lg' | 'pill';
    showProgress: boolean;
    /** 顶部「第 x 步，共 y 步」的文字。缺省 = 显示。 */
    showStepCount?: boolean;
    /**
     * 旧开关：表单、步骤、题目的说明一起显示 / 隐藏。现在三类分开管（下面三项）；分开的没设时沿用它，见 showsDescription。
     */
    showDescriptions?: boolean;
    /** 表单说明（第 1 步、步骤标题下方）。缺省 = 沿用 showDescriptions。 */
    showFormDescription?: boolean;
    /** 每一步的步骤说明。缺省 = 沿用 showDescriptions。 */
    showStepDescription?: boolean;
    /** 题目标题下方的说明。缺省 = 沿用 showDescriptions。 */
    showQuestionDescription?: boolean;
    /** 页头的表单标题。缺省 = 显示；关掉后每一步都不显示（标题内容保留，浏览器标签页仍用它）。 */
    showFormTitle?: boolean;
    /** 页头的步骤标题。缺省 = 显示；关掉后每一步都不显示（标题内容保留）。 */
    showStepTitle?: boolean;
    showNumbers: boolean;
    /** 单选题选好后自动跳到下一题（这一步最后一题时进入下一步；最后一步不自动提交）。缺省 = 开。 */
    autoAdvance?: boolean;
    showLanguageSwitcher: boolean;
    showBranding: boolean;
    /** 页面背景色，#RRGGBB。缺省 = 白（跟随填写者的明暗模式）。来自设计规范时才会有。 */
    background?: string;
    /** 正文文字色，#RRGGBB。缺省 = 深灰。 */
    foreground?: string;
    /** 字体（CSS font-family 的值）。缺省 = 系统字体栈。 */
    fontFamily?: string;
    /** 套用的设计规范名称，只用于在编辑器里提示来源。 */
    styleSource?: string;
    /** 套用的设计规范资产 id（编辑器里回显选择用）。 */
    styleSpecId?: string;
}

export type DescriptionKind = 'form' | 'step' | 'question';

/** 这一类说明显不显示：分开的开关设了就用它，没设沿用旧的总开关（缺省显示）。 */
export function showsDescription(theme: Theme, kind: DescriptionKind): boolean {
    const own = kind === 'form' ? theme.showFormDescription : kind === 'step' ? theme.showStepDescription : theme.showQuestionDescription;
    return own ?? theme.showDescriptions !== false;
}

export interface ForwardHeader {
    name: string;
    value: string;
}

export type ProgressDays = 7 | 14 | 30 | 0;
export const PROGRESS_DAY_OPTIONS: ProgressDays[] = [7, 14, 30, 0];

/** 填写进度保留多少毫秒；永久返回 Infinity。 */
export function progressTtlMs(s: Pick<Settings, 'progressDays'>): number {
    const d = PROGRESS_DAY_OPTIONS.includes(s.progressDays as ProgressDays) ? s.progressDays! : 7;
    return d === 0 ? Infinity : d * 24 * 3600 * 1000;
}

export interface Settings {
    /** 填写者看到哪种语言：浏览器语言 / 网页 <html lang> / 固定默认语言。链接上的 ?lang= 永远优先。 */
    localeDetection: 'browser' | 'page' | 'fixed';
    /** 截止时间（ISO 8601），null 表示不截止。 */
    closesAt: string | null;
    /** 完成答卷上限，null 表示不限。 */
    maxResponses: number | null;
    /** 同一浏览器只能提交一次（本地记录，防君子不防小人）。 */
    oncePerBrowser: boolean;
    /** 每完成一步就提交（可分析中途放弃），还是只在最后提交。 */
    submitMode: 'step' | 'final';
    /** 未提交的填写进度保存在访客浏览器里，在 progressDays 天内回来可继续。 */
    saveProgress: boolean;
    /** 填写进度保留多久：7 / 14 / 30 天，0 = 永久。缺省 = 7 天。清掉浏览器数据（Cookie、网站数据）后进度就没了。 */
    progressDays?: ProgressDays;
    /** 允许从浏览器提交的来源（`https://a.com`、`https://*.a.com`）。空 = 只允许表单自己的页面。 */
    allowedOrigins: string[];
    /** 完整答卷保存成功后，由 Kumi 服务端再转发一份到这里（后台发出，失败只记日志、不影响保存）。 */
    forward: {
        enabled: boolean;
        url: string;
        method: 'POST' | 'PUT';
        headers: ForwardHeader[];
    };
    /**
     * 推送到 Shopify（见 shared/shopify.ts）。缺省 = 不推送。
     * ⚠️ 只在服务端用：公开接口下发定义前会去掉它。
     */
    shopify?: ShopifySync;
}

export type EventTrigger =
    | 'view'            // 表单出现在屏幕上
    | 'start'           // 首次作答
    | 'step_complete'   // 完成某一步（stepId 为 '*' 表示任意一步）
    | 'answer_match'    // 某题答案满足条件（离开该题所在步骤时判定，每次填写只触发一次）
    | 'submit'          // 提交成功
    | 'error'           // 提交失败（重试用尽）
    | 'close';          // 表单被关闭（弹窗模式）

export interface EventTargets {
    /** window 上的 CustomEvent（嵌入模式下是宿主页面的 window）。 */
    window: boolean;
    /** window.dataLayer.push({ event: name, ...detail }) */
    dataLayer: boolean;
    /** window.ptengine.track(name, props) —— 记成 Ptengine 自定义事件。 */
    ptengine: boolean;
    /** window.parent.postMessage —— 表单页被别人用 iframe 嵌套时。 */
    parent: boolean;
}

export interface EventRule {
    id: string;
    trigger: EventTrigger;
    /** step_complete 用：Step id 或 '*'。 */
    stepId?: string;
    /** answer_match 用。 */
    condition?: Condition;
    /** 事件名，如 `survey:submit`。匹配 /^[A-Za-z][\w:.\-]{0,63}$/。 */
    name: string;
    targets: EventTargets;
}

/** 事件 detail 的统一形状。 */
export interface SurveyEventDetail {
    formId: string;
    responseId: string;
    trigger: EventTrigger;
    step: number;
    locale: Locale;
    answers: Answers;
}

// ── 表单 ─────────────────────────────────────────────────────────────

export interface FormDef {
    schema: 1;
    /**
     * 表单名称：只在后台用（表单列表、顶栏、导出文件名），填写者看不到；和 title（填写页上的表单标题）互不影响。
     * 没有这个字段时（旧表单、AI 新建）：normalizeForm 第一次读到时用当时的表单标题定下来，
     * 之后改标题不再带着变。AI 不会直接生成或修改它（aiEdit.repairForm 沿用原值，aiPatch 的 set_form 忽略它）
     * —— 新建时的名字是这样间接从 AI 写的标题来的。
     */
    name?: string;
    title: LText;
    description?: LText;
    defaultLocale: Locale;
    /** 启用的语言（含默认语言，默认语言在第一位）。 */
    locales: Locale[];
    steps: Step[];
    endings: Ending[];
    theme: Theme;
    settings: Settings;
    events: EventRule[];
    /** 开始页（可选）。 */
    welcome?: Welcome | null;
}

// ── 答案 ─────────────────────────────────────────────────────────────

/**
 * 答案，以题目 `key` 为键：
 *   single / dropdown / image(单选)  → string（选项值）
 *   multiple / image(多选)           → string[]
 *   nps / rating / scale / number    → number
 *   matrix                           → Record<行值, 列值>
 *   text / textarea / email / phone  → string
 *   date                             → 'YYYY-MM-DD'
 *   consent                          → boolean
 * 选项的追加填写：`${key}_${选项值}` → string（旧数据可能是 `${key}_other`）
 */
export type AnswerValue = string | string[] | number | boolean | Record<string, string>;
export type Answers = Record<string, AnswerValue>;

export function isEmptyAnswer(v: unknown): boolean {
    if (v === undefined || v === null || v === false) return true;
    // 只有空白也算没填：否则必填文本题、必填的追加填写填几个空格就能通过。
    if (typeof v === 'string') return v.trim() === '';
    if (Array.isArray(v)) return v.length === 0;
    if (typeof v === 'object') return Object.keys(v as object).length === 0;
    return false;
}

// ── 工具 ─────────────────────────────────────────────────────────────

const ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz';

/** 短随机 id（编辑器里的结构 id，不需要密码学强度以外的性质，但用 crypto 也无妨）。 */
export function newId(prefix = ''): string {
    const bytes = new Uint8Array(8);
    crypto.getRandomValues(bytes);
    let s = '';
    for (const b of bytes) s += ALPHABET[b % 36];
    return prefix ? `${prefix}_${s}` : s;
}

export const KEY_PATTERN = /^[a-z][a-z0-9_]{0,39}$/;
/** 自定义事件名：字母开头，字母、数字与 _ : . -，最多 64 个字符；kumi_ 开头（不分大小写）留给内置事件（kumi_form_submit、kumi_form_step_complete） */
// i18n-ignore：结构 · 事件名格式与保留前缀（与语言无关；没命中就是不合法的事件名）
export const EVENT_NAME_PATTERN = /^(?![Kk][Uu][Mm][Ii]_)[A-Za-z][\w:.\-]{0,63}$/;

export function allQuestions(form: FormDef): Array<{ q: Question; stepIndex: number }> {
    const out: Array<{ q: Question; stepIndex: number }> = [];
    form.steps.forEach((s, stepIndex) => {
        for (const it of s.items) if (it.kind === 'question') out.push({ q: it, stepIndex });
    });
    return out;
}

export function findQuestion(form: FormDef, id: string): Question | undefined {
    for (const s of form.steps) for (const it of s.items) if (it.kind === 'question' && it.id === id) return it;
    return undefined;
}

/** 生成一个不和现有字段名冲突的 key：q1, q2, … */
/**
 * 每道题对外的字段名：用户填了就用它，否则用题目（默认语言），再没有就用内部 key。
 * 重名时后面的加「 (2)」「 (3)」，保证一份表单里唯一。
 */
export function fieldNames(form: FormDef): Map<string, string> {
    const out = new Map<string, string>();
    const used = new Map<string, number>();
    const qs = allQuestions(form);
    // 题干当字段名时，里面的引用要换成「〔第 2 题的答案〕」：字段名会变成 CSV 列名和提交接口的
    // 字段名，把 `{{a:q2}}` 原样带出去，导出的表头和对外的接口契约都不能看。
    const numberOf = new Map(qs.map((x, i) => [x.q.id, i + 1]));
    for (const { q } of qs) {
        const title = pipeTemplate(ptx(q.title, form.defaultLocale, form.defaultLocale), id => numberOf.get(id) ?? null, form.defaultLocale);
        const base = (q.name?.trim() || title.trim() || q.key).replace(/\s+/g, ' ').slice(0, 120);
        const n = (used.get(base) ?? 0) + 1;
        used.set(base, n);
        out.set(q.id, n === 1 ? base : `${base} (${n})`);
    }
    return out;
}

export function nextKey(form: FormDef, base = 'q'): string {
    const used = new Set(allQuestions(form).map(x => x.q.key));
    for (let i = 1; ; i++) if (!used.has(`${base}${i}`)) return `${base}${i}`;
}

/** 内置默认文字：每种可选语言都要有，免得韩 / 德 / 法 / 阿拉伯语的表单里冒出别的语言（tests/shared/form.test.ts 会查）。 */
const L = (zh: string, en: string, ja: string, ko: string, de: string, fr: string, ar: string): LText =>
    ({ 'zh-CN': zh, 'en-US': en, 'ja-JP': ja, 'ko-KR': ko, 'de-DE': de, 'fr-FR': fr, 'ar': ar });

/** 新建同意条款时的默认文字：带隐私政策和利用规约两个示例链接，用户把地址换成自己的。 */
export const CONSENT_EXAMPLE: LText = L(
    '我已阅读并同意[隐私政策](https://example.com/privacy)和[利用规约](https://example.com/terms)',
    'I have read and agree to the [Privacy Policy](https://example.com/privacy) and [Terms of Use](https://example.com/terms)',
    '[プライバシーポリシー](https://example.com/privacy)と[利用規約](https://example.com/terms)に同意します',
    '[개인정보처리방침](https://example.com/privacy) 및 [이용약관](https://example.com/terms)을 읽었으며 이에 동의합니다',
    'Ich habe die [Datenschutzerklärung](https://example.com/privacy) und die [Nutzungsbedingungen](https://example.com/terms) gelesen und stimme ihnen zu',
    'J’ai lu et j’accepte la [politique de confidentialité](https://example.com/privacy) et les [conditions d’utilisation](https://example.com/terms)', 'لقد قرأت [سياسة الخصوصية](https://example.com/privacy) و[شروط الاستخدام](https://example.com/terms) وأوافق عليهما'
);

/** 新加「其他」选项时的默认文字（用户可以改成别的说法）。 */
export const OTHER_LABEL: LText = L('其他', 'Other', 'その他', '기타', 'Sonstiges', 'Autre', 'أخرى');

function opts(...labels: Array<[string, LText]>): ChoiceOption[] {
    return labels.map(([value, label]) => ({ id: newId('o'), value, label }));
}

/** 新建一道题的默认内容。key 由调用方给（通常是 nextKey(form)）。 */
export function createQuestion(type: QuestionType, key: string): Question {
    const base = { kind: 'question' as const, id: newId('q'), key, required: false };
    switch (type) {
        case 'single':
        case 'dropdown':
            return { ...base, type, title: L('请选择一项', 'Choose one', '1 つ選んでください', '하나를 선택해 주세요', 'Bitte wählen Sie eine Option', 'Veuillez choisir une option', 'يُرجى اختيار إجابة واحدة'),
                options: opts(['option_1', L('选项 1', 'Option 1', '選択肢 1', '선택지 1', 'Option 1', 'Option 1', 'الخيار 1')], ['option_2', L('选项 2', 'Option 2', '選択肢 2', '선택지 2', 'Option 2', 'Option 2', 'الخيار 2')], ['option_3', L('选项 3', 'Option 3', '選択肢 3', '선택지 3', 'Option 3', 'Option 3', 'الخيار 3')]) };
        case 'multiple':
            return { ...base, type, title: L('可多选', 'Choose all that apply', '当てはまるものをすべて選んでください', '해당하는 항목을 모두 선택해 주세요', 'Wählen Sie alle zutreffenden Optionen', 'Sélectionnez toutes les réponses applicables', 'اختر كل ما ينطبق'), minSelect: null, maxSelect: null,
                options: opts(['option_1', L('选项 1', 'Option 1', '選択肢 1', '선택지 1', 'Option 1', 'Option 1', 'الخيار 1')], ['option_2', L('选项 2', 'Option 2', '選択肢 2', '선택지 2', 'Option 2', 'Option 2', 'الخيار 2')], ['option_3', L('选项 3', 'Option 3', '選択肢 3', '선택지 3', 'Option 3', 'Option 3', 'الخيار 3')]) };
        case 'image':
            return { ...base, type, title: L('选择一张图片', 'Pick an image', '画像を選んでください', '이미지를 선택해 주세요', 'Wählen Sie ein Bild', 'Choisissez une image', 'اختر صورة'), multiple: false, showLabels: true,
                options: opts(['image_1', L('图片 1', 'Image 1', '画像 1', '이미지 1', 'Bild 1', 'Image 1', 'صورة 1')], ['image_2', L('图片 2', 'Image 2', '画像 2', '이미지 2', 'Bild 2', 'Image 2', 'صورة 2')]) };
        case 'nps':
            return { ...base, type, title: L('您向朋友或同事推荐我们的可能性有多大？', 'How likely are you to recommend us to a friend or colleague?', '友人や同僚に勧める可能性はどのくらいありますか？', '친구나 동료에게 저희를 추천할 가능성은 얼마나 됩니까?', 'Wie wahrscheinlich ist es, dass Sie uns einem Freund oder Kollegen empfehlen?', 'Quelle est la probabilité que vous nous recommandiez à un ami ou un collègue ?', 'ما مدى احتمال أن توصي بنا لصديق أو زميل؟'),
                lowLabel: L('完全不可能', 'Not at all likely', 'まったく勧めない', '전혀 추천하지 않음', 'Sehr unwahrscheinlich', 'Pas du tout probable', 'غير محتمل إطلاقًا'), highLabel: L('非常可能', 'Extremely likely', 'ぜひ勧めたい', '적극 추천함', 'Sehr wahrscheinlich', 'Très probable', 'محتمل للغاية') };
        case 'rating':
            return { ...base, type, title: L('请打分', 'Rate it', '評価してください', '평가해 주세요', 'Bitte bewerten Sie', 'Veuillez noter', 'يُرجى التقييم'), max: 5 };
        case 'scale':
            return { ...base, type, title: L('您的同意程度', 'How much do you agree?', 'どの程度そう思いますか？', '얼마나 동의하십니까?', 'Wie sehr stimmen Sie zu?', 'Dans quelle mesure êtes-vous d’accord ?', 'إلى أي مدى توافق؟'), min: 1, max: 5,
                lowLabel: L('非常不同意', 'Strongly disagree', 'まったくそう思わない', '전혀 동의하지 않음', 'Stimme überhaupt nicht zu', 'Pas du tout d’accord', 'لا أوافق بشدة'), highLabel: L('非常同意', 'Strongly agree', 'とてもそう思う', '매우 동의함', 'Stimme voll und ganz zu', 'Tout à fait d’accord', 'أوافق بشدة') };
        case 'matrix':
            return { ...base, type, title: L('请评价以下方面', 'Please rate the following', '以下の項目を評価してください', '다음 항목을 평가해 주세요', 'Bitte bewerten Sie Folgendes', 'Veuillez évaluer les éléments suivants', 'يُرجى تقييم ما يلي'),
                rows: [
                    { id: newId('r'), value: 'row_1', label: L('方面 1', 'Aspect 1', '項目 1', '항목 1', 'Aspekt 1', 'Aspect 1', 'الجانب 1') },
                    { id: newId('r'), value: 'row_2', label: L('方面 2', 'Aspect 2', '項目 2', '항목 2', 'Aspekt 2', 'Aspect 2', 'الجانب 2') }
                ],
                columns: [
                    { id: newId('c'), value: '1', label: L('非常不满意', 'Very dissatisfied', '非常に不満', '매우 불만족', 'Sehr unzufrieden', 'Très insatisfait', 'غير راضٍ جدًا') },
                    { id: newId('c'), value: '2', label: L('不满意', 'Dissatisfied', '不満', '불만족', 'Unzufrieden', 'Insatisfait', 'غير راضٍ') },
                    { id: newId('c'), value: '3', label: L('一般', 'Neutral', 'どちらでもない', '보통', 'Neutral', 'Neutre', 'محايد') },
                    { id: newId('c'), value: '4', label: L('满意', 'Satisfied', '満足', '만족', 'Zufrieden', 'Satisfait', 'راضٍ') },
                    { id: newId('c'), value: '5', label: L('非常满意', 'Very satisfied', '非常に満足', '매우 만족', 'Sehr zufrieden', 'Très satisfait', 'راضٍ جدًا') }
                ] };
        case 'text':
            return { ...base, type, title: L('请填写', 'Your answer', 'ご記入ください', '입력해 주세요', 'Ihre Antwort', 'Votre réponse', 'إجابتك'), minLength: null, maxLength: null };
        case 'textarea':
            return { ...base, type, title: L('还有什么想告诉我们的？', 'Anything else you want to tell us?', 'ほかにご意見はありますか？', '그 밖에 하고 싶은 말씀이 있으신가요?', 'Möchten Sie uns noch etwas mitteilen?', 'Souhaitez-vous ajouter quelque chose ?', 'هل هناك أي شيء آخر تود إخبارنا به؟'), minLength: null, maxLength: 2000 };
        case 'email':
            return { ...base, type, title: L('邮箱', 'Email', 'メールアドレス', '이메일', 'E-Mail', 'E-mail', 'البريد الإلكتروني'), placeholder: L('name@example.com', 'name@example.com', 'name@example.com', 'name@example.com', 'name@example.com', 'name@example.com', 'name@example.com') };
        case 'phone':
            return { ...base, type, title: L('手机号', 'Phone number', '電話番号', '전화번호', 'Telefonnummer', 'Numéro de téléphone', 'رقم الهاتف') };
        case 'number':
            return { ...base, type, title: L('请填写数字', 'Enter a number', '数値を入力してください', '숫자를 입력해 주세요', 'Geben Sie eine Zahl ein', 'Saisissez un nombre', 'أدخل رقمًا'), min: null, max: null };
        case 'date':
            return { ...base, type, title: L('请选择日期', 'Pick a date', '日付を選んでください', '날짜를 선택해 주세요', 'Wählen Sie ein Datum', 'Choisissez une date', 'اختر تاريخًا') };
        case 'consent':
            return { ...base, type, required: true, title: { ...CONSENT_EXAMPLE } };
    }
}

export function createNote(): NoteBlock {
    return { kind: 'note', id: newId('n'), content: L('在这里写说明文字。', 'Write a note here.', 'ここに説明を書きます。', '여기에 설명을 입력하세요.', 'Schreiben Sie hier einen Hinweis.', 'Rédigez une note ici.', 'اكتب ملاحظة هنا.') };
}

export function createStep(n: number): Step {
    return { id: newId('s'), title: L(`第 ${n} 步`, `Step ${n}`, `ステップ ${n}`, `${n}단계`, `Schritt ${n}`, `Étape ${n}`, `الخطوة ${n}`), items: [], logic: [] };
}

export function createEnding(): Ending {
    return { id: newId('e'), title: L('感谢填写！', 'Thank you!', 'ご回答ありがとうございました！', '응답해 주셔서 감사합니다!', 'Vielen Dank!', 'Merci !', 'شكرًا لك!'),
        message: L('你的回答已提交。', 'Your response has been recorded.', '回答を送信しました。', '응답이 제출되었습니다.', 'Ihre Antwort wurde gespeichert.', 'Votre réponse a bien été enregistrée.', 'تم تسجيل إجابتك.'), redirectUrl: null };
}

export function createWelcome(): Welcome {
    return {
        enabled: true,
        title: L('欢迎参与调研', 'Welcome to our survey', 'アンケートへのご協力のお願い', '설문에 참여해 주셔서 감사합니다', 'Willkommen zu unserer Umfrage', 'Bienvenue dans notre enquête', 'مرحبًا بك في استبياننا'),
        message: L('大约需要 3 分钟。你的回答会帮助我们做得更好。', 'It takes about 3 minutes. Your answers help us improve.', '所要時間は約 3 分です。いただいた回答はサービス改善に活用します。', '약 3분 정도 걸립니다. 응답은 서비스 개선에 활용됩니다.', 'Dauert etwa 3 Minuten. Ihre Antworten helfen uns, besser zu werden.', 'Cela prend environ 3 minutes. Vos réponses nous aident à nous améliorer.', 'يستغرق الأمر نحو 3 دقائق. تساعدنا إجاباتك على التحسّن.')
    };
}

/** 各展示块的默认文字（打开开关时填进去，用户再改）。 */
export const BLOCK_DEFAULTS = {
    couponLabel: L('优惠码：', 'CODE:', 'クーポンコード：', '쿠폰 코드:', 'CODE:', 'CODE :', 'الرمز:'),
    buttonLabel: L('去购物', 'SHOP NOW', '今すぐ買い物する', '지금 쇼핑하기', 'JETZT EINKAUFEN', 'J’EN PROFITE', 'تسوّق الآن'),
    note: L('无最低消费，任意订单可用。', 'No minimum spend. Valid on any order.', '最低購入金額なし。すべてのご注文に使えます。', '최소 구매 금액 없음. 모든 주문에 사용 가능.', 'Kein Mindestbestellwert. Gilt für jede Bestellung.', 'Sans minimum d’achat. Valable sur toute commande.', 'بدون حد أدنى للشراء. صالح لأي طلب.')
};

export function defaultTheme(): Theme {
    return { accent: '#25AC00', radius: 'md', showProgress: true, showNumbers: true, showLanguageSwitcher: false, showBranding: true };
}

export function defaultSettings(): Settings {
    return {
        localeDetection: 'browser', closesAt: null, maxResponses: null, oncePerBrowser: true,
        submitMode: 'final', saveProgress: true, allowedOrigins: [],
        forward: { enabled: false, url: '', method: 'POST', headers: [] }
    };
}

export function defaultTargets(): EventTargets {
    return { window: true, dataLayer: false, ptengine: false, parent: false };
}

/** 空白表单：一步、一道单选、一个结束页。 */
export function createBlankForm(locale: Locale, title?: string): FormDef {
    const form: FormDef = {
        schema: 1,
        title: title ? { [locale]: title } : L('未命名表单', 'Untitled form', '無題のフォーム', '제목 없는 설문', 'Unbenanntes Formular', 'Formulaire sans titre', 'نموذج بدون عنوان'),
        defaultLocale: locale,
        locales: [locale],
        steps: [createStep(1)],
        endings: [createEnding()],
        theme: defaultTheme(),
        settings: defaultSettings(),
        events: []
    };
    form.steps[0]!.items.push(createQuestion('single', 'q1'));
    return form;
}

/** 读入存储的 JSON 时补齐缺省字段（新版本加了字段，老数据也能用）。 */
/**
 * 「其他」选项的规矩：每题最多一个、排在最后；自由填写只用在它身上。
 * 旧数据里开了「补充输入」的选项（当时任何选项都能开）：选项值是 other 的优先，否则取最后一个转成「其他」，其余的关掉。
 */
/**
 * 标签 → 选项值：保留 a-z0-9_，非拉丁文字（中日韩等）返回空串，由调用方退回 `option_n`。
 *
 * 选项值会进 CSV 单元格、提交接口的答案、显示条件、Shopify 推送，所以只收 ASCII。
 * 编辑器里手打选项和 AI 新建走同一份规则 —— 两边不一致的话，同一份问卷里先有的选项是
 * `high_heels`、后加的是 `option_5`，看着像坏了。
 */
export function slugify(label: string): string {
    const s = label.toLowerCase().normalize('NFKD').replace(/[^\w\s-]/g, '').trim().replace(/[\s-]+/g, '_').replace(/^_+|_+$/g, '');
    return /^[a-z0-9]/.test(s) ? s.slice(0, 40) : '';
}

/** 和已有的值撞了就加后缀：`flats`、`flats_2`、`flats_3`…… */
export function uniqueValue(existing: string[], base: string): string {
    const b = base || 'option';
    if (!existing.includes(b)) return b;
    for (let i = 2; ; i++) if (!existing.includes(`${b}_${i}`)) return `${b}_${i}`;
}

export function normalizeOptions(options: ChoiceOption[]): ChoiceOption[] {
    const legacy = options.filter(o => o.allowOther);
    const other = options.find(o => o.isOther) ?? legacy.find(o => o.value === 'other') ?? legacy[legacy.length - 1];
    const strip = (o: ChoiceOption): ChoiceOption => {
        const { isOther: _i, allowOther: _a, detailPlaceholder: _p, detailOptional: _d, exclusive: _e, ...rest } = o;
        return rest;
    };
    const rest = options.filter(o => o !== other).map(o => (o.isOther || o.allowOther || o.detailPlaceholder || o.detailOptional || o.exclusive ? strip(o) : o));
    if (!other) return rest;
    const fixed: ChoiceOption = { ...other, isOther: true };
    if (!fixed.allowOther) { delete fixed.allowOther; delete fixed.detailPlaceholder; delete fixed.detailOptional; }
    return [...rest, fixed];
}

const intIn = (v: unknown, lo: number, hi: number, dflt: number): number =>
    typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : dflt;
export const USER_TAG_MAX = 10;
export const USER_TAG_MAX_LENGTH = 64;

/** 用户属性名：去空白、去重、去掉空的和过长的，最多 USER_TAG_MAX 个。 */
export function normalizeUserTags(tags: unknown): string[] {
    if (!Array.isArray(tags)) return [];
    const out: string[] = [];
    for (const t of tags) {
        const s = typeof t === 'string' ? t.trim() : '';
        if (s && s.length <= USER_TAG_MAX_LENGTH && !out.includes(s)) out.push(s);
    }
    return out.slice(0, USER_TAG_MAX);
}

const optNum = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/**
 * 把题目的数值设置夹到可渲染、可作答的范围（AI 或 API 写进来的 `rating.max: 1000` 会让填写页生成上千个按钮）。
 * 图片题不支持「其他 + 追加填写」（填写页没有输入框），去掉这些标记，免得选中后无法提交。
 */
function normalizeQuestion(raw: Question): Question {
    let q = raw.userTags === undefined ? raw : { ...raw, userTags: normalizeUserTags(raw.userTags) };
    // 选项继承只对有选项的题和矩阵有意义；写到别的题型上（AI / 导入可能乱写）一律去掉。
    if (carryOf(q) && !canCarry(q)) {
        const { optionsFrom: _f, ...rest } = q as Question & { optionsFrom?: OptionsFrom | null };
        q = rest as Question;
    }
    switch (q.type) {
        case 'single': case 'dropdown':
            // 「不与其他选项同时选中」只对多选有意义。
            return { ...q, options: normalizeOptions(q.options ?? []).map(o => (o.exclusive ? (({ exclusive: _e, ...r }) => r)(o) : o)) };
        case 'multiple': {
            const options = normalizeOptions(q.options ?? []);
            // 继承选项的题这会儿还不知道会有几项（要填写时按来源题的作答才算得出来），
            // 所以这里只夹一个宽上限，真正按实际项数夹是 `resolvedQuestion` 的事。
            const n = carryOf(q) ? 100 : Math.max(1, options.length);
            // 0 / 缺省 = 不限；其余夹到 1..选项数，且最少不超过最多。
            const minSelect = optNum(q.minSelect) ? intIn(q.minSelect, 1, n, 1) : null;
            let maxSelect = optNum(q.maxSelect) ? intIn(q.maxSelect, 1, n, n) : null;
            if (minSelect !== null && maxSelect !== null && maxSelect < minSelect) maxSelect = minSelect;
            return { ...q, options, minSelect, maxSelect };
        }
        case 'image':
            return { ...q, options: (q.options ?? []).map(o => {
                if (!o.isOther && !o.allowOther && !o.detailPlaceholder && !o.detailOptional && !o.exclusive) return o;
                const { isOther: _i, allowOther: _a, detailPlaceholder: _p, detailOptional: _d, exclusive: _e, ...rest } = o;
                return rest;
            }) };
        case 'rating':
            return { ...q, max: intIn(q.max, 3, 10, 5) };
        case 'scale': {
            const min = q.min === 0 ? 0 : 1;
            return { ...q, min, max: Math.max(min + 1, intIn(q.max, 2, 10, 5)) };
        }
        case 'number': {
            const min = optNum(q.min), max = optNum(q.max);
            return min !== null && max !== null && min > max ? { ...q, min: max, max: min } : { ...q, min, max };
        }
        case 'text': case 'textarea': {
            // 0 / 负数 / 缺省 = 不限（与 validateAnswer 里 `q.maxLength && …` 的旧语义一致）。
            const minLength = (optNum(q.minLength) ?? 0) > 0 ? intIn(q.minLength, 1, 100000, 1) : null;
            let maxLength = (optNum(q.maxLength) ?? 0) > 0 ? intIn(q.maxLength, 1, 100000, 2000) : null;
            if (minLength !== null && maxLength !== null && maxLength < minLength) maxLength = minLength;
            return { ...q, minLength, maxLength };
        }
        default:
            return q;
    }
}

/** 后台显示的表单名称：设了 name 用 name，没设用默认语言的表单标题。 */
export function formName(def: FormDef): string {
    return def.name?.trim() || tx(def.title, def.defaultLocale, def.defaultLocale);
}

export function normalizeForm(raw: FormDef): FormDef {
    const f = { ...raw };
    f.schema = 1;
    // 表单名称和表单标题分开：没有名称的旧表单，用此刻的标题定下来（之后改标题不影响名称）。
    if (!f.name?.trim()) {
        const title = raw.title ? Object.values(raw.title).find(v => typeof v === 'string' && v.trim()) : undefined;
        const byDefault = raw.title?.[raw.defaultLocale];
        f.name = (byDefault?.trim() || title?.trim() || '').slice(0, 200) || undefined;
    }
    f.locales = f.locales?.length ? [...new Set(f.locales.filter(isLocale))] : [];
    if (!f.locales.length) f.locales = [isLocale(f.defaultLocale) ? f.defaultLocale : 'zh-CN'];
    if (!isLocale(f.defaultLocale)) f.defaultLocale = f.locales[0]!;
    if (!f.locales.includes(f.defaultLocale)) f.locales = [f.defaultLocale, ...f.locales];
    else if (f.locales[0] !== f.defaultLocale) f.locales = [f.defaultLocale, ...f.locales.filter(l => l !== f.defaultLocale)];
    f.steps = (f.steps ?? []).map(s => ({
        ...s,
        items: (s.items ?? []).map(it => (it.kind === 'question' ? normalizeQuestion(it) : it)),
        logic: s.logic ?? []
    }));
    if (!f.steps.length) f.steps = [createStep(1)];
    f.endings = f.endings?.length ? f.endings : [createEnding()];
    f.theme = { ...defaultTheme(), ...(f.theme ?? {}) };
    const s = { ...defaultSettings(), ...(f.settings ?? {}) };
    s.forward = { ...defaultSettings().forward, ...(s.forward ?? {}) };
    const shopify = normalizeShopifySync(s.shopify);
    if (shopify) s.shopify = shopify;
    else delete s.shopify;
    f.settings = s;
    f.events = (f.events ?? []).map(e => ({ ...e, targets: { ...defaultTargets(), ...(e.targets ?? {}) } }));
    return f;
}

// ── 逻辑求值 ──────────────────────────────────────────────────────────

function asNumber(v: unknown): number | null {
    if (typeof v === 'number' && Number.isFinite(v)) return v;
    if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v);
    return null;
}

export function evaluateCondition(c: Condition, form: FormDef, answers: Answers): boolean {
    const q = findQuestion(form, c.questionId);
    if (!q) return false;
    const v = answers[q.key];
    switch (c.op) {
        case 'answered': return !isEmptyAnswer(v);
        case 'notAnswered': return isEmptyAnswer(v);
        case 'eq':
        case 'neq': {
            let hit: boolean;
            const n = asNumber(v), cn = asNumber(c.value);
            if (n !== null && cn !== null && typeof v === 'number') hit = n === cn;
            else hit = !isEmptyAnswer(v) && String(v) === String(c.value ?? '');
            return c.op === 'eq' ? hit : !hit;
        }
        case 'includes':
        case 'excludes': {
            const arr = Array.isArray(v) ? v : typeof v === 'string' && v ? [v] : [];
            const hit = arr.includes(String(c.value ?? ''));
            return c.op === 'includes' ? hit : !hit;
        }
        case 'gt': { const n = asNumber(v), cn = asNumber(c.value); return n !== null && cn !== null && n > cn; }
        case 'lt': { const n = asNumber(v), cn = asNumber(c.value); return n !== null && cn !== null && n < cn; }
        case 'between': {
            const n = asNumber(v);
            if (n === null || !Array.isArray(c.value)) return false;
            const [lo, hi] = c.value;
            return n >= Math.min(lo, hi) && n <= Math.max(lo, hi);
        }
        case 'contains':
        case 'notContains': {
            const s = typeof v === 'string' ? v.toLowerCase() : '';
            const hit = s !== '' && s.includes(String(c.value ?? '').toLowerCase());
            return c.op === 'contains' ? hit : !hit;
        }
    }
}

// ── 选项继承（carry forward）─────────────────────────────────────────
//
// 准入判定（哪些题能当来源）在 `shared/carryForward.ts`：那边要看整份表单的步骤图，
// 而这里只管「已经设好了，怎么解析出选项」—— 填写端、后端校验、显示判定都要用，
// 所以住在 form.ts，不引入新的依赖方向。

/** 这道题的选项 / 矩阵行是不是继承来的；不是就返回 null。 */
export function carryOf(q: Question): OptionsFrom | null {
    const from = (q as { optionsFrom?: OptionsFrom | null }).optionsFrom;
    return from?.questionId ? from : null;
}

/** 能设「选项继承」的题：有选项的四种（继承选项）+ 矩阵（继承行）。 */
export function canCarry(q: Question): boolean {
    return hasOptions(q) || q.type === 'matrix';
}

/**
 * 带过来的那一项。
 *
 * 「其他」的追加填写**不继承**（`allowOther` 等标记一律去掉）：同一句话不该让人填两遍。
 * 给了 `locale` 时，「其他」的文字换成他在来源题里自己填的那个词 —— Q5 填了「露营」的人，
 * Q6 看到的那一项就写着「露营」，写着「其他」是读不通的。没填就回落到选项文字本身，
 * **绝不能是空**，不然这一项在填写页上没有字。
 *
 * `value` 和 `id` 原样带过来：统计按 `value` 聚合，所以继承题和来源题的口径天然对齐；
 * 显示条件、跳转规则按 `value` 比，也就天然可用。
 */
function carriedOption(
    src: Question & { options: ChoiceOption[] }, o: ChoiceOption, answers: Answers, locale?: Locale
): ChoiceOption {
    const { isOther: _i, allowOther: _a, detailPlaceholder: _p, detailOptional: _d, exclusive: _e, ...rest } = o;
    if (!o.isOther || !locale) return rest;
    const d = o.allowOther ? detailValue(answers, src, o) : undefined;
    const text = typeof d === 'string' && d.trim() ? d.trim() : '';
    return text ? { ...rest, label: { [locale]: text } } : rest;
}

/** 继承题的来源；来源不存在或不是选择题（引用坏了）返回 null。 */
function carrySource(form: FormDef, q: Question): (Question & { options: ChoiceOption[] }) | null {
    const from = carryOf(q);
    if (!from) return null;
    const src = findQuestion(form, from.questionId);
    return src && hasOptions(src) ? src : null;
}

/**
 * 这一项能不能往下继承。两种不带：
 *
 * 1. **互斥项**（「以上都不是」）：选了它的人，继承题本身就问不成立。
 * 2. **没开追加填写的「其他」**：继承过去只能带字面标签。来源题问「哪些场景」、他勾了「其他」，
 *    继承题再问「其中最主要的是哪个」时摆一个光秃秃的「其他」，选了等于什么都没说；
 *    后面题干里的引用拿到的也是「其他」两个字，渲染出来是残句
 *    （实测踩过：「在其他场景，请注明：____这个场景下，您目前通常穿哪些类型的鞋？」）。
 *    开了追加填写的「其他」照常继承 —— 那时带过去的是他自己填的那个词（见 `carriedOption`）。
 */
function carryable(o: ChoiceOption): boolean {
    return !o.exclusive && !(o.isOther && !o.allowOther);
}

/** 来源题里**带不下去**的那几项（给编辑器提示用：只勾了它们的人看不到继承题）。 */
export function carryDropped(src: Question & { options: ChoiceOption[] }): ChoiceOption[] {
    return src.options.filter(o => !carryable(o));
}

/**
 * 来源题**可能**传过来的全集（= 来源题的选项，去掉带不下去的那些）。只看定义、不看作答。
 *
 * 编辑器的只读预览、统计的候选全集、发布前检查都用它 —— 正因为这个全集是确定的，
 * 继承题的统计口径才立得住：每个人看到的是它的子集，但分母和列头是同一套。
 */
export function carryCandidates(form: FormDef, q: Question): ChoiceOption[] {
    const src = carrySource(form, q);
    if (!src) return [];
    return src.options.filter(carryable).map(o => carriedOption(src, o, {}));
}

/**
 * 这道继承题**有可能一个选项都解析不出来**吗（也就是有可能被 `isShown` 整道藏掉）？
 *
 * 来源题是必填多选、至少选一项，所以只有一种情况会空：他勾中的全是**带不下去的那几项**
 * （互斥项、没开追加填写的「其他」，见 `carryable`）。
 *
 * **但光有这种选项还不够** —— 还要问一句「只勾了它的人，走得到这道继承题吗」。
 * 实测踩过：Q6 场景的「为他人购买，本人不穿着」是互斥项，而 Q6 所在步骤正好挂着
 * 「选了它就跳到职业题」的规则 —— 这些人离开那一步时就被送走了，根本到不了继承题 Q7。
 * 只看「有没有互斥选项」会把这种情况判成会落空，于是 5 处本来好好的引用全被拦下不让发布。
 * 所以这里要把跳转规则算进来：每一个带不下去的选项都被跳转规则送去了**继承题之后**（或结束页），
 * 就不可能落空。
 *
 * 这个判断是**静态的**，编辑时就算得出来 —— 它正是答案引用（piping）要的那块拼图：
 * 继承题不带 `showIf` 字段，光看 `showIf` 会以为它一定显示，于是被当成合格的引用来源，
 * 可实际上它会消失。题干里的引用由 `isShown` 的级联兜住（引用落空 → 那道题也跳过），
 * 但步骤标题和结束页没有「跳过」这个出口，所以 `pipeSourceProblem` 仍要问一句这个。
 *
 * 判断**宁可偏保守**（拿不准就当它会落空）：判错成「不会落空」的代价是残句，而那几个位置补不了。
 */
export function carryMayBeEmpty(form: FormDef, q: Question): boolean {
    const src = carrySource(form, q);
    if (!src) return false;
    const dropped = carryDropped(src);
    if (!dropped.length) return false;
    const srcStep = form.steps.findIndex(s => s.items.some(it => it.id === src.id));
    const qStep = form.steps.findIndex(s => s.items.some(it => it.id === q.id));
    if (srcStep < 0 || qStep < 0) return true;
    return dropped.some(o => !skipsPast(form, srcStep, src, o, qStep));
}

/** 「只勾了 `o`」这件事，一定让这条规则成立吗？证不出来就返回 false。 */
function ruleFiresForOnly(r: LogicRule, src: Question, o: ChoiceOption): boolean {
    if (!r.conditions.length) return false;
    const multi = isMultiChoice(src);
    const hit = (c: Condition) =>
        c.questionId === src.id
        && (multi ? c.op === 'includes' : c.op === 'eq')
        && String(c.value ?? '') === o.value;
    // match: "all" 时每条都得是它 —— 掺了别的题的条件就证不出来了。
    return r.match === 'all' ? r.conditions.every(hit) : r.conditions.some(hit);
}

/** 在来源题那一步只勾了 `o` 的人，一定会被送到 `qStep` 之后吗？ */
function skipsPast(
    form: FormDef, srcStep: number, src: Question & { options: ChoiceOption[] }, o: ChoiceOption, qStep: number
): boolean {
    const past = (goTo: string): boolean => {
        const si = form.steps.findIndex(s => s.id === goTo);
        if (si >= 0) return si > qStep;
        return form.endings.some(e => e.id === goTo); // 去结束页 = 后面的步骤全不走
    };
    // 规则自上而下判、命中第一条就走。排在前面的规则可能先命中并去到别处，
    // 所以在找到「一定命中」的那条之前，凡是**可能**先命中又不跳过 qStep 的，都只能认输。
    for (const r of form.steps[srcStep]?.logic ?? []) {
        if (ruleFiresForOnly(r, src, o)) return past(r.goTo);
        if (!past(r.goTo)) return false;
    }
    return false; // 没有规则保证命中 → 走「否则去」或下一步，到得了继承题
}

/** 填写端：此刻真正带过来的那几项（按来源题自己的选项顺序，不按勾选先后 —— 顺序要稳）。 */
function carriedChoices(form: FormDef, q: Question, answers: Answers, locale?: Locale): ChoiceOption[] {
    const src = carrySource(form, q);
    if (!src) return [];
    const v = answers[src.key];
    const picked = new Set(Array.isArray(v) ? v.map(String) : typeof v === 'string' && v ? [v] : []);
    // 带不下去的那几项（互斥、没开追加填写的「其他」）不往下带，见 `carryable`。
    // 代价是只勾了这些的人会拿到空集 —— 由 isShown 把整道题藏掉。
    return src.options.filter(o => picked.has(o.value) && carryable(o)).map(o => carriedOption(src, o, answers, locale));
}

/** 这道题此刻的选项：继承的现算，没继承的就是它自己写的那些。 */
export function effectiveOptions(
    form: FormDef, q: Question & { options: ChoiceOption[] }, answers: Answers, locale?: Locale
): ChoiceOption[] {
    return carryOf(q) ? carriedChoices(form, q, answers, locale) : q.options;
}

/** 矩阵题此刻的行。 */
export function effectiveRows(form: FormDef, q: MatrixQuestion, answers: Answers, locale?: Locale): MatrixRow[] {
    if (!carryOf(q)) return q.rows;
    return carriedChoices(form, q, answers, locale).map(o => ({ id: o.id, value: o.value, label: o.label }));
}

/**
 * 把继承解析掉之后的题。**所有「要按这个人实际看到的选项来办事」的地方都走它**
 * —— 填写页渲染、提交校验、答案转文字，口径只有这一份。
 *
 * 多选的「最少 / 最多选几项」顺带夹到实际项数：编辑态夹不住（继承到几项要填写时才知道），
 * 不夹的话「最多选 3 项」碰上只继承到 2 项，就成了一条永远满足不了的限制。
 */
export function resolvedQuestion(form: FormDef, q: Question, answers: Answers, locale?: Locale): Question {
    if (!carryOf(q)) return q;
    if (q.type === 'matrix') return { ...q, rows: effectiveRows(form, q, answers, locale) };
    if (!hasOptions(q)) return q;
    const options = effectiveOptions(form, q, answers, locale);
    if (q.type !== 'multiple') return { ...q, options };
    const n = Math.max(1, options.length);
    return {
        ...q, options,
        minSelect: q.minSelect == null ? null : Math.min(q.minSelect, n),
        maxSelect: q.maxSelect == null ? null : Math.min(q.maxSelect, n)
    };
}

/**
 * 丢掉「已经不在继承集里」的答案。
 *
 * 上平台实测到的：填写者在继承题里选了「休闲逛街」，退回上一步把来源题的「休闲逛街」取消掉，
 * 再回来 —— 这一项没有了，单选按钮一个都不亮，但那个答案还留在数据里，于是点「下一步」时
 * 报「这个选项无效，请重新选择」。填写者看到的是：我什么都没选，它却说我选的无效。
 *
 * 所以来源题一变就得把下游的答案清一遍。按题目顺序走一遍就够：继承的来源必须在**前面的步骤**，
 * 所以上游一定排在下游前面，一轮之内连锁也能清干净。
 *
 * 返回有没有清掉东西（调用方据此决定要不要重画、要不要重存进度）。
 */
export function pruneCarriedAnswers(form: FormDef, answers: Answers): boolean {
    let changed = false;
    for (const { q } of allQuestions(form)) {
        if (!carryOf(q)) continue;
        const v = answers[q.key];
        if (v === undefined) continue;

        if (q.type === 'matrix') {
            if (!v || typeof v !== 'object' || Array.isArray(v)) continue;
            const rows = new Set(effectiveRows(form, q, answers).map(r => r.value));
            const m = v as Record<string, string>;
            const kept = Object.entries(m).filter(([k]) => rows.has(k));
            if (kept.length === Object.keys(m).length) continue;
            changed = true;
            if (kept.length) answers[q.key] = Object.fromEntries(kept) as Answers[string];
            else delete answers[q.key];
            continue;
        }
        if (!hasOptions(q)) continue;

        const valid = new Set(effectiveOptions(form, q, answers).map(o => o.value));
        if (Array.isArray(v)) {
            const kept = v.filter(x => valid.has(String(x)));
            if (kept.length === v.length) continue;
            changed = true;
            if (kept.length) answers[q.key] = kept as Answers[string];
            else delete answers[q.key];
        } else if (typeof v === 'string' && !valid.has(v)) {
            changed = true;
            delete answers[q.key];
        }
    }
    return changed;
}

/**
 * 填写页上显示的题号：**这是填写者被问到的第几道题**。
 *
 * 只数他实际走过的步骤（`visited` 是步骤下标，按走的顺序、不重复 —— 和提交时的 path 同一份口径），
 * 每步里只数此刻显示出来的题。被跳转跳过的步骤因此不占号：第 1 步答完就跳到第 4 步的人，
 * 答了 5 道题，下一题是「6.」而不是「14.」。
 *
 * 题号只影响填写时看到的数字 —— 它不进提交体，导出和分析的列序走 allQuestions（永远是表单顺序），
 * 所以这里可以放心以填写者的体验为准。
 */
export function questionNumbers(form: FormDef, visited: readonly number[], answers: Answers): Map<string, number> {
    const out = new Map<string, number>();
    let n = 0;
    for (const i of visited) {
        const step = form.steps[i];
        if (!step) continue;
        for (const it of step.items) if (it.kind === 'question' && isShown(form, it, answers)) out.set(it.id, ++n);
    }
    return out;
}

/** 这个 item 自己的文字里引用了哪些题（`{{a:id}}`）。选项 label 不许放引用，不收。 */
export function itemPipeRefs(item: StepItem): string[] {
    const out: string[] = [];
    const scan = (t: LText | undefined) => {
        for (const s of Object.values(t ?? {})) for (const id of pipeRefs(s)) if (!out.includes(id)) out.push(id);
    };
    if (item.kind === 'note') { scan(item.content); return out; }
    scan(item.title);
    scan(item.description);
    if ('placeholder' in item) scan(item.placeholder);
    if (item.type === 'nps' || item.type === 'scale') { scan(item.lowLabel); scan(item.highLabel); }
    if (hasOptions(item)) for (const o of item.options) if (o.allowOther) scan(o.detailPlaceholder);
    return out;
}

/**
 * 这道题按当前答案是否显示。
 *
 * `seen` 只防脏数据成环：引用和显示条件都只能指向排在前面的题，正常数据不会绕回来。
 */
export function isShown(form: FormDef, item: StepItem, answers: Answers, seen?: Set<string>): boolean {
    // 自己的文字里引用的题，这次没显示（或没答）→ 这道题的题干读不通，整个跳过。
    // 不这么做的话它照常显示，占位符换成空字符串，填写者看到的是残句
    // （实测踩过：「在，您目前通常穿哪些类型的鞋？」）。说明文字块同理。
    const refs = itemPipeRefs(item);
    if (refs.length) {
        const path = seen ?? new Set<string>();
        if (path.has(item.id)) return true; // 脏数据绕回来了：当它显示，别卡死
        path.add(item.id);
        try {
            for (const id of refs) {
                const src = findQuestion(form, id);
                if (!src) continue; // 来源题被删了：发布前检查会报 PIPE_QUESTION_MISSING，这里不替它决定
                if (!isShown(form, src, answers, path) || isEmptyAnswer(answers[src.key])) return false;
            }
        } finally {
            path.delete(item.id);
        }
    }
    if (item.kind !== 'question') return true;
    // 继承一个选项都没解析出来（来源题他只勾了「以上都不是」）→ 这道题渲染不出来，整道不显示。
    // **这条规则不写进 showIf 字段**：写进去它就不满足答案引用的准入条件之一（「来源题自己不能带
    // 显示条件」，见 shared/piping.ts），「多选 → 收敛成单选 → 后面的题干引用它」那条链会当场断掉。
    if (carryOf(item) && !carriedChoices(form, item, answers).length) return false;
    if (!item.showIf?.conditions?.length) return true;
    const { match, conditions } = item.showIf;
    return match === 'any'
        ? conditions.some(c => evaluateCondition(c, form, answers))
        : conditions.every(c => evaluateCondition(c, form, answers));
}

export function evaluateRule(r: LogicRule, form: FormDef, answers: Answers): boolean {
    if (!r.conditions.length) return false;
    return r.match === 'all'
        ? r.conditions.every(c => evaluateCondition(c, form, answers))
        : r.conditions.some(c => evaluateCondition(c, form, answers));
}

export type NextTarget = { kind: 'step'; index: number } | { kind: 'ending'; id: string };

/** 第 stepIndex 步自定义的「否则去」；没设或无效（目标已删除、不在后面）返回 null，走默认去处。 */
export function fallbackTarget(form: FormDef, stepIndex: number): NextTarget | null {
    const id = form.steps[stepIndex]?.fallback;
    if (!id) return null;
    const si = form.steps.findIndex(s => s.id === id);
    if (si > stepIndex) return { kind: 'step', index: si };
    if (si < 0 && form.endings.some(e => e.id === id)) return { kind: 'ending', id };
    return null;
}

/**
 * 这一步按当前答案有没有要显示的东西。说明块总是显示；题目看显示条件。
 * 空步骤（一项都没有）算有：那是作者有意留的，编辑器里也看得到。
 */
export function stepHasVisibleItems(form: FormDef, stepIndex: number, answers: Answers): boolean {
    const items = form.steps[stepIndex]?.items ?? [];
    return !items.length || items.some(it => isShown(form, it, answers));
}

/**
 * 第 stepIndex 步结束后去哪。
 * 目标步骤里的题全被显示条件藏起来了（会是一张空白页）就直接穿过它：按它的跳转规则 / 否则去继续往后找。
 * 每一步最多穿过一次：万一旧数据里有往回跳的规则，也不会绕圈（停在那一步，照常显示）。
 */
export function resolveNext(form: FormDef, stepIndex: number, answers: Answers, skipEmpty = true): NextTarget {
    let next = nextFrom(form, stepIndex, answers);
    // Kumi：编辑器画布（每道题都画出来）不穿过「此刻没有可显示内容」的步骤
    if (!skipEmpty) return next;
    const passed = new Set<number>([stepIndex]);
    while (next.kind === 'step' && !passed.has(next.index) && !stepHasVisibleItems(form, next.index, answers)) {
        passed.add(next.index);
        next = nextFrom(form, next.index, answers);
    }
    return next;
}

/** 只看这一步自己的跳转规则 / 否则去 / 默认去处，不管目标步骤是不是空白。 */
function nextFrom(form: FormDef, stepIndex: number, answers: Answers): NextTarget {
    const step = form.steps[stepIndex];
    for (const r of step?.logic ?? []) {
        if (!evaluateRule(r, form, answers)) continue;
        const si = form.steps.findIndex(s => s.id === r.goTo);
        if (si >= 0) return { kind: 'step', index: si };
        if (form.endings.some(e => e.id === r.goTo)) return { kind: 'ending', id: r.goTo };
    }
    const fb = fallbackTarget(form, stepIndex);
    if (fb) return fb;
    if (stepIndex + 1 < form.steps.length) return { kind: 'step', index: stepIndex + 1 };
    return { kind: 'ending', id: form.endings[0]?.id ?? '' };
}

/**
 * 不看答案、只看连线：这一步有可能通向哪里（每条跳转规则的目标 + 「否则去」/ 默认去处）。
 * 规则在真实填写时不一定命中，所以这里一律当成「有可能」，用来做静态分析。
 */
function staticExits(form: FormDef, stepIndex: number): NextTarget[] {
    const out: NextTarget[] = [];
    for (const r of form.steps[stepIndex]?.logic ?? []) {
        const si = form.steps.findIndex(s => s.id === r.goTo);
        if (si > stepIndex) out.push({ kind: 'step', index: si });
        else if (si < 0 && form.endings.some(e => e.id === r.goTo)) out.push({ kind: 'ending', id: r.goTo });
    }
    const fb = fallbackTarget(form, stepIndex);
    if (fb) out.push(fb);
    else if (stepIndex + 1 < form.steps.length) out.push({ kind: 'step', index: stepIndex + 1 });
    else out.push({ kind: 'ending', id: form.endings[0]?.id ?? '' });
    return out;
}

/**
 * 哪些步骤是**必经**的：任何一条路径都会经过它，所以它里面的题一定会被显示到。
 * 判定方式是绕路试探 —— 把这一步从图里摘掉，看从第 1 步还能不能走到任何结束页；
 * 走得到就说明有路绕过它（它里面的必填题对那条路上的人等于不存在），不算必经。
 * 到不了的步骤自然也不算必经。第 1 步永远必经。
 *
 * 用处：题干引用别的题的答案时，来源题必须在必经的步骤里，否则引用会落空（见 shared/piping.ts）。
 */
export function alwaysVisitedSteps(form: FormDef): Set<string> {
    const out = new Set<string>();
    form.steps.forEach((s, si) => {
        if (si === 0) { out.add(s.id); return; }
        const seen = new Set<number>([si]);
        const stack = [0];
        let escaped = false;
        while (stack.length && !escaped) {
            const i = stack.pop()!;
            if (seen.has(i)) continue;
            seen.add(i);
            for (const e of staticExits(form, i)) {
                if (e.kind === 'ending') { escaped = true; break; }
                if (!seen.has(e.index)) stack.push(e.index);
            }
        }
        if (!escaped) out.add(s.id);
    });
    return out;
}

/**
 * 「要走到第 toIndex 步，是不是非经过第 fromIndex 步不可」（图论里的支配关系）。
 *
 * 引用和继承真正需要的是这个，**不是 `alwaysVisitedSteps`**。那个问的是「这一步人人必经吗」，
 * 对整份问卷成立才算数；可引用要的只是「**看得到引用它的那道题的人**，都答过来源题」。
 *
 * 上平台实测踩到的：27FW 那份问卷里「女性且买女士鞋履 → 从第 1 步直接跳到第 7 步」，
 * 于是第 3 步（多选场景）不是人人必经的，发布被拦下。可实际上第 4 步（继承它的那道题）
 * 也在被跳过的那一段里 —— 能走到第 4 步的人，必然经过了第 3 步，引用一点问题都没有。
 * 按「人人必经」判就是**误报**，而且挡掉的正是最典型的用法：一段题整体只给一部分人看。
 */
export function stepDominates(form: FormDef, fromIndex: number, toIndex: number): boolean {
    if (fromIndex === toIndex) return true;
    if (fromIndex === 0) return true; // 第 1 步是入口，谁都得从这儿进来
    // 把 fromIndex 从图里摘掉，看还能不能走到 toIndex：走不到 = 非经过它不可。
    const seen = new Set<number>([fromIndex]);
    const stack = [0];
    while (stack.length) {
        const i = stack.pop()!;
        if (i === toIndex) return false;
        if (seen.has(i)) continue;
        seen.add(i);
        for (const e of staticExits(form, i)) {
            if (e.kind === 'ending') continue;
            if (e.index === toIndex) return false;
            if (!seen.has(e.index)) stack.push(e.index);
        }
    }
    return true;
}

// ── 答案校验（前端即时提示 + 后端兜底，同一份规则） ───────────────────────

export type AnswerError =
    | 'required' | 'invalid_email' | 'invalid_phone' | 'invalid_number' | 'invalid_date'
    | 'too_few' | 'too_many' | 'too_short' | 'too_long' | 'out_of_range' | 'invalid_option' | 'other_required';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_RE = /^\+?[0-9\s\-()]{6,20}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** `YYYY-MM-DD` 且是日历上真实存在的日子（`Date.parse('2024-02-31')` 在 V8 里也算合法，不能靠它）。 */
function isRealDate(v: string): boolean {
    if (!DATE_RE.test(v)) return false;
    const [y, m, d] = v.split('-').map(Number) as [number, number, number];
    const dt = new Date(Date.UTC(y, m - 1, d));
    return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/**
 * 校验一道题的答案。`v` 为 undefined 表示未作答。
 * 返回 null 表示通过。`answers` 用来检查选项的追加填写（detailKey）。
 */
export function validateAnswer(q: Question, v: unknown, answers: Answers = {}): AnswerError | null {
    if (isEmptyAnswer(v)) return q.required ? 'required' : null;
    switch (q.type) {
        case 'single':
        case 'dropdown':
        case 'image':
        case 'multiple': {
            const multi = isMultiChoice(q);
            const arr = Array.isArray(v) ? v : [v];
            if (!multi && arr.length !== 1) return 'invalid_option';
            if (arr.some(x => typeof x !== 'string' || !q.options.some(o => o.value === x))) return 'invalid_option';
            for (const x of arr) {
                const o = q.options.find(o => o.value === x);
                if (o?.allowOther && !o.detailOptional && isEmptyAnswer(detailValue(answers, q, o))) return 'other_required';
            }
            if (q.type === 'multiple') {
                const solo = q.options.find(o => o.exclusive && arr.includes(o.value));
                if (solo) return arr.length === 1 ? null : 'invalid_option';
                if (q.minSelect && arr.length < q.minSelect) return 'too_few';
                if (q.maxSelect && arr.length > q.maxSelect) return 'too_many';
            }
            return null;
        }
        case 'nps':
        case 'rating':
        case 'scale': {
            const n = asNumber(v);
            const [lo, hi]: [number, number] = q.type === 'nps' ? [0, 10] : q.type === 'rating' ? [1, q.max] : [q.min, q.max];
            if (n === null || !Number.isInteger(n) || n < lo || n > hi) return 'out_of_range';
            return null;
        }
        case 'number': {
            const n = asNumber(v);
            if (n === null) return 'invalid_number';
            if ((q.min ?? null) !== null && n < q.min!) return 'out_of_range';
            if ((q.max ?? null) !== null && n > q.max!) return 'out_of_range';
            return null;
        }
        case 'matrix': {
            if (typeof v !== 'object' || Array.isArray(v)) return 'invalid_option';
            const m = v as Record<string, unknown>;
            for (const [row, col] of Object.entries(m)) {
                if (!q.rows.some(r => r.value === row) || !q.columns.some(c => c.value === col)) return 'invalid_option';
            }
            if (q.required && q.rows.some(r => !m[r.value])) return 'required';
            return null;
        }
        case 'text':
        case 'textarea': {
            if (typeof v !== 'string') return 'invalid_option';
            if (q.minLength && v.trim().length < q.minLength) return 'too_short';
            if (q.maxLength && v.length > q.maxLength) return 'too_long';
            return null;
        }
        case 'email':
            return typeof v === 'string' && EMAIL_RE.test(v.trim()) ? null : 'invalid_email';
        case 'phone':
            return typeof v === 'string' && PHONE_RE.test(v.trim()) ? null : 'invalid_phone';
        case 'date':
            return typeof v === 'string' && isRealDate(v) ? null : 'invalid_date';
        case 'consent':
            return v === true ? null : q.required ? 'required' : null;
    }
}

// ── 选项的追加填写 ────────────────────────────────────────────────────

/** 选项追加填写的内容存在哪个字段：`${题目 key}_${选项值}`（选项值是 other 时就是旧版的 `${key}_other`）。 */
export function detailKey(q: { key: string }, o: { value: string }): string {
    return `${q.key}_${o.value}`;
}

/**
 * 读某个选项追加填写的内容。兼容旧数据：旧版一题只有一个补充框、统一存在 `${key}_other`，
 * 所以题里只有一个选项开了追加填写时，新字段没有就回退到它。
 */
export function detailValue(answers: Answers, q: { key: string; options: ChoiceOption[] }, o: ChoiceOption): unknown {
    const v = answers[detailKey(q, o)];
    if (v !== undefined) return v;
    const withDetail = q.options.filter(x => x.allowOther);
    return withDetail.length === 1 && withDetail[0]!.value === o.value ? answers[`${q.key}_other`] : undefined;
}

// ── 翻译完成度 ────────────────────────────────────────────────────────

/** 表单里所有给填写者看的文字（按出现顺序），用于翻译进度与导出。 */
export function collectTexts(form: FormDef): Array<{ path: string; text: LText }> {
    const out: Array<{ path: string; text: LText }> = [];
    const add = (path: string, text: LText | undefined) => { if (text && Object.values(text).some(Boolean)) out.push({ path, text }); };
    add('title', form.title);
    add('description', form.description);
    form.steps.forEach((s, si) => {
        add(`steps.${si}.title`, s.title);
        add(`steps.${si}.description`, s.description);
        s.items.forEach((it, ii) => {
            const p = `steps.${si}.items.${ii}`;
            if (it.kind === 'note') { add(`${p}.content`, it.content); return; }
            add(`${p}.title`, it.title);
            add(`${p}.description`, it.description);
            if (hasOptions(it)) it.options.forEach((o, oi) => { add(`${p}.options.${oi}.label`, o.label); if (o.allowOther) add(`${p}.options.${oi}.detailPlaceholder`, o.detailPlaceholder); });
            if (it.type === 'nps' || it.type === 'scale') { add(`${p}.lowLabel`, it.lowLabel); add(`${p}.highLabel`, it.highLabel); }
            if (it.type === 'matrix') {
                it.rows.forEach((r, ri) => add(`${p}.rows.${ri}.label`, r.label));
                it.columns.forEach((c, ci) => add(`${p}.columns.${ci}.label`, c.label));
            }
            if ('placeholder' in it) add(`${p}.placeholder`, it.placeholder);
        });
    });
    const blocks = (p: string, b: PageBlocks) => {
        b.texts?.forEach((x, i) => add(`${p}.texts.${i}.text`, x.text));
        if (b.coupon) add(`${p}.coupon.label`, b.coupon.label);
        if (b.button) add(`${p}.button.label`, b.button.label);
        if (b.note) add(`${p}.note`, b.note);
    };
    if (form.welcome?.enabled) {
        if (!form.welcome.texts) { add('welcome.title', form.welcome.title); add('welcome.message', form.welcome.message); }
        add('welcome.startLabel', form.welcome.startLabel);
        blocks('welcome', form.welcome);
    }
    form.endings.forEach((e, ei) => {
        if (!e.texts) { add(`endings.${ei}.title`, e.title); add(`endings.${ei}.message`, e.message); }
        blocks(`endings.${ei}`, e);
    });
    return out;
}

export function translationStats(form: FormDef, locale: Locale): { total: number; done: number } {
    const all = collectTexts(form);
    return { total: all.length, done: all.filter(x => !!x.text[locale]).length };
}

// ── NPS ──────────────────────────────────────────────────────────────

export function npsGroup(score: number): 'detractor' | 'passive' | 'promoter' {
    return score <= 6 ? 'detractor' : score <= 8 ? 'passive' : 'promoter';
}
