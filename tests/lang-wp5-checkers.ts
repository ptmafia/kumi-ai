// WP5（卡片结构字段）的 E-repro 判法：tests/fixtures/lang-repro/wp5.json 的 check.kind → 判法，由 tests/lang-wp2-repro.test.ts 登记调用。
// 每个判法用审计例句的原文当列名 / 行名 / 用户原话 / 链接文字，造一张卡片走 show_card 同一套核对（shared/cards/declared.ts、
// field-semantics.ts、channel-rules.ts），返回问题（空数组 = 通过）。核对只看声明与数据，例句的语言不应影响结果。
import { parseCardSpec } from "../shared/cards/schema.ts";
import { compareProblems, limitProblems, limitQuoteProblem, periodProblems, rowDateProblems, totalRowProblems } from "../shared/cards/declared.ts";
import { fieldProblems } from "../shared/cards/field-semantics.ts";
import { resolveCard, type StepSource } from "../shared/cards/resolve.ts";
import { channelWarnings } from "../shared/channel-rules.ts";

type C = Record<string, any>;
const days = (from: string, n: number) => Array.from({ length: n }, (_, i) => new Date(Date.parse(`${from}T00:00:00Z`) + i * 86_400_000).toISOString().slice(0, 10));
/** 按天的计算结果（compute_metric 的形状） */
export const dailyCalc = (from: string, n: number, base = 100) => ({ period: { from, to: days(from, n).at(-1)! }, grain: "day", groupBy: ["date"], rows: days(from, n).map((d, i) => ({ group: { date: d }, value: base + i })), total: { value: base * n } });
export const lookupOf = (steps: Record<string, unknown>) => (id: string): StepSource | undefined => (id in steps ? { stepId: id, label: "compute_metric", tool: "compute_metric", ok: true, value: steps[id], text: JSON.stringify(steps[id]) } : undefined);
const spec = (args: unknown) => {
  const p = parseCardSpec(args);
  if (!p.ok) throw new Error(p.error);
  return p.spec;
};
const expectOk = (ps: { code: string; field: string; hint: string }[], want: "ok" | string) =>
  want === "ok" ? (ps.length ? [`期望通过，实际退回：${ps.map((p) => `${p.field} (${p.code})`).join("；")}`] : []) : ps.some((p) => p.code === want) ? [] : [`期望 ${want}，实际 ${ps.length ? ps.map((p) => `${p.field} (${p.code})`).join("；") : "通过"}`];

const LAST = "2026-10-05"; // 上周一
const PREV = "2026-09-28"; // 上上周一

export const WP5_CHECKERS: Record<string, (c: C) => string[]> = {
  /** #2：列名写的是例句（「5/10–11/10」「지난주」），按声明的 period 和引用的计算比；swap=true 时两列引用挂反，要退回 */
  card_period: (c) => {
    const steps = { a: dailyCalc(LAST, 7), b: dailyCalc(PREV, 7) };
    const [ra, rb] = c.swap ? ["b", "a"] : ["a", "b"];
    const card = spec({ type: "table", title: "x", data: { columns: [{ key: "d", label: "d", type: "text" }, { key: "x", label: c.input, type: "number", period: steps.a.period }, { key: "y", label: "prev", type: "number", period: steps.b.period }], rows: [{ d: "t", x: { $ref: `${ra}#/total/value` }, y: { $ref: `${rb}#/total/value` } }] } });
    return expectOk(periodProblems(card, lookupOf(steps)), c.swap ? "mismatch" : "ok");
  },
  /** #3：行名写的是例句（「lunes」「9/10」），按声明的 _date 和引用行的日期比；shift=1 时引用错开一天 */
  card_row_date: (c) => {
    const steps = { a: dailyCalc(LAST, 7), b: dailyCalc(PREV, 7) };
    const at = Number(c.day ?? 0);
    const card = spec({ type: "table", title: "x", data: { columns: [{ key: "d", label: "día", type: "text" }, { key: "x", label: "a", type: "number", period: steps.a.period }, { key: "y", label: "b", type: "number", period: steps.b.period }], rows: [{ d: c.input, _date: days(LAST, 7)[at], x: { $ref: `a#/rows/${at + Number(c.shift ?? 0)}/value` }, y: { $ref: `b#/rows/${at}/value` } }] } });
    return expectOk(rowDateProblems(card, lookupOf(steps)), c.shift ? "mismatch" : "ok");
  },
  /** #31：合计行的行名是例句（합계 / Gesamt / Tổng / รวม），声明 _role: "total" 就能引用合计；没声明时退回 */
  card_total_row: (c) => {
    const steps = { s: { groupBy: ["product"], rows: [{ group: { product: "A" }, value: 1 }, { group: { product: "B" }, value: 2 }], total: { value: 3 } } };
    const row = (declared: boolean) => ({ p: c.input, n: { $ref: "s#/total/value" }, ...(declared ? { _role: "total" } : {}) });
    const card = (declared: boolean) => spec({ type: "table", title: "x", data: { columns: [{ key: "p", label: "p", type: "text" }, { key: "n", label: "n", type: "number" }], rows: [{ p: "A", n: { $ref: "s#/rows/0/value" } }, row(declared)] } });
    return [...expectOk(totalRowProblems(card(true), lookupOf(steps)), "ok"), ...expectOk(totalRowProblems(card(false), lookupOf(steps)), "mismatch")];
  },
  /** #27：列名是例句（「Visitantes únicos」「이탈률」），按下标引用接口结果时按声明的 field 核对；ref 是实际引用的字段 */
  card_field: (c) => {
    const result = { columns: ["date", "sessions", "unique_visitors", "bounce_rate", "new_user_rate"], rows: [["2026-10-16", 100, 80, 0.4, 0.3]] };
    const steps = { m: result };
    const idx = result.columns.indexOf(c.ref);
    const card = spec({ type: "kpi", title: "x", data: { items: [{ label: c.input, value: { $ref: `m#/rows/0/${idx}` }, field: c.field, ...(c.percent ? { unit: "percent" } : {}) }] } });
    return expectOk(fieldProblems(card, lookupOf(steps) as never), c.ref === c.field ? "ok" : "mismatch");
  },
  /** #35：用户原话是例句（「ROAS 최악 3개」），卡片声明 limit；行数不等于 limit 时退回；limitQuote 在用户的话里（只核对、不退回） */
  card_limit: (c) => {
    const steps = { r: { rows: Array.from({ length: 10 }, (_, i) => ({ group: { campaign: `c${i}` }, value: i })) } };
    const card = (n: number) => spec({ type: "table", title: "x", limit: c.limit, limitQuote: c.quote, data: { columns: [{ key: "c", label: "c", type: "text" }, { key: "v", label: "ROAS", type: "number" }], rows: Array.from({ length: n }, (_, i) => ({ c: `c${i}`, v: { $ref: `r#/rows/${i}/value` } })) } });
    const quote = limitQuoteProblem(card(c.limit), [c.input]);
    return [...expectOk(limitProblems(card(c.limit), lookupOf(steps)), "ok"), ...expectOk(limitProblems(card(c.shown), lookupOf(steps)), "mismatch"), ...(quote ? [`limitQuote 对不上用户的话：${quote.code}`] : [])];
  },
  /** #92 #105：副标题 / 列名是例句（「지난주 대비」「vs. semana anterior」「semana_anterior」）：对比按声明的 compare 判断，副标题原样保留 */
  card_compare: (c) => {
    const steps = { a: dailyCalc(LAST, 7), b: dailyCalc(PREV, 7) };
    const withPrev = spec({ type: "table", title: "x", subtitle: c.subtitle, compare: steps.b.period, data: { columns: [{ key: "d", label: "d", type: "text" }, { key: "now", label: "a", type: "number", period: steps.a.period }, { key: c.key ?? "prev", label: c.input, type: "number", period: steps.b.period }], rows: [{ d: "t", now: { $ref: "a#/total/value" }, [c.key ?? "prev"]: { $ref: "b#/total/value" } }] } });
    const noPrev = spec({ type: "table", title: "x", subtitle: c.subtitle, compare: steps.b.period, data: { columns: [{ key: "d", label: "d", type: "text" }, { key: "now", label: "a", type: "number" }], rows: [{ d: "t", now: { $ref: "a#/total/value" } }] } });
    const out = [...expectOk(compareProblems(withPrev, lookupOf(steps)), "ok"), ...expectOk(compareProblems(noPrev, lookupOf(steps)), "mismatch")];
    const r = resolveCard(withPrev, lookupOf(steps)).card;
    if (r.subtitle !== c.subtitle) out.push(`副标题被改了：${r.subtitle}`);
    if (r.compare?.from !== PREV) out.push("解析后的卡片没带上声明的 compare");
    return out;
  },
  /** #109：退订链接的文字是例句（各种语言），按结构认：<a href> 到退订地址、平台占位符、或声明 unsubscribeUrl；只有文字没有链接时仍提示 */
  email_unsubscribe: (c) => {
    const out: string[] = [];
    const warn = (data: Record<string, unknown>) => channelWarnings("email", { subject: "ok", ...data }).some((w) => w.rule === "email_unsubscribe_missing");
    if (warn({ html: `<p>Hola</p><a href="https://shop.example/unsubscribe?u=1">${c.input}</a>` })) out.push("href 带退订地址仍提示");
    if (warn({ html: `<p>Hola</p><a href="{{unsubscribe_url}}">${c.input}</a>` })) out.push("平台占位符仍提示");
    if (warn({ html: `<p>Hola</p><a href="https://shop.example/baja">${c.input}</a>`, unsubscribeUrl: "https://shop.example/baja" })) out.push("声明了 unsubscribeUrl 仍提示");
    if (!warn({ html: `<p>${c.input}</p>` })) out.push("只有文字、没有链接时应当提示");
    return out;
  },
};
