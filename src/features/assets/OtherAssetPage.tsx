import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, FileCode, MoreHorizontal, Share2 } from "lucide-react";
import { toast } from "sonner";
import { api, del, patch } from "@/api";
import { go } from "@/app/useRoute";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { NameDialog } from "@/components/NameDialog";
import { EmptyState } from "@/components/EmptyState";
import { JsonView } from "@/components/JsonView";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { canEdit as canEditRole } from "@/app/permissions";
import type { Bootstrap } from "../../../shared/types";
import { formatFullTime, formatListTime, formatTime } from "@/lib/format";
import { MarkdownBody } from "../conversation/Messages";
import { CardView } from "../cards/CardView";
import { CardEnvContext } from "../cards/CardImage";
import { KIND_LABEL, TRASHABLE, canEditItem, canTransfer, deleteCopy, followsParentAccess, openRoute, publicLinksEnabled, trashWithoutConfirm, type LibraryItem } from "./library";
import { ExposureLabel, NameChip, toastTrashed } from "./assetUi";
import { ProfileTrashDialog, profileDomainsBlock, type ProfileDomainsBlock } from "@/features/domains/ProfileTrashDialog";
import { ShareDialog } from "./ShareDialog";
import { TransferDialog } from "./TransferDialog";
import { CreateAppDialog } from "../apps/CreateAppDialog";
import { TableGrid } from "./TableGrid";
import type { TableMeta } from "./tableModel";
import { t } from "@/lib/i18n";
import { LpComponentView } from "@/features/landing-pages/components/LpComponentView";
import { UiConfigAssetView } from "../ui-config/UiConfigAssetView";
import { DesignSpecView } from "@/features/design-spec/DesignSpecView";
import { ProfileView } from "@/features/ptengine/ProfileView";
import { DomainView } from "@/features/domains/DomainView";
import { AbTestAssetView } from "@/features/abtests/AbTestAssetView";

const ARTIFACT_KINDS = new Set(["page", "file", "app"]);
type Detail = { asset: LibraryItem; data: any; ancestors: { id: string; name: string }[] };
type Row = { key: string; value: unknown; size: number; updatedAt: number };
type State = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; detail: Detail };

const PAGE = 100;

/**
 * 页面、文件、应用以外的资产详情 #/assets/:id：存下来的消息（Markdown）、应用数据表（逐行查看）。
 * 目录、会话、Agent 这类有自己页面的，直接跳过去。
 */
export function OtherAssetPage({ assetId, data: boot, refresh }: { assetId: string; data: Bootstrap; refresh: () => Promise<void> }) {
  const [state, setState] = useState<State>({ status: "loading" });
  const refreshed = useRef(false);
  const [sharing, setSharing] = useState(false);
  const [transferring, setTransferring] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  // Ptengine 档案下还有域名（409 profile_has_domains）：专门的对话框列出域名，处理完接着移到回收站
  const [profileBlock, setProfileBlock] = useState<ProfileDomainsBlock | null>(null);
  const [usingTemplate, setUsingTemplate] = useState(false);
  const load = useCallback(() => {
    api<Detail>(`/assets/${assetId}`)
      .then((detail) => {
        // 有自己页面的类型：替换当前地址跳过去（后退不会回到这个中转页）
        const target = openRoute(detail.asset);
        if (target.name !== "asset") go(target);
        // 页面、文件、应用由 ArtifactDetail 呈现，它读的是 bootstrap：刚拿到权限（分享、链接、转移）时全局数据还没有它，刷新一次
        else if (ARTIFACT_KINDS.has(detail.asset.kind) && !refreshed.current) {
          refreshed.current = true;
          void refresh().then(
            () => setState({ status: "ready", detail }),
            () => setState({ status: "ready", detail }),
          );
        } else setState({ status: "ready", detail });
      })
      .catch((e) => setState({ status: "error", message: (e as Error).message }));
  }, [assetId]);
  useEffect(load, [load]);

  if (state.status === "loading") return <p className="m-8 text-ui text-ink-3">{t("正在加载…")}</p>;
  if (state.status === "error")
    return (
      <EmptyState
        icon={FileCode}
        title={t("资产不存在")}
        description={t("它可能已被删除，或者没有分享给你。")}
        action={
          <Button variant="secondary" onClick={() => go({ name: "assets" })}>
            {t("返回资产库")}
          </Button>
        }
      />
    );
  const { asset, data, ancestors } = state.detail;
  const transferable = canEditRole(boot.workspace.role) && canTransfer(asset, { userId: boot.user.id, role: boot.workspace.role });
  const renamable = canEditItem(asset);
  const removeAsset = async () => {
    await del(`/assets/${asset.id}`);
    // 移到回收站：提示带「撤销」，撤销后回到这一页
    if (TRASHABLE.includes(asset.kind)) toastTrashed(asset, () => go({ name: "asset", assetId: asset.id }));
    back();
  };
  const trashFailed = (e: unknown) => {
    const block = asset.kind === "ptengine_profile" ? profileDomainsBlock(e, { id: asset.id, name: asset.name }) : null;
    if (block) setProfileBlock(block);
    else toast.error(t("删除失败：{error}", { error: (e as Error).message }));
  };
  const back = () => go(ancestors.length ? { name: "assets", folderId: ancestors[ancestors.length - 1].id } : { name: "assets" });
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header data-slot="page-bar" data-page-width={asset.kind === "table" ? undefined : asset.kind === "design_spec" || asset.kind === "domain" || asset.kind === "ab_test" ? "standard" : "reading"} className="flex items-center gap-2 border-b border-divider px-3 py-3 sm:px-6">
        <Button variant="ghost" size="icon-sm" aria-label={t("返回资产库")} onClick={back}>
          <ArrowLeft />
        </Button>
        <div className="min-w-0 flex-1">
          <h1 className="m-0 truncate font-serif text-title-sm font-semibold text-ink">{asset.name}</h1>
          <p className="m-0 flex min-w-0 items-center gap-1 text-caption text-ink-3">
            <span className="shrink-0">
              {KIND_LABEL[asset.kind]} · {asset.ownerName || "—"} ·
            </span>
            <ExposureLabel item={asset} className="shrink-0" />
            <span className="truncate">· {t("更新于 {time}", { time: formatTime(asset.updatedAt) })}</span>
          </p>
        </div>
        {asset.kind === "message" && data?.sessionId && (
          <Button variant="ghost" size="sm" onClick={() => go({ name: "chat", sessionId: data.sessionId })}>
            {t("来自会话")}
          </Button>
        )}
        {asset.permission === "manage" && (
          <>
            {/* A/B 测试的可见范围跟随落地页：不单独分享 */}
            {!followsParentAccess(asset.kind) && (
              <Button variant="ghost" size="sm" onClick={() => setSharing(true)}>
                <Share2 />
                {t("分享")}
              </Button>
            )}
            {/* 域名的删除在详情里（有已发布页面时要先列出页面、可全部下线后删除），页头不再放 */}
            {asset.kind !== "domain" && <Button
              variant="ghost"
              size="sm"
              onClick={() =>
                // 能恢复的不弹确认，提示里带「撤销」
                trashWithoutConfirm(asset) ? void removeAsset().catch(trashFailed) : setDeleting(true)
              }
            >
              {deleteCopy(asset).confirmLabel}
            </Button>}
          </>
        )}
        {(renamable || transferable) && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon-sm" aria-label={t("资产操作")}>
                <MoreHorizontal />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-44">
              {renamable && <DropdownMenuItem onSelect={() => setRenaming(true)}>{t("重命名")}</DropdownMenuItem>}
              {transferable && <DropdownMenuItem onSelect={() => setTransferring(true)}>{t("转移所有权…")}</DropdownMenuItem>}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </header>
      {asset.kind === "table" ? (
        // 数据表：表格在自己的滚动区里（横竖都能滚、表头吸顶），这一层不滚
        <div className="flex min-h-0 flex-1 flex-col px-4 py-4 sm:px-6">
          <TableAsset assetId={asset.id} assetName={asset.name} userId={boot.user.id} />
        </div>
      ) : (
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-5 sm:px-6">
        {asset.kind === "message" ? (
          <article className="mx-auto max-w-[720px]">
            {data?.card?.card ? (
              // 存下来的交互卡片：用会话里同一套卡片组件只读渲染（图片按原会话代取，没有会话权限时显示占位）
              <CardEnvContext.Provider value={{ sessionId: String(data.sessionId ?? "") || undefined, readOnly: true }}>
                <CardView details={{ kind: "card", v: 1, card: data.card.card, verification: data.card.verification }} />
              </CardEnvContext.Provider>
            ) : (
              <MarkdownBody markdown={String(data?.content ?? "")} />
            )}
          </article>
        ) : asset.kind === "ui_config" ? (
          // 界面配置资产：版本、对比、回退、恢复默认、用这份界面、内容表单（src/features/ui-config/UiConfigAssetView.tsx）
          <UiConfigAssetView assetId={asset.id} onChanged={() => void refresh().catch(() => {})} />
        ) : asset.kind === "lp_component" ? (
          // 落地页组件：预览、HTML / CSS / JS、被哪些落地页用着、以前的版本（src/features/landing-pages/components/LpComponentView.tsx）
          <LpComponentView assetId={asset.id} onChanged={load} />
        ) : asset.kind === "design_spec" ? (
          // 设计规范：四节 + 语气与禁用、编辑、解析、版本、用在哪（src/features/design-spec/DesignSpecView.tsx）
          <DesignSpecView
            assetId={asset.id}
            onChanged={load}
            onDelete={() => (trashWithoutConfirm(asset) ? void removeAsset().catch((e) => toast.error(t("删除失败：{error}", { error: (e as Error).message }))) : setDeleting(true))}
          />
        ) : asset.kind === "ptengine_profile" ? (
          // Ptengine 档案：连接状态与重新连接、采集域名、追踪代码、用在哪（src/features/ptengine/ProfileView.tsx）
          <ProfileView assetId={asset.id} onChanged={load} canWrite={canEditRole(boot.workspace.role)} />
        ) : asset.kind === "domain" ? (
          // 域名：状态与接入指引、Ptengine 采集、这个域名下的页面、归属与历史、删除（src/features/domains/DomainView.tsx）
          <DomainView assetId={asset.id} onChanged={load} onDeleted={back} />
        ) : asset.kind === "ab_test" ? (
          // A/B 测试：测的是哪页、假设与目标、进行中 / 结束后的报告与动作（与落地页「优化」页签的「A/B 测试」同一份，src/features/abtests/AbTestAssetView.tsx）
          <AbTestAssetView assetId={asset.id} />
        ) : asset.kind === "template" ? (
          <TemplateBody data={data} canUse={canEditRole(boot.workspace.role)} onUse={() => setUsingTemplate(true)} />
        ) : (
          <p className="m-0 text-ui text-ink-3">{t("这类资产没有可以预览的内容。")}</p>
        )}
      </div>
      )}
      {sharing && (
        <ShareDialog assetId={asset.id} name={asset.name} kind={asset.kind} publicLinksEnabled={publicLinksEnabled(boot.settings)} isWorkspaceOwner={boot.workspace.role === "owner"} onClose={() => setSharing(false)} onSaved={load} />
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
            load();
          }}
        />
      )}
      {usingTemplate && <CreateAppDialog initial={{ mode: "template", templateId: asset.id }} onClose={() => setUsingTemplate(false)} />}
      {transferring && (
        <TransferDialog
          asset={asset}
          actorIsOwner={asset.ownerId === boot.user.id}
          workspaceOwner={boot.workspace.role === "owner"}
          onClose={() => setTransferring(false)}
          onDone={async () => {
            load();
            await refresh().catch(() => {});
          }}
        />
      )}
      {profileBlock && <ProfileTrashDialog block={profileBlock} canWrite={canEditRole(boot.workspace.role)} onClose={() => setProfileBlock(null)} onTrash={removeAsset} />}
      <ConfirmDialog
        open={deleting}
        onClose={() => setDeleting(false)}
        title={deleteCopy(asset).title}
        description={
          <>
            <NameChip name={asset.name} />
            {deleteCopy(asset).description}
          </>
        }
        confirmLabel={deleteCopy(asset).confirmLabel}
        errorPrefix={t("删除失败：")}
        successMessage={TRASHABLE.includes(asset.kind) ? undefined : t("已删除")}
        onConfirm={removeAsset}
      />
    </div>
  );
}

/** 团队模板（docs/superpowers/specs/2026-10-07-app-creation-design.md §5）：说明、来源应用与版本、「用这个模板做应用」 */
function TemplateBody({ data, canUse, onUse }: { data: any; canUse: boolean; onUse: () => void }) {
  const prompt = String(data?.description || data?.prompt || "");
  return (
    <div className="mx-auto flex max-w-[720px] flex-col gap-4">
      <section className="flex flex-col gap-1.5">
        <h2 className="m-0 text-caption font-semibold text-ink-2">{t("说明")}</h2>
        <p className="m-0 whitespace-pre-wrap text-ui text-ink [overflow-wrap:anywhere]">{prompt || t("没有说明")}</p>
      </section>
      {data?.sourceAppId && (
        <p className="m-0 text-caption text-ink-3">
          {t("来自应用的 v{version}", { version: data.sourceVersion ?? 0 })} ·{" "}
          <Button variant="link" size="sm" className="h-auto p-0" onClick={() => go({ name: "app", ref: `res:${data.sourceAppId}` })}>
            {t("查看来源应用")}
          </Button>
        </p>
      )}
      {canUse && (
        <div>
          <Button onClick={onUse}>{t("用这个模板新建应用")}</Button>
        </div>
      )}
    </div>
  );
}

/** 数据表资产：有表结构的用表格视图（TableGrid），应用的键值存储按键查看 */
function TableAsset({ assetId, assetName, userId }: { assetId: string; assetName: string; userId: string }) {
  const [meta, setMeta] = useState<TableMeta | { kind: "kv" } | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    setMeta(null);
    api<TableMeta | { kind: "kv" }>(`/assets/${assetId}/table`).then(setMeta, (e) => setError((e as Error).message));
  }, [assetId]);
  if (error)
    return (
      <p role="alert" className="m-0 text-ui text-err-fg">
        {t("数据加载失败：{error}", { error })}
      </p>
    );
  if (!meta) return <p className="m-0 text-ui text-ink-3">{t("正在加载…")}</p>;
  if (meta.kind === "kv")
    return (
      <div className="min-h-0 flex-1 overflow-y-auto">
        <TableRows assetId={assetId} />
      </div>
    );
  return <TableGrid assetId={assetId} meta={meta} assetName={assetName} userId={userId} />;
}

/** 应用的键值存储：按键排序分页查看（只读；数据由应用自己写） */
function TableRows({ assetId }: { assetId: string }) {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [offset, setOffset] = useState(0);
  const [error, setError] = useState("");
  useEffect(() => {
    setRows(null);
    api<Row[]>(`/assets/${assetId}/rows?offset=${offset}&limit=${PAGE}`)
      .then(setRows)
      .catch((e) => setError((e as Error).message));
  }, [assetId, offset]);
  if (error)
    return (
      <p role="alert" className="m-0 text-ui text-err-fg">
        {t("数据加载失败：{error}", { error })}
      </p>
    );
  if (!rows) return <p className="m-0 text-ui text-ink-3">{t("正在加载…")}</p>;
  if (!rows.length && offset === 0) return <EmptyState compact className="flex-none" title={t("还没有数据")} description={t("应用写入数据后会出现在这里。")} />;
  return (
    <div className="flex flex-col gap-3">
      <ul aria-label={t("数据行")} className="m-0 flex list-none flex-col rounded-lg border border-border-soft bg-surface p-0">
        {rows.map((r) => (
          <li key={r.key} className="flex flex-col gap-1 border-b border-divider px-4 py-3 last:border-b-0">
            <span className="flex items-center justify-between gap-2">
              <span className="truncate font-mono text-caption font-semibold text-ink">{r.key}</span>
              <span className="text-caption tabular-nums text-ink-3" title={formatFullTime(r.updatedAt)}>{formatListTime(r.updatedAt)}</span>
            </span>
            <JsonView value={r.value} />
          </li>
        ))}
      </ul>
      <div className="flex items-center gap-2">
        <Button variant="secondary" size="sm" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>
          {t("上一页")}
        </Button>
        <Button variant="secondary" size="sm" disabled={rows.length < PAGE} onClick={() => setOffset(offset + PAGE)}>
          {t("下一页")}
        </Button>
      </div>
    </div>
  );
}
