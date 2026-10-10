import { useMemo, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { useDialogGuard } from "@/components/useDialogGuard";
import { t } from "@/lib/i18n";
import type { OntologyDef } from "../../../shared/ontology/types.ts";
import { errorCode, importDefinition } from "./api";
import { applyDescriptions, missingDescriptions, type DescribeKind } from "./readable";
import type { OntologyDetail } from "./types";

const KIND_TITLE: Record<DescribeKind, string> = { types: t("tab::对象类型"), links: t("tab::关系"), metrics: t("tab::指标"), constraints: t("tab::约束") };

/**
 * 补业务说明（发布检查里「去补说明」，计划 §F.1）：列出还没有说明的类型、关系、指标、约束，每项一句话；
 * 灰字是自动生成的参考句，照着改成自己团队的说法即可。保存写进草稿（和导入一样带草稿哈希，别人改过会提示），发布后生效；
 * 保存成功不弹提示，发布确认里写「已补上 N 条说明」。
 */
export function DescribeDialog({ detail, core, onClose, onSaved }: { detail: OntologyDetail; core: OntologyDef | null; onClose: () => void; onSaved: (d: OntologyDetail, filled: number) => void }) {
  const ref = detail.data.layer === "core" ? "core" : detail.id;
  const items = useMemo(() => missingDescriptions(detail.data.draft, core), [detail.data.draft, core]);
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const filled = Object.values(values).filter((v) => v.trim()).length;
  const guard = useDialogGuard({ busy, dirty: filled > 0, onClose });
  const save = async () => {
    setBusy(true);
    try {
      const next = await importDefinition(ref, applyDescriptions(detail.data.draft, values), detail.data.draftHash);
      // 不弹提示：发布确认里会写「已补上 N 条说明」（M1-14：发布前后不连着弹好几条）
      onSaved(next, filled);
      onClose();
    } catch (e) {
      toast.error(errorCode(e) === "conflict" ? t("草稿刚被别人改过，请关掉重新打开") : t("保存失败：{error}", { error: (e as Error).message }));
    } finally {
      setBusy(false);
    }
  };
  const kinds = (["types", "links", "metrics", "constraints"] as DescribeKind[]).filter((k) => items.some((x) => x.kind === k));
  return (
    <Dialog open onOpenChange={guard.onOpenChange}>
      <DialogContent size="lg" data-ontology-describe>
        <DialogHeader>
          <DialogTitle>{t("补业务说明")}</DialogTitle>
          <DialogDescription>{t("每项写一句话：它是什么、为什么这样定。灰字是自动生成的参考，可以照着改；不想写的可以空着。")}</DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-5">
          {!items.length ? (
            <p className="m-0 text-ui text-ink-3">{t("都写好了。")}</p>
          ) : (
            kinds.map((k) => (
              <section key={k} className="flex flex-col gap-3">
                <h3 className="m-0 text-caption font-medium text-ink-3">{KIND_TITLE[k]}</h3>
                {items
                  .filter((x) => x.kind === k)
                  .map((x) => {
                    const key = `${x.kind}/${x.name}`;
                    return (
                      <label key={key} className="flex flex-col gap-1">
                        <span data-user-content className="text-ui font-medium text-ink">
                          {x.title}
                        </span>
                        <Textarea
                          rows={2}
                          value={values[key] ?? ""}
                          placeholder={x.hint}
                          data-ontology-describe-field={key}
                          onChange={(e) => setValues((v) => ({ ...v, [key]: e.target.value }))}
                        />
                      </label>
                    );
                  })}
              </section>
            ))
          )}
        </DialogBody>
        <DialogFooter>
          <Button variant="secondary" disabled={busy} onClick={guard.requestClose}>
            {t("取消")}
          </Button>
          <Button disabled={!filled || busy} onClick={() => void save()} data-ontology-describe-save>
            {busy ? t("保存中…") : t("保存到草稿")}
          </Button>
        </DialogFooter>
      </DialogContent>
      {guard.dialog}
    </Dialog>
  );
}
