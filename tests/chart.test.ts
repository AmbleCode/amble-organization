import { describe, expect, it } from "vitest";
import type { BudgetStatus, Goal, Organization, Role } from "../shared/model";
import { budgetText, chartRows, nextStatus, sortGoals } from "../client/chart";

const role = (id: string, parentId: string | null, kind: Role["kind"] = "worker"): Role => ({
  id,
  parentId,
  kind,
  botId: `bot-${id}`,
  projectId: null,
  title: id,
});
const goal = (
  id: string,
  ownerRoleId: string,
  status: Goal["status"],
  updatedAt = "2026-01-01",
): Goal => ({
  id,
  ownerRoleId,
  parentGoalId: null,
  text: id,
  status,
  lastReport: null,
  updatedAt,
});
const org = (roles: Role[], goals: Goal[] = []): Organization => ({
  id: "o",
  name: "Org",
  autonomy: "within-budget",
  roles,
  goals,
  budgets: [],
  usage: [],
  createdAt: "",
});
const status = (patch: Partial<BudgetStatus>): BudgetStatus => ({
  roleId: "r",
  period: "day",
  tokensUsed: 0,
  tokensLimit: null,
  costUsedUsd: null,
  costLimitUsd: null,
  level: "ok",
  advisory: true,
  ...patch,
});

describe("chartRows", () => {
  it("walks the tree depth first with depth and counts only open goals", () => {
    const o = org(
      [
        role("ceo", null, "ceo"),
        role("a", "ceo", "coordinator"),
        role("b", "ceo", "coordinator"),
        role("a1", "a"),
      ],
      [
        goal("g1", "a", "open"),
        goal("g2", "a", "blocked"),
        goal("g3", "a", "done"),
        goal("g4", "a", "cancelled"),
      ],
    );
    const budget = status({ roleId: "a1" });
    const rows = chartRows(o, [budget]);
    expect(rows.map((r) => [r.role.id, r.depth])).toEqual([
      ["ceo", 0],
      ["a", 1],
      ["a1", 2],
      ["b", 1],
    ]);
    expect(rows.find((r) => r.role.id === "a")!.openGoals).toBe(2);
    expect(rows.find((r) => r.role.id === "a1")!.budget).toBe(budget);
    expect(rows.find((r) => r.role.id === "b")!.budget).toBeNull();
  });
  it("shows a role once even if a damaged file points two parents at it or loops", () => {
    const looped = org([
      role("ceo", null, "ceo"),
      role("a", "ceo", "coordinator"),
      role("a", "ceo", "coordinator"),
    ]);
    expect(chartRows(looped, []).map((r) => r.role.id)).toEqual(["ceo", "a"]);
    const cyc = org([role("x", "y", "coordinator"), role("y", "x", "coordinator")]);
    expect(chartRows(cyc, [])).toEqual([]);
  });
  it("returns nothing for an empty organization", () => {
    expect(chartRows(org([]), [])).toEqual([]);
  });
});

describe("goal helpers", () => {
  it("moves open work forward and reopens closed work", () => {
    expect(nextStatus("open")).toBe("in-progress");
    expect(nextStatus("in-progress")).toBe("done");
    expect(nextStatus("blocked")).toBe("in-progress");
    expect(nextStatus("done")).toBe("open");
    expect(nextStatus("cancelled")).toBe("open");
  });
  it("sorts by status then newest first without mutating the input", () => {
    const input = [
      goal("done", "r", "done", "2026-03-01"),
      goal("old", "r", "open", "2026-01-01"),
      goal("new", "r", "open", "2026-02-01"),
      goal("blocked", "r", "blocked", "2026-04-01"),
    ];
    const copy = [...input];
    expect(sortGoals(input).map((g) => g.id)).toEqual(["new", "old", "blocked", "done"]);
    expect(input).toEqual(copy);
  });
});

describe("budgetText", () => {
  it("shows tokens and cost against limits and labels the period as advisory", () => {
    expect(
      budgetText(
        status({ tokensLimit: 2000, tokensUsed: 1500, costLimitUsd: 5, costUsedUsd: 1.234 }),
      ),
    ).toBe(
      `${(1500).toLocaleString()} of ${(2000).toLocaleString()} tokens, $1.23 of $5 (day, advisory)`,
    );
  });
  it("says unpriced rather than zero when no cost was reported", () => {
    expect(budgetText(status({ costLimitUsd: 5, costUsedUsd: null, period: "month" }))).toBe(
      "cost unpriced, limit $5 (month, advisory)",
    );
  });
});
