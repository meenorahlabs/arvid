import { render } from "@testing-library/react";
import { Shell } from "@/shell/Shell";
import { MODULES } from "@/shell/registry";
import type { Route } from "@/shell/navigation";

/** Mount the app the way main.tsx does — the shell with the real registry —
 *  but START ON CAPTURE'S VIEW. The app itself opens on Hjem (DEFAULT_ROUTE,
 *  plan D6; shell.test.tsx pins that); the app-*.test.tsx files that use this
 *  helper exercise Capture's own View, so they land on it directly instead of
 *  each clicking through the sidebar first. Pass `initialRoute` to start
 *  elsewhere.
 *
 *  The person has used Arvid before and speaks Norwegian, unless the test has
 *  saved something else: a meeting can't start before Arvid knows that. Pass
 *  `speaks: null` for a very first start.
 *
 *  A test's `vi.mock()` calls apply — they are hoisted per test file — so the
 *  Tauri and engine stubs a test declares are the ones Capture's View sees. */
export function renderArvid(options: { initialRoute?: Route; speaks?: string | null } = {}) {
  const { initialRoute = { module: "capture" }, speaks = "no" } = options;
  const saved = localStorage.getItem("arvid-capture.yourLang") ?? localStorage.getItem("arvid-capture.myLang");
  if (speaks !== null && saved === null) localStorage.setItem("arvid-capture.yourLang", speaks);
  return render(<Shell modules={MODULES} initialRoute={initialRoute} />);
}
