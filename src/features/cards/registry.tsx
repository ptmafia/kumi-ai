/**
 * 卡片注册表（spec §3.8）：
 *   - type → 正文组件：show_card 的卡片，见 CardView.tsx 的 CARD_BODIES；
 *   - 工具名 → 卡片：原来在 Transcript.tsx 里按工具名硬编码的卡片（资产、文件、应用发布、预览、集成、需要连接）。
 *     发布失败的说明不在这里：只有运行结束时仍没发布成功才出现，放在这一轮正文末尾（Transcript.tsx，workLayout.unresolved）。
 * 会话里每个步骤先查这张表，查不到就只显示步骤摘要。
 */
import type { ReactNode } from "react";
import type { ArtifactConfig, Resource } from "../../../shared/types";
import type { Step, IntegrationRef } from "../conversation/types";
import type { OpenArtifact } from "../conversation/ArtifactSplit";
import type { ConversationArtifacts } from "../conversation/Transcript";
import { ArtifactCard, FileArtifactCard, PreviewCard } from "../conversation/ArtifactCard";
import { AppPublishedCard } from "../apps/AppPublishedCard";
import { IntegrationCard, NeedsConnectionCard } from "../conversation/IntegrationCard";
import { McpAuthorizeCard, parseMcpAccessNeed } from "./McpAuthorizeCard";
import { AgentSavedCard, parseSavedAgent } from "../agents/AgentSavedCard";
import { OntologyPublishedCard } from "../ontology/PublishInChat";
import { isOntologyPublishedData } from "../../../shared/ontology/build/published";
import { ASSET_KIND_LABEL, assetKind, type Asset } from "../assets/model";
import { go } from "@/app/useRoute";
import { t } from "@/lib/i18n";
import { reopenPreviewMessage } from "@/features/ui-host/PreviewLive";
import { LearnedCard } from "@/features/learn/LearnCard";
import { isLearnedDetails } from "../../../shared/learn.ts";
import { ModuleCreatedCard, parseCreatedModule } from "../modules/ModuleCreatedCard";
import { DomainAddedCard, parseAddedDomain } from "../domains/DomainAddedCard";
import { BlockSuggestionsCard } from "../landing-pages/editor/block-data/BlockSuggestionsCard";
import { isBlockSuggestionsDetails } from "../../../shared/landing-pages/block-suggestions.ts";

/** 渲染工具卡片时需要的这一轮上下文 */
export type StepCardEnv = {
  /** 当前步骤所在的一轮是不是最后一轮、是否在跑 */
  isLast: boolean;
  turnRunning: boolean;
  running: boolean;
  canEdit: boolean;
  canConfigure: boolean;
  /** 能不能让 Agent 重试（「需要连接」卡片的「重试这一步」、发布失败的「重试」） */
  canRetry: boolean;
  activeArtifact?: string | null;
  artifacts: ConversationArtifacts;
  liveStepIds: ReadonlySet<string>;
  /** 这一轮要挂的集成卡片（同一个集成只挂在最后出现的那一步后面） */
  integrations: { stepId: string; integration: IntegrationRef }[];
  /** 这一轮要挂的「需要连接」卡片（每个集成一张，挂在第一次失败的那一步后面） */
  needs: { stepId: string; integration: { id: string; name: string }; kind: "connect" | "reauth" }[];
  openArtifact: (a: OpenArtifact) => void;
  /** 关掉分栏（预览卡「关闭预览」） */
  closeArtifact?: () => void;
  downloadAsset: (assetId: string, name: string) => void;
  retryConnected: (integrationName: string) => void;
  retryPublish: () => void;
  /** 把一句话作为下一条消息发出（「已发布，现在就可以问」的建议问题）；undefined：现在不能发（查看者、正在运行、已归档） */
  ask?: (text: string) => void;
  /** 不能发时写在问题下面的原因 */
  askBlocked?: string;
};

const contentOf = (r: Resource) => (r.data as { content: string }).content;
const bytesOf = (s: string) => new Blob([s]).size;

/** 产出资产的步骤（create_artifact / save_asset / publish_app）：页面、文件、应用三种卡片 */
function artifactCard(s: Step, env: StepCardEnv): ReactNode {
  if (!s.artifactId) return null;
  const r = env.artifacts.byId.get(s.artifactId);
  const key = `${s.id}-artifact`;
  if (r && (r.data as ArtifactConfig).format === "app")
    return <AppPublishedCard key={key} assetId={r.id} name={r.name} url={(r.data as ArtifactConfig).url ?? ""} version={s.artifactVersion} canEdit={env.canEdit} />;
  if (r && (r.data as ArtifactConfig).format === "file")
    return (
      <FileArtifactCard
        key={key}
        name={r.name}
        mimeType={(r.data as { mimeType?: string }).mimeType}
        kindLabel={ASSET_KIND_LABEL[assetKind(r as Asset)]}
        size={(r.data as ArtifactConfig).size ?? 0}
        onOpen={() => go({ name: "asset", assetId: r.id })}
        onDownload={() => env.downloadAsset(r.id, (r.data as ArtifactConfig).fileName ?? r.name)}
      />
    );
  if (r) {
    const content = contentOf(r);
    const saved = !!env.artifacts.loading || env.artifacts.sessionArtifacts.some((x) => contentOf(x) === content);
    return <ArtifactCard key={key} title={r.name} bytes={bytesOf(content)} saved={saved} active={env.activeArtifact === content} onOpen={() => env.openArtifact({ title: r.name, content })} />;
  }
  // 运行中、刚在本页创建的、或会话的产出还没读回来——正在载入；其余情况是资产已经不在了
  const loading = env.running || env.liveStepIds.has(s.id) || !!env.artifacts.loading;
  return (
    <p key={key} className="m-0 text-caption text-ink-3">
      {loading ? t("资产已创建，正在载入…") : t("资产已删除或不可用")}
    </p>
  );
}

function integrationCard(s: Step, env: StepCardEnv): ReactNode {
  const c = env.integrations.find((x) => x.stepId === s.id);
  // 「发布…」改的是配置：成员能运行会话但不能改配置，不显示
  // 最后一轮、能发消息：接好后替用户接着问（先答后建，「需要啥很自然接通啥」）
  const onContinue = env.isLast && !env.turnRunning && env.ask ? env.ask : undefined;
  return c ? <IntegrationCard key={`${s.id}-integration`} integration={c.integration} canPublish={env.canEdit && env.canConfigure} onContinue={onContinue} /> : null;
}

function mcpAccessCard(s: Step, env: StepCardEnv): ReactNode {
  if (s.status !== "done") return null;
  const need = parseMcpAccessNeed(s.result);
  // 授权完成就替用户说「好了」、接着做（不用回到对话里再说一遍）：只在最后一轮、能发消息时
  const onAuthorized = env.isLast && !env.turnRunning && env.ask ? env.ask : undefined;
  return need ? <McpAuthorizeCard key={`${s.id}-mcp-auth`} need={need} onAuthorized={onAuthorized} /> : null;
}

/** 工具名 → 卡片 */
export const TOOL_CARDS: Record<string, (s: Step, env: StepCardEnv) => ReactNode> = {
  create_artifact: artifactCard,
  save_asset: artifactCard,
  // 发布失败不在原位置挂卡片：中途失败 Kumi 会接着处理；运行结束时仍没发布成功的，在这一轮正文末尾给一条说明（Transcript，workLayout.unresolved）
  publish_app: (s, env) => (s.status === "error" ? null : artifactCard(s, env)),
  preview_app: (s, env) =>
    s.preview ? (
      <PreviewCard
        key={`${s.id}-preview`}
        title={s.preview.title}
        url={s.preview.url}
        active={env.activeArtifact === s.preview.url}
        // Kumi 应用的预览带预览凭据：分栏里起宿主，预览里的 SDK 以当前用户身份调 Kumi（ui-host/PreviewAppView.tsx）
        onOpen={() =>
          env.openArtifact({
            title: s.preview!.title,
            content: "",
            url: s.preview!.url,
            ...(s.preview!.appHandle ? { appPreview: s.preview!.appHandle } : {}),
            // 心跳保活与预览暂停时的说明页（走查 s4c）；「重新打开预览」= 在会话里请 Kumi 重新启动
            ...(s.preview!.statusHandle ? { previewStatus: s.preview!.statusHandle } : {}),
            // 回收时先从源码快照恢复项目（PreviewLive），恢复了就明确告诉 Kumi 不要重写
            ...(env.ask ? { reopenPreview: (restored: boolean) => env.ask!(reopenPreviewMessage(restored)) } : {}),
          })
        }
        onClose={env.closeArtifact}
      />
    ) : null,
  // 在会话里发布本体（效果图 05）：「已发布，现在就可以问」+ 3 个能直接点的建议问题
  publish_ontology: (s, env) =>
    s.status === "done" && isOntologyPublishedData(s.details) ? <OntologyPublishedCard key={`${s.id}-published`} data={s.details} onAsk={env.ask} askBlocked={env.askBlocked} /> : null,
  save_integration: integrationCard,
  test_integration: integrationCard,
  // Kumi 的「接入 MCP」：要授权 / 要密钥时挂授权卡
  save_mcp: mcpAccessCard,
  list_mcp_tools: mcpAccessCard,
  // 学一下：记下之后挂结果卡（每条写进了哪、能撤回；现取状态）
  save_learnings: (s, env) => (s.status === "done" && isLearnedDetails(s.details) ? <LearnedCard key={`${s.id}-learned`} batchId={s.details.batchId} readOnly={!env.canEdit} onAsk={env.ask} /> : null),
  // 表单 / 落地页搭建：建好后挂资产卡（打开编辑器，编辑器里的 AI 面板接着这段对话）
  module_create: (s) => {
    const c = s.status === "done" ? parseCreatedModule(s.result, s.args) : undefined;
    return c ? <ModuleCreatedCard key={`${s.id}-module`} created={c} /> : null;
  },
  // 落地页搭建里确认「添加域名」之后：原处挂接入指引与实时检测状态（与资产库的接入指引同一份，不靠 Agent 转述记录）
  domain_add: (s) => {
    const d = s.status === "done" ? parseAddedDomain(s.result) : undefined;
    return d ? <DomainAddedCard key={`${s.id}-domain`} added={d} /> : null;
  },
  // 落地页搭建里按区块数据给的改动建议：原处挂建议卡（看改动、采用 = 一笔可撤回修订；在编辑器的 AI 面板里才能看改动 / 采用）
  lp_block_suggest: (s, env) =>
    s.status === "done" && isBlockSuggestionsDetails(s.details) ? <BlockSuggestionsCard key={`${s.id}-suggestions`} stepId={s.id} details={s.details} canEdit={env.canEdit} onAsk={env.isLast && !env.turnRunning ? env.ask : undefined} /> : null,
  // Kumi 的「新建 Agent」：保存后挂结果卡（打开 Agent、怎么 @ 它）
  save_agent: (s) => {
    const a = s.status === "done" ? parseSavedAgent(s.result) : undefined;
    return a ? <AgentSavedCard key={`${s.id}-agent`} agent={a} /> : null;
  },
};

/** 不按工具名、按步骤状态挂的卡片：系统集成动作因为没连接 / 授权失效而失败 */
const MATCHED_CARDS: ((s: Step, env: StepCardEnv) => ReactNode)[] = [
  (s, env) => {
    const n = env.needs.find((x) => x.stepId === s.id);
    return n ? (
      <NeedsConnectionCard
        key={`${s.id}-needs`}
        integration={n.integration}
        kind={n.kind}
        onRetry={env.isLast && env.canRetry && !env.turnRunning ? () => env.retryConnected(n.integration.name) : undefined}
      />
    ) : null;
  },
];

/** 一组步骤后面要挂的卡片（按步骤顺序） */
export function stepCards(steps: Step[], env: StepCardEnv): ReactNode[] {
  const out: ReactNode[] = [];
  for (const s of steps) {
    const own = TOOL_CARDS[s.toolName]?.(s, env);
    if (own) out.push(own);
    for (const m of MATCHED_CARDS) {
      const c = m(s, env);
      if (c) out.push(c);
    }
  }
  return out;
}
