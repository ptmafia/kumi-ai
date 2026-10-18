// WP9（场景闸改看结构）的 E-repro 判法：tests/fixtures/lang-repro/wp9.json 的 check.kind → 判法，由 tests/lang-wp2-repro.test.ts 登记调用。
// 每个判法把审计例句原文当用户的话，放进「两个场景都可能」的目录里，只按结构（取数期间、意图判断的结论、basisAsset 声明、场景的 kind）判：
// 例句是什么语言不应影响结果。端到端的覆盖见 tests/lang-wp9-scene-gate.test.ts。
import { basisScopeIds, candidateScenes, needsSceneAsk, submitSceneAsk } from "../server/ontology/scene-ask.ts";
import { checkBasisAsset } from "../server/ontology/fetch-declared.ts";
import type { RankedEntry } from "../server/ontology/kumi-scope.ts";

type C = Record<string, any>;
const entry = (slug: string, title: string, description: string, o: Partial<RankedEntry> = {}): RankedEntry => ({ id: "onto_" + slug, slug, layer: "scenario", title, v: 1, description, types: 2, triggers: [], terms: [[title, 3], [slug, 3], ["ROAS", 1]], score: 1, ...o });
const D11 = entry("double11", "双 11 投放", "2025 年双 11 大促的广告投放复盘。", { kind: "promo" });
const P618 = entry("promo618", "618 投放", "2026 年 618 大促的广告投放复盘。", { kind: "promo" });
const BF = entry("bf", "黑五投放", "黑五的复盘。", { kind: "promo" });
const POINTS = entry("points", "会员积分", "会员积分的发放与兑换。");
const ENTRIES = [D11, P618, BF, POINTS];
const tcOf = (userText: string, relevant: RankedEntry[], pick?: { applied?: boolean; handoff?: RankedEntry[] }) =>
  ({ userText, askUser: "on", ontologyInUse: new Set<string>(), ontology: { core: { id: "onto_core" } }, ontologyCatalog: { entries: ENTRIES, relevant, scopes: new Map(), ...(pick ? { pick: { ...pick, keyword: relevant } } : {}) } }) as never;
const slugs = (xs: RankedEntry[] | null | undefined) => (xs ?? []).map((e) => e.slug);

export const WP9_CHECKERS: Record<string, (c: C) => string[]> = {
  /** #19：取数期间是相对今天的预设（c.period）→ 不出场景卡；同一句话换成具体日期 → 照旧问（判的是参数，不是原话）；口径只看公共本体 */
  wp9_relative_period: (c) => {
    const out: string[] = [];
    const tc = tcOf(String(c.input), [D11, P618]);
    if (needsSceneAsk(tc, [], { period: c.period })) out.push(`期间 ${c.period} 仍出场景卡`);
    if (!needsSceneAsk(tc, [], { period: { from: "2025-11-01", to: "2025-11-11" } })) out.push("具体日期不再问（闸失效）");
    if (submitSceneAsk(tc, [])) out.push("只有关键词时开头就强制先问");
    if ([...(basisScopeIds(tc) ?? [])].join() !== "onto_core") out.push("场景没定时口径卡问了场景里的口径");
    return out;
  },
  /** #77：写操作——一条消息开始时不预判（只有关键词 / 意图判断拿不准都不强制先问场景）；只有意图判断按整句话判定几个都可能才先问 */
  wp9_write: (c) => {
    const out: string[] = [];
    if (submitSceneAsk(tcOf(String(c.input), [D11, P618]), [])) out.push("只有关键词：开头强制先问场景");
    if (submitSceneAsk(tcOf(String(c.input), [], { handoff: [D11, P618] }), [])) out.push("拿不准：开头强制先问场景");
    return out;
  },
  /** #78：问资产里写的标准——basisAsset 只认本轮读过的资产；声明了就不出场景卡 */
  wp9_asset: (c) => {
    const out: string[] = [];
    const tc = tcOf(String(c.input), [D11, P618]);
    if (needsSceneAsk(tc, [], { asset: true })) out.push("声明了 basisAsset 仍出场景卡");
    if (checkBasisAsset("asset_report", new Set(["asset_report"]))) out.push("读过的资产被退回");
    if (checkBasisAsset("asset_report", new Set())?.code !== "ref_unresolved") out.push("没读过的资产没有退回");
    return out;
  },
  /** #79：泛指促销——意图判断分摊概率（applied + 几个）时，其余 kind: promo 的场景一起列，别的场景不列 */
  wp9_promo: (c) => {
    const got = slugs(candidateScenes(tcOf(String(c.input), [D11, POINTS], { applied: true })));
    const want = ["double11", "points", "promo618", "bf"];
    return JSON.stringify(got) === JSON.stringify(want) ? [] : [`候选是 ${got.join(",")}，期望 ${want.join(",")}`];
  },
};
