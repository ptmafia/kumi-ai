// 应用 manifest（项目根目录的 kumi-app.json，spec 2026-10-06 §2.4）：应用的名称、Agent 插槽与申请的权限。
// 发布时校验并存进应用资产；授权页、能力调用的权限检查都以它为准。
import { z } from "zod";
import { fail } from "../../store";
import { msg, translate, type Locale } from "../../../shared/i18n/index.ts";
import { INTEGRATION_SLUG, assertPreviewRules, previewDeclSchema } from "../../integrations/schema";
import type { AppManifest as SharedAppManifest, AppToolSpec } from "../../../shared/types";
import type { TableSpec } from "../../../shared/tables.ts";
import { checkTableSpecs, tableSpecsSchema } from "../tables/schema";

/** 能力清单里不带参数的权限（agents.chat 带插槽参数、integrations.call 带集成标识，单独处理）。 */
export const KNOWN_SCOPES = ["user.read", "data.user", "data.shared", "assets.read", "assets.write"] as const;
const AGENT_SCOPE = /^agents\.chat:([a-z][a-z0-9_-]{0,31})$/;
/** integrations.call:<集成标识>：标识规则与集成定义的 slug 相同 */
const INTEGRATION_PREFIX = "integrations.call:";
const INTEGRATION_SCOPE = new RegExp(`^integrations\\.call:(${INTEGRATION_SLUG.source.replace(/^\^|\$$/g, "")})$`);
const SLOT = /^[a-z][a-z0-9_-]{0,31}$/;

export type AppManifest = Omit<SharedAppManifest, "tools" | "tables"> & { tools: AppToolSpec[]; tables: TableSpec[] };
export type { AppToolSpec };

/** 构建产物里的页面路径：以 / 开头、不含 ..、不能有反斜杠或 //（否则 new URL 会解析到别的主机或别的应用） */
const pagePath = (field: string) =>
  z
    .string()
    .max(200)
    .regex(/^\/(?!\/)[^\\]*$/, `${field} 要以 / 开头，例如 /`)
    .refine((v) => !v.split(/[/?#]/).includes(".."), `${field} 不能包含 ..`);

const toolSchema = z
  .object({
    name: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, "工具名只能用小写字母开头的小写字母、数字和 _，最长 40"),
    description: z.string().trim().min(1, "工具要有 description").max(500),
    parameters: z
      .record(z.string(), z.unknown())
      .refine((p) => p.type === "object", "parameters 要是 type 为 object 的 JSON Schema")
      .refine((p) => JSON.stringify(p).length <= 8 * 1024, "parameters 不能超过 8 KB"),
    effect: z.enum(["read", "write"], { message: "effect 只能是 read 或 write" }),
    approval: z.boolean().optional(),
    // v2（交互卡片 §5.3）：工具界面、可见范围、写工具的预览
    ui: z
      .object({
        entry: pagePath("ui.entry"),
        prefersBorder: z.boolean().optional(),
        height: z.number().int().min(120, "ui.height 在 120–560 之间").max(560, "ui.height 在 120–560 之间").optional(),
      })
      .strict()
      .optional(),
    visibility: z
      .array(z.enum(["model", "app"], { message: "visibility 只能是 model 或 app" }))
      .min(1, "visibility 至少要有一个：model（Agent 能调）或 app（应用界面能调）")
      .transform((v) => [...new Set(v)])
      .optional(),
    preview: previewDeclSchema.optional(),
  })
  .strict();

const schema = z
  .object({
    manifestVersion: z.literal(2, { errorMap: () => ({ message: "manifestVersion 只能是 2（用新版模板的 kumi-app.json）" }) }),
    name: z.string().trim().min(1, "name 不能为空").max(60),
    description: z.string().max(300).default(""),
    icon: z
      .string()
      .max(200)
      .regex(/^[^/\\][^\\]*$/, "icon 是发布目录里的相对路径，例如 icon.svg")
      .optional(),
    // 入口是应用自己目录里的路径：不能有反斜杠、// 或 ..（否则 new URL 会解析到别的主机或别的应用）
    entry: pagePath("entry").default("/"),
    agents: z.record(z.string(), z.object({ description: z.string().max(200).default("") }).strict()).default({}),
    permissions: z.array(z.string().max(100)).max(50).default([]),
    tools: z.array(toolSchema).max(20, "一个应用最多 20 个工具").default([]),
    network: z
      .array(z.string().trim().regex(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/i, "network 只填主机名，例如 api.example.com"))
      .max(20, "network 最多 20 个主机")
      .default([]),
    backend: z.null({ message: "暂不支持应用后端，backend 先填 null" }).default(null),
    tables: tableSpecsSchema,
  })
  .strict();

/** 校验 manifest；不合法抛 400，消息写明原因。 */
export function parseManifest(raw: unknown): AppManifest {
  if (raw && typeof raw === "object" && !Array.isArray(raw) && "backend" in raw && (raw as { backend: unknown }).backend != null)
    fail(400, "kumi-app.json 不合法：暂不支持应用后端，backend 先填 null");
  const r = schema.safeParse(raw);
  if (!r.success) {
    const i = r.error.issues[0];
    const where = i.path.length ? `${i.path.join(".")}：` : "";
    if (i.code === "unrecognized_keys") fail(400, "kumi-app.json 不合法：{where}不认识的字段 {keys}", { where, keys: (i as { keys: string[] }).keys.join("、") });
    fail(400, "kumi-app.json 不合法：{where}{detail}", { where, detail: i.message });
  }
  const m = r.data as AppManifest;
  for (const slot of Object.keys(m.agents)) if (!SLOT.test(slot)) fail(400, "kumi-app.json 不合法：插槽名「{slot}」只能用小写字母开头的字母、数字、- 和 _", { slot });
  const seen = new Set<string>();
  for (const t of m.tools) {
    if (seen.has(t.name)) fail(400, "kumi-app.json 不合法：工具名「{name}」重复", { name: t.name });
    seen.add(t.name);
  }
  for (const t of m.tools) if (t.preview) assertPreviewRules({ name: t.name, effect: t.effect, input: t.parameters, preview: t.preview }, m.tools, "app");
  const permissions = [...new Set(m.permissions)];
  for (const p of permissions) {
    const slot = agentSlotOf(p);
    if (slot !== undefined) {
      if (!m.agents[slot]) fail(400, "kumi-app.json 不合法：权限 {permission} 用到的插槽「{slot}」没有在 agents 里声明", { permission: p, slot });
    } else if (p.startsWith(INTEGRATION_PREFIX)) {
      if (integrationSlugOf(p) === undefined)
        fail(400, "kumi-app.json 不合法：权限 {permission} 里的集成标识只能用小写字母、数字和 -，以字母开头，2–40 个字符", { permission: p });
    } else if (!(KNOWN_SCOPES as readonly string[]).includes(p)) fail(400, "kumi-app.json 不合法：未知权限 {permission}", { permission: p });
  }
  const tables = checkTableSpecs((r.data as { tables: Parameters<typeof checkTableSpecs>[0] }).tables, permissions);
  return { ...m, permissions, tables, network: [...new Set(m.network.map((h) => h.toLowerCase()))] };
}

/** 没有 kumi-app.json 的站点：纯展示应用，不申请任何权限。 */
export function defaultManifest(name: string, description = ""): AppManifest {
  return parseManifest({ manifestVersion: 2, name: name.slice(0, 60) || "应用", description: description.slice(0, 300) });
}

/** agents.chat:<插槽> → 插槽名；别的权限 → undefined。 */
export function agentSlotOf(scope: string): string | undefined {
  return AGENT_SCOPE.exec(scope)?.[1];
}

/** integrations.call:<集成标识> → 集成标识；别的权限 → undefined。 */
export function integrationSlugOf(scope: string): string | undefined {
  return INTEGRATION_SCOPE.exec(scope)?.[1];
}

const LABELS: Record<(typeof KNOWN_SCOPES)[number], string> = {
  "user.read": msg("读取你的名字与所在工作空间"),
  "data.user": msg("保存只属于你的应用数据"),
  "data.shared": msg("保存这个工作空间所有使用者共享的应用数据"),
  "assets.read": msg("读取这个工作空间的资产"),
  "assets.write": msg("把结果保存成新资产"),
};

/** 授权页与审计里用的说明（默认中文；授权页按请求语言）。 */
export function scopeLabel(scope: string, m: Pick<AppManifest, "agents"> & { tables?: TableSpec[] }, locale: Locale = "zh"): string {
  const slot = agentSlotOf(scope);
  if (slot !== undefined) return translate(locale, "以你的身份调用 Agent（{agent}）", { agent: m.agents[slot]?.description || slot });
  const slug = integrationSlugOf(scope);
  if (slug !== undefined) return translate(locale, "以你的身份调用系统集成（{slug}）", { slug });
  const label = LABELS[scope as keyof typeof LABELS];
  if (!label) return scope;
  // 数据表并入 data.user / data.shared（spec 2026-10-09 §1 D2）：授权页在这一项后面列出表
  const tables = (m.tables ?? []).filter((t) => (scope === "data.user" && t.scope === "user") || (scope === "data.shared" && t.scope === "shared"));
  return tables.length ? translate(locale, "{label}（数据表：{tables}）", { label: translate(locale, label), tables: tables.map((t) => t.title).join("、") }) : translate(locale, label);
}
