import { randomUUID } from "node:crypto";
import {
  OrgError,
  budgetStatus,
  childrenOf,
  descendantsOf,
  findRole,
  isWithin,
  utcDay,
  validateTree,
  type Autonomy,
  type Budget,
  type BudgetStatus,
  type Goal,
  type Organization,
  type Role,
  type RoleKind,
} from "../shared/model";
import type { Store } from "./store";

/** Who is asking. The owner is the signed-in person; a role is a Bot acting inside its reporting line. */
export type Actor = { type: "owner" } | { type: "role"; orgId: string; roleId: string };

export interface RoleBinding {
  org: Organization;
  role: Role;
}

const MAX_USAGE_ENTRIES = 6000;
const newId = (prefix: string) => `${prefix}-${randomUUID().slice(0, 8)}`;

function orgOf(doc: { orgs: Organization[] }, id: string): Organization {
  const found = doc.orgs.find((o) => o.id === id);
  if (!found) throw new OrgError("ORG_NOT_FOUND", "That Organization no longer exists.");
  return found;
}

function roleOf(o: Organization, id: string): Role {
  const found = findRole(o, id);
  if (!found) throw new OrgError("ROLE_NOT_FOUND", "That role no longer exists.");
  return found;
}

/** A Bot holds one role across every Organization so usage and tools always belong to one place. */
function assertBotFree(doc: { orgs: Organization[] }, botId: string) {
  for (const o of doc.orgs)
    if (o.roles.some((r) => r.botId === botId))
      throw new OrgError("ORG_INVALID_TREE", `Bot ${botId} already holds a role in ${o.name}.`);
}

/** The owner may act anywhere; a role may only act on itself and the roles below it. */
function assertAuthority(o: Organization, actor: Actor, targetRoleId: string) {
  if (actor.type === "owner") return;
  if (actor.orgId !== o.id || !isWithin(o, actor.roleId, targetRoleId))
    throw new OrgError("ORG_DENIED", "That work is outside this role's reporting line.");
}

export function createService(store: Store, now: () => Date = () => new Date()) {
  return {
    snapshot: () => store.read(),

    async bindingForBot(botId: string): Promise<RoleBinding | null> {
      const doc = await store.read();
      for (const o of doc.orgs) {
        const found = o.roles.find((r) => r.botId === botId);
        if (found) return { org: o, role: found };
      }
      return null;
    },

    createOrganization(input: {
      name: string;
      autonomy: Autonomy;
      ceoBotId: string;
      ceoTitle?: string;
    }) {
      return store.update((doc) => {
        if (doc.orgs.length >= 20)
          throw new OrgError("ORG_LIMIT", "Remove an Organization before adding another.");
        assertBotFree(doc, input.ceoBotId);
        const ceo: Role = {
          id: newId("role"),
          parentId: null,
          kind: "ceo",
          botId: input.ceoBotId,
          projectId: null,
          title: input.ceoTitle ?? "CEO",
        };
        const created: Organization = {
          id: newId("org"),
          name: input.name,
          autonomy: input.autonomy,
          roles: [ceo],
          goals: [],
          budgets: [],
          usage: [],
          createdAt: now().toISOString(),
        };
        validateTree(created.roles);
        doc.orgs.push(created);
        return created;
      });
    },

    deleteOrganization(orgId: string) {
      return store.update((doc) => {
        orgOf(doc, orgId);
        doc.orgs = doc.orgs.filter((o) => o.id !== orgId);
      });
    },

    setAutonomy(orgId: string, autonomy: Autonomy) {
      return store.update((doc) => {
        orgOf(doc, orgId).autonomy = autonomy;
      });
    },

    addRole(
      orgId: string,
      actor: Actor,
      input: {
        parentId: string;
        kind: Exclude<RoleKind, "ceo">;
        botId: string;
        projectId?: string | null;
        title: string;
      },
    ) {
      return store.update((doc) => {
        const o = orgOf(doc, orgId);
        roleOf(o, input.parentId);
        assertAuthority(o, actor, input.parentId);
        if (o.roles.length >= 200)
          throw new OrgError("ORG_LIMIT", "An Organization holds at most 200 roles.");
        assertBotFree(doc, input.botId);
        const added: Role = {
          id: newId("role"),
          parentId: input.parentId,
          kind: input.kind,
          botId: input.botId,
          projectId: input.projectId ?? null,
          title: input.title,
        };
        validateTree([...o.roles, added]);
        o.roles.push(added);
        return added;
      });
    },

    moveRole(orgId: string, roleId: string, parentId: string) {
      return store.update((doc) => {
        const o = orgOf(doc, orgId);
        const moving = roleOf(o, roleId);
        if (moving.kind === "ceo")
          throw new OrgError("ORG_INVALID_TREE", "The CEO reports to no one.");
        roleOf(o, parentId);
        const next = o.roles.map((r) => (r.id === roleId ? { ...r, parentId } : r));
        validateTree(next);
        o.roles = next;
      });
    },

    removeRole(orgId: string, roleId: string) {
      return store.update((doc) => {
        const o = orgOf(doc, orgId);
        const target = roleOf(o, roleId);
        if (target.kind === "ceo")
          throw new OrgError(
            "ORG_INVALID_TREE",
            "Remove the whole Organization to remove its CEO.",
          );
        if (childrenOf(o, roleId).length)
          throw new OrgError(
            "ORG_INVALID_TREE",
            `Move or remove the roles that report to ${target.title} first.`,
          );
        o.roles = o.roles.filter((r) => r.id !== roleId);
        o.budgets = o.budgets.filter((b) => b.roleId !== roleId);
        const stamp = now().toISOString();
        // Work nobody owns any more is closed, never silently reassigned.
        for (const g of o.goals) {
          if (g.ownerRoleId !== roleId || g.status === "done" || g.status === "cancelled") continue;
          g.status = "cancelled";
          g.updatedAt = stamp;
        }
      });
    },

    setBudget(
      orgId: string,
      input: {
        roleId: string;
        period: Budget["period"];
        tokens: number | null;
        costUsd: number | null;
      },
    ) {
      return store.update((doc) => {
        const o = orgOf(doc, orgId);
        roleOf(o, input.roleId);
        o.budgets = o.budgets.filter((b) => b.roleId !== input.roleId);
        if (input.tokens === null && input.costUsd === null) return;
        // Copy the known fields: RPC callers pass their whole input, and the stored schema is strict.
        o.budgets.push({
          roleId: input.roleId,
          period: input.period,
          tokens: input.tokens,
          costUsd: input.costUsd,
          advisory: true,
        });
      });
    },

    addGoal(
      orgId: string,
      actor: Actor,
      input: { ownerRoleId: string; text: string; parentGoalId?: string | null },
    ) {
      return store.update((doc) => {
        const o = orgOf(doc, orgId);
        roleOf(o, input.ownerRoleId);
        assertAuthority(o, actor, input.ownerRoleId);
        if (o.goals.length >= 1000)
          throw new OrgError("ORG_LIMIT", "Close some goals before adding more.");
        if (input.parentGoalId && !o.goals.some((g) => g.id === input.parentGoalId))
          throw new OrgError("GOAL_NOT_FOUND", "The parent goal no longer exists.");
        const goal: Goal = {
          id: newId("goal"),
          ownerRoleId: input.ownerRoleId,
          parentGoalId: input.parentGoalId ?? null,
          text: input.text,
          status: "open",
          lastReport: null,
          updatedAt: now().toISOString(),
        };
        o.goals.push(goal);
        return goal;
      });
    },

    updateGoal(
      orgId: string,
      actor: Actor,
      goalId: string,
      change: { status?: Goal["status"]; text?: string; report?: string },
    ) {
      return store.update((doc) => {
        const o = orgOf(doc, orgId);
        const index = o.goals.findIndex((g) => g.id === goalId);
        if (index < 0) throw new OrgError("GOAL_NOT_FOUND", "That goal no longer exists.");
        const goal = o.goals[index];
        assertAuthority(o, actor, goal.ownerRoleId);
        // Rewording is a manager's call; the role that owns the work may only report and change status.
        if (change.text !== undefined && actor.type === "role" && actor.roleId === goal.ownerRoleId)
          throw new OrgError("ORG_DENIED", "Only the manager who set a goal can reword it.");
        const next: Goal = {
          ...goal,
          ...(change.status ? { status: change.status } : {}),
          ...(change.text ? { text: change.text } : {}),
          ...(change.report !== undefined ? { lastReport: change.report.slice(0, 4000) } : {}),
          updatedAt: now().toISOString(),
        };
        o.goals[index] = next;
        return next;
      });
    },

    /** Adds one turn's usage to the role's day bucket. Cost stays null if the provider reported none. */
    recordUsage(roleId: string, input: { tokens: number; costUsd: number | null }) {
      return store.update((doc) => {
        const o = doc.orgs.find((x) => x.roles.some((r) => r.id === roleId));
        if (!o) return;
        const day = utcDay(now());
        const entry = o.usage.find((u) => u.roleId === roleId && u.day === day);
        if (entry) {
          entry.tokens += input.tokens;
          entry.turns += 1;
          if (input.costUsd !== null) entry.costUsd = (entry.costUsd ?? 0) + input.costUsd;
          return;
        }
        o.usage.push({ roleId, day, tokens: input.tokens, costUsd: input.costUsd, turns: 1 });
        if (o.usage.length > MAX_USAGE_ENTRIES) {
          // The oldest buckets go first; the file stays bounded.
          o.usage.sort((a, b) => (a.day < b.day ? -1 : 1));
          o.usage.splice(0, o.usage.length - MAX_USAGE_ENTRIES);
        }
      });
    },

    async budgetStatuses(orgId: string, actor: Actor): Promise<BudgetStatus[]> {
      const o = orgOf(await store.read(), orgId);
      const visible =
        actor.type === "owner"
          ? o.budgets
          : o.budgets.filter((b) => isWithin(o, actor.roleId, b.roleId));
      return visible.map((b) => budgetStatus(o, b, now()));
    },

    /** The roles an actor may direct: itself and everything below it. */
    scope(o: Organization, actor: Actor): Role[] {
      if (actor.type === "owner") return o.roles;
      return [roleOf(o, actor.roleId), ...descendantsOf(o, actor.roleId)];
    },
  };
}

export type OrgService = ReturnType<typeof createService>;
