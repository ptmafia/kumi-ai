// 能力清单（spec 2026-10-06 §4.2）：应用能以当前用户身份调用的 Kumi 能力，统一在这里注册与检查。
//
// 每项能力 = 名字 + 需要的权限（可依参数而定，例如 agents.chat:<插槽>、data.user / data.shared）+ 参数校验 + 处理函数。
// 调用管线：未知能力 400 → 应用可用（未下线 / 未取消分享）→ 已安装 → 权限已授权（授权 ∩ 当前 manifest）→ 速率 →
// 以当前用户的 Context 执行（应用权限 ⊆ 用户本人权限）→ 审计 app.invoke。
// 以后开放新能力只需 registerCapability；前端 SDK 的 kumi.invoke(name, args) 与工具后端（阶段 3）共用这条管线。
import { z } from "zod";
import { repo } from "../../db/data-source.ts";
import { Users, Workspaces } from "../../db/entities.ts";
import { addResource, ApiError, audit, fail, requireRun, resources, validateResource, type Context } from "../../store";
import { storeAssetBytes } from "../assets";
import { dataDelete, dataGet, dataList, dataSet, APP_DATA_KEY_MAX } from "./app-data";
import { effectiveScopes, getInstall, loadApp, type AppInstallState, type AppRef, type LoadedApp } from "./installs";
import { scopeLabel } from "./manifest";
import { callIntegrationAudited } from "../../integrations/engine";
import { integrationPreview } from "../cards/preview";
import type { PreviewView } from "../../../shared/cards/types.ts";
import { ACTION_NAME, INTEGRATION_SLUG } from "../../integrations/schema";
import type { ArtifactConfig, IntegrationConfig, Resource } from "../../../shared/types";
import { interpolate, msg, type Locale, type Params } from "../../../shared/i18n/index.ts";

export type InvokeContext = {
  ctx: Context;
  app: LoadedApp;
  install: AppInstallState;
  signal?: AbortSignal;
  /** 经只读令牌（只读工具）调用：处理函数里按最新数据再判断一次是不是写操作时用 */
  readOnly?: boolean;
  /**
   * 这次调用已经由使用者确认过：应用页 / 会话里的宿主在 Kumi 的确认卡上点了「允许执行」后带 confirmed 再发；
   * 工具后端（可写令牌）的调用算已确认——那次工具调用本身已在 Agent 的确认卡或界面的确认卡上确认过。
   * 需要确认的能力（integrations.call 的写动作）没确认时抛 confirmation_required，不执行。
   */
  confirmed?: boolean;
  /** 请求的界面语言（结果里给人看的文字、本体出处按它写；没有时中文） */
  locale?: Locale;
};
export type Capability<A = any> = {
  name: string;
  scope(args: A, app: LoadedApp): string;
  schema: z.ZodType<A>;
  /** 流式能力：处理函数用 emit 推送片段，HTTP 层用 SSE */
  stream?: boolean;
  /**
   * 有副作用：只读令牌（只读工具）不能调（审查 I5），成功的调用记审计。
   * 可以按参数判断（integrations.call 看动作是不是写操作）：判断不了（例如集成找不到）时返回 false，由处理函数报错。
   */
  write?: boolean | ((c: { ctx: Context; app: LoadedApp }, args: A) => boolean | Promise<boolean>);
  handler(c: InvokeContext, args: A, emit: (chunk: unknown) => void): Promise<unknown>;
};

const registry = new Map<string, Capability>();
export function registerCapability<A>(c: Capability<A>): void {
  registry.set(c.name, c as Capability);
}
export const capabilityNames = () => [...registry.keys()];
export const isStreamingCapability = (name: string) => !!registry.get(name)?.stream;

// ---- 速率：每应用每用户每分钟 APP_INVOKE_PER_MINUTE 次（默认 120），进程内计数 ----
const windows = new Map<string, { count: number; resetAt: number }>();
let lastPrune = 0;
export function _resetInvokeRateForTests() {
  windows.clear();
}
/** 每应用每用户每分钟的调用计数：能力调用与界面的 tools/call（交互卡片 §5.6）共用 */
export function takeRate(key: string) {
  const limit = Math.max(1, Number(process.env.APP_INVOKE_PER_MINUTE) || 120);
  const t = Date.now();
  // 过期窗口每分钟最多清一次，Map 不随用户与应用数无限增长，也不会每次调用都全量遍历
  if (t - lastPrune > 60_000) {
    lastPrune = t;
    for (const [k, w] of windows) if (w.resetAt <= t) windows.delete(k);
  }
  const w = windows.get(key);
  if (!w || w.resetAt <= t) {
    windows.set(key, { count: 1, resetAt: t + 60_000 });
    return;
  }
  if (w.count >= limit) fail(429, "应用调用太频繁（每分钟最多 {n} 次），请稍后重试", { n: limit });
  w.count++;
}

export async function invokeCapability(
  ctx: Context,
  ref: AppRef,
  name: string,
  rawArgs: unknown,
  emit: (chunk: unknown) => void,
  signal?: AbortSignal,
  /** 经应用令牌调用时：令牌签发时的权限与是否只读 */
  token?: { scopes: string[]; readOnly: boolean },
  /** confirmed：使用者已在 Kumi 的确认卡上允许（只由 Kumi 页面在用户点了「允许执行」后带上；应用的 iframe 碰不到这个接口） */
  opts: { confirmed?: boolean; locale?: Locale } = {},
): Promise<unknown> {
  if (!registry.get(name)) fail(400, "未知能力 {name}", { name });
  const app = await loadApp(ctx, ref);
  if (!app.available) fail(403, app.unavailableReason!);
  const install = await getInstall(ctx, ref);
  if (!install.installed) fail(403, "还没有安装这个应用");
  return invokeLoaded(ctx, app, install, name, rawArgs, emit, signal, token, opts);
}

/**
 * 能力管线的后半段（已经确定了应用与安装）：参数 → 速率 → 权限（授权 ∩ manifest，令牌再收窄）→ 以使用者的 Context 执行 → 审计。
 * 发布后的应用经 invokeCapability 进来；发布前的预览（preview-app.ts）组好应用与「安装」后直接进这里，规则完全相同。
 */
export async function invokeLoaded(
  ctx: Context,
  app: LoadedApp,
  install: AppInstallState,
  name: string,
  rawArgs: unknown,
  emit: (chunk: unknown) => void,
  signal?: AbortSignal,
  token?: { scopes: string[]; readOnly: boolean },
  opts: { confirmed?: boolean; locale?: Locale } = {},
): Promise<unknown> {
  const ref = app.ref;
  const cap = registry.get(name);
  if (!cap) fail(400, "未知能力 {name}", { name });
  const parsed = cap!.schema.safeParse(rawArgs ?? {});
  if (!parsed.success) fail(400, "参数不合法：{details}", { details: parsed.error.issues.map((i) => `${i.path.join(".") || "args"} ${i.message}`).join("；") });
  // 限流放在所有拒绝之前：缺权限的调用同样计数，坏掉或恶意的应用刷不爆审计表
  takeRate(`${ref}\0${ctx.workspaceId}\0${ctx.userId}`);
  // shown：给使用者看的参数（按请求语言）；审计里照旧记中文（params）
  const deny = async (status: number, message: string, params?: Params, code?: string, details?: Record<string, unknown>, shown?: Params): Promise<never> => {
    await audit(ctx, "app.invoke", ref, { capability: name, ok: false, error: interpolate(message, params).slice(0, 200) });
    fail(status, message, shown ?? params, code ? { code, ...(details ? { details } : {}) } : {});
  };
  const scope = cap!.scope(parsed.data, app);
  let write: boolean | undefined;
  const isWrite = async () => (write ??= typeof cap!.write === "function" ? !!(await cap!.write({ ctx, app }, parsed.data)) : !!cap!.write);
  // 工具后端（应用令牌）不能调 Agent：否则「Agent → 应用工具 → agents.chat → 同一个 Agent → 工具……」会无限递归
  if (token && cap!.name === "agents.chat") await deny(403, msg("应用的工具里不能调用 Agent（会造成 Agent 与工具互相递归）；在应用页面里可以用 kumi.agents.chat"));
  if (token?.readOnly && (await isWrite())) await deny(403, msg("只读工具不能调用有副作用的能力（在 kumi-app.json 里把这个工具的 effect 改成 write）"));
  // 权限为空串的能力（tables.list：只返回应用自己的声明）不检查授权
  if (scope && (!effectiveScopes(app, install).includes(scope) || (token && !token.scopes.includes(scope)))) {
    // details 给宿主（Kumi 页面）：缺的是哪项权限、应用有没有申请它——宿主据此给「授予」或「补上权限」的一键引导，而不是只报错。
    // 错误文案里的权限名也按请求语言（英文 / 日文界面不夹中文；稳定性走查 P3-3）
    const label = scopeLabel(scope, app.manifest, opts.locale ?? "zh");
    await deny(403, msg("应用没有获得「{scope}」权限"), { scope: scopeLabel(scope, app.manifest) }, "permission_denied", { scope, label, declared: app.manifest.permissions.includes(scope) }, { scope: label });
  }
  try {
    const value = await cap!.handler({ ctx, app, install, signal, readOnly: !!token?.readOnly, confirmed: !!token || opts.confirmed === true, ...(opts.locale ? { locale: opts.locale } : {}) }, parsed.data, emit);
    // 只审计有副作用的调用（读调用每分钟可达上百次，记下来只会淹没审计表）；被拒的调用在下面一律记
    if (await isWrite()) await audit(ctx, "app.invoke", ref, { capability: name, ok: true });
    return value;
  } catch (e) {
    // 要使用者确认不是失败：不记审计，由宿主弹确认卡
    if (!isConfirmationRequired(e)) await audit(ctx, "app.invoke", ref, { capability: name, ok: false, error: String((e as Error)?.message ?? e).slice(0, 200) });
    throw e;
  }
}

/** 需要使用者确认时宿主拿到的请求：确认卡的标题、展示（可改）的参数、预览；field 是确认后的参数放回 args 的哪个字段（没有就整体替换） */
export type CapabilityConfirm = { label: string; args: Record<string, unknown>; preview?: PreviewView; field?: string };
/** 需要确认：409 + code confirmation_required + details.confirm；HTTP 层把它换成 200 { confirm }（不是错误，与界面 tools/call 的 status: "confirm" 同一流程） */
export function confirmationRequired(confirm: CapabilityConfirm): never {
  fail(409, "这个操作需要你确认后才会执行", undefined, { code: "confirmation_required", details: { confirm } });
}
export const isConfirmationRequired = (e: unknown): e is ApiError & { details: { confirm: CapabilityConfirm } } =>
  e instanceof ApiError && e.code === "confirmation_required" && !!(e.details as { confirm?: unknown } | undefined)?.confirm;

export type { LoadedApp };

// ---- v1 能力 ----

registerCapability({
  name: "user.get",
  scope: () => "user.read",
  schema: z.object({}).strict(),
  async handler({ ctx }) {
    const u = await repo(Users).findOne({ where: { id: ctx.userId }, select: { id: true, name: true } });
    const w = await repo(Workspaces).findOne({ where: { id: ctx.workspaceId }, select: { id: true, name: true } });
    return { user: { id: ctx.userId, name: u?.name ?? "" }, workspace: { id: ctx.workspaceId, name: w?.name ?? "" }, role: ctx.role };
  },
});

const dataScope = z.enum(["user", "shared"]);
const dataKey = z.string().min(1).max(APP_DATA_KEY_MAX);
const whereOf = (c: InvokeContext, scope: "user" | "shared") => ({ appRef: c.app.ref, workspaceId: c.ctx.workspaceId, userId: scope === "user" ? c.ctx.userId : "", ctx: c.ctx, appName: c.app.name });
const dataPerm = <T extends { scope: "user" | "shared" }>(a: T) => (a.scope === "user" ? "data.user" : "data.shared");

registerCapability({
  name: "data.get",
  scope: dataPerm,
  schema: z.object({ scope: dataScope, key: dataKey }).strict(),
  handler: async (c, a) => dataGet(whereOf(c, a.scope), a.key),
});
registerCapability({
  name: "data.set",
  write: true,
  scope: dataPerm,
  schema: z.object({ scope: dataScope, key: dataKey, value: z.unknown() }).strict(),
  async handler(c, a) {
    // 共享数据影响空间里所有人，查看者只能写自己的那份（成员作为使用者可以写）
    if (a.scope === "shared") requireRun(c.ctx);
    await dataSet(whereOf(c, a.scope), a.key, a.value);
    return null;
  },
});
registerCapability({
  name: "data.list",
  scope: dataPerm,
  schema: z.object({ scope: dataScope, prefix: z.string().max(APP_DATA_KEY_MAX).optional() }).strict(),
  handler: async (c, a) => dataList(whereOf(c, a.scope), a.prefix ?? ""),
});
registerCapability({
  name: "data.delete",
  write: true,
  scope: dataPerm,
  schema: z.object({ scope: dataScope, key: dataKey }).strict(),
  async handler(c, a) {
    if (a.scope === "shared") requireRun(c.ctx);
    await dataDelete(whereOf(c, a.scope), a.key);
    return null;
  },
});

registerCapability({
  name: "assets.list",
  scope: () => "assets.read",
  schema: z.object({}).strict(),
  async handler({ ctx }) {
    return (await resources(ctx, "artifact")).map((r) => {
      const d = r.data as ArtifactConfig;
      return {
        id: r.id,
        name: r.name,
        format: d.format,
        ...(d.mimeType ? { mimeType: d.mimeType } : {}),
        ...(d.size !== undefined ? { size: d.size } : {}),
        ...(d.format === "app" ? { url: d.url } : {}),
        updatedAt: r.updatedAt,
      };
    });
  },
});

registerCapability({
  name: "assets.save",
  write: true,
  scope: () => "assets.write",
  schema: z
    .object({
      // 与资产库的 REST 接口同一上限
      name: z.string().trim().min(1).max(80),
      description: z.string().max(500).optional(),
      html: z.string().min(1).max(1_000_000).optional(),
      file: z.object({ mimeType: z.string().min(1).max(200), base64: z.string().min(1), fileName: z.string().max(200).optional() }).strict().optional(),
    })
    .strict()
    .refine((v) => !!v.html !== !!v.file, { message: "html 与 file 二选一" }),
  async handler({ ctx, app }, a) {
    requireRun(ctx);
    const description = a.description ?? `由应用「${app.manifest.name}」保存`;
    if (a.html) {
      const data = await validateResource(ctx, "artifact", { format: "html", content: a.html, description, agentId: "", sessionId: "" });
      const r = await addResource(ctx, "artifact", a.name, data);
      return { id: r.id, name: r.name };
    }
    const bytes = Buffer.from(a.file!.base64, "base64");
    const sha = await storeAssetBytes(ctx, bytes);
    const data = await validateResource(ctx, "artifact", {
      format: "file",
      content: "",
      fileName: a.file!.fileName || a.name,
      mimeType: a.file!.mimeType,
      size: bytes.byteLength,
      sha,
      description,
      agentId: "",
      sessionId: "",
    });
    const r = await addResource(ctx, "artifact", a.name, data);
    return { id: r.id, name: r.name };
  },
});

// ---- 系统集成（docs/superpowers/specs/2026-10-07-integrations-design.md §5）----
// 权限 integrations.call:<集成标识>；集成按标识在本空间找、使用者要看得到；以使用者的 Context 调用引擎，
// 所以用的是使用者自己的凭据（credentialScope=user 时没连接就 409 + code integration_not_connected，应用据此提示去连接）。
// 写动作的确认与 Agent 调集成动作同一规则（approval ?? true：集成作者显式 approval: false 的写动作两边都免确认）；
// 读动作在应用里一律不确认，保持原样（Agent 里读动作设了 approval: true 才确认）。
// 没确认时抛 confirmation_required（带确认卡标题、动作参数、与 Agent 确认卡同一套预览），宿主弹 Kumi 的确认卡，
// 使用者允许（可改预览里可编辑的字段）后带 confirmed 再发才执行。写动作记审计 integration.call（脱敏后的参数、来源应用），读动作不记。

/** 按标识找使用者看得到的集成（标识在工作空间内唯一）；找不到 / 看不到 404 */
async function integrationBySlug(ctx: Context, slug: string): Promise<Resource<IntegrationConfig>> {
  const hit = (await resources(ctx, "integration")).find((r) => (r.data as IntegrationConfig)?.slug === slug);
  if (!hit) fail(404, "找不到系统集成「{ref}」", { ref: slug });
  return hit as Resource<IntegrationConfig>;
}
const isWriteAction = (integration: Resource<IntegrationConfig>, action: string) => integration.data.actions?.find((a) => a.name === action)?.effect === "write";

registerCapability({
  name: "integrations.call",
  scope: (a) => `integrations.call:${a.integration}`,
  schema: z
    .object({
      integration: z.string().regex(INTEGRATION_SLUG),
      action: z.string().regex(ACTION_NAME),
      input: z.record(z.string(), z.unknown()).optional(),
    })
    .strict(),
  // 是不是写操作只看动作的 effect（approval 是给 Agent 的确认策略，与有没有副作用无关）
  write: async ({ ctx }, a) => {
    const integration = await integrationBySlug(ctx, a.integration).catch(() => null);
    return !!integration && isWriteAction(integration, a.action);
  },
  async handler(c, a) {
    const integration = await integrationBySlug(c.ctx, a.integration);
    if (integration.data.status !== "ready") fail(409, "系统集成「{name}」还没有标记为可用，暂时不能调用", { name: integration.name });
    const write = isWriteAction(integration, a.action);
    // 管线检查之后定义可能刚被改成写操作：以这次读到的为准再拦一次
    if (c.readOnly && write) fail(403, "只读工具不能调用有副作用的能力（在 kumi-app.json 里把这个工具的 effect 改成 write）");
    // 写操作要求使用者不是查看者（与其他写类能力一致）：查看者不能借应用改外部数据；成员可以使用应用
    if (write) requireRun(c.ctx);
    const action = integration.data.actions?.find((x) => x.name === a.action);
    if (write && action && (action.approval ?? true) && !c.confirmed) {
      const input = a.input ?? {};
      const preview = await integrationPreview(c.ctx, integration.id, a.action, input).catch(() => undefined);
      confirmationRequired({ label: `${c.app.name} · ${integration.name} · ${action.title || action.name}`, args: input, ...(preview ? { preview } : {}), field: "input" });
    }
    return callIntegrationAudited(c.ctx, integration, a.action, a.input ?? {}, { via: "app", app: c.app.ref }, { signal: c.signal });
  },
});

// agents.chat 依赖运行时（wiring），单独成文件，在这里注册（它只引用本文件的类型）
import { agentsChatCapability } from "./agents-capability";
registerCapability(agentsChatCapability);

// 结构化数据表（docs/superpowers/specs/2026-10-09-app-tables-design.md §4.1）
import { tableCapabilities } from "./tables-capability";
for (const c of tableCapabilities) registerCapability(c);

// 应用读本体（P1 N8，server/engine/apps/ontology-capability.ts）：ontology.describe / query / metric / resolve / action
import { ontologyCapabilities } from "./ontology-capability";
for (const c of ontologyCapabilities) registerCapability(c);

// 按使用者的权限检索、读取工作空间资产（server/engine/apps/assets-capability.ts）：assets.search / read / query / file，与 Agent 同一组函数
import { assetsCapabilities } from "./assets-capability";
for (const c of assetsCapabilities) registerCapability(c);
