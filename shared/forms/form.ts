/**
 * 表单定义 —— 编辑器（web）、填写页渲染器（runtime）、后端校验与统计（backend）共用。
 *
 * 一份表单 = 若干步骤（Step）+ 若干结束页（Ending）+ 外观 / 收集规则 / 自定义事件。
 * 所有给填写者看的文字都是 `LText`（按语言存译文），缺译文时回退到默认语言。
 *
 * ⚠️ 这是已发布表单的存储格式（D1 里存的就是它的 JSON）。只加字段、别改语义；
 *    新字段一律可选，旧数据读进来要能用 `normalizeForm` 补齐。
 */

// ── 语言 ─────────────────────────────────────────────────────────────

export const LOCALES = ['zh-CN', 'en-US', 'ja-JP', 'ko-KR', 'de-DE', 'fr-FR'] as const;
export type Locale = (typeof LOCALES)[number];

export const LOCALE_NAMES: Record<Locale, string> = {
    'zh-CN': '简体中文',
    'en-US': 'English',
    'ja-JP': '日本語',
    'ko-KR': '한국어',
    'de-DE': 'Deutsch',
    'fr-FR': 'Français'
};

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
}

export interface ChoiceQuestion extends QuestionBase {
    type: 'single' | 'dropdown';
    options: ChoiceOption[];
    randomize?: boolean;
}

export interface MultipleQuestion extends QuestionBase {
    type: 'multiple';
    options: ChoiceOption[];
    minSelect?: number | null;
    maxSelect?: number | null;
    randomize?: boolean;
}

export interface ImageQuestion extends QuestionBase {
    type: 'image';
    options: ChoiceOption[];
    multiple: boolean;
    showLabels: boolean;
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
    /** 本步结束后的跳转规则，自上而下命中第一条即停；都不命中去下一步（最后一步之后去第一个结束页）。 */
    logic: LogicRule[];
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
    /** 表单、步骤、题目标题下方的说明文字。缺省 = 显示；关掉后全部不显示（说明内容保留）。 */
    showDescriptions?: boolean;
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

export interface ForwardHeader {
    name: string;
    value: string;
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
    /** 未提交的填写进度保存在访客浏览器里，7 天内回来可继续。 */
    saveProgress: boolean;
    /** 提交接口要求 `x-submit-key` 请求头（Kumi：密钥在发布设置里生成，只存哈希）。 */
    requireKey: boolean;
    /** 允许从浏览器提交的来源（`https://a.com`、`https://*.a.com`）。空 = 只允许表单自己的页面。 */
    allowedOrigins: string[];
    /** 保存成功后，由填写者的浏览器再转发一份到这里。失败不影响保存。 */
    forward: {
        enabled: boolean;
        url: string;
        method: 'POST' | 'PUT';
        headers: ForwardHeader[];
    };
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
export const EVENT_NAME_PATTERN = /^[A-Za-z][\w:.\-]{0,63}$/;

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
    for (const { q } of allQuestions(form)) {
        const base = (q.name?.trim() || ptx(q.title, form.defaultLocale, form.defaultLocale).trim() || q.key).replace(/\s+/g, ' ').slice(0, 120);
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

/** 内置默认文字：六种可选语言都要有，免得韩 / 德 / 法语的表单里冒出中文。 */
const L = (zh: string, en: string, ja: string, ko: string, de: string, fr: string): LText =>
    ({ 'zh-CN': zh, 'en-US': en, 'ja-JP': ja, 'ko-KR': ko, 'de-DE': de, 'fr-FR': fr });

/** 新建同意条款时的默认文字：带隐私政策和利用规约两个示例链接，用户把地址换成自己的。 */
export const CONSENT_EXAMPLE: LText = L(
    '我已阅读并同意[隐私政策](https://example.com/privacy)和[利用规约](https://example.com/terms)',
    'I have read and agree to the [Privacy Policy](https://example.com/privacy) and [Terms of Use](https://example.com/terms)',
    '[プライバシーポリシー](https://example.com/privacy)と[利用規約](https://example.com/terms)に同意します',
    '[개인정보처리방침](https://example.com/privacy) 및 [이용약관](https://example.com/terms)을 읽었으며 이에 동의합니다',
    'Ich habe die [Datenschutzerklärung](https://example.com/privacy) und die [Nutzungsbedingungen](https://example.com/terms) gelesen und stimme ihnen zu',
    'J’ai lu et j’accepte la [politique de confidentialité](https://example.com/privacy) et les [conditions d’utilisation](https://example.com/terms)'
);

/** 新加「其他」选项时的默认文字（用户可以改成别的说法）。 */
export const OTHER_LABEL: LText = L('其他', 'Other', 'その他', '기타', 'Sonstiges', 'Autre');

function opts(...labels: Array<[string, LText]>): ChoiceOption[] {
    return labels.map(([value, label]) => ({ id: newId('o'), value, label }));
}

/** 新建一道题的默认内容。key 由调用方给（通常是 nextKey(form)）。 */
export function createQuestion(type: QuestionType, key: string): Question {
    const base = { kind: 'question' as const, id: newId('q'), key, required: false };
    switch (type) {
        case 'single':
        case 'dropdown':
            return { ...base, type, title: L('请选择一项', 'Choose one', '1 つ選んでください', '하나를 선택해 주세요', 'Bitte wählen Sie eine Option', 'Veuillez choisir une option'),
                options: opts(['option_1', L('选项 1', 'Option 1', '選択肢 1', '선택지 1', 'Option 1', 'Option 1')], ['option_2', L('选项 2', 'Option 2', '選択肢 2', '선택지 2', 'Option 2', 'Option 2')], ['option_3', L('选项 3', 'Option 3', '選択肢 3', '선택지 3', 'Option 3', 'Option 3')]) };
        case 'multiple':
            return { ...base, type, title: L('可多选', 'Choose all that apply', '当てはまるものをすべて選んでください', '해당하는 항목을 모두 선택해 주세요', 'Wählen Sie alle zutreffenden Optionen', 'Sélectionnez toutes les réponses applicables'), minSelect: null, maxSelect: null,
                options: opts(['option_1', L('选项 1', 'Option 1', '選択肢 1', '선택지 1', 'Option 1', 'Option 1')], ['option_2', L('选项 2', 'Option 2', '選択肢 2', '선택지 2', 'Option 2', 'Option 2')], ['option_3', L('选项 3', 'Option 3', '選択肢 3', '선택지 3', 'Option 3', 'Option 3')]) };
        case 'image':
            return { ...base, type, title: L('选择一张图片', 'Pick an image', '画像を選んでください', '이미지를 선택해 주세요', 'Wählen Sie ein Bild', 'Choisissez une image'), multiple: false, showLabels: true,
                options: opts(['image_1', L('图片 1', 'Image 1', '画像 1', '이미지 1', 'Bild 1', 'Image 1')], ['image_2', L('图片 2', 'Image 2', '画像 2', '이미지 2', 'Bild 2', 'Image 2')]) };
        case 'nps':
            return { ...base, type, title: L('您向朋友或同事推荐我们的可能性有多大？', 'How likely are you to recommend us to a friend or colleague?', '友人や同僚に勧める可能性はどのくらいありますか？', '친구나 동료에게 저희를 추천할 가능성은 얼마나 됩니까?', 'Wie wahrscheinlich ist es, dass Sie uns einem Freund oder Kollegen empfehlen?', 'Quelle est la probabilité que vous nous recommandiez à un ami ou un collègue ?'),
                lowLabel: L('完全不可能', 'Not at all likely', 'まったく勧めない', '전혀 추천하지 않음', 'Sehr unwahrscheinlich', 'Pas du tout probable'), highLabel: L('非常可能', 'Extremely likely', 'ぜひ勧めたい', '적극 추천함', 'Sehr wahrscheinlich', 'Très probable') };
        case 'rating':
            return { ...base, type, title: L('请打分', 'Rate it', '評価してください', '평가해 주세요', 'Bitte bewerten Sie', 'Veuillez noter'), max: 5 };
        case 'scale':
            return { ...base, type, title: L('您的同意程度', 'How much do you agree?', 'どの程度そう思いますか？', '얼마나 동의하십니까?', 'Wie sehr stimmen Sie zu?', 'Dans quelle mesure êtes-vous d’accord ?'), min: 1, max: 5,
                lowLabel: L('非常不同意', 'Strongly disagree', 'まったくそう思わない', '전혀 동의하지 않음', 'Stimme überhaupt nicht zu', 'Pas du tout d’accord'), highLabel: L('非常同意', 'Strongly agree', 'とてもそう思う', '매우 동의함', 'Stimme voll und ganz zu', 'Tout à fait d’accord') };
        case 'matrix':
            return { ...base, type, title: L('请评价以下方面', 'Please rate the following', '以下の項目を評価してください', '다음 항목을 평가해 주세요', 'Bitte bewerten Sie Folgendes', 'Veuillez évaluer les éléments suivants'),
                rows: [
                    { id: newId('r'), value: 'row_1', label: L('方面 1', 'Aspect 1', '項目 1', '항목 1', 'Aspekt 1', 'Aspect 1') },
                    { id: newId('r'), value: 'row_2', label: L('方面 2', 'Aspect 2', '項目 2', '항목 2', 'Aspekt 2', 'Aspect 2') }
                ],
                columns: [
                    { id: newId('c'), value: '1', label: L('非常不满意', 'Very dissatisfied', '非常に不満', '매우 불만족', 'Sehr unzufrieden', 'Très insatisfait') },
                    { id: newId('c'), value: '2', label: L('不满意', 'Dissatisfied', '不満', '불만족', 'Unzufrieden', 'Insatisfait') },
                    { id: newId('c'), value: '3', label: L('一般', 'Neutral', 'どちらでもない', '보통', 'Neutral', 'Neutre') },
                    { id: newId('c'), value: '4', label: L('满意', 'Satisfied', '満足', '만족', 'Zufrieden', 'Satisfait') },
                    { id: newId('c'), value: '5', label: L('非常满意', 'Very satisfied', '非常に満足', '매우 만족', 'Sehr zufrieden', 'Très satisfait') }
                ] };
        case 'text':
            return { ...base, type, title: L('请填写', 'Your answer', 'ご記入ください', '입력해 주세요', 'Ihre Antwort', 'Votre réponse'), minLength: null, maxLength: null };
        case 'textarea':
            return { ...base, type, title: L('还有什么想告诉我们的？', 'Anything else you want to tell us?', 'ほかにご意見はありますか？', '그 밖에 하고 싶은 말씀이 있으신가요?', 'Möchten Sie uns noch etwas mitteilen?', 'Souhaitez-vous ajouter quelque chose ?'), minLength: null, maxLength: 2000 };
        case 'email':
            return { ...base, type, title: L('邮箱', 'Email', 'メールアドレス', '이메일', 'E-Mail', 'E-mail'), placeholder: L('name@example.com', 'name@example.com', 'name@example.com', 'name@example.com', 'name@example.com', 'name@example.com') };
        case 'phone':
            return { ...base, type, title: L('手机号', 'Phone number', '電話番号', '전화번호', 'Telefonnummer', 'Numéro de téléphone') };
        case 'number':
            return { ...base, type, title: L('请填写数字', 'Enter a number', '数値を入力してください', '숫자를 입력해 주세요', 'Geben Sie eine Zahl ein', 'Saisissez un nombre'), min: null, max: null };
        case 'date':
            return { ...base, type, title: L('请选择日期', 'Pick a date', '日付を選んでください', '날짜를 선택해 주세요', 'Wählen Sie ein Datum', 'Choisissez une date') };
        case 'consent':
            return { ...base, type, required: true, title: { ...CONSENT_EXAMPLE } };
    }
}

export function createNote(): NoteBlock {
    return { kind: 'note', id: newId('n'), content: L('在这里写说明文字。', 'Write a note here.', 'ここに説明を書きます。', '여기에 설명을 입력하세요.', 'Schreiben Sie hier einen Hinweis.', 'Rédigez une note ici.') };
}

export function createStep(n: number): Step {
    return { id: newId('s'), title: L(`第 ${n} 步`, `Step ${n}`, `ステップ ${n}`, `${n}단계`, `Schritt ${n}`, `Étape ${n}`), items: [], logic: [] };
}

export function createEnding(): Ending {
    return { id: newId('e'), title: L('感谢填写！', 'Thank you!', 'ご回答ありがとうございました！', '응답해 주셔서 감사합니다!', 'Vielen Dank!', 'Merci !'),
        message: L('你的回答已提交。', 'Your response has been recorded.', '回答を送信しました。', '응답이 제출되었습니다.', 'Ihre Antwort wurde gespeichert.', 'Votre réponse a bien été enregistrée.'), redirectUrl: null };
}

export function createWelcome(): Welcome {
    return {
        enabled: true,
        title: L('欢迎参与调研', 'Welcome to our survey', 'アンケートへのご協力のお願い', '설문에 참여해 주셔서 감사합니다', 'Willkommen zu unserer Umfrage', 'Bienvenue dans notre enquête'),
        message: L('大约需要 3 分钟。你的回答会帮助我们做得更好。', 'It takes about 3 minutes. Your answers help us improve.', '所要時間は約 3 分です。いただいた回答はサービス改善に活用します。', '약 3분 정도 걸립니다. 응답은 서비스 개선에 활용됩니다.', 'Dauert etwa 3 Minuten. Ihre Antworten helfen uns, besser zu werden.', 'Cela prend environ 3 minutes. Vos réponses nous aident à nous améliorer.')
    };
}

/** 各展示块的默认文字（打开开关时填进去，用户再改）。 */
export const BLOCK_DEFAULTS = {
    couponLabel: L('优惠码：', 'CODE:', 'クーポンコード：', '쿠폰 코드:', 'CODE:', 'CODE :'),
    buttonLabel: L('去购物', 'SHOP NOW', '今すぐ買い物する', '지금 쇼핑하기', 'JETZT EINKAUFEN', 'J’EN PROFITE'),
    note: L('无最低消费，任意订单可用。', 'No minimum spend. Valid on any order.', '最低購入金額なし。すべてのご注文に使えます。', '최소 구매 금액 없음. 모든 주문에 사용 가능.', 'Kein Mindestbestellwert. Gilt für jede Bestellung.', 'Sans minimum d’achat. Valable sur toute commande.')
};

export function defaultTheme(): Theme {
    return { accent: '#25AC00', radius: 'md', showProgress: true, showNumbers: true, showLanguageSwitcher: false, showBranding: true };
}

export function defaultSettings(): Settings {
    return {
        localeDetection: 'browser', closesAt: null, maxResponses: null, oncePerBrowser: true,
        submitMode: 'final', saveProgress: true, requireKey: false, allowedOrigins: [],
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
        title: title ? { [locale]: title } : L('未命名表单', 'Untitled form', '無題のフォーム', '제목 없는 설문', 'Unbenanntes Formular', 'Formulaire sans titre'),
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
    const q = raw.userTags === undefined ? raw : { ...raw, userTags: normalizeUserTags(raw.userTags) };
    switch (q.type) {
        case 'single': case 'dropdown':
            // 「不与其他选项同时选中」只对多选有意义。
            return { ...q, options: normalizeOptions(q.options ?? []).map(o => (o.exclusive ? (({ exclusive: _e, ...r }) => r)(o) : o)) };
        case 'multiple': {
            const options = normalizeOptions(q.options ?? []);
            const n = Math.max(1, options.length);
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

export function normalizeForm(raw: FormDef): FormDef {
    const f = { ...raw };
    f.schema = 1;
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

export function evaluateRule(r: LogicRule, form: FormDef, answers: Answers): boolean {
    if (!r.conditions.length) return false;
    return r.match === 'all'
        ? r.conditions.every(c => evaluateCondition(c, form, answers))
        : r.conditions.some(c => evaluateCondition(c, form, answers));
}

export type NextTarget = { kind: 'step'; index: number } | { kind: 'ending'; id: string };

/** 第 stepIndex 步结束后去哪。 */
export function resolveNext(form: FormDef, stepIndex: number, answers: Answers): NextTarget {
    const step = form.steps[stepIndex];
    for (const r of step?.logic ?? []) {
        if (!evaluateRule(r, form, answers)) continue;
        const si = form.steps.findIndex(s => s.id === r.goTo);
        if (si >= 0) return { kind: 'step', index: si };
        if (form.endings.some(e => e.id === r.goTo)) return { kind: 'ending', id: r.goTo };
    }
    if (stepIndex + 1 < form.steps.length) return { kind: 'step', index: stepIndex + 1 };
    return { kind: 'ending', id: form.endings[0]?.id ?? '' };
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
