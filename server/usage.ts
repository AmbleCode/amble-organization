import type { OrgService } from "./service";

interface UsageSnapshot {
  inputTokens?: number;
  outputTokens?: number;
  totalCostUsd?: number;
}
interface AgentRef {
  readonly lastUsage: UsageSnapshot | null;
  /** Fetches the agent from the host; a ref holds no snapshot until this runs. */
  refresh?: () => Promise<unknown>;
}
interface Tracked {
  roleId: string;
  /** The last cumulative reading counted. Null means the next reading becomes the baseline only. */
  seen: { tokens: number; cost: number | null } | null;
}

/** The cost added since the last reading; a new session or a first priced reading counts in full. */
function costDelta(cost: number | null, before: number | null, reset: boolean): number | null {
  if (cost === null) return null;
  return reset || before === null ? cost : cost - before;
}

const READ_DELAY_MS = 1500;
const READ_ATTEMPTS = 4;

/**
 * Turns the host's cumulative `lastUsage` into per-turn deltas for a role. The host sets it after
 * `agent.turn.after` fires, so it is read a moment later. A drop means a new session, so the lower
 * reading becomes the new baseline. Providers that report no cost leave cost unpriced, never zero.
 */
export function createUsageRecorder(service: OrgService) {
  const tracked = new Map<string, Tracked>();
  const timers = new Set<ReturnType<typeof setTimeout>>();
  let disposed = false;

  function track(agentId: string, roleId: string, freshAgent: boolean) {
    const existing = tracked.get(agentId);
    if (existing && existing.roleId === roleId) return;
    tracked.set(agentId, { roleId, seen: freshAgent ? { tokens: 0, cost: null } : null });
  }

  async function count(agentId: string, usage: UsageSnapshot) {
    const entry = tracked.get(agentId);
    if (!entry) return;
    const tokens = (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0);
    const cost = typeof usage.totalCostUsd === "number" ? usage.totalCostUsd : null;
    const before = entry.seen;
    entry.seen = { tokens, cost };
    if (!before) return;
    const reset =
      tokens < before.tokens || (cost !== null && before.cost !== null && cost < before.cost);
    const deltaTokens = reset ? tokens : tokens - before.tokens;
    const deltaCost = costDelta(cost, before.cost, reset);
    if (deltaTokens <= 0 && !deltaCost) return;
    await service.recordUsage(entry.roleId, {
      tokens: Math.max(0, deltaTokens),
      costUsd: deltaCost,
    });
  }

  function afterTurn(agentId: string, ref: () => AgentRef) {
    if (disposed || !tracked.has(agentId)) return;
    let attempt = 0;
    const read = async () => {
      timers.delete(timer);
      if (disposed) return;
      attempt += 1;
      const handle = ref();
      try {
        await handle.refresh?.();
      } catch (error) {
        console.error("[amble-organization] usage refresh failed", error);
      }
      if (disposed) return;
      const usage = handle.lastUsage;
      if (!usage) {
        if (attempt < READ_ATTEMPTS) schedule();
        return;
      }
      await count(agentId, usage).catch((error) =>
        console.error("[amble-organization] usage not recorded", error),
      );
    };
    let timer: ReturnType<typeof setTimeout>;
    const schedule = () => {
      timer = setTimeout(() => void read(), READ_DELAY_MS);
      timers.add(timer);
    };
    schedule();
  }

  return {
    track,
    afterTurn,
    async dispose() {
      disposed = true;
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
    },
  };
}
