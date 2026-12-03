import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const plugin = (p: string) =>
  fileURLToPath(new URL(`../../packages/plugin/src/${p}`, import.meta.url));

// The daemon resolves the plugin SDK specifiers itself; tests point them at the SDK source.
export default defineConfig({
  resolve: {
    alias: [
      { find: /^@lyre\/plugin\/server$/, replacement: plugin("server/index.ts") },
      { find: /^@lyre\/plugin$/, replacement: plugin("index.ts") },
    ],
  },
  test: { include: ["tests/**/*.test.ts"], maxWorkers: 1, fileParallelism: false },
});
