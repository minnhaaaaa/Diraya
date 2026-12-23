import { setTimeout as sleep } from "node:timers/promises";
import type { companyBrain } from "./index.ts";

type Brain = Pick<ReturnType<typeof companyBrain>, "syncPage" | "indexNext">;
type Event =
  | "reconciled"
  | "reset"
  | "index_error"
  | "sync_error"
  | Exclude<Awaited<ReturnType<Brain["indexNext"]>>, "idle">;

// One loop per approved drive, in a background process, never a Next.js request.
// A source is connected separately so a worker restart cannot reconnect a revoked grant.
export async function runWorker(
  brain: Brain,
  signal: AbortSignal,
  intervalMs: number,
  report: (event: Event) => void,
) {
  if (!Number.isSafeInteger(intervalMs) || intervalMs < 1000 || intervalMs > 2_147_483_647) {
    throw new Error("Invalid polling interval");
  }
  let nextSync = 0;
  while (!signal.aborted) {
    if (Date.now() >= nextSync) {
      try {
        let page;
        do {
          page = await brain.syncPage();
          if (page.reset) report("reset");
          if (signal.aborted) return;
        } while (page.more);
        report("reconciled");
      } catch {
        report("sync_error");
        // Do not continue feeding the model when the source cannot be verified.
        await wait(intervalMs, signal);
        continue;
      }
      nextSync = Date.now() + intervalMs;
    }
    if (signal.aborted) return;
    try {
      const state = await brain.indexNext();
      if (state !== "idle") {
        report(state);
        continue;
      }
    } catch {
      report("index_error");
    }
    await wait(Math.max(1, nextSync - Date.now()), signal);
  }
}

async function wait(ms: number, signal: AbortSignal) {
  try {
    await sleep(ms, undefined, { signal });
  } catch (error) {
    if (!signal.aborted) throw error;
  }
}
