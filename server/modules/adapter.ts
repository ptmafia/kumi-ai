/**
 * 官方模块的编辑层适配器（docs/superpowers/specs/2026-11-18-official-modules-design.md §6）：
 * Agent 的 module_* 工具（server/modules/tools.ts）只认这个接口，表单（server/forms）、落地页（server/landing-pages）各自实现并在模块加载时
 * registerModuleAdapter。进程内注册，没注册的模块工具会如实告诉模型「这个模块现在用不了」。
 *
 * 约定：
 * - 服务端草稿是唯一真相，rev（draftRev）是乐观锁：applyChange / restore 的 baseRev 不等于当前修订号时调 staleRev(当前修订号) 拒收，什么都不写。
 * - applyChange 自己校验（表单 repairForm + lint、落地页 guards + validate），任一条失败整笔不生效：抛 fail(400, …)。
 * - snapshot 是能原样交回 restore 的整份草稿（字符串，存进对象存储、module_revisions.snapshotSha 记它的 sha）。
 * - event 是推给打开着的编辑器的载荷（落地页 { ops }，表单 { form }），工具层合进 module_edited 事件。
 * - 权限、模块开关、资产类型由工具层先查过（getAsset need edit / view），适配器只管本模块的业务。
 */
import { fail, type Context } from "../store";
import type { ModuleId } from "../../shared/modules/registry.ts";

/**
 * 一笔改动的结果。candidate：这笔改动没有改定稿，而是写成了一份待采用候选（企划，设计 2026-11-19 §5.4-1「提案 → 采用」）——
 * 修订号不变、不记修订；人或 Agent 采用（adopt）时才成为一笔修订。
 */
export type ModuleEditResult = { rev: number; summary: string[]; event: Record<string, unknown>; candidate?: { act: string; hash: string; items: unknown[]; gaps: unknown[] }; /** 修订记在哪份资产下（版本 B：A/B 测试的资产 id；不给 = 被改的这份） */ revisionAssetId?: string };
/**
 * 改的是哪一份：不给 = 资产自己的草稿；variant "b" = 落地页 A/B 测试的版本 B（同一页的修订分支，计划 2026-11-22-ptengine-native Task 19，server/abtests/variant.ts）。
 * 只有落地页认 variant；它的修订号是版本 B 自己的（ab_tests.variantDraftRev），修订记在测试的资产 id 下（结果里的 revisionAssetId）。
 * 版本 B 只能改块的内容、增删块、移动块：SEO、代码标签、页面设置、字体、主题两版共用，改它们 400 abtest_variant_shared。
 */
export type ModuleVariant = "b";
export type ModulePart = { variant?: ModuleVariant };
/** 编辑层传给适配器的调用上下文（哪个会话发起的：企划的候选按会话累积；改哪一份） */
export type ModuleCallMeta = { sessionId?: string | null } & ModulePart;
export type ModulePublishAction = "publish" | "pause" | "resume";
/**
 * 这次发布发到哪（只有落地页用，只随 publish）：domainId 是字符串 = 发到这个客户域名的 path（不给 path：同一个域名沿用原路径，否则根路径）；
 * 不给 = 照页面记着的地址（与以前一样）。同 server/landing-pages/publish.ts 的 AddressTarget。
 */
export type ModulePublishTarget = { domainId?: string | null; path?: string };

export interface ModuleAdapter<Change = unknown> {
  id: ModuleId;
  /** 建一份新的（资产 + 业务表一行）；返回资产 id 与当前修订号 */
  /** designSpecId：搭建会话里选的设计规范（落地页用；不给 = 工作空间最近的一套，"none" = 不用）；返回里可以带 designSpec（给 AI 看的规范摘要） */
  create(ctx: Context, input: { name: string; initial?: unknown; designSpecId?: string }): Promise<{ id: string; rev: number; designSpec?: Record<string, unknown> }>;
  /** 读可编辑部分；part 是模块自己定义的局部（落地页按 data-pt-id 取局部完整 HTML、theme 取主题块） */
  read(ctx: Context, id: string, q?: { part?: string } & ModulePart): Promise<{ rev: number; content: unknown }>;
  /** 应用一笔改动：校验通过才写草稿、修订号 +1 */
  applyChange(ctx: Context, id: string, baseRev: number, change: Change, label: string, meta?: ModuleCallMeta): Promise<ModuleEditResult>;
  /** 采用一份待采用候选（只有产出候选的模块有，企划）：hash 必须是现在的候选；items 不给 = 全部。成为一笔修订（由适配器记） */
  adopt?(ctx: Context, id: string, input: { act: string; hash: string; items?: string[] }, meta?: ModuleCallMeta): Promise<{ rev: number; summary: string[]; event: Record<string, unknown> }>;
  /** 当前整份草稿的快照；给了 change（module_edit 改之前）时模块可以只快照这笔改动会动到的部分（落地页的 SEO 与分享设置） */
  snapshot(ctx: Context, id: string, change?: unknown, part?: ModulePart): Promise<{ rev: number; snapshot: string; revisionAssetId?: string }>;
  /** 把草稿换回一份快照（撤回），修订号 +1 */
  restore(ctx: Context, id: string, snapshot: string, baseRev: number, part?: ModulePart): Promise<{ rev: number; event: Record<string, unknown>; revisionAssetId?: string }>;
  /** 发布 / 暂停 / 恢复（用户在确认卡上确认后才调） */
  publish(ctx: Context, id: string, action: ModulePublishAction, note?: string, target?: ModulePublishTarget): Promise<{ url?: string; version?: number; status: string }>;
  /**
   * 确认卡的内容：将发布的地址、版本差异摘要、阻止项（有阻止项时不发布）；target 同 publish。
   * domain：发到客户域名时是哪个域名、它现在绑的 Ptengine 档案（卡上的追踪代码按它写；确认后执行前比对，变了就不按旧卡发布）
   */
  publishPreview(ctx: Context, id: string, action: ModulePublishAction, target?: ModulePublishTarget): Promise<{ url?: string; summary: string[]; blocking: string[]; domain?: { id: string; profileAssetId: string | null } }>;
  /** 程序算好的数（Agent 只转述）；period 是 YYYY-MM-DD 闭区间 */
  stats(ctx: Context, id: string, period?: { from: string; to: string }): Promise<unknown>;
}

const adapters = new Map<ModuleId, ModuleAdapter<any>>();

export function registerModuleAdapter(a: ModuleAdapter<any>): void {
  adapters.set(a.id, a);
}

/** 这个模块的适配器；还没注册时 undefined */
export function adapterFor(id: ModuleId): ModuleAdapter<any> | undefined {
  return adapters.get(id);
}

/**
 * 模块的「另一种文档」（shared/modules/registry.ts documentKinds）：资产类型不同、由同一个模块的编辑器与 AI 编辑层改。
 * 站内触达的创意（onsite_message，server/onsite/creative.ts）是落地页模块的一种文档：module_read / module_edit / module_undo 按资产类型找到它的适配器，
 * 模块开关、搭建会话、权限都按所属模块（落地页）算。
 */
const documents = new Map<string, ModuleAdapter<any>>();
export function registerModuleDocument(kind: string, a: ModuleAdapter<any>): void {
  documents.set(kind, a);
}
/** 资产类型 → 适配器：模块自己的资产走模块适配器，模块的另一种文档走它登记的适配器；都不是 undefined */
export function adapterForKind(kind: string, module: ModuleId): ModuleAdapter<any> | undefined {
  return kind === module ? adapters.get(module) : documents.get(kind);
}

/** 测试用：撤掉一个模块的适配器 */
export function _unregisterModuleAdapterForTests(id: ModuleId): void {
  adapters.delete(id);
}

/** baseRev 过期（别处改过）：拒收并带上当前修订号，Agent 重读后再改、编辑器整份重载 */
export function staleRev(currentRev: number): never {
  fail(409, "内容在别处改过了（现在是第 {currentRev} 版），请重新读取后再改", { currentRev }, { code: "stale_rev", details: { currentRev } });
}
