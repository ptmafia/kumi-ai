import { useState } from "react";
import { toast } from "sonner";
import { AlertTriangle, BookOpenCheck, ExternalLink, PencilLine, RotateCw, Sparkles } from "lucide-react";
import { Segmented } from "@/components/ui/segmented";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { go } from "@/app/useRoute";
import { t } from "@/lib/i18n";
import { SOURCE_KINDS, type SourceClaim, type SourceKind } from "../../../../shared/plans/sources.ts";
import type { FacetCard, OutlineSection, Persona, PlanPoint } from "../../../../shared/plans/schema.ts";
import { applyAi, type PlanAiTask, type RefineTarget } from "../api";
import { FACET_TITLE, LEVEL_LABEL, pointTitle, ringArcs, ringLabel, SOURCE_KIND_COLOR, SOURCE_KIND_LABEL } from "../model";
import type { AiEntry } from "../usePlanAi";
import type { TextTarget } from "./context";

/** 后台任务失败时的一句话；没有模型连接时带去设置的入口 */
export function TaskFailure({ task, onRetry }: { task: PlanAiTask; onRetry?: () => void }) {
  const noModel = task.code === "no_model";
  return (
    <div role="alert" className="flex flex-wrap items-center gap-2 rounded-md bg-err-surface px-3 py-2 text-caption text-err-fg">
      <AlertTriangle aria-hidden className="size-3.5 shrink-0" />
      <span className="min-w-0 flex-1">{task.error || t("AI 没有完成")}</span>
      {noModel ? (
        <Button size="sm" variant="secondary" onClick={() => go({ name: "settings", tab: "models" })}>
          {t("去配模型")}
        </Button>
      ) : (
        onRetry && (
          <Button size="sm" variant="secondary" onClick={onRetry}>
            <RotateCw />
            {t("重试")}
          </Button>
        )
      )}
    </div>
  );
}

function Running({ text }: { text: string }) {
  return (
    <div role="status" className="flex items-center gap-2 rounded-md bg-surface-2 px-3 py-3 text-caption text-ink-2">
      <Spinner className="size-3.5" />
      <span className="min-w-0 flex-1">{text}</span>
      <span className="text-ink-3">{t("可以先关掉，做好了在顶栏「AI 结果」里看")}</span>
    </div>
  );
}

const pts = (rows: PlanPoint[]) => (
  <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
    {rows.map((p, i) => (
      <li key={i} className="text-caption">
        <span className="font-medium text-ink-2">{pointTitle(p)}</span>
        {p.point && <span className="ml-1 text-ink">{p.point}</span>}
        <span className="block whitespace-pre-wrap text-ink-2">{p.details || [p.proof, p.edge].filter(Boolean).join(" · ")}</span>
      </li>
    ))}
  </ul>
);
/** 一张卡 / 一栏 / 一块的样子（修改前后对照用） */
export function ValueView({ target, value }: { target: RefineTarget; value: unknown }) {
  if (!value) return <span className="text-caption text-ink-4">—</span>;
  if (target.kind === "persona") {
    const p = value as Persona;
    return (
      <div className="flex flex-col gap-1.5">
        <span className="text-ui font-medium text-ink">{p.name}</span>
        {pts(p.analysis)}
      </div>
    );
  }
  if (target.kind === "card") {
    const c = value as FacetCard;
    return (
      <div className="flex flex-col gap-1.5">
        <span className="text-ui font-medium text-ink">{FACET_TITLE[c.facet]?.() ?? c.title}</span>
        {c.summary && <p className="m-0 text-caption text-ink">{c.summary}</p>}
        {pts(c.points)}
      </div>
    );
  }
  if (target.kind === "section") {
    const s = value as OutlineSection;
    return (
      <div className="flex flex-col gap-1">
        <span className="text-ui font-medium text-ink">{s.name}</span>
        <span className="text-caption text-ink">{s.copy.headline}</span>
        <span className="whitespace-pre-wrap text-caption text-ink-2">{s.copy.description}</span>
      </div>
    );
  }
  return pts(value as PlanPoint[]);
}

/**
 * 单卡 / 单栏 AI 修改（设计 §5.3；照 Ptengine「AIで修正」）：写一句要怎么改（可以留空），选 1 或 3 个版本；
 * 结果与现在的对照，选一版「用这一版」才写进定稿（一笔可撤回的修订）。发起之后那一项在别处改过，应用会被拒（不覆盖别人的改动）。
 */
export function RefineDialog({
  open,
  onClose,
  title,
  target,
  current,
  entry,
  onStart,
  onApplied,
  planId,
}: {
  planId: string;
  open: boolean;
  onClose: () => void;
  title: string;
  target: RefineTarget;
  current: unknown;
  entry: AiEntry | null;
  onStart: (input: Record<string, unknown>) => Promise<void>;
  onApplied: (taskId: string, rev: number, draft: unknown) => void;
}) {
  const [instruction, setInstruction] = useState("");
  const [versions, setVersions] = useState<"1" | "3">("1");
  const [pick, setPick] = useState(0);
  const [busy, setBusy] = useState(false);
  const task = entry?.task ?? null;
  const result = task?.status === "done" && task.result?.op === "refine" ? task.result : null;
  const start = async () => {
    setBusy(true);
    try {
      await onStart({ target, instruction: instruction.trim(), versions: Number(versions) });
      setPick(0);
    } catch (e) {
      toast.error(t("没能开始：{error}", { error: (e as Error).message }));
    } finally {
      setBusy(false);
    }
  };
  const apply = async () => {
    if (!task) return;
    setBusy(true);
    try {
      const r = await applyAi(planId, task.id, pick);
      onApplied(task.id, r.rev, r.draft);
      toast.success(t("已应用 AI 修改，可以撤回"));
      onClose();
    } catch (e) {
      const err = e as { code?: string; message?: string };
      toast.error(err.code === "plan_item_changed" ? t("这一项在别处改过了，AI 的修改没有应用；请重新发起") : t("没能应用：{error}", { error: err.message ?? "" }));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={(v) => !v && !busy && onClose()}>
      <DialogContent size="xl" data-plan-refine>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{t("说一句要怎么改（可以留空），AI 给出 1 个或 3 个版本，对照后挑一版用；用了也能撤回。")}</DialogDescription>
        </DialogHeader>
        <DialogBody>
          {!task || task.status === "failed" || task.applied ? (
            <>
              <div className="flex flex-col gap-1">
                <Label htmlFor="plan-refine-instruction">{t("要怎么改")}</Label>
                <Textarea id="plan-refine-instruction" autoFocus rows={3} maxLength={2000} value={instruction} onChange={(e) => setInstruction(e.target.value)} placeholder={t("例如：更具体到早上通勤的场景；顾虑写得更真实")} />
              </div>
              <div className="flex items-center gap-2">
                <span className="text-caption text-ink-2">{t("出几个版本")}</span>
                <Segmented
                  aria-label={t("出几个版本")}
                  value={versions}
                  onChange={setVersions}
                  options={[
                    { value: "1", label: t("1 个") },
                    { value: "3", label: t("3 个对照") },
                  ]}
                />
              </div>
              {task?.status === "failed" && <TaskFailure task={task} />}
            </>
          ) : task.status === "running" ? (
            <Running text={t("AI 正在改…")} />
          ) : result ? (
            <div className="grid gap-3 md:grid-cols-2">
              <section aria-label={t("现在的")} className="flex min-w-0 flex-col gap-2 rounded-lg border border-border-soft p-3">
                <span className="text-micro font-medium text-ink-3">{t("现在的")}</span>
                <ValueView target={target} value={current} />
              </section>
              <section aria-label={t("AI 改的")} className="flex min-w-0 flex-col gap-2">
                {result.variants.length > 1 && (
                  <Segmented aria-label={t("版本")} value={String(pick)} onChange={(v) => setPick(Number(v))} options={result.variants.map((_, i) => ({ value: String(i), label: t("版本 {n}", { n: i + 1 }) }))} />
                )}
                <div className="rounded-lg border border-accent-ink/40 p-3">
                  <ValueView target={target} value={result.variants[pick]} />
                </div>
              </section>
            </div>
          ) : null}
        </DialogBody>
        <DialogFooter>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            {result && !task?.applied ? t("不用了") : t("取消")}
          </Button>
          {result && !task?.applied ? (
            <>
              <Button variant="secondary" onClick={() => void start()} disabled={busy}>
                <RotateCw />
                {t("再改一次")}
              </Button>
              <Button onClick={() => void apply()} disabled={busy} data-plan-refine-apply>
                {busy && <Spinner className="size-3.5" />}
                {t("用这一版")}
              </Button>
            </>
          ) : (
            (!task || task.status !== "running") && (
              <Button onClick={() => void start()} disabled={busy} data-plan-refine-start>
                {busy ? <Spinner className="size-3.5" /> : <Sparkles />}
                {t("开始改")}
              </Button>
            )
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** AI 改写一段文字（可以给一个网页让 AI 参考；读不到会如实说） */
export function RewriteDialog({
  open,
  onClose,
  target,
  entry,
  onStart,
  onApplied,
  planId,
}: {
  open: boolean;
  onClose: () => void;
  target: TextTarget;
  entry: AiEntry | null;
  onStart: (input: Record<string, unknown>) => Promise<void>;
  onApplied: (taskId: string, rev: number, draft: unknown) => void;
  planId: string;
}) {
  const [instruction, setInstruction] = useState("");
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const task = entry?.task ?? null;
  const result = task?.status === "done" && task.result?.op === "rewrite" ? task.result : null;
  const urlBad = !!url.trim() && !/^https?:\/\/\S+$/i.test(url.trim());
  const start = async () => {
    if (!instruction.trim() || urlBad) return;
    setBusy(true);
    try {
      await onStart({ act: target.act, path: target.path, text: target.text, label: target.label, instruction: instruction.trim(), ...(url.trim() ? { url: url.trim() } : {}), ...(target.scopeTitle ? { scopeTitle: target.scopeTitle } : {}) });
    } catch (e) {
      const err = e as { code?: string; message?: string };
      toast.error(err.code === "plan_item_changed" ? t("这段文字在别处改过了，请重新选中再改写") : t("没能开始：{error}", { error: err.message ?? "" }));
    } finally {
      setBusy(false);
    }
  };
  const apply = async () => {
    if (!task) return;
    setBusy(true);
    try {
      const r = await applyAi(planId, task.id, 0);
      onApplied(task.id, r.rev, r.draft);
      toast.success(t("已换成改写后的文字，可以撤回"));
      onClose();
    } catch (e) {
      const err = e as { code?: string; message?: string };
      toast.error(err.code === "plan_item_changed" ? t("这段文字在别处改过了，改写没有应用；请重新发起") : t("没能应用：{error}", { error: err.message ?? "" }));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={(v) => !v && !busy && onClose()}>
      <DialogContent size="lg" data-plan-rewrite>
        <DialogHeader>
          <DialogTitle>{t("用 AI 改写「{label}」", { label: target.label })}</DialogTitle>
          <DialogDescription>{t("对照改前改后，确认了才换上。")}</DialogDescription>
        </DialogHeader>
        <DialogBody>
          <blockquote className="m-0 rounded-md bg-surface-2 px-3 py-2 text-caption whitespace-pre-wrap text-ink-2">{target.text}</blockquote>
          {!task || task.status === "failed" || task.applied ? (
            <>
              <div className="flex flex-col gap-1">
                <Label htmlFor="plan-rewrite-instruction">{t("要怎么改")}</Label>
                <Textarea id="plan-rewrite-instruction" autoFocus rows={2} maxLength={2000} value={instruction} onChange={(e) => setInstruction(e.target.value)} placeholder={t("例如：短一点，换成口语")} />
              </div>
              <div className="flex flex-col gap-1">
                <Label htmlFor="plan-rewrite-url">{t("参考网页（可选）")}</Label>
                <Input id="plan-rewrite-url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://…" aria-invalid={urlBad || undefined} />
                {urlBad && <p className="m-0 text-caption text-err-fg">{t("网址要以 http:// 或 https:// 开头")}</p>}
              </div>
              {task?.status === "failed" && <TaskFailure task={task} />}
            </>
          ) : task.status === "running" ? (
            <Running text={t("AI 正在改写…")} />
          ) : result ? (
            <div className="flex flex-col gap-2">
              <span className="text-micro font-medium text-ink-3">{t("改写后")}</span>
              <p className="m-0 rounded-md border border-accent-ink/40 px-3 py-2 text-ui whitespace-pre-wrap text-ink">{result.text}</p>
              {result.pageRead === false && <p className="m-0 text-caption text-warn-fg">{t("给的网页没读到，这次改写没有参考它。")}</p>}
            </div>
          ) : null}
        </DialogBody>
        <DialogFooter>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            {result && !task?.applied ? t("不用了") : t("取消")}
          </Button>
          {result && !task?.applied ? (
            <Button onClick={() => void apply()} disabled={busy} data-plan-rewrite-apply>
              {busy && <Spinner className="size-3.5" />}
              {t("换成这段")}
            </Button>
          ) : (
            (!task || task.status !== "running") && (
              <Button onClick={() => void start()} disabled={busy || !instruction.trim() || urlBad} data-plan-rewrite-start>
                {busy ? <Spinner className="size-3.5" /> : <Sparkles />}
                {t("开始改写")}
              </Button>
            )
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** 来源构成环形图：四类来源按字数比例分段，中间写确信度（不写数字） */
export function SourceRing({ composition, level, size = 72 }: { composition: Record<SourceKind, number>; level: keyof typeof LEVEL_LABEL; size?: number }) {
  const stroke = 9;
  const r = (size - stroke) / 2;
  const len = 2 * Math.PI * r;
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" aria-label={t("确信度 {level}：{detail}", { level: LEVEL_LABEL[level](), detail: ringLabel(composition) })} className="shrink-0">
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--border-soft)" strokeWidth={stroke} />
      {ringArcs(composition, len).map((a) => (
        <circle key={a.kind} cx={size / 2} cy={size / 2} r={r} fill="none" stroke={a.color} strokeWidth={stroke} strokeDasharray={`${a.dash} ${len}`} strokeDashoffset={-a.offset} transform={`rotate(-90 ${size / 2} ${size / 2})`} />
      ))}
      <text x="50%" y="50%" dominantBaseline="central" textAnchor="middle" className="fill-ink text-heading font-semibold">
        {LEVEL_LABEL[level]()}
      </text>
    </svg>
  );
}

const domainOf = (u: string) => {
  try {
    return new URL(u).hostname.replace(/^www\./, "");
  } catch {
    return u;
  }
};

/**
 * 查证来源（设计 §5.3；照 Ptengine SourceCheckDialog）：环形图 + 确信度 + 理由；按来源分四组，每条 = 这句话 + 出处（原文摘录 / 网页 / 提醒）。
 * 用户资料那一条可以「修正资料」：本体对象在本体里打开、资产在资产页打开；补充说明只属于这份企划，在下面直接改，改完提示让 AI 重新生成这一段。
 */
export function SourceDialog({
  open,
  onClose,
  target,
  entry,
  notes,
  editable,
  onStart,
  onSaveNotes,
  onRegenerate,
  onOpenMaterial,
}: {
  /** 修正资料：在新标签页打开那个本体对象 / 资产（企划留在这里） */
  onOpenMaterial: (m: { kind: string; id: string }) => void;
  open: boolean;
  onClose: () => void;
  target: TextTarget;
  entry: AiEntry | null;
  notes: string;
  editable: boolean;
  onStart: () => Promise<void>;
  onSaveNotes: (notes: string) => Promise<boolean>;
  onRegenerate: () => void;
}) {
  const task = entry?.task ?? null;
  const result = task?.status === "done" && task.result?.op === "explain" ? task.result : null;
  const [editingNotes, setEditingNotes] = useState(false);
  const [draftNotes, setDraftNotes] = useState(notes);
  const [savedNotes, setSavedNotes] = useState(false);
  const groups: { kind: SourceKind; claims: SourceClaim[] }[] = result ? SOURCE_KINDS.map((kind) => ({ kind, claims: result.claims.filter((c) => c.kind === kind) })).filter((g) => g.claims.length) : [];
  const openMaterial = (ref: string | undefined) => {
    const m = ref && result?.refs[ref];
    if (!m || !m.id) return;
    onOpenMaterial({ kind: m.kind, id: m.id });
  };
  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent size="xl" data-plan-source>
        <DialogHeader>
          <DialogTitle>{t("这段内容的来源")}</DialogTitle>
          <DialogDescription>{t("由 AI 对照这份企划的资料推断，请自行核对。")}</DialogDescription>
        </DialogHeader>
        <DialogBody>
          <blockquote className="m-0 rounded-md bg-surface-2 px-3 py-2 text-caption whitespace-pre-wrap text-ink-2">{target.text}</blockquote>
          {!task || task.status === "running" ? (
            <Running text={t("AI 正在对照资料…")} />
          ) : task.status === "failed" ? (
            <TaskFailure task={task} onRetry={() => void onStart()} />
          ) : result ? (
            <>
              <div className="flex items-center gap-4">
                <SourceRing composition={result.composition} level={result.level} />
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <span className="text-caption text-ink-3">{t("确信度")}</span>
                  {result.reason && <p className="m-0 text-ui text-ink">{result.reason}</p>}
                  <ul className="m-0 flex list-none flex-wrap gap-x-3 gap-y-1 p-0">
                    {SOURCE_KINDS.filter((k) => result.composition[k] > 0).map((k) => (
                      <li key={k} className="flex items-center gap-1 text-micro text-ink-2">
                        <span aria-hidden className="size-2 rounded-full" style={{ background: SOURCE_KIND_COLOR[k] }} />
                        {SOURCE_KIND_LABEL[k]()} {Math.round(result.composition[k] * 100)}%
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
              {groups.map((g) => (
                <section key={g.kind} aria-label={SOURCE_KIND_LABEL[g.kind]()} className="flex flex-col gap-2">
                  <h4 className="m-0 flex items-center gap-1.5 text-ui font-medium text-ink">
                    <span aria-hidden className="size-2 rounded-full" style={{ background: SOURCE_KIND_COLOR[g.kind] }} />
                    {SOURCE_KIND_LABEL[g.kind]()}
                  </h4>
                  <ul className="m-0 flex list-none flex-col gap-2 p-0">
                    {g.claims.map((c, i) => {
                      const mat = c.ref ? result.refs[c.ref] : undefined;
                      return (
                        <li key={i} className="group/claim flex flex-col gap-1 rounded-lg border border-border-soft px-3 py-2" data-claim-kind={c.kind}>
                          <div className="flex items-start gap-2">
                            <p className="m-0 min-w-0 flex-1 text-ui font-medium text-ink">{c.claim}</p>
                            {mat?.id && editable && (
                              <Button variant="secondary" size="sm" onClick={() => openMaterial(c.ref)} data-fix-material>
                                <PencilLine />
                                {t("修正资料")}
                              </Button>
                            )}
                            {c.url && (
                              <Button variant="secondary" size="sm" asChild>
                                <a href={c.url} target="_blank" rel="noopener noreferrer">
                                  <ExternalLink />
                                  {domainOf(c.url)}
                                </a>
                              </Button>
                            )}
                          </div>
                          <span className="text-caption text-ink-3">{mat ? (mat.kind === "notes" ? t("补充说明") : mat.title) : c.source}</span>
                          {c.quote && <blockquote className="m-0 rounded-md bg-surface-2 px-2 py-1 text-caption text-ink-2">{c.quote}</blockquote>}
                          {c.note && <p className="m-0 text-caption text-warn-fg">{c.note}</p>}
                        </li>
                      );
                    })}
                  </ul>
                </section>
              ))}
            </>
          ) : null}
          {editable && (
            <section aria-label={t("参考内容的修正")} className="flex flex-col gap-2 rounded-lg border border-dashed border-border-strong px-3 py-2">
              <div className="flex items-center gap-2">
                <div className="min-w-0 flex-1">
                  <p className="m-0 text-ui font-medium text-ink">{t("参考内容的修正")}</p>
                  <p className="m-0 text-caption text-ink-3">{t("有些说法来自新建时写的补充说明。它只属于这份企划，可以在这里直接改。")}</p>
                </div>
                {!editingNotes && (
                  <Button variant="secondary" size="sm" onClick={() => (setDraftNotes(notes), setEditingNotes(true))}>
                    <PencilLine />
                    {t("修正补充说明")}
                  </Button>
                )}
              </div>
              {editingNotes && (
                <>
                  <Textarea rows={4} maxLength={8000} value={draftNotes} onChange={(e) => setDraftNotes(e.target.value)} aria-label={t("补充说明")} />
                  <div className="flex justify-end gap-2">
                    <Button variant="secondary" size="sm" onClick={() => setEditingNotes(false)}>
                      {t("取消")}
                    </Button>
                    <Button
                      size="sm"
                      onClick={async () => {
                        if (await onSaveNotes(draftNotes.trim())) {
                          setEditingNotes(false);
                          setSavedNotes(true);
                        }
                      }}
                    >
                      {t("保存")}
                    </Button>
                  </div>
                </>
              )}
              {savedNotes && <p className="m-0 text-caption text-ok-fg">{t("补充说明已保存。让 AI 重新生成这一段，就会按新内容来写。")}</p>}
            </section>
          )}
        </DialogBody>
        <DialogFooter>
          <Button variant="secondary" onClick={onClose}>
            {t("关闭")}
          </Button>
          {editable && (
            <Button onClick={() => (onClose(), onRegenerate())} data-source-regenerate>
              <BookOpenCheck />
              {t("让 AI 重新生成")}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
