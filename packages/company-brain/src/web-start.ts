import { application } from "./application-server.ts";
import { openRuntime } from "./runtime.ts";

export async function startApplication() {
  const runtime = await openRuntime("application");
  try {
    const web = application(runtime.db, runtime.service, runtime.deployment, runtime.close);
    // Next's route bundles share the two HTTP operations, never the host or its credentials.
    Object.defineProperty(globalThis, "dirayaApplication", { value: web.api });
    return web;
  } catch {
    await runtime.close().catch(() => {});
    throw new Error("Diraya application registration failed");
  }
}
