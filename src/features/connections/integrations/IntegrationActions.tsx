import { useRef, useState } from "react";
import { post } from "@/api";
import type { IntegrationAction, Resource } from "../../../../shared/types";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { EmptyState } from "@/components/EmptyState";
import { Pick } from "@/components/Field";
import { FormRow } from "@/components/FormRow";
import { JsonView } from "@/components/JsonView";
import { StatusPill } from "@/components/StatusPill";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { LONG_TIMEOUT_MS } from "@/lib/apiClient";
import { t } from "@/lib/i18n";
import { actionParams, configOf, inputTemplate, needsApproval, parseTestInput, testConfirmKind, type ActionParam } from "./model";

const LOCATION_LABEL: Record<ActionParam["location"], () => string> = { path: () => t("路径"), query: () => t("查询"), body: () => t("请求体") };

/** 「动作」页：每个动作的标题、name、方法与路径、读 / 写、需要确认、参数 */
export function IntegrationActionList({ resource }: { resource: Resource }) {
  const actions = configOf(resource).actions ?? [];
  if (!actions.length) return <EmptyState compact title={t("还没有动作")} description={t("让集成构建助手接着完善这个集成，加上需要的动作。")} />;
  return (
    <ul className="m-0 flex list-none flex-col gap-3 p-0" aria-label={t("动作")}>
      {actions.map((a) => {
        const params = actionParams(a);
        return (
          <li key={a.name} className="rounded-lg border border-border-soft bg-surface p-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-ui font-semibold text-ink">{a.title || a.name}</span>
              <code className="font-mono text-caption text-ink-3">{a.name}</code>
              <span className="ml-auto" />
              <StatusPill tone={a.effect === "write" ? "warn" : "neutral"} icon={null}>
                {a.effect === "write" ? t("写") : t("读")}
              </StatusPill>
              {needsApproval(a) && <StatusPill tone="warn">{t("需要确认")}</StatusPill>}
            </div>
            <p className="m-0 mt-1 truncate font-mono text-caption text-ink-2" title={`${a.method} ${a.path}`}>
              <span className="font-semibold">{a.method}</span> {a.path}
            </p>
            {a.description && <p className="m-0 mt-1 text-caption text-ink-3">{a.description}</p>}
            {params.length > 0 ? (
              <table className="mt-2 w-full table-fixed border-collapse text-caption">
                <thead>
                  <tr className="text-left text-ink-3">
                    <th className="w-[30%] py-1 pr-2 font-normal">{t("参数")}</th>
                    <th className="w-[18%] py-1 pr-2 font-normal">{t("类型")}</th>
                    <th className="w-[14%] py-1 pr-2 font-normal">{t("位置")}</th>
                    <th className="py-1 font-normal">{t("说明")}</th>
                  </tr>
                </thead>
                <tbody>
                  {params.map((p) => (
                    <tr key={p.name} className="border-t border-divider align-top">
                      <td className="py-1 pr-2 font-mono break-all text-ink">
                        {p.name}
                        {p.required && <span className="text-err-fg" title={t("必填")}> *</span>}
                      </td>
                      <td className="py-1 pr-2 font-mono break-all text-ink-3">{p.type}</td>
                      <td className="py-1 pr-2 whitespace-nowrap text-ink-3">{LOCATION_LABEL[p.location]()}</td>
                      <td className="py-1 text-ink-3">{p.description}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p className="m-0 mt-2 text-caption text-ink-3">{t("没有参数")}</p>
            )}
          </li>
        );
      })}
    </ul>
  );
}

type TestResult = { ok: boolean; status: number; data: unknown; truncated: boolean };

/**
 * 「试调用」页：选动作、填参数 JSON（换动作时预填必填参数）、写操作先确认，显示状态与结果。
 * 以当前用户的身份与凭据调用（每个人凭据的集成用自己的账号）；查看者不能试调写操作（服务端同样拦）。
 */
export function IntegrationTestPanel({ resource, canWrite }: { resource: Resource; canWrite: boolean }) {
  const actions = configOf(resource).actions ?? [];
  const [name, setName] = useState(actions[0]?.name ?? "");
  const action: IntegrationAction | undefined = actions.find((a) => a.name === name);
  const [text, setText] = useState(() => (action ? inputTemplate(action) : "{}"));
  const [result, setResult] = useState<{ action: string; out: TestResult } | { action: string; error: string } | null>(null);
  const [running, setRunning] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const inFlight = useRef(false);
  const parsed = parseTestInput(text);

  if (!actions.length) return <EmptyState compact title={t("还没有动作")} description={t("加上动作后才能试调用。")} />;
  const write = action?.effect === "write";
  // 需要确认的动作（approval ?? 写操作）一律先弹确认框，确认后带 confirm: true
  const confirmKind = testConfirmKind(action);
  const blocked = write && !canWrite ? t("查看者不能试调用写操作。") : null;

  const call = async () => {
    if (!action || !parsed.ok || inFlight.current) return;
    inFlight.current = true;
    setRunning(true);
    try {
      const out = await post<TestResult>(
        `/integrations/${resource.id}/test`,
        { action: action.name, input: parsed.value, ...(confirmKind ? { confirm: true } : {}) },
        { timeoutMs: LONG_TIMEOUT_MS },
      );
      setResult({ action: action.name, out });
    } catch (e) {
      setResult({ action: action.name, error: (e as Error).message });
    } finally {
      inFlight.current = false;
      setRunning(false);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <p className="m-0 text-caption text-ink-3">{t("以你的身份和凭据调用一次，不经过 Agent。")}</p>
      <FormRow id="int-test-action" label={t("动作")}>
        {(a11y) => (
          <Pick
            {...a11y}
            label={t("动作")}
            value={name}
            onChange={(v) => {
              setName(v);
              const next = actions.find((a) => a.name === v);
              setText(next ? inputTemplate(next) : "{}");
              setResult(null);
            }}
            options={actions.map((a) => ({ value: a.name, label: `${a.title || a.name} · ${a.method} ${a.path}` }))}
          />
        )}
      </FormRow>
      <FormRow id="int-test-input" label={t("参数（JSON）")} error={parsed.ok ? null : parsed.error} help={t("已按必填参数预填。")}>
        {(a11y) => <Textarea {...a11y} rows={6} spellCheck={false} className="font-mono text-caption" value={text} onChange={(e) => setText(e.target.value)} />}
      </FormRow>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" disabled={!parsed.ok || running || !!blocked} onClick={() => (confirmKind ? setConfirming(true) : void call())}>
          {running && <Spinner label={t("调用中…")} className="size-3.5" />}
          {write ? t("调用（写操作）") : t("调用")}
        </Button>
        {blocked && <span className="text-caption text-ink-3">{blocked}</span>}
      </div>
      {result && result.action === name && (
        <div className="flex flex-col gap-2" aria-live="polite">
          {"error" in result ? (
            <p role="alert" className="m-0 rounded-md bg-err-surface px-3 py-2 text-ui text-err-fg">
              {t("调用失败：{error}", { error: result.error })}
            </p>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <StatusPill tone={result.out.ok ? "ok" : "err"}>{t("状态 {status}", { status: result.out.status })}</StatusPill>
                {result.out.truncated && <span className="text-caption text-warn-fg">{t("响应超过 256 KB，只显示了前面一部分。")}</span>}
              </div>
              <JsonView value={result.out.data} label={t("结果")} />
            </>
          )}
        </div>
      )}
      <ConfirmDialog
        open={confirming}
        onClose={() => setConfirming(false)}
        tone="primary"
        title={confirmKind === "write" ? t("调用写操作「{action}」？", { action: action?.title || name }) : t("调用「{action}」？", { action: action?.title || name })}
        description={confirmKind === "write" ? t("这会修改「{name}」里的真实数据。", { name: resource.name }) : t("这个动作每次调用前都要确认。")}
        confirmLabel={t("调用")}
        onConfirm={async () => {
          // 确认框先关，结果显示在下面
          void call();
        }}
      />
    </div>
  );
}
