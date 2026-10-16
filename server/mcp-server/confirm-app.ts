// MCP Apps 确认卡（ui://kumi/confirm.html，设计 §7.2）：单文件 HTML，由 src/mcp-app/confirm/ 构建（npm run build:mcp-app），
// 产物内嵌在 confirm-app.generated.ts（服务端由 esbuild 打包，运行时不读仓库路径）。
import { CONFIRM_APP_HTML } from "./confirm-app.generated.ts";

export async function confirmAppHtml(): Promise<string> {
  return CONFIRM_APP_HTML;
}
