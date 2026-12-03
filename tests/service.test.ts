import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OrgError } from "../shared/model";
import { createService, type Actor } from "../server/service";
import { createStore } from "../server/store";
import { createUsageRecorder } from "../server/usage";
import { botIdFromLabels, instructionsFor, toolsFor } from "../server/tools";

let dir: string;
let clock = new Date("2026-11-20T12:00:00Z");
const make = () => createService(createStore(dir), () => clock);
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "amble-org-"));
  clock = new Date("2026-11-20T12:00:00Z");
});
afterEach(() => rm(dir, { recursive: true, force: true }));

async function seeded() {
  const service = make();
  const org = await service.createOrganization({
    name: "Acme",
    autonomy: "approve-key-actions",
    ceoBotId: "bot-ceo",
  });
  const ceo = org.roles[0];
  const owner: Actor = { type: "owner" };
  const eng = await service.addRole(org.id, owner, {
    parentId: ceo.id,
    kind: "coordinator",
    botId: "bot-eng",
    title: "Engineering",
  });
  const ops = await service.addRole(org.id, owner, {
    parentId: ceo.id,
    kind: "coordinator",
    botId: "bot-ops",
    title: "Ops",
  });
  const dev = await service.addRole(org.id, owner, {
    parentId: eng.id,
    kind: "worker",
    botId: "bot-dev",
    title: "Dev",
  });
  return { service, org, ceo, eng, ops, dev };
}
const as = (orgId: string, roleId: string): Actor => ({ type: "role", orgId, roleId });
const failure = async (p: Promise<unknown>) =>
  (await p.then(
    () => null,
    (e: unknown) => e,
  )) as OrgError | null;

describe("organization structure", () => {
  it("persists across a restart and keeps one role per Bot across Organizations", async () => {
    const { org } = await seeded();
    const again = await make().snapshot();
    expect(again.orgs[0].roles).toHaveLength(4);
    expect(again.orgs[0].id).toBe(org.id);
    const clash = await failure(
      make().createOrganization({ name: "Two", autonomy: "within-budget", ceoBotId: "bot-dev" }),
    );
    expect(clash?.code).toBe("ORG_INVALID_TREE");
  });

  it("refuses a move that would loop and removing a role that leads others", async () => {
    const { service, org, eng, dev, ceo } = await seeded();
    expect((await failure(service.moveRole(org.id, eng.id, dev.id)))?.code).toBe(
      "ORG_INVALID_TREE",
    );
    expect((await failure(service.removeRole(org.id, eng.id)))?.code).toBe("ORG_INVALID_TREE");
    expect((await failure(service.removeRole(org.id, ceo.id)))?.code).toBe("ORG_INVALID_TREE");
  });

  it("closes the goals of a removed role instead of reassigning them", async () => {
    const { service, org, dev, ceo } = await seeded();
    const goal = await service.addGoal(org.id, as(org.id, ceo.id), {
      ownerRoleId: dev.id,
      text: "Ship it",
    });
    await service.removeRole(org.id, dev.id);
    const after = (await service.snapshot()).orgs[0].goals.find((g) => g.id === goal.id);
    expect(after?.status).toBe("cancelled");
  });

  it("never replaces a damaged file with an empty one", async () => {
    await seeded();
    const file = path.join(dir, "organizations.json");
    await writeFile(file, "{ not json");
    expect((await failure(make().snapshot()))?.message).toContain("ORG_STORAGE_INVALID");
    const write = await failure(
      make().createOrganization({ name: "X", autonomy: "within-budget", ceoBotId: "fresh" }),
    );
    expect(write?.message).toContain("ORG_STORAGE_INVALID");
    expect(await readFile(file, "utf8")).toBe("{ not json");
  });

  it("keeps concurrent writers from losing each other changes", async () => {
    const { service, org, ceo } = await seeded();
    await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        service.addGoal(org.id, as(org.id, ceo.id), { ownerRoleId: ceo.id, text: `goal ${i}` }),
      ),
    );
    expect((await service.snapshot()).orgs[0].goals).toHaveLength(10);
  });
});

describe("authority", () => {
  it("lets a role direct only itself and the roles below it", async () => {
    const { service, org, eng, ops, dev, ceo } = await seeded();
    await service.addGoal(org.id, as(org.id, eng.id), { ownerRoleId: dev.id, text: "ok" });
    const sideways = service.addGoal(org.id, as(org.id, eng.id), {
      ownerRoleId: ops.id,
      text: "no",
    });
    expect((await failure(sideways))?.code).toBe("ORG_DENIED");
    const upward = service.addGoal(org.id, as(org.id, dev.id), { ownerRoleId: ceo.id, text: "no" });
    expect((await failure(upward))?.code).toBe("ORG_DENIED");
  });

  it("refuses an actor claiming a role in a different Organization", async () => {
    const { service, org, eng, dev } = await seeded();
    const other = await service.createOrganization({
      name: "Other",
      autonomy: "within-budget",
      ceoBotId: "bot-other",
    });
    const result = service.addGoal(other.id, as(org.id, eng.id), {
      ownerRoleId: other.roles[0].id,
      text: "x",
    });
    expect((await failure(result))?.code).toBe("ORG_DENIED");
    expect(dev.kind).toBe("worker");
  });

  it("lets a worker report but not reword its own goal, and lets its manager reword it", async () => {
    const { service, org, eng, dev } = await seeded();
    const goal = await service.addGoal(org.id, as(org.id, eng.id), {
      ownerRoleId: dev.id,
      text: "Build",
    });
    await service.updateGoal(org.id, as(org.id, dev.id), goal.id, {
      status: "done",
      report: "Merged",
    });
    const reword = service.updateGoal(org.id, as(org.id, dev.id), goal.id, { text: "Other" });
    expect((await failure(reword))?.code).toBe("ORG_DENIED");
    const reworded = await service.updateGoal(org.id, as(org.id, eng.id), goal.id, {
      text: "Build v2",
    });
    expect(reworded.text).toBe("Build v2");
    expect(reworded.lastReport).toBe("Merged");
  });

  it("refuses a role adding a Bot outside its reporting line", async () => {
    const { service, org, eng, ops } = await seeded();
    const denied = service.addRole(org.id, as(org.id, eng.id), {
      parentId: ops.id,
      kind: "worker",
      botId: "bot-x",
      title: "X",
    });
    expect((await failure(denied))?.code).toBe("ORG_DENIED");
  });
});

describe("usage and budgets", () => {
  it("turns cumulative readings into deltas and treats a lower reading as a new session", async () => {
    vi.useFakeTimers();
    try {
      const { service, eng } = await seeded();
      const recorder = createUsageRecorder(service);
      let reading: { inputTokens?: number; outputTokens?: number; totalCostUsd?: number } | null =
        null;
      const turn = async () => {
        recorder.afterTurn("agent-1", () => ({ lastUsage: reading }));
        await vi.advanceTimersByTimeAsync(1600);
        await vi.runOnlyPendingTimersAsync();
      };
      recorder.track("agent-1", eng.id, false);
      reading = { inputTokens: 1000, outputTokens: 500, totalCostUsd: 0.5 };
      await turn(); // baseline for a resumed agent: nothing counted
      reading = { inputTokens: 1200, outputTokens: 600, totalCostUsd: 0.6 };
      await turn(); // +300 tokens, +0.10
      reading = { inputTokens: 50, outputTokens: 50 };
      await turn(); // lower: new session, 100 tokens, no cost reported
      await recorder.dispose();
      const usage = (await service.snapshot()).orgs[0].usage;
      expect(usage).toHaveLength(1);
      expect(usage[0].tokens).toBe(400);
      expect(usage[0].turns).toBe(2);
      expect(usage[0].costUsd).toBeCloseTo(0.1, 5);
    } finally {
      vi.useRealTimers();
    }
  });

  it("counts a freshly created agent from zero and leaves unpriced cost null", async () => {
    vi.useFakeTimers();
    try {
      const { service, eng } = await seeded();
      const recorder = createUsageRecorder(service);
      recorder.track("agent-2", eng.id, true);
      recorder.afterTurn("agent-2", () => ({ lastUsage: { inputTokens: 80, outputTokens: 20 } }));
      await vi.advanceTimersByTimeAsync(1600);
      await recorder.dispose();
      const usage = (await service.snapshot()).orgs[0].usage;
      expect(usage[0]).toMatchObject({ tokens: 100, costUsd: null, turns: 1 });
    } finally {
      vi.useRealTimers();
    }
  });

  it("refreshes the agent ref before reading usage", async () => {
    vi.useFakeTimers();
    try {
      const { service, eng } = await seeded();
      const recorder = createUsageRecorder(service);
      recorder.track("agent-4", eng.id, true);
      const handle: {
        lastUsage: { inputTokens: number; outputTokens: number } | null;
        refresh: () => Promise<void>;
      } = {
        lastUsage: null,
        refresh: async () => {
          handle.lastUsage = { inputTokens: 30, outputTokens: 10 };
        },
      };
      recorder.afterTurn("agent-4", () => handle);
      await vi.advanceTimersByTimeAsync(1600);
      await recorder.dispose();
      expect((await service.snapshot()).orgs[0].usage[0]).toMatchObject({ tokens: 40, turns: 1 });
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops reading after dispose", async () => {
    vi.useFakeTimers();
    try {
      const { service, eng } = await seeded();
      const recorder = createUsageRecorder(service);
      recorder.track("agent-3", eng.id, true);
      recorder.afterTurn("agent-3", () => ({ lastUsage: { inputTokens: 10 } }));
      await recorder.dispose();
      await vi.advanceTimersByTimeAsync(5000);
      expect((await service.snapshot()).orgs[0].usage).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("reports budgets per period and only those in a role reporting line", async () => {
    const { service, org, eng, ops } = await seeded();
    await service.recordUsage(eng.id, { tokens: 400, costUsd: null });
    await service.setBudget(org.id, { roleId: eng.id, period: "day", tokens: 400, costUsd: null });
    await service.setBudget(org.id, { roleId: ops.id, period: "total", tokens: 10, costUsd: null });
    const owner: Actor = { type: "owner" };
    const byRole = async () =>
      Object.fromEntries(
        (await service.budgetStatuses(org.id, owner)).map((s) => [s.roleId, s.level]),
      );
    expect((await byRole())[eng.id]).toBe("over");
    clock = new Date("2026-11-21T01:00:00Z");
    expect((await byRole())[eng.id]).toBe("ok");
    expect(await service.budgetStatuses(org.id, as(org.id, eng.id))).toHaveLength(1);
    expect(await service.budgetStatuses(org.id, owner)).toHaveLength(2);
  });
});

describe("agent tools", () => {
  it("reads the Bot id from a label and ignores anything malformed", () => {
    const label = (v: unknown) => ({
      "lyre.song.agent.v1": typeof v === "string" ? v : JSON.stringify(v),
    });
    expect(botIdFromLabels(label({ version: 1, dotId: "bot-ceo" }))).toBe("bot-ceo");
    expect(botIdFromLabels(label({ version: 2, dotId: "bot-ceo" }))).toBeNull();
    expect(botIdFromLabels(label("{nope"))).toBeNull();
    expect(botIdFromLabels(label({ version: 1, dotId: "../etc" }))).toBeNull();
    expect(botIdFromLabels({})).toBeNull();
  });

  it("gives workers no goal-setting or hiring tools, and leaders both", async () => {
    const { service } = await seeded();
    const names = async (botId: string) =>
      toolsFor(service, (await service.bindingForBot(botId))!).map((t) => t.name);
    expect(await names("bot-dev")).toEqual(["org_get_chart", "org_update_goal"]);
    expect(await names("bot-ceo")).toEqual([
      "org_get_chart",
      "org_update_goal",
      "org_add_goal",
      "org_register_role",
    ]);
  });

  it("returns an error result, never a throw, once the Bot lost its role", async () => {
    const { service, org, dev } = await seeded();
    const tools = toolsFor(service, (await service.bindingForBot("bot-dev"))!);
    await service.removeRole(org.id, dev.id);
    const chart = tools.find((t) => t.name === "org_get_chart")!;
    const result = await chart.execute({}, {} as never);
    expect(result.isError).toBe(true);
  });

  it("scopes the chart to the role and states the autonomy rule in its instructions", async () => {
    const { service, eng } = await seeded();
    const binding = (await service.bindingForBot("bot-eng"))!;
    const chart = toolsFor(service, binding).find((t) => t.name === "org_get_chart")!;
    const result = await chart.execute({}, {} as never);
    const roles = (JSON.parse(result.text!).roles as { roleId: string }[]).map((r) => r.roleId);
    expect(roles).toContain(eng.id);
    expect(roles).toHaveLength(2);
    expect(instructionsFor(binding).join(" ")).toContain("ask the owner");
  });
});
