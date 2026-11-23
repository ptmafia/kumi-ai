import { Suspense, lazy, useCallback, useEffect, useState } from "react";
import { ArrowLeft, Eye, LayoutPanelTop, PencilLine } from "lucide-react";
import type { LandingPageRecord } from "../../../shared/landing-pages/api.ts";
import type { Bootstrap } from "../../../shared/types";
import { canEdit as canEditRole } from "@/app/permissions";
import { usePageTitle } from "@/app/pageTitle";
import { go, replaceRoute } from "@/app/useRoute";
import { EmptyState } from "@/components/EmptyState";
import { Button } from "@/components/ui/button";
import { Segmented } from "@/components/ui/segmented";
import { Spinner } from "@/components/ui/spinner";
import { t } from "@/lib/i18n";
import { getLandingPage } from "./api";
import { LandingPagePublishPage } from "./publish/LandingPagePublishPage";

const LandingPageDataPage = lazy(() => import("./analytics/LandingPageDataPage").then((m) => ({ default: m.LandingPageDataPage })));

const Loading = () => (
  <div className="flex min-h-0 flex-1 items-center justify-center">
    <Spinner label={t("正在加载…")} />
  </div>
);

/**
 * 落地页的发布 / 数据页（#/landing-pages/:id/publish、/data；静态稿 07）：顶栏 ← 落地页、名称、「发布 | 数据」、回到编辑（只能查看的人是「查看页面」，进只读编辑器）；
 * 记录从服务端重新取（编辑器在跳过来之前已经把没存的改动存掉了），发布、下线、改地址后换成新记录。
 */
export function LandingPageOutside({ id, tab, section, data }: { id: string; tab: "publish" | "data"; section?: string; data: Bootstrap }) {
  const [record, setRecord] = useState<LandingPageRecord | null>(null);
  const [error, setError] = useState<{ status?: number; message: string } | null>(null);
  usePageTitle(record?.name);
  const reload = useCallback(async () => {
    try {
      setRecord(await getLandingPage(id));
      setError(null);
    } catch (e) {
      const err = e as { status?: number; message?: string };
      setError({ status: err.status, message: err.message ?? "" });
    }
  }, [id]);
  useEffect(() => void reload(), [reload]);
  const canEdit = canEditRole(data.workspace.role) && (record?.permission === "edit" || record?.permission === "manage");

  if (error && !record)
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center px-6">
        <EmptyState
          icon={LayoutPanelTop}
          title={error.status === 404 || error.status === 403 ? t("找不到这个落地页") : t("落地页没打开")}
          description={error.status === 404 || error.status === 403 ? t("它可能已被删除，或者没有分享给你。") : error.message}
          action={<Button onClick={() => go({ name: "landingPages" })}>{t("返回落地页列表")}</Button>}
        />
      </div>
    );
  if (!record) return <Loading />;

  return (
    <div data-lp-outside={tab} className="relative flex min-h-0 flex-1 flex-col">
      <header data-slot="page-bar" aria-label={t("落地页")} className="flex h-12 shrink-0 items-center gap-2 border-b border-divider bg-surface px-3">
        <Button variant="ghost" size="sm" aria-label={t("返回落地页列表")} onClick={() => go({ name: "landingPages" })}>
          <ArrowLeft />
          <span className="max-md:hidden">{t("落地页")}</span>
        </Button>
        <h1 className="m-0 min-w-0 shrink truncate text-ui font-medium text-ink" title={record.name}>
          {record.name}
        </h1>
        <div className="ml-2 shrink-0">
          <Segmented
            aria-label={t("发布与数据")}
            value={tab}
            onChange={(v) => replaceRoute({ name: "landingPageEdit", id, tab: v })}
            options={[
              { value: "publish", label: t("lp-tab::发布") },
              { value: "data", label: t("lp-tab::数据") },
            ]}
          />
        </div>
        <div className="min-w-0 flex-1" />
        {/* 入口按权限：能改的人「回到编辑」；只能查看的人「查看页面」（进只读编辑器，能看图层与样式、不能改），不出现编辑暗示 */}
        <Button variant="secondary" size="sm" onClick={() => go({ name: "landingPageEdit", id })} title={canEdit ? undefined : t("只读打开：能看画布、图层和样式，不能改")} data-lp-back-edit={canEdit ? "edit" : "view"}>
          {canEdit ? <PencilLine /> : <Eye />}
          {canEdit ? t("回到编辑") : t("查看页面")}
        </Button>
      </header>
      {tab === "publish" ? (
        <LandingPagePublishPage record={record} canEdit={canEdit} section={section} onRecord={setRecord} reload={reload} />
      ) : (
        <Suspense fallback={<Loading />}>
          <LandingPageDataPage record={record} />
        </Suspense>
      )}
    </div>
  );
}
