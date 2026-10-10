import { useEffect, useState } from "react";
import { ListTree } from "lucide-react";
import { Drawer } from "@/components/Drawer";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { api } from "@/api";
import { t } from "@/lib/i18n";
import { isMetricReuse, metricKey, type MetricDef, type OntologyDef } from "../../../shared/ontology/types.ts";
import { loadOntology } from "./api";
import { MetricDrawer } from "./MetricDrawer";
import { metricDefOf } from "./metricsModel";
import { LoadFailed } from "./parts";
import type { OntologyDetail, Person } from "./types";

type Loaded = { detail: OntologyDetail; def: OntologyDef; core: OntologyDef | null; people: Person[] };

/**
 * 会话卡片「来源：」点开的指标口径（计划 M1-11）：只读的 MetricDrawer，按本体当前已发布的定义显示口径与版本历史，不试算。
 * 底部「查看步骤」滚到会话里算出这个数的那一步。
 */
export function SourceMetricDrawer({ ontology, name, onClose, onOpenStep }: { ontology: string; name: string; onClose: () => void; onOpenStep?: () => void }) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [error, setError] = useState("");
  const [current, setCurrent] = useState(name);
  const load = () => {
    setError("");
    setLoaded(null);
    (async () => {
      const detail = await loadOntology(ontology);
      const def = detail.data.published ?? detail.data.draft;
      const core = detail.data.layer === "core" ? null : await loadOntology("core").then((c) => c.data.published, () => null);
      const people = await api<Person[]>("/workspace/people").catch(() => [] as Person[]);
      setLoaded({ detail, def, core, people });
    })().catch((e) => setError((e as Error).message));
  };
  useEffect(load, [ontology]);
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

  const found = loaded ? metricDefOf(loaded.def, loaded.core, current) : null;
  if (!loaded || !found)
    return (
      <Drawer open onClose={onClose} width={720} title={t("指标")} footerStart={step} footer={close}>
        {error ? <LoadFailed message={error} onRetry={load} /> : !loaded ? <Spinner label={t("加载中…")} /> : <p className="m-0 text-ui text-ink-3">{t("本体里已经没有这个指标。")}</p>}
      </Drawer>
    );
  const { detail, def, core, people } = loaded;
  const p = detail.data.published?.metrics.find((m) => metricKey(m) === current);
  const published = !p ? null : isMetricReuse(p) ? ((core?.metrics.find((m) => !isMetricReuse(m) && m.name === current) as MetricDef | undefined) ?? null) : p;
  return (
    <MetricDrawer
      key={current}
      readOnly
      opened={{ name: current, def: found.def, reused: found.reused, published, changed: false }}
      ontologyRef={detail.data.layer === "core" ? "core" : detail.id}
      ontologyName={detail.name}
      def={def}
      core={core}
      people={people}
      onClose={onClose}
      onOpenMetric={(n) => {
        if (metricDefOf(def, core, n)) setCurrent(n);
      }}
      footerStart={step}
    />
  );
}
