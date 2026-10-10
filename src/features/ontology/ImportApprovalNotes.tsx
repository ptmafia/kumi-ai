import { AlertTriangle, ShieldCheck } from "lucide-react";
import { t } from "@/lib/i18n";
import { consentLineText, countsLine, rowErrorText, waitingNote, type ConsentLine, type ImportCounts, type ImportMapping, type PiiColumn, type RowError } from "./importModel";

/** 上传导入确认卡的数据（server/ontology/import-tools.ts 的 importPreviewView：data.ontologyImport） */
export type ImportApprovalData = {
  file: string;
  rows: number;
  type: string;
  ontology: string;
  /** 模型给的对应关系（确认卡上改了没有，跟它比） */
  mapping: ImportMapping;
  properties: { name: string; title: string; pii: string; key: boolean; required: boolean }[];
  columns: { column: string; samples: string[]; looksPersonal: boolean }[];
  counts: ImportCounts;
  errors: RowError[];
  pii: { columns: PiiColumn[]; text: ConsentLine[]; owner: boolean; ownerName: string } | null;
};

/**
 * 导入数据（import_objects）的确认卡：要导入什么、每列对应哪个属性（随卡片上的修改实时变）、计数与有问题的行、个人信息的同意书。
 * 改了对应关系后，计数是改之前的预览；执行时会按改后的重新校验。
 */
export function ImportApprovalNotes({ data, args }: { data: ImportApprovalData; args: Record<string, unknown> }) {
  const mapping = (args.mapping ?? {}) as ImportMapping;
  const norm = (m: ImportMapping) => JSON.stringify(Object.fromEntries(Object.entries(m ?? {}).map(([k, v]) => [k, v || null]).sort()));
  const edited = norm(mapping) !== norm(data.mapping);
  const title = (name: string | null | undefined) => (name ? (data.properties.find((p) => p.name === name)?.title ?? name) : "");
  return (
    <div className="flex min-w-0 flex-col gap-2" data-ontology-import-approval>
      <p className="m-0 text-ui break-words text-ink">{t("把「{file}」的 {rows} 行导入「{type}」", { file: data.file, rows: data.rows, type: data.type })}</p>
      <p className="m-0 text-caption text-ink-2">
        {edited ? t("改过对应关系：执行时按改后的重新校验") : t("预览：{counts}", { counts: countsLine(data.counts) })}
      </p>
      <ul aria-label={t("列和属性的对应关系")} className="m-0 flex list-none flex-col divide-y divide-divider rounded-md border border-warn-border bg-surface p-0 text-caption">
        {data.columns.map((c) => {
          const to = title(mapping[c.column]);
          return (
            <li key={c.column} className="flex min-w-0 flex-wrap items-baseline gap-x-2 px-2.5 py-1.5">
              <span data-user-content className="min-w-0 font-medium break-words text-ink">
                {c.column}
              </span>
              <span aria-hidden className="text-ink-3">
                →
              </span>
              <span data-user-content={to ? true : undefined} className={to ? "text-ink" : "text-ink-3"}>
                {to || t("不导入")}
              </span>
              {c.samples.length > 0 && (
                <span data-user-content className="min-w-0 truncate text-ink-3">
                  {t("例如 {samples}", { samples: c.samples.slice(0, 2).join(" · ") })}
                </span>
              )}
            </li>
          );
        })}
      </ul>
      {data.errors.length > 0 && (
        <ul aria-label={t("有问题的行")} className="m-0 flex list-none flex-col gap-0.5 p-0">
          {data.errors.slice(0, 3).map((e, k) => (
            <li key={k} className="flex items-start gap-1.5 text-caption break-words text-warn-fg">
              <AlertTriangle aria-hidden className="mt-0.5 size-3.5 shrink-0" />
              {rowErrorText(e)}
            </li>
          ))}
          <li className="text-caption text-ink-3">{t("有问题的行导入时会跳过，其余照常导入")}</li>
        </ul>
      )}
      {data.pii && (
        <section aria-label={t("个人信息")} className="flex flex-col gap-1.5 rounded-md border border-warn-border bg-surface px-3 py-2">
          <h4 className="m-0 flex items-center gap-1.5 text-ui font-semibold text-ink">
            <ShieldCheck aria-hidden className="size-4 text-warn-fg" />
            {t("含个人信息 · 要工作空间所有者同意才能保存")}
          </h4>
          <ul className="m-0 flex list-disc flex-col gap-0.5 pl-5 text-caption break-words text-ink-2">
            {data.pii.text.map((l, k) => (
              <li key={k}>{consentLineText(l)}</li>
            ))}
          </ul>
          <p className="m-0 text-caption font-medium text-ink">{data.pii.owner ? t("你是工作空间所有者：允许执行即表示你同意保存这些个人信息。") : waitingNote(data.pii.ownerName)}</p>
        </section>
      )}
    </div>
  );
}
