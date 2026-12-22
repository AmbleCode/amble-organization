import { defineRpc } from "@amble/plugin";
import { z } from "zod";
import {
  AUTONOMY,
  BUDGET_PERIODS,
  GOAL_STATUS,
  goalSchema,
  idSchema,
  organizationSchema,
  roleSchema,
} from "./model";

/** The host only lets an owner-level connection invoke plugin RPCs, so none of these need a second check. */
const orgId = z.object({ orgId: idSchema });
const text = (max: number) => z.string().trim().min(1).max(max);

export const budgetStatusSchema = z.object({
  roleId: idSchema,
  period: z.enum(BUDGET_PERIODS),
  tokensUsed: z.number(),
  tokensLimit: z.number().nullable(),
  costUsedUsd: z.number().nullable(),
  costLimitUsd: z.number().nullable(),
  level: z.enum(["ok", "warn", "over"]),
  advisory: z.literal(true),
});

export const snapshotSchema = z.object({
  revision: z.number(),
  organizations: z.array(
    z.object({ organization: organizationSchema, budgets: z.array(budgetStatusSchema) }),
  ),
});
export type Snapshot = z.infer<typeof snapshotSchema>;

export const getSnapshot = defineRpc({
  name: "org_snapshot",
  input: z.object({}).strict(),
  output: snapshotSchema,
});
export const createOrganization = defineRpc({
  name: "create_organization",
  input: z
    .object({
      name: text(80),
      autonomy: z.enum(AUTONOMY),
      ceoBotId: idSchema,
      ceoTitle: text(80).optional(),
    })
    .strict(),
  output: z.object({ orgId: idSchema }),
});
export const deleteOrganization = defineRpc({
  name: "delete_organization",
  input: orgId.strict(),
  output: z.object({}),
});
export const setAutonomy = defineRpc({
  name: "set_autonomy",
  input: orgId.extend({ autonomy: z.enum(AUTONOMY) }).strict(),
  output: z.object({}),
});
export const addRole = defineRpc({
  name: "add_role",
  input: orgId
    .extend({
      parentId: idSchema,
      kind: z.enum(["coordinator", "worker"]),
      botId: idSchema,
      title: text(80),
      projectId: idSchema.nullable().optional(),
    })
    .strict(),
  output: z.object({ role: roleSchema }),
});
export const moveRole = defineRpc({
  name: "move_role",
  input: orgId.extend({ roleId: idSchema, parentId: idSchema }).strict(),
  output: z.object({}),
});
export const removeRole = defineRpc({
  name: "remove_role",
  input: orgId.extend({ roleId: idSchema }).strict(),
  output: z.object({}),
});
export const setBudget = defineRpc({
  name: "set_budget",
  input: orgId
    .extend({
      roleId: idSchema,
      period: z.enum(BUDGET_PERIODS),
      tokens: z.number().int().positive().nullable(),
      costUsd: z.number().positive().nullable(),
    })
    .strict(),
  output: z.object({}),
});
export const addGoal = defineRpc({
  name: "add_goal",
  input: orgId
    .extend({
      ownerRoleId: idSchema,
      text: text(2000),
      parentGoalId: idSchema.nullable().optional(),
    })
    .strict(),
  output: z.object({ goal: goalSchema }),
});
export const updateGoal = defineRpc({
  name: "update_goal",
  input: orgId
    .extend({
      goalId: idSchema,
      status: z.enum(GOAL_STATUS).optional(),
      text: text(2000).optional(),
    })
    .strict(),
  output: z.object({ goal: goalSchema }),
});
