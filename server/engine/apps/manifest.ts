// 应用 manifest（项目根目录的 kumi-app.json，spec 2026-10-06 §2.4）：应用的名称、Agent 插槽与申请的权限。
// 发布时校验并存进应用资产；授权页、能力调用的权限检查都以它为准。
import { z } from "zod";
import { fail } from "../../store";
import { msg, translate, type Locale } from "../../../shared/i18n/index.ts";
import { INTEGRATION_SLUG, assertPreviewRules, previewDeclSchema } from "../../integrations/schema";
import type { AppManifest as SharedAppManifest, AppToolSpec } from "../../../shared/types";
import type { TableSpec } from "../../../shared/tables.ts";
import { checkTableSpecs, tableSpecsSchema } from "../tables/schema";
import { ONTO_NAME, SCENARIO_SLUG } from "../../../shared/ontology/types.ts";

/** 能力清单里不带参数的权限（agents.chat 带插槽参数、integrations.call 带集成标识，单独处理）。 */
export const KNOWN_SCOPES = ["user.read", "data.user", "data.shared", "assets.read", "assets.write"] as const;
const AGENT_SCOPE = /^agents\.chat:([a-z][a-z0-9_-]{0,31})$/;
/** integrations.call:<集成标识>：标识规则与集成定义的 slug 相同 */
const INTEGRATION_PREFIX = "integrations.call:";
const INTEGRATION_SCOPE = new RegExp(`^integrations\\.call:(${INTEGRATION_SLUG.source.replace(/^\^|\$$/g, "")})$`);
const SLOT = /^[a-z][a-z0-9_-]{0,31}$/;
/** 本体（P1 N8）：ontology.read:<本体标识>（core 或场景标识）、ontology.action:<动作全名>（公共本体原样，场景「标识.动作」） */
const ONTOLOGY_PREFIX = "ontology.";
const isOntologyRef = (s: string) => s === "core" || SCENARIO_SLUG.test(s);
const isActionName = (s: string) => {
  const i = s.indexOf(".");
  return i < 0 ? ONTO_NAME.test(s) : SCENARIO_SLUG.test(s.slice(0, i)) && ONTO_NAME.test(s.slice(i + 1));
};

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

export const manifestSchema = z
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
    // 用本体取数（P1 N8）：use 是本体标识（core 或场景标识），actions 是要执行的本体动作，segments 是用到的分群名（改分群时据此提醒）
    ontology: z
      .object({
        use: z.array(z.string().max(40).refine(isOntologyRef, "本体标识只能是 core 或场景标识（小写字母开头，小写字母、数字和 _）")).min(1, "ontology.use 至少写一个本体标识（core 或场景标识）").max(10),
        actions: z.array(z.string().max(80).refine(isActionName, "动作名写本体里的动作全名（公共本体动作原样，场景动作写「场景标识.动作名」）")).max(20).optional(),
        segments: z.array(z.string().max(80).refine(isActionName, "分群名写本体里的分群全名（公共本体原样，场景写「场景标识.分群名」）")).max(50).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

/** 校验 manifest；不合法抛 400，消息写明原因。 */
export function parseManifest(raw: unknown): AppManifest {
  if (raw && typeof raw === "object" && !Array.isArray(raw) && "backend" in raw && (raw as { backend: unknown }).backend != null)
    fail(400, "kumi-app.json 不合法：暂不支持应用后端，backend 先填 null");
  const r = manifestSchema.safeParse(raw);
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
  // 本体：声明换成权限（授权页多一行，不多一个步骤）；permissions 里手写的本体权限要与声明一致
  if (m.ontology) {
    const uniq = <T>(a: T[] | undefined) => (a ? [...new Set(a)] : undefined);
    m.ontology = { use: uniq(m.ontology.use)!, ...(m.ontology.actions ? { actions: uniq(m.ontology.actions) } : {}), ...(m.ontology.segments ? { segments: uniq(m.ontology.segments) } : {}) };
  }
  const declared = ontologyScopes(m);
  for (const p of m.permissions)
    if (p.startsWith(ONTOLOGY_PREFIX) && !declared.includes(p)) fail(400, "kumi-app.json 不合法：权限 {permission} 要在 ontology.use / ontology.actions 里声明", { permission: p });
  const permissions = [...new Set([...m.permissions, ...declared])];
  for (const p of permissions) {
    const slot = agentSlotOf(p);
    if (slot !== undefined) {
      if (!m.agents[slot]) fail(400, "kumi-app.json 不合法：权限 {permission} 用到的插槽「{slot}」没有在 agents 里声明", { permission: p, slot });
    } else if (p.startsWith(INTEGRATION_PREFIX)) {
      if (integrationSlugOf(p) === undefined)
        fail(400, "kumi-app.json 不合法：权限 {permission} 里的集成标识只能用小写字母、数字和 -，以字母开头，2–40 个字符", { permission: p });
    } else if (ontologyScopeOf(p)) {
      // 本体权限：上面已核对过与声明一致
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

/** kumi-app.json 的 ontology 声明对应的权限（读本体在前，动作在后） */
export function ontologyScopes(m: Pick<AppManifest, "ontology">): string[] {
  return [...(m.ontology?.use ?? []).map((s) => `${ONTOLOGY_PREFIX}read:${s}`), ...(m.ontology?.actions ?? []).map((a) => `${ONTOLOGY_PREFIX}action:${a}`)];
}

/** ontology.read:<标识> / ontology.action:<动作> → { kind, name }；别的权限 → undefined */
export function ontologyScopeOf(scope: string): { kind: "read" | "action"; name: string } | undefined {
  if (scope.startsWith("ontology.read:")) {
    const name = scope.slice("ontology.read:".length);
    return isOntologyRef(name) ? { kind: "read", name } : undefined;
  }
  if (scope.startsWith("ontology.action:")) {
    const name = scope.slice("ontology.action:".length);
    return isActionName(name) ? { kind: "action", name } : undefined;
  }
  return undefined;
}

/** integrations.call:<集成标识> → 集成标识；别的权限 → undefined。 */
export function integrationSlugOf(scope: string): string | undefined {
  return INTEGRATION_SCOPE.exec(scope)?.[1];
}

const LABELS: Record<(typeof KNOWN_SCOPES)[number], string> = {
  "user.read": msg("读取你的名字与所在工作空间"),
  "data.user": msg("保存只属于你的应用数据"),
  "data.shared": msg("保存这个工作空间所有使用者共享的应用数据"),
  "assets.read": msg("搜索、读取你有权查看的资产（页面、文件、数据表、对话等）"),
  "assets.write": msg("把结果保存成新资产"),
};

/** 本体权限标签里的名字：本体标识 → 本体名、动作全名 → 动作标题（授权页查好传进来；没有时用标识） */
export type ScopeNames = { ontologies?: Record<string, string>; actions?: Record<string, string> };

/** 授权页与审计里用的说明（默认中文；授权页按请求语言）。 */
export function scopeLabel(scope: string, m: Pick<AppManifest, "agents"> & { tables?: TableSpec[] }, locale: Locale = "zh", names: ScopeNames = {}): string {
  const slot = agentSlotOf(scope);
  if (slot !== undefined) return translate(locale, "以你的身份调用 Agent（{agent}）", { agent: m.agents[slot]?.description || slot });
  const slug = integrationSlugOf(scope);
  if (slug !== undefined) return translate(locale, "以你的身份调用系统集成（{slug}）", { slug });
  const onto = ontologyScopeOf(scope);
  // 公共本体（core）固定叫「公共本体」：标识不给人看（稳定性走查 P3-3）
  if (onto?.kind === "read" && onto.name === "core") return translate(locale, msg("读取公共本体（指标、对象）"));
  if (onto?.kind === "read") return translate(locale, msg("读取本体「{name}」（指标、对象）"), { name: names.ontologies?.[onto.name] || onto.name });
  if (onto?.kind === "action") return translate(locale, msg("执行本体动作「{name}」（每次会先请你确认）"), { name: names.actions?.[onto.name] || onto.name });
  const label = LABELS[scope as keyof typeof LABELS];
  if (!label) return scope;
  // 数据表并入 data.user / data.shared（spec 2026-10-09 §1 D2）：授权页在这一项后面列出表
  const tables = (m.tables ?? []).filter((t) => (scope === "data.user" && t.scope === "user") || (scope === "data.shared" && t.scope === "shared"));
  return tables.length ? translate(locale, "{label}（数据表：{tables}）", { label: translate(locale, label), tables: tables.map((t) => t.title).join("、") }) : translate(locale, label);
}

/** 构建产物里 SDK 调用的样子 → 需要的权限（压缩后属性名不变：`x.data.user.get(`）。只认能一键补上的简单权限 */
const CODE_SCOPES: [RegExp, string][] = [
  [/\.data\.user\.(?:get|set|list|delete)\(/, "data.user"],
  [/\.data\.shared\.(?:get|set|list|delete)\(/, "data.shared"],
  [/\.assets\.(?:list|search|read|query|file)\(/, "assets.read"],
  [/\.assets\.save\(/, "assets.write"],
];
/** 粗略去掉 JS / HTML 注释（SDK 文件头的示例、开发者的注释不算用到） */
const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/<!--[\s\S]*?-->/g, "").replace(/(^|[^:\\])\/\/[^\n]*/g, "$1");

/**
 * 应用代码用到、kumi-app.json 却没申请的权限（2026-10-14 走查：周报助手 v5 漏了 data.user，打开就 403）：发布前查一遍，
 * 让 Kumi 补上再发，而不是发出去让使用者撞错。只看 .js / .mjs / .html，跳过 SDK 本身（kumi-sdk*.js）。返回排好序的权限。
 */
export function undeclaredScopesInCode(
  files: Record<string, Uint8Array>,
  permissions: readonly string[],
  pages: { entry?: string; tools?: readonly { ui?: { entry: string } }[] } = {},
): string[] {
  const dec = new TextDecoder();
  const texts = new Map<string, string>();
  for (const [path, bytes] of Object.entries(files)) {
    if (!/\.(m?js|html?)$/i.test(path) || /(^|\/)kumi-sdk[^/]*\.js$/i.test(path) || bytes.byteLength > 8 * 1024 * 1024) continue;
    texts.set(path, stripComments(dec.decode(bytes)));
  }
  const used = new Set<string>();
  for (const path of loadedFiles(texts, pages)) {
    const text = texts.get(path)!;
    for (const [re, scope] of CODE_SCOPES) if (!used.has(scope) && re.test(text)) used.add(scope);
  }
  return [...used].filter((s) => !permissions.includes(s)).sort();
}

const baseName = (p: string) => p.slice(p.lastIndexOf("/") + 1).toLowerCase();
/** 文本里出现的 .js / .mjs / .html 文件名（Vite 产物带哈希，按文件名认引用足够准；同名多认只会多查、不会漏查） */
const REF = /[^\s"'`()<>=,;:/\\?#*+{}[\]]+\.(?:m?js|html?)\b/gi;

/**
 * 实际会加载的文件（稳定性走查 P2-1：模板把没用到的 ui/tool-view.html 一起构建，它的代码用了 kumi.data.user，首次发布被误报缺权限）。
 * 起点：应用入口页（manifest.entry，另加 /index.html）、工具声明的 ui.entry、以及没有任何文件引用的 JS（按名字动态加载的，保守地照样查）；
 * 从起点顺着文件名引用（script src、modulepreload、import、链接与跳转）走一遍。没人引用、也没被声明的页面不会被加载，不算。
 */
function loadedFiles(texts: Map<string, string>, pages: { entry?: string; tools?: readonly { ui?: { entry: string } }[] }): Set<string> {
  const byName = new Map<string, string[]>();
  for (const path of texts.keys()) byName.set(baseName(path), [...(byName.get(baseName(path)) ?? []), path]);
  const refsOf = new Map<string, Set<string>>();
  const referenced = new Set<string>();
  for (const [path, text] of texts) {
    const refs = new Set<string>();
    for (const m of text.matchAll(REF)) for (const target of byName.get(baseName(m[0])) ?? []) if (target !== path) refs.add(target);
    refsOf.set(path, refs);
    for (const r of refs) referenced.add(r);
  }
  const pageFiles = (entry: string) => {
    const p = entry.split(/[?#]/)[0];
    return p.endsWith("/") ? [`${p}index.html`] : /\.html?$/i.test(p) ? [p] : [p, `${p}.html`, `${p}/index.html`];
  };
  const roots = new Set<string>(["/index.html", ...pageFiles(pages.entry ?? "/"), ...(pages.tools ?? []).flatMap((t) => (t.ui ? pageFiles(t.ui.entry) : []))]);
  for (const path of texts.keys()) if (!/\.html?$/i.test(path) && !referenced.has(path)) roots.add(path);
  const seen = new Set<string>();
  const stack = [...roots].filter((p) => texts.has(p));
  while (stack.length) {
    const p = stack.pop()!;
    if (seen.has(p)) continue;
    seen.add(p);
    for (const r of refsOf.get(p) ?? []) if (!seen.has(r)) stack.push(r);
  }
  return seen;
}
