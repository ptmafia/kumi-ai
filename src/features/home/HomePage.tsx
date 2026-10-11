import { useEffect, useMemo, useState } from "react";
import { Bot } from "lucide-react";
import { toast } from "sonner";
import { api, apiFetch, post } from "@/api";
import type { AgentConfig, Bootstrap, Resource, Session } from "../../../shared/types";
import { EmptyState } from "@/components/EmptyState";
import { Button } from "@/components/ui/button";
import { agentCapabilities, agentModelLabel, isDemoAgent } from "@/app/agentInfo";
import { canEdit as canConfigure, canRun as canEditRole } from "@/app/permissions";
import { SharedHome } from "./SharedHome";
import { go } from "@/app/useRoute";
import { t } from "@/lib/i18n";
import { Composer, attachmentsBlocker, type ComposerAttachment } from "@/features/conversation/Composer";
import { useComposerAttachments } from "@/features/conversation/useComposerAttachments";
import { isPreviewImage } from "../../../shared/attachments";
import { setOutbox } from "@/features/conversation/outbox";
import { addReference, type ReferenceRef } from "@/features/conversation/references";
import { commandRequest, commandsFor, lockedCommandOf, looksLikeCommand, usableCommands } from "@/features/conversation/slash";
import { enableRouteFor } from "@/features/conversation/enableBuiltin";
import { builtinEnvOf } from "../../../shared/builtin-skills.ts";
import { COMPOSER_PLACEHOLDER } from "@/features/conversation/composerMode";
import { effectiveApprovalMode, type ApprovalMode } from "../../../shared/approval-mode";
import { draftKey, usePersistentDraft } from "@/features/conversation/drafts";
import { AgentPicker } from "./AgentPicker";
import { demoNotice } from "./demoNotice";
import { greeting } from "./greeting";
import { builderAgentIds, pickAgent, readLastAgent, writeLastAgent } from "./lastAgent";
import { canStartWith } from "@/features/agents/publish";
import { KumiMark } from "@/components/brand/KumiLogo";

/**
 * 首页 / 新对话（spec §6）。发送 = 先建会话 → 输入放进 outbox → 跳到会话页，由会话页真正发起运行；
 * 第一次运行失败时错误与重试在会话页原地显示，输入不丢。
 * 附件：选好 / 粘贴 / 拖入就传到 /uploads（只属于自己、24 小时有效）；建会话时一起认领进新会话，随第一条输入发出。
 * 没发出去就离开首页的，回来时还在输入框里（与草稿一样），直到移除或过期。
 */
export function HomePage({ data, agentId, refresh }: { data: Bootstrap; agentId?: string; refresh: () => Promise<void> }) {
  const ws = data.workspace.id;
  const canEdit = canEditRole(data.workspace.role);
  // 草稿只有能编辑它的人能用它开始会话（发布规范）：首页只列我能用的
  const agents = data.resources.filter((r) => r.kind === "agent" && canStartWith(r as Resource<AgentConfig>)) as Resource<AgentConfig>[];
  // 没有「上次用的」时选团队推荐，构建助手不当默认（走查 K-20）
  const defaults = { recommendedAgentId: data.recommendedAgentId, builderIds: builderAgentIds(data.settings) };
  const [chosen, setChosen] = useState<string | undefined>(() => pickAgent(agents, { routeAgentId: agentId, lastAgentId: readLastAgent(ws), ...defaults })?.id);
  // F5：首页的草稿也持久化；建会话成功、跳转前清空
  const [draft, setDraft] = usePersistentDraft(draftKey(ws, "home"));
  const [busy, setBusy] = useState(false);
  const { attachments, attach, remove: removeAttachment, retry: retryAttachment, seed: seedAttachments, handOff: handOffAttachments } = useComposerAttachments("/uploads");
  // 上次没发出去的附件（离开首页、刷新、换了 Agent）：放回输入框；图片取一份预览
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
  /** 首页也能 @ 资产：建好会话后随第一条输入一起发出 */
  const [references, setReferences] = useState<ReferenceRef[]>([]);
  const addRef = (r: ReferenceRef) =>
    setReferences((cur) => {
      const out = addReference(cur, r);
      if (out.error) toast.error(out.error);
      return out.list;
    });
  // 路由点名的 Agent 可能刚建好（第一次打开本体 / 集成构建助手）、还不在已加载的列表里：等列表刷新进来再选上，
  // 不能先落到默认 Agent（M2-9 走查：「去接数据」的第一条消息发给了别的 Agent）
  const routedAgentLoaded = !!agentId && agents.some((a) => a.id === agentId);
  useEffect(() => {
    if (routedAgentLoaded) setChosen(agentId!);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只响应路由参数变化与它出现在列表里
  }, [agentId, routedAgentLoaded]);
  const agent = (agents.find((a) => a.id === chosen) ?? pickAgent(agents, { lastAgentId: readLastAgent(ws), ...defaults })) as Resource<AgentConfig> | undefined;

  const choose = (id: string) => {
    setChosen(id);
    writeLastAgent(ws, id);
    setApproval(null);
  };
  /** 这一条的推理深度（null = 跟随 Agent）与新会话的确认方式（null = 跟随 Agent） */
  const [reasoning, setReasoning] = useState<AgentConfig["reasoningLevel"] | null>(null);
  const [approval, setApproval] = useState<ApprovalMode | null>(null);
  // 首页的 / 与会话页同一份：模板、已绑定的技能、按开关提供的内置技能（shared/builtin-skills.ts，与服务端一致）、
  // 我看得到的其他技能，没开启的内置技能灰着放最后
  const env = useMemo(() => builtinEnvOf(data.settings), [data.settings]);
  const commands = useMemo(() => commandsFor(agent, data.resources, env), [agent, data.resources, env]);
  const enableCommand = (c: Parameters<typeof enableRouteFor>[0]) => {
    const route = enableRouteFor(c, { agent, role: data.workspace.role, env });
    return route ? () => go(route) : undefined;
  };
  const reasoningSupported = !!agent && agent.data.providerId !== "demo" && !!(data.resources.find((r) => r.kind === "provider" && r.id === agent.data.providerId)?.data as { supportsReasoning?: boolean } | undefined)?.supportsReasoning;
  const canChangeApproval = canConfigure(data.workspace.role) && !!agent && (agent.permission === undefined || agent.permission === "edit" || agent.permission === "manage");
  const hasModel = (a: NonNullable<typeof agent>) => data.resources.some((r) => r.kind === "provider" && r.id === a.data.providerId);
  const send = async () => {
    const input = draft.trim();
    if (!input || !agent || busy) return;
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
      // 附件在建会话时认领进新会话（服务端先校验：别人的、过期的、超限的直接拒绝，不建会话）
      const s = await post<Session>("/sessions", { agentId: agent.id, ...(approval ? { approvalMode: approval } : {}), ...(sent.length ? { attachments: sent.map((a) => a.uploadId!) } : {}) });
      writeLastAgent(ws, agent.id);
      setOutbox(s.id, input, references, { ...(command ? { command } : {}), reasoningLevel: reasoning, ...(sent.length ? { attachments: sent } : {}) });
      // 交给会话页：从首页输入框拿掉，本地预览由会话页继续用
      handOffAttachments(new Set(sent.map((a) => a.id)));
      setReasoning(null);
      setDraft("");
      setReferences([]);
      go({ name: "chat", sessionId: s.id });
      void refresh().catch(() => {});
    } catch (e) {
      toast.error(t("新建会话失败：{message}", { message: (e as Error).message }));
      setBusy(false);
    }
  };

  // 查看者不能发起会话：首页换成「共享给我的」（K-24）
  if (data.workspace.role === "viewer") return <SharedHome name={data.user.name} />;
  if (!agents.length)
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center">
        {canConfigure(data.workspace.role) ? (
          <EmptyState icon={Bot} title={t("先创建一个 Agent")} description={t("Agent 决定了由谁来完成对话：它的职责、能用的技能和工具。")} action={<Button onClick={() => go({ name: "agent", agentId: "new" })}>{t("新建 Agent")}</Button>} />
        ) : (
          <EmptyState icon={Bot} title={t("这个工作空间还没有 Agent")} description={t("请联系工作空间所有者创建。")} />
        )}
      </div>
    );

  const caps = agent ? agentCapabilities(agent) : null;
  const [startBefore, startAfter = ""] = t("开始新会话 · 和 {agent} 聊").split("{agent}");
  const starters = (agent?.data.starters ?? []).slice(0, 4);
  return (
    <div className="relative flex min-h-0 flex-1 flex-col items-center overflow-y-auto px-6 pb-16">
      {/* 标志（40px + mb-4）加在问候语上方，顶部留白减去同样的 56px，输入框位置不变——窄屏 @ 选择列表向上弹出时不钻到顶栏下面 */}
      <div className="mt-[calc(18vh_-_56px)] flex w-full max-w-[640px] flex-col gap-4">
        <div className="flex flex-col items-center text-center">
          <KumiMark size={40} className="mb-4" />
          <h1 className="m-0 font-serif text-display font-medium text-ink">
            {t("{greeting}，{name}", { greeting: greeting(new Date()), name: data.user.name })}
          </h1>
          <p className="mt-2 mb-0 text-body text-ink-3">{t("选一个 Agent，告诉它你想完成什么。")}</p>
        </div>
        {/* 选 Agent 只在这一处（2026-10-09 方案 A）：「开始新会话 · 和 [X ⌄] 聊」——这里有 ⌄，是唯一真正的切换；首页的 @ 只列资产 */}
        <div className="flex flex-col gap-2">
        <p data-home-start className="m-0 flex min-w-0 items-center gap-2 pl-1 text-caption text-ink-3">
          {startBefore.trim() && <span className="shrink-0">{startBefore.trim()}</span>}
          <AgentPicker
            agents={agents}
            value={agent}
            resources={data.resources}
            onChange={choose}
            recentIds={data.recentAgentIds?.length ? data.recentAgentIds : [readLastAgent(ws)].filter((x): x is string => !!x)}
            popularIds={data.popularAgentIds ?? []}
            builderIds={defaults.builderIds}
            canCreate={canConfigure(data.workspace.role)}
          />
          {startAfter.trim() && <span className="shrink-0">{startAfter.trim()}</span>}
        </p>
        <Composer
          value={draft}
          onChange={setDraft}
          mode={!canEdit ? "readonly" : busy ? "sending" : "idle"}
          placeholder={COMPOSER_PLACEHOLDER}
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
          reasoning={reasoningSupported && agent ? { value: reasoning, agentLevel: agent.data.reasoningLevel ?? "off", onChange: setReasoning } : undefined}
          approval={agent ? { value: approval ?? effectiveApprovalMode(null, agent.data), canChange: canChangeApproval, onChange: setApproval, sandbox: env.sandbox && agent.data.sandboxTools === true } : undefined}
        />
        </div>
        {agent && caps && (isDemoAgent(agent) || !hasModel(agent) || caps.skills + caps.tools + caps.mcps + caps.integrations > 0) && (
          // 模型 ID（~deepseek/deepseek-flash-latest 这类）对业务用户没意义，放进悬停；演示模型、没配模型这种要知道的才写出来（设置清晰度走查 K-04）。
          // 一个技能、工具都没配时不写「可用 0 个技能、0 个工具」：内置的本体 / 集成构建助手的工具是开关带的，写 0 像是坏了（M2-9 走查）
          <p className="m-0 -mt-2 truncate px-1 text-caption text-ink-3" title={t("模型：{model}", { model: agentModelLabel(agent, data.resources) })}>
            {(isDemoAgent(agent) || !hasModel(agent)) && agentModelLabel(agent, data.resources)}
            {(isDemoAgent(agent) || !hasModel(agent)) && caps.skills + caps.tools + caps.mcps + caps.integrations > 0 && " · "}
            {caps.skills + caps.tools + caps.mcps + caps.integrations > 0 && t("可用 {skills} 个技能、{tools} 个工具", { skills: caps.skills, tools: caps.tools + caps.mcps + caps.integrations })}
          </p>
        )}
        {canEdit && starters.length > 0 && agent && (
          <div className="grid grid-cols-2 gap-2">
            {starters.map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => setDraft(s)}
                className="rounded-lg border border-border-soft bg-surface px-3 py-2.5 text-left outline-none transition-colors duration-fast hover:bg-hover focus-visible:shadow-focus"
              >
                {/* 不再重复 Agent 名（日文评审 #30）：输入框上方的胶囊已经写明是谁 */}
                <span className="line-clamp-2 text-ui text-ink-2">{s}</span>
              </button>
            ))}
          </div>
        )}
      </div>
      {agent && isDemoAgent(agent) && <DemoNotice {...demoNotice({ role: data.workspace.role, hasProvider: data.resources.some((r) => r.kind === "provider"), agentId: agent.id })} />}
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
