// WP15 · #32 #95：内部标识外露只认已知的工具名、本体标识、$ref、路径（缩写、普通英文标识不当字段名）；字符范围按文字系统补谚文。
import { test } from "node:test";
import assert from "node:assert/strict";
import { implementationLeaks } from "../shared/implementation-leak.ts";

test("#32 各语言的缩写（d.h. / u.a. / p.ej. / p.ex. / s.d.）不当字段名", () => {
  for (const t of [
    "Der Umsatz stieg, d.h. um 12 % gegenüber der Vorwoche.",
    "Wir haben u.a. Meta und Google verglichen.",
    "Algunas campañas, p.ej. la de otoño, bajaron.",
    "Algumas campanhas, p.ex. a de outono, caíram.",
    "Periode 1 s.d. 7 Oktober menunjukkan kenaikan.",
  ])
    assert.deepEqual(implementationLeaks(t, { answer: true }), [], t);
});

test("#32 没登记的英文标识（可能是用户的活动名）不算；工具名、本体里的名字、$ref、路径、内部命名空间照样算", () => {
  assert.deepEqual(implementationLeaks("La campaña summer_sale subió 12 %.", { answer: true }), []);
  assert.deepEqual(implementationLeaks("按 store.city 拆开看，上海最好", { names: ["store", "city"] }), ["store.city"]);
  assert.deepEqual(implementationLeaks("按 marketing_initiative 归组", { names: ["marketing_initiative"] }), ["marketing_initiative"]);
  assert.deepEqual(implementationLeaks("Agrupé por marketing_initiative.", { names: ["marketing_initiative"] }), ["marketing_initiative"]);
  assert.deepEqual(implementationLeaks("El total de double11.d11_spend es 3.000.", { names: ["d11_spend"] }), ["double11.d11_spend"]);
  assert.ok(implementationLeaks("Usé compute_metric para calcularlo.").includes("compute_metric"));
  assert.ok(implementationLeaks("Calculé con list_notes.", { tools: ["list_notes"] }).includes("list_notes"));
  assert.ok(implementationLeaks("Esta celda usa $ref para apuntar al resultado.").includes("$ref"));
  assert.ok(implementationLeaks("El archivo está en /home/user/projects.").some((x) => x.includes("/home/user")));
  assert.ok(implementationLeaks("Lo leí de kumi.ontology.metric").includes("kumi.ontology.metric"));
});

test("#95 谚文紧贴的 core / 本体英文名也算（按文字系统，不按语言）", () => {
  assert.deepEqual(implementationLeaks("core 본체 기준으로 계산했습니다."), ["core"]);
  assert.deepEqual(implementationLeaks("community별로 나누면 신제품 그룹이 가장 높습니다.", { names: ["community"] }), ["community"]);
  assert.deepEqual(implementationLeaks("The core message is simple: spend fell 12%."), []);
});
