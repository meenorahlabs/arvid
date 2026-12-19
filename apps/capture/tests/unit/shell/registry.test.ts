import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { MicIcon } from "lucide-react";
import { MODULES } from "@/shell/registry";
import { SHELL_WINDOWS } from "@/shell/windows";
import { DEFAULT_ROUTE, HOME_ROUTE_ID, isHomeRoute, routableModules } from "@/shell/navigation";
import type { ModuleDefinition } from "@/shell/contract";
import { CAPTURE_ROOT } from "@/modules/capture/storage";
import { mainCapability } from "../../helpers/mainCapability";

// The registry is the anchor every boundary test hangs off (spec §7.1). This
// file checks what the registry itself promises: rule 7 (unique ids, one
// primary action) and §7.3's one bar, plan D3's two consequences of `View?`
// being optional, the storage root ↔ capability mirror (rule 6), and that every
// declared secondary window has a source dir and a capability file (§4.2).

const SRC = fileURLToPath(new URL("../../../src", import.meta.url));
const CAPS_DIR = fileURLToPath(new URL("../../../src-tauri/capabilities", import.meta.url));

/** `storage.root` is `arvid-<id>` (§5.2) unless a module is listed here with
 *  its reason. An excepted module's root must equal `arvid-<id>` or the
 *  module's CAPTURE_ROOT, so the exception only covers the open build's folder. */
const ROOT_EXCEPTIONS: Readonly<Record<string, string>> = {
  capture: "open build: the meetings folder customers see (shell spec §5.2 exception)",
};

describe("module registry", () => {
  it("registers at least one module", () => {
    expect(MODULES.length).toBeGreaterThanOrEqual(1);
  });

  it("rule 7: module ids are unique and lowercase", () => {
    const ids = MODULES.map((m) => m.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id, `module id "${id}"`).toMatch(/^[a-z][a-z0-9-]*$/);
  });

  it("rule 7: at most one module declares home.primaryAction", () => {
    const declaring = MODULES.filter((m) => m.home?.primaryAction !== undefined);
    expect(declaring.length, declaring.map((m) => m.id).join(", ")).toBeLessThanOrEqual(1);
  });

  it("§7.3: at most one module declares `bar`", () => {
    const declaring = MODULES.filter((m) => m.bar !== undefined);
    expect(declaring.length, declaring.map((m) => m.id).join(", ")).toBeLessThanOrEqual(1);
  });

  it("rule 7: at most one module declares `strip`, and it is Capture's (the credits and archive words on the strip's second line)", () => {
    const declaring = MODULES.filter((m) => m.strip !== undefined);
    expect(declaring.map((m) => m.id)).toEqual(["capture"]);
  });

  it("D3: a module declaring home.primaryAction has a View (it is a navigation target)", () => {
    for (const m of MODULES) {
      if (m.home?.primaryAction) expect(m.View, `module "${m.id}"`).toBeDefined();
    }
  });

  it("D3: the sidebar's list is exactly the modules with a View", () => {
    const withView: ModuleDefinition = { id: "a", title: "A", icon: MicIcon, View: () => null };
    const headless: ModuleDefinition = { id: "b", title: "B", icon: MicIcon };
    const another: ModuleDefinition = { ...withView, id: "c" };
    expect(routableModules([withView, headless, another]).map((m) => m.id)).toEqual(["a", "c"]);
    expect(routableModules([headless])).toEqual([]);
    // and today's registry is entirely routable
    expect(routableModules(MODULES).map((m) => m.id)).toEqual(MODULES.map((m) => m.id));
  });

  it("D6: the default route is Hjem, and no module claims the reserved home id", () => {
    expect(DEFAULT_ROUTE.module).toBe(HOME_ROUTE_ID);
    expect(isHomeRoute(DEFAULT_ROUTE)).toBe(true);
    for (const m of MODULES) expect(m.id, `module "${m.id}" collides with the Hjem route`).not.toBe(HOME_ROUTE_ID);
  });

  it("§7.2: a module's Hjem card ids are unique within the module", () => {
    for (const m of MODULES) {
      const ids = (m.home?.cards ?? []).map((c) => c.id);
      expect(new Set(ids).size, `module "${m.id}" cards ${ids.join(", ")}`).toBe(ids.length);
    }
  });

  it("storage.root is `arvid-<id>` unless explicitly excepted", () => {
    for (const m of MODULES) {
      if (!m.storage) continue;
      if (m.id in ROOT_EXCEPTIONS) {
        expect([`arvid-${m.id}`, CAPTURE_ROOT], `module "${m.id}"`).toContain(m.storage.root);
        continue;
      }
      expect(m.storage.root, `module "${m.id}"`).toBe(`arvid-${m.id}`);
    }
    for (const id of Object.keys(ROOT_EXCEPTIONS)) {
      expect(MODULES.some((m) => m.id === id), `stale exception for "${id}"`).toBe(true);
    }
  });

  it("rule 6: every storage.root is mirrored as a $DOCUMENT scope in the main capability", () => {
    const cap = mainCapability();
    const scopes = new Set<string>();
    for (const p of cap.permissions as unknown[]) {
      if (typeof p === "object" && p !== null && "allow" in p) {
        for (const a of (p as { allow: { path?: string }[] }).allow) {
          if (typeof a.path === "string") scopes.add(a.path);
        }
      }
    }
    for (const m of MODULES) {
      if (!m.storage) continue;
      expect(scopes.has(`$DOCUMENT/${m.storage.root}/**`), `module "${m.id}" root ${m.storage.root}`).toBe(true);
    }
  });

  it("every windows[].sourceDir exists under src/ with at least one source file", () => {
    for (const m of MODULES) {
      for (const w of m.windows ?? []) {
        const dir = path.join(SRC, w.sourceDir);
        expect(fs.existsSync(dir), `module "${m.id}" window "${w.label}": src/${w.sourceDir}`).toBe(true);
        const sources = fs.readdirSync(dir).filter((f) => /\.tsx?$/.test(f));
        expect(sources.length, `src/${w.sourceDir} has no .ts/.tsx source`).toBeGreaterThanOrEqual(1);
      }
    }
  });

  it("§4.2: every windows[].label has capabilities/<label>.json scoped to exactly that window", () => {
    const windows = [
      ...MODULES.flatMap((m) => (m.windows ?? []).map((w) => ({ owner: `module "${m.id}"`, ...w }))),
      ...SHELL_WINDOWS.map((w) => ({ owner: "the shell", ...w })),
    ];
    for (const w of windows) {
      const file = path.join(CAPS_DIR, `${w.label}.json`);
      expect(fs.existsSync(file), `${w.owner} window "${w.label}": ${file}`).toBe(true);
      const cap = JSON.parse(fs.readFileSync(file, "utf-8"));
      expect(cap.windows, `${w.label}.json windows`).toEqual([w.label]);
    }
  });

  it("every module's Settings part names one of the shell's sections; Capture's and Meetings' are under Meetings", () => {
    const SECTIONS = ["account", "team", "meetings", "calendar", "assistants", "language", "advanced"];
    const parts = MODULES.filter((m) => m.settings !== undefined).map((m) => [m.id, m.settings?.section]);
    expect(parts.length).toBeGreaterThanOrEqual(2);
    for (const [id, section] of parts) expect(SECTIONS, `module "${id}"`).toContain(section);
    expect(parts.filter(([id]) => id === "capture" || id === "meetings")).toEqual([["capture", "meetings"], ["meetings", "meetings"]]);
  });
});
