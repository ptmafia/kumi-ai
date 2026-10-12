// 写操作的预览（docs/superpowers/specs/2026-10-08-interactive-ui-design.md §3.7.2）：审批钩子在插入确认记录之前调用。
// 按集成动作最新的 preview 声明，用运行者的凭据跑 lookups（同一集成的读操作，各 5 秒，失败不阻塞、照常审计），
// 把这次要提交的参数映射成组件字段与影响面。预览只由参数与读操作结果生成，与实际发出去的一致。
import { type ChordContext } from "../agent-types.ts";
import { getTelemetryContext } from "@earendil-works/pi-agent-core";
import { audit, resource, type Context } from "../../store";
import { callIntegration } from "../../integrations/engine";
import { lookupInput, previewCard, PREVIEW_LOOKUP_TIMEOUT_MS, resolvePreview, type LookupOutcome } from "../../../shared/cards/preview.ts";
import type { PreviewSpec, PreviewView } from "../../../shared/cards/types.ts";
import { callAppTool } from "../apps/app-tools";
import type { AppInstallState, LoadedApp } from "../apps/installs";
import type { IntegrationConfig, Resource } from "../../../shared/types";

/** 预览的公共部分：按声明逐个跑查数（各 5 秒、失败不阻塞），再把参数与查数结果映射成组件字段与影响面 */
async function buildPreview(
  spec: PreviewSpec,
  schema: unknown,
  args: unknown,
  runLookup: (action: string, input: Record<string, unknown>) => Promise<LookupOutcome>,
  span: { name: string; attributes: Record<string, string> },
  context?: ChordContext,
): Promise<PreviewView> {
  const outcomes: Record<string, LookupOutcome> = {};
  const errors: string[] = [];
  for (const l of spec.lookups ?? []) {
    const run = () => runLookup(l.action, lookupInput(l.input, args) as Record<string, unknown>);
    const tel = context ? getTelemetryContext(context) : null;
    outcomes[l.id] = tel
      ? await tel.startSpan({ name: span.name, attributes: { ...span.attributes, action: l.action } }, async (sp) => {
          const o = await run();
          sp.setAttributes({ ok: o.ok });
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
    schema: schema as PreviewView["schema"],
    fields,
    warnings: previewCard({ component: spec.component, data }).warnings,
    ...(errors.length ? { lookupErrors: errors } : {}),
  };
}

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
  return buildPreview(
    spec,
    action.input,
    args,
    async (name, input) => {
      const target = r.data.actions.find((a) => a.name === name);
      if (!target || target.effect !== "read") return { ok: false, error: "not a read action" };
      try {
        const out = await callIntegration(ctx, r, name, input, { signal: AbortSignal.timeout(PREVIEW_LOOKUP_TIMEOUT_MS) });
        await audit(ctx, "integration.call", r.id, { action: name, status: out.status, preview: true });
        return out.ok ? { ok: true, value: out.data } : { ok: false, error: `HTTP ${out.status}` };
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : String(e) };
      }
    },
    { name: "kumi.preview.lookup", attributes: { integrationId } },
    context,
  );
}

/**
 * 应用写工具的预览（manifest v2，交互卡片 §5.3）：按应用最新的 manifest；查数调本应用的读工具（以运行者身份，callAppTool 签发只读令牌），
 * 审计 app.tool_call {preview:true}。
 */
export async function appToolPreview(ctx: Context, app: LoadedApp, install: AppInstallState, toolName: string, args: unknown, context?: ChordContext): Promise<PreviewView | undefined> {
  const tool = app.manifest.tools.find((t) => t.name === toolName);
  const spec = tool?.preview;
  if (!tool || !spec) return undefined;
  return buildPreview(
    spec,
    tool.parameters,
    args,
    async (name, input) => {
      const target = app.manifest.tools.find((t) => t.name === name);
      if (!target || target.effect !== "read") return { ok: false, error: "not a read tool" };
      try {
        const value = await callAppTool(ctx, app, install, name, input, AbortSignal.timeout(PREVIEW_LOOKUP_TIMEOUT_MS));
        await audit(ctx, "app.tool_call", app.ref, { tool: name, preview: true, ok: true });
        return { ok: true, value };
      } catch (e) {
        await audit(ctx, "app.tool_call", app.ref, { tool: name, preview: true, ok: false });
        return { ok: false, error: e instanceof Error ? e.message : String(e) };
      }
    },
    { name: "kumi.preview.lookup", attributes: { appRef: app.ref } },
    context,
  );
}
