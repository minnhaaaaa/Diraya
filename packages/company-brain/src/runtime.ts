import { tenantSettings, type Settings } from "./tenants.ts";
import type { TokenExchangeReply } from "./application.ts";
import type { Database } from "./db.ts";
import type { Policy } from "./types.ts";
import type { PrivateEvent, PrivateReply } from "./microsoft365.ts";
import { checkPdfTools } from "./pdf.ts";
import { openProductionDatabase } from "./production-db.ts";
import {
  productionMicrosoft365,
  productionProfile,
  readProductionProfile,
  type ProductionHost,
  type WorkerEvent,
} from "./production.ts";

export type ProcessRole = "application" | "worker";
export type SourceVault = ReturnType<import("./enrolment.ts").Registry["sourceVault"]>;
type WatchStore = ReturnType<import("./enrolment.ts").Registry["watches"]>;
export type WatchAccess =
  | { role: "application"; connected(actor: string): Promise<boolean>;
      link(actor: string, lang: "en" | "ar"): Promise<string | undefined>;
      disconnect: WatchStore["disconnect"] }
  | { role: "worker"; grant: WatchStore["grant"] };
export type DirectorySession = { csrf: string; tenant: string; actor: string; subject: string; access: string; until: number };
export type DirectorySessions = {
  resolve(headers: Headers): Promise<DirectorySession | null>;
  active(tenant: string, actor: string): DirectorySession | undefined;
};
export type Delivery = Extract<PrivateReply, { card: unknown }>;

export type Received<Session> = { session: Session; event: PrivateEvent };
// The host already handled this activity, for example a Teams sign-in. `resume`
// is an earlier question to answer after this response has been returned.
export type Handled<Session> = {
  status: 200 | 404 | 412 | 503;
  body?: TokenExchangeReply;
  resume?: Received<Session>;
};

// The trusted host authenticates the whole activity, including its text or card.
// Only the delivery adapter can post, recheck the audience and verify a Teams receipt.
export type Interactions<Session, Admin> = Pick<
  Awaited<ReturnType<typeof productionMicrosoft365<Session, Admin>>>,
  "collaboration" | "watches"
> & Partial<Pick<Awaited<ReturnType<typeof productionMicrosoft365<Session, Admin>>>, "briefing">>;
export type Deployment<Session, Admin = Session> = {
  // A null result is reserved for ordinary private turns.
  interact?: (
    activity: Received<Session>,
    service: Interactions<Session, Admin>,
  ) => Promise<200 | 202 | 403 | 503 | Extract<PrivateEvent, { type: "resume" }> | null>;
  host: ProductionHost<Session, Admin>;
  // Resolve the host's authenticated browser session afresh on every page load and action.
  adminSession?: (headers: Headers) => Promise<{ session: Admin; language: "en" | "ar" } | null>;
  adminSignIn?: (request: Request) => Promise<Response>;
  receive?: (request: Request) => Promise<Received<Session> | Handled<Session> | null>;
  // Reconcile retries by the verified target (tenant, actor, conversation, activity).
  deliverOnce?: (
    session: Session,
    result: Delivery,
  ) => Promise<{ activity: string; messageId: string } | null>;
  // Tells the employee when a question ends without a reply card.
  undelivered?: (session: Session, status: "unavailable" | "ignored") => Promise<void>;
  report?: (event: WorkerEvent) => void | Promise<void>;
  close?: () => Promise<void>;
};

export type CreateHost<Session, Admin = Session> = (
  role: ProcessRole,
  db: Database,
) => Promise<Deployment<Session, Admin>>;

// Both images bundle the same read-only server module alongside package.json.
// No request, profile field, working directory or URL selects executable code.
async function loadHost(role: ProcessRole, db: Database, env: Settings, current?: () => Promise<boolean>, directory?: DirectorySessions, watches?: WatchAccess, sourceVault?: SourceVault): Promise<Deployment<unknown>> {
  const { createHost } = await import(new URL("../host.mjs", import.meta.url).href);
  return createHost(role, db, env, current, directory, watches, sourceVault);
}

// For a private read the Teams host checks local ownership and enrolment.
// Start its enrolment and the runtime fence together so the fleet can perform
// one registry lookup. Directory calls have their own fence before Graph.
// Keep workers, groups, generation and every mutation strictly ordered.
export function tenantPolicy(role: ProcessRole, current: () => Promise<boolean>, authorize: Policy): Policy {
  return async (scope, action, request) => {
    if (role === "application" && action === "read" &&
        request?.audience.length === 1 && request.audience[0] === request.actor) {
      const [active, allowed] = await Promise.all([current(), authorize(scope, action, request)]);
      return active === true && allowed === true;
    }
    return await current() && authorize(scope, action, request);
  };
}

export async function openTenant(role: ProcessRole, env: Settings, shared: boolean, current?: () => Promise<boolean>, directory?: DirectorySessions, watches?: WatchAccess, sourceVault?: SourceVault) {
  let stage = "organisation profile";
  let storage: Awaited<ReturnType<typeof openProductionDatabase>> | undefined;
  let deployment: Deployment<unknown> | undefined;
  async function close() {
    try {
      await deployment?.close?.();
    } finally {
      await storage?.close();
    }
  }
  try {
    const input = readProductionProfile(env.DIRAYA_ORGANISATION ?? "");
    const profile = productionProfile(input);
    if (shared && profile.tenant !== env.DIRAYA_TENANT_ID) throw new Error("Tenant mismatch");
    if (role === "worker" && !profile.librariesMs && !profile.assignmentsMs)
      throw new Error("Missing worker settings");
    stage = "runtime credentials";
    if (env.DIRAYA_MIGRATION_DATABASE_URL || !env.DIRAYA_DATABASE_URL)
      throw new Error("Supply only the runtime credential");
    stage = "runtime database";
    storage = await openProductionDatabase(env, profile.tenant, shared);
    stage = "trusted host";
    deployment = await loadHost(role, storage.db, env, current, directory, watches, sourceVault);
    if (role === "application") {
      if (typeof deployment.receive !== "function" || typeof deployment.deliverOnce !== "function")
        throw new Error("Missing delivery bindings");
    } else if (typeof deployment.report !== "function") throw new Error("Missing worker reporting");
    if (deployment.host.tenant !== profile.tenant) throw new Error("Tenant mismatch");
    if (current) {
      deployment.host.brain.authorize = tenantPolicy(role, current, deployment.host.brain.authorize);
    }
    stage = "service permissions and models";
    const service = await productionMicrosoft365(storage.db, input, deployment.host);
    return { tenant: profile.tenant, service, deployment, db: storage.db, close };
  } catch {
    await close().catch(() => {});
    // Host and driver exceptions can contain documents, tokens or connection URLs.
    throw new Error("Diraya startup failed during " + stage);
  }
}

type Tenant = Awaited<ReturnType<typeof openTenant>>;

// Validate all installations before exposing a listener or starting any worker.
export async function openRuntime(role: ProcessRole, env: Settings = process.env) {
  const configs = tenantSettings(env);
  const shared = env.DIRAYA_TENANTS !== undefined;
  const tenants: Tenant[] = [];
  async function close() {
    const results = await Promise.allSettled(tenants.map((t) => t.close()));
    if (results.some((result) => result.status === "rejected")) throw new Error("Diraya shutdown failed");
  }
  try {
    for (const config of configs) tenants.push(await openTenant(role, config, shared));
    await checkPdfTools().catch(() => {
      throw new Error("Diraya startup failed during PDF and OCR dependencies");
    });
    return { tenants, shared, close };
  } catch (error) {
    await close().catch(() => {});
    throw error;
  }
}

// A supervisor exiting unexpectedly must not leave an apparently healthy worker
// with some organisations no longer running. Drain siblings before releasing pools.
export async function runTenantWorkers(
  tenants: readonly {
    deployment: Pick<Deployment<unknown>, "report">;
    service: Pick<Tenant["service"], "runWorkers">;
  }[],
  shutdown: AbortSignal,
) {
  const stop = new AbortController();
  const signal = AbortSignal.any([shutdown, stop.signal]);
  const workers = tenants.map(async ({ deployment, service }) => {
    if (!deployment.report) throw new Error("Missing worker reporting");
    await service.runWorkers(signal, deployment.report);
    if (!signal.aborted) throw new Error("Worker exited unexpectedly");
  });
  try {
    await Promise.all(workers);
  } finally {
    stop.abort();
    await Promise.allSettled(workers);
  }
}
