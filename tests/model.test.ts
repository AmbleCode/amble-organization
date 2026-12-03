import { describe, expect, it } from "vitest";
import {
  OrgError,
  budgetStatus,
  descendantsOf,
  isWithin,
  validateTree,
  type Organization,
  type Role,
} from "../shared/model";

const role = (
  id: string,
  parentId: string | null,
  kind: Role["kind"],
  botId = `bot-${id}`,
): Role => ({
  id,
  parentId,
  kind,
  botId,
  projectId: null,
  title: id,
});
const org = (roles: Role[], usage: Organization["usage"] = []): Organization => ({
  id: "org-1",
  name: "Acme",
  autonomy: "approve-key-actions",
  roles,
  goals: [],
  budgets: [],
  usage,
  createdAt: "2026-11-20T00:00:00.000Z",
});
const tree = [
  role("ceo", null, "ceo"),
  role("eng", "ceo", "coordinator"),
  role("dev", "eng", "worker"),
  role("ops", "ceo", "coordinator"),
];

describe("validateTree", () => {
  it("accepts one CEO with coordinators and workers", () => {
    expect(() => validateTree(tree)).not.toThrow();
  });
  it("rejects two roots, a non-CEO root, and a CEO with a manager", () => {
    expect(() => validateTree([role("a", null, "ceo"), role("b", null, "ceo")])).toThrow(OrgError);
    expect(() => validateTree([role("a", null, "coordinator")])).toThrow(OrgError);
    expect(() => validateTree([role("a", null, "ceo"), role("b", "a", "ceo")])).toThrow(OrgError);
  });
  it("rejects a missing parent, a worker that leads, and a Bot used twice", () => {
    expect(() => validateTree([role("a", null, "ceo"), role("b", "zzz", "worker")])).toThrow(
      /does not exist/,
    );
    expect(() => validateTree([...tree, role("x", "dev", "worker")])).toThrow(
      /worker and cannot lead/,
    );
    expect(() => validateTree([...tree, role("y", "ceo", "worker", "bot-dev")])).toThrow(
      /already holds/,
    );
  });
  it("rejects a reporting loop", () => {
    const loop = [
      role("ceo", null, "ceo"),
      role("a", "b", "coordinator"),
      role("b", "a", "coordinator"),
    ];
    expect(() => validateTree(loop)).toThrow(/loop/);
  });
});

describe("reporting lines", () => {
  const o = org(tree);
  it("lists every descendant and answers containment", () => {
    expect(descendantsOf(o, "eng").map((r) => r.id)).toEqual(["dev"]);
    expect(isWithin(o, "ceo", "dev")).toBe(true);
    expect(isWithin(o, "eng", "ops")).toBe(false);
    expect(isWithin(o, "dev", "dev")).toBe(true);
  });
  it("terminates on a damaged file that contains a loop", () => {
    const loop = org([role("a", "b", "coordinator"), role("b", "a", "coordinator")]);
    expect(descendantsOf(loop, "a").map((r) => r.id)).toEqual(["b"]);
  });
});

describe("budgetStatus", () => {
  const now = new Date("2026-11-20T12:00:00Z");
  const budget = {
    roleId: "eng",
    period: "month" as const,
    tokens: 1000,
    costUsd: null,
    advisory: true as const,
  };
  const usage = (day: string, tokens: number, costUsd: number | null) => ({
    roleId: "eng",
    day,
    tokens,
    costUsd,
    turns: 1,
  });
  it("is ok below 80%, warns from 80% and is over at the limit", () => {
    expect(budgetStatus(org(tree, [usage("2026-11-02", 700, null)]), budget, now).level).toBe("ok");
    expect(budgetStatus(org(tree, [usage("2026-11-02", 800, null)]), budget, now).level).toBe(
      "warn",
    );
    expect(
      budgetStatus(
        org(tree, [usage("2026-11-02", 600, null), usage("2026-11-19", 400, null)]),
        budget,
        now,
      ).level,
    ).toBe("over");
  });
  it("ignores other periods and leaves unpriced cost as null, not zero", () => {
    const status = budgetStatus(
      org(tree, [usage("2026-10-30", 5000, 1.2), usage("2026-11-02", 10, null)]),
      budget,
      now,
    );
    expect(status.tokensUsed).toBe(10);
    expect(status.costUsedUsd).toBeNull();
    const priced = budgetStatus(org(tree, [usage("2026-11-02", 10, 0.5)]), budget, now);
    expect(priced.costUsedUsd).toBe(0.5);
  });
});
