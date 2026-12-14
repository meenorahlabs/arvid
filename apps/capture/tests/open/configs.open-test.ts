// The open build's switch files say what the build relies on. A static check:
// nothing here builds anything. Run only by vitest.open.config.ts.
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, it, expect } from "vitest";

const read = (rel: string) => fs.readFileSync(fileURLToPath(new URL(`../../${rel}`, import.meta.url)), "utf8");

// vite.open.config.ts is read as text: importing it would load the Tailwind
// plugin, which refuses to load inside vitest.
const viteOpen = read("vite.open.config.ts");
const OPEN_EXTENSIONS: string[] = JSON.parse(/OPEN_EXTENSIONS = (\[[^\]]*\])/.exec(viteOpen)?.[1] ?? "null");

describe("open build configs", () => {
  it("OPEN_EXTENSIONS puts the two twin extensions first", () => {
    expect(OPEN_EXTENSIONS.slice(0, 2)).toEqual([".open.ts", ".open.tsx"]);
  });

  it("tsconfig.open.json tries .open before the plain name", () => {
    // One resolver difference remains: for an explicit `./x.ts`, tsc with
    // moduleSuffixes picks x.open.ts while Vite picks x.ts. Never import a
    // twinned file with an extension (the scope checker flags it).
    const cfg = JSON.parse(read("tsconfig.open.json"));
    expect(cfg.compilerOptions.moduleSuffixes).toEqual([".open", ""]);
  });

  it("vite.open.config.ts writes dist-open and resolves the twins", () => {
    expect(viteOpen).toMatch(/outDir: "dist-open"/);
    expect(viteOpen).toMatch(/extensions: OPEN_EXTENSIONS/);
  });

  it("tauri.open.conf.json builds the open frontend, drops yt-dlp/deno and the updater, keeps the product name and version, and has its own app id", () => {
    const conf = JSON.parse(read("tauri.open.conf.json"));
    expect(conf.build.frontendDist).toBe("../dist-open");
    expect(conf.build.beforeBuildCommand).toBe("bun run build:open");
    expect(conf.bundle.macOS.files).toBeNull();
    expect(conf.bundle.createUpdaterArtifacts).toBe(false);
    expect(conf.identifier).toBe("com.meenorah.arvid.open");
    expect(conf).not.toHaveProperty("productName");
    expect(conf).not.toHaveProperty("version");
  });
});
