import { realpathSync } from "node:fs";
import path from "node:path";
import { defineConfig } from "vitest/config";

// Add-on source imports the plugin SDK as @lyre/plugin. The host ships it as the workspace
// package @getpaseo/plugin, which is not built in a fresh checkout, so load its TypeScript source.
// node_modules is a link to the host's app/node_modules (see .github/workflows/test.yml).
const sdk = path.join(realpathSync(path.resolve("node_modules/@getpaseo/plugin")), "src");
const sdkEntry = (subpath: string) => path.join(sdk, subpath, "index.ts");

export default defineConfig({
  resolve: {
    alias: [
      { find: /^@lyre\/plugin$/, replacement: sdkEntry("") },
      { find: /^@lyre\/plugin\/(server|client)$/, replacement: `${sdk}/$1/index.ts` },
    ],
  },
  test: {
    include: ["tests/**/*.test.{ts,tsx}"],
    maxWorkers: 1,
    fileParallelism: false,
    testTimeout: 60_000,
  },
});
