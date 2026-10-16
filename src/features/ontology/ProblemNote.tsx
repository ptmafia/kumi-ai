import type { ReactNode } from "react";
import { AlertTriangle, ArrowRight, RotateCw, Settings2, Sparkles } from "lucide-react";
import { openSettings } from "./settingsModel";
import { go } from "@/app/useRoute";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { buildIntegration } from "@/features/connections/integrations/api";
import { openKumiBuild } from "@/features/home/openKumi";
import type { OntologyDef } from "../../../shared/ontology/types.ts";
import { buildPrefill, mcpPrefill, nextLabel, type LiveNext, type Problem } from "./metricsModel";
import { addActionsPrefill } from "./model";
import { currentHash } from "@/features/conversation/inAppLink";
import { t } from "@/lib/i18n";

/** 下一步：缺集成 → 交给 Kumi 接入（预填平台与标准读动作）；集成已有但少标准读动作 → Kumi 给这个集成补上（不另建）；没连接 / 凭据失效 → 去连接；动作有问题 → 去检查集成；缺设置 → 去填写（打开本体设置并定位到这一项）；临时错误 → 重试 */
export function NextButton({ next, def, core, onRetry, back }: { next: LiveNext; def: OntologyDef | null; core: OntologyDef | null; onRetry?: () => void; /** 去集成页后回到哪里（缺省是当前页面）：抽屉里给「回到本体」 */ back?: string }) {
  switch (next.kind) {
    case "build_integration":
      return (
        <Button size="sm" variant="secondary" data-ontology-next="build_integration" onClick={() => buildIntegration(buildPrefill(next, def, core))}>
          <Sparkles />
          {nextLabel(next)}
        </Button>
      );
    case "build_mcp":
      // 走 MCP 的平台（Ptengine）：交给 Kumi 接入平台官方的 MCP 服务（所有者登录授权一次）
      return (
        <Button size="sm" variant="secondary" data-ontology-next="build_mcp" onClick={() => openKumiBuild("mcp", { prefill: mcpPrefill(next) })}>
          <Sparkles />
          {nextLabel(next)}
        </Button>
      );
    case "add_actions":
      return (
        <Button size="sm" variant="secondary" data-ontology-next="add_actions" onClick={() => buildIntegration(addActionsPrefill(next))}>
          <Sparkles />
          {nextLabel(next)}
        </Button>
      );
    case "connect":
    case "fix_integration":
      return (
        <Button
          size="sm"
          variant="secondary"
          data-ontology-next={next.kind}
          onClick={() =>
            go({
              name: "connections",
              // MCP 连接（Ptengine 这类走 MCP 的来源）去 MCP 页签
              tab: next.integrationId.startsWith("mcp_") ? "mcp" : "integrations",
              id: next.integrationId,
              ...((back ?? currentHash()).startsWith("#/") ? { back: back ?? currentHash() } : {}),
            })
          }
        >
          <ArrowRight />
          {nextLabel(next)}
        </Button>
      );
    case "settings":
      return (
        <Button size="sm" variant="secondary" data-ontology-next="settings" data-ontology-next-setting={next.setting} onClick={() => openSettings(next.setting)}>
          <Settings2 />
          {nextLabel(next)}
        </Button>
      );
    case "retry":
      return onRetry ? (
        <Button size="sm" variant="ghost" data-ontology-next="retry" onClick={onRetry}>
          <RotateCw />
          {nextLabel(next)}
        </Button>
      ) : null;
    default:
      return null;
  }
}

/** 一组问题（原因 + 下一步按钮）；tone=error 时整次失败，warn 时只是部分来源出错 */
export function ProblemNote({
  problems,
  tone = "warn",
  def,
  core,
  onRetry,
  extra,
}: {
  problems: Problem[];
  tone?: "error" | "warn";
  def: OntologyDef | null;
  core: OntologyDef | null;
  onRetry?: () => void;
  extra?: ReactNode;
}) {
  if (!problems.length) return null;
  return (
    <Alert variant={tone === "error" ? "destructive" : "warning"} data-ontology-problem={tone}>
      <AlertTriangle />
      <AlertDescription className="flex flex-col gap-2">
        {problems.map((p, i) => (
          <div key={i} className="flex flex-col items-start gap-1.5">
            <span>{p.message}</span>
            {p.next && <NextButton next={p.next} def={def} core={core} onRetry={onRetry} />}
          </div>
        ))}
        {/* 没有更具体的下一步（多半是服务出错）时也给「重试」（门槛 M01） */}
        {onRetry && !problems.some((p) => p.next) && (
          <Button variant="secondary" size="sm" className="self-start" onClick={onRetry}>
            {t("重试")}
          </Button>
        )}
        {extra}
      </AlertDescription>
    </Alert>
  );
}
