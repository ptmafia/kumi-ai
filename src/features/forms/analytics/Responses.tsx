import { useEffect, useState } from "react";
import { ArrowUpRight, Trash2 } from "lucide-react";
import type { ResponseDetail, ResponseRow } from "../../../../shared/forms/api.ts";
import { LOCALE_NAMES, isLocale } from "../../../../shared/forms/form.ts";
import { go } from "@/app/useRoute";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Drawer } from "@/components/Drawer";
import { StatusPill } from "@/components/StatusPill";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatDuration, formatFullTime } from "@/lib/format";
import { t } from "@/lib/i18n";
import { deleteResponse, formResponses, responseDetail } from "../api";
import { deviceLabel, sourceLabel } from "./FilterBar";

/** 从站内触达的弹窗里提交的：写是哪条（看不到那条时只写「站内触达」） */
const onsiteSource = (o: { name: string | null }) => (o.name ? t("站内触达「{name}」", { name: o.name }) : t("站内触达"));

const localeName = (l: string) => (isLocale(l) ? LOCALE_NAMES[l] : l || "—");

/** 单份答卷：按当前筛选列出（游标分页，每次 50 份），点开看每道题的答案；有编辑权限的可以删除 */
export function Responses({ formId, query, canEdit, onChanged }: { formId: string; query: string; canEdit: boolean; onChanged: () => void }) {
  const [rows, setRows] = useState<ResponseRow[] | null>(null);
  const [total, setTotal] = useState(0);
  const [cursor, setCursor] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    setRows(null);
    setError("");
    formResponses(formId, query)
      .then((r) => {
        if (!alive) return;
        setRows(r.items);
        setTotal(r.total);
        setCursor(r.nextCursor);
      })
      .catch((e) => alive && setError((e as Error).message));
    return () => {
      alive = false;
    };
  }, [formId, query]);
  const more = async () => {
    if (!cursor) return;
    setLoading(true);
    try {
      const r = await formResponses(formId, query, cursor);
      setRows((x) => [...(x ?? []), ...r.items]);
      setCursor(r.nextCursor);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  };
  if (error)
    return (
      <p role="alert" className="m-0 text-ui text-err-fg">
        {t("答卷没取到：{error}", { error })}
      </p>
    );
  if (!rows)
    return (
      <div className="flex flex-col gap-2">
        <Skeleton className="h-9" />
        <Skeleton className="h-9" />
        <Skeleton className="h-9" />
      </div>
    );
  if (!rows.length) return <p className="m-0 py-10 text-center text-ui text-ink-3">{t("没有符合条件的答卷。")}</p>;
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <p className="m-0 text-caption text-ink-3 tabular-nums">{t("共 {n} 份", { n: total })}</p>
      <div className="min-w-0 overflow-x-auto rounded-lg border border-border-soft bg-surface">
        <Table data-analytics-responses>
          <TableHeader>
            <TableRow>
              <TableHead>{t("提交时间")}</TableHead>
              <TableHead>{t("状态")}</TableHead>
              <TableHead>{t("来源")}</TableHead>
              <TableHead>{t("设备")}</TableHead>
              <TableHead>{t("语言")}</TableHead>
              <TableHead className="text-right">{t("用时")}</TableHead>
              <TableHead className="text-right">NPS</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((r) => (
              <TableRow key={r.id} className="cursor-pointer" onClick={() => setOpen(r.id)}>
                <TableCell className="whitespace-nowrap tabular-nums">
                  <button type="button" className="relative hit-area rounded-xs text-left text-ink outline-none hover:underline focus-visible:shadow-focus" onClick={() => setOpen(r.id)}>
                    {formatFullTime(r.updatedAt)}
                  </button>
                </TableCell>
                <TableCell>
                  {r.status === "complete" ? <StatusPill tone="ok">{t("已完成")}</StatusPill> : <StatusPill tone="neutral">{t("停在第 {n} 步", { n: r.lastStep })}</StatusPill>}
                </TableCell>
                <TableCell className="max-w-56 truncate whitespace-nowrap" title={r.onsite ? onsiteSource(r.onsite) : undefined}>
                  {r.onsite ? onsiteSource(r.onsite) : sourceLabel(r.source)}
                </TableCell>
                <TableCell className="whitespace-nowrap">{deviceLabel(r.device)}</TableCell>
                <TableCell className="whitespace-nowrap">{localeName(r.locale)}</TableCell>
                <TableCell className="text-right whitespace-nowrap tabular-nums">{r.durationMs === null ? "—" : formatDuration(r.durationMs)}</TableCell>
                <TableCell className="text-right tabular-nums">{r.nps ?? "—"}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      {cursor && (
        <div>
          <Button variant="secondary" size="sm" disabled={loading} onClick={() => void more()}>
            {t("再加载 50 份")}
          </Button>
        </div>
      )}
      <ResponseDrawer
        formId={formId}
        id={open}
        canEdit={canEdit}
        onClose={() => setOpen(null)}
        onDeleted={(rid) => {
          setRows((x) => x?.filter((r) => r.id !== rid) ?? null);
          setTotal((n) => Math.max(0, n - 1));
          setOpen(null);
          onChanged();
        }}
      />
    </div>
  );
}

function ResponseDrawer({ formId, id, canEdit, onClose, onDeleted }: { formId: string; id: string | null; canEdit: boolean; onClose: () => void; onDeleted: (id: string) => void }) {
  const [d, setD] = useState<ResponseDetail | null>(null);
  const [error, setError] = useState("");
  const [confirm, setConfirm] = useState(false);
  useEffect(() => {
    if (!id) return;
    let alive = true;
    setD(null);
    setError("");
    responseDetail(formId, id)
      .then((r) => alive && setD(r))
      .catch((e) => alive && setError((e as Error).message));
    return () => {
      alive = false;
    };
  }, [formId, id]);
  return (
    <Drawer
      open={!!id}
      onClose={onClose}
      eyebrow={t("答卷")}
      title={d ? formatFullTime(d.updatedAt) : t("答卷")}
      description={d ? [d.status === "complete" ? t("已完成") : t("停在第 {n} 步", { n: d.lastStep }), d.onsite ? onsiteSource(d.onsite) : sourceLabel(d.source), deviceLabel(d.device), localeName(d.locale), t("第 {v} 版", { v: d.version })].join(" · ") : undefined}
      width={520}
      footerStart={
        canEdit && d ? (
          <Button variant="danger-soft" size="sm" onClick={() => setConfirm(true)}>
            <Trash2 />
            {t("删除这份答卷")}
          </Button>
        ) : undefined
      }
      footer={
        d?.objectId ? (
          <Button variant="secondary" size="sm" onClick={() => go({ name: "ontologyCore", tab: "objects", type: "form_response", oid: d.objectId! })}>
            <ArrowUpRight />
            {t("在本体里查看")}
          </Button>
        ) : undefined
      }
    >
      {error ? (
        <p role="alert" className="m-0 text-ui text-err-fg">
          {error}
        </p>
      ) : !d ? (
        <div className="flex flex-col gap-2">
          <Skeleton className="h-12" />
          <Skeleton className="h-12" />
        </div>
      ) : (
        <dl className="m-0 flex flex-col divide-y divide-divider" data-response-detail>
          {d.items.map((it) => (
            <div key={it.questionId} className="flex min-w-0 flex-col gap-0.5 py-2.5">
              <dt className="text-caption text-ink-3">
                {it.title || it.key}
                {it.deleted && <span className="ml-1.5 text-micro">{t("（已删除的题）")}</span>}
              </dt>
              <dd className="m-0 text-ui break-words whitespace-pre-wrap text-ink">{it.display || <span className="text-ink-4">{t("没有作答")}</span>}</dd>
            </div>
          ))}
          {Object.keys(d.meta).length > 0 && (
            <div className="flex min-w-0 flex-col gap-1 py-2.5">
              <dt className="text-caption text-ink-3">{t("提交时的页面信息")}</dt>
              <dd className="m-0 flex flex-col gap-0.5 text-caption text-ink-2">
                {Object.entries(d.meta).map(([k, v]) => (
                  <span key={k} className="break-all">
                    <span className="text-ink-3">{k}</span> {v}
                  </span>
                ))}
              </dd>
            </div>
          )}
        </dl>
      )}
      {confirm && d && (
        <ConfirmDialog
          open
          onClose={() => setConfirm(false)}
          title={t("删除这份答卷？")}
          description={t("答卷从分析和导出里永久删除，本体里对应的「表单答卷」对象也一起删除。这一步不能撤销。")}
          confirmLabel={t("删除")}
          tone="danger"
          onConfirm={async () => {
            await deleteResponse(formId, d.id);
            onDeleted(d.id);
          }}
        />
      )}
    </Drawer>
  );
}
