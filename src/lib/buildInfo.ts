/**
 * 构建时注入的依赖版本（vite.config.ts 的 define 读 package.json）。spec §12.5：数据与存储页不再写死"Pi Core 0.85.1"。
 * node 测试和开发服务器以外的环境里没有这个常量，typeof 判断不会抛错，显示"未知"。
 */
declare const __PI_CORE_VERSION__: string | undefined;
export const PI_CORE_VERSION: string = typeof __PI_CORE_VERSION__ === "string" ? __PI_CORE_VERSION__ : "未知";
