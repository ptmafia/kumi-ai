/**
 * 上传文件导入（计划 §F.2，M2-10）的界面模型：纯函数，node 测试直接加载。
 * 接口返回的预览（server/ontology/import.ts 的 ImportPreview）、导入记录、同意记录在这里有前端的类型；
 * 文案、计数句子、能不能提交、给 Kumi 的预填都在这里算，组件只负责画。
 */
import { joinList, locale, t } from "@/lib/i18n";
import type { ColumnSuggestion, MappingProblem } from "../../../shared/ontology/build/column-map.ts";
import { noteText, type BuildNote } from "../../../shared/ontology/build/profile.ts";
import type { Tone } from "@/components/StatusPill";

/** 页面上「数据变了」的事件：导入、所有者同意、撤回后，数据状态重新查一次（useDataStatus 监听） */
export const ONTOLOGY_DATA_EVENT = "kumi:ontology-data-changed";
export const notifyDataChanged = () => window.dispatchEvent(new Event(ONTOLOGY_DATA_EVENT));
/** 「个人信息同意变了」的事件：在「待处理」或「管理」里同意 / 撤回后，两处的计数都立即更新，不用刷新（走查 8） */
export const ONTOLOGY_CONSENT_EVENT = "kumi:ontology-consent-changed";
export const notifyConsentChanged = () => window.dispatchEvent(new Event(ONTOLOGY_CONSENT_EVENT));

export type ImportFileRef = { kind: "upload"; id: string } | { kind: "asset"; id: string };
export type ImportMapping = Record<string, string | null>;
export type RowAction = "create" | "update" | "unchanged" | "skip" | "error";
export type ImportCounts = Record<RowAction, number>;
export type RowError = { row: number; message: string; params?: Record<string, string | number>; column?: string };
export type ConsentLine = { key: string; params?: Record<string, string | number> };
export type PiiColumn = { column: string; property: string; propertyTitle: string; level: "contact" | "personal" | "looks" | "unverified" };

export type ImportPreview = {
  file: { name: string; sheet?: string; sheets?: string[]; rows: number; columns: string[] };
  type: { name: string; title: string; ontologyId: string; ontologyTitle: string; primaryKey: string[]; titleProperty: string; properties: { name: string; title: string; type: string; required: boolean; pii: string; key: boolean }[] };
  /** 每一列的建议（M2-3 的 ColumnSuggestion：候选、得分、问题、个人信息、样例） */
  columns: ColumnSuggestion[];
  notes: BuildNote[];
  mapping: ImportMapping;
  /** 映射的问题（M2-3 的 checkMapping）；blocking 的挡住导入 */
  problems: (MappingProblem & { blocking: boolean })[];
  preview: { row: number; action: RowAction; value: Record<string, unknown>; errors: RowError[]; warnings: RowError[] }[];
  counts: ImportCounts;
  errors: RowError[];
  pii: { columns: PiiColumn[]; covered?: PiiColumn[]; needsConsent: boolean; owner: boolean; ownerName: string; text: ConsentLine[] };
  tooMany: boolean;
  limits: { maxRows: number; previewRows: number };
};

export type ImportStatus = "pending_consent" | "running" | "done" | "failed" | "rejected";
export type ImportRun = {
  id: string;
  status: ImportStatus;
  ontologyId: string;
  type: string;
  typeTitle: string;
  file: { name: string };
  rows: number;
  cursor: number;
  counts: ImportCounts;
  errors: RowError[];
  pii: PiiColumn[];
  requestedBy: string;
  requestedByName?: string;
  startedAt: number;
  finishedAt: number | null;
  error?: string;
};

export type ConsentRecord = {
  id: string;
  version: number;
  scope: { kind: "upload_import" | "type"; ontologyId: string; type: string; typeTitle: string; properties: string[]; file?: string; columns?: string[]; rows?: number };
  text: ConsentLine[];
  signedBy: string;
  signedAt: number;
  revokedAt: number | null;
};

/** 能导入的文件：CSV、TSV、Excel（.xlsx）、JSON */
export const isTableFileName = (name: string) => /\.(csv|tsv|xlsx|json)$/i.test(name.trim());
export const ACCEPT = ".csv,.tsv,.xlsx,.json,text/csv,text/tab-separated-values,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/json";

/** 计数一句话：新增 2 · 更新 1 · 没变 3 · 跳过 1 · 有问题 2（是 0 的不写） */
export function countsLine(c: ImportCounts): string {
  const parts = [
    c.create ? t("新增 {n}", { n: c.create }) : "",
    c.update ? t("更新 {n}", { n: c.update }) : "",
    c.unchanged ? t("没变 {n}", { n: c.unchanged }) : "",
    c.skip ? t("跳过空行 {n}", { n: c.skip }) : "",
    c.error ? t("有问题 {n}", { n: c.error }) : "",
  ].filter(Boolean);
  return parts.length ? parts.join(" · ") : t("没有要导入的行");
}

export const ACTION_LABEL: Record<RowAction, () => string> = {
  create: () => t("import::新增"),
  update: () => t("import::更新"),
  unchanged: () => t("import::没变"),
  skip: () => t("import::空行"),
  error: () => t("import::有问题"),
};
export const ACTION_TONE: Record<RowAction, Tone> = { create: "ok", update: "info", unchanged: "neutral", skip: "neutral", error: "err" };

/** 建议的把握（M2-3 的得分）：≥ 0.85 不标，其余标「请核对」 */
export const needsCheck = (c: Pick<ColumnSuggestion, "suggested" | "score">, value: string | null | undefined) => !!value && value === c.suggested && c.score < 0.85;

/** 构建说明（M2-3 的 BuildNote）按界面语言写成一句话 */
export const noteLine = (n: BuildNote) => noteText(n, locale());

/** 一行的错误句子（服务端给的是源文案 + 参数）：第 5 行：结束日期不能早于开始日期 */
export const rowErrorText = (e: RowError) => t("第 {row} 行：{message}", { row: e.row, message: t(e.message, e.params) });

/** 映射问题里挡住导入的（缺必填只是提醒：新增的行会失败，更新的行不受影响） */
export const blockingIssues = (p: Pick<ImportPreview, "problems">) => p.problems.filter((i) => i.blocking);

/** 能不能提交：没有挡住的问题、没超行数、有要写的行；含个人信息时所有者要勾同意 */
export function canSubmit(p: ImportPreview, consent: boolean): boolean {
  if (blockingIssues(p).length || p.tooMany) return false;
  if (p.counts.create + p.counts.update === 0) return false;
  if (p.pii.needsConsent && p.pii.owner && !consent) return false;
  return true;
}

/** 提交按钮：导入 N 行 / 提交给所有者确认 */
export function submitLabel(p: ImportPreview): string {
  if (p.pii.needsConsent && !p.pii.owner) return t("提交给所有者确认");
  const n = p.counts.create + p.counts.update;
  return n === 1 ? t("导入 1 行") : t("导入 {n} 行", { n });
}

/** 同意书的一行（服务端写的源文案 + 参数） */
export const consentLineText = (l: ConsentLine) => t(l.key, l.params);

/** 不是所有者时的说明 */
export const waitingNote = (ownerName: string) =>
  ownerName ? t("这份文件含个人信息，要工作空间所有者（{owner}）同意后才能保存。提交后会通知 TA，同意后自动导入。", { owner: ownerName }) : t("这份文件含个人信息，要工作空间所有者同意后才能保存。提交后会通知所有者，同意后自动导入。");

/** 「让 Kumi 帮我对字段」：打开 Kumi 时预填的话（文件已经在首页附件里） */
export const assistantPrefill = (typeTitle: string, fileName: string) => t("帮我把附件「{file}」导入「{type}」：先预览，提出列和属性的对应关系，我确认后再导入。", { file: fileName, type: typeTitle });

/** 导入记录的状态 */
export function runStatusText(r: ImportRun): { label: string; tone: Tone } {
  switch (r.status) {
    case "pending_consent":
      return { label: t("等所有者同意"), tone: "warn" };
    case "running":
      return { label: t("导入中"), tone: "info" };
    case "done":
      return { label: t("已导入"), tone: "ok" };
    case "failed":
      return { label: t("中断了"), tone: "err" };
    case "rejected":
      return { label: t("所有者没有同意"), tone: "neutral" };
  }
}

/** 等待同意的导入：一句话说明是谁、什么文件、多少行、哪些个人信息列 */
export function pendingLine(r: ImportRun): string {
  return t("{who}要把「{file}」的 {rows} 行导入「{type}」，含个人信息：{columns}", {
    who: r.requestedByName || t("有成员"),
    file: r.file.name,
    rows: r.rows,
    type: r.typeTitle,
    columns: joinList(r.pii.map((c) => c.column)),
  });
}

/**
 * 「个人信息与同意」只列当前本体的条目（走查 11 S5：场景页列出别的本体的同意，还露属性标识）：
 * 本体自己的；场景页另加它引用的公共类型（数据导进的是公共类型）。
 */
export function consentInScope(rec: { ontologyId: string; type: string }, scope: { ontologyId: string; core?: { id: string; types: string[] } | null }): boolean {
  if (rec.ontologyId === scope.ontologyId) return true;
  return !!scope.core && rec.ontologyId === scope.core.id && scope.core.types.includes(rec.type);
}

/**
 * 同意记录的一句话：「达人」· 邮箱、真实姓名 · 来自「达人.csv」2 行。
 * marked 给了时：属性现在没标成个人信息的，句末写明按原样保存（走查 12 S5：同意列表上方写「只显示打码后的值」，店长却是明文）
 */
export function consentLine(c: ConsentRecord, propTitle: (type: string, prop: string) => string, marked?: (type: string, prop: string) => boolean): string {
  const props = joinList(c.scope.properties.map((p) => propTitle(c.scope.type, p)));
  const line = c.scope.kind === "upload_import" ? t("「{type}」· {props} · 来自「{file}」{rows} 行", { type: c.scope.typeTitle, props, file: c.scope.file ?? "", rows: c.scope.rows ?? 0 }) : t("「{type}」· {props}", { type: c.scope.typeTitle, props });
  const raw = marked ? c.scope.properties.filter((p) => !marked(c.scope.type, p)) : [];
  if (!raw.length) return line;
  if (raw.length === c.scope.properties.length) return t("{line} · 没标成个人信息，按原样保存，界面和 Agent 都能看到原值", { line });
  return t("{line} · {props}没标成个人信息，按原样保存，界面和 Agent 都能看到原值", { line, props: joinList(raw.map((p) => propTitle(c.scope.type, p))) });
}

/** 「N 项等所有者同意」：等同意的导入 + 草稿里还没同意的个人信息（按类型算，界面每个类型一行「查看并同意」） */
export function consentsWaiting(pending: number, uncovered: { path: string; params?: Record<string, unknown> }[]): number {
  return pending + new Set(uncovered.map((i) => String(i.params?.type ?? i.path))).size;
}

/** 撤回确认框的说明 */
export const revokeText = (c: ConsentRecord, propTitle: (type: string, prop: string) => string) =>
  t("撤回后，「{type}」里所有对象的{props}会立即清掉（同一类型还有别的同意覆盖这些属性时保留），Agent 和界面都再也看不到；其余数据保留。要再保存这些信息，得重新同意。", {
    type: c.scope.typeTitle,
    props: joinList(c.scope.properties.map((p) => propTitle(c.scope.type, p))),
  });

/** 映射下拉的选项：不导入 + 每个属性（主键、必填、个人信息标出来） */
export function propertyOptions(p: ImportPreview): { value: string; label: string }[] {
  return [
    { value: "", label: t("不导入") },
    ...p.type.properties.map((x) => ({
      value: x.name,
      label: [x.title, x.key ? t("import::主键") : x.required ? t("import::必填") : "", x.pii === "contact" || x.pii === "personal" ? t("import::个人信息") : ""].filter(Boolean).join(" · "),
    })),
  ];
}
