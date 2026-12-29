import { application } from "./application-server.ts";
import { openRuntime } from "./runtime.ts";
import { selfService } from "./control.ts";

export async function startApplication() {
  if (selfService(process.env)) return (await import("./platform.ts")).startPlatform(process.env);
  const runtime = await openRuntime("application");
  try {
    const handlers = new Map(
      runtime.tenants.map(({ tenant, db, service, deployment, close }) => [
        tenant,
        application(db, service, deployment, close),
      ]),
    );
    const { routeApplications } = await import(new URL("../host.mjs", import.meta.url).href);
    const api = runtime.shared
      ? routeApplications(new Map([...handlers].map(([id, web]) => [id, web.api])))
      : handlers.values().next().value!.api;
    const web = {
      api,
      async stop() {
        const results = await Promise.allSettled([...handlers.values()].map((web) => web.stop()));
        if (results.some((result) => result.status === "rejected")) throw new Error("Diraya shutdown failed");
      },
    };
    // Next's route bundles share request handlers, never the host or its credentials.
    Object.defineProperty(globalThis, "dirayaApplication", { value: web.api });
    return web;
  } catch {
    await runtime.close().catch(() => {});
    throw new Error("Diraya application registration failed");
  }
}
