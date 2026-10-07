/**
 * 构建时注入的依赖版本（vite.config.ts 的 define 读实际安装的 pi-agent-core 的 package.json，读不到时退回依赖声明，终审 M8）。spec §12.5：数据与存储页不再写死"Pi Core 0.85.1"。
 * node 测试和开发服务器以外的环境里没有这个常量，typeof 判断不会抛错，显示"未知"。
 */
import { t } from "./i18n";
declare const __PI_CORE_VERSION__: string | undefined;
export const PI_CORE_VERSION: string = typeof __PI_CORE_VERSION__ === "string" ? __PI_CORE_VERSION__ : t("未知");
