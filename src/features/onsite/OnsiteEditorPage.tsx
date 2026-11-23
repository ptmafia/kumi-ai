// 站内触达的编辑页（计划 2026-11-22-ptengine-native Task 30；设计 §9.4「编辑」；静态稿 p5-03 / p5-04 / p5-06）：落地页编辑器同一套外壳，
// 顶栏页签「创意 | 投放」，投放后多「数据」（内容是 Task 31 的 OnsiteDataTab），右上发布区（PublishControl）。
// 「创意」= 弹窗画布（OnsiteEditor）；「投放」「数据」盖在画布上，画布一直挂着——换页签不重开编辑器、撤销历史还在。
// 路由 #/onsite-messages/<id>[/rules|/data|/preview]（换页签用 replaceRoute，返回键回到上一个页面而不是上一个页签）。
import { Suspense, lazy, useCallback, useEffect, useMemo, useState, type ComponentType } from "react";
import { replaceRoute } from "@/app/useRoute";
import type { OnsiteTab } from "@/app/routes";
import { Segmented } from "@/components/ui/segmented";
import { Spinner } from "@/components/ui/spinner";
import { canEdit as canEditRole } from "@/app/permissions";
import { t } from "@/lib/i18n";
import type { Bootstrap } from "../../../shared/types";
import type { OnsiteUpdateInput, OnsiteView } from "../../../shared/onsite/api.ts";
import { OnsiteEditor } from "@/features/landing-pages/editor/onsite/OnsiteEditor";
import { getOnsite } from "./api";
import { RulesPanel } from "./RulesPanel";

/**
 * 「数据」页签的内容由 Task 31 提供（src/features/onsite/OnsiteDataTab.tsx，导出 OnsiteDataTab({ id, view, onChange, onCreativeChanged })）。
 * 文件还没有时页签不出现（不留点不开的页签）；有了就按需加载。
 */
type DataTabProps = { id: string; view?: OnsiteView | null; onChange?: (v: OnsiteView) => void; onCreativeChanged?: () => void };
const dataTabModules = import.meta.glob<{ OnsiteDataTab: ComponentType<DataTabProps> }>("./OnsiteDataTab.tsx");
const loadDataTab = dataTabModules["./OnsiteDataTab.tsx"];
const OnsiteDataTab = loadDataTab ? lazy(() => loadDataTab().then((m) => ({ default: m.OnsiteDataTab }))) : null;

/** 投放过（发布过一次、在投放、已停止）才有数据页签 */
const hasData = (v: OnsiteView | null) => !!v && (v.publishedAt !== null || v.status === "live" || v.status === "scheduled" || v.status === "stopped");

export function OnsiteEditorPage({ id, tab, data, refresh }: { id: string; tab?: OnsiteTab; data: Bootstrap; refresh: () => Promise<void> }) {
  const [view, setView] = useState<OnsiteView | null>(null);
  const [pendingUpdate, setPendingUpdate] = useState<OnsiteUpdateInput | null>(null);
  // 数据页签里采用了文案建议（创意在服务端换了）：画布重新载入
  const [creativeKey, setCreativeKey] = useState(0);
  const reload = useCallback(() => getOnsite(id).then(setView, () => undefined), [id]);
  useEffect(() => void reload(), [reload]);
  const showData = !!OnsiteDataTab && hasData(view);
  const current: "creative" | "rules" | "data" = tab === "rules" ? "rules" : tab === "data" && showData ? "data" : "creative";
  const canEdit = canEditRole(data.workspace.role) && (view?.permission === "edit" || view?.permission === "manage");

  const tabs = useMemo(
    () => (
      <Segmented
        aria-label={t("站内触达的页签")}
        value={current}
        onChange={(v) => replaceRoute({ name: "onsiteEdit", id, ...(v === "creative" ? {} : { tab: v }) })}
        options={[
          { value: "creative", label: t("onsite-tab::创意") },
          { value: "rules", label: t("onsite-tab::投放") },
          ...(showData ? [{ value: "data" as const, label: t("onsite-tab::数据") }] : []),
        ]}
      />
    ),
    [current, id, showData],
  );

  const pane =
    current === "rules" ? (
      view ? (
        <RulesPanel key={id} view={view} onView={setView} canEdit={canEdit} onPending={setPendingUpdate} />
      ) : (
        <div className="flex min-h-0 flex-1 items-center justify-center">
          <Spinner label={t("正在加载…")} />
        </div>
      )
    ) : current === "data" && OnsiteDataTab && view ? (
      <Suspense
        fallback={
          <div className="flex min-h-0 flex-1 items-center justify-center">
            <Spinner label={t("正在加载…")} />
          </div>
        }
      >
        <OnsiteDataTab id={id} view={view} onChange={setView} onCreativeChanged={() => setCreativeKey((k) => k + 1)} />
      </Suspense>
    ) : null;

  return <OnsiteEditor key={creativeKey} id={id} preview={tab === "preview"} data={data} refresh={refresh} shell={{ tabs, pane, updateInput: pendingUpdate, refreshKey: view?.updatedAt, onView: setView }} />;
}
