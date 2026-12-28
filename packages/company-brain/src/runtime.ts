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

// The trusted host authenticates the whole activity, including its text or card.
// Only the delivery adapter can post, recheck the audience and verify a Teams receipt.
export type Deployment<Session, Admin = Session> = {
  host: ProductionHost<Session, Admin>;
  receive?: (request: Request) => Promise<{ session: Session; event: PrivateEvent } | null>;
  // Reconcile retries by the verified target (tenant, actor, conversation, activity).
  deliverOnce?: (
    session: Session,
    result: Delivery,
  ) => Promise<{ activity: string; messageId: string } | null>;
  report?: (event: WorkerEvent) => void | Promise<void>;
  close?: () => Promise<void>;
};

export type CreateHost<Session, Admin = Session> = (role: ProcessRole) => Promise<Deployment<Session, Admin>>;

// The deployment supplies this read-only server module alongside package.json.
// No request, profile field, working directory or URL selects executable code.
async function loadHost(role: ProcessRole): Promise<Deployment<unknown>> {
  const { createHost } = await import(new URL("../host.mjs", import.meta.url).href);
  return createHost(role);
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
    stage = "trusted host";
    deployment = await loadHost(role);
    if (role === "application") {
      if (typeof deployment.receive !== "function" || typeof deployment.deliverOnce !== "function")
        throw new Error("Missing delivery bindings");
    } else if (typeof deployment.report !== "function") throw new Error("Missing worker reporting");
    if (deployment.host.tenant !== profile.tenant) throw new Error("Tenant mismatch");
    stage = "runtime database";
    storage = await openProductionDatabase();
    stage = "service permissions and models";
    const service = await productionMicrosoft365(storage.db, input, deployment.host);
    return { service, deployment, db: storage.db, close };
  } catch {
    await close().catch(() => {});
    // Host and driver exceptions can contain documents, tokens or connection URLs.
    throw new Error("Diraya startup failed during " + stage);
  }
}
