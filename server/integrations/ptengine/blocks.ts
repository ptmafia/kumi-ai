// 写 Ptengine 区块配置的适配器（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 12；热图调研 2026-11-21-ptengine-heatmap-experience-insight.md §3.2、§5；检查点 CP-4）。
//
// Kumi 页面都是 v4，Ptengine 发布时的 saveBlockConfig 对 v4 直接跳过，所以区块配置由 Kumi 写：页面地址 × 设备（PC / 手机）各一份 LPO 配置，
// blocks = Kumi 顶层区块的 { name, selectors: ['[data-pt-block="<块 id>"]'] }（选择器格式以 PQ-6 答复为准）。
// - 先 getLpoConfigs 找这个档案 × 地址 × 设备的配置：有 → saveLpoConfig({ id, name, blocks }) 整份覆盖（Ptengine 按配置 id 先删后插，不留旧区块）；
//   没有 → createLpoConfig({ profileId, url, deviceType, name, blocks })。
// - 双重校验：saveLpoConfig 只认配置 id，Ptengine 不比对档案——Kumi 只写 getLpoConfigs 用档案自己的 sid 查回来、且回来的 profileId 就是这个 sid 的配置；
//   新建回来的 profileId 不对也算失败。
// - 全部经 proxy.ts callInternalGraphql（服务端内部写）：开关 PTENGINE_BLOCK_CONFIG_WRITE、编辑者以上 + 档案 edit、正文只收区块配置字段、sid 只能是档案自己的，
//   共用代理限流与凭证失效处理。调用方（server/landing-pages/blocks.ts 的后台任务）负责以发布人的身份调用与审计。
// 只在假后端（tests/helpers/fake-ptengine-backend.ts）上验证过；真实测试环境写入要用户授权（CP-14），之后才打开开关。
import type { Context } from "../../store";
import { errorCodeOf, LPO_CONFIGS_QUERY, LPO_CREATE_MUTATION, LPO_DEVICES, LPO_SAVE_MUTATION } from "./client.ts";
import { blockConfigWriteEnabled, callInternalGraphql } from "./proxy.ts";
import type { LoadedProfile } from "./profiles.ts";

export { blockConfigWriteEnabled };

export type BlockConfigInput = { url: string; name: string; blocks: { name: string; selectors: string[] }[] };
export type BlockConfigWritten = { configs: { device: (typeof LPO_DEVICES)[number]; id: string; created: boolean }[] };

/** Ptengine 拒绝或回了不该回的东西（不重试；code 是 Ptengine 的错误码或 Kumi 的判断） */
export class BlockConfigError extends Error {
  code: string;
  constructor(code: string) {
    super(`ptengine block config: ${code}`);
    this.name = "BlockConfigError";
    this.code = code;
  }
}

type Gql<T> = { data?: T | null; errors?: unknown[] } | null;

async function gql<T>(ctx: Context, p: LoadedProfile, query: string, variables: Record<string, unknown>, field: string): Promise<T> {
  const r = await callInternalGraphql(ctx, p, { query, variables });
  const body = r.json as Gql<Record<string, T>>;
  if (r.status >= 300 || body?.errors?.length || !body?.data || !(field in body.data)) {
    const code = errorCodeOf(body) || `HTTP_${r.status}`;
    // 网关 / 服务端出错：交给调用方按暂时性错误重试
    if (r.status >= 500) throw Object.assign(new Error(`ptengine ${field} ${code}`), { code });
    throw new BlockConfigError(code);
  }
  return body.data[field] as T;
}

/** 把区块配置整份写进档案（PC、手机各一份）。调用方已核过开关与身份；这里经 callInternalGraphql 再核一次 */
export async function writeBlockConfig(ctx: Context, p: LoadedProfile, input: BlockConfigInput): Promise<BlockConfigWritten> {
  const sid = p.row.sid;
  const blocks = input.blocks.map((b) => ({ name: b.name, selectors: b.selectors }));
  const name = (input.name || input.url).slice(0, 120);
  const configs: BlockConfigWritten["configs"] = [];
  for (const device of LPO_DEVICES) {
    const found = (await gql<{ id?: unknown; profileId?: unknown; url?: unknown; deviceType?: unknown }[] | null>(ctx, p, LPO_CONFIGS_QUERY, { where: [{ profileId: sid, url: input.url, deviceType: device }] }, "getLpoConfigs")) ?? [];
    // 回来的配置必须都是这个档案的（Ptengine 按 where 查；不是就说明对不上，不写）
    if (found.some((c) => c?.profileId !== sid)) throw new BlockConfigError("FOREIGN_CONFIG");
    const hit = found.find((c) => typeof c?.id === "string" && c.id && (c.deviceType === undefined || c.deviceType === null || c.deviceType === device));
    if (hit) {
      const ok = await gql<boolean>(ctx, p, LPO_SAVE_MUTATION, { input: { id: hit.id as string, name, blocks } }, "saveLpoConfig");
      if (ok !== true) throw new BlockConfigError("SAVE_REJECTED");
      configs.push({ device, id: hit.id as string, created: false });
      continue;
    }
    const made = await gql<{ id?: unknown; profileId?: unknown } | null>(ctx, p, LPO_CREATE_MUTATION, { input: { profileId: sid, url: input.url, deviceType: device, name, blocks } }, "createLpoConfig");
    if (!made || typeof made.id !== "string" || made.profileId !== sid) throw new BlockConfigError("FOREIGN_CONFIG");
    configs.push({ device, id: made.id, created: true });
  }
  return { configs };
}
