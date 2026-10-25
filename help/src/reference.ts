// 生成参考的数据层（帮助站第二版蓝图 §5.1）：读 src/generated/*.json（主项目 npm run gen:help-ref 生成）与 agent-examples/，
// 整理成「表」。参考组件（src/components/ref/*.astro）把表渲染成 HTML，Markdown 版（src/markdown.ts）把同一张表渲染成 Markdown——
// 人和 Agent 读的是同一份数据，三种语言共用。
import mcp from "./generated/mcp.json";
import oauth from "./generated/oauth.json";
import openapi from "./generated/openapi.json";
import errors from "./generated/errors.json";
import limits from "./generated/limits.json";
import plans from "./generated/plans.json";
import skillFormat from "./generated/skill-format.json";
import ontologySchema from "./generated/ontology.schema.json";
import appManifestSchema from "./generated/app-manifest.schema.json";
import integrationSchema from "./generated/integration.schema.json";
import cardsSchema from "./generated/cards.schema.json";
import type { Lang } from "./ui";

/* eslint-disable @typescript-eslint/no-explicit-any */
type J = any;

/** 一张表；cells 里的字符串是纯文本或行内 Markdown（`code`、[链接](…)） */
export type Table = { headers: string[]; rows: string[][] };
/** 参考的一节：标题（可带锚点 id）、一段说明、若干表 */
export type Section = { id?: string; title?: string; level?: 2 | 3; text?: string; tables: Table[]; code?: { lang: string; text: string; title?: string }[] };

const L = <T extends Record<Lang, string>>(o: T, lang: Lang) => o[lang];
const T = {
  name: { zh: "名称", en: "Name", ja: "名前" },
  type: { zh: "类型", en: "Type", ja: "型" },
  required: { zh: "必填", en: "Required", ja: "必須" },
  yes: { zh: "是", en: "Yes", ja: "はい" },
  no: { zh: "否", en: "No", ja: "いいえ" },
  description: { zh: "说明", en: "Description", ja: "説明" },
  field: { zh: "字段", en: "Field", ja: "フィールド" },
  default: { zh: "默认", en: "Default", ja: "既定" },
  rules: { zh: "取值范围或上限", en: "Allowed values / limits", ja: "取りうる値・上限" },
  scope: { zh: "所需权限范围", en: "Scope", ja: "必要なスコープ" },
  confirm: { zh: "要人确认", en: "Needs confirmation", ja: "確認が必要" },
  value: { zh: "值", en: "Value", ja: "値" },
  adjustable: { zh: "部署可调整", en: "Adjustable per deployment", ja: "デプロイで変更可" },
  code: { zh: "错误码", en: "Code", ja: "エラーコード" },
  status: { zh: "HTTP 状态", en: "HTTP status", ja: "HTTP ステータス" },
  meaning: { zh: "发生了什么", en: "What happened", ja: "何が起きたか" },
  action: { zh: "你该做什么", en: "What to do", ja: "対処" },
  troubleshoot: { zh: "排查", en: "Troubleshooting", ja: "トラブルシューティング" },
  examples: { zh: "示例", en: "Examples", ja: "例" },
  request: { zh: "请求", en: "Request", ja: "リクエスト" },
  response: { zh: "返回", en: "Response", ja: "レスポンス" },
  params: { zh: "参数", en: "Parameters", ja: "パラメーター" },
  noParams: { zh: "没有参数。", en: "No parameters.", ja: "パラメーターはありません。" },
  feature: { zh: "权益", en: "Entitlement", ja: "特典" },
  unlimited: { zh: "不限", en: "Unlimited", ja: "無制限" },
  in: { zh: "位置", en: "In", ja: "場所" },
  rate: { zh: "限流分组", en: "Rate-limit group", ja: "レート制限グループ" },
  endpoint: { zh: "端点", en: "Endpoint", ja: "エンドポイント" },
  key: { zh: "项目", en: "Item", ja: "項目" },
} as const;
const t = (k: keyof typeof T, lang: Lang) => L(T[k], lang);

const code = (s: unknown) => (s === undefined || s === null || s === "" ? "" : "`" + String(s).replace(/`/g, "'") + "`");
const oneLine = (s: unknown) => String(s ?? "").replace(/\s*\n\s*/g, " ").replace(/\|/g, "\\|").trim();

// ── JSON Schema → 字段表 ──
function typeOf(s: J): string {
  if (!s || typeof s !== "object") return "";
  if (s.const !== undefined) return `const ${JSON.stringify(s.const)}`;
  if (s.enum) return "enum";
  if (Array.isArray(s.type)) return s.type.join(" | ");
  if (s.type === "array") return `${typeOf(s.items) || "any"}[]`;
  if (s.type) return s.type;
  if (s.anyOf || s.oneOf) return (s.anyOf ?? s.oneOf).map(typeOf).filter(Boolean).join(" | ") || "any";
  if (s.$ref) return String(s.$ref).split("/").pop() ?? "";
  return "any";
}
function rulesOf(s: J): string {
  if (!s || typeof s !== "object") return "";
  const r: string[] = [];
  if (s.enum) r.push(s.enum.map((v: unknown) => code(v)).join(" · "));
  if (s.pattern) r.push(`pattern ${code(s.pattern)}`);
  if (s.minLength !== undefined) r.push(`minLength ${s.minLength}`);
  if (s.maxLength !== undefined) r.push(`maxLength ${s.maxLength}`);
  if (s.minimum !== undefined) r.push(`≥ ${s.minimum}`);
  if (s.maximum !== undefined) r.push(`≤ ${s.maximum}`);
  if (s.minItems !== undefined) r.push(`minItems ${s.minItems}`);
  if (s.maxItems !== undefined) r.push(`maxItems ${s.maxItems}`);
  if (s.type === "array" && s.items) r.push(rulesOf(s.items));
  return r.filter(Boolean).join("; ");
}
/** 把对象 schema 的属性摊平成行：path、类型、必填、默认、取值范围、说明（最多 depth 层） */
export function schemaRows(schema: J, lang: Lang, depth = 4, prefix = "", defs: J = schema?.$defs ?? schema?.definitions ?? {}): string[][] {
  const rows: string[][] = [];
  const deref = (s: J): J => (s?.$ref && typeof s.$ref === "string" ? (defs[s.$ref.split("/").pop()] ?? s) : s);
  const obj = deref(schema);
  const props = obj?.properties ?? {};
  const req = new Set<string>(obj?.required ?? []);
  for (const [k, raw] of Object.entries<J>(props)) {
    const s = deref(raw);
    const path = prefix ? `${prefix}.${k}` : k;
    rows.push([code(path), code(typeOf(s)), req.has(k) ? t("yes", lang) : "", s.default !== undefined ? code(JSON.stringify(s.default)) : "", rulesOf(s), oneLine(s.description)]);
    if (depth > 1) {
      const child = s.type === "array" ? deref(s.items) : s;
      if (child?.properties) rows.push(...schemaRows(child, lang, depth - 1, s.type === "array" ? `${path}[]` : path, defs));
    }
  }
  return rows;
}
const schemaTable = (schema: J, lang: Lang, depth = 4): Table => ({
  headers: [t("field", lang), t("type", lang), t("required", lang), t("default", lang), t("rules", lang), t("description", lang)],
  rows: schemaRows(schema, lang, depth),
});

// ── 示例（help/agent-examples/） ──
const EXAMPLES = import.meta.glob("../agent-examples/**/*.json", { eager: true, query: "?raw", import: "default" }) as Record<string, string>;
export const exampleText = (file: string): string | null => EXAMPLES[`../agent-examples/${file}`] ?? null;
export const exampleFiles = () => Object.keys(EXAMPLES).map((k) => k.replace("../agent-examples/", ""));

// ── MCP 工具 ──
export function mcpToolSections(lang: Lang): Section[] {
  const overview: Section = {
    tables: [
      {
        headers: [t("name", lang), t("description", lang), t("scope", lang), t("confirm", lang)],
        rows: (mcp as J).tools.map((x: J) => [`[${code(x.name)}](#${x.name})`, oneLine(x.title), code(x.scope), x.confirmation === "user" ? t("yes", lang) : ""]),
      },
    ],
  };
  return [
    overview,
    ...(mcp as J).tools.map((x: J): Section => {
      const params = schemaRows(x.inputSchema, lang, 3);
      const ex = (["request", "response"] as const)
        .map((kind) => ({ kind, f: `mcp/${x.name}.${kind}.json` }))
        .filter(({ f }) => exampleText(f) !== null)
        .map(({ kind, f }) => ({ lang: "json", text: exampleText(f)!, title: `${t(kind, lang)} · ${f}` }));
      return {
        id: x.name,
        level: 3,
        title: x.name,
        text: [
          `**${oneLine(x.title)}** · ${t("scope", lang)}: ${code(x.scope)} · ${t("rate", lang)}: ${code(x.rateGroup)}${x.confirmation === "user" ? ` · ${t("confirm", lang)}` : ""}`,
          "",
          String(x.description ?? "").trim(),
        ].join("\n"),
        tables: params.length ? [{ headers: [t("params", lang), t("type", lang), t("required", lang), t("default", lang), t("rules", lang), t("description", lang)], rows: params }] : [],
        code: ex,
      };
    }),
  ];
}

export function mcpResourceSections(lang: Lang): Section[] {
  const m = mcp as J;
  return [
    {
      id: "resources",
      title: "Resources",
      tables: [{ headers: ["URI", t("name", lang), t("description", lang), "MIME"], rows: m.resources.map((r: J) => [code(r.uri), oneLine(r.title ?? r.name), oneLine(r.description), code(r.mimeType)]) }],
    },
    {
      id: "resource-templates",
      title: "Resource templates",
      tables: [{ headers: ["URI template", t("name", lang), t("description", lang), "MIME"], rows: m.resourceTemplates.map((r: J) => [code(r.uriTemplate), oneLine(r.title ?? r.name), oneLine(r.description), code(r.mimeType)]) }],
    },
    {
      id: "skills",
      title: "Skills (skills/list, skills/get)",
      tables: [
        {
          headers: ["URI", t("description", lang), "Files (sha256, bytes)"],
          rows: m.skills.map((s: J) => [code(s.uri), oneLine(s.frontmatter?.description), s.resources.map((r: J) => `${code(r.uri.split("/").slice(3).join("/"))} ${r.size}`).join("<br>")]),
        },
      ],
    },
    {
      id: "prompts",
      title: "Prompts",
      tables: [{ headers: [t("name", lang), t("description", lang), t("params", lang)], rows: m.prompts.map((p: J) => [code(p.name), oneLine(p.description), p.arguments.map((a: J) => `${code(a.name)}${a.required ? "*" : ""}`).join(", ")]) }],
    },
    {
      id: "instructions",
      title: "Server instructions",
      tables: [],
      code: [{ lang: "text", text: m.instructions }],
    },
  ];
}

// ── OAuth ──
export function oauthSections(lang: Lang): Section[] {
  const o = oauth as J;
  const as = o.authorizationServer;
  const tok = o.tokens;
  const hours = (s: number) => (s >= 86400 ? `${s / 86400} ${lang === "zh" ? "天" : lang === "ja" ? "日" : "days"}` : s >= 3600 ? `${s / 3600} h` : `${s / 60} min`);
  return [
    {
      id: "endpoints",
      title: t("endpoint", lang),
      text: o.note,
      tables: [
        {
          headers: [t("key", lang), "URL"],
          rows: [
            ["Protected resource metadata (RFC 9728)", code(o.protectedResourceMetadataUrl)],
            ["Authorization server metadata (RFC 8414)", code(o.authorizationServerMetadataUrl)],
            ["MCP endpoint", code(o.protectedResource.resource)],
            ["authorization_endpoint", code(as.authorization_endpoint)],
            ["token_endpoint", code(as.token_endpoint)],
            ["registration_endpoint", code(as.registration_endpoint)],
            ["revocation_endpoint", code(as.revocation_endpoint)],
          ],
        },
        {
          headers: [t("key", lang), t("value", lang)],
          rows: [
            ["grant_types_supported", as.grant_types_supported.map(code).join(", ")],
            ["code_challenge_methods_supported", as.code_challenge_methods_supported.map(code).join(", ")],
            ["token_endpoint_auth_methods_supported", as.token_endpoint_auth_methods_supported.map(code).join(", ")],
            ["client_id_metadata_document_supported", code(as.client_id_metadata_document_supported)],
          ],
        },
      ],
    },
    {
      id: "scopes",
      title: t("scope", lang),
      tables: [{ headers: ["scope", t("name", lang), t("description", lang)], rows: o.scopes.map((s: J) => [code(s.scope), s.name[lang], s.description[lang]]) }],
    },
    {
      id: "tokens",
      title: "Tokens",
      tables: [
        {
          headers: [t("key", lang), t("value", lang)],
          rows: [
            ["Access token", `${code(tok.accessTokenPrefix + "…")} · ${hours(tok.accessTtlSeconds)}`],
            ["Refresh token", `${code(tok.refreshTokenPrefix + "…")} · ${hours(tok.refreshTtlSeconds)}`],
            ["Authorization (grant)", hours(tok.grantTtlSeconds)],
            ["Authorization code", hours(tok.authorizationCodeTtlSeconds)],
            ["Token endpoint", `${o.rateLimits.tokenPerIpPerMinute} / min / IP`],
            ["Dynamic client registration", `${o.rateLimits.registrationPerIpPerHour} / h / IP`],
          ],
        },
      ],
      code: [{ lang: "http", text: `HTTP/1.1 403 Forbidden\nWWW-Authenticate: ${o.wwwAuthenticateExample}` }],
    },
  ];
}

// ── REST（OpenAPI） ──
export function restSections(lang: Lang): Section[] {
  const api = openapi as J;
  /** #/components/<种类>/<名字> → 对象（参数、响应、schema 都可能是引用） */
  const deref = (s: J): J => {
    if (!s?.$ref) return s;
    const [, , kind, name] = String(s.$ref).split("/");
    return api.components?.[kind]?.[name] ?? s;
  };
  const out: Section[] = [];
  const ops: J[] = [];
  for (const [path, item] of Object.entries<J>(api.paths ?? {}))
    for (const [method, op] of Object.entries<J>(item ?? {})) if (["get", "post", "put", "patch", "delete"].includes(method)) ops.push({ path, method, op, common: item.parameters ?? [] });
  out.push({ tables: [{ headers: ["", t("endpoint", lang), t("description", lang)], rows: ops.map((o) => [code(o.method.toUpperCase()), `[${code(o.path)}](#${o.op.operationId})`, oneLine(o.op.summary)]) }] });
  for (const o of ops) {
    const params = [...o.common, ...(o.op.parameters ?? [])].map(deref);
    const tables: Table[] = [];
    if (params.length) tables.push({ headers: [t("params", lang), t("in", lang), t("type", lang), t("required", lang), t("description", lang)], rows: params.map((p: J) => [code(p.name), String(p.in ?? ""), code(typeOf(p.schema)), p.required ? t("yes", lang) : "", oneLine(p.description)]) });
    const body = deref(o.op.requestBody?.content?.["application/json"]?.schema);
    if (body?.properties) tables.push(schemaTable(body, lang, 3));
    tables.push({
      headers: [t("status", lang), t("description", lang)],
      rows: Object.entries<J>(o.op.responses ?? {}).map(([st, r]) => [code(st), oneLine(deref(r).description)]),
    });
    const ex = (["request", "response"] as const)
      .map((kind) => ({ kind, f: `rest/${o.op.operationId}.${kind}.json` }))
      .filter(({ f }) => exampleText(f) !== null)
      .map(({ kind, f }) => ({ lang: "json", text: exampleText(f)!, title: `${t(kind, lang)} · ${f}` }));
    out.push({ id: o.op.operationId, level: 3, title: `${o.method.toUpperCase()} ${o.path}`, text: [oneLine(o.op.summary), "", String(o.op.description ?? "").trim()].join("\n"), tables, code: ex });
  }
  return out;
}

// ── 错误码 ──
export function errorTable(lang: Lang, o: { kind?: string } = {}): Table {
  return {
    headers: [t("code", lang), t("status", lang), t("meaning", lang), t("action", lang), t("troubleshoot", lang)],
    rows: (errors as J).errors
      .filter((e: J) => !o.kind || e.kind === o.kind)
      .map((e: J) => [
        `<span id="${e.code}"></span>${code(e.code)}`,
        e.status === null ? "—" : [].concat(e.status).join(", "),
        oneLine(e.meaning[lang]),
        oneLine(e.action[lang]),
        e.troubleshoot ? `[${e.troubleshoot.split("/").pop()}](/${lang}/${e.troubleshoot}/)` : "",
      ]),
  };
}

// ── 限额与套餐 ──
const UNITS: Record<string, Record<Lang, string>> = {
  per_minute: { zh: "次 / 分钟", en: "/ minute", ja: "回 / 分" },
  per_hour: { zh: "次 / 小时", en: "/ hour", ja: "回 / 時間" },
  per_day: { zh: "次 / 天", en: "/ day", ja: "回 / 日" },
  days: { zh: "天", en: "days", ja: "日" },
  chars: { zh: "字", en: "characters", ja: "文字" },
  rows: { zh: "行", en: "rows", ja: "行" },
  count: { zh: "", en: "", ja: "" },
};
export function formatValue(v: number, unit: string, lang: Lang): string {
  if (unit === "bytes") {
    // 代码里有的上限按二进制（20 × 1024 × 1024）写，有的按十进制（2,000,000）写：按它本来的写法显示整数
    if (v % (1024 * 1024) === 0) return `${v / 1024 / 1024} MB`;
    if (v % 1_000_000 === 0) return `${v / 1_000_000} MB`;
    return v >= 1024 * 1024 ? `${+(v / 1024 / 1024).toFixed(1)} MB` : `${+(v / 1024).toFixed(1)} KB`;
  }
  if (unit === "ms") {
    const d = { zh: ["天", "小时", "分钟", "秒"], en: ["days", "hours", "minutes", "seconds"], ja: ["日", "時間", "分", "秒"] }[lang];
    if (v % 86_400_000 === 0) return `${v / 86_400_000} ${d[0]}`;
    if (v % 3_600_000 === 0) return `${v / 3_600_000} ${d[1]}`;
    if (v % 60_000 === 0) return `${v / 60_000} ${d[2]}`;
    return `${v / 1000} ${d[3]}`;
  }
  const n = v.toLocaleString("en-US");
  const u = UNITS[unit]?.[lang] ?? "";
  return u ? `${n} ${u}` : n;
}
export function limitTable(lang: Lang, o: { group?: string } = {}): Table {
  return {
    headers: [t("name", lang), t("value", lang), t("adjustable", lang)],
    rows: (limits as J).limits
      .filter((l: J) => !o.group || l.group === o.group)
      .map((l: J) => [`<span id="${l.id}"></span>${oneLine(l.name[lang])}`, formatValue(l.value, l.unit, lang), l.adjustable ? t("yes", lang) : ""]),
  };
}
export function planTable(lang: Lang): Table {
  const p = plans as J;
  const val = (f: J, v: unknown) => {
    if (v === null) return t("unlimited", lang);
    if (f.kind === "bool") return v ? "✓" : "—";
    if (f.kind === "bytes") return formatValue(v as number, "bytes", lang);
    if (f.kind === "tiers") return (v as string[]).join(", ");
    return (v as number).toLocaleString("en-US");
  };
  return {
    headers: [t("feature", lang), ...p.plans.map((x: J) => x.name[lang])],
    rows: [
      ["USD / month", ...p.plans.map((x: J) => (x.price?.month ? `$${x.price.month / 100}` : x.contactSales ? "—" : "$0"))],
      ...p.fields.map((f: J) => [f.name[lang], ...p.plans.map((x: J) => val(f, x.entitlements[f.key]))]),
    ],
  };
}

// ── 格式（JSON Schema） ──
export const SCHEMAS: Record<string, { schema: J; json: string }> = {
  ontology: { schema: ontologySchema, json: "/agent/ontology.schema.json" },
  "app-manifest": { schema: appManifestSchema, json: "/agent/app-manifest.schema.json" },
  integration: { schema: integrationSchema, json: "/agent/integration.schema.json" },
  cards: { schema: cardsSchema, json: "/agent/cards.schema.json" },
};
export function schemaSections(name: string, lang: Lang): Section[] {
  if (name === "skill-format") return skillFormatSections(lang);
  const s = SCHEMAS[name];
  if (!s) throw new Error(`没有这个 schema：${name}`);
  const out: Section[] = [{ tables: [schemaTable(name === "ontology" ? s.schema : s.schema, lang, name === "ontology" ? 3 : 4)] }];
  if (name === "ontology") out.push({ id: "definition", title: "definition", level: 3, tables: [schemaTable(s.schema.properties.definition, lang, 3)] });
  if (name === "cards")
    for (const [k, v] of Object.entries<J>(s.schema["x-kumi-card-data"] ?? {})) out.push({ id: `card-${k}`, title: `type: ${k}`, level: 3, tables: [schemaTable(v, lang, 3)] });
  if (name === "app-manifest") {
    const sc = s.schema["x-kumi-scopes"];
    out.push({ id: "permissions", title: "permissions", level: 3, tables: [{ headers: ["scope"], rows: [...sc.fixed, ...sc.patterns].map((x: string) => [code(x)]) }] });
  }
  return out;
}
function skillFormatSections(lang: Lang): Section[] {
  const f = skillFormat as J;
  return [
    { id: "frontmatter", title: "SKILL.md frontmatter", tables: [{ headers: [t("field", lang), t("required", lang), t("rules", lang)], rows: f.frontmatter.map((x: J) => [code(x.field), x.required ? t("yes", lang) : "", oneLine(x.rule)]) }] },
    {
      id: "package",
      title: lang === "zh" ? "文件与大小" : lang === "ja" ? "ファイルとサイズ" : "Files and sizes",
      tables: [
        {
          headers: [t("key", lang), t("value", lang)],
          rows: [
            ["Upload", f.upload.formats.map(code).join(", ")],
            ["Upload size", formatValue(f.upload.maxBytes, "bytes", lang)],
            ["Files in a ZIP", String(f.upload.zipMaxFiles)],
            ["Unpacked file", formatValue(f.upload.unpackedFileMaxBytes, "bytes", lang)],
            ["Unpacked package", formatValue(f.upload.unpackedTotalMaxBytes, "bytes", lang)],
            ["SKILL.md", `${formatValue(f.upload.skillMdMaxBytes, "bytes", lang)} · ${code(f.upload.skillMdTooLongError)}`],
            ["Scripts", `${code(f.scripts.dir)} · ${code(f.scripts.extensions)}`],
            ["Spec folders", f.scripts.specDirs.map(code).join(", ")],
            ["Reserved skill names", f.reservedNames.map(code).join(", ")],
          ],
        },
      ],
    },
    {
      id: "metadata-env",
      title: "metadata.env",
      tables: [
        {
          headers: [t("key", lang), t("value", lang)],
          rows: [
            ["Name pattern", code(f.env.namePattern)],
            ["Variables per skill", String(f.env.maxVars)],
            ["Name length", String(f.env.maxNameLength)],
            ["Value length", String(f.env.maxValueLength)],
            ["Reserved names", f.env.reservedNames.map(code).join(", ")],
            ["Reserved prefixes", f.env.reservedPrefixes.map(code).join(", ")],
          ],
        },
      ],
    },
  ];
}

// ── 公开的机器可读文件（/agent/*.json） ──
export const AGENT_FILES: Record<string, unknown> = {
  "mcp.json": mcp,
  "oauth.json": oauth,
  "openapi.json": openapi,
  "errors.json": errors,
  "limits.json": limits,
  "plans.json": plans,
  "skill-format.json": skillFormat,
  "ontology.schema.json": ontologySchema,
  "app-manifest.schema.json": appManifestSchema,
  "integration.schema.json": integrationSchema,
  "cards.schema.json": cardsSchema,
};

// ── 渲染成 Markdown（.md 端点、llms-full / llms-dev） ──
export function tableMd(tb: Table): string {
  if (!tb.rows.length) return "";
  const esc = (s: string) => String(s ?? "").replace(/<span id="[^"]*"><\/span>/g, "").replace(/\n/g, " ");
  return [`| ${tb.headers.join(" | ")} |`, `| ${tb.headers.map(() => "---").join(" | ")} |`, ...tb.rows.map((r) => `| ${r.map(esc).join(" | ")} |`)].join("\n");
}
export function sectionsMd(secs: Section[]): string {
  return secs
    .map((s) =>
      [
        s.title ? `${"#".repeat(s.level ?? 2)} ${s.title}${s.id ? ` {#${s.id}}` : ""}` : "",
        s.text ?? "",
        ...s.tables.map(tableMd),
        ...(s.code ?? []).map((c) => (c.title ? `${c.title}:\n\n` : "") + "```" + c.lang + "\n" + c.text.trim() + "\n```"),
      ]
        .filter(Boolean)
        .join("\n\n"),
    )
    .join("\n\n");
}
