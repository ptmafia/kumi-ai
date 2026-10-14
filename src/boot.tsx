import React from "react";
import { createRoot } from "react-dom/client";
import App from "./app/App";
import { RootErrorBoundary } from "./components/Boundary";
import { installGlobalErrorHandlers } from "./lib/errorReporting";
import { installAutoTitle } from "./lib/autoTitle";
import { t } from "./lib/i18n";
import { tagline } from "./app/pageTitle";
import "./styles/index.css";

installGlobalErrorHandlers(window);
// 截断的文字悬停看全文（设计走查 D-04）
installAutoTitle();
// index.html 里是中文的静态标题与描述；启动时按当前语言换掉（<html lang> 由 lib/i18n.ts 设置）
document.title = tagline();
document.querySelector('meta[name="description"]')?.setAttribute("content", t("构建 Agent，连接工具和系统集成，管理资产，做评估，发布应用。"));
createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <RootErrorBoundary>
      <App />
    </RootErrorBoundary>
  </React.StrictMode>,
);
