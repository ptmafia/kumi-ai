import { useEffect, useState } from "react";
import { Sparkles, Upload } from "lucide-react";
import { StatusPill } from "@/components/StatusPill";
import { Button } from "@/components/ui/button";
import { t } from "@/lib/i18n";
import type { OntologyDef } from "../../../shared/ontology/types.ts";
import { ONTOLOGY_DATA_EVENT } from "./importModel";
import { SectionHead } from "./parts";
import { NextButton } from "./ProblemNote";
import { dataOriginLine } from "./contentModel";
import { ACCESS_STATUS, accessHeadline, loadDataAccess, type DataAccessItem } from "./templateModel";

/** 数据接入清单（主行动区与「数据接入」一节共用一份）：窗口回到前台、上传导入完成后重新读；读不到时是空清单 */
export function useDataAccess(enabled: boolean, refreshKey?: unknown): DataAccessItem[] | null {
  const [items, setItems] = useState<DataAccessItem[] | null>(null);
  useEffect(() => {
    if (!enabled) return setItems(null);
    let live = true;
    const load = () =>
      loadDataAccess().then(
        (r) => live && setItems(r.items),
        () => live && setItems([]),
      );
    void load();
    const onFocus = () => document.visibilityState === "visible" && void load();
    window.addEventListener("focus", onFocus);
    window.addEventListener(ONTOLOGY_DATA_EVENT, onFocus);
    document.addEventListener("visibilitychange", onFocus);
    return () => {
      live = false;
      window.removeEventListener("focus", onFocus);
      window.removeEventListener(ONTOLOGY_DATA_EVENT, onFocus);
      document.removeEventListener("visibilitychange", onFocus);
    };
  }, [enabled, refreshKey]);
  return items;
}

/**
 * 概览「数据接入」（计划 §F.2）：要回答基准问题还缺什么，按「接上后能多回答几道题」排序；每项一个一步就能完成的按钮——
 * 交给 Kumi 接入 / 补动作（带预填）、去连接、去填写、再套一次模板（平台已接通、还没放进本体）、上传文件（团队维护的类型还没有数据）。
 * 标题在窄屏占一整行，状态与按钮换到下一行（不和标题挤在一起）。
 * 只列这套本体用到的平台（服务端按定义筛）；没有平台来源、数据全是上传的（从零搭建）时写「这套本体的数据来自你上传的文件」，
 * 再给一个上传入口（走查 8：从零搭建的本体也列 Meta、Google Ads）。有平台、全都接通时不显示。
 */
export function DataAccessSection({ items, def, onTemplate, onUpload }: { items: DataAccessItem[] | null; def: OntologyDef; onTemplate: () => void; onUpload?: (type: string) => void }) {
  const origin = dataOriginLine(def);
  const firstNative = def.types.find((x) => x.origin === "native" && !x.retired);
  if (!items) return null;
  if (!items.length && !origin) return null;
  const upload =
    origin && onUpload && firstNative ? (
      <Button size="sm" variant="secondary" onClick={() => onUpload(firstNative.name)} data-ontology-next="upload" data-ontology-upload-any>
        <Upload />
        {t("上传文件导入")}
      </Button>
    ) : undefined;
  return (
    <section aria-labelledby="ontology-data-access" data-ontology-data-access className="flex flex-col gap-3">
      <SectionHead title={t("数据接入")} description={items.length ? t("要回答这些问题还缺什么。按接上后能多回答的问题排序，每项点一下就能开始。") : origin!} actions={items.length ? undefined : upload} />
      {items.length > 0 && (
      <ul id="ontology-data-access" className="m-0 flex list-none flex-col rounded-lg border border-border-soft bg-surface p-0">
        {items.map((x) => (
          <li key={x.key} data-ontology-access={x.key} className="flex flex-col gap-2 border-b border-divider px-4 py-3 last:border-b-0">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
              {/* 上传那一项的标题带类型标题（本体作者写的，算用户内容） */}
              <span className="min-w-0 flex-[1_1_14rem] text-ui font-medium text-ink" {...(x.kind === "upload" ? { "data-user-content": true } : {})}>
                {x.questions.length
                  ? accessHeadline(x)
                  : x.kind === "upload"
                    ? t("上传「{type}」", { type: x.label })
                    : x.status === "read_only"
                      ? t("让本体动作能改 {platform} 里的设置", { platform: x.label })
                      : t("接入 {platform}", { platform: x.label })}
              </span>
              <span className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                <StatusPill tone={x.status === "not_in_core" ? "info" : x.status === "empty" ? "neutral" : "warn"} icon={null} className="shrink-0">
                  {ACCESS_STATUS[x.status]}
                </StatusPill>
                <AccessButton item={x} def={def} onTemplate={onTemplate} onUpload={onUpload} />
              </span>
            </div>
            {x.questions.length > 0 && (
              <ul className="m-0 flex list-none flex-col gap-0.5 p-0 text-caption text-ink-2" aria-label={t("能多回答的问题")}>
                {x.questions.slice(0, 5).map((q) => (
                  <li key={q} data-ontology-access-question data-user-content>
                    {t("「{question}」", { question: q })}
                  </li>
                ))}
                {x.questions.length > 5 && <li>{t("还有 {n} 道", { n: x.questions.length - 5 })}</li>}
              </ul>
            )}
            {!x.questions.length && x.brings && <p className="m-0 text-caption text-ink-3">{t("接上后能用：{brings}", { brings: x.brings })}</p>}
          </li>
        ))}
      </ul>
      )}
    </section>
  );
}

function AccessButton({ item: x, def, onTemplate, onUpload }: { item: DataAccessItem; def: OntologyDef; onTemplate: () => void; onUpload?: (type: string) => void }) {
  const n = x.next;
  if (!n) return null;
  if (n.kind === "template")
    return (
      <Button size="sm" variant="secondary" onClick={onTemplate} data-ontology-next="template">
        <Sparkles />
        {t("再套一次模板")}
      </Button>
    );
  if (n.kind === "upload")
    return onUpload ? (
      <Button size="sm" variant="secondary" onClick={() => onUpload(n.type)} data-ontology-next="upload">
        <Upload />
        {t("上传文件导入")}
      </Button>
    ) : null;
  return <NextButton next={n} def={def} core={null} />;
}
