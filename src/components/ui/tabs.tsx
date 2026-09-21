import * as React from "react";
import {
  Tabs,
  TabsContent,
  TabsTrigger,
  TabsList as PtTabsList,
} from "@ptengine/design-components";

export { Tabs, TabsContent, TabsTrigger };

// 库的 TabsList 不再直接接受 `variant`（改由 <Tabs variant> 通过 context 下发），
// 但业务代码（AgentEditor.tsx）仍在 <TabsList variant="line" /> 上直接传入该 prop。
// 库没有对应的等价物，因此这里保留一个薄本地包装以维持类型与调用方兼容；
// 视觉样式统一交由后续任务处理。
interface TabsListProps extends React.ComponentProps<typeof PtTabsList> {
  variant?: "default" | "line";
}

function TabsList({ variant, ...props }: TabsListProps) {
  return <PtTabsList data-variant={variant} {...props} />;
}

export { TabsList };
