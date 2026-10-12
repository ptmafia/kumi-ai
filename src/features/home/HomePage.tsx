import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { api, apiFetch, post } from "@/api";
import type { AgentConfig, Bootstrap, Resource, Session } from "../../../shared/types";
import type { HomeSuggestions } from "../../../shared/home-suggestions.ts";
import { builderAgentIdsOf } from "../../../shared/builder-agents.ts";
import { Button } from "@/components/ui/button";
import { canEdit as canEditRole } from "@/app/permissions";
import { builderAgentIds } from "@/app/builderAgents";
import { SharedHome } from "./SharedHome";
import { go } from "@/app/useRoute";
import { locale, t } from "@/lib/i18n";
import { readStorage, writeStorage } from "@/lib/storage";
import { Composer, attachmentsBlocker, type ComposerAttachment } from "@/features/conversation/Composer";
import { useComposerAttachments } from "@/features/conversation/useComposerAttachments";
import { isPreviewImage } from "../../../shared/attachments";
import { setOutbox } from "@/features/conversation/outbox";
import { addReference, type ReferenceRef } from "@/features/conversation/references";
import { commandRequest, commandsFor, lockedCommandOf, looksLikeCommand, usableCommands } from "@/features/conversation/slash";
import { enableRouteFor } from "@/features/conversation/enableBuiltin";
import { agentGroup, mentionableAgents, readRecentMentions, rememberMention } from "@/features/conversation/mentionAgents";
import { builtinEnvOf } from "../../../shared/builtin-skills.ts";
import { effectiveApprovalMode, type ApprovalMode } from "../../../shared/approval-mode";
import { draftKey, usePersistentDraft } from "@/features/conversation/drafts";
import { demoNotice } from "./demoNotice";
import { greeting } from "./greeting";
import { onboardingPrefill, routeTarget, scopeLine, suggestionView, type SuggestionView } from "./homeModel";
import { OnboardingCard, Suggestions } from "./Suggestions";
import { KumiMark } from "@/components/brand/KumiLogo";

const storageIO = { read: readStorage, write: writeStorage };

/**
 * 首页 / 新对话：问 Kumi（单一主助手计划 S1-3，设计 §4.1，效果图 01 / 02 / 11）。没有 Agent 选择器：会话都建在 Kumi 名下；
 * 要某个专用 Agent 回答就 @ 它（输入框开头「↪ Y ×」），第一条由它回答，会话仍属于 Kumi（复用会话里的点名，at-agent 设计）。
 * 发送 = 先建会话 → 输入放进 outbox（连同点名、引用、命令）→ 跳到会话页，由会话页真正发起运行；第一次运行失败时错误与重试在会话页原地显示。
 * 附件：选好 / 粘贴 / 拖入就传到 /uploads（只属于自己、24 小时有效）；建会话时一起认领进新会话，随第一条输入发出。
 * 「试试」与输入框下的一行来自 GET /home/suggestions（按已有本体、最近的会话、自建的自动规则拼，不调模型）。
 */
export function HomePage({ data, agentId, refresh }: { data: Bootstrap; agentId?: string; refresh: () => Promise<void> }) {
  const ws = data.workspace.id;
  const canEdit = canEditRole(data.workspace.role);
  const kumiId = data.assistant?.agentId;
  const kumi = data.resources.find((r) => r.kind === "agent" && r.id === kumiId) as Resource<AgentConfig> | undefined;
  const hidden = useMemo(() => builderAgentIds(data.settings ?? {}), [data.settings]);
  // 能 @ 的 Agent：与会话里同一份规则（server/engine/mention.ts）——已发布或我能编辑、不是构建助手、不是 Kumi
  const mentionable = useMemo(() => (canEdit ? mentionableAgents(data.resources, { mainAgentId: kumiId, builderIds: hidden }) : []), [canEdit, data.resources, kumiId, hidden]);
  // 路由 ?agent=：能 @ 的预先 @ 它；内置构建助手（批 2 前它们的入口还在用）会话直接建在它名下
  const target = routeTarget(agentId, { kumiId, builderIds: builderAgentIdsOf(data.settings ?? {}), mentionable });
  const builder = target.kind === "builder" ? (data.resources.find((r) => r.kind === "agent" && r.id === target.agentId) as Resource<AgentConfig> | undefined) : undefined;
  /** 会话的主 Agent：Kumi（或批 2 前的构建助手入口） */
  const main = builder ?? kumi;
  const [mentionId, setMentionId] = useState<string | null>(null);
  const routedMention = target.kind === "mention" ? target.agentId : null;
  useEffect(() => {
    if (routedMention) setMentionId(routedMention);
  }, [routedMention]);
  const mentioned = mentionId ? (mentionable.find((a) => a.id === mentionId) ?? null) : null;
  /** 这一条由谁回答：@ 的 Agent，或会话的主 Agent */
  const answering = mentioned ?? main;
  const recentMentions = useMemo(() => readRecentMentions(ws, storageIO), [ws, mentionId]);

  // F5：首页的草稿也持久化；建会话成功、跳转前清空
  const [draft, setDraft] = usePersistentDraft(draftKey(ws, "home"));
  const [busy, setBusy] = useState(false);
  const { attachments, attach, remove: removeAttachment, retry: retryAttachment, seed: seedAttachments, handOff: handOffAttachments } = useComposerAttachments("/uploads");
  // 上次没发出去的附件（离开首页、刷新）：放回输入框；图片取一份预览
  useEffect(() => {
    if (!canEdit) return;
    let alive = true;
    void api<{ id: string; name: string; mimeType: string; size: number }[]>("/uploads")
      .then(async (list) => {
        const restored: ComposerAttachment[] = await Promise.all(
          list.map(async (u) => {
            let previewUrl: string | undefined;
            if (isPreviewImage(u.mimeType))
              previewUrl = await apiFetch(`/uploads/${encodeURIComponent(u.id)}/preview`)
                .then(async (r) => (r.ok && alive ? URL.createObjectURL(await r.blob()) : undefined))
                .catch(() => undefined);
            return { id: "restored-" + u.id, uploadId: u.id, name: u.name, mimeType: u.mimeType, size: u.size, status: "done" as const, progress: 1, ...(previewUrl ? { previewUrl } : {}) };
          }),
        );
        if (alive) seedAttachments(restored);
        else for (const a of restored) if (a.previewUrl) URL.revokeObjectURL(a.previewUrl);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 打开首页时恢复一次
  }, []);

  // 「试试」与输入框下的一行：查看者没有输入框，不取
  const [home, setHome] = useState<HomeSuggestions | null>(null);
  useEffect(() => {
    if (!canEdit) return;
    let alive = true;
    void api<HomeSuggestions>("/home/suggestions")
      .then((v) => alive && setHome(v))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [ws, canEdit]);

  /** 首页也能 @ 资产：建好会话后随第一条输入一起发出 */
  const [references, setReferences] = useState<ReferenceRef[]>([]);
  const addRef = (r: ReferenceRef) =>
    setReferences((cur) => {
      const out = addReference(cur, r);
      if (out.error) toast.error(out.error);
      return out.list;
    });
  /** 这一条的推理深度（null = 跟随回答的 Agent）与新会话的确认方式（null = 跟随 Kumi：每次确认） */
  const [reasoning, setReasoning] = useState<AgentConfig["reasoningLevel"] | null>(null);
  const [approval, setApproval] = useState<ApprovalMode | null>(null);
  // 首页的 / 与会话页同一份：模板、技能、按开关提供的内置技能（shared/builtin-skills.ts），没开启的内置技能灰着放最后
  const env = useMemo(() => builtinEnvOf(data.settings), [data.settings]);
  const commands = useMemo(() => commandsFor(answering, data.resources, env), [answering, data.resources, env]);
  const enableCommand = (c: Parameters<typeof enableRouteFor>[0]) => {
    const route = enableRouteFor(c, { agent: answering, role: data.workspace.role, env });
    return route ? () => go(route) : undefined;
  };
  const reasoningSupported = !!answering && answering.data.providerId !== "demo" && !!(data.resources.find((r) => r.kind === "provider" && r.id === answering.data.providerId)?.data as { supportsReasoning?: boolean } | undefined)?.supportsReasoning;
  // 确认方式作用于新会话：Kumi 会话谁发起谁选，只有「始终询问 / 重要操作时询问」；构建助手照旧要能编辑它
  const onKumi = !builder;
  const canChangeApproval = onKumi || (canEditRole(data.workspace.role) && !!builder && (builder.permission === undefined || builder.permission === "edit" || builder.permission === "manage"));
  const hasProvider = data.resources.some((r) => r.kind === "provider");

  const fileInput = useRef<HTMLInputElement>(null);
  /** 预填一句话并把光标放进输入框（「试试」、新用户卡的按钮） */
  const prefill = (text: string) => {
    setDraft(text);
    requestAnimationFrame(() => {
      const el = document.querySelector<HTMLTextAreaElement>("[data-composer-root] textarea");
      if (!el) return;
      el.focus();
      el.setSelectionRange(text.length, text.length);
    });
  };
  const pick = (s: SuggestionView) => {
    if (s.action.kind === "session") return go({ name: "chat", sessionId: s.action.sessionId });
    prefill(s.action.text);
    if (s.action.kind === "upload") fileInput.current?.click();
  };

  const send = async () => {
    const input = draft.trim();
    if (!input || busy) return;
    // 没开启的内置技能：输入框里已经写明原因、发送键不可用；键盘等路径再兜一次，不当普通消息发出去
    if (lockedCommandOf(input, commands)) return;
    const command = commandRequest(input, commands);
    if (!command && looksLikeCommand(input) && usableCommands(commands).length) return void toast.error(t("没有这个模板或技能：{name}", { name: input.split(/\s/)[0] }));
    // 附件还没全部传好时发送按钮不可用；键盘等路径再兜一次
    const blocker = attachmentsBlocker(attachments);
    if (blocker) return void toast.error(blocker);
    const sent = attachments.filter((a) => a.uploadId);
    setBusy(true);
    try {
      // 不带 agentId = Kumi（POST /sessions）；附件在建会话时认领进新会话（服务端先校验：别人的、过期的、超限的直接拒绝，不建会话）
      const s = await post<Session>("/sessions", { ...(builder ? { agentId: builder.id } : kumiId ? { agentId: kumiId } : {}), ...(approval ? { approvalMode: approval } : {}), ...(sent.length ? { attachments: sent.map((a) => a.uploadId!) } : {}) });
      // 首页 @ 了 Agent：第一条以它回答（会话页发送时带上点名，服务端按 assertMentionable 再核一次）
      const mention = mentioned ? { id: mentioned.id, name: mentioned.name } : null;
      setOutbox(s.id, input, references, { ...(command ? { command } : {}), reasoningLevel: reasoning, ...(mention ? { mention } : {}), ...(sent.length ? { attachments: sent } : {}) });
      if (mention) rememberMention(ws, mention.id, storageIO);
      // 交给会话页：从首页输入框拿掉，本地预览由会话页继续用
      handOffAttachments(new Set(sent.map((a) => a.id)));
      setReasoning(null);
      setDraft("");
      setReferences([]);
      setMentionId(null);
      go({ name: "chat", sessionId: s.id });
      void refresh().catch(() => {});
    } catch (e) {
      toast.error(t("新建会话失败：{message}", { message: (e as Error).message }));
      setBusy(false);
    }
  };

  // 查看者不能发起会话：首页换成「共享给我的」（K-24）
  if (data.workspace.role === "viewer") return <SharedHome name={data.user.name} />;

  const scope = scopeLine(home?.scope);
  const suggestions = (home?.suggestions ?? []).map(suggestionView);
  const starters = (builder?.data.starters ?? []).slice(0, 4);
  // 演示模式：只在工作空间还没有模型连接时提示（有连接时 Kumi 每次运行用工作空间默认模型）
  const notice = !hasProvider ? demoNotice({ role: data.workspace.role, hasProvider, agentId: main?.id ?? "" }) : null;
  return (
    <div className="relative flex min-h-0 flex-1 flex-col items-center overflow-y-auto px-6 pb-16">
      {/* 标志（40px + mb-4）加在问候语上方，顶部留白减去同样的 56px，输入框位置不变——窄屏 @ 选择列表向上弹出时不钻到顶栏下面 */}
      <div className="mt-[calc(18vh_-_56px)] flex w-full max-w-[640px] flex-col gap-4">
        <div className="flex flex-col items-center text-center">
          <KumiMark size={40} className="mb-4" />
          <h1 className="m-0 font-serif text-display font-medium text-ink">
            {t("{greeting}，{name}", { greeting: greeting(new Date()), name: data.user.name })}
          </h1>
          <p className="mt-2 mb-0 text-body text-ink-3">{t("有什么想弄清的，直接问 Kumi。")}</p>
        </div>
        <div className="flex flex-col gap-2">
          <Composer
            value={draft}
            onChange={setDraft}
            mode={!canEdit ? "readonly" : busy ? "sending" : "idle"}
            placeholder={mentioned ? t("给 {name} 发消息", { name: mentioned.name }) : t("问 Kumi…")}
            commands={commands}
            enableCommand={enableCommand}
            readonlyText={t("你是查看者，无法发起会话")}
            onSend={() => void send()}
            onSteer={() => {}}
            onStop={() => {}}
            hint={null}
            autoFocus
            attachments={attachments}
            onAttach={canEdit ? attach : undefined}
            onRemoveAttachment={removeAttachment}
            onRetryAttachment={retryAttachment}
            references={references}
            onAddReference={canEdit ? addRef : undefined}
            onRemoveReference={(id) => setReferences((cur) => cur.filter((x) => x.id !== id))}
            // @ 选择器：「交给 Agent 回答」+「资产」两组（效果图 11）；选了 Agent，这一条由它回答，不选就是 Kumi 回答
            mention={
              main && mentionable.length
                ? { main, current: mentioned, options: mentionable, recentIds: recentMentions, popularIds: data.popularAgentIds ?? [], onChange: (id) => setMentionId(id), locked: null }
                : undefined
            }
            agentGroup={
              mentionable.length
                ? {
                    forQuery: (q: string, limit?: number) => agentGroup(mentionable, { query: q, recentIds: recentMentions, popularIds: data.popularAgentIds ?? [], locale: locale(), limit }),
                    onPick: (a) => setMentionId(a.id),
                    currentId: mentionId,
                  }
                : undefined
            }
            reasoning={reasoningSupported && answering ? { value: reasoning, agentLevel: answering.data.reasoningLevel ?? "off", onChange: setReasoning } : undefined}
            approval={
              main
                ? {
                    value: approval ?? (onKumi ? "ask" : effectiveApprovalMode(null, main.data)),
                    canChange: canChangeApproval,
                    onChange: setApproval,
                    sandbox: env.sandbox && (onKumi || main.data.sandboxTools === true),
                    ...(onKumi ? { noSolo: true } : {}),
                  }
                : undefined
            }
          />
          {/* 输入框下的一行（效果图 01 / 02）：按哪些本体回答 · 可用多少系统集成 / 技能 / 工具 */}
          {scope && !builder && (
            <p data-home-scope className="m-0 truncate px-1 text-caption text-ink-3" title={scope}>
              {scope}
            </p>
          )}
        </div>
        {canEdit && builder && starters.length > 0 && (
          <div className="grid grid-cols-2 gap-2">
            {starters.map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => prefill(s)}
                className="rounded-lg border border-border-soft bg-surface px-3 py-2.5 text-left outline-none transition-colors duration-fast hover:bg-hover focus-visible:shadow-focus"
              >
                <span className="line-clamp-2 text-ui text-ink-2">{s}</span>
              </button>
            ))}
          </div>
        )}
        {canEdit && !builder && home && (
          <div className="mt-4 flex flex-col gap-4">
            <Suggestions items={suggestions} personalized={home.hasPublishedOntology} onPick={pick} />
            {!home.hasPublishedOntology && <OnboardingCard onOntology={() => prefill(onboardingPrefill().ontology)} onConnect={() => prefill(onboardingPrefill().connect)} />}
          </div>
        )}
        {/* 「上传文件」建议：选好文件就和点「+ → 上传附件」一样加进输入框 */}
        <input
          ref={fileInput}
          type="file"
          multiple
          hidden
          aria-hidden
          tabIndex={-1}
          onChange={(e) => {
            const files = Array.from(e.target.files ?? []);
            e.target.value = "";
            if (files.length) attach(files);
          }}
        />
      </div>
      {notice && <DemoNotice {...notice} />}
    </div>
  );
}

function DemoNotice({ text, link, primary }: ReturnType<typeof demoNotice>) {
  if (primary && link)
    return (
      <div role="note" className="mt-6 flex w-full max-w-[640px] items-center gap-3 rounded-lg border border-border-soft bg-surface px-4 py-3">
        <p className="m-0 min-w-0 flex-1 text-ui text-ink-2">{text}</p>
        <Button asChild size="sm" className="shrink-0">
          <a href={link.href}>{link.label}</a>
        </Button>
      </div>
    );
  return (
    <p className="absolute bottom-4 m-0 text-caption text-ink-3">
      {text}
      {link && (
        <a href={link.href} className="text-accent-ink underline underline-offset-3">
          {link.label}
        </a>
      )}
    </p>
  );
}
