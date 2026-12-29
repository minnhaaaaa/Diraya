import { openRuntime, runTenantWorkers } from "./runtime.ts";
import { selfService } from "./control.ts";

const shutdown = new AbortController();
const stop = () => shutdown.abort();
process.once("SIGTERM", stop);
process.once("SIGINT", stop);

const runtime = selfService(process.env) ? null : await openRuntime("worker");
try {
  if (runtime) await runTenantWorkers(runtime.tenants, shutdown.signal);
  else await (await import("./platform.ts")).startPlatformWorker(process.env, shutdown.signal);
} catch {
  console.error("Diraya worker stopped unexpectedly");
  process.exitCode = 1;
} finally {
  process.off("SIGTERM", stop);
  process.off("SIGINT", stop);
  await runtime?.close().catch(() => {
    console.error("Diraya worker shutdown failed");
    process.exitCode = 1;
  });
}
