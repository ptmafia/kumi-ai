// 资产类型与明细编解码（docs/superpowers/specs/2026-10-07-asset-model-design.md §2）。
// 纯函数、不碰数据库：明细行 ↔ 对外的 data、列表冗余字段（summary / size / description）、默认可见性。
// 迁移脚本也用它把旧数据搬进新表。
import { defaultAgent } from "../../shared/types.ts";
import { skillTitleFromBody } from "../../shared/skill-title.ts";
import { isBuiltinSkillRecord } from "../../shared/builtin-skills.ts";
import { pendingOverview } from "../../shared/ontology/changes.ts";
import { upgradeDef } from "../../shared/ontology/upgrade.ts";
import { DOMAIN_STATUSES, PTENGINE_REG_STATES } from "../../shared/domains/api.ts";

export const ASSET_KINDS = ["folder", "file", "page", "app", "skill", "agent", "tool", "mcp", "provider", "memory", "conversation", "message", "table", "template", "evalset", "integration", "review", "ontology", "automation", "ui_config", "form", "landing_page", "lp_component", "plan", "design_spec", "ptengine_profile", "domain", "ab_test", "onsite_message"] as const;
export type AssetKind = (typeof ASSET_KINDS)[number];

/** 对外的资源类型（Resource.kind）：page / file / app 合成 artifact 类型族（data.format 区分），其余与资产类型相同 */
export type WireKind = "agent" | "skill" | "tool" | "mcp" | "memory" | "provider" | "artifact" | "folder" | "conversation" | "message" | "table" | "template" | "evalset" | "integration" | "review" | "ontology" | "automation" | "ui_config" | "form" | "landing_page" | "lp_component" | "plan" | "design_spec" | "ptengine_profile" | "domain" | "ab_test" | "onsite_message";

export const wireKindOf = (kind: AssetKind): WireKind => (kind === "page" || kind === "file" || kind === "app" ? "artifact" : kind);

/** artifact 类型族按 data.format 落到具体的资产类型 */
export function assetKindFor(wire: WireKind, data: any): AssetKind {
  if (wire !== "artifact") return wire;
  if (data?.format === "app") return "app";
  if (data?.format === "file") return "file";
  return "page";
}

/** 哪个明细表；folder 没有明细，conversation 的明细是 sessions 表（由会话模块自己写） */
export type DetailTable = "asset_agents" | "asset_skills" | "asset_tools" | "asset_mcps" | "asset_providers" | "asset_memories" | "asset_pages" | "asset_files" | "asset_apps" | "asset_messages" | "asset_tables" | "asset_templates" | "asset_evalsets" | "asset_integrations" | "asset_ontologies" | "asset_ui_configs" | "lp_components" | "asset_design_specs" | null;
export const DETAIL_TABLE: Record<AssetKind, DetailTable> = {
  folder: null,
  conversation: null,
  agent: "asset_agents",
  skill: "asset_skills",
  tool: "asset_tools",
  mcp: "asset_mcps",
  provider: "asset_providers",
  memory: "asset_memories",
  page: "asset_pages",
  file: "asset_files",
  app: "asset_apps",
  message: "asset_messages",
  table: "asset_tables",
  template: "asset_templates",
  evalset: "asset_evalsets",
  integration: "asset_integrations",
  // 评审单的明细（asset_reviews 等三张表）由 server/engine/reviews.ts 自己读写
  review: null,
  // 本体：定义（草稿 / 已发布）在明细行；发布快照在 onto_versions、对象在 onto_objects 等（server/ontology）
  ontology: "asset_ontologies",
  // 按时间的自动化：定义在 automations、运行在 automation_runs（server/automations/service.ts 自己读写）
  automation: null,
  // 界面配置（shared/ui-config.ts）：团队默认的完整配置或个人补丁
  ui_config: "asset_ui_configs",
  // Kumi 官方模块（docs/superpowers/specs/2026-11-18-official-modules-design.md §5）：草稿、版本、答卷 / 统计在 forms、landing_pages 等自有表（server/forms、server/landing-pages）
  form: null,
  landing_page: null,
  // 落地页组件（设计 §16）：v4 库组件目录项（html / css / js、设置项、默认设置）；明细 id 与资产 id 相同
  lp_component: "lp_components",
  // 企划（docs/superpowers/specs/2026-11-19-plan-and-assets-design.md §5.1、§5.4）：第三个官方模块，草稿在 plans（正文在对象存储）、待采用候选在 plan_candidates（server/plans）
  plan: null,
  // 设计规范（同上 §4）：品牌名、标志、色彩、字体、图片风格、语气在明细行的 data（JSON），解析状态单独成列
  design_spec: "asset_design_specs",
  // Ptengine 档案（设计 §14、§15）：sid、区域、连接账号、采集域名、加密的档案连接凭证在 ptengine_profiles（server/integrations/ptengine，id = 资产 id）
  ptengine_profile: null,
  // 客户自定义域名（docs/superpowers/specs/2026-11-22-domains.md §3.2）：主机名、所属档案、状态、检测结果、Ptengine 登记、路径表版本在 domains（server/domains，id = 资产 id，资产名 = 主机名）
  domain: null,
  // A/B 测试（计划 2026-11-22-ptengine-native Task 19，设计 §4.5）：来源页面、档案、接口代际、状态、版本 B 草稿（对象存储）在 ab_tests（server/abtests，id = 资产 id，资产名 = 测试名）；
  // 可见范围跟随来源页面（server/assets/acl.ts、query.ts），自己的可见性 / 授权不起作用、也不能单独分享
  ab_test: null,
  // 站内触达（计划 2026-11-22-ptengine-native Task 26，设计 §9）：档案、形式、状态、人群、页面、规则、创意（对象存储）在 onsite_messages（server/onsite，id = 资产 id，资产名 = 这条的名字）
  onsite_message: null,
};
export const CONFIG_KINDS = new Set<AssetKind>(["agent", "skill", "tool", "mcp", "provider", "memory", "integration", "ontology"]);
/** 明细表带 secret 列的配置类（本体的定义里没有密钥，asset_ontologies 没有 secret 列） */
export const SECRET_KINDS = new Set<AssetKind>(["agent", "skill", "tool", "mcp", "provider", "memory", "integration"]);
/** 有版本历史的类型（本体不在内：草稿保存频繁，版本历史是 onto_versions） */
export const VERSIONED_KINDS = new Set<AssetKind>(["agent", "skill", "tool", "mcp", "provider", "memory", "integration", "page", "file", "ui_config", "lp_component", "design_spec"]);

export type Visibility = "private" | "view" | "edit";

/** 设计规范的状态（解析中只锁这一条；失败可重新解析或删除） */
export const DESIGN_SPEC_STATUSES: readonly string[] = ["draft", "generating", "generated", "failed"];

/**
 * 新建资产的默认可见性（对工作空间全体成员）：
 *   - 团队协作的配置（agent、skill、工作空间级记忆）= edit；Agent 级记忆按用户隔离 = private；
 *   - 带密钥的连接（tool、mcp、provider、integration）= view：大家都能在 Agent 里用，只有所有者 / 管理者能改；
 *   - 个人内容（会话、文件、页面、应用、消息、目录、个人数据表）= private，需要时再分享；
 *   - 应用的共享数据表 = edit。
 */
export function defaultVisibility(kind: AssetKind, data: any): Visibility {
  switch (kind) {
    case "agent":
    case "skill":
    // 本体（公共本体与场景）：工作空间成员可查看、编辑者可编辑（设计 §6.1）；成员按角色封顶为查看
    case "ontology":
      return "edit";
    case "memory":
      // Agent 级记忆按用户隔离：归运行任务的用户、私有；工作空间级记忆团队共享可编辑
      return data?.scope === "agent" ? "private" : "edit";
    case "tool":
    case "mcp":
    case "provider":
    case "integration":
    case "template":
    case "evalset":
      return "view";
    case "table":
      return data?.scope === "shared" ? "edit" : "private";
    // 表单默认分享到工作空间（答卷是团队数据）：编辑者可改，查看者按角色封顶只读；落地页同页面，默认私有（设计 §4）
    case "form":
    // 设计规范是团队共用的品牌资产（新建落地页 / 企划时不选就用工作空间最近的一套）：默认分享到工作空间；企划同落地页，默认私有
    case "design_spec":
      return "edit";
    // Ptengine 档案（设计 §15.2）：和系统集成一样，工作空间成员都能用它的数据（本体、Agent 只读），只有管理者能重新连接、移到回收站
    case "ptengine_profile":
    // 客户域名（设计 2026-11-22-domains §3.8）：看得到就能把页面发上去（发布要求对页面 edit、对域名 view）；改档案、删除要编辑权限
    case "domain":
    // 站内触达（设计 §9.13「默认工作空间可见」）：团队都能看到哪些弹窗 / 悬浮条在对访客说话（避免同页同人群重复投放），
    // 但它直接影响真实访客——改与发布要显式给到编辑权限 + 编辑者以上，与 A/B 测试（跟随页面）、落地页（默认私有）同样不让「人人可改」成为默认
    case "onsite_message":
      return "view";
    default:
      return "private";
  }
}

const str = (v: unknown) => (typeof v === "string" ? v : "");
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const json = (v: unknown) => JSON.stringify(v ?? null);
const parse = (v: string | null | undefined, fallback: any = {}) => {
  if (v == null || v === "") return fallback;
  try {
    return JSON.parse(v);
  } catch {
    return fallback;
  }
};

/** 写明细行（不含 id）；asset 上的 description 由 describe() 单独给 */
export function encodeDetail(kind: AssetKind, data: any): Record<string, unknown> | null {
  switch (kind) {
    case "agent":
    case "skill":
    case "tool":
    case "mcp":
    case "provider":
    case "memory":
    case "integration":
      return { config: json(data) };
    case "page":
      return { content: str(data?.content), agentId: str(data?.agentId), sessionId: str(data?.sessionId) };
    case "file":
      return {
        fileName: str(data?.fileName),
        mimeType: str(data?.mimeType) || "application/octet-stream",
        size: num(data?.size),
        sha: str(data?.sha),
        entries: data?.entries ? json(data.entries) : null,
        agentId: str(data?.agentId),
        sessionId: str(data?.sessionId),
        image: data?.image && typeof data.image === "object" ? json(data.image) : null,
        font: data?.font && typeof data.font === "object" ? json(data.font) : null,
      };
    case "app": {
      // ownerId / visibility 是资产本身的属性（assets 表），不重复存
      const { ownerId: _o, visibility: _v, nameKey, scriptName, ...rest } = data ?? {};
      return { nameKey: str(nameKey), scriptName: str(scriptName), data: json(rest) };
    }
    case "message":
      // card：存下来的交互卡片（ResolvedCard + 核对结果），普通消息没有
      return { content: str(data?.content), sessionId: str(data?.sessionId), entryId: str(data?.entryId), agentId: str(data?.agentId), card: data?.card ? JSON.stringify(data.card) : null };
    case "table":
      // name：manifest 里的表名（'' = 应用的键值存储）；schema：当前生效的表结构（docs/superpowers/specs/2026-10-09-app-tables-design.md）
      return {
        workspaceId: str(data?.workspaceId),
        appRef: str(data?.appRef),
        scope: data?.scope === "shared" ? "shared" : "user",
        userId: str(data?.userId),
        name: str(data?.name),
        schema: data?.schema ? JSON.stringify(data.schema) : null,
        schemaHash: str(data?.schemaHash),
      };
    case "evalset":
      return { cases: JSON.stringify(Array.isArray(data?.cases) ? data.cases : []) };
    case "ontology":
      // data 是 OntologyAssetData（shared/ontology/types.ts）；workspaceId 由 repo 写入时补上
      return {
        workspaceId: str(data?.workspaceId),
        layer: data?.layer === "core" ? "core" : "scenario",
        slug: str(data?.slug),
        coreMarker: data?.layer === "core" ? 1 : null,
        draft: json(data?.draft ?? null),
        published: data?.published ? json(data.published) : null,
        v: num(data?.v),
        draftHash: str(data?.draftHash),
        publishedHash: data?.publishedHash ? str(data.publishedHash) : null,
        settings: json(data?.settings ?? {}),
        publishedAt: typeof data?.publishedAt === "number" ? data.publishedAt : null,
      };
    case "lp_component":
      // data：{ html, css, js, settings（core 的设置项契约 ComponentSettingSpec[]）, defaultSettings, thumbnail? }；workspaceId 由 repo 补上
      return {
        workspaceId: str(data?.workspaceId),
        html: str(data?.html),
        css: str(data?.css),
        js: str(data?.js),
        settingsSchema: json(Array.isArray(data?.settings) ? data.settings : []),
        defaultSettings: json(data?.defaultSettings && typeof data.defaultSettings === "object" ? data.defaultSettings : {}),
        thumbnail: data?.thumbnail ? str(data.thumbnail).slice(0, 200_000) : null,
        updatedAt: Date.now(),
      };
    case "ui_config":
      // data：{ scope: "team", config, known? } 或 { scope: "personal", userId, patch }，另带这一版的改动说明 note（shared/ui-config.ts UiChangeNote，版本列表用）；workspaceId 由 repo 补上
      return {
        workspaceId: str(data?.workspaceId),
        scope: data?.scope === "team" ? "team" : "personal",
        userId: data?.scope === "team" ? "" : str(data?.userId),
        // known（团队默认）：存下时产品有哪些「今天」板块，之后新加的板块读的时候补进来（server/ui-config/service.ts）
        content: json({ ...(data?.scope === "team" ? { config: data?.config ?? null, ...(Array.isArray(data?.known) ? { known: data.known } : {}) } : { patch: data?.patch ?? { ops: [] } }), note: data?.note ?? null }),
      };
    case "design_spec": {
      // data：设计规范的字段（brandName、logo*、colors、fonts、imageryStyle、tone、sourceUrl……，shared 里的 schema 随设计规范页一起定）+ status / error
      const { status, error, description: _d, ...fields } = data ?? {};
      return { data: json(fields), status: DESIGN_SPEC_STATUSES.includes(status) ? status : "draft", error: error ? str(error).slice(0, 2000) : null, updatedAt: Date.now() };
    }
    case "template":
      return { prompt: str(data?.prompt).slice(0, 8000), sourceSha: str(data?.sourceSha), sourceAppId: str(data?.sourceAppId), sourceVersion: num(data?.sourceVersion), iconData: str(data?.iconData).slice(0, 60_000) };
    default:
      return null;
  }
}

/** 读明细行 → 对外的 data（artifact 类型族补上 format / description；应用补上作者与可见性） */
export function decodeDetail(kind: AssetKind, row: any, asset: { description: string; ownerId: string; visibility: string; parentId?: string | null }): any {
  switch (kind) {
    case "agent":
      // 缺的键回落到默认配置（老数据、内部建的 Agent）：运行时不会因为 timeoutSeconds / maxTokens 之类缺失而出错
      return { ...defaultAgent, ...parse(row?.config) };
    case "mcp": {
      // 旧的 HTTP+SSE 传输已去掉：存着 sse 的配置读取时归到 streamable-http
      const cfg = parse(row?.config);
      return cfg?.transport === "sse" ? { ...cfg, transport: "streamable-http" } : cfg;
    }
    case "skill":
    case "tool":
    case "provider":
    case "memory":
    case "integration":
      return parse(row?.config);
    case "page":
      return { format: "html", content: str(row?.content), description: asset.description, agentId: str(row?.agentId), sessionId: str(row?.sessionId) };
    case "file":
      return {
        format: "file",
        content: "",
        fileName: str(row?.fileName),
        mimeType: str(row?.mimeType),
        size: num(row?.size),
        sha: str(row?.sha),
        ...(row?.entries ? { entries: parse(row.entries, []) } : {}),
        ...(row?.image ? { image: parse(row.image, null) } : {}),
        ...(row?.font ? { font: parse(row.font, null) } : {}),
        description: asset.description,
        agentId: str(row?.agentId),
        sessionId: str(row?.sessionId),
      };
    case "app":
      return {
        ...parse(row?.data),
        nameKey: str(row?.nameKey),
        scriptName: str(row?.scriptName),
        format: "app",
        content: "",
        description: asset.description,
        ownerId: asset.ownerId,
        // 自己私有、放在目录里 = 跟随目录（谁能用由目录决定）
        visibility: asset.visibility !== "private" ? "workspace" : asset.parentId ? "folder" : "private",
      };
    case "message":
      return { content: str(row?.content), sessionId: str(row?.sessionId), entryId: str(row?.entryId), agentId: str(row?.agentId), ...(row?.card ? { card: parse(row.card, null) } : {}) };
    case "table":
      return { appRef: str(row?.appRef), scope: str(row?.scope), userId: str(row?.userId), name: str(row?.name), schema: row?.schema ? parse(row.schema, null) : null };
    case "evalset": {
      let cases: unknown[] = [];
      try {
        cases = JSON.parse(str(row?.cases) || "[]");
      } catch {
        cases = [];
      }
      return { cases, description: asset.description };
    }
    case "ontology": {
      // 读取时规范化：早先发布的条目缺后来加的必填字段（指标粒度、口径、格式，验证规则旧写法）时能确定的补上（shared/ontology/upgrade.ts）
      const settings = parse(row?.settings, {});
      return {
        layer: row?.layer === "core" ? "core" : "scenario",
        slug: str(row?.slug),
        draft: upgradeDef(parse(row?.draft, null), settings),
        published: row?.published ? upgradeDef(parse(row.published, null), settings) : null,
        v: Number(row?.v) || 0,
        draftHash: str(row?.draftHash),
        publishedHash: row?.publishedHash ? str(row.publishedHash) : null,
        settings,
        publishedAt: row?.publishedAt == null ? null : Number(row.publishedAt),
        // 说明在资产的描述列（与 describe() 对应）：写回 data 时不会被清掉
        description: asset.description,
      };
    }
    case "lp_component":
      return { html: str(row?.html), css: str(row?.css), js: str(row?.js), settings: parse(row?.settingsSchema, []), defaultSettings: parse(row?.defaultSettings, {}), thumbnail: row?.thumbnail ?? null, description: asset.description };
    case "ui_config": {
      const c = parse(row?.content, {});
      const team = row?.scope === "team";
      return { scope: team ? "team" : "personal", ...(team ? { config: c.config ?? null, ...(Array.isArray(c.known) ? { known: c.known } : {}) } : { userId: str(row?.userId), patch: c.patch ?? { ops: [] } }), note: c.note ?? null };
    }
    case "design_spec":
      return { ...parse(row?.data, {}), status: str(row?.status) || "draft", error: row?.error ?? null, description: asset.description };
    case "template":
      return { prompt: str(row?.prompt), sourceSha: str(row?.sourceSha), sourceAppId: str(row?.sourceAppId), sourceVersion: num(row?.sourceVersion), iconData: str(row?.iconData), description: asset.description };
    default:
      return {};
  }
}

/** 一行 Markdown 去掉记号（标题、引用、列表、链接、图片、强调、行内代码），只留文字 */
export function stripInlineMarkdown(line: string): string {
  return line
    .replace(/^#+\s*/, "")
    .replace(/^>\s*/, "")
    .replace(/^([-*+]|\d+\.)\s+(\[[ xX]\]\s+)?/, "")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/(\*\*|__|`|~~)/g, "")
    // 单个 * / _ 只在成对包住文字（强调）时去掉，landing_page 这类标识符保留
    .replace(/(^|[\s(（])[*_]([^*_\s][^*_]*?)[*_](?=$|[\s,.，。:：;；!！?？)）])/g, "$1$2")
    .replace(/<[^>]+>/g, "")
    .trim();
}

/**
 * Markdown → 纯文字摘要（资产库描述、公开链接页给外部访客看的说明）：跳过代码块与表格分隔行，
 * 每行去掉记号后用空格连起来，超过 max 字截断并加「…」。
 */
export function plainExcerpt(markdown: string, max = 120): string {
  const out: string[] = [];
  let fenced = false;
  for (const raw of markdown.split("\n")) {
    const l = raw.trim();
    if (/^(```|~~~)/.test(l)) {
      fenced = !fenced;
      continue;
    }
    if (fenced || !l || /^(-{3,}|\*{3,}|_{3,})$/.test(l) || /^\|?\s*:?-{2,}/.test(l)) continue;
    const text = stripInlineMarkdown(l.startsWith("|") ? l.replace(/^\||\|$/g, "").split("|").map((c) => c.trim()).filter(Boolean).join(" ") : l);
    if (text) out.push(text);
    if (out.join(" ").length > max * 2) break;
  }
  const chars = Array.from(out.join(" ").replace(/\s+/g, " ").trim());
  return chars.length > max ? chars.slice(0, max - 1).join("").trimEnd() + "…" : chars.join("");
}

/** 资产上冗余的描述（列表、搜索用） */
export function describe(kind: AssetKind, data: any): string {
  if (kind === "memory") return str(data?.content).slice(0, 300);
  if (kind === "message") return plainExcerpt(str(data?.content), 120);
  if (kind === "app") return str(data?.description) || str(data?.manifest?.description);
  return str(data?.description);
}

/** 列表冗余字段：列表 / bootstrap 不需要读明细（尤其是 1MB 的页面正文） */
export function summarize(kind: AssetKind, data: any): Record<string, unknown> {
  switch (kind) {
    case "page":
      return { format: "html", agentId: str(data?.agentId), sessionId: str(data?.sessionId) };
    case "file":
      return {
        format: "file",
        fileName: str(data?.fileName),
        mimeType: str(data?.mimeType),
        size: num(data?.size),
        agentId: str(data?.agentId),
        sessionId: str(data?.sessionId),
        entryCount: Array.isArray(data?.entries) ? data.entries.length : 0,
        // 图片资产（shared/images.ts ImageMeta）：宽高、替代文字、标签、来源进列表冗余（资产库图片视图不读明细）
        ...(data?.image && typeof data.image === "object"
          ? { width: num(data.image.width), height: num(data.image.height), alt: str(data.image.alt), tags: Array.isArray(data.image.tags) ? data.image.tags.map(String) : [], origin: str(data.image.origin) }
          : {}),
        // 字体资产（shared/fonts/sfnt.ts）：家族名、字重、样式、字形数进列表冗余（字体选择器、资产库不读明细）
        ...(data?.font && typeof data.font === "object" ? { font: { family: str(data.font.family), weight: num(data.font.weight), style: str(data.font.style), glyphs: num(data.font.glyphs), kind: str(data.font.kind), ...(data.font.origin === "import" ? { origin: "import" } : {}) } } : {}),
      };
    case "app":
      return {
        format: "app",
        url: str(data?.url),
        iconData: str(data?.iconData).slice(0, 60_000),
        version: num(data?.version),
        unpublishedAt: data?.unpublishedAt ?? null,
        agentId: str(data?.agentId),
        sessionId: str(data?.sessionId),
      };
    case "agent":
      // system：主助手 Kumi 的系统 Agent 行（单一主助手设计 §3.1）；保护判断只读摘要（server/assets/repo.ts assertNotPlatformManaged）
      return { color: str(data?.color), status: str(data?.status), providerId: str(data?.providerId), model: str(data?.model), ...(data?.system === "kumi" ? { system: "kumi" } : {}) };
    case "skill":
      // title：SKILL.md 的一级标题，资产库与步骤里显示它，不露标识（一致性审查附录 A-9）
      return { version: str(data?.version), fileCount: Array.isArray(data?.files) ? data.files.length : 0, builtin: isBuiltinSkillRecord({ name: data?.frontmatter?.name, data }), ...(skillTitleFromBody(data?.body) ? { title: skillTitleFromBody(data?.body) } : {}) };
    case "tool":
      return { type: str(data?.type) };
    case "mcp":
      return { status: str(data?.status), transport: "streamable-http" };
    case "provider":
      return { protocol: str(data?.protocol), model: str(data?.model) };
    case "integration":
      // slug 也用来做工作空间内唯一的查重（store.ts）
      return { slug: str(data?.slug), status: str(data?.status), authType: str(data?.auth?.type), credentialScope: str(data?.credentialScope), actions: Array.isArray(data?.actions) ? data.actions.length : 0 };
    case "memory":
      return { scope: str(data?.scope), agentId: str(data?.agentId), enabled: data?.enabled !== false };
    case "message":
      return { sessionId: str(data?.sessionId), entryId: str(data?.entryId), agentId: str(data?.agentId) };
    case "table":
      return { appRef: str(data?.appRef), scope: str(data?.scope), rows: num(data?.rows), table: str(data?.name), columns: Array.isArray(data?.schema?.columns) ? data.schema.columns.filter((c: any) => !c?.archived).length : 0 };
    case "conversation":
      return { agentId: str(data?.agentId), appRef: str(data?.appRef) };
    case "evalset":
      return { cases: Array.isArray(data?.cases) ? data.cases.length : 0 };
    case "review":
      return { sessionId: str(data?.sessionId), stepId: str(data?.stepId), cardType: str(data?.cardType) };
    case "ui_config":
      return { scope: data?.scope === "team" ? "team" : "personal" };
    case "lp_component":
      return { settings: Array.isArray(data?.settings) ? data.settings.length : 0, hasJs: !!str(data?.js) };
    case "design_spec":
      // 列表、选择器不读明细：品牌名、状态、前几个颜色
      return {
        brandName: str(data?.brandName),
        status: DESIGN_SPEC_STATUSES.includes(data?.status) ? data.status : "draft",
        colors: (Array.isArray(data?.colors) ? data.colors : []).slice(0, 8).map((c: any) => str(c?.hex)).filter(Boolean),
      };
    case "ptengine_profile":
      // 列表、⌘K 不读明细：档案编号（sid）、区域、连接状态、采集域名（server/integrations/ptengine/profiles.ts profileSummary 是唯一写法，状态 / 采集域名变了会重写）
      return {
        sid: str(data?.sid),
        area: str(data?.area),
        status: data?.status === "reconnect" ? "reconnect" : "connected",
        // 采集域名前 20 个（资产列表副标题取第一个、添加域名对话框的档案选择器显示、按域名推荐档案）
        domains: (Array.isArray(data?.domains) ? data.domains : []).map(str).filter(Boolean).slice(0, 20),
      };
    case "domain":
      // 列表、⌘K 不读明细（shared/domains/api.ts DomainSummary）：Unicode 写法、状态、Ptengine 登记、所属档案（server/domains 状态变了会重写）
      return {
        unicode: str(data?.unicode),
        status: (DOMAIN_STATUSES as readonly string[]).includes(data?.status) ? data.status : "dns_pending",
        ptengineReg: (PTENGINE_REG_STATES as readonly string[]).includes(data?.ptengineReg) ? data.ptengineReg : "none",
        profileAssetId: str(data?.profileAssetId) || null,
      };
    case "ab_test":
      // 列表、⌘K 不读明细：来源页面、状态、接口代际（server/abtests/service.ts 状态变了会重写）
      return { pageId: str(data?.pageId), status: str(data?.status) || "draft", engageVersion: data?.engageVersion === "v5" ? "v5" : "v4" };
    case "onsite_message":
      // 列表、⌘K 不读明细：形式、状态、所属档案（server/onsite/service.ts 状态变了会重写）
      return { form: data?.form === "sticky_bar" ? "sticky_bar" : "popup", status: str(data?.status) || "draft", profileAssetId: str(data?.profileAssetId) || null };
    case "automation":
      // 列表 / 搜索显示计划（「每周一 10:00」）；状态与最近一次在 automations 表
      return { trigger: "time", schedule: data?.schedule ?? null };
    case "ontology": {
      // 列表、总览不读明细：层、标识、版本、草稿是否有未发布的改动、各类条目数
      const draft = data?.draft ?? {};
      const count = (k: string) => (Array.isArray(draft?.[k]) ? draft[k].length : 0);
      return {
        layer: str(data?.layer),
        slug: str(data?.slug),
        v: num(data?.v),
        dirty: !data?.publishedHash || str(data?.draftHash) !== str(data?.publishedHash),
        types: count("types"),
        metrics: count("metrics"),
        actions: count("actions"),
        uses: Array.isArray(draft?.uses) ? draft.uses.length : 0,
        // 待处理（检查变化发现的、要人处理的变更，计划 M2-7 / M2-5 的 pendingOverview）：总览公共本体卡「待处理 N 项」
        pending: safePending(data),
        publishedAt: typeof data?.publishedAt === "number" ? data.publishedAt : null,
      };
    }
    case "template":
      return { sourceAppId: str(data?.sourceAppId), sourceVersion: num(data?.sourceVersion), hasSource: !!str(data?.sourceSha), iconData: str(data?.iconData).slice(0, 60_000) };
    default:
      return {};
  }
}

/** 资产大小（字节）：配额与列表展示 */
export function sizeOf(kind: AssetKind, data: any): number {
  if (kind === "page") return Buffer.byteLength(str(data?.content));
  if (kind === "file") return num(data?.size);
  if (kind === "message") return Buffer.byteLength(str(data?.content));
  return 0;
}

/** 公共本体的待处理数（坏数据算 0，不让列表出错） */
function safePending(data: any): number {
  try {
    return pendingOverview({ draft: data?.draft ?? null, published: data?.published ?? null, layer: data?.layer === "scenario" ? "scenario" : "core" }).count;
  } catch {
    return 0;
  }
}
