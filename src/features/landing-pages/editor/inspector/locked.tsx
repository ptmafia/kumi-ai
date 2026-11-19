import { createContext, useContext, type ComponentProps } from "react";
import { Select as UiSelect } from "@/components/ui/select";

/**
 * 检视面板此刻能不能改（查看者、冲突待重载、AI 在改时为 true）。
 * 外面的 <fieldset disabled> 挡得住原生输入框、按钮（含开关、色块、取色器）的点击，但挡不住在 pointerdown 时就打开的下拉框：
 * 面板里的下拉框一律用这里的 Select，照这个值显式 disabled。
 */
export const InspectorLocked = createContext(false);
export const useInspectorLocked = () => useContext(InspectorLocked);

export function Select(props: ComponentProps<typeof UiSelect>) {
  const locked = useInspectorLocked();
  return <UiSelect {...props} disabled={props.disabled || locked} />;
}
