import type { PluginServerContext } from "@amble/plugin/server";
import { OrgError } from "./shared/model";
import * as a from "./shared/actions";
import { createService, type Actor } from "./server/service";
import { createStore } from "./server/store";
import { botIdFromLabels, instructionsFor, toolsFor } from "./server/tools";
import { createUsageRecorder } from "./server/usage";

const OWNER: Actor = { type: "owner" };

export default function contribute(server: PluginServerContext) {
  if (!server.host?.dataDirectory)
    throw new Error("ORG_STORAGE_UNAVAILABLE: Update this computer to use Amble Organization.");
  const service = createService(createStore(server.host.dataDirectory));

  async function snapshot(): Promise<a.Snapshot> {
    const doc = await service.snapshot();
    return {
      revision: doc.revision,
      organizations: await Promise.all(
        doc.orgs.map(async (organization) => ({
          organization,
          budgets: await service.budgetStatuses(organization.id, OWNER),
        })),
      ),
    };
  }

  server.handle(a.getSnapshot, () => snapshot());
  server.handle(a.createOrganization, async (i) => ({
    orgId: (await service.createOrganization(i)).id,
  }));
  server.handle(a.deleteOrganization, async (i) => (await service.deleteOrganization(i.orgId), {}));
  server.handle(a.setAutonomy, async (i) => (await service.setAutonomy(i.orgId, i.autonomy), {}));
  server.handle(a.addRole, async (i) => ({ role: await service.addRole(i.orgId, OWNER, i) }));
  server.handle(
    a.moveRole,
    async (i) => (await service.moveRole(i.orgId, i.roleId, i.parentId), {}),
  );
  server.handle(a.removeRole, async (i) => (await service.removeRole(i.orgId, i.roleId), {}));
  server.handle(a.setBudget, async (i) => (await service.setBudget(i.orgId, i), {}));
  server.handle(a.addGoal, async (i) => ({ goal: await service.addGoal(i.orgId, OWNER, i) }));
  server.handle(a.updateGoal, async (i) => ({
    goal: await service.updateGoal(i.orgId, OWNER, i.goalId, i),
  }));

  const usage = createUsageRecorder(service);
  // A hook that throws fails agent creation, so every failure here leaves the agent untouched.
  const removeOpen = server.addHook("agent.open.before", async ({ request }) => {
    try {
      // History opens never reach the model, so they get no tools or instructions.
      if (request.purpose !== "interactive") return;
      const botId = botIdFromLabels(request.labels);
      if (!botId) return;
      const binding = await service.bindingForBot(botId);
      if (!binding) return;
      usage.track(request.agentId, binding.role.id, request.reason === "create");
      return {
        ...request,
        tools: [...request.tools, ...toolsFor(service, binding)],
        appendSystemPrompt: [...(request.appendSystemPrompt ?? []), ...instructionsFor(binding)],
      };
    } catch (error) {
      if (!(error instanceof OrgError))
        console.error("[amble-organization] open hook skipped", error);
      return;
    }
  });

  const removeTurn = server.addHook("agent.turn.after", async ({ agent }, { paseo }) => {
    usage.afterTurn(agent.id, () => paseo.agents.ref(agent.id));
  });

  return async () => {
    removeOpen();
    removeTurn();
    await usage.dispose();
  };
}
