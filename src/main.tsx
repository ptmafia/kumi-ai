import React from "react";
import { createRoot } from "react-dom/client";
import App from "./app/App";
import { RootErrorBoundary } from "./components/Boundary";
import { installGlobalErrorHandlers } from "./lib/errorReporting";
import "./styles/index.css";

installGlobalErrorHandlers(window);
createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <RootErrorBoundary>
      <App />
    </RootErrorBoundary>
  </React.StrictMode>,
);
