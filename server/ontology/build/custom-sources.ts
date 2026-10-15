/**
 * 本体搭建里的自定义集成（走查 2026-10-15 P2-3）：四个平台之外、工作空间里已发布的集成，本体搭建的盘点（list_sources）
 * 和取样（sample_source）都要找得到。
 * - 「平台集成」与盘点同一个判定（packs 的 detectScores ≥ DETECT_THRESHOLD，见 packs/sources.ts platformCandidates）：
 *   它们在 platforms 里，不在这里重复列；取样也照旧（第 3 步可以先取样再发布）。
 * - 其余的是自定义集成：只列调用者看得到、已发布的；按显示名解析时唯一匹配才用，多个同名报歧义并列出候选 id，不猜。
 */
import { fail, resources, type Context } from "../../store";
import { connectionsOf } from "../../integrations/credentials.ts";
import { detectScores, DETECT_THRESHOLD } from "../packs/index.ts";
import type { IntegrationConfig, Resource } from "../../../shared/types";

type Integ = Resource<IntegrationConfig>;

/** 像四个平台之一（盘点会把它放进 platforms） */
export function isPlatformIntegration(cfg: IntegrationConfig | undefined): boolean {
  if (!cfg) return false;
  return Object.values(detectScores(cfg)).some((s) => s >= DETECT_THRESHOLD);
}

/** 取样用得了：已发布，或是平台集成（平台的照旧可以先取样再发布） */
export const sampleable = (r: Integ): boolean => r.data?.status === "ready" || isPlatformIntegration(r.data);

/** 未发布的自定义集成：不取样，说清要先发布 */
export function refuseUnpublished(r: Integ): never {
  fail(409, "系统集成「{name}」还没发布：发布后才能在本体里取样", { name: r.name }, { code: "integration_unpublished" });
}

const norm = (s: string) => s.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();

/**
 * 按显示名找集成（id、slug 都没对上时用）：只在 pool 判定为可用的里面找。
 * 唯一 → 它；多个 → 报歧义并列出候选（id 与 slug），不猜；都不可用但有同名的 → onlyUnusable(第一个)；没有同名 → null。
 */
export function integrationByName(all: Integ[], ref: string, usable: (r: Integ) => boolean, onlyUnusable: (r: Integ) => never): Integ | null {
  const key = norm(ref);
  if (!key) return null;
  const same = all.filter((r) => norm(r.name) === key);
  if (!same.length) return null;
  const pool = same.filter(usable);
  if (pool.length === 1) return pool[0];
  if (pool.length > 1)
    fail(409, "有 {n} 个系统集成都叫「{name}」：{candidates}。用 id 指定是哪一个", { n: pool.length, name: pool[0].name, candidates: pool.map((r) => `${r.id}（${r.data?.slug ?? ""}）`).join(", ") }, { code: "integration_ambiguous" });
  return onlyUnusable(same[0]);
}

export type CustomSource = {
  id: string;
  name: string;
  slug: string;
  description?: string;
  connected: boolean;
  /** 读动作（取样用 sample_source { integration: id, action }） */
  readActions: { name: string; title: string }[];
};

/** 调用者看得到、已发布、不是四个平台的集成（按名字排） */
export async function customSources(ctx: Context): Promise<CustomSource[]> {
  const list = ((await resources(ctx, "integration")) as Integ[]).filter((r) => r.data?.status === "ready" && !isPlatformIntegration(r.data));
  if (!list.length) return [];
  const conns = await connectionsOf(ctx, list);
  return list
    .map((r) => ({
      id: r.id,
      name: r.name,
      slug: r.data.slug ?? "",
      ...(r.data.description ? { description: String(r.data.description).slice(0, 200) } : {}),
      connected: conns[r.id]?.connected !== false,
      readActions: (r.data.actions ?? []).filter((a) => a.effect !== "write").map((a) => ({ name: a.name, title: a.title || a.name })),
    }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.slug.localeCompare(b.slug));
}
