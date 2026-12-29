import type { Database } from "./db.ts";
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
export type Delivery = Extract<PrivateReply, { card: unknown }>;

export type Received<Session> = { session: Session; event: PrivateEvent };
// The host already handled this activity, for example a Teams sign-in. `resume`
// is an earlier question to answer after this response has been returned.
export type Handled<Session> = { status: 200 | 412 | 503; resume?: Received<Session> };

// The trusted host authenticates the whole activity, including its text or card.
// Only the delivery adapter can post, recheck the audience and verify a Teams receipt.
export type Interactions<Session, Admin> = Pick<
  Awaited<ReturnType<typeof productionMicrosoft365<Session, Admin>>>,
  "collaboration" | "watches"
>;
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
async function loadHost(role: ProcessRole, db: Database): Promise<Deployment<unknown>> {
  const { createHost } = await import(new URL("../host.mjs", import.meta.url).href);
  return createHost(role, db);
}

export async function openRuntime(role: ProcessRole) {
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
    const input = readProductionProfile();
    const profile = productionProfile(input);
    if (role === "worker" && !profile.librariesMs && !profile.assignmentsMs)
      throw new Error("Missing worker settings");
    stage = "runtime credentials";
    if (process.env.DIRAYA_MIGRATION_DATABASE_URL || !process.env.DIRAYA_DATABASE_URL)
      throw new Error("Supply only the runtime credential");
    stage = "PDF and OCR dependencies";
    await checkPdfTools();
    stage = "runtime database";
    storage = await openProductionDatabase();
    stage = "trusted host";
    deployment = await loadHost(role, storage.db);
    if (role === "application") {
      if (typeof deployment.receive !== "function" || typeof deployment.deliverOnce !== "function")
        throw new Error("Missing delivery bindings");
    } else if (typeof deployment.report !== "function") throw new Error("Missing worker reporting");
    if (deployment.host.tenant !== profile.tenant) throw new Error("Tenant mismatch");
    stage = "service permissions and models";
    const service = await productionMicrosoft365(storage.db, input, deployment.host);
    return { service, deployment, db: storage.db, close };
  } catch {
    await close().catch(() => {});
    // Host and driver exceptions can contain documents, tokens or connection URLs.
    throw new Error("Diraya startup failed during " + stage);
  }
}
