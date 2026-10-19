/**
 * 没有模板的场景，由搭建模式从零搭建本体（计划 M2-11）：
 * - propose_type_from_data：一份上传的表格、资产库里的表格，或某个集成读动作（含非标准动作）的样本 → 新类型的变更集草案
 *   （属性、类型、主键候选、个人信息、业务说明初稿、关系的覆盖率，每个判断带依据）。不写定义：changes 原样交给 save_ontology（要确认）。
 *   打分全在 shared/ontology/build/grow-type.ts（复用 M2-3 的画像、映射检查、覆盖率）。
 *   - 文件：记进草稿构建记录 build.scratch.imports（文件引用 + 列 → 属性的对应），类型发布后 get_ontology 列出「待导入」，
 *     用原来的文件直接导入，用户不用重新上传；
 *   - 集成动作：用运行者的凭据取一页样本，按 JSON Pointer 给 map，按响应字段与动作参数给分页建议，并给出映射后的值（打码）验证映射。
 * - 只写草稿的构建记录（build / profiles），不进定义哈希，不用确认（和 sample_source 一样）。
 */
import { type KumiTool, type ChordContext } from "../engine/agent-types.ts";
import { agentCfgOf } from "../engine/agent-cfg.ts";
import { Type, type Static } from "typebox";
import { IsNull } from "typeorm";
import { ApiError, fail, resource, type Context } from "../store";
import { interpolate, type Locale, type Params } from "../../shared/i18n/index.ts";
import type { AgentConfig } from "../../shared/types.ts";
import { ONTO_NAME, type ObjectTypeDef, type OntologyDef } from "../../shared/ontology/types.ts";
import { proposedTypesOf } from "../../shared/ontology/structure-check.ts";
import { growType, linkTargetFromTable, suggestPaging, type LinkTarget } from "../../shared/ontology/build/grow-type.ts";
import { noteText, profileTable, storedProfile, type BuildNote } from "../../shared/ontology/build/profile.ts";
import { unmarkedPiiColumns } from "../../shared/ontology/build/column-map.ts";
import { COLUMN_ROLES, DECLARED_PII_LEVELS, PERIOD_GRAINS, TYPE_KINDS } from "../../shared/declared/types.ts";
import { refuseDeclared } from "../../shared/declared/index.ts";
import { columnDeclErrors, totalRowErrors, type ColumnRules } from "../../shared/ontology/build/column-decl.ts";
import { columnDecimal } from "../../shared/ontology/build/values.ts";
import { regionOfTimezone } from "../../shared/pii-formats.ts";
import { tablePii } from "./pii-columns.ts";
import type { Cell } from "../../shared/ontology/build/values.ts";
import type { ImportFileRef } from "../../shared/ontology/import.ts";
import { repo } from "../db/data-source.ts";
import { OntoObjects } from "../db/entities.ts";
import { runOf } from "../engine/run-context";
import { coreRow, getOntology, ontologyData, publishedOf } from "./defs.ts";
import { coreTwinOf } from "../../shared/ontology/scope.ts";
import { readImportFile } from "./import.ts";
import { sampleSource } from "./build/sample.ts";
import { writeBuildMeta } from "./builder-tools.ts";
import { sessionScenario } from "./build/session-build.ts";
import { otherBusinessTypes } from "./build/links.ts";
import type { OntologyToolKit } from "./tools.ts";
import type { ToolContext } from "../engine/tools.ts";

export const ONTOLOGY_SCRATCH_TOOLS = ["propose_type_from_data"] as const;
export const ONTOLOGY_SCRATCH_LABELS: Record<(typeof ONTOLOGY_SCRATCH_TOOLS)[number], string> = { propose_type_from_data: "从数据长出类型" };

const asUser = (ctx: Context): Context => ({ ...ctx, trusted: false });
const zh = (message: string, params?: Params) => interpolate(message, params);
const localeOf = (t: ToolContext): Locale => runOf(t.runId)?.locale ?? "zh";
const isBuilder = (cfg: AgentConfig) => cfg.ontologyCreator === true;
const fileRefOf = (id: string): ImportFileRef => (/^up_[a-f0-9]{20}$/.test(id) ? { kind: "attachment", id } : { kind: "asset", id });

// ---------------------------------------------------------------- 构建记录：从文件长出的类型，发布后待导入

export type ScratchImport = { type: string; title: string; file: string; fileName: string; sheet?: string; mapping: Record<string, string | null>; columnRules?: ColumnRules; at: number; sessionId?: string; importedAt?: number };

export function scratchImportsOf(build: unknown): ScratchImport[] {
  const list = (build as { scratch?: { imports?: unknown } } | undefined)?.scratch?.imports;
  return Array.isArray(list) ? (list as ScratchImport[]).filter((x) => x && typeof x.type === "string" && typeof x.file === "string") : [];
}

/** 已经发布、还没导入的「从文件长出的类型」：给 import_objects 的参数（原来的文件，不用重新上传） */
export async function pendingImportsOf(ontologyId: string, build: unknown): Promise<{ type: string; title: string; fileName: string; importArgs: { file: string; type: string; mapping: Record<string, string | null>; sheet?: string; columnRules?: ColumnRules } }[]> {
  const list = scratchImportsOf(build).filter((x) => !x.importedAt);
  if (!list.length) return [];
  const pub = await publishedOf(ontologyId);
  const published = new Map((pub?.types ?? []).map((t) => [t.name, t]));
  return list
    .filter((x) => published.has(x.type))
    .map((x) => {
      // 发布前后属性可能被改名或删掉：对不上的列不导入
      const names = new Set(published.get(x.type)!.properties.filter((p) => !p.retired).map((p) => p.name));
      const mapping = Object.fromEntries(Object.entries(x.mapping).map(([c, p]) => [c, p && names.has(p) ? p : null]));
      // 声明过的空值 / 是否写法（WP11）：只留还会导入的列
      const rules = Object.fromEntries(Object.entries(x.columnRules ?? {}).filter(([c]) => mapping[c]));
      return { type: x.type, title: x.title, fileName: x.fileName, importArgs: { file: x.file, type: x.type, mapping, ...(x.sheet ? { sheet: x.sheet } : {}), ...(Object.keys(rules).length ? { columnRules: rules } : {}) } };
    });
}

/** 导入完成后标记（搭建模式导入的、对得上的文件）：get_ontology 不再列为待导入 */
export async function markScratchImported(ctx: Context, ontologyId: string, type: string, file: string): Promise<void> {
  const a = await getOntology(asUser(ctx), ontologyId, { need: "edit" }).catch(() => null);
  if (!a) return;
  if (!scratchImportsOf(ontologyData(a).draft?.build).some((x) => x.type === type && x.file === file && !x.importedAt)) return;
  await writeBuildMeta(ctx, ontologyId, (d) => {
    const raw = (d.build as Record<string, unknown> | undefined) ?? {};
    const imports = scratchImportsOf(raw).map((x) => (x.type === type && x.file === file && !x.importedAt ? { ...x, importedAt: Date.now() } : x));
    return { build: { ...raw, scratch: { ...((raw.scratch as Record<string, unknown>) ?? {}), imports } } };
  });
}

/** 草稿里有、还没发布的从文件长出的类型（导入工具用来解释「先发布」） */
export function draftOnlyScratchType(build: unknown, type: string): ScratchImport | undefined {
  return scratchImportsOf(build).find((x) => x.type === type);
}

// ---------------------------------------------------------------- 关系的对方：已有的团队维护类型

/**
 * linkTo 里写的可以是类型名、类型标题，也可以是本会话刚 propose 过的文件（附件 id 或文件名）：都换成类型名。
 */
function linkToTypes(only: string[] | undefined, types: ObjectTypeDef[], pending: ScratchImport[]): string[] | undefined {
  if (!only?.length) return undefined;
  return only.map((x) => types.find((ty) => ty.name === x || ty.name.endsWith(`.${x}`) || ty.title === x)?.name ?? pending.find((p) => p.file === x || p.fileName === x || p.title === x)?.type ?? x);
}

async function linkTargets(t: ToolContext, def: OntologyDef, self: string, build: unknown, onlyRaw?: string[]): Promise<LinkTarget[]> {
  const out: LinkTarget[] = [];
  const pending = scratchImportsOf(build);
  // 草稿里的类型，加上这个对话里刚从文件长出、还没保存进草稿的（先长「一」那边、还没保存就长「多」那边时也能算覆盖率，走查 9 严重 4）
  const proposed = Object.values(proposedTypesOf(build)).filter((x) => !def.types.some((ty) => ty.name === x.name) && pending.some((p) => p.type === x.name));
  const types = [...def.types, ...proposed];
  const only = linkToTypes(onlyRaw, types, pending);
  for (const ty of types) {
    if (ty.name === self || ty.retired || ty.origin !== "native" || ty.primaryKey.length !== 1 || ty.primaryKey[0] === "_auto") continue;
    if (only?.length && !only.includes(ty.name)) continue;
    const key = ty.primaryKey[0];
    const prop = ty.properties.find((p) => p.name === key);
    const base = { type: ty.name, title: ty.title || ty.name, key, keyTitle: prop?.title || key, primaryKey: ty.primaryKey };
    // 1) 已经导入的对象：主键的值
    const rows = await repo(OntoObjects).find({ where: { workspaceId: t.ctx.workspaceId, type: ty.name, deletedAt: IsNull() }, select: { id: true, key: true }, take: 5000 });
    const values: Cell[] = rows.map((r) => {
      try {
        return decodeURIComponent(r.key);
      } catch {
        return r.key;
      }
    });
    // 2) 这个对话里刚从文件长出、还没导入的：读那份文件主键那一列
    const p = pending.find((x) => x.type === ty.name);
    const column = p ? Object.entries(p.mapping).find(([, v]) => v === key)?.[0] : undefined;
    if (p && column) {
      try {
        const f = await readImportFile(asUser(t.ctx), fileRefOf(p.file), { sheet: p.sheet, sessionId: p.sessionId ?? t.sessionId });
        out.push(linkTargetFromTable(f, { ...base, column }));
        continue;
      } catch {
        /* 文件不在了：只用已导入的 */
      }
    }
    if (values.length) out.push({ ...base, values });
  }
  return out;
}

// ---------------------------------------------------------------- 参数

const columnParam = Type.Object({
  column: Type.String({ description: "列名（文件）或字段路径（集成样本，例如 /author/nickname），原样" }),
  name: Type.Optional(Type.String({ description: "属性名：英文小写、下划线，例如 followers" })),
  title: Type.Optional(Type.String({ maxLength: 80, description: "给人看的名字，例如「粉丝数」" })),
  description: Type.Optional(Type.String({ maxLength: 500, description: "业务说明（一句营销人员看得懂的话）" })),
  skip: Type.Optional(Type.Boolean({ description: "这一列不要" })),
  pii: Type.Optional(
    Type.Union(
      DECLARED_PII_LEVELS.map((l) => Type.Literal(l)),
      { description: "这一列是不是个人信息（看列名和值，什么语言都一样判）：contact 能联系到人（电话、邮箱、地址、邮编）/ identity 能认出是谁（姓名、证件号、生日、账号）/ sensitive 健康、宗教、民族、银行卡等 / none 不是。只会往严里算" },
    ),
  ),
  role: Type.Optional(
    Type.Union(
      COLUMN_ROLES.map((r) => Type.Literal(r)),
      { description: "What the column is (judge from header and values, any language): identifier = an order/ID number that distinguishes each row (must be unique, no blanks); title = each row's name; event_time = the date each row happened (orders, posts, visits; not start/end dates); measure = a number to add up; dimension = a category, even if written as numbers." },
    ),
  ),
  periodGrain: Type.Optional(Type.Union(PERIOD_GRAINS.map((g) => Type.Literal(g)), { description: "Set when the column's number covers one period, e.g. 'this week's sales' / '이번 주 발언 수' → week." })),
  currency: Type.Optional(Type.String({ description: "ISO 4217 code for a money column, e.g. KRW, EUR, BRL." })),
  blankTokens: Type.Optional(Type.Array(Type.String(), { maxItems: 20, description: "Exact texts in this column that mean 'no value' (e.g. 없음, k.A., ninguno, không có); each must occur in the column." })),
  boolMap: Type.Optional(Type.Object({ true: Type.Array(Type.String(), { maxItems: 10 }), false: Type.Array(Type.String(), { maxItems: 10 }) }, { description: "For a yes/no column: the exact texts meaning true and false, e.g. {\"true\":[\"Sí\"],\"false\":[\"No\"]}." })),
});
const proposeParams = Type.Object({
  file: Type.Optional(Type.String({ description: "上传的表格：会话附件的 id（up_ 开头），或资产库里表格文件的 id（list_import_files 列出的）" })),
  sheet: Type.Optional(Type.String({ description: "Excel 的工作表名（不传是第一个）" })),
  integration: Type.Optional(Type.String({ description: "集成的 id 或 slug（取样本用；和 file 二选一）" })),
  action: Type.Optional(Type.String({ description: "读动作名（可以是非标准动作，例如 integration-creator 建的 list_notes）" })),
  input: Type.Optional(Type.Record(Type.String(), Type.Unknown(), { description: "动作参数（会原样写进来源绑定；可以用 {{range.from}} 等）" })),
  items: Type.Optional(Type.String({ description: "记录数组的位置（JSON Pointer）；不传自动找" })),
  name: Type.String({ description: "新类型的名字：英文小写、下划线，例如 influencer、collaboration、xhs_note（场景里不用带前缀）" }),
  title: Type.String({ minLength: 1, maxLength: 80, description: "给人看的名字，例如「达人」「合作」" }),
  description: Type.Optional(Type.String({ maxLength: 500, description: "这个类型的业务说明；不传就用初稿，之后改写" })),
  synonyms: Type.Optional(Type.Array(Type.String({ maxLength: 40 }), { maxItems: 10 })),
  columns: Type.Optional(
    Type.Array(columnParam, {
      maxItems: 120,
      description: "改属性名、标题、说明，或跳过某列；不传按初稿。Declare in the first call what you can see from the headers and values: role, periodGrain, currency, blankTokens, boolMap, and an English snake_case name for headers not written in Latin letters. The server checks each declaration against the values and refuses ones that do not fit.",
    }),
  ),
  kind: Type.Optional(Type.Union(TYPE_KINDS.map((k) => Type.Literal(k)), { description: "entity = each row is something that lasts (a store, a customer); event = each row happened at a time (an order, a post). Declare the time column with columns[].role = event_time." })),
  totalRows: Type.Optional(Type.Array(Type.Integer({ minimum: 1 }), { maxItems: 20, description: "1-based data row numbers that are totals/subtotals (header not counted), when the file has them; the server checks their numbers add up." })),
  primaryKey: Type.Optional(Type.Array(Type.String(), { minItems: 1, maxItems: 3, description: "用哪几列区分每一条（列名）；不传按画像选" })),
  linkTo: Type.Optional(Type.Array(Type.String(), { maxItems: 20, description: "只和这些类型找关系：类型名、标题，或这个对话里刚 propose 过的文件（附件 id / 文件名，还没保存进草稿也行）；不传 = 本体里全部团队维护的类型和这个对话刚长出的类型" })),
  allowFewRows: Type.Optional(Type.Boolean({ description: "表格不到 3 行时默认不单独建类型；用户确认要单独建时传 true" })),
  ontology: Type.Optional(Type.String({ description: "本体 id（ontology_…）；不传 = 这个对话建的场景，没有场景就是公共本体。来自集成的类型只能放进公共本体" })),
  intoCore: Type.Optional(Type.Boolean({ description: "公共本体里已经有别的业务时，用户明确说要放进公共本体才传 true；新业务应该先 create_scenario" })),
  separate: Type.Optional(Type.Boolean({ description: "场景里：公共本体已有同一类数据时默认改为引用公共类型；用户明确要在场景里另建一份、和公共本体分开时才传 true" })),
});

// ---------------------------------------------------------------- 编译

export function compileOntologyScratchTools(tc: ToolContext, kit: OntologyToolKit): KumiTool<ToolContext>[] {
  const name = "propose_type_from_data";
  tc.labels.set(name, ONTOLOGY_SCRATCH_LABELS[name]);
  tc.approvalPolicy.set(name, () => false);
  kit.markIdempotent(tc, name, true);
  kit.markReadOnly(tc, name, "remote");
  const tool = {
    name,
    label: ONTOLOGY_SCRATCH_LABELS[name],
    description:
      "没有模板时从数据长出一个新类型：给一份表格（file：用户上传的附件或资产库表格），或一个集成读动作（integration + action，可以是 integration-creator 刚建的非标准动作）。" +
      "返回新类型的变更集草案 changes（属性、属性类型、主键、个人信息标记、业务说明初稿、和已有类型的关系），以及每个判断的依据（properties[].why、primaryKey、kind、links[].coverage）。" +
      "结构按出现频次和非空率定：表格不到 3 行不给 changes（tooFew）；列全有值设必填，≥ 95% 在 why 里建议必填，< 50%（sparse）设可选、不当名字或时间。" +
      "不写入：先用一两句业务话把结果告诉用户（拿不准的用 ask_user 选择题问），需要时带 columns / primaryKey 再调一次，然后把 changes 原样交给 save_ontology。" +
      "文件长出的类型会记下文件：发布后 get_ontology 的 pendingImports 给出导入参数，用原来的文件直接导入，不用让用户重新上传。",
    parameters: proposeParams,
    executionMode: "sequential",
    async execute(_id: string, params: unknown, _u: unknown, t: ToolContext, _inv: unknown, context: ChordContext) {
      await kit.check(t, context);
      const now = (await agentCfgOf(t));
      if (!isBuilder(now)) fail(403, "这个对话已经不在本体搭建里：要接着改本体，先重新进入本体搭建");
      return kit.textResult(await propose(params as Static<typeof proposeParams>, t, context));
    },
  };
  return [tool as never];
}

async function propose(p: Static<typeof proposeParams>, t: ToolContext, context: ChordContext) {
  const locale = localeOf(t);
  const user = asUser(t.ctx);
  if (!p.file && !(p.integration && p.action)) fail(400, "要给一份表格（file），或者一个集成读动作（integration + action）");
  if (p.file && p.integration) fail(400, "file 和 integration 只能给一个：一次从一份数据长出一个类型");
  // 不传 ontology：表格长出的类型放进这个对话建的场景（集成的只能放公共本体）
  const scenario = !p.ontology && p.file ? await sessionScenario(t.ctx, t.sessionId) : null;
  const a = await getOntology(user, p.ontology || scenario?.id || "core", { need: "edit" });
  const data = ontologyData(a);
  const draft = data.draft;
  if (data.layer === "scenario" && p.integration) fail(400, "来自集成的类型只能放进公共本体：不传 ontology（公共本体），场景里再引用它");
  const local = p.name.includes(".") ? p.name.slice(p.name.indexOf(".") + 1) : p.name;
  if (!ONTO_NAME.test(local)) fail(400, "类型名「{name}」不合规：英文小写字母开头，只含小写字母、数字和下划线，最多 40 个字", { name: p.name });
  const typeName = data.layer === "scenario" ? `${data.slug}.${local}` : local;
  const targets = await linkTargets(t, draft, typeName, draft.build, p.linkTo);
  const common = { name: typeName, title: p.title.trim(), description: p.description, synonyms: p.synonyms, columns: p.columns, primaryKey: p.primaryKey, linkTargets: targets, currency: data.settings?.currency, locale, base: draft, ...(p.allowFewRows ? { allowFewRows: true } : {}) };
  const say = (n: BuildNote) => noteText(n, locale);

  if (p.file) {
    let f;
    try {
      f = await readImportFile(user, fileRefOf(p.file), { sheet: p.sheet, sessionId: t.sessionId });
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) fail(404, "找不到文件「{file}」：用 list_import_files 看看本会话的附件和资产库里的表格", { file: p.file });
      throw e;
    }
    // 列的声明（WP11）：先按值核对（列在表里、角色 / 周期 / 币种在枚举里、编号唯一、时间读得成日期、空值与是否写法在这一列出现过、合计行加得起来），不对就退回
    const tableData = { columns: f.columns, rows: f.rows };
    refuseDeclared([...columnDeclErrors(tableData, p.columns), ...totalRowErrors(tableData, p.totalRows, Object.fromEntries(f.columns.map((c) => [c, columnDecimal(f.rows.map((r) => r[c])).decimal])))]);
    // 个人信息列：决策服务按表头 + 形状判（只升不降，和列名规则、columns[].pii 取更严的）；没答的列标未判定
    const declared = Object.fromEntries((p.columns ?? []).filter((c) => c.pii).map((c) => [c.column, c.pii]));
    const pii = await tablePii({ ctx: t.ctx, runId: t.runId, signal: context.abortSignal }, tableData, declared);
    const region = regionOfTimezone(data.settings?.timezone);
    const g = growType({ ...common, table: tableData, sourceLabel: f.name, origin: "native", pii, ...(p.kind ? { kind: p.kind } : {}), ...(p.totalRows?.length ? { totalRows: p.totalRows } : {}), ...(region ? { region } : {}) });
    // 公共本体里已经有别的业务、这份数据又和它们对不上：新业务先建场景（走查 9 阻断 2）
    if (data.layer === "core" && !p.intoCore) {
      const others = otherBusinessTypes(draft, t.sessionId);
      const linked = new Set(g.links.filter((l) => l.link).map((l) => l.to));
      if (others.length && !others.some((x) => linked.has(x.name)))
        // i18n-ignore：给模型看的工具错误
        throw new ApiError(
          400,
          zh("公共本体里已经有别的业务（{types}），「{title}」和它们对不上：新业务先建场景——用选择题请用户确认场景名，create_scenario，再 propose_type_from_data（不传 ontology 就会放进这个对话建的场景）。用户明确要放进公共本体时再传 intoCore: true", { types: others.slice(0, 6).map((x) => `「${x.title}」`).join(""), title: p.title.trim() }),
        );
    }
    const sheet = p.sheet ?? f.sheet;
    // 场景里：公共本体已经有这一类数据（同名、同标题，或主键和属性大半相同）→ 不再建一份，改为引用公共类型、数据直接导进公共类型（走查 10 严重 4）
    if (data.layer === "scenario" && !p.separate) {
      const core = await coreRow(t.ctx);
      const coreDef = core && !core.deletedAt ? await publishedOf(core.id) : null;
      const twin = coreTwinOf(coreDef, g.type);
      if (twin) {
        const used = (draft.uses ?? []).includes(twin.name);
        // 像个人信息、但公共类型里对应属性没标的列：导入后按原样保存、Agent 能看到原值——先问用户要不要标，不能说「只看打码值」（走查 11 S5）
        const unmarked = unmarkedPiiColumns({ columns: f.columns, rows: f.rows }, twin, { profile: profileTable({ columns: f.columns, rows: f.rows }, { typeName: twin.name, pii }) });
        const shell = (name: string) => {
          const { synonyms: _s, description: _d, ...rest } = twin.properties.find((x) => x.name === name)!;
          return rest;
        };
        return {
          ...(unmarked.length
            ? {
                personalUnmarked: {
                  columns: unmarked.map((u) => `「${u.column}」→「${u.title}」`),
                  markChanges: unmarked.map((u) => ({ op: "update", kind: "property", type: twin.name, name: u.property, before: shell(u.property), value: { ...shell(u.property), pii: "personal" } })),
                  note: zh(
                    "{cols} 看起来是个人信息，但公共本体「{title}」里对应的属性没标成个人信息：照现在导入，值按原样保存，界面和 Agent 都能看到原值。导入前用选择题问用户：要打码就先把 personalUnmarked.markChanges 交给 save_ontology（不传 target，单独提交给公共本体，会单独出一张「改公共本体」的确认卡；通过并发布后再导入）；不打码就如实告诉用户 Agent 能看到原值。不要说「Agent 只看到打码后的值」。",
                    { cols: unmarked.map((u) => `「${u.column}」`).join(""), title: twin.title || twin.name },
                  ),
                },
              }
            : {}),
          useCore: {
            type: twin.name,
            title: twin.title || twin.name,
            primaryKey: twin.primaryKey,
            properties: twin.properties.filter((x) => !x.retired).map((x) => `${x.name}（${x.title || x.name}）`),
            alreadyUsed: used,
            importArgs: { file: p.file, type: twin.name, ...(sheet ? { sheet } : {}) },
          },
          file: { id: p.file, name: f.name, rows: f.total, ...(sheet ? { sheet } : {}) },
          ontology: { id: a.id, name: a.name, layer: "scenario" },
          changes: used ? [] : [{ op: "add", kind: "uses", name: twin.name }],
          next: zh(
            "公共本体里已经有「{title}」（{name}）：场景里不要再建一份（数据会分成两份、指标对不上）。{uses}这份表的数据直接导进公共类型：preview_import（参数用 useCore.importArgs，会给出列和属性的对应）→ import_objects。" +
              "指标的度量 on 写 \"{name}\"；公共本体里已经有的指标场景能直接用。告诉用户：用的是公共本体的「{title}」。用户明确要另建一份时，再带 separate: true 调一次。",
            { title: twin.title || twin.name, name: twin.name, uses: used ? "这个场景已经引用了它。" : zh("先把 changes（引用公共类型 {name}）交给 save_ontology（target: \"{id}\"）。", { name: twin.name, id: a.id }) },
          ),
        };
      }
    }
    if (g.tooFew)
      return resultOf(g, say, {
        file: { id: p.file, name: f.name, rows: f.total, ...(sheet ? { sheet } : {}) },
        next: zh("这份表只有 {rows} 行，先不单独建类型（没有 changes）：问用户这些信息要不要并进已有类型当属性，或者先不放；用户确认要单独建时带 allowFewRows: true 再调一次。", { rows: g.tooFew.rows }),
      });
    // 记下：画像（只有统计）、文件与列 → 属性的对应（发布后接着导入）
    await writeBuildMeta(t.ctx, a.id, (d) => {
      const raw = (d.build as Record<string, unknown> | undefined) ?? {};
      const imports = [...scratchImportsOf(raw).filter((x) => x.type !== typeName), { type: typeName, title: p.title.trim(), file: p.file!, fileName: f.name, ...(sheet ? { sheet } : {}), mapping: g.mapping, ...(Object.keys(g.columnRules).length ? { columnRules: g.columnRules } : {}), at: Date.now(), sessionId: t.sessionId }].slice(-20);
      const scratch = (raw.scratch as Record<string, unknown>) ?? {};
      return { build: { ...raw, scratch: { ...scratch, imports, proposed: withProposed(raw, g.type), periods: withPeriods(scratch.periods, typeName, g.periodProps) } }, profiles: { ...(d.profiles ?? {}), [`file:${f.name}`]: storedProfile(g.profile, `file:${f.name}`) as unknown as Record<string, unknown> } };
    });
    return resultOf(g, say, {
      file: { id: p.file, name: f.name, rows: f.total, ...(sheet ? { sheet } : {}) },
      importArgs: { file: p.file, type: typeName, mapping: g.mapping, ...(sheet ? { sheet } : {}), ...(Object.keys(g.columnRules).length ? { columnRules: g.columnRules } : {}) },
      ...(g.period ? { period: g.period } : {}),
      ...(data.layer === "scenario" ? { ontology: { id: a.id, name: a.name, layer: "scenario" } } : {}),
      next: zh(
        "用一两句业务话告诉用户长出了什么（类型、几个属性、按什么区分每一条、哪些是个人信息、和谁有关系、覆盖率），拿不准的用 ask_user 问；需要改名或跳过列就带 columns 再调一次。然后把 changes 原样交给 save_ontology{target}。" +
          "{period}{pii}发布后（发布由用户在本体页点）get_ontology 的 pendingImports 会给出导入参数：用原来的文件 preview_import → import_objects，不用让用户重新上传。",
        {
          target: data.layer === "scenario" ? `（target: "${a.id}"）` : "",
          period: g.period?.dated
            ? zh("「{columns}」是某一个周期的数，每行的日期是「{date}」：这一列是哪个周期的数（「{date}」所在的那一{grain}，还是上传时的那一{grain}）要先用选择题问用户（题上写 \"x-kumi-kind\": \"structure\"，不要求数字），不要直接改名去掉「本周」；问完把周期写进标题或说明。", { columns: g.period.columns.join("」「"), date: g.period.dated, grain: g.period.grain === "week" ? "周" : g.period.grain === "month" ? "月" : "天" })
            : g.period
            ? zh("「{columns}」是某一个周期的数，表里没有日期：不要直接长成长期存在的东西（下次上传会覆盖）。先用选择题问用户要不要加一个「{grain}」日期（每次上传填这个周期第一天），要的话请用户在表里加上这一列再上传、重新长出。", { columns: g.period.columns.join("」「"), grain: g.period.grain === "week" ? "周" : g.period.grain === "month" ? "月" : "日" })
            : "",
          pii: g.properties.some((x) => x.pii) ? "这个类型有个人信息：保存后要工作空间所有者在本体页「待处理」里同意保存，才能发布。" : "",
        },
      ),
    });
  }

  // 集成读动作的样本（可以是非标准动作）
  let s;
  try {
    s = await sampleSource(user, { integration: p.integration!, action: p.action!, input: p.input, items: p.items, setting: data.settings?.values ?? {}, timezone: data.settings?.timezone, raw: true, signal: context.abortSignal });
  } catch (e) {
    if (e instanceof ApiError && e.code === "integration_missing")
      throw new ApiError(e.status, `${zh(e.message, e.params)}\n${zh("在这个对话里接：load_skill integration-creator，按平台文档建集成和读动作（动作名用小写下划线，例如 list_notes）→ save_integration（用户确认）→ 用户连接、发布 → 再调我。")}`, { code: e.code });
    throw e;
  }
  if (!s.count) fail(400, "「{action}」这次没有返回记录：换一个有数据的时间范围或参数再取样", { action: p.action! });
  const paging = suggestPaging(s.envelope ?? {}, s.inputKeys ?? [], p.input ?? {});
  const g = growType({ ...common, records: s.records ?? [], sourceLabel: `${s.integration.name} · ${s.action}`, origin: "source", source: { integration: s.integration.slug || s.integration.id, action: s.action, items: s.items, input: p.input ?? {}, page: paging.page } });
  await writeBuildMeta(t.ctx, a.id, (d) => {
    const raw = (d.build as Record<string, unknown> | undefined) ?? {};
    return { build: { ...raw, scratch: { ...((raw.scratch as Record<string, unknown>) ?? {}), proposed: withProposed(raw, g.type) } }, profiles: { ...(d.profiles ?? {}), [s.profile.source]: s.profile as unknown as Record<string, unknown> } };
  });
  return resultOf(g, say, {
    source: {
      integration: s.integration.slug || s.integration.id,
      action: s.action,
      items: s.items,
      sampled: s.count,
      map: g.type.sources?.[0]?.map,
      page: paging.page,
      pageWhy: say(paging.why),
      mapped: g.mapped,
    },
    next: zh(
      "看 source.mapped：这是按新映射从样本里取出的值（已打码），确认每个属性取到的是对的（数字是数字、日期是日期）；不对就带 columns 改或跳过再调一次。分页按 source.page（{why}）。" +
        "然后把 changes 原样交给 save_ontology；保存后用 sample_source（type 传这个类型名）再验一次，发布后就能实时查询。",
      { why: say(paging.why) },
    ),
  });
}

/** 记下这次提议的类型里声明了 periodGrain 的属性（类型 → 属性 → 周期；保存时 periodRenameText 核对改名没丢周期） */
function withPeriods(prev: unknown, type: string, props: Record<string, string>): Record<string, Record<string, string>> {
  const all = { ...((prev && typeof prev === "object" ? prev : {}) as Record<string, Record<string, string>>) };
  delete all[type];
  if (Object.keys(props).length) all[type] = props;
  return Object.fromEntries(Object.entries(all).slice(-20));
}

/** 记下这次提议的类型（最多 20 个，按类型名覆盖）：模型改写 changes 丢了 titleProperty 等字段时，save_ontology 按它补全 */
function withProposed(raw: Record<string, unknown>, type: ObjectTypeDef): Record<string, ObjectTypeDef> {
  const prev = proposedTypesOf(raw);
  delete prev[type.name];
  return Object.fromEntries([...Object.entries(prev), [type.name, type] as const].slice(-20));
}

function resultOf(g: ReturnType<typeof growType>, say: (n: BuildNote) => string, extra: Record<string, unknown>) {
  const t: ObjectTypeDef = g.type;
  return {
    type: { name: t.name, title: t.title, kind: t.kind, primaryKey: t.primaryKey, titleProperty: t.titleProperty, ...(t.timeProperty ? { timeProperty: t.timeProperty } : {}), description: t.description },
    kind: say(g.kind.why),
    primaryKey: { properties: g.primaryKey.properties, why: say(g.primaryKey.why), candidates: g.primaryKey.candidates.map((c) => ({ columns: c.columns, why: say(c.why) })) },
    titleProperty: say(g.titleProperty.why),
    properties: g.properties.map((x) => ({
      column: x.column,
      property: x.property,
      title: x.title,
      type: x.type,
      ...(x.pii ? { personal: x.pii } : {}),
      ...(x.key ? { key: true } : {}),
      ...(x.linkTo ? { linkTo: x.linkTo } : {}),
      ...(t.properties.find((p) => p.name === x.property)?.required ? { required: true } : {}),
      fill: x.fill,
      ...(x.sparse ? { sparse: true } : {}),
      description: t.properties.find((p) => p.name === x.property)?.description,
      why: x.why.map(say),
    })),
    skipped: g.skipped.map((x) => ({ column: x.column, why: say(x.why) })),
    links: g.links.map((l) => ({ column: l.column, to: l.to, toTitle: l.toTitle, coverage: l.coverage, matched: l.matched, rows: l.rows, proposed: !!l.link, why: say(l.why) })),
    ...(g.mappingProblems.length ? { mappingProblems: g.mappingProblems.map((x) => say(x.note)) } : {}),
    // 每一列按什么认的（WP11）：declared = 你声明、核对过的；values = 按值的特征认的；没有 role 的列没认出角色（不按列名猜）
    columnRoles: g.profile.columns.filter((c) => c.role).map((c) => ({ column: c.column, role: c.role, by: c.roleBy })),
    ...(g.unnamed.length ? { unnamed: zh("{cols} 的属性名用了 field_N：带 columns[].name（英文小写下划线）再调一次，或在交给 save_ontology 之前改掉", { cols: g.unnamed.map((c) => `「${c}」`).join("") }) } : {}),
    notes: g.notes.map(say),
    personalInfo: g.properties.filter((x) => x.pii).map((x) => ({ column: x.column, property: x.property, level: x.pii })),
    ...(g.tooFew ? { tooFew: g.tooFew } : {}),
    changes: g.changes,
    ...(g.links.some((l) => l.link)
      ? {
          dimensionsHint: zh("给「{title}」定指标时，维度除了关系那头的属性（例如 {examples}），也加上关系那头的类型本身（{types}）：这样才能按单个对象拆，回答「哪个达人最贵」这类问题。", {
            title: t.title,
            examples: g.links.filter((l) => l.link).map((l) => `${l.to}.platform`).join("、"),
            types: g.links.filter((l) => l.link).map((l) => `"${l.to}"`).join("、"),
          }),
        }
      : {}),
    ...extra,
  };
}
