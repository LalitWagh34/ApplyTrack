/**
 * Bound Gmail's database work across manual syncs and background jobs in this
 * process. Google HTTP calls do not hold these slots or database connections.
 */
export function createGmailDatabaseLimiter(concurrency = 2) {
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    throw new RangeError('Gmail database concurrency must be a positive integer');
  }
  let active = 0;
  const waiting: Array<() => void> = [];

  return async function run<T>(operation: () => Promise<T>): Promise<T> {
    await new Promise<void>(resolve => {
      const start = () => { active++; resolve(); };
      if (active < concurrency) start();
      else waiting.push(start);
    });
    try {
      return await operation();
    } finally {
      active--;
      waiting.shift()?.();
    }
  };
}

export const withGmailDbSlot = createGmailDatabaseLimiter();
