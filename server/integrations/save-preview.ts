// save_integration 的确认卡预览（真实模型走查 8 严重 6）：新建还是更新哪个已有集成、动作的新增 / 删除 / 改名 / 修改，
// 被删除（或改名）的动作有谁在用——绑定了这个集成的 Agent、申请了调用它的应用、数据来源用到这个动作的本体。
// 界面（src/features/conversation/approvalSummary.ts）按它写确认卡的摘要与提醒；参数不全时不给预览，执行时报清楚的错。
import { resources, type Context } from "../store";
import { listAssets } from "../assets/repo";
import { diffIntegrationActions, type IntegrationActionUsers, type IntegrationSavePreviewData } from "../../shared/integration-diff.ts";
import type { AgentConfig, IntegrationConfig, Resource } from "../../shared/types";
import type { PreviewView } from "../../shared/cards/types.ts";
import type { OntologyAssetData } from "../../shared/ontology/types.ts";

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/** 用到这个集成的地方：Agent 与应用按集成算（能调它的所有动作），本体按动作算（数据来源 integration + action） */
async function usersOf(ctx: Context, r: Resource<IntegrationConfig>, actions: string[]): Promise<Map<string, IntegrationActionUsers>> {
  const agents = (await resources(ctx, "agent")).filter((a) => ((a.data as AgentConfig).integrationIds ?? []).includes(r.id)).map((a) => a.name);
  const { workspaceAppAssets } = await import("../engine/apps/installs");
  const scope = `integrations.call:${r.data.slug}`;
  const apps = (await workspaceAppAssets(ctx)).filter((a) => !a.data.unpublishedAt && (a.data.manifest?.permissions ?? []).includes(scope)).map((a) => a.name);
  const byAction = new Map<string, Set<string>>();
  for (const o of await listAssets(ctx, { kinds: ["ontology"], withData: true })) {
    const d = o.data as Partial<OntologyAssetData> | undefined;
    for (const def of [d?.published, d?.draft]) {
      for (const ty of def?.types ?? []) {
        for (const s of ty.sources ?? []) {
          if ((s.integration !== r.data.slug && s.integration !== r.id) || !actions.includes(s.action)) continue;
          (byAction.get(s.action) ?? byAction.set(s.action, new Set()).get(s.action)!).add(o.name);
        }
      }
    }
  }
  return new Map(actions.map((name) => [name, { agents, apps, ontologies: [...(byAction.get(name) ?? [])] }]));
}

export async function integrationSavePreview(ctx: Context, raw: unknown, find: (ref: string) => Promise<Resource<IntegrationConfig>>): Promise<PreviewView | undefined> {
  const a = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const id = str(a.id);
  const actions = Array.isArray(a.actions) ? (a.actions as unknown[]).filter((x): x is Record<string, unknown> & { name: string } => !!x && typeof x === "object" && typeof (x as { name?: unknown }).name === "string") : [];
  let old: Resource<IntegrationConfig> | null = null;
  if (id) {
    try {
      old = await find(id);
    } catch {
      // 找不到要更新的集成：执行时报清楚的错，这里不给预览
      return undefined;
    }
  }
  const name = str(a.name) || old?.name || str(a.slug);
  const diff = diffIntegrationActions(old?.data.actions ?? [], actions as never);
  if (old) {
    const gone = [...diff.removed.map((x) => x.name), ...diff.renamed.map((x) => x.from.name)];
    if (gone.length) {
      const users = await usersOf(ctx, old, gone);
      diff.removed = diff.removed.map((x) => ({ ...x, users: users.get(x.name) }));
      diff.renamed = diff.renamed.map((x) => ({ ...x, users: users.get(x.from.name) }));
    }
  }
  const data: IntegrationSavePreviewData = {
    mode: old ? "update" : "create",
    name,
    ...(old ? { current: { id: old.id, name: old.name, status: old.data.status === "ready" ? "ready" : "draft" } } : {}),
    ...(old ? diff : { added: diff.added, removed: [], renamed: [], changed: [], unchanged: 0 }),
  };
  return { component: "integration_save", data: data as unknown as Record<string, unknown>, impact: [], editable: [], schema: {}, fields: {}, warnings: [] };
}
