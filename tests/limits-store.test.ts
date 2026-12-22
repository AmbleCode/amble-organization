import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createService, type Actor } from "../server/service";
import { createStore } from "../server/store";

let dir: string;
let clock = new Date("2026-11-20T12:00:00Z");
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "amble-org-limits-"));
  clock = new Date("2026-11-20T12:00:00Z");
});
afterEach(() => rm(dir, { recursive: true, force: true }));
const owner: Actor = { type: "owner" };
const make = () => createService(createStore(dir), () => clock);
const code = (p: Promise<unknown>) =>
  p.then(
    () => "ok",
    (e: Error) => e.message.split(":")[0],
  );

async function one() {
  const service = make();
  const org = await service.createOrganization({
    name: "A",
    autonomy: "within-budget",
    ceoBotId: "ceo",
  });
  return { service, org, ceo: org.roles[0] };
}

it("setBudget stores only the budget fields, so a full RPC input cannot break the file", async () => {
  const { service, org, ceo } = await one();
  const input = {
    orgId: org.id,
    roleId: ceo.id,
    period: "day" as const,
    tokens: 10,
    costUsd: null,
  };
  await service.setBudget(org.id, input);
  const stored = (await service.snapshot()).orgs[0].budgets[0];
  expect(stored).toEqual({
    roleId: ceo.id,
    period: "day",
    tokens: 10,
    costUsd: null,
    advisory: true,
  });
  expect(
    Object.keys(
      JSON.parse(await readFile(path.join(dir, "organizations.json"), "utf8")).orgs[0].budgets[0],
    ).sort(),
  ).toEqual(["advisory", "costUsd", "period", "roleId", "tokens"]);
});

it("setBudget replaces a role's budget and clears it when both limits are null", async () => {
  const { service, org, ceo } = await one();
  await service.setBudget(org.id, { roleId: ceo.id, period: "day", tokens: 10, costUsd: null });
  await service.setBudget(org.id, { roleId: ceo.id, period: "month", tokens: null, costUsd: 3 });
  expect((await service.snapshot()).orgs[0].budgets).toHaveLength(1);
  expect((await service.snapshot()).orgs[0].budgets[0].period).toBe("month");
  await service.setBudget(org.id, { roleId: ceo.id, period: "month", tokens: null, costUsd: null });
  expect((await service.snapshot()).orgs[0].budgets).toEqual([]);
  expect(
    await code(
      service.setBudget(org.id, { roleId: "ghost", period: "day", tokens: 1, costUsd: null }),
    ),
  ).toBe("ROLE_NOT_FOUND");
});

it("caps Organizations at 20", async () => {
  const service = make();
  for (let i = 0; i < 20; i++)
    await service.createOrganization({
      name: `O${i}`,
      autonomy: "within-budget",
      ceoBotId: `ceo-${i}`,
    });
  expect(
    await code(
      service.createOrganization({ name: "21", autonomy: "within-budget", ceoBotId: "ceo-21" }),
    ),
  ).toBe("ORG_LIMIT");
});

it("caps roles at 200 per Organization", async () => {
  const { service, org, ceo } = await one();
  for (let i = 1; i < 200; i++)
    await service.addRole(org.id, owner, {
      parentId: ceo.id,
      kind: "coordinator",
      botId: `b${i}`,
      title: `R${i}`,
    });
  expect(
    await code(
      service.addRole(org.id, owner, {
        parentId: ceo.id,
        kind: "worker",
        botId: "b200",
        title: "x",
      }),
    ),
  ).toBe("ORG_LIMIT");
}, 120_000);

it("refuses unknown organizations, roles, goals and parent goals", async () => {
  const { service, org, ceo } = await one();
  expect(await code(service.setAutonomy("ghost", "within-budget"))).toBe("ORG_NOT_FOUND");
  expect(await code(service.addGoal(org.id, owner, { ownerRoleId: "ghost", text: "t" }))).toBe(
    "ROLE_NOT_FOUND",
  );
  expect(
    await code(
      service.addGoal(org.id, owner, { ownerRoleId: ceo.id, text: "t", parentGoalId: "ghost" }),
    ),
  ).toBe("GOAL_NOT_FOUND");
  expect(await code(service.updateGoal(org.id, owner, "ghost", { status: "done" }))).toBe(
    "GOAL_NOT_FOUND",
  );
  expect(await code(service.removeRole(org.id, "ghost"))).toBe("ROLE_NOT_FOUND");
  expect(await code(service.moveRole(org.id, ceo.id, ceo.id))).toBe("ORG_INVALID_TREE");
});

it("nests a goal under an existing parent goal and truncates long reports", async () => {
  const { service, org, ceo } = await one();
  const parent = await service.addGoal(org.id, owner, { ownerRoleId: ceo.id, text: "Parent" });
  const child = await service.addGoal(org.id, owner, {
    ownerRoleId: ceo.id,
    text: "Child",
    parentGoalId: parent.id,
  });
  expect(child.parentGoalId).toBe(parent.id);
  const updated = await service.updateGoal(org.id, owner, child.id, { report: "x".repeat(5000) });
  expect(updated.lastReport).toHaveLength(4000);
});

it("won't remove an Organization's CEO or move the CEO, and removing a role drops its budget", async () => {
  const { service, org, ceo } = await one();
  expect(await code(service.removeRole(org.id, ceo.id))).toBe("ORG_INVALID_TREE");
  const w = await service.addRole(org.id, owner, {
    parentId: ceo.id,
    kind: "worker",
    botId: "w",
    title: "W",
  });
  await service.setBudget(org.id, { roleId: w.id, period: "day", tokens: 1, costUsd: null });
  await service.removeRole(org.id, w.id);
  expect((await service.snapshot()).orgs[0].budgets).toEqual([]);
});

it("accumulates usage in one day bucket, keeps unpriced cost null and splits by day", async () => {
  const { service, ceo } = await one();
  await service.recordUsage(ceo.id, { tokens: 10, costUsd: null });
  await service.recordUsage(ceo.id, { tokens: 5, costUsd: null });
  let usage = (await service.snapshot()).orgs[0].usage;
  expect(usage).toEqual([
    { roleId: ceo.id, day: "2026-11-20", tokens: 15, costUsd: null, turns: 2 },
  ]);
  await service.recordUsage(ceo.id, { tokens: 1, costUsd: 0.5 });
  expect((await service.snapshot()).orgs[0].usage[0].costUsd).toBe(0.5);
  clock = new Date("2026-11-21T00:00:01Z");
  await service.recordUsage(ceo.id, { tokens: 1, costUsd: null });
  usage = (await service.snapshot()).orgs[0].usage;
  expect(usage.map((u) => u.day)).toEqual(["2026-11-20", "2026-11-21"]);
  await service.recordUsage("no-such-role", { tokens: 99, costUsd: null });
  expect((await service.snapshot()).orgs[0].usage).toHaveLength(2);
});

it("keeps the usage history bounded by dropping the oldest days", async () => {
  const { service, ceo } = await one();
  const store = createStore(dir);
  await store.update((doc) => {
    doc.orgs[0].usage = Array.from({ length: 6000 }, (_, i) => ({
      roleId: ceo.id,
      day: new Date(Date.UTC(2000, 0, 1 + i)).toISOString().slice(0, 10),
      tokens: 1,
      costUsd: null,
      turns: 1,
    }));
  });
  await service.recordUsage(ceo.id, { tokens: 1, costUsd: null });
  const usage = (await service.snapshot()).orgs[0].usage;
  expect(usage).toHaveLength(6000);
  expect(usage.some((u) => u.day === "2026-11-20")).toBe(true);
  expect(usage.some((u) => u.day === "2000-01-01")).toBe(false);
});

it("budget levels follow the clock's UTC period", async () => {
  const { service, org, ceo } = await one();
  await service.setBudget(org.id, { roleId: ceo.id, period: "day", tokens: 100, costUsd: null });
  await service.recordUsage(ceo.id, { tokens: 85, costUsd: null });
  expect((await service.budgetStatuses(org.id, owner))[0].level).toBe("warn");
  clock = new Date("2026-11-21T00:00:00Z");
  expect((await service.budgetStatuses(org.id, owner))[0]).toMatchObject({
    level: "ok",
    tokensUsed: 0,
  });
});

it("store: writes private files atomically and leaves no temporary file", async () => {
  await one();
  const names = await readdir(dir);
  expect(names).toEqual(["organizations.json"]);
});

it("store: rejects a version it cannot read and keeps the file as is", async () => {
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, "organizations.json");
  const body = JSON.stringify({ version: 2, revision: 1, orgs: [] });
  await writeFile(file, body);
  const service = make();
  expect(await code(service.snapshot())).toBe("ORG_STORAGE_INVALID");
  expect(
    await code(service.createOrganization({ name: "A", autonomy: "within-budget", ceoBotId: "c" })),
  ).toBe("ORG_STORAGE_INVALID");
  expect(await readFile(file, "utf8")).toBe(body);
});

it("store: refuses an oversize file and a symlinked file without reading it", async () => {
  const file = path.join(dir, "organizations.json");
  await writeFile(file, " ".repeat(4_000_001));
  expect(await code(make().snapshot())).toBe("ORG_STORAGE_INVALID");
  await rm(file);
  const target = path.join(dir, "elsewhere.json");
  await writeFile(target, JSON.stringify({ version: 1, revision: 0, orgs: [] }));
  try {
    await symlink(target, file);
  } catch {
    return; // Creating symlinks needs a privilege on some Windows setups.
  }
  expect(await code(make().snapshot())).toBe("ORG_STORAGE_INVALID");
});

it("store: an empty directory reads as an empty document at revision zero", async () => {
  expect(await make().snapshot()).toEqual({ version: 1, revision: 0, orgs: [] });
});

it("store: every committed change bumps the revision by one", async () => {
  const { service, org } = await one();
  expect((await service.snapshot()).revision).toBe(1);
  await service.setAutonomy(org.id, "approve-key-actions");
  expect((await service.snapshot()).revision).toBe(2);
});

it("store: a failing change writes nothing and does not poison the queue", async () => {
  const { service, org } = await one();
  expect(await code(service.setAutonomy("ghost", "within-budget"))).toBe("ORG_NOT_FOUND");
  expect((await service.snapshot()).revision).toBe(1);
  await service.setAutonomy(org.id, "approve-key-actions");
  expect((await service.snapshot()).revision).toBe(2);
});
