import type { Queue } from 'bullmq';

export async function inspectQueueWork(
  queue: Pick<Queue, 'getJobCounts' | 'toKey'> & {
    client: Promise<{
      zrange(key: string, start: number, end: number, options?: { WITHSCORES?: boolean }): Promise<string[]>;
    }>;
  },
  now = Date.now()
): Promise<{ due: boolean; nextDueAt?: number }> {
  // Active jobs need stalled-job recovery. BullMQ stores future repeats as
  // delayed jobs; failed history alone should never keep a worker alive.
  const counts = await queue.getJobCounts('wait', 'active', 'prioritized');
  if (Object.values(counts).some(count => count > 0)) return { due: true };
  const client = await queue.client;
  const next = await client.zrange(queue.toKey('delayed'), 0, 0, { WITHSCORES: true });
  // Delayed scores encode milliseconds plus 12 sequence bits.
  const nextDueAt = next.length === 2 ? Math.floor(Number(next[1]) / 4096) : undefined;
  return { due: nextDueAt !== undefined && nextDueAt <= now, nextDueAt };
}

export async function hasDueWork(queue: Parameters<typeof inspectQueueWork>[0], now = Date.now()): Promise<boolean> {
  return (await inspectQueueWork(queue, now)).due;
}

interface IdleWorker {
  on(event: 'drained' | 'completed' | 'failed', listener: () => void): unknown;
  close(): Promise<void>;
}

// Inspect before allocating workers. Empty scans reuse the queue's command
// socket, avoiding repeated INFO replies and full Lua script uploads.
// Graceful close waits for active work; persisted retries run when due.
export function startPeriodicWorker(
  createWorker: () => IdleWorker,
  intervalMs: number | (() => number),
  onError: (error: unknown) => void,
  shouldStart: () => Promise<boolean> = async () => true,
  rescanAfterDrain = false,
  idleRestartBackoff?: { minimumMs: number; maximumMs: number }
): { close: () => Promise<void>; wake: () => void } {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let worker: IdleWorker | undefined;
  let closing: Promise<void> | undefined;
  let scan: Promise<void> | undefined;
  let shutdown: Promise<void> | undefined;
  let wakeRequested = false;
  let idleRestartDelay = 0;
  let restartNotBefore = 0;

  const schedule = (delayMs = typeof intervalMs === 'function' ? intervalMs() : intervalMs): void => {
    clearTimeout(timer);
    if (!stopped) timer = setTimeout(wake, delayMs);
  };

  const launch = (): void => {
    if (stopped || scan || worker || closing) return;
    clearTimeout(timer);
    wakeRequested = false;
    scan = start().finally(() => {
      scan = undefined;
      if (wakeRequested) launch();
    });
  };

  const wake = (): void => {
    if (stopped) return;
    clearTimeout(timer);
    wakeRequested = true;
    launch();
  };

  const start = async (): Promise<void> => {
    try {
      if (stopped) return;
      // Coalesce wakes while another worker owns an active job or Redis still
      // reports work that cannot run. Never spin through worker recreation.
      if (Date.now() < restartNotBefore) {
        schedule(restartNotBefore - Date.now());
        return;
      }
      const due = await shouldStart();
      if (stopped) return;
      if (!due) {
        schedule();
        return;
      }
      closing = undefined;
      const currentWorker = createWorker();
      worker = currentWorker;
      let madeProgress = false;
      currentWorker.on('completed', () => { madeProgress = true; });
      currentWorker.on('failed', () => { madeProgress = true; });
      currentWorker.on('drained', () => {
        if (stopped || closing) return;
        closing = currentWorker.close();
        // A failed close may leave the worker running. Avoid duplicates;
        // shutdown will surface the same failure.
        void closing.then(() => {
          worker = undefined;
          closing = undefined;
          if (idleRestartBackoff) {
            idleRestartDelay = madeProgress ? 0 : Math.min(idleRestartBackoff.maximumMs,
              Math.max(idleRestartBackoff.minimumMs, idleRestartDelay * 2));
            restartNotBefore = Date.now() + idleRestartDelay;
          }
          if (rescanAfterDrain || wakeRequested) wake();
          else schedule();
        }).catch(onError);
      });
    } catch (error) {
      onError(error);
      schedule();
    }
  };

  wake();
  return {
    wake,
    close: async () => {
      stopped = true;
      clearTimeout(timer);
      shutdown ??= (async () => {
        await scan;
        await (closing ??= worker?.close() ?? Promise.resolve());
      })();
      await shutdown;
    }
  };
}

/** Sleep until a persisted delayed job is due, with a bounded recovery scan. */
export function startQueueWorker(
  queue: Parameters<typeof inspectQueueWork>[0],
  createWorker: () => IdleWorker,
  recoveryIntervalMs: number,
  onError: (error: unknown) => void
): ReturnType<typeof startPeriodicWorker> {
  let delay = recoveryIntervalMs;
  return startPeriodicWorker(createWorker, () => delay, onError, async () => {
    delay = recoveryIntervalMs;
    const state = await inspectQueueWork(queue);
    if (!state.due && state.nextDueAt !== undefined) {
      delay = Math.max(1, Math.min(recoveryIntervalMs, state.nextDueAt - Date.now()));
    }
    return state.due;
  }, true, { minimumMs: 30_000, maximumMs: Math.max(30_000, Math.min(recoveryIntervalMs, 300_000)) });
}
