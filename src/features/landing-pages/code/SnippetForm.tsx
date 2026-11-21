import { useEffect, useRef } from "react";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { t } from "@/lib/i18n";
import { positionLabel, type CodePosition, type CodeSnippet, type SnippetIssue } from "./model";

const POSITIONS: CodePosition[] = ["head", "bodyStart", "bodyEnd"];

export const issueText = (i: SnippetIssue): string =>
  i === "gtm_invalid"
    ? t("容器 ID 要以 GTM- 开头，后面是大写字母和数字（例如 GTM-5XK2LM）")
    : i === "code_required"
      ? t("请输入要注入的代码")
      : t("这段代码放在 head 里会把 head 提前结束（head 里只能放 script、style、meta、link 这类标签）。换到 body 开头或结尾，或删掉不能放在 head 里的部分");

/**
 * 一条代码标签的编辑表单（文件夹对话框与编辑器「代码」分区共用）。没有自己的保存按钮：外面的「保存」先校验、再落库，成功才回列表。
 * 校验时机是提交（打字期间不报错）：errorNonce 每次提交 +1，有毛病时把光标送到出问题的那一格。
 */
export function SnippetForm({ value, onChange, issue, errorNonce, readOnly }: { value: CodeSnippet; onChange: (patch: Partial<CodeSnippet>) => void; issue: SnippetIssue | null; errorNonce: number; readOnly: boolean }) {
  const idRef = useRef(value.id);
  idRef.current = value.id;
  const typeRef = useRef(value.type);
  typeRef.current = value.type;
  useEffect(() => {
    if (!errorNonce) return;
    document.getElementById(typeRef.current === "gtm" ? `code-gtm-${idRef.current}` : `code-body-${idRef.current}`)?.focus();
  }, [errorNonce]);
  const err = errorNonce > 0 ? issue : null;
  return (
    <div className="flex flex-col gap-4" data-code-form={value.type}>
      <Field>
        <FieldLabel htmlFor={`code-name-${value.id}`}>{t("名称")}</FieldLabel>
        <Input id={`code-name-${value.id}`} className="max-w-[320px]" value={value.name} maxLength={80} placeholder={value.type === "gtm" ? t("例如：全站 GTM") : t("例如：Meta 像素")} disabled={readOnly} onChange={(e) => onChange({ name: e.target.value })} data-code-name />
      </Field>
      {value.type === "gtm" ? (
        <Field>
          <FieldLabel htmlFor={`code-gtm-${value.id}`}>{t("GTM 容器 ID")}</FieldLabel>
          <Input
            id={`code-gtm-${value.id}`}
            className="max-w-[320px] font-mono"
            value={value.containerId ?? ""}
            placeholder="GTM-XXXXXXX"
            autoComplete="off"
            spellCheck={false}
            aria-invalid={err === "gtm_invalid" || undefined}
            aria-describedby={`code-gtm-help-${value.id}`}
            disabled={readOnly}
            // 容器 ID 只有大写字母、数字与连字符：打的时候直接转大写、去掉空白
            onChange={(e) => onChange({ containerId: e.target.value.toUpperCase().replace(/\s+/g, "") })}
            data-code-gtm
          />
          {err === "gtm_invalid" ? (
            <FieldError>{issueText(err)}</FieldError>
          ) : (
            <FieldDescription id={`code-gtm-help-${value.id}`}>{t("只填容器 ID，官方代码（head 里的脚本与 body 开头的 noscript）由系统生成。")}</FieldDescription>
          )}
        </Field>
      ) : (
        <>
          <Field>
            <FieldLabel htmlFor={`code-pos-${value.id}`}>{t("注入位置")}</FieldLabel>
            <Select value={value.position ?? "head"} disabled={readOnly} onValueChange={(v) => onChange({ position: v as CodePosition })}>
              <SelectTrigger id={`code-pos-${value.id}`} className="max-w-[200px]" data-code-position>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {POSITIONS.map((p) => (
                  <SelectItem key={p} value={p}>
                    {positionLabel(p)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field>
            <FieldLabel htmlFor={`code-body-${value.id}`}>{t("代码")}</FieldLabel>
            <Textarea
              id={`code-body-${value.id}`}
              className="min-h-[200px] resize-y font-mono text-micro"
              value={value.code ?? ""}
              placeholder="<script>…</script>"
              spellCheck={false}
              aria-invalid={!!err || undefined}
              disabled={readOnly}
              onChange={(e) => onChange({ code: e.target.value })}
              data-code-body
            />
            {err ? <FieldError>{issueText(err)}</FieldError> : <FieldDescription>{t("原样注入到页面里。只在发布的页面里运行，编辑器和预览里不执行。")}</FieldDescription>}
          </Field>
        </>
      )}
    </div>
  );
}
