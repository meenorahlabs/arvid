import React from "react";
import ReactDOM from "react-dom/client";
import { DetectCardRoot } from "./DetectCardRoot";
import "@/styles.css";

// Third webview entry (detect.html): the meeting-detected card. Same tokens
// and fonts as the main window; Rust owns the window (src-tauri/src/detect_card.rs).
ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <DetectCardRoot />
  </React.StrictMode>,
);
