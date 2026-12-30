import type { Application } from "./application.ts";
import { control } from "./control.ts";
import { createFleet } from "./fleet.ts";
import { checkPdfTools } from "./pdf.ts";
import type { ProcessRole } from "./runtime.ts";
import type { Settings } from "./tenants.ts";

async function platform(role: ProcessRole, env: Settings) {
  await checkPdfTools();
  const directory = await control(env);
  try {
    const fleet = await createFleet(role, env, directory.registry);
    async function refresh() {
      try {
        await fleet.refresh();
      } catch {
        await fleet.close();
        throw new Error("Directory unavailable");
      }
    }
    await refresh();
    return {
      ...directory, apps: fleet.apps, setup: fleet.setup,
      run: (signal: AbortSignal) => directory.supervise("diraya_refresh", signal, refresh),
      async close() { try { await fleet.close(); } finally { await directory.close(); } },
    };
  } catch {
    await directory.close();
    throw new Error("Check the self-service platform configuration");
  }
}

export async function startPlatform(env: Settings) {
  const runtime = await platform("application", env);
  try {
    const { routeApplications } = await import(new URL("../host.mjs", import.meta.url).href);
    const api: Application = routeApplications(runtime.apps);
    // An empty directory is ready to accept its first organisation.
    api.ready = async () => runtime.registry.active().then(() => true, () => false);
    Object.defineProperties(globalThis, {
      dirayaSetup: { value: runtime.setup }, dirayaApplication: { value: api },
    });
    const shutdown = new AbortController();
    const done = runtime.run(shutdown.signal);
    return { api, async stop() { shutdown.abort(); await done; await runtime.close(); } };
  } catch {
    await runtime.close();
    throw new Error("Diraya setup registration failed");
  }
}

export async function startPlatformWorker(env: Settings, signal: AbortSignal) {
  const runtime = await platform("worker", env);
  try {
    if (!env.DIRAYA_TEAMS_MANIFEST_ID) return await runtime.run(signal);
    const { installationClients } = await import(new URL("../host.mjs", import.meta.url).href);
    const client = installationClients(env.DIRAYA_TEAMS_MANIFEST_ID, env.DIRAYA_APP_ID, env.DIRAYA_APP_SECRET);
    // Graph throttling and installation delays must not stall tenant heartbeats.
    await Promise.all([
      runtime.run(signal),
      runtime.supervise("diraya_rollout", signal, () => runtime.registry.rolloutOne(client, env.DIRAYA_SETUP_TENANT_ID)),
    ]);
  }
  finally { await runtime.close(); }
}
