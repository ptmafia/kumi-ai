// WP15 · d2 与 copy_absolute（设计 §3.7 第 6、7 项）：规则全部没命中、补轮机会还在时才问决策服务；on 才改回答，shadow 只记录、不等；
// 拿不准 / 超时 / 出错当作没问题；重写机会只用一次。
import { test } from "node:test";
import assert from "node:assert/strict";

const lg = await import("../server/engine/loop-guard.ts");
const { TOOL_REMINDERS } = await import("../shared/run-guard.ts");

type Call = { kind: string; input: unknown };
const rec = (id: string, tc: Record<string, unknown> = {}) => ({ runId: id, tc: { labels: new Map([["search_assets", "x"], ["compute_metric", "x"]]), approvalPolicy: new Map(), showCard: true, askUser: "on", ...tc }, locale: "zh" }) as never;
const say = (q: string, text: string) => [{ role: "user", content: q }, { role: "assistant", content: [{ type: "text", text }], stopReason: "stop" }] as never;
const decider = (answers: Record<string, unknown>, calls: Call[] = []) =>
  (async (_scope: unknown, kind: string, input: unknown) => {
    calls.push({ kind, input });
    return answers[kind] as never;
  }) as never;
const on = () => "on" as const;
const shadow = () => "shadow" as const;
const leakYes = { status: "decided", mode: "on", value: true, p: 0.83, ms: 300 };
const leakNo = { status: "decided", mode: "on", value: false, p: 0.12, ms: 300 };

test("d2：规则没认出的人话指令（西语），决策服务 ≥ 0.6 → 重写一次（中性英文提醒 + 用户原话）", async () => {
  const calls: Call[] = [];
  const q = "¿Cuáles fueron las 3 peores campañas la semana pasada?";
  const a = "Las peores fueron Otoño F y Novedad D. Si el usuario pide todas, recalcula con la muestra completa.";
  assert.equal(lg.askNudgeFor(rec("d1"), say(q, a)), null, "规则不认西语");
  const r1 = rec("d1b");
  lg.guardOf(r1).question = q; // transform_context 记下的用户这次的问题
  const n = await lg.qualityNudgeFor(r1, say(q, a), { decide: decider({ leak: leakYes }, calls), mode: on });
  assert.equal(n?.kind, "leak");
  assert.equal(n?.check, "leak_judged");
  assert.ok(n!.content.startsWith(TOOL_REMINDERS.leakJudged.en));
  assert.ok(n!.content.includes(q), "附用户原话：按用户的语言重写");
  assert.deepEqual(calls.map((c) => c.kind), ["leak"]);
  assert.deepEqual(calls[0].input, { question: q, answer: a });
});

test("d2：shadow 只记录不改回答，也不等结果；判定没问题、拿不准、超时、出错都当作没问题", async () => {
  const never = (async () => new Promise(() => {})) as never;
  const t0 = Date.now();
  assert.equal(await lg.qualityNudgeFor(rec("d2"), say("hola", "Respuesta normal."), { decide: never, mode: shadow }), null);
  assert.ok(Date.now() - t0 < 200, "shadow 不等决策服务");
  for (const d of [leakNo, { status: "unsure", mode: "on", ms: 300 }, { status: "timeout", mode: "on", ms: 600 }, { status: "error", mode: "on", ms: 10 }, { status: "unavailable", mode: "on", ms: 1 }])
    assert.equal(await lg.qualityNudgeFor(rec("d3-" + d.status), say("hola", "Respuesta normal."), { decide: decider({ leak: d }), mode: on }), null, d.status);
});

test("d2：规则命中时不问决策服务；补轮机会用过之后不问；开关 off、搭建集成时不问", async () => {
  const calls: Call[] = [];
  const n = await lg.qualityNudgeFor(rec("d4"), say("写三条推送", "1. 双 11 返场，全网最低价等你来"), { decide: decider({ leak: leakYes }, calls), mode: on });
  assert.equal(n?.kind, "copyRule");
  const used = rec("d5");
  lg.guardOf(used).toolNudged = "leak";
  assert.equal(await lg.qualityNudgeFor(used, say("hola", "Si el usuario pide más, recalcula."), { decide: decider({ leak: leakYes }, calls), mode: on }), null, "重写机会只用一次");
  assert.equal(await lg.qualityNudgeFor(rec("d6"), say("hola", "Si el usuario pide más, recalcula."), { decide: decider({ leak: leakYes }, calls), mode: () => "off" }), null);
  assert.equal(await lg.qualityNudgeFor(rec("d7", { build: { active: true, kind: "integration" } }), say("conecta mi API", "La acción list_notes está lista."), { decide: decider({ leak: leakYes }, calls), mode: on }), null);
  assert.deepEqual(calls, [], "以上都没问决策服务");
});

test("copy_absolute：意图判断认出写文案时才问；≥ 0.7 重写，0.5–0.7 只记录", async () => {
  const intent = (value: string) => ({ decisions: { handle: (k: string) => (k === "intent" ? { result: { status: "decided", mode: "shadow", value, ms: 1 } } : undefined) } });
  const copy = (value: string, p: number) => ({ status: "decided", mode: "on", value, p, ms: 200 });
  const calls: Call[] = [];
  const n = await lg.qualityNudgeFor(rec("c1", intent("copywriting")), say("Escribe un anuncio", "¡El mejor precio del mundo, 100% garantizado!"), { decide: decider({ leak: leakNo, copy_absolute: copy("rewrite", 0.86) }, calls), mode: on });
  assert.equal(n?.kind, "copyRule");
  assert.equal(n?.check, "copy_judged");
  assert.deepEqual(calls.map((c) => c.kind).sort(), ["copy_absolute", "leak"]);
  assert.equal(await lg.qualityNudgeFor(rec("c2", intent("copywriting")), say("Escribe un anuncio", "Gran calidad a buen precio."), { decide: decider({ leak: leakNo, copy_absolute: copy("log", 0.6) }), mode: on }), null);
  const calls2: Call[] = [];
  await lg.qualityNudgeFor(rec("c3", intent("ask_data")), say("¿Cuál fue el mejor?", "La mejor campaña fue Otoño F."), { decide: decider({ leak: leakNo, copy_absolute: copy("rewrite", 0.9) }, calls2), mode: on });
  assert.deepEqual(calls2.map((c) => c.kind), ["leak"], "不是写文案不问 copy_absolute");
});
