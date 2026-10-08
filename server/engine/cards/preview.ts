// 写操作的预览（docs/superpowers/specs/2026-10-08-interactive-ui-design.md §3.7.2）：审批钩子在插入确认记录之前调用。
// 按集成动作最新的 preview 声明，用运行者的凭据跑 lookups（同一集成的读操作，各 5 秒，失败不阻塞、照常审计），
// 把这次要提交的参数映射成组件字段与影响面。预览只由参数与读操作结果生成，与实际发出去的一致。
import { getTelemetryContext, type Context as ChordContext } from "@earendil-works/pi-agent-core";
import { audit, resource, type Context } from "../../store";
import { callIntegration } from "../../integrations/engine";
import { lookupInput, previewCard, PREVIEW_LOOKUP_TIMEOUT_MS, resolvePreview, type LookupOutcome } from "../../../shared/cards/preview.ts";
import type { PreviewView } from "../../../shared/cards/types.ts";
import type { IntegrationConfig, Resource } from "../../../shared/types";

export async function integrationPreview(
  ctx: Context,
  integrationId: string,
  actionName: string,
  args: unknown,
  context?: ChordContext,
): Promise<PreviewView | undefined> {
  let r: Resource<IntegrationConfig>;
  try {
    r = (await resource(ctx, integrationId, "integration")) as Resource<IntegrationConfig>;
  } catch {
    return undefined;
  }
  const action = r.data.actions?.find((a) => a.name === actionName);
  const spec = action?.preview;
  if (!action || !spec) return undefined;
  const outcomes: Record<string, LookupOutcome> = {};
  const errors: string[] = [];
  for (const l of spec.lookups ?? []) {
    const run = async (): Promise<LookupOutcome> => {
      const target = r.data.actions.find((a) => a.name === l.action);
      if (!target || target.effect !== "read") return { ok: false, error: "not a read action" };
      try {
        const out = await callIntegration(ctx, r, l.action, lookupInput(l.input, args), { signal: AbortSignal.timeout(PREVIEW_LOOKUP_TIMEOUT_MS) });
        await audit(ctx, "integration.call", r.id, { action: l.action, status: out.status, preview: true });
        return out.ok ? { ok: true, value: out.data } : { ok: false, error: `HTTP ${out.status}` };
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : String(e) };
      }
    };
    const tel = context ? getTelemetryContext(context) : null;
    outcomes[l.id] = tel
      ? await tel.startSpan({ name: "kumi.preview.lookup", attributes: { integrationId, action: l.action } }, async (span) => {
          const o = await run();
          span.setAttributes({ ok: o.ok });
          return o;
        })
      : await run();
    if (!outcomes[l.id].ok) errors.push(`${l.id}: ${outcomes[l.id].error ?? ""}`.slice(0, 300));
  }
  const { data, impact, fields } = resolvePreview(spec, args, outcomes);
  return {
    component: spec.component,
    data,
    impact,
    editable: spec.editable ?? [],
    schema: action.input,
    fields,
    warnings: previewCard({ component: spec.component, data }).warnings,
    ...(errors.length ? { lookupErrors: errors } : {}),
  };
}
