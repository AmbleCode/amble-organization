import type { Goal, Organization, Role } from "../shared/model";
import type { BudgetStatus } from "../shared/model";

export interface ChartRow {
  role: Role;
  depth: number;
  openGoals: number;
  budget: BudgetStatus | null;
}

const CLOSED: ReadonlySet<Goal["status"]> = new Set(["done", "cancelled"]);

/** Depth-first rows for the org chart. A role reached twice (a damaged file) is shown once. */
export function chartRows(org: Organization, budgets: readonly BudgetStatus[]): ChartRow[] {
  const rows: ChartRow[] = [];
  const seen = new Set<string>();
  const visit = (parentId: string | null, depth: number) => {
    for (const role of org.roles.filter((r) => r.parentId === parentId)) {
      if (seen.has(role.id)) continue;
      seen.add(role.id);
      rows.push({
        role,
        depth,
        openGoals: org.goals.filter((g) => g.ownerRoleId === role.id && !CLOSED.has(g.status))
          .length,
        budget: budgets.find((b) => b.roleId === role.id) ?? null,
      });
      visit(role.id, depth + 1);
    }
  };
  visit(null, 0);
  return rows;
}

const STATUS_ORDER: Goal["status"][] = ["open", "in-progress", "blocked", "done", "cancelled"];

/** The next status when the owner taps a goal: open work moves forward, closed work reopens. */
export function nextStatus(status: Goal["status"]): Goal["status"] {
  if (status === "open") return "in-progress";
  if (status === "in-progress") return "done";
  if (status === "blocked") return "in-progress";
  return "open";
}

export function sortGoals(goals: readonly Goal[]): Goal[] {
  return [...goals].sort(
    (a, b) =>
      STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status) ||
      (a.updatedAt < b.updatedAt ? 1 : -1),
  );
}

export function budgetText(b: BudgetStatus): string {
  const parts: string[] = [];
  if (b.tokensLimit)
    parts.push(`${b.tokensUsed.toLocaleString()} of ${b.tokensLimit.toLocaleString()} tokens`);
  if (b.costLimitUsd)
    parts.push(
      b.costUsedUsd === null
        ? `cost unpriced, limit $${b.costLimitUsd}`
        : `$${b.costUsedUsd.toFixed(2)} of $${b.costLimitUsd}`,
    );
  return `${parts.join(", ")} (${b.period}, advisory)`;
}
