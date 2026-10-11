import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, Link2 } from "lucide-react";
import { toast } from "sonner";
import { SearchInput } from "@/components/SearchInput";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { t } from "@/lib/i18n";
import { PLATFORM_LABELS } from "../../../shared/ontology/labels.ts";
import type { ObjectTypeDef, OntologyDef, Platform } from "../../../shared/ontology/types.ts";
import { createLink, liveQuery, queryObjects } from "./api";
import { problemOf, type Problem } from "./metricsModel";
import { COUNT_OBJ, LINK_PICK_MAX, objectTitle, rangeOf, singlePeer, typeNeedsRange, type ManualLink } from "./objectsModel";
import { UserText } from "./parts";
import { ProblemNote } from "./ProblemNote";
import { msg } from "../../../shared/i18n/index.ts";
import type { ObjectRow } from "./types";

type Result = { oid: string; title: string; ok: boolean; error?: string };

/**
 * 添加关联（计划 M1-10）：搜对端类型的对象（来自集成的按名称实时查，团队维护的查已存对象），多选（一次最多 50 个），
 * 保存时逐个建关系；违反基数或验证规则（例如「一个营销活动最多 50 个广告活动」）的逐条写原因，其余照常建好。
 */
export function LinkPicker({
  link,
  self,
  linked,
  def,
  core,
  onClose,
  onDone,
}: {
  link: ManualLink;
  self: { oid: string; title: string };
  linked: string[];
  def: OntologyDef;
  core: OntologyDef | null;
  onClose: () => void;
  onDone: () => void;
}) {
  const peer: ObjectTypeDef | null = useMemo(() => {
    const own = def.types.find((x) => x.name === link.peerType || link.peerType.endsWith(`.${x.name}`));
    return own ?? core?.types.find((x) => x.name === link.peerType) ?? null;
  }, [def, core, link.peerType]);
  const [q, setQ] = useState("");
  const [rows, setRows] = useState<ObjectRow[] | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [picked, setPicked] = useState<Map<string, string>>(new Map());
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState<Result[] | null>(null);
  const [tick, setTick] = useState(0);
  const already = new Set(linked);
  const single = singlePeer(link);
  const room = single ? (already.size ? 0 : 1) : LINK_PICK_MAX;

  useEffect(() => {
    if (!peer) return;
    let stale = false;
    const timer = setTimeout(() => {
      setProblem(null);
      const find =
        peer.origin === "native"
          ? queryObjects(link.peerType, {
              where: q.trim() ? { [peer.titleProperty]: { contains: q.trim() } } : {},
              limit: 100,
            }).then((r) => ({ rows: r.rows, truncated: !!r.nextCursor }))
          : liveQuery(link.peerType, {
              q: q.trim(),
              limit: 200,
              ...(typeNeedsRange(peer) ? rangeOf("last_30_days") : {}),
            }).then((r) => ({
              rows: r.rows,
              truncated: r.truncated || r.rows.length >= 200,
            }));
      find.then(
        (r) => {
          if (stale) return;
          setRows(r.rows);
          setTruncated(r.truncated);
        },
        (e) => {
          if (stale) return;
          setRows([]);
          setProblem(problemOf(e as never));
        },
      );
    }, 300);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [q, peer, link.peerType, tick]);

  const toggle = (r: ObjectRow, on: boolean) => {
    const next = new Map(single ? [] : picked);
    if (on) next.set(r._oid, objectTitle(peer!, r));
    else next.delete(r._oid);
    setPicked(next);
  };
  const selectable = (rows ?? []).filter((r) => !already.has(r._oid));
  const selectAll = () => {
    const next = new Map(picked);
    for (const r of selectable) {
      if (next.size >= room) break;
      next.set(r._oid, objectTitle(peer!, r));
    }
    setPicked(next);
  };

  const save = async () => {
    setBusy(true);
    const out: Result[] = [];
    for (const [oid, title] of picked) {
      try {
        await (link.dir === "out" ? createLink(link.link, self.oid, oid) : createLink(link.link, oid, self.oid));
        out.push({ oid, title, ok: true });
      } catch (e) {
        out.push({ oid, title, ok: false, error: (e as Error).message });
      }
    }
    setBusy(false);
    const ok = out.filter((x) => x.ok).length;
    if (ok) onDone();
    if (out.every((x) => x.ok)) {
      toast.success(t("已关联 {n} 个", { n: ok }));
      onClose();
      return;
    }
    setResults(out);
    setPicked(new Map(out.filter((x) => !x.ok).map((x) => [x.oid, x.title])));
  };

  const failed = results?.filter((x) => !x.ok) ?? [];
  return (
    <Dialog open onOpenChange={(v) => !v && !busy && onClose()}>
      <DialogContent size="lg" data-ontology-link-picker={link.link}>
        <DialogHeader>
          <DialogTitle>
            <span data-user-content>
              {self.title} · {link.title} {link.peerTitle}
            </span>
          </DialogTitle>
          <DialogDescription>
            {single ? (
              <UserText source={msg("这一侧只能关联一个{peer}。")} params={{ peer: link.peerTitle }} />
            ) : (
              <UserText source={msg("选好要关联的{peer}，一次最多 {max} 个。")} params={{ peer: link.peerTitle, max: LINK_PICK_MAX }} />
            )}{" "}
            {peer && peer.origin !== "native" ? t("按名称实时查询，用你自己的集成凭据。") : ""}
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-3">
          <SearchInput value={q} onChange={setQ} placeholder={t("按名称搜索")} aria-label={t("搜索")} autoFocus />
          {single && already.size > 0 && <p className="m-0 text-caption text-ink-3">{t("已经关联了一个；要换，先在抽屉里解除现有的关联。")}</p>}
          {results && failed.length > 0 && (
            <Alert variant="destructive" data-ontology-link-failures>
              <AlertTriangle />
              <AlertDescription className="flex flex-col gap-1">
                <span>
                  {t("关联好了 {ok} 个，{failed} 个没关联上：", {
                    ok: results.length - failed.length,
                    failed: failed.length,
                  })}
                </span>
                <ul className="m-0 list-disc pl-5">
                  {failed.map((f) => (
                    <li key={f.oid}>
                      <span data-user-content>
                        {t("{name}：{reason}", {
                          name: f.title,
                          reason: f.error ?? "",
                        })}
                      </span>
                    </li>
                  ))}
                </ul>
              </AlertDescription>
            </Alert>
          )}
          {problem && <ProblemNote tone="error" problems={[problem]} def={def} core={core} onRetry={() => setTick(tick + 1)} />}
          {!peer ? (
            <p className="m-0 text-ui text-ink-3">{t("找不到对端类型的定义。")}</p>
          ) : rows === null ? (
            <Skeleton className="h-40" />
          ) : !rows.length && !problem ? (
            <p className="m-0 text-ui text-ink-3">
              {q ? <UserText source={msg("没有名称包含「{q}」的{peer}。")} params={{ q, peer: link.peerTitle }} /> : <UserText source={msg("还没有{peer}。")} params={{ peer: link.peerTitle }} />}
            </p>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2 text-caption text-ink-3">
                <span aria-live="polite">{COUNT_OBJ.selected(picked.size)}</span>
                {!single && selectable.length > 0 && (
                  <Button variant="link" size="sm" className="h-auto p-0" disabled={picked.size >= room} onClick={selectAll}>
                    {t("全选当前结果")}
                  </Button>
                )}
                {truncated && <span>{t("只显示了前一部分，输入名称缩小范围。")}</span>}
              </div>
              <ul className="m-0 flex max-h-80 list-none flex-col overflow-y-auto rounded-lg border border-border-soft p-0">
                {rows.map((r) => {
                  const done = already.has(r._oid);
                  const on = done || picked.has(r._oid);
                  const full = !on && picked.size >= room && !single;
                  return (
                    <li key={r._oid} className="border-b border-divider last:border-b-0">
                      <label className="flex cursor-pointer items-center gap-3 px-3 py-2 text-ui has-disabled:cursor-default">
                        <Checkbox checked={on} disabled={done || full || (single && already.size > 0)} onCheckedChange={(v) => toggle(r, v === true)} data-ontology-pick={r._oid} />
                        <span data-user-content className="min-w-0 flex-1 truncate text-ink">
                          {objectTitle(peer, r)}
                        </span>
                        {done && <span className="shrink-0 text-caption text-ink-3">{t("已关联")}</span>}
                        {!done && r._platform ? <span className="shrink-0 text-caption text-ink-3">{PLATFORM_LABELS[r._platform as Platform] || String(r._platform)}</span> : null}
                      </label>
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </DialogBody>
        <DialogFooter>
          <Button variant="secondary" disabled={busy} onClick={onClose}>
            {t("取消")}
          </Button>
          <Button disabled={busy || !picked.size} onClick={() => void save()} data-ontology-link-save>
            {busy ? <Spinner aria-hidden className="size-3.5" /> : <Link2 />}
            {busy ? t("正在关联…") : picked.size ? t("关联 {n} 个", { n: picked.size }) : t("关联")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
