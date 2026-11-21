import { useState } from "react";
import { toast } from "sonner";
import { FileInput, FilePlus2, Frame, Lock, MessageSquareText } from "lucide-react";
import { post } from "@/api";
import type { Bootstrap, Session } from "../../../shared/types";
import { isBillingErrorCode } from "../../../shared/billing/errors.ts";
import { PageHeader } from "@/components/PageHeader";
import { EmptyState } from "@/components/EmptyState";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { canEdit as canEditRole } from "@/app/permissions";
import { go } from "@/app/useRoute";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { Composer, attachmentsBlocker, type ComposerAttachment } from "@/features/conversation/Composer";
import { useComposerAttachments } from "@/features/conversation/useComposerAttachments";
import { setOutbox } from "@/features/conversation/outbox";
import { addReference, type ReferenceRef } from "@/features/conversation/references";
import { sessionBuildBody } from "@/features/home/kumiBuild";
import { followLandingBuild } from "@/features/modules/moduleEvents";
import { DesignSpecPicker, useDesignSpecOptions, type SpecChoice } from "@/features/design-spec/DesignSpecPicker";
import { createLandingPage } from "./api";
import { figmaPrompt, isFigmaUrl } from "./model";
import { ImportFlow, ImportStart } from "./import/ImportFlow";

type Way = "sentence" | "figma" | "import";

/**
 * 新建落地页（设计 docs/superpowers/specs/2026-11-18-official-modules-design.md §8「新建」，静态稿 05）：三条路进同一个编辑器。
 *   - 从一句话建：一句话 + 附件 + @引用 → 新开 landing_page 搭建会话发出第一条（与首页同一条路）；Kumi 先出结构给你确认，再建页面、逐块写进去；
 *   - 照 Figma 还原：贴设计稿链接 → 同样进 landing_page 搭建会话（Agent 用 figma_read 读稿；没连 Figma 时在对话里引导去连）；
 *     两条路都在写进第一块时从会话页跳进编辑器，看着页面逐块长出来；
 *   - 导入已有网页：上传 HTML / ZIP 或填网址 → 服务端解析 → 审阅（脚本去留、还原风险、版权确认）→ 初稿一次写进新页面、进编辑器，AI 对照原页补齐（import/ImportFlow.tsx）；
 *     导入有自己的地址（?import=<id>），处理中可以离开再回来；
 *   - 空白页：直接建一份 v4 空白骨架，进编辑器。
 * 查看者 / 成员不能建（服务端 403）：给一句说明，不放输入框。
 */
export function LandingPageNewPage({ data, spec: preset, way: presetWay, importId }: { data: Bootstrap; spec?: string; way?: "import"; importId?: string }) {
  const canEdit = canEditRole(data.workspace.role);
  const [wayState, setWay] = useState<Way>(importId || presetWay === "import" ? "import" : "sentence");
  // 地址里带着一次导入（进度 / 审阅）时一定在「导入」这一项
  const way: Way = importId ? "import" : wayState;
  // 设计规范（设计 2026-11-19 §4）：可选、带默认——不动就是工作空间最近的一套；从设计规范页「在落地页里用」进来时预选那一套。
  // 照 Figma 还原不套规范（按设计稿原样）；工作空间还没有规范时这一行不出现，原流程不变
  const specs = useDesignSpecOptions(canEdit);
  const [spec, setSpec] = useState<SpecChoice>(preset ?? null);
  const specChoice = (): string | undefined => (way === "figma" ? "none" : spec === null ? undefined : spec);
  const [busy, setBusy] = useState(false);
  const [blank, setBlank] = useState(false);
  const files = useComposerAttachments("/uploads");
  const { handOff } = files;

  /** 新开搭建会话、第一条交给会话页发出；写进第一块时跳进编辑器 */
  const start = async (input: string, references: ReferenceRef[], sent: ComposerAttachment[]): Promise<boolean> => {
    setBusy(true);
    try {
      const build = sessionBuildBody({ kind: "landing_page", at: Date.now() }).build!;
      const chosen = specChoice();
      const s = await post<Session>("/sessions", {
        ...(sent.length ? { attachments: sent.map((a) => a.uploadId!) } : {}),
        build: { ...build, ...(chosen ? { designSpecId: chosen } : {}) },
      });
      setOutbox(s.id, input, references, { reasoningLevel: null, ...(sent.length ? { attachments: sent } : {}) });
      handOff(new Set(sent.map((a) => a.id)));
      followLandingBuild(s.id);
      go({ name: "chat", sessionId: s.id });
      return true;
    } catch (e) {
      const err = e as { status?: number; code?: unknown };
      if (!(err?.status === 402 && isBillingErrorCode(err.code))) toast.error(t("新建会话失败：{message}", { message: (e as Error).message }));
      setBusy(false);
      return false;
    }
  };

  const createBlank = async () => {
    if (blank) return;
    setBlank(true);
    try {
      // 空白页：用这里选的规范（不动就是最近的一套），与怎么开始无关
      const chosen = spec === null ? undefined : spec;
      const p = await createLandingPage({ name: t("未命名落地页"), ...(chosen ? { designSpecId: chosen } : {}) });
      go({ name: "landingPageEdit", id: p.id });
    } catch (e) {
      toast.error(t("没能建落地页：{error}", { error: (e as Error).message }));
      setBlank(false);
    }
  };

  if (!canEdit)
    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        <PageHeader title={t("做一个落地页")} width="standard" />
        <EmptyState icon={Lock} title={t("新建落地页要编辑者权限")} description={t("可以请工作空间所有者把你设为编辑者。")} />
      </div>
    );

  const ways: { id: Way; icon: typeof Frame; title: string; desc: string }[] = [
    { id: "sentence", icon: MessageSquareText, title: t("从一句话建"), desc: t("说产品、卖点、投给谁。Kumi 先出结构给你确认，再逐块生成。") },
    { id: "figma", icon: Frame, title: t("照 Figma 还原"), desc: t("贴设计稿链接。按设计稿还原成可编辑的页面，不改设计。") },
    { id: "import", icon: FileInput, title: t("导入已有网页"), desc: t("上传 HTML、ZIP 或填网页地址。转成可编辑的页面，追踪代码可以一起带过来。") },
  ];

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto" data-lp-new>
      <PageHeader
        title={t("做一个落地页")}
        description={t("从一句话开始、给一份 Figma 设计稿，或导入已有的网页。都进同一个编辑器。")}
        width="standard"
        actions={
          <Button variant="secondary" onClick={() => void createBlank()} disabled={blank} data-lp-new-blank>
            {blank ? <Spinner className="size-3.5" /> : <FilePlus2 />}
            {t("空白页")}
          </Button>
        }
      />
      <div className="flex flex-col gap-4 px-4 pb-10 md:px-8">
        <div role="radiogroup" aria-label={t("怎么开始")} className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          {ways.map((w) => (
            <button
              key={w.id}
              type="button"
              role="radio"
              aria-checked={way === w.id}
              onClick={() => {
                setWay(w.id);
                // 从某次导入的审阅回到别的起点：地址换回新建页（导入还在「最近的导入」里）
                if (importId && w.id !== "import") go({ name: "landingPageNew" });
              }}
              data-lp-new-way={w.id}
              className={cn(
                "relative hit-area flex items-start gap-3 rounded-lg border bg-surface px-4 py-3 text-left outline-none transition-colors duration-fast ease-standard hover:bg-hover focus-visible:shadow-focus",
                way === w.id ? "border-accent-ink ring-1 ring-accent-ink" : "border-border-soft hover:border-border-strong",
              )}
            >
              <w.icon aria-hidden className={cn("mt-0.5 size-4 shrink-0", way === w.id ? "text-accent-ink" : "text-ink-3")} />
              <span className="min-w-0 flex-1">
                <span className="block text-ui font-medium text-ink">{w.title}</span>
                <span className="block text-caption text-ink-3">{w.desc}</span>
              </span>
            </button>
          ))}
        </div>
        {way === "sentence" && specs.specs && specs.specs.length > 0 && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1" data-lp-new-spec>
            <Label htmlFor="lp-new-spec" className="text-caption text-ink-2">
              {t("设计规范")}
            </Label>
            <DesignSpecPicker id="lp-new-spec" className="w-72 max-w-full" value={spec} onChange={setSpec} specs={specs.specs} latestId={specs.latestId} allowNone />
            <span className="min-w-0 flex-1 text-caption text-ink-3">{t("配色、字体写进页面主题，AI 写文案按它的语气与禁用；空白页也用它")}</span>
          </div>
        )}
        {way === "sentence" ? (
          <SentenceStart busy={busy} files={files} onStart={start} />
        ) : way === "figma" ? (
          <FigmaStart busy={busy} onStart={(text) => start(text, [], [])} />
        ) : importId ? (
          <ImportFlow key={importId} id={importId} />
        ) : (
          <ImportStart />
        )}
      </div>
    </div>
  );
}

function SentenceStart({ busy, files, onStart }: { busy: boolean; files: ReturnType<typeof useComposerAttachments>; onStart: (input: string, references: ReferenceRef[], sent: ComposerAttachment[]) => Promise<boolean> }) {
  const { attachments, attach, remove, retry } = files;
  const [draft, setDraft] = useState("");
  const [references, setReferences] = useState<ReferenceRef[]>([]);
  const send = () => {
    const input = draft.trim();
    if (!input || busy) return;
    const blocker = attachmentsBlocker(attachments);
    if (blocker) return void toast.error(blocker);
    void onStart(input, references, attachments.filter((a) => a.uploadId));
  };
  return (
    <section aria-label={t("从一句话建")} className="flex flex-col gap-2" data-lp-new-sentence>
      <Composer
        value={draft}
        onChange={setDraft}
        mode={busy ? "sending" : "idle"}
        placeholder={t("例：给 CICA 修护精华做一个落地页，投 Meta 冷流量，主打敏感肌 7 天见效，CTA 是领取试用装，PC 和手机都要")}
        onSend={send}
        onSteer={() => {}}
        onStop={() => {}}
        sendLabel={t("先出结构")}
        hint={busy ? t("正在新建会话…") : t("可以附上产品图、旧页面截图；@ 本体里的品牌或产品，配色、字体和卖点按它来")}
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
  );
}

function FigmaStart({ busy, onStart }: { busy: boolean; onStart: (text: string) => Promise<boolean> }) {
  const [url, setUrl] = useState("");
  const [extra, setExtra] = useState("");
  const [touched, setTouched] = useState(false);
  const ok = isFigmaUrl(url);
  const bad = touched && url.trim() !== "" && !ok;
  const submit = () => {
    setTouched(true);
    if (!ok || busy) return;
    void onStart(figmaPrompt(url, extra));
  };
  return (
    <section aria-label={t("照 Figma 还原")} className="flex flex-col gap-3 rounded-lg border border-border-soft bg-surface p-4" data-lp-new-figma>
      <div className="flex flex-col gap-1">
        <Label htmlFor="lp-figma-url" className="text-ui text-ink">
          {t("设计稿链接")}
        </Label>
        <Input
          id="lp-figma-url"
          autoFocus
          value={url}
          placeholder="https://www.figma.com/design/…"
          aria-invalid={bad || undefined}
          aria-describedby="lp-figma-url-hint"
          onChange={(e) => setUrl(e.target.value)}
          onBlur={() => setTouched(true)}
          onKeyDown={(e) => e.key === "Enter" && submit()}
        />
        <p id="lp-figma-url-hint" className={cn("m-0 text-caption", bad ? "text-err-fg" : "text-ink-3")}>
          {bad ? t("这不是 Figma 设计稿的链接：在 Figma 里选中页面的 Frame，右键「复制链接」") : t("在 Figma 里选中整页的 Frame，右键「复制链接」；有手机稿的话 PC 和手机稿放在同一页里")}
        </p>
      </div>
      <div className="flex flex-col gap-1">
        <Label htmlFor="lp-figma-extra" className="text-caption text-ink-2">
          {t("补充要求（可选）")}
        </Label>
        <Textarea id="lp-figma-extra" rows={2} value={extra} onChange={(e) => setExtra(e.target.value)} placeholder={t("例：按钮都跳到 #form；手机版按 SP Frame")} />
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button onClick={submit} disabled={busy || (touched && !ok)} data-lp-figma-start>
          {busy ? <Spinner className="size-3.5" /> : <Frame />}
          {t("开始还原")}
        </Button>
        <p className="m-0 min-w-0 flex-1 text-caption text-ink-3">
          {t("Kumi 读设计稿的节点、导出图片，按区块重建成可编辑的页面。还没连 Figma 时，它会在对话里带你连上（个人访问令牌，只读），连好接着还原。")}
        </p>
      </div>
    </section>
  );
}
