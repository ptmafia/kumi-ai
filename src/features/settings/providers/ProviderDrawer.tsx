import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { api, post, put } from "@/api";
import { LONG_TIMEOUT_MS } from "@/lib/apiClient";
import { t } from "@/lib/i18n";
import type { Bootstrap, CatalogProvider, OpenRouterModel, Resource } from "../../../../shared/types";
import { Drawer } from "@/components/Drawer";
import { drawerSubject, remoteSaveReason, saveRequest } from "@/components/remoteChangeState";
import { StatusPill } from "@/components/StatusPill";
import { useDiscardGuard } from "@/components/useDiscardGuard";
import { useRemoteChange } from "@/components/useRemoteChange";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { ApplyModelDialog } from "./ApplyModelDialog";
import { CopyProviderDialog } from "./CopyProviderDialog";
import { Copy, MoreHorizontal } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import type { Workspace } from "../../../../shared/types";
import { ProviderFields } from "./ProviderFields";
import { PROVIDER_FIELD_DOM, canSubmitProvider, providerFooter, newProviderDraft, providerDraftFrom, testThenSave, testFailureDetail, testFailureText, testSuccessText, toProviderPayload, validateProvider, providerSecretAfterSave } from "./providerForm";

/** reply：测试时模型的回复原文（成功时放进可展开的「查看测试回复」，走查 K-04） */
type TestResult = { ok: true; text: string; reply: string } | { ok: false; text: string; unsaved?: boolean; detail?: string };

/**
 * 模型连接抽屉（spec §12.2）。「测试并保存」：先用表单里的配置测试（POST /providers/test），通过了才保存，失败时不留下坏连接
 * （走查 K-32）；结果留在抽屉里，同时 toast（裁定 M3-18）。
 * 新建后第一次保存成功，抽屉就地换成这个连接（onSaved 回传 id），不关也不重新挂载，测试结果不丢。
 * 测试成功后给下一步（走查 K-04）：页脚换成「完成」与主按钮「让 Kumi 用它」（ApplyModelDialog）。
 *
 * 会发请求的入口（按 Enter、「保存」、「测试并保存」）都先过 canSubmitProvider，并用 ref 挡住重入
 * （与 connections/ConnectionDrawer.tsx 同一套写法）：只读、没有改动、忙碌中、正在关闭（open 已经是 false，
 * 调用方还在播 180ms 退场动画）这几种情况下都不能提交。禁用原因用可见文字写出来（"没有需要保存的更改"），
 * 不只放在 title 里。
 *
 * 这条连接在别处被删除或修改（终审 I1、M1，useRemoteChange，与 ConnectionDrawer 同一套）：删除后抽屉不关、草稿留着，
 * 保存和测试都禁用并写明原因；别处改过而表单没有改动时直接换成最新版本，有改动时顶部提示、保存前确认覆盖。
 * 新建后自己 POST 出来的那一条记在 created 里（复审 N1）：保存后的刷新失败、最新的 bootstrap 里还没有它时，
 * 仍按"编辑这一条"算（PUT、标题、「测试」、已存密钥、没有改动不能保存），不会再 POST 出第二条。
 */
export function ProviderDrawer({
  provider,
  data,
  open,
  readOnly,
  refresh,
  onClose,
  onSaved,
  onTestedNew,
  copyTargets = [],
}: {
  /** 能复制过去的工作空间（调用者是所有者、当前以外；copyModel.ts copyTargets）：空就不显示「⋯ → 复制到其他工作空间」 */
  copyTargets?: Workspace[];
  provider: Resource | null;
  data: Bootstrap;
  /** 是否处于打开状态：抽屉关闭后调用方会继续渲染这个组件播完退场动画，这时 open 已经是 false。 */
  open: boolean;
  readOnly: boolean;
  refresh: () => Promise<void>;
  onClose: () => void;
  onSaved: (id: string) => void;
  /** 新建的连接测试通过、已保存（先答后建：从首页来的第一个模型，接好就回首页，不用自己点「完成」再找回去） */
  onTestedNew?: (id: string) => void;
}) {
  // 新建默认用常用服务商（内置列表），只要选服务商、模型、填 API Key（走查 K-29）
  const [base, setBase] = useState(() => (provider ? providerDraftFrom(provider) : newProviderDraft()));
  const [draft, setDraft] = useState(base);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState<"save" | "test" | null>(null);
  const [result, setResult] = useState<TestResult | null>(null);
  const [catalogue, setCatalogue] = useState<OpenRouterModel[]>([]);
  const [applying, setApplying] = useState(false);
  const [copying, setCopying] = useState(false);
  const [copyKey, setCopyKey] = useState(0);
  // open 参与判断：关闭后（哪怕还在播退场动画）不再算"脏"，关闭确认、canSubmit 都该立刻失效
  const dirty = !readOnly && open && JSON.stringify(draft) !== JSON.stringify(base);
  const latestDraft = useRef(draft);
  latestDraft.current = draft;
  const remote = useRemoteChange({
    resource: provider,
    dirty,
    // noun 嵌在句中：英文要小写（中文、日文 toLowerCase 不变）
    noun: t("noun::模型连接"),
    adopt: (r) => {
      const next = providerDraftFrom(r);
      setBase(next);
      setDraft(next);
      setTried(false);
      return JSON.stringify(next) !== JSON.stringify(latestDraft.current);
    },
  });
  const deletedElsewhere = remote.change === "deleted";
  // 这个抽屉自己 POST 出来的那一条（复审 N1）；抽屉按打开次数换 key，重新打开就是新实例，这里自然复位
  const created = useRef<Resource | null>(null);
  // 正在编辑的已保存连接：最新 bootstrap 里的那一份，找不到时是自己刚建出来的那一份。决定 PUT 还是 POST、有没有"没有改动"
  const existing = drawerSubject(provider, created.current);
  // 被删除后 provider 是 null：标题、密钥说明照旧按最后见到的那一版
  const shown = provider ?? remote.known ?? created.current;
  // 已经没法保存了，"放弃未保存的更改"没有意义——关闭前不再拦（与记忆抽屉一致）
  const guard = useDiscardGuard({ active: dirty && !deletedElsewhere, onDiscard: onClose });
  // 换了 Base URL 的来源或内置服务商：保存时服务端清掉原来的 Key（shared/connection-secret.ts），这里同样按「没有已存的 Key」校验并提示
  const carry = providerSecretAfterSave(shown, { protocol: draft.protocol, baseUrl: draft.baseUrl.trim(), builtinProvider: draft.builtinProvider });
  const all = validateProvider(draft, { hasSecret: carry.keepsSecret });
  const errors = tried ? all : {};
  const canSubmit = canSubmitProvider({ deletedElsewhere, readOnly, busy: !!busy, open, hasResource: !!existing, dirty });
  // 「测试并保存」要先保存，走 canSubmit；没有改动时的「测试」不保存，只要求抽屉开着、没在忙
  const testSaves = !existing || dirty;
  const canRunTest = !deletedElsewhere && (testSaves ? canSubmit : open && !busy);
  const saveReason = remoteSaveReason(t("noun::模型连接"), { change: remote.change, hasResource: !!existing, dirty });
  // 挡住重入：连按两次 Enter、按 Enter 又点「保存」、连点「测试并保存」，都不该发出两次请求
  const submitting = useRef(false);
  const testRunning = useRef(false);

  // pi-ai 内置目录（Phase 6）：切到内置目录协议时拉一次；失败静默
  const [builtinCatalog, setBuiltinCatalog] = useState<CatalogProvider[]>([]);
  useEffect(() => {
    if (readOnly || draft.protocol !== "builtin" || builtinCatalog.length) return;
    let live = true;
    api<{ providers: CatalogProvider[] }>("/providers/catalog")
      .then((r) => live && setBuiltinCatalog(r.providers ?? []))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [readOnly, draft.protocol, builtinCatalog.length]);

  // OpenRouter 模型目录：只有所有者能拉（服务端 requireOwner），失败时静默（基线 §6）
  useEffect(() => {
    if (readOnly || draft.protocol !== "openrouter" || catalogue.length) return;
    let live = true;
    api<{ models: OpenRouterModel[] }>("/providers/openrouter/models")
      .then((r) => live && setCatalogue(r.models ?? []))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [readOnly, draft.protocol, catalogue.length]);

  const save = async (): Promise<Resource | null> => {
    if (submitting.current) return null;
    submitting.current = true;
    try {
      setTried(true);
      const first = PROVIDER_FIELD_DOM.find(([f]) => all[f]);
      if (first) {
        const el = document.getElementById(first[1]);
        // 出错的字段在收起的「高级设置」里：先展开再聚焦
        el?.closest("details")?.setAttribute("open", "");
        el?.focus();
        return null;
      }
      // 别处改过（M1）：先问要不要覆盖，取消就不保存，草稿留着
      if (!(await remote.confirmOverwrite())) return null;
      setBusy("save");
      try {
        const body = toProviderPayload(draft);
        const req = saveRequest(existing);
        const saved = req.method === "PUT" ? await put<Resource>(req.path, body) : await post<Resource>(req.path, body);
        // 最新的 bootstrap 里还没有它（新建，或者新建后刷新失败）：记下来，下一次保存 PUT 到这一条
        if (!provider) created.current = saved;
        remote.seen(saved);
        await refresh().catch(() => {});
        toast.success(t("模型连接已保存"));
        const next = providerDraftFrom(saved);
        setBase(next);
        setDraft(next);
        setTried(false);
        onSaved(saved.id);
        return saved;
      } catch (e) {
        toast.error(t("保存模型连接失败：{message}", { message: (e as Error).message }));
        return null;
      } finally {
        setBusy(null);
      }
    } finally {
      submitting.current = false;
    }
  };

  /**
   * 「测试并保存」（新建或有改动时，走查 K-32）：先测表单里的配置，通过了才保存，失败时什么都不存、草稿留着；
   * 没有改动时的「测试」测已保存的配置。
   */
  const saveAndTest = async () => {
    if (!canRunTest || testRunning.current) return;
    testRunning.current = true;
    try {
      if (testSaves) {
        setTried(true);
        const first = PROVIDER_FIELD_DOM.find(([f]) => all[f]);
        if (first) {
          const el = document.getElementById(first[1]);
          el?.closest("details")?.setAttribute("open", "");
          el?.focus();
          return;
        }
      }
      setBusy("test");
      setResult(null);
      const target = existing;
      const outcome = testSaves
        ? await testThenSave({
            test: () => post<{ message: string }>("/providers/test", { ...toProviderPayload(draft), ...(target ? { id: target.id } : {}) }, { timeoutMs: LONG_TIMEOUT_MS }),
            save: async () => {
              setBusy(null);
              return save();
            },
          })
        : await post<{ message: string }>(`/providers/${target!.id}/test`, {}, { timeoutMs: LONG_TIMEOUT_MS }).then(
            (r) => ({ ok: true as const, reply: r.message, saved: target }),
            (e) => ({ ok: false as const, error: (e as Error).message, detail: testFailureDetail(e) }),
          );
      if (outcome.ok) {
        setResult({ ok: true, text: testSuccessText(outcome.reply), reply: outcome.reply });
        toast.success(testSuccessText(outcome.reply));
        if (testSaves && !target && outcome.saved && onTestedNew) onTestedNew(outcome.saved.id);
      } else if (outcome.error !== null) {
        const text = testFailureText(outcome.error);
        setResult({ ok: false, text, unsaved: testSaves, ...(outcome.detail ? { detail: outcome.detail } : {}) });
        toast.error(text);
      }
    } finally {
      setBusy(null);
      testRunning.current = false;
    }
  };

  const done = !!(result?.ok && existing && !dirty && !deletedElsewhere);
  const labels = providerFooter({ readOnly, testSaves: testSaves && !done, done });
  return (
    <>
      <Drawer
        open={open}
        onClose={readOnly ? onClose : guard.requestClose}
        busy={!!busy}
        eyebrow={t("模型连接")}
        title={shown?.name ?? t("添加模型连接")}
        description={readOnly ? t("只有工作空间所有者可以修改模型连接。") : t("测试通过并保存后，可以让现有的 Agent 改用它。")}
        footerStart={
          // 「⋯」：已保存、没有改动时的不常用操作（复制到其他工作空间）；有改动时这里是「仍然保存」
          !labels.start && !readOnly && existing && !dirty && !deletedElsewhere && copyTargets.length > 0 ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon-sm" aria-label={t("更多操作 · {name}", { name: existing.name })} disabled={!!busy} data-provider-more>
                  <MoreHorizontal />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start">
                <DropdownMenuItem
                  onSelect={() => {
                    setCopyKey((k) => k + 1);
                    setCopying(true);
                  }}
                  data-provider-copy
                >
                  <Copy />
                  {t("复制到其他工作空间")}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          ) : labels.start ? (
            // 故意先不连通（服务还没部署好）时用：不测试，直接保存
            <Button type="submit" form="provider-form" variant="ghost" disabled={!canSubmit || !!busy} data-provider-save-anyway>
              {busy === "save" && <Spinner aria-hidden className="size-3.5" />}
              {busy === "save" ? t("保存中…") : labels.start}
            </Button>
          ) : undefined
        }
        footer={
          readOnly ? (
            <Button variant="secondary" onClick={onClose}>
              {labels.secondary}
            </Button>
          ) : done ? (
            // 测试通过、没有未保存的改动：给下一步，而不是停在原地（走查 K-04）
            <>
              <Button variant="secondary" disabled={!!busy} onClick={onClose}>
                {labels.secondary}
              </Button>
              <Button disabled={!!busy} onClick={() => setApplying(true)}>
                {labels.primary}
              </Button>
            </>
          ) : (
            <>
              {saveReason && <span className="text-caption text-ink-3">{saveReason}</span>}
              <Button variant="secondary" disabled={!!busy} onClick={guard.requestClose}>
                {labels.secondary}
              </Button>
              {/* 主按钮：先测试，通过了才保存（用户决定 2026-10-09）；没有改动时只测已保存的配置 */}
              {/* 回车与点它一样（表单的默认按钮）：先测试再保存 */}
              <Button type="submit" form="provider-form" disabled={!canRunTest}>
                {busy === "test" && <Spinner aria-hidden className="size-3.5" />}
                {busy === "test" ? t("测试中…") : labels.primary}
              </Button>
            </>
          )
        }
      >
        {remote.banner}
        {result && (
          <div role="status" className="mb-4">
            {result.ok ? (
              <div className="flex flex-col gap-2">
                <StatusPill tone="ok" className="self-start">
                  {result.text}
                </StatusPill>
                {result.reply && (
                  <details className="text-caption text-ink-3">
                    <summary className="cursor-pointer select-none">{t("查看测试回复")}</summary>
                    <p className="mt-1.5 mb-0 max-h-40 overflow-y-auto rounded-md bg-surface-2 px-3 py-2 whitespace-pre-wrap break-words text-ink-2">{result.reply}</p>
                  </details>
                )}
              </div>
            ) : (
              <div className="rounded-md bg-err-surface px-3 py-2 text-ui text-err-fg">
                <p className="m-0">{result.text}</p>
                {result.unsaved && <p className="mt-1 mb-0 text-caption">{t("测试没通过，这次没有保存，填的内容都还在。改好后再试一次；如果是故意先不连通，可以点「仍然保存」。")}</p>}
                {/* 上游原文（已去 HTML、脱敏、截断）：排查用，默认收起（稳定性反馈 I7） */}
                {result.detail && (
                  <details className="mt-1.5 text-caption" data-provider-test-detail>
                    <summary className="cursor-pointer select-none">{t("查看详情")}</summary>
                    <p className="mt-1 mb-0 max-h-32 overflow-y-auto rounded-xs bg-surface px-2 py-1.5 font-mono whitespace-pre-wrap break-all text-ink-2">{result.detail}</p>
                  </details>
                )}
              </div>
            )}
          </div>
        )}
        {/* form-submit: only-if !readOnly, !done — 只读时不能改；测试通过且没有改动时底栏换成下一步（让 Agent 改用它），回车不再重测 */}
        <form
          id="provider-form"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            // 点「仍然保存」（左下那个按钮）才直接保存；回车与点主按钮一致：先测试再保存（没有改动时只测已保存的配置）
            const via = (e.nativeEvent as SubmitEvent).submitter;
            if (via?.hasAttribute("data-provider-save-anyway")) {
              if (canSubmit) void save().then((saved) => saved && onClose());
            } else if (!readOnly && canRunTest) void saveAndTest();
          }}
        >
          <ProviderFields builtinCatalog={builtinCatalog} draft={draft} errors={errors} onChange={setDraft} isNew={!shown} hasSecret={carry.keepsSecret} secretNote={carry.note} readOnly={readOnly} catalogue={catalogue} />
        </form>
      </Drawer>
      {guard.dialog}
      {remote.dialog}
      {copyKey > 0 && existing && <CopyProviderDialog key={copyKey} mode="push" provider={existing} targets={copyTargets} open={copying} onClose={() => setCopying(false)} onSwitched={onClose} refresh={refresh} />}
      {applying && existing && <ApplyModelDialog provider={existing} data={data} refresh={refresh} onClose={() => setApplying(false)} onDone={() => {
        setApplying(false);
        onClose();
      }} />}
    </>
  );
}
