import React from "react";
import { createRoot } from "react-dom/client";
import App from "./app/App";
import { RootErrorBoundary } from "./components/Boundary";
import { installGlobalErrorHandlers } from "./lib/errorReporting";
import { t } from "./lib/i18n";
import "./styles/index.css";

installGlobalErrorHandlers(window);
// index.html 里是中文的静态标题与描述；启动时按当前语言换掉（<html lang> 由 lib/i18n.ts 设置）
document.title = t("Pi Studio · Agent 工作台");
document.querySelector('meta[name="description"]')?.setAttribute("content", t("基于 Pi Core 的本地 Agent 工作台：构建、Skills、工具、MCP、记忆与会话。"));
createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <RootErrorBoundary>
      <App />
    </RootErrorBoundary>
  </React.StrictMode>,
);
