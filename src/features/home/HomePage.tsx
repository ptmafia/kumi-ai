import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { api, apiFetch, post } from "@/api";
import type { AgentConfig, Bootstrap, Resource, Session } from "../../../shared/types";
import type { HomeSuggestions } from "../../../shared/home-suggestions.ts";
import { Button } from "@/components/ui/button";
import { canEdit as canEditRole, canRun } from "@/app/permissions";
import { hiddenAgentIds } from "@/app/hiddenAgents";
import { SharedHome } from "./SharedHome";
import { go } from "@/app/useRoute";
import { locale, t } from "@/lib/i18n";
import { readStorage, writeStorage } from "@/lib/storage";
import { Composer, attachmentsBlocker, type ComposerAttachment } from "@/features/conversation/Composer";
import { useComposerAttachments } from "@/features/conversation/useComposerAttachments";
import { isPreviewImage } from "../../../shared/attachments";
import { setOutbox } from "@/features/conversation/outbox";
import { addReference, type ReferenceRef } from "@/features/conversation/references";
import { learnPrefix } from "@/features/learn/model";
import { commandRequest, commandsFor, kumiView, lockedCommandOf, looksLikeCommand, usableCommands } from "@/features/conversation/slash";
import { enableRouteFor } from "@/features/conversation/enableBuiltin";
import { agentGroup, mentionableAgents, readRecentMentions, rememberMention } from "@/features/conversation/mentionAgents";
import { builtinEnvOf } from "../../../shared/builtin-skills.ts";
import type { ApprovalMode } from "../../../shared/approval-mode";
import { draftKey, loadDraft, saveDraft, usePersistentDraft } from "@/features/conversation/drafts";
import { NoModelBanner } from "@/features/settings/providers/NoModelBanner";
import { greeting } from "./greeting";
import { homeSuggestionsFor, routeTarget, suggestionView, type SuggestionView } from "./homeModel";
import { enabledModuleIds } from "@/features/modules/entries";
import { useModules } from "@/features/modules/useModules";
import { followLandingBuild } from "@/features/modules/moduleEvents";
import { buildChip, buildIntentHint, buildOptionsFor, draftAfterCancel, KUMI_LANDING_EVENT, sessionBuildBody, takeBuildIntent, type BuildIntent } from "./kumiBuild";
import { useBuildGate } from "./useBuildGate";
import type { SessionBuildKind } from "../../../shared/types";
import { openKumiBuild } from "./openKumi";
import { isBillingErrorCode } from "../../../shared/billing/errors.ts";
import { Suggestions } from "./Suggestions";
import { useOnboardingLanding } from "@/features/onboarding/useOnboardingLanding";
import { loadOnboarding } from "@/features/onboarding/OnboardingContext";
import { TodaySection } from "./Today";
import { HomePins } from "./HomePins";
import { HatchBoard } from "@/features/hatch/HatchBoard";
import { useHatchFresh } from "@/features/hatch/live";
import { useDecisionBadge } from "@/features/decisions/badge";
import { DecisionsHomeLine } from "@/features/decisions/Lists";
import { AnswerFirst } from "./AnswerFirst";
import { Skeleton } from "@/components/ui/skeleton";
import { preloadConversationPage, whenIdle } from "@/app/preload";
import { KumiMark } from "@/components/brand/KumiLogo";
import { NARRATIVE } from "../../../shared/narrative.ts";

const storageIO = { read: readStorage, write: writeStorage };

/**
 * 首页 / 新对话：问 Kumi（单一主助手计划 S1-3，设计 §4.1，效果图 01 / 02 / 11）。没有 Agent 选择器：会话都建在 Kumi 名下；
 * 要某个专用 Agent 回答就 @ 它（输入框开头「↪ Y ×」），第一条由它回答，会话仍属于 Kumi（复用会话里的点名，at-agent 设计）。
 * 发送 = 先建会话 → 输入放进 outbox（连同点名、引用、命令）→ 跳到会话页，由会话页真正发起运行；第一次运行失败时错误与重试在会话页原地显示。
 * 附件：选好 / 粘贴 / 拖入就传到 /uploads（只属于自己、24 小时有效）；建会话时一起认领进新会话，随第一条输入发出。
 * 「试试」与输入框下的一行来自 GET /home/suggestions（按已有本体、最近的会话、自建的自动规则拼，不调模型）。
 * 搭建意图（批 2 S2-5）：入口按钮（新建本体 / 接入数据 / 新建应用…，openKumiBuild）预填输入框并记下意图，输入框上方一行说明（× 取消）；
 * 第一条消息发出时会话带 build 建好，直接在搭建模式里。
 */
export function HomePage({ data, agentId, refresh }: { data: Bootstrap; agentId?: string; refresh: () => Promise<void> }) {
  const ws = data.workspace.id;
  // 能不能在首页发起会话：除了查看者都能（成员也能问 Kumi；查看者在下面换成「共享给我的」）。搭建入口另按编辑者以上
  const canEdit = canRun(data.workspace.role);
  const canBuild = canEditRole(data.workspace.role);
  // 「等你处理」的数（只数卡着的事）：孵化格子里「等你拍板」那一格与侧栏同一个数
  const decisionCount = useDecisionBadge(data).count;
  const kumiId = data.assistant?.agentId;
  const kumiRow = data.resources.find((r) => r.kind === "agent" && r.id === kumiId) as Resource<AgentConfig> | undefined;
  // 技能与模型按运行时同一规则补上（kumiView）：/ 选择、推理深度与实际运行一致
  const kumi = useMemo(() => kumiView(kumiRow, data.resources, data.settings), [kumiRow, data.resources, data.settings]);
  const hidden = useMemo(() => hiddenAgentIds(data.settings ?? {}), [data.settings]);
  // 能 @ 的 Agent：与会话里同一份规则（server/engine/mention.ts）——已发布或我能编辑、不是内置的、不是 Kumi
  const mentionable = useMemo(() => (canEdit ? mentionableAgents(data.resources, { mainAgentId: kumiId, builderIds: hidden }) : []), [canEdit, data.resources, kumiId, hidden]);
  // 路由 ?agent=：能 @ 的预先 @ 它，其余问 Kumi
  const target = routeTarget(agentId, { kumiId, mentionable });
  /** 会话的主 Agent：Kumi */
  const main = kumi;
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
  // 对话式上手：第一次进来（还没发起过会话）服务端建好「开始使用 Kumi」，换过去（src/features/onboarding）
  const landing = useOnboardingLanding(ws, () => void refresh().catch(() => {}));
  // 孵化你的 Kumi（所有者）：「今天」上方是空白画布 / 格子
  const hatchFresh = useHatchFresh(ws, data.hatch);
  // 上手还没走完：「试试」里不再放「接入数据」（和上手重复）
  const [onboardingPending, setOnboardingPending] = useState(false);
  // 「今天」起步卡出现了：「试试」不再重复接入数据、上传文件
  const [todayStart, setTodayStart] = useState(false);
  useEffect(() => {
    if (landing !== "stay") return;
    let alive = true;
    void loadOnboarding(ws, true).then((v) => alive && setOnboardingPending(!!v.state && v.state.current !== null));
    return () => {
      alive = false;
    };
  }, [ws, landing]);
  /**
   * 搭建意图：入口按钮交过来的（openKumiBuild，只交这一次，不跨页面持久化）或「+ → 让 Kumi 搭」选的，发出第一条时会话带 build。
   * 离开首页就没了：没改过的入口预填一起撤回（走查 walk-final3：意图存了 24 小时，之后无关的提问也进了搭建）。
   */
  const [intent, setIntent] = useState<BuildIntent | null>(null);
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
  // 会话页的分块在首页空闲时先取好：发第一条消息后立即上屏（界面扫描 M14）
  useEffect(() => whenIdle(preloadConversationPage), []);
  const [home, setHome] = useState<HomeSuggestions | null>(null);
  // 取不到时就地说明原因并给「重试」（门槛 M01：错误 / 无权限两态不能只是少了一块）
  const [homeError, setHomeError] = useState("");
  const [homeTry, setHomeTry] = useState(0);
  useEffect(() => {
    if (!canEdit) return;
    let alive = true;
    setHomeError("");
    void api<HomeSuggestions>("/home/suggestions")
      .then((v) => alive && setHome(v))
      .catch((e) => alive && setHomeError((e as Error).message));
    return () => {
      alive = false;
    };
  }, [ws, canEdit, homeTry]);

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

  /** 把光标放进输入框末尾 */
  const focusEnd = () =>
    requestAnimationFrame(() => {
      const el = document.querySelector<HTMLTextAreaElement>("[data-composer-root] textarea");
      if (!el) return;
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    });
  /** 预填一句话并把光标放进输入框（「试试」） */
  const prefill = (text: string) => {
    setDraft(text);
    focusEnd();
  };
  // 从别的页面带着搭建意图过来：取走（只这一次），光标放到预填的末尾；首页开着时点了入口（新用户卡）：重新取意图、读草稿
  useEffect(() => {
    const handed = takeBuildIntent(ws);
    if (handed) {
      setIntent(handed);
      focusEnd();
    }
    const onLanding = () => {
      setIntent(takeBuildIntent(ws));
      setDraft(loadDraft(draftKey(ws, "home")));
      focusEnd();
    };
    window.addEventListener(KUMI_LANDING_EVENT, onLanding);
    return () => window.removeEventListener(KUMI_LANDING_EVENT, onLanding);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 打开首页时一次
  }, [ws]);
  const cancelIntent = () => setIntent(null);
  // 离开首页时还没发出去：入口放进来、没改过的那句预填一起撤回（下次打开首页不会只剩一句没有标签的「帮我新建一个本体」）
  const leaving = useRef({ intent, draft });
  leaving.current = { intent, draft };
  useEffect(
    () => () => {
      const { intent: i, draft: d } = leaving.current;
      if (i?.prefill && draftAfterCancel(d, i) !== d) saveDraft(draftKey(ws, "home"), "");
    },
    [ws],
  );
  /** 点标签的 ×（或「+」里再点一次已选的）：连同入口放进来、还没改过的那句预填一起撤回 */
  const removeIntent = () => {
    setDraft(draftAfterCancel(draft, intent));
    cancelIntent();
  };
  const modulesOn = enabledModuleIds(useModules(data.workspace.id));
  const buildGate = useBuildGate(buildOptionsFor(data.workspace.role).some((o) => o.id === "app"));
  /** 「+ → 让 Kumi 搭」选了一种：同一个搭建意图（与入口按钮带来的一样），发第一条时会话带 build；做应用先查前置条件 */
  const chooseBuild = (kind: SessionBuildKind) =>
    buildGate.gate(kind, () => {
      const next: BuildIntent = { kind, ...(intent?.kind === kind && intent.target ? { target: intent.target } : {}), at: Date.now() };
      setIntent(next);
      focusEnd();
    });
  // Kumi 自带模块（落地页 / 表单）开着时「+ → 创建」里才有
  const buildOptions = buildOptionsFor(data.workspace.role, modulesOn);
  // 发送时真正带上的搭建：标签看得见才算（@ 了别的 Agent 时标签收起；没有这个权限的人不带，免得服务端拒绝、会话建不成）
  const sendIntent = intent && !mentioned && buildOptions.some((o) => o.id === intent.kind) ? intent : null;
  const pick = (s: SuggestionView) => {
    if (s.action.kind === "session") return go({ name: "chat", sessionId: s.action.sessionId });
    prefill(s.action.text);
    // 「上传文件」：同时打开输入框自己的选文件（与「+ → 上传附件」同一个）
    if (s.action.kind === "upload") document.querySelector<HTMLInputElement>('[data-composer-root] input[type="file"]')?.click();
  };

  /**
   * 首页「今天」里点「看原因」「准备暂停」这类：直接用这句话在 Kumi 名下开一个新会话（不动输入框里的草稿、附件和引用），
   * 确认卡在会话里出。失败照「发送」一样提示（402 由外壳弹升级对话框）
   */
  const askNow = async (text: string) => {
    if (busy || !text.trim()) return;
    setBusy(true);
    try {
      const s = await post<Session>("/sessions", { ...(kumiId ? { agentId: kumiId } : {}) });
      setOutbox(s.id, text, [], { reasoningLevel: null });
      go({ name: "chat", sessionId: s.id });
      void refresh().catch(() => {});
    } catch (e) {
      const err = e as { status?: number; code?: unknown };
      if (!(err?.status === 402 && isBillingErrorCode(err.code))) toast.error(t("新建会话失败：{message}", { message: (e as Error).message }));
      setBusy(false);
    }
  };

  /** text：首页「接上就答」里点的接着问（点一下就发出，不先放进输入框） */
  const [learnOn, setLearnOn] = useState(false);
  const send = async (text?: string) => {
    // 选了「+ → 学一下」：发出去的话前面带上「学一下：」（src/features/learn/model.ts learnPrefix）
    const input = text === undefined && learnOn ? learnPrefix(draft, t) : (text ?? draft).trim();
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
      // 会话建在 Kumi 名下；附件在建会话时认领进新会话（服务端先校验：别人的、过期的、超限的直接拒绝，不建会话）；
      // 有搭建意图时带 build，会话一建好就在搭建模式里（成员、查看者服务端 403，不建会话）
      const s = await post<Session>("/sessions", {
        ...(kumiId ? { agentId: kumiId } : {}),
        ...(approval ? { approvalMode: approval } : {}),
        ...(sent.length ? { attachments: sent.map((a) => a.uploadId!) } : {}),
        // 点的接着问是问数，不进搭建
        ...sessionBuildBody(text === undefined ? sendIntent : null),
      });
      if (intent && text === undefined) cancelIntent();
      // 「+ → 落地页」新建：写进第一块时从会话页跳进编辑器，看着页面逐块长出来
      if (text === undefined && sendIntent?.kind === "landing_page" && !sendIntent.target?.id) followLandingBuild(s.id);
      // 首页 @ 了 Agent：第一条以它回答（会话页发送时带上点名，服务端按 assertMentionable 再核一次）
      const mention = mentioned ? { id: mentioned.id, name: mentioned.name } : null;
      setOutbox(s.id, input, references, { ...(command ? { command } : {}), reasoningLevel: reasoning, ...(mention ? { mention } : {}), ...(sent.length ? { attachments: sent } : {}) });
      if (mention) rememberMention(ws, mention.id, storageIO);
      // 交给会话页：从首页输入框拿掉，本地预览由会话页继续用
      handOffAttachments(new Set(sent.map((a) => a.id)));
      setReasoning(null);
      if (text === undefined) setDraft("");
      if (text === undefined) setLearnOn(false);
      setReferences([]);
      setMentionId(null);
      go({ name: "chat", sessionId: s.id });
      void refresh().catch(() => {});
    } catch (e) {
      // 被套餐或积分拦下（402）：外壳统一弹升级对话框，这里不再叠一条提示（420 宽时会压住对话框的按钮）
      const err = e as { status?: number; code?: unknown };
      if (!(err?.status === 402 && isBillingErrorCode(err.code))) toast.error(t("新建会话失败：{message}", { message: (e as Error).message }));
      setBusy(false);
    }
  };

  // 第一次进这个工作空间：直接换到「开始使用 Kumi」那段对话（对话式上手），问的这一下首页先不画
  if (landing === "checking") return <div className="flex-1" aria-busy="true" />;
  // 查看者不能发起会话：首页换成「共享给我的」（K-24）
  if (data.workspace.role === "viewer") return <SharedHome name={data.user.name} />;

  // 孵化完成前（还在上手、没全亮）：「试试」只留接着做「开始使用 Kumi」
  const hatchSession = data.hatch && data.hatch.phase !== "hatched" && data.hatch.current !== null ? data.hatch.sessionId : undefined;
  // 还没有已发布的口径、也不在孵化格子里：「今天」是起步卡（接上数据 / 上传表格），「试试」不重复这两条
  // （todayStart 由「今天」报上来：起步卡真的出现了才去重）
  const suggestions = homeSuggestionsFor(home?.suggestions ?? [], { onboardingPending, todayStart, ...(hatchSession ? { hatchSession } : {}) }).map(suggestionView);
  return (
    // data-home-agent：新会话建在谁名下（Kumi），走查用
    <div data-home-agent={main?.id} className="relative flex min-h-0 flex-1 flex-col items-center overflow-y-auto px-6 pb-16">
      {/* 标志（40px + mb-4）加在问候语上方，顶部留白减去同样的 56px，输入框位置不变——窄屏 @ 选择列表向上弹出时不钻到顶栏下面 */}
      <div className="mt-[calc(18vh_-_56px)] flex w-full max-w-[640px] flex-col gap-4">
        <div className="flex flex-col items-center text-center">
          <KumiMark size={40} className="mb-4" />
          <h1 className="m-0 font-serif text-display font-medium text-ink">
            {t("{greeting}，{name}", { greeting: greeting(new Date()), name: data.user.name })}
          </h1>
          <p data-home-narrative className="mt-2 mb-0 max-w-[40rem] text-body text-balance text-ink-3">{t(NARRATIVE)}</p>
        </div>
        {/* 先答后建：接好平台后的第一个数、接着问、口径确认（server/ontology/default-core.ts）；不涉及「今天」 */}
        {canEdit && (
          <AnswerFirst
            canBuild={canBuild}
            onAsk={(q) => void send(q)}
            onChanged={() => setHomeTry((n) => n + 1)}
            onCustomize={() => openKumiBuild("ontology")}
          />
        )}
        <div className="flex flex-col gap-2">
          {/* Kumi 会落到演示模型时（真没有能用的模型；新空间默认沿用创建者别的空间的模型）：输入框上方一句人话、一个下一步；@ 了别的 Agent 时这一条不由 Kumi 回答 */}
          {!mentioned && <NoModelBanner data={data} refresh={refresh} />}
          <Composer
            value={draft}
            onChange={setDraft}
            mode={!canEdit ? "readonly" : busy ? "sending" : "idle"}
            // 选了「让 Kumi 搭」：占位写这种搭建该怎么开口（「告诉 Kumi 你要分析什么，它会一步步问你」）
            placeholder={mentioned ? t("给 {name} 发消息", { name: mentioned.name }) : sendIntent ? buildIntentHint(sendIntent) : t("问 Kumi…")}
            commands={commands}
            enableCommand={enableCommand}
            readonlyText={t("你是查看者，无法发起会话")}
            onSend={() => void send()}
            onSteer={() => {}}
            onStop={() => {}}
            // 建会话要等服务端（带搭建时还要进搭建模式）：底栏写一句在做什么，不只是发送键变灰
            hint={busy ? t("正在新建会话…") : null}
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
            // 「+」菜单的「让 Kumi 搭」：选了就是这条消息显式进入搭建；入口按钮带来的意图也显示成同一个标签
            learn={!mentioned && canEdit ? { value: learnOn, onChange: setLearnOn } : undefined}
            build={!mentioned ? { options: buildOptions, value: sendIntent?.kind ?? null, onChange: (id) => (id ? chooseBuild(id as SessionBuildKind) : removeIntent()), ...(sendIntent ? { chip: { ...buildChip(sendIntent), ...(sendIntent.target ? { target: sendIntent.target } : {}) } } : {}) } : undefined}
            reasoning={reasoningSupported && answering ? { value: reasoning, agentLevel: answering.data.reasoningLevel ?? "off", onChange: setReasoning } : undefined}
            approval={
              main
                ? {
                    // 没选时跟「Kumi 助手 → 权限与执行」里的默认确认方式
                    value: approval ?? data.assistant?.approval ?? "ask",
                    canChange: true,
                    onChange: setApproval,
                    sandbox: env.sandbox,
                    // 不能比所有者在「权限与执行」里设的更宽松：更宽松的档位不列出
                    cap: data.assistant?.approval ?? "ask",
                  }
                : undefined
            }
          />
        </div>
        {/* 还没接数据：起步卡（孵化格子期间不出，格子已经讲了怎么接）；接上的人每天有「昨天的数」与提醒 */}
        {canEdit && (
          <TodaySection
            top={<DecisionsHomeLine />}
            onAsk={(text) => void askNow(text)}
            busy={busy}
            onStartShown={setTodayStart}
            {...(!data.hatch
              ? {
                  start: {
                    canConnect: canBuild,
                    onConnect: () => openKumiBuild("integration"),
                    onUpload: () => {
                      prefill(t("today::我上传了一份表格，帮我看看哪里变了"));
                      document.querySelector<HTMLInputElement>('[data-composer-root] input[type="file"]')?.click();
                    },
                  },
                }
              : {})}
          />
        )}
        {/* 孵化格子（所有者、7 天内）：放在「今天」后面——有数据时先看真实的「今天」，格子是进度（h 流 2.6） */}
        {data.hatch && data.workspace.role === "owner" && (
          <HatchBoard
            view={data.hatch}
            sections={data.ui?.effective.today.sections ?? ["pending", "anomaly", "rule", "connection"]}
            pending={decisionCount}
            fresh={hatchFresh}
            promoted={(data.ui?.sidebar ?? []).map((e) => e.id)}
          />
        )}
        {/* 放到首页的看板（h 流 2.5）：真实运行的应用，「今天」下面 */}
        {canEdit && <HomePins pins={data.ui?.home ?? []} />}
        {canEdit && homeError && !home && (
          <p role="alert" data-home-error className="m-0 mt-4 flex flex-wrap items-center gap-x-2 text-caption text-ink-3">
            {t("「试试」没能加载：{error}", { error: homeError })}
            <Button variant="link" size="sm" className="h-auto p-0" onClick={() => setHomeTry((n) => n + 1)}>
              {t("重试")}
            </Button>
          </p>
        )}
        {/* 「试试」还在取（界面扫描 M5：以前加载时直接空着）：占位与加载好后同样的两列格子，不跳动 */}
        {canEdit && !home && !homeError && (
          <div data-home-loading aria-busy="true" aria-label={t("正在加载「试试」")} className="mt-4 flex flex-col gap-2">
            <Skeleton className="mx-1 h-4 w-16" />
            <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,240px),1fr))] gap-2">
              <Skeleton className="h-16 rounded-lg" />
              <Skeleton className="h-16 rounded-lg" />
            </div>
          </div>
        )}
        {canEdit && home && (
          <div className="mt-4 flex flex-col gap-4">
            <Suggestions items={suggestions} personalized={home.hasPublishedOntology} onPick={pick} />
          </div>
        )}
      </div>
      {buildGate.dialog}
    </div>
  );
}

