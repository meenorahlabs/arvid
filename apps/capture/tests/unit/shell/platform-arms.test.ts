import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Structural guard: the platform arms of the Rust shell keep one surface.
//
// src-tauri/src/panel.rs (macOS), panel_win.rs (Windows) and panel_stub.rs
// (everything else) are cfg ALTERNATIVES — lib.rs declares `mod panel;` three
// times, each under its own #[cfg], two of them with #[path]. Exactly one arm
// compiles per target: nothing but pr-rust-windows.yml compiles the Windows arm,
// and NOTHING compiles the Linux stub before merge — this guard is the stub's
// only check. So the likeliest silent break is surface drift: a `pub fn` or
// #[tauri::command] added to panel.rs and called as `panel::X` from lib.rs or
// shell.rs, but not added to the other arms — green on the Mac, and the Windows
// release fails. capture-core has the same shape one crate over:
// system_audio.rs's cfg(windows) arm calls `system_audio_win::start`, and
// system_audio_win.rs (cfg(windows) only) calls into system_pcm.rs; neither edge
// is compiled on macOS.
//
// The cfg rule: a `panel::X` referenced under a #[cfg(target_os = "macos")]
// block is still required in every arm. The way out is a one-line no-op in the
// other arms, never an allowlist here — the arms' contract is "the same
// surface", and parsing cfg scope with regexes is fragile.
//
// Why a vitest file and not a cargo test: it needs no compiler, runs on every
// PR inside pr-js in seconds and under the laptop `npm test` habit, follows the
// structural-guard pattern of panel-imports.test.ts and capabilities.test.ts
// (read source files from disk, scan with regexes), and adds no Rust
// dev-dependency, so Cargo.lock does not move.
//
// Limits: it checks names only — a changed signature, a private method, a
// cfg-gated declaration inside an arm all pass here and fall to the Windows
// compile — and `use crate::panel as p` and nested import groups are not
// followed.

const TAURI_SRC = fileURLToPath(new URL("../../../src-tauri/src", import.meta.url));
const CORE_SRC = fileURLToPath(new URL("../../../../../crates/capture-core/src", import.meta.url));

const read = (dir: string, file: string) => fs.readFileSync(path.join(dir, file), "utf8");

const IDENT = "[A-Za-z_][A-Za-z0-9_]*";

/** The name references() reports for a glob import `mod::*`. */
const GLOB = "*";
const globMessage = (file: string, mod: string) =>
  `${file}: glob import of ${mod} defeats the surface guard — name the items`;

/** Drop `/* … *\/` block comments (non-greedy, multi-line; replaced by their
 *  newlines so line numbers hold), then `//`, `///` and `//!` comments to end
 *  of line. A doc comment that says "mirrors sidecar::sidecar_path()" is prose,
 *  not a call — counting it would demand a declaration for a name nothing uses.
 *  A `//` or `/*` inside a string literal is read as a comment too; acceptable
 *  collateral, as no such literal is in these files today. */
function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ""))
    .split("\n")
    .map((line) => {
      const i = line.indexOf("//");
      return i === -1 ? line : line.slice(0, i);
    })
    .join("\n");
}

/** Every NAME used as `mod::NAME` (or imported as `mod::{A, B as C}`), comments
 *  stripped; a glob `mod::*` is reported as the name `*`. The lookbehind is what
 *  keeps a foreign path from counting: `tauri_nspanel::init` (no boundary inside
 *  `nspanel`) and `tauri_nspanel::panel::Foo` (`panel` preceded by `::`) do not;
 *  `panel::x`, `crate::panel::x`, `self::panel::x` and `super::panel::x` do. */
function references(source: string, mod: string): Set<string> {
  const code = stripComments(source);
  const anchor = `(?<![\\w:])(?:(?:crate|self|super)::)?${mod}::`;
  const names = new Set<string>();
  for (const m of code.matchAll(new RegExp(`${anchor}(${IDENT}|\\*)`, "g"))) names.add(m[1]);
  for (const m of code.matchAll(new RegExp(`${anchor}\\{([^}]*)\\}`, "g"))) {
    for (const item of m[1].split(",")) {
      const name = item.trim().split(/\s+as\s+/)[0];
      if (name === GLOB || (new RegExp(`^${IDENT}$`).test(name) && name !== "self")) names.add(name);
    }
  }
  return names;
}

const DECL = new RegExp(
  `^\\s*pub(?:\\((?:crate|super)\\))?\\s+(?:(?:const|async|unsafe|extern\\s+"[^"]*")\\s+)*` +
    `(?:fn|const|static|struct|enum|type|trait|mod)\\s+(${IDENT})`,
  "gm",
);
/** A single-name re-export `pub use a::b::NAME;`. Grouped re-exports
 *  (`pub use a::{B, C};`) and renamed ones (`as`) are out of scope. */
const REEXPORT = new RegExp(`^\\s*pub(?:\\((?:crate|super)\\))?\\s+use\\s+[\\w:]*::(${IDENT})\\s*;`, "gm");

/** Names a file makes visible to its crate. A multi-line signature is fine —
 *  the name sits on the `fn` line. */
function declarations(source: string): Set<string> {
  const code = stripComments(source);
  return new Set([...code.matchAll(DECL), ...code.matchAll(REEXPORT)].map((m) => m[1]));
}

const COMMAND_FN = new RegExp(`^\\s*pub(?:\\((?:crate|super)\\))?\\s+(?:async\\s+)?fn\\s+(${IDENT})`);

/** `pub fn NAME`s (async and `pub(crate)` too) whose attribute run — the
 *  non-blank lines directly above, comments stripped, other #[...] attributes
 *  allowed — contains #[tauri::command], on one line or spread over several
 *  (`#[tauri::command(` … `)]`). Walking up, lines are gathered until one starts
 *  with `#[`, and the joined attribute is tested; a line that cannot belong to an
 *  attribute (the first one not ending in `]`, or one ending in `;`, `{`, `}`)
 *  ends the run. */
function commands(source: string): Set<string> {
  const lines = stripComments(source).split("\n");
  const out = new Set<string>();
  lines.forEach((line, i) => {
    const fn = COMMAND_FN.exec(line);
    if (!fn) return;
    let attr: string[] = [];
    for (let j = i - 1; j >= 0; j--) {
      const prev = lines[j].trim();
      if (prev === "") continue;
      if (attr.length === 0 && !prev.endsWith("]")) return;
      if (attr.length > 0 && /[;{}]$/.test(prev)) return;
      attr.unshift(prev);
      if (!prev.startsWith("#[")) continue;
      if (/^#\[tauri::command\s*[\](]/.test(attr.join(" "))) {
        out.add(fn[1]);
        return;
      }
      attr = [];
    }
  });
  return out;
}

/** The files lib.rs selects as `mod panel;`: a bare declaration is panel.rs, a
 *  #[path = "x.rs"] directly above (other attributes between allowed) names the
 *  arm. Read from lib.rs rather than listed here so a fourth arm is covered the
 *  moment it is declared, and a renamed arm fails the count, not silently. */
function panelArms(libSource: string): string[] {
  const lines = stripComments(libSource).split("\n");
  const arms: string[] = [];
  lines.forEach((line, i) => {
    if (!/^\s*mod\s+panel\s*;/.test(line)) return;
    let file = "panel.rs";
    for (let j = i - 1; j >= 0; j--) {
      const prev = lines[j].trim();
      if (prev === "") continue;
      const p = /^#\[path\s*=\s*"([^"]+)"\]$/.exec(prev);
      if (p) {
        file = p[1];
        break;
      }
      if (!prev.startsWith("#[")) break;
    }
    arms.push(file);
  });
  return arms;
}

const sorted = (s: Iterable<string>) => [...s].sort();
const minus = (a: Set<string>, b: Set<string>) => sorted([...a].filter((x) => !b.has(x)));

describe("platform arms keep one surface", () => {
  const LIB = read(TAURI_SRC, "lib.rs");
  const ARMS = panelArms(LIB);

  it("lib.rs selects exactly the three panel arms, and each exists and declares a #[tauri::command]", () => {
    expect(sorted(ARMS), "src-tauri/src/lib.rs `mod panel;` selections").toEqual([
      "panel.rs",
      "panel_stub.rs",
      "panel_win.rs",
    ]);
    for (const arm of ARMS) {
      expect(fs.existsSync(path.join(TAURI_SRC, arm)), `src-tauri/src/${arm} missing`).toBe(true);
      expect(
        commands(read(TAURI_SRC, arm)).size,
        `src-tauri/src/${arm} declares no #[tauri::command] — the scan found nothing`,
      ).toBeGreaterThanOrEqual(1);
    }
  });

  it("every panel::NAME used by the crate's other files is declared in every arm", () => {
    // The user list is the directory, so a new file is covered unedited.
    const users = fs.readdirSync(TAURI_SRC).filter((f) => f.endsWith(".rs") && !ARMS.includes(f));
    const used = new Map<string, string[]>();
    const globs: string[] = [];
    for (const file of users) {
      for (const name of references(read(TAURI_SRC, file), "panel")) {
        if (name === GLOB) globs.push(globMessage(`src-tauri/src/${file}`, "panel"));
        else used.set(name, [...(used.get(name) ?? []), file]);
      }
    }
    expect(used.size, "no panel::NAME references found in src-tauri/src").toBeGreaterThanOrEqual(5);
    // One report for all arms, so a name missing from several is named in each.
    const gaps = [
      ...globs,
      ...ARMS.flatMap((arm) => {
        const declared = declarations(read(TAURI_SRC, arm));
        return sorted(used.keys())
          .filter((n) => !declared.has(n))
          .map((n) => `src-tauri/src/${arm} does not declare ${n} (used in ${used.get(n)!.join(", ")})`);
      }),
    ];
    expect(gaps, gaps.join("; ")).toEqual([]);
  });

  it("the three arms declare the same #[tauri::command] set", () => {
    const sets = ARMS.map((arm) => [arm, commands(read(TAURI_SRC, arm))] as const);
    const union = new Set(sets.flatMap(([, s]) => [...s]));
    // One report for all arms, so the message names every arm that differs,
    // not just the first one iterated.
    const diffs = sets.flatMap(([arm, set]) => {
      const missing = minus(union, set);
      const only = sorted([...set].filter((n) => sets.some(([a, s]) => a !== arm && !s.has(n))));
      const parts = [
        ...(missing.length ? [`missing [${missing.join(", ")}]`] : []),
        ...(only.length ? [`not in every other arm [${only.join(", ")}]`] : []),
      ];
      return parts.length ? [`src-tauri/src/${arm}: ${parts.join(", ")}`] : [];
    });
    expect(diffs, `#[tauri::command] sets differ — ${diffs.join("; ")}`).toEqual([]);
  });

  describe("capture-core's Windows edges", () => {
    const WIN = "system_audio_win.rs";
    const files = fs.readdirSync(CORE_SRC).filter((f) => f.endsWith(".rs"));

    it("every system_audio_win::NAME used elsewhere in capture-core is declared in system_audio_win.rs", () => {
      const declared = declarations(read(CORE_SRC, WIN));
      let count = 0;
      const gaps: string[] = [];
      for (const file of files.filter((f) => f !== WIN)) {
        for (const name of references(read(CORE_SRC, file), "system_audio_win")) {
          count++;
          if (name === GLOB) gaps.push(globMessage(`crates/capture-core/src/${file}`, "system_audio_win"));
          else if (!declared.has(name)) {
            gaps.push(`crates/capture-core/src/${file} uses system_audio_win::${name}, not declared in ${WIN}`);
          }
        }
      }
      expect(count, `no system_audio_win:: references found in capture-core`).toBeGreaterThanOrEqual(1);
      expect(gaps, gaps.join("; ")).toEqual([]);
    });

    it("every sibling-module NAME used by system_audio_win.rs is declared in that sibling", () => {
      const win = read(CORE_SRC, WIN);
      // The sibling list is the directory, so a new module is covered unedited.
      const siblings = files.filter((f) => f !== "lib.rs" && f !== WIN);
      let count = 0;
      for (const file of siblings) {
        const mod = file.replace(/\.rs$/, "");
        const declared = declarations(read(CORE_SRC, file));
        const used = references(win, mod);
        count += used.size;
        expect(used.has(GLOB), globMessage(`crates/capture-core/src/${WIN}`, mod)).toBe(false);
        const missing = sorted(used).filter((n) => !declared.has(n));
        expect(
          missing,
          `${WIN} uses ${missing.map((n) => `${mod}::${n}`).join(", ")}, not declared in ${file}`,
        ).toEqual([]);
      }
      expect(count, `${WIN} references no sibling module — the scan found nothing`).toBeGreaterThanOrEqual(1);
    });
  });

  // [Rust source, module, names it references]
  const SPECIMENS: ReadonlyArray<[source: string, mod: string, names: string[]]> = [
    ["    let builder = builder.plugin(tauri_nspanel::init());", "panel", []],
    ["            panel::show_main(app);", "panel", ["show_main"]],
    ["let _ = app.emit_to(crate::panel::MAIN_LABEL, E, p);", "panel", ["MAIN_LABEL"]],
    ["self::panel::x();", "panel", ["x"]],
    ["let p = tauri_nspanel::panel::Foo::new();", "panel", []],
    ["let s = tauri_plugin_shell::sidecar::Foo;", "sidecar", []],
    ["use crate::panel::*;", "panel", ["*"]],
    ["// panel::ghost", "panel", []],
    ["/// see panel::ghost", "panel", []],
    ["//! panel::ghost", "panel", []],
    ["/* panel::ghost */", "panel", []],
    ["/* multi\nline panel::ghost */", "panel", []],
    ['const EVENT: &str = "panel:show-main";', "panel", []],
    ["let x = 1; // panel::note", "panel", []],
    ["use crate::system_pcm::{self, LinearResampler, Stats as S};", "system_pcm", ["LinearResampler", "Stats"]],
    ["use crate::system_audio::SYSTEM_STATUS_EVENT;", "system_audio", ["SYSTEM_STATUS_EVENT"]],
  ];

  it("the reference scan and comment stripper read each specimen as written", () => {
    for (const [source, mod, names] of SPECIMENS) {
      expect(sorted(references(source, mod)), `references(${JSON.stringify(source)}, "${mod}")`).toEqual(
        sorted(names),
      );
    }
  });

  // [Rust source, names it declares]
  const DECL_SPECIMENS: ReadonlyArray<[source: string, names: string[]]> = [
    ["pub async fn a() {}", ["a"]],
    ["pub(crate) async fn b(x: u8) {}", ["b"]],
    ["pub const fn c() -> u8 { 0 }", ["c"]],
    ["pub unsafe fn d() {}", ["d"]],
    ['pub extern "C" fn e() {}', ["e"]],
    ["pub const MAIN_LABEL: &str = \"main\";", ["MAIN_LABEL"]],
    ["pub(crate) use crate::x::Foo;", ["Foo"]],
    ["pub use crate::x::{A, B};", []],
    ["fn private() {}", []],
    ["/* pub fn ghost() {} */", []],
  ];

  it("the declaration scan reads each specimen as written", () => {
    for (const [source, names] of DECL_SPECIMENS) {
      expect(sorted(declarations(source)), `declarations(${JSON.stringify(source)})`).toEqual(sorted(names));
    }
  });

  // [Rust source, #[tauri::command] names it declares]
  const COMMAND_SPECIMENS: ReadonlyArray<[source: string, names: string[]]> = [
    ["#[tauri::command]\npub fn a(app: AppHandle) {}", ["a"]],
    ["#[tauri::command] // note\npub(crate) async fn c() {}", ["c"]],
    ["#[tauri::command]\n#[cfg(debug_assertions)]\npub fn k() {}", ["k"]],
    ['#[tauri::command(\n    rename_all = "snake_case"\n)]\npub fn m() {}', ["m"]],
    ["#[tauri::command]\nfn private() {}", []],
    ["#[cfg(debug_assertions)]\npub fn plain() {}", []],
    ["}\npub fn after() {}", []],
    ["/* #[tauri::command]\npub fn ghost(_app: AppHandle) {} */", []],
  ];

  it("the command scan reads each specimen as written", () => {
    for (const [source, names] of COMMAND_SPECIMENS) {
      expect(sorted(commands(source)), `commands(${JSON.stringify(source)})`).toEqual(sorted(names));
    }
  });
});
