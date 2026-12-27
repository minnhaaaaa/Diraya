import { setTimeout as delay } from "node:timers/promises";

// Runs one pass at startup and then on a timer until the signal aborts.
export async function runRetries(
  retry: () => Promise<number>,
  signal: AbortSignal,
  intervalMs = 30_000,
  onError: (error: unknown) => void = () => {},
) {
  while (!signal.aborted) {
    try {
      await retry();
    } catch (error) {
      onError(error);
    }
    await delay(intervalMs, undefined, { signal }).catch(() => {});
  }
}
