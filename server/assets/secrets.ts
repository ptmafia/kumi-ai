// 资产里的密钥行（底层访问，不检查权限）：脱敏收集工作区全部密钥、OAuth 凭证读写、主密钥核对取样用。
// 不导入 store.ts（redact.ts 在它的导入链上），只碰数据库。
import { In, IsNull, Not, type EntitySchema } from "typeorm";
import { repo } from "../db/data-source.ts";
import { AssetAgents, AssetIntegrations, AssetMcps, AssetMemories, AssetProviders, Assets, AssetSkills, AssetTools, IntegrationCredentials, type ConfigDetailRow } from "../db/entities.ts";

const CONFIG_TABLES: Record<string, () => EntitySchema<ConfigDetailRow>> = {
  agent: () => AssetAgents,
  skill: () => AssetSkills,
  tool: () => AssetTools,
  mcp: () => AssetMcps,
  provider: () => AssetProviders,
  memory: () => AssetMemories,
  integration: () => AssetIntegrations,
};

/** 一个工作区里所有配置类资产的 config 与密钥（脱敏用） */
export async function configRowsOf(workspaceId: string, kinds = ["tool", "mcp", "provider", "integration"]): Promise<{ id: string; kind: string; config: any; secret: string | null }[]> {
  const assets = await repo(Assets).find({ where: { workspaceId, kind: In(kinds) }, select: { id: true, kind: true, locatorId: true } });
  const out: { id: string; kind: string; config: any; secret: string | null }[] = [];
  for (const kind of kinds) {
    const mine = assets.filter((a) => a.kind === kind && a.locatorId);
    if (!mine.length) continue;
    const rows = await repo(CONFIG_TABLES[kind]()).find({ where: { id: In(mine.map((a) => a.locatorId!)) } });
    const byLoc = new Map(rows.map((r) => [r.id, r]));
    for (const a of mine) {
      const r = byLoc.get(a.locatorId!);
      if (!r) continue;
      let config: any = {};
      try {
        config = JSON.parse(r.config || "{}");
      } catch {
        /* 坏数据当空 */
      }
      out.push({ id: a.id, kind, config, secret: r.secret });
    }
  }
  return out;
}

/** 一个工作区里每个人的系统集成凭据（加密后的信封原文，脱敏时由调用方解密）；只看本空间的行 */
export async function integrationCredentialSecrets(workspaceId: string): Promise<string[]> {
  const rows = await repo(IntegrationCredentials).find({ where: { workspaceId }, select: { integrationId: true, userId: true, secret: true } });
  return rows.map((r) => r.secret).filter(Boolean);
}

/** MCP 资产的明细行 id（OAuth 凭证读写用） */
export async function mcpLocator(assetId: string): Promise<string | null> {
  const a = await repo(Assets).findOne({ where: { id: assetId, kind: "mcp" }, select: { id: true, locatorId: true } });
  return a?.locatorId ?? null;
}
export const mcpDetailRepo = () => repo(AssetMcps);

/** 任意一条加密过的密钥（主密钥核对取样） */
export async function anyAssetSecret(): Promise<string | null> {
  for (const t of Object.values(CONFIG_TABLES)) {
    const row = await repo(t()).findOne({ where: { secret: Not(IsNull()) }, select: { id: true, secret: true } });
    if (row?.secret) return row.secret;
  }
  return null;
}
