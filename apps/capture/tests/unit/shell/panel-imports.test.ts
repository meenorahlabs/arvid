import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MODULES } from "@/shell/registry";
import { SHELL_WINDOWS } from "@/shell/windows";

// Structural guard (spec §2.4 rule 5): a secondary window's webview must not be
// able to start a second audio/relay pipeline, so nothing under a module's
// declared `windows[].sourceDir` may reach a pipeline hook, a Tauri plugin,
// window control, or any module's Activity. The dirs come from the registry,
// not from a hardcoded path — a module that declares a window is covered the
// moment it registers, and a window whose dir moved is a registry.test.ts
// failure, not a guard that silently scans nothing.
//
// Two rules, because specifiers come in two kinds:
// - FORBIDDEN is tested on the raw package specifier. The bare `@arvid/core`
//   barrel is banned alongside the deep hook paths because
//   packages/core/src/index.ts RE-EXPORTS the pipeline hooks (useRelayConnection,
//   useAudioRecord); matching only `@arvid/core/hooks` let the more natural
//   barrel import walk straight past. Deep non-hook paths (`@arvid/core/lib/*`)
//   stay allowed — the panel legitimately uses them — EXCEPT the four that
//   import `@tauri-apps/plugin-http` (assist-api, sync-api, relay-events,
//   batch-jobs): this guard reads DIRECT specifiers only, so a panel file
//   importing one of them would pass the plugin ban while the http plugin
//   lands in its bundle — the MEE-226 shape, one hop further out. Named
//   exactly (`(\.ts)?$` — tsconfig allows the extension), so
//   `@arvid/core/lib/assist`, the pure frame types the panel renders, stays
//   allowed. `@/shell/services` is allowed too: the
//   panel reads `t` through it, and i18n.test.ts pins that nothing it
//   re-exports reaches Tauri.
// - FORBIDDEN_LOCAL is tested on the src-relative path a local specifier
//   (`@/…`, `./…`, `../…`) RESOLVES to, so `../activity/CaptureSession` and
//   `@/modules/capture/activity/CaptureSession` are the same import. A module's
//   activity/ folder IS the pipeline (§2.1) — the thing this guard exists to
//   keep out of a window's bundle. (Until P3a that was `@/App`; the ban moved
//   with the code.) `hooks` joined it in MEE-226: a module's hooks/ are
//   main-only and reach `@tauri-apps/api/core` (usePanelBridge, useCamera), so
//   a panel file importing one would pass FORBIDDEN — the specifier is local —
//   while the invoke it pulls in lands in the bundle. Note the release grep on
//   dist/assets/panel-*.js would NOT
//   catch this one: Rollup hoists code two entries share into the shared chunk
//   panel.html preloads, so ARCHITECTURE.md's grep covers every chunk
//   dist/panel.html loads. `shell/update` joined in MEE-238: the in-app
//   updater's webview half (useUpdateCore.ts invokes `check_update` /
//   `apply_update`) is Shell.tsx's alone — the panel must show nothing about
//   updates, and its bundle must carry none of it. Rule 3
//   (module-boundaries.test.ts) already bans every shell file but `contract`
//   and `services` from a module; this names the one that matters here so the
//   window guard says so on its own, and update.test.tsx pins that Shell.tsx
//   is its only importer.
const FORBIDDEN =
  /^@arvid\/core(\/hooks(\/|$)|$)|^@arvid\/core\/lib\/(assist-api|sync-api|relay-events|batch-jobs)(\.ts)?$|^@tauri-apps\/plugin-|^@tauri-apps\/api\/(core|window|webviewWindow)/;
// `lib/meetingStamp` and `lib/teamView` are main's alone: the files invoke `meeting_stamp_get` and `team_status_get`;
// the meeting-detected card learns the Team / Private choice only from main's answer.
// `modules/meetings` joined with the meetings index: the whole module is main's (its client invokes the seven index
// commands, which Rust refuses to any other window), so a window's file importing any part of it is banned.
// `lib/openInCommands` and `lib/openInPick` are main's too: the first names `assistant_links_get` and `assistant_open`,
// the second keeps the remembered pick, which the panel learns only from main's snapshot (`assistantChosen`).
const FORBIDDEN_LOCAL = /^modules\/[^/]+\/(activity|hooks)(\/|$)|^modules\/meetings(\/|$)|^lib\/(meetingStamp|teamView|openInCommands|openInPick)$|^shell\/(update|calendar|login|permissions|team|Shell|registry)(\.tsx?)?(\/|$)/;

const SRC = fileURLToPath(new URL("../../../src", import.meta.url));

/** Every declared secondary window — a module's or the shell's — with its source dir resolved under src/.
 *  `module` keeps its name (the assertions read `w.module`); a shell window says "shell". */
const WINDOWS = [
  ...MODULES.flatMap((m) => (m.windows ?? []).map((w) => ({ module: m.id, ...w }))),
  ...SHELL_WINDOWS.map((w) => ({ module: "shell", ...w })),
].map((w) => ({ module: w.module, label: w.label, sourceDir: w.sourceDir, dir: path.join(SRC, w.sourceDir) }));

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
 *  relative imports — or null for a bare package specifier. Same shape as
 *  module-boundaries.test.ts. */
function resolveLocal(fromFileRel: string, spec: string): string | null {
  let target: string;
  if (spec.startsWith("@/")) target = spec.slice(2);
  else if (spec.startsWith("./") || spec.startsWith("../"))
    target = path.posix.normalize(path.posix.join(path.posix.dirname(fromFileRel), spec));
  else return null;
  return target.replace(/\.tsx?$/, "");
}

/** Whether `spec`, imported from `fromFileRel` (src-relative), is banned. */
function isForbidden(fromFileRel: string, spec: string): boolean {
  if (FORBIDDEN.test(spec)) return true;
  const local = resolveLocal(fromFileRel, spec);
  return local !== null && FORBIDDEN_LOCAL.test(local);
}

describe("secondary-window import guard", () => {
  it("the registry declares at least one secondary window, and each scans at least one source file", () => {
    expect(WINDOWS.length).toBeGreaterThanOrEqual(1);
    for (const w of WINDOWS) {
      expect(
        collectSources(w.dir).length,
        `module "${w.module}" window "${w.label}": src/${w.sourceDir} has no source`,
      ).toBeGreaterThanOrEqual(1);
    }
  });

  it("every HTML entry in vite.config.ts but index maps to exactly one registered window", () => {
    // The trap: a third webview added to Vite without a registry line is a
    // bundle this guard never scans. Entries are `<label>: …/<label>.html`.
    const vite = fs.readFileSync(fileURLToPath(new URL("../../../vite.config.ts", import.meta.url)), "utf8");
    const entries = [...vite.matchAll(/^\s*(\w+):\s*fileURLToPath\(new URL\("\.\/\1\.html"/gm)].map((m) => m[1]).filter((e) => e !== "index");
    expect(entries.length).toBeGreaterThanOrEqual(2); // panel, detect
    expect([...entries].sort()).toEqual(WINDOWS.map((w) => w.label).sort());
  });

  it("no file under a declared window's sourceDir imports a pipeline hook, a Tauri plugin, window control, or a module's Activity", () => {
    for (const w of WINDOWS) {
      for (const file of collectSources(w.dir)) {
        const rel = srcRelative(file);
        for (const spec of importSpecifiers(fs.readFileSync(file, "utf8"))) {
          expect(
            isForbidden(rel, spec),
            `src/${rel} imports forbidden specifier "${spec}"`,
          ).toBe(false);
        }
      }
    }
  });

  // [file under src/, specifier, banned?]
  const SPECIMENS: ReadonlyArray<[file: string, spec: string, banned: boolean]> = [
    // package specifiers — the pipeline hooks, the barrel that re-exports them,
    // Tauri plugins, window control
    ["modules/capture/panel/PanelView.tsx", "@arvid/core/hooks/useRelayConnection", true],
    ["modules/capture/panel/PanelView.tsx", "@arvid/core/hooks/useCaptions", true],
    ["modules/capture/panel/PanelView.tsx", "@arvid/core/hooks", true],
    ["modules/capture/panel/PanelView.tsx", "@arvid/core", true],
    ["modules/capture/panel/PanelView.tsx", "@tauri-apps/plugin-fs", true],
    ["modules/capture/panel/PanelView.tsx", "@tauri-apps/plugin-http", true],
    ["modules/capture/panel/PanelView.tsx", "@tauri-apps/api/core", true],
    ["modules/capture/panel/PanelView.tsx", "@tauri-apps/api/window", true],
    ["modules/capture/panel/PanelView.tsx", "@tauri-apps/api/webviewWindow", true],
    // the four core libs that import @tauri-apps/plugin-http, by exact name —
    // rule 5 reads direct specifiers only, so without these the plugin ban
    // would be walked past through the lib that wraps it
    ["modules/capture/panel/PanelView.tsx", "@arvid/core/lib/assist-api", true],
    ["modules/capture/panel/PanelView.tsx", "@arvid/core/lib/sync-api", true],
    ["modules/capture/panel/PanelView.tsx", "@arvid/core/lib/relay-events", true],
    ["modules/capture/panel/PanelView.tsx", "@arvid/core/lib/batch-jobs", true],
    ["modules/capture/panel/PanelView.tsx", "@arvid/core/lib/assist-api.ts", true],   // tsconfig allows the extension
    // a module's Activity, by alias, by relative path, as the folder, from any module
    ["modules/capture/panel/PanelNotes.tsx", "@/modules/capture/activity/CaptureSession", true],
    ["modules/capture/panel/PanelNotes.tsx", "@/modules/capture/activity/context", true],
    ["modules/capture/panel/PanelNotes.tsx", "@/modules/capture/activity", true],
    ["modules/capture/panel/PanelNotes.tsx", "../activity/CaptureSession", true],
    ["modules/capture/panel/PanelNotes.tsx", "../activity/context.ts", true],
    ["modules/capture/panel/nested/Deep.tsx", "../../activity/CaptureSession", true],
    ["modules/voice/window/Main.tsx", "@/modules/capture/activity/CaptureSession", true],
    // a module's hooks/, same two ways — main-only, and they reach Tauri
    ["modules/capture/panel/PanelImages.tsx", "@/modules/capture/hooks/useCamera", true],
    ["modules/capture/panel/PanelImages.tsx", "../hooks/useCamera", true],
    // the shell's update module (MEE-238), same two ways — it invokes the
    // updater commands, and the panel shows nothing about updates
    ["modules/capture/panel/PanelView.tsx", "@/shell/update/useUpdate", true],
    ["modules/capture/panel/PanelView.tsx", "@/shell/update/UpdateLine", true],
    ["modules/capture/panel/PanelView.tsx", "@/shell/update", true],
    ["modules/capture/panel/PanelView.tsx", "../../../shell/update/useUpdate", true],
    // the calendar (MEE-275): Shell.tsx's alone — Tauri invoke + listen; neither window may carry it
    ["modules/capture/panel/PanelView.tsx", "@/shell/calendar/useCalendar", true],
    ["shell/detect-card/DetectCard.tsx", "../calendar/CalendarLine", true],
    // the sign-in: Shell.tsx's alone — Tauri invoke + listen; neither window may carry it
    ["modules/capture/panel/PanelView.tsx", "@/shell/login/useLogin", true],
    ["shell/detect-card/DetectCard.tsx", "../login/LoginSection", true],
    // the shell's own window (MEE-276): no core, no plugin, no shell root
    ["shell/detect-card/DetectCard.tsx", "@tauri-apps/api/core", true],
    ["shell/detect-card/useDetectCard.ts", "@tauri-apps/api/event", false],
    ["shell/detect-card/DetectCardRoot.tsx", "@/shell/services", false],
    ["shell/detect-card/DetectCard.tsx", "@/shell/Shell", true],
    ["shell/detect-card/DetectCard.tsx", "@/shell/registry", true],
    ["shell/detect-card/DetectCard.tsx", "../Shell", true],
    // the meeting stamp (owner, computer, what made it): main's alone, it invokes meeting_stamp_get
    ["modules/capture/panel/PanelView.tsx", "@/lib/meetingStamp", true],
    ["modules/capture/panel/PanelView.tsx", "../../../lib/meetingStamp", true],
    ["shell/detect-card/DetectCard.tsx", "@/lib/meetingStamp.ts", true],
    // the serializer's types stay allowed
    ["modules/capture/panel/PanelView.tsx", "@/lib/meeting-metadata", false],
    // "Open in…": the commands and the remembered pick are main's; the shared pure parts and the view stay allowed
    ["modules/capture/panel/PanelView.tsx", "@/lib/openInCommands", true],
    ["modules/capture/panel/PanelView.tsx", "../../../lib/openInCommands", true],
    ["modules/capture/panel/usePanelSnapshot.ts", "@/lib/openInPick", true],
    ["shell/detect-card/DetectCard.tsx", "@/lib/openInPick.ts", true],
    ["modules/capture/panel/PanelView.tsx", "@/lib/assistantLink", false],
    ["modules/capture/panel/PanelView.tsx", "@/components/blocks/open-in-menu", false],
    // allowed
    ["modules/capture/panel/PanelView.tsx", "react", false],
    ["modules/capture/panel/usePanelSnapshot.ts", "@tauri-apps/api/event", false],
    ["modules/capture/panel/PanelTranscript.tsx", "@arvid/core/lib/transcript", false],
    ["modules/capture/panel/PanelTranscript.tsx", "@arvid/core/lib/utils", false],
    // `assist` (pure: the frame types the panel renders) is not `assist-api`
    ["modules/capture/panel/PanelAssist.tsx", "@arvid/core/lib/assist", false],
    ["modules/capture/panel/PanelView.tsx", "@/modules/capture/lib/panelBridge", false],
    ["modules/capture/panel/PanelView.tsx", "../lib/panelBridge", false],
    ["modules/capture/panel/PanelView.tsx", "@/components/blocks/leg-status-dot", false],
    ["modules/capture/panel/PanelView.tsx", "@/components/ui/button", false],
    ["modules/capture/panel/Panel.tsx", "@/shell/services", false],
    ["modules/capture/panel/Panel.tsx", "./Panel", false],
    ["modules/capture/panel/Panel.tsx", "./PanelView", false],
    ["modules/capture/panel/main.tsx", "@/styles.css", false],
    // "activity" as a word elsewhere in a path is not the folder
    ["modules/capture/panel/PanelView.tsx", "@/modules/capture/lib/activityLog", false],
    ["modules/capture/panel/PanelView.tsx", "./activity-badge", false],
    // the Meetings module, by alias, as the folder, by relative path, from either window
    ["modules/capture/panel/PanelView.tsx", "@/modules/meetings/lib/client", true],
    ["modules/capture/panel/PanelView.tsx", "@/modules/meetings", true],
    ["modules/capture/panel/PanelView.tsx", "../../meetings/lib/tauriIndex", true],
    ["shell/detect-card/DetectCard.tsx", "@/modules/meetings/views/MeetingsView", true],
    // a folder whose name only starts like it is not the module
    ["modules/capture/panel/PanelView.tsx", "@/modules/meetingsfolder", false],
  ];

  it("the rules ban each banned specimen and pass each allowed one", () => {
    for (const [file, spec, banned] of SPECIMENS) {
      expect(isForbidden(file, spec), `src/${file} importing "${spec}"`).toBe(banned);
    }
  });

  // The index commands are main's: no file a window's bundle is built from names one or the progress event, so a raw
  // `invoke("index_…")` string or a re-export is caught as well as an import. The ten: the seven and the three of
  // Settings' "Index my meetings" switch (`index_settings_get` is a name the panel's and the card's bundles must not hold).
  it("no file under a declared window's sourceDir names an index command or index:progress", () => {
    const NAMES = /\bindex_(status|scan|rebuild|list|search|meeting|lines|settings_get|settings_set|open_folder)\b|index:progress/;
    for (const w of WINDOWS) {
      for (const file of collectSources(w.dir)) {
        expect(NAMES.test(fs.readFileSync(file, "utf8")), `src/${srcRelative(file)} names an index command`).toBe(false);
      }
    }
  });

  // "Open in…": Rust lists and opens an assistant for the main window only, and the panel only names a key to main.
  // So no file a window's bundle is built from names the two commands, read through every local file a window's own
  // files import, at any depth: a name in a shared view or lib the panel pulls in is caught too, and so is an import
  // nothing uses, which the build's chunk grep cannot see. The commands file names both, or the scan proves nothing.
  it("no file a window's bundle is built from, at any depth, names the assistant commands, and main's commands file does", () => {
    const NAMES = /\bassistant_(open|links_get|notes_read)\b/;
    const fileOf = (rel: string): string | null => {
      for (const end of [".ts", ".tsx", "/index.ts", "/index.tsx", ""]) {
        const f = path.join(SRC, rel + end);
        if (fs.existsSync(f) && fs.statSync(f).isFile()) return f;
      }
      return null;
    };
    for (const w of WINDOWS) {
      const own = collectSources(w.dir);
      const seen = new Set<string>();
      const todo = [...own];
      while (todo.length > 0) {
        const file = todo.pop()!;
        if (seen.has(file)) continue;
        seen.add(file);
        const source = fs.readFileSync(file, "utf8");
        expect(NAMES.test(source), `src/${srcRelative(file)}, in window "${w.label}", names an assistant command`).toBe(false);
        for (const spec of importSpecifiers(source)) {
          const local = resolveLocal(srcRelative(file), spec);
          const next = local === null ? null : fileOf(local);
          if (next !== null) todo.push(next);
        }
      }
      expect(seen.size, `window "${w.label}" reaches no file beyond its own`).toBeGreaterThan(own.length);
    }
    const commands = fs.readFileSync(path.join(SRC, "lib/openInCommands.ts"), "utf8");
    expect(commands).toContain('"assistant_links_get"');
    expect(commands).toContain('"assistant_open"');
  });

  // "Open in…"'s two commands are named in one webview file, lib/openInCommands.ts, which both places that offer it
  // take: Capture's hook, and Meetings' view, which hands the commands to the screen (and so to a meeting's page) as
  // the prop openIn; a view that imports the file and hands nothing in shows no button in the app.
  it("exactly one webview file names assistant_links_get and assistant_open, and Capture's hook and Meetings' view import it", () => {
    const named: string[] = [];
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.(ts|tsx)$/.test(e.name) && /\bassistant_(open|links_get)\b/.test(fs.readFileSync(p, "utf8"))) named.push(srcRelative(p));
      }
    };
    walk(SRC);
    expect(named).toEqual(["lib/openInCommands.ts"]);
    for (const user of ["modules/capture/hooks/useOpenInLinks.ts", "modules/meetings/views/MeetingsView.tsx"]) {
      const targets = importSpecifiers(fs.readFileSync(path.join(SRC, user), "utf8")).map((s) => resolveLocal(user, s));
      expect(targets, user).toContain("lib/openInCommands");
    }
    expect(fs.readFileSync(path.join(SRC, "modules/meetings/views/MeetingsView.tsx"), "utf8"), "MeetingsView hands the commands in").toMatch(/openIn=\{openInCommands\}/);
  });

  // The assistant notes' read is main's alone as well: exactly one webview file names it, the live-notes hook, and
  // the walk above holds that no secondary window reaches it. The panel gets the notes only in the snapshot.
  it("only main's live-notes hook names the read command for the assistant notes", () => {
    const named: string[] = [];
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.(ts|tsx)$/.test(e.name) && fs.readFileSync(p, "utf8").includes("assistant_notes_read")) named.push(srcRelative(p));
      }
    };
    walk(SRC);
    expect(named).toEqual(["modules/capture/hooks/useLiveNotes.ts"]);
  });
});
