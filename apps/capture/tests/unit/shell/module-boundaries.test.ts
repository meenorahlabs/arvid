import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Structural guard for the shell/module boundary — rules 1–4 of
// arvid-shell-spec.md §2.4, as import-specifier scans over src/shell/** and
// src/modules/**. Same mechanism as tests/unit/shell/panel-imports.test.ts: a
// static scan plus a meta-test that pins the rules against known-good and
// known-bad specimens, so deleting a rule turns THIS file red even when the
// real tree happens to contain no violation.
//
//   1. src/shell/** imports nothing from src/modules/** — except registry.ts
//      (and its open twin registry.open.ts), which imports each module's index and nothing deeper.
//   2. src/modules/<a>/** imports nothing from src/modules/<b>/**.
//   3. src/modules/** imports from src/shell/ ONLY `contract` and `services`.
//      (The spec's form. The ticket's summary — "modules import only
//      shell/contract and shell/services" — read literally would also forbid
//      `@arvid/core`, `react` and `@/App`, and break Capture; the rule is about
//      what a module may reach INSIDE the shell.)
//   4. `@arvid/core/hooks/*` (the pipeline hooks) may be imported only from a
//      module's activity/ folder — never from a View, and never from the shell.
//   Open twins: no file under src/ imports a specifier ending in `.open` or
//      `.open.<ext>` (ts, tsx, js, mjs, …): an open twin replaces its plain
//      file in the open build only.
//   5. Only `.open` files import `activity/direct/` (the open build's own
//      pipeline). Files inside that folder may import each other. The full
//      build reaches it through no import, so its bundle never holds it.
//   1b. (P5) No shell component calls `useShell()`. The layout — Sidebar,
//      SessionStrip, Hjem — is mounted INSIDE the innermost module's services
//      provider (Shell.tsx), so the hook there would silently bind to whichever
//      module is last in the registry, and its `reportStatus` would misfile a
//      status under the wrong id. Shell components take what they need as
//      props; the only shell file that may contain the call is the one that
//      defines it. A call-site scan (comments stripped), not an import scan.
//
// Only the shared primitives (components/ui, components/blocks), lib/ (what more
// than one module writes, such as meeting.json's serializer) and main.tsx are at
// the root of src/; everything Capture owns is under modules/capture/, so these
// rules cover all of it.

const SRC = fileURLToPath(new URL("../../../src", import.meta.url));
const SHELL_DIR = path.join(SRC, "shell");
const MODULES_DIR = path.join(SRC, "modules");

function collectSources(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...collectSources(full));
    else if (/\.tsx?$/.test(entry.name)) out.push(full);
  }
  return out;
}

function importSpecifiers(source: string): string[] {
  const specs: string[] = [];
  const patterns = [
    /\bfrom\s+["']([^"']+)["']/g, // import … from "x" / export … from "x"
    /\bimport\s+["']([^"']+)["']/g, // side-effect import "x"
    /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g, // dynamic import("x")
  ];
  for (const re of patterns) {
    let m: RegExpExecArray | null;
    while ((m = re.exec(source)) !== null) specs.push(m[1]);
  }
  return specs;
}

/** src-relative POSIX path of a file under src/. */
function srcRelative(file: string): string {
  return path.relative(SRC, file).split(path.sep).join("/");
}

/** Resolve a specifier to a src-relative path without extension — `@/x` and
 *  relative imports — or null for a bare package specifier. */
function resolveLocal(fromFileRel: string, spec: string): string | null {
  let target: string;
  if (spec.startsWith("@/")) target = spec.slice(2);
  else if (spec.startsWith("./") || spec.startsWith("../"))
    target = path.posix.normalize(path.posix.join(path.posix.dirname(fromFileRel), spec));
  else return null;
  return target.replace(/\.tsx?$/, "");
}

const SHELL_RE = /^shell\//;
const MODULE_RE = /^modules\/([^/]+)(\/|$)/;
const REGISTRY_FILE = "shell/registry";
const REGISTRY_OPEN_FILE = "shell/registry.open";
/** Rule 1's one exception: the registry may import a module's index, nothing deeper. */
const MODULE_INDEX_RE = /^modules\/[^/]+(\/index)?$/;
/** Rule 3: the only shell targets a module may import. */
const MODULE_ALLOWED_SHELL_RE = /^shell\/(contract|services)$/;
/** Rule 4: the pipeline hooks, and the only folder allowed to import them. The
 *  bare `@arvid/core` barrel re-exports the hooks (packages/core/src/index.ts),
 *  so it counts as a hook import too. */
const CORE_HOOKS_RE = /^@arvid\/core(\/hooks(\/|$)|$)/;
const ACTIVITY_DIR_RE = /^modules\/[^/]+\/activity\//;

/** The rule an import breaks, or null when it is allowed. */
function brokenRule(fromFileRel: string, spec: string): 1 | 2 | 3 | 4 | null {
  const target = resolveLocal(fromFileRel, spec);
  const fromModule = fromFileRel.match(MODULE_RE);

  if (SHELL_RE.test(fromFileRel)) {
    if (target !== null && MODULE_RE.test(target)) {
      const fromBase = fromFileRel.replace(/\.tsx?$/, "");
      const isRegistry = fromBase === REGISTRY_FILE || fromBase === REGISTRY_OPEN_FILE;
      if (isRegistry && MODULE_INDEX_RE.test(target)) return null;
      return 1;
    }
    if (CORE_HOOKS_RE.test(spec)) return 4;
  }

  if (fromModule) {
    const own = fromModule[1];
    if (target !== null) {
      const other = target.match(MODULE_RE);
      if (other && other[1] !== own) return 2;
      if (SHELL_RE.test(target) && !MODULE_ALLOWED_SHELL_RE.test(target)) return 3;
    } else if (CORE_HOOKS_RE.test(spec) && !ACTIVITY_DIR_RE.test(fromFileRel)) {
      return 4;
    }
  }
  return null;
}

/** Rule 1b: the shell files allowed to contain a `useShell(` call. */
const USE_SHELL_ALLOWED = new Set(["shell/services"]);
const USE_SHELL_RE = /\buseShell\s*\(/;

/** Source with `/* … *​/` and `// …` comments blanked, so a hook named in a
 *  comment does not count as called (same regex-level strip as i18n.test.ts). */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
}

/** Rule 1b: does this shell source CALL `useShell()`? */
function callsUseShell(source: string): boolean {
  return USE_SHELL_RE.test(stripComments(source));
}

/** The open-twin rule: nobody imports an open twin by name. `X.open.ts` replaces `X.ts`
 *  only in the open build's resolver; an import that names it would put the
 *  open file into the full build too. */
const OPEN_TWIN_SPEC_RE = /\.open(\.[cm]?[jt]sx?)?$/;

/** Rule 5: the open build's pipeline folder, and who may import it. */
const DIRECT_DIR_RE = /^modules\/[^/]+\/activity\/direct(\/|$)/;
const OPEN_FILE_RE = /\.open\.[cm]?[jt]sx?$/;

/** Rule 5: does this import reach `activity/direct/` from a file that may not? */
function breaksDirectRule(fromFileRel: string, spec: string): boolean {
  const target = resolveLocal(fromFileRel, spec);
  if (target === null || !DIRECT_DIR_RE.test(target)) return false;
  if (OPEN_FILE_RE.test(fromFileRel)) return false;
  return !DIRECT_DIR_RE.test(fromFileRel);
}

const shellFiles = collectSources(SHELL_DIR);
const moduleFiles = collectSources(MODULES_DIR);

describe("shell/module import boundary", () => {
  it("scans at least one shell file and one module file", () => {
    expect(shellFiles.length).toBeGreaterThanOrEqual(1);
    expect(moduleFiles.length).toBeGreaterThanOrEqual(1);
  });

  it("no file under src/shell or src/modules breaks rules 1–4", () => {
    for (const file of [...shellFiles, ...moduleFiles]) {
      const rel = srcRelative(file);
      for (const spec of importSpecifiers(fs.readFileSync(file, "utf8"))) {
        const rule = brokenRule(rel, spec);
        expect(rule, `src/${rel} imports "${spec}" — breaks rule ${rule}`).toBeNull();
      }
    }
  });

  // [file under src/, specifier, the rule it breaks or null]
  const SPECIMENS: ReadonlyArray<[file: string, spec: string, rule: 1 | 2 | 3 | 4 | null]> = [
    // rule 1 — shell → modules
    ["shell/Shell.tsx", "@/modules/capture", 1],
    ["shell/Shell.tsx", "../modules/capture/storage", 1],
    ["shell/home/HomeView.tsx", "../../modules/capture", 1],
    ["shell/registry.ts", "@/modules/capture", null],
    ["shell/registry.ts", "@/modules/capture/index", null],
    ["shell/registry.ts", "@/modules/capture/storage", 1],
    ["shell/registry.ts", "../modules/capture/activity/CaptureSession", 1],
    ["shell/registry.open.ts", "@/modules/capture", null],
    ["shell/registry.open.ts", "@/modules/capture/storage", 1],
    ["shell/Shell.tsx", "./services", null],
    ["shell/Shell.tsx", "@/components/ui/button", null],
    // rule 2 — module → other module
    ["modules/capture/index.ts", "@/modules/voice", 2],
    ["modules/capture/views/LiveView.tsx", "../../voice/lib/session", 2],
    ["modules/capture/index.ts", "./storage", null],
    ["modules/capture/views/LiveView.tsx", "@/modules/capture/storage", null],
    ["modules/capture/views/LiveView.tsx", "../activity/useCaptureSession", null],
    // rule 3 — module → shell, contract and services only
    ["modules/capture/index.ts", "@/shell/contract", null],
    ["modules/capture/views/LiveView.tsx", "@/shell/services", null],
    ["modules/capture/index.ts", "../../shell/contract", null],
    ["modules/capture/index.ts", "@/shell/registry", 3],
    ["modules/capture/index.ts", "@/shell/Shell", 3],
    ["modules/capture/index.ts", "@/shell/navigation", 3],
    ["modules/capture/index.ts", "@/shell/i18n", 3],
    ["modules/capture/index.ts", "../../shell/i18n/en", 3],
    ["modules/capture/index.ts", "@/shell/contract.ts", null],
    // what the ticket's summary sentence would have banned, and must not
    ["modules/capture/index.ts", "@arvid/core/lib/utils", null],
    ["modules/capture/index.ts", "@/App", null],
    ["modules/capture/index.ts", "lucide-react", null],
    ["modules/capture/index.ts", "react", null],
    ["modules/capture/views/LiveView.tsx", "@/components/ui/button", null],
    ["modules/capture/views/LiveView.tsx", "@tauri-apps/plugin-fs", null],
    // rule 4 — pipeline hooks only from activity/
    ["modules/capture/activity/CaptureSession.tsx", "@arvid/core/hooks/useRelayConnection", null],
    ["modules/capture/activity/CaptureSession.tsx", "@arvid/core/hooks/useCaptions", null],
    ["modules/capture/views/LiveView.tsx", "@arvid/core/hooks/useRelayConnection", 4],
    ["modules/capture/index.ts", "@arvid/core/hooks/useCaptions", 4],
    ["modules/capture/panel/PanelView.tsx", "@arvid/core/hooks/useMeter", 4],
    ["modules/capture/hooks/usePanelBridge.ts", "@arvid/core/hooks/useEventStream", 4],
    ["shell/Shell.tsx", "@arvid/core/hooks/useRelayConnection", 4],
    ["modules/capture/views/LiveView.tsx", "@arvid/core/lib/transcript", null],
    // the barrel re-exports the hooks — same rule
    ["modules/capture/views/LiveView.tsx", "@arvid/core", 4],
    ["shell/Shell.tsx", "@arvid/core", 4],
    ["modules/capture/activity/CaptureSession.tsx", "@arvid/core", null],
    ["modules/capture/views/LiveView.tsx", "@arvid/core/lib/utils", null],
  ];

  it("the rules flag each banned specimen and pass each allowed one", () => {
    for (const [file, spec, rule] of SPECIMENS) {
      expect(brokenRule(file, spec), `src/${file} importing "${spec}"`).toBe(rule);
    }
  });

  it("open-twin rule: no file under src/ imports a specifier ending in .open", () => {
    const files = collectSources(SRC);
    expect(files.length, "no source file was scanned — the check would be vacuous").toBeGreaterThanOrEqual(10);
    for (const file of files) {
      const rel = srcRelative(file);
      for (const spec of importSpecifiers(fs.readFileSync(file, "utf8"))) {
        expect(OPEN_TWIN_SPEC_RE.test(spec), `src/${rel} imports "${spec}" — an open twin is picked by the open build, never imported`).toBe(false);
      }
    }
  });

  const OPEN_SPECIMENS: ReadonlyArray<[spec: string, banned: boolean]> = [
    ["./syncSeam.open", true],
    ["@/modules/capture/activity/syncSeam.open", true],
    ["./x.open.ts", true],
    ["./x.open.tsx", true],
    ["./x.open.js", true],
    ["./x.open.mjs", true],
    ["./opener", false],
    ["./opener.js", false],
    ["@tauri-apps/plugin-opener", false],
    ["./x", false],
  ];

  it("open-twin rule flags each banned specimen and passes each allowed one", () => {
    for (const [spec, banned] of OPEN_SPECIMENS) {
      expect(OPEN_TWIN_SPEC_RE.test(spec), spec).toBe(banned);
    }
  });

  it("rule 5: only .open files import activity/direct/", () => {
    const files = collectSources(SRC);
    expect(files.length, "no source file was scanned — the check would be vacuous").toBeGreaterThanOrEqual(10);
    for (const file of files) {
      const rel = srcRelative(file);
      for (const spec of importSpecifiers(fs.readFileSync(file, "utf8"))) {
        expect(breaksDirectRule(rel, spec), `src/${rel} imports "${spec}" — only an .open file may reach activity/direct/`).toBe(false);
      }
    }
  });

  // The folder does not exist in the full tree, so the scan above could never
  // fail on its own; these specimens pin the rule itself.
  const DIRECT_SPECIMENS: ReadonlyArray<[file: string, spec: string, broken: boolean]> = [
    ["modules/capture/activity/CaptureSession.tsx", "./direct/useDirectConnection", true],
    ["modules/capture/activity/CaptureSession.tsx", "@/modules/capture/activity/direct/localBus", true],
    ["modules/capture/activity/pipelineSeam.ts", "./direct/useDirectConnection", true],
    ["modules/capture/activity/context.ts", "./direct", true],
    ["modules/capture/views/CaptureView.tsx", "../activity/direct/useDirectReady", true],
    ["modules/capture/activity/pipelineSeam.open.ts", "./direct/useDirectConnection", false],
    ["modules/capture/activity/pipelineSeam.open.tsx", "@/modules/capture/activity/direct/localBus", false],
    ["modules/capture/activity/direct/useDirectConnection.ts", "./audioGraph", false],
    ["modules/capture/activity/direct/useDirectConnection.ts", "../direct/localBus", false],
    ["modules/capture/activity/CaptureSession.tsx", "./pipelineSeam", false],
    ["modules/capture/activity/CaptureSession.tsx", "./directory/x", false],
    ["modules/capture/activity/CaptureSession.tsx", "react", false],
  ];

  it("rule 5 flags each banned specimen and passes each allowed one", () => {
    for (const [file, spec, broken] of DIRECT_SPECIMENS) {
      expect(breaksDirectRule(file, spec), `src/${file} importing "${spec}"`).toBe(broken);
    }
  });

  it("rule 1b: no shell component calls useShell() — only services.tsx, which defines it", () => {
    let scanned = 0;
    for (const file of shellFiles) {
      const rel = srcRelative(file).replace(/\.tsx?$/, "");
      if (USE_SHELL_ALLOWED.has(rel)) continue;
      scanned += 1;
      expect(callsUseShell(fs.readFileSync(file, "utf8")), `src/${rel} calls useShell() — it is mounted inside a module's services provider and would bind to the wrong module`).toBe(false);
    }
    expect(scanned, "no shell file outside the allowlist was scanned — the check would be vacuous").toBeGreaterThanOrEqual(3);
    // The allowlist is not stale, and the definition really is there.
    for (const rel of USE_SHELL_ALLOWED) {
      const file = shellFiles.find((f) => srcRelative(f).replace(/\.tsx?$/, "") === rel);
      expect(file, `allowlisted src/${rel} does not exist`).toBeDefined();
      expect(callsUseShell(fs.readFileSync(file!, "utf8"))).toBe(true);
    }
  });

  // What the call-site scan does and does not count.
  const USE_SHELL_SPECIMENS: ReadonlyArray<[source: string, calls: boolean]> = [
    ["const { t } = useShell();", true],
    ["const { navigate } = useShell ();", true],
    ["export function useShell(): ShellServices {", true],
    ["// modules read the values through `useShell().settings`", false],
    ["/* what the shell's own components read is useShell( */ const x = 1;", false],
    ["const { statuses } = useShellState();", false],
    ["import { useShell } from './services';", false],
  ];

  it("rule 1b's scan flags a call and ignores comments, the import, and useShellState()", () => {
    for (const [source, calls] of USE_SHELL_SPECIMENS) {
      expect(callsUseShell(source), JSON.stringify(source)).toBe(calls);
    }
  });

  // The code the modules share (src/lib, src/components) imports no module: Meetings reaches "Open in…" through them,
  // so a shared file that imported Capture would carry Capture into Meetings around rule 2.
  it("the code the modules share, under src/lib and src/components, imports nothing from a module", () => {
    const shared = [...collectSources(path.join(SRC, "lib")), ...collectSources(path.join(SRC, "components"))];
    expect(shared.length).toBeGreaterThanOrEqual(1);
    const found: string[] = [];
    for (const file of shared) {
      const rel = srcRelative(file);
      for (const spec of importSpecifiers(fs.readFileSync(file, "utf8"))) {
        const target = resolveLocal(rel, spec);
        if (target !== null && MODULE_RE.test(target)) found.push(`src/${rel} imports "${spec}"`);
      }
    }
    expect(found).toEqual([]);
  });
});
