/**
 * AI 报告：AI 规划分析（AnalysisSpec）→ 程序按原始答卷计算（computeAnalysis）→ AI 解读结果。
 *
 * 数字一律由这里算，模型只负责「分析什么」和「怎么解读」：模型直接对原始数据做统计容易算错。
 * 统计方法按数据类型选：数值比较用均值 ± 95% 置信区间；两组用 Welch t 检验、多组用单因素方差分析；
 * 同一批人回答的两道题用配对 t 检验；两个分类变量用卡方检验 + Cramér's V；两个数值用 Pearson 相关。
 */

import { allQuestions, tx, ptx, type Answers, type FormDef, type Question } from './form.ts';

// ── 变量：把题目摊平成可分析的列 ────────────────────────────────────────

export type VarKind = 'number' | 'category' | 'multi';

export interface Variable {
    /** 题目 key；矩阵的行是 `key.行值`；元数据是 `@locale` / `@device` / `@channel`。 */
    id: string;
    label: string;
    kind: VarKind;
    /** 分类 / 多选的取值 → 显示名。 */
    options?: Array<{ value: string; label: string }>;
    /** 数值的量程（量表、NPS、矩阵列数）。 */
    min?: number;
    max?: number;
    /** 这一列有多少人作答（AI 规划时参考，避免分析没人答的题）。 */
    n: number;
    /** 来自哪道题（同一道题的多个矩阵行共享）。 */
    question: string;
}

export interface Row {
    answers: Answers;
    locale: string | null;
    device: string;
    channel: string;
}

const META: Array<{ id: string; label: string; field: keyof Row }> = [
    { id: '@locale', label: '填写语言', field: 'locale' },
    { id: '@device', label: '设备', field: 'device' },
    { id: '@channel', label: '填写渠道', field: 'channel' }
];

/** 「不知道 / わからない / N/A」这类列不计分（不能当成最高分）。 */
export function isNonScored(label: string): boolean {
    // i18n-ignore：认「不知道」类列（快路：没命中只是这一列照常计分）
    return /わからない|分からない|不知道|不清楚|不适用|該当なし|don.?t know|not sure|n\/a/i.test(label);
}

function num(v: unknown): number | null {
    if (typeof v === 'number' && Number.isFinite(v)) return v;
    if (typeof v === 'string' && /^\s*-?\d+(\.\d+)?\s*$/.test(v)) return Number(v);
    return null;
}

/** 所有可分析的变量。文本题只有在大多数回答都是数字时（如「年龄」）才当数值变量。 */
export function variablesOf(def: FormDef, rows: Row[]): Variable[] {
    const L = (t: Parameters<typeof tx>[0]) => tx(t, def.defaultLocale, def.defaultLocale);
    const out: Variable[] = [];
    const count = (get: (a: Answers) => unknown) => rows.filter(r => { const v = get(r.answers); return v !== undefined && v !== null && v !== ''; }).length;
    for (const { q } of allQuestions(def)) {
        const title = L(q.title);
        switch (q.type) {
            case 'nps': out.push({ id: q.key, label: title, kind: 'number', min: 0, max: 10, n: count(a => a[q.key]), question: q.key }); break;
            case 'rating': out.push({ id: q.key, label: title, kind: 'number', min: 1, max: q.max, n: count(a => a[q.key]), question: q.key }); break;
            case 'scale': out.push({ id: q.key, label: title, kind: 'number', min: q.min, max: q.max, n: count(a => a[q.key]), question: q.key }); break;
            case 'number': out.push({ id: q.key, label: title, kind: 'number', n: count(a => a[q.key]), question: q.key }); break;
            case 'single': case 'dropdown': case 'image':
                out.push({ id: q.key, label: title, kind: q.type === 'image' && q.multiple ? 'multi' : 'category', options: q.options.map(o => ({ value: o.value, label: L(o.label) })), n: count(a => a[q.key]), question: q.key });
                break;
            case 'multiple':
                out.push({ id: q.key, label: title, kind: 'multi', options: q.options.map(o => ({ value: o.value, label: L(o.label) })), n: count(a => a[q.key]), question: q.key });
                break;
            case 'matrix':
                for (const r of q.rows) {
                    const id = `${q.key}.${r.value}`;
                    const scored = q.columns.filter(c => !isNonScored(L(c.label)));
                    out.push({
                        id, label: `${title} — ${L(r.label)}`, kind: 'number', min: 1, max: scored.length,
                        options: q.columns.map(c => ({ value: c.value, label: L(c.label) })),
                        n: count(a => (a[q.key] as Record<string, string> | undefined)?.[r.value]), question: q.key
                    });
                }
                break;
            case 'text': case 'textarea': {
                const vals = rows.map(r => r.answers[q.key]).filter(v => typeof v === 'string' && v.trim());
                const numeric = vals.filter(v => num(v) !== null).length;
                if (vals.length >= 5 && numeric / vals.length >= 0.8) {
                    out.push({ id: q.key, label: title, kind: 'number', n: numeric, question: q.key });
                } else {
                    // 取值不多的短文本（如出身地、职业）当分类变量，AI 可以用 recode 把它归成几组再比较。
                    const uniq = [...new Set(vals.map(v => String(v).trim()))];
                    if (vals.length >= 5 && uniq.length <= 40 && uniq.every(u => u.length <= 20)) {
                        out.push({ id: q.key, label: title, kind: 'category', options: uniq.map(u => ({ value: u, label: u })), n: vals.length, question: q.key });
                    }
                }
                break;
            }
            default: break;
        }
    }
    for (const m of META) {
        const values = [...new Set(rows.map(r => String(r[m.field] ?? '')).filter(Boolean))];
        if (values.length > 1) out.push({ id: m.id, label: m.label, kind: 'category', options: values.map(v => ({ value: v, label: v })), n: rows.length, question: m.id });
    }
    return out;
}

/** 某一行在某变量上的值。matrix 行按列序号计分（1..n）。 */
export function valueOf(v: Variable, r: Row, def: FormDef): number | string | string[] | null {
    if (v.id.startsWith('@')) {
        const m = META.find(x => x.id === v.id);
        return m ? (r[m.field] as string | null) ?? null : null;
    }
    const dot = v.id.indexOf('.');
    if (dot > 0) {
        const key = v.id.slice(0, dot), row = v.id.slice(dot + 1);
        const cell = (r.answers[key] as Record<string, string> | undefined)?.[row];
        if (cell === undefined) return null;
        const q = allQuestions(def).find(x => x.q.key === key)?.q;
        if (q?.type !== 'matrix') return num(cell);
        const scored = q.columns.filter(c => !isNonScored(tx(c.label, def.defaultLocale, def.defaultLocale)));
        const idx = scored.findIndex(c => c.value === cell);
        return idx >= 0 ? idx + 1 : null;
    }
    const a = r.answers[v.id];
    if (a === undefined || a === null || a === '') return null;
    if (v.kind === 'number') return num(a);
    if (v.kind === 'multi') return Array.isArray(a) ? a : typeof a === 'string' ? [a] : null;
    return typeof a === 'string' ? a : String(a);
}

// ── 分析规格（AI 产出）───────────────────────────────────────────────

export type AnalysisSpec =
    /** 比较多个数值变量的均值。categories × series 排成一张图（如 折扣率 × 商品）。 */
    | { id: string; type: 'means'; title: string; chart: 'line' | 'bar'; xLabel?: string; categories: string[]; series: Array<{ name: string; vars: string[] }> }
    /** 按分组变量比较一个或几个数值变量的均值（如 按性别比较幸福度）。 */
    | { id: string; type: 'group'; title: string; by: string; vars: string[]; bins?: number[]; recode?: Recode }
    /** 两个分类变量的交叉表。 */
    | { id: string; type: 'crosstab'; title: string; row: string; col: string; rowBins?: number[]; rowRecode?: Recode }
    /** 数值变量之间的相关。 */
    | { id: string; type: 'correlation'; title: string; vars: string[] }
    /** 单个变量的分布。 */
    | { id: string; type: 'distribution'; title: string; var: string; bins?: number[] };

/**
 * 把分类取值归成几组：map 是「原值 → 组名」，没列出的值归到 other（不给 other 就丢掉）。
 * 例：出身地 → {"中国":"海外","台湾":"海外",…}，other = "日本国内"。
 */
export interface Recode { map: Record<string, string>; other?: string }

// ── 统计工具 ─────────────────────────────────────────────────────────

function mean(xs: number[]): number { return xs.reduce((s, x) => s + x, 0) / xs.length; }
function variance(xs: number[]): number { const m = mean(xs); return xs.length > 1 ? xs.reduce((s, x) => s + (x - m) ** 2, 0) / (xs.length - 1) : 0; }

function logGamma(z: number): number {
    const c = [76.18009172947146, -86.50532032941677, 24.01409824083091, -1.231739572450155, 0.1208650973866179e-2, -0.5395239384953e-5];
    let x = z, y = z, tmp = x + 5.5;
    tmp -= (x + 0.5) * Math.log(tmp);
    let ser = 1.000000000190015;
    for (const k of c) ser += k / ++y;
    return -tmp + Math.log(2.5066282746310005 * ser / x);
}

/** 正则化不完全 Beta 函数 I_x(a, b)（连分式，Numerical Recipes）。 */
function betaI(x: number, a: number, b: number): number {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    const bt = Math.exp(logGamma(a + b) - logGamma(a) - logGamma(b) + a * Math.log(x) + b * Math.log(1 - x));
    const cf = (x: number, a: number, b: number) => {
        let m2: number, aa: number, del: number;
        const qab = a + b, qap = a + 1, qam = a - 1;
        let c = 1, d = 1 - qab * x / qap;
        if (Math.abs(d) < 1e-30) d = 1e-30;
        d = 1 / d;
        let h = d;
        for (let m = 1; m <= 200; m++) {
            m2 = 2 * m;
            aa = m * (b - m) * x / ((qam + m2) * (a + m2));
            d = 1 + aa * d; if (Math.abs(d) < 1e-30) d = 1e-30;
            c = 1 + aa / c; if (Math.abs(c) < 1e-30) c = 1e-30;
            d = 1 / d; h *= d * c;
            aa = -(a + m) * (qab + m) * x / ((a + m2) * (qap + m2));
            d = 1 + aa * d; if (Math.abs(d) < 1e-30) d = 1e-30;
            c = 1 + aa / c; if (Math.abs(c) < 1e-30) c = 1e-30;
            d = 1 / d; del = d * c; h *= del;
            if (Math.abs(del - 1) < 3e-7) break;
        }
        return h;
    };
    return x < (a + 1) / (a + b + 2) ? bt * cf(x, a, b) / a : 1 - bt * cf(1 - x, b, a) / b;
}

/** 正则化不完全 Gamma 函数 P(a, x)。 */
function gammaP(a: number, x: number): number {
    if (x <= 0) return 0;
    if (x < a + 1) {
        let ap = a, sum = 1 / a, del = sum;
        for (let n = 0; n < 300; n++) { ap++; del *= x / ap; sum += del; if (Math.abs(del) < Math.abs(sum) * 3e-9) break; }
        return sum * Math.exp(-x + a * Math.log(x) - logGamma(a));
    }
    let b = x + 1 - a, c = 1 / 1e-30, d = 1 / b, h = d;
    for (let i = 1; i < 300; i++) {
        const an = -i * (i - a); b += 2;
        d = an * d + b; if (Math.abs(d) < 1e-30) d = 1e-30;
        c = b + an / c; if (Math.abs(c) < 1e-30) c = 1e-30;
        d = 1 / d; const del = d * c; h *= del;
        if (Math.abs(del - 1) < 3e-9) break;
    }
    return 1 - Math.exp(-x + a * Math.log(x) - logGamma(a)) * h;
}

/** t 分布双侧 p 值。 */
export function tTestP(t: number, df: number): number { return df > 0 ? betaI(df / (df + t * t), df / 2, 0.5) : 1; }
/** F 分布右尾 p 值。 */
function fTestP(f: number, d1: number, d2: number): number { return f > 0 ? betaI(d2 / (d2 + d1 * f), d2 / 2, d1 / 2) : 1; }
/** 卡方分布右尾 p 值。 */
function chiP(x: number, df: number): number { return df > 0 ? 1 - gammaP(df / 2, x / 2) : 1; }

/** t 分布 97.5% 分位数（二分法求逆）。 */
function tCrit(df: number): number {
    if (df <= 0) return NaN;
    let lo = 0, hi = 50;
    for (let i = 0; i < 60; i++) { const m = (lo + hi) / 2; if (tTestP(m, df) > 0.05) lo = m; else hi = m; }
    return (lo + hi) / 2;
}

export interface Cell { mean: number | null; n: number; sd: number | null; ciLow: number | null; ciHigh: number | null }

function cell(xs: number[]): Cell {
    if (!xs.length) return { mean: null, n: 0, sd: null, ciLow: null, ciHigh: null };
    const m = mean(xs), sd = Math.sqrt(variance(xs));
    const half = xs.length > 1 ? tCrit(xs.length - 1) * sd / Math.sqrt(xs.length) : null;
    return { mean: m, n: xs.length, sd, ciLow: half === null ? null : m - half, ciHigh: half === null ? null : m + half };
}

export interface Test {
    name: string;
    statistic: number;
    df: string;
    p: number;
    /** 效应量（Cohen's d / η² / Cramér's V / r）。 */
    effect?: { name: string; value: number };
    note?: string;
    /** 给普通人看的差值：两组 / 前后的平均分之差（方差分析是最高与最低组之差）。卡方检验没有。 */
    diff?: number;
    /** 最小的组有多少人（判断「样本少，仅供参考」）。 */
    minN?: number;
}

export type Verdict = 'clear' | 'small' | 'none';

/**
 * 把检验结果翻成普通人能懂的判断：
 *   clear = 差异明显（p < .05 且效应量至少中等）；small = 有差异但幅度小；none = 看不出差异。
 * 效应量的中等门槛按惯例：Cohen's d ≥ 0.5、η² ≥ 0.06、Cramér's V ≥ 0.3。
 */
export function verdictOf(t: Test): { verdict: Verdict; fewSamples: boolean } {
    const fewSamples = (t.minN !== undefined && t.minN < 30) || !!t.note;
    if (t.p >= 0.05) return { verdict: 'none', fewSamples };
    const e = t.effect ? Math.abs(t.effect.value) : null;
    const medium = !t.effect ? true
        : t.effect.name.includes('η') ? e! >= 0.06
        : t.effect.name.includes('Cram') ? e! >= 0.3
        : e! >= 0.5;
    return { verdict: medium ? 'clear' : 'small', fewSamples };
}

function welch(a: number[], b: number[]): Test | null {
    if (a.length < 2 || b.length < 2) return null;
    const va = variance(a) / a.length, vb = variance(b) / b.length;
    if (va + vb === 0) return null;
    const t = (mean(a) - mean(b)) / Math.sqrt(va + vb);
    const df = (va + vb) ** 2 / (va ** 2 / (a.length - 1) + vb ** 2 / (b.length - 1));
    const sp = Math.sqrt(((a.length - 1) * variance(a) + (b.length - 1) * variance(b)) / (a.length + b.length - 2));
    return { name: "Welch t 检验", statistic: t, df: df.toFixed(1), p: tTestP(t, df), effect: sp ? { name: "Cohen's d", value: (mean(a) - mean(b)) / sp } : undefined, diff: mean(a) - mean(b), minN: Math.min(a.length, b.length) };
}

function paired(a: Array<number | null>, b: Array<number | null>): Test | null {
    const d: number[] = [];
    a.forEach((x, i) => { const y = b[i]; if (x !== null && y !== null && y !== undefined) d.push(x - y); });
    if (d.length < 3) return null;
    const sd = Math.sqrt(variance(d));
    if (!sd) return null;
    const t = mean(d) / (sd / Math.sqrt(d.length));
    return { name: '配对 t 检验', statistic: t, df: String(d.length - 1), p: tTestP(t, d.length - 1), effect: { name: "Cohen's dz", value: mean(d) / sd }, diff: mean(d), minN: d.length };
}

function anova(groups: number[][]): Test | null {
    const gs = groups.filter(g => g.length >= 2);
    if (gs.length < 2) return null;
    const all = gs.flat(), gm = mean(all);
    const ssb = gs.reduce((s, g) => s + g.length * (mean(g) - gm) ** 2, 0);
    const ssw = gs.reduce((s, g) => s + g.reduce((t, x) => t + (x - mean(g)) ** 2, 0), 0);
    const d1 = gs.length - 1, d2 = all.length - gs.length;
    if (!ssw || d2 <= 0) return null;
    const f = (ssb / d1) / (ssw / d2);
    const ms = gs.map(mean);
    return { name: '单因素方差分析', statistic: f, df: `${d1}, ${d2}`, p: fTestP(f, d1, d2), effect: { name: 'η²', value: ssb / (ssb + ssw) }, diff: Math.max(...ms) - Math.min(...ms), minN: Math.min(...gs.map(g => g.length)) };
}

function pearson(a: Array<number | null>, b: Array<number | null>): { r: number; n: number; p: number } | null {
    const xs: number[] = [], ys: number[] = [];
    a.forEach((x, i) => { const y = b[i]; if (x !== null && y !== null && y !== undefined) { xs.push(x); ys.push(y); } });
    if (xs.length < 4) return null;
    const mx = mean(xs), my = mean(ys);
    let sxy = 0, sxx = 0, syy = 0;
    xs.forEach((x, i) => { sxy += (x - mx) * (ys[i]! - my); sxx += (x - mx) ** 2; syy += (ys[i]! - my) ** 2; });
    if (!sxx || !syy) return null;
    const r = sxy / Math.sqrt(sxx * syy);
    const t = r * Math.sqrt((xs.length - 2) / Math.max(1e-12, 1 - r * r));
    return { r, n: xs.length, p: tTestP(t, xs.length - 2) };
}

// ── 计算 ─────────────────────────────────────────────────────────────

export type AnalysisResult =
    | { id: string; type: 'means'; title: string; chart: 'line' | 'bar'; xLabel?: string; categories: string[]; series: Array<{ name: string; cells: Cell[]; labels: string[] }>; tests: Array<{ label: string; test: Test }>; yMax?: number }
    | { id: string; type: 'group'; title: string; byLabel: string; groups: string[]; vars: Array<{ label: string; cells: Cell[]; test: Test | null }>; yMax?: number }
    | { id: string; type: 'crosstab'; title: string; rowLabel: string; colLabel: string; rows: string[]; cols: string[]; counts: number[][]; test: Test | null }
    | { id: string; type: 'correlation'; title: string; vars: string[]; r: Array<Array<number | null>>; n: number[][]; p: Array<Array<number | null>> }
    | { id: string; type: 'distribution'; title: string; varLabel: string; buckets: Array<{ label: string; count: number }>; stats: Cell | null }
    | { id: string; type: 'error'; title: string; message: string };

/** 量表类变量的满分（纵轴上限用）；有一个没有量程就不限。 */
function scaleMax(vs: Variable[]): number | undefined {
    if (!vs.length || vs.some(v => v.max === undefined)) return undefined;
    return Math.max(...vs.map(v => v.max!));
}

/** 数值按断点分组：bins = [20, 30, 40] → 「<20」「20–29」「30–39」「≥40」。 */
function binLabel(x: number, bins: number[]): string {
    const sorted = [...bins].sort((a, b) => a - b);
    if (x < sorted[0]!) return `<${sorted[0]}`;
    for (let i = 1; i < sorted.length; i++) if (x < sorted[i]!) return `${sorted[i - 1]}–${sorted[i]! - 1}`;
    return `≥${sorted[sorted.length - 1]}`;
}
function binOrder(bins: number[]): string[] {
    const s = [...bins].sort((a, b) => a - b);
    return [`<${s[0]}`, ...s.slice(1).map((b, i) => `${s[i]}–${b - 1}`), `≥${s[s.length - 1]}`];
}

export function computeAnalysis(spec: AnalysisSpec, def: FormDef, vars: Variable[], rows: Row[]): AnalysisResult {
    const byId = new Map(vars.map(v => [v.id, v]));
    const need = (id: string, kinds?: VarKind[]): Variable => {
        const v = byId.get(id);
        if (!v) throw new Error(`没有变量 ${id}`);
        if (kinds && !kinds.includes(v.kind)) throw new Error(`变量 ${id} 的类型是 ${v.kind}，不适合这种分析`);
        return v;
    };
    const nums = (v: Variable) => rows.map(r => valueOf(v, r, def) as number | null);
    const groupKey = (v: Variable, r: Row, bins?: number[], recode?: Recode): string[] => {
        const x = valueOf(v, r, def);
        if (x === null) return [];
        if (v.kind === 'number' && typeof x === 'number') return [bins?.length ? binLabel(x, bins) : String(x)];
        const label = (val: string) => v.options?.find(o => o.value === val)?.label ?? val;
        const labels = Array.isArray(x) ? x.map(label) : [label(String(x))];
        if (!recode?.map) return labels;
        return labels.flatMap(l => {
            const hit = recode.map[l] ?? Object.entries(recode.map).find(([k]) => k.trim().toLowerCase() === l.trim().toLowerCase())?.[1];
            return hit ? [hit] : recode.other ? [recode.other] : [];
        });
    };
    const order = (v: Variable, bins?: number[], recode?: Recode): string[] | null =>
        recode?.map ? [...new Set([...Object.values(recode.map), ...(recode.other ? [recode.other] : [])])]
        : v.kind === 'number' ? (bins?.length ? binOrder(bins) : null) : v.options?.map(o => o.label) ?? null;

    try {
        switch (spec.type) {
            case 'means': {
                const series = spec.series.slice(0, 8).map(s => {
                    const vs = s.vars.slice(0, spec.categories.length).map(id => need(id, ['number']));
                    return { name: s.name, vs, cells: vs.map(v => cell(nums(v).filter((x): x is number => x !== null))), labels: vs.map(v => v.label) };
                });
                const tests: Array<{ label: string; test: Test }> = [];
                for (const s of series) {
                    if (s.vs.length >= 2) {
                        const t = paired(nums(s.vs[s.vs.length - 1]!), nums(s.vs[0]!));
                        if (t) tests.push({ label: `${s.name}：${spec.categories[s.vs.length - 1]} vs ${spec.categories[0]}`, test: t });
                    }
                }
                if (series.length >= 2) {
                    // 各系列在每个类别上两两比较的代表：首尾两个系列在最后一个类别上的配对比较。
                    const a = series[series.length - 1]!, b = series[0]!;
                    const k = Math.min(a.vs.length, b.vs.length) - 1;
                    if (k >= 0) {
                        const t = paired(nums(a.vs[k]!), nums(b.vs[k]!));
                        if (t) tests.push({ label: `${spec.categories[k]}：${a.name} vs ${b.name}`, test: t });
                    }
                }
                return { id: spec.id, type: 'means', title: spec.title, chart: spec.chart, xLabel: spec.xLabel, categories: spec.categories, series: series.map(s => ({ name: s.name, cells: s.cells, labels: s.labels })), tests, yMax: scaleMax(series.flatMap(s => s.vs)) };
            }
            case 'group': {
                const by = need(spec.by, ['category', 'multi', 'number']);
                const groups = new Map<string, Row[]>();
                for (const r of rows) for (const g of groupKey(by, r, spec.bins, spec.recode)) { if (!groups.has(g)) groups.set(g, []); groups.get(g)!.push(r); }
                const ord = order(by, spec.bins, spec.recode) ?? [...groups.keys()].sort();
                const names = ord.filter(g => groups.has(g));
                const used = spec.vars.slice(0, 12).map(id => need(id, ['number']));
                const out = spec.vars.slice(0, 12).map(id => {
                    const v = need(id, ['number']);
                    const data = names.map(g => (groups.get(g) ?? []).map(r => valueOf(v, r, def) as number | null).filter((x): x is number => x !== null));
                    const test = data.filter(d => d.length >= 2).length === 2 && data.length === 2 ? welch(data[0]!, data[1]!) : anova(data);
                    return { label: v.label, cells: data.map(cell), test };
                });
                return { id: spec.id, type: 'group', title: spec.title, byLabel: by.label, groups: names, vars: out, yMax: scaleMax(used) };
            }
            case 'crosstab': {
                const rv = need(spec.row), cv = need(spec.col, ['category', 'multi']);
                const rowsL = order(rv, spec.rowBins, spec.rowRecode) ?? [], colsL = order(cv) ?? [];
                const map = new Map<string, number>();
                const rs = new Set<string>(), cs = new Set<string>();
                for (const r of rows) for (const a of groupKey(rv, r, spec.rowBins, spec.rowRecode)) for (const b of groupKey(cv, r)) {
                    rs.add(a); cs.add(b); map.set(`${a}\u0000${b}`, (map.get(`${a}\u0000${b}`) ?? 0) + 1);
                }
                const R = (rowsL.length ? rowsL : [...rs].sort()).filter(x => rs.has(x));
                const C = (colsL.length ? colsL : [...cs].sort()).filter(x => cs.has(x));
                const counts = R.map(a => C.map(b => map.get(`${a}\u0000${b}`) ?? 0));
                let test: Test | null = null;
                const total = counts.flat().reduce((s, x) => s + x, 0);
                if (R.length >= 2 && C.length >= 2 && total) {
                    const rt = counts.map(r => r.reduce((s, x) => s + x, 0)), ct = C.map((_, j) => counts.reduce((s, r) => s + r[j]!, 0));
                    let chi = 0, small = 0;
                    counts.forEach((r, i) => r.forEach((o, j) => { const e = rt[i]! * ct[j]! / total; if (e < 5) small++; if (e > 0) chi += (o - e) ** 2 / e; }));
                    const df = (R.length - 1) * (C.length - 1);
                    test = {
                        name: '卡方检验', statistic: chi, df: String(df), p: chiP(chi, df),
                        effect: { name: "Cramér's V", value: Math.sqrt(chi / (total * Math.min(R.length - 1, C.length - 1))) },
                        note: small / (R.length * C.length) > 0.2 ? '超过 20% 的格子期望频数小于 5，卡方检验结果仅供参考' : undefined,
                        minN: Math.min(...rt)
                    };
                }
                return { id: spec.id, type: 'crosstab', title: spec.title, rowLabel: rv.label, colLabel: cv.label, rows: R, cols: C, counts, test };
            }
            case 'correlation': {
                const vs = spec.vars.slice(0, 10).map(id => need(id, ['number']));
                const cols = vs.map(nums);
                const r: Array<Array<number | null>> = [], n: number[][] = [], p: Array<Array<number | null>> = [];
                vs.forEach((_, i) => {
                    r.push([]); n.push([]); p.push([]);
                    vs.forEach((__, j) => {
                        const c = i === j ? { r: 1, n: cols[i]!.filter(x => x !== null).length, p: 0 } : pearson(cols[i]!, cols[j]!);
                        r[i]!.push(c?.r ?? null); n[i]!.push(c?.n ?? 0); p[i]!.push(c?.p ?? null);
                    });
                });
                return { id: spec.id, type: 'correlation', title: spec.title, vars: vs.map(v => v.label), r, n, p };
            }
            case 'distribution': {
                const v = need(spec.var);
                const counts = new Map<string, number>();
                for (const row of rows) for (const g of groupKey(v, row, spec.bins)) counts.set(g, (counts.get(g) ?? 0) + 1);
                let ord = order(v, spec.bins);
                if (!ord && v.kind === 'number') ord = [...counts.keys()].sort((a, b) => Number(a) - Number(b));
                const buckets = (ord ?? [...counts.keys()]).map(l => ({ label: l, count: counts.get(l) ?? 0 }));
                const stats = v.kind === 'number' ? cell(nums(v).filter((x): x is number => x !== null)) : null;
                return { id: spec.id, type: 'distribution', title: spec.title, varLabel: v.label, buckets, stats };
            }
        }
    } catch (e) {
        return { id: spec.id, type: 'error', title: spec.title, message: e instanceof Error ? e.message : String(e) };
    }
}

/** 给模型看的精简结果（保留 3 位小数，去掉画图用的冗余）。 */
export function resultForModel(r: AnalysisResult): unknown {
    const f = (x: number | null | undefined) => (x === null || x === undefined || !Number.isFinite(x) ? null : Math.round(x * 1000) / 1000);
    const c = (x: Cell) => ({ mean: f(x.mean), n: x.n, sd: f(x.sd), ci95: [f(x.ciLow), f(x.ciHigh)] });
    const t = (x: Test | null) => x && { test: x.name, stat: f(x.statistic), df: x.df, p: f(x.p), effect: x.effect && { [x.effect.name]: f(x.effect.value) }, note: x.note };
    switch (r.type) {
        case 'means': return { id: r.id, title: r.title, categories: r.categories, series: r.series.map(s => ({ name: s.name, cells: s.cells.map(c) })), tests: r.tests.map(x => ({ label: x.label, ...t(x.test) })) };
        case 'group': return { id: r.id, title: r.title, by: r.byLabel, groups: r.groups, vars: r.vars.map(v => ({ label: v.label, cells: v.cells.map(c), ...t(v.test) })) };
        case 'crosstab': return { id: r.id, title: r.title, rows: r.rows, cols: r.cols, counts: r.counts, ...t(r.test) };
        case 'correlation': return { id: r.id, title: r.title, vars: r.vars, r: r.r.map(row => row.map(f)), p: r.p.map(row => row.map(f)), n: r.n };
        case 'distribution': return { id: r.id, title: r.title, buckets: r.buckets, stats: r.stats && c(r.stats) };
        case 'error': return r;
    }
}

/**
 * 一组相似的长标签（如「1万円で…10％削減されていたとき」×9）缩成能区分的短标签：
 * 去掉共同的开头和结尾，还太长就保留头尾、中间省略。
 */
export function distinctLabels(labels: string[], max = 18): string[] {
    if (labels.length < 2) return labels.map(l => (l.length > max ? `${l.slice(0, max)}…` : l));
    // 先试「只留不同的片段」：按数字（带单位）和其余文字切开，句式相同时只保留各标签之间变化的片段，
    // 如 9 道「N万円…M％削減…」→「1万円 · 10％」。
    // i18n-ignore：按数字 + 单位切标签（结构：没命中只是不缩短标签，原样显示）
    const tok = (l: string) => l.match(/\d+(?:\.\d+)?(?:万円|千円|万|千|円|％|%|歳|岁|人|点|分|件|個|倍|元|ドル|\$)?|[^\d]+/g) ?? [l];
    const toks = labels.map(tok);
    if (toks.every(t => t.length === toks[0]!.length)) {
        const keep = toks[0]!.map((_, i) => toks.some(t => t[i] !== toks[0]![i]));
        const out = toks.map(t => t.filter((_, i) => keep[i]).map(x => x.trim()).join(' · '));
        if (out.every(o => o && o.length <= max) && new Set(out).size === labels.length) return out;
    }
    let pre = 0;
    while (labels.every(l => l[pre] !== undefined && l[pre] === labels[0]![pre])) pre++;
    let suf = 0;
    while (labels.every(l => l.length - suf - 1 > pre && l[l.length - 1 - suf] === labels[0]![labels[0]!.length - 1 - suf])) suf++;
    return labels.map(l => {
        const core = l.slice(pre, l.length - suf).trim() || l;
        if (core.length <= max) return core;
        const head = Math.ceil((max - 1) * 0.4), tail = max - 1 - head;
        return `${core.slice(0, head)}…${core.slice(-tail)}`;
    });
}

export function questionLabel(def: FormDef, q: Question): string {
    return ptx(q.title, def.defaultLocale, def.defaultLocale);
}
