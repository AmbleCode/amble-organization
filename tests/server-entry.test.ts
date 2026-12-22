import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import contribute from "../index.server";
import * as a from "../shared/actions";

type Handler = (input: any, ctx?: any) => Promise<any>;
type Hook = (event: any, ctx?: any) => Promise<any>;
let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "amble-org-entry-"));
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  await rm(dir, { recursive: true, force: true });
});

function host() {
  const handlers = new Map<string, Handler>();
  const hooks = new Map<string, Hook>();
  const removed: string[] = [];
  const server = {
    host: { dataDirectory: dir },
    handle: (rpc: { name: string }, fn: Handler) => handlers.set(rpc.name, fn),
    addHook: (name: string, fn: Hook) => {
      hooks.set(name, fn);
      return () => removed.push(name);
    },
  };
  const dispose = contribute(server as never) as () => Promise<void>;
  return {
    handlers,
    hooks,
    removed,
    dispose,
    call: (name: string, input: unknown) => handlers.get(name)!(input),
  };
}
const label = (botId: string) => ({
  "lyre.song.agent.v1": JSON.stringify({ version: 1, dotId: botId }),
});
const request = (patch: object = {}) => ({
  request: {
    agentId: "agent-1",
    purpose: "interactive",
    reason: "create",
    labels: label("bot-ceo"),
    tools: [{ name: "existing" }],
    appendSystemPrompt: ["base"],
    ...patch,
  },
});

it("refuses to load without a host data directory and registers nothing", () => {
  const handle = vi.fn();
  const addHook = vi.fn();
  expect(() => contribute({ handle, addHook, host: {} } as never)).toThrow(
    /ORG_STORAGE_UNAVAILABLE/,
  );
  expect(() => contribute({ handle, addHook } as never)).toThrow(/ORG_STORAGE_UNAVAILABLE/);
  expect(handle).not.toHaveBeenCalled();
  expect(addHook).not.toHaveBeenCalled();
});

it("registers every RPC once and both hooks, and removes the hooks on dispose", async () => {
  const h = host();
  expect([...h.handlers.keys()].sort()).toEqual(
    [
      a.getSnapshot,
      a.createOrganization,
      a.deleteOrganization,
      a.setAutonomy,
      a.addRole,
      a.moveRole,
      a.removeRole,
      a.setBudget,
      a.addGoal,
      a.updateGoal,
    ]
      .map((r) => r.name)
      .sort(),
  );
  expect([...h.hooks.keys()].sort()).toEqual(["agent.open.before", "agent.turn.after"]);
  await h.dispose();
  expect(h.removed.sort()).toEqual(["agent.open.before", "agent.turn.after"]);
});

it("runs the whole owner flow through the RPCs and validates every response shape", async () => {
  const h = host();
  const { orgId } = await h.call("create_organization", {
    name: "Acme",
    autonomy: "approve-key-actions",
    ceoBotId: "bot-ceo",
  });
  let snap = await h.call("org_snapshot", {});
  expect(a.snapshotSchema.safeParse(snap).success).toBe(true);
  const ceo = snap.organizations[0].organization.roles[0];
  const { role } = await h.call("add_role", {
    orgId,
    parentId: ceo.id,
    kind: "coordinator",
    botId: "bot-eng",
    title: "Eng",
  });
  const { goal } = await h.call("add_goal", { orgId, ownerRoleId: role.id, text: "Ship" });
  await h.call("update_goal", { orgId, goalId: goal.id, status: "in-progress", text: "Ship it" });
  await h.call("set_budget", {
    orgId,
    roleId: role.id,
    period: "total",
    tokens: 100,
    costUsd: null,
  });
  await h.call("set_autonomy", { orgId, autonomy: "within-budget" });
  snap = await h.call("org_snapshot", {});
  const view = snap.organizations[0];
  expect(view.organization.autonomy).toBe("within-budget");
  expect(view.organization.goals[0]).toMatchObject({ status: "in-progress", text: "Ship it" });
  expect(view.budgets).toHaveLength(1);
  expect(a.snapshotSchema.safeParse(snap).success).toBe(true);
  await h.call("move_role", { orgId, roleId: role.id, parentId: ceo.id });
  await h.call("remove_role", { orgId, roleId: role.id });
  await h.call("delete_organization", { orgId });
  expect((await h.call("org_snapshot", {})).organizations).toEqual([]);
  await h.dispose();
});

it("surfaces structured refusals to the caller", async () => {
  const h = host();
  await expect(h.call("delete_organization", { orgId: "ghost" })).rejects.toThrow(/ORG_NOT_FOUND/);
  await h.call("create_organization", { name: "A", autonomy: "within-budget", ceoBotId: "bot-1" });
  await expect(
    h.call("create_organization", { name: "B", autonomy: "within-budget", ceoBotId: "bot-1" }),
  ).rejects.toThrow(/ORG_INVALID_TREE/);
  await h.dispose();
});

async function seeded() {
  const h = host();
  const { orgId } = await h.call("create_organization", {
    name: "Acme",
    autonomy: "approve-key-actions",
    ceoBotId: "bot-ceo",
  });
  const ceo = (await h.call("org_snapshot", {})).organizations[0].organization.roles[0];
  await h.call("add_role", {
    orgId,
    parentId: ceo.id,
    kind: "worker",
    botId: "bot-dev",
    title: "Dev",
  });
  return { h, orgId, ceo };
}

it("gives a bound Bot its tools and role instructions without dropping existing ones", async () => {
  const { h } = await seeded();
  const result = await h.hooks.get("agent.open.before")!(request());
  expect(result.tools.map((t: { name: string }) => t.name)).toEqual([
    "existing",
    "org_get_chart",
    "org_update_goal",
    "org_add_goal",
    "org_register_role",
  ]);
  expect(result.appendSystemPrompt[0]).toBe("base");
  expect(result.appendSystemPrompt.join(" ")).toContain("You are the CEO");
  expect(result.agentId).toBe("agent-1");
  await h.dispose();
});

it("leaves unbound Bots, history opens and unlabeled agents untouched", async () => {
  const { h } = await seeded();
  const open = h.hooks.get("agent.open.before")!;
  expect(await open(request({ labels: label("someone-else") }))).toBeUndefined();
  expect(await open(request({ purpose: "history" }))).toBeUndefined();
  expect(await open(request({ labels: undefined }))).toBeUndefined();
  expect(await open(request({ labels: { "lyre.song.agent.v1": "{broken" } }))).toBeUndefined();
  await h.dispose();
});

it("never fails agent creation: an unexpected error is logged and skipped", async () => {
  const { h } = await seeded();
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const hostile = {
    request: {
      get purpose(): string {
        throw new TypeError("boom");
      },
    },
  };
  expect(await h.hooks.get("agent.open.before")!(hostile)).toBeUndefined();
  expect(log).toHaveBeenCalledTimes(1);
  await h.dispose();
});

it("a worker's tools come back without leader tools", async () => {
  const { h } = await seeded();
  const result = await h.hooks.get("agent.open.before")!(
    request({ labels: label("bot-dev"), tools: [], appendSystemPrompt: undefined }),
  );
  expect(result.tools.map((t: { name: string }) => t.name)).toEqual([
    "org_get_chart",
    "org_update_goal",
  ]);
  expect(result.appendSystemPrompt.join(" ")).toContain("You do the work you are handed");
  await h.dispose();
});

it("records a turn's usage against the role after the host reports it", async () => {
  vi.useFakeTimers();
  const { h, orgId, ceo } = await seeded();
  await h.hooks.get("agent.open.before")!(request());
  const agent = {
    lastUsage: { inputTokens: 70, outputTokens: 30, totalCostUsd: 0.25 },
    refresh: vi.fn(async () => {}),
  };
  await h.hooks.get("agent.turn.after")!(
    { agent: { id: "agent-1" } },
    { paseo: { agents: { ref: () => agent } } },
  );
  await vi.advanceTimersByTimeAsync(1600);
  vi.useRealTimers();
  await vi.waitFor(async () => {
    const snap = await h.call("org_snapshot", {});
    const usage = snap.organizations[0].organization.usage;
    expect(usage).toHaveLength(1);
    expect(usage[0]).toMatchObject({ roleId: ceo.id, tokens: 100, costUsd: 0.25, turns: 1 });
  });
  expect(orgId).toBeTruthy();
  await h.dispose();
});

it("ignores turns of agents it never bound", async () => {
  vi.useFakeTimers();
  const { h } = await seeded();
  const ref = vi.fn();
  await h.hooks.get("agent.turn.after")!(
    { agent: { id: "unbound" } },
    { paseo: { agents: { ref } } },
  );
  await vi.advanceTimersByTimeAsync(10_000);
  expect(ref).not.toHaveBeenCalled();
  await h.dispose();
});
