import { useRef, useState } from "react";
import { toast } from "sonner";
import { FileJson, Lock } from "lucide-react";
import { post } from "@/api";
import type { Bootstrap, Session } from "../../../shared/types";
import { TEMPLATES, templateQuestionCount, type TemplateId } from "../../../shared/forms/templates.ts";
import type { Locale } from "../../../shared/forms/form.ts";
import { isBillingErrorCode } from "../../../shared/billing/errors.ts";
import { PageHeader } from "@/components/PageHeader";
import { EmptyState } from "@/components/EmptyState";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { canEdit as canEditRole } from "@/app/permissions";
import { go } from "@/app/useRoute";
import { locale, t } from "@/lib/i18n";
import { Composer, attachmentsBlocker } from "@/features/conversation/Composer";
import { useComposerAttachments } from "@/features/conversation/useComposerAttachments";
import { setOutbox } from "@/features/conversation/outbox";
import { addReference, type ReferenceRef } from "@/features/conversation/references";
import { sessionBuildBody } from "@/features/home/kumiBuild";
import { createForm, importForm } from "./api";

/** Kumi 界面语言 → 新表单的默认语言（与服务端 formLocaleOf 一致） */
const FORM_LOCALE: Record<string, Locale> = { zh: "zh-CN", en: "en-US", ja: "ja-JP" };
const formLocale = (): Locale => FORM_LOCALE[locale()] ?? "zh-CN";

/**
 * 新建表单（设计 docs/superpowers/specs/2026-11-18-official-modules-design.md §7「新建」、静态稿 02）：
 *   - 一句话 + 附件 + @引用 → 新开一个 form 搭建会话发出第一条（与首页同一条路：POST /sessions 带 build 与附件、outbox 交给会话页）；
 *     Kumi 先出题目给你确认，再建表单、生成分步与样式，会话里回资产卡，点开进编辑器；
 *   - 从 8 个模板直接建、导入 JSON：建好直接进编辑器。
 * 查看者 / 成员不能建（服务端 403）：给一句说明，不放输入框。
 */
export function FormNewPage({ data }: { data: Bootstrap }) {
  const canEdit = canEditRole(data.workspace.role);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [creating, setCreating] = useState<TemplateId | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [references, setReferences] = useState<ReferenceRef[]>([]);
  const { attachments, attach, remove, retry, handOff } = useComposerAttachments("/uploads");
  const lang = formLocale();

  const send = async () => {
    const input = draft.trim();
    if (!input || busy) return;
    const blocker = attachmentsBlocker(attachments);
    if (blocker) return void toast.error(blocker);
    const sent = attachments.filter((a) => a.uploadId);
    setBusy(true);
    try {
      const s = await post<Session>("/sessions", {
        ...(sent.length ? { attachments: sent.map((a) => a.uploadId!) } : {}),
        ...sessionBuildBody({ kind: "form", at: Date.now() }),
      });
      setOutbox(s.id, input, references, { reasoningLevel: null, ...(sent.length ? { attachments: sent } : {}) });
      handOff(new Set(sent.map((a) => a.id)));
      go({ name: "chat", sessionId: s.id });
    } catch (e) {
      const err = e as { status?: number; code?: unknown };
      if (!(err?.status === 402 && isBillingErrorCode(err.code))) toast.error(t("新建会话失败：{message}", { message: (e as Error).message }));
      setBusy(false);
    }
  };

  const fromTemplate = async (id: TemplateId, name: string) => {
    if (creating) return;
    setCreating(id);
    try {
      const f = await createForm({ name, template: id, locale: lang });
      go({ name: "formEdit", id: f.id });
    } catch (e) {
      toast.error(t("没能建表单：{error}", { error: (e as Error).message }));
      setCreating(null);
    }
  };

  if (!canEdit)
    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        <PageHeader title={t("做一份表单")} width="standard" />
        <EmptyState icon={Lock} title={t("新建表单要编辑者权限")} description={t("可以请工作空间所有者把你设为编辑者。")} />
      </div>
    );

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto" data-form-new>
      <PageHeader
        title={t("做一份表单")}
        description={t("说清想了解什么、问谁。Kumi 先把题目列出来给你确认，再生成页面和样式。")}
        width="standard"
        actions={
          <Button variant="secondary" onClick={() => setImportOpen(true)} data-form-import>
            <FileJson />
            {t("导入 JSON")}
          </Button>
        }
      />
      <div className="flex flex-col gap-6 px-4 pb-10 md:px-8">
        <section aria-label={t("用一句话新建")} className="flex flex-col gap-2">
          <Composer
            value={draft}
            onChange={setDraft}
            mode={busy ? "sending" : "idle"}
            placeholder={t("例：给买过 CICA 套装的客户做一份购后满意度调研：NPS、最喜欢哪个单品、复购意愿，日英双语")}
            onSend={() => void send()}
            onSteer={() => {}}
            onStop={() => {}}
            sendLabel={t("先出题目")}
            hint={busy ? t("正在新建会话…") : t("可以附上去年的问卷、产品资料；@ 本体里的产品，题目会按真实单品出选项")}
            autoFocus
            attachments={attachments}
            onAttach={attach}
            onRemoveAttachment={remove}
            onRetryAttachment={retry}
            references={references}
            onAddReference={(r) =>
              setReferences((cur) => {
                const out = addReference(cur, r);
                if (out.error) toast.error(out.error);
                return out.list;
              })
            }
            onRemoveReference={(id) => setReferences((cur) => cur.filter((x) => x.id !== id))}
          />
        </section>
        <section aria-labelledby="form-templates" className="flex flex-col gap-2">
          <h2 id="form-templates" className="m-0 text-caption font-medium text-ink-3">
            {t("或者从一个模板开始")}
          </h2>
          <ul className="m-0 grid list-none grid-cols-1 gap-2 p-0 sm:grid-cols-2 lg:grid-cols-4">
            {TEMPLATES.map((tpl) => {
              const name = tpl.name[lang] ?? tpl.name["en-US"] ?? "";
              const desc = tpl.description[lang] ?? tpl.description["en-US"] ?? "";
              return (
                <li key={tpl.id}>
                  <button
                    type="button"
                    data-form-template={tpl.id}
                    disabled={!!creating}
                    onClick={() => void fromTemplate(tpl.id, name)}
                    className="relative hit-area flex h-full w-full flex-col items-start gap-1 rounded-lg border border-border-soft bg-surface px-3 py-2.5 text-left outline-none transition-colors duration-fast ease-standard hover:border-border-strong hover:bg-hover focus-visible:shadow-focus disabled:opacity-60"
                  >
                    <span className="flex w-full items-center gap-2">
                      <span className="min-w-0 flex-1 truncate text-ui font-medium text-ink">{name}</span>
                      {creating === tpl.id ? <Spinner className="size-3.5" /> : <span className="shrink-0 text-micro text-ink-3 tabular-nums">{t("{n} 题", { n: templateQuestionCount(tpl.id) })}</span>}
                    </span>
                    <span className="line-clamp-2 text-caption text-ink-3">{desc}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      </div>
      <ImportDialog open={importOpen} onOpenChange={setImportOpen} />
    </div>
  );
}

/** 导入 JSON：粘贴或选文件（ImportFile：表单定义 + 已有答卷），建好进编辑器 */
function ImportDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const file = useRef<HTMLInputElement>(null);
  const submit = async () => {
    if (!text.trim() || busy) return;
    setBusy(true);
    setError("");
    try {
      JSON.parse(text);
    } catch {
      setBusy(false);
      return setError(t("不是有效的 JSON，检查一下有没有复制完整"));
    }
    try {
      const f = await importForm(text);
      onOpenChange(false);
      toast.success(t("已导入「{name}」", { name: f.name }));
      go({ name: "formEdit", id: f.id });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={(v) => !busy && onOpenChange(v)}>
      <DialogContent size="lg">
        <DialogHeader>
          <DialogTitle>{t("导入 JSON")}</DialogTitle>
          <DialogDescription>{t("选从 Kumi 编辑器「导出」下载的文件，或把别处做过的调研（表单定义和已有答卷）整理成 Kumi 的导入格式粘贴进来。带答卷的导入后默认暂停收集，不带答卷的建成草稿。")}</DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-2">
          <Textarea
            aria-label={t("JSON 内容")}
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              setError("");
            }}
            rows={10}
            className="font-mono text-caption"
            placeholder={'{ "form": { … }, "responses": [ … ] }'}
            aria-invalid={error ? true : undefined}
          />
          {error && (
            <p role="alert" className="m-0 text-caption text-err-fg">
              {error}
            </p>
          )}
          <input
            ref={file}
            type="file"
            accept="application/json,.json"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) void f.text().then((s) => (setText(s), setError("")));
            }}
          />
        </DialogBody>
        <DialogFooter
          start={
            <Button variant="ghost" onClick={() => file.current?.click()} disabled={busy}>
              {t("选文件…")}
            </Button>
          }
        >
          <Button variant="secondary" onClick={() => onOpenChange(false)} disabled={busy}>
            {t("取消")}
          </Button>
          <Button onClick={() => void submit()} disabled={!text.trim() || busy}>
            {busy && <Spinner className="size-3.5" />}
            {t("导入")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
