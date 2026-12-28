import type { BackgroundEvent } from "./background.ts";
import { embeddingSpace, type Database } from "./db.ts";
import { microsoft365, type Microsoft365Options, type LibraryEvent } from "./microsoft365.ts";
import { limits } from "./orchestration.ts";
import type { Limits } from "./planning.ts";
import { validateLibrary } from "./sharepoint.ts";
import type { Policy, Scope } from "./types.ts";
import { validateInterval } from "./worker.ts";

// Source administration, write intents, responders and grants are always live host decisions.
const operations = ["sync", "index", "extract", "read", "generate", "compare"] as const;
type Ceiling = Omit<Limits, "documentIntents" | "objectiveVerification" | "humanInput">;
export type ProductionProfile = {
  tenant: string;
  libraries: readonly { drive: string; host: string }[];
  primary: string;
  linked?: readonly string[];
  operations: readonly (typeof operations)[number][];
  limits: Ceiling;
  workers?: { librariesMs?: number; assignmentsMs?: number };
};
type Adapter = Microsoft365Options<unknown>;
export type ProductionHost<Session, AdminSession = Session> = Omit<
  Microsoft365Options<Session, AdminSession>,
  "brain" | "sharePoint"
> & {
  brain: Omit<Adapter["brain"], "db">;
  sharePoint: Omit<Adapter["sharePoint"], "hosts" | "primary" | "linked">;
};
export type WorkerEvent =
  | ({ kind: "library" } & LibraryEvent)
  | { kind: "assignment"; tenant: string; status: BackgroundEvent["status"] | "worker_error" };

function requireSetting(value: unknown, name: string): asserts value {
  if (!value) throw new Error("Invalid production configuration for " + name);
}
function fields(value: unknown, allowed: string[], name: string) {
  requireSetting(
    value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      Object.getPrototypeOf(value) === Object.prototype &&
      Object.keys(value).every((k) => allowed.includes(k)),
    name,
  );
}
function identifier(value: unknown) {
  return (
    typeof value === "string" && value.length > 0 && value === value.trim() && !/[\x00-\x1f\x7f]/u.test(value)
  );
}

export function readProductionProfile(value = process.env.DIRAYA_ORGANISATION) {
  try {
    return JSON.parse(value ?? "") as unknown;
  } catch {
    throw new Error("DIRAYA_ORGANISATION must contain a JSON object");
  }
}

// Validate and copy the trusted server input. No request body supplies a profile.
export function productionProfile(input: unknown) {
  fields(input, ["tenant", "libraries", "primary", "linked", "operations", "limits", "workers"], "profile");
  const {
    tenant,
    libraries,
    primary,
    linked = [],
    operations: actions,
    limits: ceiling,
    workers = {},
  } = input as ProductionProfile;
  requireSetting(identifier(tenant), "tenant");
  requireSetting(Array.isArray(libraries) && libraries.length, "libraries");
  const hosts = new Map<string, string>();
  for (const item of libraries) {
    fields(item, ["drive", "host"], "library");
    validateLibrary(item.drive, item.host);
    requireSetting(!hosts.has(item.drive), "duplicate library");
    hosts.set(item.drive, item.host);
  }
  requireSetting(
    hosts.has(primary) &&
      Array.isArray(linked) &&
      [...linked].every((id) => hosts.has(id)) &&
      new Set([primary, ...linked]).size === linked.length + 1,
    "library links",
  );
  requireSetting(
    Array.isArray(actions) &&
      [...actions].every((a) => operations.includes(a)) &&
      new Set(actions).size === actions.length,
    "operations",
  );
  fields(
    ceiling,
    [
      "revision",
      "tools",
      "maxSteps",
      "maxModelCalls",
      "maxCallsPerSpecialist",
      "maxReplans",
      "parallelism",
      "allowIntake",
      "allowSpecialistHelp",
    ],
    "limits",
  );
  requireSetting(identifier(ceiling.revision), "limits revision");
  let approved;
  try {
    approved = limits(ceiling);
  } catch {
    throw new Error("Invalid production configuration for limits");
  }
  fields(workers, ["librariesMs", "assignmentsMs"], "workers");
  const { librariesMs, assignmentsMs } = workers;
  if (librariesMs !== undefined) {
    validateInterval(librariesMs);
    requireSetting(actions.includes("sync") && actions.includes("index"), "library worker operations");
  }
  if (assignmentsMs !== undefined) {
    validateInterval(assignmentsMs);
    // A watch needs a continuity key, which exists only with a positive replan allowance.
    requireSetting(approved.maxReplans, "assignment worker replanning");
  }
  return {
    tenant,
    hosts,
    primary,
    linked: [...linked],
    actions: new Set<Parameters<Policy>[1]>(actions),
    ceiling: approved,
    librariesMs,
    assignmentsMs,
  };
}

export function boundedLimits(ceiling: Ceiling, decision: Limits | null): Limits | null {
  if (decision === null) return null;
  const live = limits(decision);
  const maxModelCalls = Math.min(live.maxModelCalls, ceiling.maxModelCalls);
  return {
    ...live,
    revision: JSON.stringify([ceiling.revision, live.revision]),
    tools: live.tools.filter((tool) => ceiling.tools.includes(tool)),
    maxSteps: Math.min(live.maxSteps, ceiling.maxSteps),
    parallelism: Math.min(live.parallelism, ceiling.parallelism),
    maxModelCalls,
    maxCallsPerSpecialist: Math.min(
      maxModelCalls,
      live.maxCallsPerSpecialist ?? maxModelCalls,
      ceiling.maxCallsPerSpecialist ?? maxModelCalls,
    ),
    maxReplans: Math.min(live.maxReplans ?? 0, ceiling.maxReplans ?? 0),
    allowIntake: live.allowIntake === true && ceiling.allowIntake === true,
    allowSpecialistHelp: live.allowSpecialistHelp === true && ceiling.allowSpecialistHelp === true,
  };
}

export async function productionMicrosoft365<Session, AdminSession = Session>(
  db: Database,
  input: unknown,
  host: ProductionHost<Session, AdminSession>,
) {
  const { tenant, hosts, primary, linked, actions, ceiling, librariesMs, assignmentsMs } =
    productionProfile(input);
  requireSetting(tenant === host.tenant, "host tenant");
  const { brain, teams, sharePoint } = host;
  const { models, authorize, orchestration } = brain;
  requireSetting(
    [
      authorize,
      orchestration,
      brain.allowText,
      sharePoint.grant,
      teams.verify,
      teams.opening,
      teams.memory?.authorize,
      teams.memory?.allowText,
    ].every((f) => typeof f === "function"),
    "host callbacks",
  );
  requireSetting(
    identifier(models?.space) &&
      [models.embed, models.generate, models.verify, models.plan, models.verifyObjective].every(
        (f) => typeof f === "function",
      ),
    "organisation model callbacks",
  );
  if (ceiling.allowIntake) requireSetting(typeof models.interpret === "function", "assignment intake");
  if (ceiling.allowSpecialistHelp)
    requireSetting(typeof models.requestHelp === "function", "specialist coordination");
  if (actions.has("compare") && (linked.length || brain.conflictResolution))
    requireSetting(typeof models.compare === "function", "conflict comparison");
  if (brain.knowledgeGraph)
    requireSetting(actions.has("extract") && typeof models.graph === "function", "knowledge graph");
  if (brain.directory) requireSetting(brain.directory.tenant === tenant, "directory tenant");
  if (assignmentsMs !== undefined)
    requireSetting(typeof teams.authorizeBackground === "function", "background authorisation");

  const space = embeddingSpace(models);
  const { rows } = await db.query<{ drive: string; space: string }>(
    "SELECT drive,space FROM brain_sources WHERE tenant=$1",
    [tenant],
  );
  for (const row of rows) {
    if (hosts.has(row.drive) && space !== row.space)
      throw new Error("Embedding model or passage format changed. Reindex required.");
  }
  const registered = (scope: Scope) => scope.tenant === tenant && hosts.has(scope.drive);
  const { runAssignments, runLibraries, ...service } = microsoft365({
    ...host,
    sharePoint: { ...sharePoint, hosts, primary, linked },
    brain: {
      ...brain,
      db,
      authorize: async (scope, action, request) =>
        registered(scope) && actions.has(action) && (await authorize(scope, action, request)) === true,
      orchestration: async (scope, request) =>
        registered(scope) ? boundedLimits(ceiling, await orchestration(scope, request)) : null,
    },
  });

  // Only the worker process calls this. Both supervisors must drain before closing the pool.
  let running = false;
  async function runWorkers(shutdown: AbortSignal, report: (event: WorkerEvent) => void | Promise<void>) {
    requireSetting(
      !running && (librariesMs || assignmentsMs) && typeof report === "function",
      "worker start",
    );
    const stop = new AbortController();
    const signal = AbortSignal.any([shutdown, stop.signal]);
    const jobs: Promise<void>[] = [];
    running = true;
    try {
      if (librariesMs)
        jobs.push(runLibraries(signal, librariesMs, (event) => report({ kind: "library", ...event })));
      if (assignmentsMs)
        jobs.push(
          runAssignments(signal, assignmentsMs, (event) =>
            report({ kind: "assignment", tenant, status: event.status }),
          ),
        );
      await Promise.all(jobs);
    } finally {
      stop.abort();
      await Promise.allSettled(jobs);
      running = false;
    }
  }
  return { ...service, runWorkers };
}
