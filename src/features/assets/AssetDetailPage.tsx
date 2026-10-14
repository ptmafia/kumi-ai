import { useCallback, useEffect, useMemo, useState } from "react";
import { FileCode } from "lucide-react";
import { toast } from "sonner";
import { api, del, patch, post, put } from "@/api";
import { LONG_TIMEOUT_MS } from "@/lib/apiClient";
import type { Bootstrap, ResourceVersion, Session, SessionPage } from "../../../shared/types";
import { canRun as canEditRole } from "@/app/permissions";
import { go } from "@/app/useRoute";
import { AssetFrame, downloadAsset, openAssetWindow } from "@/components/AssetFrame";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { NameDialog } from "@/components/NameDialog";
import { useConfirm } from "@/components/useConfirm";
import { isImeComposing } from "@/lib/ime";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { EmptyState } from "@/components/EmptyState";
import { PermissionNote } from "@/components/PermissionNote";
import { useDiscardGuard } from "@/components/useDiscardGuard";
import { Button } from "@/components/ui/button";
import { Segmented } from "@/components/ui/segmented";
import { formatTime } from "@/lib/format";
import { AssetHeader, type VersionOption } from "./AssetHeader";
import { FileAssetPreview, ProjectPreview, downloadFileAsset, openFileAssetWindow } from "./FileAssetPreview";
import { ASSET_KIND_LABEL, assetEditable, assetKind } from "./model";
import { AppAssetPanel } from "./FileAsset";
import { AppAssetEmbed } from "../apps/AppAssetEmbed";
import { OtherAssetPage } from "./OtherAssetPage";
import { ShareDialog } from "./ShareDialog";
import { TransferDialog } from "./TransferDialog";
import { TRASHABLE, canTransfer, publicLinksEnabled, trashWithoutConfirm, type LibraryItem } from "./library";
import { ExposureLabel, NameChip, toastTrashed } from "./assetUi";
import { formatBytes } from "../../../shared/attachments";
import { appVersionOf, assetSourceLabel, assetDescriptionUpdate, assetUpdateBaseBytes, currentVersion, sourceSessionPath, sourceSessionState, updateBlockedReason, updateBytesWith, type Asset } from "./model";
import { t } from "@/lib/i18n";
import { usePageTitle } from "@/app/pageTitle";

type Versions = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; list: ResourceVersion[] };

/**
 * 资产详情 #/assets/:id（spec §11.2）：全宽预览、可切到代码；版本来自 GET /resources/:id/versions，切换后看旧版本的内容。
 * 资产只能经 AssetFrame 渲染（sandbox="allow-scripts"，spec §17 第 2 条）。
 */
export function AssetDetailPage(props: { assetId: string; data: Bootstrap; refresh: () => Promise<void> }) {
  // 页面、文件、应用不在 bootstrap 里（资产多时 bootstrap 会很大）：打开时按需读取这一份；
  // 读不到或不是这三类（存下来的消息、数据表、目录……）交给 OtherAssetPage（它负责 404 与跳转）
  const [state, setState] = useState<{ status: "loading" } | { status: "artifact"; asset: Asset } | { status: "other" } | { status: "error"; message: string }>({ status: "loading" });
  const reload = useCallback(async () => {
    try {
      const r = await api<Asset>(`/resources/${encodeURIComponent(props.assetId)}`);
      setState(r.kind === "artifact" ? { status: "artifact", asset: r } : { status: "other" });
    } catch (e) {
      // 服务出错（不是 404 / 403）：不当成「资产不存在」，原地写原因 + 重试（门槛 M01）
      const status = (e as { status?: number }).status ?? 0;
      setState(status >= 500 || status === 0 ? { status: "error", message: (e as Error).message } : { status: "other" });
    }
  }, [props.assetId]);
  useEffect(() => void reload(), [reload]);
  usePageTitle(state.status === "artifact" ? state.asset.name : null);
  if (state.status === "loading") return <p className="m-8 text-ui text-ink-3">{t("正在加载…")}</p>;
  if (state.status === "error")
    return (
      <div role="alert" className="m-4 flex flex-wrap items-center gap-3 rounded-md bg-err-surface px-3 py-2 text-ui text-err-fg md:m-8">
        <span className="min-w-0 flex-1">{t("加载失败：{error}", { error: state.message })}</span>
        <Button size="sm" variant="secondary" onClick={() => (setState({ status: "loading" }), void reload())}>
          {t("重试")}
        </Button>
      </div>
    );
  if (state.status === "other") return <OtherAssetPage assetId={props.assetId} data={props.data} refresh={props.refresh} />;
  return (
    <ArtifactDetail
      assetId={props.assetId}
      data={props.data}
      listed={state.asset}
      // 改动之后：全局数据（会话、Agent 等）与这一份资产都重读
      refresh={async () => {
        await Promise.all([props.refresh().catch(() => {}), reload()]);
      }}
    />
  );
}

function ArtifactDetail({ assetId, data, refresh, listed }: { assetId: string; data: Bootstrap; refresh: () => Promise<void>; listed: Asset | undefined }) {
  // bootstrap 不带页面正文（最大 1MB）：打开时取一次完整的一份；资产更新（updatedAt 变了）后重取
  const isPage = !!listed && listed.data.format !== "file" && listed.data.format !== "app";
  const [full, setFull] = useState<Asset | null>(null);
  useEffect(() => {
    if (!isPage) return;
    let alive = true;
    api<Asset>(`/resources/${assetId}`)
      .then((r) => alive && setFull(r))
      .catch((e) => alive && toast.error(t("页面正文加载失败：{error}", { error: (e as Error).message })));
    return () => {
      alive = false;
    };
  }, [assetId, isPage, listed?.updatedAt]);
  const asset = useMemo(
    () => (listed && isPage ? ({ ...listed, data: { ...listed.data, content: full?.id === listed.id ? full.data.content : "" } } as Asset) : listed),
    [listed, isPage, full],
  );
  const contentLoading = isPage && !full;
  const [sharing, setSharing] = useState(false);
  const [naming, setNaming] = useState<string | null>(null);
  const [confirmEl, ask] = useConfirm();
  const [transferring, setTransferring] = useState(false);
  const [renaming, setRenaming] = useState(false);
  // 公开范围（有公开链接时不能显示「私有」，日文评审 #4）：bootstrap 不带链接信息，单独取一次资产本身
  const [meta, setMeta] = useState<Pick<LibraryItem, "visibility" | "exposure"> | null>(null);
  const [metaTick, setMetaTick] = useState(0);
  useEffect(() => {
    let alive = true;
    api<{ asset: LibraryItem }>(`/assets/${assetId}?meta=1`).then(
      (r) => alive && setMeta(r.asset),
      () => alive && setMeta(null),
    );
    return () => {
      alive = false;
    };
  }, [assetId, metaTick, listed?.updatedAt]);
  // 应用只有作者能改（服务端同样拦着）；别人看不到改描述、删除、下线这些按钮
  const canEdit = canEditRole(data.workspace.role) && (!asset || assetEditable(asset, data.workspace.role, data.user.id));
  const appOfOther = asset?.data.format === "app" && asset.data.ownerId !== data.user.id;
  const [view, setView] = useState<"preview" | "code">("preview");
  /** 项目包：看文件清单，还是在沙箱里跑起来预览 */
  const [projectView, setProjectView] = useState<"files" | "run">("files");
  const [picked, setPicked] = useState("current");
  const [versions, setVersions] = useState<Versions>({ status: "loading" });
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  // 所有 Hook 都在提前返回之前（资产不存在时页面提前返回，Hook 数量不能随之变化）
  const [publishing, setPublishing] = useState(false);
  // 正在就地编辑的描述（null = 没在编辑）。改了还没保存就离开（侧栏、返回、后退、刷新）先确认（终审 M2，写法与各抽屉一致）；
  // 这一页自己不注册别的守卫（裁定 M3-24）。Esc、「取消」走 requestClose：有改动时同样先确认
  const [editing, setEditing] = useState<string | null>(null);
  const guard = useDiscardGuard({
    active: !!asset && editing !== null && editing !== asset.data.description,
    onDiscard: () => setEditing(null),
    description: t("这次对描述的修改不会保存。"),
  });

  const loadVersions = useCallback(() => {
    setVersions({ status: "loading" });
    api<ResourceVersion[]>(`/resources/${assetId}/versions`)
      .then((list) => setVersions({ status: "ready", list }))
      .catch((e) => setVersions({ status: "error", message: (e as Error).message }));
  }, [assetId]);
  // 资产不存在（或刚被删掉）时不请求版本：服务端会回 404
  const exists = !!asset;
  useEffect(() => {
    if (exists) loadVersions();
  }, [exists, loadVersions, asset?.updatedAt]);
  // 正文不变，只有描述在变：请求体的其余部分只算一次（正文最大 1MB）
  const baseBytes = useMemo(() => (asset ? assetUpdateBaseBytes(asset, data.resources) : 0), [asset, data.resources]);
  // 「来自会话 ↗」：按 id 查一次那个会话还在不在（bootstrap 不再带会话全量）
  const sourceId: string | undefined = asset?.data?.sessionId;
  const [sourceSession, setSourceSession] = useState<Session[] | null>(null);
  useEffect(() => {
    setSourceSession(null);
    if (!sourceId) return;
    let alive = true;
    api<SessionPage>(sourceSessionPath(sourceId)).then(
      (r) => alive && setSourceSession(r.items),
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [sourceId]);

  if (!asset)
    return (
      <EmptyState
        icon={FileCode}
        title={t("资产不存在")}
        description={t("它可能已被删除。")}
        action={
          <Button variant="secondary" onClick={() => go({ name: "assets" })}>
            {t("返回资产库")}
          </Button>
        }
      />
    );

  const list = versions.status === "ready" ? versions.list : [];
  const current = currentVersion(list);
  const old = picked === "current" ? null : (list.find((v) => String(v.version) === picked) ?? null);
  const shownName = old?.name ?? asset.name;
  const content: string = old?.data?.content ?? asset.data.content;
  // 文件资产（沙箱产出）：按版本的 sha 取文件；旧版本是 html 还是 file 以那一版的数据为准
  const shownData = (old?.data ?? asset.data) as Asset["data"];
  const isFile = shownData.format === "file";
  const isApp = shownData.format === "app";
  // 资产层的类型（分享的公开链接、转移所有权用）：bootstrap 给了就用，没给按当前数据推断
  const assetKindOf = asset.assetKind ?? (asset.data.format === "app" ? "app" : asset.data.format === "file" ? "file" : "page");
  const canPublish = canEdit && !!data.settings.publish?.enabled && !old && (shownData.format === "html" || assetKind({ data: shownData }) === "zip");
  const shownSha = old ? shownData.sha : undefined;
  const fileName = shownData.fileName ?? shownName;
  const options: VersionOption[] =
    versions.status === "ready"
      ? [
          { value: "current", label: t("当前 · v{n}", { n: current }), short: `v${current}`, hint: t("当前") },
          ...list.map((v) => ({ value: String(v.version), label: t("v{n} · 存档于 {time}", { n: v.version, time: formatTime(v.createdAt) }), short: `v${v.version}`, hint: t("存档于 {time}", { time: formatTime(v.createdAt) }) })),
        ]
      : [{ value: "current", label: versions.status === "loading" ? t("正在加载版本…") : t("当前版本"), short: versions.status === "loading" ? "…" : t("当前") }];
  const session = sourceSessionState(asset.data.sessionId, sourceSession);
  const appVersion = appVersionOf(asset);

  /** 发布 HTML 资产 / 项目包为应用（Cloudflare Workers for Platforms），成功后跳到那条已发布应用 */
  const publish = async (appName: string) => {
    setPublishing(true);
    try {
      const app = await post<Asset>(`/assets/${asset.id}/publish`, { name: appName }, { timeoutMs: LONG_TIMEOUT_MS });
      await refresh().catch(() => {});
      toast.success(t("已发布，几秒后即可访问"));
      go({ name: "asset", assetId: app.id });
    } catch (e) {
      toast.error(t("发布失败：{error}", { error: (e as Error).message }));
    } finally {
      setPublishing(false);
    }
  };
  // 下线影响所有访问者（含外部嵌入的地址）：确认一次
  const removeAsset = async () => {
    await del(`/assets/${asset.id}`);
    // 移到回收站：提示带「撤销」（8 秒），撤销后回到这一页
    if (!isApp && TRASHABLE.includes(assetKindOf))
      toastTrashed(asset, async () => {
        await refresh().catch(() => {});
        go({ name: "asset", assetId: asset.id });
      });
    // 资产已经删了，没保存的描述也没处可存：跳回资产库前放行，不再问"放弃未保存的更改？"
    guard.release();
    go({ name: "assets" });
    await refresh().catch(() => {});
  };
  const unpublish = () =>
    ask({
      title: t("下线应用？"),
      description: t("下线后约 1–2 分钟内，这个地址就打不开了；之后可以重新发布。"),
      confirmLabel: t("下线"),
      errorPrefix: t("下线失败："),
      successMessage: t("已下线"),
      onConfirm: async () => {
        await post(`/assets/${asset.id}/unpublish`);
        await refresh().catch(() => {});
      },
    });
  const republish = async () => {
    const source = asset.data.sourceAssetId ? data.resources.find((r) => r.id === asset.data.sourceAssetId) : undefined;
    if (!source) {
      toast.error(t("这个应用是 Agent 在执行环境里做好直接发布的，或来源资产已删除：请让 Agent 重新发布"));
      return;
    }
    setPublishing(true);
    try {
      await post(`/assets/${source.id}/publish`, { name: asset.name }, { timeoutMs: LONG_TIMEOUT_MS });
      await refresh().catch(() => {});
      toast.success(t("已重新发布"));
    } catch (e) {
      toast.error(t("重新发布失败：{error}", { error: (e as Error).message }));
    } finally {
      setPublishing(false);
    }
  };

  const saveDescription = async (description: string) => {
    setSaving(true);
    try {
      // 先取最新的一份、只换描述（终审 M1）：页面上的 asset 是 bootstrap 快照，Agent 这期间写入的新正文不能被它冲掉
      const update = assetDescriptionUpdate(await api<Asset>(`/resources/${asset.id}`), description, data.resources);
      if ("blocked" in update) {
        toast.error(update.blocked);
        await refresh().catch(() => {});
        return false;
      }
      await put(`/resources/${asset.id}`, update.body);
      await refresh().catch(() => {});
      toast.success(t("描述已保存，存成了一个新版本"));
      return true;
    } catch (e) {
      toast.error(t("保存描述失败：{error}", { error: (e as Error).message }));
      return false;
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <AssetHeader
        name={shownName}
        source={assetSourceLabel(asset, data.resources, data.assistant?.agentId)}
        // 已发布应用的版本号是应用自己的发布版本（与应用页、侧栏一致，走查 s5：资产页写 v2、应用页写 v5），不是资产存档的序号
        meta={[appVersion ? `v${appVersion}` : versions.status === "ready" ? `v${current}` : "", t("更新于 {time}", { time: formatTime(asset.updatedAt) })].filter(Boolean).join(" · ")}
        exposure={meta ? <ExposureLabel item={meta} /> : undefined}
        description={asset.data.description}
        canEdit={canEdit}
        blockedFor={(d) => updateBlockedReason(updateBytesWith(baseBytes, d))}
        editing={editing}
        onEdit={setEditing}
        onCancelEdit={guard.requestClose}
        savingDescription={saving}
        onSaveDescription={saveDescription}
        session={session}
        onOpenSession={() => go({ name: "chat", sessionId: asset.data.sessionId })}
        versionValue={picked}
        versionOptions={appVersion ? undefined : options}
        versionsLoading={versions.status === "loading"}
        onVersion={setPicked}
        onBack={() => go({ name: "assets" })}
        onDownload={() =>
          isApp ? void navigator.clipboard?.writeText(shownData.url ?? "").then(() => toast.success(t("已复制访问地址"))) : isFile ? downloadFileAsset(asset.id, fileName, shownSha) : downloadAsset(shownName, content)
        }
        onOpenWindow={() => (isApp ? window.open(shownData.url, "_blank", "noopener,noreferrer") : isFile ? openFileAssetWindow(asset.id, shownSha) : openAssetWindow(shownName, content))}
        onDelete={() =>
          // 能恢复的（移到回收站）不弹确认，提示里带「撤销」；应用删除不可恢复，要确认
          !isApp && trashWithoutConfirm({ kind: assetKindOf })
            ? void removeAsset().catch((e) => toast.error(t("删除资产失败：{error}", { error: (e as Error).message })))
            : setDeleting(true)
        }
        deleteLabel={isApp ? t("删除") : t("移到回收站")}
        onShare={asset.permission === "manage" ? () => setSharing(true) : undefined}
        onRename={canEdit && !old ? () => setRenaming(true) : undefined}
        onTransfer={asset.ownerId && canEditRole(data.workspace.role) && canTransfer({ ownerId: asset.ownerId }, { userId: data.user.id, role: data.workspace.role }) ? () => setTransferring(true) : undefined}
      />
      {sharing && (
        <ShareDialog
          assetId={asset.id}
          name={asset.name}
          kind={assetKindOf}
          publicLinksEnabled={publicLinksEnabled(data.settings)} isWorkspaceOwner={data.workspace.role === "owner"}
          onClose={() => {
            setSharing(false);
            // 链接的创建、撤销不经过「保存」：关掉对话框时重取一次公开范围
            setMetaTick((n) => n + 1);
          }}
          onSaved={() => void refresh().catch(() => {})}
        />
      )}
      {renaming && (
        <NameDialog
          title={t("重命名")}
          initial={asset.name}
          confirm={t("保存")}
          failure={(error) => t("重命名失败：{error}", { error })}
          onClose={() => setRenaming(false)}
          onSubmit={async (name) => {
            await patch(`/assets/${asset.id}`, { name });
            await refresh().catch(() => {});
          }}
        />
      )}
      {transferring && asset.ownerId && (
        <TransferDialog
          asset={{ id: asset.id, name: asset.name, kind: assetKindOf, ownerId: asset.ownerId }}
          actorIsOwner={asset.ownerId === data.user.id}
          workspaceOwner={data.workspace.role === "owner"}
          onClose={() => setTransferring(false)}
          onDone={() => refresh().catch(() => {})}
        />
      )}
      {!canEdit && (
        <PermissionNote className="mx-6 mt-3">
          {appOfOther ? t("这是别人的应用：可以打开使用；修改、下线和删除只有作者能做。") : t("你是查看者：可以查看和下载资产；修改描述和删除需要所有者或编辑者权限。")}
        </PermissionNote>
      )}
      <div className="flex items-center gap-3 px-3 py-2 sm:px-6">
        {canPublish && (
          <Button variant="secondary" size="sm" disabled={publishing} onClick={() => setNaming(asset.name.replace(/\.(zip|html?)$/i, ""))}>
            {publishing ? t("发布中…") : t("发布为应用")}
          </Button>
        )}
        {isFile && !old && assetKind({ data: shownData }) === "zip" && (
          <Segmented
            aria-label={t("项目查看方式")}
            value={projectView}
            onChange={setProjectView}
            options={[
              { value: "files", label: t("文件清单") },
              { value: "run", label: t("运行预览") },
            ]}
          />
        )}
        {isApp ? null : isFile ? (
          <p className="m-0 text-caption text-ink-3">
            {ASSET_KIND_LABEL[assetKind({ data: shownData })]} · {fileName} · {formatBytes(shownData.size ?? 0)}
          </p>
        ) : (
          <Segmented
            aria-label={t("查看方式")}
            value={view}
            onChange={setView}
            options={[
              { value: "preview", label: t("预览") },
              { value: "code", label: t("代码") },
            ]}
          />
        )}
        {old && (
          <p role="status" className="m-0 flex items-center gap-2 text-caption text-ink-2">
            {t("正在查看 v{n}（存档于 {time}）的内容，旧版本只能查看。", { n: old.version, time: formatTime(old.createdAt) })}
            <Button variant="link" size="sm" onClick={() => setPicked("current")}>
              {t("回到当前版本")}
            </Button>
          </p>
        )}
        {versions.status === "error" && (
          <p role="alert" className="m-0 flex items-center gap-2 text-caption text-err-fg">
            {t("版本历史加载失败：{error}", { error: versions.message })}
            <Button variant="link" size="sm" onClick={loadVersions}>
              {t("重试")}
            </Button>
          </p>
        )}
      </div>
      <div className="mx-6 mb-6 min-h-0 flex-1 overflow-hidden rounded-lg border border-border-soft bg-surface">
        {isApp ? (
          <AppAssetPanel
            asset={{ ...asset, name: shownName, data: shownData }}
            canEdit={canEdit && !old}
            onUnpublish={unpublish}
            onRepublish={() => void republish()}
            onOpenApp={() => go({ name: "app", ref: `res:${asset.id}` })}
            // 当前版本用应用页同一个宿主嵌入（走查 s4d：只嵌地址时应用连不上 Kumi）
            preview={!old ? <AppAssetEmbed appRef={`res:${asset.id}`} canEditWorkspace={canEditRole(data.workspace.role)} /> : undefined}
          />
        ) : isFile && !old && projectView === "run" && assetKind({ data: shownData }) === "zip" ? (
          <ProjectPreview assetId={asset.id} canStart={canEdit} />
        ) : isFile ? (
          <FileAssetPreview asset={{ ...asset, name: shownName, data: shownData }} sha={shownSha} />
        ) : contentLoading && !old ? (
          <p className="m-4 text-ui text-ink-3">{t("正在加载…")}</p>
        ) : view === "preview" ? (
          <AssetFrame title={shownName} content={content} />
        ) : (
          <pre className="m-0 size-full overflow-auto bg-surface-2 p-4 font-mono text-caption break-all whitespace-pre-wrap text-ink-2">{content}</pre>
        )}
      </div>
      {confirmEl}
      {naming !== null && (
        <PublishAppDialog
          initialName={naming}
          busy={publishing}
          onClose={() => setNaming(null)}
          onPublish={async (name) => {
            setNaming(null);
            await publish(name);
          }}
        />
      )}
      <ConfirmDialog
        open={deleting}
        onClose={() => setDeleting(false)}
        title={isApp ? t("删除应用？") : t("移到回收站？")}
        description={
          <>
            <NameChip name={asset.name} />
            {isApp ? t("已发布的应用会先下线，删除后无法恢复。") : t("30 天内可以在资产库的回收站恢复，之后自动彻底删除。")}
          </>
        }
        confirmLabel={isApp ? t("删除") : t("移到回收站")}
        errorPrefix={t("删除资产失败：")}
        successMessage={isApp ? t("应用已删除") : undefined}
        onConfirm={removeAsset}
      />
      {guard.dialog}
    </div>
  );
}

/** 发布为应用：填应用名，并说明发布后会部署到公开地址（替代 window.prompt，也起到确认的作用） */
function PublishAppDialog({ initialName, busy, onClose, onPublish }: { initialName: string; busy: boolean; onClose: () => void; onPublish: (name: string) => Promise<void> }) {
  const [name, setName] = useState(initialName);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent size="sm">
        <DialogHeader>
          <DialogTitle>{t("发布为应用")}</DialogTitle>
          <DialogDescription>{t("会部署到一个公开地址：知道地址的人可以打开页面本身；调用 Agent、读写数据仍需要登录和授权。发布后先只出现在你侧边栏的「应用」里，之后可以分享给同事。")}</DialogDescription>
        </DialogHeader>
        <DialogBody>
          <label className="flex flex-col gap-1.5">
            <span className="text-caption font-medium text-ink-2">{t("应用名")}</span>
            <Input
              autoFocus
              value={name}
              maxLength={80}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !isImeComposing(e) && name.trim()) void onPublish(name.trim());
              }}
              placeholder={t("英文小写最好，会出现在访问地址里")}
            />
          </label>
        </DialogBody>
        <DialogFooter>
          <Button variant="secondary" onClick={onClose}>
            {t("取消")}
          </Button>
          <Button disabled={busy || !name.trim()} onClick={() => void onPublish(name.trim())}>
            {busy ? t("发布中…") : t("发布")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
