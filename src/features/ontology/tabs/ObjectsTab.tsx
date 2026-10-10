import { Table2 } from "lucide-react";
import { EmptyState } from "@/components/EmptyState";
import { t } from "@/lib/i18n";

/**
 * 实例页签（设计 §5.1 第 7 条）。M1-10 实现：左侧选类型、右侧表格（实时 / 人工维护），抽屉里看出处、关系、版本，
 * 人工维护的类型可以新建、编辑、关联。这里先说明它是什么；type 是从类型抽屉「查看实例」带过来的类型名。
 */
export function ObjectsTab({ count }: { count: number; type?: string }) {
  return (
    <EmptyState
      className="flex-none"
      icon={Table2}
      title={t("实例浏览即将提供")}
      description={count ? t("这里会按对象类型列出实时数据和人工维护的实例（现在有 {n} 个人工维护的实例）。", { n: count }) : t("这里会按对象类型列出实时数据和人工维护的实例。")}
    />
  );
}
