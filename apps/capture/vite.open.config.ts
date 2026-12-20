import { defineConfig, mergeConfig } from "vite";
import base from "./vite.config";
import { createTapPlugin } from "./createTap.vite";
import { meetingsRootFor, pluginFor } from "./edition.vite";

// The open build: a file `X.open.ts(x)` beside `X.ts(x)` replaces it. Vite's
// default extensions with the two twin extensions in front; tsconfig.open.json
// (moduleSuffixes) is the one other place that spells this order. The base
// config sets no resolve.extensions (mergeConfig would concatenate them).
export const OPEN_EXTENSIONS = [".open.ts", ".open.tsx", ".mjs", ".js", ".mts", ".ts", ".jsx", ".tsx", ".json"];

// Its own output folder, so it can never replace the full build's dist/. The
// meetings folder comes from ARVID_EDITION (unset or empty: Arvid; staging:
// Arvid Staging; anything else stops the build), read here and nowhere else. The
// edition also gives the plugin's page and name, and with the release's ARVID_PLUGIN_OWNER its marketplace name.
export default defineConfig(async (env) =>
  mergeConfig(await base(env), {
    define: {
      __ARVID_MEETINGS_ROOT__: JSON.stringify(meetingsRootFor(process.env.ARVID_EDITION)),
      __ARVID_PLUGIN__: JSON.stringify(pluginFor(process.env.ARVID_EDITION, process.env.ARVID_PLUGIN_OWNER)),
    },
    resolve: { extensions: OPEN_EXTENSIONS },
    plugins: [createTapPlugin()],
    build: { outDir: "dist-open" },
  }),
);
