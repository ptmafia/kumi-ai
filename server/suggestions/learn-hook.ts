/**
 * 「学一下」读到依赖还没接的数据（流 g 设计 §7 的调用点，server/learn/service.ts applyLearning 确认记下之后调）：
 * 记下的这几条里点名了有内置模板、空间里还不能用的平台（「按 Shopify 的成本价算毛利 ROAS」而 Shopify 没接），就生成一条「建议补上」——
 * 算明说想要（一次就提），「等你处理」里写明出自哪份材料。平台按专名表认（任何语言写法一样），不按句意猜。出错只记日志，不影响学一下。
 */
import type { Context } from "../store.ts";
import { log } from "../log.ts";
import { namedPlatforms } from "../../shared/platform-names.ts";
import { proposeSuggestion } from "./service.ts";

export async function suggestFromLearned(ctx: Context, items: { title: string; after: string; quote: string }[], source: { name: string; sessionId?: string | null }, now = Date.now()): Promise<string[]> {
  const out: string[] = [];
  try {
    const seen = new Set<string>();
    const { platformUsable } = await import("./fill.ts");
    for (const it of items) {
      for (const p of namedPlatforms(`${it.title}\n${it.after}\n${it.quote}`)) {
        if (!p.standard || seen.has(p.standard)) continue;
        seen.add(p.standard);
        if (await platformUsable(ctx, p.standard).catch(() => "unknown")) continue;
        const r = await proposeSuggestion(ctx, { kind: "connection", term: p.label, platform: p.standard, need: it.after.slice(0, 200), via: { kind: "learn", title: source.name, ...(source.sessionId ? { sessionId: source.sessionId } : {}) } }, now);
        if (r) out.push(r.id);
      }
    }
  } catch (e) {
    log.warn("学一下：生成建议补上失败", { err: e });
  }
  return out;
}
