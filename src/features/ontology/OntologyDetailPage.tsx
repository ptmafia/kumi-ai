import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowLeft, Download, FileJson, History, MoreHorizontal, PencilLine, Rocket, SearchX, Sparkles, Trash2, UserRoundCog } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/api";
import { ONTOLOGY_TABS, type OntologyOpen, type OntologyTab } from "@/app/routes";
import { SectionBoundary } from "@/components/Boundary";
import { go, replaceRoute } from "@/app/useRoute";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { EmptyState } from "@/components/EmptyState";
import { PageHeader } from "@/components/PageHeader";
import { StatusPill } from "@/components/StatusPill";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { TransferDialog } from "@/features/assets/TransferDialog";
import { t } from "@/lib/i18n";
import { usePageTitle } from "@/app/pageTitle";
import type { ApiError } from "@/lib/apiClient";
import type { Bootstrap } from "../../../shared/types";
import type { OntologyDef } from "../../../shared/ontology/types.ts";
import { buildOntology, deleteOntology, downloadDefinition, loadOntology, ontologyRefinePrompt, ontologyTarget } from "./api";
import { isPiiProperty } from "../../../shared/ontology/pii.ts";
import { ImportDialog } from "./ImportDialog";
import { ImportDataDialog } from "./ImportDataDialog";
import { ConsentsSection } from "./ConsentsPanel";
import { notifyDataChanged } from "./importModel";
import { detailStatus, diffMarks, draftChanges, publishBlockedReason } from "./model";
import { fullTypeName } from "./objectsModel";
import { LoadFailed, StatusLine } from "./parts";
import { dataModeOf } from "./contentModel";
import { OntologySettingsDrawer } from "./OntologySettingsDrawer";
import { PublishDialog } from "./PublishDialog";
import { TemplateDialog } from "./TemplateDialog";
import { ONTOLOGY_TAB_HELP, ONTOLOGY_TAB_SOURCE } from "./tabs";
import { ActionsTab } from "./tabs/ActionsTab";
import { ConstraintsTab } from "./tabs/ConstraintsTab";
import { LinksTab } from "./tabs/LinksTab";
import { MetricsTab } from "./tabs/MetricsTab";
import { ObjectsTab } from "./tabs/ObjectsTab";
import { OverviewTab } from "./tabs/OverviewTab";
import { DriftSection } from "./DriftPanel";
import { ChangesSection } from "./ChangesPanel";
import { GroupingSection } from "./GroupingPanel";
import { TypesTab } from "./tabs/TypesTab";
import type { OntologyDetail, Person } from "./types";
import { VersionsDrawer } from "./VersionsDrawer";
import { RulesRow } from "./RulesDrawer";
import { SyncRow } from "./SyncDrawer";
import { useDataStatus } from "./useDataStatus";
import { scrollMotion } from "@/lib/motion";

type Pending = "publish" | "versions" | "import" | "start" | "transfer" | "delete" | null;

/**
 * 公共本体页 #/ontology/core 与场景页 #/ontology/:id（设计 §5.1，计划 M1-9）：同一套页签，差别写在每个页签里。
 * 页头：名称 + 状态 + 版本 + 只实时查询（场景另有「引用公共本体 vN」）；右侧「发布」（有未发布的修改时）和 ⋯
 * （版本历史、导入定义、导出定义、转移所有权（场景）、删除）。本体设置（时区、币种、来源参数）从概览页签的「设置」一节打开，
 * 各处「去填写」也打开它（地址 ?settings=<设置项>，只在公共本体上）。
 */
export function OntologyDetailPage({
  ontologyRef,
  tab = "overview",
  type,
  oid,
  segment,
  eq,
  settings,
  rules,
  start,
  open,
  data,
}: {
  ontologyRef: string;
  tab?: OntologyTab;
  type?: string;
  oid?: string;
  /** 对象页签：只看这个分群（分群名，P1 N1） */
  segment?: string;
  /** 对象页签打开时先加的筛选（[属性, 值]） */
  eq?: [string, string];
  /** 打开本体设置（公共本体；值是要定位的设置项） */
  settings?: string;
  /** 通知点开：打开「自动规则」抽屉并展开这一条（P1 N7） */
  rules?: string;
  /** 打开「用营销起步模板开始」（从集成抽屉「回到本体」回来时；打开后从地址里去掉） */
  start?: true;
  /** 打开就做的事（搭本体收尾给的链接 ?open=publish / pending）：做完从地址里去掉 */
  open?: OntologyOpen;
  data: Bootstrap;
}) {
  const [detail, setDetail] = useState<OntologyDetail | null>(null);
  usePageTitle(detail?.name);
  const [error, setError] = useState<{ status?: number; message: string } | null>(null);
  const [core, setCore] = useState<OntologyDef | null>(null);
  /** 场景页：公共本体的本体设置（来源参数在公共本体上） */
  const [coreSettings, setCoreSettings] = useState<Record<string, string>>({});
  const [people, setPeople] = useState<Person[]>([]);
  /** 新建分组规则的对话框（检查变化里「看分组规则」也打开它，计划 M2-7） */
  const [grouping, setGrouping] = useState(false);
  const [pending, setPending] = useState<Pending>(null);
  /** 待处理里拦着发布的条数（ChangesSection 读到后告诉概览的主行动区） */
  const [blocking, setBlocking] = useState(0);
  const [consentPending, setConsentPending] = useState(0);
  /** 上传文件导入：打开时预选的类型（全名） */
  const [importing, setImporting] = useState<{ type?: string } | null>(null);
  const load = useCallback(() => {
    setError(null);
    loadOntology(ontologyRef).then(setDetail, (e) => setError({ status: (e as ApiError).status, message: (e as Error).message }));
  }, [ontologyRef]);
  useEffect(() => {
    load();
    api<Person[]>("/workspace/people").then(setPeople, () => setPeople([]));
  }, [load]);
  useEffect(() => {
    if (!start) return;
    setPending("start");
    replaceRoute({ name: "ontologyCore" });
  }, [start]);
  const loaded = !!detail;
  const [syncOpen, setSyncOpen] = useState(false);
  // 已同步到 Kumi 的类型（「管理」里那一行读到后报上来）：摘要与数据状态标签不再说「不保存副本」
  const [synced, setSynced] = useState<string[]>([]);
  useEffect(() => {
    if (!open || !loaded) return;
    if (open === "publish") {
      if (detail?.canPublish) setPending("publish");
    }
    // 同步到 Kumi 的数据（S 按需同步；同步通知点开）：打开抽屉
    else if (open === "sync") setSyncOpen(true);
    else setTimeout(() => document.querySelector("[data-ontology-changes-pending], [data-ontology-changes-empty]")?.scrollIntoView({ block: "start", behavior: scrollMotion() }), 300);
    replaceRoute(ontologyRef === "core" ? { name: "ontologyCore" } : { name: "ontologyScene", id: ontologyRef });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 详情第一次读到时做一次
  }, [open, loaded, ontologyRef]);
  const layer = detail?.data.layer;
  // 资产库、通知按 id 打开的是公共本体：换成 #/ontology/core
  useEffect(() => {
    if (layer === "core" && ontologyRef !== "core") replaceRoute({ name: "ontologyCore", ...(tab !== "overview" ? { tab } : rules ? { rules } : {}) });
  }, [layer, ontologyRef, tab, rules]);
  // 场景页要公共本体的已发布定义（引用类型的标题与属性）
  useEffect(() => {
    if (layer !== "scenario") return;
    loadOntology("core").then(
      (c) => {
        setCore(c.data.published);
        setCoreSettings(c.data.settings?.values ?? {});
      },
      () => setCore(null),
    );
  }, [layer]);
  const changes = useMemo(() => (detail ? draftChanges(detail) : []), [detail]);
  const env = useDataStatus({
    resources: data.resources,
    layer: detail?.data.layer ?? "core",
    slug: detail?.data.slug ?? "core",
    published: detail?.data.published ?? null,
    settings: (layer === "scenario" ? coreSettings : detail?.data.settings?.values) ?? {},
    actionsInUse: detail?.actionsInUse,
    core: layer === "scenario" ? core : null,
  });
  const marks = useMemo(() => diffMarks(changes), [changes]);
  const routeOf = (next: OntologyTab, extra: { type?: string; oid?: string; segment?: string } = {}) => {
    const q = { ...(next !== "overview" ? { tab: next } : {}), ...((next === "objects" || next === "links") && extra.type ? { type: extra.type, ...(extra.oid ? { oid: extra.oid } : {}), ...(next === "objects" && extra.segment ? { segment: extra.segment } : {}) } : {}) };
    return layer === "core" || ontologyRef === "core" ? { name: "ontologyCore" as const, ...q } : { name: "ontologyScene" as const, id: ontologyRef, ...q };
  };
  const setTab = (next: OntologyTab) => go(routeOf(next));
  /** 本体设置：就地打开 / 关闭（地址带 ?settings=，替换当前地址；保留页签与对象） */
  const settingsRoute = (open: boolean) => replaceRoute({ ...routeOf(tab, { type, oid, segment }), ...(open ? { settings: "" } : {}) });
  /** 对象页签：选类型、开关对象抽屉（换类型是新的一步，开关抽屉替换当前地址，不堆历史） */
  const objectsRoute = (o: { type?: string; oid?: string; segment?: string }, replace = false) => (replace ? replaceRoute(routeOf("objects", o)) : go(routeOf("objects", o)));

  if (error)
    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-4 py-8 md:px-8">
        {error.status === 404 ? (
          <EmptyState
            icon={SearchX}
            title={t("找不到这个本体")}
            description={t("它可能已被删除，或者你没有查看权限。")}
            action={
              <Button variant="secondary" onClick={() => go({ name: "ontology" })}>
                {t("回到本体总览")}
              </Button>
            }
          />
        ) : (
          <LoadFailed message={error.message} onRetry={load} />
        )}
      </div>
    );
  if (!detail)
    return (
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-8 md:px-8">
        <Skeleton className="h-10 w-64" />
        <Skeleton className="h-40" />
      </div>
    );

  const ref = detail.data.layer === "core" ? "core" : detail.id;
  const isCore = detail.data.layer === "core";
  const status = detailStatus(detail);
  const publishable = detail.canEdit && (status.key === "draft" || status.key === "dirty");
  const blocked = publishBlockedReason(detail);
  const manage = detail.permission === "manage";
  const typeTitle = (name: string) => detail.data.draft.types.find((x) => x.name === name || `${detail.data.slug}.${x.name}` === name)?.title || core?.types.find((x) => x.name === name)?.title || name;
  /** 类型抽屉 / 关系图里的「查看对象」：场景自己的类型换成带前缀的全名 */
  const viewObjects = (name: string, seg?: string) => go(routeOf("objects", { type: detail.data.draft.types.some((x) => x.name === name) ? fullTypeName(detail.data.layer, detail.data.slug, name) : name, ...(seg ? { segment: seg } : {}) }));
  const counts: Record<OntologyTab, number | null> = {
    overview: null,
    types: detail.counts.types + (detail.data.draft.uses?.length ?? 0),
    links: detail.counts.links,
    constraints: detail.counts.constraints + detail.data.draft.guidance.length,
    metrics: detail.counts.metrics,
    actions: detail.counts.actions,
    objects: detail.counts.objects,
  };
  const onDetail = (d: OntologyDetail) => setDetail(d);
  /** 每个页签套一层错误边界：一块渲染不出来只换掉这一块；定义变了（助手改好、回滚）自动重新试 */
  const sectionKey = `${tab}:${detail.data.draftHash}:${detail.data.v}`;
  const isOwner = data.workspace.role === "owner";
  /** 能上传导入的类型：这个本体里已发布的团队维护类型（你有编辑权限时） */
  const importTypes = detail.canEdit
    ? (detail.data.published?.types ?? []).filter((x) => x.origin === "native" && !x.retired).map((x) => ({ name: fullTypeName(detail.data.layer, detail.data.slug, x.name), title: x.title || x.name }))
    : [];
  const onImportData = importTypes.length ? (type: string) => setImporting({ type }) : undefined;
  const propOf = (type: string, prop: string) => [...detail.data.draft.types, ...(core?.types ?? [])].find((x) => x.name === type || fullTypeName(detail.data.layer, detail.data.slug, x.name) === type)?.properties.find((p) => p.name === prop);
  const propTitle = (type: string, prop: string) => propOf(type, prop)?.title || prop;
  // 属性现在标没标成个人信息（找不到的当标了，不乱写「按原样保存」）
  const propMarked = (type: string, prop: string) => {
    const p = propOf(type, prop);
    return !p || isPiiProperty(p);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      {/* 手动激活：抽屉关闭把焦点还给页签时不会跳页签（对象抽屉「在图上查看」后焦点落到上次点过的页签） */}
      <Tabs value={tab} onValueChange={(v) => setTab(v as OntologyTab)} activationMode="manual">
        <PageHeader
          title={<span data-user-content>{detail.name}</span>}
          description={detail.description || (isCore ? t("全团队共用的一份。所有来自集成的对象类型、指标和来源都在这里，各场景本体直接引用。") : t("在公共本体之上，加这个业务场景自己的对象、口径和动作。"))}
          notice={
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <Button variant="link" size="sm" onClick={() => go({ name: "ontology" })} className="text-ink-3">
                <ArrowLeft />
                {t("本体总览")}
              </Button>
              <StatusLine
                mode={dataModeOf(detail.data.draft, core, { synced: isCore && synced.length > 0 })}
                v={detail.data.v}
                dirty={status.dirty}
                empty={status.empty}
                extra={
                  !isCore ? (
                    <StatusPill tone="neutral" icon={null} title={t("场景总是用公共本体最新的已发布版本")}>
                      {detail.core && detail.core.v > 0 ? t("引用公共本体 v{v}", { v: detail.core.v }) : t("公共本体还没发布")}
                    </StatusPill>
                  ) : undefined
                }
              />
            </div>
          }
          titleActions={
            <>
              {/* 概览在没发布时，主行动区已经有「让 Kumi 完善」，页头不再重复；还是空的本体时空状态的主按钮是起步入口，
                  页头也不放（一致性审查附录 A-32：同屏不并列两个权重相近的入口） */}
              {detail.canEdit && !(tab === "overview" && publishable) && status.key !== "empty" && (
                <Button variant="secondary" onClick={() => buildOntology(ontologyRefinePrompt(detail.name, isCore ? "core" : detail.id), ontologyTarget(detail))} data-ontology-assistant>
                  <PencilLine />
                  {t("让 Kumi 完善")}
                </Button>
              )}
              {publishable && (
                <span title={blocked ?? (blocking ? t("还有 {n} 项助手提的修改要先通过", { n: blocking }) : undefined)} className="inline-flex">
                  {/* 概览的主行动区已经有主按钮「检查并发布」：页头的「发布」退成次要，一屏只有一个主按钮 */}
                  <Button variant={tab === "overview" ? "secondary" : "primary"} onClick={() => setPending("publish")} disabled={!!blocked || blocking > 0} data-ontology-publish>
                    <Rocket />
                    {t("发布")}
                  </Button>
                </span>
              )}
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="secondary" size="icon" aria-label={t("本体操作")} data-ontology-menu>
                    <MoreHorizontal />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-56">
                  <DropdownMenuItem onSelect={() => setPending("versions")}>
                    <History />
                    {t("版本历史")}
                  </DropdownMenuItem>
                  {detail.canEdit && (
                    <DropdownMenuItem onSelect={() => setPending("start")} data-ontology-menu-template>
                      <Sparkles />
                      {t("用营销起步模板开始")}
                    </DropdownMenuItem>
                  )}
                  {detail.canEdit && (
                    <DropdownMenuItem onSelect={() => setPending("import")}>
                      <FileJson />
                      {t("导入定义…")}
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuItem
                    onSelect={() => void downloadDefinition(ref, detail.name, t("草稿")).catch((e) => toast.error(t("导出失败：{error}", { error: (e as Error).message })))}
                  >
                    <Download />
                    {t("导出定义")}
                  </DropdownMenuItem>
                  {manage && !isCore && (
                    <DropdownMenuItem onSelect={() => setPending("transfer")}>
                      <UserRoundCog />
                      {t("转移所有权…")}
                    </DropdownMenuItem>
                  )}
                  {manage && (
                    <>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem variant="destructive" onSelect={() => setPending("delete")}>
                        <Trash2 />
                        {isCore ? t("删除公共本体…") : t("删除场景…")}
                      </DropdownMenuItem>
                    </>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            </>
          }
          className="border-b-0 pb-0"
        >
          {/* 放不下时换行，不横向滚动（走查 12：420 宽时「动作」被截掉半个字，淡出也看不出还能滑） */}
          <TabsList aria-label={t("本体页签")} data-ontology-tabs className="-mx-4 flex-wrap overflow-x-visible px-6 [animation:none] [mask-image:none] md:-mx-8">
            {ONTOLOGY_TABS.map((k) => (
              <TabsTrigger key={k} value={k} data-ontology-tab={k}>
                {t(ONTOLOGY_TAB_SOURCE[k])}
                {counts[k] !== null && <span className="text-micro tabular-nums text-ink-3">{counts[k]}</span>}
              </TabsTrigger>
            ))}
          </TabsList>
        </PageHeader>
        <TabsContent value={tab} className="mx-4 mt-3 mb-8 flex flex-col gap-4 md:mx-8">
          {tab !== "overview" && <p className="m-0 text-caption text-ink-3">{t(ONTOLOGY_TAB_HELP[tab])}</p>}
          {tab === "overview" && (
            <SectionBoundary source="ontology:overview" resetKey={sectionKey}>
              <OverviewTab
                detail={detail}
                synced={isCore ? synced : undefined}
                core={core}
                changes={changes}
                onStart={() => setPending("start")}
                onImport={() => setPending("import")}
                onVersions={() => setPending("versions")}
                onSettings={() => (isCore ? settingsRoute(true) : go({ name: "ontologyCore", settings: "" }))}
                onPublish={publishable ? () => setPending("publish") : undefined}
                onImportData={onImportData}
                pending={<ChangesSection detail={detail} me={data.user.id} people={people} onChanged={load} onBlocking={(n, consent) => (setBlocking(n), setConsentPending(consent))} />}
                blocking={blocking}
                consentPending={consentPending}
                manage={
                  <>
                    {isCore && detail.data.v > 0 && (
                      <DriftSection
                        detail={detail}
                        onChanged={load}
                        onSettings={() => settingsRoute(true)}
                        onGrouping={() => {
                          document.querySelector("[data-ontology-grouping]")?.scrollIntoView({ block: "start", behavior: scrollMotion() });
                          if (detail.canEdit) setGrouping(true);
                        }}
                      />
                    )}
                    {isCore && detail.data.v > 0 && <GroupingSection detail={detail} onChanged={load} open={grouping} onOpenChange={setGrouping} />}
                    {detail.data.v > 0 && <RulesRow ontologyRef={ref} ontologyName={detail.name} focus={rules} onFocusDone={() => replaceRoute(routeOf("overview"))} />}
                    {isCore && detail.data.v > 0 && <SyncRow ontologyName={detail.name} open={syncOpen} onOpenDone={() => setSyncOpen(false)} onSynced={setSynced} />}
                    <ConsentsSection isOwner={isOwner} canImport={data.workspace.role !== "viewer"} ontologyId={detail.id} ontologyRef={ref} ontologyTitle={detail.name} def={detail.data.draft} propTitle={propTitle} propMarked={propMarked} core={!isCore && detail.core ? { id: detail.core.id, types: detail.data.draft.uses ?? [] } : null} onChanged={load} />
                  </>
                }
              />
            </SectionBoundary>
          )}
          {tab === "types" && (
            <SectionBoundary source="ontology:types" resetKey={sectionKey}>
              <TypesTab
                layer={detail.data.layer}
                slug={detail.data.slug}
                env={env}
                published={detail.data.v > 0}
                draft={detail.data.draft}
                core={core}
                marks={marks}
                canEdit={detail.canEdit}
                onStart={() => setPending("start")}
                onImport={() => setPending("import")}
                onViewObjects={viewObjects}
                onImportData={onImportData}
                typeTitle={typeTitle}
                ontologyId={detail.id}
              />
            </SectionBoundary>
          )}
          {tab === "links" && (
            <SectionBoundary source="ontology:links" resetKey={sectionKey}>
              <LinksTab
                detail={detail}
                core={core}
                marks={marks}
                people={people}
                env={env}
                typeTitle={typeTitle}
                onViewObjects={viewObjects}
                onImportData={onImportData}
                dataType={type}
                dataOid={oid}
                onDataPick={(t, o) => replaceRoute(routeOf("links", { type: t, oid: o }))}
                onOpenObject={(t, o) => go(routeOf("objects", { type: t, ...(o ? { oid: o } : {}) }))}
              />
            </SectionBoundary>
          )}
          {tab === "constraints" && (
            <SectionBoundary source="ontology:constraints" resetKey={sectionKey}>
              <ConstraintsTab
                def={detail.data.draft}
                core={core}
                marks={marks}
                typeTitle={typeTitle}
                ontologyRef={ref}
                published={detail.data.v > 0}
                ontologyName={detail.name}
                canEdit={detail.canEdit}
                onOpenObject={(type, oid) => go(routeOf("objects", { type, oid }))}
              />
            </SectionBoundary>
          )}
          {tab === "metrics" && (
            <SectionBoundary source="ontology:metrics" resetKey={sectionKey}>
              <MetricsTab detail={detail} core={core} marks={marks} people={people} env={env} />
            </SectionBoundary>
          )}
          {tab === "actions" && (
            <SectionBoundary source="ontology:actions" resetKey={sectionKey}>
              <ActionsTab def={detail.data.draft} core={core} marks={marks} typeTitle={typeTitle} people={people} />
            </SectionBoundary>
          )}
          {tab === "objects" && (
            <SectionBoundary source="ontology:objects" resetKey={sectionKey}>
              <ObjectsTab
                detail={detail}
                core={core}
                people={people}
                type={type}
                oid={oid}
                segment={segment}
                eq={eq}
                me={data.user.id}
                onRoute={(o) => objectsRoute(o, !!o.oid || (!!oid && o.type === type) || (o.type === type && o.segment !== segment))}
                onGoTypes={() => setTab("types")}
                onImportData={onImportData}
              />
            </SectionBoundary>
          )}
        </TabsContent>
      </Tabs>

      {settings !== undefined && isCore && <OntologySettingsDrawer detail={detail} focus={settings || undefined} onClose={() => settingsRoute(false)} onSaved={onDetail} />}
      {pending === "publish" && <PublishDialog detail={detail} core={core} isOwner={isOwner} onClose={() => setPending(null)} onPublished={onDetail} onDraftChanged={onDetail} />}
      {importing && importTypes.length > 0 && <ImportDataDialog types={importTypes} initialType={importing.type} canBuild={data.workspace.role === "owner" || data.workspace.role === "editor"} onClose={() => setImporting(null)} onImported={() => (notifyDataChanged(), load())} />}
      {pending === "versions" && <VersionsDrawer detail={detail} people={people} core={core} onClose={() => setPending(null)} onRolledBack={onDetail} />}
      {pending === "import" && (
        <ImportDialog
          ontologyRef={ref}
          onClose={() => setPending(null)}
          onImported={(d) => {
            setDetail(d);
            if (tab === "overview") return;
            setTab("overview");
          }}
        />
      )}
      {pending === "start" && (
        <TemplateDialog
          onClose={() => setPending(null)}
          onStarted={(r) => {
            // 模板放进的是公共本体（场景里打开时起步后去公共本体看结果）
            if (!isCore) return go({ name: "ontologyCore" });
            setDetail(r.detail);
            if (tab !== "overview") setTab("overview");
          }}
        />
      )}
      {pending === "transfer" && (
        <TransferDialog
          asset={{ id: detail.id, name: detail.name, kind: "ontology", ownerId: detail.ownerId }}
          actorIsOwner={detail.ownerId === data.user.id}
          workspaceOwner={data.workspace.role === "owner"}
          onClose={() => setPending(null)}
          onDone={load}
        />
      )}
      {pending === "delete" && (
        <ConfirmDialog
          open
          onClose={() => setPending(null)}
          title={isCore ? t("删除公共本体？") : t("删除场景？")}
          description={
            isCore
              ? t("公共本体和它的对象、关系一起移到回收站，Kumi 和限定使用它的 Agent 都不再能用它。要先删掉全部场景。30 天内可以在回收站恢复。")
              : t("「{name}」和它的对象、关系一起移到回收站，Kumi 和限定使用它的 Agent 都不再能用它。30 天内可以在回收站恢复。", { name: detail.name })
          }
          confirmLabel={t("删除")}
          errorPrefix={t("删除失败：")}
          successMessage={t("已移到回收站")}
          onConfirm={async () => {
            await deleteOntology(ref);
            go({ name: "ontology" });
          }}
        />
      )}
    </div>
  );
}
