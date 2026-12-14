import React from "react";
import ReactDOM from "react-dom/client";
import { Panel } from "./Panel";
import "@/styles.css";

// Second webview entry (panel.html). Same tokens/fonts as the main window —
// the panel stays in the app's visual language.

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <Panel />
  </React.StrictMode>,
);
