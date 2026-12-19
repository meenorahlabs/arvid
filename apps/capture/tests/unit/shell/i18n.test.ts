// @vitest-environment jsdom
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it } from "vitest";
import { en } from "@/shell/i18n/en";
import { nb } from "@/shell/i18n/nb";
import {
  DEFAULT_LOCALE,
  LOCALE_STORAGE_KEY,
  clearStoredLocale,
  detectLocale,
  isLocale,
  makeT,
  persistLocale,
  readLocaleChoice,
  readStoredLocale,
  resolveInitialLocale,
  translate,
  type Locale,
} from "@/shell/i18n";

// Shell i18n (plan D2 / D8). Three guarantees: every key the shell's source
// references exists in the authored locale (a static scan, so a deleted key is
// red here as well as at tsc); `nb` has every key of `en`, in its order, each
// filled and with `en`'s placeholders; and the
// navigator.language → locale mapping is exactly D8's table, persisted under
// `arvid.locale` (§5.2).

// jsdom replaces the URL global, so resolve through Node's own parser first.
const SHELL_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../src/shell");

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

/** Every `t("key")` / `t('key')` call site under src/shell. */
function referencedKeys(): Array<{ file: string; key: string }> {
  const refs: Array<{ file: string; key: string }> = [];
  for (const file of collectSources(SHELL_DIR)) {
    const source = fs.readFileSync(file, "utf8");
    const re = /\bt\(\s*["']([^"']+)["']/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(source)) !== null) {
      refs.push({ file: path.relative(SHELL_DIR, file), key: m[1] });
    }
  }
  return refs;
}

/** Module copy (P3b). Every module's keys live in en.ts under `<id>.`; the
 *  module references them as string literals — `t("capture.x")`, or a key held
 *  in a lookup table — so the inventory is checked BOTH ways: a literal with no
 *  key is a raw key on screen, and a key with no literal is a string that fell
 *  out of the UI during extraction. Module ids come from the directory listing,
 *  not the registry, so this file imports no module (and no Tauri). */
const MODULES_DIR = path.resolve(SHELL_DIR, "../modules");
const moduleIds = fs.existsSync(MODULES_DIR)
  ? fs.readdirSync(MODULES_DIR, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name)
  : [];

/** Keys owned by a closed file. The open build has no such file, so the keys
 *  nothing renders there are skipped; in the full repo the file exists and the
 *  check below is unchanged. */
const CLOSED_OWNERS: Record<string, RegExp> = {
  "modules/capture/views/LinkView.tsx": /^capture\.link\./,
  "modules/capture/panel/PanelAssist.tsx": /^capture\.panel\.assist/,
  // The gateway seam; the open build has its own twin, which asks for the AI hint instead.
  "modules/capture/activity/pipelineSeam.ts": /^capture\.setup\.startDisabledTitle$/,
};
const absentOwners = Object.entries(CLOSED_OWNERS)
  .filter(([file]) => !fs.existsSync(path.join(SHELL_DIR, "..", file)))
  .map(([, re]) => re);

/** Source with `/* … *​/` and `// …` comments blanked, so a key named only in a
 *  comment does not count as referenced. Regex-level, not a parser: a `//`
 *  inside a string literal would blank the rest of that line, which no module
 *  file does today (a URL would). */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
}

/** Every `"<prefix>.…"` string literal under `dir`, comments excluded. */
function keyLiterals(dir: string, prefix: string): Map<string, string[]> {
  const found = new Map<string, string[]>();
  const re = new RegExp(`["'](${prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\.[A-Za-z0-9_.]+)["']`, "g");
  for (const file of collectSources(dir)) {
    const source = stripComments(fs.readFileSync(file, "utf8"));
    let m: RegExpExecArray | null;
    while ((m = re.exec(source)) !== null) {
      const files = found.get(m[1]) ?? [];
      files.push(path.relative(dir, file));
      found.set(m[1], files);
    }
  }
  return found;
}

/** The shell files a secondary window's bundle may reach: services.tsx (and
 *  what it re-exports from i18n/) plus the types-only contract. */
const PANEL_REACHABLE = [
  ...collectSources(path.join(SHELL_DIR, "i18n")),
  path.join(SHELL_DIR, "services.tsx"),
  path.join(SHELL_DIR, "contract.ts"),
];

describe("shell i18n", () => {
  it("nothing a secondary window can reach (i18n/**, services, contract) imports Tauri", () => {
    // The panel's capability is events-only (capabilities/panel.json): a Tauri
    // call from `t` would fail silently in that webview. panel-imports.test.ts
    // scans direct specifiers only, so the transitive promise is pinned here.
    expect(PANEL_REACHABLE.length).toBeGreaterThanOrEqual(3);
    for (const file of PANEL_REACHABLE) {
      expect(fs.existsSync(file), file).toBe(true);
      const source = fs.readFileSync(file, "utf8");
      expect(/@tauri-apps\//.test(source), `${path.relative(SHELL_DIR, file)} references @tauri-apps`).toBe(false);
    }
  });

  it("every key the shell references resolves in en", () => {
    const refs = referencedKeys();
    expect(refs.length, "the scan found no t(...) call site — the check would be vacuous").toBeGreaterThanOrEqual(1);
    for (const { file, key } of refs) {
      expect(key in en, `src/shell/${file} references "${key}", which is not in i18n/en.ts`).toBe(true);
    }
  });

  describe("module copy: en.ts and src/modules/<id> agree both ways", () => {
    it("finds at least one module folder", () => {
      expect(moduleIds.length).toBeGreaterThanOrEqual(1);
    });

    // The code the modules share (src/lib, src/components) may draw a module's words: "Open in…" is drawn by
    // components/blocks/open-in-menu.tsx and its messages built by lib/assistantLink.ts, for Capture's notes bar and
    // Meetings' page alike. A key literal there counts as referenced for its module, and must be in en as well.
    const SHARED_DIRS = [path.resolve(SHELL_DIR, "../lib"), path.resolve(SHELL_DIR, "../components")];
    for (const id of moduleIds) {
      const referenced = keyLiterals(path.join(MODULES_DIR, id), id);
      for (const dir of SHARED_DIRS) {
        for (const [key, files] of keyLiterals(dir, id)) {
          referenced.set(key, [...(referenced.get(key) ?? []), ...files.map((f) => `../../${path.basename(dir)}/${f}`)]);
        }
      }
      const declared = Object.keys(en).filter((k) => k.startsWith(`${id}.`) && !absentOwners.some((re) => re.test(k)));

      it(`${id}: references at least one of its keys (else the checks below are vacuous)`, () => {
        expect(referenced.size).toBeGreaterThanOrEqual(1);
      });

      it(`${id}: every key literal under src/modules/${id}, src/lib and src/components is in en`, () => {
        for (const [key, files] of referenced) {
          expect(key in en, `src/modules/${id}/${files[0]} references "${key}", which is not in i18n/en.ts`).toBe(true);
        }
      });

      it(`${id}: every "${id}." key in en is referenced under src/modules/${id}, src/lib or src/components (a key nothing renders is a string lost from the UI)`, () => {
        expect(declared.length).toBeGreaterThanOrEqual(1);
        for (const key of declared) {
          expect(referenced.has(key), `i18n/en.ts has "${key}" but nothing under src/modules/${id}, src/lib or src/components references it`).toBe(true);
        }
      });
    }
  });

  describe("nb (registered)", () => {
    const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

    it("is used for the nb locale", () => {
      expect(makeT("nb")("shell.unknownRoute", { module: "x" })).toBe("Ingen visning for x.");
      expect(translate("nb", "shell.settings.done")).toBe(nb["shell.settings.done"]);
    });

    it("has exactly en's keys, in en's order", () => {
      expect(Object.keys(nb)).toEqual(Object.keys(en));
    });

    it("every line is filled and has en's placeholders", () => {
      for (const key of Object.keys(en) as Array<keyof typeof en>) {
        expect(nb[key].trim().length, `nb "${key}" is empty`).toBeGreaterThan(0);
        expect(placeholders(nb[key]), `nb "${key}" has other placeholders than en`).toEqual(placeholders(en[key]));
      }
    });
  });

  it("interpolates {params} and leaves an unknown placeholder visible", () => {
    expect(translate("en", "shell.unknownRoute", { module: "voice" })).toBe("No view for voice.");
    expect(translate("en", "shell.unknownRoute")).toBe("No view for {module}.");
    expect(translate("en", "shell.unknownRoute", { other: 1 })).toBe("No view for {module}.");
  });

  it("makeT binds the locale", () => {
    expect(makeT("en")("shell.wordmark")).toBe("Arvid");
  });

  describe("detectLocale (plan D8)", () => {
    const TABLE: ReadonlyArray<[tag: string | undefined | null, want: Locale]> = [
      ["nb-NO", "nb"],
      ["nb", "nb"],
      ["nn-NO", "nb"],
      ["no", "nb"],
      ["NB-no", "nb"],
      ["nb_NO", "nb"],
      ["en-GB", "en"],
      ["en-US", "en"],
      ["en", "en"],
      ["de-DE", "en"],
      ["sv-SE", "en"],
      ["da", "en"],
      ["", "en"],
      [undefined, "en"],
      [null, "en"],
    ];
    for (const [tag, want] of TABLE) {
      it(`${JSON.stringify(tag)} → ${want}`, () => {
        expect(detectLocale(tag)).toBe(want);
      });
    }
    it("the default locale is en", () => {
      expect(DEFAULT_LOCALE).toBe("en");
    });
  });

  describe("persistence", () => {
    beforeEach(() => localStorage.clear());

    it("uses the shell key convention arvid.<name> (§5.2)", () => {
      expect(LOCALE_STORAGE_KEY).toBe("arvid.locale");
    });

    it("persistLocale writes the key and readStoredLocale reads it back", () => {
      expect(readStoredLocale()).toBeNull();
      persistLocale("nb");
      expect(localStorage.getItem("arvid.locale")).toBe("nb");
      expect(readStoredLocale()).toBe("nb");
    });

    it("a stored choice wins over navigator.language", () => {
      expect(detectLocale(navigator.language)).toBe("en"); // jsdom reports en-US
      persistLocale("nb");
      expect(resolveInitialLocale()).toBe("nb");
    });

    it("garbage in storage is ignored and detection takes over", () => {
      localStorage.setItem("arvid.locale", "xx");
      expect(readStoredLocale()).toBeNull();
      expect(resolveInitialLocale()).toBe(detectLocale(navigator.language));
    });

    it("readLocaleChoice is auto with nothing stored, and clearStoredLocale goes back to auto", () => {
      expect(readLocaleChoice()).toBe("auto");
      persistLocale("nb");
      expect(readLocaleChoice()).toBe("nb");
      clearStoredLocale();
      expect(localStorage.getItem("arvid.locale")).toBeNull();
      expect(readLocaleChoice()).toBe("auto");
      expect(resolveInitialLocale()).toBe(detectLocale(navigator.language));
    });

    it("isLocale accepts only shipped locale ids", () => {
      expect(isLocale("en")).toBe(true);
      expect(isLocale("nb")).toBe(true);
      expect(isLocale("nn")).toBe(false);
      expect(isLocale(null)).toBe(false);
    });
  });
});
