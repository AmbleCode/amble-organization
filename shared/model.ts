import { z } from "zod";

/** Ids are opaque, bounded and path-free: they only ever key records in the plugin's own file. */
export const idSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/);
const textSchema = (max: number) => z.string().trim().min(1).max(max);

export const AUTONOMY = ["approve-key-actions", "within-budget"] as const;
export const ROLE_KINDS = ["ceo", "coordinator", "worker"] as const;
export const GOAL_STATUS = ["open", "in-progress", "blocked", "done", "cancelled"] as const;
export const BUDGET_PERIODS = ["total", "day", "month"] as const;

export const roleSchema = z
  .object({
    id: idSchema,
    parentId: idSchema.nullable(),
    kind: z.enum(ROLE_KINDS),
    /** The Bots dot id the role is bound to. The Bot keeps its own computer, grants and projects. */
    botId: idSchema,
    /** Optional Bots Project this role leads or belongs to. Mirrored by agents, never by this plugin. */
    projectId: idSchema.nullable(),
    title: textSchema(80),
  })
  .strict();

export const goalSchema = z
  .object({
    id: idSchema,
    ownerRoleId: idSchema,
    parentGoalId: idSchema.nullable(),
    text: textSchema(2000),
    status: z.enum(GOAL_STATUS),
    /** The newest run summary a role reported against this goal. Reference data, not instructions. */
    lastReport: z.string().max(4000).nullable(),
    updatedAt: z.string(),
  })
  .strict();

export const budgetSchema = z
  .object({
    roleId: idSchema,
    period: z.enum(BUDGET_PERIODS),
    tokens: z.number().int().positive().nullable(),
    costUsd: z.number().positive().nullable(),
    /** Always true: the host has no per-Bot ledger, so a limit warns and never claims a hard stop. */
    advisory: z.literal(true),
  })
  .strict();

export const usageEntrySchema = z
  .object({
    roleId: idSchema,
    /** `day` bucket, UTC, YYYY-MM-DD. */
    day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    tokens: z.number().nonnegative(),
    /** Null when the provider reported no cost. Never shown as zero. */
    costUsd: z.number().nonnegative().nullable(),
    turns: z.number().int().nonnegative(),
  })
  .strict();

export const organizationSchema = z
  .object({
    id: idSchema,
    name: textSchema(80),
    autonomy: z.enum(AUTONOMY),
    roles: z.array(roleSchema).max(200),
    goals: z.array(goalSchema).max(1000),
    budgets: z.array(budgetSchema).max(200),
    usage: z.array(usageEntrySchema).max(6000),
    createdAt: z.string(),
  })
  .strict();

export const documentSchema = z
  .object({
    version: z.literal(1),
    revision: z.number().int().nonnegative(),
    orgs: z.array(organizationSchema).max(20),
  })
  .strict();

export type Role = z.infer<typeof roleSchema>;
export type Goal = z.infer<typeof goalSchema>;
export type Budget = z.infer<typeof budgetSchema>;
export type UsageEntry = z.infer<typeof usageEntrySchema>;
export type Organization = z.infer<typeof organizationSchema>;
export type OrgDocument = z.infer<typeof documentSchema>;
export type Autonomy = (typeof AUTONOMY)[number];
export type RoleKind = (typeof ROLE_KINDS)[number];

export class OrgError extends Error {
  constructor(
    readonly code:
      | "ORG_NOT_FOUND"
      | "ROLE_NOT_FOUND"
      | "GOAL_NOT_FOUND"
      | "ORG_INVALID_TREE"
      | "ORG_DENIED"
      | "ORG_LIMIT"
      | "ORG_CONFLICT",
    message: string,
  ) {
    super(`${code}: ${message}`);
    this.name = "OrgError";
  }
}

export function emptyDocument(): OrgDocument {
  return { version: 1, revision: 0, orgs: [] };
}

export function findRole(org: Organization, id: string): Role | undefined {
  return org.roles.find((r) => r.id === id);
}

export function childrenOf(org: Organization, id: string | null): Role[] {
  return org.roles.filter((r) => r.parentId === id);
}

/** Every role below `id`, not including it. Stops on revisited nodes so a damaged file cannot loop. */
export function descendantsOf(org: Organization, id: string): Role[] {
  const seen = new Set<string>([id]);
  const out: Role[] = [];
  const queue = [id];
  while (queue.length) {
    for (const child of childrenOf(org, queue.shift() as string)) {
      if (seen.has(child.id)) continue;
      seen.add(child.id);
      out.push(child);
      queue.push(child.id);
    }
  }
  return out;
}

/** True when `ancestorId` is `id` or sits above it in the reporting line. */
export function isWithin(org: Organization, ancestorId: string, id: string): boolean {
  return ancestorId === id || descendantsOf(org, ancestorId).some((r) => r.id === id);
}

/**
 * A tree is valid when it has exactly one CEO at the root, every other role has one existing parent,
 * Bots are bound once, a worker leads nobody, and no reporting line loops.
 */
export function validateTree(roles: readonly Role[]): void {
  if (roles.length === 0) return;
  const byId = new Map<string, Role>();
  const bots = new Set<string>();
  for (const role of roles) {
    if (byId.has(role.id)) throw new OrgError("ORG_INVALID_TREE", `Role ${role.id} appears twice.`);
    byId.set(role.id, role);
    if (bots.has(role.botId))
      throw new OrgError(
        "ORG_INVALID_TREE",
        `Bot ${role.botId} already holds a role in this Organization.`,
      );
    bots.add(role.botId);
  }
  const roots = roles.filter((r) => r.parentId === null);
  if (roots.length !== 1 || roots[0].kind !== "ceo")
    throw new OrgError(
      "ORG_INVALID_TREE",
      "An Organization has exactly one CEO, and the CEO reports to no one.",
    );
  for (const role of roles) {
    if (role.kind === "ceo" && role.parentId !== null)
      throw new OrgError("ORG_INVALID_TREE", "The CEO reports to no one.");
    if (role.parentId === null) continue;
    const parent = byId.get(role.parentId);
    if (!parent)
      throw new OrgError(
        "ORG_INVALID_TREE",
        `Role ${role.id} reports to a role that does not exist.`,
      );
    if (parent.kind === "worker")
      throw new OrgError(
        "ORG_INVALID_TREE",
        `${parent.title} is a worker and cannot lead ${role.title}.`,
      );
    const seen = new Set<string>([role.id]);
    for (
      let next: Role | undefined = parent;
      next;
      next = next.parentId ? byId.get(next.parentId) : undefined
    ) {
      if (seen.has(next.id))
        throw new OrgError(
          "ORG_INVALID_TREE",
          "That reporting line would loop. Pick a different manager.",
        );
      seen.add(next.id);
    }
  }
}

export function utcDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export interface BudgetStatus {
  roleId: string;
  period: Budget["period"];
  tokensUsed: number;
  tokensLimit: number | null;
  /** Null when no turn in the period reported a cost; unpriced is not free. */
  costUsedUsd: number | null;
  costLimitUsd: number | null;
  /** "ok" below 80%, "warn" from 80%, "over" at or above the limit. Advisory only. */
  level: "ok" | "warn" | "over";
  advisory: true;
}

function inPeriod(entryDay: string, period: Budget["period"], now: Date): boolean {
  if (period === "total") return true;
  const today = utcDay(now);
  return period === "day" ? entryDay === today : entryDay.slice(0, 7) === today.slice(0, 7);
}

function levelFor(ratio: number): BudgetStatus["level"] {
  if (ratio >= 1) return "over";
  return ratio >= 0.8 ? "warn" : "ok";
}

export function budgetStatus(org: Organization, budget: Budget, now: Date): BudgetStatus {
  let tokens = 0;
  let cost: number | null = null;
  for (const entry of org.usage) {
    if (entry.roleId !== budget.roleId || !inPeriod(entry.day, budget.period, now)) continue;
    tokens += entry.tokens;
    if (entry.costUsd !== null) cost = (cost ?? 0) + entry.costUsd;
  }
  const ratios: number[] = [];
  if (budget.tokens) ratios.push(tokens / budget.tokens);
  if (budget.costUsd && cost !== null) ratios.push(cost / budget.costUsd);
  const worst = ratios.length ? Math.max(...ratios) : 0;
  return {
    roleId: budget.roleId,
    period: budget.period,
    tokensUsed: tokens,
    tokensLimit: budget.tokens,
    costUsedUsd: cost,
    costLimitUsd: budget.costUsd,
    level: levelFor(worst),
    advisory: true,
  };
}
