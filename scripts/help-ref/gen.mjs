// 帮助站参考生成器（帮助站第二版蓝图 §5.1、§5.2）：import server/、shared/ 的真实代码，往 help/src/generated/*.json 写参考数据。
// 帮助站是独立项目、不能反向依赖主项目，所以生成脚本放在这里、只往 help/ 写文件；生成物提交进仓库，帮助站构建时直接读。
//
// 用法（仓库根）：
//   npm run gen:help-ref            重新生成并写入
//   npm run gen:help-ref -- --check 重新生成并比对，不一致退出 1，不写文件（tests/help-reference.test.ts 调它）
//
// 产物：mcp.json（工具 / 资源 / 资源模板 / prompts / 技能 / scope）、oauth.json、openapi.json（help/api/openapi.yaml 转换并校验）、
// errors.json（help/api/errors-catalog.yaml + 静态扫描）、limits.json（help/api/limits-catalog.yaml 列出的源码常量的真实值）、
// plans.json、skill-format.json、ontology / app-manifest / integration / cards 的 JSON Schema（zod → JSON Schema，见 schemas.mjs）、
// coverage.json（help/coverage.yaml 的 JSON 版，帮助站的覆盖检查读它）。
//
// 运行环境：不读 .env；DATA_DIR 指到 /tmp 下新建的临时目录、结束删除；清掉会改变默认值的环境变量，保证结果只随代码变。
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import { ROOT, scanErrorCodes } from "./scan-errors.mjs";

const check = process.argv.includes("--check");
const OUT = join(ROOT, "help/src/generated");
const API = join(ROOT, "help/api");
const BASE = "https://kumi.example.com";
const LANGS = ["zh", "en", "ja"];

const readYaml = (p) => {
  if (!existsSync(p)) throw new Error(`缺少 ${p.replace(ROOT, "")}`);
  return parseYaml(readFileSync(p, "utf8"));
};

// ── 运行环境 ──
const limitsCatalog = readYaml(join(API, "limits-catalog.yaml"));
for (const k of ["DATABASE_URL", "KUMI_PUBLIC_URL", "KUMI_HELP_URL", ...limitsCatalog.map((l) => l.env).filter(Boolean)]) delete process.env[k];
const dataDir = mkdtempSync(join(tmpdir(), "kumi-help-ref-"));
process.env.DATA_DIR = dataDir;

const problems = [];
const files = {};
try {
  const { translate } = await import("../../shared/i18n/index.ts");
  const tr = (s, params) => Object.fromEntries(LANGS.map((l) => [l, translate(l, s, params)]));

  // ── MCP ──
  const server = await import("../../server/mcp-server/server.ts");
  const { listResources, listTemplates } = await import("../../server/mcp-server/resources.ts");
  const { PROMPTS } = await import("../../server/mcp-server/prompts.ts");
  const { skillEntries, SKILLS_EXTENSION } = await import("../../server/mcp-server/skills.ts");
  const { CONFIRM_RESOURCE } = await import("../../server/mcp-server/confirm.ts");
  const { UI_EXTENSION } = await import("../../server/mcp-server/hosts.ts");
  const oauthCommon = await import("../../server/oauth-server/common.ts");
  const scopeText = {
    "kumi:read": ["查数和看背景（只读）", "查业务对象、按 Kumi 的口径算指标、看背景信息，不会改动任何内容。"],
    "kumi:run": ["让 Kumi 助手替你做事", "会用你的积分；Kumi 运行里要改东西时仍会问你。"],
    "kumi:write": ["提交写操作", "建自动化、改预算这类事，每次都要你在卡片或 Kumi 里确认后才执行。"],
  };
  const scopes = oauthCommon.SCOPES.map((s) => ({ scope: s, name: tr(scopeText[s][0]), description: tr(scopeText[s][1]) }));
  const publicTools = server.ALL_TOOLS.filter((t) => !t.appOnly);
  files["mcp.json"] = {
    server: server.SERVER_INFO,
    endpoint: "/mcp",
    protocolVersions: server.PROTOCOL_VERSIONS,
    extensions: [SKILLS_EXTENSION, UI_EXTENSION],
    instructions: server.INSTRUCTIONS,
    scopes,
    tools: publicTools.map((t) => ({
      name: t.name,
      title: t.title,
      description: t.description,
      scope: t.scope,
      rateGroup: t.data ? "data" : t.scope === "kumi:write" ? "writes" : t.name === "ask_kumi" ? "runs" : "requests",
      confirmation: t.scope === "kumi:write" && !t.annotations.readOnlyHint ? "user" : "none",
      annotations: t.annotations,
      inputSchema: t.inputSchema,
      ...(t.outputSchema ? { outputSchema: t.outputSchema } : {}),
      ...(t.scope === "kumi:write" ? { ui: { resourceUri: CONFIRM_RESOURCE, when: "client supports MCP Apps" } } : {}),
    })),
    resources: listResources({ ui: true }),
    resourceTemplates: listTemplates(),
    prompts: PROMPTS.map((p) => ({ name: p.name, title: p.title, description: p.description, arguments: p.arguments })),
    skills: skillEntries(),
  };

  // ── OAuth ──
  const meta = await import("../../server/oauth-server/metadata.ts");
  const { TOKEN_RATE_PER_MINUTE } = await import("../../server/oauth-server/token.ts");
  const { REGISTER_RATE_PER_HOUR } = await import("../../server/oauth-server/clients.ts");
  files["oauth.json"] = {
    note: `Addresses use ${BASE} as a placeholder for your Kumi address.`,
    protectedResourceMetadataUrl: meta.resourceMetadataUrl(BASE),
    protectedResource: meta.protectedResourceMetadata(BASE),
    authorizationServerMetadataUrl: `${BASE}/.well-known/oauth-authorization-server`,
    authorizationServer: meta.authorizationServerMetadata(BASE),
    wwwAuthenticateExample: meta.bearerChallenge(BASE, { scope: "kumi:read kumi:write", error: "insufficient_scope" }),
    scopes,
    tokens: {
      accessTokenPrefix: oauthCommon.ACCESS_PREFIX,
      refreshTokenPrefix: oauthCommon.REFRESH_PREFIX,
      accessTtlSeconds: oauthCommon.ACCESS_TTL_MS / 1000,
      refreshTtlSeconds: oauthCommon.REFRESH_TTL_MS / 1000,
      grantTtlSeconds: oauthCommon.GRANT_TTL_MS / 1000,
      authorizationCodeTtlSeconds: oauthCommon.CODE_TTL_MS / 1000,
      authorizationRequestTtlSeconds: oauthCommon.REQUEST_TTL_MS / 1000,
    },
    rateLimits: { tokenPerIpPerMinute: TOKEN_RATE_PER_MINUTE, registrationPerIpPerHour: REGISTER_RATE_PER_HOUR },
  };

  // ── OpenAPI（手写 yaml → JSON，校验结构） ──
  const openapi = readYaml(join(API, "openapi.yaml"));
  if (!/^3\.1\./.test(String(openapi?.openapi))) problems.push("help/api/openapi.yaml：openapi 要是 3.1.x");
  const opIds = new Set();
  for (const [path, item] of Object.entries(openapi?.paths ?? {}))
    for (const [method, op] of Object.entries(item ?? {})) {
      if (!["get", "post", "put", "patch", "delete"].includes(method)) continue;
      if (!op.operationId) problems.push(`openapi.yaml：${method.toUpperCase()} ${path} 没有 operationId`);
      else if (opIds.has(op.operationId)) problems.push(`openapi.yaml：operationId ${op.operationId} 重复`);
      opIds.add(op.operationId);
      if (!op.responses || !Object.keys(op.responses).length) problems.push(`openapi.yaml：${op.operationId} 没有 responses`);
    }
  files["openapi.json"] = openapi;

  // ── 错误码（catalog + 扫描，双向对照） ──
  const catalog = readYaml(join(API, "errors-catalog.yaml")) ?? [];
  const ignore = readYaml(join(API, "errors-ignore.yaml")) ?? [];
  files["errors.json"] = { errors: errorsJson(catalog, ignore, problems) };

  // ── 限额（源码常量的真实值） ──
  const limits = [];
  for (const l of limitsCatalog) {
    let mod;
    try {
      mod = await import(join(ROOT, l.module));
    } catch (e) {
      problems.push(`limits-catalog：${l.id} 的模块 ${l.module} 读不到（${e.message}）`);
      continue;
    }
    if (!(l.export in mod)) {
      problems.push(`limits-catalog：${l.module} 没有导出 ${l.export}（${l.id}）`);
      continue;
    }
    let v = mod[l.export];
    if (typeof v === "function" && l.call_env) v = v(process.env);
    if (l.path) v = v?.[l.path];
    if (typeof v === "function") v = v();
    if (typeof v !== "number" || !Number.isFinite(v)) {
      problems.push(`limits-catalog：${l.id} 取到的不是数字（${l.module} ${l.export}${l.path ? "." + l.path : ""}）`);
      continue;
    }
    for (const lang of LANGS) if (!l.name?.[lang]) problems.push(`limits-catalog：${l.id} 缺 ${lang} 名称`);
    limits.push({ id: l.id, group: l.group, capability: l.capability, name: l.name, value: v, unit: l.unit, adjustable: !!l.env, ...(l.env ? { env: l.env } : {}), source: `${l.module}#${l.export}${l.path ? "." + l.path : ""}` });
  }
  files["limits.json"] = { limits };

  // ── 套餐权益（对外套餐） ──
  const { planDef, PLAN_LABEL, CREDIT_PACKS } = await import("../../shared/billing/plans.ts");
  const { ENTITLEMENT_FIELDS } = await import("../../shared/billing/entitlements.ts");
  files["plans.json"] = {
    currency: "USD",
    note: "Prices in cents. null = unlimited.",
    fields: ENTITLEMENT_FIELDS.map((f) => ({ key: f.key, kind: f.kind, name: tr(f.label) })),
    plans: ["free", "starter", "pro", "enterprise"].map((id) => {
      const p = planDef(id);
      const usd = p.prices.USD;
      return {
        id,
        name: tr(PLAN_LABEL[id]),
        selfServe: !!usd,
        contactSales: !!p.contactSales,
        ...(usd ? { price: { month: usd.month?.base ?? null, year: usd.year?.base ?? null, extraEditorSeatPerMonth: usd.month?.extraSeat ?? null } } : {}),
        ...(p.trialCredits ? { trialCredits: p.trialCredits } : {}),
        entitlements: p.entitlements,
      };
    }),
    creditPacks: CREDIT_PACKS.map((c) => ({ id: c.id, credits: c.credits, price: c.prices.USD ?? null, validDays: c.validDays })),
  };

  // ── 技能包格式 ──
  const sk = await import("../../server/skills.ts");
  const env = await import("../../shared/skill-env.ts");
  const scripts = await import("../../shared/skill-scripts.ts");
  // SKILL.md 过长的报错照抄服务端原文：原文改了这里要跟着改
  const SKILL_MD_TOO_LONG = "SKILL.md 正文过长，请将参考资料拆分到 references/";
  if (!readFileSync(join(ROOT, "server/skills.ts"), "utf8").includes(`"${SKILL_MD_TOO_LONG}"`)) problems.push("skill-format：server/skills.ts 里找不到「SKILL.md 正文过长」的报错原文，改 gen.mjs 里的 SKILL_MD_TOO_LONG");
  files["skill-format.json"] = {
    file: "SKILL.md",
    upload: { formats: [".md", ".zip"], maxBytes: sk.SKILL_UPLOAD_MAX_BYTES, zipMaxFiles: sk.SKILL_ZIP_MAX_FILES, unpackedFileMaxBytes: sk.SKILL_FILE_MAX_BYTES, unpackedTotalMaxBytes: sk.SKILL_TOTAL_MAX_BYTES, skillMdMaxBytes: sk.SKILL_MD_MAX_BYTES, skillMdTooLongError: SKILL_MD_TOO_LONG },
    frontmatter: [
      { field: "name", required: true, rule: `${sk.SKILL_NAME_PATTERN.source}, at most ${sk.SKILL_NAME_MAX} characters`, pattern: sk.SKILL_NAME_PATTERN.source, maxLength: sk.SKILL_NAME_MAX },
      { field: "description", required: true, rule: `1–${sk.SKILL_DESCRIPTION_MAX} characters`, maxLength: sk.SKILL_DESCRIPTION_MAX },
      { field: "compatibility", required: false, rule: `string, at most ${sk.SKILL_COMPATIBILITY_MAX} characters`, maxLength: sk.SKILL_COMPATIBILITY_MAX },
      { field: "allowed-tools", required: false, rule: "string" },
      { field: "metadata", required: false, rule: "object whose values are all strings" },
      { field: "metadata.env", required: false, rule: "one string; variable names separated by commas or spaces" },
    ],
    body: "Required: the Markdown after the frontmatter must not be empty.",
    reservedNames: [...sk.RESERVED_SKILL_NAMES].sort(),
    env: {
      key: "metadata.env",
      namePattern: env.SKILL_ENV_NAME.source,
      maxVars: env.SKILL_ENV_MAX_VARS,
      maxNameLength: env.SKILL_ENV_MAX_NAME,
      maxValueLength: env.SKILL_ENV_MAX_VALUE,
      reservedNames: [...env.RESERVED_ENV_NAMES].sort(),
      reservedPrefixes: [...env.RESERVED_ENV_PREFIXES],
    },
    scripts: { dir: "scripts/", extensions: scripts.SCRIPT_EXT.source, specDirs: [...scripts.SPEC_DIRS] },
  };

  // ── zod → JSON Schema（子进程：zod 解析成 zod/v4 再 toJSONSchema） ──
  const schemas = JSON.parse(
    execFileSync(process.execPath, ["--import", join(ROOT, "scripts/help-ref/zod-v4-hook.mjs"), "--import", "tsx", join(ROOT, "scripts/help-ref/schemas.mjs")], {
      cwd: ROOT,
      env: process.env,
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    }).toString("utf8"),
  );
  files["ontology.schema.json"] = schemas.ontology;
  files["app-manifest.schema.json"] = schemas.appManifest;
  files["integration.schema.json"] = schemas.integration;
  files["cards.schema.json"] = schemas.cards;

  // ── 覆盖矩阵 ──
  files["coverage.json"] = coverageJson(readYaml(join(ROOT, "help/coverage.yaml")), problems);
} finally {
  rmSync(dataDir, { recursive: true, force: true });
}

/** errors-catalog + errors-ignore 对照扫描结果 */
function errorsJson(catalog, ignore, problems) {
  const scanned = scanErrorCodes();
  const seen = new Map();
  const TS = new Set(["troubleshoot/answers", "troubleshoot/connections", "troubleshoot/confirm-runs", "troubleshoot/automations", "troubleshoot/apps-skills", "troubleshoot/plans-limits", "troubleshoot/access", null]);
  for (const [list, where] of [
    [catalog, "errors-catalog.yaml"],
    [ignore, "errors-ignore.yaml"],
  ]) {
    for (const e of list) {
      if (seen.has(e.code)) problems.push(`错误码 ${e.code} 在 ${seen.get(e.code)} 和 ${where} 里重复出现`);
      seen.set(e.code, where);
      if (!scanned.has(e.code)) problems.push(`${where} 里的错误码 ${e.code} 在代码里已经找不到了：删掉这一条`);
    }
  }
  for (const [code, s] of scanned)
    if (!seen.has(code)) problems.push(`代码里的错误码 ${code}（${[...s.files].join("、")}）不在 help/api/errors-catalog.yaml 或 errors-ignore.yaml 里：对外的写进 catalog（三语含义与处理办法），内部的写进 ignore`);
  for (const e of catalog) {
    if (!TS.has(e.troubleshoot ?? null)) problems.push(`errors-catalog：${e.code} 的 troubleshoot「${e.troubleshoot}」不是排查页`);
    for (const lang of LANGS) if (!e.meaning?.[lang] || !e.action?.[lang]) problems.push(`errors-catalog：${e.code} 缺 ${lang} 的 meaning / action`);
  }
  return [...catalog]
    .sort((a, b) => (a.code < b.code ? -1 : 1))
    .map((e) => ({
      code: e.code,
      kind: e.kind ?? "api",
      status: e.status ?? null,
      source: [].concat(e.source ?? []),
      troubleshoot: e.troubleshoot ?? null,
      meaning: e.meaning,
      action: e.action,
      foundIn: [...(scanned.get(e.code)?.files ?? [])].sort(),
    }));
}

/** help/coverage.yaml → coverage.json（结构校验在这里，页面与 frontmatter 的校验在帮助站 scripts/check-coverage.mjs） */
function coverageJson(cov, problems) {
  const ids = new Set();
  for (const c of cov?.capabilities ?? []) {
    if (!/^[A-Z]\d\d$/.test(c.id)) problems.push(`coverage.yaml：能力 ID「${c.id}」格式不对`);
    if (ids.has(c.id)) problems.push(`coverage.yaml：能力 ID ${c.id} 重复`);
    ids.add(c.id);
  }
  for (const [list, map] of Object.entries(cov?.sources ?? {}))
    for (const [item, id] of Object.entries(map ?? {})) if (!ids.has(id)) problems.push(`coverage.yaml：sources.${list}.${item} 指向不存在的能力 ${id}`);
  return cov;
}

// ── 写入或比对 ──
if (problems.length) {
  console.error(`帮助站参考生成失败（${problems.length} 处）：\n  ${problems.join("\n  ")}`);
  process.exit(1);
}
const stale = [];
if (!check) mkdirSync(OUT, { recursive: true });
for (const [name, value] of Object.entries(files)) {
  const text = JSON.stringify(value, null, 2) + "\n";
  const p = join(OUT, name);
  if (check) {
    if (!existsSync(p) || readFileSync(p, "utf8") !== text) stale.push(name);
  } else writeFileSync(p, text);
}
if (check) {
  if (stale.length) {
    console.error(`help/src/generated/ 不是最新的（${stale.join("、")}）：改了接口、工具、限额或 schema 后要跑 npm run gen:help-ref，并更新 help/api/*.yaml`);
    process.exit(1);
  }
  console.log(`帮助站参考是最新的（${Object.keys(files).length} 个文件）`);
} else console.log(`已写入 help/src/generated/（${Object.keys(files).join("、")}）`);
process.exit(0);
