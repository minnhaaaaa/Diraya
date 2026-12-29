import type { InstallationProgress } from "./setup-contract.ts";
import type { Configuration } from "./enrolment.ts";

type Status = "waiting" | "checking" | "uncertain" | "verified" | "skipped" | "failed";
export type Rollout = {
  state: InstallationProgress["state"];
  scanning: boolean;
  next?: string;
  members: Record<string, Status>;
  retries: number;
};

export type Installer = {
  members(next?: string): Promise<{ ids: string[]; next?: string }>;
  install(actor: string, beforePost: () => Promise<boolean>): Promise<"ineligible" | "pending" | "verified">;
};

export function progress(plan: Rollout): InstallationProgress {
  const counts = { verified: 0, skipped: 0, failed: 0, pending: 0, total: 0 };
  for (const status of Object.values(plan.members)) {
    counts.total++;
    if (status === "waiting" || status === "checking") counts.pending++;
    else if (status === "uncertain") counts.failed++;
    else counts[status]++;
  }
  return { state: plan.state, ...counts };
}

export function begin(config: Configuration, previous?: Configuration & { rollout?: Rollout }) {
  if (!config.teams) return;
  const old = previous?.rollout;
  const same = old && previous.teams?.manifest === config.teams.manifest &&
    previous.teams.appId === config.teams.appId && previous.audience === config.audience &&
    previous.employees.length === config.employees.length &&
    config.employees.every(e => previous.employees.some(p => p.id === e.id));
  if (same) return old;
  const plan: Rollout = { state: "pending", scanning: config.audience === "all", members: {}, retries: 0 };
  if (!plan.scanning) for (const { id } of config.employees) plan.members[id] = "waiting";
  if (old && previous?.teams?.manifest === config.teams.manifest) {
    for (const [id, state] of Object.entries(old.members)) {
      if ((plan.scanning || plan.members[id]) && (state === "checking" || state === "uncertain"))
        plan.members[id] = "checking";
    }
  }
  return plan;
}

export function retry(plan: Rollout) {
  for (const [id, status] of Object.entries(plan.members)) {
    if (status === "uncertain") plan.members[id] = "checking";
    if (status === "failed") plan.members[id] = "waiting";
  }
  plan.state = "pending";
  plan.retries = 0;
}

// Advance one Graph page or one employee per lease. Return the delay in seconds,
// or null when further work needs a new admin decision.
export async function advance(plan: Rollout, client: Installer, checkpoint: () => Promise<boolean>): Promise<number | null> {
  plan.state = "running";
  const ids = Object.keys(plan.members);
  const actor = ids.find(id => plan.members[id] === "waiting") ??
    (!plan.scanning ? ids.find(id => plan.members[id] === "checking") : undefined);
  const checking = actor && plan.members[actor] === "checking";
  try {
    if (actor) {
      const outcome = await client.install(actor, async () => {
        if (checking) return false;
        // Persist intent before the POST. A crash here permits readback only.
        plan.members[actor] = "checking";
        return checkpoint();
      });
      if (outcome === "pending") {
        if (!checking) {
          plan.retries = 0;
          return plan.scanning || ids.some(id => plan.members[id] === "waiting") ? 0 : 10;
        }
        if (++plan.retries <= 3) return 10 * plan.retries;
        plan.members[actor] = "uncertain";
      } else plan.members[actor] = outcome === "verified" ? "verified" : "skipped";
    } else if (plan.scanning) {
      const page = await client.members(plan.next);
      for (const id of page.ids) plan.members[id] ??= "waiting";
      plan.next = page.next;
      plan.scanning = !!page.next;
    }
  } catch (error) {
    const failure = error as { reason?: string; attempted?: boolean; retryAfter?: number } | null;
    // A confirmed rejection (e.g. throttling) is safe to retry. A previous
    // ambiguous POST stays read-only even if a later GET fails.
    if (actor && !checking && failure?.attempted === false) plan.members[actor] = "waiting";
    if (failure?.reason === "retry" && ++plan.retries <= 3)
      return Math.max(10 * plan.retries, failure.retryAfter ?? 0);
    if (!actor || failure?.reason !== "policy") {
      plan.state = "attention";
      return null;
    }
    plan.members[actor] = plan.members[actor] === "checking" ? "uncertain" : "failed";
  }
  plan.retries = 0;
  const counts = progress(plan);
  if (plan.scanning || counts.pending) return 0;
  plan.state = counts.failed || !counts.verified ? "attention" : "complete";
  return null;
}
