import { createHash } from "node:crypto";
import type { AnswerReceipt, EvidenceKeys, Passage, Reader } from "./collaboration.ts";
import type { Database } from "./db.ts";
import type { Answer } from "./index.ts";
import {
  validatedPlan,
  type Limits,
  type Objective,
  type OrchestrationPolicy,
  type Planner,
  type Step,
} from "./planning.ts";
import { readableText } from "./ranking.ts";
import type { Request, Scope } from "./types.ts";

type Turn = {
  request: Request;
  brief: Objective;
  groupVersion: string;
  subject: string;
  check: () => Promise<void>;
  checkAudience: () => Promise<void>;
  allowed: (text: string) => Promise<boolean>;
};
type Status =
  | "pending"
  | "verified"
  | "unavailable"
  | "conflict"
  | "insufficient_evidence"
  | "waiting"
  | "budget"
  | "interrupted"
  | "evidence_changed";
type Checkpoint = Step & { status: Status; proof?: EvidenceKeys; startedAt?: string; endedAt?: string };
type Saved = { attempt: string; steps: Checkpoint[]; calls: number };
type Claims = Extract<Answer, { status: "answered" }>["claims"];
type Result = Omit<Checkpoint, "proof"> & { citations: Passage[]; claims?: Claims };
export type RunReport = {
  mode: "direct" | "delegated";
  status: "verified" | "partial" | "blocked";
  calls: number;
  steps: Result[];
};
export type Orchestrate = (turn: Turn) => Promise<RunReport>;
const stopped = "Orchestration unavailable";
class Budget extends Error {}
class EvidenceChanged extends Error {}

function limits(value: Limits | null) {
  if (
    !value ||
    typeof value.revision !== "string" ||
    !value.revision.trim() ||
    !Array.isArray(value.tools) ||
    !value.tools.length ||
    value.tools.some((t) => t !== "search" && t !== "review") ||
    new Set(value.tools).size !== value.tools.length ||
    ![value.parallelism, value.maxSteps, value.maxModelCalls].every((n) => Number.isSafeInteger(n) && n > 0)
  )
    throw new Error(stopped);
  return {
    revision: value.revision,
    tools: [...value.tools].sort(),
    parallelism: value.parallelism,
    maxSteps: value.maxSteps,
    maxModelCalls: value.maxModelCalls,
  };
}

// A lease is for the whole plan. Each worker updates its own array entry so
// a crash cannot overwrite a sibling's confirmed evidence.
async function claim(db: Database, scope: Scope, turn: Turn, policy: Limits) {
  const { request, groupVersion, subject, brief } = turn;
  const signature = createHash("sha256")
    .update(JSON.stringify([scope, request, brief, policy]))
    .digest("hex");
  const key = [
    scope.tenant,
    request.assignment,
    request.assignmentRevision,
    groupVersion,
    subject,
    policy.revision,
    request.actor,
  ];
  const claim = await db.query<Saved>(
    `
 INSERT INTO assignment_runs AS p (tenant,assignment,revision,group_version,subject,policy_revision,actor,signature,attempt,lease_until)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,gen_random_uuid(),clock_timestamp()+interval '5 minutes')
 ON CONFLICT(tenant,assignment,revision,group_version,subject,policy_revision)
 DO UPDATE SET attempt=excluded.attempt,lease_until=excluded.lease_until
 WHERE p.signature=excluded.signature AND p.actor=excluded.actor AND (p.attempt IS NULL OR p.lease_until<=clock_timestamp())
 RETURNING attempt,steps,calls`,
    [...key, signature],
  );
  if (!claim.rows.length) throw new Error(stopped);
  const saved = claim.rows[0]!;
  const params = [...key, saved.attempt];
  const owned = `tenant=$1 AND assignment=$2 AND revision=$3 AND group_version=$4 AND subject=$5
 AND policy_revision=$6 AND actor=$7 AND attempt=$8`;
  const current = `${owned} AND lease_until>clock_timestamp() AND EXISTS(
 SELECT 1 FROM assignments a WHERE a.tenant=$1 AND a.id=$2 AND a.revision=$3
 AND (a.expires_at IS NULL OR a.expires_at>clock_timestamp())
 AND (($4::bigint=0 AND a.owner_id=$7) OR EXISTS (
 SELECT 1 FROM assignment_groups g WHERE g.tenant=a.tenant AND g.assignment=a.id
 AND g.revision=a.revision AND g.version=$4 AND g.status='active' AND $7=ANY(g.audience))))`;
  async function check() {
    const live = await db.query(`SELECT 1 FROM assignment_runs WHERE ${current}`, params);
    if (!live.rows.length) throw new Error(stopped);
  }
  async function spend() {
    const { rows } = await db.query<{ calls: number }>(
      `UPDATE assignment_runs SET calls=calls+1,lease_until=clock_timestamp()+interval '5 minutes'
    WHERE ${current} AND calls<$9 RETURNING calls`,
      [...params, policy.maxModelCalls],
    );
    if (!rows[0]) {
      await check();
      throw new Budget("Plan budget exhausted");
    }
    saved.calls = Math.max(saved.calls, rows[0].calls);
  }
  async function save(index?: number) {
    const result =
      index === undefined
        ? await db.query(`UPDATE assignment_runs SET steps=$9::jsonb WHERE ${current} RETURNING attempt`, [
            ...params,
            JSON.stringify(saved.steps),
          ])
        : await db.query(
            `UPDATE assignment_runs SET steps=jsonb_set(steps,ARRAY[$10::text],$9::jsonb,false)
       WHERE ${current} RETURNING attempt`,
            [...params, JSON.stringify(saved.steps[index]), String(index)],
          );
    if (!result.rows.length) throw new Error(stopped);
  }
  async function release() {
    await db.query(`UPDATE assignment_runs SET attempt=NULL,lease_until=NULL WHERE ${owned}`, params);
  }
  return { saved, check, spend, save, release };
}

export function orchestrator(
  db: Database,
  scope: Scope,
  reader: Reader,
  plan: Planner | undefined,
  policy: OrchestrationPolicy | undefined,
  allow: (text: string) => Promise<boolean>,
  authorize: (action: "read" | "generate", request: Request) => Promise<void>,
): Orchestrate {
  return async (turn) => {
    if (!plan || !policy) throw new Error(stopped);
    const { request, brief } = turn;
    const source = Object.freeze({ ...scope });
    const currentPolicy = async () => limits(await policy(source, request));
    const approved = await currentPolicy();
    const { tools, parallelism, maxSteps } = approved;
    async function screened(text: string) {
      for (const part of new Set([text, readableText(text)]))
        if (!part.trim() || !(await allow(part)) || (await turn.allowed(part)) !== true)
          throw new Error(stopped);
    }
    async function guard() {
      await turn.checkAudience();
      await authorize("read", request);
      if (JSON.stringify(await currentPolicy()) !== JSON.stringify(approved)) throw new Error(stopped);
    }
    await guard();
    const run = await claim(db, source, turn, approved);
    const { steps } = run.saved;
    const answers = new Map<number, Claims>();
    async function check() {
      await turn.check();
      await run.check();
    }
    async function beforeModel() {
      await guard();
      await authorize("generate", request);
      await check();
      await run.spend();
    }
    async function reopen(step: Checkpoint) {
      if (!step.proof) throw new EvidenceChanged();
      const pages = await reader.reopen(request, step.question, step.proof, check);
      if (!pages.length || pages.length !== step.proof.evidence.length) throw new EvidenceChanged();
      for (const page of pages) {
        for (const text of [
          page.title,
          page.url,
          page.quote,
          page.via?.source.title,
          page.via?.source.url,
          page.via?.recordId,
        ]) {
          if (text !== undefined && (await turn.allowed(text)) !== true) throw new EvidenceChanged();
        }
      }
      return pages;
    }
    // Workers receive only live source passages. Never feed an earlier model
    // reply into a later model as evidence.
    async function inputs(step: Step) {
      const focus = new Map<string, Passage>();
      const verified = new Map<number, Passage[]>();
      async function visit(n: number) {
        const prior = steps[n - 1]!;
        if (prior.status !== "verified" || !prior.proof) throw new EvidenceChanged();
        if (!verified.has(n)) {
          for (const parent of prior.dependencies) await visit(parent);
          verified.set(n, await reopen(prior));
        }
        return prior.proof;
      }
      for (const n of step.dependencies) {
        const proof = await visit(n);
        verified.get(n)!.forEach((page, i) => focus.set(proof.evidence[i]!, page));
      }
      return focus;
    }
    async function execute(i: number) {
      const step = steps[i]!;
      if (step.tool === "unavailable" || !tools.includes(step.tool)) step.status = "unavailable";
      else if (step.dependencies.some((n) => steps[n - 1]!.status !== "verified")) step.status = "waiting";
      else
        try {
          await guard();
          await check();
          await screened(step.question);
          if (step.status === "verified") {
            await inputs(step);
            await reopen(step);
            return;
          }
          step.startedAt = new Date().toISOString();
          const receipt: AnswerReceipt = {
            evidence: [],
            origins: {},
            preferred: [],
            check,
            focus: step.tool === "review" ? await inputs(step) : undefined,
            checkAudience: async () => {
              if (step.dependencies.length) await inputs(step);
              await screened(step.question);
              await beforeModel();
            },
          };
          const result = await reader.answer(request, step.question, receipt);
          await guard();
          await check();
          if (result.status === "answered") {
            if (!receipt.evidence.length) throw new EvidenceChanged();
            for (const claim of result.claims) await screened(claim.statement);
            const { evidence, origins, preferred } = receipt;
            for (const n of step.dependencies) {
              const prior = steps[n - 1]!.proof!;
              for (const key of evidence) if (prior.origins[key]) origins[key] = prior.origins[key];
            }
            step.proof = { evidence, origins, preferred };
            await reopen(step);
            step.status = "verified";
            answers.set(i, result.claims);
          } else step.status = result.status;
        } catch (error) {
          // Authority loss stops the run. Transient provider failures stop only
          // one branch and consume their reservation even on a lost response.
          await guard();
          await check();
          if (error instanceof EvidenceChanged) step.status = "evidence_changed";
          else if (error instanceof Budget) step.status = "budget";
          else step.status = "interrupted";
        }
      if (step.status !== "verified") delete step.proof;
      if (step.startedAt) step.endedAt = new Date().toISOString();
      await run.save(i);
    }
    try {
      await check();
      for (const field of [brief.objective, ...brief.constraints, brief.completionCheck])
        if (field !== undefined) await screened(field);
      if (!steps.length) {
        await beforeModel();
        const raw = await plan(structuredClone(brief), [...tools], maxSteps).catch(() => {
          throw new Error("Planning unavailable");
        });
        await guard();
        await check();
        const proposed = validatedPlan(raw, maxSteps);
        for (const step of proposed) await screened(step.question);
        steps.push(...proposed.map((s) => ({ ...s, status: "pending" as const })));
        await run.save();
      }
      // Only ready work can start. Settle active workers before releasing
      // the lease, even when a concurrent correction stops the plan.
      const remaining = new Set(steps.map((_, i) => i));
      while (remaining.size) {
        const ready = [...remaining]
          .filter((i) => steps[i]!.dependencies.every((n) => !remaining.has(n - 1)))
          .slice(0, parallelism);
        if (!ready.length) throw new Error(stopped);
        const settled = await Promise.allSettled(ready.map(execute));
        const failed = settled.find((v) => v.status === "rejected");
        if (failed) throw failed.reason;
        for (const i of ready) remaining.delete(i);
      }
      await guard();
      const results: Result[] = [];
      for (const [index, step] of steps.entries()) {
        const { proof: _, ...result } = step;
        await screened(step.question);
        let citations: Passage[] = [];
        if (result.status === "verified") {
          try {
            await inputs(step);
            citations = await reopen(step);
          } catch (error) {
            if (!(error instanceof EvidenceChanged)) throw error;
            step.status = result.status = "evidence_changed";
            delete step.proof;
            await run.save(index);
          }
        }
        const claims = answers.get(index);
        // A renamed file must never disclose a stale title or link.
        const current = claims?.every((c) =>
          citations.some(
            (p) =>
              p.url === c.citation.url &&
              p.title === c.citation.title &&
              p.page === c.citation.page &&
              p.version === c.citation.version &&
              JSON.stringify(p.via) === JSON.stringify(c.citation.via),
          ),
        );
        if (current) for (const c of claims!) await screened(c.statement);
        results.push({ ...result, citations, ...(current ? { claims } : {}) });
      }
      await guard();
      await check();
      const verified = results.filter((r) => r.status === "verified").length;
      return {
        mode: steps.length === 1 ? "direct" : "delegated",
        status: verified === steps.length ? "verified" : verified ? "partial" : "blocked",
        calls: run.saved.calls,
        steps: results,
      };
    } finally {
      await run.release();
    }
  };
}
