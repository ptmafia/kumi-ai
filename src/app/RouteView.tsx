import { ImageLibraryPage } from "@/features/images/ImageLibraryPage";
import { lazy, Suspense, type ComponentType } from "react";
import type { Bootstrap } from "../../shared/types";
import { HomePage } from "@/features/home/HomePage";
import { Spinner } from "@/components/ui/spinner";
import { t } from "@/lib/i18n";

/**
 * 按路由拆包（规模化审查 S-84）：首页随入口加载，其余页面各自一个分块，第一次打开那一页时才下载。
 * 构建产物在 dist/client/assets 下带内容哈希；部署替换版本后，旧页面去取已删掉的分块会得到 404（http-static.ts），这时自动整页刷新一次（onChunkError）；
 * 前端的版本检查（x-app-version）会提示刷新。
 */
const RELOADED_KEY = "kumi-chunk-reload";
/**
 * 分块下载失败（多半是发布了新版本、旧分块已删掉）：整页刷新一次拿新版本；10 秒内刚刷过还失败，就交给错误边界显示原因与「重试」
 */
function onChunkError(e: unknown): never {
  const last = Number(sessionStorage.getItem(RELOADED_KEY) || 0);
  if (Date.now() - last > 10_000) {
    sessionStorage.setItem(RELOADED_KEY, String(Date.now()));
    window.location.reload();
  }
  throw e;
}
const page = <K extends string>(load: () => Promise<Record<K, ComponentType<any>>>, name: K) =>
  lazy(() => load().then((m) => ({ default: m[name] }), onChunkError));
const ConnectionsPage = page(() => import("@/features/connections/ConnectionsPage"), "ConnectionsPage");
const ConversationPage = page(() => import("@/features/conversation/ConversationPage"), "ConversationPage");
const AgentEditorPage = page(() => import("@/features/agents/editor/AgentEditorPage"), "AgentEditorPage");
const AssetDetailPage = page(() => import("@/features/assets/AssetDetailPage"), "AssetDetailPage");
const AssetsPage = page(() => import("@/features/assets/AssetsPage"), "AssetsPage");
const SessionsPage = page(() => import("@/features/sessions/SessionsPage"), "SessionsPage");
const SettingsPage = page(() => import("@/features/settings/SettingsPage"), "SettingsPage");
const AppPage = page(() => import("@/features/apps/AppPage"), "AppPage");
const AppSettingsPage = page(() => import("@/features/apps/settings/AppSettingsPage"), "AppSettingsPage");
const ExplorePage = page(() => import("@/features/apps/ExplorePage"), "ExplorePage");
const EvalRunPage = page(() => import("@/features/evals/EvalRunPage"), "EvalRunPage");
const EvalSetPage = page(() => import("@/features/evals/EvalSetPage"), "EvalSetPage");
const OntologyPage = page(() => import("@/features/ontology/OntologyPage"), "OntologyPage");
const OntologyDetailPage = page(() => import("@/features/ontology/OntologyDetailPage"), "OntologyDetailPage");
const ReviewPage = page(() => import("@/features/reviews/ReviewPage"), "ReviewPage");
const AutomationsPage = page(() => import("@/features/automations/AutomationsPage"), "AutomationsPage");
const DecisionsPage = page(() => import("@/features/decisions/DecisionsPage"), "DecisionsPage");
const AutomationDetailPage = page(() => import("@/features/automations/AutomationDetailPage"), "AutomationDetailPage");
const LinkLandingPage = page(() => import("./LinkLandingPage"), "LinkLandingPage");
const FormsListPage = page(() => import("@/features/forms/FormsListPage"), "FormsListPage");
const FormNewPage = page(() => import("@/features/forms/FormNewPage"), "FormNewPage");
const FormEditorPage = page(() => import("@/features/forms/editor/FormEditorPage"), "FormEditorPage");
const LandingPageEditorPage = page(() => import("@/features/landing-pages/editor/LandingPageEditorPage"), "LandingPageEditorPage");
const OnsiteEditorPage = page(() => import("@/features/onsite/OnsiteEditorPage"), "OnsiteEditorPage");
const LandingPagesListPage = page(() => import("@/features/landing-pages/LandingPagesListPage"), "LandingPagesListPage");
const LandingPageNewPage = page(() => import("@/features/landing-pages/LandingPageNewPage"), "LandingPageNewPage");
const LandingPageOutside = page(() => import("@/features/landing-pages/LandingPageOutside"), "LandingPageOutside");
const PlansListPage = page(() => import("@/features/plans/PlansListPage"), "PlansListPage");
const PlanNewPage = page(() => import("@/features/plans/PlanNewPage"), "PlanNewPage");
const PlanEditorPage = page(() => import("@/features/plans/editor/PlanEditorPage"), "PlanEditorPage");
import { LP_EDITOR_DATA_LAYER, LP_EDITOR_VARIANT_B, type Route } from "./routes";
import { canEdit } from "./permissions";
import { AskKumiCreateRedirect } from "./AskKumiCreateRedirect";
import { AskPrefillRedirect } from "./AskPrefillRedirect";
import { isKumiAgentId, KumiSettingsRedirect } from "./KumiSettingsRedirect";
/** 页面分块下载中：居中一个转圈（通常一闪而过） */
function PageLoading() {
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center">
      <Spinner label={t("正在加载…")} />
    </div>
  );
}

/**
 * 路由 → 页面（spec §5.5）。M3 之后全部是新页面：旧页面的包装层和旧式导航适配都已删除。
 */
export function RouteView(props: { route: Route; data: Bootstrap; refresh: () => Promise<void> }) {
  return (
    <Suspense fallback={<PageLoading />}>
      <RouteSwitch {...props} />
    </Suspense>
  );
}

function RouteSwitch({
  route,
  data,
  refresh,
}: {
  route: Route;
  data: Bootstrap;
  refresh: () => Promise<void>;
}) {
  const ws = data.workspace.id;
  switch (route.name) {
    case "home":
      // 帮助站「问 Kumi」带着问题过来：放进输入框后换回 #/（不自动发送）
      if (route.ask) return <AskPrefillRedirect key={`${ws}/${route.ask}`} ask={route.ask} agentId={route.agentId} />;
      return <HomePage key={ws} data={data} agentId={route.agentId} refresh={refresh} />;
    case "sessions":
      return <SessionsPage key={`${route.q ?? ""}/${route.kind ?? ""}`} data={data} refresh={refresh} q={route.q} kind={route.kind} />;
    case "chat":
      return <ConversationPage key={route.sessionId} data={data} sessionId={route.sessionId} refresh={refresh} />;
    case "agent":
      // 没有表单式新建（单一主助手设计 §4.5）：#/agents/new 打开 Kumi 新会话并预填，编辑器只编辑已存在的 Agent
      if (route.agentId === "new") return <AskKumiCreateRedirect key={ws} kumiAgentId={data.assistant?.agentId} />;
      // Kumi 不用普通 Agent 编辑器打开（一致性审查附录 A-1）：去「工作空间设置 → Kumi 助手」
      if (isKumiAgentId(data, route.agentId)) return <KumiSettingsRedirect key={ws} tab={route.tab} />;
      return <AgentEditorPage key={route.agentId} data={data} agentId={route.agentId} tab={route.tab} focus={route.focus} refresh={refresh} />;
    case "connections":
      return <ConnectionsPage key={`${ws}/${route.q ?? ""}`} tab={route.tab} id={route.id} q={route.q} back={route.back} data={data} refresh={refresh} />;
    case "assets":
      return <AssetsPage key={`${route.folderId ?? "root"}:${route.q ?? ""}:${route.kind ?? ""}:${route.profile ?? ""}`} data={data} folderId={route.folderId} initialQuery={route.q} initialKind={route.kind} initialProfile={route.profile} refresh={refresh} />;
    case "images":
      return <ImageLibraryPage key={`${ws}:${route.trash ? "trash" : "all"}`} data={data} trash={!!route.trash} openId={route.id} />;
    case "asset":
      return <AssetDetailPage key={route.assetId} assetId={route.assetId} data={data} refresh={refresh} />;
    case "settings":
      return <SettingsPage key={ws} tab={route.tab} add={route.add} quality={route.quality} focus={route.focus} data={data} refresh={refresh} />;
    case "apps":
      return <ExplorePage key={ws} tab={route.tab} refresh={refresh} role={data.workspace.role} workspaceId={ws} />;
    case "app":
      return <AppPage key={`${ws}/${route.ref}`} appRef={route.ref} refresh={refresh} isPlatformAdmin={!!data.isPlatformAdmin} canEditWorkspace={canEdit(data.workspace.role)} />;
    case "appSettings":
      return <AppSettingsPage key={`${ws}/${route.ref}`} appRef={route.ref} section={route.section} data={data} refresh={refresh} />;
    case "store":
      // 商店管理在设置的「平台管理」分区里（feat/sidebar）：路由 #/store 不变，页面带着设置的左侧导航
      return <SettingsPage key={ws} tab="store" data={data} refresh={refresh} />;
    case "subscriptions":
      return <SettingsPage key={`${ws}/${route.ws ?? ""}`} tab="subscriptions" focusWorkspace={route.ws} data={data} refresh={refresh} />;
    case "quality":
      return <SettingsPage key={ws} tab="quality" data={data} refresh={refresh} />;
    case "pilot":
      return <SettingsPage key={ws} tab="pilot" data={data} refresh={refresh} />;
    case "domainHealth":
      return <SettingsPage key={ws} tab="domain-health" data={data} refresh={refresh} />;
    case "evalRun":
      return <EvalRunPage key={route.runId} runId={route.runId} canEdit={canEdit(data.workspace.role)} me={{ userId: data.user.id, isOwner: data.workspace.role === "owner" }} />;
    case "evalSet":
      return <EvalSetPage key={route.setId} setId={route.setId} data={data} />;
    case "ontology":
      return <OntologyPage key={ws} data={data} />;
    case "ontologyCore":
      return <OntologyDetailPage key={`${ws}/core`} ontologyRef="core" tab={route.tab} type={route.type} oid={route.oid} segment={route.segment} eq={route.eq} settings={route.settings} rules={route.rules} start={route.start} open={route.open} data={data} />;
    case "ontologyScene":
      return <OntologyDetailPage key={route.id} ontologyRef={route.id} tab={route.tab} type={route.type} oid={route.oid} segment={route.segment} rules={route.rules} open={route.open} data={data} />;
    case "review":
      return <ReviewPage key={route.reviewId} reviewId={route.reviewId} />;
    case "automations":
      return <AutomationsPage tab={route.tab} />;
    case "decisions":
      return <DecisionsPage key={ws} data={data} />;
    case "automation":
      return <AutomationDetailPage key={route.id} id={route.id} refresh={refresh} />;
    case "forms":
      return <FormsListPage key={ws} data={data} />;
    case "formNew":
      return <FormNewPage key={ws} data={data} />;
    case "formEdit":
      return <FormEditorPage key={`${ws}/${route.id}`} id={route.id} tab={route.tab} section={route.section} data={data} refresh={refresh} />;
    case "landingPageEdit":
      // 编辑器与预览；发布、数据、优化是另一组页面（顶栏「发布 | 数据 | 优化」）
      if (route.tab === "publish" || route.tab === "data" || route.tab === "optimize") return <LandingPageOutside key={`${ws}/${route.id}`} id={route.id} tab={route.tab} section={route.section} data={data} />;
      return <LandingPageEditorPage key={`${ws}/${route.id}`} id={route.id} tab={route.tab} dataLayer={!route.tab && route.section === LP_EDITOR_DATA_LAYER} variantB={route.section === LP_EDITOR_VARIANT_B} dataAt={route.at} data={data} refresh={refresh} />;
    case "onsiteEdit":
      // 站内触达的编辑页：顶栏「创意 | 投放 | 数据」，创意 = 落地页编辑器的弹窗画布模式（计划 2026-11-22-ptengine-native Task 27 / 30）
      return <OnsiteEditorPage key={`${ws}/${route.id}`} id={route.id} tab={route.tab} data={data} refresh={refresh} />;
    case "landingPages":
      return <LandingPagesListPage key={ws} data={data} />;
    case "landingPageNew":
      return <LandingPageNewPage key={ws} data={data} spec={route.spec} way={route.way} importId={route.import} />;
    // 企划（第三个官方模块）：列表、新建、编辑器（三幕）
    case "plans":
      return <PlansListPage key={ws} data={data} />;
    case "planNew":
      return <PlanNewPage key={ws} data={data} />;
    case "planEdit":
      return <PlanEditorPage key={`${ws}/${route.id}`} id={route.id} step={route.step} data={data} refresh={refresh} />;
    case "link":
      return <LinkLandingPage key={route.token} token={route.token} data={data} refresh={refresh} />;
  }
}
