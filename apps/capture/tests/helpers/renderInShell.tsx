import { render, type RenderOptions } from "@testing-library/react";
import type { ReactElement, ReactNode } from "react";
import { ShellServicesProvider, makeT, type ShellServices } from "@/shell/services";
// A helper is not a module: rule 3 (modules import only contract and services)
// does not bind tests/helpers, so the real bus is used — a fresh, empty one.
import { createMeetingBus } from "@/shell/meeting";

/** A ShellServices value with every field inert and `t` bound to `en` — what a
 *  section rendered on its own needs from `useShell()` (P3b: the sections read
 *  their copy through it). `meeting` is a real, empty bus, so a test can
 *  publish into it. Override a field to test against it. */
export function stubShell(overrides: Partial<ShellServices> = {}): ShellServices {
  return {
    settings: { serverUrl: "", token: "", setServerUrl: () => {}, setToken: () => {} },
    navigate: () => {},
    reportStatus: () => {},
    appVersion: undefined,
    openSettings: () => {},
    locale: "en",
    setLocale: () => {},
    t: makeT("en"),
    onDiagnostic: () => () => {},
    meeting: createMeetingBus(),
    account: { state: "none", site: null, connect: () => {}, cancel: () => {} },
    ...overrides,
  };
}

/** Render a module component standalone, inside a stub shell. Uses RTL's
 *  `wrapper`, so `rerender` stays inside the provider too. The whole-app path
 *  is renderArvid(); this is for a single section with hand-fed props. */
export function renderInShell(
  ui: ReactElement,
  options: RenderOptions & { shell?: ShellServices } = {},
) {
  const { shell = stubShell(), ...rest } = options;
  const Wrapper = ({ children }: { children: ReactNode }) => (
    <ShellServicesProvider value={shell}>{children}</ShellServicesProvider>
  );
  return render(ui, { wrapper: Wrapper, ...rest });
}
