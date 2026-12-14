import React from "react";
import ReactDOM from "react-dom/client";
import { Shell } from "./shell/Shell";
import { MODULES } from "./shell/registry";
import "./styles.css";

// Light theme: no `.dark` class, so base (light) styles apply and shadcn
// `dark:` variant utilities never fire on the light canvas. The token values
// live under `:root` in styles.css.

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <Shell modules={MODULES} />
  </React.StrictMode>,
);
