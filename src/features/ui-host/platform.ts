// 平台能力（随 bootstrap 下发，src/app/useBootstrap.ts 设置）：外部 MCP 界面要平台配了沙箱代理域名（MCP_APPS_SANDBOX_DOMAIN）
let mcpApps = false;
export const setMcpAppsAvailable = (v: boolean) => {
  mcpApps = v;
};
export const mcpAppsAvailable = () => mcpApps;
