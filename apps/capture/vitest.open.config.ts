import { mergeConfig } from "vitest/config";
import base from "./vitest.config";
import { OPEN_EXTENSIONS } from "./vite.open.config";
import { createTapPlugin } from "./createTap.vite";

// The open build's tests: the base config (pool, worker floor) with the open
// resolver. mergeConfig JOINS the include lists, so an unfiltered run in the
// full repo also runs the base include (and the closed sync/Help tests fail
// there); use the filtered command in AGENTS.md. Test files named on the
// command line are run too.
export default mergeConfig(base, {
  resolve: { extensions: OPEN_EXTENSIONS },
  plugins: [createTapPlugin()],
  define: {
    __ARVID_MEETINGS_ROOT__: JSON.stringify("Arvid"),
    __ARVID_PLUGIN__: JSON.stringify({ page: "https://arvid.help/plugin", name: "Arvid", marketplace: "" }),
  },
  test: {
    include: ["tests/open/**/*.open-test.ts", "tests/open/**/*.open-test.tsx"],
  },
});
