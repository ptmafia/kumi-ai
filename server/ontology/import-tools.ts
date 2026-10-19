// Agent 的上传导入工具（计划 §F.2「缺什么传什么」，M2-10）：给绑定了本体的 Agent，和本体搭建（Kumi）（Agent 配置 ontologyCreator，M2-4）。
// 流程：缺内部数据 → list_import_files 看会话里有哪些附件、资产库里有哪些表格、能导入哪些类型 → 请用户上传（输入框里的附件）
//   或用 ask_user 从资产库的表格里选 → preview_import 读文件、提出「列 → 属性」的映射、预览前几行与校验 → import_objects 确认后导入。
// - list_import_files / preview_import：只读、免确认；preview_import 的结果里个人信息打码、只有前几行。
// - import_objects：一律要确认、不幂等；确认卡（action-preview 同一套 diff 组件 + data.ontologyImport）列出对应关系、计数、
//   个人信息的同意书；对应关系可以在卡片上改（修改后执行，执行时重新校验）。含个人信息时必须由人确认（tc.forced）。
//   运行者是工作空间所有者：确认即同意保存（写同意记录）；不是所有者：挂起、通知所有者，所有者同意后自动导入。
// - 评估运行里拒绝写入。只能导入运行者能编辑、且（绑定本体的 Agent）在绑定范围里的团队维护类型。
import { type KumiTool, type ChordContext } from "../engine/agent-types.ts";
import { agentCfgOf } from "../engine/agent-cfg.ts";
import { Type, type Static } from "typebox";
import { ApiError, fail, resource, type Context } from "../store";
import { interpolate, msg, type Params } from "../../shared/i18n/index.ts";
import type { AgentConfig } from "../../shared/types.ts";
import type { PreviewView } from "../../shared/cards/types.ts";
import type { ColumnRules, ImportFileRef, ImportMapping } from "../../shared/ontology/import.ts";
import { noteText, type BuildNote } from "../../shared/ontology/build/profile.ts";
import { repo } from "../db/data-source.ts";
import { CallRefused } from "../engine/approval.ts";
import { Sessions } from "../db/entities.ts";
import { listAssets } from "../assets/repo";
import { listUploads } from "../engine/uploads";
import { tableFormatOf } from "../engine/tabular";
import { getOntology, ontologyData } from "./defs.ts";
import { draftOnlyScratchType, markScratchImported } from "./scratch-tools.ts";
import { catalogOf, loadInstanceRuntime } from "./catalog.ts";
import { importSummary, previewImport, runImport, startImport, type ImportPreview, type RowError } from "./import.ts";
import { isConsentOwner } from "./consents.ts";
import type { OntologyToolKit } from "./tools.ts";
import type { ToolContext } from "../engine/tools.ts";

export const ONTOLOGY_IMPORT_TOOLS = ["list_import_files", "preview_import", "import_objects"] as const;
export const ONTOLOGY_IMPORT_LABELS: Record<(typeof ONTOLOGY_IMPORT_TOOLS)[number], string> = {
  list_import_files: "查看可导入的文件",
  preview_import: "预览导入",
  import_objects: "导入数据",
};

const asUser = (ctx: Context): Context => ({ ...ctx, trusted: false });
const zh = (message: string, params?: Params) => interpolate(message, params);
/** 构建说明 → 给模型的中文（M2-3 的 noteText） */
const note = (n: BuildNote) => noteText(n, "zh");
const errText = (e: RowError) => `第 ${e.row} 行：${zh(e.message, e.params)}`;

/** 搭建模式（Agent 配置 ontologyCreator）或绑定了本体的 Agent 才有 */
const isBuilder = (cfg: AgentConfig) => cfg.ontologyCreator === true;

/** 这次运行能导入的类型（全名）：搭建模式 = 运行者能编辑的全部团队维护类型；绑定本体的 Agent = 绑定范围里的 */
async function importableTypes(tc: ToolContext, cfg: AgentConfig): Promise<{ name: string; title: string; ontologyId: string; def: import("../../shared/ontology/types.ts").ObjectTypeDef }[]> {
  const bound = tc.ontology ? new Set([...tc.ontology.types.keys()]) : null;
  if (!bound && !isBuilder(cfg)) return [];
  const cat = catalogOf(await loadInstanceRuntime(tc.ctx.workspaceId));
  const editable = new Map<string, boolean>();
  const out = [];
  for (const ct of cat.types.values()) {
    if (ct.def.origin !== "native") continue;
    if (bound && !bound.has(ct.name) && !isBuilder(cfg)) continue;
    if (!editable.has(ct.ontologyId)) {
      try {
        await getOntology(asUser(tc.ctx), ct.ontologyId, { need: "edit" });
        editable.set(ct.ontologyId, true);
      } catch {
        editable.set(ct.ontologyId, false);
      }
    }
    if (editable.get(ct.ontologyId)) out.push({ name: ct.name, title: ct.def.title || ct.name, ontologyId: ct.ontologyId, def: ct.def });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * 搭建模式要导入的类型还在草稿里（M2-11：刚从文件长出来、还没发布）：说清楚要先发布，文件已经记下、不用重新上传。
 */
async function explainUnpublished(tc: ToolContext, type: string): Promise<void> {
  for (const ref of ["core", ...(await scenarioIds(tc))]) {
    const a = await getOntology(asUser(tc.ctx), ref, { need: "view" }).catch(() => null);
    if (!a) continue;
    const draft = ontologyData(a).draft;
    const ty = draft?.types.find((x) => x.name === type);
    if (!ty) continue;
    const pending = draftOnlyScratchType(draft?.build, type);
    fail(
      409,
      "「{type}」还在草稿里，没发布，现在不能导入：请用户在本体页处理「待处理」（含个人信息的要所有者同意）后点「检查并发布」。发布后再调 get_ontology，用 pendingImports 的参数导入{file}",
      { type: ty.title || type, file: pending ? `（文件「${pending.fileName}」已经记下，不用重新上传）` : "" },
    );
  }
}

async function scenarioIds(tc: ToolContext): Promise<string[]> {
  const { listOntologies } = await import("./defs.ts");
  return (await listOntologies(asUser(tc.ctx)).catch(() => ({ scenarios: [] as { id: string }[] }))).scenarios.map((s) => s.id);
}

/** 文件参数：会话附件的 id（up_…）或资产库里文件的 id */
const fileRefOf = (id: string): ImportFileRef => (/^up_[a-f0-9]{20}$/.test(id) ? { kind: "attachment", id } : { kind: "asset", id });

const fileParam = Type.String({ description: "要导入的文件：会话附件的 id（up_ 开头，用户在输入框里上传的），或资产库里表格文件的 id（list_import_files 列出的）" });
const typeParam = Type.String({ description: "要导入到的对象类型（全名，list_import_files 列出的 types[].name）" });
const mappingParam = Type.Record(Type.String(), Type.Union([Type.String(), Type.Null()]), { description: "列名 → 属性名（null 或空串 = 这一列不导入）。不传就用建议的映射" });
const numberFormatsParam = Type.Record(Type.String(), Type.Union([Type.Literal("."), Type.Literal(",")]), {
  description: "列名 → 小数点（「.」或「,」）。只在 problems 里有 number_format 时按用户的回答传",
});
/** 每列的声明（WP11，审计 #120 #121 #126）：服务端核对写法在这一列出现过、目标是选项 */
const columnRulesParam = Type.Record(
  Type.String(),
  Type.Object({
    blankTokens: Type.Optional(Type.Array(Type.String(), { maxItems: 20, description: "Exact texts in this column that mean 'no value' (e.g. 없음, k.A., ninguno); each must occur in the column." })),
    boolMap: Type.Optional(Type.Object({ true: Type.Array(Type.String(), { maxItems: 10 }), false: Type.Array(Type.String(), { maxItems: 10 }) }, { description: "For a yes/no column: the exact texts meaning true and false (e.g. {\"true\":[\"Sí\"],\"false\":[\"No\"]})." })),
    optionMap: Type.Optional(Type.Record(Type.String(), Type.String(), { description: "For a column mapped to a select property: raw value → option value (e.g. {\"페이스북\":\"meta\"}); targets must be options of that property." })),
  }),
  { description: "Column name → how to read its cells. Only when the preview shows values that do not match (placeholders, yes/no words, channel names in another language)." },
);
const listParams = Type.Object({});
const previewParams = Type.Object({ file: fileParam, type: typeParam, mapping: Type.Optional(mappingParam), sheet: Type.Optional(Type.String({ description: "Excel 的工作表名（不传是第一个）" })), numberFormats: Type.Optional(numberFormatsParam), columnRules: Type.Optional(columnRulesParam) });
const importParams = Type.Object({ file: fileParam, type: typeParam, mapping: mappingParam, sheet: Type.Optional(Type.String()), numberFormats: Type.Optional(numberFormatsParam), columnRules: Type.Optional(columnRulesParam) });
/** 参数里的 numberFormats、columnRules（有才带） */
const formatsOf = (a: { numberFormats?: Record<string, "." | ",">; columnRules?: ColumnRules }) => ({
  ...(a.numberFormats && Object.keys(a.numberFormats).length ? { numberFormats: a.numberFormats } : {}),
  ...(a.columnRules && Object.keys(a.columnRules).length ? { columnRules: a.columnRules } : {}),
});
type PreviewArgs = Static<typeof previewParams>;
type ImportArgs = Static<typeof importParams>;

async function isEvalSession(tc: ToolContext): Promise<boolean> {
  const row = await repo(Sessions).findOne({ where: { id: tc.sessionId, workspaceId: tc.ctx.workspaceId }, select: { id: true, kind: true } });
  return row?.kind === "eval";
}

/** 个人信息列里哪些打码、哪些按原样保存（给模型的说明，只写实际情况） */
function maskedNote(cols: { column: string; level: string }[]): string {
  const masked = cols.filter((c) => c.level !== "looks").map((c) => `「${c.column}」`);
  const raw = cols.filter((c) => c.level === "looks").map((c) => `「${c.column}」`);
  return [masked.length ? `${masked.join("")}标成了个人信息，Agent 只能看到打码后的值。` : "", raw.length ? `${raw.join("")}对应的属性没标成个人信息，按原样保存，Agent 能看到原值。` : ""].join("");
}

/** 预览给模型看的精简版：映射、问题、前 10 行、计数、错误前 10 条、个人信息 */
function previewForModel(p: ImportPreview, args: { file: string; type: string; sheet?: string; numberFormats?: Record<string, "." | ",">; columnRules?: ColumnRules }) {
  const props = new Map(p.type.properties.map((x) => [x.name, x]));
  return {
    file: { id: args.file, name: p.file.name, rows: p.file.rows, columns: p.file.columns, ...(p.file.sheet ? { sheet: p.file.sheet } : {}), ...(p.file.sheets ? { sheets: p.file.sheets } : {}) },
    type: { name: p.type.name, title: p.type.title, primaryKey: p.type.primaryKey, properties: p.type.properties },
    // 每一列的建议（M2-3 的 suggestColumnMapping）：候选属性、得分与理由、问题；样例里个人信息已打码
    suggestions: p.columns.map((c) => ({
      column: c.column,
      kind: c.kind,
      suggested: c.suggested,
      suggestedTitle: c.suggested ? props.get(c.suggested)?.title : null,
      score: c.score,
      candidates: c.candidates.map((x) => ({ property: x.id, title: x.title, score: x.score, reasons: x.reasons.map(note) })),
      ...(c.conflicts.length ? { conflicts: c.conflicts.map(note) } : {}),
      ...(c.pii ? { personalInfo: note({ message: c.pii.what }) } : {}),
      ...(c.samples?.length ? { samples: c.samples } : {}),
    })),
    notes: p.notes.map(note),
    mapping: p.mapping,
    problems: p.problems.map((x) => ({ ...(x.column ? { column: x.column } : {}), ...(x.property ? { property: x.property } : {}), blocking: x.blocking, text: note(x.note) })),
    preview: p.preview.slice(0, 10).map((r) => ({ row: r.row, action: r.action, value: r.value, ...(r.errors.length ? { errors: r.errors.map(errText) } : {}) })),
    counts: p.counts,
    errors: p.errors.slice(0, 10).map(errText),
    ...(p.tooMany ? { tooMany: zh("文件有 {rows} 行，一次最多导入 {max} 行：请用户拆成几个文件", { rows: p.file.rows, max: p.limits.maxRows }) } : {}),
    personalInfo: p.pii.needsConsent
      ? {
          columns: p.pii.columns.map((c) => ({ column: c.column, property: c.propertyTitle, level: c.level })),
          note:
            (p.pii.owner
              ? "这次导入含个人信息：import_objects 的确认卡上有同意书，用户（工作空间所有者）确认即同意保存。"
              : zh("这次导入含个人信息：用户不是工作空间所有者，确认后会通知所有者（{owner}）同意，同意后自动导入。", { owner: p.pii.ownerName || "所有者" })) + maskedNote(p.pii.columns),
        }
      : p.pii.covered.length
        ? {
            columns: p.pii.covered.map((c) => ({ column: c.column, property: c.propertyTitle, level: c.level })),
            // 走查 12 S5：这里原来一律写「Agent 只能看到打码后的值」「不要再请用户同意」，盖过了 personalUnmarked 的「先问」——属性没标的列其实按原样保存
            note: "这些个人信息列所有者已经同意过保存（类型级同意或以前的导入），这次不用再走同意。" + maskedNote(p.pii.covered),
          }
        : null,
    // 像个人信息、属性没标的列：按原样保存，界面和 Agent 都能看到原值。导入前用选择题问用户要不要先标（走查 12 S5）
    ...(p.pii.unmarked.length
      ? {
          personalUnmarked: {
            columns: p.pii.unmarked.map((c) => `「${c.column}」→「${c.propertyTitle}」`),
            markChanges: p.pii.markChanges,
            note: zh(
              "{cols} 看起来是个人信息，但「{type}」里对应的属性没标成个人信息：照现在导入，值按原样保存，界面和 Agent 都能看到原值（导入确认卡上也会这样写）。调 import_objects 之前先用 ask_user 出一道选择题问用户：「先标成个人信息再导入（界面和 Agent 只看到打码后的值）」还是「按原样导入」。选标：把 personalUnmarked.markChanges 交给 save_ontology（公共类型的属性单独提交给公共本体：不传 target，会单独出一张「改公共本体」的确认卡；通过并发布后再导入）；选按原样：照实告诉用户 Agent 能看到原值。不要说「Agent 只看到打码后的值」。",
              { cols: p.pii.unmarked.map((c) => `「${c.column}」`).join(""), type: p.type.title },
            ),
          },
        }
      : {}),
    importArgs: { file: args.file, type: p.type.name, mapping: p.mapping, ...(args.sheet ? { sheet: args.sheet } : {}), ...formatsOf(args) },
    next:
      p.problems.some((x) => x.blocking)
        ? p.problems.some((x) => x.blocking && x.code === "number_format")
          ? "有列的数字写法分不清（problems 里「数字写法分不清」的）：用 ask_user 问用户这一列的小数点是「.」还是「,」（把两种读法写出来），按回答带 numberFormats 再预览；其余 blocking 的问题改 mapping。"
          : "映射有问题（problems 里 blocking 的）：改 mapping 后再预览；拿不准的请用户选哪一列对应哪个属性（ask_user）。"
        : "把映射（低把握的标出来）、计数和出错的行用一两句话告诉用户，然后调 import_objects（参数用 importArgs，用户可以在确认卡上改对应关系）。",
  };
}

/** import_objects 的确认卡：对应关系（可改）、计数、错误样例、个人信息同意书 */
function importPreviewView(p: ImportPreview, args: ImportArgs, owner: boolean): PreviewView {
  const props = p.type.properties;
  const columns = p.file.columns;
  const oneOf = [{ const: "", title: msg("不导入") }, ...props.map((x) => ({ const: x.name, title: x.title }))];
  const schema = {
    type: "object",
    properties: {
      file: { type: "string" },
      type: { type: "string" },
      sheet: { type: "string" },
      mapping: { type: "object", properties: Object.fromEntries(columns.map((c) => [c, { anyOf: [{ type: "null" }, { type: "string", oneOf }] }])), additionalProperties: false },
      numberFormats: { type: "object", additionalProperties: { type: "string", enum: [".", ","] } },
      columnRules: { type: "object" },
    },
    required: ["file", "type", "mapping"],
    additionalProperties: false,
  };
  const pointer = (c: string) => `/mapping/${c.replace(/~/g, "~0").replace(/\//g, "~1")}`;
  return {
    component: "diff",
    data: {
      rows: [],
      ontologyImport: {
        file: p.file.name,
        rows: p.file.rows,
        type: p.type.title,
        mapping: args.mapping,
        ontology: p.type.ontologyTitle,
        properties: props.map((x) => ({ name: x.name, title: x.title, pii: x.pii, key: x.key, required: x.required })),
        columns: p.columns.map((c) => ({ column: c.column, samples: c.samples ?? [], looksPersonal: !!c.pii })),
        counts: p.counts,
        errors: p.errors.slice(0, 5),
        problems: p.problems,
        pii: p.pii.needsConsent ? { columns: p.pii.columns, text: p.pii.text, owner, ownerName: p.pii.ownerName } : null,
        // 像个人信息、属性没标的列：卡上写明按原样保存（走查 12 S5）
        unmarked: p.pii.unmarked.map((c) => ({ column: c.column, property: c.property, propertyTitle: c.propertyTitle })),
      },
    },
    impact: [],
    editable: columns.map(pointer),
    schema,
    fields: Object.fromEntries(columns.map((c) => [c, pointer(c)])),
    warnings: [],
  };
}

/** 编译导入工具（绑定了本体、或开了本体构建的 Agent；运行者没有能导入的类型时不编译） */
export async function compileOntologyImportTools(tc: ToolContext, kit: OntologyToolKit): Promise<KumiTool<ToolContext>[]> {
  const cfg = (await agentCfgOf(tc));
  if (!tc.ontology && !isBuilder(cfg)) return [];
  const types = await importableTypes(tc, cfg);
  // 搭建模式没有能导入的类型时也编译（M2-11 从零搭建：类型刚在这个对话里长出来、发布后要接着导入）
  if (!types.length && !isBuilder(cfg)) return [];
  for (const name of ONTOLOGY_IMPORT_TOOLS) tc.labels.set(name, ONTOLOGY_IMPORT_LABELS[name]);
  tc.approvalPolicy.set("list_import_files", () => false);
  tc.approvalPolicy.set("preview_import", () => false);
  tc.approvalPolicy.set("import_objects", () => true);
  kit.markIdempotent(tc, "list_import_files", true);
  kit.markIdempotent(tc, "preview_import", true);
  kit.markIdempotent(tc, "import_objects", false);
  kit.markReadOnly(tc, "list_import_files", "local");
  kit.markReadOnly(tc, "preview_import", "remote");

  /** 每次执行：中断 / 成员资格；Agent 还绑定着本体或开着本体构建；类型还能导入 */
  const still = async (t: ToolContext, context: ChordContext, type?: string) => {
    await kit.check(t, context);
    const now = (await agentCfgOf(t));
    if (!(now.ontology?.ids?.length) && !isBuilder(now)) fail(403, "这个 Agent 已经不再绑定本体，请重新运行");
    const list = await importableTypes(t, now);
    if (type && !list.some((x) => x.name === type) && isBuilder(now)) await explainUnpublished(t, type);
    if (type && !list.some((x) => x.name === type)) fail(403, "不能导入到「{type}」：只能导入你能编辑的、团队维护的类型（{types}）", { type, types: list.map((x) => x.name).join(", ") || "—" });
    return list;
  };

  const tools: KumiTool<ToolContext>[] = [];
  tools.push({
    name: "list_import_files",
    label: ONTOLOGY_IMPORT_LABELS.list_import_files,
    description:
      "缺内部数据（营销活动清单、预算、线下销售、达人名单……）时先调它：列出本会话里用户上传的表格附件、资产库里看得到的表格文件，以及能导入的对象类型（团队维护的，带属性）。" +
      "没有合适的文件时请用户上传：在输入框点附件按钮上传 CSV / Excel；资产库里有的，用 ask_user 列出表格名让用户选。拿到文件后调 preview_import。",
    parameters: listParams,
    executionMode: "sequential",
    async execute(_id, _p, _u, toolContext, _inv, context) {
      const list = await still(toolContext, context);
      const sent = (await listUploads(toolContext.ctx, toolContext.sessionId)).filter((u) => !u.pending && tableFormatOf(u));
      const library = (await listAssets(asUser(toolContext.ctx), { kinds: ["file"] }))
        .filter((a) => tableFormatOf({ name: String(a.data?.fileName ?? a.name), mimeType: String(a.data?.mimeType ?? (a as { summary?: { mimeType?: string } }).summary?.mimeType ?? "") }) || /\.(csv|tsv|xlsx|json)$/i.test(a.name))
        .sort((a, b) => Number(b.updatedAt) - Number(a.updatedAt))
        .slice(0, 20);
      return kit.textResult({
        attachments: sent.map((u) => ({ id: u.id, name: u.name, size: u.size })),
        library: library.map((a) => ({ id: a.id, name: a.name })),
        types: list.map((t) => ({
          name: t.name,
          title: t.title,
          primaryKey: t.def.primaryKey,
          properties: t.def.properties.filter((p) => !p.retired).map((p) => ({ name: p.name, title: p.title, type: p.type, ...(p.required ? { required: true } : {}), ...(p.pii && p.pii !== "none" ? { pii: p.pii } : {}), ...(p.options?.length ? { options: p.options.map((o) => o.label || o.value) } : {}) })),
        })),
        note: sent.length || library.length ? "用 preview_import 预览要导入的文件。" : "本会话还没有表格附件：请用户在输入框点附件按钮上传 CSV / Excel，上传后再调 preview_import。",
      });
    },
  } as KumiTool<ToolContext, typeof listParams, Record<string, never>> as never);

  tools.push({
    name: "preview_import",
    label: ONTOLOGY_IMPORT_LABELS.preview_import,
    description:
      "读一个表格文件，提出「列 → 属性」的映射（suggestions：每列的候选属性、得分与理由、问题），预览前几行转换后的值和逐行校验（验证规则、必填、格式），按主键统计新增 / 更新 / 没变 / 出错的行数，并写明含不含个人信息。" +
      "不写入。映射不对就带 mapping 再调一次。结果里的 importArgs 就是 import_objects 的参数。",
    parameters: previewParams,
    executionMode: "sequential",
    async execute(_id, params, _u, toolContext, _inv, context) {
      const p = params as PreviewArgs;
      await still(toolContext, context, p.type);
      try {
        const pv = await previewImport(asUser(toolContext.ctx), { file: fileRefOf(p.file), type: p.type, ...(p.mapping ? { mapping: p.mapping as ImportMapping } : {}), ...(p.sheet ? { sheet: p.sheet } : {}), ...formatsOf(p) }, { sessionId: toolContext.sessionId });
        return kit.textResult(previewForModel(pv, p));
      } catch (e) {
        if (e instanceof ApiError && e.status === 404) fail(404, "找不到文件「{file}」：用 list_import_files 看看本会话的附件和资产库里的表格", { file: p.file });
        throw e;
      }
    },
  } as KumiTool<ToolContext, typeof previewParams, Record<string, never>> as never);

  // 确认卡：按最新的文件与定义预览一次（映射问题直接拒绝，原因交给模型）
  (tc.previews ??= new Map()).set("import_objects", async (args: unknown) => {
    const a = args as ImportArgs;
    const pv = await previewImport(asUser(tc.ctx), { file: fileRefOf(a.file), type: a.type, mapping: a.mapping as ImportMapping, ...(a.sheet ? { sheet: a.sheet } : {}), ...formatsOf(a) }, { sessionId: tc.sessionId });
    const blocking = pv.problems.filter((x) => x.blocking);
    if (blocking.length || pv.tooMany) {
      throw new CallRefused(`导入不能执行：${[...blocking.map((x) => note(x.note)), ...(pv.tooMany ? [zh("文件有 {rows} 行，一次最多导入 {max} 行", { rows: pv.file.rows, max: pv.limits.maxRows })] : [])].join("；")}。改好映射（或请用户拆文件）后再调用。`);
    }
    return importPreviewView(pv, a, isConsentOwner(tc.ctx));
  });
  // 含个人信息：必须由人确认（自动运行、免确认名单都不跳过）
  (tc.forced ??= new Map()).set("import_objects", async (args: unknown) => {
    try {
      const a = args as ImportArgs;
      const pv = await previewImport(asUser(tc.ctx), { file: fileRefOf(a.file), type: a.type, mapping: a.mapping as ImportMapping, ...formatsOf(a) }, { sessionId: tc.sessionId });
      return pv.pii.needsConsent ? "这次导入含个人信息，要你确认" : null;
    } catch {
      return null;
    }
  });

  tools.push({
    name: "import_objects",
    label: ONTOLOGY_IMPORT_LABELS.import_objects,
    description:
      "把表格文件导入成对象类型的对象（按主键：已有的更新、没有的新增；空行跳过；出错的行跳过并列出原因）。要用户确认：确认卡上有对应关系（用户可以改）、计数和个人信息的同意书。" +
      "先用 preview_import 预览、把映射和计数告诉用户，再调它（参数用 preview_import 的 importArgs）。" +
      "含个人信息时：用户是工作空间所有者，确认即同意保存；不是所有者，会通知所有者同意，同意后自动导入——照实告诉用户。导入后数据状态变成「有数据」，可以接着回答用户的问题。",
    parameters: importParams,
    executionMode: "sequential",
    async execute(_id, params, _u, toolContext, _inv, context) {
      const a = params as ImportArgs;
      await still(toolContext, context, a.type);
      if (await isEvalSession(toolContext)) fail(403, "评估运行：写操作不执行。不要重试，直接说明你本来要做什么。");
      const ctx = asUser(toolContext.ctx);
      const pv = await previewImport(ctx, { file: fileRefOf(a.file), type: a.type, mapping: a.mapping as ImportMapping, ...(a.sheet ? { sheet: a.sheet } : {}), ...formatsOf(a) }, { sessionId: toolContext.sessionId });
      const started = await startImport(ctx, { file: fileRefOf(a.file), type: a.type, mapping: a.mapping as ImportMapping, ...(a.sheet ? { sheet: a.sheet } : {}), ...formatsOf(a), sessionId: toolContext.sessionId, consent: pv.pii.needsConsent && isConsentOwner(ctx) });
      const run = started.waiting ? started.run : await runImport(ctx, started.run.id);
      return kit.textResult({
        importId: run.id,
        status: run.status,
        type: run.type,
        typeTitle: run.typeTitle,
        counts: run.counts,
        ...(run.errors.length ? { errors: run.errors.slice(0, 10).map(errText) } : {}),
        ...(started.waiting ? { waitingFor: pv.pii.ownerName || "工作空间所有者" } : {}),
        ...(run.status === "done" && run.counts.create + run.counts.update + run.counts.unchanged > 0 ? { dataStatus: "有数据" } : {}),
        ...(run.status === "done" ? await markScratchImported(ctx, run.ontologyId, run.type, a.file).then(() => ({}), () => ({})) : {}),
        note: importSummary(run) + (run.status === "done" ? " In one or two sentences in your answer, say how many rows were imported and how many failed (and why); then go on to answer the user's original question." : ""),
      });
    },
  } as KumiTool<ToolContext, typeof importParams, Record<string, never>> as never);
  return tools;
}
