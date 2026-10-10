import { useState } from "react";
import { Bot, FileJson, ShoppingBag, Building2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { StatusPill } from "@/components/StatusPill";
import { t } from "@/lib/i18n";
import { ImportDialog } from "./ImportDialog";
import { openOntologyAssistant } from "./api";

/**
 * 「用营销起步模板开始」（设计 §3.1、计划 M2-8）的入口。
 * M1 占位：模板（DTC 电商 / B2B）随 M2-8 提供，这里先列出来、写明「即将提供」，能走通的一步是「导入定义」——
 * 导入一份定义 JSON 成为共享核心的草稿。M2-8 把这个对话框换成 TemplateDialog（选模板、看需要的平台与接入状态、套用）。
 */
export function StartDialog({ onClose, onImported }: { onClose: () => void; onImported: () => void }) {
  const [importing, setImporting] = useState(false);
  if (importing) return <ImportDialog ontologyRef="core" onClose={onClose} onImported={onImported} />;
  const templates = [
    { key: "dtc", icon: ShoppingBag, title: t("DTC 电商"), line: t("花费 → 访问 → 订单：广告平台、GA4、Shopify") },
    { key: "b2b", icon: Building2, title: t("B2B"), line: t("花费 → 线索 → 交易：广告平台、GA4，公司与交易人工维护") },
  ];
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent size="md">
        <DialogHeader>
          <DialogTitle>{t("用营销起步模板开始")}</DialogTitle>
          <DialogDescription>{t("模板按营销团队常用的口径，预先放好对象类型、关系和指标，再按你接入的平台补齐来源。")}</DialogDescription>
        </DialogHeader>
        <DialogBody>
          <ul className="m-0 flex list-none flex-col gap-2 p-0" aria-label={t("营销起步模板")}>
            {templates.map((x) => (
              <li key={x.key} data-ontology-template={x.key} className="flex items-start gap-3 rounded-lg border border-border-soft bg-surface p-3">
                <span aria-hidden className="inline-flex size-8 shrink-0 items-center justify-center rounded-md bg-surface-2 text-neutral-fg">
                  <x.icon className="size-4" />
                </span>
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="text-ui font-medium text-ink">{x.title}</span>
                    <StatusPill tone="neutral" icon={null}>
                      {t("即将提供")}
                    </StatusPill>
                  </span>
                  <span className="text-caption text-ink-3">{x.line}</span>
                </span>
              </li>
            ))}
          </ul>
          <p className="m-0 text-ui text-ink-2">{t("现在可以先导入一份定义（JSON 文件）：导入后是共享核心的草稿，检查无误再发布。")}</p>
          <p className="m-0 text-ui text-ink-2">{t("也可以让本体构建助手按你接入的平台一步步搭建：缺哪个平台的数据，就在对话里直接接上。")}</p>
        </DialogBody>
        <DialogFooter>
          <Button variant="secondary" onClick={onClose}>
            {t("取消")}
          </Button>
          <Button variant="secondary" onClick={() => void openOntologyAssistant(() => onClose())} data-ontology-assistant>
            <Bot />
            {t("让本体构建助手搭建")}
          </Button>
          <Button onClick={() => setImporting(true)} data-ontology-import>
            <FileJson />
            {t("导入定义")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
