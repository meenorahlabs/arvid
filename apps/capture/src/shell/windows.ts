// Secondary windows the SHELL owns (a module's are on its ModuleDefinition).
// Same shape, same guard: tests/unit/shell/panel-imports.test.ts scans every
// `sourceDir` here for pipeline hooks, Tauri plugins, window control and any
// module's Activity; registry.test.ts requires capabilities/<label>.json.
// `label` is the Tauri window label (src-tauri/src/detect_card.rs CARD_LABEL).
import type { SecondaryWindow } from "./contract";

export const SHELL_WINDOWS: readonly SecondaryWindow[] = [
  // The meeting-detected card (MEE-276): detect.html → src/shell/detect-card/.
  { label: "detect", sourceDir: "shell/detect-card" },
];
