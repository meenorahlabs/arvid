import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import { fileURLToPath, URL } from "node:url";
import os from "node:os";

// Vitest config — pure unit tests for now (node env). Flip individual files
// to jsdom via /* @vitest-environment jsdom */ pragma when components arrive.
export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts", "tests/**/*.test.tsx"],
    globals: true,
    // vmForks pool runs each file in a real VM context; required on Node ≥25
    // where globalThis.localStorage stubs bleed into the jsdom environment
    // when using the default forks pool.
    pool: "vmForks",
    // vitest's default is CPUs − 1. At exactly ONE worker vmForks batches every
    // file whose environment matches the first-sorted file into one VM context
    // and one module cache — the 2026-09-17 `pr-js` red on the 2-CPU runner (a
    // later file's vi.mock could not displace the plugin an earlier file had
    // loaded), and a ~375-test cliff for the jsdom half if a .tsx test ever
    // becomes the largest file. 2 is the floor that keeps per-file contexts
    // everywhere (AGENTS.md, CI).
    maxWorkers: Math.max(2, os.availableParallelism() - 1),
  },
});
