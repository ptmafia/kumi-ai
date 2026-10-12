import { useState, type FormEvent } from "react";
import { MessagesSquare } from "lucide-react";
import { toast } from "sonner";
import { Field } from "@/components/Field";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useDialogGuard } from "@/components/useDialogGuard";
import { t } from "@/lib/i18n";
import { buildOntology, createScenario } from "./api";
import { slugProblem, suggestSlug } from "./model";

/**
 * 手动新建场景（计划 M1-9：名称、标识、说明）。标识是场景里名字的前缀（promo.target），建好后不能改；
 * 英文名自动给建议，中文名让人自己填。左下角「让 Kumi 搭建」打开 Kumi 的搭建模式（target.layer = scenario，带上已填的名称）。
 */
export function NewScenarioDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (id: string) => void }) {
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [slugTouched, setSlugTouched] = useState(false);
  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const effectiveSlug = slugTouched ? slug : suggestSlug(name);
  const problem = effectiveSlug || slugTouched ? slugProblem(effectiveSlug) : null;
  const ready = !!name.trim() && !!effectiveSlug && !problem;
  const guard = useDialogGuard({ busy, dirty: !!description.trim(), onClose });
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    setError("");
    try {
      const created = await createScenario({ name: name.trim(), slug: effectiveSlug, ...(description.trim() ? { description: description.trim() } : {}) });
      toast.success(t("已新建场景本体「{name}」", { name: created.name }));
      onClose();
      onCreated(created.id);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={guard.onOpenChange}>
      {guard.dialog}
      <DialogContent size="sm">
        <form className="contents" onSubmit={(e) => void submit(e)}>
          <DialogHeader>
            <DialogTitle>{t("新建场景本体")}</DialogTitle>
            <DialogDescription>
              {t("场景本体在公共本体之上，加某个业务场景自己的对象、口径和动作。单独发布，发布后 Kumi 就能用。")}
              <span className="mt-1 block">{t("不知道怎么定？点「让 Kumi 搭建」，告诉 Kumi 你要分析什么，它会一步步问你，再从你的表格或平台数据里长出对象和指标。")}</span>
            </DialogDescription>
          </DialogHeader>
          <DialogBody>
            <Field label={t("名称")}>
              <Input autoFocus value={name} maxLength={80} placeholder={t("例如：大促复盘")} onChange={(e) => setName(e.target.value)} />
            </Field>
            <Field label={t("标识")} help={problem ?? t("场景里对象和指标名字的前缀，例如 promo.target；建好后不能改。")}>
              <Input
                value={effectiveSlug}
                maxLength={24}
                className="font-mono"
                placeholder="promo"
                aria-invalid={!!problem || undefined}
                onChange={(e) => {
                  setSlugTouched(true);
                  setSlug(e.target.value.trim());
                }}
              />
            </Field>
            <Field label={t("说明（可选）")}>
              <Textarea value={description} maxLength={2000} rows={3} placeholder={t("这个场景回答什么问题、给谁用")} onChange={(e) => setDescription(e.target.value)} />
            </Field>
            {error && (
              <p role="alert" className="m-0 text-ui text-err-fg">
                {t("新建失败：{error}", { error })}
              </p>
            )}
          </DialogBody>
          <DialogFooter
            start={
              <Button
                type="button"
                variant="ghost"
                disabled={busy}
                data-ontology-scratch
                onClick={() => {
                  onClose();
                  const n = name.trim();
                  buildOntology(n ? t("帮我新建一个场景本体「{name}」，用来分析", { name: n }) : t("帮我新建一个场景本体，用来分析"), { layer: "scenario", ...(n ? { name: n } : {}) });
                }}
              >
                <MessagesSquare />
                {t("让 Kumi 搭建")}
              </Button>
            }
          >
            <Button type="button" variant="secondary" disabled={busy} onClick={guard.requestClose}>
              {t("取消")}
            </Button>
            <Button type="submit" disabled={!ready || busy}>
              {busy ? t("新建中…") : t("新建")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
