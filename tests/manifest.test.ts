import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { expect, it, vi } from "vitest";

vi.mock("../client/screen", () => ({ OrganizationScreen: () => null }));

const root = path.resolve(import.meta.dirname, "..");
const read = (name: string) => JSON.parse(readFileSync(path.join(root, name), "utf8"));
const manifest = read("amble-plugin.json");
const pkg = read("package.json");

it("manifest names the add-on and points at an icon that ships", () => {
  expect(manifest.id).toBe("amble-organization");
  expect(manifest.id).toMatch(/^[a-z0-9][a-z0-9-]*$/);
  expect(manifest.name).toBe("Amble Organization");
  expect(manifest.category).toBe("addon");
  expect(manifest.description.length).toBeGreaterThan(10);
  expect(existsSync(path.join(root, manifest.icon))).toBe(true);
});

it("manifest version ranges are well formed", () => {
  expect(manifest.requirements.paseo).toMatch(/^>=\d+\.\d+\.\d+/);
  expect(manifest.requirements.lyre).toMatch(/^>=\d+\.\d+\.\d+/);
});

it("package.json ships both entry points, the licence and the code directories", () => {
  expect(pkg.type).toBe("module");
  expect(pkg.license).toBe("Apache-2.0");
  for (const entry of [
    "amble-plugin.json",
    "index.client.tsx",
    "index.server.ts",
    "client",
    "server",
    "shared",
    "assets",
    "LICENSE",
  ]) {
    expect(pkg.files, entry).toContain(entry);
    expect(existsSync(path.join(root, entry)), entry).toBe(true);
  }
  for (const file of pkg.files as string[]) expect(file).not.toMatch(/tests|node_modules/);
});

it("peer dependencies name the host SDK and runtime ranges", () => {
  expect(Object.keys(pkg.peerDependencies).sort()).toEqual([
    "@amble/plugin",
    "react",
    "react-native",
    "zod",
  ]);
});

it("package declares a test script that runs vitest", () => {
  expect(pkg.scripts?.test).toMatch(/vitest/);
});

it("the client entry registers one screen and one command that opens it, and unregisters in reverse", async () => {
  const { default: contribute } = await import("../index.client");
  const order: string[] = [];
  const screens: { id: string }[] = [];
  const items: { id: string; onSelect: (a: unknown) => void }[] = [];
  const client = {
    addScreen: (s: { id: string }) => (screens.push(s), () => order.push("screen")),
    addCommandCenterItem: (c: { id: string; onSelect: (a: unknown) => void }) => (
      items.push(c), () => order.push("command")
    ),
  };
  const cleanup = (await contribute(client as never)) as () => Promise<void>;
  expect(screens.map((s) => s.id)).toEqual(["organization"]);
  expect(items.map((i) => i.id)).toEqual(["open-organization"]);
  const openScreen = vi.fn();
  items[0].onSelect({ openScreen });
  expect(openScreen).toHaveBeenCalledWith({ screenId: "organization" });
  await cleanup();
  expect(order).toEqual(["command", "screen"]);
});
