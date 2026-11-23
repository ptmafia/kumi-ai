/**
 * Ptengine 体验记录适配器（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 21；检查点 CP-13、CP-15）：A/B 测试在 Ptengine 里是一条 INLINE 体验记录
 * （对照组 + 版本 B）。同一组方法按 ab_tests 行上的 engageVersion 分派到 v5.ts / v4.ts。
 * 站内触达（第 5 期 Task 29）的 POPUP / STICKY_BAR 投放记录在 onsite.ts（onsiteEngage：建 / 整份重写 / 发布 / 排期 / 停止 / 删除，4.0；开关 PTENGINE_ONSITE_WRITE；
 * 报告 deliveryReport（Task 31）：4.0 施策报告 v4.ts v4DeliveryReport / 5.0 experience_report v5.ts v5DeliveryReport，同一形状 DeliveryReport），
 * 与 A/B 测试共用 wire.ts 的固定文档与 proxy.ts 的内部写，正文检查与开关分开：
 *   create / status / updateRates / updateChanges / bindGoals / publish / pause / stopOthers / remove / detail / list / abReport / preview
 *
 * 每次调用都先做这几道（任何一道不过都不发请求）：
 *   1. 写的方法先看开关 PTENGINE_ABTEST_WRITE（默认关；关着时零调用，proxy.ts 里每个写字段 / 路径再挡一次）；
 *   2. 双重校验之一——Kumi 资产记录：按测试资产 id 重新从库里读 ab_tests 行，调用方给的 engageId / sid / 档案 / 代际必须与库里一致；
 *      档案按调用者的 Kumi 权限读（写要档案 edit，读要 view），档案的 sid 必须是行上的 sid（伪造的 sid 拒绝）；
 *   3. 5.0：名单（PTENGINE_V5_PUBLISH_SIDS）外的 sid 不建、不发布、不改流量、不推全、不签预览（Ptengine 的 5.0 发布门控只在前端，后端不校验，不能绕过灰度）；
 *      停止（pause）与删除草稿（remove，放弃发布）不受名单限制——名单收回时进行中的测试仍要能停下、没发出去的草稿仍要能收回；
 *   4. 双重校验之二——Ptengine 那边：对已有记录的每次写之前先按档案查列表，记录 id 必须在这个 sid 名下（4.0 queryEngageV4ListWithIds、5.0 queryHarnessExperienceList）。
 *   5. 对已有记录的写（停止除外）先读详情：在 Ptengine 里被删了 → abtest_engage_not_found；被改过（不是 Kumi 建的形状）→ abtest_engage_mismatch（edited_in_ptengine），不盖掉人的改动。
 * 写都记审计 ab_test.engage（成功 ok、失败 failed（带 Ptengine 错误码）、前置校验没过 refused）。错误映射见 common.ts engageError；凭证失效走 proxy.ts（档案标「需要重新连接」、409 ptengine_reconnect）。
 * 建成后的 engageId 由调用方（Task 22 发布编排）经 transitionAbTest / noteAbTestStage 记进 ab_tests 行，之后的调用才认它。
 */
import { ApiError, audit, fail, type Context } from "../../../store";
import { repo } from "../../../db/data-source.ts";
import { AbTests, type AbTestRow } from "../../../db/entities.ts";
import { ptengineV5PublishSids } from "../../../config.ts";
import { wireChangesProblem } from "../../../../shared/abtests/diff.ts";
import { abtestWriteGate, withPtengineSignal } from "../proxy.ts";
import { loadProfile, type LoadedProfile } from "../profiles.ts";
import { DELETE_MUTATION, ENGAGE_ID_RE, PAUSE_MUTATION, PUBLISH_MUTATION, STOP_OTHERS_MUTATION } from "./wire.ts";
import { asStatus, engageMismatch, gql, type EngageCreated, type EngageCreateInput, type EngageCreateState, type EngageDetail, type EngageImpl, type EngageListItem, type EngageReport, type EngageReportQuery, type EngageStatus } from "./common.ts";
import { v5 } from "./v5.ts";
import { v4 } from "./v4.ts";

export type { DeliveryNumbers, DeliveryQuery, DeliveryReport, EngageCreated, EngageCreateInput, EngageCreateState, EngageDetail, EngageListItem, EngageReport, EngageReportQuery, EngageStatus } from "./common.ts";

/** 调用方手里的测试（ab_tests 行的这几列）；每次都和库里的比 */
export type EngageTarget = Pick<AbTestRow, "id" | "engageId" | "sid" | "profileAssetId" | "engageVersion">;

const impl = (v: AbTestRow["engageVersion"]): EngageImpl => (v === "v5" ? v5 : v4);

type Op = "create" | "status" | "updateRates" | "updateChanges" | "bindGoals" | "publish" | "pause" | "stopOthers" | "remove" | "detail" | "list" | "abReport" | "preview";
const WRITES = new Set<Op>(["create", "updateRates", "updateChanges", "bindGoals", "publish", "pause", "stopOthers", "remove", "preview"]);

function notListed(sid: string): never {
  fail(409, "这个档案不在 Ptengine 新版 A/B 测试的发布名单里，Kumi 不会替它发布", undefined, { code: "abtest_v5_not_listed", details: { sid } });
}

/** 前置校验（开关、Kumi 资产记录、档案权限与 sid、5.0 名单）；返回库里的行与档案 */
async function prepare(ctx: Context, t: EngageTarget, op: Op): Promise<{ row: AbTestRow; p: LoadedProfile }> {
  const write = WRITES.has(op);
  if (write) abtestWriteGate();
  const row = await repo(AbTests).findOneBy({ id: t.id, workspaceId: ctx.workspaceId });
  if (!row) fail(404, "找不到资产，或资产不属于当前工作空间", undefined, { code: "abtest_not_found" });
  if (row!.sid !== t.sid || row!.profileAssetId !== t.profileAssetId || row!.engageVersion !== t.engageVersion || (row!.engageId ?? null) !== (t.engageId ?? null)) throw engageMismatch("asset_record");
  const p = await loadProfile(ctx, row!.profileAssetId, write ? "edit" : "view");
  if (p.row.sid !== row!.sid) throw engageMismatch("sid");
  if (row!.engageVersion === "v5" && write && op !== "pause" && op !== "remove" && !ptengineV5PublishSids().has(row!.sid)) notListed(row!.sid);
  return { row: row!, p };
}

/** 已有记录：Kumi 记着的 id 在这个档案名下（Ptengine 列表） */
async function owned(ctx: Context, row: AbTestRow, p: LoadedProfile): Promise<string> {
  const id = row.engageId;
  if (!id) fail(409, "这个 A/B 测试还没有在 Ptengine 里建记录", undefined, { code: "abtest_engage_missing" });
  if (!ENGAGE_ID_RE.test(id!)) throw engageMismatch("engage_id");
  if (!(await impl(row.engageVersion).owns(ctx, p, id!))) throw engageMismatch("not_in_profile");
  return id!;
}

/** 要写之前的详情：在 Ptengine 里被删了 → 找不到；被改过（不是 Kumi 建的形状）→ 停下，不把人在 Ptengine 里的改动盖掉 */
async function writableDetail(ctx: Context, row: AbTestRow, p: LoadedProfile, id: string): Promise<EngageDetail> {
  const d = await impl(row.engageVersion).detail(ctx, p, id);
  if (d.status === "DELETED") fail(404, "在 Ptengine 档案「{name}」里找不到这个 A/B 测试的记录", { name: p.asset.name }, { code: "abtest_engage_not_found", details: { status: d.status } });
  if (d.edited) throw engageMismatch("edited_in_ptengine");
  return d;
}

/** 审计过的错误（不再记成 refused） */
const AUDITED = new WeakSet<object>();
const errCode = (e: unknown) => (e instanceof ApiError ? e.code : "error");

/** 写的审计（成功与失败都记；失败照样抛） */
async function audited<T>(ctx: Context, row: AbTestRow, op: Op, run: () => Promise<T>, extra: (r: T) => Record<string, unknown> = () => ({})): Promise<T> {
  const base = { op, sid: row.sid, profileAssetId: row.profileAssetId, engageVersion: row.engageVersion, engageId: row.engageId };
  try {
    const r = await run();
    await audit(ctx, "ab_test.engage", row.id, { ...base, result: "ok", ...extra(r) });
    return r;
  } catch (e) {
    await audit(ctx, "ab_test.engage", row.id, { ...base, result: "failed", code: errCode(e), ptengineCode: e instanceof ApiError ? ((e.details as { ptengineCode?: unknown } | undefined)?.ptengineCode ?? null) : null });
    if (e && typeof e === "object") AUDITED.add(e);
    throw e;
  }
}

/** 写的入口：前置校验没过（开关、记录对不上、名单、参数、归属……）也记审计 result: "refused"，然后照样抛 */
async function writeOp<T>(ctx: Context, t: EngageTarget, op: Op, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (e) {
    if (!(e && typeof e === "object" && AUDITED.has(e))) await audit(ctx, "ab_test.engage", String(t.id ?? ""), { op, sid: t.sid, profileAssetId: t.profileAssetId, engageVersion: t.engageVersion, engageId: t.engageId ?? null, result: "refused", code: errCode(e) });
    throw e;
  }
}

const rateProblem = (r: { control: number; variant: number }) => ![r.control, r.variant].every((x) => Number.isFinite(x) && x >= 0 && x <= 1) || Math.abs(r.control + r.variant - 1) > 0.001;
const badRates = (): never => fail(400, "两个版本的流量合计必须是 100%", undefined, { code: "abtest_traffic_sum" });
const tooLarge = (problem: string): never => fail(409, "版本 B 的改动太大或不完整，没法写进 Ptengine：请减少一次改动的区块再试", undefined, { code: "abtest_changes_too_large", details: { problem } });

/**
 * 建体验记录草稿（INLINE、对照组 + 版本 B、全部访客）；同一个 idemKey 重试不会多建（replayed: true 时这次的正文没有写进去，调用方回读核对）。
 * 对照组必须还是线上那一版（原版在草稿阶段发布了新版本 → 409 abtest_base_outdated，先对齐）。
 */
export async function create(ctx: Context, t: EngageTarget, input: EngageCreateInput): Promise<EngageCreated> {
  return writeOp(ctx, t, "create", async () => {
    if (t.engageId) fail(409, "这个 A/B 测试已经在 Ptengine 里建过记录了", undefined, { code: "abtest_engage_exists" });
    const { row, p } = await prepare(ctx, t, "create");
    if (rateProblem(input.rates)) badRates();
    // 改动清单超上限（CP-10）或不是 Kumi 产出的形状：不发
    const problem = wireChangesProblem(input.changes);
    if (problem) tooLarge(problem);
    await (await import("../../../abtests/diff.ts")).assertBaseCurrent(row);
    return audited(ctx, row, "create", () => impl(row.engageVersion).create(ctx, p, input), (r) => ({ engageId: r.engageId, replayed: r.replayed, changes: input.changes.length }));
  });
}

/** 按幂等键问「建没建成」（超时 / 进程中断后恢复用） */
export async function status(ctx: Context, t: EngageTarget, idemKey: string): Promise<EngageCreateState> {
  const { row, p } = await prepare(ctx, t, "status");
  return impl(row.engageVersion).status(ctx, p, idemKey);
}

export async function detail(ctx: Context, t: EngageTarget): Promise<EngageDetail> {
  const { row, p } = await prepare(ctx, t, "detail");
  return impl(row.engageVersion).detail(ctx, p, await owned(ctx, row, p));
}

/** 这个档案名下的体验记录（只列 Kumi 记着的这一条：4.0 没有轻量的整表列表） */
export async function list(ctx: Context, t: EngageTarget): Promise<EngageListItem[]> {
  const { row, p } = await prepare(ctx, t, "list");
  return impl(row.engageVersion).list(ctx, p, row.engageId ? [row.engageId] : []);
}

/** 改流量（0–1，合计 1）：只保存，运行中的要再发布一次才生效 */
export async function updateRates(ctx: Context, t: EngageTarget, rates: { control: number; variant: number }): Promise<void> {
  return writeOp(ctx, t, "updateRates", async () => {
    if (rateProblem(rates)) badRates();
    const { row, p } = await prepare(ctx, t, "updateRates");
    const id = await owned(ctx, row, p);
    const d = await writableDetail(ctx, row, p, id);
    await audited(ctx, row, "updateRates", () => impl(row.engageVersion).updateRates(ctx, p, d, rates), () => ({ rates }));
  });
}

/**
 * 换版本 B 的改动（草稿阶段版本 B 又改了：沿用同一条记录，不重建、不留孤儿草稿）。只在 Ptengine 那边还是草稿时（409 abtest_engage_not_draft）；
 * 版本 id、名字、流量不变（5.0 update_experience_creatives、4.0 updateEngageV4 整表带回只换版本 B 两端的 inline）。
 */
export async function updateChanges(ctx: Context, t: EngageTarget, changes: unknown[]): Promise<void> {
  return writeOp(ctx, t, "updateChanges", async () => {
    const problem = wireChangesProblem(changes);
    if (problem) tooLarge(problem);
    const { row, p } = await prepare(ctx, t, "updateChanges");
    const id = await owned(ctx, row, p);
    const d = await writableDetail(ctx, row, p, id);
    if (d.status !== "DRAFT") fail(409, "Ptengine 里这个 A/B 测试已经不是草稿了，版本 B 的改动不能再换", undefined, { code: "abtest_engage_not_draft", details: { status: d.status } });
    await audited(ctx, row, "updateChanges", () => impl(row.engageVersion).updateChanges(ctx, p, d, changes), () => ({ changes: changes.length }));
  });
}

/** 换绑定的转化目标（发布编排「绑定目标」一步回读对不上时补写）：只在 Ptengine 那边还是草稿时 */
export async function bindGoals(ctx: Context, t: EngageTarget, goals: EngageCreateInput["goals"]): Promise<void> {
  return writeOp(ctx, t, "bindGoals", async () => {
    if (!Array.isArray(goals) || !goals.length || goals.length > 4) fail(400, "转化目标不对", undefined, { code: "invalid_goal" });
    const { row, p } = await prepare(ctx, t, "bindGoals");
    const id = await owned(ctx, row, p);
    const d = await writableDetail(ctx, row, p, id);
    if (d.status !== "DRAFT") fail(409, "Ptengine 里这个 A/B 测试已经不是草稿了，转化目标不能再换", undefined, { code: "abtest_engage_not_draft", details: { status: d.status } });
    await audited(ctx, row, "bindGoals", () => impl(row.engageVersion).bindGoals(ctx, p, d, goals), () => ({ goals: goals.map((g) => g.id) }));
  });
}

/** 发布（对真实访客生效） */
export async function publish(ctx: Context, t: EngageTarget): Promise<{ status: EngageStatus }> {
  return writeOp(ctx, t, "publish", async () => {
    const { row, p } = await prepare(ctx, t, "publish");
    const id = await owned(ctx, row, p);
    await writableDetail(ctx, row, p, id);
    return audited(
      ctx,
      row,
      "publish",
      async () => {
        const r = await gql<{ id?: unknown; status?: unknown } | null>(ctx, p, PUBLISH_MUTATION, { id }, "publishEngageV4");
        if (!r || r.id !== id) throw engageMismatch("published");
        return { status: asStatus(r.status) };
      },
      (r) => ({ status: r.status }),
    );
  });
}

/** 停止投放（pauseEngageV4 恒回 true，所以回读一次状态）。在 Ptengine 里被改过也照样停（停下总是安全的） */
export async function pause(ctx: Context, t: EngageTarget): Promise<{ status: EngageStatus }> {
  return writeOp(ctx, t, "pause", async () => {
    const { row, p } = await prepare(ctx, t, "pause");
    const id = await owned(ctx, row, p);
    const g = impl(row.engageVersion);
    return audited(
      ctx,
      row,
      "pause",
      async () => {
        await gql<boolean>(ctx, p, PAUSE_MUTATION, { id }, "pauseEngageV4");
        return { status: (await g.detail(ctx, p, id)).status };
      },
      (r) => ({ status: r.status }),
    );
  });
}

/**
 * 删掉 Kumi 建的记录：放弃发布（Task 22）只删 Ptengine 里还是草稿、没对访客生效的；删除测试（Task 24，ended: true）也删已经停下的（PAUSE）。
 * deleteEngageV4 是软删除、按 header sid + id 找；在投放的（RUNNING / SCHEDULED）一律不删：409 abtest_engage_not_draft（先停止）。
 * 回读列表确认已经不在这个档案名下。在 Ptengine 里被改过也照样删（这条记录是 Kumi 为这个测试建的，放弃 / 删除测试就是不要它了）；已经不在了当作删过了。
 */
export async function remove(ctx: Context, t: EngageTarget, o: { ended?: boolean } = {}): Promise<void> {
  return writeOp(ctx, t, "remove", async () => {
    const { row, p } = await prepare(ctx, t, "remove");
    const id = row.engageId;
    if (!id) fail(409, "这个 A/B 测试还没有在 Ptengine 里建记录", undefined, { code: "abtest_engage_missing" });
    if (!ENGAGE_ID_RE.test(id!)) throw engageMismatch("engage_id");
    const g = impl(row.engageVersion);
    if (!(await g.owns(ctx, p, id!))) return;
    // 只删还没对访客生效的草稿：已经在投放 / 停过的不删（停下走 pause；放弃发布只在草稿上）
    const d = await g.detail(ctx, p, id!);
    if (d.status === "DELETED") return;
    if (d.status !== "DRAFT" && !(o.ended && d.status === "PAUSE")) fail(409, "Ptengine 里这个 A/B 测试已经不是草稿了，不能删：已经在投放的要先停止", undefined, { code: "abtest_engage_not_draft", details: { status: d.status } });
    await audited(ctx, row, "remove", async () => {
      await gql<unknown>(ctx, p, DELETE_MUTATION, { id }, "deleteEngageV4");
      if (await g.owns(ctx, p, id!)) throw engageMismatch("deleted");
    });
  });
}

/**
 * 删掉一条已经和 Kumi 测试行脱钩的记录（测试已彻底删除 / 工作空间删除时：调用方带着当时的 sid、记录 id、档案、代际）。经内部写门禁；
 * 档案按调用者权限读、sid 必须对得上；只删草稿 / 已停止的（在投放的 409 abtest_engage_not_draft）；已经不在这个档案名下 / 已删当作删过。审计记在测试 id 上。
 * o.signal：取消时在途的 Ptengine 请求当场中止、后面的不再发出（工作空间删除限时尽力删，server/workspace-delete.ts）。
 */
export async function removeRecord(ctx: Context, rec: { testId: string; sid: string; engageId: string; profileAssetId: string; engageVersion: string }, o: { signal?: AbortSignal } = {}): Promise<void> {
  const t = { id: rec.testId, engageId: rec.engageId, sid: rec.sid, profileAssetId: rec.profileAssetId, engageVersion: rec.engageVersion } as EngageTarget;
  return withPtengineSignal(o.signal, () => writeOp(ctx, t, "remove", async () => {
    abtestWriteGate();
    const p = await loadProfile(ctx, rec.profileAssetId, "edit");
    if (p.row.sid !== rec.sid) throw engageMismatch("sid");
    if (!ENGAGE_ID_RE.test(rec.engageId)) throw engageMismatch("engage_id");
    const g = impl(rec.engageVersion as AbTestRow["engageVersion"]);
    if (!(await g.owns(ctx, p, rec.engageId))) return;
    const d = await g.detail(ctx, p, rec.engageId);
    if (d.status === "DELETED") return;
    if (d.status !== "DRAFT" && d.status !== "PAUSE") fail(409, "Ptengine 里这个 A/B 测试已经不是草稿了，不能删：已经在投放的要先停止", undefined, { code: "abtest_engage_not_draft", details: { status: d.status } });
    await audited(ctx, { ...t, workspaceId: ctx.workspaceId } as unknown as AbTestRow, "remove", async () => {
      await gql<unknown>(ctx, p, DELETE_MUTATION, { id: rec.engageId }, "deleteEngageV4");
      if (await g.owns(ctx, p, rec.engageId)) throw engageMismatch("deleted");
    });
  }));
}

/** 推全过渡：只留一个版本、100% 流量（stopOtherVersionTraffic；找不到时 Ptengine 回 false） */
export async function stopOthers(ctx: Context, t: EngageTarget, keep: "control" | "variant"): Promise<void> {
  return writeOp(ctx, t, "stopOthers", async () => {
    const { row, p } = await prepare(ctx, t, "stopOthers");
    const id = await owned(ctx, row, p);
    const d = await writableDetail(ctx, row, p, id);
    const v = d.versions.find((x) => x.control === (keep === "control"));
    if (!v) throw engageMismatch("versions");
    await audited(
      ctx,
      row,
      "stopOthers",
      async () => {
        const ok = await gql<boolean>(ctx, p, STOP_OTHERS_MUTATION, { input: { id, versionId: v.id } }, "stopOtherVersionTraffic");
        if (ok !== true) throw engageMismatch("stop_others");
      },
      () => ({ keep }),
    );
  });
}

/** A/B 报告（只读 A/B 层：5.0 experience_abtest_report、4.0 A/B 分析） */
export async function abReport(ctx: Context, t: EngageTarget, q: EngageReportQuery = {}): Promise<EngageReport> {
  const { row, p } = await prepare(ctx, t, "abReport");
  const id = await owned(ctx, row, p);
  const g = impl(row.engageVersion);
  return g.report(ctx, p, await g.detail(ctx, p, id), q);
}

/** 预览链接：在真实页面上看版本 B（5.0 preview_inline_version 可带还没保存的改动；4.0 预览已保存的版本 B） */
export async function preview(ctx: Context, t: EngageTarget, o: { baseUrl: string; changes?: unknown[] }): Promise<{ url: string; previewKey: string }> {
  return writeOp(ctx, t, "preview", async () => {
    if (o.changes) {
      const problem = wireChangesProblem(o.changes);
      if (problem) tooLarge(problem);
    }
    const { row, p } = await prepare(ctx, t, "preview");
    const id = await owned(ctx, row, p);
    const d = await writableDetail(ctx, row, p, id);
    const r = await audited(ctx, row, "preview", async () => ({ ...(await impl(row.engageVersion).previewKey(ctx, p, d, row.engageVersion === "v5" ? (o.changes ?? null) : null)), antiFlicker: d.antiFlicker }));
    return { url: previewUrl(o.baseUrl, r.previewKey, { antiFlicker: r.antiFlicker, inline: r.inlineFlag, sid: p.row.sid }), previewKey: r.previewKey };
  });
}

/** 预览地址（Ptengine 前端 popupPreviewApi.ts:69-85 / ExperiencePreviewQrCodeDialog.vue 同一组参数；SDK 按 preview_ptx_token 取预览配置） */
export function previewUrl(baseUrl: string, key: string, o: { antiFlicker: boolean; inline: boolean; sid: string }): string {
  const q = `preview_ptx_token=${encodeURIComponent(key)}&hasAntiFlicker=${o.antiFlicker ? 1 : 0}&hasInline=${o.inline ? 1 : 0}&hasRedirect=0&pt_sid=${encodeURIComponent(o.sid)}`;
  const [head, hash] = baseUrl.split("#", 2) as [string, string | undefined];
  return `${head}${head.includes("?") ? "&" : "?"}${q}${hash !== undefined ? `#${hash}` : ""}`;
}

export const engage = { create, status, detail, list, updateRates, updateChanges, bindGoals, publish, pause, stopOthers, remove, removeRecord, abReport, preview };
export { onsiteEngage } from "./onsite.ts";
