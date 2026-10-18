// WP18 检索只作排序（语言无关设计 §4 #62 #74 #91 #100 #143 #144）：关键词 / 字符串检索只用来给候选排先后，不决定「有 / 没有」、
// 不把候选过滤掉；匹配用 shared/text 的 fold + words（Intl.Segmenter 整词），与语言无关。E-repro 例句在 tests/fixtures/lang-repro/wp18.json。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { historyAutoPicks, queryTokens, rankHistory, topicShifted } from "../shared/personal-memory.ts";
import { contextCountNote } from "../shared/ontology/context.ts";
import { searchMemories } from "../server/runtime.ts";

const src = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

// 一位用户往期对话的摘要（新的在前）
const ES = [
  { id: "d1", text: "Revisamos el presupuesto de la tienda y acordamos que el equipo de diseño entrega el banner nuevo" },
  { id: "d2", text: "Análisis de la tasa de rebote que subió en el blog; el formulario de contacto tarda en cargar" },
  { id: "d3", text: "Plan de la newsletter de octubre: el asunto que mejor abre es el corto" },
  { id: "d4", text: "Reunión de la agencia sobre el contrato que vence en diciembre" },
  { id: "d5", text: "Lista de la compra de material para el evento que organizamos en Madrid" },
];

test("#74 分词：Segmenter 整词、fold 后比较；少于 2 个字素的不当检索词", () => {
  assert.deepEqual(queryTokens("Resultados de la campaña de verano"), ["resultados", "de", "la", "campana", "verano"]);
  const zh = queryTokens("帮我写本周投放周报");
  assert.ok(zh.includes("投放") && zh.includes("周报"), zh.join("|"));
  assert.ok(!zh.includes("我") && !zh.includes("帮"), "单字不当检索词");
  assert.ok(queryTokens("왜 ROAS가 떨어졌어?").includes("roas"));
  assert.deepEqual(queryTokens("CAMPAÑA campaña Campana"), ["campana"], "去重按 fold");
});

test("#74 往期对话：只排序不过滤——每段都给分，新的在前；对不上的照样在列表里", () => {
  const r = rankHistory("¿Qué pasó con el contrato de la agencia?", ES);
  assert.equal(r.length, ES.length, "候选一个不少");
  assert.equal(r[0].id, "d4");
  assert.ok(r[0].matched.includes("contrato") && r[0].matched.includes("agencia"));
  // 韩文问、摘要是西语：一个词都对不上，仍按原顺序（新的在前）全部给出，由模型判断
  assert.deepEqual(rankHistory("지난번 계약 얘기", ES).map((h) => h.id), ["d1", "d2", "d3", "d4", "d5"]);
});

test("#74 自动注入：两个以上有区分度的整词对上才带；虚词（每段都有的词）不算", () => {
  assert.deepEqual(historyAutoPicks(rankHistory("¿Qué pasó con el contrato de la agencia?", ES)).map((h) => h.id), ["d4"]);
  assert.deepEqual(historyAutoPicks(rankHistory("Dame el resumen de ventas de la semana", ES)), []);
  // 只对上一个词：不自动带（模型要时用 search_history 查）
  assert.deepEqual(historyAutoPicks(rankHistory("¿Y el blog?", ES)), []);
  // 子串不算：「campa」不对上「campaña」，「de」不对上「diseño」
  assert.equal(rankHistory("campa", [{ id: "x", text: "La campaña de Navidad" }])[0].score, 0);
  // 往期对话只有一段（看不出哪些词到处都有）：短虚词对上不带，内容词对上照样带
  assert.deepEqual(historyAutoPicks(rankHistory("Dime que pasa con el de la tienda", ES.slice(3, 4))), []);
  assert.deepEqual(historyAutoPicks(rankHistory("¿Qué dice el contrato de la agencia?", ES.slice(3, 4))).map((h) => h.id), ["d4"]);
  // 中文同样适用
  const ZH = [
    { id: "z1", text: "双11 小红书和抖音的投放周报：先给结论，用表格" },
    { id: "z2", text: "整理客户名单，按城市分组" },
    { id: "z3", text: "下个月的招聘计划" },
    { id: "z4", text: "618 复盘：退货率偏高的原因" },
    { id: "z5", text: "会员积分规则的说明" },
  ];
  assert.deepEqual(historyAutoPicks(rankHistory("帮我写本周投放周报", ZH)).map((h) => h.id), ["z1"]);
});

test("#74 自动注入：换一种语言问，两边都写着的数字与英文名（11、ROAS）照样对得上；数字 2 位起算", () => {
  const d = [{ id: "h", text: "双11 复盘 用户和助手复盘双11 投放，定下及格线：活动 ROAS 不低于 3.5，低于 3.5 的活动下周暂停 双11 复盘 及格线 ROAS 暂停" }];
  assert.deepEqual(historyAutoPicks(rankHistory("지난번에 광군제(Double 11) 리뷰에서 정한 ROAS 기준선이 얼마였지?", d)).map((h) => h.id), ["h"]);
  assert.deepEqual(historyAutoPicks(rankHistory("¿Cuál era el umbral de ROAS que acordamos la última vez para el repaso del Double 11?", d)).map((h) => h.id), ["h"]);
});

test("#74 话题变化按整词重合算", () => {
  assert.equal(topicShifted("再把抖音的部分展开", ["帮我写本周小红书和抖音的投放周报"]), false);
  assert.equal(topicShifted("另外，帮我看看下个月招聘计划怎么排", ["帮我写本周小红书和抖音的投放周报"]), true);
  assert.equal(topicShifted("好的", ["帮我写本周投放周报"]), false);
  assert.equal(topicShifted("Ahora revisa el contrato de la agencia para diciembre", ["Analiza la campaña de Navidad en Instagram"]), true);
});

test("search_memory：只排序不过滤——对不上的也按原顺序列出（最多 limit 条），整词对上的排前面", () => {
  const m = (name: string, content: string) => ({ name, data: { content } });
  const list = [m("预算", "季度预算上限 50 万"), m("偏好", "Prefiere informes con tablas"), m("项目", "负责落地页转化优化")];
  assert.deepEqual(searchMemories(list, "informes").map((x) => x.name), ["偏好", "预算", "项目"]);
  assert.deepEqual(searchMemories(list, "서버 장애").map((x) => x.name), ["预算", "偏好", "项目"], "一个都对不上也给出候选");
  assert.equal(searchMemories(list, "", 2).length, 2);
});

test("#91 背景条数：有就附，与用户怎么问无关；旧的按问法认「为什么」的规则已删", () => {
  const note = contextCountNote([{ title: "代言人", count: 2 }, { title: "外部事件", count: 1 }], { from: "2026-11-01", to: "2026-11-07" })!;
  assert.match(note, /代言人 2 条、外部事件 1 条/);
  assert.match(note, /find_context/);
  assert.match(contextCountNote([{ title: "竞品", count: 4 }])!, /竞品 4 条/);
  assert.equal(contextCountNote([{ title: "竞品", count: 0 }]), null);
  assert.doesNotMatch(src("server/ontology/context/attach.ts"), /const WHY|asksWhy|userText/);
  assert.doesNotMatch(src("server/ontology/signals/tools.ts"), /asksWhy|const WHY/);
});

test("#62 #100 背景检索：about / keywords 只加分不过滤；工具说明让模型用英文或 id 查", () => {
  const retrieve = src("server/ontology/context/retrieve.ts");
  assert.doesNotMatch(retrieve, /narrowed = [^;]*about/, "about 不再收窄结果");
  const tools = src("server/ontology/context/tools.ts");
  assert.match(tools, /ids: Type\.Optional/);
  assert.match(tools, /英文/);
});
