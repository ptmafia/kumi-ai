import { useEffect, useMemo, useState } from "react";
import { BookOpen, Boxes, FileText, Layers, Plus, Search, Users, X } from "lucide-react";
import { api } from "@/api";
import { SearchInput } from "@/components/SearchInput";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { liveQuery, loadOntology, queryObjects } from "@/features/ontology/api";
import { objectTitle, rangeOf, typeNeedsRange } from "@/features/ontology/objectsModel";
import { KIND_LABEL } from "@/features/assets/library";
import type { ObjectTypeDef, OntologyDef, SegmentDef } from "../../../shared/ontology/types.ts";
import type { PlanRef, RefSlot } from "../../../shared/plans/schema.ts";
import { recentContextRecords, searchSources } from "./api";

/** 挑中的一项 = 企划输入里的一条引用（intake.refs）；key 用来去重与显示 */
export type PickedRef = PlanRef & { key: string };
export const refKey = (r: Pick<PlanRef, "kind" | "id" | "title" | "type">) => `${r.kind}:${r.id ?? `${r.type ?? ""}/${r.title}`}`;

type Source = { kind: "search" } | { kind: "type"; type: ObjectTypeDef } | { kind: "segments" } | { kind: "assets" };
type Item = { ref: PlanRef; sub?: string };

/** 资产里能当素材的类型（页面、文件、表单、落地页、企划、设计规范） */
const ASSET_KINDS = ["page", "file", "form", "landing_page", "plan", "design_spec"] as const;
/** 实时对象没有存在库里：挑的时候留一份快照（只留业务字段，最多 20 个） */
function snapshot(row: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(row)
      .filter(([k, v]) => !k.startsWith("_") && v !== null && v !== undefined && v !== "")
      .slice(0, 20),
  );
}

/**
 * 从本体与 Kumi 资产里挑企划的素材（设计 §5.3「句子槽位从本体挑」、§10.3「有什么用什么」）：
 *   左边是来源——跨类型搜索、背景记录（主推、代言人、季节、竞品……这些背景类型）、本体里的对象类型、分群、Kumi 资产；
 *   右边是这个来源里的对象（多选）；下面是已挑的，每项可以写「参考它的哪部分」。本体里没有的可以直接写一个名字。
 *   挑中的对象由服务端按引用现取内容交给 AI（server/plans/refs.ts），实时对象没有编号时用挑选时的快照。
 * single：只挑一个（团队的「方法」背景记录）；contextOnly：只列背景记录。
 */
export function SourcePicker({
  open,
  onClose,
  title,
  description,
  slot,
  value,
  onChange,
  single,
  contextOnly,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  description: string;
  slot?: RefSlot;
  value: PickedRef[];
  onChange: (refs: PickedRef[]) => void;
  single?: boolean;
  contextOnly?: boolean;
}) {
  const [def, setDef] = useState<OntologyDef | null | "none">(null);
  const [source, setSource] = useState<Source>({ kind: "search" });
  const [q, setQ] = useState("");
  const [items, setItems] = useState<Item[] | null>(null);
  const [error, setError] = useState("");
  const [picked, setPicked] = useState<PickedRef[]>(value);
  const [typeFilter, setTypeFilter] = useState("");
  const [free, setFree] = useState("");

  useEffect(() => {
    if (!open) return;
    setPicked(value);
    setQ("");
    setFree("");
    setSource({ kind: "search" });
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  // 公共本体（发布过的那一版）：类型、背景类型、分群；没有或看不到时只能挑资产与直接写
  useEffect(() => {
    if (!open || def !== null) return;
    loadOntology("core")
      .then((d) => setDef(d.data.published ?? "none"))
      .catch(() => setDef("none"));
  }, [open, def]);
  const ontology = def && def !== "none" ? def : null;
  const types = useMemo(() => (ontology?.types ?? []).filter((x) => x.kind === "entity" && !x.retired), [ontology]);
  const contextTypes = types.filter((x) => x.context);
  const objectTypes = contextOnly ? [] : types.filter((x) => !x.context);
  const segments: SegmentDef[] = contextOnly ? [] : (ontology?.segments ?? []);
  const shownTypes = (list: ObjectTypeDef[]) => (typeFilter.trim() ? list.filter((x) => x.title.toLowerCase().includes(typeFilter.trim().toLowerCase())) : list);

  // 右边的列表：按来源与搜索词取（停顿 250ms 再取）
  useEffect(() => {
    if (!open) return;
    let alive = true;
    setError("");
    setItems(null);
    // 换了搜索词：取消还没回来的那次搜索
    const ac = new AbortController();
    const timer = setTimeout(async () => {
      try {
        let out: Item[] = [];
        const text = q.trim();
        if (source.kind === "search") {
          if (!text) {
            // 没写搜索词：全部背景类型里最近改过的背景记录，帮人想起团队记过什么
            const hits = await recentContextRecords();
            out = hits.map((h) => ({ ref: { kind: "object", id: h.oid, type: h.type, title: h.title }, sub: h.typeTitle }));
          } else if (Array.from(text).length < 2) {
            out = [];
          } else {
            const hits = await searchSources(text, ac.signal);
            out = hits.filter((h) => !contextOnly || contextTypes.some((c) => c.name === h.type)).map((h) => ({ ref: { kind: "object", id: h.oid, type: h.type, title: h.title }, sub: h.typeTitle }));
          }
        } else if (source.kind === "type") {
          const ty = source.type;
          if (ty.origin === "native") {
            const r = await queryObjects(ty.name, { where: text ? { [ty.titleProperty]: { contains: text } } : {}, limit: 50 });
            out = r.rows.map((row) => ({ ref: { kind: "object", id: row._oid, type: ty.name, title: objectTitle(ty, row) } }));
          } else {
            const r = await liveQuery(ty.name, { q: text, limit: 50, ...(typeNeedsRange(ty) ? rangeOf("last_30_days") : {}) });
            out = r.rows.map((row) => ({ ref: { kind: "object", ...(row._oid ? { id: row._oid } : { fields: snapshot(row) }), type: ty.name, title: objectTitle(ty, row) } }));
          }
        } else if (source.kind === "segments") {
          out = segments
            .filter((s) => !text || s.title.toLowerCase().includes(text.toLowerCase()))
            .map((s) => ({ ref: { kind: "object", type: "segment", title: s.title, fields: { segment: s.name, on: s.on, ...(s.description ? { description: s.description } : {}), where: s.where } }, sub: s.description }));
        } else {
          const p = new URLSearchParams({ kind: ASSET_KINDS.join(","), flat: "1", limit: "40" });
          if (text) p.set("q", text);
          const r = await api<{ items: { id: string; kind: string; name: string }[] }>(`/assets?${p}`);
          out = r.items.map((a) => ({ ref: { kind: "asset", id: a.id, type: a.kind, title: a.name }, sub: KIND_LABEL[a.kind as keyof typeof KIND_LABEL] ?? a.kind }));
        }
        if (alive) setItems(out);
      } catch (e) {
        if (alive && !ac.signal.aborted) {
          setItems([]);
          setError((e as Error).message);
        }
      }
    }, 250);
    return () => {
      alive = false;
      ac.abort();
      clearTimeout(timer);
    };
  }, [open, source, q, def]); // eslint-disable-line react-hooks/exhaustive-deps

  const has = (r: PlanRef) => picked.some((p) => p.key === refKey(r));
  const toggle = (r: PlanRef) => {
    const key = refKey(r);
    if (has(r)) setPicked(picked.filter((p) => p.key !== key));
    else setPicked(single ? [{ ...r, key, ...(slot ? { slot } : {}) }] : [...picked, { ...r, key, ...(slot ? { slot } : {}) }]);
  };
  const addFree = () => {
    const title = free.trim();
    if (!title) return;
    const r: PlanRef = { kind: "object", type: "text", title, fields: { title } };
    if (!has(r)) setPicked(single ? [{ ...r, key: refKey(r), ...(slot ? { slot } : {}) }] : [...picked, { ...r, key: refKey(r), ...(slot ? { slot } : {}) }]);
    setFree("");
  };
  const setNote = (key: string, note: string) => setPicked(picked.map((p) => (p.key === key ? { ...p, note } : p)));

  const sourceButton = (s: Source, label: string, Icon: typeof Search, key: string) => {
    const on = source.kind === s.kind && (s.kind !== "type" || (source.kind === "type" && source.type.name === s.type.name));
    return (
      <button
        key={key}
        type="button"
        onClick={() => (setSource(s), setQ(""))}
        aria-pressed={on}
        data-plan-source={key}
        className={cn("relative hit-area flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-ui outline-none transition-colors duration-fast hover:bg-hover focus-visible:shadow-focus", on ? "bg-selected font-medium text-ink" : "text-ink-2")}
      >
        <Icon aria-hidden className="size-3.5 shrink-0 text-ink-3" />
        <span className="min-w-0 flex-1 truncate">{label}</span>
      </button>
    );
  };

  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent size="xl" data-plan-source-picker>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <DialogBody>
          <div className="grid min-h-[320px] grid-cols-1 gap-3 sm:grid-cols-[200px_minmax(0,1fr)]">
            <nav aria-label={t("素材从哪来")} className="flex max-h-[360px] flex-col gap-0.5 overflow-y-auto pr-1">
              {sourceButton({ kind: "search" }, contextOnly ? t("全部背景记录") : t("搜索全部"), Search, "search")}
              {types.length > 12 && <Input className="my-1 h-7 text-caption" value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)} placeholder={t("找类型")} aria-label={t("找类型")} />}
              {contextTypes.length > 0 && <p className="m-0 mt-2 px-2 text-micro text-ink-3">{t("背景记录")}</p>}
              {shownTypes(contextTypes).map((ty) => sourceButton({ kind: "type", type: ty }, ty.title, BookOpen, ty.name))}
              {objectTypes.length > 0 && <p className="m-0 mt-2 px-2 text-micro text-ink-3">{t("本体对象")}</p>}
              {shownTypes(objectTypes).map((ty) => sourceButton({ kind: "type", type: ty }, ty.title, Boxes, ty.name))}
              {segments.length > 0 && sourceButton({ kind: "segments" }, t("分群"), Users, "segments")}
              {!contextOnly && (
                <>
                  <p className="m-0 mt-2 px-2 text-micro text-ink-3">{t("Kumi 资产")}</p>
                  {sourceButton({ kind: "assets" }, t("页面、文件、表单、落地页…"), FileText, "assets")}
                </>
              )}
              {def === "none" && <p className="m-0 mt-2 px-2 text-caption text-ink-3">{t("本体还没有发布，或你看不到它：可以挑 Kumi 资产，或者直接写一个名字。")}</p>}
            </nav>
            <div className="flex min-w-0 flex-col gap-2">
              <SearchInput value={q} onChange={setQ} placeholder={source.kind === "search" ? t("按名字找商品、活动、分群、背景……") : t("按名称搜索")} className="w-full" />
              <div className="min-h-0 flex-1 overflow-y-auto rounded-md border border-border-soft" style={{ maxHeight: 300 }} role="group" aria-label={t("可以挑的")}>
                {items === null ? (
                  <div className="flex flex-col gap-2 p-3" aria-label={t("加载中…")}>
                    <Skeleton className="h-6" />
                    <Skeleton className="h-6" />
                    <Skeleton className="h-6" />
                  </div>
                ) : error ? (
                  <p role="alert" className="m-0 p-3 text-caption text-err-fg">
                    {t("没取到：{error}", { error })}
                  </p>
                ) : items.length === 0 ? (
                  <p className="m-0 p-3 text-caption text-ink-3">{source.kind === "search" && q.trim() && Array.from(q.trim()).length < 2 ? t("再多写一个字再搜") : q.trim() ? t("没有匹配「{q}」的，可以在下面直接写一个", { q: q.trim() }) : source.kind === "search" ? t("还没有背景记录。输入名字找本体里的对象，或者从左边按类型挑") : t("这里还没有内容")}</p>
                ) : (
                  <ul className="m-0 list-none p-1">
                    {items.map((it) => {
                      const key = refKey(it.ref);
                      const on = has(it.ref);
                      return (
                        <li key={key}>
                          <label className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 hover:bg-hover">
                            <Checkbox checked={on} onCheckedChange={() => toggle(it.ref)} aria-label={it.ref.title} />
                            <span className="min-w-0 flex-1 truncate text-ui text-ink">{it.ref.title}</span>
                            {it.sub && <span className="max-w-40 shrink-0 truncate text-caption text-ink-3">{it.sub}</span>}
                          </label>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
              <div className="flex items-center gap-2">
                <Input
                  value={free}
                  onChange={(e) => setFree(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      addFree();
                    }
                  }}
                  placeholder={t("本体里没有？直接写一个名字")}
                  aria-label={t("直接写一个名字")}
                  className="h-8 min-w-0 flex-1"
                />
                <Button variant="secondary" size="sm" onClick={addFree} disabled={!free.trim()}>
                  <Plus />
                  {t("加上")}
                </Button>
              </div>
            </div>
          </div>
          {picked.length > 0 && (
            <section aria-label={t("已挑的")} className="flex flex-col gap-1.5 border-t border-divider pt-3">
              <p className="m-0 text-caption text-ink-2">{t("已挑 {n} 项 · 可以写参考它的哪部分", { n: picked.length })}</p>
              <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
                {picked.map((p) => (
                  <li key={p.key} className="flex items-center gap-2">
                    <span className="flex max-w-56 min-w-0 shrink-0 items-center gap-1.5 text-ui text-ink">
                      {p.kind === "asset" ? <FileText aria-hidden className="size-3.5 shrink-0 text-ink-3" /> : p.type === "segment" ? <Users aria-hidden className="size-3.5 shrink-0 text-ink-3" /> : <Layers aria-hidden className="size-3.5 shrink-0 text-ink-3" />}
                      <span className="truncate">{p.title}</span>
                    </span>
                    <Input value={p.note ?? ""} onChange={(e) => setNote(p.key, e.target.value)} placeholder={t("参考它的哪部分（可选），例如「只看成分」")} aria-label={t("「{name}」参考哪部分", { name: p.title })} className="h-7 min-w-0 flex-1 text-caption" maxLength={600} />
                    <Button variant="ghost" size="icon-sm" aria-label={t("移除「{name}」", { name: p.title })} onClick={() => setPicked(picked.filter((x) => x.key !== p.key))}>
                      <X />
                    </Button>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </DialogBody>
        <DialogFooter>
          <Button variant="secondary" onClick={onClose}>
            {t("取消")}
          </Button>
          <Button onClick={() => (onChange(picked), onClose())} data-plan-source-done>
            {picked.length ? t("用这 {n} 项", { n: picked.length }) : t("确定")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
