/** Cache dependency probes briefly and coalesce concurrent health requests. */
export function createCachedProbe<T>(probe: () => Promise<T>, ttlMs: number): () => Promise<T> {
  let cached: { value: T; expiresAt: number } | undefined;
  let pending: Promise<T> | undefined;

  return async () => {
    if (cached && Date.now() < cached.expiresAt) return cached.value;
    pending ??= Promise.resolve().then(probe).then(value => {
      cached = { value, expiresAt: Date.now() + ttlMs };
      return value;
    }).finally(() => { pending = undefined; });
    return pending;
  };
}
