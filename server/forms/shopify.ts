/**
 * 表单「推送到 Shopify」（照 survey-form backend/src/shopify/{client,customers,push,admin}.ts，设计 §15）：
 * 填写者提交完整答卷后，按表单里的邮箱题找到 Shopify 顾客，追加标签（tagsAdd）、写顾客自定义字段（metafieldsSet），查不到时按配置跳过或新建。
 *
 * Kumi 的做法：
 * - **店铺连接不另存**：用工作空间里已有的 Shopify 集成（连接与能力里接好的那个），按集成的凭据发请求（server/integrations/engine.ts callIntegration：
 *   客户端凭据换令牌、过期续期、出站防护、平台错误脱敏都在那里）。推送用的 GraphQL 是这里写死的几条固定查询，挂成一个临时动作发出去，不改集成定义。
 * - **推送记录**存 form_shopify_sync（迁移 1758000080200）：提交成功后同步写一行（写不进去只记日志，绝不影响提交），推送交给定时任务（server/engine/scheduler.ts）；
 *   失败按 1 / 4 / 16 / 64 分钟退避，最多自动试 5 次；之后只能手动重推。
 * - 并发安全同 survey-form：推之前用条件 UPDATE「认领」（nextAt 设成租约到期时刻，同时就是认领凭证），落状态的 UPDATE 都带「nextAt 仍是我的租约」。
 *
 * 管理接口（server/forms/api.ts）：GET  /api/forms/:id/shopify/status、GET /api/forms/:id/shopify/customer-fields、POST /api/forms/:id/shopify/preview、
 * GET /api/forms/:id/shopify/records、POST /api/forms/:id/shopify/records/:rid/retry。推送配置本身随表单设置保存（PUT /api/forms/:id/settings 的 collect.shopify）。
 */
import { randomBytes } from "node:crypto";
import { In, LessThan, Not } from "typeorm";
import { repo } from "../db/data-source.ts";
import { FormShopifySync, FormResponses, type FormRow, type FormShopifySyncRow } from "../db/entities.ts";
import { ApiError, audit, fail, now, resource, resources, type Context } from "../store";
import type { IntegrationConfig, Resource } from "../../shared/types.ts";
import type { Answers, FormDef } from "../../shared/forms/form.ts";
import {
  maskEmail,
  normalizeShopifySync,
  PARTIAL_PREFIX,
  SHOPIFY_LIMITS,
  SHOPIFY_MAX_ATTEMPTS,
  SHOPIFY_REQUIRED_SCOPES,
  type ShopifyCustomerField,
  type ShopifyIntegrationInfo,
  type ShopifySkipReason,
  type ShopifyStatus,
  type ShopifySync,
  type ShopifySyncRecord,
  type ShopifySyncState,
} from "../../shared/forms/shopify.ts";
import { planShopifyPush, type PlannedMetafield, type ShopifyPlan } from "../../shared/forms/shopifyPush.ts";

// ── 错误 ───────────────────────────────────────────────────────────────

export type ShopifyErrorCode = "not_connected" | "unauthorized" | "network" | "http_error" | "graphql_error" | "user_error";

export class ShopifyError extends Error {
  constructor(
    readonly code: ShopifyErrorCode,
    message: string,
    readonly retryable: boolean,
  ) {
    super(message);
    this.name = "ShopifyError";
  }
}

const MESSAGE_MAX = 500;
const clip = (s: string) => (s.length > MESSAGE_MAX ? `${s.slice(0, MESSAGE_MAX)}…` : s);

// ── 找集成 ─────────────────────────────────────────────────────────────

const systemCtx = (workspaceId: string): Context => ({ workspaceId, userId: "system", role: "owner", system: true });

/** 集成地址里的店铺（xxx.myshopify.com），认不出是空串 */
function shopOf(cfg: IntegrationConfig): string {
  try {
    const h = new URL(cfg.baseUrl).hostname.toLowerCase();
    return h.endsWith(".myshopify.com") ? h : "";
  } catch {
    return "";
  }
}

const isShopify = async (r: Resource<IntegrationConfig>) => {
  const { detectPlatform } = await import("../ontology/packs/index.ts");
  return !!r.data && typeof r.data === "object" && detectPlatform(r.data).platform === "shopify";
};

/**
 * 操作人看得到的 Shopify 集成（按地址 + 动作指纹认，不看名字；同 server/ontology/packs detectPlatform）。
 * 配置推送、看连接状态都按操作人自己的资产权限：别人的私有集成既看不到，也选不了。
 */
export async function visibleShopifyIntegrations(ctx: Context): Promise<Resource<IntegrationConfig>[]> {
  const list = (await resources(ctx, "integration")) as Resource<IntegrationConfig>[];
  const out: Resource<IntegrationConfig>[] = [];
  for (const r of list) if (await isShopify(r)) out.push(r);
  return out;
}

/**
 * 推送时用的集成：只认配置里存下的那一个（配置时已按操作人权限校验过，见 checkShopifySettings）；不再自动挑。
 * 用系统身份读（匿名提交、定时任务里没有用户）；集成被删或不再是 Shopify 时返回 null（记「没连接」）。
 */
export async function pickIntegration(workspaceId: string, sync: Pick<ShopifySync, "integrationId"> | undefined): Promise<Resource<IntegrationConfig> | null> {
  if (!sync?.integrationId) return null;
  const r = (await resource(systemCtx(workspaceId), sync.integrationId, "integration").catch(() => null)) as Resource<IntegrationConfig> | null;
  return r && (await isShopify(r)) ? r : null;
}

/**
 * 保存推送配置前（PUT /forms/:id/settings）：打开推送或换了集成时，集成必须是操作人看得到的 Shopify 集成；
 * 没选时，操作人只看得到一个就用它并存下 id，看得到多个要先选、一个都没有要先接。打开推送 / 换集成记一条审计（谁、哪个集成）。
 * 返回要存的配置。
 */
export async function checkShopifySettings(ctx: Context, formId: string, prev: ShopifySync | undefined, next: ShopifySync | undefined): Promise<ShopifySync | undefined> {
  if (!next) return next;
  const changed = next.integrationId !== (prev?.integrationId ?? "");
  const turningOn = next.enabled && !prev?.enabled;
  if (!next.enabled && !changed) return next;
  const visible = await visibleShopifyIntegrations(ctx);
  let chosen: Resource<IntegrationConfig> | undefined;
  if (next.integrationId) {
    chosen = visible.find((r) => r.id === next.integrationId);
    if (!chosen) fail(400, "选的 Shopify 集成不存在，或者你没有权限使用它", undefined, { code: "shopify_integration_invalid" });
  } else if (next.enabled) {
    if (!visible.length) fail(400, "这个工作空间还没有接好 Shopify", undefined, { code: "shopify_not_connected" });
    if (visible.length > 1) fail(400, "工作空间里有多个 Shopify 集成，请先选一个", undefined, { code: "shopify_integration_required" });
    chosen = visible[0];
  }
  const out = { ...next, integrationId: chosen?.id ?? "" };
  if (chosen && (turningOn || changed)) await audit(ctx, "form.shopify_push", formId, { integrationId: chosen.id, integration: chosen.name, enabled: out.enabled });
  return out;
}

// ── GraphQL ────────────────────────────────────────────────────────────

/** 推送用的固定查询挂成一个临时动作发出去（集成定义不变；参数只有 query / variables，query 都是这个文件里写死的） */
const PUSH_ACTION = "kumi_form_shopify";

function withPushAction(integ: Resource<IntegrationConfig>, write: boolean): Resource<IntegrationConfig> {
  const action = { name: PUSH_ACTION, title: "Kumi form push", description: "", method: "POST" as const, path: "/graphql.json", input: { type: "object" }, effect: write ? ("write" as const) : ("read" as const) };
  return { ...integ, data: { ...integ.data, actions: [...(integ.data.actions ?? []).filter((a) => a.name !== PUSH_ACTION), action] } };
}

/** Shopify 偶尔以 HTTP 200 + 这些错误码回报自己的临时故障，值得重试 */
const TRANSIENT_CODES = ["THROTTLED", "INTERNAL_SERVER_ERROR", "TIMEOUT", "SERVICE_UNAVAILABLE"];

function topLevelErrors(body: Record<string, unknown> | null): { message: string; transient: boolean } | null {
  const errors = body?.errors;
  if (!errors) return null;
  if (typeof errors === "string") return { message: errors, transient: false };
  const list = (Array.isArray(errors) ? errors : [errors]) as Array<{ message?: unknown; extensions?: { code?: unknown } }>;
  const message = list.map((e) => (typeof e?.message === "string" ? e.message : JSON.stringify(e))).join("; ");
  const transient = list.some((e) => typeof e?.extensions?.code === "string" && TRANSIENT_CODES.includes(e.extensions.code));
  return { message: message || "Unknown GraphQL error", transient };
}

/** 发一条 GraphQL，返回 data。任何失败都抛 ShopifyError */
export async function graphql<T>(workspaceId: string, integ: Resource<IntegrationConfig>, query: string, variables: unknown = {}, write = false): Promise<T> {
  const { callIntegration } = await import("../integrations/engine.ts");
  let r;
  try {
    r = await callIntegration(systemCtx(workspaceId), withPushAction(integ, write), PUSH_ACTION, { query, variables: variables ?? {} }, { maxBytes: 1024 * 1024 });
  } catch (e) {
    if (e instanceof ApiError) {
      if (e.code === "integration_not_connected" || e.status === 409) throw new ShopifyError("not_connected", clip(e.message), false);
      if (e.status === 504 || e.status === 502) throw new ShopifyError("network", clip(e.message), true);
      throw new ShopifyError("http_error", clip(e.message), e.status >= 500);
    }
    throw new ShopifyError("network", clip(e instanceof Error ? e.message : String(e)), true);
  }
  const body = r.data && typeof r.data === "object" ? (r.data as Record<string, unknown>) : null;
  if (r.status === 401 || r.status === 403) throw new ShopifyError("unauthorized", `Shopify rejected the request (HTTP ${r.status}); check that the app is installed on this shop and has the customer permissions.`, false);
  if (r.status === 429) throw new ShopifyError("http_error", "Shopify rate limit (HTTP 429); will retry.", true);
  // 5xx 是 Shopify 自己的临时故障：不管正文里写了什么都值得重试
  if (r.status >= 500) throw new ShopifyError("http_error", `Shopify returned HTTP ${r.status}`, true);
  const errs = topLevelErrors(body);
  if (errs) throw new ShopifyError("graphql_error", clip(errs.message), errs.transient);
  if (!r.ok) throw new ShopifyError("http_error", `Shopify returned HTTP ${r.status}`, r.status >= 500);
  if (!body || !body.data) throw new ShopifyError("http_error", "Shopify returned an unreadable response.", true);
  return body.data as T;
}

type UserError = { field?: string[] | null; message: string; code?: string };

function assertNoUserErrors(errors: UserError[] | null | undefined): void {
  if (errors?.length) throw new ShopifyError("user_error", clip(errors.map((e) => e.message).join("; ")), false);
}

// ── 顾客（查询原文照 survey-form customers.ts，2026-10-13 在 API 2026-07 上真机验证过） ─────────

const FIND_CUSTOMER = "query KumiFormFindCustomer($q: String!) { customers(first: 5, query: $q) { nodes { id email } } }";
const CREATE_CUSTOMER = "mutation KumiFormCreateCustomer($input: CustomerInput!) { customerCreate(input: $input) { customer { id } userErrors { field message } } }";
const TAGS_ADD = "mutation KumiFormTagsAdd($id: ID!, $tags: [String!]!) { tagsAdd(id: $id, tags: $tags) { node { id } userErrors { field message } } }";
const METAFIELDS_SET = "mutation KumiFormMetafieldsSet($m: [MetafieldsSetInput!]!) { metafieldsSet(metafields: $m) { metafields { id } userErrors { field message code } } }";
const FIELD_DEFINITIONS = "query KumiFormFieldDefinitions { metafieldDefinitions(first: 250, ownerType: CUSTOMER) { nodes { name namespace key type { name } validations { name value } } } }";
const ACCESS_SCOPES = "query KumiFormAccessScopes { currentAppInstallation { accessScopes { handle } } }";

/** 按邮箱找顾客。搜索串里的 \ 和 " 要转义，否则填写者能拼出别的搜索条件；Shopify 搜索是模糊的，取前 5 个再不分大小写精确比对 */
export async function findCustomerByEmail(ws: string, integ: Resource<IntegrationConfig>, email: string): Promise<string | null> {
  const escaped = email.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  const data = await graphql<{ customers: { nodes: Array<{ id: string; email: string | null }> } }>(ws, integ, FIND_CUSTOMER, { q: `email:"${escaped}"` });
  const want = email.toLowerCase();
  return data.customers.nodes.find((n) => n.email?.toLowerCase() === want)?.id ?? null;
}

/** 新建顾客：只带邮箱和标签，绝不带营销订阅之类的字段 */
async function createCustomer(ws: string, integ: Resource<IntegrationConfig>, email: string, tags: string[]): Promise<string> {
  const data = await graphql<{ customerCreate: { customer: { id: string } | null; userErrors: UserError[] } }>(ws, integ, CREATE_CUSTOMER, { input: { email, tags } }, true);
  assertNoUserErrors(data.customerCreate.userErrors);
  const id = data.customerCreate.customer?.id;
  if (!id) throw new ShopifyError("user_error", "Shopify did not return the new customer id.", true);
  return id;
}

/** 追加标签（只加不删） */
async function addTags(ws: string, integ: Resource<IntegrationConfig>, id: string, tags: string[]): Promise<void> {
  const data = await graphql<{ tagsAdd: { userErrors: UserError[] } }>(ws, integ, TAGS_ADD, { id, tags }, true);
  assertNoUserErrors(data.tagsAdd.userErrors);
}

type MetafieldsResult = { written: number; rejected: string[] };

/** userErrors.field 形如 ["metafields", "3", "value"]：能定位到第几项就返回下标，否则 null */
function badIndexes(errors: UserError[], size: number): Map<number, string> | null {
  const out = new Map<number, string>();
  for (const e of errors) {
    const i = e.field?.[0] === "metafields" ? Number(e.field[1]) : NaN;
    if (!Number.isInteger(i) || i < 0 || i >= size) return null;
    out.set(i, e.message);
  }
  return out;
}

/** 一批（≤ 25 个）写入：metafieldsSet 整批原子，能定位到坏项时剔掉它们只重发一次；定位不到或重发还被拒按失败抛出 */
async function setBatch(ws: string, integ: Resource<IntegrationConfig>, ownerId: string, batch: PlannedMetafield[]): Promise<MetafieldsResult> {
  const input = (list: PlannedMetafield[]) => list.map((m) => ({ ownerId, namespace: m.namespace, key: m.key, type: m.type, value: m.value }));
  type SetResult = { metafieldsSet: { userErrors: UserError[] } };
  const first = await graphql<SetResult>(ws, integ, METAFIELDS_SET, { m: input(batch) }, true);
  const errors = first.metafieldsSet.userErrors;
  if (!errors.length) return { written: batch.length, rejected: [] };
  const bad = badIndexes(errors, batch.length);
  if (!bad) assertNoUserErrors(errors);
  const rejected = [...bad!].map(([i, m]) => `${batch[i]!.namespace}.${batch[i]!.key}: ${m}`);
  const rest = batch.filter((_, i) => !bad!.has(i));
  if (!rest.length) return { written: 0, rejected };
  const second = await graphql<SetResult>(ws, integ, METAFIELDS_SET, { m: input(rest) }, true);
  assertNoUserErrors(second.metafieldsSet.userErrors);
  return { written: rest.length, rejected };
}

async function setMetafields(ws: string, integ: Resource<IntegrationConfig>, ownerId: string, items: PlannedMetafield[]): Promise<MetafieldsResult> {
  const total: MetafieldsResult = { written: 0, rejected: [] };
  for (let i = 0; i < items.length; i += SHOPIFY_LIMITS.metafieldsPerCall) {
    const r = await setBatch(ws, integ, ownerId, items.slice(i, i + SHOPIFY_LIMITS.metafieldsPerCall));
    total.written += r.written;
    total.rejected.push(...r.rejected);
  }
  return total;
}

type Outcome = { state: "sent" | "skipped"; reason: string | null; customerId: string | null; created: boolean };

/** 按计划推一份；失败抛 ShopifyError（或别的异常） */
export async function pushPlan(ws: string, integ: Resource<IntegrationConfig> | null, plan: ShopifyPlan): Promise<Outcome> {
  const skip = (reason: ShopifySkipReason): Outcome => ({ state: "skipped", reason, customerId: null, created: false });
  if (plan.skipReason) return skip(plan.skipReason);
  if (!plan.email) return skip("no_email");
  if (!integ) return skip("not_connected");
  let customerId: string | null;
  try {
    customerId = await findCustomerByEmail(ws, integ, plan.email);
  } catch (e) {
    if (e instanceof ShopifyError && e.code === "not_connected") return skip("not_connected");
    throw e;
  }
  let created = false;
  if (!customerId) {
    if (!plan.createIfMissing) return skip("customer_not_found");
    try {
      customerId = await createCustomer(ws, integ, plan.email, plan.tags);
    } catch (e) {
      // 「邮箱已被占用」：多半是刚建过、Shopify 搜索还没索引到，按可重试处理（下次就查得到了）
      // i18n-ignore：认 Shopify 返回的英文错误原文（快路：没命中只是按不可重试处理，记录里照样有原文）
      if (e instanceof ShopifyError && e.code === "user_error" && /taken|already/i.test(e.message)) throw new ShopifyError("user_error", e.message, true);
      throw e;
    }
    created = true;
  } else if (plan.tags.length) {
    await addTags(ws, integ, customerId, plan.tags);
  }
  if (!plan.metafields.length) return { state: "sent", reason: null, customerId, created };
  const r = await setMetafields(ws, integ, customerId, plan.metafields);
  if (!r.rejected.length) return { state: "sent", reason: null, customerId, created };
  // 什么都没写进去：字段值本身有问题，重试也一样，按确定性失败处理
  if (!(r.written > 0 || created || plan.tags.length > 0)) throw new ShopifyError("user_error", r.rejected.join("; "), false);
  return { state: "sent", reason: `${PARTIAL_PREFIX}${r.rejected.join("; ")}`, customerId, created };
}

// ── 推送记录与退避 ─────────────────────────────────────────────────────

/** 定时任务种类（server/engine/scheduler.ts）：每个工作空间一个，处理到期的推送 */
export const SHOPIFY_JOB = "form_shopify";
const JOB_KEY = "push";
const LEASE_MS = 5 * 60_000;
/** 单份推送的总时限：超过就按可重试失败落库 */
const PUSH_DEADLINE_MS = 25_000;
const MAX_BACKOFF_MS = 6 * 3600_000;
/** 一次任务最多推几份（其余的下一轮） */
const DUE_BATCH = 20;
const RETENTION_MS = 90 * 86_400_000;
const ERROR_MAX = 512;
/** 手动重推有意义的跳过原因（其余的重推结果还是一样） */
const RETRYABLE_SKIPS: ShopifySkipReason[] = ["not_connected", "customer_not_found"];
const STILL_PENDING = ["pending", "failed"];

/** 第 n 次失败后等多久：4^(n-1) 分钟（1 / 4 / 16 / 64 …），封顶 6 小时 */
export function backoffMs(attempts: number): number {
  return Math.min(MAX_BACKOFF_MS, 4 ** Math.max(0, attempts - 1) * 60_000);
}

const clipError = (s: string) => (s.length > ERROR_MAX ? s.slice(0, ERROR_MAX) : s);
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const newSyncId = () => `fss_${randomBytes(12).toString("hex")}`;

async function schedule(workspaceId: string, at: number): Promise<void> {
  const { ensureJob, getJob, kickScheduler } = await import("../engine/scheduler.ts");
  const job = await getJob(workspaceId, SHOPIFY_JOB, JOB_KEY);
  // 已有更早的一轮就不往后推（ensureJob 会覆盖 nextRunAt）
  if (!job || job.status !== "idle" || Number(job.nextRunAt) > at) await ensureJob(workspaceId, SHOPIFY_JOB, JOB_KEY, at);
  kickScheduler();
}

/**
 * 提交成功后调用：表单开了推送就同步写一行推送记录，再交给定时任务马上推。任何异常都只记日志 —— 推送失败绝不能影响受访者提交。
 * test = 测试数据（Kumi 目前没有「发布后测试」通道，公开提交一律是正式答卷）。
 */
export async function afterSubmit(row: Pick<FormRow, "id" | "workspaceId">, def: FormDef, responseId: string, answers: Answers, test = false): Promise<void> {
  const sync = def.settings.shopify;
  if (!sync?.enabled || (test && !sync.pushTestData)) return;
  try {
    const plan = planShopifyPush(def, answers);
    if (!plan) return;
    const t = now();
    const state: ShopifySyncState = plan.skipReason ? "skipped" : "pending";
    try {
      await repo(FormShopifySync).insert({
        id: newSyncId(), workspaceId: row.workspaceId, formId: row.id, responseId, integrationId: sync.integrationId || null,
        email: plan.email, plan: JSON.stringify(plan), state, attempts: 0, lastError: plan.skipReason ?? null, customerId: null,
        createdCustomer: false, test, nextAt: null, createdAt: t, updatedAt: t, sentAt: null,
      });
    } catch (e) {
      // 同一份答卷只记一次（responseId 唯一）
      const { isUniqueViolation } = await import("../db/data-source.ts");
      if (isUniqueViolation(e)) return;
      throw e;
    }
    if (state === "pending") await schedule(row.workspaceId, t);
  } catch (e) {
    console.warn("[forms] Shopify 推送入队失败（答卷已保存）：" + errorText(e));
  }
}

/** 认领一行：成功返回这一行（attempts 已 + 1，nextAt = 本次租约）；被别人认领了 / 不到期返回 null */
async function claim(id: string, at = Date.now()): Promise<FormShopifySyncRow | null> {
  const lease = at + LEASE_MS + Math.floor(Math.random() * 1000);
  const r = await repo(FormShopifySync)
    .createQueryBuilder()
    .update()
    .set({ state: "pending", nextAt: lease, attempts: () => `"attempts" + 1`, updatedAt: at })
    .where(`id = :id AND state IN (:...st) AND attempts < :max AND ("nextAt" IS NULL OR "nextAt" <= :at)`, { id, st: STILL_PENDING, max: SHOPIFY_MAX_ATTEMPTS, at })
    .execute();
  if (!r.affected) return null;
  const row = await repo(FormShopifySync).findOneBy({ id });
  return row && Number(row.nextAt) === lease ? row : null;
}

function withDeadline<T>(p: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new ShopifyError("network", "Push timed out; will retry.", true)), PUSH_DEADLINE_MS);
  });
  return Promise.race([p, timeout]).finally(() => timer !== undefined && clearTimeout(timer));
}

async function markOutcome(row: FormShopifySyncRow, o: Outcome): Promise<void> {
  const t = now();
  await repo(FormShopifySync)
    .createQueryBuilder()
    .update()
    .set({ state: o.state, lastError: o.reason ? clipError(o.reason) : null, customerId: o.customerId, createdCustomer: o.created, nextAt: null, updatedAt: t, ...(o.state === "sent" ? { sentAt: t } : {}) })
    .where(`id = :id AND state = 'pending' AND "nextAt" = :lease`, { id: row.id, lease: row.nextAt })
    .execute();
}

async function markFailed(row: FormShopifySyncRow, e: unknown): Promise<void> {
  const retryable = e instanceof ShopifyError ? e.retryable : true;
  const nextAt = retryable && row.attempts < SHOPIFY_MAX_ATTEMPTS ? Date.now() + backoffMs(row.attempts) : null;
  await repo(FormShopifySync)
    .createQueryBuilder()
    .update()
    .set({ state: "failed", lastError: clipError(errorText(e)), nextAt, attempts: retryable ? row.attempts : SHOPIFY_MAX_ATTEMPTS, updatedAt: now() })
    .where(`id = :id AND state = 'pending' AND "nextAt" = :lease`, { id: row.id, lease: row.nextAt })
    .execute();
}

/** 认领并推一行；没认领到（别人在推 / 不到期 / 已结束）就什么都不做 */
export async function runSync(id: string): Promise<void> {
  const row = await claim(id);
  if (!row) return;
  try {
    let plan: ShopifyPlan | null = null;
    try {
      plan = JSON.parse(row.plan) as ShopifyPlan;
    } catch {
      plan = null;
    }
    if (!plan) throw new ShopifyError("user_error", "The push plan is corrupted.", false);
    const integ = await pickIntegration(row.workspaceId, { integrationId: row.integrationId ?? "" });
    await markOutcome(row, await withDeadline(pushPlan(row.workspaceId, integ, plan)));
  } catch (e) {
    if (!(e instanceof ShopifyError)) console.warn("[forms] Shopify 推送出错：" + errorText(e));
    await markFailed(row, e);
  }
}

/** 次数用完、租约也过期了还停在 pending 的（推送中途进程退出）：改记 failed，界面上能手动重推 */
async function failStuck(workspaceId: string, at: number): Promise<void> {
  await repo(FormShopifySync).update(
    { workspaceId, state: "pending", attempts: Not(LessThan(SHOPIFY_MAX_ATTEMPTS)), nextAt: LessThan(at) },
    { state: "failed", lastError: "Push was interrupted (timed out); retry manually.", nextAt: null, updatedAt: at },
  );
}

/** 到期的推送：一份一份推；顺手清理 90 天前的记录（答卷里的邮箱不该无限期留着）。返回下一次该什么时候再跑 */
export async function runDue(workspaceId: string, at = Date.now()): Promise<number | null> {
  const due = await repo(FormShopifySync)
    .createQueryBuilder("s")
    .select(["s.id"])
    .where(`s."workspaceId" = :ws AND s.state IN (:...st) AND s.attempts < :max AND (s."nextAt" IS NULL OR s."nextAt" <= :at)`, { ws: workspaceId, st: STILL_PENDING, max: SHOPIFY_MAX_ATTEMPTS, at })
    .orderBy(`s."createdAt"`, "ASC")
    .take(DUE_BATCH)
    .getMany();
  for (const r of due) await runSync(r.id);
  await failStuck(workspaceId, Date.now());
  await repo(FormShopifySync).delete({ workspaceId, createdAt: LessThan(at - RETENTION_MS) });
  // 下一轮：还在等的里面最早的那一份
  const next = await repo(FormShopifySync)
    .createQueryBuilder("s")
    .select(`MIN(COALESCE(s."nextAt", 0))`, "next")
    .where(`s."workspaceId" = :ws AND s.state IN (:...st) AND s.attempts < :max`, { ws: workspaceId, st: STILL_PENDING, max: SHOPIFY_MAX_ATTEMPTS })
    .getRawOne<{ next: string | number | null }>();
  // 次数用完、还占着租约的（有人在推）：租约过期后由 failStuck 收尾
  const stuck = await repo(FormShopifySync).findOne({ where: { workspaceId, state: "pending", attempts: Not(LessThan(SHOPIFY_MAX_ATTEMPTS)) }, order: { nextAt: "ASC" } });
  const candidates = [next?.next == null ? null : Number(next.next), stuck?.nextAt ?? null].filter((x): x is number => x !== null && Number.isFinite(x));
  if (!candidates.length) return null;
  return Math.max(Date.now() + 1000, Math.min(...candidates));
}

/** 登记定时任务（服务启动时，server/index.ts） */
export async function registerShopifyJob(): Promise<void> {
  const { registerJobKind } = await import("../engine/scheduler.ts");
  registerJobKind(SHOPIFY_JOB, {
    timeoutMs: 10 * 60_000,
    async handler(ctx, _job, o) {
      return { nextRunAt: await runDue(ctx.workspaceId, o.now) };
    },
  });
}

// ── 管理接口 ───────────────────────────────────────────────────────────

/** 能不能手动重推：失败的、可重试原因跳过的、次数用完还卡在 pending 的（租约已过期 = 没人在推） */
function canRetry(r: FormShopifySyncRow, at = Date.now()): boolean {
  if (r.state === "failed") return true;
  if (r.state === "pending") return r.attempts >= SHOPIFY_MAX_ATTEMPTS && Number(r.nextAt ?? 0) <= at;
  return r.state === "skipped" && RETRYABLE_SKIPS.includes(r.lastError as ShopifySkipReason);
}

function toRecord(r: FormShopifySyncRow): ShopifySyncRecord {
  let plan: ShopifyPlan | null = null;
  try {
    plan = JSON.parse(r.plan) as ShopifyPlan;
  } catch {
    plan = null;
  }
  return {
    id: r.id,
    responseId: r.responseId,
    email: r.email ? maskEmail(r.email) : null,
    state: r.state as ShopifySyncState,
    reason: r.lastError,
    attempts: r.attempts,
    tags: plan?.tags ?? [],
    metafields: (plan?.metafields ?? []).map((m) => ({ namespace: m.namespace, key: m.key, value: m.value })),
    createdCustomer: !!r.createdCustomer,
    customerId: r.customerId?.split("/").pop() ?? null,
    createdAt: Number(r.createdAt),
    sentAt: r.sentAt == null ? null : Number(r.sentAt),
    canRetry: canRetry(r),
    test: !!r.test,
  };
}

/** 一份表单的推送记录（新的在前）。调用前已按资产权限确认能看这份表单 */
export async function listRecords(row: Pick<FormRow, "id" | "workspaceId">, takeRaw: string | null): Promise<{ records: ShopifySyncRecord[] }> {
  const n = Number(takeRaw ?? 50);
  const take = Number.isInteger(n) && n > 0 ? Math.min(n, 200) : 50;
  const list = await repo(FormShopifySync).find({ where: { formId: row.id, workspaceId: row.workspaceId }, order: { createdAt: "DESC", id: "DESC" }, take });
  return { records: list.map(toRecord) };
}

/** 手动重推：只对能重推的生效，重置后当场推一次并返回新状态 */
export async function retryRecord(row: Pick<FormRow, "id" | "workspaceId">, recordId: string): Promise<ShopifySyncRecord> {
  const current = await repo(FormShopifySync).findOneBy({ id: recordId, formId: row.id, workspaceId: row.workspaceId });
  if (!current) fail(404, "找不到这条推送记录");
  if (!canRetry(current)) fail(409, "这条推送记录现在不能重推", undefined, { code: "not_retryable" });
  // 条件里带上读到的 state / nextAt：读完之后被后台认领了就不重置（避免同一份推两次）
  const reset = await repo(FormShopifySync)
    .createQueryBuilder()
    .update()
    .set({ state: "pending", attempts: 0, nextAt: null, lastError: null, updatedAt: now() })
    .where(`id = :id AND state = :st AND ${current.nextAt == null ? `"nextAt" IS NULL` : `"nextAt" = :na`}`, { id: recordId, st: current.state, na: current.nextAt })
    .execute();
  if (reset.affected) await runSync(recordId);
  const after = await repo(FormShopifySync).findOneByOrFail({ id: recordId });
  return toRecord(after);
}

/** 删答卷后：删掉这份表单下答卷已不存在的推送记录（还没推的也就不会再推了） */
export async function deleteOrphanSync(workspaceId: string, formId: string): Promise<void> {
  const rows = await repo(FormShopifySync).find({ where: { workspaceId, formId }, select: { id: true, responseId: true } });
  if (!rows.length) return;
  const alive = new Set((await repo(FormResponses).find({ where: { workspaceId, formId, id: In(rows.map((r) => r.responseId)) }, select: { id: true } })).map((r) => r.id));
  const gone = rows.filter((r) => !alive.has(r.responseId)).map((r) => r.id);
  if (gone.length) await repo(FormShopifySync).delete({ id: In(gone) });
}

/** 彻底删除表单时一起删它的推送记录（里面有填写者邮箱和答案换算出的值） */
export async function deleteSyncForForm(workspaceId: string, formId: string): Promise<void> {
  await repo(FormShopifySync).delete({ workspaceId, formId });
}

/** write_customers 隐含 read_customers（实测换令牌返回的 scope 只列 write_*） */
function hasScope(granted: string[], scope: string): boolean {
  return granted.includes(scope) || (scope.startsWith("read_") && granted.includes(`write_${scope.slice(5)}`));
}

const infoOf = (r: Resource<IntegrationConfig>): ShopifyIntegrationInfo => ({ id: r.id, name: r.name, shop: shopOf(r.data) });

/**
 * 连接自检：操作人看得到的 Shopify 集成、这份表单用哪个；probe = 真去 Shopify 查权限（只给有编辑权限的人，免得只读成员借它触发出站调用）。
 * 配置的集成操作人看不到时只回它的 id，不回名字和店铺。
 */
export async function connectionStatus(ctx: Context, sync: ShopifySync | undefined, probe: boolean): Promise<ShopifyStatus> {
  const list = await visibleShopifyIntegrations(ctx);
  // 没选时操作人只看得到一个就用它（和保存时的规则一样），连接自检、顾客字段都按它
  const chosen = sync?.integrationId ? (list.find((r) => r.id === sync.integrationId) ?? null) : list.length === 1 ? list[0]! : null;
  // 配置的集成操作人看不到时不回它的 id（只说「已配置、你看不到」）
  const base = { integrations: list.map(infoOf), integrationId: chosen?.id ?? null, ...(sync?.integrationId && !chosen ? { hiddenIntegration: true } : {}) };
  const idle = { ...base, connected: false, ok: false, granted: [], missing: [...SHOPIFY_REQUIRED_SCOPES], error: null };
  if (!chosen || !probe) return idle;
  try {
    const data = await graphql<{ currentAppInstallation: { accessScopes: Array<{ handle: string }> } }>(ctx.workspaceId, chosen, ACCESS_SCOPES);
    const granted = data.currentAppInstallation.accessScopes.map((s) => s.handle);
    const missing = SHOPIFY_REQUIRED_SCOPES.filter((s) => !hasScope(granted, s));
    return { ...base, connected: true, ok: missing.length === 0, granted, missing, error: null };
  } catch (e) {
    if (!(e instanceof ShopifyError)) throw e;
    return { ...base, connected: e.code !== "not_connected", ok: false, granted: [], missing: [...SHOPIFY_REQUIRED_SCOPES], error: e.message };
  }
}

function choicesOf(validations: Array<{ name: string; value: string | null }>): string[] | null {
  const raw = validations.find((v) => v.name === "choices")?.value;
  if (!raw) return null;
  try {
    const list: unknown = JSON.parse(raw);
    return Array.isArray(list) ? list.filter((x): x is string => typeof x === "string") : null;
  } catch {
    return null;
  }
}

/** 店里建好的顾客字段（编辑器下拉用）：集成要是操作人看得到的那个 */
export async function customerFields(ctx: Context, sync: ShopifySync | undefined): Promise<{ fields: ShopifyCustomerField[] }> {
  const visible = await visibleShopifyIntegrations(ctx);
  const integ = sync?.integrationId ? visible.find((r) => r.id === sync.integrationId) : visible.length === 1 ? visible[0] : undefined;
  if (!integ && sync?.integrationId) fail(403, "这份表单用的 Shopify 集成你没有权限使用", undefined, { code: "shopify_integration_forbidden" });
  if (!integ) fail(409, "这个工作空间还没有接好 Shopify", undefined, { code: "shopify_not_connected" });
  try {
    const data = await graphql<{ metafieldDefinitions: { nodes: Array<{ name: string; namespace: string; key: string; type: { name: string }; validations: Array<{ name: string; value: string | null }> }> } }>(
      ctx.workspaceId,
      integ!,
      FIELD_DEFINITIONS,
    );
    return { fields: data.metafieldDefinitions.nodes.map((n) => ({ name: n.name, namespace: n.namespace, key: n.key, type: n.type.name, choices: choicesOf(n.validations ?? []) })) };
  } catch (e) {
    if (e instanceof ShopifyError) fail(502, "Shopify 返回了错误：{reason}", { reason: e.message }, { code: "shopify_error" });
    throw e;
  }
}

/** 推送预览：按草稿的题目 + 编辑中的推送配置，把作者手填的示例答案换算成推送计划（和真推送同一个 planShopifyPush；不管总开关） */
export function previewPlan(def: FormDef, body: { settings?: unknown; answers?: unknown }): ShopifyPlan | null {
  const sync = normalizeShopifySync(body.settings);
  if (!sync) fail(400, "缺少推送设置");
  const answers = body.answers && typeof body.answers === "object" && !Array.isArray(body.answers) ? (body.answers as Answers) : {};
  return planShopifyPush({ ...def, settings: { ...def.settings, shopify: { ...sync!, enabled: true } } }, answers);
}
