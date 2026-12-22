import { describe, expect, it } from "vitest";
import * as a from "../shared/actions";
import { documentSchema, idSchema, organizationSchema } from "../shared/model";

const rpcs = {
  org_snapshot: a.getSnapshot,
  create_organization: a.createOrganization,
  delete_organization: a.deleteOrganization,
  set_autonomy: a.setAutonomy,
  add_role: a.addRole,
  move_role: a.moveRole,
  remove_role: a.removeRole,
  set_budget: a.setBudget,
  add_goal: a.addGoal,
  update_goal: a.updateGoal,
};

describe("RPC declarations", () => {
  it("keep the wire names the host routes on", () => {
    for (const [name, rpc] of Object.entries(rpcs)) expect(rpc.name).toBe(name);
  });
  it("reject unknown keys on every input", () => {
    const base: Record<string, unknown> = {
      org_snapshot: {},
      create_organization: { name: "n", autonomy: "within-budget", ceoBotId: "b" },
      delete_organization: { orgId: "o" },
      set_autonomy: { orgId: "o", autonomy: "within-budget" },
      add_role: { orgId: "o", parentId: "p", kind: "worker", botId: "b", title: "t" },
      move_role: { orgId: "o", roleId: "r", parentId: "p" },
      remove_role: { orgId: "o", roleId: "r" },
      set_budget: { orgId: "o", roleId: "r", period: "day", tokens: 1, costUsd: null },
      add_goal: { orgId: "o", ownerRoleId: "r", text: "t" },
      update_goal: { orgId: "o", goalId: "g" },
    };
    for (const [name, rpc] of Object.entries(rpcs)) {
      expect(rpc.input.safeParse(base[name]).success, name).toBe(true);
      expect(rpc.input.safeParse({ ...(base[name] as object), extra: 1 }).success, name).toBe(
        false,
      );
    }
  });
  it("cannot create a second CEO through add_role", () => {
    const input = { orgId: "o", parentId: "p", kind: "ceo", botId: "b", title: "t" };
    expect(a.addRole.input.safeParse(input).success).toBe(false);
  });
  it("accepts only whole positive token limits and positive cost limits", () => {
    const budget = (tokens: number | null, costUsd: number | null) =>
      a.setBudget.input.safeParse({ orgId: "o", roleId: "r", period: "total", tokens, costUsd })
        .success;
    expect(budget(1000, null)).toBe(true);
    expect(budget(null, 0.5)).toBe(true);
    expect(budget(0, null)).toBe(false);
    expect(budget(1.5, null)).toBe(false);
    expect(budget(-1, null)).toBe(false);
    expect(budget(null, 0)).toBe(false);
    expect(
      a.setBudget.input.safeParse({
        orgId: "o",
        roleId: "r",
        period: "week",
        tokens: 1,
        costUsd: null,
      }).success,
    ).toBe(false);
  });
  it("bounds titles and goal text, trimming whitespace first", () => {
    const goal = (text: string) =>
      a.addGoal.input.safeParse({ orgId: "o", ownerRoleId: "r", text }).success;
    expect(goal("  ")).toBe(false);
    expect(goal("x".repeat(2000))).toBe(true);
    expect(goal("x".repeat(2001))).toBe(false);
    const title = (t: string) =>
      a.createOrganization.input.safeParse({ name: t, autonomy: "within-budget", ceoBotId: "b" })
        .success;
    expect(title("x".repeat(80))).toBe(true);
    expect(title("x".repeat(81))).toBe(false);
  });
  it("allows an update_goal with only a status and rejects an unknown status", () => {
    expect(
      a.updateGoal.input.safeParse({ orgId: "o", goalId: "g", status: "blocked" }).success,
    ).toBe(true);
    expect(
      a.updateGoal.input.safeParse({ orgId: "o", goalId: "g", status: "paused" }).success,
    ).toBe(false);
  });
});

describe("ids", () => {
  it("accept opaque ids and refuse anything path-like or oversized", () => {
    for (const ok of ["a", "bot-1", "role:1.2_x", "A".repeat(80)])
      expect(idSchema.safeParse(ok).success).toBe(true);
    for (const bad of ["", "-lead", ".hidden", "../x", "a/b", "a\\b", "a b", "A".repeat(81), "é"])
      expect(idSchema.safeParse(bad).success, bad).toBe(false);
  });
});

describe("stored document", () => {
  const org = {
    id: "o",
    name: "n",
    autonomy: "within-budget",
    roles: [],
    goals: [],
    budgets: [],
    usage: [],
    createdAt: "2026-01-01T00:00:00Z",
  };
  it("pins the version and the 20 organization cap", () => {
    expect(documentSchema.safeParse({ version: 1, revision: 0, orgs: [] }).success).toBe(true);
    expect(documentSchema.safeParse({ version: 2, revision: 0, orgs: [] }).success).toBe(false);
    const many = (n: number) => Array.from({ length: n }, (_, i) => ({ ...org, id: `o${i}` }));
    expect(documentSchema.safeParse({ version: 1, revision: 0, orgs: many(20) }).success).toBe(
      true,
    );
    expect(documentSchema.safeParse({ version: 1, revision: 0, orgs: many(21) }).success).toBe(
      false,
    );
  });
  it("never lets a budget claim to be a hard stop", () => {
    const budget = { roleId: "r", period: "day", tokens: 1, costUsd: null };
    expect(
      organizationSchema.safeParse({ ...org, budgets: [{ ...budget, advisory: true }] }).success,
    ).toBe(true);
    expect(
      organizationSchema.safeParse({ ...org, budgets: [{ ...budget, advisory: false }] }).success,
    ).toBe(false);
  });
  it("rejects malformed usage days and negative usage", () => {
    const usage = (patch: object) => ({
      roleId: "r",
      day: "2026-01-01",
      tokens: 1,
      costUsd: null,
      turns: 1,
      ...patch,
    });
    expect(organizationSchema.safeParse({ ...org, usage: [usage({})] }).success).toBe(true);
    expect(
      organizationSchema.safeParse({ ...org, usage: [usage({ day: "2026-1-1" })] }).success,
    ).toBe(false);
    expect(organizationSchema.safeParse({ ...org, usage: [usage({ tokens: -1 })] }).success).toBe(
      false,
    );
    expect(organizationSchema.safeParse({ ...org, usage: [usage({ turns: 1.5 })] }).success).toBe(
      false,
    );
  });
});
