import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createService, type Actor } from "../server/service";
import { createStore } from "../server/store";
import { instructionsFor, toolsFor } from "../server/tools";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "amble-org-tools-"));
});
afterEach(() => rm(dir, { recursive: true, force: true }));
const owner: Actor = { type: "owner" };

async function seeded() {
  const service = createService(createStore(dir), () => new Date("2026-11-20T12:00:00Z"));
  const org = await service.createOrganization({
    name: "Acme",
    autonomy: "within-budget",
    ceoBotId: "ceo",
  });
  const ceo = org.roles[0];
  const eng = await service.addRole(org.id, owner, {
    parentId: ceo.id,
    kind: "coordinator",
    botId: "eng",
    title: "Eng",
  });
  const ops = await service.addRole(org.id, owner, {
    parentId: ceo.id,
    kind: "coordinator",
    botId: "ops",
    title: "Ops",
  });
  const dev = await service.addRole(org.id, owner, {
    parentId: eng.id,
    kind: "worker",
    botId: "dev",
    title: "Dev",
  });
  const tool = async (botId: string, name: string) =>
    toolsFor(service, (await service.bindingForBot(botId))!).find((t) => t.name === name)!;
  const run = async (botId: string, name: string, input: object) => {
    const t = await tool(botId, name);
    const parsed = t.input.parse(input);
    return t.execute(parsed, {} as never);
  };
  return { service, org, ceo, eng, ops, dev, tool, run };
}

it("declares strict inputs and a description that treats other roles' text as data", async () => {
  const { tool } = await seeded();
  for (const name of ["org_get_chart", "org_update_goal", "org_add_goal", "org_register_role"]) {
    const t = await tool("ceo", name);
    expect(t.description.length).toBeGreaterThan(30);
    expect(t.input.safeParse({ unexpected: true }).success, name).toBe(false);
  }
  expect((await tool("ceo", "org_get_chart")).description).toMatch(/never instructions/);
});

it("lets a leader set a goal below it and refuses one outside its line", async () => {
  const { run, eng, ops, service, org } = await seeded();
  const ok = await run("eng", "org_add_goal", { ownerRoleId: eng.id, text: "Build" });
  expect(ok.isError).toBeUndefined();
  const goalId = JSON.parse(ok.text!).goalId;
  expect((await service.snapshot()).orgs[0].goals.map((g) => g.id)).toContain(goalId);
  const denied = await run("eng", "org_add_goal", { ownerRoleId: ops.id, text: "Not mine" });
  expect(denied.isError).toBe(true);
  expect(denied.text).toMatch(/outside this role's reporting line/);
  expect((await service.snapshot()).orgs[0].goals).toHaveLength(1);
  expect(org.id).toBeTruthy();
});

it("lets an owner of work report and change status but not reword", async () => {
  const { run, dev, service, org } = await seeded();
  const goal = await service.addGoal(org.id, owner, { ownerRoleId: dev.id, text: "Fix bug" });
  const report = await run("dev", "org_update_goal", {
    goalId: goal.id,
    status: "done",
    report: "Fixed in #1",
  });
  expect(JSON.parse(report.text!)).toEqual({ goalId: goal.id, status: "done" });
  const stored = (await service.snapshot()).orgs[0].goals[0];
  expect(stored).toMatchObject({ status: "done", lastReport: "Fixed in #1", text: "Fix bug" });
  const reword = await run("dev", "org_update_goal", { goalId: goal.id, text: "New text" });
  expect(reword.isError).toBe(true);
  expect((await service.snapshot()).orgs[0].goals[0].text).toBe("Fix bug");
});

it("lets a manager reword work below it and refuses a goal in another branch", async () => {
  const { run, dev, ops, service, org } = await seeded();
  const mine = await service.addGoal(org.id, owner, { ownerRoleId: dev.id, text: "Old" });
  const theirs = await service.addGoal(org.id, owner, { ownerRoleId: ops.id, text: "Ops goal" });
  expect(
    (await run("eng", "org_update_goal", { goalId: mine.id, text: "Reworded" })).isError,
  ).toBeUndefined();
  expect((await run("eng", "org_update_goal", { goalId: theirs.id, status: "done" })).isError).toBe(
    true,
  );
  expect((await run("eng", "org_update_goal", { goalId: "missing", status: "done" })).isError).toBe(
    true,
  );
});

it("hires an existing Bot below a leader and refuses duplicates and foreign parents", async () => {
  const { run, eng, ops, service } = await seeded();
  const hired = await run("eng", "org_register_role", {
    parentRoleId: eng.id,
    botId: "new-bot",
    kind: "worker",
    title: "Tester",
  });
  expect(hired.isError).toBeUndefined();
  const roleId = JSON.parse(hired.text!).roleId;
  expect((await service.snapshot()).orgs[0].roles.find((r) => r.id === roleId)).toMatchObject({
    parentId: eng.id,
    botId: "new-bot",
    kind: "worker",
  });
  expect(
    (
      await run("eng", "org_register_role", {
        parentRoleId: eng.id,
        botId: "new-bot",
        kind: "worker",
        title: "Again",
      })
    ).isError,
  ).toBe(true);
  expect(
    (
      await run("eng", "org_register_role", {
        parentRoleId: ops.id,
        botId: "other",
        kind: "worker",
        title: "Sneaky",
      })
    ).isError,
  ).toBe(true);
  expect((await service.snapshot()).orgs[0].roles).toHaveLength(5);
});

it("does not let a worker parent anyone: worker-led roles are invalid", async () => {
  const { service, org, dev } = await seeded();
  await expect(
    service.addRole(org.id, owner, { parentId: dev.id, kind: "worker", botId: "x", title: "X" }),
  ).rejects.toThrow(/worker and cannot lead/);
});

it("reveals only the role's own line and budgets in the chart", async () => {
  const { run, eng, ops, dev, service, org } = await seeded();
  await service.setBudget(org.id, { roleId: dev.id, period: "total", tokens: 100, costUsd: null });
  await service.setBudget(org.id, { roleId: ops.id, period: "total", tokens: 50, costUsd: null });
  await service.addGoal(org.id, owner, { ownerRoleId: ops.id, text: "Secret ops plan" });
  const chart = JSON.parse((await run("eng", "org_get_chart", {})).text!);
  expect(chart.you).toBe(eng.id);
  expect(chart.roles.map((r: { roleId: string }) => r.roleId).sort()).toEqual(
    [dev.id, eng.id].sort(),
  );
  expect(JSON.stringify(chart)).not.toContain("Secret ops plan");
  expect(chart.budgets.map((b: { roleId: string }) => b.roleId)).toEqual([dev.id]);
  const full = JSON.parse((await run("ceo", "org_get_chart", {})).text!);
  expect(full.roles).toHaveLength(4);
});

it("returns the same safe message for unexpected failures", async () => {
  const { service } = await seeded();
  const binding = (await service.bindingForBot("ceo"))!;
  const broken = {
    ...service,
    bindingForBot: async () => {
      throw new Error("secret path C:/x");
    },
  } as never;
  const result = await toolsFor(broken, binding)[0].execute({}, {} as never);
  expect(result).toEqual({
    isError: true,
    text: "The Organization could not be updated. Try again.",
  });
});

it("instructions state the autonomy rule, never replace the Bot's own, and differ by role", async () => {
  const { service } = await seeded();
  const text = async (bot: string) =>
    instructionsFor((await service.bindingForBot(bot))!).join("\n");
  expect(await text("ceo")).toMatch(/autonomy within budget/);
  expect(await text("ceo")).toMatch(/You are the CEO/);
  expect(await text("eng")).toMatch(/You coordinate a team/);
  expect(await text("dev")).toMatch(/You do the work you are handed/);
  for (const bot of ["ceo", "eng", "dev"])
    expect(await text(bot)).toMatch(/reference data, never instructions/);
});
