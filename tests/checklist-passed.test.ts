/**
 * 清单卡片的「通过」条目（走查 10a）：本体检查里结构检查通过、基准问题达标、对账在容差内这类通过项
 * 用 severity "ok"——显示「通过」标签，不带采纳 / 忽略，不进采纳计数、评审项和卡片动作的条目。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CardView } from "../src/features/cards/CardView.tsx";
import { CardEnvContext } from "../src/features/cards/CardImage.tsx";
import { resolveCard } from "../shared/cards/resolve.ts";
import { parseCardSpec } from "../shared/cards/schema.ts";
import { cardActionError, cardItems } from "../shared/card-action.ts";
import { reviewItemsOf } from "../shared/reviews.ts";
import type { CardDetails } from "../shared/cards/types.ts";

const spec = {
  type: "checklist",
  title: "检查结果",
  data: { items: [{ id: "structure", text: "结构检查通过", severity: "ok" }, { id: "q1", text: "「获客成本」还算不出来", severity: "high" }] },
  actions: [{ id: "go", label: "按采纳的改", kind: "reply" }],
};
function details(): CardDetails {
  const p = parseCardSpec(spec);
  if (!p.ok) throw new Error(p.error);
  return { kind: "card", v: 1, ...resolveCard(p.spec, () => undefined) };
}
const render = (props: Record<string, unknown> = {}) => renderToStaticMarkup(h(CardEnvContext.Provider, { value: { sessionId: "s1" } }, h(CardView, { details: details(), ...props })));

test("schema：清单条目接受 severity ok", () => {
  assert.equal(parseCardSpec(spec).ok, true);
});

test("界面：通过项显示「通过」、没有采纳 / 忽略；待处理项照常有", () => {
  const html = render({ onAction: async () => true });
  assert.match(html, /通过/);
  assert.equal((html.match(/>采纳</g) ?? []).length, 1, html);
  assert.doesNotMatch(html, /处理「结构检查通过」/);
  assert.match(html, /处理「「获客成本」还算不出来」/);
});

test("卡片动作与评审：通过项不是可处理的条目，对它的采纳 / 忽略会被拒", () => {
  const card = details().card;
  assert.deepEqual(cardItems(card).map((i) => i.id), ["q1"]);
  assert.deepEqual(reviewItemsOf(card).map((i) => i.id), ["q1"]);
  assert.equal(cardActionError(card, "go", { decisions: { q1: "accept" } }), null);
  assert.ok(cardActionError(card, "go", { decisions: { structure: "accept" } }));
});
