import { useMemo, useState } from "react";
import { AlertTriangle } from "lucide-react";
import { toast } from "sonner";
import { Drawer } from "@/components/Drawer";
import { SchemaForm, focusFirstError, validateFormValues, type FormValues } from "@/components/SchemaForm";
import { useDiscardGuard } from "@/components/useDiscardGuard";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { formSchemaOf, formValuesOf, rowFromForm, type GridRow } from "@/features/assets/tableModel";
import { t } from "@/lib/i18n";
import { createObject, patchObject } from "./api";
import { editableColumns, writeErrorOf, type BrowseType } from "./objectsModel";
import { UserText } from "./parts";
import { msg } from "../../../shared/i18n/index.ts";
import type { ObjectRow, Person } from "./types";

/**
 * 新建 / 编辑一个团队维护的对象（计划 M1-10）：按属性类型生成表单（复用数据表的 SchemaForm 映射），主键在编辑时不能改。
 * 服务端按验证规则检查：字段不合法、唯一重复落到那一格；违反「拒绝」级验证规则、状态流转写在表单上方；「提醒」级的保存后提示。
 * 编辑带 expectedVersion：别人刚改过时提示刷新，不会盖掉别人的修改。
 */
export function ObjectForm({
  bt,
  people,
  row,
  scenario,
  onClose,
  onSaved,
}: {
  bt: BrowseType;
  people: Person[];
  row: ObjectRow | null;
  scenario: string | null;
  onClose: () => void;
  onSaved: (o: ObjectRow) => void;
}) {
  const mode = row ? "edit" : "insert";
  const columns = useMemo(() => editableColumns(bt.type, bt.extension, mode), [bt, mode]);
  const schema = useMemo(() => formSchemaOf(columns, people, null, mode), [columns, people, mode]);
  const initial = useMemo(() => formValuesOf(columns, row as Partial<GridRow> | null), [columns, row]);
  const [values, setValues] = useState<FormValues>(initial);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState("");
  const [busy, setBusy] = useState(false);
  const dirty = JSON.stringify(values) !== JSON.stringify(initial);
  const guard = useDiscardGuard({ active: dirty, onDiscard: onClose });
  const formId = `onto-object-form-${bt.name}`;

  const save = async () => {
    const local = validateFormValues(schema, values);
    const { row: body, errors: jsonErrors } = rowFromForm(columns, values, row as Partial<GridRow> | null);
    const all: Record<string, string> = {
      ...Object.fromEntries(Object.entries(local).map(([k, e]) => [k, t(e.message, e.params)])),
      ...jsonErrors,
    };
    if (Object.keys(all).length) {
      setErrors(all);
      focusFirstError(document.getElementById(formId), schema, all);
      return;
    }
    setBusy(true);
    setFormError("");
    try {
      const r = row ? await patchObject(bt.name, row._oid, body, row._version, scenario) : await createObject(bt.name, body, scenario);
      guard.release();
      // 一次保存只弹一条：有提醒时用提醒样式，把提醒写在说明里（不再连着弹好几条）
      if (r.warnings.length)
        toast.warning(row ? t("已保存，有 {n} 条提醒", { n: r.warnings.length }) : t("已新建，有 {n} 条提醒", { n: r.warnings.length }), {
          description: (
            <>
              {r.warnings.map((w, i) => (
                <div key={i}>{t(w.message, w.params)}</div>
              ))}
            </>
          ),
        });
      else toast.success(row ? t("已保存") : t("已新建"));
      onSaved(r.object);
    } catch (e) {
      const err = writeErrorOf(e as never);
      if (err.field && schema.properties[err.field] && !err.form) {
        setErrors({ [err.field]: err.message });
        focusFirstError(document.getElementById(formId), schema, {
          [err.field]: err.message,
        });
      } else setFormError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Drawer
        open
        onClose={guard.requestClose}
        busy={busy}
        width={560}
        eyebrow={<span data-user-content>{bt.title}</span>}
        title={row ? t("编辑对象") : <UserText source={msg("新建{type}")} params={{ type: bt.title }} />}
        description={row ? t("主键不能改；保存时按验证规则检查。") : t("带 * 的必填；保存时按验证规则检查，例如结束日期不能早于开始日期。")}
        footer={
          <>
            <Button variant="secondary" disabled={busy} onClick={guard.requestClose}>
              {t("取消")}
            </Button>
            <Button type="submit" form={formId} disabled={busy || (!!row && !dirty)} data-ontology-object-save>
              {busy && <Spinner aria-hidden className="size-3.5" />}
              {busy ? t("保存中…") : row ? t("保存") : t("新建")}
            </Button>
          </>
        }
      >
        <form
          id={formId}
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (!busy && (!row || dirty)) void save();
          }}
        >
          {formError && (
            <Alert variant="destructive" data-ontology-object-error>
              <AlertTriangle />
              {/* 违反验证规则时是定义里写的那句话（用户写的） */}
              <AlertDescription data-user-content>{formError}</AlertDescription>
            </Alert>
          )}
          {/* 字段名是定义里的属性标题（用户写的） */}
          <div data-user-content>
            <SchemaForm
              schema={schema}
              value={values}
              onChange={(v) => {
                setValues(v);
                setErrors({});
                setFormError("");
              }}
              errors={errors}
              autoFocus
              idPrefix={formId}
            />
          </div>
        </form>
      </Drawer>
      {guard.dialog}
    </>
  );
}
