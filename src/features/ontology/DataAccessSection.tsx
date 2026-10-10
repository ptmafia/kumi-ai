import { useEffect, useState } from "react";
import { MessagesSquare, Rocket, Sparkles, Upload } from "lucide-react";
import { StatusPill } from "@/components/StatusPill";
import { Button } from "@/components/ui/button";
import { t } from "@/lib/i18n";
import type { OntologyDef } from "../../../shared/ontology/types.ts";
import { openOntologyAssistant } from "./api";
import { ONTOLOGY_DATA_EVENT } from "./importModel";
import { SectionHead } from "./parts";
import { NextButton } from "./ProblemNote";
import { ACCESS_STATUS, accessHeadline, continuePrefill, loadDataAccess, type DataAccessItem } from "./templateModel";
import { platformWaitLine } from "./benchmark";

/**
 * 起步后的下一步（计划 M2-8）：共享核心还没发布过时，概览最上面写两条路——检查后发布，或交给本体构建助手接着搭（口径、营销活动分组、基准问题）。
 */
export function NextStepsCard({ canPublish, onPublish }: { canPublish: boolean; onPublish: () => void }) {
  return (
    <section data-ontology-next-steps className="flex flex-col gap-3 rounded-lg border border-accent-ink bg-surface p-4">
      <SectionHead title={t("下一步")} description={t("草稿已经起好。可以直接检查后发布，绑定的 Agent 就能按这套口径回答；也可以交给本体构建助手，接着定口径、把广告活动归到营销活动、检查基准问题。")} />
      <div className="flex flex-wrap gap-2">
        {canPublish && (
          <Button onClick={onPublish} data-ontology-next-publish>
            <Rocket />
            {t("检查并发布")}
          </Button>
        )}
        <Button variant="secondary" onClick={() => void openOntologyAssistant(() => {}, continuePrefill())} data-ontology-next-assistant>
          <MessagesSquare />
          {t("交给构建助手继续")}
        </Button>
      </div>
    </section>
  );
}

/**
 * 概览「数据接入」（计划 §F.2）：要回答基准问题还缺什么，按「接上后能多回答几道题」排序；每项一个一步就能完成的按钮——
 * 用集成构建助手接入 / 补动作（带预填）、去连接、去填写、再套一次模板（平台已接通、还没放进本体）、上传文件（团队维护的类型还没有数据）。
 * 窗口回到前台、上传导入完成后重新读。全都接通时不显示。
 */
export function DataAccessSection({ def, onTemplate, onUpload, refreshKey }: { def: OntologyDef; onTemplate: () => void; onUpload?: (type: string) => void; refreshKey?: unknown }) {
  const [items, setItems] = useState<DataAccessItem[] | null>(null);
  useEffect(() => {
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
  }, [refreshKey]);
  if (!items?.length) return null;
  return (
    <section aria-labelledby="ontology-data-access" data-ontology-data-access className="flex flex-col gap-3">
      <SectionHead title={t("数据接入")} description={t("要回答这些问题还缺什么。按接上后能多回答的问题排序，每项点一下就能开始。")} />
      {platformWaitLine(items) && (
        <p data-ontology-access-waiting className="m-0 text-caption text-ink-2">
          {platformWaitLine(items)}
        </p>
      )}
      <ul id="ontology-data-access" className="m-0 flex list-none flex-col rounded-lg border border-border-soft bg-surface p-0">
        {items.map((x) => (
          <li key={x.key} data-ontology-access={x.key} className="flex flex-col gap-2 border-b border-divider px-4 py-3 last:border-b-0">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
              {/* 上传那一项的标题带类型标题（本体作者写的，算用户内容） */}
              <span className="min-w-0 flex-1 text-ui font-medium text-ink" {...(x.kind === "upload" ? { "data-user-content": true } : {})}>
                {x.questions.length || x.later.length ? accessHeadline(x) : x.kind === "upload" ? t("上传「{type}」", { type: x.label }) : t("接入 {platform}", { platform: x.label })}
              </span>
              <StatusPill tone={x.status === "not_in_core" ? "info" : x.status === "empty" ? "neutral" : "warn"} icon={null}>
                {ACCESS_STATUS[x.status]}
              </StatusPill>
              <AccessButton item={x} def={def} onTemplate={onTemplate} onUpload={onUpload} />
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
            {x.later.length > 0 && <p data-user-content className="m-0 text-caption text-ink-3">{t("同意存储数据后（之后提供）还能回答：{list}", { list: x.later.map((q) => t("「{question}」", { question: q })).join(" ") })}</p>}
            {!x.questions.length && !x.later.length && x.brings && <p className="m-0 text-caption text-ink-3">{t("接上后能用：{brings}", { brings: x.brings })}</p>}
          </li>
        ))}
      </ul>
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
