// 写 Ptengine 区块配置的适配器（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 12 评审修正；检查点 CP-4；接口依据见 client.ts 的 SLPO_* 注释）。
//
// Ptengine 的区块分析读 page-analysis 的配置（page_config_index × page_block_config），按每块 yStart / yEnd 算曝光与流失，块名在同一地址同一设备里要唯一
// （composite-query loadBlockConfigs 按 blockName 建目录）。Kumi 页面是 v4，Ptengine 发布时不会给它配区块，所以由 Kumi 写：
// - 读：getSlpoConfigs 一次查 PC 与手机两份（只用档案自己的 sid，不带 blockScreenshot）；回来的配置不是这个档案的 → FOREIGN_CONFIG，不写。
// - 冲突：配置里已经有不是 Kumi 写的区块（判定：块的 elements 里没有 [data-pt-block="…"] 选择器——Kumi 写的每块都带且只带一个）→ CONFLICT，
//   一份都不写，交给界面问「接管 / 保留」；接管（takeover）后整份覆盖。没有区块的空配置不算冲突。
// - 写：没有配置先 createSlpoConfig（只建索引；同键已有时它返回已有的那份，所以建完重读一次、重判冲突）；再 updateSlpoConfig({ id, name, blocks }) 整份覆盖，
//   返回值必须是 true（Ptengine 把内部错误都吞成 false，分不出暂时与否：调用方按连续失败计）。两个设备都先检查完冲突再写。
// - 清：deleteKumiBlocks 按块 id 删掉这个地址上 Kumi 写的区块（deletePageAnalysisBE），别人配的区块不动。
// 全部经 proxy.ts callInternalGraphql（服务端内部写）：开关、编辑者以上 + 档案 edit、正文逐字核对、sid 只能是档案自己的；Ptengine 5xx / 限流交给调用方退避重试。
// 只在假后端（tests/helpers/fake-ptengine-backend.ts）上验证过；真实测试环境写入要用户授权（CP-14），之后才打开开关 PTENGINE_BLOCK_CONFIG_WRITE。
import type { Context } from "../../store";
import { errorCodeOf, KUMI_BLOCK_SELECTOR_RE, SLPO_CONFIGS_QUERY, SLPO_CREATE_MUTATION, SLPO_DELETE_BLOCKS_MUTATION, SLPO_DEVICES, SLPO_SAVE_MUTATION } from "./client.ts";
import { blockConfigWriteEnabled, callInternalGraphql } from "./proxy.ts";
import type { LoadedProfile } from "./profiles.ts";

export { blockConfigWriteEnabled };

export type SlpoDevice = (typeof SLPO_DEVICES)[number];
export type SlpoBlockInput = { name: string; yStart: number; yEnd: number; selector: string };
/** engageVersion：写进 A/B 测试版本 B 的配置桶（Ptengine 体验记录里版本 B 的编号；不给 = 页面本身的配置） */
export type BlockConfigInput = { url: string; name: string; devices: Record<SlpoDevice, SlpoBlockInput[]>; takeover?: boolean; engageVersion?: string };
export type BlockConfigWritten = { configs: { device: SlpoDevice; id: number; created: boolean; blocks: number }[] };
type ExistingBlock = { id?: unknown; name?: unknown; elements?: { selector?: unknown }[] | null };
type Existing = { id: number; profileId: string; deviceType: string; blocks: ExistingBlock[] };

/** Ptengine 拒绝、冲突或回了不该回的东西（不重试；code 是 Ptengine 的错误码或 Kumi 的判断：CONFLICT / FOREIGN_CONFIG / SAVE_REJECTED …） */
export class BlockConfigError extends Error {
  code: string;
  constructor(code: string) {
    super(`ptengine block config: ${code}`);
    this.name = "BlockConfigError";
    this.code = code;
  }
}

/** 这一块是 Kumi 写的（elements 里有 Kumi 区块选择器） */
export const isKumiBlock = (b: ExistingBlock): boolean => Array.isArray(b.elements) && b.elements.some((e) => typeof e?.selector === "string" && KUMI_BLOCK_SELECTOR_RE.test(e.selector));

async function gql<T>(ctx: Context, p: LoadedProfile, query: string, variables: Record<string, unknown>, field: string): Promise<T> {
  const r = await callInternalGraphql(ctx, p, { query, variables });
  const body = r.json as { data?: Record<string, T> | null; errors?: unknown[] } | null;
  if (r.status >= 300 || body?.errors?.length || !body?.data || !(field in body.data)) {
    const code = errorCodeOf(body) || `HTTP_${r.status}`;
    // 网关 / 服务端出错、限流：交给调用方按暂时性错误重试
    if (r.status >= 500 || r.status === 429) throw Object.assign(new Error(`ptengine ${field} ${code}`), { code });
    throw new BlockConfigError(code);
  }
  return body.data[field] as T;
}

/** 这个地址在两个设备上的现有配置（没有为 null）；回来的配置必须都是这个档案的 */
export async function readConfigs(ctx: Context, p: LoadedProfile, url: string, engageVersion?: string): Promise<Record<SlpoDevice, Existing | null>> {
  const sid = p.row.sid;
  const list = (await gql<unknown[] | null>(ctx, p, SLPO_CONFIGS_QUERY, { where: SLPO_DEVICES.map((deviceType) => ({ profileId: sid, url, deviceType, ...(engageVersion ? { engageVersion } : {}) })) }, "getSlpoConfigs")) ?? [];
  const out = { PC: null, MOBILE: null } as Record<SlpoDevice, Existing | null>;
  for (const raw of list) {
    const c = raw as { id?: unknown; profileId?: unknown; deviceType?: unknown; blocks?: unknown };
    if (c?.profileId !== sid) throw new BlockConfigError("FOREIGN_CONFIG");
    const device = SLPO_DEVICES.find((d) => d === c.deviceType);
    if (!device || typeof c.id !== "number") continue;
    out[device] = { id: c.id, profileId: sid, deviceType: device, blocks: Array.isArray(c.blocks) ? (c.blocks as ExistingBlock[]) : [] };
  }
  return out;
}

/** 把区块配置整份写进档案（PC、手机各一份）。调用方已核过开关与身份；这里经 callInternalGraphql 再核一次 */
export async function writeBlockConfig(ctx: Context, p: LoadedProfile, input: BlockConfigInput): Promise<BlockConfigWritten> {
  const sid = p.row.sid;
  const name = (input.name || input.url).slice(0, 120);
  const existing = await readConfigs(ctx, p, input.url, input.engageVersion);
  // 先把两个设备的冲突都查完再写（不写一半）
  if (!input.takeover && SLPO_DEVICES.some((d) => existing[d]?.blocks.some((b) => !isKumiBlock(b)))) throw new BlockConfigError("CONFLICT");
  const configs: BlockConfigWritten["configs"] = [];
  for (const device of SLPO_DEVICES) {
    let id = existing[device]?.id;
    const created = id === undefined;
    if (id === undefined) {
      const made = await gql<{ id?: unknown; profileId?: unknown } | null>(ctx, p, SLPO_CREATE_MUTATION, { input: { profileId: sid, url: input.url, deviceType: device, name, ...(input.engageVersion ? { engageVersion: input.engageVersion } : {}) } }, "createSlpoConfig");
      if (!made || typeof made.id !== "number" || made.profileId !== sid) throw new BlockConfigError("FOREIGN_CONFIG");
      id = made.id;
      // createSlpoConfig 遇到同键已有的配置（这期间别人刚建的）会把那份返回来：重读一次，有不是 Kumi 写的区块就当冲突
      const again = (await readConfigs(ctx, p, input.url, input.engageVersion))[device];
      if (again && again.id !== id) throw new BlockConfigError("FOREIGN_CONFIG");
      if (!input.takeover && again?.blocks.some((b) => !isKumiBlock(b))) throw new BlockConfigError("CONFLICT");
    }
    const blocks = input.devices[device].map((b) => ({ name: b.name, yStart: b.yStart, yEnd: b.yEnd, elements: [{ selector: b.selector, content: b.name, bottom: b.yEnd }] }));
    const ok = await gql<boolean>(ctx, p, SLPO_SAVE_MUTATION, { input: { id, name, blocks } }, "updateSlpoConfig");
    // savePageAnalysisConfig 出错时返回 false 而不是抛错
    if (ok !== true) throw new BlockConfigError("SAVE_REJECTED");
    configs.push({ device, id, created, blocks: blocks.length });
  }
  return { configs };
}

/** 删掉这个地址上 Kumi 写的区块（别人配的不动）；返回删了几块 */
export async function deleteKumiBlocks(ctx: Context, p: LoadedProfile, url: string, engageVersion?: string): Promise<number> {
  const existing = await readConfigs(ctx, p, url, engageVersion);
  const input = SLPO_DEVICES.flatMap((d) => {
    const c = existing[d];
    const blocks = (c?.blocks ?? []).filter((b) => isKumiBlock(b) && typeof b.id === "number").map((b) => ({ id: b.id as number, name: typeof b.name === "string" ? b.name : "" }));
    return c && blocks.length ? [{ id: c.id, blocks }] : [];
  });
  if (!input.length) return 0;
  const ok = await gql<boolean>(ctx, p, SLPO_DELETE_BLOCKS_MUTATION, { input }, "deletePageAnalysisBE");
  if (ok !== true) throw new BlockConfigError("DELETE_REJECTED");
  return input.reduce((n, c) => n + c.blocks.length, 0);
}
