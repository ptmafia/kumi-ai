import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import { KeyRound, Send } from "lucide-react";
import type { FormRecord, TestSubmitResult } from "../../../../shared/forms/api.ts";
import { allQuestions, hasOptions, tx, type FormDef, type Question } from "../../../../shared/forms/form.ts";
import { CopyButton } from "@/components/CopyButton";
import { StatusPill } from "@/components/StatusPill";
import { useConfirm } from "@/components/useConfirm";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { t } from "@/lib/i18n";
import { resetSubmitKey, testSubmit } from "../api";
import { typeLabel } from "../model";
import { apiExample } from "./snippets";
import { CodeBlock, CopyField, Hint, Section } from "./ui";

const label = (def: FormDef, s: Parameters<typeof tx>[0]) => tx(s, def.defaultLocale, def.defaultLocale);

/** 一道题能填什么值（选择题的选项值、矩阵行与列、数值范围） */
function valuesOf(def: FormDef, q: Question): string {
  if (hasOptions(q)) return q.options.map((o) => `${o.value} (${label(def, o.label) || o.value})`).join(", ");
  switch (q.type) {
    case "nps":
      return "0–10";
    case "rating":
      return `1–${q.max}`;
    case "scale":
      return `${q.min}–${q.max}`;
    case "number":
      return q.min != null || q.max != null ? `${q.min ?? "…"}–${q.max ?? "…"}` : t("数字");
    case "matrix":
      return t("对象：行值 → 列值；行 {rows}；列 {cols}", { rows: q.rows.map((r) => r.value).join(" / ") || "—", cols: q.columns.map((c) => c.value).join(" / ") });
    case "date":
      return "YYYY-MM-DD";
    case "consent":
      return "true";
    case "email":
      return "name@example.com";
    default:
      return t("文字");
  }
}

/** 返回码（契约 shared/forms/api.ts PublicErrorCode） */
const CODES: Array<[string, ReactNode]> = [
  ["200", <>{t("收下了，返回")} <code>{'{ "responseId": "r_…" }'}</code></>],
  ["400", <><code>invalid_answers</code>{t("：有题没填或格式不对，details.fields 写着哪个字段名、什么原因；")}<code>invalid_body</code>{t("：请求体不是 JSON 对象")}</>],
  ["401", <><code>bad_submit_key</code>{t("：服务器调用没带提交密钥或密钥不对")}</>],
  ["403", <><code>origin_not_allowed</code>{t("：浏览器里的请求来自不在「允许的来源域名」里的网站")}</>],
  ["404", <><code>form_not_found</code>{t("：表单没发布、已删除或链接失效")}</>],
  ["409", <><code>form_paused</code> / <code>form_closed</code> / <code>form_full</code>{t("：已暂停 / 已过截止时间 / 答卷已收满；")}<code>already_submitted</code>{t("：这份答卷已经完成，不能再改")}</>],
  ["413", <><code>body_too_large</code>{t("：请求体超过 256 KB")}</>],
  ["429", <><code>rate_limited</code>{t("：提交太频繁，一分钟后再试")}</>],
];

/** 提交接口（静态稿 04「提交接口」，照 survey-form Connect.tsx）：地址、密钥、字段对照、调用示例、返回码、发送测试答卷 */
export function SubmitApiSection({ record, def, canEdit, onRecord }: { record: FormRecord; def: FormDef; canEdit: boolean; onRecord: (r: FormRecord) => void }) {
  const [key, setKey] = useState<string | null>(null);
  const [test, setTest] = useState<(TestSubmitResult & { at: number }) | null>(null);
  const [testing, setTesting] = useState(false);
  const [confirmEl, ask] = useConfirm();
  const generate = () =>
    ask({
      title: record.hasSubmitKey ? t("换一个提交密钥？") : t("生成提交密钥？"),
      description: record.hasSubmitKey ? t("旧密钥立即失效，用旧密钥的接口调用会被拒绝。新密钥只显示这一次，请马上复制保存。") : t("新密钥只显示这一次，请马上复制保存。"),
      confirmLabel: record.hasSubmitKey ? t("换新密钥") : t("生成密钥"),
      tone: "primary",
      onConfirm: async () => {
        setKey((await resetSubmitKey(record.id)).key);
        onRecord({ ...record, hasSubmitKey: true });
      },
    });
  const runTest = async () => {
    setTesting(true);
    try {
      setTest({ ...(await testSubmit(record.id)), at: Date.now() });
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setTesting(false);
    }
  };
  const qs = allQuestions(def);
  return (
    <Section
      title={t("提交接口")}
      description={t("从你自己的页面、App 或服务器提交答卷，和填写页的答卷一起统计。")}
      actions={
        canEdit &&
        record.links && (
          <Button variant="secondary" size="sm" onClick={generate}>
            <KeyRound />
            {record.hasSubmitKey ? t("换新密钥") : t("生成密钥")}
          </Button>
        )
      }
    >
      {record.links ? (
        <>
          <CopyField value={record.links.submitApi} label={t("提交接口地址")} />
          {key ? (
            <div className="flex min-w-0 flex-col gap-1 rounded-md border border-warn-border bg-warn-surface px-3 py-2">
              <p className="m-0 text-caption text-warn-fg">{t("新密钥只显示这一次，关掉页面后就看不到了：")}</p>
              <div className="flex min-w-0 items-center gap-2">
                <code className="min-w-0 flex-1 truncate font-mono text-caption text-ink">{key}</code>
                <CopyButton text={key} />
              </div>
            </div>
          ) : (
            <Hint>{record.hasSubmitKey ? t("已经生成过密钥（不再显示）。忘了就换一个新的。") : t("服务器调用（不带 Origin 的请求）要在请求头 x-submit-key 里带上密钥；还没有密钥时先生成一个。")}</Hint>
          )}
          <Hint>{t("提交密钥只用来认出接口调用，不是访问控制：能看到填写页的人都能提交答卷，防滥用靠限流和收集规则。浏览器里的请求按「允许的来源域名」放行，不用密钥。")}</Hint>
          <div className="flex min-w-0 flex-col gap-1.5">
            <p className="m-0 text-caption font-medium text-ink-2">{t("字段")}</p>
            <div className="min-w-0 overflow-x-auto rounded-md border border-border-soft" data-api-fields>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t("题目")}</TableHead>
                    <TableHead>{t("字段名")}</TableHead>
                    <TableHead>{t("题型")}</TableHead>
                    <TableHead>{t("必答")}</TableHead>
                    <TableHead>{t("可以填的值")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {qs.map(({ q, stepIndex }) => (
                    <TableRow key={q.id}>
                      <TableCell className="min-w-[12rem] whitespace-normal">
                        <span className="text-ink-3">{t("第 {n} 步", { n: stepIndex + 1 })} · </span>
                        {label(def, q.title) || q.key}
                      </TableCell>
                      <TableCell>
                        <code className="font-mono text-caption">{q.key}</code>
                      </TableCell>
                      <TableCell className="whitespace-nowrap">{typeLabel(q.type)}</TableCell>
                      <TableCell className="whitespace-nowrap">{q.required ? t("是") : t("否")}</TableCell>
                      <TableCell className="min-w-[14rem] text-caption whitespace-normal text-ink-2">{valuesOf(def, q)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
            <Hint>{t("另有可选字段：responseId（分步提交时每次带同一个，后一次覆盖前一次）、complete（false = 还没填完）、stepIndex（走完了几步）、locale、durationMs、meta（页面地址、来源等字符串）。选择题填选项值，和语言无关，各语言的答卷合并统计。")}</Hint>
          </div>
          <CodeBlock code={apiExample(record.links.submitApi, def)} label={t("调用示例")} />
          <div className="flex min-w-0 flex-col gap-1.5">
            <p className="m-0 text-caption font-medium text-ink-2">{t("返回")}</p>
            <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-caption" data-api-codes>
              {CODES.map(([code, text]) => (
                <div key={code} className="contents">
                  <dt className="font-mono text-ink-3">{code}</dt>
                  <dd className="m-0 break-words text-ink-2">{text}</dd>
                </div>
              ))}
            </dl>
          </div>
          {canEdit && (
            <div className="flex min-w-0 flex-wrap items-center gap-2 border-t border-divider pt-3" data-api-test>
              <Button variant="secondary" size="sm" disabled={testing} onClick={() => void runTest()}>
                {testing ? <Spinner className="size-3.5" /> : <Send />}
                {t("发送测试答卷")}
              </Button>
              {test ? (
                <>
                  <StatusPill tone={test.status < 300 ? "ok" : "err"}>
                    {test.status} {test.code ?? "OK"} · {test.ms} ms
                  </StatusPill>
                  <span className="min-w-0 text-caption text-ink-2" data-api-test-result>
                    {test.message ?? t("用示例答案按线上版本走了一遍提交检查，能收下。测试答卷不保存、不计入分析。")}
                  </span>
                </>
              ) : (
                <span className="text-caption text-ink-3">{t("用示例答案按线上版本检查一遍能不能提交（暂停、截止、收满、答案校验），不保存、不计入分析。")}</span>
              )}
            </div>
          )}
        </>
      ) : (
        <Hint>{t("第一次发布后，这里给出提交接口的地址和调用示例。")}</Hint>
      )}
      {confirmEl}
    </Section>
  );
}
