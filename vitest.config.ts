import { realpathSync } from "node:fs";
import path from "node:path";
import { defineConfig } from "vitest/config";

// The host app workspace. node_modules is a link to its node_modules (see .github/workflows/test.yml),
// so its parent is the app, and the plugin SDK source sits in packages/plugin/src. The SDK is not built
// in a fresh checkout, so the tests load that TypeScript source under every name an add-on may use.
const app = path.dirname(realpathSync(path.resolve("node_modules")));
const sdk = path.join(app, "packages/plugin/src");
const sdkAliases = [
  { find: /^@(?:amble|getpaseo|lyre)\/plugin$/, replacement: path.join(sdk, "index.ts") },
  { find: /^@(?:amble|getpaseo|lyre)\/plugin\/(server|client)$/, replacement: `${sdk}/$1/index.ts` },
  { find: /^@(?:amble|getpaseo|lyre)\/plugin\/(.+)$/, replacement: `${sdk}/$1.ts` },
];

export default defineConfig({
  resolve: { alias: sdkAliases },
  test: {
    include: ["tests/**/*.test.{ts,tsx}"],
    maxWorkers: 1,
    fileParallelism: false,
    testTimeout: 60_000,
  },
});
