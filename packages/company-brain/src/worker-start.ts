import { openRuntime } from "./runtime.ts";

const shutdown = new AbortController();
const stop = () => shutdown.abort();
process.once("SIGTERM", stop);
process.once("SIGINT", stop);

const runtime = await openRuntime("worker");
try {
  const report = runtime.deployment.report;
  if (!report) throw new Error("Missing worker reporting");
  await runtime.service.runWorkers(shutdown.signal, report);
} catch {
  console.error("Diraya worker stopped unexpectedly");
  process.exitCode = 1;
} finally {
  process.off("SIGTERM", stop);
  process.off("SIGINT", stop);
  await runtime.close().catch(() => {
    console.error("Diraya worker shutdown failed");
    process.exitCode = 1;
  });
}
