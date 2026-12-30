import { randomUUID } from "node:crypto";
import type { AnswerReceipt, Passage, Reader } from "./collaboration.ts";
import type { SQL } from "./db.ts";
import type { Capability, Limits, Step } from "./planning.ts";
import { Budget, stopped, type Checkpoint, type Turn, type runIdentity } from "./runs.ts";

export type Specialist = {
  id: string;
  calls: number;
  maxModelCalls: number;
};
export type ActiveSpecialist = Specialist & {
  step: number;
  planRevision: number;
  objective: string;
  tool: Capability;
  dependencies: number[];
  startedAt: string;
};
export type ActiveSpecialists = (turn: Turn) => Promise<ActiveSpecialist[]>;

// Count reachable jobs, not every proposed step. An unsupported requirement
// and its dependants do not turn a straightforward search into a team.
export function needsSpecialists(steps: readonly Step[], tools: readonly Capability[]) {
  const ready = new Set<number>();
  for (const [i, step] of steps.entries()) {
    if (
      step.tool !== "unavailable" &&
      step.tool !== "clarify" &&
      tools.includes(step.tool) &&
      step.dependencies.every((n) => ready.has(n))
    ) {
      ready.add(i + 1);
      if (ready.size > 1) return true;
    }
  }
  return false;
}

// A retry resumes the same task and remaining allowance. Only the server
// assigns identities. No grant, source text or provider credential is stored.
export function assign(step: Checkpoint, policy: Limits, remaining: number) {
  if (remaining < 1 || (step.specialist && step.specialist.calls >= step.specialist.maxModelCalls))
    throw new Budget("Model allowance reached");
  step.specialist ??= {
    id: randomUUID(),
    calls: 0,
    maxModelCalls: Math.min(remaining, policy.maxCallsPerSpecialist ?? remaining),
  };
}

// Bind exactly one objective and one read operation. A reviewer or procedure
// check must never fall through to a general search when evidence is missing.
export async function research(
  task: Step,
  focus: Map<string, Passage> | undefined,
  answer: (objective: string, receipt: AnswerReceipt) => ReturnType<Reader["answer"]>,
  check: () => Promise<void>,
  prepare: () => Promise<void>,
  reserve: () => Promise<void>,
) {
  const { tool, question } = task;
  if (
    tool === "unavailable" ||
    tool === "clarify" ||
    (tool === "search" ? focus !== undefined : !focus?.size)
  )
    throw new Error(stopped);
  let open = true;
  const receipt: AnswerReceipt = {
    evidence: [],
    origins: {},
    preferred: tool === "procedure" ? [...focus!.keys()] : [],
    focus,
    check,
    checkAudience: async () => {
      if (!open) throw new Error(stopped);
      await prepare();
    },
    reserveModel: async () => {
      if (!open) throw new Error(stopped);
      await reserve();
    },
  };
  try {
    const result = await answer(question, receipt);
    return { result, receipt };
  } finally {
    open = false;
  }
}

// The current lease owns the activity. An expired, released or replaced
// attempt cannot advertise a worker, even after an abrupt process exit.
export async function activeWorkers(db: SQL, { key, signature }: ReturnType<typeof runIdentity>) {
  const { rows } = await db.query<ActiveSpecialist>(
    `SELECT n::integer AS step, jsonb_array_length(plan_changes)+1 AS "planRevision",
       job->>'question' AS objective, job->>'tool' AS tool, job->'dependencies' AS dependencies,
       job->>'startedAt' AS "startedAt", job->'specialist'->>'id' AS id,
       (job->'specialist'->>'calls')::integer AS calls,
       job->'specialist'->'maxModelCalls' AS "maxModelCalls"
     FROM assignment_runs, jsonb_array_elements(steps) WITH ORDINALITY AS work(job,n)
     WHERE tenant=$1 AND assignment=$2 AND revision=$3 AND group_version=$4 AND subject=$5
       AND policy_revision=$6 AND actor=$7 AND signature=$8 AND lease_until>clock_timestamp()
       AND job->>'running'=attempt::text AND job->>'status'='pending'
     ORDER BY n`,
    [...key, signature],
  );
  return rows;
}
