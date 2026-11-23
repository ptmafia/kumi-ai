// 站内触达的编辑页（计划 2026-11-22-ptengine-native Task 30；设计 §9.4「编辑」；静态稿 p5-03 / p5-04 / p5-06）：落地页编辑器同一套外壳，
// 顶栏页签「创意 | 投放」，投放后多「数据」（内容是 Task 31 的 OnsiteDataTab），右上发布区（PublishControl）。
// 「创意」= 弹窗画布（OnsiteEditor）；「投放」「数据」盖在画布上，画布一直挂着——换页签不重开编辑器、撤销历史还在。
// 路由 #/onsite-messages/<id>[/rules|/data|/preview|/b]（换页签用 replaceRoute，返回键回到上一个页面而不是上一个页签）。
// A/B「两版创意」（Task 32）：规则里（含投放中还没投出去的改动）是两版创意、或创意里已经有版本 B 时，创意页签顶上出「原版 | 版本 B」，/b 看版本 B。
import { Suspense, lazy, useCallback, useEffect, useMemo, useState } from "react";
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
import { abOf, rulesSchema } from "../../../shared/onsite/rules.ts";
import { RulesPanel } from "./RulesPanel";

/** 「数据」页签（Task 31 OnsiteDataTab：曝光、点击率、按天、电脑 / 手机、AI 解读、结论）：按需加载 */
const OnsiteDataTab = lazy(() => import("./OnsiteDataTab").then((m) => ({ default: m.OnsiteDataTab })));

/** 投放过（发布过一次、在投放、已停止）才有数据页签 */
const hasData = (v: OnsiteView | null) => !!v && (v.publishedAt !== null || v.status === "live" || v.status === "scheduled" || v.status === "stopped");

export function OnsiteEditorPage({ id, tab, data, refresh }: { id: string; tab?: OnsiteTab; data: Bootstrap; refresh: () => Promise<void> }) {
  const [view, setView] = useState<OnsiteView | null>(null);
  const [pendingUpdate, setPendingUpdate] = useState<OnsiteUpdateInput | null>(null);
  // 数据页签里采用了文案建议（创意在服务端换了）：画布重新载入
  const [creativeKey, setCreativeKey] = useState(0);
  const reload = useCallback(() => getOnsite(id).then(setView, () => undefined), [id]);
  useEffect(() => void reload(), [reload]);
  const showData = hasData(view);
  const current: "creative" | "rules" | "data" = tab === "rules" ? "rules" : tab === "data" && showData ? "data" : "creative";
  // 换到「投放」「数据」时重新读这一条：创意页签里改文案（手改或 AI）会写创意、带动这一条的 updatedAt，
  // 投放页签存规则按 updatedAt 条件写——拿进页面时读到的旧值去存会被当成「别处改过」而没存上（Task 33 走查：AI 改完标题再换人群）
  useEffect(() => {
    if (current !== "creative") void reload();
  }, [current, reload]);
  // 两版创意：按规则（投放中先看还没投出去的那一份）；结束测试正在做（只留一版）时不再给版本 B
  const effRules = rulesSchema.safeParse(pendingUpdate?.rules ?? view?.rules);
  const creativeAb = effRules.success && abOf(effRules.data)?.kind === "creative" && !view?.ab?.ending;
  const variantView: "original" | "b" = creativeAb && tab === "b" ? "b" : "original";
  // 规则里没有两版创意了却还在 /b：回到原版
  useEffect(() => {
    if (view && tab === "b" && !creativeAb) replaceRoute({ name: "onsiteEdit", id });
  }, [view, tab, creativeAb, id]);
  const variant = useMemo(() => (creativeAb ? { view: variantView, onChange: (v: "original" | "b") => replaceRoute({ name: "onsiteEdit", id, ...(v === "b" ? { tab: "b" as const } : {}) }) } : undefined), [creativeAb, variantView, id]);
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
        <RulesPanel key={id} view={view} onView={setView} canEdit={canEdit} onPending={setPendingUpdate} pending={pendingUpdate} onEditVariant={() => replaceRoute({ name: "onsiteEdit", id, tab: "b" })} />
      ) : (
        <div className="flex min-h-0 flex-1 items-center justify-center">
          <Spinner label={t("正在加载…")} />
        </div>
      )
    ) : current === "data" && view ? (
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

  return <OnsiteEditor key={creativeKey} id={id} preview={tab === "preview"} data={data} refresh={refresh} shell={{ tabs, pane, updateInput: pendingUpdate, refreshKey: view?.updatedAt, onView: setView, hideUpdate: current === "rules" && !!pendingUpdate, variant }} />;
}
