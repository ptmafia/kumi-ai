import { useCallback, useEffect, useMemo, useState } from "react";
import { useDiscardGuard } from "@/components/useDiscardGuard";
import { Drawer } from "@/components/Drawer";
import { ArrowLeft, CircleAlert, Download, Pencil, Plus, Share2, Trash2, Upload } from "lucide-react";
import { toast } from "sonner";
import { api, del, patch, post } from "@/api";
import { SearchInput } from "@/components/SearchInput";
import { usePinyin } from "@/lib/search";
import { go } from "@/app/useRoute";
import { useConfirm } from "@/components/useConfirm";
import { useDialogGuard } from "@/components/useDialogGuard";
import { EmptyState } from "@/components/EmptyState";
import { StickyPageBar } from "@/components/PageHeader";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import type { Bootstrap } from "../../../shared/types";
import { ShareDialog } from "../assets/ShareDialog";
import { CASE_PAGE, casePatch, filterCases, importOutcome, metricLabel, parseCases, toggleUi, UI_OPTIONS, uiNames } from "./model";
import { ChoiceList } from "@/components/ChoiceList";

/** 用例超过 8 条时出现搜索框 */
const CASE_SEARCH_THRESHOLD = 8;
import { StartEvalDialog } from "./parts";
import { DRAFT_CASE_TAG } from "../../../shared/agent-draft.ts";
import { StatusPill } from "@/components/StatusPill";
import type { EvalSet, EvalSetCase } from "./types";
import { t } from "@/lib/i18n";
import { usePageTitle } from "@/app/pageTitle";

/** 评估集 #/evals/sets/:id：用例增删改、导入 JSON / CSV、导出、运行评估、分享与删除（评估集是资产）。 */
export function EvalSetPage({ setId, data }: { setId: string; data: Bootstrap }) {
  const [set, setSet] = useState<EvalSet | null>(null);
  usePageTitle(set?.name);
  const [error, setError] = useState<{ status?: number; message: string } | null>(null);
  const [editing, setEditing] = useState<EvalSetCase | "new" | null>(null);
  const [importing, setImporting] = useState(false);
  const [running, setRunning] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [confirmEl, ask] = useConfirm();
  const load = useCallback(async () => {
    try {
      setSet(await api<EvalSet>(`/evals/sets/${encodeURIComponent(setId)}`));
      setError(null);
    } catch (e) {
      setError({ status: (e as { status?: number }).status, message: (e as Error).message });
    }
  }, [setId]);
  useEffect(() => void load(), [load]);
  // 增删改按条调用接口（不再整份覆盖，两人同时改不同的用例不会互相冲掉）；失败时提示并保持原样
  const attempt = async (work: () => Promise<void>, done: string) => {
    try {
      await work();
      toast.success(done);
      return true;
    } catch (e) {
      toast.error(t("保存失败：{error}", { error: (e as Error).message }));
      // 用例可能已被别人删掉：重新拉一次，界面和服务端一致
      if ((e as { status?: number }).status === 404) void load();
      return false;
    }
  };
  const base = `/evals/sets/${encodeURIComponent(setId)}`;
  // 新建：追加，id 由服务端生成；返回整个评估集。和已有的题重复时服务端 409 并说是第几条（稳定性 M21），对话框保持打开
  const addCases = (added: Omit<EvalSetCase, "id">[], done: string) => attempt(async () => setSet(await post<EvalSet>(`${base}/cases`, { cases: added })), done);
  // 导入多条：服务端跳过评估集里已有的题，提示里说清加了几条、跳过几条
  const importCases = async (added: Omit<EvalSetCase, "id">[]) => {
    try {
      const r = await post<EvalSet & { added: number; skipped: number }>(`${base}/cases`, { cases: added });
      setSet(r);
      const out = importOutcome({ added: r.added ?? added.length, skipped: r.skipped ?? 0 });
      if (out.tone === "info") toast.info(out.text);
      else toast.success(out.text);
      return true;
    } catch (e) {
      toast.error(t("保存失败：{error}", { error: (e as Error).message }));
      return false;
    }
  };
  const updateCase = (c: EvalSetCase) =>
    attempt(async () => {
      const r = await patch<{ case: EvalSetCase }>(`${base}/cases/${encodeURIComponent(c.id)}`, casePatch(c));
      setSet((s) => (s ? { ...s, data: { ...s.data, cases: (s.data.cases ?? []).map((x) => (x.id === r.case.id ? r.case : x)) } } : s));
    }, t("已保存"));
  // 删除走确认框：失败时确认框保持打开并提示「删除失败：…」，成功由确认框提示（不再经 attempt，免得提示两次、还写成「保存失败」）
  const removeCase = async (c: EvalSetCase) => {
    try {
      await del(`${base}/cases/${encodeURIComponent(c.id)}`);
    } catch (e) {
      if ((e as { status?: number }).status === 404) void load();
      throw e;
    }
    setSet((s) => (s ? { ...s, data: { ...s.data, cases: (s.data.cases ?? []).filter((x) => x.id !== c.id) } } : s));
  };
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(CASE_PAGE);
  useEffect(() => setLimit(CASE_PAGE), [query]);
  const pinyin = usePinyin(query);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- pinyin 只用来触发重算
  const shown = useMemo(() => filterCases(set?.data.cases ?? [], query), [set, query, pinyin]);
  if (error)
    return (
      <EmptyState
        icon={CircleAlert}
        title={error.status === 404 ? t("评估集不存在") : t("加载失败")}
        description={error.status === 404 ? t("它可能已被删除，或没有分享给你。") : error.message}
        action={<Button onClick={() => go({ name: "settings", tab: "assistant", quality: { tab: "sets" } })}>{t("返回评估集")}</Button>}
      />
    );
  if (!set)
    return (
      <div className="flex flex-col gap-3 p-6">
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-40" />
      </div>
    );
  const cases = set.data.cases ?? [];
  const canEdit = set.permission === "edit" || set.permission === "manage";
  const agents = data.resources.filter((r) => r.kind === "agent").map((a) => ({ id: a.id, name: a.name, data: a.data }));
  const exportJson = () => {
    const blob = new Blob([JSON.stringify({ name: set.name, cases: cases.map(({ id: _id, ...c }) => c) }, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${set.name}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      {/* 详情页的页头本来就是紧凑的一行（StickyPageBar）：吸顶，用例很多时返回、开始评估、添加用例仍可用 */}
      <StickyPageBar className="flex flex-wrap items-center gap-2 px-4 py-3 md:px-8">
        <Button variant="ghost" size="icon-sm" aria-label={t("返回评估集")} onClick={() => go({ name: "settings", tab: "assistant", quality: { tab: "sets" } })}>
          <ArrowLeft />
        </Button>
        {/* 名称至少留 12rem：放不下时按钮换到下一行，而不是把名称挤成「客服…」（设计走查 C-05） */}
        <div className="min-w-48 flex-1">
          <h1 className="m-0 truncate font-serif text-title-sm font-semibold text-ink" title={set.name}>
            {set.name}
          </h1>
          <p className="m-0 text-caption text-ink-3">{t("{n} 条用例", { n: cases.length })}</p>
        </div>
        {canEdit && cases.length > 0 && agents.length > 0 && <Button size="sm" onClick={() => setRunning(true)}>{t("开始评估")}</Button>}
        {canEdit && (
          <Button variant="secondary" size="sm" onClick={() => setEditing("new")}>
            <Plus />
            {t("添加用例")}
          </Button>
        )}
        {canEdit && (
          <Button variant="ghost" size="sm" onClick={() => setImporting(true)}>
            <Upload />
            {t("导入")}
          </Button>
        )}
        <Button variant="ghost" size="sm" onClick={exportJson} disabled={!cases.length}>
          <Download />
          {t("导出")}
        </Button>
        {set.permission === "manage" && (
          <>
            <Button variant="ghost" size="sm" onClick={() => setSharing(true)}>
              <Share2 />
              {t("分享")}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() =>
                ask({
                  title: t("删除评估集？"),
                  description: t("「{name}」和里面的 {n} 条用例会被删除，无法恢复；已有的评估结果保留。", { name: set.name, n: cases.length }),
                  confirmLabel: t("删除"),
                  errorPrefix: t("删除失败："),
                  successMessage: t("已删除"),
                  onConfirm: async () => {
                    await del(`/assets/${encodeURIComponent(set.id)}`);
                    go({ name: "settings", tab: "assistant", quality: { tab: "sets" } });
                  },
                })
              }
            >
              <Trash2 />
              {t("删除")}
            </Button>
          </>
        )}
      </StickyPageBar>
      <div className="px-4 py-5 md:px-8">
        {!cases.length ? (
          <EmptyState
            className="flex-none"
            title={t("还没有用例")}
            description={t("每条用例是一个输入，以及可选的期望输出、期望调用的工具、参考资料、期望界面。也可以从评估结果或会话里「加入评估集」。")}
            action={
              canEdit ? (
                <div className="flex gap-2">
                  <Button onClick={() => setEditing("new")}>{t("添加用例")}</Button>
                  <Button variant="secondary" onClick={() => setImporting(true)}>
                    {t("导入")}
                  </Button>
                </div>
              ) : undefined
            }
          />
        ) : (
          <>
          {cases.length > CASE_SEARCH_THRESHOLD && (
            <div className="mb-3 flex flex-wrap items-center gap-3">
              <SearchInput value={query} onChange={setQuery} placeholder={t("搜索用例（输入、期望输出、工具、标签）")} className="w-80" />
              {query.trim() && <span className="text-caption tabular-nums text-ink-3">{t("{n} 条匹配", { n: shown.length })}</span>}
            </div>
          )}
          {!shown.length && (
            <div className="rounded-lg border border-border-soft bg-surface px-4 py-6 text-center">
              <p className="m-0 text-ui text-ink-2">{t("没有匹配「{q}」的用例", { q: query.trim() })}</p>
              <Button variant="ghost" size="sm" className="mt-1" onClick={() => setQuery("")}>
                {t("清空搜索")}
              </Button>
            </div>
          )}
          {shown.length > 0 && (
          <ol aria-label={t("用例")} className="m-0 flex list-none flex-col rounded-lg border border-border-soft bg-surface p-0">
            {shown.slice(0, limit).map(({ c, index: i }) => (
              <li key={c.id} className="flex items-start gap-3 border-b border-divider px-4 py-3 last:border-b-0">
                <span className="w-6 shrink-0 pt-0.5 text-right text-caption tabular-nums text-ink-3">{i + 1}</span>
                <div className="min-w-0 flex-1">
                  <p className="m-0 line-clamp-2 text-ui text-ink [overflow-wrap:anywhere]">
                    {c.tags?.includes(DRAFT_CASE_TAG) && (
                      // 新建 Agent 时起草生成的用例（2026-10-10）：标出来，提醒按实际情况改
                      <span data-draft-case className="mr-1.5 inline-block align-middle">
                        <StatusPill tone="neutral" icon={null}>
                          {t("起草生成，可修改")}
                        </StatusPill>
                      </span>
                    )}
                    {c.verified && (
                      // 本体基准题：有人在「怎么算的」里确认答对过（T 可信与可控）——改口径时前后对比优先拿它检查
                      <span data-verified-case className="mr-1.5 inline-block align-middle">
                        <StatusPill tone="ok" icon={null}>
                          {t("团队确认过")}
                        </StatusPill>
                      </span>
                    )}
                    {c.input}
                  </p>
                  <p className="m-0 line-clamp-1 text-caption text-ink-3 [overflow-wrap:anywhere]">
                    {[
                      c.expectedOutput ? t("期望：{text}", { text: c.expectedOutput }) : t("没有期望输出"),
                      c.expectedTools?.length ? t("工具：{names}", { names: c.expectedTools.join("、") }) : "",
                      c.expectedUi?.length ? t("界面：{names}", { names: uiNames(c.expectedUi) }) : "",
                      c.context?.length ? t("参考资料 {n} 条", { n: c.context.length }) : "",
                      c.baseline ? t("加入时：{scores}", { scores: c.baseline.scores.map((m) => `${metricLabel(m)} ${m.score.toFixed(2)}`).join("、") }) : "",
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                </div>
                {canEdit && (
                  <>
                    <Button variant="ghost" size="icon-sm" aria-label={t("编辑第 {n} 条", { n: i + 1 })} onClick={() => setEditing(c)}>
                      <Pencil />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={t("删除第 {n} 条", { n: i + 1 })}
                      onClick={() =>
                        ask({
                          title: t("删除这条用例？"),
                          description: c.input.slice(0, 200),
                          confirmLabel: t("删除"),
                          errorPrefix: t("删除失败："),
                          successMessage: t("已删除"),
                          onConfirm: () => removeCase(c),
                        })
                      }
                    >
                      <Trash2 />
                    </Button>
                  </>
                )}
              </li>
            ))}
          </ol>
          )}
          {shown.length > limit && (
            <div className="mt-3 flex items-center gap-3 text-caption text-ink-3">
              <span className="tabular-nums">{t("已显示 {shown} / 共 {total} 项", { shown: limit, total: shown.length })}</span>
              <Button variant="secondary" size="sm" onClick={() => setLimit((n) => n + CASE_PAGE)}>
                {t("再显示 {n} 个", { n: Math.min(CASE_PAGE, shown.length - limit) })}
              </Button>
            </div>
          )}
          </>
        )}
      </div>
      {editing && (
        <CaseDrawer
          initial={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
          onSave={async (c) => {
            const ok = editing === "new" ? await addCases([(({ id: _id, ...rest }) => rest)(c)], t("已添加")) : await updateCase(c);
            if (ok) setEditing(null);
          }}
        />
      )}
      {importing && (
        <ImportDialog
          onClose={() => setImporting(false)}
          onImport={async (added) => {
            if (await importCases(added)) setImporting(false);
          }}
        />
      )}
      {running && <StartEvalDialog agents={agents} sets={[{ id: set.id, name: set.name, cases: cases.length }]} initial={{ kind: "dataset", setId: set.id }} onClose={() => setRunning(false)} />}
      {sharing && <ShareDialog assetId={set.id} name={set.name} kind="evalset" onClose={() => setSharing(false)} onSaved={() => void load()} />}
      {confirmEl}
    </div>
  );
}

/** 新建 / 编辑用例：四个大文本框，用抽屉（用户决定 2026-10-09，docs/ui-patterns.md「用对话框、抽屉还是页面」）；改了没保存时关闭先确认 */
function CaseDrawer({ initial, onClose, onSave }: { initial: EvalSetCase | null; onClose: () => void; onSave: (c: EvalSetCase) => Promise<void> }) {
  const [input, setInput] = useState(initial?.input ?? "");
  const [expected, setExpected] = useState(initial?.expectedOutput ?? "");
  const [tools, setTools] = useState((initial?.expectedTools ?? []).join(", "));
  const [context, setContext] = useState((initial?.context ?? []).join("\n\n"));
  const [ui, setUi] = useState<string[]>(initial?.expectedUi ?? []);
  const [busy, setBusy] = useState(false);
  const dirty =
    input !== (initial?.input ?? "") ||
    expected !== (initial?.expectedOutput ?? "") ||
    tools !== (initial?.expectedTools ?? []).join(", ") ||
    context !== (initial?.context ?? []).join("\n\n");
  const guard = useDiscardGuard({ active: dirty && !busy, onDiscard: onClose });
  const submit = async () => {
    if (busy || !input.trim()) return;
    setBusy(true);
    const list = (s: string, sep: RegExp) => s.split(sep).map((x) => x.trim()).filter(Boolean);
    try {
      await onSave({
        id: initial?.id ?? "",
        input: input.trim(),
        ...(expected.trim() ? { expectedOutput: expected.trim() } : {}),
        ...(list(tools, /[,，、]/).length ? { expectedTools: list(tools, /[,，、]/) } : {}),
        ...(list(context, /\n\s*\n/).length ? { context: list(context, /\n\s*\n/) } : {}),
        ...(ui.length ? { expectedUi: ui } : {}),
        ...(initial?.sourceRunId ? { sourceRunId: initial.sourceRunId } : {}),
        ...(initial?.baseline ? { baseline: initial.baseline } : {}),
        ...(initial?.tags?.length ? { tags: initial.tags } : {}),
      });
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Drawer
        open
        onClose={guard.requestClose}
        busy={busy}
        width={560}
        title={initial ? t("编辑用例") : t("添加用例")}
        description={t("只有输入是必填的；期望输出、期望工具、参考资料、期望界面填了才会启用对应的指标。")}
        footer={
          <>
            <Button variant="secondary" onClick={guard.requestClose} disabled={busy}>
              {t("取消")}
            </Button>
            <Button disabled={busy || !input.trim()} onClick={() => void submit()}>
              {busy ? t("保存中…") : t("保存")}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <label className="flex flex-col gap-1.5">
            <span className="text-caption font-medium text-ink-2">{t("输入（用户会怎么问）")}</span>
            <Textarea autoFocus rows={4} maxLength={8000} value={input} onChange={(e) => setInput(e.target.value)} />
          </label>
          <label className="flex flex-col gap-1.5">
            <span className="text-caption font-medium text-ink-2">{t("期望输出（正确答案的要点）")}</span>
            <Textarea rows={5} maxLength={20_000} value={expected} onChange={(e) => setExpected(e.target.value)} />
          </label>
          <label className="flex flex-col gap-1.5">
            <span className="text-caption font-medium text-ink-2">{t("期望调用的工具（填工具在会话步骤里显示的标识，用逗号分隔，例如 web_search）")}</span>
            <Input value={tools} onChange={(e) => setTools(e.target.value)} placeholder="search_orders, refund" />
          </label>
          <label className="flex flex-col gap-1.5">
            <span className="text-caption font-medium text-ink-2">{t("参考资料（多条之间空一行）")}</span>
            <Textarea rows={5} maxLength={40_000} value={context} onChange={(e) => setContext(e.target.value)} />
          </label>
          <ChoiceList
            label={t("期望界面")}
            title={<span className="text-caption font-medium text-ink-2">{t("期望界面")}</span>}
            aside={<span className="text-micro text-ink-3">{t("选了才会用「界面选择」打分")}</span>}
            groups={[
              { key: "flow", title: t("提问与确认") },
              { key: "card", title: t("卡片") },
            ]}
            items={UI_OPTIONS.map((o) => ({ id: o.value, label: o.label, checked: ui.includes(o.value), searchText: o.value, group: o.value === "none" ? undefined : o.value.startsWith("card:") ? "card" : "flow" }))}
            onToggle={(id, on) => setUi((cur) => toggleUi(cur, id, on))}
          />
        </div>
      </Drawer>
      {guard.dialog}
    </>
  );
}

function ImportDialog({ onClose, onImport }: { onClose: () => void; onImport: (cases: Omit<EvalSetCase, "id">[]) => Promise<void> }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const parsed = parseCases(text);
  const guard = useDialogGuard({ busy, dirty: !!text.trim(), onClose });
  const submit = async () => {
    setBusy(true);
    try {
      await onImport(parsed.cases);
    } finally {
      setBusy(false);
    }
  };
  const readFile = async (f: File | undefined) => {
    if (!f) return;
    if (f.size > 5 * 1024 * 1024) return void toast.error(t("文件太大（最多 5 MB）"));
    setText(await f.text());
  };
  return (
    <Dialog open onOpenChange={guard.onOpenChange}>
      {guard.dialog}
      <DialogContent size="lg">
        <DialogHeader>
          <DialogTitle>{t("导入用例")}</DialogTitle>
          <DialogDescription>{t("粘贴或选择 JSON（用例数组）或 CSV（第一行是表头：input, expectedOutput, expectedTools, context, expectedUi；多个工具、多条资料、多个界面用 | 分隔）。")}</DialogDescription>
        </DialogHeader>
        <DialogBody>
          <div className="flex flex-col gap-2">
            <Input type="file" accept=".json,.csv,application/json,text/csv" aria-label={t("选择文件")} onChange={(e) => void readFile(e.target.files?.[0])} />
            <Textarea rows={8} aria-label={t("用例内容")} value={text} onChange={(e) => setText(e.target.value)} placeholder={'[{ "input": "…", "expectedOutput": "…" }]'} className="font-mono text-caption" />
            {text.trim() && (
              <p className="m-0 text-caption text-ink-3">
                {t("识别到 {n} 条", { n: parsed.cases.length })}
                {parsed.errors.length > 0 && <span className="text-warn-fg">{` · ${parsed.errors.slice(0, 3).join(" / ")}`}</span>}
              </p>
            )}
          </div>
        </DialogBody>
        <DialogFooter>
          <Button variant="secondary" onClick={guard.requestClose} disabled={busy}>
            {t("取消")}
          </Button>
          <Button disabled={busy || !parsed.cases.length} onClick={() => void submit()}>
            {busy ? t("导入中…") : t("导入 {n} 条", { n: parsed.cases.length })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
