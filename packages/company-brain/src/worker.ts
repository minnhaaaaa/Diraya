import { setTimeout as sleep } from "node:timers/promises";
import { GraphThrottle } from "./sharepoint.ts";
import type { BackgroundEvent } from "./background.ts";
import type { companyBrain } from "./index.ts";

type Brain = Pick<ReturnType<typeof companyBrain>, "syncPage" | "indexNext">;
type Event =
  | "reconciled"
  | "reset"
  | "index_error"
  | "sync_error"
  | Exclude<Awaited<ReturnType<Brain["indexNext"]>>, "idle">;

export function validateInterval(ms: number) {
  if (!Number.isSafeInteger(ms) || ms < 1000 || ms > 2_147_483_647)
    throw new Error("Invalid polling interval");
}

type Background = ReturnType<ReturnType<typeof companyBrain>["background"]>;

// A separate loop keeps indexing available while research is running.
// Shutdown drains the in-flight assignment without claiming another one.
export async function runBackgroundWorker(
  queue: Pick<Background, "next">,
  signal: AbortSignal,
  intervalMs: number,
  report: (event: BackgroundEvent | { status: "worker_error" }) => void | Promise<void>,
) {
  validateInterval(intervalMs);
  while (!signal.aborted) {
    let state;
    try {
      state = await queue.next();
    } catch {
      await report({ status: "worker_error" });
      await wait(intervalMs, signal);
      continue;
    }
    if (state.status === "idle") await wait(intervalMs, signal);
    else await report(state);
  }
}

// One loop per approved drive, in a background process, never a Next.js request.
// A source is connected separately so a worker restart cannot reconnect a revoked grant.
export async function runWorker(
  brain: Brain,
  signal: AbortSignal,
  intervalMs: number,
  report: (event: Event) => void,
) {
  validateInterval(intervalMs);
  let nextSync = 0;
  let backoff = 0;
  async function pause(error: unknown) {
    if (error instanceof GraphThrottle) {
      backoff = Math.max(intervalMs, Math.min(60_000, backoff * 2 || 1000));
      await wait(Math.max(backoff, error.delay), signal);
    } else {
      await wait(intervalMs, signal);
    }
  }
  while (!signal.aborted) {
    if (Date.now() >= nextSync) {
      const seen = new Set<string>();
      let more = true;
      while (more && !signal.aborted) {
        let page;
        try {
          page = await brain.syncPage(seen);
        } catch (error) {
          await report("sync_error");
          await pause(error);
          break;
        }
        if (page.reset) await report("reset");
        more = page.more;
      }
      if (more || signal.aborted) continue;
      await report("reconciled");
      nextSync = Date.now() + intervalMs;
    }
    if (signal.aborted) return;
    let state: Awaited<ReturnType<Brain["indexNext"]>>;
    try {
      state = await brain.indexNext();
    } catch (error) {
      await report("index_error");
      await pause(error);
      continue;
    }
    backoff = 0;
    if (state !== "idle") await report(state);
    else await wait(Math.max(1, nextSync - Date.now()), signal);
  }
}

async function wait(ms: number, signal: AbortSignal) {
  try {
    // Node clamps overflowing delays to one millisecond.
    while (ms > 0 && !signal.aborted) {
      const duration = Math.min(ms, 2_147_483_647);
      await sleep(duration, undefined, { signal });
      ms -= duration;
    }
  } catch (error) {
    if (!signal.aborted) throw error;
  }
}
