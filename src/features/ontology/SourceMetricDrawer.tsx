import { useEffect, useState } from "react";
import { History, ListTree } from "lucide-react";
import { Drawer } from "@/components/Drawer";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { api } from "@/api";
import { t } from "@/lib/i18n";
import { isMetricReuse, metricKey, type MetricDef, type OntologyDef } from "../../../shared/ontology/types.ts";
import { exportOntology, loadOntology, loadVersions } from "./api";
import { cardMetricNote, loadCardMetric, type CardMetric, type CardMetricTarget } from "./cardMetric";
import { MetricDrawer } from "./MetricDrawer";
import { metricDefOf } from "./metricsModel";
import { LoadFailed } from "./parts";
import type { Person } from "./types";

type Loaded = CardMetric & { people: Person[] };

/**
 * 会话卡片「来源：」点开的指标口径（计划 M1-11、M1-12）：只读的 MetricDrawer，不试算。
 * 按卡片上标的口径版本显示当时的定义（cardMetric.ts）；当前已经变了时顶上写「当前已是 vN」并给「查看当前口径」，
 * 取不到当时的定义时显示当前的并注明。底部「查看步骤」滚到会话里算出这个数的那一步。
 */
export function SourceMetricDrawer({ target, onClose, onOpenStep }: { target: CardMetricTarget; onClose: () => void; onOpenStep?: () => void }) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [error, setError] = useState("");
  const [current, setCurrent] = useState(target.name);
  /** 看当前口径（卡片的版本已经旧了时） */
  const [showCurrent, setShowCurrent] = useState(false);
  const load = () => {
    setError("");
    setLoaded(null);
    (async () => {
      const m = await loadCardMetric(target, {
        loadDetail: loadOntology,
        loadCore: () => loadOntology("core").then((c) => c.data.published),
        loadVersions,
        loadVersionDef: (v, ref) => exportOntology(ref, v).then((x) => x.definition),
      });
      const people = await api<Person[]>("/workspace/people").catch(() => [] as Person[]);
      setLoaded({ ...m, people });
    })().catch((e) => setError((e as Error).message));
  };
  useEffect(load, [target.ontology, target.name, target.version, target.ontologyV]);
  const step = onOpenStep ? (
    <Button
      variant="ghost"
      onClick={() => {
        onClose();
        onOpenStep();
      }}
    >
      <ListTree />
      {t("查看步骤")}
    </Button>
  ) : undefined;
  const close = (
    <Button variant="secondary" onClick={onClose}>
      {t("关闭")}
    </Button>
  );

  // 卡片当时的定义只用于卡片上的这个指标；点对照指标、或选了「查看当前口径」时用当前定义
  const historic = !!loaded && loaded.mode === "card" && !showCurrent && current === target.name;
  const def: OntologyDef | null = loaded ? (historic ? loaded.def : loaded.currentDef) : null;
  const found = loaded && def ? metricDefOf(def, loaded.core, current) : null;
  if (!loaded || !def || !found)
    return (
      <Drawer open onClose={onClose} width={720} title={t("指标")} footerStart={step} footer={close}>
        {error ? <LoadFailed message={error} onRetry={load} /> : !loaded ? <Spinner label={t("加载中…")} /> : <p className="m-0 text-ui text-ink-3">{t("本体里已经没有这个指标。")}</p>}
      </Drawer>
    );
  const { detail, core, people } = loaded;
  const p = historic ? found.def : detail.data.published?.metrics.find((m) => metricKey(m) === current);
  const published = !p ? null : isMetricReuse(p) ? ((core?.metrics.find((m) => !isMetricReuse(m) && m.name === current) as MetricDef | undefined) ?? null) : p;
  const note = current === target.name ? (showCurrent ? (loaded.mode === "card" ? t("这是当前的口径 v{now}，卡片用的是 v{v}。", { now: loaded.currentVersion ?? "", v: target.version }) : null) : cardMetricNote(loaded)) : null;
  const notice = note ? (
    <Alert variant={loaded.mode === "fallback" ? "warning" : "default"} data-ontology-card-version={showCurrent ? "current" : loaded.mode}>
      <History />
      <AlertDescription className="flex flex-col items-start gap-1.5">
        <span>{note}</span>
        {loaded.mode === "card" && loaded.currentVersion !== null && (
          <Button size="sm" variant="secondary" data-ontology-card-version-toggle onClick={() => setShowCurrent(!showCurrent)}>
            {showCurrent ? t("查看卡片用的口径") : t("查看当前口径")}
          </Button>
        )}
      </AlertDescription>
    </Alert>
  ) : undefined;
  return (
    <MetricDrawer
      key={`${current}/${historic ? "card" : "current"}`}
      readOnly
      opened={{ name: current, def: found.def, reused: found.reused, published, changed: false }}
      ontologyRef={detail.data.layer === "core" ? "core" : detail.id}
      ontologyName={detail.name}
      def={def}
      core={core}
      people={people}
      onClose={onClose}
      onOpenMetric={(n) => {
        if (metricDefOf(loaded.currentDef, core, n)) setCurrent(n);
      }}
      footerStart={step}
      notice={notice}
    />
  );
}
