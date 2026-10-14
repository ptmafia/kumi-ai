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
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { LONG_TIMEOUT_MS } from "@/lib/apiClient";
import { t } from "@/lib/i18n";
import { actionParams, configOf, inputTemplate, needsApproval, parseTestInput, testConfirmKind, type ActionParam } from "./model";
import { formFields, formFromInput, initialForm, inputFromForm, resultHeadline, type FormField, type FormValues } from "./testForm";

const LOCATION_LABEL: Record<ActionParam["location"], () => string> = { path: () => t("路径"), query: () => t("查询"), body: () => t("请求体") };

/** 「动作」页：每个动作的标题、name、方法与路径、读 / 写、需要确认、参数 */
/** 试调用选动作：名称一行，方法与路径放第二行（35 个动作时也不折行） */
export function actionOptions(actions: { name: string; title?: string; method: string; path: string; description?: string }[]) {
  return actions.map((a) => ({ value: a.name, label: a.title || a.name, description: `${a.method} ${a.path}`, keywords: [a.name, a.description].filter((x): x is string => !!x) }));
}

export function IntegrationActionList({ resource }: { resource: Resource }) {
  const actions = configOf(resource).actions ?? [];
  if (!actions.length) return <EmptyState compact title={t("还没有动作")} description={t("点「让 Kumi 完善」，让 Kumi 给这个集成加上需要的动作。")} />;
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
type Mode = "form" | "json";

/**
 * 「试调用」页：选动作、按参数定义填表单（K-11；复杂类型在表单里写 JSON，也可以整体切到「编辑 JSON」）、
 * 写操作先确认，结果先说成功 / 失败，原始响应在下面。
 * 以当前用户的身份与凭据调用（每个人凭据的集成用自己的账号）；查看者不能试调写操作（服务端同样拦）。
 */
export function IntegrationTestPanel({ resource, canWrite }: { resource: Resource; canWrite: boolean }) {
  const actions = configOf(resource).actions ?? [];
  const [name, setName] = useState(actions[0]?.name ?? "");
  const action: IntegrationAction | undefined = actions.find((a) => a.name === name);
  const [mode, setMode] = useState<Mode>("form");
  const [values, setValues] = useState<FormValues>(() => (action ? initialForm(action) : {}));
  /** 切到表单前 JSON 里的参数：表单里没有的键原样保留 */
  const [base, setBase] = useState<Record<string, unknown>>({});
  const [text, setText] = useState(() => (action ? inputTemplate(action) : "{}"));
  const [showErrors, setShowErrors] = useState(false);
  const [switchError, setSwitchError] = useState<string | null>(null);
  const [result, setResult] = useState<{ action: string; out: TestResult } | { action: string; error: string } | null>(null);
  const [running, setRunning] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const inFlight = useRef(false);

  if (!actions.length) return <EmptyState compact title={t("还没有动作")} description={t("加上动作后才能试调用。")} />;
  const fields = action ? formFields(action) : [];
  const parsed = parseTestInput(text);
  const fromForm = action ? inputFromForm(action, values, base) : ({ ok: true, value: {} } as const);
  const input = mode === "json" ? parsed : fromForm;
  const write = action?.effect === "write";
  // 需要确认的动作（approval ?? 写操作）一律先弹确认框，确认后带 confirm: true
  const confirmKind = testConfirmKind(action);
  const blocked = write && !canWrite ? t("只有所有者和编辑者可以试调用写操作。") : null;

  const call = async () => {
    if (!action || !input.ok || inFlight.current) return;
    inFlight.current = true;
    setRunning(true);
    try {
      const out = await post<TestResult>(
        `/integrations/${resource.id}/test`,
        { action: action.name, input: input.value, ...(confirmKind ? { confirm: true } : {}) },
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
  const start = () => {
    if (!input.ok) {
      setShowErrors(true);
      return;
    }
    if (confirmKind) setConfirming(true);
    else void call();
  };
  const switchTo = (next: Mode) => {
    if (!action || next === mode) return;
    setSwitchError(null);
    if (next === "json") {
      if (!fromForm.ok) {
        setShowErrors(true);
        setSwitchError(t("先改正表单里标红的项，再切到 JSON。"));
        return;
      }
      setText(JSON.stringify(fromForm.value, null, 2));
    } else {
      if (!parsed.ok) {
        setSwitchError(t("JSON 有错误，改正后才能切回表单。"));
        return;
      }
      setValues(formFromInput(action, parsed.value));
      setBase(parsed.value);
    }
    setShowErrors(false);
    setMode(next);
  };
  const errors = showErrors && !fromForm.ok ? fromForm.errors : {};

  return (
    <div className="flex flex-col gap-3">
      <p className="m-0 text-caption text-ink-3">
        {configOf(resource).credentialScope === "user"
          ? t("用你连接的账号直接调用一次，不经过 Kumi。")
          : t("用工作空间共用的账号直接调用一次，不经过 Kumi；写操作会改动这个账号里的真实数据。")}
      </p>
      <FormRow id="int-test-action" label={t("动作")}>
        {(a11y) => (
          <Pick
            {...a11y}
            label={t("动作")}
            value={name}
            onChange={(v) => {
              setName(v);
              const next = actions.find((a) => a.name === v);
              setValues(next ? initialForm(next) : {});
              setBase({});
              setText(next ? inputTemplate(next) : "{}");
              setShowErrors(false);
              setSwitchError(null);
              setResult(null);
            }}
            options={actionOptions(actions)}
          />
        )}
      </FormRow>
      <div className="flex items-center gap-2">
        <span className="text-ui font-medium text-ink">{t("参数")}</span>
        <Button variant="ghost" size="sm" className="ml-auto" onClick={() => switchTo(mode === "form" ? "json" : "form")}>
          {mode === "form" ? t("编辑 JSON") : t("用表单填写")}
        </Button>
      </div>
      {switchError && (
        <p role="alert" className="m-0 text-caption text-err-fg">
          {switchError}
        </p>
      )}
      {mode === "json" ? (
        <FormRow id="int-test-input" label={t("参数（JSON）")} error={parsed.ok ? null : parsed.error} help={t("已按必填参数预填。")}>
          {(a11y) => <Textarea {...a11y} rows={6} spellCheck={false} className="font-mono text-caption" value={text} onChange={(e) => setText(e.target.value)} />}
        </FormRow>
      ) : fields.length ? (
        <div className="flex flex-col gap-3">
          {fields.map((f) => (
            <ParamField key={f.name} field={f} value={values[f.name] ?? ""} error={errors[f.name]} onChange={(v) => setValues((o) => ({ ...o, [f.name]: v }))} />
          ))}
        </div>
      ) : (
        <p className="m-0 text-caption text-ink-3">{t("这个动作没有参数。")}</p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" disabled={(mode === "json" && !parsed.ok) || running || !!blocked} onClick={start}>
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
                <StatusPill tone={resultHeadline(result.out).tone}>{resultHeadline(result.out).text}</StatusPill>
                {result.out.truncated && <span className="text-caption text-warn-fg">{t("响应超过 256 KB，只显示了前面一部分。")}</span>}
              </div>
              <JsonView value={result.out.data} label={t("返回内容")} />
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

/** 表单里的一个参数：控件按类型选；标签是 description（没有时是参数名），参数名以等宽小字附在旁边 */
function ParamField({ field: f, value, error, onChange }: { field: FormField; value: string; error?: string; onChange: (v: string) => void }) {
  const id = `int-test-p-${f.name}`;
  const label = (
    <span className="inline-flex flex-wrap items-baseline gap-1.5">
      <span>
        {f.label}
        {f.required && (
          <span className="text-err-fg" title={t("必填")}>
            {" "}
            *
          </span>
        )}
      </span>
      {f.label !== f.name && <code className="font-mono text-micro font-normal text-ink-3">{f.name}</code>}
    </span>
  );
  const help = f.kind === "list" ? [f.help, t("每行一项")].filter(Boolean).join(" · ") : f.kind === "json" ? [f.help, t("填 JSON")].filter(Boolean).join(" · ") : f.help || undefined;
  const none = f.required ? [] : [{ value: "", label: t("（不填）") }];
  return (
    <FormRow id={id} label={label} help={help} error={error ?? null}>
      {(a11y) =>
        f.kind === "boolean" ? (
          <Pick {...a11y} label={f.label} value={value} onChange={(v) => onChange(v === "__none" ? "" : v)} options={[...none, { value: "true", label: t("是") }, { value: "false", label: t("否") }]} />
        ) : f.kind === "enum" ? (
          <Pick {...a11y} label={f.label} value={value} onChange={(v) => onChange(v === "__none" ? "" : v)} options={[...none, ...(f.options ?? []).map((o) => ({ value: o, label: o }))]} />
        ) : f.kind === "list" || f.kind === "json" ? (
          <Textarea {...a11y} rows={f.kind === "json" ? 4 : 3} spellCheck={false} className={f.kind === "json" ? "font-mono text-caption" : undefined} value={value} onChange={(e) => onChange(e.target.value)} />
        ) : (
          <Input {...a11y} inputMode={f.kind === "string" ? undefined : f.kind === "integer" ? "numeric" : "decimal"} value={value} onChange={(e) => onChange(e.target.value)} />
        )
      }
    </FormRow>
  );
}
